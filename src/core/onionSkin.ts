import type { AnyDanmu } from "@/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import {
  collectRelevantCamerasForClip,
  getCameraBaseKeyframeTimeMs,
  resolveActiveCameraEntry,
  type CameraSceneContext
} from "@/core/camera";
import { isClipActiveAtPlayhead, sortCanvasOverlayItems } from "@/core/canvasZOrder";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { sampleClipDanmusAtTime, type FilmstripDanmuItem } from "@/core/filmstrip";
import { resolveGroupPreviewCompilation, type GroupPreviewOptions } from "@/core/groupPreview";
import { getBaseKeyframeTimeMs } from "@/core/keyframes";
import { getSteppedFrameIndex, roundTimelineMs, stepFrameTimeMs } from "@/core/timeline";
import { flattenTimelineClips, visitTimelineClips } from "@/core/timelineGroups";

export const ONION_FRAME_STEPS = [1, 2, 3, 5] as const;

export interface OnionSkinConfig {
  enabled: boolean;
  mode: "frames" | "keyframes";
  scope: "selection" | "all";
  prevCount: number;
  nextCount: number;
  frameStep: (typeof ONION_FRAME_STEPS)[number];
  maxOpacity: number;
  layerOrder: "below" | "above";
}

export const DEFAULT_ONION_SKIN: Readonly<OnionSkinConfig> = {
  enabled: false,
  mode: "frames",
  scope: "selection",
  prevCount: 2,
  nextCount: 2,
  frameStep: 1,
  maxOpacity: 0.38,
  layerOrder: "below"
};

interface OnionSkinSample {
  timeMs: number;
  direction: "prev" | "next";
  rank: number;
  alpha: number;
}

export interface OnionSkinFrame extends OnionSkinSample {
  items: (FilmstripDanmuItem & { clipId: string })[];
}

/** 时刻列表已在场景变化时排序去重；拖动播放头只查找相邻槽位。 */
export function computeOnionSkinSamples(
  config: OnionSkinConfig,
  currentTimeMs: number,
  durationMs: number,
  fps: number,
  keyframeTimes: readonly number[] = []
): OnionSkinSample[] {
  if (!config.enabled || !Number.isFinite(currentTimeMs) || !(durationMs > 0)) return [];
  const samples: OnionSkinSample[] = [];
  const opacity = Math.min(0.7, Math.max(0.1, config.maxOpacity));
  let left = 0;
  let right = keyframeTimes.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (keyframeTimes[mid]! < currentTimeMs) left = mid + 1;
    else right = mid;
  }
  const after = keyframeTimes[left] === currentTimeMs ? left + 1 : left;
  for (const direction of ["prev", "next"] as const) {
    const prev = direction === "prev";
    const count = Math.min(5, Math.trunc(prev ? config.prevCount : config.nextCount));
    for (let rank = 1; rank <= count; rank++) {
      let timeMs: number | undefined;
      if (config.mode === "frames") {
        const delta = (prev ? -rank : rank) * config.frameStep;
        timeMs = stepFrameTimeMs(currentTimeMs, delta, fps);
        if (timeMs === 0 && getSteppedFrameIndex(currentTimeMs, delta, fps) < 0) break;
      } else {
        timeMs = keyframeTimes[prev ? left - rank : after + rank - 1];
      }
      if (timeMs === undefined || timeMs < 0 || timeMs > durationMs || timeMs === currentTimeMs) break;
      samples.push({ timeMs, direction, rank, alpha: opacity * (1 - (rank - 1) / (count + 0.6)) });
    }
  }
  return samples.sort((a, b) => b.rank - a.rank);
}

/** 与 BAS 舞台共用根时间和可见范围。未选中的祖先只提供变换与层叠上下文。 */
export function buildOnionSkinScene(
  tracks: TimelineTrack[],
  resourcesById: ReadonlyMap<string, AnyDanmu>,
  cameraScene: CameraSceneContext,
  selectedIds: ReadonlySet<string> | null,
  groupPreview?: GroupPreviewOptions
) {
  const clips = new Map<string, TimelineResourceClip>();
  const targets = new Set<string>();
  const visual = selectedIds?.size === 0 ? [] : tracks.filter(track => track.type !== "audio");
  const preview = groupPreview && resolveGroupPreviewCompilation(visual, groupPreview);
  const offsetMs = roundTimelineMs(preview?.target?.offsetMs ?? 0);
  const endMs = preview?.target ? roundTimelineMs(offsetMs + preview.target.group.duration) : Infinity;
  const selected = selectedIds && new Set(selectedIds);
  if (selected?.size) {
    visitTimelineClips(preview?.target?.group.tracks ?? visual, clip => {
      if (clip.kind !== "group" || !selectedIds?.has(clip.id)) return;
      visitTimelineClips(clip.tracks, child => selected.add(child.id));
    });
  }
  if (!selected || selected.size) {
    for (const clip of preview?.clips ?? flattenTimelineClips(visual)) {
      if (clip.duration <= 0 || !resourcesById.has(clip.resourceId)) continue;
      clips.set(clip.id, { ...clip, startTime: roundTimelineMs(clip.startTime) });
      if (!selected || selected.has(clip.id)) targets.add(clip.id);
    }
  }

  const chains = new Map<string, TimelineResourceClip[]>();
  const required = new Set<string>();
  for (const id of targets) {
    const chain = [clips.get(id)!];
    let root = chain[0]!;
    while (root.parentClipId) {
      const parent = clips.get(root.parentClipId);
      if (!parent || chain.includes(parent)) break;
      chain.push(parent);
      root = parent;
    }
    if (root.parentClipId) continue;
    chains.set(id, chain);
    for (const clip of chain) required.add(clip.id);
  }

  // zIndex 是静态属性。先按轨道顺序对完整父链排序，再裁掉仅用于参照的祖先。
  const entries = [...clips.values()].filter(clip => required.has(clip.id)).map(clip => ({
    clipId: clip.id,
    parentClipId: clip.parentClipId,
    danmu: { zIndex: clip.overrides?.zIndex ?? resourcesById.get(clip.resourceId)?.zIndex }
  }));
  const layers = sortCanvasOverlayItems(entries).flatMap(({ clipId }) => {
    const chain = chains.get(clipId);
    return chain ? [chain] : [];
  });
  return { layers, clips, resourcesById, cameraScene, offsetMs, endMs };
}

type OnionSkinScene = ReturnType<typeof buildOnionSkinScene>;

export function collectOnionSkinKeyframes({ layers, cameraScene, offsetMs, endMs }: OnionSkinScene): number[] {
  const times = new Set<number>();
  for (const chain of layers) {
    const active = (time: number) =>
      time >= offsetMs && time <= endMs && chain.every(clip => isClipActiveAtPlayhead(clip, time));
    for (const clip of chain) {
      const add = (localTime: number) => {
        const time = roundTimelineMs(clip.startTime + localTime);
        if (localTime >= 0 && active(time)) times.add(time);
      };
      add(getBaseKeyframeTimeMs(clip));
      for (const key of clip.keyframes ?? []) add(key.timeMs);
    }
    const root = chain[chain.length - 1]!;
    if (!root.threeD || cameraScene.disabled) continue;
    for (const camera of collectRelevantCamerasForClip(cameraScene, root.id)) {
      const add = (localTime: number) => {
        const time = roundTimelineMs(camera.absStartMs + localTime);
        if (localTime < 0 || !active(time) || times.has(time)) return;
        // 排除同一时刻被更高优先级机位覆盖的关键帧。
        if (resolveActiveCameraEntry(cameraScene, root.id, time, false) === camera) times.add(time);
      };
      add(getCameraBaseKeyframeTimeMs(camera.clip));
      for (const key of camera.clip.keyframes ?? []) add(key.timeMs);
    }
  }
  return [...times].map(time => roundTimelineMs(time - offsetMs)).sort((a, b) => a - b);
}

export function sampleOnionSkinFrames(
  scene: OnionSkinScene,
  samples: readonly OnionSkinSample[],
  reference: CoordinateReferenceSize
): OnionSkinFrame[] {
  const { layers, clips, resourcesById, cameraScene } = scene;
  return samples.map(sample => {
    const time = roundTimelineMs(scene.offsetMs + sample.timeMs);
    const items: OnionSkinFrame["items"] = [];
    for (const chain of layers) {
      if (!chain.every(clip => isClipActiveAtPlayhead(clip, time))) continue;
      const clip = chain[0]!;
      const [item] = sampleClipDanmusAtTime({
        clip, localTimeMs: time - clip.startTime, resourcesById, allClipsById: clips, reference, cameraScene
      });
      if (item) items.push({ clipId: clip.id, ...item });
    }
    return { ...sample, items };
  });
}
