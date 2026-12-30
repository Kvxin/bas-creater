import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { useTimelineStore } from "./timeline";
import { useDanmuStore } from "./danmu";
import { useAssetsStore } from "./assets";
import { findClipLocation } from "@/core/timelineTracks";
import { countResourceReferences } from "@/core/timelineGroups";
import { toPercentCoordinate } from "@/core/coordinates";
import type { ShapePath } from "@/core/parametricShapes";
import type { PathDanmu } from "@/types/danmu";
import type { TimelineKeyframe } from "@/types/timeline";

type ShapeRequest = { clipId?: string; assetId?: string; invert?: boolean; binId?: string | null };

export const useParametricShapesStore = defineStore("parametricShapes", () => {
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  const assets = useAssetsStore();
  const request = ref<ShapeRequest | null>(null);
  const clip = computed(() => {
    const id = request.value?.clipId;
    const item = id && findClipLocation(timeline.tracks, id)?.clip;
    return item && item.kind === "resource" ? item : null;
  });
  const asset = computed(() => {
    const id = clip.value?.resourceId ?? request.value?.assetId;
    const resource = id && danmu.danmus.find(item => item.id === id);
    return resource && resource.type === "path" ? resource : null;
  });
  const source = computed<PathDanmu | null>(() =>
    asset.value ? { ...asset.value, ...clip.value?.overrides, type: "path", id: asset.value.id } : null
  );
  const locked = computed(
    () => timeline.effectScopeLocked || timeline.isTrackLocked(clip.value?.trackId ?? timeline.selectedTrackId)
  );
  const canReplace = computed(() =>
    Boolean(
      source.value &&
      !locked.value &&
      (clip.value || countResourceReferences(timeline.rootTracks, source.value.id) === 0)
    )
  );

  function open(target: ShapeRequest = {}) {
    request.value = target;
    if (locked.value || ((target.clipId || target.assetId) && !source.value)) request.value = null;
  }

  function close() {
    request.value = null;
  }

  function apply(path: ShapePath, replace: boolean, mask: boolean) {
    const target = request.value;
    if (!target || locked.value || ((target.clipId || target.assetId) && !source.value)) return false;
    const current = clip.value;
    const original = source.value;
    if (!replace) {
      const selected = timeline.tracks.find(track => track.id === timeline.selectedTrackId);
      const trackId =
        !original && selected && selected.type !== "audio" ? selected.id : timeline.addTrack(undefined, "danmu");
      if (!trackId) return false;
      const dm = danmu.add("path", path);
      if (target.binId) assets.upsertAsset({ id: dm.id, type: dm.type, binId: target.binId, danmu: dm });
      timeline.addClip(dm, trackId, timeline.currentTime);
    } else {
      if (!original || !canReplace.value) return false;
      const { d, viewBox, fillColor, fillAlpha, borderColor, borderWidth, borderAlpha } = path;
      const patch = mask ? path : { d, viewBox, fillColor, fillAlpha, borderColor, borderWidth, borderAlpha };
      if (!current) {
        danmu.updateDanmu(original.id, mask ? { ...patch, height: undefined } : patch);
      } else {
        const overrides: Partial<PathDanmu> = { ...current.overrides, ...patch, type: "path" };
        let resourceId = current.resourceId;
        let keyframes: TimelineKeyframe[] | undefined;
        if (mask) {
          // 复制素材之前先验证位置帧。移动基点时一起平移稀疏位置帧，保留原有位移量。
          try {
            keyframes = current.keyframes?.map(frame => {
              const properties = { ...frame.properties };
              for (const axis of ["x", "y"] as const) {
                if (properties[axis] === undefined) continue;
                const pct = (v: string | number | undefined) =>
                  parseFloat(toPercentCoordinate(v, axis, timeline.projectCanvas) ?? "0");
                const shifted = pct(properties[axis]) - pct(original[axis]) + pct(path[axis]);
                properties[axis] = toPercentCoordinate(`${shifted}%`, axis, timeline.projectCanvas);
              }
              return { ...frame, properties };
            });
          } catch {
            return false;
          }
          delete overrides.height;
          // JSON 会丢掉 undefined，原素材显式设高时使用独立副本，避免重开后继承高度或影响兄弟片段。
          if (asset.value?.height !== undefined) {
            const copy = danmu.duplicate(resourceId);
            if (!copy) return false;
            resourceId = copy.id;
            danmu.updateDanmu(resourceId, { height: undefined });
            delete overrides.id;
          }
        }
        timeline.setPathNodeEditClip(null);
        timeline.updateClip(current.id, { resourceId, overrides, ...(keyframes ? { keyframes } : {}) });
        timeline.setSelectedClip(current.id);
      }
    }
    close();
    return true;
  }
  return { request, source, locked, canReplace, open, close, apply };
});
