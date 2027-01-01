import { compileTimelineToBas } from "@/core/compiler";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { createTextDanmu } from "@/core/danmuFactory";
import { buildPathTextTracks, MAX_TEXT_ON_PATH_CHARS, type PathTextPlan } from "@/core/textOnPath";
import { createTimelineId, visitTimelineClipEntries } from "@/core/timelineGroups";
import { findTrackLocation } from "@/core/timelineTracks";
import { hasSoloDanmuTrack } from "@/core/timelineVisibility";
import { useAssetsStore } from "@/stores/assets";
import type { TextDanmu } from "@/types/danmu";
import type { TimelineGroupClip } from "@/types/timeline";
import type { TimelineStoreContext } from "./context";

interface InsertOptions {
  name: string;
  style: Partial<TextDanmu>;
  binId?: string | null;
  sourceIds?: string[];
}

export function createPathTextActions(ctx: TimelineStoreContext, canvas: () => CoordinateReferenceSize) {
  function canInsertPathText(sourceIds: string[] = []) {
    const target = ctx.selectedTrackId.value;
    if (ctx.isScopeLocked?.() || ctx.isTrackLocked(target) || (target && !findTrackLocation(ctx.tracks.value, target))) {
      return false;
    }
    if (!sourceIds.length) return true;
    const pending = new Set(sourceIds);
    visitTimelineClipEntries(ctx.rootTracks.value, ({ clip, locked }) => {
      if (!locked && clip.kind === "resource") pending.delete(clip.id);
    });
    return !pending.size;
  }

  function createTextOnPathGroup(plan: PathTextPlan, options: InsertOptions) {
    const ref = canvas();
    if (!canInsertPathText(options.sourceIds) || !plan.glyphs.length || plan.glyphs.length > MAX_TEXT_ON_PATH_CHARS ||
      plan.reference.width !== ref.width || plan.reference.height !== ref.height) return false;
    const { name, style, binId = null } = options;
    const master = createTextDanmu({ ...style, id: createTimelineId("text"), name, durationMs: plan.duration,
      parentId: undefined, anchorX: 0.5, anchorY: 0.5 });
    const trackId = createTimelineId("track");
    const group: TimelineGroupClip = {
      kind: "group", id: createTimelineId("clip"), trackId, name, startTime: ctx.currentTime.value,
      duration: plan.duration, tracks: buildPathTextTracks(plan, master)
    };
    // 先完整编译草稿。写操作同步完成，历史和自动保存只能观察到完整分组及其母版。
    compileTimelineToBas(group.tracks, [master], { reference: ref });
    const tracks = ctx.tracks.value;
    useAssetsStore().upsertAsset({ id: master.id, type: "text", binId, danmu: master });
    tracks.push({ id: trackId, name, type: "danmu", visible: true, muted: false, locked: false,
      solo: hasSoloDanmuTrack(tracks), clips: [group] });
    ctx.recalculateDuration();
    ctx.setSelectedClips([group.id]);
    return true;
  }
  return { canInsertPathText, createTextOnPathGroup };
}
