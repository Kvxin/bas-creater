import type { Ref } from "vue";
import { toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { createPathDanmu } from "@/core/danmuFactory";
import {
  hasMultiplePathContours,
  mergePathDanmusToCompound,
  simplifySvgPath,
  splitCompoundPathDanmu
} from "@/core/svgPath";
import { createTimelineId, visitTimelineClipEntries } from "@/core/timelineGroups";
import { clearTrackTypeIfEmpty, cloneClip } from "@/core/timelineTracks";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import type { PathDanmu } from "@/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import type { TimelineStoreContext } from "./context";

interface Source {
  track: TimelineTrack;
  clip: TimelineResourceClip;
  path: PathDanmu;
  binId: string | null;
}

const invalid = { ok: false, reason: "invalid" } as const;

/** 只平移已写入的轴。稀疏帧的另一轴仍从原有基态或前驱帧继承。 */
function translateMotion(
  clip: TimelineResourceClip,
  from: PathDanmu,
  to: PathDanmu,
  reference: CoordinateReferenceSize
) {
  for (const axis of ["x", "y"] as const) {
    const percent = (value: unknown) => parseFloat(toPercentCoordinate(value, axis, reference) ?? "0%");
    const delta = percent(to[axis]) - percent(from[axis]);
    for (const { properties } of clip.keyframes ?? []) {
      if (properties[axis] === undefined) continue;
      properties[axis] = toPercentCoordinate(`${percent(properties[axis]) + delta}%`, axis, reference);
    }
  }
}

export function createTimelinePathEditing(
  ctx: TimelineStoreContext,
  canvas: Ref<CoordinateReferenceSize>,
  parentSizes: Ref<Record<string, CoordinateReferenceSize>>,
  cleanupRemoved: (ids: Iterable<string>) => void
) {
  const sourceFor = (clipId: string): Source | null => {
    const location = ctx.findClipLocation(clipId);
    if (!location || ctx.isScopeLocked?.() || ctx.isTrackLocked(location.track.id)) return null;
    const { clip, track } = location;
    if (clip.kind !== "resource" || track.kind || track.type === "audio") return null;
    const asset = useAssetsStore().assets.find(a => a.id === clip.resourceId);
    if (!asset || asset.type !== "path" || asset.danmu.type !== "path") return null;
    const path: PathDanmu = { ...asset.danmu, ...clip.overrides, type: "path", id: asset.id };
    return { clip, track, path, binId: asset.binId };
  };

  const simplifyPath = (resourceId: string, clipId: string | null, tolerance: number, precision: number) => {
    const source = clipId ? sourceFor(clipId) : null;
    const path = clipId ? source?.path : useDanmuStore().danmus.find(item => item.id === resourceId);
    if (!path || path.id !== resourceId || path.type !== "path") return false;
    const result = simplifySvgPath(path.d ?? "", path.viewBox, tolerance, precision);
    if (!result || result.d === path.d) return false;
    if (source) source.clip.overrides = { ...source.clip.overrides, d: result.d };
    else useDanmuStore().updateDanmu(resourceId, { d: result.d });
    return true;
  };

  const mergeSources = (ids: readonly string[]) => {
    const sources: Source[] = [];
    for (const id of new Set(ids)) {
      const source = sourceFor(id);
      if (!source?.path.d || source.clip.parentClipId || source.clip.threeD) return null;
      sources.push(source);
    }
    return sources.length > 1 ? sources : null;
  };

  const canMergePathClips = (ids: readonly string[]) => ids.length > 1 && !!mergeSources(ids);
  const canSplitPathClip = (id: string) => {
    const source = sourceFor(id);
    return !!source && hasMultiplePathContours(source.path.d ?? "");
  };

  const inheritCameraTargets = (source: Source, ids: string[]) => {
    const expand = (list: string[]) => list.flatMap(id => (id === source.clip.id ? ids : [id]));
    visitTimelineClipEntries(ctx.rootTracks.value, ({ clip, parentTrack }) => {
      if (clip.kind !== "camera") return;
      if (clip.targetClipIds?.includes(source.clip.id)) clip.targetClipIds = expand(clip.targetClipIds);
      if (clip.inheritedTargets?.clipIds.includes(source.clip.id)) {
        clip.inheritedTargets.clipIds = expand(clip.inheritedTargets.clipIds);
      } else if (parentTrack?.id === source.track.id && (clip.scope ?? "track") === "track") {
        // 第一条仍在原轨，其余部件移动到相邻轨后继续受原轨摄像机控制。
        const prior = clip.inheritedTargets?.clipIds ?? [];
        clip.inheritedTargets = { trackId: source.track.id, clipIds: [...prior, ...ids.slice(1)] };
      }
    });
  };

  const replace = (sources: Source[], paths: PathDanmu[]) => {
    const first = sources[0]!;
    const { track, clip } = first;
    const split = paths.length > 1;
    const assets = useAssetsStore();
    // 所有坐标、关键帧、特效与 ID 先在副本上准备好；任一无效则不写入资源或轨道。
    const prepared: { resource: PathDanmu; next: TimelineResourceClip }[] = [];
    for (const [i, path] of paths.entries()) {
      const name = clip.name || path.name || track.name;
      const resource = createPathDanmu({
        ...path,
        id: undefined,
        name: split ? `${name} · ${i + 1}` : name,
        durationMs: clip.duration
      });
      const next = cloneClip(clip, i ? createTimelineId("track") : track.id);
      if (next.kind !== "resource") return invalid;
      next.resourceId = resource.id;
      next.name = resource.name;
      delete next.overrides;
      try {
        translateMotion(next, first.path, resource, canvas.value);
      } catch {
        return invalid;
      }
      prepared.push({ resource, next });
    }
    const clipIds = prepared.map(item => item.next.id);
    const removed = new Set(sources.map(source => source.clip.id));
    for (const { resource } of prepared) {
      assets.upsertAsset({ id: resource.id, type: "path", danmu: resource, binId: first.binId });
    }
    if (split) inheritCameraTargets(first, clipIds);
    const primary = prepared[0]!.next;
    for (const lane of new Set(sources.map(source => source.track))) {
      lane.clips = lane.clips.flatMap(c => (c.id === clip.id ? [primary] : removed.has(c.id) ? [] : [c]));
      clearTrackTypeIfEmpty(lane);
    }
    const adjacent: TimelineTrack[] = prepared.slice(1).map(({ resource, next }) => ({
      id: next.trackId,
      name: resource.name!,
      type: "danmu",
      visible: track.visible,
      solo: track.solo,
      locked: false,
      clips: [next]
    }));
    ctx.tracks.value.splice(ctx.tracks.value.indexOf(track) + 1, 0, ...adjacent);
    cleanupRemoved(removed);
    ctx.recalculateDuration();
    ctx.setSelectedClip(primary.id);
    return { ok: true, clipIds } as const;
  };

  const mergeSelectedPathClips = (ids: readonly string[] = ctx.selectedClipIds.value) => {
    const sources = mergeSources(ids);
    if (!sources) return invalid;
    const path = mergePathDanmusToCompound(
      sources.map(source => source.path),
      canvas.value
    );
    return path ? replace(sources, [path]) : invalid;
  };

  const splitPathClipSubpaths = (clipId: string) => {
    const source = sourceFor(clipId);
    if (!source) return invalid;
    const parent = source.clip.parentClipId;
    const positionReference = parent ? parentSizes.value[parent] : canvas.value;
    if (!positionReference?.width || !positionReference.height) return { ok: false, reason: "parent" } as const;
    const result = splitCompoundPathDanmu(source.path, canvas.value, positionReference);
    return result.ok ? replace([source], result.paths) : result;
  };

  return { canMergePathClips, canSplitPathClip, simplifyPath, mergeSelectedPathClips, splitPathClipSubpaths };
}
