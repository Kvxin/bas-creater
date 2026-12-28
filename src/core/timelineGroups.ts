import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { isDanmuTrackEffectivelyVisible } from "@/core/timelineVisibility";

const TIMELINE_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const TIMELINE_ID_UNBIASED_MAX = 252; // 36 * 7 = 252 <= 256，消除取模偏差

/**
 * 生成紧凑的无连字符纯字母数字时间轴 ID（如 `clip_972utgp`），
 * 确保 `basNameForClip` 直接输出短名称 `obj_clip_972utgp`，绝不触发含 `-` UUID 的 143 字符十六进制转义膨胀。
 */
export const createTimelineId = (prefix: string, length = 7): string => {
  let suffix = "";
  const buf = new Uint8Array(length * 2);
  while (suffix.length < length) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && suffix.length < length; i += 1) {
      const byte = buf[i]!;
      if (byte < TIMELINE_ID_UNBIASED_MAX) {
        suffix += TIMELINE_ID_ALPHABET[byte % 36];
      }
    }
  }
  return `${prefix}_${suffix}`;
};

/** 按显示顺序展开普通轨道与其子轨道。 */
export const getTrackLanes = (tracks: TimelineTrack[]): TimelineTrack[] =>
  tracks.flatMap((track) => [track, ...(track.subTracks ?? [])]);

export const getTimelineDuration = (tracks: TimelineTrack[]): number =>
  getTrackLanes(tracks).reduce(
    (maximum, track) => track.clips.reduce((end, clip) => Math.max(end, clip.startTime + clip.duration), maximum),
    0
  );

export const updateGroupDurations = (tracks: TimelineTrack[]): number => {
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.kind === "group") {
        const nextDuration = updateGroupDurations(clip.tracks);
        if (clip.duration !== nextDuration) clip.duration = nextDuration;
      }
    }
  }
  return getTimelineDuration(tracks);
};

export const visitTimelineClips = (tracks: TimelineTrack[], visit: (clip: TimelineClip) => void) => {
  for (const track of getTrackLanes(tracks)) {
    for (const clip of track.clips) {
      visit(clip);
      if (clip.kind === "group") visitTimelineClips(clip.tracks, visit);
    }
  }
};

export interface TimelineClipVisitEntry {
  clip: TimelineClip;
  track: TimelineTrack;
  parentTrack?: TimelineTrack;
  locked: boolean;
}

/**
 * 遍历全部时间轴片段（含隐藏轨道、子轨道与嵌套分组），并解析包含父轨道及祖先分组在内的有效锁定态。
 */
export const visitTimelineClipEntries = (
  tracks: TimelineTrack[],
  visit: (entry: TimelineClipVisitEntry) => void,
  ancestorLocked = false
) => {
  for (const parent of tracks) {
    for (const track of [parent, ...(parent.subTracks ?? [])]) {
      const parentTrack = track === parent ? undefined : parent;
      const locked = ancestorLocked || Boolean(track.locked || parentTrack?.locked);
      for (const clip of track.clips) {
        visit({ clip, track, parentTrack, locked });
        if (clip.kind === "group") {
          visitTimelineClipEntries(clip.tracks, visit, locked);
        }
      }
    }
  }
};

/** 统计资源在时间轴（含隐藏轨与嵌套分组）中的全部引用次数。 */
export const countResourceReferences = (tracks: TimelineTrack[], resourceId: string): number => {
  let count = 0;
  visitTimelineClips(tracks, (clip) => {
    if (clip.kind === "resource" && clip.resourceId === resourceId) {
      count += 1;
    }
  });
  return count;
};

export const flattenTimelineClips = (tracks: TimelineTrack[], offsetMs = 0): TimelineResourceClip[] => {
  const clips: TimelineResourceClip[] = [];
  for (const track of tracks) {
    if (!isDanmuTrackEffectivelyVisible(tracks, track)) continue;
    for (const clip of track.clips) {
      if (clip.disabled) continue;
      const startTime = offsetMs + clip.startTime;
      if (clip.kind === "group") {
        clips.push(...flattenTimelineClips(clip.tracks, startTime));
      } else if (clip.kind === "resource") {
        clips.push({ ...clip, startTime });
      }
    }
  }
  return clips;
};

/** 递归查找任意片段所在的嵌套分组路径（顶层返回 []，未找到返回 null）。 */
export const findClipGroupPath = (tracks: TimelineTrack[], clipId: string): string[] | null => {
  for (const track of getTrackLanes(tracks)) {
    for (const clip of track.clips) {
      if (clip.id === clipId) return [];
      if (clip.kind === "group") {
        const nested = findClipGroupPath(clip.tracks, clipId);
        if (nested !== null) return [clip.id, ...nested];
      }
    }
  }
  return null;
};
