import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip, TimelineMarker, TimelineTrack, TimelineWorkArea, TimelineWorkAreaRange } from "@/types/timeline";
import type { KeyframeReferenceSize } from "@/core/keyframes";
import { isTimeInMarkerScope, roundTimelineMs } from "@/core/timeline";
import { splitTimelineClipParts } from "@/core/splitClip";
import { getTimelineDuration } from "@/core/timelineGroups";
import { applyClipUpdates, areSubTracksExpanded, clearTrackTypeIfEmpty, collectResourceClipIdsFromClip } from "@/core/timelineTracks";

export type PlayheadDirection = "forward" | "backward";
export type InsertBlankOptions = { mode?: "keep" | "split"; shiftMarkers?: boolean };

export interface RippleContext {
  /** 传入根轨道树，剪辑时刻仍相对当前分组。 */
  groupPath?: readonly string[];
  resources?: ReadonlyMap<string, AnyDanmu>;
  audioDurations?: ReadonlyMap<string, number>;
  reference?: KeyframeReferenceSize;
  rootMarkers?: TimelineMarker[];
  markerScope?: { minMs: number; maxMs: number } | null;
  workArea?: TimelineWorkArea;
}

export interface TimeRipplePlan {
  tracks: TimelineTrack[];
  rootMarkers: TimelineMarker[];
  workArea: TimelineWorkArea;
  removedResourceIds: string[];
  skippedLockedTracks: number;
  protectedGroups: string[];
}

const validTime = (ms: number) => ms >= 0 && Number.isSafeInteger(Math.round(ms * 10));

export function selectClipsRelativeToPlayhead(
  tracks: readonly TimelineTrack[], playheadMs: number, direction: PlayheadDirection, options: { startsOnly?: boolean } = {}
): string[] {
  if (!validTime(playheadMs)) return [];
  const time = roundTimelineMs(playheadMs);
  const ids: string[] = [];
  for (const parent of tracks) {
    if (parent.locked) continue;
    for (const lane of [parent, ...(areSubTracksExpanded(parent) ? parent.subTracks ?? [] : [])]) {
      if (lane.locked) continue;
      for (const clip of lane.clips) {
        const start = roundTimelineMs(clip.startTime);
        const matches = direction === "backward" ? start < time
          : options.startsOnly ? start >= time : roundTimelineMs(clip.startTime + clip.duration) > time;
        if (matches) ids.push(clip.id);
      }
    }
  }
  return ids;
}

// 插空相当于在零宽窗口后右移；提取则移除非空窗口，右侧前移至窗口起点。
interface RippleWindow {
  from: number;
  to: number;
  shift: number;
  split: boolean;
  shiftMarkers: boolean;
}

export class LockedRippleReferenceError extends Error {}

// 仅复制实际有变化的路径，避免就地修改仍由原工程持有的轨道、子组和摄像机目标。
function mapChanged<T>(items: T[], transform: (item: T) => T): T[] {
  const next = items.map(transform);
  return next.some((item, i) => item !== items[i]) ? next : items;
}

interface RippleReferences {
  removed: ReadonlySet<string>;
  rightParts: ReadonlyMap<string, { id: string; endMs: number }>;
  leftEnd: number;
  rightStart: number;
}

/** 按编辑后的根时间处理引用。只有未同拆且横跨两侧的镜头才同时保留左右目标。 */
function resolveRippleReferences(clip: TimelineClip, start: number, refs: RippleReferences): TimelineClip {
  const { removed, rightParts, leftEnd, rightStart } = refs;
  if (clip.kind === "resource" && clip.parentClipId) {
    if (removed.has(clip.parentClipId)) {
      const next = { ...clip };
      delete next.parentClipId;
      return next;
    }
    const right = rightParts.get(clip.parentClipId);
    if (right && start >= rightStart && start < right.endMs) return { ...clip, parentClipId: right.id };
  }
  if (clip.kind !== "camera") return clip;
  const end = roundTimelineMs(start + clip.duration);
  const targets = (ids: string[]) => {
    const kept: string[] = [];
    const additions: string[] = [];
    for (const id of ids) {
      if (removed.has(id)) continue;
      const right = rightParts.get(id);
      if (!right || end <= rightStart || start >= right.endMs) kept.push(id);
      else if (start >= leftEnd) kept.push(right.id);
      else {
        kept.push(id);
        additions.push(right.id);
      }
    }
    if (additions.length) return [...kept, ...new Set(additions)];
    return kept.length === ids.length && kept.every((id, i) => id === ids[i]) ? ids : kept;
  };
  const explicit = clip.targetClipIds && targets(clip.targetClipIds);
  const inherited = clip.inheritedTargets && targets(clip.inheritedTargets.clipIds);
  if (explicit === clip.targetClipIds && inherited === clip.inheritedTargets?.clipIds) return clip;
  const next = { ...clip };
  if (explicit) next.targetClipIds = explicit;
  if (inherited && clip.inheritedTargets) next.inheritedTargets = { ...clip.inheritedTargets, clipIds: inherited };
  return next;
}

function planRipple(rootTracks: TimelineTrack[], edit: RippleWindow, context: RippleContext): TimeRipplePlan {
  const { from, to, shift, split } = edit;
  let tracks = rootTracks;
  let scopeOffset = 0;
  for (const id of context.groupPath ?? []) {
    const group = tracks.flatMap(track => track.clips).find(clip => clip.id === id);
    if (group?.kind !== "group") throw new RangeError("Invalid ripple scope");
    tracks = group.tracks;
    scopeOffset += group.startTime;
  }
  const removedResourceIds: string[] = [];
  const protectedGroups: string[] = [];
  const rightParts = new Map<string, { id: string; endMs: number }>();
  let skippedLockedTracks = 0;

  const move = (ms: number) => {
    const next = ms + shift;
    if (!validTime(next)) throw new RangeError("Invalid ripple time");
    return roundTimelineMs(next);
  };
  const editClip = (clip: TimelineClip, lane: TimelineTrack): TimelineClip[] => {
    const start = roundTimelineMs(clip.startTime);
    const end = roundTimelineMs(clip.startTime + clip.duration);
    if (start >= to) return [{ ...clip, startTime: move(start) }];
    // 空组按起点归属：[In, Out) 包含恰在 In 的空组，Out 已由上面的移动分支处理。
    if (start >= from && end <= to) {
      collectResourceClipIdsFromClip(clip, removedResourceIds);
      return [];
    }
    if (end <= from || !split) return [clip];
    if (clip.kind === "group") {
      protectedGroups.push(clip.name || clip.id);
      return [clip];
    }
    if (end <= to) {
      // 仅裁右边缘，保留窗口外的关键帧以支持再次拉长。
      const left = { ...clip };
      applyClipUpdates(left, { duration: roundTimelineMs(from - start) });
      return [left];
    }

    const resource = clip.kind === "resource" ? context.resources?.get(clip.resourceId) : undefined;
    if (clip.kind === "resource" && !resource) {
      const duration = context.audioDurations?.get(clip.resourceId);
      const source = clip.sourceInMs ?? 0;
      if (lane.type !== "audio" || !validTime(source) || duration === undefined || !validTime(duration) ||
          roundTimelineMs(source + clip.duration) > roundTimelineMs(duration)) {
        throw new RangeError("Missing resource or invalid audio source window");
      }
    }
    // 两端从原动画独立求值，避免将第一处切分的量化误差带入第二处。
    const cut = (at: number) => splitTimelineClipParts(clip, resource, roundTimelineMs(at - start), context.reference);
    const parts = cut(to);
    const right = parts.right;
    right.startTime = move(to);
    if (start >= from) {
      right.id = clip.id;
      return [right];
    }
    if (clip.kind === "resource") {
      rightParts.set(clip.id, { id: right.id, endMs: roundTimelineMs(scopeOffset + right.startTime + right.duration) });
    }
    return [from === to ? parts.left : cut(from).left, right];
  };

  const editLane = <T extends TimelineTrack>(lane: T): T => {
    if (lane.locked) {
      skippedLockedTracks++;
      return lane;
    }
    const clips = lane.clips.flatMap(clip => editClip(clip, lane));
    if (clips.length === lane.clips.length && clips.every((clip, i) => clip === lane.clips[i])) return lane;
    return { ...lane, clips: clips.sort((a, b) => a.startTime - b.startTime) };
  };
  const nextTracks = mapChanged(tracks, parent => {
    let next = editLane(parent);
    const original = parent.subTracks;
    if (parent.locked) skippedLockedTracks += original?.length ?? 0;
    else if (original) {
      const subs = original.map(editLane);
      if (subs.some((sub, i) => sub !== original[i])) {
        const subTracks = subs.filter((sub, i) => sub.clips.length || sub === original[i]);
        next = { ...next, subTracks };
        if (!subTracks.length) {
          delete next.subTracks;
          delete next.subTracksCollapsed;
        }
      }
    }
    if (next !== parent) clearTrackTypeIfEmpty(next);
    return next;
  });

  // 所有右段 ID 确定后才挂回根树。与 visitTimelineClipEntries 一样向下传递父轨和祖先锁。
  const refs: RippleReferences = {
    removed: new Set(removedResourceIds), rightParts,
    leftEnd: roundTimelineMs(scopeOffset + from), rightStart: roundTimelineMs(scopeOffset + to + shift)
  };
  const visitLane = <T extends TimelineTrack>(lane: T, offset: number, ancestorLocked: boolean): T => {
    const locked = ancestorLocked || lane.locked;
    const clips = mapChanged(lane.clips, clip => {
      const start = offset + clip.startTime;
      if (clip.kind === "group") {
        const children = visitScope(clip.tracks, start, locked);
        return children === clip.tracks ? clip : { ...clip, tracks: children, duration: getTimelineDuration(children) };
      }
      const next = resolveRippleReferences(clip, roundTimelineMs(start), refs);
      if (locked && next !== clip) throw new LockedRippleReferenceError();
      return next;
    });
    const subs = lane.subTracks && mapChanged(lane.subTracks, sub => visitLane(sub, offset, locked));
    if (clips === lane.clips && subs === lane.subTracks) return lane;
    return { ...lane, clips, ...(subs ? { subTracks: subs } : {}) };
  };
  const visitScope = (scope: TimelineTrack[], offset: number, locked: boolean): TimelineTrack[] => {
    const source = scope === tracks ? nextTracks : scope;
    return mapChanged(source, lane => visitLane(lane, offset, locked));
  };
  const plannedRoot = nextTracks === tracks ? rootTracks
    : rootTracks === tracks && !rightParts.size && !removedResourceIds.length ? nextTracks
    : visitScope(rootTracks, 0, false);

  const markers = context.rootMarkers ?? [];
  const scope = context.markerScope;
  const nextMarkers = !edit.shiftMarkers ? markers : markers.flatMap(marker => {
    if (!isTimeInMarkerScope(marker.timeMs, scope)) return [marker];
    const local = roundTimelineMs(marker.timeMs - (scope?.minMs ?? 0));
    if (local < from) return [marker];
    return local < to ? [] : [{ ...marker, timeMs: move(marker.timeMs) }];
  });
  const movePoint = (point?: number | null) => {
    if (shift < 0 || point == null) return null;
    return point >= from ? move(point) : point;
  };
  const changedMarkers = nextMarkers.length !== markers.length || nextMarkers.some((m, i) => m !== markers[i]);
  return {
    tracks: plannedRoot,
    rootMarkers: changedMarkers ? nextMarkers.sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id)) : markers,
    workArea: { inMs: movePoint(context.workArea?.inMs), outMs: movePoint(context.workArea?.outMs) },
    removedResourceIds, skippedLockedTracks, protectedGroups
  };
}

export function planInsertBlankTime(
  tracks: TimelineTrack[], playheadMs: number, deltaMs: number, options: RippleContext & InsertBlankOptions = {}
): TimeRipplePlan | null {
  if (!validTime(playheadMs) || !validTime(deltaMs) || !validTime(playheadMs + deltaMs)) return null;
  const from = roundTimelineMs(playheadMs);
  const shift = roundTimelineMs(deltaMs);
  if (shift <= 0) return null;
  return planRipple(tracks, { from, to: from, shift, split: options.mode === "split", shiftMarkers: options.shiftMarkers !== false }, options);
}

export function planExtractWorkArea(
  tracks: TimelineTrack[], range: TimelineWorkAreaRange, context: RippleContext = {}
): TimeRipplePlan | null {
  if (!validTime(range.startMs) || !validTime(range.endMs)) return null;
  const from = roundTimelineMs(range.startMs);
  const to = roundTimelineMs(range.endMs);
  if (from >= to) return null;
  return planRipple(tracks, { from, to, shift: -roundTimelineMs(to - from), split: true, shiftMarkers: true }, context);
}
