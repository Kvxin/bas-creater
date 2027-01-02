import type { AnyDanmu, TextDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";
import type {
  TimelineCameraClip,
  TimelineCameraKeyframe,
  TimelineClip,
  TimelineKeyframe,
  TimelineResourceClip,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import { getCameraBaseKeyframeTimeMs, normalizeCameraKeyframes, pickCameraTransformProperties } from "@/core/camera";
import { getActiveEffects, hasTextContentEffect, isDynamicEffect, sliceEffects, type EffectInstance } from "@/core/effects";
import { getBaseKeyframeTimeMs, normalizeKeyframes, roundKeyframeTime } from "@/core/keyframes";
import { getFrameDurationMs, resolveBatchClipDragDelta, roundTimelineMs } from "@/core/timeline";
import { createTimelineId } from "@/core/timelineGroups";
import {
  hasSoloAudioTrack,
  hasSoloDanmuTrack,
  isAudioTrackAudible,
  isDanmuTrackEffectivelyVisible
} from "@/core/timelineVisibility";

/** 键盘以帧为相对步长，独立于磁吸和时间轴缩放；片段使用整个可移动选区的左界。 */
export const computeFrameNudgeDelta = (frames: number, fps: number, clips?: readonly TimelineClip[]): number => {
  const rawDeltaMs = Math.sign(frames) * roundTimelineMs(Math.abs(frames) * getFrameDurationMs(fps));
  if (!clips) return rawDeltaMs;
  if (!clips.length) return 0;
  const minStartMs = Math.min(...clips.map(clip => clip.startTime));
  return resolveBatchClipDragDelta({
    rawDeltaMs, minStartMs, anchorStartMs: minStartMs, pixelsPerSecond: 0, disableSnap: true
  }).deltaMs;
};

export {
  hasSoloAudioTrack,
  hasSoloDanmuTrack,
  isAudioTrackAudible,
  isDanmuTrackEffectivelyVisible
} from "@/core/timelineVisibility";

export type TimelineClipLocation = {
  track: TimelineTrack;
  clip: TimelineClip;
  clipIndex: number;
  /** 片段位于子轨道时为其所属的普通轨道。 */
  parentTrack?: TimelineTrack;
};

export const getResourceTrackType = (resource: AnyDanmu | AudioResource): TimelineTrackType => {
  return resource.type === "audio-file" ? "audio" : "danmu";
};

export const applyTrackType = (track: TimelineTrack, type: TimelineTrackType) => {
  track.type = type;
  if (type === "audio") {
    track.visible = true;
  } else {
    track.muted = false;
    delete track.solo;
  }
};

/** 拥有子轨道的普通轨道仍是弹幕轨道，不能当作空轨道改成音频轨道。 */
export const isTrackEmpty = (track: TimelineTrack) => track.clips.length === 0 && !track.subTracks?.length;

export const clearTrackTypeIfEmpty = (track: TimelineTrack) => {
  if (isTrackEmpty(track)) {
    track.type = undefined;
    track.visible = true;
    track.muted = false;
    delete track.solo;
  }
};


/** 判断普通轨道能否移动到当前层级的目标索引位置（子轨道不可独立移动）。 */
export const canMoveTrackInList = (
  tracks: ReadonlyArray<TimelineTrack>,
  trackId: string,
  targetIndex: number
): boolean => {
  const currentIndex = tracks.findIndex((track) => track.id === trackId);
  if (currentIndex === -1) return false;
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= tracks.length) return false;
  return targetIndex !== currentIndex;
};

/** 将普通轨道移动到当前层级的目标索引位置，连同其 `subTracks` 一并移动。 */
export const moveTrackInList = (tracks: TimelineTrack[], trackId: string, targetIndex: number): boolean => {
  if (!canMoveTrackInList(tracks, trackId, targetIndex)) return false;
  const currentIndex = tracks.findIndex((track) => track.id === trackId);
  const [moved] = tracks.splice(currentIndex, 1);
  if (!moved) return false;
  tracks.splice(targetIndex, 0, moved);
  return true;
};

/** 在当前层级相对目标轨道插入一条新的普通轨道。 */
export const insertTrackRelativeInList = (
  tracks: TimelineTrack[],
  targetTrackId: string,
  position: "above" | "below",
  newTrack: TimelineTrack
): boolean => {
  const index = tracks.findIndex((track) => track.id === targetTrackId);
  if (index < 0) return false;
  tracks.splice(index + (position === "below" ? 1 : 0), 0, newTrack);
  return true;
};

/** 深拷贝整条普通轨道，并重映射轨道内片段、父子关系和摄像机引用。 */
export const duplicateTrackInList = (
  tracks: TimelineTrack[],
  trackId: string,
  formatCopyName: (name: string) => string = (name) => `${name} Copy`
): TimelineTrack | null => {
  const source = tracks.find((track) => track.id === trackId);
  if (!source || source.kind === "camera") return null;

  const cloned = JSON.parse(JSON.stringify(source)) as TimelineTrack;
  const sourceLanes = [source, ...(source.subTracks ?? [])];
  const clonedLanes = [cloned, ...(cloned.subTracks ?? [])];
  const trackIdMap = new Map<string, string>();
  sourceLanes.forEach((lane, index) => {
    const clonedLane = clonedLanes[index]!;
    const nextId = createTimelineId("track");
    trackIdMap.set(lane.id, nextId);
    clonedLane.id = nextId;
    clonedLane.locked = false;
    delete clonedLane.solo;
  });
  cloned.name = formatCopyName(source.name);
  cloned.locked = false;
  delete cloned.solo;

  const entries = sourceLanes.flatMap((lane, index) =>
    lane.clips.map((clip) => ({ clip, trackId: clonedLanes[index]!.id }))
  );
  const clonedClips = cloneClipsWithRemap(entries);
  let cursor = 0;
  sourceLanes.forEach((lane, index) => {
    const clonedLane = clonedLanes[index]!;
    const count = lane.clips.length;
    clonedLane.clips = clonedClips.slice(cursor, cursor + count);
    cursor += count;
  });
  for (const clip of clonedClips) {
    if (clip.kind !== "camera" || !clip.inheritedTargets) continue;
    clip.inheritedTargets = {
      ...clip.inheritedTargets,
      trackId: trackIdMap.get(clip.inheritedTargets.trackId) ?? clip.inheritedTargets.trackId
    };
  }
  return cloned;
};

export const findClipLocation = (tracks: TimelineTrack[], clipId: string): TimelineClipLocation | null => {
  for (const parent of tracks) {
    for (const track of [parent, ...(parent.subTracks ?? [])]) {
      const clipIndex = track.clips.findIndex((clip) => clip.id === clipId);
      const clip = track.clips[clipIndex];
      if (clip) return { track, clip, clipIndex, ...(track === parent ? {} : { parentTrack: parent }) };
    }
  }

  return null;
};

/** 在当前层级查找普通轨道或子轨道，子轨道同时返回其父轨道。 */
export const findTrackLocation = (
  tracks: TimelineTrack[],
  trackId: string
): { track: TimelineTrack; parentTrack?: TimelineTrack } | null => {
  for (const parent of tracks) {
    if (parent.id === trackId) return { track: parent };
    const sub = parent.subTracks?.find((track) => track.id === trackId);
    if (sub) return { track: sub, parentTrack: parent };
  }
  return null;
};

/** 摄像机片段只能放在摄像机子轨道，其他片段只能放在普通轨道。 */
export const canTrackHoldClip = (track: TimelineTrack, clip: TimelineClip) =>
  track.kind === "camera" ? clip.kind === "camera" : clip.kind !== "camera";

/** 主轨道折叠时，子轨道与关键帧一并折叠；仅在主轨道展开且未单独收起子轨道时显示子轨道。 */
export const areSubTracksExpanded = (track: TimelineTrack) =>
  Boolean(track.subTracks?.length && track.expanded && !track.subTracksCollapsed);

/** 返回当前可见的轨道行（普通轨道及其已展开的子轨道），保证左右时间轴行顺序一致。 */
export const getVisibleTrackLanes = (tracks: TimelineTrack[]): TimelineTrack[] =>
  tracks.flatMap((track) => [track, ...(areSubTracksExpanded(track) ? (track.subTracks ?? []) : [])]);

export const applyClipUpdates = (clip: TimelineClip, updates: Partial<TimelineClip>) => {
  if (clip.kind === "group") {
    if (updates.name !== undefined) clip.name = updates.name;
    if ("disabled" in updates) {
      if (updates.disabled) clip.disabled = true;
      else delete clip.disabled;
    }
    if (updates.startTime !== undefined && Number.isFinite(updates.startTime)) {
      clip.startTime = Math.max(0, updates.startTime);
    }
    if ("cameraPassthrough" in updates && updates.cameraPassthrough !== undefined) {
      clip.cameraPassthrough = updates.cameraPassthrough;
    }
    return;
  }
  if (clip.kind === "camera") {
    const {
      trackId: _ignoredTrackId,
      startTime,
      duration: clipDuration,
      camera,
      keyframes,
      baseKeyframeTimeMs,
      ...rest
    } = updates;
    Object.assign(clip, rest);
    if ("disabled" in updates) {
      if (updates.disabled) clip.disabled = true;
      else delete clip.disabled;
    }
    if ("parentClipId" in updates && updates.parentClipId === undefined) {
      delete clip.parentClipId;
    }
    if (startTime !== undefined) {
      clip.startTime = Math.max(0, startTime);
    }
    if (camera !== undefined) {
      clip.camera = pickCameraTransformProperties(camera);
    }
    if (baseKeyframeTimeMs !== undefined) {
      const normalizedBase = roundKeyframeTime(baseKeyframeTimeMs);
      if (normalizedBase === 0) delete clip.baseKeyframeTimeMs;
      else clip.baseKeyframeTimeMs = normalizedBase;
    }
    if (clipDuration !== undefined) {
      clip.duration = Math.max(0, clipDuration);
      if (clip.keyframes) clip.keyframes = normalizeCameraKeyframes(clip.keyframes);
    }
    if (keyframes !== undefined) {
      clip.keyframes = normalizeCameraKeyframes(keyframes);
    }
    return;
  }
  if (updates.sourceInMs !== undefined && (!Number.isFinite(updates.sourceInMs) || updates.sourceInMs < 0)) {
    throw new Error("Invalid clip source offset");
  }
  const {
    trackId: _ignoredTrackId,
    startTime,
    duration: clipDuration,
    ...rest
  } = updates;

  Object.assign(clip, rest);
  if ("disabled" in updates) {
    if (updates.disabled) clip.disabled = true;
    else delete clip.disabled;
  }
  if ("parentClipId" in updates && updates.parentClipId === undefined) {
    delete clip.parentClipId;
  }

  if (startTime !== undefined) {
    clip.startTime = Math.max(0, startTime);
  }

  if (updates.baseKeyframeTimeMs !== undefined) {
    const normalizedBase = roundKeyframeTime(updates.baseKeyframeTimeMs);
    if (normalizedBase === 0) delete clip.baseKeyframeTimeMs;
    else clip.baseKeyframeTimeMs = normalizedBase;
  }

  if (clipDuration !== undefined) {
    clip.duration = Math.max(0, clipDuration);
    // 关键帧采用非破坏性裁剪：修改时长时保留窗口外的关键帧，不做 clamp。
    if (clip.keyframes) clip.keyframes = normalizeKeyframes(clip.keyframes);
    // 特效保持自身时长，只截掉超出新终点的部分；左侧裁剪由 trimClip 传入已平移的 effects。
    if (clip.effects && !("effects" in updates)) clip.effects = sliceEffects(clip.effects, 0, clip.duration);
  } else if (updates.keyframes !== undefined && clip.keyframes) {
    clip.keyframes = normalizeKeyframes(clip.keyframes);
  }
  if (
    "overrides" in updates &&
    !("keyframes" in updates) &&
    clip.keyframes?.length &&
    hasTextContentEffect(clip.effects)
  ) {
    const stripContent = Boolean(updates.overrides && "content" in updates.overrides);
    const stripText = Boolean(updates.overrides && "text" in updates.overrides);
    if (stripContent || stripText) {
      clip.keyframes = normalizeKeyframes(
        clip.keyframes.map((keyframe) => {
          const nextProps = { ...keyframe.properties };
          if (stripContent) delete nextProps.content;
          if (stripText) delete nextProps.text;
          return { ...keyframe, properties: nextProps };
        })
      );
    }
  }
  if (clip.effects && !clip.effects.length) delete clip.effects;
};

/**
 * 批量深拷贝片段并跨片段重映射全部内部 ID、父子引用（`parentClipId`）与摄像机目标（`targetClipIds`/`inheritedTargets`）。
 */
export const cloneClipsWithRemap = (
  entries: ReadonlyArray<{ clip: TimelineClip; trackId: string }>
): TimelineClip[] => {
  const clipIdMap = new Map<string, string>();
  const trackIdMap = new Map<string, string>();
  const clonedList: TimelineClip[] = [];

  const regenerate = (clip: TimelineClip, ownerTrackId: string) => {
    const originalId = clip.id;
    clip.id = createTimelineId("clip");
    clipIdMap.set(originalId, clip.id);
    clip.trackId = ownerTrackId;
    if (clip.kind === "group") {
      for (const track of clip.tracks.flatMap((item) => [item, ...(item.subTracks ?? [])])) {
        const originalTrackId = track.id;
        track.id = createTimelineId("track");
        trackIdMap.set(originalTrackId, track.id);
        for (const child of track.clips) regenerate(child, track.id);
      }
    } else if (clip.kind === "camera") {
      for (const keyframe of clip.keyframes ?? []) keyframe.id = createTimelineId("ckf");
    } else {
      for (const effect of clip.effects ?? []) effect.id = createTimelineId("fx");
      for (const keyframe of clip.keyframes ?? []) keyframe.id = createTimelineId("kf");
    }
  };

  for (const entry of entries) {
    const cloned: TimelineClip = JSON.parse(JSON.stringify(entry.clip));
    regenerate(cloned, entry.trackId);
    clonedList.push(cloned);
  }

  const remapReferences = (clip: TimelineClip) => {
    if (clip.kind === "group") {
      for (const track of clip.tracks.flatMap((item) => [item, ...(item.subTracks ?? [])])) {
        for (const child of track.clips) remapReferences(child);
      }
    } else if (clip.kind === "camera") {
      if (clip.targetClipIds?.length) {
        clip.targetClipIds = clip.targetClipIds.map((id) => clipIdMap.get(id) ?? id);
      }
      if (clip.inheritedTargets) {
        clip.inheritedTargets = {
          // 只有父轨道随分组一起复制时才指向新轨道；单独复制的摄像机保留原父轨道 ID，不会误启用。
          trackId: trackIdMap.get(clip.inheritedTargets.trackId) ?? clip.inheritedTargets.trackId,
          clipIds: clip.inheritedTargets.clipIds.map((id) => clipIdMap.get(id) ?? id)
        };
      }
    } else if (clip.parentClipId && clipIdMap.has(clip.parentClipId)) {
      clip.parentClipId = clipIdMap.get(clip.parentClipId);
    }
  };

  for (const cloned of clonedList) {
    remapReferences(cloned);
  }
  return clonedList;
};

export const cloneClip = (source: TimelineClip, trackId: string): TimelineClip =>
  cloneClipsWithRemap([{ clip: source, trackId }])[0]!;

/** 递归收集单个片段（含嵌套分组内）全部 resource 片段 ID，供级联清理父级与摄像机引用。 */
export const collectResourceClipIdsFromClip = (clip: TimelineClip, out: string[] = []): string[] => {
  if (clip.kind === "resource") {
    out.push(clip.id);
  } else if (clip.kind === "group") {
    for (const track of clip.tracks) collectResourceClipIdsFromTrack(track, out);
  }
  return out;
};

export const collectResourceClipIdsFromTrack = (track: TimelineTrack, out: string[] = []): string[] => {
  for (const clip of track.clips) collectResourceClipIdsFromClip(clip, out);
  return out;
};

export type ParentClipIssue =
  | "missingParent"
  | "invalidParentType"
  | "parentHidden"
  | "parentDisabled"
  | "startsBeforeParent"
  | "endsAfterParent";

export interface ParentClipLinkDiagnosis {
  parentClipId?: string;
  status: "none" | "ok" | "warning" | "error";
  issues: ParentClipIssue[];
  parentLabel?: string;
  parentHidden: boolean;
  parentDisabled?: boolean;
  childGlobalStart?: number;
  childGlobalEnd?: number;
  parentGlobalStart?: number;
  parentGlobalEnd?: number;
}

export interface ParentClipCandidate {
  id: string;
  label: string;
  hidden: boolean;
}

export interface IndexedResourceClip {
  clip: TimelineResourceClip;
  globalStart: number;
  globalEnd: number;
  visible: boolean;
}

const indexResourceClips = (
  tracks: TimelineTrack[],
  offsetMs = 0,
  ancestorVisible = true,
  map = new Map<string, IndexedResourceClip>()
): Map<string, IndexedResourceClip> => {
  for (const track of tracks) {
    const trackVisible = ancestorVisible && track.visible;
    for (const clip of track.clips) {
      const globalStart = offsetMs + clip.startTime;
      if (clip.kind === "group") {
        indexResourceClips(clip.tracks, globalStart, trackVisible, map);
      } else if (clip.kind === "resource") {
        map.set(clip.id, {
          clip,
          globalStart,
          globalEnd: globalStart + clip.duration,
          visible: trackVisible
        });
      }
    }
  }
  return map;
};

export const formatClipDisplayLabel = (clip: TimelineResourceClip, resource?: AnyDanmu): string => {
  const customResourceName = resource?.name?.trim() || "";
  const overrideContent = (clip.overrides as Partial<TextDanmu> | undefined)?.content;
  const rawContent =
    typeof overrideContent === "string"
      ? overrideContent
      : resource?.type === "text"
        ? resource.content
        : "";
  const contentFirstLine = (rawContent ?? "").split(/\r?\n/)[0]?.trim().slice(0, 36) || "";
  if (customResourceName && contentFirstLine && customResourceName !== contentFirstLine) {
    return `${customResourceName} · ${contentFirstLine}`;
  }
  if (customResourceName) return customResourceName;
  if (contentFirstLine) return contentFirstLine;
  if (clip.name?.trim()) return clip.name.trim();
  return clip.id;
};

/**
 * 诊断子片段与父片段的全局生命周期与可见性状态（对齐 public/bas.js 嵌套 DOM 销毁与 alpha 继承语义）。
 * 可传入根轨道树，或批量导出时已按作用域裁剪、累加分组偏移的可见片段索引。
 */
export const diagnoseParentClipLink = (
  rootTracks: TimelineTrack[] | ReadonlyMap<string, IndexedResourceClip>,
  clipId: string,
  resources: AnyDanmu[] | ReadonlyMap<string, AnyDanmu> = []
): ParentClipLinkDiagnosis => {
  const indexed = Array.isArray(rootTracks) ? indexResourceClips(rootTracks) : rootTracks;
  const child = indexed.get(clipId);
  const parentClipId = child?.clip.parentClipId;
  if (!child || !parentClipId) {
    return { status: "none", issues: [], parentHidden: false };
  }

  const resourceById = Array.isArray(resources) ? new Map(resources.map(item => [item.id, item])) : resources;
  const parent = indexed.get(parentClipId);
  if (!parent) {
    return {
      parentClipId,
      status: "error",
      issues: ["missingParent"],
      parentHidden: false,
      childGlobalStart: child.globalStart,
      childGlobalEnd: child.globalEnd
    };
  }

  const parentResource = resourceById.get(parent.clip.resourceId);
  const parentLabel = formatClipDisplayLabel(parent.clip, parentResource);
  const issues: ParentClipIssue[] = [];
  if (resourceById.size > 0 && parentResource?.type !== "text") {
    issues.push("invalidParentType");
  }
  if (!parent.visible) {
    issues.push("parentHidden");
  }
  if (parent.clip.disabled) {
    issues.push("parentDisabled");
  }
  const EPS = 0.05;
  if (child.globalStart < parent.globalStart - EPS) {
    issues.push("startsBeforeParent");
  }
  if (child.globalEnd > parent.globalEnd + EPS) {
    issues.push("endsAfterParent");
  }

  const hasError = issues.includes("invalidParentType") || issues.includes("parentHidden") || issues.includes("parentDisabled");
  return {
    parentClipId,
    status: hasError ? "error" : issues.length > 0 ? "warning" : "ok",
    issues,
    parentLabel,
    parentHidden: !parent.visible,
    parentDisabled: parent.clip.disabled === true,
    childGlobalStart: child.globalStart,
    childGlobalEnd: child.globalEnd,
    parentGlobalStart: parent.globalStart,
    parentGlobalEnd: parent.globalEnd
  };
};

/** 收集可选的父级文本片段；过滤成环项，并保留当前已绑定但处于隐藏轨道的父片段防下拉框丢值。 */
export const collectParentClipCandidates = (
  rootTracks: TimelineTrack[],
  resources: AnyDanmu[],
  currentClipId: string | null,
  currentParentClipId?: string
): ParentClipCandidate[] => {
  const indexed = indexResourceClips(rootTracks);
  const resourceById = new Map(resources.map(item => [item.id, item]));
  const candidates: ParentClipCandidate[] = [];

  for (const entry of indexed.values()) {
    const resource = resourceById.get(entry.clip.resourceId);
    if (!resource || resource.type !== "text") continue;
    const isCurrentBound = Boolean(currentParentClipId && entry.clip.id === currentParentClipId);
    if (!entry.visible && !isCurrentBound) continue;

    // 环检测
    const seen = new Set<string>(currentClipId ? [currentClipId] : []);
    let cursor: IndexedResourceClip | undefined = entry;
    let createsCycle = false;
    while (cursor) {
      if (seen.has(cursor.clip.id)) {
        createsCycle = true;
        break;
      }
      seen.add(cursor.clip.id);
      cursor = cursor.clip.parentClipId ? indexed.get(cursor.clip.parentClipId) : undefined;
    }
    if (createsCycle) continue;

    candidates.push({
      id: entry.clip.id,
      label: formatClipDisplayLabel(entry.clip, resource),
      hidden: !entry.visible
    });
  }

  return candidates;
};

/** 为时间轴片段角标构建 clipId -> 展示名映射表。 */
export const buildParentClipLabelMap = (
  rootTracks: TimelineTrack[],
  resources: AnyDanmu[]
): Record<string, string> => {
  const indexed = indexResourceClips(rootTracks);
  const resourceById = new Map(resources.map(item => [item.id, item]));
  const labels: Record<string, string> = {};
  for (const [id, entry] of indexed.entries()) {
    labels[id] = formatClipDisplayLabel(entry.clip, resourceById.get(entry.clip.resourceId));
  }
  return labels;
};

export interface BatchTimingClipItem {
  clipId: string;
  startTime: number;
  duration: number;
  trackIndex: number;
  clipIndex: number;
}

export interface BatchClipStartUpdate {
  clipId: string;
  startTime: number;
}

/** 计算将选定片段起点统一对齐到播放头后的起始时间列表。 */
export const computeAlignClipsToPlayhead = (
  items: readonly BatchTimingClipItem[],
  playheadMs: number
): BatchClipStartUpdate[] => {
  const targetStart = roundTimelineMs(Math.max(0, Number.isFinite(playheadMs) ? playheadMs : 0));
  return items.map((item) => ({
    clipId: item.clipId,
    startTime: targetStart
  }));
};

/**
 * 计算错帧顺排（Stagger）目标起始时间：
 * - 按 `(startTime, trackIndex, clipIndex, clipId)` 确定性排序，以最早片段的 `startTime` 为锚点；
 * - `stepMs === 0` 时首尾相接顺序排列（下一段从上一段终点 `startTime + duration` 开始）；
 * - `stepMs > 0` 时按固定步进 `anchor + index * stepMs` 依次错开起点。
 */
export const computeStaggerClipStarts = (
  items: readonly BatchTimingClipItem[],
  stepMs: number
): BatchClipStartUpdate[] => {
  if (items.length === 0) return [];
  const safeStep = Number.isFinite(stepMs) ? roundTimelineMs(Math.max(0, stepMs)) : 0;
  const sorted = [...items].sort(
    (a, b) =>
      a.startTime - b.startTime ||
      a.trackIndex - b.trackIndex ||
      a.clipIndex - b.clipIndex ||
      a.clipId.localeCompare(b.clipId)
  );
  const anchor = roundTimelineMs(Math.max(0, sorted[0]!.startTime));

  if (safeStep === 0) {
    let cursor = anchor;
    return sorted.map((item) => {
      const startTime = roundTimelineMs(cursor);
      cursor = roundTimelineMs(startTime + Math.max(0, item.duration));
      return { clipId: item.clipId, startTime };
    });
  }

  return sorted.map((item, index) => ({
    clipId: item.clipId,
    startTime: roundTimelineMs(anchor + index * safeStep)
  }));
};

export type TrimClipEdge = "start" | "end";

export interface RateStretchClipPlan {
  startTime: number;
  duration: number;
  baseKeyframeTimeMs?: number;
  keyframes?: Array<TimelineKeyframe | TimelineCameraKeyframe>;
  effects?: EffectInstance[];
}

const RATE_STRETCH_EDGE_EPSILON_MS = 0.05;
const RATE_STRETCH_MIN_EFFECT_SPAN_MS = 0.1;

const mapRateStretchTime = (
  timeMs: number,
  oldDuration: number,
  nextDuration: number,
  anchor: "start" | "end"
): number => {
  const ratio = nextDuration / oldDuration;
  const mapped = anchor === "start" ? timeMs * ratio : (timeMs - oldDuration) * ratio + nextDuration;
  return roundKeyframeTime(mapped);
};

const normalizeRateStretchEffectSpan = (start: number, end: number, duration: number): [number, number] => {
  const minSpan = Math.min(RATE_STRETCH_MIN_EFFECT_SPAN_MS, duration);
  let nextStart = Math.max(0, Math.min(duration, roundTimelineMs(start)));
  let nextEnd = Math.max(0, Math.min(duration, roundTimelineMs(end)));
  if (nextEnd - nextStart >= minSpan) return [nextStart, nextEnd];
  if (duration <= minSpan) return [0, duration];
  nextStart = Math.min(nextStart, duration - minSpan);
  nextEnd = Math.min(duration, Math.max(nextEnd, nextStart + minSpan));
  if (nextEnd - nextStart < minSpan) {
    nextStart = Math.max(0, duration - minSpan);
    nextEnd = duration;
  }
  return [roundTimelineMs(nextStart), roundTimelineMs(nextEnd)];
};

/**
 * 计算片段级 Rate Stretch 计划。
 * 右边缘以局部 0ms 为锚点，左边缘以原片段终点为锚点，关键帧和动态特效按同一比例映射。
 * 音频和分组片段故意排除，避免把音频源偏移或嵌套分组语义误当成时间重映射。
 */
export const computeRateStretchClipPlan = (
  clip: TimelineClip,
  nextStartTime: number,
  nextDuration: number
): RateStretchClipPlan | null => {
  if (
    clip.kind === "group" ||
    (clip.kind === "resource" && clip.sourceInMs !== undefined) ||
    !Number.isFinite(nextStartTime) ||
    !Number.isFinite(nextDuration) ||
    nextStartTime < 0 ||
    nextDuration <= 0 ||
    !Number.isFinite(clip.startTime) ||
    !Number.isFinite(clip.duration) ||
    clip.duration <= 0
  ) {
    return null;
  }

  const oldStart = roundTimelineMs(clip.startTime);
  const oldDuration = roundTimelineMs(clip.duration);
  const oldEnd = roundTimelineMs(oldStart + oldDuration);
  const start = roundTimelineMs(nextStartTime);
  const duration = roundTimelineMs(nextDuration);
  const rightAnchored = Math.abs(start - oldStart) <= RATE_STRETCH_EDGE_EPSILON_MS;
  const leftAnchored = Math.abs(start + duration - oldEnd) <= RATE_STRETCH_EDGE_EPSILON_MS;
  if (!rightAnchored && !leftAnchored) return null;

  const anchor = rightAnchored ? "start" : "end";
  const mapTime = (timeMs: number) => mapRateStretchTime(timeMs, oldDuration, duration, anchor);
  const sourceBase = clip.kind === "camera" ? getCameraBaseKeyframeTimeMs(clip) : getBaseKeyframeTimeMs(clip);
  const hasExplicitBase = clip.baseKeyframeTimeMs !== undefined || sourceBase !== 0;
  const mappedBase = mapTime(sourceBase);
  const nextBase = hasExplicitBase && mappedBase !== 0 ? mappedBase : undefined;

  const keyframes = clip.keyframes?.map((keyframe) => ({
    ...keyframe,
    timeMs: mapTime(keyframe.timeMs),
    properties: { ...keyframe.properties }
  }));

  const effects =
    clip.kind === "resource" && clip.effects?.length
      ? clip.effects.map((effect) => {
          const nextSpan = isDynamicEffect(effect)
            ? normalizeRateStretchEffectSpan(mapTime(effect.span[0]), mapTime(effect.span[1]), duration)
            : ([0, duration] as [number, number]);
          return {
            ...effect,
            span: nextSpan,
            range: [...effect.range] as [number, number],
            params: { ...effect.params },
            patch: { ...effect.patch }
          };
        })
      : undefined;

  return {
    startTime: start,
    duration,
    ...(nextBase === undefined ? {} : { baseKeyframeTimeMs: nextBase }),
    ...(keyframes ? { keyframes } : {}),
    ...(effects ? { effects } : {})
  };
};

export interface TrimClipToPlayheadPlan {
  startTime: number;
  duration: number;
  sourceInMs?: number;
}

export interface ComputeTrimClipToPlayheadOptions {
  minDurationMs: number;
  isAudio?: boolean;
  audioDurationMs?: number | null;
}

/**
 * 计算将单个非分组片段的起点或终点裁剪到播放头的目标区间：
 * - 播放头必须严格落在 `(startTime, startTime + duration)` 内且裁剪后时长 `>= minDurationMs`；
 * - 音频片段左裁同步推进 `sourceInMs` 并校验 `sourceInMs + duration` 不超过音频源总长。
 */
export const computeTrimClipToPlayhead = (
  clip: TimelineClip,
  edge: TrimClipEdge,
  playheadMs: number,
  options: ComputeTrimClipToPlayheadOptions
): TrimClipToPlayheadPlan | null => {
  if (clip.kind === "group") return null;
  if (
    !Number.isFinite(playheadMs) ||
    !Number.isFinite(clip.startTime) ||
    !Number.isFinite(clip.duration) ||
    clip.duration <= 0
  ) {
    return null;
  }

  const minDurationMs = Math.max(1, roundTimelineMs(options.minDurationMs));
  const targetMs = roundTimelineMs(playheadMs);
  const clipStart = roundTimelineMs(clip.startTime);
  const clipEnd = roundTimelineMs(clip.startTime + clip.duration);

  if (targetMs <= clipStart || targetMs >= clipEnd) {
    return null;
  }

  if (edge === "start") {
    const nextDuration = roundTimelineMs(clipEnd - targetMs);
    if (nextDuration < minDurationMs) return null;

    const isAudio = Boolean(options.isAudio) || (clip.kind === "resource" && clip.sourceInMs !== undefined);
    if (clip.kind === "resource" && isAudio) {
      const deltaStart = roundKeyframeTime(targetMs - clipStart);
      const nextSourceInMs = roundKeyframeTime((clip.sourceInMs ?? 0) + deltaStart);
      if (nextSourceInMs < 0) return null;
      if (
        typeof options.audioDurationMs === "number" &&
        Number.isFinite(options.audioDurationMs) &&
        options.audioDurationMs > 0 &&
        roundTimelineMs(nextSourceInMs + nextDuration) > roundTimelineMs(options.audioDurationMs) + 0.05
      ) {
        return null;
      }
      return {
        startTime: targetMs,
        duration: nextDuration,
        sourceInMs: nextSourceInMs
      };
    }

    return {
      startTime: targetMs,
      duration: nextDuration
    };
  }

  const nextDuration = roundTimelineMs(targetMs - clipStart);
  if (nextDuration < minDurationMs) return null;
  return {
    startTime: clipStart,
    duration: nextDuration
  };
};

export interface RippleDeleteTrackPlan {
  trackId: string;
  removedClipIds: string[];
  shifts: BatchClipStartUpdate[];
}

/**
 * 计算同轨涟漪删除方案：
 * - 遍历当前作用域全部未锁定普通轨道与未锁定（含父轨未锁定）子轨道；
 * - 移除目标片段后，将同轨后续片段按非负无重叠边界左移闭合空隙，保留未删除区间内部相对间距；
 * - 跨轨道与跨子轨道互不联动。
 */
export const computeSameTrackRippleDeletePlan = (
  tracks: ReadonlyArray<TimelineTrack>,
  targetClipIds: ReadonlyArray<string>
): RippleDeleteTrackPlan[] => {
  const wanted = new Set(targetClipIds);
  if (wanted.size === 0) return [];

  const plans: RippleDeleteTrackPlan[] = [];
  for (const parent of tracks) {
    const lanes: Array<{ track: TimelineTrack; locked: boolean }> = [
      { track: parent, locked: Boolean(parent.locked) },
      ...(parent.subTracks ?? []).map((sub) => ({
        track: sub,
        locked: Boolean(parent.locked || sub.locked)
      }))
    ];

    for (const { track, locked } of lanes) {
      if (locked || track.clips.length === 0) continue;
      if (!track.clips.some((clip) => wanted.has(clip.id))) continue;

      const sorted = [...track.clips].sort(
        (a, b) =>
          a.startTime - b.startTime ||
          a.duration - b.duration ||
          a.id.localeCompare(b.id)
      );

      const removedClipIds: string[] = [];
      const shifts: BatchClipStartUpdate[] = [];
      let accumulatedShift = 0;
      let maxKeptEnd = 0;
      let pendingRipple = false;

      for (const clip of sorted) {
        if (wanted.has(clip.id)) {
          removedClipIds.push(clip.id);
          pendingRipple = true;
          continue;
        }
        const shiftedStart = roundTimelineMs(clip.startTime - accumulatedShift);
        let nextStart = shiftedStart;
        if (pendingRipple) {
          if (shiftedStart > maxKeptEnd) {
            accumulatedShift = roundTimelineMs(accumulatedShift + (shiftedStart - maxKeptEnd));
            nextStart = maxKeptEnd;
          }
          pendingRipple = false;
        }
        nextStart = roundTimelineMs(Math.max(0, nextStart));
        if (nextStart !== clip.startTime) {
          shifts.push({ clipId: clip.id, startTime: nextStart });
        }
        maxKeptEnd = Math.max(maxKeptEnd, roundTimelineMs(nextStart + Math.max(0, clip.duration)));
      }

      if (removedClipIds.length > 0) {
        plans.push({ trackId: track.id, removedClipIds, shifts });
      }
    }
  }

  return plans;
};

export type ActiveTrackEffectSelection = {
  clipId: string;
  effectId: string;
};

export type ResolveActiveTrackEffectOptions = {
  savedTrackEffect?: ActiveTrackEffectSelection | null;
  savedClipEffectById?: Readonly<Record<string, string>> | null;
  selectedClipId?: string | null;
};

/** 返回轨道内带有至少一个附加特效的资源片段列表。 */
export const getTrackEffectClips = (track: TimelineTrack): TimelineResourceClip[] =>
  track.clips.filter(
    (clip): clip is TimelineResourceClip => clip.kind === "resource" && getActiveEffects(clip.effects).length > 0
  );

/**
 * 解析轨道当前单选展示的特效（胶片条叠层与「特效 (E)」子轨道共用）：
 * 1. 若显式保存的轨道级 `{ clipId, effectId }` 在当前轨道仍有效，优先保留；
 * 2. 若当前选中片段位于该轨道且含特效，优先展示该片段已记录的特效，否则回退到该片段最后添加的特效；
 * 3. 否则回退到轨道内最后一个含特效片段的最后添加特效（`effects[effects.length - 1]`），确保同一子轨道绝不重叠渲染多个特效。
 */
export const resolveActiveTrackEffect = (
  track: TimelineTrack,
  options: ResolveActiveTrackEffectOptions = {}
): ActiveTrackEffectSelection | null => {
  const effectClips = getTrackEffectClips(track);
  if (!effectClips.length) return null;

  const { savedTrackEffect, savedClipEffectById, selectedClipId } = options;
  if (savedTrackEffect) {
    const matchedClip = effectClips.find((clip) => clip.id === savedTrackEffect.clipId);
    if (matchedClip && getActiveEffects(matchedClip.effects).some((effect) => effect.id === savedTrackEffect.effectId)) {
      return { clipId: matchedClip.id, effectId: savedTrackEffect.effectId };
    }
  }

  const pickClipEffect = (clip: TimelineResourceClip): ActiveTrackEffectSelection | null => {
    const effects = clip.effects;
    if (!effects?.length) return null;
    const savedEffectId = savedClipEffectById?.[clip.id];
    if (savedEffectId && getActiveEffects(effects).some((effect) => effect.id === savedEffectId)) {
      return { clipId: clip.id, effectId: savedEffectId };
    }
    const activeEffects = getActiveEffects(effects);
    return activeEffects.length ? { clipId: clip.id, effectId: activeEffects[activeEffects.length - 1]!.id } : null;
  };

  if (selectedClipId) {
    const selectedClip = effectClips.find((clip) => clip.id === selectedClipId);
    const resolved = selectedClip ? pickClipEffect(selectedClip) : null;
    if (resolved) return resolved;
  }

  return pickClipEffect(effectClips[effectClips.length - 1]!);
};

/** 返回片段在时间轴单轨特效视图（胶片条叠层 / 特效 E 子轨道）中应展示的单个特效（0 或 1 项）。 */
export const resolveVisibleClipEffects = (
  track: TimelineTrack,
  clip: TimelineClip,
  options: ResolveActiveTrackEffectOptions = {}
) => {
  if (clip.kind !== "resource" || !clip.effects?.length) return [];
  const active = resolveActiveTrackEffect(track, options);
  if (!active || active.clipId !== clip.id) return [];
  const matched = getActiveEffects(clip.effects).find((effect) => effect.id === active.effectId);
  return matched ? [matched] : [];
};
