import type { SvgImportedPathItem } from "@/core/svgPath";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { compileTimelineToBas } from "@/core/compiler";
import { BASE_KEYFRAME_ID } from "@/core/keyframes";
import { createTimelineId, getTimelineDuration, visitTimelineClips } from "@/core/timelineGroups";
import { i18n } from "@/i18n";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

export const createTimelineSvgImport = (ctx: TimelineStoreContext) => {
  const { rootTracks, tracks, currentTime, selectedKeyframeId, recalculateDuration, setSelectedClip } = ctx;

  const uniqueGroupName = (baseName: string) => {
    const existing = new Set<string>();
    visitTimelineClips(rootTracks.value, (clip) => {
      if (clip.kind === "group" && clip.name) existing.add(clip.name);
    });
    if (!existing.has(baseName)) return baseName;
    let index = 2;
    while (existing.has(`${baseName} (${index})`)) index += 1;
    return `${baseName} (${index})`;
  };

  /**
   * 同步批量导入 SVG 转换后的路径列表：
   * - 单路径创建单个 PathDanmu 资源与轨道片段；
   * - 多路径同步写入全部资源并一次性打包为一个 TimelineGroupClip（每条路径占一条子轨），
   *   确保 useProjectHistory 将整次导入合并为单条原子撤销记录（1 次 Ctrl/Cmd+Z 完整回滚）。
   */
  const importSvgPaths = (
    items: SvgImportedPathItem[],
    options: { name?: string; binId?: string | null; startTimeMs?: number } = {}
  ) => {
    if (ctx.isScopeLocked?.()) throw new Error(i18n.global.t("resources.pathImportLocked"));
    if (items.length === 0) throw new Error(i18n.global.t("resources.svgWarnings.emptySvg"));

    const danmuStore = useDanmuStore();
    const assetsStore = useAssetsStore();
    const startTimeMs = Math.max(0, Math.round(options.startTimeMs ?? currentTime.value));
    const binId = options.binId ?? null;
    const baseName = options.name?.trim() || items[0]!.name || "SVG";
    const createdResourceIds: string[] = [];
    let insertedTrackId: string | null = null;

    try {
      const created = items.map((item) => {
        const resource = danmuStore.add("path", { ...item.resource, name: item.name }, { select: false, imported: true });
        if (binId !== null) {
          assetsStore.upsertAsset({ id: resource.id, type: "path", binId, danmu: resource });
        }
        createdResourceIds.push(resource.id);
        return { item, resource };
      });

      const clips: TimelineResourceClip[] = created.map(({ item, resource }) => ({
        kind: "resource",
        id: createTimelineId("clip"),
        resourceId: resource.id,
        name: item.name,
        startTime: 0,
        duration: resource.durationMs ?? 3000,
        trackId: "",
        keyframes: []
      }));

      let importedClip: TimelineClip;
      if (clips.length === 1) {
        const clip = clips[0]!;
        const trackId = createTimelineId("track");
        clip.trackId = trackId;
        clip.startTime = startTimeMs;
        tracks.value.push({
          id: trackId,
          name: clip.name || baseName,
          type: "danmu",
          clips: [clip],
          visible: true,
          muted: false,
          locked: false,
          expanded: false
        });
        insertedTrackId = trackId;
        importedClip = clip;
      } else {
        const groupName = uniqueGroupName(baseName);
        const childTracks: TimelineTrack[] = created.map(({ item }, index) => {
          const childTrackId = createTimelineId("track");
          const clip = clips[index]!;
          clip.trackId = childTrackId;
          clip.startTime = 0;
          return {
            id: childTrackId,
            name: item.name,
            type: "danmu",
            clips: [clip],
            visible: true,
            muted: false,
            locked: false,
            expanded: false
          };
        });
        const groupTrackId = createTimelineId("track");
        const group: TimelineGroupClip = {
          kind: "group",
          id: createTimelineId("clip"),
          trackId: groupTrackId,
          name: groupName,
          startTime: startTimeMs,
          duration: getTimelineDuration(childTracks),
          tracks: childTracks
        };
        tracks.value.push({
          id: groupTrackId,
          name: groupName,
          type: "danmu",
          clips: [group],
          visible: true,
          muted: false,
          locked: false,
          expanded: false
        });
        insertedTrackId = groupTrackId;
        importedClip = group;
      }

      recalculateDuration();

      // 回编译校验，防止生成非法 BAS 数据污染工程。
      const errors: string[] = [];
      compileTimelineToBas(rootTracks.value, danmuStore.danmus, {
        onError: (message) => errors.push(message)
      });
      const importedClipIds = clips.map((clip) => clip.id);
      const failure = errors.find((message) => importedClipIds.some((clipId) => message.includes(clipId)));
      if (failure) throw new Error(failure);

      setSelectedClip(importedClip.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      if (created.length === 1) {
        danmuStore.select(created[0]!.resource.id);
      }

      return {
        trackId: importedClip.trackId,
        resourceIds: createdResourceIds,
        clipIds: importedClipIds,
        groupClipId: importedClip.kind === "group" ? importedClip.id : null
      };
    } catch (error) {
      if (insertedTrackId) {
        const idx = tracks.value.findIndex((track) => track.id === insertedTrackId);
        if (idx !== -1) tracks.value.splice(idx, 1);
      }
      for (const resourceId of createdResourceIds) {
        danmuStore.remove(resourceId);
      }
      recalculateDuration();
      throw error;
    }
  };

  return { importSvgPaths };
};
