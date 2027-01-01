<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import { useElementSize, useStorage } from "@vueuse/core";
import { Camera, EyeOff, FolderOpen, Link2, Lock, Sparkles } from "lucide-vue-next";
import { ArrowDown, ArrowUp, Search, X } from "lucide-vue-next";
import TimeRuler from "./TimeRuler.vue";
import TimelineToolbar from "./timeline/TimelineToolbar.vue";
import InsertBlankDialog from "./timeline/InsertBlankDialog.vue";
import ScreenTransitionDialog from "@/components/dialogs/ScreenTransitionDialog.vue";
import TimelineMinimap from "./timeline/TimelineMinimap.vue";
import TimelineTrackHeaders from "./timeline/TimelineTrackHeaders.vue";
import TimelineTrackResizeHandle, { type TrackResize } from "./timeline/TimelineTrackResizeHandle.vue";
import { DEFAULT_TRACK_HEIGHT, readTrackHeights, saveTrackHeights } from "@/services/storage/trackHeights";
import TimelineClipFilmstrip from "./timeline/TimelineClipFilmstrip.vue";
import { DEFAULT_COORDINATE_REFERENCE } from "@/core/coordinates";
import { CLIP_FILMSTRIP_HEADER_HEIGHT, CLIP_FILMSTRIP_HEIGHT_THRESHOLD, isClipFilmstripExpanded } from "@/core/filmstrip";
import {
  collectTimelineSnapCandidates,
  collectRazorSplitClipIds,
  computeFitTimelineZoom,
  findMarqueeHitClipIds,
  findMarqueeHitKeyframes,
  formatTime,
  formatTimelineTime,
  getKeyframeToleranceMs,
  getMinClipDurationMs,
  isBeatMarker,
  isCutMarker,
  isManualMarker,
  isHorizontalTimelineWheelGesture,
  MAX_TIMELINE_ZOOM,
  MIN_TIMELINE_ZOOM,
  normalizeMarqueeRect,
  resolvePlayheadFollowScrollLeft,
  resolveTimelineSnap,
  roundTimelineMs,
  roundTimelineZoom,
  type TimelineMarqueeClipBox,
  type TimelineMarqueeKeyframeBox,
  type TimelineMarqueeRect
} from "@/core/timeline";
import { getItemName } from "@/utils/resourceUtils";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { useAudioStore } from "@/stores/audio";
import { useContextMenuStore } from "@/stores/contextMenu";
import { useTimelinePlayhead } from "@/composables/useTimelinePlayhead";
import { useAudioScrub } from "@/composables/useAudioScrub";
import { useTimelineInteractions } from "@/composables/useTimelineInteractions";
import { BASE_KEYFRAME_ID } from "@/core/keyframes";
import {
  findAdjacentChannelKeyframe,
  formatChannelKeyframeSummary,
  getClipChannelKeyframes,
  getClipKeyframeAdapter,
  isClipKeyframeable,
  isPropertyKeyframeChannel,
  SHORTCUT_CODE_TO_CHANNEL
} from "@/core/keyframeChannels";
import { getChannelDiamondClass, getTrackChannelLabel } from "@/utils/keyframeChannelUi";
import {
  buildParentClipLabelMap,
  getTrackEffectClips,
  getVisibleTrackLanes,
  isAudioTrackAudible,
  isDanmuTrackEffectivelyVisible
} from "@/core/timelineTracks";
import { draggedEffect, EFFECT_DRAG_TYPE, effectCatalog, loadEffects } from "@/effects/registry";
import { effectText, isDynamicEffect, isEffectEnabled, matchesEffect, type EffectInstance } from "@/core/effects";
import { runSplitAction } from "@/utils/splitAction";
import { editorShortcut } from "@/core/shortcuts";
import { useCommandLabels, usePanelCommands } from "@/composables/useEditorCommands";
import { isEditableEventTarget, isNavigationKeyReserved } from "@/utils/keyboard";
import { useHistoryNudge } from "@/composables/useProjectHistory";
import type {
  KeyframeChannelId,
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineMarker,
  TimelineSnapKind,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import AudioWaveform from "./audio/AudioWaveform.vue";
import AudioVolumeLine from "./audio/AudioVolumeLine.vue";
import { dBToLinear } from "@/utils/audio/audio-math";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { isWaveformView, type WaveformView } from "@/utils/audio/constants";

const { t, locale } = useI18n();

const props = defineProps<{ projectId: string }>();
const timelineStore = useTimelineStore();
const runNudge = useHistoryNudge();
const { shortcutText } = useCommandLabels();
const nudgeHint = computed(() => t("timeline.nudgeHint", {
  shortcut: shortcutText("nudgeFrame"), ten: shortcutText("nudgeTenFrames")
}));
const danmuStore = useDanmuStore();
const audioStore = useAudioStore();
const { triggerAudioScrub, stopScrub } = useAudioScrub();
const contextMenu = useContextMenuStore();

const insertBlankOpen = ref(false);
const timeEditResult = ref<ReturnType<typeof timelineStore.extractWorkArea> | null>(null);
const timeEditStatus = computed(() => {
  const result = timeEditResult.value;
  if (!result) return "";
  const messages: string[] = [];
  if (result.reason) messages.push(t(`timeline.ripple.${result.reason}`));
  if (result.skippedLockedTracks) messages.push(t("timeline.ripple.skipped", { n: result.skippedLockedTracks }));
  if (result.protectedGroups.length) messages.push(t("timeline.ripple.protected", {
    n: result.protectedGroups.length, names: result.protectedGroups.join(", ")
  }));
  return messages.join(" · ");
});

const timeActions = {
  "timeline.insertBlank": () => {
    timelineStore.isPlaying = false;
    insertBlankOpen.value = true;
  },
  "timeline.extract": () => { timeEditResult.value = timelineStore.extractWorkArea(); },
  "timeline.selectForward": () => { timeEditResult.value = timelineStore.selectClipsFromPlayhead("forward"); },
  "timeline.selectBackward": () => { timeEditResult.value = timelineStore.selectClipsFromPlayhead("backward"); }
};

const transitionTarget = ref<{ trackId: string | null } | null>(null);
function openTransition(trackId?: string | null) {
  if (timelineStore.effectScopeLocked || timelineStore.isTrackLocked(trackId)) return;
  timelineStore.isPlaying = false;
  transitionTarget.value = { trackId: trackId ?? null };
}

const isTimelineSearchOpen = ref(false);
const isTimelineReplaceOpen = ref(false);
const timelineSearchQuery = ref("");
const timelineReplaceText = ref("");
const timelineSearchCaseSensitive = ref(false);
const timelineSearchWholeWord = ref(false);
const timelineSearchScope = ref<"project" | "currentGroup">("project");
const timelineSearchIndex = ref(0);
const timelineSearchInputRef = ref<InstanceType<typeof Input> | null>(null);
const timelineReplaceInputRef = ref<InstanceType<typeof Input> | null>(null);
const timelineReplaceSummary = ref<{ replacedClips: number; replacedOccurrences: number; skippedLockedCount: number } | null>(null);
const timelineSearchReturnFocus = ref<HTMLElement | null>(null);

const timelineSearchMatches = computed(() =>
  timelineStore.searchTimelineMatches(timelineSearchQuery.value, {
    caseSensitive: timelineSearchCaseSensitive.value,
    wholeWord: timelineSearchWholeWord.value,
    scope: timelineSearchScope.value
  })
);
const activeTimelineSearchMatch = computed(() => timelineSearchMatches.value[timelineSearchIndex.value] ?? null);
const timelineSearchCountLabel = computed(() =>
  timelineSearchMatches.value.length > 0
    ? `${timelineSearchIndex.value + 1} / ${timelineSearchMatches.value.length}`
    : "0 / 0"
);
const timelineSearchClipIds = computed(() => new Set(timelineSearchMatches.value.map((match) => match.clipId)));

const openTimelineSearch = (expandReplace = false) => {
  timelineSearchReturnFocus.value = timelineContentRef.value;
  isTimelineSearchOpen.value = true;
  if (expandReplace) isTimelineReplaceOpen.value = true;
  void nextTick(() => {
    const input = expandReplace ? timelineReplaceInputRef.value : timelineSearchInputRef.value;
    input?.focus();
    input?.select();
  });
};

const closeTimelineSearch = () => {
  isTimelineSearchOpen.value = false;
  isTimelineReplaceOpen.value = false;
  timelineReplaceSummary.value = null;
  const returnFocus = timelineSearchReturnFocus.value;
  timelineSearchReturnFocus.value = null;
  if (!isUnmounted && returnFocus?.isConnected) {
    returnFocus.focus({ preventScroll: true });
  }
};

const scrollSearchMatchIntoView = (clipId: string) => {
  const container = timelineContentRef.value;
  if (!container) return;
  const target = [...container.querySelectorAll<HTMLElement>("[data-clip-id]")].find(
    (element) => element.dataset.clipId === clipId
  );
  target?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
};

const navigateTimelineSearch = (delta: 1 | -1) => {
  const matches = timelineSearchMatches.value;
  if (matches.length === 0) return;
  timelineSearchIndex.value = (timelineSearchIndex.value + delta + matches.length) % matches.length;
  const match = matches[timelineSearchIndex.value];
  if (!match) return;
  timelineStore.locateAndSelectClip(match.clipId);
  if (match.keyframeId) {
    timelineStore.setSelectedKeyframeChannel("style");
    timelineStore.setSelectedKeyframe(match.keyframeId);
  }
  timelineStore.setCurrentTime(Math.max(0, match.globalStartTimeMs - timelineStore.activeGroupOffsetMs));
  void nextTick(() => scrollSearchMatchIntoView(match.clipId));
};

const replaceCurrentTimelineSearchMatch = () => {
  const match = activeTimelineSearchMatch.value;
  if (!match || !match.replaceable || match.locked) return;
  timelineReplaceSummary.value = timelineStore.replaceTimelineMatch(
    match,
    timelineSearchQuery.value,
    timelineReplaceText.value,
    { caseSensitive: timelineSearchCaseSensitive.value, wholeWord: timelineSearchWholeWord.value }
  );
  navigateTimelineSearch(1);
};

const handleTimelineReplaceKeydown = (event: KeyboardEvent) => {
  if ((event.ctrlKey || event.metaKey) && event.altKey) {
    replaceAllTimelineSearchMatches();
    return;
  }
  replaceCurrentTimelineSearchMatch();
};

const replaceAllTimelineSearchMatches = () => {
  timelineReplaceSummary.value = timelineStore.replaceAllTimelineMatches(
    timelineSearchQuery.value,
    timelineReplaceText.value,
    {
      caseSensitive: timelineSearchCaseSensitive.value,
      wholeWord: timelineSearchWholeWord.value,
      scope: timelineSearchScope.value
    }
  );
  timelineSearchIndex.value = 0;
};

watch(timelineSearchMatches, (matches) => {
  if (timelineSearchIndex.value >= matches.length) timelineSearchIndex.value = Math.max(0, matches.length - 1);
});

const editingGroupId = ref<string | null>(null);
const editingGroupName = ref("");
const renameTrackId = ref<string | null>(null);
const renameTrackName = ref("");
const renameTrackError = ref("");
const renameTrackInputRef = ref<InstanceType<typeof Input> | null>(null);
const isAttributePasteDialogOpen = ref(false);
const attributePasteOptions = reactive({ transform: true, style: true, keyframes: true, effects: true });
const openAttributePasteDialog = () => {
  if (!timelineStore.hasAttributeClipboard()) return;
  isAttributePasteDialogOpen.value = true;
};
const confirmAttributePaste = () => {
  timelineStore.pasteClipAttributes(timelineStore.selectedClipIds, { ...attributePasteOptions });
  isAttributePasteDialogOpen.value = false;
};
watch(() => timelineStore.attributePasteRequest, openAttributePasteDialog);
const editingMarkerId = ref<string | null>(null);
const editingMarkerLabel = ref("");
const editingMarkerTime = ref("");
const editingMarkerError = ref("");
const markerEditInputRef = ref<InstanceType<typeof Input> | null>(null);
const isMarkerEditDialogOpen = computed({
  get: () => editingMarkerId.value !== null,
  set: (open: boolean) => {
    if (!open) {
      editingMarkerId.value = null;
      editingMarkerError.value = "";
    }
  }
});
const isRenameTrackDialogOpen = computed({
  get: () => renameTrackId.value !== null,
  set: (open: boolean) => {
    if (!open) {
      renameTrackId.value = null;
      renameTrackError.value = "";
    }
  }
});

const openRenameTrackDialog = (trackId: string) => {
  const track = timelineStore.trackLanes.find(item => item.id === trackId);
  if (!track) return;
  renameTrackId.value = track.id;
  renameTrackName.value = track.name;
  renameTrackError.value = "";
  nextTick(() => {
    renameTrackInputRef.value?.focus();
    renameTrackInputRef.value?.select();
  });
};

const confirmRenameTrack = () => {
  if (!renameTrackId.value) return;
  const trimmed = renameTrackName.value.trim();
  if (!trimmed) {
    renameTrackError.value = t("timeline.track.renameRequired");
    return;
  }
  timelineStore.renameTrack(renameTrackId.value, trimmed);
  isRenameTrackDialogOpen.value = false;
};

const editingMarker = computed(() =>
  editingMarkerId.value ? timelineStore.markers.find(marker => marker.id === editingMarkerId.value) ?? null : null
);

const beginMarkerEdit = (marker: TimelineMarker | string) => {
  const target = typeof marker === "string"
    ? timelineStore.markers.find(item => item.id === marker) ?? null
    : marker;
  if (!target) return;
  editingMarkerId.value = target.id;
  editingMarkerLabel.value = target.label && isManualMarker(target) ? target.label : "";
  editingMarkerTime.value = formatTimelineTime(target.timeMs, {
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps
  });
  editingMarkerError.value = "";
  nextTick(() => {
    markerEditInputRef.value?.focus();
    markerEditInputRef.value?.select();
  });
};

const confirmMarkerEdit = () => {
  const markerId = editingMarkerId.value;
  if (!markerId) return;
  const nextTimeMs = timelineStore.parseMarkerTime(markerId, editingMarkerTime.value);
  if (nextTimeMs === null) {
    editingMarkerError.value = t("timeline.markers.invalidTime");
    return;
  }
  const updated = timelineStore.updateMarker(markerId, {
    timeMs: nextTimeMs,
    label: editingMarkerLabel.value
  });
  if (!updated) {
    editingMarkerError.value = t("timeline.markers.editUnavailable");
    return;
  }
  isMarkerEditDialogOpen.value = false;
};
const timelineContentRef = ref<HTMLElement | null>(null);
const trackHeadersRef = ref<InstanceType<typeof TimelineTrackHeaders> | null>(null);
const scrollLeft = ref(0);
const isPlayheadFollowSuppressed = ref(false);
const followEnabled = ref(true);
let programmaticScrollTargetLeft: number | null = null;
let programmaticScrollTimer: number | null = null;
let pendingProgrammaticScrollCount = 0;
let verticalWheelJitterUntil = 0;
let isUnmounted = false;
const trackHeights = ref(readTrackHeights(props.projectId));
const heightPreview = ref<{ id: string; height: number; all: boolean } | null>(null);
watch(() => props.projectId, id => {
  heightPreview.value = null;
  trackHeights.value = readTrackHeights(id);
});
const getTrackHeight = (trackId: string) => {
  const draft = heightPreview.value;
  if (draft && (draft.all || draft.id === trackId)) return draft.height;
  return trackHeights.value.get(trackId) ?? DEFAULT_TRACK_HEIGHT;
};

/** 子轨道 ID → 所属普通轨道。 */
const laneParents = computed(
  () => new Map(timelineStore.tracks.flatMap(track => (track.subTracks ?? []).map(sub => [sub.id, track] as const)))
);
/** 右侧行与左侧轨道头保持相同顺序：普通轨道后紧跟其未折叠的子轨道。 */
const visibleLanes = computed(() => getVisibleTrackLanes(timelineStore.tracks));
const isLaneVisible = (track: TimelineTrack) =>
  isDanmuTrackEffectivelyVisible(timelineStore.tracks, track) && laneParents.value.get(track.id)?.visible !== false;

const danmuById = computed(() => new Map(danmuStore.danmus.map(item => [item.id, item])));
const audioById = computed(() => new Map(audioStore.audioResources.map(resource => [resource.id, resource])));
const clipLaneById = computed(() => {
  const map = new Map<string, { clip: TimelineClip; track: TimelineTrack }>();
  for (const track of timelineStore.trackLanes) {
    for (const clip of track.clips) {
      map.set(clip.id, { clip, track });
    }
  }
  return map;
});
const trackLockMap = computed(() => {
  const map = new Map<string, boolean>();
  for (const track of timelineStore.tracks) {
    const parentLocked = timelineStore.effectScopeLocked || Boolean(track.locked);
    map.set(track.id, parentLocked);
    for (const sub of track.subTracks ?? []) {
      map.set(sub.id, parentLocked || Boolean(sub.locked));
    }
  }
  return map;
});
const isTrackLocked = (trackId: string | null | undefined): boolean => {
  if (!trackId) return false;
  return trackLockMap.value.get(trackId) ?? timelineStore.isTrackLocked(trackId);
};

const applyHeight = (height: number, id?: string) => {
  for (const track of timelineStore.trackLanes) {
    if (id !== undefined && track.id !== id) continue;
    trackHeights.value.delete(track.id);
    if (height !== DEFAULT_TRACK_HEIGHT) trackHeights.value.set(track.id, height);
  }
  saveTrackHeights(props.projectId, trackHeights.value, timelineStore.rootTracks);
};
const resizeTrack = (id: string, { height, shiftKey, phase }: TrackResize) => {
  heightPreview.value = phase === "preview" ? { id, height, all: shiftKey } : null;
  if (phase === "commit") applyHeight(height, shiftKey ? undefined : id);
};
const collapseChannels = () => {
  for (const track of timelineStore.trackLanes) {
    if (track.expanded) timelineStore.setTrackExpandedChannels(track.id, []);
  }
};

const filmstripCanvasSize = computed(() => timelineStore.canvasReferenceSize ?? DEFAULT_COORDINATE_REFERENCE);

const isClipFilmstripMode = (track: TimelineTrack, clip: TimelineClip) =>
  isClipFilmstripExpanded(getTrackHeight(track.id)) && clip.kind !== "camera" && !isAudioClip(clip);

const getDisplayClipDurationMs = (clip: TimelineClip) =>
  isResizingClip.value && resizingClipId.value === clip.id ? tempState.duration : clip.duration;

const getDisplayClipTimeOffsetMs = (clip: TimelineClip) =>
  isResizingClip.value && resizingClipId.value === clip.id && resizingHandle.value === "left"
    ? tempState.startTime - initialResizeStartTime.value
    : 0;

const TIMELINE_END_PADDING_MS = 10000;

const minimapDraftZoom = ref<number | null>(null);
const viewZoom = computed(() => minimapDraftZoom.value ?? timelineStore.zoomScale);
const pixelsPerSecond = computed(() => viewZoom.value * 2);
const { width: timelineViewportWidth } = useElementSize(timelineContentRef);
const minimapResourceType = (id: string) => audioById.value.has(id) ? "audio" : danmuById.value.get(id)?.type;

// 完整参考视频可能长于弹幕。让最后一个切点可以滚入视口，不改变工程时长或播放终点。
const rulerEndMs = computed(() => timelineStore.markers.reduce(
  (end, marker) => isCutMarker(marker) ? Math.max(end, marker.timeMs) : end,
  timelineStore.duration
));
const viewDuration = computed(() => rulerEndMs.value > 0 ? rulerEndMs.value + TIMELINE_END_PADDING_MS : 0);
const totalWidth = computed(() => {
  const contentWidth = (viewDuration.value / 1000) * pixelsPerSecond.value;
  return Math.max(timelineViewportWidth.value, contentWidth, 1);
});

const visibleMarkerGuides = computed(() => {
  const pps = pixelsPerSecond.value;
  if (pps <= 0) return [];
  const viewportWidth = timelineViewportWidth.value || 1600;
  const minLeft = scrollLeft.value - 16;
  const maxLeft = scrollLeft.value + viewportWidth + 16;
  return timelineStore.markers
    .map(marker => ({
      id: marker.id,
      leftPx: (marker.timeMs / 1000) * pps,
      isBeat: isBeatMarker(marker),
      isCut: isCutMarker(marker)
    }))
    .filter(guide => guide.leftPx >= minLeft && guide.leftPx <= maxLeft);
});

const markerSnapCandidates = computed(() =>
  collectTimelineSnapCandidates({
    tracks: timelineStore.tracks,
    markers: timelineStore.markers,
    playheadTimeMs: timelineStore.currentTime,
    maxTimeMs: timelineStore.duration
  })
);

const inferTrackTypeFromClips = (track: TimelineTrack): TimelineTrackType | null => {
  if (track.clips.length === 0) return null;
  const audios = audioById.value;
  return track.clips.some(clip => clip.kind === "resource" && audios.has(clip.resourceId)) ? "audio" : "danmu";
};

const getTrackType = (track: TimelineTrack): TimelineTrackType | null => {
  return track.type ?? inferTrackTypeFromClips(track);
};

const getClipTimelineType = (clip: TimelineClip): TimelineTrackType => {
  const sourceTrack = clipLaneById.value.get(clip.id)?.track;
  if (sourceTrack?.type) return sourceTrack.type;

  return clip.kind === "resource" && audioById.value.has(clip.resourceId) ? "audio" : "danmu";
};

const {
  isDraggingPlayhead,
  playheadSnapKind,
  playheadSnapText,
  playheadTooltipStyle,
  playheadStyle,
  rulerPlayheadStyle,
  updateTime,
  startDragPlayhead,
  stopDragPlayhead
} = useTimelinePlayhead({
  tracks: computed(() => timelineStore.tracks),
  duration: computed(() => timelineStore.duration),
  currentTime: computed(() => timelineStore.currentTime),
  pixelsPerSecond,
  scrollLeft,
  timelineContentRef,
  setCurrentTime: timeMs => timelineStore.setCurrentTime(timeMs),
  onScrub: triggerAudioScrub,
  onDragEnd: stopScrub,
  onDragStart: () => {
    stopScrub();
    if (timelineStore.isPlaying) {
      timelineStore.isPlaying = false;
    }
  },
  translate: key => t(key),
  markers: computed(() => timelineStore.markers),
  mode: computed(() => timelineStore.timeDisplayMode),
  fps: computed(() => timelineStore.fps),
  snapEnabled: computed(() => timelineStore.snapEnabled)
});

const {
  tempState,
  tooltipPosition,
  interactionSnapKind,
  isDraggingClip,
  originalClipTrackId,
  dragTargetTrackId,
  dragTargetGroupId,
  isAltDragCopy,
  draggedClip,
  isResizingClip,
  isRateStretchingClip,
  resizingClipId,
  resizingHandle,
  initialResizeStartTime,
  initialResizeDuration,
  isDraggingKeyframe,
  draggedKeyframeCount,
  isAltStretchingKeyframes,
  keyframeDragDeltaMs,
  keyframeStretchRatio,
  tempKeyframeTime,
  getTrackIdAtPoint,
  canDropDraggedClipIntoGroup,
  canDropDraggedClipOnTrack,
  isDragTargetTrack,
  isInvalidDragTargetTrack,
  isDraggedClipLeavingTrack,
  getClipDisplayStartMs: getDisplayClipStartMs,
  getClipStyle,
  getDragGhostClipStyle,
  consumeSuppressedClipClick,
  startDragClip,
  startResizeClip,
  selectKeyframeMarker,
  getKeyframeMarkerStyle,
  getEffectSpanPreview,
  startDragKeyframe,
  cancelAllInteractions
} = useTimelineInteractions({
  timelineStore,
  danmuStore,
  audioStore,
  pixelsPerSecond,
  editingGroupId,
  getTrackType,
  getClipTimelineType
});

const beginGroupRename = (clip: TimelineClip) => {
  if (clip.kind !== "group" || isTrackLocked(clip.trackId)) return;
  editingGroupName.value = clip.name ?? "";
  editingGroupId.value = clip.id;
  nextTick(() => {
    const input = timelineContentRef.value?.querySelector<HTMLInputElement>("[data-ui='group-rename']");
    input?.focus();
    input?.select();
  });
};

const finishGroupRename = () => {
  if (editingGroupId.value && editingGroupName.value.trim()) {
    timelineStore.updateClip(editingGroupId.value, { name: editingGroupName.value.trim() });
  }
  editingGroupId.value = null;
};

const TIMELINE_CLIP_THEME: Record<string, { backgroundColor: string; borderColor: string }> = {
  text: { backgroundColor: "var(--clip-text)", borderColor: "var(--clip-text-border)" },
  button: { backgroundColor: "var(--clip-button)", borderColor: "var(--clip-button-border)" },
  path: { backgroundColor: "var(--clip-path)", borderColor: "var(--clip-path-border)" },
  audio: { backgroundColor: "var(--clip-audio)", borderColor: "var(--clip-audio-border)" },
  camera: { backgroundColor: "var(--clip-camera)", borderColor: "var(--clip-camera-border)" },
  default: { backgroundColor: "var(--clip-path)", borderColor: "var(--clip-path-border)" }
};

const getClipThemeStyle = (clip: TimelineClip, track: TimelineTrack) => {
  const label = clip.labelColor ?? track.labelColor;
  if (label) return {
    backgroundColor: `var(--clip-label-${label})`,
    borderColor: `var(--clip-label-${label}-border)`,
    borderLeftWidth: clip.labelColor ? "2px" : undefined
  };
  if (clip.kind === "group") return { backgroundColor: "var(--clip-group)", borderColor: "var(--clip-group-border)" };
  if (clip.kind === "camera") return TIMELINE_CLIP_THEME.camera!;
  const isAudio = audioById.value.has(clip.resourceId);
  const type = isAudio ? "audio" : (danmuById.value.get(clip.resourceId)?.type ?? "default");
  return TIMELINE_CLIP_THEME[type] ?? TIMELINE_CLIP_THEME.default;
};

const handleContextMenu = (e: MouseEvent, type: "track" | "clip" | "background", data?: any) => {
  e.preventDefault();
  e.stopPropagation();

  if (type === "track") {
    contextMenu.show(e, laneParents.value.has(data) ? "subtrack-header" : "track-header", { id: data });
  } else if (type === "clip") {
    if (!timelineStore.selectedClipIds.includes(data.id)) timelineStore.setSelectedClip(data.id);
    // 音频片段使用独立的右键菜单（不包含"查看详情"等弹幕专属功能）
    const menuId =
      data.kind === "group"
        ? "timeline-group-clip"
        : data.kind === "camera"
          ? "timeline-camera-clip"
          : isAudioClip(data)
            ? "timeline-audio-clip"
            : "timeline-clip";
    contextMenu.show(e, menuId, data, { "group.rename": () => beginGroupRename(data) });
  } else {
    // 背景右键：检测光标所在轨道和对应时间点
    const trackId = getTrackIdAtPoint(e);
    const rect = timelineContentRef.value!.getBoundingClientRect();
    const clickX = e.clientX - rect.left + scrollLeft.value;
    const clickTime = Math.max(0, (clickX / pixelsPerSecond.value) * 1000);
    contextMenu.show(e, "timeline-bg", { trackId, time: clickTime }, {
      "timeline.transition": () => openTransition(trackId)
    });
  }
};

const clearProgrammaticScrollGuard = () => {
  programmaticScrollTargetLeft = null;
  if (programmaticScrollTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(programmaticScrollTimer);
    programmaticScrollTimer = null;
  }
};

const setProgrammaticScrollLeft = (container: HTMLElement, nextLeft: number) => {
  if (isUnmounted) return;
  const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
  const clampedLeft = Math.max(0, Math.min(nextLeft, maxScrollLeft));
  clearProgrammaticScrollGuard();
  if (Math.abs(container.scrollLeft - clampedLeft) >= 0.5) {
    container.scrollLeft = clampedLeft;
  }
  programmaticScrollTargetLeft = container.scrollLeft;
  scrollLeft.value = container.scrollLeft;
  if (minimapDraftZoom.value === null) timelineStore.timelineScroll = { left: container.scrollLeft, top: container.scrollTop };
  if (typeof window !== "undefined") {
    programmaticScrollTimer = window.setTimeout(() => {
      programmaticScrollTargetLeft = null;
      programmaticScrollTimer = null;
    }, 120);
  }
};

const followPlayheadIfNeeded = () => {
  if (!followEnabled.value || isUnmounted || !timelineStore.isPlaying || isPlayheadFollowSuppressed.value || isDraggingPlayhead.value) return;
  const container = timelineContentRef.value;
  if (!container) return;
  const nextScrollLeft = resolvePlayheadFollowScrollLeft({
    playheadTimeMs: timelineStore.currentTime,
    pixelsPerSecond: pixelsPerSecond.value,
    scrollLeft: container.scrollLeft,
    viewportWidthPx: container.clientWidth,
    contentWidthPx: container.scrollWidth
  });
  if (nextScrollLeft === null) return;
  setProgrammaticScrollLeft(container, nextScrollLeft);
};

const handleScroll = (e: Event) => {
  const target = e.target as HTMLElement;
  const nextLeft = target.scrollLeft;
  if (minimapDraftZoom.value !== null) {
    scrollLeft.value = nextLeft;
    trackHeadersRef.value?.setScrollTop(target.scrollTop);
    return;
  }
  if (pendingProgrammaticScrollCount > 0) {
    scrollLeft.value = nextLeft;
    timelineStore.timelineScroll = { left: nextLeft, top: target.scrollTop };
    trackHeadersRef.value?.setScrollTop(target.scrollTop);
    effectTrackMenu.value = null;
    return;
  }
  const deltaFromProgrammatic =
    programmaticScrollTargetLeft !== null ? Math.abs(nextLeft - programmaticScrollTargetLeft) : Infinity;
  if (deltaFromProgrammatic <= 2) {
    clearProgrammaticScrollGuard();
  } else {
    clearProgrammaticScrollGuard();
    const scrollDelta = Math.abs(nextLeft - scrollLeft.value);
    const isVerticalWheelJitter =
      typeof performance !== "undefined" &&
      performance.now() < verticalWheelJitterUntil &&
      scrollDelta <= 12;
    if (timelineStore.isPlaying && scrollDelta > 1 && !isVerticalWheelJitter) {
      isPlayheadFollowSuppressed.value = true;
    }
  }
  scrollLeft.value = nextLeft;
  timelineStore.timelineScroll = { left: nextLeft, top: target.scrollTop };
  trackHeadersRef.value?.setScrollTop(target.scrollTop);
  effectTrackMenu.value = null;
};

// Keyboard focus can scroll the header list independently of the timeline.
const handleTrackHeaderScroll = (scrollTop: number) => {
  const content = timelineContentRef.value;
  if (!content || content.scrollTop === scrollTop) return;
  content.scrollTop = scrollTop;
  trackHeadersRef.value?.setScrollTop(content.scrollTop);
};

// 缩放控制：常规缩放保持 Playhead 在视口中的横向位置不变；适配全长时将 scrollLeft 归零。
const setTimelineZoom = async (nextZoom: number, options: { anchor?: "playhead" | "start"; temporary?: boolean } = {}) => {
  if (isUnmounted) return;
  const revision = timelineStore.navigationRevision;
  const anchor = options.anchor ?? "playhead";
  const previousPixelsPerSecond = pixelsPerSecond.value;
  const currentScrollLeft = timelineContentRef.value?.scrollLeft ?? scrollLeft.value;
  const playheadOffset = (timelineStore.currentTime / 1000) * previousPixelsPerSecond - currentScrollLeft;
  const clampedZoom = roundTimelineZoom(Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, nextZoom)));
  const zoomChanged = clampedZoom !== timelineStore.zoomScale;

  pendingProgrammaticScrollCount += 1;
  try {
    // 普通缩放即使恰好等于导览条的临时倍率，也要恢复原有的工程倍率语义。
    if (options.temporary) timelineStore.setMinimapZoom(clampedZoom);
    else timelineStore.zoomScale = clampedZoom;
    if (zoomChanged) await nextTick();

    if (isUnmounted || revision !== timelineStore.navigationRevision) return;
    const container = timelineContentRef.value;
    if (!container) return;

    if (anchor === "start") {
      setProgrammaticScrollLeft(container, 0);
      return;
    }

    if (!zoomChanged) return;
    const nextScrollLeft = (timelineStore.currentTime / 1000) * pixelsPerSecond.value - playheadOffset;
    setProgrammaticScrollLeft(container, nextScrollLeft);
  } finally {
    pendingProgrammaticScrollCount = Math.max(0, pendingProgrammaticScrollCount - 1);
  }
};

const getZoomStep = (currentZoom: number, direction: 1 | -1) => {
  if (direction > 0) {
    if (currentZoom >= 200) return 40;
    if (currentZoom >= 100) return 20;
    if (currentZoom >= 10) return 10;
    if (currentZoom >= 2) return 2;
    return 0.5;
  }
  if (currentZoom > 200) return 40;
  if (currentZoom > 100) return 20;
  if (currentZoom > 10) return 10;
  if (currentZoom > 2) return 2;
  return 0.5;
};

const zoomIn = () => {
  void setTimelineZoom(timelineStore.zoomScale + getZoomStep(timelineStore.zoomScale, 1));
};

const zoomOut = () => {
  void setTimelineZoom(timelineStore.zoomScale - getZoomStep(timelineStore.zoomScale, -1));
};

const applyMinimapView = async (zoom: number, left: number, final: boolean) => {
  const revision = timelineStore.navigationRevision;
  if (timelineStore.isPlaying) isPlayheadFollowSuppressed.value = true;
  minimapDraftZoom.value = final ? null : zoom;
  if (final && zoom !== timelineStore.zoomScale) timelineStore.setMinimapZoom(zoom);
  await nextTick();
  if (revision === timelineStore.navigationRevision && timelineContentRef.value) {
    setProgrammaticScrollLeft(timelineContentRef.value, left);
  }
};

const zoomToFit = (fromMinimap = false) => {
  const viewportWidth = timelineContentRef.value?.clientWidth || timelineViewportWidth.value;
  const fitZoom = computeFitTimelineZoom(timelineStore.duration, viewportWidth, {
    tracks: timelineStore.tracks
  });
  isPlayheadFollowSuppressed.value = false;
  void setTimelineZoom(fitZoom, { anchor: "start", temporary: fromMinimap });
};

const handleTimelineWheel = (event: WheelEvent) => {
  if (!event.ctrlKey && !event.metaKey) {
    if (timelineStore.isPlaying) {
      if (isHorizontalTimelineWheelGesture(event.deltaX, event.deltaY, event.shiftKey)) {
        verticalWheelJitterUntil = 0;
        isPlayheadFollowSuppressed.value = true;
      } else if (Math.abs(event.deltaY) > 0 && Math.abs(event.deltaX) > 0 && typeof performance !== "undefined") {
        verticalWheelJitterUntil = performance.now() + 160;
      }
    }
    return;
  }
  event.preventDefault();
  const direction: 1 | -1 = event.deltaY < 0 ? 1 : -1;
  void setTimelineZoom(timelineStore.zoomScale + direction * getZoomStep(timelineStore.zoomScale, direction));
};

const formatActiveTime = (timeMs: number) =>
  formatTimelineTime(timeMs, {
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps
  });

const getSnapKindLabel = (kind: TimelineSnapKind | null) => {
  if (!kind) return "";
  if (kind === "playhead") return t("timeline.snap.playhead");
  if (kind === "marker") return t("timeline.snap.marker");
  if (kind === "clipStart") return t("timeline.snap.clipStart");
  if (kind === "clipEnd") return t("timeline.snap.clipEnd");
  if (kind === "keyframe") return t("timeline.snap.keyframe");
  return t("timeline.snap.frame");
};

const currentTimeDisplay = computed(() => formatActiveTime(timelineStore.currentTime));

const effectHoverId = ref<string | null>(null);
const effectDropError = ref("");
const effectTrackMenu = ref<{ trackId: string; x: number; y: number } | null>(null);
const effectDragMode = ref<"move" | "left" | "right" | null>(null);
const effectDragClipId = ref<string | null>(null);
const effectDragId = ref<string | null>(null);
const effectDragStartX = ref(0);
const effectDragInitialSpan = ref<[number, number]>([0, 0]);
const effectDragSpan = ref<[number, number]>([0, 0]);

const getEffectTitle = (effect: EffectInstance) => {
  const plugin = effectCatalog.value?.plugins.find(item => matchesEffect(item, effect));
  return plugin ? effectText(plugin.title, locale.value) : effect.pluginId;
};

const getEffectSpan = (effect: EffectInstance): [number, number] =>
  effectDragId.value === effect.id ? effectDragSpan.value : effect.span;

const EFFECT_SPAN_MIN_WIDTH_PX = 18;

const getEffectSpanStyle = (clip: TimelineClip, effect: EffectInstance) => {
  const [start, end] = getEffectSpanPreview(clip, effect.id, getEffectSpan(effect));
  const safeDuration = Math.max(1, getDisplayClipDurationMs(clip));
  const leftPercent = (start / safeDuration) * 100;
  const widthPercent = ((end - start) / safeDuration) * 100;
  return {
    left: `max(0px, min(${leftPercent}%, calc(100% - ${EFFECT_SPAN_MIN_WIDTH_PX}px)))`,
    width: `${widthPercent}%`,
    minWidth: `${EFFECT_SPAN_MIN_WIDTH_PX}px`,
    maxWidth: "100%"
  };
};

/** 只在区间足够宽时显示名称，避免短特效里挤出一两个字。 */
const getEffectSpanLabel = (clip: TimelineClip, effect: EffectInstance) => {
  const [start, end] = getEffectSpanPreview(clip, effect.id, getEffectSpan(effect));
  const displayDuration = getDisplayClipDurationMs(clip);
  const widthPx = ((end - start) / Math.max(1, displayDuration)) * (displayDuration / 1000) * pixelsPerSecond.value;
  return widthPx >= 48 ? getEffectTitle(effect) : "";
};

const isEditingEffect = (clip: TimelineClip, effect: EffectInstance) =>
  timelineStore.editingEffect?.clip.id === clip.id && timelineStore.editingEffect.effect.id === effect.id;

const selectEffect = (clip: TimelineClip, effect: EffectInstance, trackId = clip.trackId) => {
  timelineStore.selectClipEffect(clip.id, effect.id);
  timelineStore.setSelectedKeyframeChannel("effects");
  if (!isClipFilmstripExpanded(getTrackHeight(trackId))) {
    const current = timelineStore.getTrackExpandedChannels(trackId);
    if (!current.includes("effects")) {
      timelineStore.setTrackExpandedChannels(trackId, [...current, "effects"]);
    }
  }
  effectTrackMenu.value = null;
};

const handleEffectMouseDown = (e: MouseEvent, track: TimelineTrack, clip: TimelineClip, effect: EffectInstance) => {
  if (!isTrackLocked(track.id) && isDynamicEffect(effect)) {
    startDragEffect(e, clip, effect, "move");
    return;
  }
  selectEffect(clip, effect, track.id);
};

const getTrackEffectCount = (track: TimelineTrack) =>
  getTrackEffectClips(track).reduce(
    (count, clip) => count + (clip.effects?.filter(effect => isEffectEnabled(effect)).length ?? 0),
    0
  );

const getEnabledClipEffects = (clip: TimelineClip): EffectInstance[] =>
  clip.kind === "resource" ? (clip.effects ?? []).filter(effect => isEffectEnabled(effect)) : [];

const isActiveTrackEffect = (track: TimelineTrack, clip: TimelineClip, effect: EffectInstance) =>
  timelineStore.isActiveTrackEffect(track, clip, effect);

const getVisibleClipEffects = (track: TimelineTrack, clip: TimelineClip): EffectInstance[] =>
  timelineStore.getVisibleClipEffects(track, clip);
const getDisabledClipEffects = (clip: TimelineClip): EffectInstance[] =>
  clip.kind === "resource" ? (clip.effects ?? []).filter(effect => !isEffectEnabled(effect)) : [];

const hasAnyTrackEffects = computed(() =>
  timelineStore.trackLanes.some(track => getTrackEffectCount(track) > 0)
);

// 打开已包含特效的工程时时间轴可能早于特效库/属性栏挂载，需主动加载插件目录以显示本地化名称。
watch(
  hasAnyTrackEffects,
  hasEffects => {
    if (hasEffects) void loadEffects();
  },
  { immediate: true }
);

const trackEffectMenuTrack = computed(
  () => timelineStore.trackLanes.find(track => track.id === effectTrackMenu.value?.trackId) ?? null
);

const toggleTrackEffectMenu = (event: MouseEvent, track: TimelineTrack) => {
  if (getTrackEffectCount(track) === 0) return;
  if (effectTrackMenu.value?.trackId === track.id) {
    effectTrackMenu.value = null;
    return;
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  effectTrackMenu.value = {
    trackId: track.id,
    x: rect.right + 8,
    y: Math.max(8, Math.min(rect.top - 4, window.innerHeight - 260))
  };
};

let effectDragRafId: number | null = null;
let pendingEffectDragEvent: MouseEvent | null = null;

const cancelPendingEffectDragFrame = () => {
  pendingEffectDragEvent = null;
  if (effectDragRafId !== null) {
    cancelAnimationFrame(effectDragRafId);
    effectDragRafId = null;
  }
};

const applyDragEffect = (e: MouseEvent) => {
  if (!effectDragMode.value || !effectDragClipId.value || !effectDragId.value) return;
  const clip = clipLaneById.value.get(effectDragClipId.value)?.clip;
  if (!clip || clip.kind !== "resource") return;
  const deltaMs = ((e.clientX - effectDragStartX.value) / pixelsPerSecond.value) * 1000;
  const [initialStart, initialEnd] = effectDragInitialSpan.value;
  const minDuration = Math.min(getMinClipDurationMs(timelineStore.fps), clip.duration);
  let start = initialStart;
  let end = initialEnd;
  if (effectDragMode.value === "move") {
    const duration = initialEnd - initialStart;
    start = Math.max(0, Math.min(clip.duration - duration, initialStart + deltaMs));
    end = start + duration;
  } else if (effectDragMode.value === "left") {
    start = Math.max(0, Math.min(initialEnd - minDuration, initialStart + deltaMs));
  } else {
    end = Math.min(clip.duration, Math.max(initialStart + minDuration, initialEnd + deltaMs));
  }
  effectDragSpan.value = [roundTimelineMs(start), roundTimelineMs(end)];
};

const startDragEffect = (e: MouseEvent, clip: TimelineClip, effect: EffectInstance, mode: "move" | "left" | "right") => {
  const ownerTrack = clipLaneById.value.get(clip.id)?.track;
  if (
    clip.kind !== "resource" ||
    !isDynamicEffect(effect) ||
    isTrackLocked(ownerTrack?.id)
  ) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  cancelPendingEffectDragFrame();
  selectEffect(clip, effect);
  effectDragMode.value = mode;
  effectDragClipId.value = clip.id;
  effectDragId.value = effect.id;
  effectDragStartX.value = e.clientX;
  effectDragInitialSpan.value = [...effect.span];
  effectDragSpan.value = [...effect.span];
  document.body.style.cursor = mode === "move" ? "grabbing" : mode === "left" ? "w-resize" : "e-resize";
  window.addEventListener("mousemove", onDragEffect);
  window.addEventListener("mouseup", stopDragEffect);
};

const onDragEffect = (e: MouseEvent) => {
  if (!effectDragMode.value || !effectDragClipId.value || !effectDragId.value) return;
  pendingEffectDragEvent = e;
  if (effectDragRafId === null) {
    effectDragRafId = requestAnimationFrame(() => {
      effectDragRafId = null;
      const next = pendingEffectDragEvent;
      pendingEffectDragEvent = null;
      if (next) applyDragEffect(next);
    });
  }
};

const stopDragEffect = () => {
  if (pendingEffectDragEvent) {
    const last = pendingEffectDragEvent;
    cancelPendingEffectDragFrame();
    applyDragEffect(last);
  } else {
    cancelPendingEffectDragFrame();
  }
  const hasChanged =
    effectDragSpan.value[0] !== effectDragInitialSpan.value[0] ||
    effectDragSpan.value[1] !== effectDragInitialSpan.value[1];
  if (effectDragClipId.value && effectDragId.value && hasChanged) {
    try {
      timelineStore.updateEffectSpan(effectDragClipId.value, effectDragId.value, effectDragSpan.value);
      effectDropError.value = "";
    } catch (error) {
      effectDropError.value = error instanceof Error ? error.message : String(error);
    }
  }
  effectDragMode.value = null;
  effectDragClipId.value = null;
  effectDragId.value = null;
  document.body.style.cursor = "";
  window.removeEventListener("mousemove", onDragEffect);
  window.removeEventListener("mouseup", stopDragEffect);
};

const handleDocumentMouseDown = (e: MouseEvent) => {
  if (!(e.target as HTMLElement).closest("[data-effect-menu]")) effectTrackMenu.value = null;
};

watch(draggedEffect, plugin => {
  effectHoverId.value = null;
  if (plugin) effectDropError.value = "";
});

const isEffectDrag = (event: DragEvent) => event.dataTransfer?.types.includes(EFFECT_DRAG_TYPE);

function trackDragOver(event: DragEvent) {
  event.preventDefault();
  if (isEffectDrag(event) && event.dataTransfer) {
    effectHoverId.value = null;
    event.dataTransfer.dropEffect = "none";
  }
}

const selectedClipIdSet = computed(() => new Set(timelineStore.selectedClipIds));

const compatibleEffectDropClipIds = computed(() => {
  const plugin = draggedEffect.value;
  const compatible = new Set<string>();
  if (!plugin || timelineStore.effectScopeLocked) return compatible;
  for (const [clipId, { clip, track }] of clipLaneById.value) {
    if (clip.kind !== "resource" || track.type === "audio" || isTrackLocked(track.id)) continue;
    const resource = danmuById.value.get(clip.resourceId);
    if (resource && plugin.targets.includes(resource.type)) {
      compatible.add(clipId);
    }
  }
  return compatible;
});

const hasCompatibleSelectedEffectTarget = computed(() => {
  if (compatibleEffectDropClipIds.value.size === 0) return false;
  for (const selectedId of timelineStore.selectedClipIds) {
    if (compatibleEffectDropClipIds.value.has(selectedId)) return true;
  }
  return false;
});

function isBatchEffectDropTarget(id: string) {
  return selectedClipIdSet.value.size > 1 && selectedClipIdSet.value.has(id);
}

function isEffectHoverClip(id: string) {
  const hoverId = effectHoverId.value;
  if (!hoverId) return false;
  if (isBatchEffectDropTarget(hoverId)) {
    return selectedClipIdSet.value.has(id) && compatibleEffectDropClipIds.value.has(id);
  }
  return hoverId === id;
}

function clipDragOver(event: DragEvent, id: string) {
  if (!isEffectDrag(event) || !event.dataTransfer) return;
  event.stopPropagation();
  event.preventDefault();
  const compatible = isBatchEffectDropTarget(id)
    ? hasCompatibleSelectedEffectTarget.value
    : compatibleEffectDropClipIds.value.has(id);
  effectHoverId.value = compatible ? id : null;
  event.dataTransfer.dropEffect = compatible ? "copy" : "none";
}

function dropEffect(event: DragEvent, id: string) {
  if (!isEffectDrag(event)) return;
  event.preventDefault();
  event.stopPropagation();
  effectHoverId.value = null;
  const pluginId = event.dataTransfer?.getData(EFFECT_DRAG_TYPE);
  const plugin = effectCatalog.value?.plugins.find(item => item.id === pluginId);
  if (!plugin) return;
  try {
    if (isBatchEffectDropTarget(id)) {
      timelineStore.attachEffectToClips(timelineStore.selectedClipIds, plugin);
    } else {
      timelineStore.attachEffect(id, plugin);
    }
  } catch (error) {
    effectDropError.value = error instanceof Error ? error.message : String(error);
  }
}

const handleDrop = (event: DragEvent, trackId: string) => {
  const data = event.dataTransfer?.getData("application/json");
  if (data && timelineContentRef.value) {
    try {
      const item = JSON.parse(data);
      const rect = timelineContentRef.value.getBoundingClientRect();
      const relativeX = event.clientX - rect.left + scrollLeft.value;
      const rawTimeMs = Math.max(0, (relativeX / pixelsPerSecond.value) * 1000);
      const snapped = resolveTimelineSnap(rawTimeMs, {
        candidates: collectTimelineSnapCandidates({
          tracks: timelineStore.tracks,
          markers: timelineStore.markers,
          playheadTimeMs: timelineStore.currentTime
        }),
        pixelsPerSecond: pixelsPerSecond.value,
        mode: timelineStore.timeDisplayMode,
        fps: timelineStore.fps,
        snapEnabled: timelineStore.snapEnabled,
        disableSnap: event.shiftKey
      });
      timelineStore.addClip(item, trackId, snapped.timeMs);
    } catch (e) {
      console.error("解析拖拽数据失败", e);
    }
  }
};

const parentClipLabels = computed(() =>
  buildParentClipLabelMap(timelineStore.rootTracks, danmuStore.danmus)
);

const getClipName = (clip: TimelineClip) => {
  if (clip.kind === "camera") return clip.name || t("camera.badge");
  const danmu = clip.kind === "resource" ? danmuById.value.get(clip.resourceId) : undefined;
  if (danmu) {
    return getItemName(danmu);
  }
  return clip.name || t("common.unknown");
};

const getCameraScopeBadge = (clip: TimelineClip) => {
  if (clip.kind !== "camera") return "";
  const scope = clip.scope ?? "track";
  if (scope === "track") return t("camera.scope.badgeTrack");
  if (scope === "targets") return t("camera.scope.badgeTargets", { n: clip.targetClipIds?.length ?? 0 });
  return t("camera.scope.badgeComposition");
};

const getChannelLabel = (track: TimelineTrack, channel: KeyframeChannelId) =>
  getTrackChannelLabel(track, channel, t);

const getActiveClipForTrack = (track: TimelineTrack): TimelineClip | null => {
  if (timelineStore.selectedClipId) {
    const selected = track.clips.find(clip => clip.id === timelineStore.selectedClipId && isClipKeyframeable(clip));
    if (selected) return selected;
  }
  const atPlayhead = track.clips.find(
    clip =>
      isClipKeyframeable(clip) &&
      timelineStore.currentTime >= clip.startTime &&
      timelineStore.currentTime <= clip.startTime + clip.duration
  );
  if (atPlayhead) return atPlayhead;
  return track.clips.find(clip => isClipKeyframeable(clip)) ?? null;
};

const canEditTrackChannel = (track: TimelineTrack) =>
  !isTrackLocked(track.id) && Boolean(getActiveClipForTrack(track));

const isChannelKeyframeActiveAtPlayhead = (track: TimelineTrack, channel: PropertyKeyframeChannelId) => {
  const clip = getActiveClipForTrack(track);
  const adapter = clip ? getClipKeyframeAdapter(clip) : null;
  if (!clip || !adapter) return false;
  const localTime = timelineStore.currentTime - clip.startTime;
  const tolerance = getKeyframeToleranceMs(timelineStore.fps);
  const baseTime = adapter.getBaseTimeMs(clip);
  if (Math.abs(localTime - baseTime) <= tolerance) return true;
  return getClipChannelKeyframes(clip, channel).some(keyframe => Math.abs(keyframe.timeMs - localTime) <= tolerance);
};

const canSeekChannelKeyframe = (track: TimelineTrack, channel: PropertyKeyframeChannelId, direction: -1 | 1) => {
  const clip = getActiveClipForTrack(track);
  if (!clip) return false;
  return Boolean(
    findAdjacentChannelKeyframe(
      clip,
      channel,
      timelineStore.currentTime - clip.startTime,
      direction,
      getKeyframeToleranceMs(timelineStore.fps)
    )
  );
};

const handleFocusChannel = (trackId: string, channel: KeyframeChannelId) => {
  const track = timelineStore.trackLanes.find(item => item.id === trackId);
  const clip = track ? getActiveClipForTrack(track) : null;
  if (clip) {
    if (timelineStore.selectedClipId !== clip.id) {
      timelineStore.setSelectedClip(clip.id);
    }
  } else {
    timelineStore.selectTrack(trackId);
  }
  timelineStore.setSelectedKeyframeChannel(channel);
};

const handleToggleChannelKeyframe = (trackId: string, channel: PropertyKeyframeChannelId) => {
  const track = timelineStore.trackLanes.find(item => item.id === trackId);
  const clip = track ? getActiveClipForTrack(track) : null;
  if (!clip) return;
  timelineStore.toggleChannelKeyframeAtTime(clip.id, channel);
};

const handleSeekChannelKeyframe = (trackId: string, channel: PropertyKeyframeChannelId, direction: -1 | 1) => {
  const track = timelineStore.trackLanes.find(item => item.id === trackId);
  const clip = track ? getActiveClipForTrack(track) : null;
  if (!clip) return;
  timelineStore.seekAdjacentChannelKeyframe(clip.id, channel, direction);
};

const getClipChannelKeyframeMarkers = (clip: TimelineClip, channel: PropertyKeyframeChannelId) => {
  const adapter = getClipKeyframeAdapter(clip);
  if (!adapter) return [];
  const baseTimeMs = adapter.getBaseTimeMs(clip);
  const channelKeyframes = getClipChannelKeyframes(clip, channel);
  const rawMarkers = [
    {
      id: BASE_KEYFRAME_ID,
      timeMs: baseTimeMs,
      isBase: true,
      isOutOfBounds: baseTimeMs < 0 || baseTimeMs > clip.duration,
      label: t("common.keyframeBase"),
      summary: ""
    },
    ...channelKeyframes.map((keyframe, index) => ({
      id: keyframe.id,
      timeMs: keyframe.timeMs,
      isBase: false,
      isOutOfBounds: keyframe.timeMs < 0 || keyframe.timeMs > clip.duration,
      label: t("common.keyframeLabel", { n: index + 2 }),
      summary: formatChannelKeyframeSummary(keyframe.properties, clip, channel)
    }))
  ];
  return rawMarkers.filter(marker => clip.startTime + marker.timeMs >= 0);
};

const selectedKeyframeKeySet = computed(
  () =>
    new Set(
      timelineStore.selectedKeyframeKeys.map(
        item => `${item.clipId}::${item.keyframeId}::${item.channel}`
      )
    )
);

const isChannelKeyframeSelected = (clip: TimelineClip, keyframeId: string, channel: PropertyKeyframeChannelId) => {
  if (selectedKeyframeKeySet.value.size > 0) {
    return selectedKeyframeKeySet.value.has(`${clip.id}::${keyframeId}::${channel}`);
  }
  return (
    timelineStore.selectedClipId === clip.id &&
    timelineStore.selectedKeyframeId === keyframeId &&
    (!timelineStore.selectedKeyframeChannel || timelineStore.selectedKeyframeChannel === channel)
  );
};

const formatSignedLocalTime = (timeMs: number) =>
  `${timeMs < 0 ? "-" : ""}${formatActiveTime(Math.abs(timeMs))}`;

const formatSignedDelta = (deltaMs: number) =>
  `${deltaMs >= 0 ? "+" : "-"}${formatActiveTime(Math.abs(deltaMs))}`;

const getChannelMarkerTooltip = (
  track: TimelineTrack,
  channel: PropertyKeyframeChannelId,
  marker: { label: string; timeMs: number; summary: string }
) => {
  const timeText = `${marker.timeMs < 0 ? "-" : ""}${formatActiveTime(Math.abs(marker.timeMs))}`;
  const base = `${getChannelLabel(track, channel)} · ${marker.label} · ${timeText}`;
  return marker.summary ? `${base} · ${marker.summary}` : base;
};

/** 双击关键帧 → 将播放头定位到关键帧所在时间 */
const handleKeyframeDblClick = (clip: TimelineClip, marker: { timeMs: number }) => {
  const absoluteTime = Math.max(0, clip.startTime + marker.timeMs);
  timelineStore.setCurrentTime(absoluteTime);
};

const handleRulerClick = (timeMs: number, shiftKey = false) => {
  updateTime(timeMs, shiftKey);
};

const handleRulerContextMenu = (event: MouseEvent, timeMs: number) => {
  event.preventDefault();
  event.stopPropagation();
  contextMenu.show(event, "timeline-ruler", {
    timeMs: Math.min(Math.max(0, timeMs), timelineStore.duration)
  }, timeActions);
};

const handleMarkerUpdate = (markerId: string, timeMs: number) => {
  timelineStore.updateMarker(markerId, { timeMs });
};

const handleMarkerContextMenu = (event: MouseEvent, marker: TimelineMarker) => {
  contextMenu.show(event, "timeline-marker", marker, {
    "marker.edit": () => beginMarkerEdit(marker),
    "marker.seek": () => timelineStore.seekToMarker(marker.timeMs),
    "marker.delete": () => timelineStore.removeMarker(marker.id)
  });
};

const marqueeRect = ref<TimelineMarqueeRect | null>(null);
let suppressTimelineMarqueeClick = false;
let suppressTimelineMarqueeClickTimer: number | null = null;
let cleanupTimelineMarquee: (() => void) | null = null;

const clearTimelineMarqueeClickSuppression = () => {
  if (suppressTimelineMarqueeClickTimer !== null) {
    window.clearTimeout(suppressTimelineMarqueeClickTimer);
    suppressTimelineMarqueeClickTimer = null;
  }
  suppressTimelineMarqueeClick = false;
};

const cancelTimelineMarquee = () => {
  cleanupTimelineMarquee?.();
  cleanupTimelineMarquee = null;
  marqueeRect.value = null;
};

const startTimelineMarquee = (e: MouseEvent) => {
  if (e.button !== 0 || isDraggingPlayhead.value || timelineStore.timelineToolMode === "razor") return;
  const target = e.target instanceof Element ? e.target : null;
  if (
    target?.closest(
      "[data-clip-id], [data-keyframe-id], [data-channel-keyframe], [data-effect-bar], [data-effect-id], [data-volume-line], button, input, textarea, select"
    )
  ) {
    return;
  }
  const container = timelineContentRef.value;
  if (!container) return;

  cancelTimelineMarquee();
  const containerRect = container.getBoundingClientRect();
  const startClientX = e.clientX;
  const startClientY = e.clientY;
  const startContentX = startClientX - containerRect.left + container.scrollLeft;
  const startContentY = startClientY - containerRect.top + container.scrollTop;
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  const baseSelectedIds = [...timelineStore.selectedClipIds];
  const baseSelectedKeyframes = [...timelineStore.selectedKeyframeKeys];
  const channelElement = target?.closest<HTMLElement>("[data-timeline-channel]");
  const marqueeChannel = channelElement?.dataset.timelineChannel ?? null;
  const keyframeMarquee = Boolean(marqueeChannel && isPropertyKeyframeChannel(marqueeChannel as KeyframeChannelId));
  const prevUserSelect = document.body.style.userSelect;
  let active = false;
  let rafId: number | null = null;
  let pendingClientX = startClientX;
  let pendingClientY = startClientY;
  let clipBoxes: TimelineMarqueeClipBox[] = [];
  let keyframeBoxes: TimelineMarqueeKeyframeBox[] = [];
  let lastSelectionKey = keyframeMarquee
    ? baseSelectedKeyframes.map(item => `${item.clipId}::${item.keyframeId}::${item.channel}`).join("\0")
    : baseSelectedIds.join("\0");

  const snapshotClipBoxes = (): TimelineMarqueeClipBox[] => {
    const curRect = container.getBoundingClientRect();
    const curScrollLeft = container.scrollLeft;
    const curScrollTop = container.scrollTop;
    const elements = container.querySelectorAll<HTMLElement>("[data-clip-id]");
    const boxes: TimelineMarqueeClipBox[] = [];
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]!;
      const clipId = el.dataset.clipId;
      if (!clipId) continue;
      const box = el.getBoundingClientRect();
      boxes.push({
        clipId,
        left: box.left - curRect.left + curScrollLeft,
        top: box.top - curRect.top + curScrollTop,
        right: box.right - curRect.left + curScrollLeft,
        bottom: box.bottom - curRect.top + curScrollTop
      });
    }
    return boxes;
  };

  const snapshotKeyframeBoxes = (): TimelineMarqueeKeyframeBox[] => {
    const curRect = container.getBoundingClientRect();
    const curScrollLeft = container.scrollLeft;
    const curScrollTop = container.scrollTop;
    const elements = container.querySelectorAll<HTMLElement>("[data-keyframe-marker]");
    const boxes: TimelineMarqueeKeyframeBox[] = [];
    for (const el of elements) {
      if (el.dataset.keyframeBase === "true") continue;
      const clipId = el.dataset.keyframeClipId;
      const keyframeId = el.dataset.keyframeId;
      const channel = el.dataset.keyframeChannel;
      if (!clipId || !keyframeId || !channel || el.closest("[data-track-locked='true']")) continue;
      const box = el.getBoundingClientRect();
      boxes.push({
        clipId,
        keyframeId,
        channel: channel as PropertyKeyframeChannelId,
        left: box.left - curRect.left + curScrollLeft,
        top: box.top - curRect.top + curScrollTop,
        right: box.right - curRect.left + curScrollLeft,
        bottom: box.bottom - curRect.top + curScrollTop
      });
    }
    return boxes;
  };

  const applyMarqueeAt = (clientX: number, clientY: number) => {
    const curRect = container.getBoundingClientRect();
    const endContentX = Math.max(0, clientX - curRect.left + container.scrollLeft);
    const endContentY = Math.max(0, clientY - curRect.top + container.scrollTop);
    const nextRect = normalizeMarqueeRect(startContentX, startContentY, endContentX, endContentY);
    marqueeRect.value = nextRect;
    if (keyframeMarquee) {
      const hitKeys = findMarqueeHitKeyframes(nextRect, keyframeBoxes);
      const nextKeys = additive
        ? [...baseSelectedKeyframes, ...hitKeys]
        : hitKeys;
      const nextKey = nextKeys.map(item => `${item.clipId}::${item.keyframeId}::${item.channel}`).join("\0");
      if (nextKey === lastSelectionKey) return;
      lastSelectionKey = nextKey;
      timelineStore.setSelectedKeyframeKeys(nextKeys);
      return;
    }
    const hitIds = findMarqueeHitClipIds(nextRect, clipBoxes);
    const nextIds = additive ? Array.from(new Set([...baseSelectedIds, ...hitIds])) : hitIds;
    const nextKey = nextIds.join("\0");
    if (nextKey === lastSelectionKey) return;
    lastSelectionKey = nextKey;
    if (nextIds.length > 0) {
      timelineStore.setSelectedClips(nextIds);
    } else {
      timelineStore.setSelectedClip(null);
      danmuStore.select(null);
    }
  };

  const cancelPendingRaf = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const onMouseMove = (moveEvent: MouseEvent) => {
    const dx = moveEvent.clientX - startClientX;
    const dy = moveEvent.clientY - startClientY;
    if (!active && Math.max(Math.abs(dx), Math.abs(dy)) <= 4) return;
    if (!active) {
      active = true;
      document.body.style.userSelect = "none";
      if (keyframeMarquee) keyframeBoxes = snapshotKeyframeBoxes();
      else clipBoxes = snapshotClipBoxes();
    }
    pendingClientX = moveEvent.clientX;
    pendingClientY = moveEvent.clientY;
    if (rafId === null) {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!active) return;
        applyMarqueeAt(pendingClientX, pendingClientY);
      });
    }
  };

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== "Escape") return;
    const wasActive = active;
    cancelTimelineMarquee();
    if (wasActive) {
      if (keyframeMarquee) {
        timelineStore.setSelectedClips(baseSelectedIds, baseSelectedIds[0] ?? null);
        timelineStore.setSelectedKeyframeKeys(baseSelectedKeyframes);
      } else if (baseSelectedIds.length > 0) timelineStore.setSelectedClips(baseSelectedIds);
      else timelineStore.setSelectedClip(null);
    }
  };

  const onMouseUp = (upEvent: MouseEvent) => {
    cancelPendingRaf();
    const wasActive = active;
    if (wasActive) {
      applyMarqueeAt(upEvent.clientX, upEvent.clientY);
    }
    cancelTimelineMarquee();
    if (!wasActive) return;

    clearTimelineMarqueeClickSuppression();
    suppressTimelineMarqueeClick = true;
    suppressTimelineMarqueeClickTimer = window.setTimeout(() => {
      suppressTimelineMarqueeClickTimer = null;
      suppressTimelineMarqueeClick = false;
    }, 0);
  };

  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", cancelTimelineMarquee);
  cleanupTimelineMarquee = () => {
    cancelPendingRaf();
    if (active) {
      document.body.style.userSelect = prevUserSelect;
    }
    active = false;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", cancelTimelineMarquee);
  };
};

// Clip and marquee drags prevent the browser's default mousedown focus change.
// Release the input before editing the timeline so undo and nudging target the project.
const focusTimelineOnMouseDown = (event: MouseEvent) => {
  if (event.button !== 0 || isEditableEventTarget(event.target, "button, [role='slider'], [role='combobox']")) return;
  if (isEditableEventTarget(document.activeElement)) timelineContentRef.value?.focus({ preventScroll: true });
};

const handleTimelineClick = (e: MouseEvent) => {
  if (suppressTimelineMarqueeClick) {
    clearTimelineMarqueeClickSuppression();
    return;
  }
  if (isDraggingPlayhead.value || consumeSuppressedClipClick()) return;

  if (timelineStore.timelineToolMode === "razor") {
    // Razor splitting is only initiated by a clip click. Background clicks must
    // remain inert, including Alt-click, so an empty lane never becomes an
    // accidental across-track split target.
    e.preventDefault();
    return;
  }

  const rect = timelineContentRef.value!.getBoundingClientRect();
  const clickX = e.clientX - rect.left + scrollLeft.value;
  const time = Math.max(0, (clickX / pixelsPerSecond.value) * 1000);

  updateTime(time, e.shiftKey);

  timelineStore.setSelectedClip(null);
  danmuStore.select(null);
};

const handleClipClickOrRazor = (clip: TimelineClip, e: MouseEvent) => {
  if (timelineStore.timelineToolMode !== "razor") {
    handleClipClick(clip, e);
    return;
  }
  const rect = timelineContentRef.value?.getBoundingClientRect();
  if (!rect || clip.kind === "group") return;
  const rawTime = Math.max(0, ((e.clientX - rect.left + scrollLeft.value) / pixelsPerSecond.value) * 1000);
  const snapped = resolveTimelineSnap(rawTime, {
    candidates: markerSnapCandidates.value,
    pixelsPerSecond: pixelsPerSecond.value,
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps,
    snapEnabled: timelineStore.snapEnabled,
    disableSnap: e.shiftKey
  });
  const clipIds = collectRazorSplitClipIds(
    (e.altKey ? timelineStore.trackLanes : [{ id: clip.trackId, clips: [clip] }]).flatMap(track =>
      track.clips.map(item => ({
        id: item.id,
        kind: item.kind,
        startTime: item.startTime,
        duration: item.duration,
        trackId: track.id,
        locked: isTrackLocked(track.id)
      }))
    ),
    snapped.timeMs,
    e.altKey ? { acrossTracks: true } : { hitClipId: clip.id }
  );
  if (clipIds.length > 0) runSplitAction(() => timelineStore.splitClips(clipIds, snapped.timeMs));
  e.preventDefault();
};

const handleClipClick = (clip: TimelineClip, e: MouseEvent) => {
  if (consumeSuppressedClipClick()) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) {
    timelineStore.toggleClipSelection(clip.id);
    return;
  }
  timelineStore.setSelectedClip(clip.id);
};

const resolveShortcutTargetTrackId = (): string | null => {
  if (timelineStore.selectedClipId) {
    const ownerTrack = timelineStore.trackLanes.find(track =>
      track.clips.some(clip => clip.id === timelineStore.selectedClipId)
    );
    if (ownerTrack) return ownerTrack.id;
  }
  if (timelineStore.selectedTrackId) return timelineStore.selectedTrackId;
  return null;
};

const hasSelectedNonBaseKeyframe = (): boolean =>
  (timelineStore.selectedKeyframeKeys.length > 0 ||
    (Boolean(timelineStore.selectedKeyframeId) &&
      timelineStore.selectedKeyframeId !== BASE_KEYFRAME_ID));

const buildKeyframeMenuCallbacks = (
  clipId: string,
  channel: PropertyKeyframeChannelId,
  localTimeMs?: number
) => ({
  "keyframe.paste": () => {
    const res = timelineStore.pasteKeyframesFromClipboard(clipId, localTimeMs);
    if (res.conflict) {
      effectDropError.value = t("timeline.keyframesEasingConflict");
    } else if (res.keyframes.length > 0) {
      effectDropError.value = "";
    }
  },
  "keyframe.reverse": () => {
    const res = timelineStore.reverseKeyframesWithDetail({ clipId, channel });
    if (res.conflict) {
      effectDropError.value = t("properties.animation.reverseConflict");
    } else if (res.reversed) {
      effectDropError.value = "";
    }
  }
});

const handleKeyframeContextMenu = (
  event: MouseEvent,
  track: TimelineTrack,
  clip: TimelineClip,
  marker: { id: string; timeMs: number; isBase: boolean },
  channel: PropertyKeyframeChannelId
) => {
  event.preventDefault();
  event.stopPropagation();
  if (!marker.isBase && !isChannelKeyframeSelected(clip, marker.id, channel)) {
    timelineStore.selectChannelKeyframe(clip.id, marker.id, channel);
  } else if (marker.isBase && timelineStore.selectedClipId !== clip.id) {
    timelineStore.selectChannelKeyframe(clip.id, BASE_KEYFRAME_ID, channel);
  }
  contextMenu.show(
    event,
    "timeline-keyframe",
    {
      trackId: track.id,
      clipId: clip.id,
      keyframeId: marker.id,
      channel,
      isBase: marker.isBase,
      localTimeMs: marker.timeMs
    },
    buildKeyframeMenuCallbacks(clip.id, channel, marker.timeMs)
  );
};

const handleChannelLaneContextMenu = (
  event: MouseEvent,
  track: TimelineTrack,
  channel: PropertyKeyframeChannelId
) => {
  event.preventDefault();
  event.stopPropagation();
  const container = timelineContentRef.value;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  const clickX = event.clientX - rect.left + scrollLeft.value;
  const timelineTimeMs = Math.max(0, (clickX / pixelsPerSecond.value) * 1000);

  const keyframeableClips = track.clips.filter(isClipKeyframeable);
  const targetClip =
    keyframeableClips.find(clip => timelineTimeMs >= clip.startTime && timelineTimeMs <= clip.startTime + clip.duration) ??
    keyframeableClips.find(clip => clip.id === timelineStore.selectedClipId) ??
    keyframeableClips[0] ??
    null;
  if (!targetClip) return;

  const localTimeMs = timelineTimeMs - targetClip.startTime;
  contextMenu.show(
    event,
    "timeline-keyframe",
    {
      trackId: track.id,
      clipId: targetClip.id,
      channel,
      isBase: true,
      localTimeMs
    },
    buildKeyframeMenuCallbacks(targetClip.id, channel, localTimeMs)
  );
};

const selectAllClips = () => {
  const ids = timelineStore.trackLanes.flatMap(track => track.clips.map(clip => clip.id));
  if (ids.length) timelineStore.setSelectedClips(ids);
  else timelineStore.setSelectedClip(null);
};
const splitSelection = () => runSplitAction(() => timelineStore.splitClips(timelineStore.selectedClipIds));
const scopeReason = () => timelineStore.effectScopeLocked ? t("commands.locked") : "";
const hasEditableSelection = computed(() => {
  const ids = new Set(timelineStore.selectedClipIds);
  return ids.size > 0 && timelineStore.trackLanes.some(track =>
    !isTrackLocked(track.id) && track.clips.some(clip => ids.has(clip.id))
  );
});
const selectionReason = () => scopeReason() || (hasEditableSelection.value ? "" : t("commands.needSelection"));
const durationReason = () => timelineStore.duration > 0 ? "" : t("commands.needClips");
const areaReason = () => timelineStore.hasWorkArea ? "" : t("commands.needArea");
const loop = { run: timelineStore.toggleLoop, checked: () => timelineStore.loopEnabled };
usePanelCommands({
  newTrack: {
    run: () => {
      const id = timelineStore.addTrack();
      if (id) timelineStore.selectTrack(id);
    },
    reason: scopeReason
  },
  trackCamera: {
    run: () => timelineStore.addCameraClip({ trackId: timelineStore.selectedTrackId ?? undefined }),
    reason: () => scopeReason() || (timelineStore.canAddCameraToTrack(timelineStore.selectedTrackId) ? "" : t("commands.needTrack"))
  },
  clipCamera: {
    run: () => timelineStore.addCameraForClip(timelineStore.selectedClipId),
    reason: () => scopeReason() || (timelineStore.selectedClipIds.length === 1 && timelineStore.canAddCameraForClip(timelineStore.selectedClipId)
      ? "" : t("commands.needTarget"))
  },
  loop,
  areaLoop: { ...loop, reason: areaReason, checked: () => timelineStore.hasWorkArea && timelineStore.loopEnabled },
  areaIn: { run: timelineStore.setWorkAreaIn, reason: durationReason },
  areaOut: { run: timelineStore.setWorkAreaOut, reason: durationReason },
  areaClear: { run: timelineStore.clearWorkArea, reason: () =>
    timelineStore.workAreaInMs === null && timelineStore.workAreaOutMs === null ? t("commands.needArea") : "" },
  marker: { run: timelineStore.toggleMarkerAtCurrentTime },
  fitTimeline: { run: zoomToFit },
  snap: { run: timelineStore.toggleSnap, checked: () => timelineStore.snapEnabled },
  follow: {
    run: () => {
      followEnabled.value = !followEnabled.value;
      isPlayheadFollowSuppressed.value = false;
      followPlayheadIfNeeded();
    },
    checked: () => followEnabled.value
  },
  autoKeyframe: { run: () => timelineStore.setAutoKeyframe(!timelineStore.autoKeyframe), checked: () => timelineStore.autoKeyframe },
  split: {
    run: splitSelection,
    reason: () => selectionReason() || (timelineStore.canSplitClips(timelineStore.selectedClipIds) ? "" : t("commands.needPlayhead"))
  },
  trimStart: {
    run: timelineStore.trimSelectedClipsStartToPlayhead,
    reason: () => selectionReason() || (timelineStore.canTrimClipsStartToPlayhead() ? "" : t("commands.needPlayhead"))
  },
  trimEnd: {
    run: timelineStore.trimSelectedClipsEndToPlayhead,
    reason: () => selectionReason() || (timelineStore.canTrimClipsEndToPlayhead() ? "" : t("commands.needPlayhead"))
  },
  group: { run: timelineStore.createGroup, reason: () => scopeReason() || (timelineStore.canCreateGroup() ? "" : t("commands.needDanmu")) },
  ungroup: { run: timelineStore.ungroupClip, reason: () => scopeReason() || (timelineStore.canUngroupClip() ? "" : t("commands.needGroup")) },
  duplicate: { run: timelineStore.duplicateSelectedClips, reason: selectionReason },
  ripple: {
    run: timelineStore.rippleRemoveSelectedClips,
    reason: () => scopeReason() || (timelineStore.canRippleRemoveSelectedClips() ? "" : t("commands.needSelection"))
  },
  selectAll: { run: selectAllClips, reason: () => timelineStore.trackLanes.some(track => track.clips.length) ? "" : t("commands.needClips") }
});

const handleKeyDown = (e: KeyboardEvent) => {
  if (e.isComposing || document.querySelector("[role='dialog']")) return;
  const shortcut = editorShortcut(e);
  if (shortcut === "selectForward" || shortcut === "selectBackward") {
    if (isNavigationKeyReserved(e) || contextMenu.visible || insertBlankOpen.value) return;
    // 自定义浮层不是 Reka Dialog，打开后焦点可能仍在时间轴或预览栏的触发按钮上。
    if (document.querySelector(".timebase-popover, .marker-popover, .preview-reference-popover, .preview-menu")) return;
    e.preventDefault();
    if (!e.repeat) timeActions[`timeline.${shortcut}`]();
    return;
  }
  if (shortcut === "nudgeFrame" || shortcut === "nudgeTenFrames") {
    if (isNavigationKeyReserved(e) || !timelineStore.selectedClipIds.length) return;
    e.preventDefault();
    if (isDraggingClip.value || isResizingClip.value || isDraggingKeyframe.value || isDraggingPlayhead.value) return;
    const frames = (e.code === "ArrowLeft" ? -1 : 1) * (shortcut === "nudgeTenFrames" ? 10 : 1);
    runNudge("timeline", () => timelineStore.nudgeSelectionByFrames(frames));
    return;
  }
  if (shortcut === "find") {
    e.preventDefault();
    if (!e.repeat) openTimelineSearch(false);
    return;
  }
  if (shortcut === "replace") {
    e.preventDefault();
    if (!e.repeat) openTimelineSearch(true);
    return;
  }
  if (e.key === "Escape" && isTimelineSearchOpen.value) {
    e.preventDefault();
    closeTimelineSearch();
    return;
  }
  if (!e.defaultPrevented && isTimelineSearchOpen.value && e.key === "Enter") {
    if (e.target === timelineSearchInputRef.value?.el) {
      e.preventDefault();
      navigateTimelineSearch(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.target === timelineReplaceInputRef.value?.el) {
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && e.altKey) replaceAllTimelineSearchMatches();
      else replaceCurrentTimelineSearchMatch();
      return;
    }
  }
  if (
    isEditableEventTarget(document.activeElement, "[role='slider'], [role='dialog']") ||
    isEditableEventTarget(e.target, "[role='slider'], [role='dialog']")
  ) {
    return;
  }
  if (shortcut === "scrub" && !isNavigationKeyReserved(e)) {
    e.preventDefault();
    if (!e.repeat) audioStore.toggleScrub();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (shortcut === "copyStyle" && !e.repeat) {
      if (timelineStore.selectedClipId) {
        e.preventDefault();
        timelineStore.copyClipAttributes(timelineStore.selectedClipId);
      }
      return;
    }
    if (shortcut === "pasteStyle" && !e.repeat) {
      if (timelineStore.hasAttributeClipboard()) {
        e.preventDefault();
        timelineStore.requestAttributePaste();
      }
      return;
    }
    // 全选当前作用域全部片段：Ctrl/Cmd+A（输入框与弹窗焦点已在入口豁免）
    if (shortcut === "selectAll") {
      e.preventDefault();
      if (!e.repeat) selectAllClips();
      return;
    }
    // 编组 / 解组：Ctrl/Cmd+G / Ctrl/Cmd+Shift+G
    if (shortcut === "group" || shortcut === "ungroup") {
      e.preventDefault();
      if (!e.repeat) {
        if (shortcut === "ungroup") timelineStore.ungroupClip();
        else timelineStore.createGroup();
      }
      return;
    }
    // AE 风格拆分片段快捷键：Ctrl/Cmd + Shift + D（释放单键 S 给 AE 缩放关键帧通道）
    if (shortcut === "split" && !e.repeat) {
      if (timelineStore.canSplitClips(timelineStore.selectedClipIds)) {
        e.preventDefault();
        splitSelection();
      }
      return;
    }
    // 复刻选中片段：Ctrl/Cmd + D（拦截浏览器添加书签弹窗）
    if (shortcut === "duplicate") {
      e.preventDefault();
      if (!e.repeat && timelineStore.selectedClipIds.length > 0) {
        timelineStore.duplicateSelectedClips();
      }
      return;
    }
    // 复制：优先复制选中的非基态关键帧（支持通道多选），否则复制选中片段（有文本选区时放行原生复制）
    if (shortcut === "copy" && !e.repeat) {
      if (window.getSelection?.()?.toString()) return;
      if (hasSelectedNonBaseKeyframe() && timelineStore.copySelectedKeyframeToClipboard()) {
        e.preventDefault();
        return;
      }
      if (timelineStore.selectedClipIds.length > 0 && timelineStore.copyClipsToClipboard()) {
        e.preventDefault();
        return;
      }
      return;
    }
    // 剪切：优先剪切选中的非基态关键帧（支持通道级剥离），否则剪切选中片段
    if (shortcut === "cut" && !e.repeat) {
      if (hasSelectedNonBaseKeyframe()) {
        e.preventDefault();
        timelineStore.cutSelectedKeyframeToClipboard();
        return;
      }
      if (timelineStore.selectedClipIds.length > 0) {
        e.preventDefault();
        timelineStore.cutClips();
        return;
      }
      return;
    }
    // 粘贴：根据最近剪贴板类型粘贴单/多选关键帧到播放头，或粘贴片段到匹配轨道的播放头时刻
    if (shortcut === "paste" && !e.repeat) {
      if (timelineStore.clipboardKind === "keyframe" && timelineStore.hasClipboardKeyframe()) {
        if (timelineStore.selectedClipIds.length === 1 && timelineStore.selectedClipId) {
          e.preventDefault();
          const res = timelineStore.pasteKeyframesFromClipboard();
          if (res.conflict) {
            effectDropError.value = t("timeline.keyframesEasingConflict");
          } else if (res.keyframes.length > 0) {
            effectDropError.value = "";
          }
        }
        return;
      }
      if (timelineStore.hasClipboardClip()) {
        e.preventDefault();
        timelineStore.pasteClipsFromClipboard();
        return;
      }
      return;
    }
  }
  if (shortcut === "fitTimeline" && !e.repeat) {
    e.preventDefault();
    zoomToFit();
    return;
  }
  if (shortcut === "marker" && !e.repeat) {
    e.preventDefault();
    timelineStore.toggleMarkerAtCurrentTime();
    return;
  }
  if (shortcut === "previousManual" && !e.repeat) {
    e.preventDefault();
    timelineStore.seekToAdjacentMarker(-1, { manualOnly: true });
    return;
  }
  if (shortcut === "nextManual" && !e.repeat) {
    e.preventDefault();
    timelineStore.seekToAdjacentMarker(1, { manualOnly: true });
    return;
  }
  if (shortcut === "previousMarker") {
    e.preventDefault();
    timelineStore.seekToAdjacentMarker(-1);
    return;
  }
  if (shortcut === "nextMarker") {
    e.preventDefault();
    timelineStore.seekToAdjacentMarker(1);
    return;
  }
  if (shortcut === "trimStart" && !e.repeat) {
    e.preventDefault();
    timelineStore.trimSelectedClipsStartToPlayhead();
    return;
  }
  if (shortcut === "trimEnd" && !e.repeat) {
    e.preventDefault();
    timelineStore.trimSelectedClipsEndToPlayhead();
    return;
  }
  if (shortcut === "areaIn" && !e.repeat) {
    e.preventDefault();
    timelineStore.setWorkAreaIn();
    return;
  }
  if (shortcut === "areaOut" && !e.repeat) {
    e.preventDefault();
    timelineStore.setWorkAreaOut();
    return;
  }
  if (shortcut === "areaClear" && !e.repeat) {
    e.preventDefault();
    timelineStore.clearWorkArea();
    return;
  }
  if (shortcut === "razor" && !e.repeat) {
    if (window.getSelection?.()?.toString()) return;
    e.preventDefault();
    timelineStore.setTimelineToolMode("razor");
    return;
  }
  if (shortcut === "selectTool" && !e.repeat) {
    e.preventDefault();
    timelineStore.setTimelineToolMode("select");
    return;
  }
  if (shortcut === "toggleClips" && !e.repeat) {
    if (timelineStore.canToggleClipsDisabled()) {
      e.preventDefault();
      timelineStore.toggleClipsDisabled();
    }
    return;
  }
  // Shift+E 优先切换片段启用状态；P/S/R/T 支持 Shift 叠加，U 展开已有动画通道。
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
    const channel = SHORTCUT_CODE_TO_CHANNEL[e.code];
    if (channel) {
      const targetTrackId = resolveShortcutTargetTrackId();
      if (targetTrackId) {
        e.preventDefault();
        timelineStore.toggleTrackChannel(targetTrackId, channel, { additive: e.shiftKey });
      }
      return;
    }
    if (shortcut === "reveal") {
      const targetTrackId = resolveShortcutTargetTrackId();
      if (targetTrackId) {
        e.preventDefault();
        timelineStore.revealTrackAnimatedChannels(targetTrackId);
      }
      return;
    }
  }
  if (shortcut === "remove" || shortcut === "ripple") {
    const activeTag = document.activeElement?.tagName.toLowerCase();
    if (
      activeTag === "input" ||
      activeTag === "textarea" ||
      (document.activeElement as HTMLElement | null)?.isContentEditable
    ) {
      return;
    }

    if (timelineStore.selectedKeyframeKeys.length > 0) {
      if (shortcut === "remove") {
        e.preventDefault();
        timelineStore.removeSelectedKeyframes();
      }
    } else if (
      timelineStore.selectedKeyframeId &&
      timelineStore.selectedKeyframeId !== BASE_KEYFRAME_ID &&
      timelineStore.selectedClipId
    ) {
      if (shortcut === "remove") {
        e.preventDefault();
        if (
          timelineStore.selectedKeyframeChannel &&
          isPropertyKeyframeChannel(timelineStore.selectedKeyframeChannel)
        ) {
          timelineStore.removeChannelKeyframe(
            timelineStore.selectedClipId,
            timelineStore.selectedKeyframeId,
            timelineStore.selectedKeyframeChannel
          );
        } else {
          timelineStore.removeClipKeyframe(timelineStore.selectedClipId, timelineStore.selectedKeyframeId);
        }
      }
    } else if (timelineStore.selectedClipIds.length > 0) {
      if (shortcut === "ripple") {
        e.preventDefault();
        if (!e.repeat) {
          timelineStore.rippleRemoveSelectedClips();
        }
      } else {
        timelineStore.removeSelectedClips();
      }
    }
  }
};

onMounted(() => {
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("blur", stopScrub);
  window.addEventListener("mousedown", handleDocumentMouseDown);
});

onUnmounted(() => {
  isUnmounted = true;
  window.removeEventListener("keydown", handleKeyDown);
  window.removeEventListener("blur", stopScrub);
  stopScrub();
  window.removeEventListener("mousedown", handleDocumentMouseDown);
  clearProgrammaticScrollGuard();
  cancelTimelineMarquee();
  clearTimelineMarqueeClickSuppression();
  stopDragEffect();
});

watch(
  () => timelineStore.isPlaying,
  isPlayingNow => {
    isPlayheadFollowSuppressed.value = false;
    if (isPlayingNow) {
      void nextTick(followPlayheadIfNeeded);
    }
  },
  { flush: "sync" }
);

watch(
  () => timelineStore.currentTime,
  () => {
    if (timelineStore.isPlaying) {
      followPlayheadIfNeeded();
    }
  }
);

watch(
  () => timelineStore.navigationRevision,
  async () => {
    minimapDraftZoom.value = null;
    heightPreview.value = null;
    contextMenu.hide();
    editingGroupId.value = null;
    editingMarkerId.value = null;
    cancelAllInteractions();
    stopDragPlayhead();
    stopDragEffect();
    pendingProgrammaticScrollCount += 1;
    try {
      await nextTick();
      if (isUnmounted) return;
      if (timelineContentRef.value) {
        timelineContentRef.value.scrollTop = timelineStore.timelineScroll.top;
        setProgrammaticScrollLeft(timelineContentRef.value, timelineStore.timelineScroll.left);
      }
    } finally {
      pendingProgrammaticScrollCount = Math.max(0, pendingProgrammaticScrollCount - 1);
    }
  }
);

// ============================================================
// 音频相关辅助函数
// ============================================================

function getAudioUrl(clip: TimelineClip): string {
  if (clip.kind !== "resource") return "";
  return audioById.value.get(clip.resourceId)?.url ?? "";
}

function isAudioClip(clip: TimelineClip): boolean {
  return clip.kind === "resource" && audioById.value.has(clip.resourceId);
}

function getClipVolume(clip: TimelineClip): number {
  return timelineStore.getEffectiveVolume(clip);
}

function isClipMuted(clip: TimelineClip): boolean {
  return timelineStore.isClipMuted(clip);
}

const waveformView = useStorage<WaveformView>("danmakucut:waveform-view", "frequency", undefined, {
  writeDefaults: false,
  serializer: { read: value => isWaveformView(value) ? value : "frequency", write: value => value }
});

const audioTracks = computed(() => timelineStore.tracks.filter(track => getTrackType(track) === "audio"));
const audibleTracks = computed(() => new Set(
  audioTracks.value.filter(track => isAudioTrackAudible(timelineStore.tracks, track)).map(track => track.id)
));

function waveformGain(trackId: string, clip: TimelineClip): number {
  return !clip.disabled && !isClipMuted(clip) && audibleTracks.value.has(trackId) ? dBToLinear(getClipVolume(clip)) : 0;
}

function handleVolumeChange(clipId: string, db: number) {
  timelineStore.previewClipParams(clipId, { volume: db });
}

function handleVolumeCommit(clipId: string, db: number) {
  timelineStore.previewClipParams(clipId, { volume: db });
  timelineStore.commitPreview();
}

function handleVolumeDiscard() {
  timelineStore.discardPreview();
}

function handleVolumeSelect(clipId: string) {
  timelineStore.setSelectedClip(clipId);
  const clip = clipLaneById.value.get(clipId)?.clip;
  if (clip) {
    danmuStore.select(clip.kind === "resource" ? clip.resourceId : null);
  }
}
</script>

<template>
  <div class="panel workbench-panel h-full w-full overflow-x-hidden overflow-y-auto flex flex-col select-none relative" data-ui="timeline-panel">
    <p v-if="effectDropError" role="alert" class="px-3 py-1 text-xs text-destructive">{{ effectDropError }}</p>
    <div v-if="timeEditStatus" class="flex items-center gap-2 pl-3 pr-1 text-xs text-caution" data-ui="timeline-edit-status">
      <p role="status" class="min-w-0 flex-1 truncate" :title="timeEditStatus">{{ timeEditStatus }}</p>
      <Button size="icon-xs" variant="ghost" :title="t('timeline.ripple.dismiss')" :aria-label="t('timeline.ripple.dismiss')"
        @click="timeEditResult = null"><X /></Button>
    </div>
    <TimelineToolbar
      v-model:waveform-view="waveformView"
      :has-audio-track="audioTracks.length > 0"
      :current-time-display="currentTimeDisplay"
      :zoom-scale="viewZoom"
      @zoom-in="zoomIn"
      @zoom-out="zoomOut"
      @zoom-fit="zoomToFit"
      @edit-marker="beginMarkerEdit"
      @time-edit="timeActions[$event]()"
      @search="openTimelineSearch(false)"
      @transition="openTransition(timelineStore.selectedTrackId)"
    />
    <InsertBlankDialog v-if="insertBlankOpen" @close="insertBlankOpen = false"
      @insert="(ms, options) => timeEditResult = timelineStore.insertBlankTimeAtPlayhead(ms, options)" />
    <ScreenTransitionDialog
      v-if="transitionTarget"
      :track-id="transitionTarget.trackId"
      @close="transitionTarget = null"
    />

    <div
      v-if="isTimelineSearchOpen"
      class="absolute right-2 top-10 z-40 w-[min(34rem,calc(100%-1rem))] rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg"
      data-ui="timeline-search"
    >
      <div class="flex items-center gap-1.5">
        <Search class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          ref="timelineSearchInputRef"
          v-model="timelineSearchQuery"
          class="h-7 min-w-0 flex-1 text-xs"
          :placeholder="t('timeline.search.findPlaceholder')"
          :aria-label="t('timeline.search.findLabel')"
          data-ui="timeline-search-input"
          @keydown.enter.prevent="navigateTimelineSearch($event.shiftKey ? -1 : 1)"
          @keydown.esc.prevent="closeTimelineSearch"
        />
        <button
          type="button"
          class="inline-flex h-7 items-center rounded-sm border border-transparent px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          :class="{ 'border-secondary-border bg-secondary text-secondary-foreground': timelineSearchCaseSensitive }"
          :aria-pressed="timelineSearchCaseSensitive"
          :title="t('timeline.search.caseSensitive')"
          @click="timelineSearchCaseSensitive = !timelineSearchCaseSensitive"
        >
          Aa
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          :title="t('timeline.search.previous')"
          :aria-label="t('timeline.search.previous')"
          @click="navigateTimelineSearch(-1)"
        >
          <ArrowUp class="size-3.5" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          :title="t('timeline.search.next')"
          :aria-label="t('timeline.search.next')"
          @click="navigateTimelineSearch(1)"
        >
          <ArrowDown class="size-3.5" />
        </button>
        <span
          class="min-w-12 text-center font-mono text-[11px] tabular-nums text-muted-foreground"
          :class="{ 'text-destructive': timelineSearchQuery.trim() && timelineSearchMatches.length === 0 }"
          aria-live="polite"
        >{{ timelineSearchCountLabel }}</span>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          :title="t('timeline.search.close')"
          :aria-label="t('timeline.search.close')"
          @click="closeTimelineSearch"
        >
          <X class="size-3.5" />
        </button>
      </div>

      <div class="mt-1.5 flex items-center gap-1.5">
        <button
          type="button"
          class="h-6 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          :class="{ 'bg-secondary text-secondary-foreground': timelineSearchWholeWord }"
          :aria-pressed="timelineSearchWholeWord"
          :title="t('timeline.search.wholeWord')"
          @click="timelineSearchWholeWord = !timelineSearchWholeWord"
        >
          {{ t("timeline.search.wholeWord") }}
        </button>
        <button
          v-if="timelineStore.activeGroupPath.length"
          type="button"
          class="h-6 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          :class="{ 'bg-secondary text-secondary-foreground': timelineSearchScope === 'currentGroup' }"
          :aria-pressed="timelineSearchScope === 'currentGroup'"
          @click="timelineSearchScope = timelineSearchScope === 'project' ? 'currentGroup' : 'project'"
        >
          {{ timelineSearchScope === "project" ? t("timeline.search.projectScope") : t("timeline.search.currentGroupScope") }}
        </button>
        <button
          type="button"
          class="ml-auto h-6 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          @click="isTimelineReplaceOpen = !isTimelineReplaceOpen"
        >
          {{ t("timeline.search.replace") }}
        </button>
      </div>

      <div v-if="isTimelineReplaceOpen" class="mt-1.5 flex items-center gap-1.5">
        <Input
          ref="timelineReplaceInputRef"
          v-model="timelineReplaceText"
          class="h-7 min-w-0 flex-1 text-xs"
          :placeholder="t('timeline.search.replacePlaceholder')"
          :aria-label="t('timeline.search.replaceLabel')"
          data-ui="timeline-replace-input"
          @keydown.enter.prevent="handleTimelineReplaceKeydown"
          @keydown.esc.prevent="closeTimelineSearch"
        />
        <Button
          size="sm"
          variant="outline"
          class="h-7 px-2 text-[11px]"
          :disabled="!activeTimelineSearchMatch?.replaceable || activeTimelineSearchMatch.locked"
          :title="activeTimelineSearchMatch?.locked && activeTimelineSearchMatch.replaceable ? t('timeline.search.lockedMatch') : undefined"
          @click="replaceCurrentTimelineSearchMatch"
        >
          {{ t("timeline.search.replaceCurrent") }}
        </Button>
        <Button size="sm" class="h-7 px-2 text-[11px]" :disabled="timelineSearchMatches.length === 0" @click="replaceAllTimelineSearchMatches">
          {{ t("timeline.search.replaceAll") }}
        </Button>
      </div>
      <p
        v-if="activeTimelineSearchMatch?.locked && activeTimelineSearchMatch.replaceable"
        class="mt-1 text-[11px] text-caution"
        data-ui="timeline-search-locked-status"
      >
        {{ t("timeline.search.lockedMatch") }}
      </p>
      <p v-if="timelineReplaceSummary" class="mt-1 text-[11px] text-muted-foreground">
        {{
          t("timeline.search.replaceSummary", {
            clips: timelineReplaceSummary.replacedClips,
            occurrences: timelineReplaceSummary.replacedOccurrences,
            skipped: timelineReplaceSummary.skippedLockedCount
          })
        }}
      </p>
    </div>

    <!-- 头部区域 (Header Row) -->
    <div class="flex h-8 shrink-0 bg-track-header border-b border-divider">
      <!-- 左上角：轨道列表头 -->
      <div
        class="w-56 shrink-0 border-r border-divider bg-track-header flex items-center justify-between px-3 text-xs font-medium text-muted-foreground z-20"
      >
        {{ t("timeline.trackList") }}
      </div>

      <!-- 右侧：时间刻度尺 (固定视口，内部 canvas 重绘) -->
      <div class="flex-1 relative overflow-hidden cursor-pointer bg-timeline">
        <TimeRuler
          :scale="viewZoom"
          :scroll-left="scrollLeft"
          :padding-left="0"
          :mode="timelineStore.timeDisplayMode"
          :fps="timelineStore.fps"
          :markers="timelineStore.markers"
          :snap-candidates="markerSnapCandidates"
          :snap-enabled="timelineStore.snapEnabled"
          :duration-ms="timelineStore.duration"
          :work-area="timelineStore.workArea"
          :loop-enabled="timelineStore.loopEnabled"
          @click="handleRulerClick"
          @select-marker="timeMs => timelineStore.seekToMarker(timeMs)"
          @remove-marker="markerId => timelineStore.removeMarker(markerId)"
          @update-marker="handleMarkerUpdate"
          @edit-marker="beginMarkerEdit"
          @marker-contextmenu="handleMarkerContextMenu"
          @clear-work-area="timelineStore.clearWorkArea()"
          @update-work-area="range => timelineStore.setWorkArea(range.startMs, range.endMs)"
          @ruler-contextmenu="handleRulerContextMenu"
        />
        <!-- 标尺上的游标指示器 -->
        <div
          class="timeline-playhead timeline-playhead--ruler absolute top-0 bottom-0 w-px z-30 pointer-events-none"
          :style="rulerPlayheadStyle"
        >
          <div class="timeline-playhead__head"></div>
        </div>
      </div>
    </div>

    <!-- 主体区域 (Body Row) -->
    <div class="flex-1 min-h-12 flex overflow-hidden">
      <!-- 左侧：轨道列表 (无滚动条，由右侧控制 scrollTop) -->
      <TimelineTrackHeaders
        ref="trackHeadersRef"
        :tracks="timelineStore.tracks"
        :selected-track-id="timelineStore.selectedTrackId"
        :selected-keyframe-channel="timelineStore.selectedKeyframeChannel"
        :effect-menu-track-id="effectTrackMenu?.trackId ?? null"
        :get-track-type="getTrackType"
        :get-track-effect-count="getTrackEffectCount"
        :get-track-height="getTrackHeight"
        :get-track-expanded-channels="timelineStore.getTrackExpandedChannels"
        :is-channel-keyframe-active-at-playhead="isChannelKeyframeActiveAtPlayhead"
        :can-seek-channel-keyframe="canSeekChannelKeyframe"
        :can-edit-track-channel="canEditTrackChannel"
        :is-track-locked="isTrackLocked"
        @select-track="timelineStore.selectTrack"
        @rename-track="openRenameTrackDialog"
        @toggle-track-effect-menu="toggleTrackEffectMenu"
        @toggle-expand="timelineStore.toggleTrackExpand"
        @toggle-visibility="timelineStore.toggleTrackVisibility"
        @toggle-mute="timelineStore.toggleTrackMute"
        @toggle-solo="(trackId, exclusive) => timelineStore.toggleTrackSolo(trackId, { exclusive })"
        @toggle-lock="timelineStore.toggleTrackLock"
        @move-track="(trackId, targetIndex) => timelineStore.moveTrack(trackId, targetIndex)"
        @remove-track="timelineStore.removeTrack"
        @toggle-sub-tracks="timelineStore.toggleSubTracksCollapsed"
        @add-track="timelineStore.addTrack"
        @track-contextmenu="(event, trackId) => handleContextMenu(event, 'track', trackId)"
        @resize-track="resizeTrack"
        @scroll-tracks="handleTrackHeaderScroll"
        @focus-channel="handleFocusChannel"
        @toggle-channel-keyframe="handleToggleChannelKeyframe"
        @seek-channel-keyframe="handleSeekChannelKeyframe"
      />

      <!-- 右侧：时间轴内容区 (主滚动区域) -->
      <div
        class="flex-1 overflow-auto relative bg-timeline [overflow-anchor:none]"
        ref="timelineContentRef"
        tabindex="-1"
        data-ui="timeline-tracks"
        :title="nudgeHint"
        @scroll="handleScroll"
        @wheel="handleTimelineWheel"
        @mousedown.capture="focusTimelineOnMouseDown"
        @mousedown="startTimelineMarquee"
        @click="handleTimelineClick"
        @contextmenu="handleContextMenu($event, 'background')"
      >
        <div class="timeline-track-surface relative" :style="{ width: totalWidth + 'px' }">
          <!-- 空白区矩形框选叠加层 -->
          <div
            v-if="marqueeRect"
            class="pointer-events-none absolute z-30 border border-primary bg-primary/15"
            :style="{
              left: `${marqueeRect.left}px`,
              top: `${marqueeRect.top}px`,
              width: `${Math.max(1, marqueeRect.right - marqueeRect.left)}px`,
              height: `${Math.max(1, marqueeRect.bottom - marqueeRect.top)}px`
            }"
            data-ui="timeline-marquee"
          ></div>

          <!-- 时间轴标记纵向参考线（仅渲染视口可见区间，避免长工程 DOM 膨胀） -->
          <div
            v-for="guide in visibleMarkerGuides"
            :key="`guide-${guide.id}`"
            class="timeline-marker-guide absolute top-0 bottom-0 w-px z-20 pointer-events-none"
            :class="{ 'timeline-marker-guide--beat': guide.isBeat, 'timeline-marker-guide--cut': guide.isCut }"
            :style="{ left: `${guide.leftPx}px` }"
          ></div>

          <!-- 轨道列表 -->
          <template v-for="track in visibleLanes" :key="track.id">
            <!-- Main Track Row -->
            <div
              class="relative transition-colors border-b border-divider"
              :class="{
                'opacity-45 saturate-50': !isLaneVisible(track),
                'timeline-track-locked': isTrackLocked(track.id),
                'bg-muted/15': laneParents.has(track.id),
                'bg-primary/10 ring-1 ring-inset ring-primary/35':
                  isDragTargetTrack(track) && canDropDraggedClipOnTrack(track),
                'bg-destructive/10 ring-1 ring-inset ring-destructive/30': isInvalidDragTargetTrack(track)
              }"
              :id="`timeline-track-row-${track.id}`"
              :data-timeline-track-id="track.id"
              :data-track-locked="isTrackLocked(track.id) ? 'true' : undefined"
              :style="{ height: `${getTrackHeight(track.id)}px` }"
              @dragover="trackDragOver"
              @drop="handleDrop($event, track.id)"
            >
              <!-- Clips -->
              <div
                v-for="clip in track.clips"
                :key="clip.id"
                class="absolute top-1 bottom-1 rounded-sm border text-xs text-white overflow-visible select-none transition-[filter,outline-color] hover:brightness-110 group/audio"
                :class="[
                  isTrackLocked(track.id) ? 'cursor-default' : 'cursor-move',
                  isClipFilmstripMode(track, clip) ? 'flex flex-col' : 'flex items-center px-2',
                  {
                    'outline outline-1 outline-primary outline-offset-0 z-10': timelineStore.selectedClipIds.includes(
                      clip.id
                    ),
                    'outline outline-2 outline-primary z-20':
                      isEffectHoverClip(clip.id) ||
                      (dragTargetGroupId === clip.id && canDropDraggedClipIntoGroup(clip.id)),
                    'outline outline-2 outline-destructive z-20':
                      dragTargetGroupId === clip.id && !canDropDraggedClipIntoGroup(clip.id),
                    'opacity-35': isDraggedClipLeavingTrack(clip),
                    'opacity-45 saturate-50 border-dashed': clip.disabled,
                    'ring-1 ring-caution/60': timelineSearchClipIds.has(clip.id),
                    'ring-2 ring-active': activeTimelineSearchMatch?.clipId === clip.id
                  }
                ]"
                :style="{ ...getClipStyle(clip), ...getClipThemeStyle(clip, track) }"
                :data-clip-label="clip.labelColor ?? track.labelColor"
                :data-clip-id="clip.id"
                :data-clip-kind="clip.kind"
                :data-clip-mode="isClipFilmstripMode(track, clip) ? 'filmstrip' : 'compact'"
                :title="
                  clip.kind === 'group' && dragTargetGroupId === clip.id ? t('groups.dropIntoHint') : getClipName(clip)
                "
                @dragover="clipDragOver($event, clip.id)"
                @dragleave="effectHoverId === clip.id && (effectHoverId = null)"
                @drop="dropEffect($event, clip.id)"
                @click.stop="handleClipClickOrRazor(clip, $event)"
                @dblclick.stop="clip.kind === 'group' && timelineStore.enterGroup(clip.id)"
                @mousedown.stop="startDragClip($event, clip)"
                @contextmenu.stop="handleContextMenu($event, 'clip', clip)"
              >
                <!-- 音频波形（渲染在内容下方） -->
                <AudioWaveform
                  v-if="isAudioClip(clip)"
                  class="absolute inset-0"
                  :audio-url="getAudioUrl(clip)"
                  :clip-duration-ms="getDisplayClipDurationMs(clip)"
                  :source-start-sec="
                    clip.kind === 'resource'
                      ? ((timelineStore.slipPreview?.clipId === clip.id ? timelineStore.slipPreview.sourceInMs : clip.sourceInMs ?? 0)
                        + getDisplayClipTimeOffsetMs(clip)) / 1000
                      : 0
                  "
                  :clip-start-ms="getDisplayClipStartMs(clip)"
                  :gain-linear="waveformGain(track.id, clip)"
                  :view="waveformView"
                  :split-stereo="getTrackHeight(track.id) > CLIP_FILMSTRIP_HEIGHT_THRESHOLD"
                  :pixels-per-second="pixelsPerSecond"
                  :scroll-left="scrollLeft"
                  :track-width="timelineViewportWidth"
                />

                <!-- Clip Header（紧凑态为单行主体；展开态固定在顶部） -->
                <div
                  class="flex items-center overflow-hidden pointer-events-none"
                  :class="
                    isClipFilmstripMode(track, clip)
                      ? 'shrink-0 px-1.5 border-b border-black/25 rounded-t-[calc(var(--radius-sm)-1px)]'
                      : 'min-w-0 flex-1'
                  "
                  :style="isClipFilmstripMode(track, clip) ? { height: `${CLIP_FILMSTRIP_HEADER_HEIGHT}px` } : undefined"
                  data-clip-header
                >
                  <Lock
                    v-if="isTrackLocked(track.id)"
                    class="size-2.5 shrink-0 mr-1 text-muted-foreground pointer-events-none"
                    aria-hidden="true"
                    data-ui="clip-locked-icon"
                  />
                  <EyeOff
                    v-if="clip.disabled"
                    class="size-2.5 shrink-0 mr-1 text-clip-disabled-foreground pointer-events-none"
                    aria-hidden="true"
                    data-ui="clip-disabled-icon"
                  />
                  <FolderOpen v-if="clip.kind === 'group'" class="size-3 shrink-0 mr-1" />
                  <Camera v-else-if="clip.kind === 'camera'" class="size-3 shrink-0 mr-1" />
                  <span
                    v-else-if="clip.kind === 'resource' && clip.parentClipId"
                    data-ui="clip-parent-badge"
                    class="mr-1 inline-flex shrink-0 items-center text-white/85"
                    :title="
                      t('timeline.clipParentBadge', {
                        name: parentClipLabels[clip.parentClipId] ?? clip.parentClipId
                      })
                    "
                  >
                    <Link2 class="size-3" />
                  </span>
                  <Input
                    v-if="editingGroupId === clip.id"
                    v-model="editingGroupName"
                    data-ui="group-rename"
                    class="pointer-events-auto min-w-8"
                    :class="isClipFilmstripMode(track, clip) ? 'h-4 px-1 py-0 text-[11px]' : 'h-6 text-xs'"
                    :aria-label="t('groups.name')"
                    @mousedown.stop
                    @click.stop
                    @dblclick.stop
                    @blur="finishGroupRename"
                    @keydown.enter.prevent="finishGroupRename"
                    @keydown.esc.prevent="editingGroupId = null"
                  />
                  <span
                    v-else
                    class="truncate text-white/90 font-medium z-10 relative pointer-events-none"
                    :class="isClipFilmstripMode(track, clip) ? 'text-[11px] leading-none text-white/95' : ''"
                    >{{ getClipName(clip) }}</span
                  >
                  <span
                    v-if="clip.kind === 'camera'"
                    class="ml-1.5 shrink-0 rounded-sm bg-black/25 px-1 py-0.5 text-[10px] leading-none text-white/85 pointer-events-none"
                  >
                    {{ getCameraScopeBadge(clip) }}
                  </span>
                  <span
                    v-if="clip.kind === 'resource' && clip.threeD"
                    class="ml-1.5 shrink-0 rounded-sm bg-black/25 px-1 py-0.5 text-[10px] leading-none text-white/85 pointer-events-none"
                  >
                    3D
                  </span>
                  <span
                    v-if="clip.kind === 'group' && editingGroupId !== clip.id"
                    class="ml-2 shrink-0 text-white/75 pointer-events-none"
                    :class="isClipFilmstripMode(track, clip) ? 'text-[10px] leading-none' : 'text-[11px]'"
                  >
                    {{ formatActiveTime(clip.duration) }} ·
                    {{
                      t("groups.members", {
                        n: clip.tracks.reduce((count, childTrack) => count + childTrack.clips.length, 0)
                      })
                    }}
                  </span>
                  <span
                    v-if="clip.kind === 'group' && dragTargetGroupId === clip.id"
                    class="ml-2 shrink-0 rounded-sm bg-black/25 px-1 font-semibold pointer-events-none"
                    :class="isClipFilmstripMode(track, clip) ? 'text-[10px] leading-none' : 'text-[11px]'"
                  >
                    {{ canDropDraggedClipIntoGroup(clip.id) ? t("groups.dropInto") : t("groups.dropIntoUnavailable") }}
                  </span>
                </div>

                <!-- 展开态：BAS 弹幕连续抽帧胶片条与特效区间叠层 -->
                <div
                  v-if="isClipFilmstripMode(track, clip)"
                  class="relative flex-1 min-h-0 overflow-hidden rounded-b-[calc(var(--radius-sm)-1px)] bg-[#0b0b0f] pointer-events-none"
                  data-clip-preview
                >
                  <TimelineClipFilmstrip
                    :clip="clip"
                    :clip-start-ms="getDisplayClipStartMs(clip)"
                    :clip-duration-ms="getDisplayClipDurationMs(clip)"
                    :time-offset-ms="getDisplayClipTimeOffsetMs(clip)"
                    :pixels-per-second="pixelsPerSecond"
                    :scroll-left="scrollLeft"
                    :viewport-width="timelineViewportWidth"
                    :canvas-width="filmstripCanvasSize.width"
                    :canvas-height="filmstripCanvasSize.height"
                  />

                  <div
                    v-if="getVisibleClipEffects(track, clip).length || getDisabledClipEffects(clip).length"
                    class="pointer-events-none absolute inset-0 z-30"
                    data-effect-rail
                  >
                    <div
                      v-for="effect in getDisabledClipEffects(clip)"
                      :key="`disabled-span-${effect.id}`"
                      class="pointer-events-none absolute inset-y-1 rounded-[2px] border border-dashed border-muted-foreground/45 bg-muted/10 opacity-45"
                      :style="getEffectSpanStyle(clip, effect)"
                      :data-effect-span-disabled="effect.id"
                      :title="t('effects.spanLabel', { name: getEffectTitle(effect) })"
                    ></div>
                    <div
                      v-for="effect in getVisibleClipEffects(track, clip)"
                      :key="`span-${effect.id}`"
                      class="group/fx-span pointer-events-auto absolute inset-y-0 flex items-center gap-1 overflow-hidden rounded-[2px] border px-2.5 transition-colors duration-150 select-none"
                      :class="
                        isEditingEffect(clip, effect)
                          ? [
                              'z-20 border-primary bg-primary/55 text-primary-foreground shadow-sm ring-1 ring-inset ring-primary/50',
                              !isTrackLocked(track.id) && isDynamicEffect(effect)
                                ? 'cursor-grab active:cursor-grabbing'
                                : 'cursor-default'
                            ]
                          : [
                              isDynamicEffect(effect) ? 'z-15' : 'z-10',
                              'border-primary/50 bg-primary/30 text-white/90 hover:z-18 hover:border-primary/85 hover:bg-primary/45 hover:text-white',
                              !isTrackLocked(track.id) && isDynamicEffect(effect)
                                ? 'cursor-grab active:cursor-grabbing'
                                : 'cursor-pointer'
                            ]
                      "
                      :style="getEffectSpanStyle(clip, effect)"
                      :data-effect-span="effect.id"
                      :title="
                        isEditingEffect(clip, effect)
                          ? t('effects.editSpan', { name: getEffectTitle(effect) })
                          : t('effects.spanLabel', { name: getEffectTitle(effect) })
                      "
                      @click.stop
                      @mousedown.left.stop.prevent="handleEffectMouseDown($event, track, clip, effect)"
                    >
                      <Sparkles class="pointer-events-none size-2.5 shrink-0 opacity-90" aria-hidden="true" />
                      <span
                        v-if="getEffectSpanLabel(clip, effect)"
                        class="pointer-events-none min-w-0 truncate text-[11px] font-medium leading-none drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
                      >
                        {{ getEffectSpanLabel(clip, effect) }}
                      </span>
                      <template v-if="!isTrackLocked(track.id) && isDynamicEffect(effect)">
                        <span
                          class="group/fx-handle absolute inset-y-0 left-0 flex w-2 cursor-w-resize items-center justify-center hover:bg-white/25"
                          :aria-label="t('effects.editSpan', { name: getEffectTitle(effect) })"
                          data-effect-handle="left"
                          @mousedown.left.stop.prevent="startDragEffect($event, clip, effect, 'left')"
                        >
                          <span
                            class="h-4 max-h-[60%] w-0.5 rounded-full bg-white/85 transition-opacity group-hover/fx-handle:bg-white"
                            :class="
                              isEditingEffect(clip, effect)
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/fx-span:opacity-80'
                            "
                          ></span>
                        </span>
                        <span
                          class="group/fx-handle absolute inset-y-0 right-0 flex w-2 cursor-e-resize items-center justify-center hover:bg-white/25"
                          :aria-label="t('effects.editSpan', { name: getEffectTitle(effect) })"
                          data-effect-handle="right"
                          @mousedown.left.stop.prevent="startDragEffect($event, clip, effect, 'right')"
                        >
                          <span
                            class="h-4 max-h-[60%] w-0.5 rounded-full bg-white/85 transition-opacity group-hover/fx-handle:bg-white"
                            :class="
                              isEditingEffect(clip, effect)
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/fx-span:opacity-80'
                            "
                          ></span>
                        </span>
                      </template>
                    </div>
                  </div>
                </div>

                <!-- 音频音量线 -->
                <AudioVolumeLine
                  v-if="isAudioClip(clip)"
                  :clip-id="clip.id"
                  :current-volume="getClipVolume(clip)"
                  :locked="timelineStore.effectScopeLocked || isTrackLocked(track.id)"
                  @volume-change="(db: number) => handleVolumeChange(clip.id, db)"
                  @volume-commit="(db: number) => handleVolumeCommit(clip.id, db)"
                  @volume-discard="handleVolumeDiscard()"
                  @select="handleVolumeSelect(clip.id)"
                />

                <!-- Resize Handles -->
                <template
                  v-if="
                    clip.kind !== 'group' &&
                    timelineStore.selectedClipIds.length === 1 &&
                    timelineStore.selectedClipId === clip.id &&
                    !isTrackLocked(track.id)
                  "
                >
                  <div
                    class="absolute left-0 top-0 bottom-0 w-2 cursor-w-resize hover:bg-white/20 z-20 flex items-center justify-center group/handle"
                    data-handle="left"
                    @mousedown.stop="startResizeClip($event, clip, 'left')"
                  >
                    <div class="w-0.5 h-4 bg-white/60 rounded-full group-hover/handle:bg-white"></div>
                  </div>

                  <div
                    class="absolute right-0 top-0 bottom-0 w-2 cursor-e-resize hover:bg-white/20 z-20 flex items-center justify-center group/handle"
                    data-handle="right"
                    @mousedown.stop="startResizeClip($event, clip, 'right')"
                  >
                    <div class="w-0.5 h-4 bg-white/60 rounded-full group-hover/handle:bg-white"></div>
                  </div>
                </template>
              </div>

              <div
                v-if="draggedClip && dragTargetTrackId === track.id && draggedClip.trackId !== track.id"
                class="absolute top-1 bottom-1 rounded-sm border text-xs flex items-center px-2 text-white overflow-hidden pointer-events-none opacity-80 shadow-md"
                :class="{
                  'ring-1 ring-primary/80': canDropDraggedClipOnTrack(track) && !isAltDragCopy,
                  'ring-1 ring-constructive/80 border-constructive': canDropDraggedClipOnTrack(track) && isAltDragCopy,
                  'ring-1 ring-destructive/80 saturate-50': isInvalidDragTargetTrack(track)
                }"
                :style="{ ...getDragGhostClipStyle(draggedClip), ...getClipThemeStyle(draggedClip, track) }"
              >
                <span class="truncate text-white/90 font-medium">{{ getClipName(draggedClip) }}</span>
                <span
                  v-if="isAltDragCopy && canDropDraggedClipOnTrack(track)"
                  class="ml-1 px-1 text-[11px] font-bold bg-constructive text-constructive-foreground rounded-sm shrink-0"
                  >+</span
                >
              </div>
              <TimelineTrackResizeHandle
                :height="getTrackHeight(track.id)"
                :track-name="track.name"
                @resize="resizeTrack(track.id, $event)"
              />
            </div>

            <!-- Expanded AE Per-Property & Effects Channel Rows -->
            <div
              v-for="channel in timelineStore.getTrackExpandedChannels(track.id)"
              :key="`${track.id}-lane-${channel}`"
              class="h-8 relative bg-muted/25 border-b border-divider"
              :class="{
                'opacity-45 saturate-50': !isLaneVisible(track),
                'timeline-track-locked': isTrackLocked(track.id),
                'bg-primary/5':
                  timelineStore.selectedTrackId === track.id && timelineStore.selectedKeyframeChannel === channel,
                'bg-primary/10': isDragTargetTrack(track) && canDropDraggedClipOnTrack(track),
                'bg-destructive/10': isInvalidDragTargetTrack(track)
              }"
              :data-timeline-track-id="track.id"
              :data-timeline-channel="channel"
              :data-track-locked="isTrackLocked(track.id) ? 'true' : undefined"
              @contextmenu="
                isPropertyKeyframeChannel(channel) ? handleChannelLaneContextMenu($event, track, channel) : undefined
              "
            >
              <!-- Property Keyframe Channel Lane -->
              <template v-if="isPropertyKeyframeChannel(channel)">
                <div
                  v-for="clip in track.clips.filter(isClipKeyframeable)"
                  :key="`${clip.id}-${channel}`"
                  class="absolute top-0 bottom-0 pointer-events-none"
                  :style="{ left: getClipStyle(clip).left, width: getClipStyle(clip).width }"
                >
                  <div class="absolute inset-x-1 top-1/2 h-px bg-border/60"></div>
                  <div class="absolute inset-0">
                    <button
                      v-for="marker in getClipChannelKeyframeMarkers(clip, channel)"
                      :key="`${marker.id}-${channel}`"
                      type="button"
                      class="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border pointer-events-auto transition-colors"
                      :class="[
                        marker.isBase
                          ? 'border-muted-foreground/60 bg-muted-foreground/65'
                          : getChannelDiamondClass(channel),
                        marker.isOutOfBounds ? 'opacity-40' : '',
                        isChannelKeyframeSelected(clip, marker.id, channel)
                          ? 'ring-2 ring-primary/55 ring-offset-1 ring-offset-background z-40'
                          : 'z-30 hover:ring-2 hover:ring-primary/35'
                      ]"
                      :style="getKeyframeMarkerStyle(clip, marker, channel)"
                      :data-keyframe-marker="marker.id"
                      :data-keyframe-id="marker.id"
                      :data-keyframe-clip-id="clip.id"
                      :data-keyframe-channel="channel"
                      :data-keyframe-base="marker.isBase ? 'true' : 'false'"
                      :title="getChannelMarkerTooltip(track, channel, marker)"
                      @click.stop="selectKeyframeMarker(clip, marker, $event, channel)"
                      @dblclick.stop="handleKeyframeDblClick(clip, marker)"
                      @mousedown.stop="startDragKeyframe($event, clip, marker, channel)"
                      @contextmenu.prevent.stop="handleKeyframeContextMenu($event, track, clip, marker, channel)"
                    ></button>
                  </div>
                </div>
              </template>

              <!-- Effects Timeline Channel Lane (E): direct timeline span editing at any track height -->
              <template v-else>
                <div
                  v-for="clip in track.clips.filter(item => item.kind === 'resource')"
                  :key="`${clip.id}-effects`"
                  class="absolute top-0 bottom-0 pointer-events-none"
                  :style="{ left: getClipStyle(clip).left, width: getClipStyle(clip).width }"
                >
                  <div
                    v-for="effect in getDisabledClipEffects(clip)"
                    :key="`lane-disabled-fx-${effect.id}`"
                    class="pointer-events-none absolute top-1 bottom-1 rounded-[2px] border border-dashed border-muted-foreground/45 bg-muted/10 opacity-45"
                    :style="getEffectSpanStyle(clip, effect)"
                    :data-effect-channel-span-disabled="effect.id"
                    :title="t('effects.spanLabel', { name: getEffectTitle(effect) })"
                  ></div>
                  <div
                    v-if="!clip.effects?.length"
                    class="absolute inset-x-1 top-1/2 border-b border-dashed border-border/45"
                    :title="t('timeline.channels.noEffects')"
                  ></div>
                  <div
                    v-for="effect in getVisibleClipEffects(track, clip)"
                    :key="`lane-fx-${effect.id}`"
                    class="group/fx-span pointer-events-auto absolute top-1 bottom-1 flex items-center gap-1 overflow-hidden rounded-[2px] border px-2 transition-colors select-none"
                    :class="
                      isEditingEffect(clip, effect)
                        ? [
                            'z-30 border-primary bg-primary/55 text-primary-foreground shadow-sm ring-1 ring-inset ring-primary/50',
                            !isTrackLocked(track.id) && isDynamicEffect(effect)
                              ? 'cursor-grab active:cursor-grabbing'
                              : 'cursor-default'
                          ]
                        : [
                            isDynamicEffect(effect) ? 'z-25' : 'z-10',
                            'border-primary/50 bg-primary/30 text-foreground hover:z-30 hover:border-primary/85 hover:bg-primary/45',
                            !isTrackLocked(track.id) && isDynamicEffect(effect)
                              ? 'cursor-grab active:cursor-grabbing'
                              : 'cursor-pointer'
                          ]
                    "
                    :style="getEffectSpanStyle(clip, effect)"
                    :data-effect-channel-span="effect.id"
                    :title="
                      isEditingEffect(clip, effect)
                        ? t('effects.editSpan', { name: getEffectTitle(effect) })
                        : t('effects.spanLabel', { name: getEffectTitle(effect) })
                    "
                    @click.stop
                    @mousedown.left.stop.prevent="handleEffectMouseDown($event, track, clip, effect)"
                  >
                    <Sparkles class="pointer-events-none size-2.5 shrink-0 opacity-90" aria-hidden="true" />
                    <span
                      v-if="getEffectSpanLabel(clip, effect)"
                      class="pointer-events-none min-w-0 truncate text-[10px] font-medium leading-none"
                    >
                      {{ getEffectSpanLabel(clip, effect) }}
                    </span>
                    <template v-if="!isTrackLocked(track.id) && isDynamicEffect(effect)">
                      <span
                        class="group/fx-handle absolute inset-y-0 left-0 flex w-2 cursor-w-resize items-center justify-center hover:bg-white/25"
                        :aria-label="t('effects.editSpan', { name: getEffectTitle(effect) })"
                        data-effect-handle="left"
                        @mousedown.left.stop.prevent="startDragEffect($event, clip, effect, 'left')"
                      >
                        <span
                          class="h-3.5 max-h-[65%] w-0.5 rounded-full bg-white/85 transition-opacity group-hover/fx-handle:bg-white"
                          :class="
                            isEditingEffect(clip, effect)
                              ? 'opacity-100'
                              : 'opacity-0 group-hover/fx-span:opacity-80'
                          "
                        ></span>
                      </span>
                      <span
                        class="group/fx-handle absolute inset-y-0 right-0 flex w-2 cursor-e-resize items-center justify-center hover:bg-white/25"
                        :aria-label="t('effects.editSpan', { name: getEffectTitle(effect) })"
                        data-effect-handle="right"
                        @mousedown.left.stop.prevent="startDragEffect($event, clip, effect, 'right')"
                      >
                        <span
                          class="h-3.5 max-h-[65%] w-0.5 rounded-full bg-white/85 transition-opacity group-hover/fx-handle:bg-white"
                          :class="
                            isEditingEffect(clip, effect)
                              ? 'opacity-100'
                              : 'opacity-0 group-hover/fx-span:opacity-80'
                          "
                        ></span>
                      </span>
                    </template>
                  </div>
                </div>
              </template>
            </div>
          </template>

          <!-- 底部占位 -->
          <div class="h-20"></div>

          <!-- Playhead Line (内容区域) -->
          <div
            class="timeline-playhead timeline-playhead--content absolute top-0 bottom-0 w-px z-20 cursor-ew-resize"
            :style="playheadStyle"
            :title="t('timeline.playhead.dragHint')"
            @mousedown.stop="startDragPlayhead"
          >
            <!-- 保持较宽的透明命中区域，视觉线条仍为 1px -->
            <div class="timeline-playhead__hit-area"></div>
          </div>
        </div>
      </div>
    </div>

    <TimelineMinimap
      :key="timelineStore.navigationRevision"
      :duration-ms="viewDuration"
      :viewport-width="timelineViewportWidth"
      :scroll-left="scrollLeft"
      :zoom-scale="viewZoom"
      :track-height="getTrackHeight"
      :resource-type="minimapResourceType"
      @height="applyHeight"
      @collapse="collapseChannels"
      @view="applyMinimapView"
      @fit="zoomToFit(true)"
    />

    <div
      v-if="isDraggingPlayhead"
      class="pointer-events-none fixed z-50 -translate-x-1/2 rounded-sm border border-border bg-popover px-2 py-1 font-mono text-xs tabular-nums text-popover-foreground shadow-md"
      :style="playheadTooltipStyle"
    >
      {{ formatActiveTime(timelineStore.currentTime) }}
      <span v-if="playheadSnapKind" class="ml-1 text-primary">
        {{ t("timeline.snap.indicator", { label: playheadSnapText }) }}
      </span>
    </div>

    <!-- Drag/Resize Tooltip -->
    <div
      v-if="isDraggingClip || isResizingClip || isDraggingKeyframe"
      class="fixed z-50 pointer-events-none bg-popover text-popover-foreground px-2 py-1.5 rounded-sm shadow-md border border-border text-xs font-mono tabular-nums whitespace-pre flex flex-col gap-0.5"
      :style="{ top: tooltipPosition.y + 'px', left: tooltipPosition.x + 'px' }"
    >
      <div v-if="isDraggingClip">
        <template v-if="isAltDragCopy && dragTargetTrackId !== originalClipTrackId">{{
          t("timeline.tooltip.copyTo", { time: formatActiveTime(tempState.startTime) })
        }}</template>
        <template v-else>{{ t("timeline.tooltip.start", { time: formatActiveTime(tempState.startTime) }) }}</template>
      </div>
      <div v-else-if="isResizingClip">
        <template v-if="isRateStretchingClip">
          {{
            t("timeline.tooltip.rateStretch", {
              start: formatActiveTime(tempState.startTime),
              duration: formatTime(tempState.duration).str,
              end: formatActiveTime(tempState.startTime + tempState.duration),
              ratio: Math.round((tempState.duration / Math.max(1, initialResizeDuration)) * 100)
            })
          }}
        </template>
        <template v-else>
          {{
            t("timeline.tooltip.resize", {
              start: formatActiveTime(tempState.startTime),
              duration: formatTime(tempState.duration).str,
              end: formatActiveTime(tempState.startTime + tempState.duration)
            })
          }}
        </template>
      </div>
      <div v-else-if="isDraggingKeyframe">
        <template v-if="isAltStretchingKeyframes">{{
          t("timeline.tooltip.keyframeStretch", {
            count: draggedKeyframeCount,
            ratio: Math.round(keyframeStretchRatio * 100)
          })
        }}</template>
        <template v-else-if="draggedKeyframeCount > 1">{{
          t("timeline.tooltip.keyframeBatchMove", {
            count: draggedKeyframeCount,
            delta: formatSignedDelta(keyframeDragDeltaMs)
          })
        }}</template>
        <template v-else>{{
          t("timeline.tooltip.keyframeTime", { time: formatSignedLocalTime(tempKeyframeTime) })
        }}</template>
      </div>
      <span
        v-if="interactionSnapKind && interactionSnapKind !== 'frame'"
        class="text-[11px] text-primary"
      >
        {{ t("timeline.snap.indicator", { label: getSnapKindLabel(interactionSnapKind) }) }}
      </span>
    </div>

    <!-- 轨道特效列表：固定定位，避免被轨道头容器的 overflow 裁剪 -->
    <Teleport to="body">
      <div
        v-if="effectTrackMenu && trackEffectMenuTrack && getTrackEffectCount(trackEffectMenuTrack) > 0"
        class="fixed z-50 max-h-72 w-60 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        :style="{ left: effectTrackMenu.x + 'px', top: effectTrackMenu.y + 'px' }"
        role="menu"
        data-effect-menu
        @mousedown.stop
      >
        <p class="px-2 pb-1 pt-1 text-[10px] uppercase tracking-[0.08em] text-tertiary">
          {{ t("effects.applied") }}
        </p>
        <template v-for="clip in getTrackEffectClips(trackEffectMenuTrack)" :key="clip.id">
          <p class="flex items-baseline gap-2 px-2 pb-1 pt-2 text-[10px] text-tertiary">
            <span class="min-w-0 flex-1 truncate font-medium text-muted-foreground">{{ getClipName(clip) }}</span>
            <span class="shrink-0 font-mono tabular-nums">{{ formatTime(clip.startTime).str }}</span>
          </p>
          <button
            v-for="effect in getEnabledClipEffects(clip)"
            :key="effect.id"
            type="button"
            role="menuitemradio"
            :aria-checked="isActiveTrackEffect(trackEffectMenuTrack, clip, effect)"
            :data-effect-menu-item="effect.id"
            class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
            :class="{ 'bg-accent text-accent-foreground': isActiveTrackEffect(trackEffectMenuTrack, clip, effect) }"
            @click.stop="selectEffect(clip, effect, trackEffectMenuTrack.id)"
          >
            <span
              class="size-1.5 shrink-0 rounded-full"
              :class="isActiveTrackEffect(trackEffectMenuTrack, clip, effect) ? 'bg-primary' : 'bg-tertiary/60'"
            ></span>
            <span class="min-w-0 flex-1 truncate">{{ getEffectTitle(effect) }}</span>
            <span class="shrink-0 font-mono text-[10px] tabular-nums text-tertiary">
              {{ formatTime(effect.span[1] - effect.span[0]).str }}
            </span>
          </button>
        </template>
      </div>
    </Teleport>

    <!-- 重命名轨道弹窗 -->
    <Dialog v-model:open="isRenameTrackDialogOpen">
      <DialogContent class="sm:max-w-[400px]" data-ui="track-rename-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("timeline.track.renameTitle") }}</DialogTitle>
          <DialogDescription>{{ t("timeline.track.renameDescription") }}</DialogDescription>
        </DialogHeader>
        <form class="grid gap-4" @submit.prevent="confirmRenameTrack">
          <div class="grid gap-2">
            <Label for="timeline-track-rename-input">{{ t("timeline.track.renameLabel") }}</Label>
            <Input
              id="timeline-track-rename-input"
              ref="renameTrackInputRef"
              v-model="renameTrackName"
              :placeholder="t('timeline.track.renamePlaceholder')"
              maxlength="60"
              autocomplete="off"
              @input="renameTrackError = ''"
            />
            <p v-if="renameTrackError" role="alert" class="text-xs text-destructive">{{ renameTrackError }}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" @click="isRenameTrackDialogOpen = false">
              {{ t("app.cancel") }}
            </Button>
            <Button type="submit">
              {{ t("timeline.track.renameConfirm") }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="isAttributePasteDialogOpen">
      <DialogContent class="sm:max-w-[420px]" data-ui="attribute-paste-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("timeline.attributes.pasteTitle") }}</DialogTitle>
          <DialogDescription>{{ t("timeline.attributes.pasteDescription") }}</DialogDescription>
        </DialogHeader>
        <form class="grid gap-3" @submit.prevent="confirmAttributePaste">
          <label class="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2 text-sm">
            <span>{{ t("timeline.attributes.transform") }}</span>
            <Switch v-model:checked="attributePasteOptions.transform" />
          </label>
          <label class="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2 text-sm">
            <span>{{ t("timeline.attributes.style") }}</span>
            <Switch v-model:checked="attributePasteOptions.style" />
          </label>
          <label class="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2 text-sm">
            <span>{{ t("timeline.attributes.keyframes") }}</span>
            <Switch v-model:checked="attributePasteOptions.keyframes" />
          </label>
          <label class="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2 text-sm">
            <span>{{ t("timeline.attributes.effects") }}</span>
            <Switch v-model:checked="attributePasteOptions.effects" />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" @click="isAttributePasteDialogOpen = false">{{ t("app.cancel") }}</Button>
            <Button type="submit">{{ t("timeline.attributes.pasteConfirm") }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="isMarkerEditDialogOpen">
      <DialogContent class="sm:max-w-[420px]" data-ui="timeline-marker-edit-dialog">
        <DialogHeader>
          <DialogTitle>{{ t("timeline.markers.editTitle") }}</DialogTitle>
          <DialogDescription>{{ t("timeline.markers.editDescription") }}</DialogDescription>
        </DialogHeader>
        <form class="grid gap-4" @submit.prevent="confirmMarkerEdit">
          <div class="grid gap-2">
            <Label for="timeline-marker-label-input">{{ t("timeline.markers.label") }}</Label>
            <Input
              id="timeline-marker-label-input"
              ref="markerEditInputRef"
              v-model="editingMarkerLabel"
              :disabled="Boolean(editingMarker && !isManualMarker(editingMarker))"
              :placeholder="t('timeline.markers.labelPlaceholder')"
              maxlength="80"
              autocomplete="off"
              data-ui="timeline-marker-label-input"
              @input="editingMarkerError = ''"
            />
          </div>
          <div class="grid gap-2">
            <Label for="timeline-marker-time-input">{{ t("timeline.markers.timeLabel") }}</Label>
            <Input
              id="timeline-marker-time-input"
              v-model="editingMarkerTime"
              :placeholder="formatTimelineTime(editingMarker?.timeMs ?? 0, { mode: timelineStore.timeDisplayMode, fps: timelineStore.fps })"
              autocomplete="off"
              class="font-mono tabular-nums"
              data-ui="timeline-marker-time-input"
              @input="editingMarkerError = ''"
            />
          </div>
          <p v-if="editingMarker && !isManualMarker(editingMarker)" class="text-xs text-muted-foreground">
            {{ t(isCutMarker(editingMarker) ? "timeline.shots.locked" : "timeline.markers.beatLabelLocked") }}
          </p>
          <p v-if="editingMarkerError" role="alert" class="text-xs text-destructive">{{ editingMarkerError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" @click="isMarkerEditDialogOpen = false">
              {{ t("app.cancel") }}
            </Button>
            <Button type="submit" data-ui="timeline-marker-edit-submit">
              {{ t("timeline.markers.saveEdit") }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.timeline-track-surface {
  min-height: 100%;
}
.timeline-track-locked {
  background-image: repeating-linear-gradient(
    -45deg,
    transparent,
    transparent 6px,
    color-mix(in oklab, var(--caution) 6%, transparent) 6px,
    color-mix(in oklab, var(--caution) 6%, transparent) 12px
  );
}
.timeline-marker-guide {
  border-left: 1px dashed color-mix(in oklab, var(--caution) 45%, transparent);
}
.timeline-marker-guide--beat {
  border-left-color: color-mix(in oklab, var(--constructive) 35%, transparent);
}
.timeline-marker-guide--cut {
  border-left-color: color-mix(in oklab, var(--primary) 60%, transparent);
}
.timeline-playhead::before {
  position: absolute;
  inset: 0;
  content: "";
  background: var(--primary);
  pointer-events: none;
}
.timeline-playhead--ruler::before {
  top: 13px;
}
.timeline-playhead__head {
  position: absolute;
  top: 2px;
  left: 50%;
  width: 10px;
  height: 13px;
  transform: translateX(-50%);
  background: var(--primary);
  clip-path: polygon(0 0, 100% 0, 100% 65%, 50% 100%, 0 65%);
}
.timeline-playhead__hit-area {
  position: absolute;
  inset-block: 0;
  left: 50%;
  width: 16px;
  transform: translateX(-50%);
  background: transparent;
  cursor: ew-resize;
}
</style>
