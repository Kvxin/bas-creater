import type { TimelineGroupClip, TimelineTrack } from "@/types/timeline";
import { compileTimelineToBas } from "@/core/compiler";
import { buildTransitionTracks, planScreenTransition, type ScreenTransitionConfig } from "@/core/screenTransitions";
import { createTimelineId } from "@/core/timelineGroups";
import { findTrackLocation } from "@/core/timelineTracks";
import { hasSoloDanmuTrack, isDanmuTrackEffectivelyVisible } from "@/core/timelineVisibility";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";
import type { CoordinateReferenceSize } from "@/core/coordinates";

export function createScreenTransitionActions(ctx: TimelineStoreContext, canvas: () => CoordinateReferenceSize) {
  function insertScreenTransition(
    config: ScreenTransitionConfig,
    options: { name: string; trackId?: string | null; separate?: boolean }
  ) {
    const tracks = ctx.tracks.value;
    const requestedId = options.trackId === undefined ? ctx.selectedTrackId.value : options.trackId;
    const target = requestedId ? findTrackLocation(tracks, requestedId)?.track : null;
    if (ctx.isScopeLocked?.() || ctx.isTrackLocked(requestedId) || (requestedId && !target)) return false;

    const plan = planScreenTransition(config, ctx.currentTime.value, canvas());
    const { startTime, duration } = plan;
    const name = `${options.name} · ${duration / 1000}s`;
    const { tracks: children, resources } = buildTransitionTracks(plan, name);
    const solo = hasSoloDanmuTrack(tracks);
    const additions: TimelineTrack[] = [];
    let group: TimelineGroupClip | undefined;
    if (options.separate) {
      for (const track of children) {
        track.clips[0]!.startTime += startTime;
        if (solo) track.solo = true;
        additions.push(track);
      }
    } else {
      const available = target && target.kind !== "camera" && target.type !== "audio" &&
        isDanmuTrackEffectivelyVisible(tracks, target) &&
        !target.clips.some(clip => clip.startTime < startTime + duration && clip.startTime + clip.duration > startTime);
      const trackId = available ? target.id : createTimelineId("track");
      group = { kind: "group", id: createTimelineId("clip"), trackId, name, startTime, duration, tracks: children };
      if (!available) {
        additions.push({ id: trackId, name, type: "danmu", clips: [group], visible: true, muted: false, locked: false, solo });
      }
    }

    // 只校验这次新增的内容；旧工程其他片段的诊断不能导致半次写入。
    compileTimelineToBas(children, resources, { reference: canvas() });
    useAssetsStore().replaceDanmus([...useDanmuStore().danmus, ...resources]);
    if (group && target && group.trackId === target.id) {
      target.type = "danmu";
      target.clips.push(group);
      target.clips.sort((a, b) => a.startTime - b.startTime);
    } else {
      tracks.push(...additions);
    }
    ctx.recalculateDuration();
    ctx.setSelectedClips(group ? [group.id] : children.map(track => track.clips[0]!.id));
    return true;
  }
  return { insertScreenTransition };
}
