import type { AnyDanmu, DanmuType } from "@/types/danmu";
import type {
  CameraTransformProperties,
  KeyframeChannelId,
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
  createCameraKeyframeId,
  getCameraBaseKeyframeTimeMs,
  getEffectiveCameraTransformAtTime,
  normalizeCameraKeyframes,
  pickCameraTransformProperties
} from "@/core/camera";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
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

export const PROPERTY_KEYFRAME_CHANNEL_IDS = [
  "position",
  "scale",
  "rotation",
  "opacity",
  "style"
] as const satisfies readonly PropertyKeyframeChannelId[];

export const KEYFRAME_CHANNEL_IDS = [
  ...PROPERTY_KEYFRAME_CHANNEL_IDS,
  "effects"
] as const satisfies readonly KeyframeChannelId[];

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

/** AE 风格快捷键标签映射（用于 UI 显示 `<kbd>` 提示）。 */
export const KEYFRAME_CHANNEL_SHORTCUTS: Record<KeyframeChannelId, string | null> = {
  position: "P",
  scale: "S",
  rotation: "R",
  opacity: "T",
  style: null,
  effects: "E"
};

/** 键盘 `KeyboardEvent.code` 到通道 ID 的标准映射。 */
export const SHORTCUT_CODE_TO_CHANNEL: Partial<Record<string, KeyframeChannelId>> = {
  KeyP: "position",
  KeyS: "scale",
  KeyR: "rotation",
  KeyT: "opacity",
  KeyE: "effects"
};

const RESOURCE_CHANNEL_KEYS: Record<PropertyKeyframeChannelId, readonly (keyof TimelineKeyframeProperties)[]> = {
  position: ["x", "y", "z"],
  scale: ["scale"],
  rotation: ["rotateX", "rotateY", "rotateZ"],
  opacity: ["opacity"],
  style: ["color", "fontSize", "content", "text"]
};

const CAMERA_CHANNEL_KEYS: Record<PropertyKeyframeChannelId, readonly (keyof CameraTransformProperties)[]> = {
  position: ["camX", "camY", "camZ", "poiX", "poiY", "poiZ"],
  scale: ["fov"],
  rotation: ["rotateX", "rotateY", "rotateZ"],
  opacity: [],
  style: []
};

export const isPropertyKeyframeChannel = (channel: KeyframeChannelId): channel is PropertyKeyframeChannelId =>
  channel !== "effects";

export const getChannelPropertyKeys = (
  clipKind: "resource" | "camera",
  channel: PropertyKeyframeChannelId
): readonly string[] => (clipKind === "camera" ? CAMERA_CHANNEL_KEYS[channel] : RESOURCE_CHANNEL_KEYS[channel]);

export const getSupportedChannelsForResourceType = (type: DanmuType): KeyframeChannelId[] => {
  if (type === "text") return ["position", "scale", "rotation", "opacity", "style", "effects"];
  if (type === "button") return ["position", "style", "effects"];
  return ["position", "effects"];
};

export const getSupportedPropertyChannelsForResourceType = (type: DanmuType): PropertyKeyframeChannelId[] =>
  getSupportedChannelsForResourceType(type).filter(isPropertyKeyframeChannel);

export const getSupportedChannelsForTrack = (
  track: TimelineTrack,
  getResourceType?: (resourceId: string) => DanmuType | undefined
): KeyframeChannelId[] => {
  if (track.kind === "camera") return [...DEFAULT_EXPANDED_CAMERA_CHANNELS];
  if (track.type === "audio") return [];

  const supported = new Set<KeyframeChannelId>();
  let hasResourceClip = false;
  for (const clip of track.clips) {
    if (clip.kind !== "resource") continue;
    hasResourceClip = true;
    const type = getResourceType?.(clip.resourceId) ?? "text";
    for (const channel of getSupportedChannelsForResourceType(type)) {
      supported.add(channel);
    }
  }

  if (!hasResourceClip) {
    return ["position", "scale", "rotation", "opacity", "effects"];
  }

  return KEYFRAME_CHANNEL_IDS.filter((channel) => supported.has(channel));
};

export const keyframeHasChannel = (
  properties: TimelineKeyframeProperties | CameraTransformProperties | undefined,
  clipKind: "resource" | "camera",
  channel: PropertyKeyframeChannelId
): boolean => {
  if (!properties) return false;
  const record = properties as Record<string, unknown>;
  return getChannelPropertyKeys(clipKind, channel).some((key) => record[key] !== undefined);
};

export function pickChannelProperties<T extends TimelineKeyframeProperties | CameraTransformProperties>(
  properties: T | undefined,
  clipKind: "resource" | "camera",
  channel: PropertyKeyframeChannelId
): T {
  const picked: Record<string, unknown> = {};
  if (!properties) return picked as T;
  const record = properties as Record<string, unknown>;
  for (const key of getChannelPropertyKeys(clipKind, channel)) {
    if (record[key] !== undefined) picked[key] = record[key];
  }
  return picked as T;
}

export function omitChannelProperties<T extends TimelineKeyframeProperties | CameraTransformProperties>(
  properties: T | undefined,
  clipKind: "resource" | "camera",
  channel: PropertyKeyframeChannelId
): T {
  const remaining: Record<string, unknown> = {};
  if (!properties) return remaining as T;
  const omit = new Set(getChannelPropertyKeys(clipKind, channel));
  for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
    if (!omit.has(key) && value !== undefined) remaining[key] = value;
  }
  return remaining as T;
}

export const getClipChannelKeyframes = (
  clip: TimelineClip,
  channel: PropertyKeyframeChannelId
): Array<TimelineKeyframe | TimelineCameraKeyframe> => {
  if (clip.kind === "group") return [];
  if (clip.kind === "camera") {
    return normalizeCameraKeyframes(clip.keyframes).filter((keyframe) =>
      keyframeHasChannel(keyframe.properties, "camera", channel)
    );
  }
  return normalizeKeyframes(clip.keyframes).filter((keyframe) =>
    keyframeHasChannel(keyframe.properties, "resource", channel)
  );
};

export const getAnimatedChannelsForClip = (clip: TimelineClip): KeyframeChannelId[] => {
  if (clip.kind === "group") return [];
  const animated: KeyframeChannelId[] = [];
  for (const channel of PROPERTY_KEYFRAME_CHANNEL_IDS) {
    if (getClipChannelKeyframes(clip, channel).length > 0) {
      animated.push(channel);
    }
  }
  if (clip.kind === "resource" && (clip.effects?.length ?? 0) > 0) {
    animated.push("effects");
  }
  return animated;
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
  const fallbackDefaults = (
    track.kind === "camera" ? DEFAULT_EXPANDED_CAMERA_CHANNELS : DEFAULT_EXPANDED_DANMU_CHANNELS
  ).filter((channel) => supported.includes(channel));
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
 * 在单一属性通道中移动关键帧：
 * - 若该关键帧只含本通道属性，直接移动（或并入目标时刻已有关键帧）；
 * - 若该关键帧同时含其他通道属性（例如同时有 `scale` 与 `rotateZ`），仅拆出本通道属性移动到新时刻，
 *   其余通道属性保持在原时刻不动，实现真正的 AE 独立通道微调。
 */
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
  clip: TimelineResourceClip | TimelineCameraClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId,
  nextTimeMs: number,
  toleranceMs: number
): ChannelKeyframeMoveResult<TimelineKeyframe | TimelineCameraKeyframe> | null {
  if (keyframeId === BASE_KEYFRAME_ID || !clip.keyframes?.length) return null;

  if (clip.kind === "camera") {
    const list = normalizeCameraKeyframes(clip.keyframes).map((item) => ({
      ...item,
      properties: { ...item.properties }
    }));
    const sourceIndex = list.findIndex((item) => item.id === keyframeId);
    if (sourceIndex === -1) return null;
    const source = list[sourceIndex]!;
    const movedProps = pickChannelProperties(source.properties, "camera", channel);
    if (Object.keys(movedProps).length === 0) return null;

    const targetTime = resolveSafeMovedTime(clip.startTime, clip.duration, getCameraBaseKeyframeTimeMs(clip), nextTimeMs);
    const remainingProps = omitChannelProperties(source.properties, "camera", channel);
    const mergeTarget = list.find(
      (item) => item.id !== source.id && Math.abs(item.timeMs - targetTime) <= toleranceMs
    );

    if (Object.keys(remainingProps).length === 0) {
      if (mergeTarget) {
        mergeTarget.properties = pickCameraTransformProperties({
          ...mergeTarget.properties,
          ...movedProps
        });
        list.splice(sourceIndex, 1);
        return { keyframes: normalizeCameraKeyframes(list), selectedKeyframeId: mergeTarget.id };
      }
      source.timeMs = targetTime;
      return { keyframes: normalizeCameraKeyframes(list), selectedKeyframeId: source.id };
    }

    source.properties = pickCameraTransformProperties(remainingProps);
    if (mergeTarget) {
      mergeTarget.properties = pickCameraTransformProperties({
        ...mergeTarget.properties,
        ...movedProps
      });
      return { keyframes: normalizeCameraKeyframes(list), selectedKeyframeId: mergeTarget.id };
    }

    const created = {
      id: createCameraKeyframeId(),
      timeMs: targetTime,
      interpolation: source.interpolation ?? ("linear" as const),
      ...(source.easing ? { easing: source.easing } : {}),
      properties: pickCameraTransformProperties(movedProps)
    };
    list.push(created);
    return { keyframes: normalizeCameraKeyframes(list), selectedKeyframeId: created.id };
  }

  const list = normalizeKeyframes(clip.keyframes).map((item) => ({
    ...item,
    properties: { ...item.properties }
  }));
  const sourceIndex = list.findIndex((item) => item.id === keyframeId);
  if (sourceIndex === -1) return null;
  const source = list[sourceIndex]!;
  const movedProps = pickChannelProperties(source.properties, "resource", channel);
  if (Object.keys(movedProps).length === 0) return null;

  const targetTime = resolveSafeMovedTime(clip.startTime, clip.duration, getBaseKeyframeTimeMs(clip), nextTimeMs);
  const remainingProps = omitChannelProperties(source.properties, "resource", channel);
  const mergeTarget = list.find(
    (item) => item.id !== source.id && Math.abs(item.timeMs - targetTime) <= toleranceMs
  );

  if (Object.keys(remainingProps).length === 0) {
    if (mergeTarget) {
      mergeTarget.properties = pickKeyframeProperties({
        ...mergeTarget.properties,
        ...movedProps
      });
      list.splice(sourceIndex, 1);
      return { keyframes: normalizeKeyframes(list), selectedKeyframeId: mergeTarget.id };
    }
    source.timeMs = targetTime;
    return { keyframes: normalizeKeyframes(list), selectedKeyframeId: source.id };
  }

  source.properties = pickKeyframeProperties(remainingProps);
  if (mergeTarget) {
    mergeTarget.properties = pickKeyframeProperties({
      ...mergeTarget.properties,
      ...movedProps
    });
    return { keyframes: normalizeKeyframes(list), selectedKeyframeId: mergeTarget.id };
  }

  const created = {
    id: createKeyframeId(),
    timeMs: targetTime,
    interpolation: source.interpolation ?? ("linear" as const),
    ...(source.easing ? { easing: source.easing } : {}),
    properties: pickKeyframeProperties(movedProps)
  };
  list.push(created);
  return { keyframes: normalizeKeyframes(list), selectedKeyframeId: created.id };
}

/**
 * 仅从指定关键帧移除单一属性通道的字段；若该关键帧仍保留其他通道字段则不删除整帧。
 */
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
  clip: TimelineResourceClip | TimelineCameraClip,
  keyframeId: string,
  channel: PropertyKeyframeChannelId
): { keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>; removedWholeKeyframe: boolean } | null {
  if (keyframeId === BASE_KEYFRAME_ID || !clip.keyframes?.length) return null;

  if (clip.kind === "camera") {
    const list = normalizeCameraKeyframes(clip.keyframes).map((item) => ({
      ...item,
      properties: { ...item.properties }
    }));
    const index = list.findIndex((item) => item.id === keyframeId);
    if (index === -1) return null;
    const target = list[index]!;
    if (!keyframeHasChannel(target.properties, "camera", channel)) return null;
    const remaining = omitChannelProperties(target.properties, "camera", channel);
    if (Object.keys(remaining).length === 0) {
      list.splice(index, 1);
      return { keyframes: normalizeCameraKeyframes(list), removedWholeKeyframe: true };
    }
    target.properties = pickCameraTransformProperties(remaining);
    return { keyframes: normalizeCameraKeyframes(list), removedWholeKeyframe: false };
  }

  const list = normalizeKeyframes(clip.keyframes).map((item) => ({
    ...item,
    properties: { ...item.properties }
  }));
  const index = list.findIndex((item) => item.id === keyframeId);
  if (index === -1) return null;
  const target = list[index]!;
  if (!keyframeHasChannel(target.properties, "resource", channel)) return null;
  const remaining = omitChannelProperties(target.properties, "resource", channel);
  if (Object.keys(remaining).length === 0) {
    list.splice(index, 1);
    return { keyframes: normalizeKeyframes(list), removedWholeKeyframe: true };
  }
  target.properties = pickKeyframeProperties(remaining);
  return { keyframes: normalizeKeyframes(list), removedWholeKeyframe: false };
}

/** 在指定局部时刻为单个通道采样当前有效值，用于点击通道菱形按钮无跳变打关键帧。 */
export function snapshotChannelPropertiesAtTime(
  clip: TimelineResourceClip | TimelineCameraClip,
  channel: PropertyKeyframeChannelId,
  localTimeMs: number,
  options: { resource?: AnyDanmu; reference?: KeyframeReferenceSize } = {}
): TimelineKeyframeProperties | CameraTransformProperties {
  if (clip.kind === "camera") {
    const effective = getEffectiveCameraTransformAtTime(clip, localTimeMs);
    return pickCameraTransformProperties(pickChannelProperties(effective, "camera", channel));
  }

  const resource = options.resource;
  if (!resource) return {};
  const resolvedResource = resolveDanmuDefaults({
    ...resource,
    ...clip.overrides,
    id: resource.id,
    type: resource.type
  } as AnyDanmu);
  const resolvedEffective = getEffectiveKeyframePropertiesAtTime(resolvedResource, clip, localTimeMs, options.reference);

  let picked: TimelineKeyframeProperties;
  if (channel === "rotation") {
    // 2D 文本默认未显式设过 rotateX/Y 时只记录 rotateZ，保持关键帧摘要简洁；若已使用 3D 旋转轴则一并保留。
    const resolvedRotation = pickChannelProperties(resolvedEffective, "resource", "rotation");
    const hasRotateX =
      (resolvedRotation.rotateX ?? 0) !== 0 ||
      clip.keyframes?.some((kf) => kf.properties.rotateX !== undefined);
    const hasRotateY =
      (resolvedRotation.rotateY ?? 0) !== 0 ||
      clip.keyframes?.some((kf) => kf.properties.rotateY !== undefined);
    picked = {
      ...(hasRotateX && resolvedRotation.rotateX !== undefined ? { rotateX: resolvedRotation.rotateX } : {}),
      ...(hasRotateY && resolvedRotation.rotateY !== undefined ? { rotateY: resolvedRotation.rotateY } : {}),
      ...(resolvedRotation.rotateZ !== undefined ? { rotateZ: resolvedRotation.rotateZ } : {})
    };
  } else {
    picked = pickChannelProperties(resolvedEffective, "resource", channel);
  }
  if (channel === "position" && clip.threeD) {
    picked.z = evaluateClipZAtTime(clip, localTimeMs);
  }
  return pickKeyframePropertiesForResource(resource, picked);
}

/** 在单个属性通道内查找游标前/后的相邻关键帧（包含基础关键帧）。 */
export const findAdjacentChannelKeyframe = (
  clip: TimelineClip,
  channel: PropertyKeyframeChannelId,
  currentLocalTimeMs: number,
  direction: -1 | 1,
  toleranceMs: number
): { id: string; timeMs: number } | null => {
  if (clip.kind === "group") return null;
  const baseTimeMs = clip.kind === "camera" ? getCameraBaseKeyframeTimeMs(clip) : getBaseKeyframeTimeMs(clip);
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
  properties: TimelineKeyframeProperties | CameraTransformProperties | undefined,
  clipKind: "resource" | "camera",
  channel: PropertyKeyframeChannelId
): string => {
  const picked = pickChannelProperties(properties, clipKind, channel) as Record<string, unknown>;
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
