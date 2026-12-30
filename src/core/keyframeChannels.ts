import type { AnyDanmu, DanmuType } from "@/types/danmu";
import { getActiveEffects } from "@/core/effects";
import type {
  CameraTransformProperties,
  KeyframeChannelId,
  KeyframeInterpolation,
  KeyframeSelectionKey,
  PropertyKeyframeChannelId,
  TimelineCameraClip,
  TimelineCameraKeyframe,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineResourceClip,
  TimelineTrack
} from "@/types/timeline";
import {
  CAMERA_BASE_KEYFRAME_ID,
  CAMERA_PROPERTY_CHANNEL_MAP,
  CAMERA_TRANSFORM_KEYS,
  createCameraKeyframeId,
  getCameraBaseKeyframeTimeMs,
  getCameraKeyframeTimelinePoints,
  getEffectiveCameraTransformAtTime,
  normalizeCameraKeyframes,
  pickCameraTransformProperties
} from "@/core/camera";
import { normalizeColor, resolveDanmuDefaults } from "@/core/danmuDefaults";
import {
  ANIMATABLE_KEYS_BY_TYPE,
  DANMU_PROPERTY_CHANNEL_MAP,
  NUMERIC_INTERPOLATION_KEYS,
  type AnimatableKey
} from "@/core/danmuProperties";
import {
  BEZIER_QUICK_CURVES,
  EASING_PRESETS,
  canonicalizeEasing,
  easingToCubicBezier,
  isDefaultLinearEasing,
  isValidEasing,
  parseCubicBezier,
  parseStepsEasing,
  reverseEasing,
  type CubicBezierPoints,
  type EasingPreset,
  type StepsEasing
} from "@/core/easing";
import { findClipLocation } from "@/core/timelineTracks";
import { hasTextContentEffect } from "@/core/effects";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  createKeyframeId,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
  getKeyframeTimelinePoints,
  interpolateValue,
  normalizeKeyframes,
  pickKeyframeProperties,
  pickKeyframePropertiesForResource,
  roundKeyframeTime,
  type KeyframeReferenceSize
} from "@/core/keyframes";

export type KeyframeChannelAccent = "sky" | "emerald" | "amber" | "violet" | "pink" | "primary";
export type KeyframeChannelKind = "property" | "lane";

export interface KeyframeChannelSpec {
  readonly id: KeyframeChannelId;
  readonly kind: KeyframeChannelKind;
  readonly shortcut: string | null;
  readonly shortcutCode: string | null;
  readonly labelKey: string;
  readonly accent: KeyframeChannelAccent;
}

/**
 * 抽象关键帧通道注册表：
 * 定义时间轴中所有可动画对象共享的逻辑通道分类、AE 风格快捷键与视觉语义，不绑定具体弹幕或片段类型。
 */
export const KEYFRAME_CHANNEL_SPECS = [
  {
    id: "position",
    kind: "property",
    shortcut: "P",
    shortcutCode: "KeyP",
    labelKey: "timeline.channels.position",
    accent: "sky"
  },
  {
    id: "scale",
    kind: "property",
    shortcut: "S",
    shortcutCode: "KeyS",
    labelKey: "timeline.channels.scale",
    accent: "emerald"
  },
  {
    id: "rotation",
    kind: "property",
    shortcut: "R",
    shortcutCode: "KeyR",
    labelKey: "timeline.channels.rotation",
    accent: "amber"
  },
  {
    id: "opacity",
    kind: "property",
    shortcut: "T",
    shortcutCode: "KeyT",
    labelKey: "timeline.channels.opacity",
    accent: "violet"
  },
  {
    id: "style",
    kind: "property",
    shortcut: null,
    shortcutCode: null,
    labelKey: "timeline.channels.style",
    accent: "pink"
  },
  {
    id: "effects",
    kind: "lane",
    shortcut: "E",
    shortcutCode: "KeyE",
    labelKey: "timeline.channels.effects",
    accent: "primary"
  }
] as const satisfies readonly KeyframeChannelSpec[];

export const PROPERTY_KEYFRAME_CHANNEL_IDS = KEYFRAME_CHANNEL_SPECS.filter(
  (spec): spec is Extract<(typeof KEYFRAME_CHANNEL_SPECS)[number], { readonly kind: "property" }> =>
    spec.kind === "property"
).map((spec) => spec.id) as readonly PropertyKeyframeChannelId[];

export const KEYFRAME_CHANNEL_IDS = KEYFRAME_CHANNEL_SPECS.map((spec) => spec.id) as readonly KeyframeChannelId[];

const KEYFRAME_CHANNEL_SPEC_BY_ID: Readonly<Record<KeyframeChannelId, KeyframeChannelSpec>> = Object.fromEntries(
  KEYFRAME_CHANNEL_SPECS.map((spec) => [spec.id, spec])
) as Record<KeyframeChannelId, KeyframeChannelSpec>;

export const getKeyframeChannelSpec = (channel: KeyframeChannelId): KeyframeChannelSpec =>
  KEYFRAME_CHANNEL_SPEC_BY_ID[channel];

export const DEFAULT_EXPANDED_DANMU_CHANNELS: readonly KeyframeChannelId[] = [
  "position",
  "scale",
  "rotation",
  "opacity"
];

export const DEFAULT_EXPANDED_CAMERA_CHANNELS: readonly KeyframeChannelId[] = [
  "position",
  "scale",
  "rotation"
];

/** AE 风格快捷键标签映射（由抽象通道注册表自动派生）。 */
export const KEYFRAME_CHANNEL_SHORTCUTS: Record<KeyframeChannelId, string | null> = Object.fromEntries(
  KEYFRAME_CHANNEL_SPECS.map((spec) => [spec.id, spec.shortcut])
) as Record<KeyframeChannelId, string | null>;

/** 键盘 `KeyboardEvent.code` 到抽象通道 ID 的映射（由抽象通道注册表自动派生）。 */
export const SHORTCUT_CODE_TO_CHANNEL: Partial<Record<string, KeyframeChannelId>> = Object.fromEntries(
  KEYFRAME_CHANNEL_SPECS.filter((spec) => spec.shortcutCode !== null).map((spec) => [spec.shortcutCode!, spec.id])
);

export const isPropertyKeyframeChannel = (channel: KeyframeChannelId): channel is PropertyKeyframeChannelId =>
  KEYFRAME_CHANNEL_SPEC_BY_ID[channel].kind === "property";

/** 按抽象通道归组属性映射表的通用构造器。 */
const groupKeysByChannel = (
  entries: ReadonlyArray<readonly [string, PropertyKeyframeChannelId]>,
  extra: Partial<Record<PropertyKeyframeChannelId, readonly string[]>> = {}
): Record<PropertyKeyframeChannelId, readonly string[]> => {
  const buckets: Record<PropertyKeyframeChannelId, string[]> = {
    position: [],
    scale: [],
    rotation: [],
    opacity: [],
    style: []
  };
  for (const [key, channel] of entries) {
    if (!buckets[channel].includes(key)) buckets[channel].push(key);
  }
  for (const channel of PROPERTY_KEYFRAME_CHANNEL_IDS) {
    for (const extraKey of extra[channel] ?? []) {
      if (!buckets[channel].includes(extraKey)) buckets[channel].push(extraKey);
    }
  }
  return buckets;
};

/** 弹幕资源各通道属性键：直接从 `DANMU_PROPERTY_LIST` 派生，外加 3D 深度 `z`。 */
const RESOURCE_CHANNEL_KEYS = groupKeysByChannel(
  Object.entries(DANMU_PROPERTY_CHANNEL_MAP) as Array<[string, PropertyKeyframeChannelId]>,
  { position: ["z"] }
);

/** 摄像机片段各通道属性键：直接从 `CAMERA_PROPERTY_CHANNEL_MAP` 派生。 */
const CAMERA_CHANNEL_KEYS = groupKeysByChannel(
  CAMERA_TRANSFORM_KEYS.map((key) => [key, CAMERA_PROPERTY_CHANNEL_MAP[key]] as const)
);

/**
 * 统一的关键帧条目视图（抽象层最小公共结构），供通用单通道拆分/删除/导航算法消费。
 */
export interface AbstractKeyframeEntry<TProps extends object = Record<string, unknown>> {
  id: string;
  timeMs: number;
  interpolation?: KeyframeInterpolation;
  easing?: string;
  properties: TProps;
}

export interface KeyframeClipContext {
  resource?: AnyDanmu;
  resourceType?: DanmuType;
  reference?: KeyframeReferenceSize;
}

/**
 * 抽象的时间轴可关键帧片段适配器契约（Capability Interface）：
 * 任何可放入时间轴并支持关键帧的对象（文本/按钮/路径弹幕、摄像机、以及未来的音频音量/编组/灯光等）
 * 只需实现该接口，即可自动复用全套 AE 属性通道展开、单通道拖拽拆分、单通道删除、无跳变打帧与前后跳转能力。
 */
export interface ClipKeyframeAdapter<
  TClip extends TimelineClip = TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps> = AbstractKeyframeEntry<any>,
  TProps extends object = Record<string, unknown>
> {
  readonly kind: TClip["kind"];
  getSupportedChannels(clip: TClip, context?: KeyframeClipContext): KeyframeChannelId[];
  getChannelLabelKey?(channel: KeyframeChannelId, clip?: TClip): string | null;
  getChannelPropertyKeys(channel: PropertyKeyframeChannelId, clip?: TClip): readonly string[];
  getBaseTimeMs(clip: TClip): number;
  getKeyframes(clip: TClip): TKeyframe[];
  normalizeKeyframes(keyframes: TKeyframe[]): TKeyframe[];
  pickProperties(properties: Partial<TProps>): TProps;
  createKeyframeId(): string;
  createKeyframe(params: {
    id: string;
    timeMs: number;
    interpolation: KeyframeInterpolation;
    easing?: string;
    properties: TProps;
  }): TKeyframe;
  snapshotChannelAtTime(
    clip: TClip,
    channel: PropertyKeyframeChannelId,
    localTimeMs: number,
    context?: KeyframeClipContext
  ): TProps;
  getActiveNonPropertyChannels?(clip: TClip): KeyframeChannelId[];
  getDefaultExpandedChannels(clip?: TClip): readonly KeyframeChannelId[];
}

/** 从 `DANMU_PROPERTY_LIST` 动态派生指定弹幕类型支持的属性通道（未来 path/button 开放新属性时自动生效）。 */
export const getSupportedPropertyChannelsForResourceType = (type: DanmuType): PropertyKeyframeChannelId[] => {
  const found = new Set<PropertyKeyframeChannelId>();
  for (const key of ANIMATABLE_KEYS_BY_TYPE[type]) {
    const channel = DANMU_PROPERTY_CHANNEL_MAP[key];
    if (channel) found.add(channel);
  }
  return PROPERTY_KEYFRAME_CHANNEL_IDS.filter((channel) => found.has(channel));
};

export const getSupportedChannelsForResourceType = (type: DanmuType): KeyframeChannelId[] => [
  ...getSupportedPropertyChannelsForResourceType(type),
  "effects"
];

/** 资源类片段适配器（覆盖 `text` / `button` / `path` 等所有弹幕资源，能力由 `DANMU_PROPERTY_LIST` 动态派生）。 */
export const resourceClipKeyframeAdapter: ClipKeyframeAdapter<
  TimelineResourceClip,
  TimelineKeyframe,
  TimelineKeyframeProperties
> = {
  kind: "resource",
  getSupportedChannels(_clip, context) {
    const type = context?.resource?.type ?? context?.resourceType ?? "text";
    return getSupportedChannelsForResourceType(type);
  },
  getChannelPropertyKeys(channel) {
    return RESOURCE_CHANNEL_KEYS[channel];
  },
  getBaseTimeMs(clip) {
    return getBaseKeyframeTimeMs(clip);
  },
  getKeyframes(clip) {
    return normalizeKeyframes(clip.keyframes);
  },
  normalizeKeyframes(keyframes) {
    return normalizeKeyframes(keyframes);
  },
  pickProperties(properties) {
    return pickKeyframeProperties(properties);
  },
  createKeyframeId() {
    return createKeyframeId();
  },
  createKeyframe({ id, timeMs, interpolation, easing, properties }) {
    return {
      id,
      timeMs,
      interpolation,
      ...(easing ? { easing } : {}),
      properties: pickKeyframeProperties(properties)
    };
  },
  snapshotChannelAtTime(clip, channel, localTimeMs, context) {
    const resource = context?.resource;
    if (!resource) return {};
    const resolvedResource = resolveDanmuDefaults({
      ...resource,
      ...clip.overrides,
      id: resource.id,
      type: resource.type
    } as AnyDanmu);
    const resolvedEffective = getEffectiveKeyframePropertiesAtTime(
      resolvedResource,
      clip,
      localTimeMs,
      context?.reference
    );

    let picked: TimelineKeyframeProperties;
    if (channel === "rotation") {
      // 2D 文本默认未显式设过 rotateX/Y 时只记录 rotateZ，保持关键帧摘要简洁；若已使用 3D 旋转轴则一并保留。
      const resolvedRotation = pickChannelPropertiesFromKeys(resolvedEffective, RESOURCE_CHANNEL_KEYS.rotation);
      const hasRotateX =
        (resolvedRotation.rotateX ?? 0) !== 0 || clip.keyframes?.some((kf) => kf.properties.rotateX !== undefined);
      const hasRotateY =
        (resolvedRotation.rotateY ?? 0) !== 0 || clip.keyframes?.some((kf) => kf.properties.rotateY !== undefined);
      picked = {
        ...(hasRotateX && resolvedRotation.rotateX !== undefined ? { rotateX: resolvedRotation.rotateX } : {}),
        ...(hasRotateY && resolvedRotation.rotateY !== undefined ? { rotateY: resolvedRotation.rotateY } : {}),
        ...(resolvedRotation.rotateZ !== undefined ? { rotateZ: resolvedRotation.rotateZ } : {})
      };
    } else {
      picked = pickChannelPropertiesFromKeys(resolvedEffective, RESOURCE_CHANNEL_KEYS[channel]);
      if (channel === "style" && hasTextContentEffect(clip.effects)) {
        delete picked.content;
        delete picked.text;
      }
    }
    if (channel === "position" && clip.threeD) {
      picked.z = evaluateClipZAtTime(clip, localTimeMs);
    }
    return pickKeyframePropertiesForResource(resource, picked);
  },
  getActiveNonPropertyChannels(clip) {
    return getActiveEffects(clip.effects).length > 0 ? ["effects"] : [];
  },
  getDefaultExpandedChannels() {
    return DEFAULT_EXPANDED_DANMU_CHANNELS;
  }
};

/** 摄像机片段适配器（覆盖单节点/双节点摄像机的位置、视场角 FOV 与旋转通道）。 */
export const cameraClipKeyframeAdapter: ClipKeyframeAdapter<
  TimelineCameraClip,
  TimelineCameraKeyframe,
  CameraTransformProperties
> = {
  kind: "camera",
  getSupportedChannels() {
    return [...DEFAULT_EXPANDED_CAMERA_CHANNELS];
  },
  getChannelLabelKey(channel) {
    return channel === "scale" ? "timeline.channels.cameraFov" : null;
  },
  getChannelPropertyKeys(channel) {
    return CAMERA_CHANNEL_KEYS[channel];
  },
  getBaseTimeMs(clip) {
    return getCameraBaseKeyframeTimeMs(clip);
  },
  getKeyframes(clip) {
    return normalizeCameraKeyframes(clip.keyframes);
  },
  normalizeKeyframes(keyframes) {
    return normalizeCameraKeyframes(keyframes);
  },
  pickProperties(properties) {
    return pickCameraTransformProperties(properties);
  },
  createKeyframeId() {
    return createCameraKeyframeId();
  },
  createKeyframe({ id, timeMs, interpolation, easing, properties }) {
    return {
      id,
      timeMs,
      interpolation,
      ...(easing ? { easing } : {}),
      properties: pickCameraTransformProperties(properties)
    };
  },
  snapshotChannelAtTime(clip, channel, localTimeMs) {
    const effective = getEffectiveCameraTransformAtTime(clip, localTimeMs);
    const model = clip.cameraModel ?? "one-node";
    if (channel === "position") {
      return pickCameraTransformProperties(
        model === "two-node"
          ? {
              camX: effective.camX,
              camY: effective.camY,
              camZ: effective.camZ,
              poiX: effective.poiX,
              poiY: effective.poiY,
              poiZ: effective.poiZ
            }
          : {
              camX: effective.camX,
              camY: effective.camY,
              camZ: effective.camZ
            }
      );
    }
    if (channel === "rotation") {
      return pickCameraTransformProperties(
        model === "two-node"
          ? { rotateZ: effective.rotateZ }
          : {
              rotateX: effective.rotateX,
              rotateY: effective.rotateY,
              rotateZ: effective.rotateZ
            }
      );
    }
    return pickCameraTransformProperties(pickChannelPropertiesFromKeys(effective, CAMERA_CHANNEL_KEYS[channel]));
  },
  getDefaultExpandedChannels() {
    return DEFAULT_EXPANDED_CAMERA_CHANNELS;
  }
};

type AnyClipKeyframeAdapter = ClipKeyframeAdapter<any, any, any>;

/** 内置可关键帧片段适配器注册表（按 `clip.kind` 分派）。 */
export const CLIP_KEYFRAME_ADAPTERS: Readonly<Partial<Record<TimelineClip["kind"], AnyClipKeyframeAdapter>>> = {
  resource: resourceClipKeyframeAdapter,
  camera: cameraClipKeyframeAdapter
};

export const getClipKeyframeAdapter = (clip: TimelineClip): AnyClipKeyframeAdapter | null =>
  CLIP_KEYFRAME_ADAPTERS[clip.kind] ?? null;

export const isClipKeyframeable = (clip: TimelineClip | null | undefined): boolean =>
  Boolean(clip && getClipKeyframeAdapter(clip));

export const getChannelPropertyKeys = (
  clipOrKind: TimelineClip | "resource" | "camera",
  channel: PropertyKeyframeChannelId
): readonly string[] => {
  if (typeof clipOrKind === "string") {
    const adapter = CLIP_KEYFRAME_ADAPTERS[clipOrKind];
    return adapter ? adapter.getChannelPropertyKeys(channel) : [];
  }
  const adapter = getClipKeyframeAdapter(clipOrKind);
  return adapter ? adapter.getChannelPropertyKeys(channel, clipOrKind) : [];
};

export const getSupportedChannelsForClip = (
  clip: TimelineClip,
  context?: KeyframeClipContext
): KeyframeChannelId[] => {
  const adapter = getClipKeyframeAdapter(clip);
  return adapter ? adapter.getSupportedChannels(clip, context) : [];
};

export const getSupportedPropertyChannelsForClip = (
  clip: TimelineClip,
  context?: KeyframeClipContext
): PropertyKeyframeChannelId[] => getSupportedChannelsForClip(clip, context).filter(isPropertyKeyframeChannel);

export const getChannelLabelKeyForClip = (clip: TimelineClip, channel: KeyframeChannelId): string => {
  const adapter = getClipKeyframeAdapter(clip);
  return adapter?.getChannelLabelKey?.(channel, clip) ?? getKeyframeChannelSpec(channel).labelKey;
};

export const getChannelLabelKeyForTrack = (track: TimelineTrack, channel: KeyframeChannelId): string => {
  if (track.kind === "camera") {
    return cameraClipKeyframeAdapter.getChannelLabelKey?.(channel) ?? getKeyframeChannelSpec(channel).labelKey;
  }
  const sampleClip = track.clips.find((clip) => isClipKeyframeable(clip));
  if (sampleClip) return getChannelLabelKeyForClip(sampleClip, channel);
  return getKeyframeChannelSpec(channel).labelKey;
};

export const getSupportedChannelsForTrack = (
  track: TimelineTrack,
  getResourceType?: (resourceId: string) => DanmuType | undefined
): KeyframeChannelId[] => {
  if (track.kind === "camera") return [...DEFAULT_EXPANDED_CAMERA_CHANNELS];
  if (track.type === "audio") return [];

  const supported = new Set<KeyframeChannelId>();
  let hasKeyframeableClip = false;
  for (const clip of track.clips) {
    if (!isClipKeyframeable(clip)) continue;
    hasKeyframeableClip = true;
    const context: KeyframeClipContext | undefined =
      clip.kind === "resource" ? { resourceType: getResourceType?.(clip.resourceId) ?? "text" } : undefined;
    for (const channel of getSupportedChannelsForClip(clip, context)) {
      supported.add(channel);
    }
  }

  if (!hasKeyframeableClip) {
    return ["position", "scale", "rotation", "opacity", "effects"];
  }

  return KEYFRAME_CHANNEL_IDS.filter((channel) => supported.has(channel));
};

function pickChannelPropertiesFromKeys<T extends object>(
  properties: T | undefined,
  keys: readonly string[]
): T {
  const picked: Record<string, unknown> = {};
  if (!properties) return picked as T;
  const record = properties as Record<string, unknown>;
  for (const key of keys) {
    if (record[key] !== undefined) picked[key] = record[key];
  }
  return picked as T;
}

function omitChannelPropertiesFromKeys<T extends object>(
  properties: T | undefined,
  keys: readonly string[]
): T {
  const remaining: Record<string, unknown> = {};
  if (!properties) return remaining as T;
  const omit = new Set(keys);
  for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
    if (!omit.has(key) && value !== undefined) remaining[key] = value;
  }
  return remaining as T;
}

export const keyframeHasChannel = (
  properties: TimelineKeyframeProperties | CameraTransformProperties | Record<string, unknown> | undefined,
  clipOrKind: TimelineClip | "resource" | "camera",
  channel: PropertyKeyframeChannelId
): boolean => {
  if (!properties) return false;
  const record = properties as Record<string, unknown>;
  return getChannelPropertyKeys(clipOrKind, channel).some((key) => record[key] !== undefined);
};

export function pickChannelProperties<T extends TimelineKeyframeProperties | CameraTransformProperties>(
  properties: T | undefined,
  clipOrKind: TimelineClip | "resource" | "camera",
  channel: PropertyKeyframeChannelId
): T {
  return pickChannelPropertiesFromKeys(
    properties as Record<string, unknown> | undefined,
    getChannelPropertyKeys(clipOrKind, channel)
  ) as T;
}

export function omitChannelProperties<T extends TimelineKeyframeProperties | CameraTransformProperties>(
  properties: T | undefined,
  clipOrKind: TimelineClip | "resource" | "camera",
  channel: PropertyKeyframeChannelId
): T {
  return omitChannelPropertiesFromKeys(
    properties as Record<string, unknown> | undefined,
    getChannelPropertyKeys(clipOrKind, channel)
  ) as T;
}

export const getClipChannelKeyframes = (
  clip: TimelineClip,
  channel: PropertyKeyframeChannelId
): Array<TimelineKeyframe | TimelineCameraKeyframe> => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return [];
  const keys = adapter.getChannelPropertyKeys(channel, clip);
  if (keys.length === 0) return [];
  return adapter.getKeyframes(clip).filter((keyframe) =>
    keys.some((key) => (keyframe.properties as Record<string, unknown>)[key] !== undefined)
  );
};

export const getAnimatedChannelsForClip = (clip: TimelineClip): KeyframeChannelId[] => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return [];
  const animated = new Set<KeyframeChannelId>();
  for (const channel of PROPERTY_KEYFRAME_CHANNEL_IDS) {
    if (getClipChannelKeyframes(clip, channel).length > 0) {
      animated.add(channel);
    }
  }
  for (const lane of adapter.getActiveNonPropertyChannels?.(clip) ?? []) {
    animated.add(lane);
  }
  return KEYFRAME_CHANNEL_IDS.filter((channel) => animated.has(channel));
};

export const getAnimatedChannelsForTrack = (track: TimelineTrack): KeyframeChannelId[] => {
  const found = new Set<KeyframeChannelId>();
  for (const clip of track.clips) {
    for (const channel of getAnimatedChannelsForClip(clip)) {
      found.add(channel);
    }
  }
  return KEYFRAME_CHANNEL_IDS.filter((channel) => found.has(channel));
};

/**
 * AE 风格通道展开切换：
 * - 单按 P/S/R/T/E（additive=false）：仅展开目标通道；若当前已只展开该通道则全部收起；
 * - 按住 Shift + P/S/R/T/E（additive=true）：在现有展开列表中追加或移除目标通道。
 */
export const resolveTrackExpandedChannels = (
  current: readonly KeyframeChannelId[],
  requested: KeyframeChannelId,
  additive: boolean,
  supported: readonly KeyframeChannelId[]
): KeyframeChannelId[] => {
  if (!supported.includes(requested)) return [...current];

  if (additive) {
    const next = new Set(current.filter((channel) => supported.includes(channel)));
    if (next.has(requested)) next.delete(requested);
    else next.add(requested);
    return KEYFRAME_CHANNEL_IDS.filter((channel) => next.has(channel));
  }

  const normalizedCurrent = current.filter((channel) => supported.includes(channel));
  if (normalizedCurrent.length === 1 && normalizedCurrent[0] === requested) {
    return [];
  }
  return [requested];
};

/**
 * AE 风格 `U` 键：展开轨道中所有已设关键帧或特效的属性通道；若尚无动画则展开默认变换通道；
 * 再次按下则全部收起。
 */
export const resolveRevealAnimatedChannels = (
  current: readonly KeyframeChannelId[],
  track: TimelineTrack,
  supported: readonly KeyframeChannelId[]
): KeyframeChannelId[] => {
  if (supported.length === 0) return [];
  const animated = getAnimatedChannelsForTrack(track).filter((channel) => supported.includes(channel));
  const sampleClip = track.clips.find((clip) => isClipKeyframeable(clip));
  const defaultList = sampleClip
    ? (getClipKeyframeAdapter(sampleClip)?.getDefaultExpandedChannels(sampleClip) ?? DEFAULT_EXPANDED_DANMU_CHANNELS)
    : track.kind === "camera"
      ? DEFAULT_EXPANDED_CAMERA_CHANNELS
      : DEFAULT_EXPANDED_DANMU_CHANNELS;
  const fallbackDefaults = defaultList.filter((channel) => supported.includes(channel));
  const target = animated.length > 0 ? animated : fallbackDefaults;

  const normalizedCurrent = KEYFRAME_CHANNEL_IDS.filter(
    (channel) => current.includes(channel) && supported.includes(channel)
  );
  const sameAsTarget =
    normalizedCurrent.length === target.length &&
    normalizedCurrent.every((channel, index) => channel === target[index]);

  return sameAsTarget ? [] : target;
};

export interface ChannelKeyframeMoveResult<TKeyframe> {
  keyframes: TKeyframe[];
  selectedKeyframeId: string;
}

const resolveSafeMovedTime = (
  clipStartTime: number,
  clipDuration: number,
  baseTimeMs: number,
  nextTimeMs: number
): number => {
  let targetTime = roundKeyframeTime(nextTimeMs);
  if (clipStartTime + targetTime < 0) {
    targetTime = roundKeyframeTime(-clipStartTime);
  }
  if (targetTime === baseTimeMs) {
    targetTime = clipDuration > 0 ? roundKeyframeTime(baseTimeMs + 1) : baseTimeMs;
  }
  return targetTime;
};

export interface KeyframeChannelSelectionEntry {
  keyframeId: string;
  channel: PropertyKeyframeChannelId;
}

export interface KeyframeChannelTargetItem extends KeyframeChannelSelectionEntry {
  sourceTimeMs: number;
  targetTimeMs: number;
}

export interface KeyframeBatchMovePlanResult {
  targets: KeyframeChannelTargetItem[];
  deltaMs: number;
}

export interface KeyframeStretchPlanResult {
  targets: KeyframeChannelTargetItem[];
  anchorTimeMs: number;
  scaleRatio: number;
  boundaryTimeMs: number;
}

export interface CrossClipKeyframeTargetItem extends KeyframeChannelTargetItem {
  clipId: string;
}

export interface CrossClipKeyframeBatchMovePlanResult {
  targets: CrossClipKeyframeTargetItem[];
  deltaMs: number;
}

export interface CrossClipKeyframeStretchPlanResult {
  targets: CrossClipKeyframeTargetItem[];
  anchorTimeMs: number;
  scaleRatio: number;
  boundaryTimeMs: number;
}

export interface BatchChannelKeyframeMoveResult<TKeyframe> {
  keyframes: TKeyframe[];
  selectedEntries: KeyframeChannelSelectionEntry[];
}

export const resolveKeyframeMinAllowedLocalTime = (
  clipStartTime: number,
  clipDuration: number,
  baseTimeMs: number
): number => {
  const floor = roundKeyframeTime(-clipStartTime);
  if (floor === baseTimeMs && clipDuration > 0) {
    return roundKeyframeTime(baseTimeMs + 1);
  }
  return floor;
};

interface ResolvedSelectionEntry<TKeyframe extends AbstractKeyframeEntry<TProps>, TProps extends object> {
  keyframe: TKeyframe;
  channel: PropertyKeyframeChannelId;
  sourceTimeMs: number;
}

function resolveSelectionEntries<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): ResolvedSelectionEntry<TKeyframe, TProps>[] {
  const list = adapter.getKeyframes(clip);
  if (!list.length || !entries.length) return [];

  const byId = new Map(list.map((item) => [item.id, item] as const));
  const seen = new Set<string>();
  const resolved: ResolvedSelectionEntry<TKeyframe, TProps>[] = [];

  for (const entry of entries) {
    if (!entry.keyframeId || entry.keyframeId === BASE_KEYFRAME_ID) continue;
    const dedupKey = `${entry.keyframeId}::${entry.channel}`;
    if (seen.has(dedupKey)) continue;
    const keyframe = byId.get(entry.keyframeId);
    if (!keyframe) continue;
    const channelKeys = adapter.getChannelPropertyKeys(entry.channel, clip);
    const props = keyframe.properties as Record<string, unknown>;
    if (!channelKeys.some((key) => props[key] !== undefined)) continue;
    seen.add(dedupKey);
    resolved.push({
      keyframe,
      channel: entry.channel,
      sourceTimeMs: keyframe.timeMs
    });
  }

  return resolved;
}

/**
 * 面向任意 `ClipKeyframeAdapter` 的纯泛型单通道移动/拆分算法：
 * - 若该关键帧仅含目标通道字段，则直接移动（容差内并入目标帧）；
 * - 若该关键帧含多通道字段（如 `{ scale, rotateZ }` 或 `{ camX, fov }`），仅拆出目标通道字段到新时刻，
 *   其余通道字段保持在原时刻不动。
 */
export function moveChannelKeyframeWithAdapter<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TKeyframe> | null {
  if (keyframeId === BASE_KEYFRAME_ID) return null;
  const list = adapter.getKeyframes(clip).map((item) => ({
    ...item,
    properties: { ...item.properties }
  })) as TKeyframe[];
  if (!list.length) return null;

  const sourceIndex = list.findIndex((item) => item.id === keyframeId);
  if (sourceIndex === -1) return null;
  const source = list[sourceIndex]!;
  const channelKeys = adapter.getChannelPropertyKeys(channel, clip);
  const movedProps = pickChannelPropertiesFromKeys(source.properties, channelKeys);
  if (Object.keys(movedProps).length === 0) return null;

  const targetTime = resolveSafeMovedTime(clip.startTime, clip.duration, adapter.getBaseTimeMs(clip), nextTimeMs);
  const remainingProps = omitChannelPropertiesFromKeys(source.properties, channelKeys);
  const mergeTarget = list.find(
    (item) => item.id !== source.id && Math.abs(item.timeMs - targetTime) <= toleranceMs
  );

  if (Object.keys(remainingProps).length === 0) {
    if (mergeTarget) {
      mergeTarget.properties = adapter.pickProperties({
        ...mergeTarget.properties,
        ...movedProps
      });
      list.splice(sourceIndex, 1);
      return { keyframes: adapter.normalizeKeyframes(list), selectedKeyframeId: mergeTarget.id };
    }
    source.timeMs = targetTime;
    return { keyframes: adapter.normalizeKeyframes(list), selectedKeyframeId: source.id };
  }

  source.properties = adapter.pickProperties(remainingProps);
  if (mergeTarget) {
    mergeTarget.properties = adapter.pickProperties({
      ...mergeTarget.properties,
      ...movedProps
    });
    return { keyframes: adapter.normalizeKeyframes(list), selectedKeyframeId: mergeTarget.id };
  }

  const created = adapter.createKeyframe({
    id: adapter.createKeyframeId(),
    timeMs: targetTime,
    interpolation: source.interpolation ?? "linear",
    ...(source.easing ? { easing: source.easing } : {}),
    properties: adapter.pickProperties(movedProps)
  });
  list.push(created);
  return { keyframes: adapter.normalizeKeyframes(list), selectedKeyframeId: created.id };
}

/** 面向任意 `ClipKeyframeAdapter` 的纯泛型单通道删除算法。 */
export function removeChannelKeyframeWithAdapter<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: TKeyframe[]; removedWholeKeyframe: boolean } | null {
  if (keyframeId === BASE_KEYFRAME_ID) return null;
  const list = adapter.getKeyframes(clip).map((item) => ({
    ...item,
    properties: { ...item.properties }
  })) as TKeyframe[];
  if (!list.length) return null;

  const index = list.findIndex((item) => item.id === keyframeId);
  if (index === -1) return null;
  const target = list[index]!;
  const channelKeys = adapter.getChannelPropertyKeys(channel, clip);
  const targetProps = target.properties as Record<string, unknown>;
  if (!channelKeys.some((key) => targetProps[key] !== undefined)) return null;

  const remaining = omitChannelPropertiesFromKeys(target.properties, channelKeys);
  if (Object.keys(remaining).length === 0) {
    list.splice(index, 1);
    return { keyframes: adapter.normalizeKeyframes(list), removedWholeKeyframe: true };
  }
  target.properties = adapter.pickProperties(remaining);
  return { keyframes: adapter.normalizeKeyframes(list), removedWholeKeyframe: false };
}

/**
 * 计算单片段内多选关键帧的同步平移目标时刻：
 * 保持相对间距并在左越界时按共享最小合法时间整体钳制，保留窗口外关键帧，不隐式裁到 `[0, duration]`。
 */
export function computeKeyframeBatchMovePlan<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>,
  rawDeltaMs: number
): KeyframeBatchMovePlanResult | null {
  const resolved = resolveSelectionEntries(adapter, clip, entries);
  if (!resolved.length) return null;

  const baseTimeMs = adapter.getBaseTimeMs(clip);
  const minSourceTimeMs = Math.min(...resolved.map((item) => item.sourceTimeMs));
  const minAllowedLocal = resolveKeyframeMinAllowedLocalTime(clip.startTime, clip.duration, baseTimeMs);
  const clampedDeltaMs = Math.max(
    roundKeyframeTime(minAllowedLocal - minSourceTimeMs),
    roundKeyframeTime(Number.isFinite(rawDeltaMs) ? rawDeltaMs : 0)
  );

  const targets: KeyframeChannelTargetItem[] = resolved.map((item) => ({
    keyframeId: item.keyframe.id,
    channel: item.channel,
    sourceTimeMs: item.sourceTimeMs,
    targetTimeMs: resolveSafeMovedTime(clip.startTime, clip.duration, baseTimeMs, item.sourceTimeMs + clampedDeltaMs)
  }));

  return { targets, deltaMs: clampedDeltaMs };
}

/**
 * 计算单片段内多选关键帧的 `Alt` 等比时间拉伸计划：
 * 要求所选非基态关键帧存在至少 2 个不同时间戳；以另一端边界帧为锚点按跨度比例缩放并经 `roundKeyframeTime` 对齐，
 * 保留窗口外关键帧与 `baseKeyframeTimeMs`，仅受绝对时间 `>= 0` 与 `baseTimeMs` 碰撞保护。
 */
export function computeKeyframeStretchPlan<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>,
  side: "left" | "right",
  targetBoundaryTimeMs: number
): KeyframeStretchPlanResult | null {
  const resolved = resolveSelectionEntries(adapter, clip, entries);
  if (resolved.length < 2) return null;

  const minTimeMs = Math.min(...resolved.map((item) => item.sourceTimeMs));
  const maxTimeMs = Math.max(...resolved.map((item) => item.sourceTimeMs));
  const originalSpan = roundKeyframeTime(maxTimeMs - minTimeMs);
  if (originalSpan <= 0) return null;

  const baseTimeMs = adapter.getBaseTimeMs(clip);
  const minAllowedLocal = resolveKeyframeMinAllowedLocalTime(clip.startTime, clip.duration, baseTimeMs);
  const safeTarget = roundKeyframeTime(Number.isFinite(targetBoundaryTimeMs) ? targetBoundaryTimeMs : minTimeMs);

  let anchorTimeMs: number;
  let boundaryTimeMs: number;
  let scaleRatio: number;

  if (side === "right") {
    anchorTimeMs = minTimeMs;
    const minGap = originalSpan >= 1 ? 1 : 0.1;
    const minRightTime = roundKeyframeTime(anchorTimeMs + minGap);
    boundaryTimeMs = Math.max(minRightTime, safeTarget);
    scaleRatio = (boundaryTimeMs - anchorTimeMs) / originalSpan;
  } else {
    anchorTimeMs = maxTimeMs;
    const availableSpan = roundKeyframeTime(anchorTimeMs - minAllowedLocal);
    if (availableSpan <= 0) return null;
    const minGap = originalSpan >= 1 && availableSpan >= 1 ? 1 : 0.1;
    const maxLeftTime = roundKeyframeTime(anchorTimeMs - minGap);
    boundaryTimeMs = Math.min(maxLeftTime, Math.max(minAllowedLocal, safeTarget));
    scaleRatio = (anchorTimeMs - boundaryTimeMs) / originalSpan;
  }

  const targets: KeyframeChannelTargetItem[] = resolved.map((item) => {
    const rawScaled = anchorTimeMs + (item.sourceTimeMs - anchorTimeMs) * scaleRatio;
    return {
      keyframeId: item.keyframe.id,
      channel: item.channel,
      sourceTimeMs: item.sourceTimeMs,
      targetTimeMs: resolveSafeMovedTime(clip.startTime, clip.duration, baseTimeMs, rawScaled)
    };
  });

  return {
    targets,
    anchorTimeMs,
    scaleRatio,
    boundaryTimeMs
  };
}

type CrossClipKeyframePlanInput = {
  clipId: string;
  clip: TimelineClip;
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>;
};

type CrossResolvedKeyframe = ResolvedSelectionEntry<AbstractKeyframeEntry<object>, object> & { clipId: string; clip: TimelineClip };

const resolveCrossClipKeyframes = (clips: ReadonlyArray<CrossClipKeyframePlanInput>): CrossResolvedKeyframe[] => {
  const resolved: CrossResolvedKeyframe[] = [];
  for (const item of clips) {
    const adapter = getClipKeyframeAdapter(item.clip);
    if (!adapter) continue;
    const entries = resolveSelectionEntries(adapter, item.clip, item.entries);
    for (const entry of entries) {
      resolved.push({
        ...(entry as ResolvedSelectionEntry<AbstractKeyframeEntry<object>, object>),
        clipId: item.clipId,
        clip: item.clip
      });
    }
  }
  return resolved;
};

/** 在多个片段之间按同一绝对时间增量同步移动关键帧。 */
export const computeCrossClipKeyframeBatchMovePlan = (
  clips: ReadonlyArray<CrossClipKeyframePlanInput>,
  rawDeltaMs: number
): CrossClipKeyframeBatchMovePlanResult | null => {
  const resolved = resolveCrossClipKeyframes(clips);
  if (!resolved.length) return null;
  const minimumDelta = Math.max(
    ...resolved.map((item) => {
      const adapter = getClipKeyframeAdapter(item.clip);
      return adapter ? resolveKeyframeMinAllowedLocalTime(item.clip.startTime, item.clip.duration, adapter.getBaseTimeMs(item.clip)) - item.sourceTimeMs : 0;
    })
  );
  const deltaMs = Math.max(roundKeyframeTime(Number.isFinite(rawDeltaMs) ? rawDeltaMs : 0), roundKeyframeTime(minimumDelta));
  const targets = resolved.map((item) => {
    const adapter = getClipKeyframeAdapter(item.clip)!;
    return {
      clipId: item.clipId,
      keyframeId: item.keyframe.id,
      channel: item.channel,
      sourceTimeMs: item.sourceTimeMs,
      targetTimeMs: resolveSafeMovedTime(
        item.clip.startTime,
        item.clip.duration,
        adapter.getBaseTimeMs(item.clip),
        item.sourceTimeMs + deltaMs
      )
    };
  });
  return { targets, deltaMs };
};

/** 键盘微调保持同一个增量。若个别帧撞上基帧，整批向原位退到最近的可用 0.1ms 刻度。 */
export const computeKeyframeNudgePlan = (
  clips: ReadonlyArray<CrossClipKeyframePlanInput>,
  rawDeltaMs: number
): CrossClipKeyframeTargetItem[] => {
  const first = clips[0];
  if (!first) return [];
  const plan = clips.length === 1
    ? computeClipKeyframeBatchMovePlan(first.clip, first.entries, rawDeltaMs)
    : computeCrossClipKeyframeBatchMovePlan(clips, rawDeltaMs);
  if (!plan?.deltaMs) return [];
  const targets = plan.targets.map(target => ({ clipId: first.clipId, ...target }));
  const bases = new Map(clips.map(({ clipId, clip }) => [clipId, getClipKeyframeAdapter(clip)?.getBaseTimeMs(clip) ?? 0]));
  const blocked = new Set(targets.map(target => Math.round((bases.get(target.clipId)! - target.sourceTimeMs) * 10)));
  let ticks = Math.round(plan.deltaMs * 10);
  while (ticks && blocked.has(ticks)) ticks -= Math.sign(ticks);
  if (!ticks) return [];
  return targets.map(target => ({ ...target, targetTimeMs: roundKeyframeTime(target.sourceTimeMs + ticks / 10) }));
};

/** 在多个片段之间按绝对时间锚点同步拉伸关键帧窗口。 */
export const computeCrossClipKeyframeStretchPlan = (
  clips: ReadonlyArray<CrossClipKeyframePlanInput>,
  side: "left" | "right",
  targetBoundaryTimeMs: number
): CrossClipKeyframeStretchPlanResult | null => {
  const resolved = resolveCrossClipKeyframes(clips);
  if (resolved.length < 2) return null;
  const absoluteTimes = resolved.map((item) => item.clip.startTime + item.sourceTimeMs);
  const minTimeMs = Math.min(...absoluteTimes);
  const maxTimeMs = Math.max(...absoluteTimes);
  const originalSpan = roundKeyframeTime(maxTimeMs - minTimeMs);
  if (originalSpan <= 0) return null;
  const minAllowedAbsolute = Math.max(
    ...resolved.map((item) => {
      const adapter = getClipKeyframeAdapter(item.clip)!;
      return item.clip.startTime + resolveKeyframeMinAllowedLocalTime(item.clip.startTime, item.clip.duration, adapter.getBaseTimeMs(item.clip));
    })
  );
  const safeTarget = roundKeyframeTime(Number.isFinite(targetBoundaryTimeMs) ? targetBoundaryTimeMs : (side === "right" ? maxTimeMs : minTimeMs));
  let anchorTimeMs: number;
  let boundaryTimeMs: number;
  let scaleRatio: number;
  if (side === "right") {
    anchorTimeMs = minTimeMs;
    boundaryTimeMs = Math.max(roundKeyframeTime(anchorTimeMs + (originalSpan >= 1 ? 1 : 0.1)), safeTarget);
    scaleRatio = (boundaryTimeMs - anchorTimeMs) / originalSpan;
  } else {
    anchorTimeMs = maxTimeMs;
    const maxLeft = roundKeyframeTime(anchorTimeMs - (originalSpan >= 1 ? 1 : 0.1));
    boundaryTimeMs = Math.min(maxLeft, Math.max(minAllowedAbsolute, safeTarget));
    scaleRatio = (anchorTimeMs - boundaryTimeMs) / originalSpan;
  }
  const targets = resolved.map((item) => {
    const adapter = getClipKeyframeAdapter(item.clip)!;
    const sourceAbsolute = item.clip.startTime + item.sourceTimeMs;
    const targetAbsolute = anchorTimeMs + (sourceAbsolute - anchorTimeMs) * scaleRatio;
    return {
      clipId: item.clipId,
      keyframeId: item.keyframe.id,
      channel: item.channel,
      sourceTimeMs: item.sourceTimeMs,
      targetTimeMs: resolveSafeMovedTime(
        item.clip.startTime,
        item.clip.duration,
        adapter.getBaseTimeMs(item.clip),
        targetAbsolute - item.clip.startTime
      )
    };
  });
  return { targets, anchorTimeMs, scaleRatio, boundaryTimeMs };
};

/**
 * 面向任意 `ClipKeyframeAdapter` 的单次事务批量通道关键帧迁移算法：
 * - 按 `(keyframeId, channel)` 仅拆出目标通道字段，保留同帧未选中的其他通道在原时刻；
 * - 合并/碰撞只执行一次：若落入静止帧 `toleranceMs` 内则并入（仅当实际发生位移或返回自身原帧时），
 *   若多个移动片段经 `roundKeyframeTime` 后落在同一精确时刻则合并为一个关键帧；
 * - 同属性冲突规则：移动片段覆盖静止帧同名属性；多个移动片段落于同刻时，按 `sourceTimeMs` 升序（较晚帧优先）确定性覆盖。
 */
export function applyBatchChannelKeyframesWithAdapter<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  targets: ReadonlyArray<KeyframeChannelTargetItem>,
  toleranceMs: number
): BatchChannelKeyframeMoveResult<TKeyframe> | null {
  const originalList = adapter.getKeyframes(clip);
  if (!originalList.length || !targets.length) return null;

  const byId = new Map(originalList.map((item) => [item.id, item] as const));
  const baseTimeMs = adapter.getBaseTimeMs(clip);
  const seen = new Set<string>();

  interface MovingFragment {
    originalKeyframeId: string;
    channel: PropertyKeyframeChannelId;
    sourceTimeMs: number;
    targetTimeMs: number;
    interpolation: KeyframeInterpolation;
    easing?: string;
    movedProps: TProps;
  }

  const fragments: MovingFragment[] = [];
  const movingChannelsByKfId = new Map<string, Set<PropertyKeyframeChannelId>>();

  for (const target of targets) {
    if (!target.keyframeId || target.keyframeId === BASE_KEYFRAME_ID) continue;
    const dedupKey = `${target.keyframeId}::${target.channel}`;
    if (seen.has(dedupKey)) continue;
    const source = byId.get(target.keyframeId);
    if (!source) continue;
    const channelKeys = adapter.getChannelPropertyKeys(target.channel, clip);
    const movedProps = pickChannelPropertiesFromKeys(source.properties, channelKeys);
    if (Object.keys(movedProps).length === 0) continue;

    seen.add(dedupKey);
    const safeTargetTime = resolveSafeMovedTime(clip.startTime, clip.duration, baseTimeMs, target.targetTimeMs);
    fragments.push({
      originalKeyframeId: source.id,
      channel: target.channel,
      sourceTimeMs: source.timeMs,
      targetTimeMs: safeTargetTime,
      interpolation: source.interpolation ?? "linear",
      ...(source.easing ? { easing: source.easing } : {}),
      movedProps
    });

    let channelSet = movingChannelsByKfId.get(source.id);
    if (!channelSet) {
      channelSet = new Set();
      movingChannelsByKfId.set(source.id, channelSet);
    }
    channelSet.add(target.channel);
  }

  if (!fragments.length) return null;

  const stationaryList: TKeyframe[] = [];
  const reusableIdByKf = new Map<string, boolean>();

  for (const kf of originalList) {
    const movingChannels = movingChannelsByKfId.get(kf.id);
    if (!movingChannels) {
      stationaryList.push({
        ...kf,
        properties: { ...kf.properties }
      } as TKeyframe);
      continue;
    }

    const movingKeys: string[] = [];
    for (const channel of movingChannels) {
      movingKeys.push(...adapter.getChannelPropertyKeys(channel, clip));
    }
    const remainingProps = omitChannelPropertiesFromKeys(kf.properties, movingKeys);
    if (Object.keys(remainingProps).length > 0) {
      stationaryList.push({
        ...kf,
        properties: adapter.pickProperties(remainingProps)
      } as TKeyframe);
    } else {
      reusableIdByKf.set(kf.id, true);
    }
  }

  fragments.sort(
    (a, b) =>
      a.sourceTimeMs - b.sourceTimeMs ||
      a.originalKeyframeId.localeCompare(b.originalKeyframeId) ||
      a.channel.localeCompare(b.channel)
  );

  const newFramesByExactTime = new Map<number, TKeyframe>();
  const selectedRaw: Array<{ targetFrame: TKeyframe; channel: PropertyKeyframeChannelId }> = [];

  for (const frag of fragments) {
    let stationaryTarget: TKeyframe | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const candidate of stationaryList) {
      const dist = Math.abs(candidate.timeMs - frag.targetTimeMs);
      if (dist > toleranceMs) continue;
      // 静止锚点在未发生位移时，不主动吞并邻近宽容差内的其他静止帧；仅自身回落或实际移动时才触发容差合并。
      if (frag.targetTimeMs === frag.sourceTimeMs && candidate.id !== frag.originalKeyframeId) continue;
      if (
        dist < bestDist ||
        (dist === bestDist &&
          stationaryTarget &&
          (candidate.timeMs < stationaryTarget.timeMs ||
            (candidate.timeMs === stationaryTarget.timeMs && candidate.id.localeCompare(stationaryTarget.id) < 0)))
      ) {
        bestDist = dist;
        stationaryTarget = candidate;
      }
    }

    if (stationaryTarget) {
      stationaryTarget.properties = adapter.pickProperties({
        ...stationaryTarget.properties,
        ...frag.movedProps
      });
      selectedRaw.push({ targetFrame: stationaryTarget, channel: frag.channel });
      continue;
    }

    const existingNew = newFramesByExactTime.get(frag.targetTimeMs);
    if (existingNew) {
      existingNew.properties = adapter.pickProperties({
        ...existingNew.properties,
        ...frag.movedProps
      });
      existingNew.interpolation = frag.interpolation;
      if (frag.easing) existingNew.easing = frag.easing;
      else delete existingNew.easing;
      selectedRaw.push({ targetFrame: existingNew, channel: frag.channel });
      continue;
    }

    const canReuse = reusableIdByKf.get(frag.originalKeyframeId) === true;
    if (canReuse) reusableIdByKf.set(frag.originalKeyframeId, false);
    const id = canReuse ? frag.originalKeyframeId : adapter.createKeyframeId();
    const created = adapter.createKeyframe({
      id,
      timeMs: frag.targetTimeMs,
      interpolation: frag.interpolation,
      ...(frag.easing ? { easing: frag.easing } : {}),
      properties: adapter.pickProperties(frag.movedProps)
    });
    newFramesByExactTime.set(frag.targetTimeMs, created);
    selectedRaw.push({ targetFrame: created, channel: frag.channel });
  }

  const normalized = adapter.normalizeKeyframes([...stationaryList, ...newFramesByExactTime.values()]);
  const selectedEntries: KeyframeChannelSelectionEntry[] = [];
  const selectedSeen = new Set<string>();
  for (const item of selectedRaw) {
    const key = `${item.targetFrame.id}::${item.channel}`;
    if (selectedSeen.has(key)) continue;
    selectedSeen.add(key);
    selectedEntries.push({ keyframeId: item.targetFrame.id, channel: item.channel });
  }

  return {
    keyframes: normalized,
    selectedEntries
  };
}

/** 面向任意 `ClipKeyframeAdapter` 的纯泛型批量通道删除算法（单次归一化，保留未选中通道）。 */
export function batchRemoveChannelKeyframesWithAdapter<
  TClip extends TimelineClip,
  TKeyframe extends AbstractKeyframeEntry<TProps>,
  TProps extends object
>(
  adapter: ClipKeyframeAdapter<TClip, TKeyframe, TProps>,
  clip: TClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): { keyframes: TKeyframe[]; removedCount: number } | null {
  const resolved = resolveSelectionEntries(adapter, clip, entries);
  if (!resolved.length) return null;

  const channelsByKfId = new Map<string, Set<PropertyKeyframeChannelId>>();
  for (const item of resolved) {
    let set = channelsByKfId.get(item.keyframe.id);
    if (!set) {
      set = new Set();
      channelsByKfId.set(item.keyframe.id, set);
    }
    set.add(item.channel);
  }

  const nextList: TKeyframe[] = [];
  for (const kf of adapter.getKeyframes(clip)) {
    const toRemove = channelsByKfId.get(kf.id);
    if (!toRemove) {
      nextList.push({ ...kf, properties: { ...kf.properties } } as TKeyframe);
      continue;
    }
    const omitKeys: string[] = [];
    for (const channel of toRemove) {
      omitKeys.push(...adapter.getChannelPropertyKeys(channel, clip));
    }
    const remaining = omitChannelPropertiesFromKeys(kf.properties, omitKeys);
    if (Object.keys(remaining).length > 0) {
      nextList.push({
        ...kf,
        properties: adapter.pickProperties(remaining)
      } as TKeyframe);
    }
  }

  return {
    keyframes: adapter.normalizeKeyframes(nextList),
    removedCount: resolved.length
  };
}

export const computeClipKeyframeBatchMovePlan = (
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>,
  rawDeltaMs: number
): KeyframeBatchMovePlanResult | null => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return computeKeyframeBatchMovePlan(adapter, clip, entries, rawDeltaMs);
};

export const computeClipKeyframeStretchPlan = (
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>,
  side: "left" | "right",
  targetBoundaryTimeMs: number
): KeyframeStretchPlanResult | null => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return computeKeyframeStretchPlan(adapter, clip, entries, side, targetBoundaryTimeMs);
};

export function applyBatchClipChannelKeyframes(
  clip: TimelineResourceClip,
  targets: ReadonlyArray<KeyframeChannelTargetItem>,
  toleranceMs: number
): BatchChannelKeyframeMoveResult<TimelineKeyframe> | null;
export function applyBatchClipChannelKeyframes(
  clip: TimelineCameraClip,
  targets: ReadonlyArray<KeyframeChannelTargetItem>,
  toleranceMs: number
): BatchChannelKeyframeMoveResult<TimelineCameraKeyframe> | null;
export function applyBatchClipChannelKeyframes(
  clip: TimelineClip,
  targets: ReadonlyArray<KeyframeChannelTargetItem>,
  toleranceMs: number
): BatchChannelKeyframeMoveResult<TimelineKeyframe | TimelineCameraKeyframe> | null;
export function applyBatchClipChannelKeyframes(
  clip: TimelineClip,
  targets: ReadonlyArray<KeyframeChannelTargetItem>,
  toleranceMs: number
): BatchChannelKeyframeMoveResult<TimelineKeyframe | TimelineCameraKeyframe> | null {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return applyBatchChannelKeyframesWithAdapter(adapter, clip, targets, toleranceMs);
}

export function batchRemoveClipChannelKeyframes(
  clip: TimelineResourceClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): { keyframes: TimelineKeyframe[]; removedCount: number } | null;
export function batchRemoveClipChannelKeyframes(
  clip: TimelineCameraClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): { keyframes: TimelineCameraKeyframe[]; removedCount: number } | null;
export function batchRemoveClipChannelKeyframes(
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): { keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>; removedCount: number } | null;
export function batchRemoveClipChannelKeyframes(
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeChannelSelectionEntry>
): { keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>; removedCount: number } | null {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return batchRemoveChannelKeyframesWithAdapter(adapter, clip, entries);
}

export function moveClipChannelKeyframe(
  clip: TimelineResourceClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TimelineKeyframe> | null;
export function moveClipChannelKeyframe(
  clip: TimelineCameraClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TimelineCameraKeyframe> | null;
export function moveClipChannelKeyframe(
  clip: TimelineClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TimelineKeyframe | TimelineCameraKeyframe> | null;
export function moveClipChannelKeyframe(
  clip: TimelineClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TimelineKeyframe | TimelineCameraKeyframe> | null {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return moveChannelKeyframeWithAdapter(adapter, clip, keyframeId, channel, nextTimeMs, toleranceMs);
}

export function removeClipChannelKeyframe(
  clip: TimelineResourceClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: TimelineKeyframe[]; removedWholeKeyframe: boolean } | null;
export function removeClipChannelKeyframe(
  clip: TimelineCameraClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: TimelineCameraKeyframe[]; removedWholeKeyframe: boolean } | null;
export function removeClipChannelKeyframe(
  clip: TimelineClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>; removedWholeKeyframe: boolean } | null;
export function removeClipChannelKeyframe(
  clip: TimelineClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>; removedWholeKeyframe: boolean } | null {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  return removeChannelKeyframeWithAdapter(adapter, clip, keyframeId, channel);
}

/** 在指定局部时刻为单个通道采样当前有效值，用于点击通道菱形按钮无跳变打关键帧。 */
export function snapshotChannelPropertiesAtTime(
  clip: TimelineClip,
  channel: PropertyKeyframeChannelId,
  localTimeMs: number,
  options: KeyframeClipContext = {}
): TimelineKeyframeProperties | CameraTransformProperties {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return {};
  return adapter.snapshotChannelAtTime(clip, channel, localTimeMs, options);
}

/** 在单个属性通道内查找游标前/后的相邻关键帧（包含基础关键帧）。 */
export const findAdjacentChannelKeyframe = (
  clip: TimelineClip,
  channel: PropertyKeyframeChannelId,
  currentLocalTimeMs: number,
  direction: -1 | 1,
  toleranceMs: number
): { id: string; timeMs: number } | null => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;
  const baseTimeMs = adapter.getBaseTimeMs(clip);
  const points: Array<{ id: string; timeMs: number }> = [
    { id: BASE_KEYFRAME_ID, timeMs: baseTimeMs },
    ...getClipChannelKeyframes(clip, channel).map((kf) => ({ id: kf.id, timeMs: kf.timeMs }))
  ].sort((a, b) => a.timeMs - b.timeMs);

  const now = roundKeyframeTime(currentLocalTimeMs);
  if (direction < 0) {
    for (let i = points.length - 1; i >= 0; i -= 1) {
      if (points[i]!.timeMs < now - toleranceMs) return points[i]!;
    }
    return null;
  }

  for (let i = 0; i < points.length; i += 1) {
    if (points[i]!.timeMs > now + toleranceMs) return points[i]!;
  }
  return null;
};

/** 格式化单通道关键帧属性值摘要，供时间轴 tooltip 与属性列表展示。 */
export const formatChannelKeyframeSummary = (
  properties: TimelineKeyframeProperties | CameraTransformProperties | Record<string, unknown> | undefined,
  clipOrKind: TimelineClip | "resource" | "camera",
  channel: PropertyKeyframeChannelId
): string => {
  const picked = pickChannelPropertiesFromKeys(
    properties as Record<string, unknown> | undefined,
    getChannelPropertyKeys(clipOrKind, channel)
  );
  const entries = Object.entries(picked).filter(([, value]) => value !== undefined && value !== null);
  if (entries.length === 0) return "";
  return entries
    .map(([key, value]) => {
      if (typeof value === "number") {
        const rounded = Number(value.toFixed(2));
        if (key === "rotateX" || key === "rotateY" || key === "rotateZ" || key === "fov") {
          return `${key}: ${rounded}°`;
        }
        return `${key}: ${rounded}`;
      }
      return `${key}: ${String(value)}`;
    })
    .join(", ");
};

export interface KeyframeClipboardEntry<
  TProps extends object = TimelineKeyframeProperties | CameraTransformProperties
> {
  relativeTimeMs: number;
  channels: PropertyKeyframeChannelId[];
  properties: TProps;
  interpolation: KeyframeInterpolation;
  easing?: string;
}

export type PasteClipKeyframesResult<TKeyframe> =
  | {
      ok: true;
      keyframes: TKeyframe[];
      pastedKeyframes: TKeyframe[];
      selectedEntries: KeyframeChannelSelectionEntry[];
    }
  | {
      ok: false;
      reason: "empty" | "incompatible" | "easing-conflict";
    };

export type ReverseClipKeyframesResult<TKeyframe> =
  | {
      ok: true;
      keyframes: TKeyframe[];
      selectedEntries: KeyframeChannelSelectionEntry[];
    }
  | {
      ok: false;
      reason: "insufficient-keyframes" | "easing-conflict";
    };

/**
 * 从单片段提取通道级或整帧级关键帧剪贴板载荷（按时间升序，首项 `relativeTimeMs === 0`）。
 * 当传入 `entries` 时仅提取所选通道的属性子集；否则提取 `keyframeId` 所在非基态整帧。
 */
export function extractClipKeyframeClipboardEntries(
  clip: TimelineClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    keyframeId?: string | null;
  }
): KeyframeClipboardEntry[] | null {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;

  if (options.entries && options.entries.length > 0) {
    const resolved = resolveSelectionEntries(adapter, clip, options.entries);
    if (!resolved.length) return null;

    const channelsByKfId = new Map<string, Set<PropertyKeyframeChannelId>>();
    for (const item of resolved) {
      let set = channelsByKfId.get(item.keyframe.id);
      if (!set) {
        set = new Set();
        channelsByKfId.set(item.keyframe.id, set);
      }
      set.add(item.channel);
    }

    const orderedFrames = adapter.getKeyframes(clip).filter((kf) => channelsByKfId.has(kf.id));
    if (!orderedFrames.length) return null;
    const minTimeMs = Math.min(...orderedFrames.map((kf) => kf.timeMs));

    const extracted: KeyframeClipboardEntry[] = [];
    for (const kf of orderedFrames) {
      const selectedChannels = channelsByKfId.get(kf.id)!;
      const keysToPick: string[] = [];
      const channels: PropertyKeyframeChannelId[] = [];
      for (const ch of PROPERTY_KEYFRAME_CHANNEL_IDS) {
        if (!selectedChannels.has(ch)) continue;
        channels.push(ch);
        keysToPick.push(...adapter.getChannelPropertyKeys(ch, clip));
      }
      const picked = adapter.pickProperties(pickChannelPropertiesFromKeys(kf.properties, keysToPick));
      if (Object.keys(picked).length === 0) continue;
      extracted.push({
        relativeTimeMs: roundKeyframeTime(Math.max(0, kf.timeMs - minTimeMs)),
        channels,
        properties: JSON.parse(JSON.stringify(picked)) as TimelineKeyframeProperties | CameraTransformProperties,
        interpolation: kf.interpolation ?? "linear",
        ...(kf.easing ? { easing: kf.easing } : {})
      });
    }
    return extracted.length > 0 ? extracted : null;
  }

  const kfId = options.keyframeId;
  if (!kfId || kfId === BASE_KEYFRAME_ID) return null;
  const keyframe = adapter.getKeyframes(clip).find((item) => item.id === kfId);
  if (!keyframe) return null;

  const picked = adapter.pickProperties({ ...keyframe.properties });
  const channels = PROPERTY_KEYFRAME_CHANNEL_IDS.filter((ch) => keyframeHasChannel(picked, clip, ch));
  return [
    {
      relativeTimeMs: 0,
      channels,
      properties: JSON.parse(JSON.stringify(picked)) as TimelineKeyframeProperties | CameraTransformProperties,
      interpolation: keyframe.interpolation ?? "linear",
      ...(keyframe.easing ? { easing: keyframe.easing } : {})
    }
  ];
}

interface UnifiedPrePastePoint {
  id: string;
  timeMs: number;
  isBase: boolean;
  interpolation: KeyframeInterpolation;
  easing?: string;
  properties: Record<string, unknown>;
}

interface PrePasteTimelineModel {
  points: UnifiedPrePastePoint[];
  continuousKeys: readonly string[];
  sampleAt: (localTimeMs: number) => Record<string, unknown>;
  interpolateProperty: (key: string, from: unknown, to: unknown, progress: number) => unknown;
}

const canonicalTransition = (interpolation?: KeyframeInterpolation, easing?: string) => {
  const interp: KeyframeInterpolation = interpolation === "step" ? "step" : "linear";
  const eas = interp === "step" ? "linear" : (canonicalizeEasing(easing) ?? "linear");
  return {
    interp,
    eas,
    isPureLinear: interp === "linear" && eas === "linear"
  };
};

const buildPrePasteTimelineModel = (
  clip: TimelineClip,
  options: { resource?: AnyDanmu; reference?: KeyframeReferenceSize }
): PrePasteTimelineModel | null => {
  if (clip.kind === "camera") {
    const rawPoints = getCameraKeyframeTimelinePoints(clip);
    return {
      points: rawPoints.map((pt) => ({
        id: pt.id,
        timeMs: pt.timeMs,
        isBase: pt.isBase,
        interpolation: pt.interpolation,
        easing: pt.easing,
        properties: { ...pt.properties }
      })),
      continuousKeys: CAMERA_TRANSFORM_KEYS,
      sampleAt: (localTimeMs) => ({ ...getEffectiveCameraTransformAtTime(clip, localTimeMs) }),
      interpolateProperty: (_key, from, to, progress) => {
        const a = typeof from === "number" ? from : 0;
        const b = typeof to === "number" ? to : a;
        return a + (b - a) * progress;
      }
    };
  }

  if (clip.kind === "resource") {
    const resource = options.resource;
    if (!resource) return null;
    const resolvedResource = resolveDanmuDefaults({
      ...resource,
      ...clip.overrides,
      id: resource.id,
      type: resource.type
    } as AnyDanmu);
    const rawPoints = getKeyframeTimelinePoints(resolvedResource, clip);
    const continuousKeys: string[] = ANIMATABLE_KEYS_BY_TYPE[resource.type].filter(
      (key) => key === "color" || NUMERIC_INTERPOLATION_KEYS.has(key)
    );
    if (clip.threeD) {
      continuousKeys.push("z");
    }
    return {
      points: rawPoints.map((pt) => ({
        id: pt.id,
        timeMs: pt.timeMs,
        isBase: pt.isBase,
        interpolation: pt.interpolation,
        easing: pt.easing,
        properties: {
          ...pt.properties,
          ...(clip.threeD ? { z: evaluateClipZAtTime(clip, pt.timeMs) } : {})
        }
      })),
      continuousKeys,
      sampleAt: (localTimeMs) => ({
        ...getEffectiveKeyframePropertiesAtTime(resolvedResource, clip, localTimeMs, options.reference),
        ...(clip.threeD ? { z: evaluateClipZAtTime(clip, localTimeMs) } : {})
      }),
      interpolateProperty: (key, from, to, progress) => {
        if (key === "z") {
          const a = typeof from === "number" ? from : 0;
          const b = typeof to === "number" ? to : a;
          return a + (b - a) * progress;
        }
        return interpolateValue(key as AnimatableKey, from, to, progress, options.reference);
      }
    };
  }

  return null;
};

/**
 * 将剪贴板关键帧序列原子贴入单个目标片段：
 * 1. 按目标片段类型过滤属性，全部不兼容时返回 `incompatible`；
 * 2. 由于共享单条 `clip.keyframes` 分段时间线，粘贴前预检所有未选连续通道在目标时刻的过渡状态：
 *    - 若未选连续通道正在执行非 `linear` 缓动，或新贴入帧自身为非 `linear` / `step` 且横跨未选通道过渡段，
 *      或撞上既有帧但两侧需要的缓动不一致，则报 `easing-conflict` 并整批零写入中止；
 *    - 若双方均为线性过渡，则从粘贴前时间线精确采样未选动画通道的中间值一并写入，保证未选通道在任意时刻求值不变。
 */
export function pasteClipKeyframeClipboardEntries(
  clip: TimelineResourceClip,
  entries: ReadonlyArray<KeyframeClipboardEntry>,
  anchorLocalTimeMs: number,
  options: {
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
    clampAnchor?: boolean;
  }
): PasteClipKeyframesResult<TimelineKeyframe>;
export function pasteClipKeyframeClipboardEntries(
  clip: TimelineCameraClip,
  entries: ReadonlyArray<KeyframeClipboardEntry>,
  anchorLocalTimeMs: number,
  options: {
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
    clampAnchor?: boolean;
  }
): PasteClipKeyframesResult<TimelineCameraKeyframe>;
export function pasteClipKeyframeClipboardEntries(
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeClipboardEntry>,
  anchorLocalTimeMs: number,
  options: {
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
    clampAnchor?: boolean;
  }
): PasteClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe>;
export function pasteClipKeyframeClipboardEntries(
  clip: TimelineClip,
  entries: ReadonlyArray<KeyframeClipboardEntry>,
  anchorLocalTimeMs: number,
  options: {
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
    clampAnchor?: boolean;
  }
): PasteClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe> {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter || !entries.length) {
    return { ok: false, reason: "empty" };
  }
  const model = buildPrePasteTimelineModel(clip, options);
  if (!model) {
    return { ok: false, reason: "incompatible" };
  }

  const anchorTime =
    options.clampAnchor === false
      ? roundKeyframeTime(anchorLocalTimeMs)
      : clampKeyframeTime(anchorLocalTimeMs, clip.duration);
  const baseTimeMs = adapter.getBaseTimeMs(clip);

  interface PlannedPasteFrame {
    targetTimeMs: number;
    pastedProps: Record<string, unknown>;
    sampledUnselectedProps: Record<string, unknown>;
    interpolation: KeyframeInterpolation;
    easing?: string;
    matchedExistingId: string | null;
  }

  const plannedByTime = new Map<number, PlannedPasteFrame>();
  const orderedEntries = [...entries].sort((a, b) => a.relativeTimeMs - b.relativeTimeMs);

  for (const entry of orderedEntries) {
    const filtered =
      clip.kind === "resource"
        ? (pickKeyframePropertiesForResource(
            options.resource!,
            entry.properties as TimelineKeyframeProperties
          ) as Record<string, unknown>)
        : (pickCameraTransformProperties(entry.properties as CameraTransformProperties) as Record<string, unknown>);
    if (Object.keys(filtered).length === 0) continue;

    const targetTimeMs = resolveSafeMovedTime(
      clip.startTime,
      clip.duration,
      baseTimeMs,
      anchorTime + entry.relativeTimeMs
    );
    const existingPlanned = plannedByTime.get(targetTimeMs);
    if (existingPlanned) {
      existingPlanned.pastedProps = { ...existingPlanned.pastedProps, ...filtered };
      existingPlanned.interpolation = entry.interpolation ?? "linear";
      if (entry.easing && entry.easing !== "linear") existingPlanned.easing = entry.easing;
      else delete existingPlanned.easing;
    } else {
      plannedByTime.set(targetTimeMs, {
        targetTimeMs,
        pastedProps: { ...filtered },
        sampledUnselectedProps: {},
        interpolation: entry.interpolation ?? "linear",
        ...(entry.easing && entry.easing !== "linear" ? { easing: entry.easing } : {}),
        matchedExistingId: null
      });
    }
  }

  const plannedFrames = [...plannedByTime.values()].sort((a, b) => a.targetTimeMs - b.targetTimeMs);
  if (!plannedFrames.length) {
    return { ok: false, reason: "incompatible" };
  }

  const batchPastedKeys = new Set<string>();
  for (const frame of plannedFrames) {
    for (const key of Object.keys(frame.pastedProps)) {
      batchPastedKeys.add(key);
    }
  }

  const stationaryList = adapter.getKeyframes(clip).map((kf) => ({
    ...kf,
    properties: { ...kf.properties }
  }));

  // 双向最近邻容差匹配：防止高密度多帧粘贴互相抢占静止帧；若静止帧含未选通道属性且非同刻，不拖拽静止帧时刻。
  for (const frame of plannedFrames) {
    let bestCand: (typeof stationaryList)[number] | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const cand of stationaryList) {
      const dist = Math.abs(cand.timeMs - frame.targetTimeMs);
      if (dist > options.toleranceMs) continue;
      if (dist < bestDist) {
        bestDist = dist;
        bestCand = cand;
      }
    }
    if (!bestCand) continue;
    const candHasUnselectedProps = Object.keys(bestCand.properties as Record<string, unknown>).some(
      (key) => !batchPastedKeys.has(key)
    );
    if (candHasUnselectedProps && Math.abs(bestCand.timeMs - frame.targetTimeMs) > 1e-6) {
      continue;
    }
    const closerOtherFrame = plannedFrames.some(
      (other) => other !== frame && Math.abs(other.targetTimeMs - bestCand!.timeMs) < bestDist - 1e-9
    );
    if (!closerOtherFrame) {
      frame.matchedExistingId = bestCand.id;
    }
  }

  // 第一阶段预检：检查每个贴入时刻对未选连续通道的影响（全量通过后才修改，否则整批零写入退出）
  for (const frame of plannedFrames) {
    const frameTrans = canonicalTransition(frame.interpolation, frame.easing);

    if (frame.matchedExistingId) {
      const ptIdx = model.points.findIndex((pt) => pt.id === frame.matchedExistingId);
      if (ptIdx > 0) {
        const prevPt = model.points[ptIdx - 1]!;
        const currPt = model.points[ptIdx]!;
        const hasUnselectedTransition = model.continuousKeys.some(
          (key) => !batchPastedKeys.has(key) && !Object.is(prevPt.properties[key], currPt.properties[key])
        );
        if (hasUnselectedTransition && currPt.interpolation !== "step") {
          const existTrans = canonicalTransition(currPt.interpolation, currPt.easing);
          if (existTrans.interp !== frameTrans.interp || existTrans.eas !== frameTrans.eas) {
            return { ok: false, reason: "easing-conflict" };
          }
        }
      }
      continue;
    }

    // 新插入关键帧：查找严格包裹 `frame.targetTimeMs` 的既有时间轴区间 `[P_a, P_{a+1}]`
    let enclosingStart: UnifiedPrePastePoint | null = null;
    let enclosingEnd: UnifiedPrePastePoint | null = null;
    for (let idx = 0; idx + 1 < model.points.length; idx += 1) {
      const left = model.points[idx]!;
      const right = model.points[idx + 1]!;
      if (left.timeMs < frame.targetTimeMs && frame.targetTimeMs < right.timeMs) {
        enclosingStart = left;
        enclosingEnd = right;
        break;
      }
    }

    if (enclosingStart && enclosingEnd) {
      const changingUnselectedKeys = model.continuousKeys.filter(
        (key) =>
          !batchPastedKeys.has(key) &&
          !Object.is(enclosingStart!.properties[key], enclosingEnd!.properties[key])
      );
      if (changingUnselectedKeys.length > 0 && enclosingEnd.interpolation !== "step") {
        const segTrans = canonicalTransition(enclosingEnd.interpolation, enclosingEnd.easing);
        if (!segTrans.isPureLinear || !frameTrans.isPureLinear) {
          return { ok: false, reason: "easing-conflict" };
        }
        try {
          const sampled = model.sampleAt(frame.targetTimeMs);
          for (const key of changingUnselectedKeys) {
            if (sampled[key] !== undefined) {
              frame.sampledUnselectedProps[key] = sampled[key];
            }
          }
        } catch {
          return { ok: false, reason: "easing-conflict" };
        }
      }
    }
  }

  // 第二阶段预检：检查落在相邻两个贴入帧之间的未匹配静止关键帧，防止静止帧反向截断新贴入曲线
  const matchedStationaryIds = new Set(
    plannedFrames.map((f) => f.matchedExistingId).filter((id): id is string => id !== null)
  );
  const midStationarySamples = new Map<string, Record<string, unknown>>();
  if (plannedFrames.length >= 2) {
    let runningPastedState: Record<string, unknown> = {
      ...model.sampleAt(plannedFrames[0]!.targetTimeMs),
      ...plannedFrames[0]!.pastedProps
    };
    for (let idx = 1; idx < plannedFrames.length; idx += 1) {
      const prevF = plannedFrames[idx - 1]!;
      const currF = plannedFrames[idx]!;
      const nextPastedState: Record<string, unknown> = {
        ...runningPastedState,
        ...currF.pastedProps
      };
      const span = currF.targetTimeMs - prevF.targetTimeMs;
      if (span > 0) {
        const changingPastedContinuous = model.continuousKeys.filter(
          (key) =>
            batchPastedKeys.has(key) && !Object.is(runningPastedState[key], nextPastedState[key])
        );
        if (changingPastedContinuous.length > 0) {
          const currTrans = canonicalTransition(currF.interpolation, currF.easing);
          for (const stat of stationaryList) {
            if (matchedStationaryIds.has(stat.id)) continue;
            if (stat.timeMs <= prevF.targetTimeMs || stat.timeMs >= currF.targetTimeMs) continue;
            const statTrans = canonicalTransition(stat.interpolation, stat.easing);
            if (currF.interpolation !== "step") {
              if (!currTrans.isPureLinear || !statTrans.isPureLinear) {
                return { ok: false, reason: "easing-conflict" };
              }
              const progress = (stat.timeMs - prevF.targetTimeMs) / span;
              const patch = midStationarySamples.get(stat.id) ?? {};
              try {
                for (const key of changingPastedContinuous) {
                  const statProps = stat.properties as Record<string, unknown>;
                  if (statProps[key] === undefined) {
                    patch[key] = model.interpolateProperty(
                      key,
                      runningPastedState[key],
                      nextPastedState[key],
                      progress
                    );
                  }
                }
              } catch {
                return { ok: false, reason: "easing-conflict" };
              }
              midStationarySamples.set(stat.id, patch);
            }
          }
        }
      }
      runningPastedState = nextPastedState;
    }
  }

  // 第三阶段：所有冲突检查通过，单次构造最终关键帧数组与新选区
  const stationaryById = new Map(stationaryList.map((kf) => [kf.id, kf] as const));
  for (const [statId, patch] of midStationarySamples) {
    const target = stationaryById.get(statId);
    if (target) {
      target.properties = adapter.pickProperties({
        ...target.properties,
        ...patch
      });
    }
  }

  const pastedKeyframes: Array<TimelineKeyframe | TimelineCameraKeyframe> = [];
  const selectedRaw: Array<{ keyframeId: string; channel: PropertyKeyframeChannelId }> = [];

  for (const frame of plannedFrames) {
    const combinedProps = adapter.pickProperties({
      ...frame.sampledUnselectedProps,
      ...frame.pastedProps
    });
    let writtenFrame: TimelineKeyframe | TimelineCameraKeyframe;

    if (frame.matchedExistingId) {
      const existing = stationaryById.get(frame.matchedExistingId)!;
      existing.timeMs = frame.targetTimeMs;
      existing.properties = adapter.pickProperties({
        ...existing.properties,
        ...combinedProps
      });
      existing.interpolation = frame.interpolation;
      if (frame.easing && frame.easing !== "linear") existing.easing = frame.easing;
      else delete existing.easing;
      writtenFrame = existing as TimelineKeyframe | TimelineCameraKeyframe;
    } else {
      const created = adapter.createKeyframe({
        id: adapter.createKeyframeId(),
        timeMs: frame.targetTimeMs,
        interpolation: frame.interpolation,
        ...(frame.easing && frame.easing !== "linear" ? { easing: frame.easing } : {}),
        properties: combinedProps
      }) as TimelineKeyframe | TimelineCameraKeyframe;
      stationaryList.push(created);
      writtenFrame = created;
    }

    pastedKeyframes.push(writtenFrame);
    for (const ch of PROPERTY_KEYFRAME_CHANNEL_IDS) {
      if (keyframeHasChannel(frame.pastedProps, clip, ch)) {
        selectedRaw.push({ keyframeId: writtenFrame.id, channel: ch });
      }
    }
  }

  const normalized = adapter.normalizeKeyframes(stationaryList) as Array<
    TimelineKeyframe | TimelineCameraKeyframe
  >;
  const normalizedById = new Map(normalized.map((kf) => [kf.id, kf] as const));
  const resolvedPasted = pastedKeyframes.map((kf) => normalizedById.get(kf.id) ?? kf);

  const selectedEntries: KeyframeChannelSelectionEntry[] = [];
  const seenSel = new Set<string>();
  for (const item of selectedRaw) {
    const token = `${item.keyframeId}::${item.channel}`;
    if (seenSel.has(token)) continue;
    seenSel.add(token);
    selectedEntries.push(item);
  }

  return {
    ok: true,
    keyframes: normalized,
    pastedKeyframes: resolvedPasted,
    selectedEntries
  };
}

const collectCandidateReverseEntries = (
  clip: TimelineClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
  } = {}
): KeyframeChannelSelectionEntry[] => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return [];

  if (options.entries && options.entries.length > 0) {
    const resolved = resolveSelectionEntries(adapter, clip, options.entries);
    const distinctTimes = new Set(resolved.map((item) => item.sourceTimeMs));
    if (distinctTimes.size >= 2) {
      return resolved.map((item) => ({ keyframeId: item.keyframe.id, channel: item.channel }));
    }
  }

  if (options.channel) {
    return getClipChannelKeyframes(clip, options.channel).map((kf) => ({
      keyframeId: kf.id,
      channel: options.channel!
    }));
  }

  const all: KeyframeChannelSelectionEntry[] = [];
  for (const kf of adapter.getKeyframes(clip)) {
    for (const ch of PROPERTY_KEYFRAME_CHANNEL_IDS) {
      if (keyframeHasChannel(kf.properties, clip, ch)) {
        all.push({ keyframeId: kf.id, channel: ch });
      }
    }
  }
  return all;
};

/** 判断指定片段（在给定多选或通道筛选上下文下）是否存在至少 2 个不同时刻的非基态关键帧可供时间反转。 */
export const canReverseClipKeyframes = (
  clip: TimelineClip | null | undefined,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
  } = {}
): boolean => {
  if (!clip) return false;
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return false;
  const candidates = collectCandidateReverseEntries(clip, options);
  const resolved = resolveSelectionEntries(adapter, clip, candidates);
  const distinctTimes = new Set(resolved.map((item) => item.sourceTimeMs));
  return distinctTimes.size >= 2;
};

/**
 * 关键帧时间反转（Reverse Keyframes）：
 * - 针对所选多帧（或当前通道/整片段非基态关键帧，须含至少 2 个不同时间戳），在 `[tMin, tMax]` 上对称镜像时间与有效属性快照；
 * - 将过渡段原本进入终点帧的 `interpolation` 与 `easing`（经 `reverseEasing` `[1 - x2, 1 - y2, 1 - x1, 1 - y1]` 反转）映射到反转后的目标帧；
 * - 基态关键帧不参与改写与删除，未选通道保持原位且经 `pasteClipKeyframeClipboardEntries` 校验缓动冲突与采样保护。
 */
export function reverseClipKeyframes(
  clip: TimelineResourceClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
  }
): ReverseClipKeyframesResult<TimelineKeyframe>;
export function reverseClipKeyframes(
  clip: TimelineCameraClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
  }
): ReverseClipKeyframesResult<TimelineCameraKeyframe>;
export function reverseClipKeyframes(
  clip: TimelineClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
  }
): ReverseClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe>;
export function reverseClipKeyframes(
  clip: TimelineClip,
  options: {
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
    channel?: PropertyKeyframeChannelId | null;
    toleranceMs: number;
    resource?: AnyDanmu;
    reference?: KeyframeReferenceSize;
  }
): ReverseClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe> {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return { ok: false, reason: "insufficient-keyframes" };

  const candidates = collectCandidateReverseEntries(clip, options);
  const resolved = resolveSelectionEntries(adapter, clip, candidates);
  const distinctTimes = [...new Set(resolved.map((item) => item.sourceTimeMs))].sort((a, b) => a - b);
  if (distinctTimes.length < 2) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  const model = buildPrePasteTimelineModel(clip, options);
  if (!model) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  // 仅收集参与反转的通道中实际显式出现过的属性键，避免向 style 等多属性通道注入未动画字段（如 content/fontSize）
  const relevantKeys = new Set<string>();
  for (const item of resolved) {
    const channelKeys = adapter.getChannelPropertyKeys(item.channel, clip);
    const props = item.keyframe.properties as Record<string, unknown>;
    for (const key of channelKeys) {
      if (props[key] !== undefined) relevantKeys.add(key);
    }
  }
  if (relevantKeys.size === 0) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  const keyframesByTime = new Map<number, (typeof resolved)[number]["keyframe"]>();
  for (const item of resolved) {
    if (!keyframesByTime.has(item.sourceTimeMs)) {
      keyframesByTime.set(item.sourceTimeMs, item.keyframe);
    }
  }

  interface SourceSnapshot {
    timeMs: number;
    properties: Record<string, unknown>;
    interpolation: KeyframeInterpolation;
    easing?: string;
  }

  const sourceSnapshots: SourceSnapshot[] = [];
  for (const t of distinctTimes) {
    const kf = keyframesByTime.get(t)!;
    let sampled: Record<string, unknown>;
    try {
      sampled = model.sampleAt(t);
    } catch {
      return { ok: false, reason: "easing-conflict" };
    }
    const picked: Record<string, unknown> = {};
    for (const key of relevantKeys) {
      if (sampled[key] !== undefined) picked[key] = sampled[key];
    }
    sourceSnapshots.push({
      timeMs: t,
      properties: picked,
      interpolation: kf.interpolation ?? "linear",
      ...(kf.easing ? { easing: kf.easing } : {})
    });
  }

  const tMin = distinctTimes[0]!;
  const tMax = distinctTimes[distinctTimes.length - 1]!;
  const count = sourceSnapshots.length;

  const reversedEntries: KeyframeClipboardEntry[] = [];
  for (let j = 0; j < count; j += 1) {
    const propSrc = sourceSnapshots[count - 1 - j]!;
    const mirroredTimeMs = roundKeyframeTime(tMin + tMax - propSrc.timeMs);
    const relativeTimeMs = roundKeyframeTime(mirroredTimeMs - tMin);
    const transitionSrc = j === 0 ? sourceSnapshots[0]! : sourceSnapshots[count - j]!;
    const interpolation = transitionSrc.interpolation;
    const easing =
      interpolation === "step"
        ? undefined
        : j === 0
          ? transitionSrc.easing
          : reverseEasing(transitionSrc.easing);
    const channels = PROPERTY_KEYFRAME_CHANNEL_IDS.filter((ch) =>
      keyframeHasChannel(propSrc.properties, clip, ch)
    );
    reversedEntries.push({
      relativeTimeMs,
      channels,
      properties: propSrc.properties as TimelineKeyframeProperties | CameraTransformProperties,
      interpolation,
      ...(easing ? { easing } : {})
    });
  }

  const removed = batchRemoveChannelKeyframesWithAdapter(
    adapter,
    clip,
    resolved.map((item) => ({ keyframeId: item.keyframe.id, channel: item.channel }))
  );
  if (!removed) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  const strippedClip = {
    ...clip,
    keyframes: removed.keyframes
  } as TimelineClip;

  const pasted = pasteClipKeyframeClipboardEntries(strippedClip, reversedEntries, tMin, {
    toleranceMs: options.toleranceMs,
    resource: options.resource,
    reference: options.reference,
    clampAnchor: false
  });
  if (!pasted.ok) {
    return { ok: false, reason: "easing-conflict" };
  }

  return {
    ok: true,
    keyframes: pasted.keyframes,
    selectedEntries: pasted.selectedEntries
  };
}

export type KeyframeEasingMode = (typeof EASING_PRESETS)[number] | "step" | "steps" | "custom";

export interface KeyframeEasingPatch {
  interpolation?: KeyframeInterpolation;
  easing?: string;
}

export interface BatchEasingTarget {
  clip: TimelineResourceClip | TimelineCameraClip;
  track: TimelineTrack;
  parentTrack?: TimelineTrack;
  keyframe: TimelineKeyframe | TimelineCameraKeyframe;
}

export interface BatchEasingTargetsResolution {
  editable: BatchEasingTarget[];
  lockedCount: number;
  skippedBaseCount: number;
  missingCount: number;
  resourceCount: number;
  cameraCount: number;
  hasCamera: boolean;
  supportsFullEasing: boolean;
}

export interface BatchKeyframeEasingSummary {
  editableCount: number;
  resourceCount: number;
  cameraCount: number;
  hasCamera: boolean;
  supportsFullEasing: boolean;
  isMixed: boolean;
  mode: KeyframeEasingMode | "mixed";
  canonicalEasing: string | null;
  cubicBezier: CubicBezierPoints;
  steps: StepsEasing;
  quickCurveId: string | null;
}

export interface BatchUpdateKeyframesEasingResult {
  updatedCount: number;
  resourceUpdatedCount: number;
  cameraUpdatedCount: number;
  skippedLockedCount: number;
  skippedBaseCount: number;
  skippedCameraUnsupportedCount: number;
}

const EASING_PRESET_SET: ReadonlySet<string> = new Set(EASING_PRESETS);
const DEFAULT_BATCH_CUBIC_BEZIER: CubicBezierPoints = [0.25, 0.1, 0.25, 1];
const DEFAULT_BATCH_STEPS_EASING: StepsEasing = { count: 4, position: "end" };

/**
 * 从 `KeyframeSelectionKey[]` 解析去重后的可编辑关键帧目标：
 * - 同一关键帧的多通道选区按 `(clipId, keyframeId)` 去重；
 * - 自动过滤只读基准关键帧（`BASE_KEYFRAME_ID` / `CAMERA_BASE_KEYFRAME_ID`）与锁定轨道关键帧。
 */
export const resolveBatchEasingTargets = (
  tracks: TimelineTrack[],
  keys: ReadonlyArray<KeyframeSelectionKey>,
  options: { scopeLocked?: boolean } = {}
): BatchEasingTargetsResolution => {
  const editable: BatchEasingTarget[] = [];
  const seenEditable = new Set<string>();
  const seenSkipped = new Set<string>();
  let lockedCount = 0;
  let skippedBaseCount = 0;
  let missingCount = 0;
  let resourceCount = 0;
  let cameraCount = 0;

  for (const key of keys) {
    if (!key.clipId || !key.keyframeId) continue;
    const token = `${key.clipId}::${key.keyframeId}`;
    if (key.keyframeId === BASE_KEYFRAME_ID || key.keyframeId === CAMERA_BASE_KEYFRAME_ID) {
      if (!seenSkipped.has(token)) {
        seenSkipped.add(token);
        skippedBaseCount += 1;
      }
      continue;
    }
    if (seenEditable.has(token) || seenSkipped.has(token)) continue;

    const location = findClipLocation(tracks, key.clipId);
    if (!location || (location.clip.kind !== "resource" && location.clip.kind !== "camera")) {
      seenSkipped.add(token);
      missingCount += 1;
      continue;
    }
    const keyframe = (location.clip.keyframes ?? []).find((item) => item.id === key.keyframeId);
    if (!keyframe) {
      seenSkipped.add(token);
      missingCount += 1;
      continue;
    }
    if (options.scopeLocked || location.track.locked || location.parentTrack?.locked) {
      seenSkipped.add(token);
      lockedCount += 1;
      continue;
    }

    seenEditable.add(token);
    editable.push({
      clip: location.clip,
      track: location.track,
      ...(location.parentTrack ? { parentTrack: location.parentTrack } : {}),
      keyframe
    });
    if (location.clip.kind === "camera") cameraCount += 1;
    else resourceCount += 1;
  }

  return {
    editable,
    lockedCount,
    skippedBaseCount,
    missingCount,
    resourceCount,
    cameraCount,
    hasCamera: cameraCount > 0,
    supportsFullEasing: editable.length > 0
  };
};

const resolveSingleTargetEasing = (
  target: BatchEasingTarget
): { mode: KeyframeEasingMode; canonical: string } => {
  if (target.keyframe.interpolation === "step") {
    return { mode: "step", canonical: "step" };
  }
  const raw = target.keyframe.easing;
  if (isDefaultLinearEasing(raw)) {
    return { mode: "linear", canonical: "linear" };
  }
  const canonical = canonicalizeEasing(raw);
  if (!canonical || canonical === "linear") {
    return { mode: "linear", canonical: "linear" };
  }
  if (EASING_PRESET_SET.has(canonical)) {
    return { mode: canonical as EasingPreset, canonical };
  }
  if (parseStepsEasing(canonical)) {
    return { mode: "steps", canonical };
  }
  if (parseCubicBezier(canonical)) {
    return { mode: "custom", canonical };
  }
  return { mode: "linear", canonical: "linear" };
};

/** 汇总已解析关键帧列表的插值/缓动一致性与混合状态。 */
export const summarizeBatchKeyframeEasing = (
  targets: ReadonlyArray<BatchEasingTarget>
): BatchKeyframeEasingSummary => {
  let resourceCount = 0;
  let cameraCount = 0;
  for (const target of targets) {
    if (target.clip.kind === "camera") cameraCount += 1;
    else resourceCount += 1;
  }
  const hasCamera = cameraCount > 0;
  const supportsFullEasing = targets.length > 0;

  if (targets.length === 0) {
    return {
      editableCount: 0,
      resourceCount: 0,
      cameraCount: 0,
      hasCamera: false,
      supportsFullEasing: false,
      isMixed: false,
      mode: "linear",
      canonicalEasing: "linear",
      cubicBezier: DEFAULT_BATCH_CUBIC_BEZIER,
      steps: DEFAULT_BATCH_STEPS_EASING,
      quickCurveId: null
    };
  }

  const first = resolveSingleTargetEasing(targets[0]!);
  const isMixed = targets.slice(1).some((item) => resolveSingleTargetEasing(item).canonical !== first.canonical);
  if (isMixed) {
    return {
      editableCount: targets.length,
      resourceCount,
      cameraCount,
      hasCamera,
      supportsFullEasing,
      isMixed: true,
      mode: "mixed",
      canonicalEasing: null,
      cubicBezier: DEFAULT_BATCH_CUBIC_BEZIER,
      steps: DEFAULT_BATCH_STEPS_EASING,
      quickCurveId: null
    };
  }

  const { mode, canonical } = first;
  const cubicBezier =
    mode === "step" || mode === "steps"
      ? DEFAULT_BATCH_CUBIC_BEZIER
      : (parseCubicBezier(canonical) ?? easingToCubicBezier(canonical) ?? DEFAULT_BATCH_CUBIC_BEZIER);
  const steps = mode === "steps" ? (parseStepsEasing(canonical) ?? DEFAULT_BATCH_STEPS_EASING) : DEFAULT_BATCH_STEPS_EASING;
  const quickCurveId =
    mode === "step" || mode === "steps" || mode === "linear"
      ? null
      : (BEZIER_QUICK_CURVES.find((curve) => curve.easing === canonical)?.id ?? null);

  return {
    editableCount: targets.length,
    resourceCount,
    cameraCount,
    hasCamera,
    supportsFullEasing,
    isMixed: false,
    mode,
    canonicalEasing: canonical,
    cubicBezier,
    steps,
    quickCurveId
  };
};

/** 批量写入关键帧插值模式与标准化缓动（资源与摄像机片段均支持完整缓动曲线与 `steps(...)`）。 */
export const applyBatchKeyframesEasing = (
  tracks: TimelineTrack[],
  keys: ReadonlyArray<KeyframeSelectionKey>,
  patch: KeyframeEasingPatch,
  options: { scopeLocked?: boolean } = {}
): BatchUpdateKeyframesEasingResult => {
  const resolution = resolveBatchEasingTargets(tracks, keys, options);
  const emptyResult = (): BatchUpdateKeyframesEasingResult => ({
    updatedCount: 0,
    resourceUpdatedCount: 0,
    cameraUpdatedCount: 0,
    skippedLockedCount: resolution.lockedCount,
    skippedBaseCount: resolution.skippedBaseCount,
    skippedCameraUnsupportedCount: 0
  });

  if (patch.interpolation !== undefined && patch.interpolation !== "linear" && patch.interpolation !== "step") {
    return emptyResult();
  }
  const hasEasingProp = "easing" in patch;
  let canonicalPatchEasing: string | undefined;
  if (hasEasingProp && patch.easing !== undefined) {
    if (!isValidEasing(patch.easing)) {
      return emptyResult();
    }
    const canonical = canonicalizeEasing(patch.easing);
    if (!canonical) {
      return emptyResult();
    }
    canonicalPatchEasing = canonical;
  }
  if (patch.interpolation === undefined && !hasEasingProp) {
    return emptyResult();
  }

  let nextInterp: KeyframeInterpolation;
  let nextEasing: string | undefined;
  if (patch.interpolation === "step") {
    nextInterp = "step";
    nextEasing = undefined;
  } else if (hasEasingProp) {
    nextInterp = patch.interpolation ?? "linear";
    nextEasing = !canonicalPatchEasing || canonicalPatchEasing === "linear" ? undefined : canonicalPatchEasing;
  } else {
    nextInterp = "linear";
    nextEasing = undefined;
  }

  const dirtyClips = new Set<TimelineResourceClip | TimelineCameraClip>();
  let resourceUpdatedCount = 0;
  let cameraUpdatedCount = 0;

  for (const target of resolution.editable) {
    const kf = target.keyframe;
    if ((kf.interpolation ?? "linear") !== nextInterp || kf.easing !== nextEasing) {
      kf.interpolation = nextInterp;
      if (nextEasing === undefined) {
        delete kf.easing;
      } else {
        kf.easing = nextEasing;
      }
      dirtyClips.add(target.clip);
      if (target.clip.kind === "camera") cameraUpdatedCount += 1;
      else resourceUpdatedCount += 1;
    }
  }

  for (const clip of dirtyClips) {
    if (clip.kind === "camera") {
      clip.keyframes = normalizeCameraKeyframes(clip.keyframes);
    } else {
      clip.keyframes = normalizeKeyframes(clip.keyframes);
    }
  }

  return {
    updatedCount: resourceUpdatedCount + cameraUpdatedCount,
    resourceUpdatedCount,
    cameraUpdatedCount,
    skippedLockedCount: resolution.lockedCount,
    skippedBaseCount: resolution.skippedBaseCount,
    skippedCameraUnsupportedCount: 0
  };
};

export type KeyframeRepeatMode = "loop" | "ping-pong";

export const MAX_REPEAT_KEYFRAME_CYCLES = 256;

export interface KeyframeRepeatInspection {
  canRepeat: boolean;
  tStart: number;
  tEnd: number;
  cycleDuration: number;
  maxFillCount: number;
  keyPointCount: number;
}

export interface KeyframeRepeatOptions {
  mode?: KeyframeRepeatMode;
  count?: number;
  fillToEnd?: boolean;
  entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
  channel?: PropertyKeyframeChannelId | null;
  toleranceMs?: number;
  resource?: AnyDanmu;
  reference?: KeyframeReferenceSize;
}

export type RepeatClipKeyframesResult<TKeyframe> =
  | {
      ok: true;
      keyframes: TKeyframe[];
      addedKeyframes: TKeyframe[];
      selectedEntries: KeyframeChannelSelectionEntry[];
      appliedCount: number;
      mode: KeyframeRepeatMode;
    }
  | {
      ok: false;
      reason: "insufficient-keyframes" | "insufficient-remaining-duration" | "easing-conflict";
    };

interface ResolvedRepeatCycle {
  adapter: AnyClipKeyframeAdapter;
  baseTimeMs: number;
  includeBase: boolean;
  resolved: ResolvedSelectionEntry<AbstractKeyframeEntry<Record<string, unknown>>, Record<string, unknown>>[];
  pointTimes: number[];
  tStart: number;
  tEnd: number;
  cycleDuration: number;
  maxFillCount: number;
  relevantKeys: Set<string>;
}

const collectChannelEntries = (
  clip: TimelineClip,
  adapter: AnyClipKeyframeAdapter,
  channel?: PropertyKeyframeChannelId | null
): KeyframeChannelSelectionEntry[] => {
  if (channel) {
    return getClipChannelKeyframes(clip, channel).map((kf) => ({
      keyframeId: kf.id,
      channel
    }));
  }
  const all: KeyframeChannelSelectionEntry[] = [];
  for (const kf of adapter.getKeyframes(clip)) {
    for (const ch of PROPERTY_KEYFRAME_CHANNEL_IDS) {
      if (keyframeHasChannel(kf.properties, clip, ch)) {
        all.push({ keyframeId: kf.id, channel: ch });
      }
    }
  }
  return all;
};

const resolveRepeatCycle = (
  clip: TimelineClip,
  options: Pick<KeyframeRepeatOptions, "entries" | "channel"> = {}
): ResolvedRepeatCycle | null => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return null;

  const baseTimeMs = adapter.getBaseTimeMs(clip);
  let resolved: ResolvedSelectionEntry<AbstractKeyframeEntry<Record<string, unknown>>, Record<string, unknown>>[] = [];
  let includeBase = false;

  if (options.entries && options.entries.length > 0) {
    const explicitResolved = resolveSelectionEntries(adapter, clip, options.entries);
    const hasExplicitBase = options.entries.some((entry) => entry.keyframeId === BASE_KEYFRAME_ID);
    const explicitTimes = new Set(explicitResolved.map((item) => item.sourceTimeMs));
    if (hasExplicitBase && explicitResolved.length >= 1) {
      explicitTimes.add(baseTimeMs);
    }
    if (explicitTimes.size >= 2 && explicitResolved.length >= 1) {
      resolved = explicitResolved;
      includeBase = hasExplicitBase;
    }
  }

  if (resolved.length === 0) {
    const fallbackEntries = collectChannelEntries(clip, adapter, options.channel);
    const fallbackResolved = resolveSelectionEntries(adapter, clip, fallbackEntries);
    if (fallbackResolved.length === 0) return null;
    const distinctTimes = new Set(fallbackResolved.map((item) => item.sourceTimeMs));
    if (!distinctTimes.has(baseTimeMs)) {
      includeBase = true;
    } else if (distinctTimes.size < 2) {
      return null;
    }
    resolved = fallbackResolved;
  }

  const relevantKeys = new Set<string>();
  for (const item of resolved) {
    const channelKeys = adapter.getChannelPropertyKeys(item.channel, clip);
    const props = item.keyframe.properties;
    for (const key of channelKeys) {
      if (props[key] !== undefined) relevantKeys.add(key);
    }
  }
  if (relevantKeys.size === 0) return null;

  const timeSet = new Set(resolved.map((item) => item.sourceTimeMs));
  if (includeBase) timeSet.add(baseTimeMs);
  const pointTimes = [...timeSet].sort((a, b) => a - b);
  if (pointTimes.length < 2) return null;

  const tStart = pointTimes[0]!;
  const tEnd = pointTimes[pointTimes.length - 1]!;
  const cycleDuration = roundKeyframeTime(tEnd - tStart);
  if (cycleDuration <= 0) return null;

  // Use integer 0.1ms tenths division to avoid IEEE-754 floor drift on exact multiples (e.g. 0.6 / 0.2).
  const remainingTenths = Math.round((clip.duration - tEnd) * 10);
  const cycleTenths = Math.round(cycleDuration * 10);
  const rawFillCount =
    cycleTenths > 0 && remainingTenths >= cycleTenths ? Math.floor(remainingTenths / cycleTenths) : 0;
  const maxFillCount = Math.min(MAX_REPEAT_KEYFRAME_CYCLES, rawFillCount);

  return {
    adapter,
    baseTimeMs,
    includeBase,
    resolved,
    pointTimes,
    tStart,
    tEnd,
    cycleDuration,
    maxFillCount,
    relevantKeys
  };
};

const areSnapshotPropertyValuesEqual = (
  key: string,
  a: unknown,
  b: unknown,
  reference?: KeyframeReferenceSize
): boolean => {
  if (Object.is(a, b)) return true;
  if (key === "color") {
    const normA = normalizeColor(a);
    const normB = normalizeColor(b);
    return normA !== null && normB !== null && normA === normB;
  }
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 1e-6;
  }
  if (key === "x" || key === "y") {
    const size = key === "x" ? reference?.width : reference?.height;
    const toPercent = (val: unknown): number | null => {
      if (typeof val === "string") {
        const trimmed = val.trim();
        const parsed = Number.parseFloat(trimmed);
        if (!Number.isFinite(parsed)) return null;
        if (trimmed.endsWith("%")) return parsed;
        return size && size > 0 ? (parsed / size) * 100 : null;
      }
      if (typeof val === "number" && Number.isFinite(val)) {
        return size && size > 0 ? (val / size) * 100 : null;
      }
      return null;
    };
    const pA = toPercent(a);
    const pB = toPercent(b);
    if (pA !== null && pB !== null) return Math.abs(pA - pB) <= 1e-4;
  }
  return false;
};

/** 探测单片段在当前选中/通道上下文下的可重复周期窗口与可填满片段的周期上限。 */
export const inspectRepeatClipKeyframes = (
  clip: TimelineClip | null | undefined,
  options: Pick<KeyframeRepeatOptions, "entries" | "channel"> = {}
): KeyframeRepeatInspection => {
  if (!clip) {
    return { canRepeat: false, tStart: 0, tEnd: 0, cycleDuration: 0, maxFillCount: 0, keyPointCount: 0 };
  }
  const cycle = resolveRepeatCycle(clip, options);
  if (!cycle) {
    return { canRepeat: false, tStart: 0, tEnd: 0, cycleDuration: 0, maxFillCount: 0, keyPointCount: 0 };
  }
  return {
    canRepeat: true,
    tStart: cycle.tStart,
    tEnd: cycle.tEnd,
    cycleDuration: cycle.cycleDuration,
    maxFillCount: cycle.maxFillCount,
    keyPointCount: cycle.pointTimes.length
  };
};

/** 判断指定片段（在给定多选或通道上下文下）是否满足周期重复展开条件。 */
export const canRepeatClipKeyframes = (
  clip: TimelineClip | null | undefined,
  options: Pick<KeyframeRepeatOptions, "entries" | "channel" | "fillToEnd"> = {}
): boolean => {
  const inspection = inspectRepeatClipKeyframes(clip, options);
  if (!inspection.canRepeat) return false;
  return options.fillToEnd ? inspection.maxFillCount >= 1 : true;
};

/**
 * 关键帧周期重复展开（Loop / Ping-Pong Repeat）：
 * - 基于 `[tStart, tEnd]` 周期快照（支持单个非基态帧自动以基帧 `BASE_KEYFRAME_ID` 作为起点）向 `tEnd` 之后展开；
 * - `ping-pong`（`A → B → A → B`）：奇偶周期自动反转关键点顺序并经 `reverseEasing` 对称反转缓动（含 `cubic-bezier` 与 `steps(...)`）；
 * - `loop`（`A → B | A → B`）：末态与初态一致时无缝续接，不一致时在 `roundKeyframeTime(cycleStart + 0.1)` 插入 `interpolation: "step"` 复位帧跳回初态；
 * - 复用 `pasteClipKeyframeClipboardEntries`（精确时间戳匹配 `toleranceMs: 0`）保护未选线性通道并在缓动冲突时原子中止。
 */
export function repeatClipKeyframes(
  clip: TimelineResourceClip,
  options?: KeyframeRepeatOptions
): RepeatClipKeyframesResult<TimelineKeyframe>;
export function repeatClipKeyframes(
  clip: TimelineCameraClip,
  options?: KeyframeRepeatOptions
): RepeatClipKeyframesResult<TimelineCameraKeyframe>;
export function repeatClipKeyframes(
  clip: TimelineClip,
  options?: KeyframeRepeatOptions
): RepeatClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe>;
export function repeatClipKeyframes(
  clip: TimelineClip,
  options: KeyframeRepeatOptions = {}
): RepeatClipKeyframesResult<TimelineKeyframe | TimelineCameraKeyframe> {
  const cycle = resolveRepeatCycle(clip, options);
  if (!cycle) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  const mode: KeyframeRepeatMode = options.mode ?? "ping-pong";
  let repeatCount: number;
  if (options.fillToEnd) {
    if (cycle.maxFillCount < 1) {
      return { ok: false, reason: "insufficient-remaining-duration" };
    }
    repeatCount = cycle.maxFillCount;
  } else {
    const rawCount = options.count ?? 1;
    if (!Number.isFinite(rawCount) || rawCount < 1) {
      return { ok: false, reason: "insufficient-keyframes" };
    }
    repeatCount = Math.min(MAX_REPEAT_KEYFRAME_CYCLES, Math.floor(rawCount));
  }

  const model = buildPrePasteTimelineModel(clip, options);
  if (!model) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  const keyframesByTime = new Map<number, (typeof cycle.resolved)[number]["keyframe"]>();
  for (const item of cycle.resolved) {
    if (!keyframesByTime.has(item.sourceTimeMs)) {
      keyframesByTime.set(item.sourceTimeMs, item.keyframe);
    }
  }

  interface RepeatSnapshot {
    timeMs: number;
    properties: Record<string, unknown>;
    interpolation: KeyframeInterpolation;
    easing?: string;
  }

  const sourceSnapshots: RepeatSnapshot[] = [];
  for (const t of cycle.pointTimes) {
    let sampled: Record<string, unknown>;
    try {
      sampled = model.sampleAt(t);
    } catch {
      return { ok: false, reason: "easing-conflict" };
    }
    const picked: Record<string, unknown> = {};
    for (const key of cycle.relevantKeys) {
      if (sampled[key] !== undefined) picked[key] = sampled[key];
    }
    const kf = keyframesByTime.get(t);
    sourceSnapshots.push({
      timeMs: t,
      properties: picked,
      interpolation: kf?.interpolation ?? "linear",
      ...(kf?.easing ? { easing: kf.easing } : {})
    });
  }

  const count = sourceSnapshots.length;
  const { tStart, tEnd, cycleDuration } = cycle;
  const repeatedEntries: KeyframeClipboardEntry[] = [];

  const pushEntry = (
    targetTimeMs: number,
    properties: Record<string, unknown>,
    interpolation: KeyframeInterpolation,
    easing: string | undefined
  ) => {
    const relativeTimeMs = roundKeyframeTime(targetTimeMs - tEnd);
    const channels = PROPERTY_KEYFRAME_CHANNEL_IDS.filter((ch) => keyframeHasChannel(properties, clip, ch));
    repeatedEntries.push({
      relativeTimeMs,
      channels,
      properties: JSON.parse(JSON.stringify(properties)) as TimelineKeyframeProperties | CameraTransformProperties,
      interpolation,
      ...(interpolation !== "step" && easing ? { easing } : {})
    });
  };

  const anchorExistingKf = tEnd !== cycle.baseTimeMs ? keyframesByTime.get(tEnd) : undefined;
  if (anchorExistingKf) {
    const endSnapshot = sourceSnapshots[count - 1]!;
    pushEntry(tEnd, endSnapshot.properties, endSnapshot.interpolation, endSnapshot.easing);
  }

  if (mode === "ping-pong") {
    for (let rep = 1; rep <= repeatCount; rep += 1) {
      const cycleStart = roundKeyframeTime(tEnd + (rep - 1) * cycleDuration);
      const isReverse = rep % 2 === 1;
      for (let k = 1; k < count; k += 1) {
        const propSrc = isReverse ? sourceSnapshots[count - 1 - k]! : sourceSnapshots[k]!;
        const transitionSrc = isReverse ? sourceSnapshots[count - k]! : sourceSnapshots[k]!;
        const targetTimeMs = isReverse
          ? roundKeyframeTime(cycleStart + (tEnd - propSrc.timeMs))
          : roundKeyframeTime(cycleStart + (propSrc.timeMs - tStart));
        const interpolation = transitionSrc.interpolation;
        const easing =
          interpolation === "step"
            ? undefined
            : isReverse
              ? reverseEasing(transitionSrc.easing)
              : transitionSrc.easing;
        pushEntry(targetTimeMs, propSrc.properties, interpolation, easing);
      }
    }
  } else {
    const firstProps = sourceSnapshots[0]!.properties;
    const lastProps = sourceSnapshots[count - 1]!.properties;
    const needsStepReset = [...cycle.relevantKeys].some(
      (key) => !areSnapshotPropertyValuesEqual(key, firstProps[key], lastProps[key], options.reference)
    );
    const firstStepTargetOffset = roundKeyframeTime(sourceSnapshots[1]!.timeMs - tStart);

    for (let rep = 1; rep <= repeatCount; rep += 1) {
      const cycleStart = roundKeyframeTime(tEnd + (rep - 1) * cycleDuration);
      if (needsStepReset) {
        const resetTimeMs = roundKeyframeTime(cycleStart + 0.1);
        const firstStepTimeMs = roundKeyframeTime(cycleStart + firstStepTargetOffset);
        if (resetTimeMs < firstStepTimeMs) {
          pushEntry(resetTimeMs, firstProps, "step", undefined);
        }
      }
      for (let k = 1; k < count; k += 1) {
        const propSrc = sourceSnapshots[k]!;
        const targetTimeMs = roundKeyframeTime(cycleStart + (propSrc.timeMs - tStart));
        pushEntry(targetTimeMs, propSrc.properties, propSrc.interpolation, propSrc.easing);
      }
    }
  }

  const generatedEntryCount = anchorExistingKf ? repeatedEntries.length - 1 : repeatedEntries.length;
  if (generatedEntryCount <= 0) {
    return { ok: false, reason: "insufficient-keyframes" };
  }

  // Strip selected/repeated channels from existing keyframes strictly inside (tEnd, repeatEndTimeMs]
  // so stale values on the repeated channels are cleanly overwritten while unselected channels & later frames stay intact.
  const repeatEndTimeMs = roundKeyframeTime(tEnd + repeatCount * cycleDuration);
  const repeatedChannels = new Set<PropertyKeyframeChannelId>(cycle.resolved.map((item) => item.channel));
  const overwriteEntries: KeyframeChannelSelectionEntry[] = [];
  for (const kf of cycle.adapter.getKeyframes(clip)) {
    if (kf.timeMs <= tEnd || kf.timeMs > repeatEndTimeMs) continue;
    for (const ch of repeatedChannels) {
      if (keyframeHasChannel(kf.properties, clip, ch)) {
        overwriteEntries.push({ keyframeId: kf.id, channel: ch });
      }
    }
  }
  let pasteTargetClip = clip;
  if (overwriteEntries.length > 0) {
    const stripped = batchRemoveChannelKeyframesWithAdapter(cycle.adapter, clip, overwriteEntries);
    if (stripped) {
      pasteTargetClip = {
        ...clip,
        keyframes: stripped.keyframes
      } as TimelineClip;
    }
  }

  // Use exact timestamp matching (toleranceMs: 0) so 0.1ms step-reset frames never overwrite/shift the cycle-end keyframe.
  const pasted = pasteClipKeyframeClipboardEntries(pasteTargetClip, repeatedEntries, tEnd, {
    toleranceMs: 0,
    resource: options.resource,
    reference: options.reference,
    clampAnchor: false
  });
  if (!pasted.ok) {
    return {
      ok: false,
      reason: pasted.reason === "easing-conflict" ? "easing-conflict" : "insufficient-keyframes"
    };
  }

  const anchorId = anchorExistingKf?.id;
  return {
    ok: true,
    keyframes: pasted.keyframes,
    addedKeyframes: anchorId ? pasted.pastedKeyframes.filter((kf) => kf.id !== anchorId) : pasted.pastedKeyframes,
    selectedEntries: anchorId
      ? pasted.selectedEntries.filter((entry) => entry.keyframeId !== anchorId)
      : pasted.selectedEntries,
    appliedCount: repeatCount,
    mode
  };
}
