<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCommandLabels } from "@/composables/useEditorCommands";
import { useElementSize, useMutationObserver } from "@vueuse/core";
import {
  DEFAULT_TIMELINE_FPS,
  formatTimelineTime,
  getGridPixel,
  getPixelsPerSecond,
  getRulerTicks,
  isBeatMarker,
  isCutMarker,
  isManualMarker,
  computeWorkAreaResize,
  computeWorkAreaShift,
  resolveTimelineSnap,
  roundTimelineMs
} from "@/core/timeline";
import type {
  TimelineDisplayMode,
  TimelineMarker,
  TimelineSnapCandidate,
  TimelineSnapKind,
  TimelineWorkAreaRange
} from "@/types/timeline";

type Props = {
  scale?: number; // 缩放比例 (MIN_TIMELINE_ZOOM..MAX_TIMELINE_ZOOM)
  scrollLeft?: number; // 滚动偏移量（像素）
  paddingLeft?: number; // 左侧内边距（像素），用于对齐轨道
  mode?: TimelineDisplayMode;
  fps?: number;
  markers?: TimelineMarker[];
  snapCandidates?: TimelineSnapCandidate[];
  snapEnabled?: boolean;
  durationMs?: number;
  workArea?: TimelineWorkAreaRange | null;
  loopEnabled?: boolean;
};

const props = withDefaults(defineProps<Props>(), {
  scale: 50,
  scrollLeft: 0,
  paddingLeft: 8,
  mode: "frames",
  fps: DEFAULT_TIMELINE_FPS,
  markers: () => [],
  snapCandidates: () => [],
  snapEnabled: true,
  durationMs: Number.POSITIVE_INFINITY,
  workArea: null,
  loopEnabled: false
});

const emit = defineEmits<{
  (e: "click", timeMs: number, shiftKey: boolean): void;
  (e: "select-marker", timeMs: number): void;
  (e: "remove-marker", markerId: string): void;
  (e: "update-marker", markerId: string, timeMs: number): void;
  (e: "edit-marker", marker: TimelineMarker): void;
  (e: "marker-contextmenu", event: MouseEvent, marker: TimelineMarker): void;
  (e: "clear-work-area"): void;
  (e: "update-work-area", range: TimelineWorkAreaRange): void;
  (e: "ruler-contextmenu", event: MouseEvent, timeMs: number): void;
}>();

const { t } = useI18n();
const { combo } = useCommandLabels();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
const { width: containerWidth } = useElementSize(containerRef);
let resizeObserver: ResizeObserver | null = null;

// 根据点击位置计算对应的原始时间（毫秒）
const getTimeFromX = (clientX: number): number => {
  const container = containerRef.value;
  if (!container) return 0;

  const rect = container.getBoundingClientRect();
  const relativeX = clientX - rect.left - props.paddingLeft + props.scrollLeft;
  const pps = getPixelsPerSecond(props.scale);
  if (pps <= 0) return 0;

  return roundTimelineMs(Math.max(0, (relativeX / pps) * 1000));
};

const draggingMarkerId = ref<string | null>(null);
const draggingMarkerTime = ref<number | null>(null);
const draggingMarkerX = ref(0);
const draggingMarkerSnapKind = ref<TimelineSnapKind | null>(null);
let markerDragStartTime = 0;
let markerDragMoved = false;
let markerDragRafId: number | null = null;
let pendingMarkerDragInput: { clientX: number; shiftKey: boolean } | null = null;
let suppressMarkerClick = false;

const getMarkerSnapLabel = (kind: TimelineSnapKind | null) => {
  if (!kind) return "";
  return t(`timeline.snap.${kind}`);
};

const markerDragTooltip = computed(() => {
  if (draggingMarkerTime.value === null) return "";
  const time = formatMarkerLabel(draggingMarkerTime.value);
  const snap = getMarkerSnapLabel(draggingMarkerSnapKind.value);
  return snap ? t("timeline.snap.indicator", { label: `${snap} · ${time}` }) : time;
});

const resolveMarkerDragTime = (clientX: number, shiftKey: boolean) => {
  const rawTimeMs = getTimeFromX(clientX);
  const currentTime = draggingMarkerTime.value ?? markerDragStartTime;
  const candidates = props.snapCandidates.filter(
    candidate => candidate.kind !== "marker" || Math.abs(candidate.timeMs - markerDragStartTime) > 0.1
  );
  const resolved = resolveTimelineSnap(rawTimeMs, {
    candidates,
    pixelsPerSecond: getPixelsPerSecond(props.scale),
    mode: props.mode,
    fps: props.fps,
    snapEnabled: props.snapEnabled,
    disableSnap: shiftKey,
    maxTimeMs: props.durationMs
  });
  return {
    timeMs: resolved.timeMs,
    kind: resolved.kind,
    moved: Math.abs(resolved.timeMs - markerDragStartTime) > 0.1 || Math.abs(rawTimeMs - currentTime) > 0.1
  };
};

const applyMarkerDragInput = (input: { clientX: number; shiftKey: boolean }) => {
  if (!draggingMarkerId.value) return;
  const resolved = resolveMarkerDragTime(input.clientX, input.shiftKey);
  draggingMarkerTime.value = resolved.timeMs;
  draggingMarkerSnapKind.value = resolved.kind;
  draggingMarkerX.value = props.paddingLeft + getGridPixel(props.scale, resolved.timeMs) - props.scrollLeft;
  markerDragMoved = markerDragMoved || resolved.moved;
};

const cancelPendingMarkerDragFrame = () => {
  pendingMarkerDragInput = null;
  if (markerDragRafId !== null) {
    if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(markerDragRafId);
    }
    markerDragRafId = null;
  }
};

const flushPendingMarkerDragFrame = () => {
  if (markerDragRafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(markerDragRafId);
  }
  markerDragRafId = null;
  const input = pendingMarkerDragInput;
  pendingMarkerDragInput = null;
  if (input) applyMarkerDragInput(input);
};

const handleMarkerDragMove = (event: MouseEvent) => {
  if (!draggingMarkerId.value) return;
  const input = { clientX: event.clientX, shiftKey: Boolean(event.shiftKey) };
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    pendingMarkerDragInput = input;
    if (markerDragRafId === null) {
      markerDragRafId = window.requestAnimationFrame(() => {
        markerDragRafId = null;
        const nextInput = pendingMarkerDragInput;
        pendingMarkerDragInput = null;
        if (nextInput) applyMarkerDragInput(nextInput);
      });
    }
    return;
  }
  applyMarkerDragInput(input);
};

const clearMarkerDragListeners = () => {
  cancelPendingMarkerDragFrame();
  if (typeof window !== "undefined") {
    window.removeEventListener("mousemove", handleMarkerDragMove);
    window.removeEventListener("mouseup", stopMarkerDrag);
  }
  if (typeof document !== "undefined") document.body.style.cursor = "";
};

const stopMarkerDrag = () => {
  if (!draggingMarkerId.value) return;
  flushPendingMarkerDragFrame();
  const markerId = draggingMarkerId.value;
  const nextTime = draggingMarkerTime.value ?? markerDragStartTime;
  const shouldCommit = markerDragMoved && Math.abs(nextTime - markerDragStartTime) > 0.1;
  clearMarkerDragListeners();
  draggingMarkerId.value = null;
  draggingMarkerTime.value = null;
  draggingMarkerSnapKind.value = null;
  if (shouldCommit) {
    suppressMarkerClick = true;
    emit("update-marker", markerId, nextTime);
  }
};

const startMarkerDrag = (event: MouseEvent, marker: TimelineMarker) => {
  if (event.button !== 0 || !isManualMarker(marker)) return;
  event.preventDefault();
  event.stopPropagation();
  clearMarkerDragListeners();
  draggingMarkerId.value = marker.id;
  draggingMarkerTime.value = marker.timeMs;
  draggingMarkerX.value = props.paddingLeft + getGridPixel(props.scale, marker.timeMs) - props.scrollLeft;
  draggingMarkerSnapKind.value = null;
  markerDragStartTime = marker.timeMs;
  markerDragMoved = false;
  document.body.style.cursor = "ew-resize";
  window.addEventListener("mousemove", handleMarkerDragMove);
  window.addEventListener("mouseup", stopMarkerDrag);
};

const handleClick = (event: MouseEvent) => {
  if (suppressWorkAreaClick) {
    suppressWorkAreaClick = false;
    event.preventDefault();
    return;
  }
  const timeMs = getTimeFromX(event.clientX);
  emit("click", timeMs, event.shiftKey);
};

const visibleMarkers = computed(() => {
  const maxWidth = containerWidth.value || 1600;
  const positioned = props.markers.map(marker => {
    const previewTime = draggingMarkerId.value === marker.id ? draggingMarkerTime.value : null;
    const displayMarker = previewTime === null ? marker : { ...marker, timeMs: previewTime };
    return {
      marker: displayMarker,
      x: props.paddingLeft + getGridPixel(props.scale, displayMarker.timeMs) - props.scrollLeft
    };
  });
  return positioned
    .map((item, index, items) => {
      if (!item.marker.label || !isManualMarker(item.marker)) return { ...item, showLabel: false };
      const nearestMarkerDistance = items.reduce((nearest, candidate, candidateIndex) => {
        if (candidateIndex === index) return nearest;
        return Math.min(nearest, Math.abs(candidate.x - item.x));
      }, Number.POSITIVE_INFINITY);
      return {
        ...item,
        showLabel: draggingMarkerId.value === item.marker.id || nearestMarkerDistance >= 72
      };
    })
    .filter(item => item.x >= -16 && item.x <= maxWidth + 16);
});

const formatMarkerLabel = (timeMs: number) =>
  formatTimelineTime(timeMs, {
    mode: props.mode,
    fps: props.fps
  });

const getMarkerTitle = (marker: TimelineMarker) =>
  t(isCutMarker(marker) ? "timeline.shots.itemTitle" : isBeatMarker(marker) ? "timeline.beatMarkers.beatItemTitle" : "timeline.markers.itemTitle", {
    time: formatMarkerLabel(marker.timeMs)
  });

const handleMarkerClick = (event: MouseEvent, marker: TimelineMarker) => {
  if (suppressMarkerClick) {
    suppressMarkerClick = false;
    event.preventDefault();
    return;
  }
  if (event.altKey) {
    emit("remove-marker", marker.id);
    return;
  }
  emit("select-marker", marker.timeMs);
};

type WorkAreaDragMode = "in" | "out" | "shift";
const WORK_AREA_DRAG_THRESHOLD_PX = 3;

const draggingWorkArea = ref<WorkAreaDragMode | null>(null);
const workAreaDragPreview = ref<TimelineWorkAreaRange | null>(null);
const workAreaDragSnapKind = ref<TimelineSnapKind | null>(null);
const workAreaDragTooltipX = ref(0);
let workAreaDragInitial: TimelineWorkAreaRange | null = null;
let workAreaDragStartClientX = 0;
let workAreaDragMoved = false;
let workAreaDragRafId: number | null = null;
let pendingWorkAreaDragInput: { clientX: number; shiftKey: boolean } | null = null;
let suppressWorkAreaClick = false;

const workAreaDragTooltip = computed(() => {
  const range = workAreaDragPreview.value;
  if (!range) return "";
  const snap = workAreaDragSnapKind.value ? getMarkerSnapLabel(workAreaDragSnapKind.value) : "";
  const label = `${formatMarkerLabel(range.startMs)} – ${formatMarkerLabel(range.endMs)} · ${formatMarkerLabel(
    range.endMs - range.startMs
  )}`;
  return snap ? t("timeline.snap.indicator", { label: `${snap} · ${label}` }) : label;
});

const applyWorkAreaDragInput = (input: { clientX: number; shiftKey: boolean }) => {
  const initial = workAreaDragInitial;
  const mode = draggingWorkArea.value;
  if (!initial || !mode) return;
  if (Math.abs(input.clientX - workAreaDragStartClientX) < WORK_AREA_DRAG_THRESHOLD_PX) return;

  const rawTimeMs = getTimeFromX(input.clientX);
  const initialTimeMs = getTimeFromX(workAreaDragStartClientX);
  let nextRange: TimelineWorkAreaRange;
  if (mode === "shift") {
    const spanMs = initial.endMs - initial.startMs;
    const snappedStart = resolveTimelineSnap(initial.startMs + (rawTimeMs - initialTimeMs), {
      candidates: props.snapCandidates,
      pixelsPerSecond: getPixelsPerSecond(props.scale),
      mode: props.mode,
      fps: props.fps,
      snapEnabled: props.snapEnabled,
      disableSnap: input.shiftKey,
      maxTimeMs: props.durationMs,
      clipDurationMs: spanMs
    });
    workAreaDragSnapKind.value = snappedStart.kind;
    nextRange = computeWorkAreaShift(initial, snappedStart.timeMs - initial.startMs, {
      durationMs: props.durationMs
    });
  } else {
    const snapped = resolveTimelineSnap(rawTimeMs, {
      candidates: props.snapCandidates,
      pixelsPerSecond: getPixelsPerSecond(props.scale),
      mode: props.mode,
      fps: props.fps,
      snapEnabled: props.snapEnabled,
      disableSnap: input.shiftKey,
      maxTimeMs: props.durationMs
    });
    workAreaDragSnapKind.value = snapped.kind;
    nextRange = computeWorkAreaResize(initial, mode, snapped.timeMs, { durationMs: props.durationMs, fps: props.fps });
  }

  workAreaDragMoved =
    workAreaDragMoved ||
    Math.abs(nextRange.startMs - initial.startMs) > 0.1 ||
    Math.abs(nextRange.endMs - initial.endMs) > 0.1;
  workAreaDragPreview.value = nextRange;
  const centerTimeMs = mode === "in" ? nextRange.startMs : mode === "out" ? nextRange.endMs : (nextRange.startMs + nextRange.endMs) / 2;
  workAreaDragTooltipX.value = props.paddingLeft + getGridPixel(props.scale, centerTimeMs) - props.scrollLeft;
};

const cancelPendingWorkAreaDragFrame = () => {
  pendingWorkAreaDragInput = null;
  if (workAreaDragRafId !== null) {
    window.cancelAnimationFrame(workAreaDragRafId);
    workAreaDragRafId = null;
  }
};

const handleWorkAreaDragMove = (event: MouseEvent) => {
  if (!draggingWorkArea.value) return;
  pendingWorkAreaDragInput = { clientX: event.clientX, shiftKey: Boolean(event.shiftKey) };
  if (workAreaDragRafId === null) {
    workAreaDragRafId = window.requestAnimationFrame(() => {
      workAreaDragRafId = null;
      const input = pendingWorkAreaDragInput;
      pendingWorkAreaDragInput = null;
      if (input) applyWorkAreaDragInput(input);
    });
  }
};

const clearWorkAreaDragListeners = () => {
  cancelPendingWorkAreaDragFrame();
  window.removeEventListener("mousemove", handleWorkAreaDragMove);
  window.removeEventListener("mouseup", stopWorkAreaDrag);
  window.removeEventListener("keydown", handleWorkAreaDragKeyDown);
  document.body.style.cursor = "";
};

const finishWorkAreaDrag = (cancelled: boolean) => {
  if (!draggingWorkArea.value) return;
  const initial = workAreaDragInitial;
  const preview = workAreaDragPreview.value;
  clearWorkAreaDragListeners();
  draggingWorkArea.value = null;
  workAreaDragInitial = null;
  workAreaDragPreview.value = null;
  workAreaDragSnapKind.value = null;
  if (!cancelled && initial && preview && workAreaDragMoved) {
    suppressWorkAreaClick = true;
    emit("update-work-area", preview);
  }
  workAreaDragMoved = false;
};

const stopWorkAreaDrag = () => finishWorkAreaDrag(false);

const handleWorkAreaDragKeyDown = (event: KeyboardEvent) => {
  if (event.key === "Escape") {
    event.preventDefault();
    finishWorkAreaDrag(true);
  }
};

const startWorkAreaDrag = (event: MouseEvent, mode: WorkAreaDragMode) => {
  if (event.button !== 0 || !props.workArea) return;
  event.stopPropagation();
  draggingWorkArea.value = mode;
  workAreaDragInitial = { ...props.workArea };
  workAreaDragPreview.value = { ...props.workArea };
  workAreaDragStartClientX = event.clientX;
  workAreaDragMoved = false;
  document.body.style.cursor = mode === "shift" ? "grabbing" : "ew-resize";
  window.addEventListener("mousemove", handleWorkAreaDragMove);
  window.addEventListener("mouseup", stopWorkAreaDrag);
  window.addEventListener("keydown", handleWorkAreaDragKeyDown);
};

const handleMarkerDoubleClick = (event: MouseEvent, marker: TimelineMarker) => {
  if (!isManualMarker(marker)) return;
  event.preventDefault();
  event.stopPropagation();
  emit("edit-marker", marker);
};

const workAreaLayout = computed(() => {
  const range = workAreaDragPreview.value ?? props.workArea;
  if (!range) return null;
  const rawStartX = props.paddingLeft + getGridPixel(props.scale, range.startMs) - props.scrollLeft;
  const rawEndX = props.paddingLeft + getGridPixel(props.scale, range.endMs) - props.scrollLeft;
  const maxWidth = containerWidth.value || 1600;
  if (rawEndX < -16 || rawStartX > maxWidth + 16) return null;
  const left = Math.max(-16, rawStartX);
  const right = Math.min(maxWidth + 16, rawEndX);
  return {
    left,
    width: Math.max(2, right - left),
    showInEdge: rawStartX >= -8 && rawStartX <= maxWidth + 8,
    showOutEdge: rawEndX >= -8 && rawEndX <= maxWidth + 8,
    title: t("timeline.workArea.rangeTitle", {
      shortcut: combo("areaClear"),
      start: formatMarkerLabel(range.startMs),
      end: formatMarkerLabel(range.endMs)
    }),
    inLabel: t("timeline.workArea.inMarker", { time: formatMarkerLabel(range.startMs) }),
    outLabel: t("timeline.workArea.outMarker", { time: formatMarkerLabel(range.endMs) })
  };
});

// 颜色配置
const getThemeColors = () => {
  // 面板会覆盖主题变量，Canvas 应使用标尺所在面板的实际配色。
  const styles = getComputedStyle(containerRef.value ?? document.documentElement);
  const foreground = styles.getPropertyValue("--foreground").trim() || "hsl(0 0% 87%)";
  const muted = styles.getPropertyValue("--muted-foreground").trim() || "hsl(0 0% 56%)";
  const tertiary = styles.getPropertyValue("--tertiary").trim() || muted;

  return {
    background: "transparent",
    majorTick: foreground,
    mediumTick: muted,
    minorTick: `color-mix(in oklab, ${muted} 45%, transparent)`,
    text: foreground,
    subText: tertiary
  };
};

const tickHeight = {
  major: 13,
  medium: 8,
  minor: 4
};

const textAreaHeight = 14;

const drawRuler = () => {
  const canvas = canvasRef.value;
  const container = containerRef.value;
  if (!canvas || !container) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = container.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  canvas.style.width = `${rect.width}px`;
  canvas.style.height = `${rect.height}px`;
  ctx.scale(dpr, dpr);

  const width = rect.width;
  const height = rect.height;
  const colors = getThemeColors();

  ctx.clearRect(0, 0, width, height);

  const pps = getPixelsPerSecond(props.scale);
  if (pps <= 0) return;

  const bufferPixel = 100;
  const startPixel = -bufferPixel;
  const endPixel = width + bufferPixel;

  const rawStartTime = ((startPixel - props.paddingLeft + props.scrollLeft) * 1000) / pps;
  const rawEndTime = ((endPixel - props.paddingLeft + props.scrollLeft) * 1000) / pps;

  const ticks = getRulerTicks({
    startTimeMs: rawStartTime,
    endTimeMs: rawEndTime,
    scale: props.scale,
    mode: props.mode,
    fps: props.fps
  });

  for (const tick of ticks) {
    const x = props.paddingLeft + getGridPixel(props.scale, tick.timeMs) - props.scrollLeft;
    if (x < -60 || x > width + 60) continue;

    let tickH = tickHeight.minor;
    let tickColor = colors.minorTick;

    if (tick.kind === "major") {
      tickH = tickHeight.major;
      tickColor = colors.majorTick;
      if (tick.label) {
        ctx.fillStyle = colors.text;
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        ctx.textAlign = tick.timeMs <= 0.05 ? "left" : "center";
        ctx.fillText(tick.label, tick.timeMs <= 0.05 ? x + 2 : x, textAreaHeight - 2);
      }
    } else if (tick.kind === "medium") {
      tickH = tickHeight.medium;
      tickColor = colors.mediumTick;
      if (tick.label) {
        ctx.fillStyle = colors.subText;
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.fillText(tick.label, x, textAreaHeight - 2);
      }
    }

    ctx.beginPath();
    ctx.strokeStyle = tickColor;
    ctx.lineWidth = 1;
    const tickX = Math.round(x) + 0.5;
    ctx.moveTo(tickX, height);
    ctx.lineTo(tickX, height - tickH);
    ctx.stroke();
  }
};

useMutationObserver(() => document.documentElement, drawRuler, {
  attributes: true,
  attributeFilter: ["class"]
});

watch(
  () => [props.scale, props.scrollLeft, props.paddingLeft, props.mode, props.fps],
  drawRuler,
  { immediate: false }
);

onMounted(() => {
  drawRuler();
  if (containerRef.value) {
    resizeObserver = new ResizeObserver(() => {
      drawRuler();
    });
    resizeObserver.observe(containerRef.value);
  }
});

onUnmounted(() => {
  clearMarkerDragListeners();
  clearWorkAreaDragListeners();
  resizeObserver?.disconnect();
});
</script>

<template>
  <div
    ref="containerRef"
    class="time-ruler w-full h-full relative cursor-pointer"
    @click="handleClick"
    @contextmenu.prevent.stop="emit('ruler-contextmenu', $event, getTimeFromX($event.clientX))"
  >
    <div
      v-if="workAreaLayout"
      class="ruler-work-area"
      :class="{
        'ruler-work-area--active': props.loopEnabled,
        'ruler-work-area--dragging': draggingWorkArea,
      }"
      :style="{ left: `${workAreaLayout.left}px`, width: `${workAreaLayout.width}px` }"
      :title="workAreaLayout.title"
      :data-loop-active="props.loopEnabled ? 'true' : 'false'"
      data-ui="timeline-work-area"
      @mousedown.stop="startWorkAreaDrag($event, 'shift')"
      @dblclick.stop="emit('clear-work-area')"
      @contextmenu.prevent.stop="emit('ruler-contextmenu', $event, getTimeFromX($event.clientX))"
    >
      <span
        v-if="workAreaLayout.showInEdge"
        class="ruler-work-area__edge ruler-work-area__edge--in"
        :aria-label="workAreaLayout.inLabel"
        data-ui="timeline-work-area-in"
        @mousedown.stop="startWorkAreaDrag($event, 'in')"
      ></span>
      <span
        v-if="workAreaLayout.showOutEdge"
        class="ruler-work-area__edge ruler-work-area__edge--out"
        :aria-label="workAreaLayout.outLabel"
        data-ui="timeline-work-area-out"
        @mousedown.stop="startWorkAreaDrag($event, 'out')"
      ></span>
    </div>
    <canvas ref="canvasRef" class="time-ruler-canvas absolute inset-0 pointer-events-none"></canvas>
    <div
      v-for="{ marker, x, showLabel } in visibleMarkers"
      :key="marker.id"
      class="ruler-marker-wrap"
      :class="{ 'ruler-marker-wrap--dragging': draggingMarkerId === marker.id }"
      :style="{ left: `${x}px` }"
    >
      <button
        type="button"
        class="ruler-marker"
        :class="{ 'ruler-marker--beat': isBeatMarker(marker), 'ruler-marker--cut': isCutMarker(marker) }"
        :title="getMarkerTitle(marker)"
        :aria-label="getMarkerTitle(marker)"
        :aria-grabbed="draggingMarkerId === marker.id"
        :data-marker-kind="isCutMarker(marker) ? 'cut' : isBeatMarker(marker) ? 'beat' : 'manual'"
        data-ui="timeline-ruler-marker"
        @mousedown.stop="startMarkerDrag($event, marker)"
        @click.stop="handleMarkerClick($event, marker)"
        @dblclick.stop="handleMarkerDoubleClick($event, marker)"
        @contextmenu.prevent.stop="emit('marker-contextmenu', $event, marker)"
      ></button>
      <span
        v-if="marker.label && isManualMarker(marker)"
        class="ruler-marker-label"
        :class="{ 'ruler-marker-label--hidden': !showLabel }"
        data-ui="timeline-ruler-marker-label"
      >{{ marker.label }}</span>
    </div>
    <div
      v-if="draggingMarkerId && draggingMarkerTime !== null"
      class="ruler-marker-drag-tooltip"
      :style="{ left: `${draggingMarkerX}px` }"
      role="status"
      data-ui="timeline-marker-drag-tooltip"
    >
      {{ markerDragTooltip }}
    </div>
    <div
      v-if="draggingWorkArea && workAreaDragPreview"
      class="ruler-work-area-drag-tooltip"
      :style="{ left: `${workAreaDragTooltipX}px` }"
      role="status"
      data-ui="timeline-work-area-drag-tooltip"
    >
      {{ workAreaDragTooltip }}
    </div>
  </div>
</template>

<style scoped>
.time-ruler {
  min-height: 22px;
}

.ruler-marker {
  position: absolute;
  top: 0;
  left: 0;
  width: 9px;
  height: 11px;
  padding: 0;
  border: none;
  background: var(--caution);
  clip-path: polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%);
  z-index: 25;
  opacity: 0.92;
  transform: translateX(-50%);
  transition: transform var(--motion-fast) ease, filter var(--motion-fast) ease;
}

.ruler-marker:hover {
  opacity: 1;
  filter: brightness(1.12);
  transform: translateX(-50%) scale(1.12);
}

.ruler-marker--beat {
  width: 7px;
  height: 9px;
  background: var(--constructive);
}

.ruler-marker--cut {
  background: var(--primary);
  clip-path: polygon(0 0, 50% 30%, 100% 0, 100% 68%, 50% 100%, 0 68%);
}

.ruler-marker-wrap {
  position: absolute;
  top: 2px;
  z-index: 25;
  width: 0;
  height: 14px;
}

.ruler-marker-wrap--dragging {
  z-index: 40;
}

.ruler-marker-label {
  position: absolute;
  top: 0;
  left: 7px;
  max-width: 150px;
  overflow: hidden;
  color: var(--caution);
  font-size: 10px;
  line-height: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  text-shadow: 0 1px 2px var(--background);
}

.ruler-marker-label--hidden {
  visibility: hidden;
  opacity: 0;
}

.ruler-marker-wrap:hover .ruler-marker-label--hidden {
  visibility: visible;
  opacity: 1;
}

.ruler-marker-drag-tooltip {
  position: absolute;
  top: 20px;
  z-index: 45;
  max-width: 240px;
  padding: 2px 6px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--popover);
  color: var(--popover-foreground);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(-50%);
  box-shadow: 0 4px 12px color-mix(in oklab, var(--background) 35%, transparent);
}

.ruler-work-area {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in oklab, var(--primary) 12%, transparent);
  border-top: 2px solid color-mix(in oklab, var(--primary) 55%, transparent);
  z-index: 5;
  cursor: grab;
  pointer-events: auto;
}

.ruler-work-area:hover {
  background: color-mix(in oklab, var(--primary) 18%, transparent);
  border-top-color: color-mix(in oklab, var(--primary) 75%, transparent);
}

.ruler-work-area--dragging {
  cursor: grabbing;
  background: color-mix(in oklab, var(--primary) 25%, transparent);
  border-top-color: var(--primary);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--primary) 20%, transparent);
}

.ruler-work-area--active {
  background: color-mix(in oklab, var(--primary) 22%, transparent);
  border-top-color: var(--primary);
}

.ruler-work-area__edge {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 8px;
  --work-area-edge-color: color-mix(in oklab, var(--primary) 70%, transparent);
  background: transparent;
  pointer-events: auto;
  cursor: ew-resize;
  transform: translateX(-3px);
}

.ruler-work-area__edge::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  background: var(--work-area-edge-color);
}

.ruler-work-area__edge::after {
  content: "";
  position: absolute;
  top: 0;
  left: 1px;
  width: 6px;
  height: 5px;
  background: var(--work-area-edge-color);
  clip-path: polygon(0 0, 100% 0, 50% 100%);
}

.ruler-work-area__edge:hover,
.ruler-work-area--dragging .ruler-work-area__edge {
  --work-area-edge-color: var(--primary);
}

.ruler-work-area--active .ruler-work-area__edge {
  --work-area-edge-color: var(--primary);
}

.ruler-work-area__edge--in {
  left: 0;
}

.ruler-work-area__edge--out {
  right: 0;
  transform: translateX(3px);
}

.ruler-work-area-drag-tooltip {
  position: absolute;
  top: 20px;
  z-index: 45;
  max-width: 280px;
  padding: 2px 6px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--popover);
  color: var(--popover-foreground);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(-50%);
  box-shadow: 0 4px 12px color-mix(in oklab, var(--background) 35%, transparent);
}
</style>
