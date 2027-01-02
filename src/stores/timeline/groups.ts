import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import type { AnyDanmu } from "@/types/danmu";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { planArrayCloneClips, type ArrayCloneOptions } from "@/core/arrayCloner";
import { roundTimelineMs } from "@/core/timeline";
import { i18n } from "@/i18n";
import { useAudioStore } from "@/stores/audio";
import { useDanmuStore } from "@/stores/danmu";
import { createTimelineId, getTimelineDuration, getTrackLanes, visitTimelineClipEntries, visitTimelineClips } from "@/core/timelineGroups";
import { clearTrackTypeIfEmpty, cloneClip, isTrackEmpty } from "@/core/timelineTracks";
import type { TimelineStoreContext } from "./context";

/** 与摄像机作用域解析一致：跳过隐藏轨道，嵌套分组只有允许外部摄像机穿透时才收集其中的片段。 */
const collectResourceIds = (scopeTracks: TimelineTrack[]): string[] =>
  scopeTracks
    .filter((track) => track.visible)
    .flatMap((track) => track.clips)
    .flatMap((clip) =>
      clip.kind === "group"
        ? clip.cameraPassthrough === false
          ? []
          : collectResourceIds(clip.tracks)
        : clip.kind === "resource"
          ? [clip.id]
          : []
    );

/** 片段离开父轨道后，“父轨道”摄像机把它们记为额外作用片段，保持画面不变。 */
const keepTrackCamerasOn = (track: TimelineTrack, clipIds: string[]) => {
  if (!clipIds.length) return;
  for (const subTrack of track.subTracks ?? []) {
    for (const camera of subTrack.clips) {
      if (camera.kind !== "camera" || (camera.scope ?? "track") !== "track") continue;
      const kept = camera.inheritedTargets?.trackId === track.id ? camera.inheritedTargets.clipIds : [];
      camera.inheritedTargets = { trackId: track.id, clipIds: [...new Set([...kept, ...clipIds])] };
    }
  }
};

/** Build the entire replacement off the live tree. Recheck incoming references before changing any track. */
export function insertClipArray(
  ctx: TimelineStoreContext,
  target: { track: TimelineTrack; clip: TimelineResourceClip; resource: AnyDanmu },
  options: Partial<ArrayCloneOptions>,
  reference: CoordinateReferenceSize
) {
  const { track, clip: source, resource } = target;
  const tracks = ctx.tracks.value;
  const index = tracks.indexOf(track);
  if (index < 0) return false;
  const plan = planArrayCloneClips(source, resource, options, reference);
  if (!plan) return false;
  const { clips } = plan;
  const grouped = options.wrapInGroup !== false;
  const startTime = Math.min(...clips.map(c => c.startTime));
  const name = i18n.global.t("arrayClone.title");
  const makeTrack = (clip: TimelineClip, i: number): TimelineTrack => ({
    id: clip.trackId, type: "danmu", name: `${name} ${i + 1}`, clips: [clip], muted: false, locked: false,
    visible: track.visible, ...(track.solo ? { solo: true } : {})
  });
  const output = clips.map(makeTrack);
  if (grouped) {
    for (const clip of clips) clip.startTime = roundTimelineMs(clip.startTime - startTime);
    const group: TimelineGroupClip = {
      id: createTimelineId("clip"), kind: "group", name, startTime, trackId: createTimelineId("track"),
      duration: getTimelineDuration(output), tracks: output.slice()
    };
    for (const child of group.tracks) {
      child.visible = true;
      delete child.solo;
    }
    output.splice(0, output.length, makeTrack(group, 0));
  }
  const first = output[0]!.clips[0]!;
  const replaceInPlace = !options.keepSource && !track.clips.some(c => c !== source &&
    c.startTime < first.startTime + first.duration && c.startTime + c.duration > first.startTime);
  const moved = replaceInPlace ? (grouped ? [] : clips.slice(1)) : clips;
  const ids = clips.map(c => c.id);
  const remap = (list: string[]) => list.flatMap(id => id !== source.id ? [id] : options.keepSource ? [id, ...ids] : ids);
  const updates: Array<() => void> = [];
  let blocked = false;
  visitTimelineClipEntries(ctx.rootTracks.value, ({ clip, parentTrack, locked }) => {
    if (clip.kind === "resource" && !options.keepSource && clip.parentClipId === source.id) {
      blocked ||= locked;
      updates.push(() => { clip.parentClipId = ids[0]; });
    }
    if (clip.kind !== "camera") return;
    if (clip.targetClipIds?.includes(source.id)) {
      blocked ||= locked;
      updates.push(() => { clip.targetClipIds = remap(clip.targetClipIds!); });
    }
    if (clip.inheritedTargets?.clipIds.includes(source.id)) {
      blocked ||= locked;
      updates.push(() => { clip.inheritedTargets!.clipIds = remap(clip.inheritedTargets!.clipIds); });
    }
    if (moved.length && parentTrack === track && (clip.scope ?? "track") === "track") blocked ||= locked;
  });
  if (blocked) return false;
  for (const update of updates) update();
  keepTrackCamerasOn(track, moved.map(c => c.id));
  if (replaceInPlace) {
    first.trackId = track.id;
    track.clips.splice(track.clips.indexOf(source), 1, first);
    output.shift();
  } else if (!options.keepSource) {
    track.clips.splice(track.clips.indexOf(source), 1);
  }
  tracks.splice(index + 1, 0, ...output);
  ctx.recalculateDuration();
  ctx.setSelectedClips(grouped ? [first.id] : ids);
  return true;
}

export const createTimelineGroups = (ctx: TimelineStoreContext) => {
  const {
    rootTracks,
    tracks,
    selectedClipIds,
    selectedClipId,
    findClipLocation,
    recalculateDuration,
    setSelectedClip,
    setSelectedClips,
    removeEmptySubTracks
  } = ctx;

  /** 放入分组的片段各占一条新轨道；摄像机放在新轨道的摄像机子轨道里，才能被分组内的场景找到。 */
  const createGroupChildTrack = (clip: TimelineClip, group: TimelineGroupClip, visible: boolean): TimelineTrack => {
    const base = {
      name: i18n.global.t("timeline.defaultTrackName", { n: group.tracks.length + 1 }),
      type: "danmu" as const,
      visible,
      muted: false,
      locked: false,
      expanded: false
    };
    const id = createTimelineId("track");
    if (clip.kind !== "camera") {
      clip.trackId = id;
      return { id, ...base, clips: [clip] };
    }
    const subTrackId = createTimelineId("track");
    clip.trackId = subTrackId;
    // 新轨道本身没有片段，“父轨道”作用范围不会影响任何内容，改为作用于整个分组。
    if ((clip.scope ?? "track") === "track") {
      clip.scope = "composition";
      delete clip.scopePriority;
    }
    return {
      id,
      ...base,
      expanded: true,
      clips: [],
      subTracks: [
        {
          id: subTrackId,
          kind: "camera",
          ...base,
          name: i18n.global.t("camera.defaultTrackName", { n: 1 }),
          visible: true,
          clips: [clip]
        }
      ]
    };
  };

  /** 分组起点前移时，所有轨道和子轨道的片段一起后移，保持绝对时间不变。 */
  const shiftGroupStart = (group: TimelineGroupClip, absoluteStart: number) => {
    if (absoluteStart >= group.startTime) return;
    const shift = group.startTime - absoluteStart;
    for (const lane of getTrackLanes(group.tracks)) {
      for (const childClip of lane.clips) childClip.startTime += shift;
    }
    group.startTime = absoluteStart;
  };


  /**
   * 判断当前编辑层中的片段是否可以放入目标分组。
   *
   * 仅允许未锁定的非音频片段操作，并拒绝把片段放入自身；调用方可据此
   * 同时控制拖拽高亮、投放结果和快捷操作的可用状态。
   *
   * @param clipId 待移动或复制的片段 ID
   * @param groupId 目标分组 ID
   * @returns 片段可以放入目标分组时返回 true，否则返回 false
   */
  const canMoveClipIntoGroup = (clipId: string | null, groupId: string | null) => {
    if (!clipId || !groupId || clipId === groupId) return false;
    const source = findClipLocation(clipId);
    const target = findClipLocation(groupId);
    if (!source || !target || target.clip.kind !== "group") return false;
    if (source.track.locked || source.parentTrack?.locked || target.track.locked || source.track.type === "audio") {
      return false;
    }
    if (source.clip.kind === "resource" && useAudioStore().audioResources.some((resource) => resource.id === source.clip.resourceId)) {
      return false;
    }
    return true;
  };

  /**
   * 将当前编辑层的片段移动到目标分组。
   *
   * 操作会在分组内部创建新的弹幕轨道，并把片段时间转换为相对分组起点的
   * 局部时间；如果片段早于分组起点，则前移分组及其已有内容以保持绝对时间。
   *
   * @param clipId 待移动的片段 ID
   * @param groupId 目标分组 ID
   * @returns 移动成功时返回 true，校验失败或目标不存在时返回 false
   */
  const moveClipIntoGroup = (clipId: string | null, groupId: string | null) => {
    if (!canMoveClipIntoGroup(clipId, groupId)) return false;
    const source = findClipLocation(clipId!);
    const target = findClipLocation(groupId!);
    if (!source || !target || target.clip.kind !== "group") return false;

    const sourceClip = source.clip;
    const group = target.clip;
    const absoluteStart = sourceClip.startTime;

    // 如果素材早于分组开始时间，整体前移分组内容，保证拖入后绝对时间不变。
    shiftGroupStart(group, absoluteStart);

    source.track.clips.splice(source.clipIndex, 1);
    clearTrackTypeIfEmpty(source.track);
    removeEmptySubTracks(source.parentTrack);

    sourceClip.startTime = Math.max(0, absoluteStart - group.startTime);
    group.tracks.push(createGroupChildTrack(sourceClip, group, target.track.visible));

    recalculateDuration();
    setSelectedClip(group.id);
    return true;
  };

  /**
   * 将当前编辑层的片段复制到目标分组。
   *
   * 复制会递归克隆分组结构、片段 ID、动画、关键帧和弹幕资源，保证副本与
   * 原片段独立编辑；时间换算规则与移动到分组保持一致。
   *
   * @param clipId 待复制的片段 ID
   * @param groupId 目标分组 ID
   * @returns 复制成功时返回 true，校验失败或目标不存在时返回 false
   */
  const copyClipIntoGroup = (clipId: string | null, groupId: string | null) => {
    if (!canMoveClipIntoGroup(clipId, groupId)) return false;
    const source = findClipLocation(clipId!);
    const target = findClipLocation(groupId!);
    if (!source || !target || target.clip.kind !== "group") return false;

    const group = target.clip;
    const absoluteStart = source.clip.startTime;
    const copiedClip = cloneClip(source.clip, source.track.id);
    shiftGroupStart(group, absoluteStart);

    copiedClip.startTime = Math.max(0, absoluteStart - group.startTime);
    group.tracks.push(createGroupChildTrack(copiedClip, group, target.track.visible));
    recalculateDuration();
    setSelectedClip(group.id);
    return true;
  };

  const canCreateGroup = () => selectedClipIds.value.length > 0 && selectedClipIds.value.every((id) => {
    const location = findClipLocation(id);
    return location && !location.track.locked && location.track.type !== "audio" &&
      (location.clip.kind === "group" ||
        useDanmuStore().danmus.some((resource) => resource.id === location.clip.resourceId));
  });

  const createGroup = (): TimelineGroupClip | null => {
    if (!canCreateGroup()) return null;
    const selectedIds = new Set(selectedClipIds.value);
    const scope = tracks.value;
    const sourceTracks = scope.filter((track) => track.clips.some((clip) => selectedIds.has(clip.id)));
    const sourceClips = sourceTracks.flatMap((track) => track.clips.filter((clip) => selectedIds.has(clip.id)));
    const startTime = Math.min(...sourceClips.map((clip) => clip.startTime));
    const insertIndex = scope.findIndex((track) => track.id === sourceTracks[0]?.id);
    const childTracks: TimelineTrack[] = sourceTracks.map((track) => {
      const childTrackId = createTimelineId("track");
      const clips = track.clips.filter((clip) => selectedIds.has(clip.id));
      for (const clip of clips) {
        clip.startTime -= startTime;
        clip.trackId = childTrackId;
      }
      track.clips = track.clips.filter((clip) => !selectedIds.has(clip.id));
      // 子轨道留在原轨道上，避免同一子轨道同时出现在两处；分组默认允许外部摄像机穿透。
      if (track.visible) keepTrackCamerasOn(track, collectResourceIds([{ ...track, clips }]));
      return {
        id: childTrackId,
        name: track.name,
        type: "danmu",
        clips,
        visible: track.visible,
        muted: track.muted,
        locked: track.locked,
        expanded: track.expanded
      };
    });
    let groupNumber = 1;
    const names = new Set<string>();
    visitTimelineClips(rootTracks.value, (clip) => {
      if (clip.kind === "group" && clip.name) names.add(clip.name);
    });
    while (names.has(i18n.global.t("groups.defaultName", { n: groupNumber }))) groupNumber += 1;
    const name = i18n.global.t("groups.defaultName", { n: groupNumber });
    const groupTrackId = createTimelineId("track");
    const group: TimelineGroupClip = {
      kind: "group", id: createTimelineId("clip"), trackId: groupTrackId,
      name, startTime, duration: getTimelineDuration(childTracks), tracks: childTracks
    };
    scope.splice(insertIndex, 0, {
      id: groupTrackId, name, type: "danmu", clips: [group], visible: true, muted: false, locked: false
    });
    for (const sourceTrack of sourceTracks) {
      if (isTrackEmpty(sourceTrack)) scope.splice(scope.indexOf(sourceTrack), 1);
    }
    recalculateDuration();
    setSelectedClip(group.id);
    return group;
  };

  const canUngroupClip = (id = selectedClipId.value) => {
    const location = id ? findClipLocation(id) : null;
    return selectedClipIds.value.length === 1 && location?.clip.kind === "group" && !location.track.locked;
  };

  const ungroupClip = (id = selectedClipId.value) => {
    if (!id || !canUngroupClip(id)) return false;
    const location = findClipLocation(id);
    if (!location || location.clip.kind !== "group") return false;
    const { clip: group, track, clipIndex } = location;
    const insertIndex = tracks.value.indexOf(track);
    track.clips.splice(clipIndex, 1);
    // 解组前后画面不变：组内父轨道随轨道移出，作用范围仍然成立；组内全局摄像机收敛为组内片段。
    // 转换后的摄像机保留原作用范围的优先级；分组所在轨道的“父轨道”摄像机额外作用于移出的组内片段。
    // 组内摄像机展开后排在同层摄像机之前，保持原先“先找组内、再找组外”的顺序。
    const groupResourceIds = collectResourceIds(group.tracks);
    const cameraLanes = (scopeTracks: TimelineTrack[]) => scopeTracks.flatMap((childTrack) => childTrack.subTracks ?? []);
    const outerDepth = Math.max(
      0,
      ...cameraLanes(tracks.value).flatMap((lane) =>
        lane.clips.map((child) => (child.kind === "camera" ? (child.scopeDepth ?? 0) : 0))
      )
    );
    for (const subTrack of cameraLanes(group.tracks)) {
      for (const child of subTrack.clips) {
        if (child.kind !== "camera") continue;
        child.scopeDepth = outerDepth + 1 + (child.scopeDepth ?? 0);
        if (child.scope !== "composition") continue;
        child.scope = "targets";
        child.scopePriority = "composition";
        child.targetClipIds = groupResourceIds;
      }
    }
    if (group.cameraPassthrough !== false && track.visible) keepTrackCamerasOn(track, groupResourceIds);
    for (const childTrack of group.tracks) {
      childTrack.visible = track.visible && childTrack.visible;
      for (const lane of [childTrack, ...(childTrack.subTracks ?? [])]) {
        for (const child of lane.clips) child.startTime += group.startTime;
      }
    }
    const childIds = group.tracks.flatMap((childTrack) => childTrack.clips.map((clip) => clip.id));
    tracks.value.splice(insertIndex, isTrackEmpty(track) ? 1 : 0, ...group.tracks);
    recalculateDuration();
    setSelectedClips(childIds);
    return true;
  };

  return { canMoveClipIntoGroup, moveClipIntoGroup, copyClipIntoGroup, canCreateGroup, createGroup, canUngroupClip, ungroupClip };
};
