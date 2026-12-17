import type { SubtitleCue } from "@/core/subtitleImport";
import type { TimelineResourceClip } from "@/types/timeline";
import { compileTimelineToBas } from "@/core/compiler";
import { BASE_KEYFRAME_ID } from "@/core/keyframes";
import { createTimelineId } from "@/core/timelineGroups";
import { i18n } from "@/i18n";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

export const createTimelineSubtitleImport = (ctx: TimelineStoreContext) => {
  const { rootTracks, tracks, selectedKeyframeId, recalculateDuration, setSelectedClip } = ctx;

  /**
   * 同步批量导入字幕/歌词条目：
   * - 仅新建 1 个共享 TextDanmu 样式模板资源（底部居中：x="50%", y="88%", anchorX=0.5, anchorY=1，保持标准像素字号默认）；
   * - 新建 1 条弹幕轨道并批量插入以 overrides.content 区分文本的 TimelineResourceClip；
   * - 全程零 await，使 useProjectHistory 将整次导入合并为单条原子撤销记录（1 次 Ctrl/Cmd+Z 完整回滚）。
   */
  const importSubtitleCues = (
    cues: SubtitleCue[],
    options: { name?: string; binId?: string | null; startTimeMs?: number } = {}
  ) => {
    if (cues.length === 0) throw new Error("No subtitle cues to import");

    const danmuStore = useDanmuStore();
    const assetsStore = useAssetsStore();
    const startOffsetMs = Math.max(0, Math.round(options.startTimeMs ?? 0));
    const binId = options.binId ?? null;
    const baseName = options.name?.trim() || "Subtitles";
    const templateName = i18n.global.t("dialogs.subtitleImport.templateName", { name: baseName });
    const trackName = i18n.global.t("dialogs.subtitleImport.trackName", { name: baseName });

    let createdResourceId: string | null = null;
    let insertedTrackId: string | null = null;

    try {
      const template = danmuStore.add(
        "text",
        {
          name: templateName,
          content: cues[0]!.text,
          x: "50%",
          y: "88%",
          anchorX: 0.5,
          anchorY: 1,
          durationMs: cues[0]!.durationMs
        },
        { select: false }
      );
      createdResourceId = template.id;
      if (binId !== null) {
        assetsStore.upsertAsset({ id: template.id, type: "text", binId, danmu: template });
      }

      const trackId = createTimelineId("track");
      const clips: TimelineResourceClip[] = cues.map(cue => ({
        kind: "resource",
        id: createTimelineId("clip"),
        resourceId: template.id,
        name: cue.text.split("\n")[0]?.trim().slice(0, 32) || baseName,
        startTime: startOffsetMs + cue.startTimeMs,
        duration: cue.durationMs,
        trackId,
        overrides: { content: cue.text },
        keyframes: []
      }));

      clips.sort((a, b) => a.startTime - b.startTime);

      tracks.value.push({
        id: trackId,
        name: trackName,
        type: "danmu",
        clips,
        visible: true,
        muted: false,
        locked: false,
        expanded: false
      });
      insertedTrackId = trackId;

      recalculateDuration();

      const errors: string[] = [];
      compileTimelineToBas(rootTracks.value, danmuStore.danmus, {
        onError: message => errors.push(message)
      });
      const importedClipIds = clips.map(clip => clip.id);
      const failure = errors.find(message => importedClipIds.some(clipId => message.includes(clipId)));
      if (failure) throw new Error(failure);

      setSelectedClip(clips[0]!.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      danmuStore.select(template.id);

      return {
        trackId,
        templateResourceId: template.id,
        clipIds: importedClipIds
      };
    } catch (error) {
      if (insertedTrackId) {
        const idx = tracks.value.findIndex(track => track.id === insertedTrackId);
        if (idx !== -1) tracks.value.splice(idx, 1);
      }
      if (createdResourceId) {
        danmuStore.remove(createdResourceId);
      }
      recalculateDuration();
      throw error;
    }
  };

  return { importSubtitleCues };
};
