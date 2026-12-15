import type { AnyDanmu, DanmuType } from "@/types/danmu";
import type {
  CameraTransformProperties,
  KeyframeChannelId,
  KeyframeInterpolation,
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
  CAMERA_PROPERTY_CHANNEL_MAP,
  CAMERA_TRANSFORM_KEYS,
  createCameraKeyframeId,
  getCameraBaseKeyframeTimeMs,
  getEffectiveCameraTransformAtTime,
  normalizeCameraKeyframes,
  pickCameraTransformProperties
} from "@/core/camera";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
import { ANIMATABLE_KEYS_BY_TYPE, DANMU_PROPERTY_CHANNEL_MAP } from "@/core/danmuProperties";
import {
  BASE_KEYFRAME_ID,
  createKeyframeId,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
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
    }
    if (channel === "position" && clip.threeD) {
      picked.z = evaluateClipZAtTime(clip, localTimeMs);
    }
    return pickKeyframePropertiesForResource(resource, picked);
  },
  getActiveNonPropertyChannels(clip) {
    return (clip.effects?.length ?? 0) > 0 ? ["effects"] : [];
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
