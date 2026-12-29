import type { TimelineTrack } from "@/types/timeline";
import { getTrackLanes } from "@/core/timelineGroups";

export const MIN_TRACK_HEIGHT = 36;
export const DEFAULT_TRACK_HEIGHT = 40;
export const MAX_TRACK_HEIGHT = 160;
const KEY = "danmakucut:track-heights:v1";
const MAX_PROJECTS = 32;
const MAX_HEIGHTS = 1024;

type Entry = [string, number];
type Project = [string, Entry[]];

function readProjects(): Project[] {
  const value = localStorage.getItem(KEY);
  if (!value) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_PROJECTS).flatMap((entry): Project[] => {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !Array.isArray(entry[1])) return [];
    const heights = entry[1].slice(-MAX_HEIGHTS).filter((pair): pair is Entry =>
      Array.isArray(pair) && typeof pair[0] === "string" && pair[0].length > 0 && Number.isInteger(pair[1]) &&
      pair[1] >= MIN_TRACK_HEIGHT && pair[1] <= MAX_TRACK_HEIGHT && pair[1] !== DEFAULT_TRACK_HEIGHT
    );
    return [[entry[0], heights]];
  });
}

export function readTrackHeights(projectId: string) {
  try {
    return new Map(readProjects().find(([id]) => id === projectId)?.[1]);
  } catch {
    return new Map<string, number>();
  }
}

/** 只在提交视图操作时收集存活 ID，避免切换分组时误删其他层级的高度。 */
export function saveTrackHeights(projectId: string, heights: ReadonlyMap<string, number>, root: TimelineTrack[]) {
  const ids = new Set<string>();
  function collect(tracks: TimelineTrack[]) {
    for (const track of getTrackLanes(tracks)) {
      ids.add(track.id);
      for (const clip of track.clips) if (clip.kind === "group") collect(clip.tracks);
    }
  }
  collect(root);
  const current = [...heights].filter(([id]) => ids.has(id)).slice(-MAX_HEIGHTS);
  try {
    const projects = readProjects().filter(([id]) => id !== projectId);
    if (current.length) projects.push([projectId, current]);
    localStorage.setItem(KEY, JSON.stringify(projects.slice(-MAX_PROJECTS)));
  } catch {
    // 存储不可用或已满时保留本次编辑器中的布局，不影响工程读写。
  }
}
