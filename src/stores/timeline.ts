import { defineStore } from "pinia";
import { effectiveLabel, isTimelineLabelColor, visibleLabelLanes } from "@/core/timelineLabels";
import { computed, ref, shallowRef } from "vue";
import { mergeFollowPath, planFollowPath, type FollowPathOptions, type FollowPreview } from "@/core/followPath";
import type {
  CameraModel,
  CameraScopeMode,
  CameraTransformProperties,
  KeyframeChannelId,
  KeyframeSelectionKey,
  TimelineCameraClip,
  TimelineTrack,
  TimelineLabelColor,
  TimelineClip,
  TimelineResourceClip,
  TimelineTrackType,
  TimelineGroupClip,
  TimelineDisplayMode,
  TimelineMarker,
  TimelineWorkAreaRange,
  TimelineSettings,
  TimelineSubTrack
} from "@/types/timeline";
import type { AnyDanmu, PathDanmu, TextDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";
import {
  buildCameraMovePresetKeyframes,
  type CameraMoveOptions,
  createCameraKeyframeId,
  DEFAULT_CAMERA_TRANSFORM,
  getCameraBaseKeyframeTimeMs,
  pickCameraTransformProperties
} from "@/core/camera";
import {
  buildInstance,
  defaultEffectParams,
  isDynamicEffect,
  isEffectEnabled,
  matchesEffect,
  MAX_CLIP_EFFECTS,
  sliceEffects,
  type EffectInstance,
  type EffectParams,
  type EffectPlugin
} from "@/core/effects";
import { useAssetsStore } from "@/stores/assets";
import { useAudioStore } from "@/stores/audio";
import { i18n } from "@/i18n";
import { getItemName } from "@/utils/resourceUtils";
import { useDanmuStore } from "@/stores/danmu";
import { buildActiveLayerStack, buildSceneHierarchyTree, planSceneLayerDrop } from "@/core/sceneOutliner";
import { resolveGroupTarget } from "@/core/groupPreview";
import { findEffectTimingConflict } from "@/core/compiler";
import type { CanvasAlignAction, CanvasAlignTarget } from "@/core/canvasAlign";
import { buildAnchorCompensationPatch, type TextAnchor } from "@/core/canvasAnchor";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
import { remapSplitReferences, splitCameraClip, splitClipAnimation, splitTimelineClipParts } from "@/core/splitClip";
import {
  LockedRippleReferenceError, planExtractWorkArea, planInsertBlankTime, selectClipsRelativeToPlayhead,
  type InsertBlankOptions, type PlayheadDirection, type TimeRipplePlan
} from "@/core/timelineTimeRipple";
import { planTextSplitLayout, type TextSplitMode } from "@/core/textSplit";
import { buildPenPath, type PenAnchor } from "@/core/svgPath";
import { createTextMeasure, estimateTextAnchorSize } from "@/utils/textMeasure";
import { createDanmuByKey } from "@/core/danmuFactory";
import {
  filterCompatibleBatchOverrides,
  resolveBatchEditableTargets,
  SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE
} from "@/core/batchClipProperties";
import {
  createTimelineId,
  findClipGroupPath,
  getTimelineDuration,
  getTrackLanes,
  updateGroupDurations,
  visitTimelineClipEntries,
  visitTimelineClips
} from "@/core/timelineGroups";
import {
  DEFAULT_COORDINATE_REFERENCE,
  clampCanvasDimension,
  type CoordinateReferenceSize
} from "@/core/coordinates";
import { BASE_KEYFRAME_ID, getBaseKeyframeTimeMs, getEffectiveDanmuAtTime, roundKeyframeTime } from "@/core/keyframes";
import {
  DEFAULT_EXPANDED_CAMERA_CHANNELS,
  DEFAULT_EXPANDED_DANMU_CHANNELS,
  getAnimatedChannelsForTrack,
  getSupportedChannelsForTrack,
  isPropertyKeyframeChannel,
  resolveRevealAnimatedChannels,
  resolveTrackExpandedChannels
} from "@/core/keyframeChannels";
import {
  clampTimelineFps,
  BEAT_MARKER_LABEL,
  DEFAULT_PREVIEW_PLAYBACK_RATE,
  DEFAULT_TIMELINE_FPS,
  generateBeatMarkerTimes,
  getKeyframeToleranceMs,
  getMinClipDurationMs,
  isBeatMarker,
  isCutMarker,
  isManualMarker,
  isTimeInMarkerScope,
  matchesMarkerTime,
  MAX_TIMELINE_ZOOM,
  mergeBeatMarkers,
  mergeCutMarkers,
  MIN_TIMELINE_ZOOM,
  normalizePlaybackRate,
  normalizeWorkArea,
  parseTimelineJumpInput,
  removeBeatMarkers,
  removeCutMarkers,
  resolvePlaybackLoopBounds,
  resolveWorkAreaRange,
  roundTimelineMs,
  setWorkAreaInPoint,
  setWorkAreaOutPoint,
  stepFrameTimeMs
} from "@/core/timeline";
import {
  DEFAULT_AUDIO_BEAT_MIN_INTERVAL_MS,
  DEFAULT_AUDIO_BEAT_SENSITIVITY,
  MAX_AUDIO_BEAT_MARKERS
} from "@/core/audioBeats";
import { detectAudioBeatsFromUrl } from "@/utils/audio/audio-beats";
import {
  applyClipUpdates,
  areSubTracksExpanded,
  applyTrackType,
  canMoveTrackInList,
  clearTrackTypeIfEmpty,
  collectResourceClipIdsFromClip,
  collectResourceClipIdsFromTrack,
  cloneClip,
  canTrackHoldClip,
  computeAlignClipsToPlayhead,
  computeFrameNudgeDelta,
  computeSameTrackRippleDeletePlan,
  computeRateStretchClipPlan,
  computeStaggerClipStarts,
  computeTrimClipToPlayhead,
  findClipLocation as findClipLocationIn,
  findTrackLocation,
  getResourceTrackType,
  hasSoloAudioTrack,
  hasSoloDanmuTrack,
  isAudioTrackAudible,
  isDanmuTrackEffectivelyVisible,
  insertTrackRelativeInList,
  isTrackEmpty,
  moveTrackInList,
  duplicateTrackInList,
  resolveActiveTrackEffect,
  resolveVisibleClipEffects,
  type ActiveTrackEffectSelection,
  type TimelineClipLocation,
  type TrimClipEdge
} from "@/core/timelineTracks";
import {
  computeArrangeClipsToMarkers,
  computeQuantizeClipsToMarkers,
  type ArrangeClipsToMarkersOptions,
  type ChoreographyMarkerFilter
} from "@/core/markerChoreography";
import type { TimelineStoreContext } from "@/stores/timeline/context";
import { createTimelineClipboard } from "@/stores/timeline/clipboard";
import { createTimelinePreview } from "@/stores/timeline/preview";
import {
  clampAudioClipTimingPatch,
  computeAudioClipSlip,
  computeAudioClipTrimReset,
  type AudioTimingPatch
} from "@/core/audioScrub";
import { createTimelineGroups } from "@/stores/timeline/groups";
import { createTimelineBasImport } from "@/stores/timeline/basImport";
import { createTimelineSvgImport } from "@/stores/timeline/svgImport";
import { createScreenTransitionActions } from "@/stores/timeline/screenTransitions";
import { createTimelinePathEditing } from "@/stores/timeline/pathEditing";
import { createTimelineSubtitleImport } from "@/stores/timeline/subtitleImport";
import { createTimelineXmlImport } from "@/stores/timeline/bilibiliXmlImport";
import { createTimelineKeyframes } from "@/stores/timeline/keyframes";
import {
  computeTimelineTextReplace,
  isTimelineTextMatch,
  replaceTimelineTextValue,
  searchTimelineMatches as findTimelineMatches,
  type TimelineSearchMatch,
  type TimelineSearchOptions,
  type TimelineSearchScope
} from "@/core/timelineSearch";

export const useTimelineStore = defineStore("timeline", () => {
  // 默认轨道名是真实数据：创建时按当前语言生成快照，切换语言不会重写已有轨道名。
  const rootTracks = ref<TimelineTrack[]>([
    {
      id: "track_1",
      name: i18n.global.t("timeline.defaultTrackName", { n: 1 }),
      clips: [],
      visible: true,
      muted: false,
      locked: false
    }
  ]);

  const activeGroupPath = ref<string[]>([]);
  const activeGroups = computed(() => {
    const groups: TimelineGroupClip[] = [];
    let scope = rootTracks.value;
    for (const groupId of activeGroupPath.value) {
      const clip = scope.flatMap((track) => track.clips).find((item) => item.id === groupId);
      if (!clip || clip.kind !== "group") break;
      groups.push(clip);
      scope = clip.tracks;
    }
    return groups;
  });
  const activeGroupOffsetMs = computed(() =>
    activeGroups.value.reduce((sum, group) => sum + group.startTime, 0)
  );
  const activeScopeDisabled = computed(() => activeGroups.value.some((group) => group.disabled));
  const activeTracks = computed<TimelineTrack[]>(() => {
    const groups = activeGroups.value;
    return groups[groups.length - 1]?.tracks ?? rootTracks.value;
  });
  const tracks = activeTracks;
  const rootDuration = computed(() => getTimelineDuration(rootTracks.value));
  const duration = computed(() => getTimelineDuration(tracks.value));
  const currentTime = ref(0);
  // 工程级画布基准分辨率（持久化到 BasProjectData.canvas 并纳入撤销/重做栈）。
  const projectCanvas = ref<CoordinateReferenceSize>({ ...DEFAULT_COORDINATE_REFERENCE });
  const setProjectCanvas = (width: number, height: number) => {
    const nextWidth = clampCanvasDimension(width);
    const nextHeight = clampCanvasDimension(height);
    if (projectCanvas.value.width === nextWidth && projectCanvas.value.height === nextHeight) return;
    projectCanvas.value = { width: nextWidth, height: nextHeight };
  };
  // 仅用于运行时采样，不写入工程；尺寸取自引擎实际内容盒。
  const canvasReferenceSize = ref<{ width: number; height: number } | null>(null);
  // BAS 在生成父子动画时按父文本定义基态计算局部尺寸，而非 DOM 的实时尺寸。
  const parentReferenceSizes = ref<Record<string, { width: number; height: number }>>({});
  const followPreview = shallowRef<FollowPreview | null>(null);
  // 运行时画布多选对齐桥接与路径节点编辑态（不写入工程文件）。
  const canvasAlignTargetIds = ref<string[]>([]);
  const pathNodeEditClipId = ref<string | null>(null);
  const setPathNodeEditClip = (clipId: string | null) => {
    if (clipId) {
      const location = findClipLocation(clipId);
      if (!location || isTrackLocked(location.track.id)) return;
    }
    pathNodeEditClipId.value = clipId;
  };
  let canvasAlignHandler: ((action: CanvasAlignAction, target: CanvasAlignTarget) => boolean) | null = null;
  const setCanvasAlignTargetIds = (ids: string[]) => {
    canvasAlignTargetIds.value = ids;
  };
  const registerCanvasAlignHandler = (
    handler: ((action: CanvasAlignAction, target: CanvasAlignTarget) => boolean) | null
  ) => {
    canvasAlignHandler = handler;
  };
  const alignCanvasSelection = (action: CanvasAlignAction, target: CanvasAlignTarget = "selection"): boolean => {
    return canvasAlignHandler ? canvasAlignHandler(action, target) : false;
  };
  let textSizeHandler: ((clipId: string) => CoordinateReferenceSize | null) | null = null;
  const registerTextSizeHandler = (handler: typeof textSizeHandler) => {
    textSizeHandler = handler;
  };
  const isPlaying = ref(false);
  const playbackRate = ref<number>(DEFAULT_PREVIEW_PLAYBACK_RATE);
  const setPlaybackRate = (rate: number) => {
    playbackRate.value = normalizePlaybackRate(rate);
  };
  // 预览循环和工作区不落盘。单独设置不入历史，跨轨波纹事务会附带操作前后的入/出点。
  const loopEnabled = ref(false);
  const workAreaInMs = ref<number | null>(null);
  const workAreaOutMs = ref<number | null>(null);
  const workArea = computed(() =>
    resolveWorkAreaRange({
      inMs: workAreaInMs.value,
      outMs: workAreaOutMs.value,
      durationMs: duration.value,
      fps: fps.value
    })
  );
  const hasWorkArea = computed(() => workArea.value !== null);
  const playbackLoopBounds = computed(() =>
    loopEnabled.value
      ? resolvePlaybackLoopBounds({
          inMs: workAreaInMs.value,
          outMs: workAreaOutMs.value,
          durationMs: duration.value,
          fps: fps.value
        })
      : null
  );
  const projectZoom = ref(50);
  const minimapZoom = ref<number | null>(null);
  const zoomScale = computed({
    get: () => minimapZoom.value ?? projectZoom.value,
    set: (value: number) => {
      minimapZoom.value = null;
      projectZoom.value = value;
    }
  });
  const setMinimapZoom = (value: number) => {
    if (Number.isFinite(value)) minimapZoom.value = Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, value));
  };
  const fps = ref(DEFAULT_TIMELINE_FPS);
  const timeDisplayMode = ref<TimelineDisplayMode>("frames");
  const snapEnabled = ref(true);
  const timelineToolMode = ref<"select" | "razor">("select");
  const setTimelineToolMode = (mode: "select" | "razor") => {
    timelineToolMode.value = mode;
  };
  const toggleRazorTool = () => {
    timelineToolMode.value = timelineToolMode.value === "razor" ? "select" : "razor";
  };
  const rootMarkers = ref<TimelineMarker[]>([]);
  const shotCutDialogOpen = ref(false);
  const activeMarkerScope = computed(() => {
    if (!activeGroupPath.value.length) return null;
    const minMs = activeGroupOffsetMs.value;
    return { minMs, maxMs: roundTimelineMs(minMs + duration.value) };
  });
  const isVisibleMarker = (marker: TimelineMarker) => isTimeInMarkerScope(marker.timeMs, activeMarkerScope.value);
  const markers = computed<TimelineMarker[]>(() => {
    if (!activeMarkerScope.value) return rootMarkers.value;
    const offset = activeMarkerScope.value.minMs;
    return rootMarkers.value
      .filter(isVisibleMarker)
      .map((marker) => ({ ...marker, timeMs: roundTimelineMs(marker.timeMs - offset) }));
  });
  const beatMarkerCount = computed(() => markers.value.filter((marker) => isBeatMarker(marker)).length);
  const selectedClipIds = ref<string[]>([]);
  const selectedTrackId = ref<string | null>(null);
  // 时间轴上正在调整区间的特效，只在它所属片段单选时有效。
  const editingEffectId = ref<string | null>(null);
  // 每条轨道单选展示的特效（胶片条叠层与「特效 E」子轨道共用，不写入 .basproj Schema）。
  const activeTrackEffects = ref<Record<string, ActiveTrackEffectSelection>>({});
  const activeClipEffects = ref<Record<string, string>>({});

  const recordActiveClipEffect = (trackId: string, clipId: string, effectId: string) => {
    activeClipEffects.value = { ...activeClipEffects.value, [clipId]: effectId };
    activeTrackEffects.value = { ...activeTrackEffects.value, [trackId]: { clipId, effectId } };
  };

  const syncActiveTrackEffectOnSelectClip = (location: TimelineClipLocation | null) => {
    if (!location || location.clip.kind !== "resource" || !location.clip.effects?.length) return;
    const effects = location.clip.effects;
    const savedId = activeClipEffects.value[location.clip.id];
    const resolvedId =
      savedId && effects.some((effect) => effect.id === savedId) ? savedId : effects[effects.length - 1]!.id;
    activeTrackEffects.value = {
      ...activeTrackEffects.value,
      [location.track.id]: { clipId: location.clip.id, effectId: resolvedId }
    };
  };

  const primarySelectedClipId = ref<string | null>(null);
  const selectedClipId = computed({
    get: () => primarySelectedClipId.value,
    set: (id: string | null) => {
      if (primarySelectedClipId.value !== id) editingEffectId.value = null;
      primarySelectedClipId.value = id;
      const location = id ? findClipLocation(id) : null;
      selectedTrackId.value = location?.track.id ?? null;
      if (!id) selectedClipIds.value = [];
      else if (!selectedClipIds.value.includes(id)) selectedClipIds.value = [id];
      if (selectedClipIds.value.length === 1) syncActiveTrackEffectOnSelectClip(location);
    }
  });
  const selectedKeyframeId = ref<string | null>(null);
  const selectedKeyframeChannel = ref<KeyframeChannelId | null>(null);
  const selectedKeyframeKeys = ref<KeyframeSelectionKey[]>([]);
  // 运行时 UI 展开态（按轨道记录展开的 AE 属性通道，不写入 .basproj Schema）
  const expandedTrackChannels = ref<Record<string, KeyframeChannelId[]>>({});
  const autoKeyframe = ref(true);
  const cameraPreviewEnabled = ref(true);
  const setCameraPreviewEnabled = (enabled: boolean) => {
    cameraPreviewEnabled.value = Boolean(enabled);
  };
  const toggleCameraPreview = () => {
    cameraPreviewEnabled.value = !cameraPreviewEnabled.value;
  };
  const navigationRevision = ref(0);
  const timelineScroll = ref({ left: 0, top: 0 });
  const viewStates = new Map<string, { zoom: number; minimap: number | null; left: number; top: number }>();

  const findClipLocation = (clipId: string) => findClipLocationIn(tracks.value, clipId);

  // 各模块在 setup 阶段创建，主 store 的函数此时尚未定义，所以通过包装函数延迟取用。
  const context: TimelineStoreContext = {
    rootTracks,
    tracks,
    markers,
    activeGroupPath,
    fps,
    currentTime,
    canvasReferenceSize,
    selectedClipIds,
    selectedClipId,
    selectedTrackId,
    selectedKeyframeId,
    selectedKeyframeChannel,
    selectedKeyframeKeys,
    findClipLocation,
    isTrackLocked: (trackId) => isTrackLocked(trackId),
    isScopeLocked: () => effectScopeLocked.value,
    recalculateDuration: () => recalculateDuration(),
    setCurrentTime: (time) => setCurrentTime(time),
    setSelectedClip: (id) => setSelectedClip(id),
    setSelectedClips: (ids, primaryId) => setSelectedClips(ids, primaryId),
    addTrack: (name, type) => addTrack(name, type) ?? null,
    removeClip: (clipId) => removeClip(clipId),
    upsertClipKeyframeAtTime: (clipId, timeMs, properties, options) =>
      keyframes.upsertClipKeyframeAtTime(clipId, timeMs, properties, options),
    removeClipKeyframe: (clipId, keyframeId) => keyframes.removeClipKeyframe(clipId, keyframeId),
    resolveClipTargetTrack: (clip, trackId, startTime) => resolveClipTargetTrack(clip, trackId, startTime),
    removeEmptySubTracks: (parent) => removeEmptySubTracks(parent)
  };

  /** 当前层级按显示顺序展开的普通轨道与子轨道。 */
  const trackLanes = computed(() => getTrackLanes(tracks.value));

  /** 当前作用域的主轨和子轨都继承外层分组所在轨道的锁。 */
  const isTrackLocked = (trackId: string | null | undefined) => {
    const location = trackId ? findTrackLocation(tracks.value, trackId) : null;
    return Boolean(location && (location.track.locked || location.parentTrack?.locked || effectScopeLocked.value));
  };
  const clipboard = createTimelineClipboard(context);
  const preview = createTimelinePreview(context);
  const groups = createTimelineGroups(context);
  const basImport = createTimelineBasImport(context);
  const svgImport = createTimelineSvgImport(context);
  const subtitleImport = createTimelineSubtitleImport(context);
  const xmlImport = createTimelineXmlImport(context);
  const keyframes = createTimelineKeyframes(context);
  const { clearClipboard } = clipboard;
  const { discardPreview } = preview;

  const recalculateDuration = () => {
    updateGroupDurations(rootTracks.value);
    if (activeGroups.value.length !== activeGroupPath.value.length) {
      switchGroupView(activeGroups.value.map((group) => group.id));
    }
    if (selectedClipIds.value.length) {
      setSelectedClips(selectedClipIds.value, selectedClipId.value);
    } else if (selectedTrackId.value && !findTrackLocation(tracks.value, selectedTrackId.value)) {
      selectedTrackId.value = null;
    }
    currentTime.value = Math.max(0, Math.min(currentTime.value, duration.value));
    if (workAreaInMs.value !== null || workAreaOutMs.value !== null) {
      const normalized = normalizeWorkArea(
        { inMs: workAreaInMs.value, outMs: workAreaOutMs.value },
        { durationMs: duration.value, fps: fps.value }
      );
      workAreaInMs.value = normalized.inMs;
      workAreaOutMs.value = normalized.outMs;
    }
  };

  const effectScopeLocked = computed(() => {
    let scope = rootTracks.value;
    for (const group of activeGroups.value) {
      if (scope.find((track) => track.id === group.trackId)?.locked) return true;
      scope = group.tracks;
    }
    return false;
  });

  type EffectTarget = { track: TimelineTrack; clip: TimelineResourceClip; resource: AnyDanmu };

  const applyFollowPath = (clipId: string, options: FollowPathOptions) => {
    if (selectedClipIds.value.length !== 1 || selectedClipId.value !== clipId) return false;
    const target = getEffectTarget(clipId);
    if (!target) return false;
    const { clip, resource } = target;
    const parent = clip.parentClipId ? parentReferenceSizes.value[clip.parentClipId] : null;
    if (clip.parentClipId && !parent) return false;
    const plan = planFollowPath(clip, resource, parent ?? projectCanvas.value, options);
    if (typeof plan === "string") return false;
    Object.assign(clip, mergeFollowPath(clip, resource, plan));
    selectedKeyframeId.value = BASE_KEYFRAME_ID;
    selectedKeyframeKeys.value = [];
    selectedKeyframeChannel.value = "position";
    pathNodeEditClipId.value = null;
    followPreview.value = null;
    return true;
  };

  function getEffectTarget(clipId: string | null): EffectTarget | null {
    const location = clipId ? findClipLocation(clipId) : null;
    if (
      !location ||
      location.clip.kind !== "resource" ||
      isTrackLocked(location.track.id) ||
      location.track.type === "audio" ||
      effectScopeLocked.value
    )
      return null;
    const clip = location.clip;
    const resource = useDanmuStore().danmus.find((item) => item.id === clip.resourceId);
    return resource ? { track: location.track, clip, resource } : null;
  }

  function getEffectTargets(clipIds: readonly string[]): EffectTarget[] {
    const targets: EffectTarget[] = [];
    for (const clipId of new Set(clipIds)) {
      const target = getEffectTarget(clipId);
      if (target) targets.push(target);
    }
    return targets;
  }

  const formatEffectConflictError = (conflict: string) =>
    conflict === "content" || conflict === "text"
      ? i18n.global.t("effects.typewriterConflict", { key: conflict })
      : i18n.global.t("effects.timingConflict", { key: conflict });

  const resolveClipEffectResource = (target: EffectTarget) =>
    ({ ...target.resource, ...target.clip.overrides, id: target.resource.id, type: target.resource.type }) as AnyDanmu;

  function assertNoEffectTimingConflict(target: EffectTarget, effects: TimelineResourceClip["effects"]) {
    const conflict = findEffectTimingConflict({ ...target.clip, effects }, resolveClipEffectResource(target));
    if (conflict) throw new Error(formatEffectConflictError(conflict));
  }

  function attachEffect(clipId: string | null, plugin: EffectPlugin) {
    const target = getEffectTarget(clipId);
    if (!target || !plugin.targets.includes(target.resource.type)) throw new Error(i18n.global.t("effects.chooseClip"));
    const effects = target.clip.effects ?? [];
    if (effects.length >= MAX_CLIP_EFFECTS) throw new Error(i18n.global.t("effects.limit", { n: MAX_CLIP_EFFECTS }));
    const effect = buildInstance(
      plugin,
      target.resource.type,
      defaultEffectParams(plugin),
      { span: [0, target.clip.duration] },
      target.clip.duration
    );
    const nextEffects = [...effects, effect];
    assertNoEffectTimingConflict(target, nextEffects);
    target.clip.effects = nextEffects;
    setSelectedClip(target.clip.id);
    recordActiveClipEffect(target.track.id, target.clip.id, effect.id);
    editingEffectId.value = isDynamicEffect(effect) ? effect.id : null;
    return effect.id;
  }

  function attachEffectToClips(clipIds: readonly string[], plugin: EffectPlugin, params?: EffectParams) {
    const uniqueIds = [...new Set(clipIds)];
    const compatible = getEffectTargets(uniqueIds).filter((target) => plugin.targets.includes(target.resource.type));
    if (!compatible.length) throw new Error(i18n.global.t("effects.chooseClip"));
    const available = compatible.filter((target) => (target.clip.effects?.length ?? 0) < MAX_CLIP_EFFECTS);
    if (!available.length) throw new Error(i18n.global.t("effects.limit", { n: MAX_CLIP_EFFECTS }));
    const resolvedParams = params ? { ...params } : defaultEffectParams(plugin);
    // 按每个片段自身类型与时长生成独立实例，全部校验通过后再同步写入以保持原子性与单步撤销。
    const built = available.map((target) => ({
      target,
      effect: buildInstance(
        plugin,
        target.resource.type,
        resolvedParams,
        { span: [0, target.clip.duration] },
        target.clip.duration
      )
    }));
    let firstConflict: string | null = null;
    const nonConflicting = built.filter(({ target, effect }) => {
      const conflict = findEffectTimingConflict(
        { ...target.clip, effects: [...(target.clip.effects ?? []), effect] },
        resolveClipEffectResource(target)
      );
      if (conflict) {
        firstConflict ??= conflict;
        return false;
      }
      return true;
    });
    if (!nonConflicting.length && firstConflict) {
      throw new Error(formatEffectConflictError(firstConflict));
    }
    for (const { target, effect } of nonConflicting) {
      target.clip.effects = [...(target.clip.effects ?? []), effect];
      recordActiveClipEffect(target.track.id, target.clip.id, effect.id);
    }
    const primaryHit = nonConflicting.find(({ target }) => target.clip.id === primarySelectedClipId.value);
    if (primaryHit) {
      recordActiveClipEffect(primaryHit.target.track.id, primaryHit.target.clip.id, primaryHit.effect.id);
      if (selectedClipIds.value.length === 1) {
        editingEffectId.value = isDynamicEffect(primaryHit.effect) ? primaryHit.effect.id : null;
      }
    }
    return {
      attached: nonConflicting.map(({ target, effect }) => ({ clipId: target.clip.id, effectId: effect.id })),
      skippedCount: uniqueIds.length - nonConflicting.length
    };
  }

  function updateEffect(clipId: string, effectId: string, plugin: EffectPlugin, params: EffectParams) {
    const target = getEffectTarget(clipId);
    const effect = target?.clip.effects?.find((item) => item.id === effectId);
    if (!target || !effect || !matchesEffect(plugin, effect) || !plugin.targets.includes(target.resource.type))
      throw new Error(i18n.global.t("effects.cannotEdit"));
    const updated = buildInstance(plugin, target.resource.type, params, effect, target.clip.duration);
    const nextEffects = target.clip.effects!.map((item) => (item.id === effectId ? updated : item));
    assertNoEffectTimingConflict(target, nextEffects);
    target.clip.effects = nextEffects;
    recordActiveClipEffect(target.track.id, clipId, updated.id);
    if (selectedClipIds.value.length === 1 && selectedClipIds.value[0] === clipId) {
      editingEffectId.value = isDynamicEffect(updated) ? updated.id : null;
    }
  }

  function toggleEffectEnabled(clipId: string, effectId: string): boolean {
    const target = getEffectTarget(clipId);
    const effect = target?.clip.effects?.find((item) => item.id === effectId);
    if (!target || !effect) throw new Error(i18n.global.t("effects.cannotEdit"));
    const enabled = !isEffectEnabled(effect);
    const nextEffects = target.clip.effects!.map((item) => (item.id === effectId ? { ...item, enabled } : item));
    if (enabled) assertNoEffectTimingConflict(target, nextEffects);
    target.clip.effects = nextEffects;
    recordActiveClipEffect(target.track.id, clipId, effectId);
    if (!enabled && editingEffectId.value === effectId) editingEffectId.value = null;
    return enabled;
  }

  function duplicateEffect(clipId: string, effectId: string): string {
    const target = getEffectTarget(clipId);
    const effect = target?.clip.effects?.find((item) => item.id === effectId);
    if (!target || !effect) throw new Error(i18n.global.t("effects.cannotEdit"));
    if ((target.clip.effects?.length ?? 0) >= MAX_CLIP_EFFECTS) {
      throw new Error(i18n.global.t("effects.limit", { n: MAX_CLIP_EFFECTS }));
    }
    const nextId = createTimelineId("fx");
    const span: [number, number] = [...effect.span];
    if (isDynamicEffect(effect)) {
      const length = Math.max(0, effect.span[1] - effect.span[0]);
      const nextStart = Math.min(target.clip.duration, effect.span[1]);
      const nextEnd = Math.min(target.clip.duration, nextStart + length);
      if (nextEnd > nextStart) {
        span[0] = nextStart;
        span[1] = nextEnd;
      }
    }
    const duplicate: EffectInstance = {
      ...effect,
      id: nextId,
      params: { ...effect.params },
      patch: JSON.parse(JSON.stringify(effect.patch)),
      range: [...effect.range] as [number, number],
      span,
      enabled: effect.enabled
    };
    const nextEffects = [...(target.clip.effects ?? []), duplicate];
    assertNoEffectTimingConflict(target, nextEffects);
    target.clip.effects = nextEffects;
    recordActiveClipEffect(target.track.id, clipId, nextId);
    editingEffectId.value = isDynamicEffect(duplicate) ? nextId : null;
    return nextId;
  }

  function removeEffect(clipId: string, effectId: string) {
    const target = getEffectTarget(clipId);
    if (!target?.clip.effects?.some((item) => item.id === effectId)) return;
    const remaining = target.clip.effects.filter((item) => item.id !== effectId);
    if (remaining.length) target.clip.effects = remaining;
    else delete target.clip.effects;
    if (editingEffectId.value === effectId) editingEffectId.value = null;
    if (activeClipEffects.value[clipId] === effectId) {
      const nextClipMap = { ...activeClipEffects.value };
      delete nextClipMap[clipId];
      activeClipEffects.value = nextClipMap;
    }
    const savedTrack = activeTrackEffects.value[target.track.id];
    if (savedTrack?.clipId === clipId && savedTrack.effectId === effectId) {
      const nextTrackMap = { ...activeTrackEffects.value };
      delete nextTrackMap[target.track.id];
      activeTrackEffects.value = nextTrackMap;
    }
  }

  function updateEffectSpan(clipId: string, effectId: string, span: [number, number]) {
    const target = getEffectTarget(clipId);
    const effect = target?.clip.effects?.find((item) => item.id === effectId);
    if (!target || !effect) throw new Error(i18n.global.t("effects.cannotEdit"));
    if (!isDynamicEffect(effect)) throw new Error(i18n.global.t("effects.staticFullClip"));
    const [start, end] = span;
    const { duration: clipDuration } = target.clip;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end > clipDuration ||
      start > end ||
      (start === end && clipDuration > 0)
    )
      throw new Error(i18n.global.t("effects.invalidSpan"));
    const effects = target.clip.effects!.map((item) =>
      item.id === effectId ? { ...item, span: [start, end] as [number, number] } : item
    );
    assertNoEffectTimingConflict(target, effects);
    target.clip.effects = effects;
    recordActiveClipEffect(target.track.id, clipId, effectId);
    if (selectedClipIds.value.length === 1 && selectedClipIds.value[0] === clipId) {
      editingEffectId.value = effectId;
    }
  }

  const editingEffect = computed(() => {
    if (!editingEffectId.value || selectedClipIds.value.length !== 1) return null;
    const location = findClipLocation(selectedClipIds.value[0]!);
    if (location?.clip.kind !== "resource") return null;
    const effect = location.clip.effects?.find((item) => item.id === editingEffectId.value);
    return effect && isDynamicEffect(effect) ? { clip: location.clip, effect } : null;
  });

  function setEditingEffect(clipId: string, effectId: string | null) {
    if (!effectId) {
      editingEffectId.value = null;
      return;
    }
    const target = getEffectTarget(clipId);
    const effect = target?.clip.effects?.find((item) => item.id === effectId);
    if (!target || !effect || !isDynamicEffect(effect)) return;
    if (selectedClipIds.value.join() !== clipId) setSelectedClip(clipId);
    recordActiveClipEffect(target.track.id, clipId, effectId);
    editingEffectId.value = effectId;
  }

  /** 在「片段特效」面板或轨道 FX 菜单中单选切换时间轴展示的特效（支持动态与静态特效及只读锁定轨查看）。 */
  function selectClipEffect(clipId: string, effectId: string) {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind !== "resource") return;
    const effect = location.clip.effects?.find((item) => item.id === effectId);
    if (!effect) return;
    if (selectedClipIds.value.join() !== clipId) setSelectedClip(clipId);
    recordActiveClipEffect(location.track.id, clipId, effectId);
    const canEdit =
      !isTrackLocked(location.track.id) &&
      location.track.type !== "audio" &&
      !effectScopeLocked.value &&
      isEffectEnabled(effect) &&
      isDynamicEffect(effect);
    editingEffectId.value = canEdit ? effectId : null;
  }

  function getActiveTrackEffect(track: TimelineTrack): ActiveTrackEffectSelection | null {
    return resolveActiveTrackEffect(track, {
      savedTrackEffect: activeTrackEffects.value[track.id],
      savedClipEffectById: activeClipEffects.value,
      selectedClipId: selectedClipId.value
    });
  }

  function isActiveTrackEffect(track: TimelineTrack, clip: TimelineClip, effect: EffectInstance): boolean {
    const active = getActiveTrackEffect(track);
    return active?.clipId === clip.id && active.effectId === effect.id;
  }

  function isClipEffectActive(clipId: string, effectId: string): boolean {
    const location = findClipLocation(clipId);
    if (!location) return false;
    const active = getActiveTrackEffect(location.track);
    return active?.clipId === clipId && active.effectId === effectId;
  }

  function getVisibleClipEffects(track: TimelineTrack, clip: TimelineClip): EffectInstance[] {
    return resolveVisibleClipEffects(track, clip, {
      savedTrackEffect: activeTrackEffects.value[track.id],
      savedClipEffectById: activeClipEffects.value,
      selectedClipId: selectedClipId.value
    });
  }

  function moveEffect(clipId: string, effectId: string, offset: -1 | 1) {
    const target = getEffectTarget(clipId);
    if (!target?.clip.effects) return;
    const effects = [...target.clip.effects];
    const index = effects.findIndex((item) => item.id === effectId);
    const next = index + offset;
    if (index < 0 || next < 0 || next >= effects.length) return;
    [effects[index], effects[next]] = [effects[next]!, effects[index]!];
    target.clip.effects = effects;
    recordActiveClipEffect(target.track.id, clipId, effectId);
  }

  // 添加新轨道
  const addTrack = (name?: string, type?: TimelineTrackType) => {
    if (activeGroupPath.value.length && type === "audio") return null;
    const id = createTimelineId("track");
    tracks.value.push({
      id,
      name: name || i18n.global.t("timeline.defaultTrackName", { n: tracks.value.length + 1 }),
      type,
      clips: [],
      visible: true,
      muted: false,
      locked: false,
      expanded: false
    });
    return id;
  };

  // 移除轨道
  const removeTrack = (trackId: string) => {
    if (findTrackLocation(tracks.value, trackId)?.parentTrack) return removeSubTrack(trackId);
    if (tracks.value.find((track) => track.id === trackId)?.locked) return;
    const index = tracks.value.findIndex((t) => t.id === trackId);
    if (index !== -1) {
      const [removedTrack] = tracks.value.splice(index, 1);
      if (removedTrack) {
        cleanupRemovedClipReferences(collectResourceClipIdsFromTrack(removedTrack));
      }
      if (selectedTrackId.value === trackId) selectedTrackId.value = null;
      recalculateDuration();
    }
  };

  // 添加片段
  const addClip = (resource: AnyDanmu | AudioResource, trackId: string, time: number) => {
    const track = tracks.value.find((t) => t.id === trackId);
    if (!track || track.locked) {
      console.warn(`[TimelineStore] Track not found: ${trackId}`);
      return;
    }

    const resourceType = getResourceTrackType(resource);
    if (activeGroupPath.value.length && resourceType === "audio") return;
    if (!isTrackEmpty(track) && track.type && track.type !== resourceType) {
      console.warn(`[TimelineStore] Cannot add ${resourceType} clip to ${track.type} track: ${trackId}`);
      return;
    }
    if (!track.type || isTrackEmpty(track)) {
      applyTrackType(track, resourceType);
    }

    let clipDuration = 5000;
    if ("durationMs" in resource && resource.durationMs) {
      clipDuration = resource.durationMs;
    } else if ("duration" in resource && resource.duration) {
      clipDuration = resource.duration;
    }

    const newClip: TimelineClip = {
      kind: "resource",
      id: createTimelineId("clip"),
      resourceId: resource.id,
      name: getItemName(resource),
      startTime: time,
      duration: clipDuration,
      trackId: trackId,
      keyframes: [],
      params: resourceType === "audio" ? { volume: 0, muted: false } : undefined
    };

    track.clips.push(newClip);
    track.clips.sort((a, b) => a.startTime - b.startTime);
    recalculateDuration();

    console.log("[TimelineStore] Added clip:", newClip);
    setSelectedClip(newClip.id);
    selectedKeyframeId.value = BASE_KEYFRAME_ID;
    return newClip;
  };

  const canDrawPath = computed(() =>
    !isPlaying.value && !pathNodeEditClipId.value && !effectScopeLocked.value && !activeScopeDisabled.value
  );

  /** 只在收笔时同步创建素材、可见轨道和选区，让历史记录收为一步。 */
  const addPenPath = (anchors: readonly PenAnchor[], closed: boolean, reference = projectCanvas.value) => {
    if (!canDrawPath.value) return null;
    const path = buildPenPath(anchors, closed, reference);
    if (!path) return null;

    const danmu = useDanmuStore();
    const resource = danmu.add("path", path, { select: false });
    const start = currentTime.value;
    const end = start + resource.durationMs!;
    const solo = hasSoloDanmu.value;
    const available = (track: TimelineTrack) =>
      !track.kind && track.type !== "audio" && !track.locked && track.visible && (!solo || track.solo) &&
      track.clips.every(clip => clip.startTime >= end || clip.startTime + clip.duration <= start);
    const target = tracks.value.find(track => track.id === selectedTrackId.value && available(track)) ??
      tracks.value.find(available);
    const trackId = target?.id ?? addTrack(undefined, "danmu");
    const clip = trackId && addClip(resource, trackId, start);
    if (!clip) {
      if (!target && trackId) removeTrack(trackId);
      danmu.remove(resource.id);
      return null;
    }
    // addClip 为首次落片的空轨初始化类型，会清除 solo；新轨也应进入已有独奏集合。
    if (solo) tracks.value.find(track => track.id === trackId)!.solo = true;
    return clip;
  };

  const insertFreehandPath = (path: Omit<PathDanmu, "id">) => {
    if (!canDrawPath.value || !path.d) return null;
    const selected = tracks.value.find(track => track.id === selectedTrackId.value);
    const canReuse = selected && !selected.kind && selected.type !== "audio" && !isTrackLocked(selected.id) &&
      isDanmuTrackEffectivelyVisible(tracks.value, selected);
    const solo = hasSoloDanmuTrack(tracks.value);
    const trackId = canReuse ? selected.id : addTrack(path.name, "danmu");
    if (!trackId) return null;
    const danmus = useDanmuStore();
    const resource = danmus.add("path", path, { select: false });
    const clip = addClip(resource, trackId, currentTime.value);
    if (!clip) {
      danmus.remove(resource.id);
      if (!canReuse) removeTrack(trackId);
      return null;
    }
    // A new track must participate in an existing solo set to keep the stroke visible.
    if (solo) tracks.value.find(track => track.id === trackId)!.solo = true;
    return clip;
  };

  const cleanupCameraTargets = (removedClipIds: Iterable<string>) => {
    const removed = new Set(removedClipIds);
    if (!removed.size) return;
    visitTimelineClips(rootTracks.value, (clip) => {
      if (clip.kind !== "camera") return;
      if (clip.targetClipIds?.some(id => removed.has(id))) {
        clip.targetClipIds = clip.targetClipIds.filter((id) => !removed.has(id));
      }
      if (clip.inheritedTargets?.clipIds.some(id => removed.has(id))) {
        clip.inheritedTargets.clipIds = clip.inheritedTargets.clipIds.filter((id) => !removed.has(id));
      }
    });
  };

  const cleanupOrphanedParents = (removedClipIds: Iterable<string>) => {
    const removed = new Set(removedClipIds);
    if (!removed.size) return;
    visitTimelineClips(rootTracks.value, (clip) => {
      if (clip.kind === "resource" && clip.parentClipId && removed.has(clip.parentClipId)) {
        delete clip.parentClipId;
      }
    });
  };

  const cleanupRemovedClipReferences = (removedClipIds: Iterable<string>) => {
    const removed = Array.from(removedClipIds);
    if (!removed.length) return;
    cleanupCameraTargets(removed);
    cleanupOrphanedParents(removed);
  };

  /** 在普通轨道下找到可放下 [start, end) 的摄像机子轨道，没有则新建。 */
  const ensureCameraSubTrack = (
    parent: TimelineTrack,
    startTime: number,
    endTime: number,
    visibleOnly = false
  ): TimelineTrack | null => {
    if (parent.kind || parent.locked || parent.type === "audio") return null;
    const free = parent.subTracks?.find(
      (sub) =>
        sub.kind === "camera" &&
        !sub.locked &&
        (!visibleOnly || sub.visible) &&
        sub.clips.every((clip) => clip.startTime >= endTime || clip.startTime + clip.duration <= startTime)
    );
    if (free) {
      parent.expanded = true;
      parent.subTracksCollapsed = false;
      return free;
    }
    if (!parent.type) applyTrackType(parent, "danmu");
    const count = (parent.subTracks?.length ?? 0) + 1;
    const subTrack: TimelineSubTrack = {
      id: createTimelineId("track"),
      kind: "camera",
      name: i18n.global.t("camera.defaultTrackName", { n: count }),
      type: "danmu",
      clips: [],
      visible: true,
      locked: false,
      expanded: false
    };
    parent.subTracks = [...(parent.subTracks ?? []), subTrack];
    parent.expanded = true;
    parent.subTracksCollapsed = false;
    return parent.subTracks[parent.subTracks.length - 1]!;
  };

  const removeEmptySubTracks = (parent: TimelineTrack | undefined) => {
    if (!parent?.subTracks) return;
    parent.subTracks = parent.subTracks.filter((sub) => sub.clips.length > 0);
    if (!parent.subTracks.length) {
      delete parent.subTracks;
      delete parent.subTracksCollapsed;
      clearTrackTypeIfEmpty(parent);
    }
  };

  /** 摄像机片段投放到普通轨道时改投其摄像机子轨道。 */
  const resolveClipTargetTrack = (clip: TimelineClip, trackId: string, startTime: number): TimelineTrack | null => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location) return null;
    if (canTrackHoldClip(location.track, clip)) return location.track;
    if (clip.kind === "camera" && !location.parentTrack) {
      return ensureCameraSubTrack(location.track, startTime, startTime + clip.duration);
    }
    return null;
  };

  const addCameraClip = (options: {
    name?: string;
    startTime?: number;
    duration?: number;
    /** 普通轨道或摄像机子轨道；省略时使用选中轨道，没有则用第一条弹幕轨道。 */
    trackId?: string;
    /** 为 true 时仅选择或新建可见的父轨道与摄像机子轨道（供 3D 场景视图新建入口使用）。 */
    visibleOnly?: boolean;
    scope?: CameraScopeMode;
    targetClipIds?: string[];
    cameraModel?: CameraModel;
    camera?: CameraTransformProperties;
  } = {}): TimelineCameraClip | null => {
    const startTime = Math.max(0, roundTimelineMs(options.startTime ?? currentTime.value));
    const fallbackDuration =
      duration.value > startTime ? Math.max(2000, roundTimelineMs(duration.value - startTime)) : 5000;
    const clipDuration = Math.max(100, roundTimelineMs(options.duration ?? fallbackDuration));

    const visibleOnly = options.visibleOnly === true;
    // 未指定轨道时跳过音频和锁定的轨道，依次尝试选中片段、选中轨道和第一条可用轨道。
    const canHostCamera = (trackId: string | null | undefined) => {
      const location = trackId ? findTrackLocation(tracks.value, trackId) : null;
      const parent = location?.parentTrack ?? location?.track;
      return Boolean(parent && !parent.locked && parent.type !== "audio" && (!visibleOnly || parent.visible));
    };
    const hostId =
      options.trackId ??
      [
        selectedClipId.value ? findClipLocation(selectedClipId.value)?.track.id : undefined,
        selectedTrackId.value,
        ...tracks.value.map((track) => track.id)
      ].find(canHostCamera) ??
      addTrack();
    if (!hostId) return null;
    const location = findTrackLocation(tracks.value, hostId);
    if (!location) return null;
    const parent = location.parentTrack ?? location.track;
    if (parent.locked || parent.type === "audio" || (visibleOnly && !parent.visible)) return null;
    const targetTrack =
      location.track.kind === "camera" &&
      !location.track.locked &&
      (!visibleOnly || location.track.visible) &&
      location.track.clips.every(
        (clip) => clip.startTime >= startTime + clipDuration || clip.startTime + clip.duration <= startTime
      )
        ? location.track
        : ensureCameraSubTrack(parent, startTime, startTime + clipDuration, visibleOnly);
    if (!targetTrack) return null;
    if (!parent.type) applyTrackType(parent, "danmu");

    const count = getTrackLanes(tracks.value).flatMap((t) => t.clips).filter((c) => c.kind === "camera").length + 1;
    const newClip: TimelineCameraClip = {
      kind: "camera",
      id: createTimelineId("clip"),
      name: options.name || i18n.global.t("camera.defaultClipName", { n: count }),
      startTime,
      duration: clipDuration,
      trackId: targetTrack.id,
      cameraModel: options.cameraModel ?? "one-node",
      scope: options.scope ?? "track",
      ...(options.targetClipIds?.length ? { targetClipIds: [...new Set(options.targetClipIds)] } : {}),
      camera: {
        ...DEFAULT_CAMERA_TRANSFORM,
        ...pickCameraTransformProperties(options.camera)
      },
      keyframes: []
    };

    targetTrack.clips.push(newClip);
    targetTrack.clips.sort((a, b) => a.startTime - b.startTime);
    recalculateDuration();
    setSelectedClip(newClip.id);
    selectedKeyframeId.value = BASE_KEYFRAME_ID;
    return newClip;
  };

  const removeSubTrack = (subTrackId: string) => {
    const location = findTrackLocation(tracks.value, subTrackId);
    if (!location?.parentTrack || location.track.locked || location.parentTrack.locked) return;
    const removedIds = location.track.clips.map((clip) => clip.id);
    location.track.clips = [];
    removeEmptySubTracks(location.parentTrack);
    setSelectedClips(selectedClipIds.value.filter((id) => !removedIds.includes(id)));
    recalculateDuration();
  };

  const toggleSubTracksCollapsed = (trackId: string) => {
    const track = tracks.value.find((item) => item.id === trackId);
    if (!track?.subTracks?.length) return;
    if (!track.expanded) {
      track.expanded = true;
      track.subTracksCollapsed = false;
      return;
    }
    track.subTracksCollapsed = !track.subTracksCollapsed;
  };

  const canAddCameraToTrack = (trackId: string | null | undefined): boolean => {
    const track = trackId ? findTrackLocation(tracks.value, trackId) : null;
    return Boolean(track && !track.parentTrack && !track.track.locked && track.track.type !== "audio");
  };

  const canAddCameraForClip = (clipId: string | null): boolean => {
    if (!clipId) return false;
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind !== "resource" || location.track.locked || location.track.type === "audio") {
      return false;
    }
    if (location.clip.parentClipId) return false;
    return useDanmuStore().danmus.some((item) => item.id === location.clip.resourceId);
  };

  const addCameraForClip = (clipId: string | null): TimelineCameraClip | null => {
    if (!canAddCameraForClip(clipId)) return null;
    const location = findClipLocation(clipId!)!;
    if (location.clip.kind !== "resource") return null;
    const targetClip = location.clip;
    targetClip.threeD = true;
    const label = targetClip.name || getItemName(useDanmuStore().danmus.find((item) => item.id === targetClip.resourceId)!);
    return addCameraClip({
      name: i18n.global.t("camera.clipCameraName", { name: label }),
      startTime: targetClip.startTime,
      duration: targetClip.duration,
      trackId: location.track.id,
      scope: "targets",
      targetClipIds: [targetClip.id]
    });
  };

  // 移除片段
  const removeClip = (clipId: string) => {
    const location = findClipLocation(clipId);
    if (location?.track.locked || location?.parentTrack?.locked) return;
    for (const track of getTrackLanes(tracks.value)) {
      const index = track.clips.findIndex((c) => c.id === clipId);
      if (index !== -1) {
        const [removed] = track.clips.splice(index, 1);
        const removedIds = removed ? collectResourceClipIdsFromClip(removed) : [];
        cleanupRemovedClipReferences(removedIds);
        clearTrackTypeIfEmpty(track);
        removeEmptySubTracks(location?.parentTrack);
        recalculateDuration();
        return;
      }
    }
  };

  type TextSplitOptions = {
    mode?: TextSplitMode;
    staggerMs?: number;
    inheritAnimation?: boolean;
    replaceSource?: boolean;
  };

  /** 将单个文本片段拆成按字或按行的独立文本资源，并原子放入同一分组。 */
  const splitTextClipToGroup = (clipId: string | null, options: TextSplitOptions = {}) => {
    if (!clipId) return null;
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind !== "resource" || isTrackLocked(location.track.id)) return null;
    const sourceClip = location.clip;
    if (sourceClip.parentClipId) return null;
    const sourceResource = useDanmuStore().danmus.find((item) => item.id === sourceClip.resourceId);
    if (!sourceResource || sourceResource.type !== "text") return null;
    const sourceOverrideContent = sourceClip.overrides && "content" in sourceClip.overrides
      ? sourceClip.overrides.content
      : undefined;
    const sourceContent = String(sourceOverrideContent ?? sourceResource.content ?? "");
    const mode = options.mode ?? "character";
    const staggerMs = Math.max(0, roundTimelineMs(options.staggerMs ?? 0));
    const inheritAnimation = options.inheritAnimation !== false;
    const replaceSource = options.replaceSource !== false;
    const canvas = canvasReferenceSize.value ?? DEFAULT_COORDINATE_REFERENCE;
    const originX = sourceClip.overrides?.x ?? sourceResource.x ?? "50%";
    const originY = sourceClip.overrides?.y ?? sourceResource.y ?? "50%";
    const toPercent = (value: unknown, size: number) => {
      if (typeof value === "string" && value.trim().endsWith("%")) {
        const parsed = Number(value.trim().slice(0, -1));
        return Number.isFinite(parsed) ? parsed : 50;
      }
      const parsed = Number(value);
      return Number.isFinite(parsed) ? (parsed / size) * 100 : 50;
    };
    const resolved = { ...sourceResource, ...sourceClip.overrides, id: sourceResource.id, type: "text" as const };
    const measure = createTextMeasure(resolved, { referenceWidth: canvas.width });
    const layout = planTextSplitLayout({
      text: sourceContent,
      mode,
      originXPercent: toPercent(originX, canvas.width),
      originYPercent: toPercent(originY, canvas.height),
      anchorX: Number(resolved.anchorX ?? 0.5),
      anchorY: Number(resolved.anchorY ?? 0.5),
      rotateZ: Number(resolved.rotateZ ?? 0),
      canvas,
      fontSizePx: measure.fontSizePx,
      lineHeightPx: measure.lineHeightPx,
      measureText: measure.measureText
    });
    if (layout.length < 2) return null;

    const assetsStore = useAssetsStore();
    const sourceAsset = assetsStore.assets.find((asset) => asset.id === sourceResource.id && asset.type !== "audio-file");
    const createdResourceIds: string[] = [];
    const childTracks: TimelineTrack[] = [];
    const createdClips: TimelineResourceClip[] = [];
    const sourceIndex = location.track.clips.findIndex((clip) => clip.id === sourceClip.id);
    const sourceTrackIndex = tracks.value.indexOf(location.track);
    if (sourceIndex < 0 || sourceTrackIndex < 0) return null;

    const cloneAnimation = <T extends { id: string }>(items: T[] | undefined, prefix: string): T[] | undefined =>
      items?.map((item) => ({ ...JSON.parse(JSON.stringify(item)), id: createTimelineId(prefix) }));

    let insertedGroupTrackId: string | null = null;
    let replacedSource = false;
    let groupId: string | null = null;
    try {
      layout.forEach((unit, index) => {
        const resource = createDanmuByKey("text", {
          ...resolved,
          id: undefined,
          name: `${sourceResource.name ?? i18n.global.t("danmu.defaultText")} · ${index + 1}`,
          content: unit.text,
          x: `${unit.xPercent}%`,
          y: `${unit.yPercent}%`
        } as Partial<AnyDanmu>);
        if (resource.type !== "text") throw new Error("Text split resource creation failed");
        const resourceId = resource.id;
        createdResourceIds.push(resourceId);
        assetsStore.upsertAsset({
          id: resourceId,
          type: "text",
          binId: sourceAsset?.binId ?? null,
          danmu: resource
        });
        const trackId = createTimelineId("track");
        const clipStart = roundTimelineMs(index * staggerMs);
        const child: TimelineResourceClip = {
          kind: "resource",
          id: createTimelineId("clip"),
          resourceId,
          name: resource.name,
          startTime: clipStart,
          duration: sourceClip.duration,
          trackId,
          ...(inheritAnimation && sourceClip.baseKeyframeTimeMs !== undefined
            ? { baseKeyframeTimeMs: sourceClip.baseKeyframeTimeMs }
            : {}),
          ...(inheritAnimation && sourceClip.threeD ? { threeD: true } : {}),
          ...(inheritAnimation && sourceClip.billboard ? { billboard: true } : {}),
          ...(inheritAnimation && sourceClip.z !== undefined ? { z: sourceClip.z } : {}),
          ...(inheritAnimation && sourceClip.effects?.length ? { effects: cloneAnimation(sourceClip.effects, "fx") } : {}),
          ...(inheritAnimation && sourceClip.keyframes?.length ? { keyframes: cloneAnimation(sourceClip.keyframes, "kf") } : {})
        };
        createdClips.push(child);
        childTracks.push({
          id: trackId,
          name: i18n.global.t("timeline.defaultTrackName", { n: index + 1 }),
          type: "danmu",
          clips: [child],
          visible: location.track.visible,
          muted: false,
          locked: false,
          expanded: false
        });
      });

      const groupTrackId = replaceSource ? location.track.id : createTimelineId("track");
      const group: TimelineGroupClip = {
        kind: "group",
        id: createTimelineId("clip"),
        name: `${sourceClip.name ?? sourceResource.name ?? "Text"} · ${i18n.global.t("groups.splitSuffix")}`,
        startTime: sourceClip.startTime,
        duration: Math.max(...createdClips.map((clip) => clip.startTime + clip.duration)),
        trackId: groupTrackId,
        tracks: childTracks
      };
      groupId = group.id;
      if (replaceSource) {
        location.track.clips.splice(sourceIndex, 1, group);
        replacedSource = true;
      } else {
        insertedGroupTrackId = groupTrackId;
        tracks.value.splice(sourceTrackIndex + 1, 0, {
          id: groupTrackId,
          name: group.name ?? i18n.global.t("groups.defaultName", { n: 1 }),
          type: "danmu",
          clips: [group],
          visible: location.track.visible,
          muted: false,
          locked: false,
          expanded: false
        });
      }
      recalculateDuration();
      setSelectedClip(group.id);
      useDanmuStore().select(createdResourceIds[0] ?? null);
      return { groupId: group.id, clipIds: createdClips.map((clip) => clip.id), resourceIds: createdResourceIds };
    } catch (error) {
      for (const resourceId of createdResourceIds) {
        const assetIndex = assetsStore.assets.findIndex((asset) => asset.id === resourceId);
        if (assetIndex >= 0) assetsStore.assets.splice(assetIndex, 1);
      }
      if (replacedSource && groupId) {
        const currentIndex = location.track.clips.findIndex((clip) => clip.id === groupId);
        if (currentIndex >= 0) location.track.clips.splice(currentIndex, 1, sourceClip);
      } else if (insertedGroupTrackId) {
        const insertedIndex = tracks.value.findIndex((track) => track.id === insertedGroupTrackId);
        if (insertedIndex >= 0) tracks.value.splice(insertedIndex, 1);
      }
      recalculateDuration();
      throw error;
    }
  };

  const getToggleDisabledTargets = (clipIds: readonly string[]) => {
    const targets: NonNullable<ReturnType<typeof findClipLocation>>[] = [];
    for (const id of new Set(clipIds)) {
      const location = findClipLocation(id);
      if (location && !isTrackLocked(location.track.id) && !effectScopeLocked.value) targets.push(location);
    }
    return targets;
  };

  const canToggleClipsDisabled = (clipIds: readonly string[] = selectedClipIds.value): boolean =>
    getToggleDisabledTargets(clipIds).length > 0;

  const setTrackLabelColor = (id: string, color: TimelineLabelColor | undefined) => {
    if (effectScopeLocked.value || isTrackLocked(id) || (color !== undefined && !isTimelineLabelColor(color))) return false;
    const track = findTrackLocation(tracks.value, id)?.track;
    if (!track || track.labelColor === color) return false;
    if (color === undefined) delete track.labelColor;
    else track.labelColor = color;
    return true;
  };

  const setClipsLabelColor = (ids: readonly string[], color: TimelineLabelColor | undefined) => {
    if (effectScopeLocked.value || (color !== undefined && !isTimelineLabelColor(color))) return 0;
    const targets = new Set(ids);
    let count = 0;
    for (const track of trackLanes.value) {
      if (isTrackLocked(track.id)) continue;
      for (const clip of track.clips) {
        if (!targets.has(clip.id) || clip.labelColor === color) continue;
        if (color === undefined) delete clip.labelColor;
        else clip.labelColor = color;
        count++;
      }
    }
    return count;
  };

  const selectClipsByLabelColor = (color: TimelineLabelColor | undefined) => {
    if (!isTimelineLabelColor(color)) return;
    const ids: string[] = [];
    for (const track of visibleLabelLanes(tracks.value)) {
      for (const clip of track.clips) if (effectiveLabel(track, clip) === color) ids.push(clip.id);
    }
    setSelectedClips(ids);
  };

  /** 批量切换片段的非破坏性启用态，锁定轨道与祖先锁定片段保持不变。 */
  const setClipsDisabled = (clipIds: readonly string[], disabled: boolean): number => {
    const targets = getToggleDisabledTargets(clipIds);
    for (const location of targets) applyClipUpdates(location.clip, { disabled });
    return targets.length;
  };

  const toggleClipsDisabled = (clipIds: readonly string[] = selectedClipIds.value): number => {
    const targets = getToggleDisabledTargets(clipIds);
    if (!targets.length) return 0;
    const nextDisabled = targets.some(({ clip }) => !clip.disabled);
    for (const location of targets) applyClipUpdates(location.clip, { disabled: nextDisabled });
    return targets.length;
  };

  // 根据 resourceId 移除片段
  const removeClipsByResourceId = (resourceId: string) => {
    const removedIds: string[] = [];
    const removeFromTracks = (scope: TimelineTrack[]) => {
      for (const track of scope) {
        for (let index = track.clips.length - 1; index >= 0; index--) {
          const clip = track.clips[index];
          if (!clip) continue;
          if (clip.kind === "group") {
            removeFromTracks(clip.tracks);
          } else if (clip.kind === "resource" && clip.resourceId === resourceId) {
            removedIds.push(clip.id);
            track.clips.splice(index, 1);
          }
        }
        clearTrackTypeIfEmpty(track);
      }
    };
    removeFromTracks(rootTracks.value);
    cleanupRemovedClipReferences(removedIds);
    recalculateDuration();
  };

  // 更新片段
  const updateClip = (clipId: string, updates: Partial<TimelineClip>) => {
    for (const track of getTrackLanes(tracks.value)) {
      if (isTrackLocked(track.id)) continue;
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) {
        if (clip.kind === "resource" && updates.parentClipId !== undefined) {
          const byId = new Map<string, TimelineClip>();
          visitTimelineClips(rootTracks.value, (item) => byId.set(item.id, item));
          let parent: TimelineClip | undefined = byId.get(updates.parentClipId);
          const seen = new Set([clip.id]);
          if (!parent || parent.kind !== "resource") throw new Error("Invalid parent clip");
          const parentResource = useDanmuStore().danmus.find((item) => item.id === parent!.resourceId);
          if (!parentResource || parentResource.type !== "text") {
            throw new Error("Parent clip must be text");
          }
          while (parent) {
            if (seen.has(parent.id)) throw new Error("Cyclic parent clip relationship");
            seen.add(parent.id);
            parent = parent.kind === "resource" && parent.parentClipId ? byId.get(parent.parentClipId) : undefined;
          }
        }
        applyClipUpdates(clip, updates);

        if (updates.startTime !== undefined || updates.duration !== undefined) {
          track.clips.sort((a, b) => a.startTime - b.startTime);
          recalculateDuration();
        }
        return;
      }
    }
  };

  const searchTimelineMatches = (
    query: string,
    options: Omit<TimelineSearchOptions, "currentGroupPath"> & { scope?: TimelineSearchScope } = {}
  ): TimelineSearchMatch[] =>
    findTimelineMatches(rootTracks.value, useDanmuStore().danmus, query, {
      ...options,
      currentGroupPath: activeGroupPath.value
    });

  const findRootClip = (clipId: string): TimelineClip | null => {
    let found: TimelineClip | null = null;
    visitTimelineClips(rootTracks.value, (clip) => {
      if (!found && clip.id === clipId) found = clip;
    });
    return found;
  };

  const applyTimelineTextMatch = (
    match: TimelineSearchMatch,
    query: string,
    replacement: string,
    options: TimelineSearchOptions
  ): { changed: boolean; replacementCount: number } => {
    if (!isTimelineTextMatch(match) || match.locked) {
      return { changed: false, replacementCount: 0 };
    }
    const clip = findRootClip(match.clipId);
    if (!clip || clip.kind !== "resource") return { changed: false, replacementCount: 0 };

    const field = match.field === "keyframeContent" || match.field === "keyframeText"
      ? match.field === "keyframeContent" ? "content" : "text"
      : match.field;
    if (match.keyframeId) {
      const keyframe = clip.keyframes?.find((item) => item.id === match.keyframeId);
      const value = keyframe?.properties[field];
      if (!keyframe || typeof value !== "string") return { changed: false, replacementCount: 0 };
      const result = replaceTimelineTextValue(value, query, replacement, options);
      if (!result.changed) return { changed: false, replacementCount: 0 };
      keyframe.properties = { ...keyframe.properties, [field]: result.nextValue };
      return { changed: true, replacementCount: result.replacementCount };
    }

    if (field !== "content" && field !== "text") return { changed: false, replacementCount: 0 };
    const resource = useDanmuStore().danmus.find((item) => item.id === clip.resourceId);
    if (!resource) return { changed: false, replacementCount: 0 };
    const resourceValue = field === "content"
      ? resource.type === "text" ? resource.content : undefined
      : resource.type === "button" ? resource.text : undefined;
    const overrideValue = (clip.overrides as Record<string, unknown> | undefined)?.[field];
    const currentValue = overrideValue ?? resourceValue;
    if (typeof currentValue !== "string") return { changed: false, replacementCount: 0 };
    const result = computeTimelineTextReplace(
      { ...match, value: currentValue },
      query,
      replacement,
      options
    );
    if (!result.changed) return { changed: false, replacementCount: 0 };
    clip.overrides = { ...clip.overrides, [field]: result.nextValue } as Partial<AnyDanmu>;
    return { changed: true, replacementCount: result.replacementCount };
  };

  const replaceTimelineMatch = (
    match: TimelineSearchMatch,
    query: string,
    replacement: string,
    options: TimelineSearchOptions = {}
  ) => {
    const result = applyTimelineTextMatch(match, query, replacement, options);
    return {
      replacedClips: result.changed ? 1 : 0,
      replacedOccurrences: result.replacementCount,
      skippedLockedCount: match.locked && match.replaceable ? match.occurrenceCount : 0
    };
  };

  const replaceAllTimelineMatches = (
    query: string,
    replacement: string,
    options: Omit<TimelineSearchOptions, "currentGroupPath"> & { scope?: TimelineSearchScope } = {}
  ) => {
    const matches = searchTimelineMatches(query, options);
    let replacedClips = 0;
    let replacedOccurrences = 0;
    let skippedLockedCount = 0;
    const changedClipIds = new Set<string>();
    for (const match of matches) {
      if (match.locked && match.replaceable) {
        skippedLockedCount += match.occurrenceCount;
        continue;
      }
      const result = applyTimelineTextMatch(match, query, replacement, {
        ...options,
        currentGroupPath: activeGroupPath.value
      });
      if (result.changed) {
        changedClipIds.add(match.clipId);
        replacedOccurrences += result.replacementCount;
      }
    }
    replacedClips = changedClipIds.size;
    return { replacedClips, replacedOccurrences, skippedLockedCount };
  };

  /**
   * 同步批量更新多个未锁定弹幕片段的 `overrides` 与/或 `duration`（跳过锁定轨道、子轨锁定、音频、分组与摄像机片段）。
   * 仅修改片段自身覆盖与时长，不修改共享资源母版，且保持当前多选状态以便单步撤销。
   */
  const batchUpdateResourceClips = (
    clipIds: readonly string[],
    patch: { overrides?: Record<string, unknown>; duration?: number }
  ): number => {
    const hasOverrides = Boolean(patch.overrides && Object.keys(patch.overrides).length > 0);
    const hasDuration = patch.duration !== undefined && Number.isFinite(patch.duration);
    if ((!hasOverrides && !hasDuration) || clipIds.length === 0) return 0;

    const { editable } = resolveBatchEditableTargets(tracks.value, useDanmuStore().danmus, clipIds, {
      scopeLocked: effectScopeLocked.value
    });
    if (editable.length === 0) return 0;

    let updatedCount = 0;
    for (const { clip, resource } of editable) {
      const updates: Partial<TimelineResourceClip> = {};
      if (hasOverrides) {
        const compatible = filterCompatibleBatchOverrides(resource.type, patch.overrides!);
        const compatibleEntries = Object.entries(compatible);
        if (compatibleEntries.length > 0) {
          const nextOverrides = { ...clip.overrides } as Record<string, unknown>;
          for (const [key, value] of compatibleEntries) {
            if (value === undefined) delete nextOverrides[key];
            else nextOverrides[key] = value;
          }
          updates.overrides =
            Object.keys(nextOverrides).length > 0 ? (nextOverrides as Partial<AnyDanmu>) : undefined;
        }
      }
      if (hasDuration) {
        updates.duration = Math.max(0, patch.duration!);
      }
      if (Object.keys(updates).length > 0) {
        applyClipUpdates(clip, updates);
        updatedCount += 1;
      }
    }

    if (hasDuration && updatedCount > 0) {
      recalculateDuration();
    }
    return updatedCount;
  };

  /**
   * 将参考片段的样式与几何属性同步到同一共享资源的其余未锁定实例 `overrides`（保留各自文本内容与锁定实例）。
   */
  const syncClipStyleToUnlockedInstances = (sourceClipId: string): number => {
    let sourceClip: TimelineResourceClip | null = null;
    visitTimelineClipEntries(rootTracks.value, (entry) => {
      if (!sourceClip && entry.clip.kind === "resource" && entry.clip.id === sourceClipId) {
        sourceClip = entry.clip;
      }
    });
    if (!sourceClip) return 0;
    const resolvedSource = sourceClip as TimelineResourceClip;

    const resource = useDanmuStore().danmus.find((item) => item.id === resolvedSource.resourceId);
    if (!resource) return 0;

    const fields = SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE[resource.type];
    const sourceEffective = { ...resource, ...resolvedSource.overrides } as Record<string, unknown>;
    const resourceRecord = resource as unknown as Record<string, unknown>;
    let syncedCount = 0;

    visitTimelineClipEntries(rootTracks.value, (entry) => {
      if (entry.locked || entry.clip.kind !== "resource") return;
      if (entry.clip.id === resolvedSource.id || entry.clip.resourceId !== resource.id) return;

      const nextOverrides = { ...entry.clip.overrides } as Record<string, unknown>;
      let changed = false;
      for (const key of fields) {
        const targetValue = sourceEffective[key];
        const masterValue = resourceRecord[key];
        if (targetValue === undefined || Object.is(targetValue, masterValue)) {
          if (key in nextOverrides) {
            delete nextOverrides[key];
            changed = true;
          }
        } else if (!Object.is(nextOverrides[key], targetValue)) {
          nextOverrides[key] = targetValue;
          changed = true;
        }
      }

      if (changed) {
        applyClipUpdates(entry.clip, {
          overrides: Object.keys(nextOverrides).length > 0 ? (nextOverrides as Partial<AnyDanmu>) : undefined
        });
        syncedCount += 1;
      }
    });

    return syncedCount;
  };

  /**
   * 清除指定共享资源全部未锁定实例的样式与几何覆盖，使其对齐母版样式（保留各自内容与锁定实例）。
   */
  const clearUnlockedStyleOverrides = (resourceId: string): number => {
    const resource = useDanmuStore().danmus.find((item) => item.id === resourceId);
    if (!resource) return 0;

    const syncFields = new Set(SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE[resource.type]);
    let clearedCount = 0;

    visitTimelineClipEntries(rootTracks.value, (entry) => {
      if (entry.locked || entry.clip.kind !== "resource" || entry.clip.resourceId !== resourceId) return;
      if (!entry.clip.overrides) return;

      const nextOverrides = { ...entry.clip.overrides } as Record<string, unknown>;
      let changed = false;
      for (const key of Object.keys(nextOverrides)) {
        if (syncFields.has(key)) {
          delete nextOverrides[key];
          changed = true;
        }
      }

      if (changed) {
        applyClipUpdates(entry.clip, {
          overrides: Object.keys(nextOverrides).length > 0 ? (nextOverrides as Partial<AnyDanmu>) : undefined
        });
        clearedCount += 1;
      }
    });

    return clearedCount;
  };

  /**
   * 同步批量平移多个未锁定片段的起始时间（跳过锁定轨道及父轨锁定的子轨）。
   * 按实际可移动片段的最早起点钳制负偏移，保证相对间距不变且全部 `startTime >= 0`；
   * 一次批量修改并单次重算时长，使 `useProjectHistory` 将整次拖拽合并为单步撤销。
   */
  const shiftClipsStartTime = (clipIds: readonly string[], deltaMs: number): boolean => {
    if (!Number.isFinite(deltaMs) || deltaMs === 0 || clipIds.length === 0) return false;
    const movable: Array<{ track: { clips: TimelineClip[] }; clip: TimelineClip }> = [];
    for (const clipId of new Set(clipIds)) {
      const location = findClipLocation(clipId);
      if (!location || location.track.locked || location.parentTrack?.locked) continue;
      movable.push({ track: location.track, clip: location.clip });
    }
    if (movable.length === 0) return false;

    const minStart = Math.min(...movable.map((entry) => entry.clip.startTime));
    const safeDelta = Math.max(-minStart, deltaMs);
    if (safeDelta === 0) return false;

    const touchedTracks = new Set<{ clips: TimelineClip[] }>();
    for (const { track, clip } of movable) {
      clip.startTime = roundTimelineMs(clip.startTime + safeDelta);
      touchedTracks.add(track);
    }
    for (const track of touchedTracks) {
      track.clips.sort((a, b) => a.startTime - b.startTime);
    }
    recalculateDuration();
    return true;
  };

  const collectUnlockedTimingEntries = (clipIds: readonly string[]) => {
    if (effectScopeLocked.value || clipIds.length === 0) return [];
    const wanted = new Set(clipIds);
    const entries: Array<{
      track: TimelineTrack;
      clip: TimelineClip;
      trackIndex: number;
      clipIndex: number;
    }> = [];
    const lanes = getTrackLanes(tracks.value);
    for (let trackIndex = 0; trackIndex < lanes.length; trackIndex += 1) {
      const lane = lanes[trackIndex]!;
      if (isTrackLocked(lane.id)) continue;
      for (let clipIndex = 0; clipIndex < lane.clips.length; clipIndex += 1) {
        const clip = lane.clips[clipIndex]!;
        if (!wanted.has(clip.id)) continue;
        entries.push({ track: lane, clip, trackIndex, clipIndex });
      }
    }
    return entries;
  };

  const resolveTextAnchorGeometry = (clip: TimelineResourceClip, resource: TextDanmu) => {
    const canvas = canvasReferenceSize.value ?? projectCanvas.value;
    const reference = clip.parentClipId ? parentReferenceSizes.value[clip.parentClipId] : canvas;
    if (!reference) return;
    // 只求值宿主及其特效；透视由摄像机在局部补偿完成后应用一次。
    const local = resolveDanmuDefaults(getEffectiveDanmuAtTime(resource, clip, currentTime.value, null, canvas));
    if (local.type !== "text") return;
    const size = textSizeHandler?.(clip.id) ?? estimateTextAnchorSize(local, canvas.width);
    return { canvas, size, reference, scale: local.scale, rotateZ: local.rotateZ ?? 0 };
  };

  const updateTextClipsAnchor = (
    clipIds: readonly string[],
    target: Partial<TextAnchor>,
    { keepPosition = true }: { keepPosition?: boolean } = {}
  ): number => {
    const canvas = canvasReferenceSize.value ?? projectCanvas.value;
    const resources = new Map(useDanmuStore().danmus.map(resource => [resource.id, resource]));
    const updates = [];
    for (const { clip } of collectUnlockedTimingEntries(clipIds)) {
      if (clip.kind !== "resource") continue;
      const resource = resources.get(clip.resourceId);
      if (resource?.type !== "text") continue;
      const geometry = keepPosition ? resolveTextAnchorGeometry(clip, resource) : undefined;
      const patch = buildAnchorCompensationPatch(clip, resource, target, canvas, geometry);
      if (patch) updates.push({ clip, patch });
    }
    for (const { clip, patch } of updates) Object.assign(clip, patch);
    return updates.length;
  };

  const nudgeSelectionByFrames = (frames: number): boolean => {
    if (!Number.isInteger(frames) || !frames || effectScopeLocked.value) return false;
    if (selectedKeyframeKeys.value.some(key => key.keyframeId !== BASE_KEYFRAME_ID) ||
        (selectedKeyframeId.value && selectedKeyframeId.value !== BASE_KEYFRAME_ID)) {
      return keyframes.nudgeSelectedKeyframes(computeFrameNudgeDelta(frames, fps.value));
    }
    const clips = collectUnlockedTimingEntries(selectedClipIds.value).map(entry => entry.clip);
    return shiftClipsStartTime(clips.map(clip => clip.id), computeFrameNudgeDelta(frames, fps.value, clips));
  };

  /** 同步将所选未锁定片段的起点统一对齐到播放头，保持多选状态并生成单步撤销。 */
  const alignClipsStartToPlayhead = (clipIds: readonly string[], playheadMs = currentTime.value): number => {
    const entries = collectUnlockedTimingEntries(clipIds);
    if (entries.length === 0) return 0;

    const plan = computeAlignClipsToPlayhead(
      entries.map(({ clip, trackIndex, clipIndex }) => ({
        clipId: clip.id,
        startTime: clip.startTime,
        duration: clip.duration,
        trackIndex,
        clipIndex
      })),
      playheadMs
    );
    const targetById = new Map(plan.map((item) => [item.clipId, item.startTime]));
    const touchedTracks = new Set<TimelineTrack>();
    let updatedCount = 0;

    for (const { track, clip } of entries) {
      const nextStart = targetById.get(clip.id);
      if (nextStart === undefined) continue;
      if (clip.startTime !== nextStart) {
        clip.startTime = nextStart;
        touchedTracks.add(track);
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      for (const track of touchedTracks) {
        track.clips.sort((a, b) => a.startTime - b.startTime);
      }
      recalculateDuration();
    }
    return updatedCount;
  };

  /** 同步将所选未锁定非分组片段设为统一时长（>= 最小片段时长），经 applyClipUpdates 保持非破坏性裁剪与单步撤销。 */
  const setClipsEqualDuration = (clipIds: readonly string[], durationMs: number): number => {
    if (!Number.isFinite(durationMs)) return 0;
    const entries = collectUnlockedTimingEntries(clipIds);
    if (entries.length === 0) return 0;

    const minDuration = getMinClipDurationMs(fps.value);
    const requestedDuration = roundTimelineMs(Math.max(minDuration, durationMs));
    const audioById = new Map(useAudioStore().audioResources.map((item) => [item.id, item]));
    let updatedCount = 0;

    for (const { clip } of entries) {
      if (clip.kind === "group") continue;
      let nextDuration = requestedDuration;
      if (clip.kind === "resource") {
        const audio = audioById.get(clip.resourceId);
        if (audio && typeof audio.duration === "number" && Number.isFinite(audio.duration) && audio.duration > 0) {
          const maxAudioDuration = Math.max(minDuration, roundTimelineMs(audio.duration - (clip.sourceInMs ?? 0)));
          nextDuration = Math.min(nextDuration, maxAudioDuration);
        }
      }
      if (clip.duration !== nextDuration) {
        applyClipUpdates(clip, { duration: nextDuration });
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      recalculateDuration();
    }
    return updatedCount;
  };

  /** 同步按固定步进（0ms 为首尾相接顺序排列）错帧顺排未锁定选中片段，保持多选并生成单步撤销。 */
  const staggerClips = (clipIds: readonly string[], stepMs: number): number => {
    if (!Number.isFinite(stepMs) || stepMs < 0) return 0;
    const entries = collectUnlockedTimingEntries(clipIds);
    if (entries.length < 2) return 0;

    const plan = computeStaggerClipStarts(
      entries.map(({ clip, trackIndex, clipIndex }) => ({
        clipId: clip.id,
        startTime: clip.startTime,
        duration: clip.duration,
        trackIndex,
        clipIndex
      })),
      stepMs
    );
    const targetById = new Map(plan.map((item) => [item.clipId, item.startTime]));
    const touchedTracks = new Set<TimelineTrack>();
    let updatedCount = 0;

    for (const { track, clip } of entries) {
      const nextStart = targetById.get(clip.id);
      if (nextStart === undefined) continue;
      if (clip.startTime !== nextStart) {
        clip.startTime = nextStart;
        touchedTracks.add(track);
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      for (const track of touchedTracks) {
        track.clips.sort((a, b) => a.startTime - b.startTime);
      }
      recalculateDuration();
    }
    return updatedCount;
  };

  const arrangeClipsToMarkers = (
    clipIds: readonly string[],
    options: ArrangeClipsToMarkersOptions & { markerFilter?: ChoreographyMarkerFilter } = {}
  ): number => {
    const entries = collectUnlockedTimingEntries(clipIds);
    if (entries.length === 0) return 0;
    const audioByResourceId = new Map(useAudioStore().audioResources.map((item) => [item.id, item.duration ?? 0]));
    const audioDurationByClipId = new Map<string, number>();
    for (const { clip } of entries) {
      if (clip.kind === "resource") {
        const durationMs = audioByResourceId.get(clip.resourceId);
        if (typeof durationMs === "number" && durationMs > 0) audioDurationByClipId.set(clip.id, durationMs);
      }
    }
    const plan = computeArrangeClipsToMarkers(
      entries.map(({ clip, trackIndex, clipIndex }) => ({ clip, trackIndex, clipIndex })),
      markers.value,
      { ...options, minClipDurationMs: options.minClipDurationMs ?? getMinClipDurationMs(fps.value), audioDurationByClipId }
    );
    const planById = new Map(plan.map((item) => [item.clipId, item]));
    const touchedTracks = new Set<TimelineTrack>();
    let updatedCount = 0;
    for (const { track, clip } of entries) {
      const target = planById.get(clip.id);
      if (!target) continue;
      if (clip.startTime !== target.startTime) {
        clip.startTime = target.startTime;
        touchedTracks.add(track);
        updatedCount += 1;
      }
      if (target.duration !== undefined && clip.kind !== "group" && clip.duration !== target.duration) {
        applyClipUpdates(clip, { duration: target.duration });
        touchedTracks.add(track);
        updatedCount += 1;
      }
    }
    if (updatedCount > 0) {
      for (const track of touchedTracks) track.clips.sort((left, right) => left.startTime - right.startTime);
      recalculateDuration();
    }
    return updatedCount;
  };

  const quantizeClipsToMarkers = (
    clipIds: readonly string[],
    options: { toleranceMs?: number; markerFilter?: ChoreographyMarkerFilter } = {}
  ): number => {
    const entries = collectUnlockedTimingEntries(clipIds);
    if (entries.length === 0) return 0;
    const plan = computeQuantizeClipsToMarkers(
      entries.map(({ clip, trackIndex, clipIndex }) => ({ clip, trackIndex, clipIndex })),
      markers.value,
      options.toleranceMs ?? Number.POSITIVE_INFINITY,
      options.markerFilter ?? "all"
    );
    const planById = new Map(plan.map((item) => [item.clipId, item.startTime]));
    const touchedTracks = new Set<TimelineTrack>();
    let updatedCount = 0;
    for (const { track, clip } of entries) {
      const nextStart = planById.get(clip.id);
      if (nextStart === undefined || clip.startTime === nextStart) continue;
      clip.startTime = nextStart;
      touchedTracks.add(track);
      updatedCount += 1;
    }
    if (updatedCount > 0) {
      for (const track of touchedTracks) track.clips.sort((left, right) => left.startTime - right.startTime);
      recalculateDuration();
    }
    return updatedCount;
  };

  const applyCameraMove = (clipId: string, options: CameraMoveOptions) => {
    const clip = findClipLocation(clipId)?.clip;
    if (clip?.kind !== "camera" || effectScopeLocked.value || isTrackLocked(clip.trackId)) return false;
    const plan = buildCameraMovePresetKeyframes({ ...options, clip, makeId: createCameraKeyframeId });
    if (!plan) return false;
    updateClip(clip.id, plan.patch);
    if (selectedClipId.value === clipId) setSelectedKeyframe(BASE_KEYFRAME_ID);
    return true;
  };

  /** 镜头面板和场景手柄共用播放头写入规则。一次拖动只提交变化的轴。 */
  const editCameraAtPlayhead = (clipId: string, changes: CameraTransformProperties) => {
    const clip = findClipLocation(clipId)?.clip;
    if (clip?.kind !== "camera" || effectScopeLocked.value || isTrackLocked(clip.trackId)) return;
    const patch = pickCameraTransformProperties(changes);
    if (!Object.keys(patch).length) return;
    const time = currentTime.value - clip.startTime;
    const local = roundKeyframeTime(time);
    if (autoKeyframe.value && time >= 0 && time <= clip.duration && local !== getCameraBaseKeyframeTimeMs(clip)) {
      keyframes.upsertClipKeyframeAtTime(clip.id, local, patch);
    } else {
      updateClip(clip.id, { camera: { ...clip.camera, ...patch } });
    }
  };

  const editDepthAtPlayhead = (clipId: string, z: number) => {
    const clip = findClipLocation(clipId)?.clip;
    if (clip?.kind !== "resource" || effectScopeLocked.value || isTrackLocked(clip.trackId) || !Number.isFinite(z)) return;
    const time = currentTime.value - clip.startTime;
    const local = roundKeyframeTime(time);
    if (autoKeyframe.value && time >= 0 && time <= clip.duration && local !== getBaseKeyframeTimeMs(clip)) {
      keyframes.upsertClipKeyframeAtTime(clip.id, local, { z });
    } else {
      updateClip(clip.id, { z });
    }
  };

  const resolveAudioTrimMeta = (clip: TimelineResourceClip, track?: TimelineTrack) => {
    const liveAudio = useAudioStore().audioResources.find((resource) => resource.id === clip.resourceId);
    const audioAsset = useAssetsStore().assets.find(
      (item) => item.id === clip.resourceId && item.type === "audio-file"
    );
    const isAudio =
      Boolean(liveAudio) ||
      audioAsset?.type === "audio-file" ||
      track?.type === "audio" ||
      clip.sourceInMs !== undefined;
    const audioDurationMs =
      liveAudio?.duration ?? (audioAsset?.type === "audio-file" ? audioAsset.audio.duration : undefined) ?? null;
    return { isAudio, audioDurationMs };
  };

  const applyAudioTiming = (clipId: string, edit: AudioTimingPatch | "reset" | { slipTo: number }) => {
    const location = findClipLocation(clipId);
    if (!location || effectScopeLocked.value || isTrackLocked(location.track.id)) return false;
    const { clip, track } = location;
    if (clip.kind !== "resource") return false;
    const { isAudio, audioDurationMs } = resolveAudioTrimMeta(clip, track);
    if (!isAudio || !audioDurationMs) return false;
    const limits = { audioDurationMs, minDurationMs: getMinClipDurationMs(fps.value) };
    const next = edit === "reset"
      ? computeAudioClipTrimReset(clip, limits)
      : "slipTo" in edit
        ? computeAudioClipSlip(clip, edit.slipTo - (clip.sourceInMs ?? 0), limits)
        : clampAudioClipTimingPatch(clip, edit, limits);
    if (!next || (clip.startTime === next.startTime && clip.duration === next.duration &&
      (clip.sourceInMs ?? 0) === next.sourceInMs)) return false;
    const moved = clip.startTime !== next.startTime;
    Object.assign(clip, next);
    if (moved) track.clips.sort((a, b) => a.startTime - b.startTime);
    recalculateDuration();
    return true;
  };

  const updateAudioClipTiming = (clipId: string, patch: AudioTimingPatch) => applyAudioTiming(clipId, patch);
  const slipAudioClipSource = (clipId: string, nextSourceInMs: number) => applyAudioTiming(clipId, { slipTo: nextSourceInMs });
  const resetAudioClipTrim = (clipId: string) => applyAudioTiming(clipId, "reset");

  const buildTrimClipPatch = (
    clip: TimelineClip,
    startTime: number,
    duration: number,
    track?: TimelineTrack
  ): Partial<TimelineClip> | null => {
    if (clip.kind === "camera") {
      const deltaStart = roundKeyframeTime(startTime - clip.startTime);
      const patch: Partial<TimelineCameraClip> = { startTime, duration };
      if (deltaStart !== 0 && (clip.keyframes?.length || clip.baseKeyframeTimeMs)) {
        patch.baseKeyframeTimeMs = roundKeyframeTime(getCameraBaseKeyframeTimeMs(clip) - deltaStart);
        if (clip.keyframes?.length) {
          patch.keyframes = clip.keyframes.map((keyframe) => ({
            ...keyframe,
            timeMs: roundKeyframeTime(keyframe.timeMs - deltaStart)
          }));
        }
      }
      return patch;
    }
    if (clip.kind === "resource") {
      const deltaStart = roundKeyframeTime(startTime - clip.startTime);
      const { isAudio, audioDurationMs } = resolveAudioTrimMeta(clip, track);
      const patch: Partial<TimelineResourceClip> = { startTime, duration };
      if (clip.effects?.length) {
        patch.effects = sliceEffects(clip.effects, deltaStart, duration);
      }
      if (isAudio) {
        const nextSourceInMs = roundKeyframeTime((clip.sourceInMs ?? 0) + deltaStart);
        if (nextSourceInMs < 0) return null;
        if (typeof audioDurationMs === "number" && Number.isFinite(audioDurationMs) && audioDurationMs > 0) {
          const oldSourceEnd = roundTimelineMs((clip.sourceInMs ?? 0) + clip.duration);
          const nextSourceEnd = roundTimelineMs(nextSourceInMs + duration);
          if (nextSourceEnd > roundTimelineMs(audioDurationMs) + 0.05 && nextSourceEnd > oldSourceEnd + 0.05) {
            return null;
          }
        }
        if (deltaStart !== 0) {
          patch.sourceInMs = nextSourceInMs;
        }
      } else if (deltaStart !== 0 && (clip.keyframes?.length || clip.baseKeyframeTimeMs)) {
        // 方向 A：左边缘裁剪时反向平移基础帧与关键帧，使其保持锚定在绝对时间轴原位，右边缘裁剪完全不动关键帧。
        patch.baseKeyframeTimeMs = roundKeyframeTime(getBaseKeyframeTimeMs(clip) - deltaStart);
        if (clip.keyframes?.length) {
          patch.keyframes = clip.keyframes.map((keyframe) => ({
            ...keyframe,
            timeMs: roundKeyframeTime(keyframe.timeMs - deltaStart)
          }));
        }
      }
      return patch;
    }
    return { startTime, duration };
  };

  const trimClip = (clipId: string, startTime: number, duration: number) => {
    const location = findClipLocation(clipId);
    if (
      !location ||
      isTrackLocked(location.track.id) ||
      effectScopeLocked.value ||
      !Number.isFinite(startTime) ||
      startTime < 0 ||
      !Number.isFinite(duration) ||
      duration <= 0
    )
      return;
    const patch = buildTrimClipPatch(location.clip, startTime, duration, location.track);
    if (!patch) return;
    updateClip(clipId, patch);
  };

  /** 片段级 Rate Stretch：关键帧与动态特效在同一同步事务中按比例重映射。 */
  const rateStretchClip = (clipId: string, startTime: number, duration: number): boolean => {
    if (effectScopeLocked.value) return false;
    const location = findClipLocation(clipId);
    if (!location || isTrackLocked(location.track.id) || location.clip.kind === "group") return false;
    if (location.track.type === "audio") return false;
    if (duration < getMinClipDurationMs(fps.value)) return false;

    const plan = computeRateStretchClipPlan(location.clip, startTime, duration);
    if (!plan) return false;
    const clip = location.clip;
    clip.startTime = plan.startTime;
    clip.duration = plan.duration;
    if (plan.baseKeyframeTimeMs === undefined) delete clip.baseKeyframeTimeMs;
    else clip.baseKeyframeTimeMs = plan.baseKeyframeTimeMs;

    if (clip.kind === "camera") {
      if (plan.keyframes) clip.keyframes = plan.keyframes as TimelineCameraClip["keyframes"];
    } else if (clip.kind === "resource") {
      if (plan.keyframes) clip.keyframes = plan.keyframes as TimelineResourceClip["keyframes"];
      if (plan.effects) clip.effects = plan.effects;
    }
    location.track.clips.sort((a, b) => a.startTime - b.startTime);
    recalculateDuration();
    return true;
  };

  const resolveTrimToPlayheadPlan = (clipId: string, edge: TrimClipEdge, timeMs = currentTime.value) => {
    if (effectScopeLocked.value) return null;
    const location = findClipLocation(clipId);
    if (!location || isTrackLocked(location.track.id)) return null;
    const audioMeta =
      location.clip.kind === "resource"
        ? resolveAudioTrimMeta(location.clip, location.track)
        : { isAudio: false, audioDurationMs: null };
    const plan = computeTrimClipToPlayhead(location.clip, edge, timeMs, {
      minDurationMs: getMinClipDurationMs(fps.value),
      isAudio: audioMeta.isAudio,
      audioDurationMs: audioMeta.audioDurationMs
    });
    if (!plan) return null;
    return { location, plan };
  };

  const canTrimClipStartToPlayhead = (clipId?: string | null, timeMs = currentTime.value): boolean => {
    if (clipId === undefined) {
      return selectedClipIds.value.some((id) => resolveTrimToPlayheadPlan(id, "start", timeMs) !== null);
    }
    if (!clipId) return false;
    return resolveTrimToPlayheadPlan(clipId, "start", timeMs) !== null;
  };

  const canTrimClipEndToPlayhead = (clipId?: string | null, timeMs = currentTime.value): boolean => {
    if (clipId === undefined) {
      return selectedClipIds.value.some((id) => resolveTrimToPlayheadPlan(id, "end", timeMs) !== null);
    }
    if (!clipId) return false;
    return resolveTrimToPlayheadPlan(clipId, "end", timeMs) !== null;
  };

  const canTrimClipsStartToPlayhead = (
    clipIds: readonly string[] = selectedClipIds.value,
    timeMs = currentTime.value
  ): boolean => clipIds.some((id) => resolveTrimToPlayheadPlan(id, "start", timeMs) !== null);

  const canTrimClipsEndToPlayhead = (
    clipIds: readonly string[] = selectedClipIds.value,
    timeMs = currentTime.value
  ): boolean => clipIds.some((id) => resolveTrimToPlayheadPlan(id, "end", timeMs) !== null);

  const trimClipsToPlayhead = (
    edge: TrimClipEdge,
    clipIds: readonly string[] = selectedClipIds.value,
    timeMs = currentTime.value
  ): number => {
    if (effectScopeLocked.value || clipIds.length === 0) return 0;
    const touchedTracks = new Set<TimelineTrack>();
    let trimmedCount = 0;

    for (const clipId of new Set(clipIds)) {
      const resolved = resolveTrimToPlayheadPlan(clipId, edge, timeMs);
      if (!resolved) continue;
      const { location, plan } = resolved;
      const patch = buildTrimClipPatch(location.clip, plan.startTime, plan.duration, location.track);
      if (!patch) continue;
      applyClipUpdates(location.clip, patch);
      touchedTracks.add(location.track);
      trimmedCount += 1;
    }

    if (trimmedCount > 0) {
      for (const track of touchedTracks) {
        track.clips.sort((a, b) => a.startTime - b.startTime);
      }
      recalculateDuration();
    }
    return trimmedCount;
  };

  const trimClipsStartToPlayhead = (
    clipIds: readonly string[] = selectedClipIds.value,
    timeMs = currentTime.value
  ): number => trimClipsToPlayhead("start", clipIds, timeMs);

  const trimClipsEndToPlayhead = (
    clipIds: readonly string[] = selectedClipIds.value,
    timeMs = currentTime.value
  ): number => trimClipsToPlayhead("end", clipIds, timeMs);

  const trimSelectedClipsStartToPlayhead = (timeMs = currentTime.value): number =>
    trimClipsToPlayhead("start", selectedClipIds.value, timeMs);

  const trimSelectedClipsEndToPlayhead = (timeMs = currentTime.value): number =>
    trimClipsToPlayhead("end", selectedClipIds.value, timeMs);

  const moveClipToTrack = (
    clipId: string,
    targetTrackId: string,
    updates: Partial<TimelineClip> = {},
    options: {
      clipType?: TimelineTrackType;
      targetTrackType?: TimelineTrackType | null;
    } = {}
  ) => {
    const location = findClipLocation(clipId);
    if (!location) {
      console.warn(`[TimelineStore] Clip not found: ${clipId}`);
      return false;
    }

    const { track: sourceTrack, clip, clipIndex, parentTrack: sourceParent } = location;
    const targetTrack =
      sourceTrack.id === targetTrackId
        ? sourceTrack
        : resolveClipTargetTrack(clip, targetTrackId, updates.startTime ?? clip.startTime);
    if (!targetTrack) {
      console.warn(`[TimelineStore] Track not found: ${targetTrackId}`);
      return false;
    }
    if (sourceTrack.locked || targetTrack.locked || sourceParent?.locked) return false;
    const clipType = clip.kind === "group" || clip.kind === "camera" ? "danmu" : (sourceTrack.type ?? options.clipType);
    if (activeGroupPath.value.length && clipType === "audio") return false;

    if (!clipType) {
      console.warn(`[TimelineStore] Cannot move clip without a resolved track type: ${clipId}`);
      return false;
    }

    if (sourceTrack.id === targetTrack.id) {
      applyClipUpdates(clip, updates);
      sourceTrack.clips.sort((a, b) => a.startTime - b.startTime);
      recalculateDuration();
      return true;
    }

    const targetType = targetTrack.type ?? options.targetTrackType ?? null;
    const targetHasClips = !isTrackEmpty(targetTrack);

    if (targetType && targetType !== clipType) {
      console.warn(`[TimelineStore] Cannot move ${clipType} clip to ${targetType} track: ${targetTrack.id}`);
      return false;
    }

    if (targetHasClips && !targetType) {
      console.warn(`[TimelineStore] Cannot move clip to an ambiguous track: ${targetTrackId}`);
      return false;
    }

    sourceTrack.clips.splice(clipIndex, 1);
    applyClipUpdates(clip, updates);
    clip.trackId = targetTrack.id;

    if (!targetTrack.type) {
      applyTrackType(targetTrack, clipType);
    }

    targetTrack.clips.push(clip);
    targetTrack.clips.sort((a, b) => a.startTime - b.startTime);
    clearTrackTypeIfEmpty(sourceTrack);
    removeEmptySubTracks(sourceParent);
    recalculateDuration();

    return true;
  };

  /**
   * 复制片段到目标轨道（Alt+拖拽跨轨道复制）
   * 深拷贝源片段数据，生成新 ID，插入到目标轨道，保留原始片段不变
   */
  const copyClipToTrack = (
    sourceClipId: string,
    targetTrackId: string,
    updates: Partial<TimelineClip> = {}
  ): TimelineClip | null => {
    const location = findClipLocation(sourceClipId);
    if (!location) {
      console.warn(`[TimelineStore] Source clip not found for copy: ${sourceClipId}`);
      return null;
    }

    const { track: sourceTrack, clip: sourceClip } = location;
    const targetTrack = resolveClipTargetTrack(
      sourceClip,
      targetTrackId,
      (updates.startTime as number | undefined) ?? sourceClip.startTime
    );
    if (!targetTrack) {
      console.warn(`[TimelineStore] Target track not found for copy: ${targetTrackId}`);
      return null;
    }
    if (sourceTrack.locked || targetTrack.locked || location.parentTrack?.locked) return null;
    const clipType = sourceClip.kind === "group" || sourceClip.kind === "camera" ? "danmu" : sourceTrack.type;
    if (activeGroupPath.value.length && clipType === "audio") return null;

    if (sourceTrack.id !== targetTrack.id) {
      const targetType = targetTrack.type;
      if (targetType && clipType && targetType !== clipType) {
        console.warn(`[TimelineStore] Cannot copy ${clipType} clip to ${targetType} track: ${targetTrackId}`);
        return null;
      }
      if (!isTrackEmpty(targetTrack) && !targetType) {
        console.warn(`[TimelineStore] Cannot copy clip to ambiguous track: ${targetTrackId}`);
        return null;
      }
    }

    const newClip = cloneClip(sourceClip, targetTrack.id);
    applyClipUpdates(newClip, updates);

    if (!targetTrack.type && clipType) {
      applyTrackType(targetTrack, clipType);
    }

    targetTrack.clips.push(newClip);
    targetTrack.clips.sort((a, b) => a.startTime - b.startTime);
    recalculateDuration();

    setSelectedClip(newClip.id);
    selectedKeyframeId.value = BASE_KEYFRAME_ID;

    console.log(`[TimelineStore] Copied clip "${sourceClip.name || sourceClip.id}" to track "${targetTrack.name}"`);
    return newClip;
  };

  const canSplitClips = (clipIds: readonly string[], timeMs = currentTime.value): boolean => {
    if (!Number.isFinite(timeMs) || clipIds.length === 0) return false;
    return [...new Set(clipIds)].some((clipId) => {
      const location = findClipLocation(clipId);
      if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id)) return false;
      const { clip } = location;
      const offsetMs = roundTimelineMs(timeMs - clip.startTime);
      if (!Number.isFinite(clip.duration) || timeMs <= clip.startTime || offsetMs <= 0 || offsetMs >= clip.duration) {
        return false;
      }
      if (clip.kind === "camera") return true;
      return useDanmuStore().danmus.some((resource) => resource.id === clip.resourceId) ||
        useAudioStore().audioResources.some((resource) => resource.id === clip.resourceId);
    });
  };

  const canSplitClip = (clipId: string | null, timeMs = currentTime.value) =>
    Boolean(clipId && canSplitClips([clipId], timeMs));

  type SplitBatchResult = { count: number; rightClipIds: string[] };
  type SplitKeepSide = "both" | "left" | "right";

  const applyBatchSplit = (
    clipIds: readonly string[],
    timeMs: number,
    keep: SplitKeepSide
  ): SplitBatchResult => {
    if (!Number.isFinite(timeMs) || effectScopeLocked.value) return { count: 0, rightClipIds: [] };
    const wanted = [...new Set(clipIds)];
    const entries: Array<{
      track: TimelineTrack;
      clip: Exclude<TimelineClip, TimelineGroupClip>;
      left: Exclude<TimelineClip, TimelineGroupClip>;
      right: Exclude<TimelineClip, TimelineGroupClip>;
    }> = [];

    for (const clipId of wanted) {
      const location = findClipLocation(clipId);
      if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id)) continue;
      const clip = location.clip as Exclude<TimelineClip, TimelineGroupClip>;
      const offsetMs = roundTimelineMs(timeMs - clip.startTime);
      if (!Number.isFinite(clip.duration) || offsetMs <= 0 || offsetMs >= clip.duration) continue;
      const resource = clip.kind === "resource"
        ? useDanmuStore().danmus.find((item) => item.id === clip.resourceId)
        : undefined;
      if (clip.kind === "resource" && !resource && !useAudioStore().audioResources.some((item) => item.id === clip.resourceId)) {
        continue;
      }
      const parts = splitTimelineClipParts(clip, resource, offsetMs, canvasReferenceSize.value ?? undefined);
      entries.push({
        track: location.track,
        clip,
        left: parts.left as Exclude<TimelineClip, TimelineGroupClip>,
        right: parts.right as Exclude<TimelineClip, TimelineGroupClip>
      });
    }

    if (entries.length === 0) return { count: 0, rightClipIds: [] };
    const idMap = new Map(entries.map((entry) => [entry.clip.id, entry.right.id]));
    for (const entry of entries) remapSplitReferences(entry.right, idMap);

    if (keep === "both" || keep === "right") {
      visitTimelineClips(rootTracks.value, (item) => {
        if (item.kind !== "camera") return;
        if (item.targetClipIds) {
          if (keep === "right") {
            item.targetClipIds = item.targetClipIds.map((id) => idMap.get(id) ?? id);
          } else {
            const additions = item.targetClipIds.flatMap((id) => {
              const rightId = idMap.get(id);
              return rightId && !item.targetClipIds!.includes(rightId) ? [rightId] : [];
            });
            if (additions.length) item.targetClipIds = [...item.targetClipIds, ...additions];
          }
        }
        if (item.inheritedTargets) {
          if (keep === "right") {
            item.inheritedTargets.clipIds = item.inheritedTargets.clipIds.map((id) => idMap.get(id) ?? id);
          } else {
            const additions = item.inheritedTargets.clipIds.flatMap((id) => {
              const rightId = idMap.get(id);
              return rightId && !item.inheritedTargets!.clipIds.includes(rightId) ? [rightId] : [];
            });
            if (additions.length) item.inheritedTargets.clipIds.push(...additions);
          }
        }
      });
      if (keep === "right") {
        visitTimelineClips(rootTracks.value, (item) => {
          if (item.kind === "resource" && item.parentClipId) {
            const remapped = idMap.get(item.parentClipId);
            if (remapped) item.parentClipId = remapped;
          }
        });
      }
    }

    for (const entry of entries) {
      const index = entry.track.clips.findIndex((item) => item.id === entry.clip.id);
      if (index === -1) continue;
      const replacement = keep === "both" ? [entry.left, entry.right] : keep === "left" ? [entry.left] : [entry.right];
      entry.track.clips.splice(index, 1, ...replacement);
      entry.track.clips.sort((a, b) => a.startTime - b.startTime);
    }
    recalculateDuration();
    const rightClipIds = entries.map((entry) => entry.right.id);
    const selectedIds = keep === "left" ? entries.map((entry) => entry.left.id) : rightClipIds;
    setSelectedClips(selectedIds, selectedIds[selectedIds.length - 1] ?? null);
    selectedKeyframeId.value = BASE_KEYFRAME_ID;
    selectedKeyframeKeys.value = [];
    return { count: entries.length, rightClipIds };
  };

  const splitClips = (clipIds: readonly string[], timeMs = currentTime.value): SplitBatchResult =>
    applyBatchSplit(clipIds, timeMs, "both");

  const splitClipsLeft = (clipIds: readonly string[], timeMs = currentTime.value): number =>
    applyBatchSplit(clipIds, timeMs, "right").count;

  const splitClipsRight = (clipIds: readonly string[], timeMs = currentTime.value): number =>
    applyBatchSplit(clipIds, timeMs, "left").count;

  const splitClip = (clipId: string | null, timeMs = currentTime.value): TimelineClip | null => {
    if (!clipId) return null;
    const result = splitClips([clipId], timeMs);
    return result.count ? findClipLocation(result.rightClipIds[0]!)?.clip ?? null : null;
  };

  const splitClipLeft = (clipId: string | null, timeMs = currentTime.value): TimelineClip | null => {
    if (!clipId) return null;
    const result = applyBatchSplit([clipId], timeMs, "right");
    return result.count ? findClipLocation(result.rightClipIds[0]!)?.clip ?? null : null;
  };

  const splitClipRight = (clipId: string | null, timeMs = currentTime.value): TimelineClip | null => {
    if (!clipId) return null;
    const result = applyBatchSplit([clipId], timeMs, "left");
    return result.count ? findClipLocation(clipId)?.clip ?? null : null;
  };

  // 更新当前时间
  const playbackSeekRevision = ref(0);
  const setCurrentTime = (time: number, source: "seek" | "clock" = "seek") => {
    currentTime.value = Math.max(0, Math.min(time, duration.value));
    if (isPlaying.value && source === "seek") playbackSeekRevision.value += 1;
  };

  /**
   * 按当前时间码模式与参考帧率解析用户输入并跳转播放头；输入非法时保持当前位置不变。
   */
  const jumpToTimecode = (input: string): boolean => {
    const targetMs = parseTimelineJumpInput(input, {
      mode: timeDisplayMode.value,
      fps: fps.value,
      durationMs: duration.value
    });
    if (targetMs === null) return false;
    setCurrentTime(targetMs);
    return true;
  };

  const setSelectedClip = (id: string | null) => {
    selectedClipIds.value = id ? [id] : [];
    if (selectedClipId.value !== id) {
      selectedKeyframeId.value = null;
      selectedKeyframeChannel.value = null;
      selectedKeyframeKeys.value = [];
      editingEffectId.value = null;
    }
    selectedClipId.value = id;
    if (pathNodeEditClipId.value && pathNodeEditClipId.value !== id) {
      pathNodeEditClipId.value = null;
    }
    const clip = id ? findClipLocation(id)?.clip : null;
    useDanmuStore().select(clip?.kind === "resource" ? clip.resourceId : null);
    if (id === null) {
      selectedKeyframeId.value = null;
      selectedKeyframeChannel.value = null;
      selectedKeyframeKeys.value = [];
    }
  };

  const setSelectedClips = (ids: string[], primaryId?: string | null) => {
    // 全选及波纹后的选区校验按当前层批量查找，避免每个 ID 都重扫全轨道。
    const available = ids.length > 1 ? new Set(trackLanes.value.flatMap(track => track.clips.map(clip => clip.id))) : null;
    const validIds = [...new Set(ids)].filter(id => available ? available.has(id) : findClipLocation(id));
    const primary = primaryId && validIds.includes(primaryId) ? primaryId : (validIds[0] ?? null);
    const changed = primary !== primarySelectedClipId.value;
    const selectionCountChanged = validIds.length !== selectedClipIds.value.length;
    selectedClipIds.value = validIds;
    primarySelectedClipId.value = primary;
    const primaryLocation = primary ? findClipLocation(primary) : null;
    const clip = primaryLocation?.clip ?? null;
    selectedTrackId.value = primaryLocation?.track.id ?? null;
    if (changed || selectionCountChanged || validIds.length > 1) {
      selectedKeyframeId.value = null;
      selectedKeyframeChannel.value = null;
      selectedKeyframeKeys.value = [];
      editingEffectId.value = null;
      useDanmuStore().select(validIds.length === 1 && clip?.kind === "resource" ? clip.resourceId : null);
    }
    if (validIds.length === 1) syncActiveTrackEffectOnSelectClip(primaryLocation);
    if (pathNodeEditClipId.value && (validIds.length !== 1 || validIds[0] !== pathNodeEditClipId.value)) {
      pathNodeEditClipId.value = null;
    }
  };

  function selectTrack(id: string) {
    setSelectedClip(null);
    selectedTrackId.value = id && findTrackLocation(tracks.value, id) ? id : null;
  }

  const toggleClipSelection = (id: string) => {
    const ids = selectedClipIds.value.includes(id)
      ? selectedClipIds.value.filter((selectedId) => selectedId !== id)
      : [...selectedClipIds.value, id];
    setSelectedClips(ids, ids.includes(id) ? id : null);
  };

  const removeSelectedClips = () => {
    const ids = [...selectedClipIds.value];
    for (const id of ids) removeClip(id);
  };

  const canRippleRemoveClips = (clipIds: readonly string[] = selectedClipIds.value): boolean => {
    if (effectScopeLocked.value || clipIds.length === 0) return false;
    return computeSameTrackRippleDeletePlan(tracks.value, clipIds).length > 0;
  };

  const canRippleRemoveSelectedClips = (): boolean => canRippleRemoveClips(selectedClipIds.value);

  const rippleRemoveClips = (clipIds: readonly string[] = selectedClipIds.value): number => {
    if (effectScopeLocked.value || clipIds.length === 0) return 0;
    const plans = computeSameTrackRippleDeletePlan(tracks.value, clipIds);
    if (plans.length === 0) return 0;

    const laneMap = new Map<string, { track: TimelineTrack; parentTrack?: TimelineTrack }>();
    for (const parent of tracks.value) {
      laneMap.set(parent.id, { track: parent });
      for (const sub of parent.subTracks ?? []) {
        laneMap.set(sub.id, { track: sub, parentTrack: parent });
      }
    }

    const removedResourceIds: string[] = [];
    const touchedParentTracks = new Set<TimelineTrack>();
    let removedCount = 0;

    for (const plan of plans) {
      const entry = laneMap.get(plan.trackId);
      if (!entry) continue;
      const { track, parentTrack } = entry;
      const removeSet = new Set(plan.removedClipIds);
      const shiftMap = new Map(plan.shifts.map((item) => [item.clipId, item.startTime]));
      const kept: TimelineClip[] = [];

      for (const clip of track.clips) {
        if (removeSet.has(clip.id)) {
          collectResourceClipIdsFromClip(clip, removedResourceIds);
          removedCount += 1;
          continue;
        }
        const nextStart = shiftMap.get(clip.id);
        if (nextStart !== undefined) {
          clip.startTime = nextStart;
        }
        kept.push(clip);
      }

      kept.sort((a, b) => a.startTime - b.startTime);
      track.clips = kept;
      clearTrackTypeIfEmpty(track);
      if (parentTrack) {
        touchedParentTracks.add(parentTrack);
      }
    }

    if (removedCount === 0) return 0;

    for (const parentTrack of touchedParentTracks) {
      removeEmptySubTracks(parentTrack);
    }
    cleanupRemovedClipReferences(removedResourceIds);
    recalculateDuration();
    return removedCount;
  };

  const rippleRemoveSelectedClips = (): number => rippleRemoveClips(selectedClipIds.value);

  type TimeEditResult = Pick<TimeRipplePlan, "skippedLockedTracks" | "protectedGroups"> & {
    applied: boolean;
    reason?: "locked" | "references" | "invalid" | "empty";
  };

  const clearClipDetailSelection = () => {
    selectedKeyframeId.value = null;
    selectedKeyframeChannel.value = null;
    selectedKeyframeKeys.value = [];
    editingEffectId.value = null;
  };

  const selectClipsFromPlayhead = (direction: PlayheadDirection): TimeEditResult => {
    if (effectScopeLocked.value) return { applied: false, reason: "locked", skippedLockedTracks: 0, protectedGroups: [] };
    const ids = selectClipsRelativeToPlayhead(tracks.value, currentTime.value, direction);
    setSelectedClips(ids);
    clearClipDetailSelection();
    const skippedLockedTracks = tracks.value.reduce((count, track) => count + Number(track.locked) +
      (areSubTracksExpanded(track) ? track.subTracks!.filter(sub => track.locked || sub.locked).length : 0), 0);
    return { applied: true, skippedLockedTracks, protectedGroups: [] };
  };

  const applyTimeRipple = (insert?: InsertBlankOptions & { deltaMs: number }): TimeEditResult => {
    const reject = (reason: TimeEditResult["reason"]): TimeEditResult =>
      ({ applied: false, reason, skippedLockedTracks: 0, protectedGroups: [] });
    if (effectScopeLocked.value) return reject("locked");
    const area = workArea.value;
    if (!insert && !area) return reject("empty");
    const audioDurations = new Map<string, number>();
    for (const asset of useAssetsStore().assets) {
      if (asset.type === "audio-file" && asset.audio.duration !== undefined) audioDurations.set(asset.id, asset.audio.duration);
    }
    for (const audio of useAudioStore().audioResources) {
      if (audio.duration !== undefined) audioDurations.set(audio.id, audio.duration);
    }
    const options = {
      groupPath: activeGroupPath.value,
      resources: new Map(useDanmuStore().danmus.map(resource => [resource.id, resource])),
      audioDurations, reference: canvasReferenceSize.value ?? undefined,
      rootMarkers: rootMarkers.value, markerScope: activeMarkerScope.value,
      workArea: { inMs: workAreaInMs.value, outMs: workAreaOutMs.value }
    };
    let plan: TimeRipplePlan | null;
    try {
      plan = insert
        ? planInsertBlankTime(rootTracks.value, currentTime.value, insert.deltaMs, { ...options, ...insert })
        : planExtractWorkArea(rootTracks.value, area!, options);
    } catch (error) {
      if (error instanceof LockedRippleReferenceError) return reject("references");
      // 动画切片、源窗口或时间越界：不允许只闭合部分轨道。
      return reject("invalid");
    }
    if (!plan) return reject("invalid");

    const { skippedLockedTracks, protectedGroups } = plan;
    const trackChanges = plan.tracks !== rootTracks.value;
    const markerChanges = plan.rootMarkers !== rootMarkers.value;
    if (!trackChanges && !markerChanges) {
      // 保持完整时最长片段可能没动，出点右移后会被原有时长钳回原位。
      const normalized = normalizeWorkArea(plan.workArea, { durationMs: duration.value, fps: fps.value });
      if (normalized.inMs === workAreaInMs.value && normalized.outMs === workAreaOutMs.value) {
        return { applied: false, reason: "empty", skippedLockedTracks, protectedGroups };
      }
    }
    isPlaying.value = false;
    if (trackChanges) {
      rootTracks.value = plan.tracks;
      clearClipDetailSelection();
    }
    if (markerChanges) rootMarkers.value = plan.rootMarkers;
    workAreaInMs.value = plan.workArea.inMs;
    workAreaOutMs.value = plan.workArea.outMs;
    recalculateDuration();
    if (!insert) currentTime.value = area!.startMs;
    return { applied: true, skippedLockedTracks, protectedGroups };
  };

  const insertBlankTimeAtPlayhead = (deltaMs: number, options: InsertBlankOptions = {}) =>
    applyTimeRipple({ ...options, deltaMs });
  const extractWorkArea = () => applyTimeRipple();

  const clearWorkArea = () => {
    workAreaInMs.value = null;
    workAreaOutMs.value = null;
  };

  const setLoopEnabled = (enabled: boolean) => {
    loopEnabled.value = Boolean(enabled);
  };

  const toggleLoop = () => {
    loopEnabled.value = !loopEnabled.value;
  };

  const setWorkArea = (inMs: number | null, outMs: number | null) => {
    const next = normalizeWorkArea({ inMs, outMs }, { durationMs: duration.value, fps: fps.value });
    workAreaInMs.value = next.inMs;
    workAreaOutMs.value = next.outMs;
    return workArea.value;
  };

  const setWorkAreaIn = (timeMs = currentTime.value) => {
    const next = setWorkAreaInPoint(
      { inMs: workAreaInMs.value, outMs: workAreaOutMs.value },
      timeMs,
      { durationMs: duration.value, fps: fps.value }
    );
    workAreaInMs.value = next.inMs;
    workAreaOutMs.value = next.outMs;
    return workArea.value;
  };

  const setWorkAreaOut = (timeMs = currentTime.value) => {
    const next = setWorkAreaOutPoint(
      { inMs: workAreaInMs.value, outMs: workAreaOutMs.value },
      timeMs,
      { durationMs: duration.value, fps: fps.value }
    );
    workAreaInMs.value = next.inMs;
    workAreaOutMs.value = next.outMs;
    return workArea.value;
  };

  const clearEditingState = () => {
    followPreview.value = null;
    isPlaying.value = false;
    pathNodeEditClipId.value = null;
    clearWorkArea();
    setSelectedClip(null);
    discardPreview();
  };

  // 撤销、重做也会切换分组。历史只保存路径，各层的倍率与滚动位置始终取当前会话的视图。
  const switchGroupView = (path: string[]) => {
    const current = activeGroupPath.value;
    if (path.length === current.length && path.every((id, index) => current[index] === id)) return false;
    viewStates.set(JSON.stringify(current), {
      zoom: projectZoom.value, minimap: minimapZoom.value, ...timelineScroll.value
    });
    clearEditingState();
    activeGroupPath.value = path;
    const view = viewStates.get(JSON.stringify(path));
    projectZoom.value = view?.zoom ?? 50;
    minimapZoom.value = view?.minimap ?? null;
    timelineScroll.value = { left: view?.left ?? 0, top: view?.top ?? 0 };
    navigationRevision.value += 1;
    return true;
  };

  const navigateToGroup = (depth: number) => {
    if (depth < 0 || depth >= activeGroupPath.value.length) return;
    let parentTime = currentTime.value;
    const leavingGroup = activeGroups.value[depth];
    for (const group of activeGroups.value.slice(depth)) parentTime += group.startTime;
    switchGroupView(activeGroupPath.value.slice(0, depth));
    currentTime.value = Math.min(parentTime, duration.value);
    if (leavingGroup) setSelectedClip(leavingGroup.id);
  };

  const enterGroup = (id: string) => {
    const location = findClipLocation(id);
    if (!location || location.clip.kind !== "group") return;
    const localTime = Math.max(0, currentTime.value - location.clip.startTime);
    switchGroupView([...activeGroupPath.value, id]);
    currentTime.value = Math.min(localTime, duration.value);
  };

  const leaveGroup = () => navigateToGroup(activeGroupPath.value.length - 1);

  /** 跨嵌套分组定位并选中指定片段（供父片段跳转与编译报错定位共用）。 */
  const locateAndSelectClip = (clipId: string): boolean => {
    const targetPath = findClipGroupPath(rootTracks.value, clipId);
    if (targetPath === null) return false;
    if (switchGroupView(targetPath)) {
      currentTime.value = Math.min(currentTime.value, duration.value);
    }
    setSelectedClip(clipId);
    return selectedClipId.value === clipId;
  };

  const applyTimelineSettings = (settings?: TimelineSettings & { zoomScale?: number }) => {
    fps.value = clampTimelineFps(settings?.fps);
    timeDisplayMode.value =
      settings?.timeDisplayMode && ["frames", "milliseconds"].includes(settings.timeDisplayMode)
        ? settings.timeDisplayMode
        : "frames";
    snapEnabled.value = settings?.snapEnabled ?? true;
    rootMarkers.value = (settings?.markers ?? [])
      .filter((marker) => Number.isFinite(marker.timeMs) && marker.timeMs >= 0)
      .map((marker) => ({
        id: marker.id || createTimelineId("marker"),
        timeMs: roundTimelineMs(marker.timeMs),
        ...(marker.label?.trim() ? { label: marker.label.trim() } : {})
      }))
      .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
    if (typeof settings?.zoomScale === "number" && Number.isFinite(settings.zoomScale) && settings.zoomScale > 0) {
      zoomScale.value = Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, settings.zoomScale));
    } else {
      zoomScale.value = 50;
    }
  };

  const getTimelineSettings = (): TimelineSettings & { zoomScale: number } => ({
    zoomScale: projectZoom.value,
    fps: fps.value,
    timeDisplayMode: timeDisplayMode.value,
    snapEnabled: snapEnabled.value,
    markers: rootMarkers.value.map((marker) => ({ ...marker }))
  });

  const loadTimeline = (
    nextTracks: TimelineTrack[],
    settings?: TimelineSettings & { zoomScale?: number; canvas?: CoordinateReferenceSize }
  ) => {
    clearEditingState();
    loopEnabled.value = false;
    playbackRate.value = DEFAULT_PREVIEW_PLAYBACK_RATE;
    shotCutDialogOpen.value = false;
    expandedTrackChannels.value = {};
    activeTrackEffects.value = {};
    activeClipEffects.value = {};
    selectedKeyframeChannel.value = null;
    activeGroupPath.value = [];
    timelineToolMode.value = "select";
    rootTracks.value = nextTracks;
    currentTime.value = 0;
    applyTimelineSettings(settings);
    setProjectCanvas(
      settings?.canvas?.width ?? DEFAULT_COORDINATE_REFERENCE.width,
      settings?.canvas?.height ?? DEFAULT_COORDINATE_REFERENCE.height
    );
    timelineScroll.value = { left: 0, top: 0 };
    viewStates.clear();
    clearClipboard();
    recalculateDuration();
    navigationRevision.value += 1;
  };

  const setFps = (nextFps: number) => {
    fps.value = clampTimelineFps(nextFps);
    if (workAreaInMs.value !== null || workAreaOutMs.value !== null) {
      const normalized = normalizeWorkArea(
        { inMs: workAreaInMs.value, outMs: workAreaOutMs.value },
        { durationMs: duration.value, fps: fps.value }
      );
      workAreaInMs.value = normalized.inMs;
      workAreaOutMs.value = normalized.outMs;
    }
  };

  const setTimeDisplayMode = (mode: TimelineDisplayMode) => {
    if (["frames", "milliseconds"].includes(mode)) {
      timeDisplayMode.value = mode;
    }
  };

  const cycleTimeDisplayMode = () => {
    timeDisplayMode.value = timeDisplayMode.value === "frames" ? "milliseconds" : "frames";
  };

  const setSnapEnabled = (enabled: boolean) => {
    snapEnabled.value = Boolean(enabled);
  };

  const toggleSnap = () => {
    snapEnabled.value = !snapEnabled.value;
  };

  const stepFrames = (deltaFrames: number) => {
    setCurrentTime(stepFrameTimeMs(currentTime.value, deltaFrames, fps.value, duration.value));
  };

  const addMarker = (localTimeMs = currentTime.value, label?: string): TimelineMarker => {
    const local = activeMarkerScope.value ? Math.min(localTimeMs, duration.value) : localTimeMs;
    const rootTimeMs = roundTimelineMs(Math.max(0, local) + activeGroupOffsetMs.value);
    const existing = rootMarkers.value.find(item => matchesMarkerTime(item.timeMs, rootTimeMs) && isVisibleMarker(item));
    if (existing) {
      if (label !== undefined) {
        const trimmed = label.trim();
        if (trimmed) existing.label = trimmed;
        else delete existing.label;
      }
      return existing;
    }
    const created: TimelineMarker = {
      id: createTimelineId("marker"),
      timeMs: rootTimeMs,
      ...(label?.trim() ? { label: label.trim() } : {})
    };
    rootMarkers.value.push(created);
    rootMarkers.value.sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
    return created;
  };

  type MarkerUpdate = Partial<Pick<TimelineMarker, "timeMs" | "label">>;
  type MarkerClearMode = "all" | "manual" | "beat";

  const isRootCut = (marker: TimelineMarker) => !activeGroupPath.value.length && isCutMarker(marker);
  const parseMarkerTime = (markerId: string, input: string) => {
    const marker = markers.value.find(item => item.id === markerId);
    return parseTimelineJumpInput(input, {
      mode: timeDisplayMode.value,
      fps: fps.value,
      durationMs: marker && isRootCut(marker) ? undefined : duration.value
    });
  };

  const updateMarker = (markerId: string, patch: MarkerUpdate): TimelineMarker | null => {
    const marker = rootMarkers.value.find((item) => item.id === markerId);
    if (!marker || !isVisibleMarker(marker)) return null;

    if (patch.timeMs !== undefined && !Number.isFinite(patch.timeMs)) return null;

    if (patch.timeMs !== undefined) {
      const localTimeMs = Math.max(0, patch.timeMs);
      const bounded = activeMarkerScope.value !== null || (duration.value > 0 && !isRootCut(marker));
      const boundedLocalTimeMs = bounded ? Math.min(localTimeMs, duration.value) : localTimeMs;
      marker.timeMs = roundTimelineMs(boundedLocalTimeMs + activeGroupOffsetMs.value);
    }

    if (isBeatMarker(marker)) {
      marker.label = BEAT_MARKER_LABEL;
    } else if (isManualMarker(marker) && patch.label !== undefined) {
      const trimmed = patch.label.trim();
      if (trimmed) marker.label = trimmed;
      else delete marker.label;
    }

    rootMarkers.value.sort((left, right) => left.timeMs - right.timeMs || left.id.localeCompare(right.id));
    return marker;
  };

  const removeMarker = (markerId: string) => {
    const index = rootMarkers.value.findIndex(item => item.id === markerId && isVisibleMarker(item));
    if (index !== -1) {
      rootMarkers.value.splice(index, 1);
    }
  };

  const toggleMarkerAtCurrentTime = (toleranceMs = getKeyframeToleranceMs(fps.value)) => {
    const rootTimeMs = roundTimelineMs(Math.max(0, currentTime.value) + activeGroupOffsetMs.value);
    const existing = rootMarkers.value.find(item =>
      matchesMarkerTime(item.timeMs, rootTimeMs, toleranceMs) && isVisibleMarker(item)
    );
    if (existing) {
      removeMarker(existing.id);
      return { action: "removed" as const, marker: existing };
    }
    return { action: "added" as const, marker: addMarker(currentTime.value) };
  };

  const clearMarkers = (mode: MarkerClearMode = "all"): number => {
    const shouldRemove = (marker: TimelineMarker) => {
      if (!isVisibleMarker(marker)) return false;
      if (mode === "manual") return isManualMarker(marker);
      if (mode === "beat") return isBeatMarker(marker);
      return true;
    };
    const next = rootMarkers.value.filter(marker => !shouldRemove(marker));
    const removedCount = rootMarkers.value.length - next.length;
    if (removedCount > 0) rootMarkers.value = next;
    return removedCount;
  };

  const generateBeatMarkers = (options: {
    bpm: number;
    startOffsetMs?: number;
    endMs?: number;
    subdivision?: number;
    maxCount?: number;
    replaceExistingBeats?: boolean;
  }): TimelineMarker[] => {
    const offset = activeGroupOffsetMs.value;
    const localStartMs = roundTimelineMs(Math.max(0, options.startOffsetMs ?? 0));
    const fallbackEndMs = duration.value > 0 ? duration.value : localStartMs;
    const rawLocalEndMs = roundTimelineMs(Math.max(0, options.endMs ?? fallbackEndMs));
    const localEndMs =
      activeGroupPath.value.length && duration.value > 0
        ? Math.min(rawLocalEndMs, duration.value)
        : rawLocalEndMs;
    const localBeatTimes = generateBeatMarkerTimes({
      bpm: options.bpm,
      startOffsetMs: localStartMs,
      endMs: localEndMs,
      subdivision: options.subdivision,
      maxCount: options.maxCount
    });
    if (localBeatTimes.length === 0) {
      return markers.value.filter((marker) => isBeatMarker(marker));
    }
    const rootBeatTimes = localBeatTimes.map((timeMs) => roundTimelineMs(timeMs + offset));
    rootMarkers.value = mergeBeatMarkers({
      existingMarkers: rootMarkers.value,
      beatTimesMs: rootBeatTimes,
      replaceExistingBeats: options.replaceExistingBeats ?? true,
      scopeRangeMs: activeMarkerScope.value
    });
    return markers.value.filter((marker) => isBeatMarker(marker));
  };

  /** 从音频片段的 PCM 包络检测瞬态，并只写入当前时间轴作用域内的节拍标记。 */
  const detectBeatMarkersFromClip = async (options: {
    clipId: string;
    sensitivity?: number;
    minIntervalMs?: number;
    frameIntervalMs?: number;
    maxCount?: number;
    replaceExistingBeats?: boolean;
  }): Promise<TimelineMarker[]> => {
    const location = findClipLocation(options.clipId);
    if (!location || location.clip.kind !== "resource") return [];
    const audio = useAudioStore().getById(location.clip.resourceId);
    const audioAsset = useAssetsStore().assets.find(
      (item) => item.id === location.clip.resourceId && item.type === "audio-file"
    );
    const audioUrl = audio?.url;
    if (!audioUrl || (location.track.type !== "audio" && !audio && !audioAsset)) return [];

    const localTimes = await detectAudioBeatsFromUrl(audioUrl, {
      clipStartMs: location.clip.startTime,
      clipDurationMs: location.clip.duration,
      sourceInMs: location.clip.sourceInMs ?? 0,
      sourceDurationMs: audio?.duration ?? (audioAsset?.type === "audio-file" ? audioAsset.audio.duration : undefined),
      sensitivity: options.sensitivity ?? DEFAULT_AUDIO_BEAT_SENSITIVITY,
      minIntervalMs: options.minIntervalMs ?? DEFAULT_AUDIO_BEAT_MIN_INTERVAL_MS,
      frameIntervalMs: options.frameIntervalMs,
      maxCount: options.maxCount ?? MAX_AUDIO_BEAT_MARKERS
    });
    if (localTimes.length === 0) return [];
    rootMarkers.value = mergeBeatMarkers({
      existingMarkers: rootMarkers.value,
      beatTimesMs: localTimes,
      replaceExistingBeats: options.replaceExistingBeats ?? false,
      scopeRangeMs: activeMarkerScope.value
    });
    return markers.value.filter((marker) => isBeatMarker(marker));
  };

  const isAudioClip = (clipId: string | null | undefined): boolean => {
    if (!clipId) return false;
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind !== "resource") return false;
    return location.track.type === "audio" || Boolean(useAudioStore().getById(location.clip.resourceId));
  };

  const clearBeatMarkers = (): number => {
    const next = removeBeatMarkers(rootMarkers.value, activeMarkerScope.value);
    const removedCount = rootMarkers.value.length - next.length;
    if (removedCount > 0) {
      rootMarkers.value = next;
    }
    return removedCount;
  };

  // 标记作用域含组尾；工作区出点不含在内，转换为时间轴上最后一个可写的 0.1ms 刻度。
  const cutScope = (area?: TimelineWorkAreaRange) => {
    const offset = activeGroupOffsetMs.value;
    const groupEnd = activeMarkerScope.value?.maxMs ?? Infinity;
    return {
      minMs: roundTimelineMs(offset + (area?.startMs ?? 0)),
      maxMs: area ? Math.min(groupEnd, roundTimelineMs(offset + area.endMs) - 0.1) : groupEnd
    };
  };

  const writeCutMarkers = (times: readonly number[], replace: boolean, area?: TimelineWorkAreaRange) => {
    const scopeRangeMs = cutScope(area);
    const cutTimesMs = times.filter(time => Number.isFinite(time) && time >= 0)
      .map(time => roundTimelineMs(activeGroupOffsetMs.value + time))
      .filter(time => isTimeInMarkerScope(time, scopeRangeMs));
    if (!cutTimesMs.length) return;
    rootMarkers.value = mergeCutMarkers({
      existingMarkers: rootMarkers.value, cutTimesMs, replaceExistingCuts: replace, scopeRangeMs
    });
  };

  const clearCutMarkers = (area?: TimelineWorkAreaRange): number => {
    const next = removeCutMarkers(rootMarkers.value, cutScope(area));
    const removed = rootMarkers.value.length - next.length;
    if (removed) rootMarkers.value = next;
    return removed;
  };

  // 完整参考视频可比弹幕长，允许暂停时核对片尾以外的切点，不延长工程或播放范围。
  const seekToMarker = (timeMs: number, reviewingCut = false) => {
    if (!isPlaying.value && !activeGroupPath.value.length && timeMs > duration.value && Number.isFinite(timeMs) &&
      (reviewingCut || markers.value.some(m => m.timeMs === timeMs && isCutMarker(m)))) {
      currentTime.value = timeMs;
    } else setCurrentTime(timeMs);
  };

  const seekToAdjacentMarker = (direction: -1 | 1, options: { manualOnly?: boolean } = {}): boolean => {
    const visible = options.manualOnly ? markers.value.filter(isManualMarker) : markers.value;
    if (!visible.length) return false;
    const epsilon = 0.5;
    if (direction > 0) {
      const next = visible.find((item) => item.timeMs > currentTime.value + epsilon);
      if (!next) return false;
      seekToMarker(next.timeMs);
      return true;
    }
    for (let index = visible.length - 1; index >= 0; index -= 1) {
      const prev = visible[index]!;
      if (prev.timeMs < currentTime.value - epsilon) {
        seekToMarker(prev.timeMs);
        return true;
      }
    }
    return false;
  };

  const setSelectedKeyframe = (id: string | null) => {
    selectedKeyframeId.value = id;
    if (!id || id === BASE_KEYFRAME_ID) {
      selectedKeyframeKeys.value = [];
      return;
    }
    if (
      selectedClipId.value &&
      selectedKeyframeChannel.value &&
      isPropertyKeyframeChannel(selectedKeyframeChannel.value)
    ) {
      selectedKeyframeKeys.value = [
        { clipId: selectedClipId.value, keyframeId: id, channel: selectedKeyframeChannel.value }
      ];
    } else {
      selectedKeyframeKeys.value = [];
    }
  };

  const setSelectedKeyframeChannel = (channel: KeyframeChannelId | null) => {
    selectedKeyframeChannel.value = channel;
  };

  const setAutoKeyframe = (enabled: boolean) => {
    autoKeyframe.value = enabled;
  };

  const resolveResourceType = (resourceId: string) =>
    useDanmuStore().danmus.find((item) => item.id === resourceId)?.type;

  const getTrackSupportedChannels = (track: TimelineTrack): KeyframeChannelId[] =>
    getSupportedChannelsForTrack(track, resolveResourceType);

  const getTrackExpandedChannels = (trackId: string): KeyframeChannelId[] => {
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track || !track.expanded) return [];
    const supported = getTrackSupportedChannels(track);
    if (supported.length === 0) return [];
    const explicit = expandedTrackChannels.value[trackId];
    if (explicit?.length) {
      const filtered = explicit.filter((channel) => supported.includes(channel));
      if (filtered.length > 0) return filtered;
    }
    const animated = getAnimatedChannelsForTrack(track).filter((channel) => supported.includes(channel));
    if (animated.length > 0) return animated;
    const defaults = track.kind === "camera" ? DEFAULT_EXPANDED_CAMERA_CHANNELS : DEFAULT_EXPANDED_DANMU_CHANNELS;
    return defaults.filter((channel) => supported.includes(channel));
  };

  const setTrackExpandedChannels = (trackId: string, channels: KeyframeChannelId[]) => {
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track) return;
    const supported = getTrackSupportedChannels(track);
    const filtered = channels.filter((channel) => supported.includes(channel));
    if (filtered.length === 0) {
      const nextMap = { ...expandedTrackChannels.value };
      delete nextMap[trackId];
      expandedTrackChannels.value = nextMap;
      track.expanded = false;
      return;
    }
    expandedTrackChannels.value = {
      ...expandedTrackChannels.value,
      [trackId]: filtered
    };
    track.expanded = true;
  };

  const toggleTrackChannel = (
    trackId: string,
    channel: KeyframeChannelId,
    options: { additive?: boolean } = {}
  ): KeyframeChannelId[] => {
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track) return [];
    const supported = getTrackSupportedChannels(track);
    const current = getTrackExpandedChannels(trackId);
    const next = resolveTrackExpandedChannels(current, channel, Boolean(options.additive), supported);
    setTrackExpandedChannels(trackId, next);
    if (next.includes(channel)) {
      selectedKeyframeChannel.value = channel;
    } else if (selectedKeyframeChannel.value === channel) {
      selectedKeyframeChannel.value = next[0] ?? null;
    }
    return next;
  };

  const revealTrackAnimatedChannels = (trackId: string): KeyframeChannelId[] => {
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track) return [];
    const supported = getTrackSupportedChannels(track);
    const current = getTrackExpandedChannels(trackId);
    const next = resolveRevealAnimatedChannels(current, track, supported);
    setTrackExpandedChannels(trackId, next);
    if (next.length === 0) {
      selectedKeyframeChannel.value = null;
    } else if (!selectedKeyframeChannel.value || !next.includes(selectedKeyframeChannel.value)) {
      selectedKeyframeChannel.value = next[0] ?? null;
    }
    return next;
  };

  const toggleTrackExpand = (trackId: string) => {
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track) return;
    if (track.expanded) {
      setTrackExpandedChannels(trackId, []);
      return;
    }
    const supported = getTrackSupportedChannels(track);
    const next = resolveRevealAnimatedChannels([], track, supported);
    setTrackExpandedChannels(trackId, next);
  };

  const moveSceneLayer = (sourceId: string, anchorId: string, before: boolean): boolean => {
    if (isPlaying.value) return false;
    // 松手重新检查整棵树的可见性、祖先锁和同级关系，不能只查当前进入的分组。
    const scene = buildSceneHierarchyTree(rootTracks.value, useDanmuStore().danmus);
    const layers = buildActiveLayerStack(scene, roundTimelineMs(activeGroupOffsetMs.value + currentTime.value),
      projectCanvas.value, cameraPreviewEnabled.value);
    const changes = planSceneLayerDrop(layers, sourceId, anchorId, before);
    if (!changes) return false;
    for (const { clipId, zIndex } of changes) {
      const clip = scene.byId.get(clipId)!.clip!;
      if (clip.kind === "resource") clip.overrides = { ...clip.overrides, zIndex };
    }
    return true;
  };

  const toggleTrackVisibility = (trackId: string, path = activeGroupPath.value) => {
    const scope = path.length ? resolveGroupTarget(rootTracks.value, path)?.group.tracks : rootTracks.value;
    const track = scope && findTrackLocation(scope, trackId)?.track;
    if (track && track.type !== "audio") {
      track.visible = !track.visible;
    }
  };

  const toggleTrackMute = (trackId: string) => {
    const track = tracks.value.find((t) => t.id === trackId);
    if (track && track.type === "audio") {
      track.muted = !track.muted;
    }
  };

  const hasSoloAudio = computed(() => hasSoloAudioTrack(tracks.value));
  const hasSoloDanmu = computed(() => hasSoloDanmuTrack(tracks.value));

  const isTrackAudible = (trackId: string): boolean => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location) return false;
    if (location.parentTrack && !location.parentTrack.visible) return false;
    return isAudioTrackAudible(tracks.value, location.track);
  };

  const isTrackEffectivelyVisible = (trackId: string): boolean => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location) return false;
    if (location.parentTrack && !location.parentTrack.visible) return false;
    return isDanmuTrackEffectivelyVisible(tracks.value, location.track);
  };

  const clearTrackSolos = (domain: "danmu" | "audio" | "all" = "all") => {
    for (const track of tracks.value) {
      const isAudio = track.type === "audio";
      const isDanmu = track.type === "danmu";
      if (domain === "all" || (domain === "audio" && isAudio) || (domain === "danmu" && isDanmu)) {
        delete track.solo;
      }
    }
  };

  const toggleTrackSolo = (trackId: string, options: { exclusive?: boolean } = {}) => {
    const track = tracks.value.find((t) => t.id === trackId);
    if (!track || track.kind === "camera" || (track.type !== "danmu" && track.type !== "audio")) return;
    if (options.exclusive) {
      const wasOnlySolo = Boolean(track.solo) && tracks.value.every((item) =>
        item === track || item.type !== track.type || !item.solo
      );
      for (const item of tracks.value) {
        if (item.type === track.type) delete item.solo;
      }
      if (!wasOnlySolo) track.solo = true;
      return;
    }
    track.solo = !track.solo;
    if (!track.solo) delete track.solo;
  };

  const selectTrackClips = (trackId: string): number => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location) return 0;
    const tracksToSelect = location.parentTrack ? [location.track] : [location.track, ...(location.track.subTracks ?? [])];
    const ids = tracksToSelect.flatMap((track) => track.clips.map((clip) => clip.id));
    if (!ids.length) return 0;
    setSelectedClips(ids, ids[0]!);
    return ids.length;
  };

  const insertTrackRelative = (trackId: string, position: "above" | "below"): string | null => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location || location.parentTrack) return null;
    const created: TimelineTrack = {
      id: createTimelineId("track"),
      name: i18n.global.t("timeline.defaultTrackName", { n: tracks.value.length + 1 }),
      clips: [],
      visible: true,
      muted: false,
      locked: false
    };
    if (!insertTrackRelativeInList(tracks.value, trackId, position, created)) return null;
    selectedTrackId.value = created.id;
    return created.id;
  };

  const duplicateTrack = (trackId: string): string | null => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location || location.parentTrack) return null;
    const copy = duplicateTrackInList(tracks.value, trackId, (name) =>
      i18n.global.t("timeline.track.copyName", { name })
    );
    if (!copy) return null;
    const index = tracks.value.findIndex((track) => track.id === trackId);
    tracks.value.splice(index + 1, 0, copy);
    selectedTrackId.value = copy.id;
    setSelectedClips(copy.clips.map((clip) => clip.id), copy.clips[0]?.id ?? null);
    recalculateDuration();
    return copy.id;
  };

  const canMoveTrack = (trackId: string | null | undefined, delta: number): boolean => {
    if (!trackId || !Number.isInteger(delta) || delta === 0) return false;
    const currentIndex = tracks.value.findIndex((t) => t.id === trackId);
    if (currentIndex === -1) return false;
    return canMoveTrackInList(tracks.value, trackId, currentIndex + delta);
  };

  const moveTrack = (trackId: string, targetIndex: number): boolean => {
    return moveTrackInList(tracks.value, trackId, targetIndex);
  };

  const moveTrackBy = (trackId: string, delta: number): boolean => {
    if (!Number.isInteger(delta) || delta === 0) return false;
    const currentIndex = tracks.value.findIndex((t) => t.id === trackId);
    if (currentIndex === -1) return false;
    return moveTrackInList(tracks.value, trackId, currentIndex + delta);
  };

  const toggleTrackLock = (trackId: string) => {
    const location = findTrackLocation(tracks.value, trackId);
    if (!location) return;
    location.track.locked = !location.track.locked;
    if (location.track.locked) {
      if (editingEffectId.value) {
        const editingLoc = selectedClipId.value ? findClipLocation(selectedClipId.value) : null;
        if (
          editingLoc &&
          (editingLoc.track.id === location.track.id || editingLoc.parentTrack?.id === location.track.id)
        ) {
          editingEffectId.value = null;
        }
      }
      if (pathNodeEditClipId.value) {
        const pathLoc = findClipLocation(pathNodeEditClipId.value);
        if (
          !pathLoc ||
          pathLoc.track.id === location.track.id ||
          pathLoc.parentTrack?.id === location.track.id
        ) {
          pathNodeEditClipId.value = null;
        }
      }
    }
  };

  const renameTrack = (trackId: string, name: string): boolean => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const track = findTrackLocation(tracks.value, trackId)?.track;
    if (!track) return false;
    track.name = trimmed;
    return true;
  };

  return {
    ...clipboard,
    ...preview,
    ...groups,
    ...basImport,
    ...svgImport,
    ...createScreenTransitionActions(context, () => projectCanvas.value),
    ...createTimelinePathEditing(context, projectCanvas, parentReferenceSizes, cleanupRemovedClipReferences),
    ...subtitleImport,
    ...xmlImport,
    ...keyframes,
    rootTracks,
    rootDuration,
    activeTracks,
    activeGroupPath,
    activeGroups,
    activeGroupOffsetMs,
    activeScopeDisabled,
    navigationRevision,
    timelineScroll,
    selectedClipIds,
    selectedTrackId,
    selectTrack,
    effectScopeLocked,
    getEffectTarget,
    getEffectTargets,
    attachEffect,
    attachEffectToClips,
    updateEffect,
    toggleEffectEnabled,
    duplicateEffect,
    moveEffect,
    removeEffect,
    updateEffectSpan,
    editingEffect,
    setEditingEffect,
    activeTrackEffects,
    selectClipEffect,
    getActiveTrackEffect,
    isActiveTrackEffect,
    isClipEffectActive,
    getVisibleClipEffects,
    setSelectedClips,
    toggleClipSelection,
    removeSelectedClips,
    canRippleRemoveClips,
    canRippleRemoveSelectedClips,
    rippleRemoveClips,
    rippleRemoveSelectedClips,
    insertBlankTimeAtPlayhead,
    extractWorkArea,
    selectClipsFromPlayhead,
    enterGroup,
    leaveGroup,
    navigateToGroup,
    switchGroupView,
    loadTimeline,
    applyTimelineSettings,
    getTimelineSettings,
    tracks,
    currentTime,
    projectCanvas,
    setProjectCanvas,
    canvasReferenceSize,
    parentReferenceSizes,
    followPreview,
    applyFollowPath,
    canvasAlignTargetIds,
    setCanvasAlignTargetIds,
    pathNodeEditClipId,
    setPathNodeEditClip,
    registerCanvasAlignHandler,
    registerTextSizeHandler,
    resolveTextAnchorGeometry,
    updateTextClipsAnchor,
    alignCanvasSelection,
    isPlaying,
    playbackRate,
    setPlaybackRate,
    loopEnabled,
    workAreaInMs,
    workAreaOutMs,
    workArea,
    hasWorkArea,
    playbackLoopBounds,
    setLoopEnabled,
    toggleLoop,
    setWorkArea,
    setWorkAreaIn,
    setWorkAreaOut,
    clearWorkArea,
    duration,
    zoomScale,
    setMinimapZoom,
    fps,
    timeDisplayMode,
    snapEnabled,
    timelineToolMode,
    setTimelineToolMode,
    toggleRazorTool,
    rootMarkers,
    markers,
    beatMarkerCount,
    setFps,
    setTimeDisplayMode,
    cycleTimeDisplayMode,
    setSnapEnabled,
    toggleSnap,
    stepFrames,
    addMarker,
    parseMarkerTime,
    updateMarker,
    removeMarker,
    toggleMarkerAtCurrentTime,
    clearMarkers,
    generateBeatMarkers,
    detectBeatMarkersFromClip,
    isAudioClip,
    clearBeatMarkers,
    shotCutDialogOpen,
    writeCutMarkers,
    clearCutMarkers,
    seekToMarker,
    seekToAdjacentMarker,
    selectedClipId,
    selectedKeyframeId,
    selectedKeyframeChannel,
    selectedKeyframeKeys,
    expandedTrackChannels,
    autoKeyframe,
    cameraPreviewEnabled,
    setCameraPreviewEnabled,
    toggleCameraPreview,
    addTrack,
    removeTrack,
    addClip,
    canDrawPath,
    addPenPath,
    insertFreehandPath,
    addCameraClip,
    editCameraAtPlayhead,
    applyCameraMove,
    editDepthAtPlayhead,
    removeSubTrack,
    toggleSubTracksCollapsed,
    canAddCameraToTrack,
    trackLanes,
    isTrackLocked,
    canAddCameraForClip,
    addCameraForClip,
    removeClip,
    removeClipsByResourceId,
    splitTextClipToGroup,
    canToggleClipsDisabled,
    setClipsDisabled,
    setTrackLabelColor,
    setClipsLabelColor,
    selectClipsByLabelColor,
    toggleClipsDisabled,
    updateClip,
    searchTimelineMatches,
    replaceTimelineMatch,
    replaceAllTimelineMatches,
    batchUpdateResourceClips,
    syncClipStyleToUnlockedInstances,
    clearUnlockedStyleOverrides,
    shiftClipsStartTime,
    nudgeSelectionByFrames,
    alignClipsStartToPlayhead,
    updateAudioClipTiming,
    slipAudioClipSource,
    resetAudioClipTrim,
    setClipsEqualDuration,
    staggerClips,
    arrangeClipsToMarkers,
    quantizeClipsToMarkers,
    trimClip,
    rateStretchClip,
    canTrimClipStartToPlayhead,
    canTrimClipEndToPlayhead,
    canTrimClipsStartToPlayhead,
    canTrimClipsEndToPlayhead,
    trimClipsStartToPlayhead,
    trimClipsEndToPlayhead,
    trimSelectedClipsStartToPlayhead,
    trimSelectedClipsEndToPlayhead,
    moveClipToTrack,
    copyClipToTrack,
    canSplitClip,
    canSplitClips,
    splitClip,
    splitClips,
    splitClipsLeft,
    splitClipsRight,
    splitClipLeft,
    splitClipRight,
    setCurrentTime,
    playbackSeekRevision,
    moveSceneLayer,
    jumpToTimecode,
    setSelectedClip,
    locateAndSelectClip,
    setSelectedKeyframe,
    setSelectedKeyframeChannel,
    setAutoKeyframe,
    getTrackExpandedChannels,
    setTrackExpandedChannels,
    toggleTrackChannel,
    revealTrackAnimatedChannels,
    toggleTrackExpand,
    toggleTrackVisibility,
    toggleTrackMute,
    hasSoloAudio,
    hasSoloDanmu,
    isTrackAudible,
    isTrackEffectivelyVisible,
    clearTrackSolos,
    toggleTrackSolo,
    selectTrackClips,
    insertTrackRelative,
    duplicateTrack,
    canMoveTrack,
    moveTrack,
    moveTrackBy,
    toggleTrackLock,
    renameTrack
  };
});
