import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { useClipDetailsStore } from "@/stores/clipDetails";
import { useBasImportStore } from "@/stores/basImport";
import { useSplitTextStore } from "@/stores/splitText";
import { usePathTextDialog } from "@/stores/pathTextDialog";
import { useParametricShapesStore } from "@/stores/parametricShapes";
import type { KeyframeEasingPatch } from "@/core/keyframeChannels";
import { findClipLocation, findTrackLocation, isTrackEmpty } from "@/core/timelineTracks";
import { effectiveLabel } from "@/core/timelineLabels";
import type { KeyframeSelectionKey, TimelineLabelColor } from "@/types/timeline";
import { runSplitAction } from "@/utils/splitAction";
import { confirmPathEdit } from "@/utils/pathActions";

const resolveMenuKeyframeKeys = (store: ReturnType<typeof useTimelineStore>, data: any): KeyframeSelectionKey[] => {
  if (store.selectedKeyframeKeys.length > 0) {
    return store.selectedKeyframeKeys;
  }
  if (typeof data?.clipId === "string" && typeof data?.keyframeId === "string" && !data?.isBase) {
    return [
      {
        clipId: data.clipId,
        keyframeId: data.keyframeId,
        channel: typeof data?.channel === "string" ? data.channel : "position"
      }
    ];
  }
  return [];
};

const applyMenuKeyframeEasing = (data: any, patch: KeyframeEasingPatch) => {
  const store = useTimelineStore();
  const keys = resolveMenuKeyframeKeys(store, data);
  if (keys.length > 0) {
    store.batchUpdateKeyframesEasing(keys, patch);
  }
};

/**
 * =============================================================================
 * 右键菜单配置中心 (Context Menu Configuration)
 * =============================================================================
 *
 * [如何添加新的菜单项?]
 * 1. 确定你要修改的区域 (Key).
 *    - 例如：要给“轨道头部”加按钮，请找到 MENU_REGISTRY['track-header']。
 *    - 例如：要给“时间轴背景”加按钮，请找到 MENU_REGISTRY['timeline-bg']。
 *
 * 2. 在对应的 `items` 数组中添加一个对象：
 *    {
 *      id: 'my-new-action',        // 唯一标识符
 *      labelKey: 'menus.myAction', // 显示的文字：i18n 消息键，取值必须是
 *                                  // src/i18n/messages/menus.ts 中已定义的键
 *      action: 'my.new.command'    // 对应的命令 Key (见下方 GLOBAL_COMMANDS)
 *    }
 *
 * 3. 注册命令逻辑 (可选)：
 *    - 如果这是一个全局通用的功能，请在文件底部的 `GLOBAL_COMMANDS` 对象中添加 'my.new.command' 的实现。
 *    - 如果这是一个特定组件的私有功能，请在组件调用 `contextMenu.show(...)` 时通过 `callbacks` 参数传入。
 *
 * *注意*: 本文件是模块级配置，在 import 时只执行一次，所以**不要在这里调用 t() 做翻译**，
 * 否则菜单文案会被冻结在启动时的语言。这里只存消息键 (labelKey)，统一由
 * `GlobalContextMenu.vue` 在渲染时用 `t(labelKey)` 实时翻译。
 * 通用动词 (复制 / 剪切 / 粘贴 / 删除 / 重命名 / 查看详情) 请直接复用 `common.*`。
 *
 * [分组标签]
 * `MenuConfig.labelKey` 是可选的分组标签，同样存消息键 (例如 'menus.clipActions')；
 * 不显示分组标签的区域直接省略该字段即可。
 *
 * [文案键一览] 每个区域实际使用的译文键 (改文案时到 src/i18n/messages/ 里找)：
 *   track-header        : t('menus.trackImportBas') / t('menus.trackDelete')
 *   timeline-clip       : t('menus.clipActions') / t('common.details') /
 *                         t('common.copy') / t('common.cut') / t('common.delete')
 *   timeline-audio-clip : t('menus.audioClipActions') / t('common.copy') /
 *                         t('common.cut') / t('common.delete')
 *   timeline-bg         : t('menus.timelineActions') / t('menus.addTrack') / t('common.paste')
 *   resource-item       : t('menus.resourceActions') / t('menus.addToTrack') /
 *                         t('common.rename') / t('common.delete')
 *   未知的菜单 id        : t('menus.undefined', { menuId })
 *
 * 在 MenuItem 中添加 `children` 属性可以实现二级或者三级菜单：
 * {
 *   id: 'more-actions',
 *   labelKey: 'menus.moreActions',
 *   children: [
 *     { id: 'sub-1', labelKey: 'menus.subA', action: 'sub.action.a' },
 *     { id: 'sub-2', labelKey: 'menus.subB', action: 'sub.action.b' }
 *   ]
 * }
 * *注意*: 目前的 `GlobalContextMenu.vue` 渲染器需要更新以支持递归渲染才能显示子菜单。
 * =============================================================================
 */

// 定义菜单项结构
export interface MenuItem {
  id: string;
  labelKey: string | ((data: any) => string); // 显示文字对应的 i18n 消息键 (渲染时翻译，分隔线用空字符串)
  action?: string; // 要执行的命令键 (如果有子菜单，通常不需要 action)
  hidden?: boolean | ((data: any) => boolean);
  disabled?: boolean | ((data: any) => boolean);
  separator?: boolean;
  labelPalette?: boolean;
  class?: string;
  children?: MenuItem[]; // 支持嵌套菜单结构
}

const isTrackOwnLocked = (data: any): boolean =>
  typeof data?.id === "string" && Boolean(findTrackLocation(useTimelineStore().tracks, data.id)?.track.locked);

const isTrackSoloed = (data: any): boolean =>
  typeof data?.id === "string" && Boolean(findTrackLocation(useTimelineStore().tracks, data.id)?.track.solo);

const resolveTargetClipIds = (clip: any): string[] => {
  const store = useTimelineStore();
  if (clip?.id && store.selectedClipIds.includes(clip.id)) {
    return store.selectedClipIds;
  }
  return typeof clip?.id === "string" ? [clip.id] : [];
};

const getMenuClipId = (clip: unknown): string | null => {
  if (!clip || typeof clip !== "object" || !("id" in clip)) return null;
  const id = (clip as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
};

const isClipDisabled = (clip: unknown): boolean => {
  const clipId = getMenuClipId(clip);
  if (!clipId) return false;
  return Boolean(
    useTimelineStore().trackLanes.flatMap((track) => track.clips).find((item) => item.id === clipId)?.disabled
  );
};

const pathTextType = (target: unknown) => {
  const id = getMenuClipId(target);
  const clip = id && findClipLocation(useTimelineStore().tracks, id)?.clip;
  if (!clip || clip.kind !== "resource") return;
  const type = useDanmuStore().danmus.find(item => item.id === clip.resourceId)?.type;
  return type === "text" || type === "path" ? type : undefined;
};

const canSplitTextClip = (clip: unknown): boolean => {
  const clipId = getMenuClipId(clip);
  if (!clipId) return false;
  const store = useTimelineStore();
  const location = store.trackLanes
    .flatMap((track) => track.clips.map((item) => ({ track, clip: item })))
    .find((entry) => entry.clip.id === clipId);
  if (!location || location.track.locked || location.clip.kind !== "resource") return false;
  const resource = useDanmuStore().danmus.find((item) => item.id === location.clip.resourceId);
  const overrideContent = location.clip.overrides && "content" in location.clip.overrides
    ? location.clip.overrides.content
    : undefined;
  const text = String(
    overrideContent ?? (resource?.type === "text" ? (resource as import("@/types/danmu").TextDanmu).content ?? "" : "")
  );
  return resource?.type === "text" && [...text].length > 1 && !location.clip.parentClipId;
};

export interface MenuConfig {
  labelKey?: string; // 可选的分组标签的 i18n 消息键 (例如 "menus.clipActions")
  items: MenuItem[];
}

// --- 1. 菜单定义 (结构) ---
const pathItems: MenuItem[] = [
  {
    id: "mergePaths",
    labelKey: "menus.mergePaths",
    action: "clip.editPaths",
    hidden: clip => !useTimelineStore().canMergePathClips(resolveTargetClipIds(clip))
  },
  {
    id: "splitPaths",
    labelKey: "menus.splitPaths",
    action: "clip.editPaths",
    hidden: clip => {
      const ids = resolveTargetClipIds(clip);
      return ids.length !== 1 || !useTimelineStore().canSplitPathClip(ids[0]!);
    }
  }
];

export function resolveLabelMenu(data: unknown) {
  const id = getMenuClipId(data);
  if (!id) return;
  const store = useTimelineStore();
  if (data && typeof data === "object" && "trackId" in data) {
    const location = findClipLocation(store.tracks, id);
    if (!location) return;
    const ids = resolveTargetClipIds(data);
    const targets = new Set(ids);
    const editable = !store.effectScopeLocked && store.trackLanes.some(track =>
      !store.isTrackLocked(track.id) && track.clips.some(clip => targets.has(clip.id))
    );
    return {
      color: effectiveLabel(location.track, location.clip),
      editable,
      set: (color?: TimelineLabelColor) => store.setClipsLabelColor(ids, color)
    };
  }
  const track = findTrackLocation(store.tracks, id)?.track;
  if (!track) return;
  return {
    color: track.labelColor,
    editable: !store.effectScopeLocked && !store.isTrackLocked(id),
    set: (color?: TimelineLabelColor) => store.setTrackLabelColor(id, color)
  };
}

const labelItems: MenuItem[] = [
  { id: "labelColors", labelPalette: true, labelKey: "timeline.labels.title" },
  { id: "selectLabel", labelKey: "timeline.labels.select", action: "label.select", disabled: data => !resolveLabelMenu(data)?.color },
  { id: "labelSeparator", labelKey: "", separator: true }
];

export const timelineTimeItems = [
  { id: "insertBlank", labelKey: "timeline.ripple.insert", action: "timeline.insertBlank" },
  { id: "extract", labelKey: "timeline.ripple.extract", action: "timeline.extract", disabled: () => !useTimelineStore().hasWorkArea },
  { id: "selectForward", labelKey: "commands.selectForward", action: "timeline.selectForward" },
  { id: "selectBackward", labelKey: "commands.selectBackward", action: "timeline.selectBackward" }
] as const;

export const MENU_REGISTRY: Record<string, MenuConfig> = {
  // 轨道列表相关右键菜单区域
  "track-header": {
    // 该区域当前不显示分组标签 (如需启用请添加 labelKey 并在 src/i18n/messages/menus.ts 中补键)
    items: [
      ...labelItems,
      { id: "importBas", labelKey: "menus.trackImportBas", action: "track.importBas" },
      {
        id: "addCameraSubTrack",
        labelKey: "menus.addCameraSubTrack",
        action: "camera.addToTrack",
        disabled: (data) => !useTimelineStore().canAddCameraToTrack(data?.id)
      },
      {
        id: "toggleSolo",
        labelKey: (data) => (isTrackSoloed(data) ? "menus.trackUnsolo" : "menus.trackSolo"),
        action: "track.toggleSolo",
      },
      {
        id: "selectClips",
        labelKey: "menus.trackSelectClips",
        action: "track.selectClips",
        disabled: (data) => {
          const location = typeof data?.id === "string" ? findTrackLocation(useTimelineStore().tracks, data.id) : null;
          return !location || isTrackEmpty(location.track);
        }
      },
      { id: "duplicate", labelKey: "menus.trackDuplicate", action: "track.duplicate" },
      { id: "insertAbove", labelKey: "menus.trackInsertAbove", action: "track.insertAbove" },
      { id: "insertBelow", labelKey: "menus.trackInsertBelow", action: "track.insertBelow" },
      { id: "clearSolo", labelKey: "menus.trackClearSolo", action: "track.clearSolo" },
      {
        id: "toggleLock",
        labelKey: (data) => (isTrackOwnLocked(data) ? "menus.trackUnlock" : "menus.trackLock"),
        action: "track.toggleLock"
      },
      { id: "sepMove", separator: true, labelKey: "" },
      {
        id: "moveUp",
        labelKey: "menus.trackMoveUp",
        action: "track.moveUp",
        disabled: (data) => !useTimelineStore().canMoveTrack(data?.id, -1)
      },
      {
        id: "moveDown",
        labelKey: "menus.trackMoveDown",
        action: "track.moveDown",
        disabled: (data) => !useTimelineStore().canMoveTrack(data?.id, 1)
      },
      { id: "sep0", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "menus.trackDelete",
        action: "track.delete",
        disabled: (data) => useTimelineStore().isTrackLocked(data?.id),
        class: "text-destructive",
      },
    ],
  },
  // 普通轨道下的子轨道（如摄像机子轨道）
  "subtrack-header": {
    items: [
      ...labelItems,
      {
        id: "toggleLock",
        labelKey: (data) => (isTrackOwnLocked(data) ? "menus.trackUnlock" : "menus.trackLock"),
        action: "track.toggleLock"
      },
      { id: "sep0", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "menus.subTrackDelete",
        action: "track.delete",
        disabled: (data) => useTimelineStore().isTrackLocked(data?.id),
        class: "text-destructive",
      },
    ],
  },
  // 轨道列表中的片段右键菜单区域（弹幕片段）
  "timeline-clip": {
    labelKey: "menus.clipActions",
    items: [
      ...labelItems,
      { id: "detail", labelKey: "common.details", action: "clip.viewDetails" },
      ...pathItems,
      {
        id: "invertPath",
        labelKey: "shapes.invert",
        action: "clip.invertPath",
        hidden: (clip) => clip?.kind !== "resource" || !useDanmuStore().danmus.some(
          item => item.id === clip.resourceId && item.type === "path"
        ),
        disabled: (clip) => useTimelineStore().effectScopeLocked || useTimelineStore().isTrackLocked(clip?.trackId)
      },
      {
        id: "pathText",
        labelKey: clip => pathTextType(clip) === "text" ? "pathText.fromText" : "pathText.fromPath",
        action: "clip.pathText",
        hidden: clip => !pathTextType(clip),
        disabled: clip => useTimelineStore().effectScopeLocked || useTimelineStore().isTrackLocked(clip?.trackId)
      },
      {
        id: "splitText",
        labelKey: "menus.splitText",
        action: "clip.splitText",
        hidden: (clip) => !canSplitTextClip(clip),
        disabled: (clip) => !canSplitTextClip(clip)
      },
      {
        id: "toggleDisabled",
        labelKey: (clip) => (isClipDisabled(clip) ? "menus.clipEnable" : "menus.clipDisable"),
        action: "clip.toggleDisabled",
        disabled: (clip) => !useTimelineStore().canToggleClipsDisabled(resolveTargetClipIds(clip))
      },
      {
        id: "addCameraForClip",
        labelKey: "menus.addCameraForClip",
        action: "camera.addForClip",
        disabled: (clip) => !useTimelineStore().canAddCameraForClip(clip?.id)
      },
      { id: "group", labelKey: "groups.create", action: "group.create", disabled: () => !useTimelineStore().canCreateGroup() },
      {
        id: "split",
        labelKey: "menus.splitElement",
        action: "clip.split",
        disabled: (clip) => !useTimelineStore().canSplitClip(clip?.id)
      },
      {
        id: "trimStartToPlayhead",
        labelKey: "menus.trimStartToPlayhead",
        action: "clip.trimStartToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsStartToPlayhead(resolveTargetClipIds(clip))
      },
      {
        id: "trimEndToPlayhead",
        labelKey: "menus.trimEndToPlayhead",
        action: "clip.trimEndToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsEndToPlayhead(resolveTargetClipIds(clip))
      },
      { id: "sep0", separator: true, labelKey: "" },
      { id: "copy", labelKey: "common.copy", action: "clip.copy" },
      { id: "copyAttributes", labelKey: "menus.copyAttributes", action: "clip.copyAttributes" },
      { id: "pasteAttributes", labelKey: "menus.pasteAttributes", action: "clip.pasteAttributes", disabled: () => !useTimelineStore().hasAttributeClipboard() },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "clip.cut",
        disabled: (clip) => !useTimelineStore().canCutClip(clip?.id)
      },
      { id: "sep2", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "common.delete",
        action: "clip.delete",
        class: "text-destructive",
      },
      {
        id: "rippleDel",
        labelKey: "menus.rippleDelete",
        action: "clip.rippleDelete",
        disabled: (clip) => !useTimelineStore().canRippleRemoveClips(resolveTargetClipIds(clip)),
        class: "text-destructive",
      },
    ],
  },
  "timeline-camera-clip": {
    labelKey: "menus.cameraClipActions",
    items: [
      ...labelItems,
      {
        id: "toggleDisabled",
        labelKey: (clip) => (isClipDisabled(clip) ? "menus.clipEnable" : "menus.clipDisable"),
        action: "clip.toggleDisabled",
        disabled: (clip) => !useTimelineStore().canToggleClipsDisabled(resolveTargetClipIds(clip))
      },
      {
        id: "split",
        labelKey: "menus.splitElement",
        action: "clip.split",
        disabled: (clip) => !useTimelineStore().canSplitClip(clip?.id)
      },
      {
        id: "trimStartToPlayhead",
        labelKey: "menus.trimStartToPlayhead",
        action: "clip.trimStartToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsStartToPlayhead(resolveTargetClipIds(clip))
      },
      {
        id: "trimEndToPlayhead",
        labelKey: "menus.trimEndToPlayhead",
        action: "clip.trimEndToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsEndToPlayhead(resolveTargetClipIds(clip))
      },
      { id: "sep0", separator: true, labelKey: "" },
      { id: "copy", labelKey: "common.copy", action: "clip.copy" },
      { id: "copyAttributes", labelKey: "menus.copyAttributes", action: "clip.copyAttributes" },
      { id: "pasteAttributes", labelKey: "menus.pasteAttributes", action: "clip.pasteAttributes", disabled: () => !useTimelineStore().hasAttributeClipboard() },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "clip.cut",
        disabled: (clip) => !useTimelineStore().canCutClip(clip?.id)
      },
      { id: "sep1", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "common.delete",
        action: "clip.delete",
        class: "text-destructive"
      },
      {
        id: "rippleDel",
        labelKey: "menus.rippleDelete",
        action: "clip.rippleDelete",
        disabled: (clip) => !useTimelineStore().canRippleRemoveClips(resolveTargetClipIds(clip)),
        class: "text-destructive"
      }
    ]
  },
  // 音频片段右键菜单（不包含"查看详情"——仅弹幕适用）
  "timeline-group-clip": {
    labelKey: "groups.actions",
    items: [
      ...labelItems,
      {
        id: "toggleDisabled",
        labelKey: (clip) => (isClipDisabled(clip) ? "menus.clipEnable" : "menus.clipDisable"),
        action: "clip.toggleDisabled",
        disabled: (clip) => !useTimelineStore().canToggleClipsDisabled(resolveTargetClipIds(clip))
      },
      { id: "enter", labelKey: "groups.enter", action: "group.enter" },
      { id: "group", labelKey: "groups.create", action: "group.create", disabled: () => !useTimelineStore().canCreateGroup() },
      { id: "ungroup", labelKey: "groups.ungroup", action: "group.ungroup", disabled: () => !useTimelineStore().canUngroupClip() },
      { id: "rename", labelKey: "common.rename", action: "group.rename" },
      { id: "copy", labelKey: "common.copy", action: "clip.copy" },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "clip.cut",
        disabled: (clip) => !useTimelineStore().canCutClip(clip?.id)
      },
      { id: "del", labelKey: "common.delete", action: "clip.delete", class: "text-destructive" },
      {
        id: "rippleDel",
        labelKey: "menus.rippleDelete",
        action: "clip.rippleDelete",
        disabled: (clip) => !useTimelineStore().canRippleRemoveClips(resolveTargetClipIds(clip)),
        class: "text-destructive"
      }
    ]
  },
  "timeline-audio-clip": {
    labelKey: "menus.audioClipActions",
    items: [
      ...labelItems,
      {
        id: "toggleDisabled",
        labelKey: (clip) => (isClipDisabled(clip) ? "menus.clipEnable" : "menus.clipDisable"),
        action: "clip.toggleDisabled",
        disabled: (clip) => !useTimelineStore().canToggleClipsDisabled(resolveTargetClipIds(clip))
      },
      {
        id: "trimStartToPlayhead",
        labelKey: "menus.trimStartToPlayhead",
        action: "clip.trimStartToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsStartToPlayhead(resolveTargetClipIds(clip))
      },
      {
        id: "trimEndToPlayhead",
        labelKey: "menus.trimEndToPlayhead",
        action: "clip.trimEndToPlayhead",
        disabled: (clip) => !useTimelineStore().canTrimClipsEndToPlayhead(resolveTargetClipIds(clip))
      },
      {
        id: "detectAudioBeats",
        labelKey: "menus.detectAudioBeats",
        action: "clip.detectAudioBeats",
        disabled: (clip) => !useTimelineStore().isAudioClip(clip?.id)
      },
      { id: "sep0", separator: true, labelKey: "" },
      { id: "copy", labelKey: "common.copy", action: "clip.copy" },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "clip.cut",
        disabled: (clip) => !useTimelineStore().canCutClip(clip?.id)
      },
      { id: "sep2", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "common.delete",
        action: "clip.delete",
        class: "text-destructive",
      },
      {
        id: "rippleDel",
        labelKey: "menus.rippleDelete",
        action: "clip.rippleDelete",
        disabled: (clip) => !useTimelineStore().canRippleRemoveClips(resolveTargetClipIds(clip)),
        class: "text-destructive",
      },
    ],
  },
  // 轨道列表中的轨道背景右键菜单区域
  "timeline-bg": {
    labelKey: "menus.timelineActions",
    items: [
      { id: "add", labelKey: "menus.addTrack", action: "track.add" },
      { id: "addCamera", labelKey: "menus.addCamera", action: "camera.add" },
      {
        id: "transition",
        labelKey: "transitions.title",
        action: "timeline.transition",
        disabled: data => useTimelineStore().effectScopeLocked || useTimelineStore().isTrackLocked(data?.trackId)
      },
      {
        id: "paste",
        labelKey: "common.paste",
        action: "track.paste",
        disabled: (data) => !useTimelineStore().hasClipboardClip() || useTimelineStore().isTrackLocked(data?.trackId)
      },
    ],
  },
  // 时间标尺工作区与循环右键菜单
  "timeline-ruler": {
    labelKey: "menus.workAreaActions",
    items: [
      ...timelineTimeItems,
      { id: "sepTime", separator: true, labelKey: "" },
      {
        id: "setIn",
        labelKey: "menus.workAreaSetIn",
        action: "workArea.setIn",
        disabled: () => useTimelineStore().duration <= 0,
      },
      {
        id: "setOut",
        labelKey: "menus.workAreaSetOut",
        action: "workArea.setOut",
        disabled: () => useTimelineStore().duration <= 0,
      },
      {
        id: "clear",
        labelKey: "menus.workAreaClear",
        action: "workArea.clear",
        disabled: () => !useTimelineStore().hasWorkArea,
      },
      { id: "sep0", separator: true, labelKey: "" },
      {
        id: "toggleLoop",
        labelKey: () => (useTimelineStore().loopEnabled ? "menus.loopDisable" : "menus.loopEnable"),
        action: "playback.toggleLoop",
      },
    ],
  },
  "timeline-marker": {
    labelKey: "menus.markerActions",
    items: [
      { id: "seek", labelKey: "menus.markerSeek", action: "marker.seek" },
      { id: "edit", labelKey: "menus.markerEdit", action: "marker.edit" },
      { id: "sep0", separator: true, labelKey: "" },
      { id: "delete", labelKey: "common.delete", action: "marker.delete", class: "text-destructive" }
    ]
  },
  // 弹幕资源区域的弹幕列表的右键菜单区域
  "resource-item": {
    labelKey: "menus.resourceActions",
    items: [
      { id: "add", labelKey: "menus.addToTrack", action: "resource.addToTrack", disabled: (item) => item?.type === "audio-file" && useTimelineStore().activeGroupPath.length > 0 },
      { id: "rename", labelKey: "common.rename", action: "resource.rename" },
      { id: "duplicate", labelKey: "common.copy", action: "resource.duplicate" },
      { id: "exportSvg", labelKey: "resources.exportSvg", action: "resource.exportSvg", hidden: item => item?.type !== "path" },
      { id: "sep2", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "common.delete",
        action: "resource.delete",
        class: "text-destructive",
      },
    ],
  },
  // 预览画布元素右键菜单
  "canvas-item": {
    labelKey: "menus.canvasItemActions",
    items: [
      ...pathItems,
      {
        id: "bringToFront",
        labelKey: "menus.bringToFront",
        action: "canvas.bringToFront",
        disabled: (data) => Boolean(data?.trackLocked) || !data?.canBringToFront,
      },
      {
        id: "bringForward",
        labelKey: "menus.bringForward",
        action: "canvas.bringForward",
        disabled: (data) => Boolean(data?.trackLocked) || !data?.canBringForward,
      },
      {
        id: "sendBackward",
        labelKey: "menus.sendBackward",
        action: "canvas.sendBackward",
        disabled: (data) => Boolean(data?.trackLocked) || !data?.canSendBackward,
      },
      {
        id: "sendToBack",
        labelKey: "menus.sendToBack",
        action: "canvas.sendToBack",
        disabled: (data) => Boolean(data?.trackLocked) || !data?.canSendToBack,
      },
      { id: "sepLayer", separator: true, labelKey: "" },
      {
        id: "selectLayerBelow",
        labelKey: "menus.selectLayerBelow",
        action: "canvas.selectLayerBelow",
        disabled: (data) => !data?.canSelectLayerBelow,
      },
      {
        id: "locateInTimeline",
        labelKey: "menus.locateInTimeline",
        action: "clip.locate",
      },
      { id: "sepEdit", separator: true, labelKey: "" },
      { id: "copy", labelKey: "common.copy", action: "clip.copy" },
      { id: "copyAttributes", labelKey: "menus.copyAttributes", action: "clip.copyAttributes" },
      { id: "pasteAttributes", labelKey: "menus.pasteAttributes", action: "clip.pasteAttributes", disabled: () => !useTimelineStore().hasAttributeClipboard() },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "clip.cut",
        disabled: (data) => Boolean(data?.trackLocked) || !useTimelineStore().canCutClip(data?.id),
      },
      {
        id: "del",
        labelKey: "common.delete",
        action: "clip.delete",
        disabled: (data) => Boolean(data?.trackLocked),
        class: "text-destructive",
      },
    ],
  },
  // 时间轴属性通道与关键帧菱形右键菜单
  "timeline-keyframe": {
    labelKey: "menus.keyframeActions",
    items: [
      {
        id: "copy",
        labelKey: "common.copy",
        action: "keyframe.copy",
        disabled: (data) => Boolean(data?.isBase)
      },
      {
        id: "cut",
        labelKey: "common.cut",
        action: "keyframe.cut",
        disabled: (data) => Boolean(data?.isBase) || useTimelineStore().isTrackLocked(data?.trackId)
      },
      {
        id: "paste",
        labelKey: "common.paste",
        action: "keyframe.paste",
        disabled: (data) =>
          !data?.clipId ||
          useTimelineStore().isTrackLocked(data?.trackId) ||
          !useTimelineStore().hasClipboardKeyframe()
      },
      { id: "sepReverse", separator: true, labelKey: "" },
      {
        id: "reverse",
        labelKey: "menus.reverseKeyframes",
        action: "keyframe.reverse",
        disabled: (data) =>
          !useTimelineStore().canReverseKeyframes(
            data?.clipId ?? null,
            data?.channel ? { channel: data.channel } : {}
          )
      },
      {
        id: "quantizeToMarkers",
        labelKey: "menus.quantizeKeyframesToMarkers",
        action: "keyframe.quantizeToMarkers",
        disabled: (data) => Boolean(data?.isBase) || useTimelineStore().markers.length === 0 || useTimelineStore().isTrackLocked(data?.trackId)
      },
      { id: "sepEasing", separator: true, labelKey: "" },
      {
        id: "easingLinear",
        labelKey: "menus.setEasingLinear",
        action: "keyframe.easing.linear",
        hidden: (data) => Boolean(data?.isBase),
        disabled: (data) => useTimelineStore().isTrackLocked(data?.trackId)
      },
      {
        id: "easingEaseOut",
        labelKey: "menus.setEasingEaseOut",
        action: "keyframe.easing.easeOut",
        hidden: (data) => Boolean(data?.isBase),
        disabled: (data) => useTimelineStore().isTrackLocked(data?.trackId)
      },
      {
        id: "easingEaseInOut",
        labelKey: "menus.setEasingEaseInOut",
        action: "keyframe.easing.easeInOut",
        hidden: (data) => Boolean(data?.isBase),
        disabled: (data) => useTimelineStore().isTrackLocked(data?.trackId)
      },
      {
        id: "easingStep",
        labelKey: "menus.setEasingStep",
        action: "keyframe.easing.step",
        hidden: (data) => Boolean(data?.isBase),
        disabled: (data) => useTimelineStore().isTrackLocked(data?.trackId)
      },
      { id: "sepDelete", separator: true, labelKey: "" },
      {
        id: "del",
        labelKey: "common.delete",
        action: "keyframe.delete",
        disabled: (data) => Boolean(data?.isBase) || useTimelineStore().isTrackLocked(data?.trackId),
        class: "text-destructive"
      }
    ]
  },
};

// --- 2. 全局命令处理程序 (逻辑) ---
// 这些直接使用 Stores。本地组件状态 (如 React refs) 可以通过 show() 中的 'callbacks' 参数进行覆盖。
export const GLOBAL_COMMANDS: Record<string, (data: any) => void> = {
  "label.select": data => useTimelineStore().selectClipsByLabelColor(resolveLabelMenu(data)?.color),
  "group.create": () => useTimelineStore().createGroup(),
  "group.enter": (clip) => useTimelineStore().enterGroup(clip.id),
  "group.ungroup": (clip) => useTimelineStore().ungroupClip(clip.id),
  "camera.add": (data) =>
    useTimelineStore().addCameraClip({
      ...(typeof data?.trackId === "string" ? { trackId: data.trackId } : {}),
      ...(typeof data?.time === "number" ? { startTime: data.time } : {})
    }),
  "camera.addToTrack": (data) => useTimelineStore().addCameraClip({ trackId: data.id }),
  "camera.addForClip": (clip) => useTimelineStore().addCameraForClip(clip?.id ?? null),
  // 轨道命令
  "track.delete": (data) => {
    const store = useTimelineStore();
    store.removeTrack(data.id);
  },
  "track.toggleLock": (data) => {
    if (typeof data?.id === "string") {
      useTimelineStore().toggleTrackLock(data.id);
    }
  },
  "track.toggleSolo": (data) => {
    if (typeof data?.id === "string") {
      useTimelineStore().toggleTrackSolo(data.id);
    }
  },
  "track.selectClips": (data) => {
    if (typeof data?.id === "string") useTimelineStore().selectTrackClips(data.id);
  },
  "track.duplicate": (data) => {
    if (typeof data?.id === "string") useTimelineStore().duplicateTrack(data.id);
  },
  "track.insertAbove": (data) => {
    if (typeof data?.id === "string") useTimelineStore().insertTrackRelative(data.id, "above");
  },
  "track.insertBelow": (data) => {
    if (typeof data?.id === "string") useTimelineStore().insertTrackRelative(data.id, "below");
  },
  "track.clearSolo": (data) => {
    const store = useTimelineStore();
    const location = typeof data?.id === "string" ? findTrackLocation(store.tracks, data.id) : null;
    store.clearTrackSolos(location?.track.type === "audio" ? "audio" : "danmu");
  },
  "track.moveUp": (data) => {
    if (typeof data?.id === "string") {
      useTimelineStore().moveTrackBy(data.id, -1);
    }
  },
  "track.moveDown": (data) => {
    if (typeof data?.id === "string") {
      useTimelineStore().moveTrackBy(data.id, 1);
    }
  },
  "track.add": () => {
    const store = useTimelineStore();
    store.addTrack();
  },
  "track.importBas": (data) => {
    useBasImportStore().open(typeof data?.id === "string" ? data.id : null);
  },

  // 片段命令
  "clip.viewDetails": (clip) => {
    const store = useClipDetailsStore();
    store.open(clip);
  },
  "clip.editPaths": clip => {
    void confirmPathEdit(resolveTargetClipIds(clip));
  },
  "clip.pathText": clip => {
    const id = getMenuClipId(clip);
    if (id && pathTextType(clip)) usePathTextDialog().open({ clipId: id });
  },
  "clip.splitText": (clip) => {
    if (typeof clip?.id === "string") useSplitTextStore().open(clip.id);
  },
  "clip.invertPath": (clip) => {
    if (typeof clip?.id === "string") useParametricShapesStore().open({ clipId: clip.id, invert: true });
  },
  "clip.locate": (data) => {
    const clipId = typeof data?.id === "string" ? data.id : typeof data?.clipId === "string" ? data.clipId : null;
    if (clipId) {
      useTimelineStore().locateAndSelectClip(clipId);
    }
  },
  "clip.delete": (clip) => {
    const store = useTimelineStore();
    if (store.selectedClipIds.includes(clip.id)) store.removeSelectedClips();
    else store.removeClip(clip.id);
  },
  "clip.rippleDelete": (clip) => {
    useTimelineStore().rippleRemoveClips(resolveTargetClipIds(clip));
  },
  "clip.toggleDisabled": (clip) => {
    useTimelineStore().toggleClipsDisabled(resolveTargetClipIds(clip));
  },
  "clip.trimStartToPlayhead": (clip) => {
    useTimelineStore().trimClipsStartToPlayhead(resolveTargetClipIds(clip));
  },
  "clip.trimEndToPlayhead": (clip) => {
    useTimelineStore().trimClipsEndToPlayhead(resolveTargetClipIds(clip));
  },
  "clip.detectAudioBeats": (clip) => {
    if (typeof clip?.id === "string") {
      void useTimelineStore().detectBeatMarkersFromClip({ clipId: clip.id });
    }
  },
  "clip.split": (clip) => {
    runSplitAction(() => useTimelineStore().splitClip(clip?.id));
  },
  "clip.splitLeft": (clip) => {
    runSplitAction(() => useTimelineStore().splitClipLeft(clip?.id));
  },
  "clip.splitRight": (clip) => {
    runSplitAction(() => useTimelineStore().splitClipRight(clip?.id));
  },
  "clip.copy": (clip) => {
    const store = useTimelineStore();
    if (clip?.id && store.selectedClipIds.includes(clip.id)) {
      store.copyClipsToClipboard();
    } else if (clip) {
      store.copyClipToClipboard(clip);
    }
  },
  "clip.copyAttributes": (clip) => {
    if (typeof clip?.id === "string") useTimelineStore().copyClipAttributes(clip.id);
  },
  "clip.pasteAttributes": () => useTimelineStore().requestAttributePaste(),
  "clip.cut": (clip) => {
    const store = useTimelineStore();
    if (clip?.id && store.selectedClipIds.includes(clip.id)) {
      store.cutClips();
    } else if (clip?.id) {
      store.cutClips([clip.id]);
    }
  },

  "track.paste": (data) => {
    const store = useTimelineStore();
    const trackId = data?.trackId;
    const time = data?.time ?? store.currentTime;
    if (!trackId || !store.hasClipboardClip()) return;
    store.pasteClipsFromClipboard({ trackId, startTime: time });
  },

  // 关键帧与通道命令
  "keyframe.copy": () => {
    useTimelineStore().copySelectedKeyframeToClipboard();
  },
  "keyframe.cut": () => {
    useTimelineStore().cutSelectedKeyframeToClipboard();
  },
  "keyframe.paste": (data) => {
    const store = useTimelineStore();
    const clipId = typeof data?.clipId === "string" ? data.clipId : store.selectedClipId;
    const localTimeMs = typeof data?.localTimeMs === "number" ? data.localTimeMs : undefined;
    store.pasteKeyframesFromClipboard(clipId, localTimeMs);
  },
  "keyframe.reverse": (data) => {
    const store = useTimelineStore();
    store.reverseSelectedKeyframes({
      ...(typeof data?.clipId === "string" ? { clipId: data.clipId } : {}),
      ...(typeof data?.channel === "string" ? { channel: data.channel } : {})
    });
  },
  "keyframe.quantizeToMarkers": (data) => {
    useTimelineStore().quantizeKeyframesToMarkers({
      clipId: typeof data?.clipId === "string" ? data.clipId : undefined,
      keyframeIds: typeof data?.keyframeId === "string" ? new Set([data.keyframeId]) : undefined,
      markerFilter: data?.markerFilter === "beat" || data?.markerFilter === "manual" ? data.markerFilter : "all"
    });
  },
  "keyframe.easing.linear": (data) => applyMenuKeyframeEasing(data, { interpolation: "linear" }),
  "keyframe.easing.easeOut": (data) =>
    applyMenuKeyframeEasing(data, { interpolation: "linear", easing: "ease-out" }),
  "keyframe.easing.easeInOut": (data) =>
    applyMenuKeyframeEasing(data, { interpolation: "linear", easing: "ease-in-out" }),
  "keyframe.easing.step": (data) => applyMenuKeyframeEasing(data, { interpolation: "step" }),
  "keyframe.delete": (data) => {
    const store = useTimelineStore();
    if (store.selectedKeyframeKeys.length > 0) {
      store.removeSelectedKeyframes();
    } else if (typeof data?.clipId === "string" && typeof data?.keyframeId === "string" && !data?.isBase) {
      if (typeof data?.channel === "string") {
        store.removeChannelKeyframe(data.clipId, data.keyframeId, data.channel);
      } else {
        store.removeClipKeyframe(data.clipId, data.keyframeId);
      }
    }
  },

  // 资源命令
  "resource.addToTrack": (item) => {
    const store = useTimelineStore();
    if (item.type === "audio-file" && store.activeGroupPath.length) return;
    const trackId = store.addTrack();
    if (trackId) store.addClip(item, trackId, 0);
  },
  "resource.delete": (item) => {
    // 默认全局删除
    const danmuStore = useDanmuStore();
    const timelineStore = useTimelineStore();

    danmuStore.remove(item.id);
    timelineStore.removeClipsByResourceId(item.id);
  },
  "resource.rename": (item) => {
    console.log("[命令] 重命名请求 (通常通过 override 在本地处理)", item);
  },

  // 工作区与循环命令
  "workArea.setIn": (data) => {
    const store = useTimelineStore();
    store.setWorkAreaIn(typeof data?.timeMs === "number" ? data.timeMs : store.currentTime);
  },
  "workArea.setOut": (data) => {
    const store = useTimelineStore();
    store.setWorkAreaOut(typeof data?.timeMs === "number" ? data.timeMs : store.currentTime);
  },
  "workArea.clear": () => {
    useTimelineStore().clearWorkArea();
  },
  "playback.toggleLoop": () => {
    useTimelineStore().toggleLoop();
  },
  "marker.seek": (data) => {
    if (typeof data?.timeMs === "number") useTimelineStore().seekToMarker(data.timeMs);
  },
  "marker.edit": () => {
    // 标记编辑需要组件上下文，TimelinePanel 通过 callbacks 覆盖此命令。
  },
  "marker.delete": (data) => {
    if (typeof data?.id === "string") useTimelineStore().removeMarker(data.id);
  },
};
