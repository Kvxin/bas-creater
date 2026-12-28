import type { CoordinateReferenceSize } from "@/core/coordinates";
import { getTrackLanes } from "@/core/timelineGroups";
import type { ProjectAsset, ProjectBin } from "@/types/storage";
import type { TimelineClip, TimelineMarker, TimelineTrack } from "@/types/timeline";

/** 仅这些快照字段决定是否新增历史；选区和当前分组只随快照还原。 */
export interface ProjectHistoryData {
  tracks: TimelineTrack[];
  markers: TimelineMarker[];
  fps: number;
  canvas: CoordinateReferenceSize;
  assets: ProjectAsset[];
  bins: ProjectBin[];
  loadedAudioIds: string[];
}

type TrackAction = "lock" | "unlock" | "show" | "hide" | "mute" | "unmute" | "solo" | "unsolo" | "rename" | "edit";
export type ProjectHistorySummary =
  | { code: "canvasResized"; params: CoordinateReferenceSize }
  | { code: "fpsChanged"; params: { fps: number } }
  | { code: "markersAdded" | "markersRemoved" | "markersUpdated"; params: { count: number } }
  | { code: "trackUpdated"; params: { action: TrackAction } }
  | { code: "keyframesUpdated"; params: { kind: "camera" | "danmu" | "mixed" } }
  | { code: "trackAdded" | "trackRemoved" | "trackReordered" | "groupChanged" | "clipsAdded" | "clipsRemoved"
      | "clipsMoved" | "clipsTrimmed" | "effectsUpdated" | "clipPropertiesUpdated" | "assetUpdated"
      | "assetsChanged" | "binsChanged" | "projectEdited" };

// 输入来自 JSON 快照，字段顺序沿用工程序列化顺序。
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

function indexTimeline(tracks: TimelineTrack[]) {
  const lanes = new Map<string, TimelineTrack>();
  const clips = new Map<string, { clip: TimelineClip; groupId?: string }>();
  const visit = (scope: TimelineTrack[], groupId?: string) => {
    for (const lane of getTrackLanes(scope)) {
      lanes.set(lane.id, lane);
      for (const clip of lane.clips) {
        clips.set(clip.id, { clip, groupId });
        if (clip.kind === "group") visit(clip.tracks, clip.id);
      }
    }
  };
  visit(tracks);
  return { lanes, clips };
}

function trackAction(a: TimelineTrack, b: TimelineTrack): TrackAction | undefined {
  if (a.name !== b.name) return "rename";
  if (a.locked !== b.locked) return b.locked ? "lock" : "unlock";
  if (a.visible !== b.visible) return b.visible ? "show" : "hide";
  if (!!a.muted !== !!b.muted) return b.muted ? "mute" : "unmute";
  if (!!a.solo !== !!b.solo) return b.solo ? "solo" : "unsolo";
}

function timelineSummary(before: TimelineTrack[], after: TimelineTrack[]): ProjectHistorySummary {
  const old = indexTimeline(before);
  const next = indexTimeline(after);
  let added = false, removed = false, moved = false, trimmed = false, properties = false, effects = false;
  let camera = false, danmu = false;
  for (const [id, { clip }] of old.clips) {
    if (next.clips.has(id)) continue;
    if (clip.kind === "group") return { code: "groupChanged" };
    removed = true;
  }
  for (const [id, { clip, groupId }] of next.clips) {
    const previous = old.clips.get(id);
    if (!previous) {
      if (clip.kind === "group") return { code: "groupChanged" };
      added = true;
      continue;
    }
    if (previous.groupId !== groupId) return { code: "groupChanged" };
    const a = previous.clip;
    if (a.startTime !== clip.startTime || a.trackId !== clip.trackId) moved = true;
    // 分组时长随子片段自动变化，不能把子片段移动或关键帧编辑误判为裁剪。
    if (clip.kind === "group") {
      if (a.name !== clip.name || a.disabled !== clip.disabled || a.cameraPassthrough !== clip.cameraPassthrough) {
        properties = true;
      }
      continue;
    }
    if (a.duration !== clip.duration || a.sourceInMs !== clip.sourceInMs) trimmed = true;
    if (a.baseKeyframeTimeMs !== clip.baseKeyframeTimeMs || differs(a.keyframes, clip.keyframes)) {
      if (clip.kind === "camera") camera = true;
      else danmu = true;
    }
    if (differs(a.effects, clip.effects)) effects = true;
    if (!properties && differs(a, clip)) properties = true;
  }
  // 新建轨道并放入素材、裁剪同时移动起点/关键帧等复合操作只展示一次主因。
  if (added && removed) return { code: "projectEdited" };
  if (added) return { code: "clipsAdded" };
  if (removed) return { code: "clipsRemoved" };
  if (trimmed) return { code: "clipsTrimmed" };
  if (moved) return { code: "clipsMoved" };
  if (camera || danmu) return { code: "keyframesUpdated", params: { kind: camera && danmu ? "mixed" : camera ? "camera" : "danmu" } };
  if (effects) return { code: "effectsUpdated" };
  if (properties) return { code: "clipPropertiesUpdated" };
  if (next.lanes.size !== old.lanes.size) return { code: next.lanes.size > old.lanes.size ? "trackAdded" : "trackRemoved" };
  if (differs([...old.lanes.keys()], [...next.lanes.keys()])) return { code: "trackReordered" };
  for (const [id, lane] of next.lanes) {
    const action = trackAction(old.lanes.get(id)!, lane);
    if (action) return { code: "trackUpdated", params: { action } };
  }
  return { code: "trackUpdated", params: { action: "edit" } };
}

/** 只在落栈时比较两个快照；保留语义键，显示时再按当前语言翻译。 */
export function summarizeProjectHistoryChange(before: ProjectHistoryData, after: ProjectHistoryData): ProjectHistorySummary {
  if (differs(before.canvas, after.canvas)) return { code: "canvasResized", params: { ...after.canvas } };
  if (before.fps !== after.fps) return { code: "fpsChanged", params: { fps: after.fps } };
  if (differs(before.markers, after.markers)) {
    const old = new Map(before.markers.map(marker => [marker.id, marker]));
    const added = after.markers.filter(marker => !old.has(marker.id)).length;
    const removed = old.size + added - after.markers.length;
    if (added && !removed) return { code: "markersAdded", params: { count: added } };
    if (removed && !added) return { code: "markersRemoved", params: { count: removed } };
    const count = after.markers.filter(marker => differs(old.get(marker.id), marker)).length;
    return { code: "markersUpdated", params: { count: count || after.markers.length } };
  }
  if (differs(before.tracks, after.tracks)) return timelineSummary(before.tracks, after.tracks);
  if (differs(before.bins, after.bins)) return { code: "binsChanged" };
  if (differs(before.assets, after.assets)) {
    const sameList = before.assets.length === after.assets.length && after.assets.every((asset, i) =>
      asset.id === before.assets[i]?.id && asset.binId === before.assets[i]?.binId);
    return { code: sameList ? "assetUpdated" : "assetsChanged" };
  }
  return { code: "projectEdited" };
}
