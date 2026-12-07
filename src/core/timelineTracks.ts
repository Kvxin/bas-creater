import type { AnyDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";
import type { TimelineClip, TimelineTrack, TimelineTrackType } from "@/types/timeline";
import { normalizeCameraKeyframes, pickCameraTransformProperties } from "@/core/camera";
import { sliceEffects } from "@/core/effects";
import { normalizeKeyframes, roundKeyframeTime } from "@/core/keyframes";
import { createTimelineId } from "@/core/timelineGroups";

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
  }
};

/** 拥有子轨道的普通轨道仍是弹幕轨道，不能当作空轨道改成音频轨道。 */
export const isTrackEmpty = (track: TimelineTrack) => track.clips.length === 0 && !track.subTracks?.length;

export const clearTrackTypeIfEmpty = (track: TimelineTrack) => {
  if (isTrackEmpty(track)) {
    track.type = undefined;
    track.visible = true;
    track.muted = false;
  }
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
  if (clip.effects && !clip.effects.length) delete clip.effects;
};

export const cloneClip = (source: TimelineClip, trackId: string): TimelineClip => {
  const cloned: TimelineClip = JSON.parse(JSON.stringify(source));
  const clipIdMap = new Map<string, string>();
  const trackIdMap = new Map<string, string>();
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
  regenerate(cloned, trackId);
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
  remapReferences(cloned);
  return cloned;
};
