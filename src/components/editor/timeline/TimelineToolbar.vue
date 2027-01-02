<script setup lang="ts">
import { useCommandLabels } from "@/composables/useEditorCommands";
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { onClickOutside, useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { timelineTimeItems } from "@/config/menus";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { isWaveformView, WAVEFORM_VIEWS, type WaveformView } from "@/utils/audio/constants";
import {
  ArrowLeft,
  AudioLines,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronFirst,
  ChevronLast,
  ChevronRight,
  Clock,
  FolderPlus,
  Magnet,
  Music,
  MousePointer2,
  Pencil,
  Scan,
  Scissors,
  ScissorsLineDashed,
  Search,
  SplitSquareHorizontal,
  Trash2,
  Ungroup,
  X,
  ZoomIn,
  ZoomOut
} from "lucide-vue-next";
import {
  BEAT_SUBDIVISION_OPTIONS,
  clampBeatBpm,
  computeTapTempo,
  DEFAULT_BEAT_BPM,
  formatTimelineTime,
  getKeyframeToleranceMs,
  isBeatMarker,
  isCutMarker,
  isManualMarker,
  MAX_BEAT_BPM,
  MAX_TIMELINE_FPS,
  MIN_BEAT_BPM,
  MIN_TIMELINE_FPS,
  roundTimelineMs,
  roundTimelineZoom,
  TIMELINE_FPS_PRESETS,
  type BeatSubdivision
} from "@/core/timeline";
import { useAudioStore } from "@/stores/audio";
import { useTimelineStore } from "@/stores/timeline";
import type { TimelineDisplayMode, TimelineMarker } from "@/types/timeline";
import { runSplitAction } from "@/utils/splitAction";

const props = defineProps<{
  currentTimeDisplay: string;
  zoomScale: number;
  hasAudioTrack: boolean;
}>();

const emit = defineEmits<{
  (e: "zoom-in"): void;
  (e: "zoom-out"): void;
  (e: "zoom-fit"): void;
  (e: "edit-marker", marker: TimelineMarker): void;
  (e: "time-edit", action: (typeof timelineTimeItems)[number]["action"]): void;
  (e: "search"): void;
  (e: "transition"): void;
}>();

const { t } = useI18n();
const timelineStore = useTimelineStore();
const audioStore = useAudioStore();
const waveformView = defineModel<WaveformView>("waveformView", { required: true });
const waveformTitle = computed(() => t("audio.view", { mode: t(`audio.${waveformView.value}`) }));

const { combo, keys } = useCommandLabels();
const editOpen = ref(false);
const scrubTitle = computed(() => t("audio.scrub", { shortcut: combo("scrub") }));
const splitElementTitle = computed(() => `${t("menus.splitElement")} (${combo("split")})`);
const createGroupTitle = computed(() => t("groups.createHint", { shortcut: combo("group") }));
const ungroupTitle = computed(() => t("groups.ungroupHint", { shortcut: combo("ungroup") }));
const zoomFitTitle = computed(() => `${t("timeline.zoom.fitToTimeline")} (${combo("fitTimeline")})`);
const searchTitle = computed(() => t("timeline.search.openHint", { shortcut: combo("find") }));
const snapTitle = computed(() => t("timeline.snap.toggle", { shift: keys("cancelSnap")[0]?.[0] }));
const markerTitle = computed(() => t("timeline.markers.toggleAtPlayhead", { shortcut: combo("marker") }));
const previousTitle = computed(() => t("timeline.markers.previous", { shortcut: combo("previousMarker") }));
const nextTitle = computed(() => t("timeline.markers.next", { shortcut: combo("nextMarker") }));
const razorTitle = computed(() => t("menus.razorHint", { shortcut: combo("razor") }));
const formattedZoomLabel = computed(() => `${roundTimelineZoom(props.zoomScale)}%`);
const canSplitSelection = computed(() => timelineStore.canSplitClips(timelineStore.selectedClipIds));

const isTimebaseOpen = ref(false);
const triggerRef = ref<HTMLButtonElement | null>(null);
const popoverRef = ref<HTMLDivElement | null>(null);
const popoverPosition = ref({ left: 8, top: 44 });

const customFpsInput = ref<number | string>(timelineStore.fps);
const jumpTimeInput = ref(props.currentTimeDisplay);
const jumpInputRef = ref<InstanceType<typeof Input> | null>(null);

watch(
  () => timelineStore.fps,
  value => {
    customFpsInput.value = value;
  }
);

watch(
  () => props.currentTimeDisplay,
  value => {
    if (!isTimebaseOpen.value) return;
    if (document.activeElement !== jumpInputRef.value?.el) {
      jumpTimeInput.value = value;
    }
  }
);

const updatePopoverPosition = () => {
  const rect = triggerRef.value?.getBoundingClientRect();
  if (!rect) return;
  const width = 280;
  const height = popoverRef.value?.offsetHeight || 260;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const maxTop = Math.max(8, window.innerHeight - height - 8);
  popoverPosition.value = {
    left: Math.min(Math.max(8, rect.left), maxLeft),
    top: Math.min(rect.bottom + 4, maxTop)
  };
};

const toggleTimebasePopover = () => {
  isTimebaseOpen.value = !isTimebaseOpen.value;
  if (isTimebaseOpen.value) {
    isBeatPopoverOpen.value = false;
    jumpTimeInput.value = props.currentTimeDisplay;
    updatePopoverPosition();
    void nextTick(updatePopoverPosition);
  }
};

const isBeatPopoverOpen = ref(false);
const beatTriggerRef = ref<HTMLButtonElement | null>(null);
const beatPopoverRef = ref<HTMLDivElement | null>(null);
const beatPopoverPosition = ref({ left: 8, top: 44 });
const beatBpmInput = ref<number | string>(DEFAULT_BEAT_BPM);
const beatOffsetMsInput = ref<number | string>(0);
const beatEndMsInput = ref<number | string>(0);
const hasCustomBeatEnd = ref(false);
const beatSubdivision = ref<BeatSubdivision>(1);
const tapTimestamps = ref<number[]>([]);
const beatSensitivityInput = ref<number | string>(0.65);
const beatMinIntervalInput = ref<number | string>(180);
const detectingAudioBeats = ref(false);
const lastDetectedBeatCount = ref<number | null>(null);
const audioBeatError = ref("");
const selectedAudioClipId = computed(() =>
  timelineStore.isAudioClip(timelineStore.selectedClipId) ? timelineStore.selectedClipId : null
);

const isMarkerPopoverOpen = ref(false);
const markerTriggerRef = ref<HTMLButtonElement | null>(null);
const markerPopoverRef = ref<HTMLDivElement | null>(null);
const markerPopoverPosition = ref({ left: 8, top: 44 });
const markerFilter = ref<"all" | "manual">("all");
const markerFilterOptions = ["all", "manual"] as const;
const editingMarkerId = ref<string | null>(null);
const editingMarkerLabel = ref("");
const editingMarkerTime = ref("");
const editingMarkerError = ref("");

const markerItems = computed(() =>
  markerFilter.value === "manual" ? timelineStore.markers.filter(isManualMarker) : timelineStore.markers
);

const getMarkerListLabel = (marker: TimelineMarker) =>
  isCutMarker(marker) ? t("timeline.shots.name") :
    isBeatMarker(marker) ? t("timeline.markers.beatName") : marker.label || t("timeline.markers.unnamed");

const formatMarkerListTime = (marker: TimelineMarker) =>
  formatTimelineTime(marker.timeMs, {
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps
  });

const parseFiniteNumberInput = (value: number | string): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

const resolveDefaultBeatEndMs = () => {
  if (timelineStore.duration > 0) return roundTimelineMs(timelineStore.duration);
  if (!timelineStore.activeGroupPath.length && audioStore.audioResources.length > 0) {
    const maxAudioMs = audioStore.audioResources.reduce((max, item) => Math.max(max, item.duration || 0), 0);
    if (maxAudioMs > 0) return roundTimelineMs(maxAudioMs);
  }
  return 0;
};

watch(
  () => timelineStore.navigationRevision,
  () => {
    hasCustomBeatEnd.value = false;
    beatOffsetMsInput.value = 0;
    beatEndMsInput.value = resolveDefaultBeatEndMs();
    tapTimestamps.value = [];
  }
);

const updateBeatPopoverPosition = () => {
  const rect = beatTriggerRef.value?.getBoundingClientRect();
  if (!rect) return;
  const width = 288;
  const height = beatPopoverRef.value?.offsetHeight || 280;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const maxTop = Math.max(8, window.innerHeight - height - 8);
  beatPopoverPosition.value = {
    left: Math.min(Math.max(8, rect.left), maxLeft),
    top: Math.min(rect.bottom + 4, maxTop)
  };
};

const toggleBeatPopover = () => {
  isBeatPopoverOpen.value = !isBeatPopoverOpen.value;
  if (isBeatPopoverOpen.value) {
    isTimebaseOpen.value = false;
    tapTimestamps.value = [];
    const currentEnd = parseFiniteNumberInput(beatEndMsInput.value);
    if (!hasCustomBeatEnd.value || currentEnd === null || currentEnd <= 0) {
      beatEndMsInput.value = resolveDefaultBeatEndMs();
    }
    updateBeatPopoverPosition();
    void nextTick(updateBeatPopoverPosition);
  }
};

const updateMarkerPopoverPosition = () => {
  const rect = markerTriggerRef.value?.getBoundingClientRect();
  if (!rect) return;
  const width = 360;
  const height = markerPopoverRef.value?.offsetHeight || 360;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const maxTop = Math.max(8, window.innerHeight - height - 8);
  markerPopoverPosition.value = {
    left: Math.min(Math.max(8, rect.left), maxLeft),
    top: Math.min(rect.bottom + 4, maxTop)
  };
};

const toggleMarkerPopover = () => {
  isMarkerPopoverOpen.value = !isMarkerPopoverOpen.value;
  if (isMarkerPopoverOpen.value) {
    isTimebaseOpen.value = false;
    isBeatPopoverOpen.value = false;
    editingMarkerId.value = null;
    updateMarkerPopoverPosition();
    void nextTick(updateMarkerPopoverPosition);
  }
};

const selectMarkerFromList = (marker: TimelineMarker) => {
  timelineStore.seekToMarker(marker.timeMs);
  isMarkerPopoverOpen.value = false;
};

const navigateMarkers = (direction: -1 | 1) => {
  timelineStore.seekToAdjacentMarker(direction, { manualOnly: markerFilter.value === "manual" });
};

const beginInlineMarkerEdit = (marker: TimelineMarker) => {
  editingMarkerId.value = marker.id;
  editingMarkerLabel.value = marker.label && isManualMarker(marker) ? marker.label : "";
  editingMarkerTime.value = formatMarkerListTime(marker);
  editingMarkerError.value = "";
  void nextTick(() => {
    const input = markerPopoverRef.value?.querySelector<HTMLInputElement>("[data-marker-id] input:not(:disabled)");
    input?.focus();
    input?.select();
  });
};

const cancelInlineMarkerEdit = () => {
  editingMarkerId.value = null;
  editingMarkerError.value = "";
};

const commitInlineMarkerEdit = () => {
  const markerId = editingMarkerId.value;
  if (!markerId) return;
  const parsedTime = timelineStore.parseMarkerTime(markerId, editingMarkerTime.value);
  if (parsedTime === null) {
    editingMarkerError.value = t("timeline.markers.invalidTime");
    return;
  }
  if (!timelineStore.updateMarker(markerId, { timeMs: parsedTime, label: editingMarkerLabel.value })) {
    editingMarkerError.value = t("timeline.markers.editUnavailable");
    return;
  }
  cancelInlineMarkerEdit();
};

const subdivisionOptions = computed<Array<{ value: BeatSubdivision; label: string }>>(() => [
  { value: BEAT_SUBDIVISION_OPTIONS[0], label: t("timeline.beatMarkers.subdivisions.double") },
  { value: BEAT_SUBDIVISION_OPTIONS[1], label: t("timeline.beatMarkers.subdivisions.beat") },
  { value: BEAT_SUBDIVISION_OPTIONS[2], label: t("timeline.beatMarkers.subdivisions.half") }
]);

const commitBeatBpm = () => {
  const parsed = parseFiniteNumberInput(beatBpmInput.value);
  beatBpmInput.value = parsed === null ? DEFAULT_BEAT_BPM : clampBeatBpm(parsed);
};

const handleTapTempo = () => {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const next = computeTapTempo(tapTimestamps.value, now);
  tapTimestamps.value = next.timestampsMs;
  if (next.bpm !== null) {
    beatBpmInput.value = next.bpm;
  }
};

const setOffsetFromPlayhead = () => {
  beatOffsetMsInput.value = roundTimelineMs(timelineStore.currentTime);
};

const handleBeatEndInput = () => {
  hasCustomBeatEnd.value = true;
};

const handleGenerateBeats = () => {
  const parsedBpm = parseFiniteNumberInput(beatBpmInput.value);
  const bpm = parsedBpm === null ? DEFAULT_BEAT_BPM : clampBeatBpm(parsedBpm);
  const parsedOffset = parseFiniteNumberInput(beatOffsetMsInput.value);
  const startOffsetMs = roundTimelineMs(Math.max(0, parsedOffset ?? 0));
  const parsedEnd = parseFiniteNumberInput(beatEndMsInput.value);
  const endMs = roundTimelineMs(
    parsedEnd !== null && parsedEnd >= 0 ? parsedEnd : resolveDefaultBeatEndMs()
  );
  beatBpmInput.value = bpm;
  beatOffsetMsInput.value = startOffsetMs;
  beatEndMsInput.value = endMs;
  if (endMs < startOffsetMs) {
    return;
  }
  timelineStore.generateBeatMarkers({
    bpm,
    startOffsetMs,
    endMs,
    subdivision: beatSubdivision.value
  });
};

const handleDetectAudioBeats = async () => {
  const clipId = selectedAudioClipId.value;
  if (!clipId || detectingAudioBeats.value) return;
  const sensitivity = parseFiniteNumberInput(beatSensitivityInput.value);
  const minIntervalMs = parseFiniteNumberInput(beatMinIntervalInput.value);
  detectingAudioBeats.value = true;
  audioBeatError.value = "";
  try {
    const before = timelineStore.beatMarkerCount;
    const markers = await timelineStore.detectBeatMarkersFromClip({
      clipId,
      sensitivity: sensitivity === null ? 0.65 : Math.min(1, Math.max(0, sensitivity)),
      minIntervalMs: minIntervalMs === null ? 180 : Math.max(0, minIntervalMs)
    });
    lastDetectedBeatCount.value = Math.max(0, markers.length - before);
  } catch (error) {
    console.error("Failed to detect audio beats", error);
    audioBeatError.value = t("timeline.beatMarkers.detectError");
  } finally {
    detectingAudioBeats.value = false;
  }
};

onClickOutside(
  popoverRef,
  () => {
    isTimebaseOpen.value = false;
  },
  { ignore: [triggerRef] }
);

onClickOutside(
  beatPopoverRef,
  () => {
    isBeatPopoverOpen.value = false;
  },
  { ignore: [beatTriggerRef] }
);

onClickOutside(
  markerPopoverRef,
  () => {
    isMarkerPopoverOpen.value = false;
    cancelInlineMarkerEdit();
  },
  { ignore: [markerTriggerRef] }
);

useEventListener("keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape") {
    if (isTimebaseOpen.value) isTimebaseOpen.value = false;
    if (isBeatPopoverOpen.value) isBeatPopoverOpen.value = false;
    if (isMarkerPopoverOpen.value) isMarkerPopoverOpen.value = false;
    cancelInlineMarkerEdit();
  }
});
const positionOpenPopovers = () => {
  if (isTimebaseOpen.value) updatePopoverPosition();
  if (isBeatPopoverOpen.value) updateBeatPopoverPosition();
  if (isMarkerPopoverOpen.value) updateMarkerPopoverPosition();
};
useEventListener("resize", positionOpenPopovers);

onUnmounted(() => {
  isTimebaseOpen.value = false;
  isBeatPopoverOpen.value = false;
  isMarkerPopoverOpen.value = false;
});

const modeBadgeText = computed(() => {
  if (timelineStore.timeDisplayMode === "milliseconds") return "ms";
  return `${timelineStore.fps} FPS`;
});

const modeOptions = computed<Array<{ value: TimelineDisplayMode; label: string }>>(() => [
  { value: "frames", label: t("timeline.timebase.modes.frames") },
  { value: "milliseconds", label: t("timeline.timebase.modes.milliseconds") }
]);

const hasMarkerAtPlayhead = computed(() => {
  const tolerance = getKeyframeToleranceMs(timelineStore.fps);
  return timelineStore.markers.some(marker => Math.abs(marker.timeMs - timelineStore.currentTime) <= tolerance);
});

const commitCustomFps = () => {
  const parsed = Number(customFpsInput.value);
  if (Number.isFinite(parsed) && parsed > 0) {
    timelineStore.setFps(parsed);
  }
  customFpsInput.value = timelineStore.fps;
};

const formatCurrentTimeDisplay = () =>
  formatTimelineTime(timelineStore.currentTime, {
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps
  });

const commitJumpTime = () => {
  const jumped = timelineStore.jumpToTimecode(jumpTimeInput.value);
  jumpTimeInput.value = formatCurrentTimeDisplay();
  if (jumped) {
    isTimebaseOpen.value = false;
  }
};

const resetJumpTimeInput = () => {
  jumpTimeInput.value = formatCurrentTimeDisplay();
};

const cancelJumpTimeInput = () => {
  resetJumpTimeInput();
  isTimebaseOpen.value = false;
};
</script>

<template>
  <!-- 顶部工具栏 (VS Code Modern UI Action Bar) -->
  <div
    class="toolbar h-10 bg-panel flex items-center justify-between px-2 py-1 text-xs text-muted-foreground gap-3 shrink-0"
  >
    <div class="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-hidden" @scroll="positionOpenPopovers">
      <!-- 时间码与参考帧率触发器 -->
      <button
        ref="triggerRef"
        type="button"
        class="timebase-trigger"
        :aria-expanded="isTimebaseOpen"
        :title="t('timeline.timebase.triggerTitle')"
        data-ui="timebase-trigger"
        @click="toggleTimebasePopover"
      >
        <Clock class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="font-mono text-foreground tabular-nums">{{ props.currentTimeDisplay }}</span>
        <span class="h-3 w-px bg-border shrink-0"></span>
        <span class="font-mono text-[11px] text-muted-foreground tabular-nums">{{ modeBadgeText }}</span>
        <ChevronDown class="size-3 shrink-0 text-muted-foreground" />
      </button>

      <div class="mx-0.5 h-4 w-px bg-divider shrink-0"></div>

      <Popover v-model:open="editOpen">
        <PopoverTrigger as-child>
          <Button variant="ghost" size="sm" class="shrink-0 gap-1 text-xs" data-ui="timeline-edit-trigger">
            {{ t("timeline.ripple.edit") }}<ChevronDown class="size-3" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" class="w-max max-w-[90vw] p-1" data-ui="timeline-edit-menu">
          <Button
            v-for="item in timelineTimeItems" :key="item.id" variant="ghost" size="sm"
            class="flex w-full justify-between gap-4 text-xs" :data-menu-action="item.action"
            :disabled="'disabled' in item && item.disabled()" @click="editOpen = false; emit('time-edit', item.action)"
          >
            <span class="min-w-0 truncate">{{ t(item.labelKey) }}</span>
            <span v-if="item.id === 'selectForward' || item.id === 'selectBackward'" class="text-muted-foreground">
              {{ combo(item.id) }}
            </span>
          </Button>
        </PopoverContent>
      </Popover>

      <!-- 磁吸开关 & 时间轴标记 -->
      <button
        type="button"
        class="ui-icon-button border border-transparent"
        :class="{ 'border-secondary-border': timelineStore.snapEnabled }"
        :aria-pressed="timelineStore.snapEnabled"
        :title="snapTitle"
        :aria-label="snapTitle"
        data-ui="timeline-snap-toggle"
        @click="timelineStore.toggleSnap()"
      >
        <Magnet class="size-3.5" />
      </button>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        class="size-7 shrink-0 aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
        :aria-pressed="audioStore.scrubEnabled"
        :title="scrubTitle"
        :aria-label="scrubTitle"
        data-ui="audio-scrub-toggle"
        @click="audioStore.toggleScrub()"
      >
        <AudioLines class="size-3.5" />
      </Button>

      <button
        type="button"
        class="ui-icon-button border border-transparent"
        :class="{ 'marker-button--active': hasMarkerAtPlayhead }"
        :aria-pressed="hasMarkerAtPlayhead"
        :title="markerTitle"
        :aria-label="markerTitle"
        data-ui="timeline-marker-toggle"
        @click="timelineStore.toggleMarkerAtCurrentTime()"
      >
        <Bookmark class="size-3.5" :class="{ 'fill-current': hasMarkerAtPlayhead }" />
      </button>

      <button
        ref="beatTriggerRef"
        type="button"
        class="ui-icon-button border border-transparent"
        :class="{ 'border-secondary-border bg-secondary text-secondary-foreground': isBeatPopoverOpen }"
        :aria-expanded="isBeatPopoverOpen"
        :title="t('timeline.beatMarkers.triggerTitle')"
        :aria-label="t('timeline.beatMarkers.triggerTitle')"
        data-ui="timeline-beat-trigger"
        @click="toggleBeatPopover"
      >
        <Music class="size-3.5" />
      </button>

      <Select
        v-if="hasAudioTrack"
        :model-value="waveformView"
        @update:model-value="value => { if (isWaveformView(value)) waveformView = value; }"
      >
        <SelectTrigger
          data-ui="waveform-view"
          :title="waveformTitle"
          :aria-label="waveformTitle"
          size="sm"
          class="w-auto shrink-0 gap-0.5 border-transparent bg-transparent px-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <AudioLines class="size-3.5" aria-hidden="true" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="view in WAVEFORM_VIEWS" :key="view" :value="view">{{ t(`audio.${view}`) }}</SelectItem>
        </SelectContent>
      </Select>

      <button
        type="button"
        class="ui-icon-button border border-transparent"
        :title="searchTitle"
        :aria-label="searchTitle"
        data-ui="timeline-search-trigger"
        @click="emit('search')"
      >
        <Search class="size-3.5" />
      </button>

      <div
        class="inline-flex h-7 items-center rounded-sm border border-border bg-surface overflow-hidden shrink-0"
        data-ui="timeline-marker-nav"
      >
        <button
          type="button"
          class="inline-flex size-6 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
          v-if="timelineStore.markers.length"
          :title="previousTitle"
          :aria-label="previousTitle"
          @click="navigateMarkers(-1)"
        >
          <ChevronFirst class="size-3.5" />
        </button>
        <button
          ref="markerTriggerRef"
          type="button"
          class="min-w-7 px-1 font-mono text-[11px] tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground"
          :aria-expanded="isMarkerPopoverOpen"
          :title="t('timeline.markers.listTitle')"
          :aria-label="t('timeline.markers.listTitle')"
          data-ui="timeline-marker-list-trigger"
          @click="toggleMarkerPopover"
        >
          {{ markerItems.length }}
        </button>
        <button
          type="button"
          class="inline-flex size-6 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
          :title="t('timeline.markers.listTitle')"
          :aria-label="t('timeline.markers.listTitle')"
          data-ui="timeline-marker-list-open"
          @click="toggleMarkerPopover"
        >
          <ChevronDown class="size-3" :class="{ 'rotate-180': isMarkerPopoverOpen }" />
        </button>
        <button
          type="button"
          class="inline-flex size-6 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
          v-if="timelineStore.markers.length"
          :title="nextTitle"
          :aria-label="nextTitle"
          @click="navigateMarkers(1)"
        >
          <ChevronLast class="size-3.5" />
        </button>
        <div v-if="timelineStore.markers.length" class="h-3.5 w-px bg-border"></div>
        <button
          v-if="timelineStore.markers.length"
          type="button"
          class="inline-flex size-6 items-center justify-center text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          :title="t('timeline.markers.clearAll')"
          :aria-label="t('timeline.markers.clearAll')"
          data-ui="timeline-markers-clear"
          @click="timelineStore.clearMarkers()"
        >
          <Trash2 class="size-3" />
        </button>
      </div>

      <div class="mx-0.5 h-4 w-px bg-divider shrink-0"></div>

      <!-- 编组与分割工具 -->
      <button
        type="button"
        class="ui-icon-button"
        data-ui="select-tool"
        :class="{ 'bg-primary/15 text-primary': timelineStore.timelineToolMode === 'select' }"
        :title="t('menus.selectTool')"
        :aria-label="t('menus.selectTool')"
        @click="timelineStore.setTimelineToolMode('select')"
      >
        <MousePointer2 class="size-3.5" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="razor-tool"
        :class="{ 'bg-primary/15 text-primary': timelineStore.timelineToolMode === 'razor' }"
        :title="razorTitle"
        :aria-label="t('menus.razorTool')"
        @click="timelineStore.setTimelineToolMode('razor')"
      >
        <ScissorsLineDashed class="size-3.5" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="add-camera"
        :title="t('camera.addHint')"
        :aria-label="t('camera.add')"
        @click="timelineStore.addCameraClip()"
      >
        <Camera class="size-4" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="create-group"
        :title="createGroupTitle"
        :aria-label="t('groups.create')"
        :disabled="!timelineStore.canCreateGroup()"
        @click="timelineStore.createGroup()"
      >
        <FolderPlus class="size-4" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="ungroup"
        :title="ungroupTitle"
        :aria-label="t('groups.ungroup')"
        :disabled="!timelineStore.canUngroupClip()"
        @click="timelineStore.ungroupClip()"
      >
        <Ungroup class="size-4" />
      </button>
      <Button
        variant="ghost"
        size="icon"
        data-ui="insert-transition"
        :title="t('transitions.title')"
        :aria-label="t('transitions.title')"
        :disabled="timelineStore.effectScopeLocked || timelineStore.isTrackLocked(timelineStore.selectedTrackId)"
        @click="emit('transition')"
      >
        <SplitSquareHorizontal class="size-4" />
      </Button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="split-element"
        :title="splitElementTitle"
        :aria-label="t('menus.splitElement')"
        :disabled="!canSplitSelection"
        @click="runSplitAction(() => timelineStore.splitClips(timelineStore.selectedClipIds))"
      >
        <Scissors class="size-3.5" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="split-left"
        :title="t('menus.splitLeft')"
        :aria-label="t('menus.splitLeft')"
        :disabled="!canSplitSelection"
        @click="runSplitAction(() => timelineStore.splitClipsLeft(timelineStore.selectedClipIds))"
      >
        <ScissorsLineDashed class="size-3.5 rotate-180" />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        data-ui="split-right"
        :title="t('menus.splitRight')"
        :aria-label="t('menus.splitRight')"
        :disabled="!canSplitSelection"
        @click="runSplitAction(() => timelineStore.splitClipsRight(timelineStore.selectedClipIds))"
      >
        <ScissorsLineDashed class="size-3.5" />
      </button>
    </div>

    <div class="flex items-center gap-2 shrink-0">
      <span class="font-mono text-xs min-w-12 text-right tabular-nums" data-ui="timeline-zoom-label">{{
        formattedZoomLabel
      }}</span>
      <div class="flex gap-0.5 border border-border rounded-sm overflow-hidden bg-surface">
        <button
          type="button"
          class="size-7 inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
          @click="emit('zoom-out')"
          :aria-label="t('preview.zoom.out')"
          :title="t('preview.zoom.out')"
          data-ui="timeline-zoom-out"
        >
          <ZoomOut class="size-3.5" />
        </button>
        <div class="w-px bg-border"></div>
        <button
          type="button"
          class="size-7 inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
          @click="emit('zoom-fit')"
          :aria-label="t('timeline.zoom.fitToTimeline')"
          :title="zoomFitTitle"
          data-ui="timeline-zoom-fit"
        >
          <Scan class="size-3.5" />
        </button>
        <div class="w-px bg-border"></div>
        <button
          type="button"
          class="size-7 inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
          @click="emit('zoom-in')"
          :aria-label="t('preview.zoom.in')"
          :title="t('preview.zoom.in')"
          data-ui="timeline-zoom-in"
        >
          <ZoomIn class="size-3.5" />
        </button>
      </div>
    </div>
  </div>

  <!-- 分组层级面包屑 -->
  <nav
    class="flex min-h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2 text-xs"
    data-ui="group-breadcrumb"
    :aria-label="t('groups.root')"
  >
    <button
      v-if="timelineStore.activeGroupPath.length"
      type="button"
      class="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent"
      :title="t('groups.back')"
      :aria-label="t('groups.back')"
      @click="timelineStore.leaveGroup()"
    >
      <ArrowLeft class="size-3.5" />
    </button>
    <button
      type="button"
      class="shrink-0 rounded-sm px-2 py-1 hover:bg-accent"
      @click="timelineStore.navigateToGroup(0)"
    >
      {{ t("groups.root") }}
    </button>
    <template v-for="(group, index) in timelineStore.activeGroups" :key="group.id">
      <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
      <button
        type="button"
        class="max-w-48 shrink-0 truncate rounded-sm px-2 py-1 hover:bg-accent"
        :class="{ 'text-primary font-medium': index === timelineStore.activeGroups.length - 1 }"
        @click="timelineStore.navigateToGroup(index + 1)"
      >
        {{ group.name }}
      </button>
    </template>
  </nav>

  <!-- VS Code Modern UI 时间基准与参考帧率配置浮层 -->
  <Teleport to="body">
    <div
      v-if="isTimebaseOpen"
      ref="popoverRef"
      class="timebase-popover fixed z-50 w-72 rounded-md border border-border bg-popover p-2.5 text-popover-foreground select-none"
      :style="{ left: `${popoverPosition.left}px`, top: `${popoverPosition.top}px` }"
      data-ui="timebase-popover"
    >
      <!-- 1. 刻度模式切换 -->
      <div class="space-y-1.5">
        <span class="block text-[11px] font-medium text-muted-foreground">{{
          t("timeline.timebase.modeLabel")
        }}</span>
        <div class="grid grid-cols-2 gap-0.5 rounded-sm border border-border bg-surface p-0.5">
          <button
            v-for="option in modeOptions"
            :key="option.value"
            type="button"
            class="h-6 rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors truncate"
            :class="
              timelineStore.timeDisplayMode === option.value
                ? 'border-secondary-border bg-secondary text-secondary-foreground'
                : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
            "
            :data-ui="`timebase-mode-${option.value}`"
            @click="timelineStore.setTimeDisplayMode(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <!-- 2. 参考帧率 (FPS) -->
      <div class="space-y-1.5">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-medium text-muted-foreground">{{ t("timeline.timebase.fpsLabel") }}</span>
          <span class="font-mono text-[11px] tabular-nums text-tertiary">{{
            `${(1000 / timelineStore.fps).toFixed(2)} ms/f`
          }}</span>
        </div>
        <div class="grid grid-cols-[repeat(4,minmax(0,1fr))_4.25rem] gap-1">
          <button
            v-for="preset in TIMELINE_FPS_PRESETS"
            :key="preset"
            type="button"
            class="h-7 rounded-sm border font-mono text-xs tabular-nums transition-colors"
            :class="
              timelineStore.fps === preset
                ? 'border-secondary-border bg-secondary text-secondary-foreground font-medium'
                : 'border-border bg-surface text-foreground hover:bg-accent'
            "
            :data-ui="`fps-preset-${preset}`"
            @click="
              timelineStore.setFps(preset);
              timelineStore.setTimeDisplayMode('frames');
            "
          >
            {{ preset }}
          </button>
          <input
            v-model.number="customFpsInput"
            type="number"
            :min="MIN_TIMELINE_FPS"
            :max="MAX_TIMELINE_FPS"
            step="1"
            :aria-label="t('timeline.timebase.customFps')"
            class="vscode-number-input"
            @change="commitCustomFps"
            @keydown.enter.stop="($event.target as HTMLInputElement).blur()"
          />
        </div>
      </div>

      <div class="my-2.5 h-px bg-divider"></div>

      <!-- 3. 跳转到指定时间码 -->
      <div class="space-y-1.5">
        <span class="block text-[11px] font-medium text-muted-foreground">{{
          t("timeline.timebase.jumpLabel")
        }}</span>
        <div class="flex items-center gap-1.5">
          <Input
            ref="jumpInputRef"
            v-model="jumpTimeInput"
            type="text"
            :aria-label="t('timeline.timebase.jumpLabel')"
            :placeholder="props.currentTimeDisplay"
            class="h-7 min-w-0 flex-1 px-2 font-mono text-xs tabular-nums select-text"
            data-ui="timebase-jump-input"
            @keydown.enter.prevent.stop="commitJumpTime"
            @keydown.esc.prevent.stop="cancelJumpTimeInput"
            @blur="resetJumpTimeInput"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="h-7 shrink-0 px-2.5 text-xs"
            data-ui="timebase-jump-submit"
            @mousedown.prevent
            @click="commitJumpTime"
          >
            {{ t("timeline.timebase.jumpConfirm") }}
          </Button>
        </div>
      </div>
    </div>

    <div
      v-if="isBeatPopoverOpen"
      ref="beatPopoverRef"
      class="timebase-popover fixed z-50 w-72 rounded-md border border-border bg-popover p-2.5 text-popover-foreground select-none"
      :style="{ left: `${beatPopoverPosition.left}px`, top: `${beatPopoverPosition.top}px` }"
      data-ui="beat-markers-popover"
    >
      <div class="space-y-1.5">
        <span class="block text-[11px] font-medium text-muted-foreground">{{
          t("timeline.beatMarkers.bpmLabel")
        }}</span>
        <div class="flex items-center gap-1.5">
          <Input
            v-model.number="beatBpmInput"
            type="number"
            :min="MIN_BEAT_BPM"
            :max="MAX_BEAT_BPM"
            step="0.1"
            :aria-label="t('timeline.beatMarkers.bpmLabel')"
            class="h-7 min-w-0 flex-1 px-2 font-mono text-xs tabular-nums select-text"
            data-ui="beat-bpm-input"
            @change="commitBeatBpm"
            @keydown.enter.prevent.stop="commitBeatBpm"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="h-7 shrink-0 px-2.5 text-xs"
            :title="t('timeline.beatMarkers.tapTitle')"
            data-ui="beat-tap-button"
            @click="handleTapTempo"
          >
            {{ t("timeline.beatMarkers.tapButton") }}
          </Button>
        </div>
      </div>

      <div class="my-2.5 h-px bg-divider"></div>

      <div class="space-y-2" data-ui="audio-beat-detection">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-medium text-muted-foreground">{{ t("timeline.beatMarkers.detectAudio") }}</span>
          <span v-if="lastDetectedBeatCount !== null" class="font-mono text-[10px] tabular-nums text-tertiary">
            {{ t("timeline.beatMarkers.detectedCount", { n: lastDetectedBeatCount }) }}
          </span>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <Input
            v-model="beatSensitivityInput"
            type="number"
            min="0"
            max="1"
            step="0.05"
            :aria-label="t('timeline.beatMarkers.sensitivityLabel')"
            class="h-7 min-w-0 px-2 font-mono text-xs tabular-nums select-text"
            data-ui="beat-detection-sensitivity"
          />
          <Input
            v-model="beatMinIntervalInput"
            type="number"
            min="0"
            step="10"
            :aria-label="t('timeline.beatMarkers.minIntervalLabel')"
            class="h-7 min-w-0 px-2 font-mono text-xs tabular-nums select-text"
            data-ui="beat-detection-min-interval"
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          class="h-7 w-full text-xs"
          data-ui="beat-detection-submit"
          :title="t('timeline.beatMarkers.detectAudioTitle')"
          :disabled="!selectedAudioClipId || detectingAudioBeats"
          @click="handleDetectAudioBeats"
        >
          {{ detectingAudioBeats ? t("timeline.beatMarkers.detecting") : t("timeline.beatMarkers.detectAudio") }}
        </Button>
        <p v-if="!selectedAudioClipId" class="text-[10px] text-tertiary">
          {{ t("timeline.beatMarkers.noAudioClip") }}
        </p>
        <p v-if="audioBeatError" role="status" class="text-[10px] text-destructive" data-ui="audio-beat-error">
          {{ audioBeatError }}
        </p>
      </div>

      <div class="my-2.5 h-px bg-divider"></div>

      <div class="space-y-2">
        <div class="space-y-1">
          <span class="block text-[11px] font-medium text-muted-foreground">{{
            t("timeline.beatMarkers.offsetLabel")
          }}</span>
          <div class="flex items-center gap-1.5">
            <Input
              v-model.number="beatOffsetMsInput"
              type="number"
              min="0"
              step="10"
              :aria-label="t('timeline.beatMarkers.offsetLabel')"
              class="h-7 min-w-0 flex-1 px-2 font-mono text-xs tabular-nums select-text"
              data-ui="beat-offset-input"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-7 shrink-0 px-2 text-xs"
              data-ui="beat-offset-playhead"
              @click="setOffsetFromPlayhead"
            >
              {{ t("timeline.beatMarkers.usePlayhead") }}
            </Button>
          </div>
        </div>

        <div class="space-y-1">
          <span class="block text-[11px] font-medium text-muted-foreground">{{
            t("timeline.beatMarkers.endLabel")
          }}</span>
          <Input
            v-model.number="beatEndMsInput"
            type="number"
            min="0"
            step="100"
            :aria-label="t('timeline.beatMarkers.endLabel')"
            class="h-7 w-full px-2 font-mono text-xs tabular-nums select-text"
            data-ui="beat-end-input"
            @input="handleBeatEndInput"
          />
        </div>

        <div class="space-y-1">
          <span class="block text-[11px] font-medium text-muted-foreground">{{
            t("timeline.beatMarkers.subdivisionLabel")
          }}</span>
          <div class="grid grid-cols-3 gap-0.5 rounded-sm border border-border bg-surface p-0.5">
            <button
              v-for="option in subdivisionOptions"
              :key="option.value"
              type="button"
              class="h-6 rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors truncate"
              :class="
                beatSubdivision === option.value
                  ? 'border-secondary-border bg-secondary text-secondary-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
              "
              :aria-pressed="beatSubdivision === option.value"
              :data-ui="`beat-subdivision-${option.value}`"
              @click="beatSubdivision = option.value"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
      </div>

      <div class="my-2.5 h-px bg-divider"></div>

      <div class="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          class="h-7 flex-1 text-xs"
          data-ui="beat-generate-submit"
          @click="handleGenerateBeats"
        >
          {{ t("timeline.beatMarkers.generate") }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 shrink-0 px-2.5 text-xs text-destructive hover:text-destructive"
          :disabled="timelineStore.beatMarkerCount === 0"
          data-ui="beat-clear-submit"
          @click="timelineStore.clearBeatMarkers()"
        >
          {{ t("timeline.beatMarkers.clearBeats") }}
        </Button>
      </div>
    </div>

    <div
      v-if="isMarkerPopoverOpen"
      ref="markerPopoverRef"
      class="marker-popover fixed z-50 w-[360px] rounded-md border border-border bg-popover p-2.5 text-popover-foreground"
      :style="{ left: `${markerPopoverPosition.left}px`, top: `${markerPopoverPosition.top}px` }"
      data-ui="timeline-marker-popover"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-medium text-muted-foreground">{{ t("timeline.markers.listTitle") }}</span>
        <span class="font-mono text-[11px] tabular-nums text-tertiary">{{ markerItems.length }}</span>
        <Button size="sm" variant="outline" class="ml-auto" data-ui="timeline-detect-shots"
          @click="isMarkerPopoverOpen = false; timelineStore.shotCutDialogOpen = true">
          <Scan />{{ t("timeline.shots.title") }}
        </Button>
      </div>

      <div class="mt-2 grid grid-cols-2 gap-0.5 rounded-sm border border-border bg-surface p-0.5">
        <button
          v-for="filter in markerFilterOptions"
          :key="filter"
          type="button"
          class="h-6 rounded-[3px] border px-1.5 text-[11px] font-medium transition-colors"
          :class="
            markerFilter === filter
              ? 'border-secondary-border bg-secondary text-secondary-foreground'
              : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
          "
          :aria-pressed="markerFilter === filter"
          :data-ui="`timeline-marker-filter-${filter}`"
          @click="markerFilter = filter"
        >
          {{ filter === "all" ? t("timeline.markers.allFilter") : t("timeline.markers.manualFilter") }}
        </button>
      </div>

      <div class="mt-2 max-h-64 overflow-y-auto rounded-sm border border-border" data-ui="timeline-marker-list">
        <p v-if="markerItems.length === 0" class="px-3 py-4 text-center text-xs text-muted-foreground">
          {{ t("timeline.markers.empty") }}
        </p>
        <div
          v-for="marker in markerItems"
          v-else
          :key="marker.id"
          class="border-b border-border last:border-b-0"
          :data-marker-id="marker.id"
        >
          <div v-if="editingMarkerId === marker.id" class="grid gap-1.5 p-2">
            <Input
              v-model="editingMarkerLabel"
              type="text"
              :disabled="!isManualMarker(marker)"
              :placeholder="t('timeline.markers.labelPlaceholder')"
              :data-marker-edit-label="marker.id"
              :aria-label="t('timeline.markers.label')"
              maxlength="80"
              class="h-7 px-2 text-xs"
            />
            <div class="flex items-center gap-1.5">
              <Input
                v-model="editingMarkerTime"
                type="text"
                :aria-label="t('timeline.markers.timeLabel')"
                class="h-7 min-w-0 flex-1 px-2 font-mono text-xs tabular-nums"
                @keydown.enter.prevent.stop="commitInlineMarkerEdit"
              />
              <button
                type="button"
                class="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-primary hover:bg-accent"
                :title="t('timeline.markers.saveEdit')"
                :aria-label="t('timeline.markers.saveEdit')"
                data-ui="timeline-marker-inline-save"
                @click="commitInlineMarkerEdit"
              >
                <Check class="size-3.5" />
              </button>
              <button
                type="button"
                class="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent"
                :title="t('app.cancel')"
                :aria-label="t('app.cancel')"
                data-ui="timeline-marker-inline-cancel"
                @click="cancelInlineMarkerEdit"
              >
                <X class="size-3.5" />
              </button>
            </div>
            <p v-if="editingMarkerError" role="alert" class="text-[11px] text-destructive">{{ editingMarkerError }}</p>
          </div>
          <div v-else class="flex items-center gap-1 px-2 py-1.5 hover:bg-accent/50">
            <button
              type="button"
              class="min-w-0 flex-1 text-left"
              :title="t('timeline.markers.itemTitle', { time: formatMarkerListTime(marker) })"
              :data-marker-select="marker.id"
              @click="selectMarkerFromList(marker)"
            >
              <span class="flex min-w-0 items-center gap-1.5">
                <span
                  class="size-2 shrink-0 rounded-full"
                  :class="isCutMarker(marker) ? 'bg-primary' : isBeatMarker(marker) ? 'bg-constructive' : 'bg-caution'"
                  :data-marker-kind="isCutMarker(marker) ? 'cut' : isBeatMarker(marker) ? 'beat' : 'manual'"
                ></span>
                <span class="min-w-0 flex-1 truncate text-xs">{{ getMarkerListLabel(marker) }}</span>
                <span class="shrink-0 font-mono text-[10px] tabular-nums text-tertiary">{{ formatMarkerListTime(marker) }}</span>
              </span>
            </button>
            <button
              type="button"
              class="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              :title="t('timeline.markers.edit')"
              :aria-label="t('timeline.markers.edit')"
              :data-marker-edit="marker.id"
              @click="beginInlineMarkerEdit(marker)"
            >
              <Pencil class="size-3" />
            </button>
            <button
              type="button"
              class="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
              :title="t('timeline.markers.delete')"
              :aria-label="t('timeline.markers.delete')"
              :data-marker-delete="marker.id"
              @click="timelineStore.removeMarker(marker.id)"
            >
              <Trash2 class="size-3" />
            </button>
          </div>
        </div>
      </div>

      <div class="mt-2 flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 flex-1 px-2 text-[11px]"
          data-ui="timeline-markers-clear-manual"
          @click="timelineStore.clearMarkers('manual')"
        >
          {{ t("timeline.markers.clearManual") }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 flex-1 px-2 text-[11px]"
          data-ui="timeline-markers-clear-beats"
          @click="timelineStore.clearMarkers('beat')"
        >
          {{ t("timeline.markers.clearBeats") }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 shrink-0 px-2 text-[11px] text-destructive hover:text-destructive"
          data-ui="timeline-markers-clear-all"
          @click="timelineStore.clearMarkers()"
        >
          {{ t("timeline.markers.clearAll") }}
        </Button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.timebase-trigger {
  height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-inline: 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  flex-shrink: 0;
}

.timebase-trigger:hover {
  background: var(--accent);
  border-color: var(--tertiary);
}

.timebase-trigger[aria-expanded="true"] {
  border-color: var(--secondary-border);
  background: var(--secondary);
}

.marker-button--active {
  background: color-mix(in oklab, var(--caution) 18%, var(--surface)) !important;
  border-color: color-mix(in oklab, var(--caution) 48%, var(--border)) !important;
  color: var(--caution) !important;
}

.timebase-popover {
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.24);
}

.marker-popover {
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.24);
}

.vscode-number-input {
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  padding-inline: 6px;
  text-align: center;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--foreground);
  appearance: textfield;
}

.vscode-number-input::-webkit-inner-spin-button,
.vscode-number-input::-webkit-outer-spin-button {
  appearance: none;
}

.vscode-number-input:focus {
  border-color: var(--primary);
  outline: none;
}
</style>
