<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useDevicePixelRatio, useElementSize, useMutationObserver } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { ChevronsDownUp, Film, Rows2, Rows3 } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { useTimelineStore } from "@/stores/timeline";
import {
  collectMinimapOverviewItems, computeMinimapViewportRect, resolveMinimapEdgeZoom, resolveMinimapPanScrollLeft,
  type MinimapGeometry
} from "@/core/timelineMinimap";
import { DEFAULT_TRACK_HEIGHT, MIN_TRACK_HEIGHT } from "@/services/storage/trackHeights";

const props = defineProps<{
  durationMs: number;
  viewportWidth: number;
  zoomScale: number;
  scrollLeft: number;
  trackHeight: (id: string) => number;
  resourceType: (id: string) => "text" | "button" | "path" | "audio" | undefined;
}>();
const emit = defineEmits<{
  height: [height: number];
  collapse: [];
  view: [zoom: number, scrollLeft: number, final: boolean];
  fit: [];
}>();
const { t } = useI18n();
const timeline = useTimelineStore();
const presets = [
  { height: MIN_TRACK_HEIGHT, icon: Rows3, key: "timeline.minimap.compact" },
  { height: DEFAULT_TRACK_HEIGHT, icon: Rows2, key: "timeline.minimap.standard" },
  { height: 76, icon: Film, key: "timeline.minimap.film" }
];
const activeHeight = computed(() => {
  const first = timeline.trackLanes[0];
  if (!first) return;
  const height = props.trackHeight(first.id);
  return timeline.trackLanes.every(track => props.trackHeight(track.id) === height) ? height : undefined;
});
const bar = ref<HTMLElement>();
const canvas = ref<HTMLCanvasElement>();
const { width, height } = useElementSize(bar);
const { pixelRatio } = useDevicePixelRatio();
const geometry = computed<MinimapGeometry>(() => ({
  minimapWidthPx: width.value, totalContentDurationMs: props.durationMs, viewportWidthPx: props.viewportWidth,
  scrollLeft: props.scrollLeft, zoomScale: props.zoomScale
}));
const thumb = computed(() => computeMinimapViewportRect(geometry.value));
const items = computed(() => collectMinimapOverviewItems(timeline.tracks, timeline.markers, timeline.workArea, props.resourceType));

// 仅在布局、主题或缩略数据变化时计算颜色和条带；播放帧只重绘扁平矩形和游标。
const theme = ref(0);
useMutationObserver(document.documentElement, () => theme.value++, { attributes: true, attributeFilter: ["class"] });
const drawing = computed(() => {
  const el = canvas.value;
  const w = Math.round(width.value * pixelRatio.value);
  const h = Math.round(height.value * pixelRatio.value);
  if (!el || !w || !h) return;
  const style = getComputedStyle(el);
  const colors = new Map<string, string>();
  function color(key: string) {
    if (!colors.has(key)) colors.set(key, style.getPropertyValue(`--${key}`).trim());
    return colors.get(key)!;
  }
  const scale = w / Math.max(1, props.durationMs);
  const data = items.value;
  const top = Math.round(4 * pixelRatio.value);
  const row = (h - top - 1) / Math.max(1, data.rows);
  const rects: { x: number; y: number; w: number; h: number; fill: string; alpha: number }[] = [];
  const rect = (x: number, y: number, width: number, height: number, key: string, alpha = 1) => {
    rects.push({ x: Math.floor(x), y: Math.floor(y), w: Math.max(1, Math.round(width)),
      h: Math.max(1, Math.round(height)), fill: color(key), alpha });
  };
  rect(0, 0, w, h, "timeline");
  for (let i = 0; i < data.rows; i += 2) rect(0, top + row * i, w, row, "foreground", 0.05);
  if (data.workArea) {
    const { startMs, endMs } = data.workArea;
    rect(startMs * scale, 0, (endMs - startMs) * scale, h, "primary", 0.18);
    rect(startMs * scale, 0, (endMs - startMs) * scale, pixelRatio.value * 2, "primary");
  }
  for (const clip of data.clips) {
    const key = clip.labelColor ? `clip-label-${clip.labelColor}` : `clip-${clip.type}`;
    rect(clip.startMs * scale, top + row * clip.row, clip.durationMs * scale, row - 1, key, clip.disabled ? 0.45 : 1);
  }
  for (const marker of data.markers) {
    rect(marker.timeMs * scale, 0, pixelRatio.value, top * (marker.beat ? 1 : 2), marker.beat ? "muted-foreground" : "caution");
  }
  return { el, w, h, scale, rects, playhead: color("destructive"), theme: theme.value };
});
let paintFrame = 0;
function draw() {
  paintFrame = 0;
  const data = drawing.value;
  if (!data) return;
  const { el, w, h, rects, scale, playhead } = data;
  const ctx = el.getContext("2d");
  if (!ctx) return;
  if (el.width !== w) el.width = w;
  if (el.height !== h) el.height = h;
  for (const r of rects) {
    ctx.globalAlpha = r.alpha;
    ctx.fillStyle = r.fill;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = playhead;
  ctx.fillRect(Math.floor(timeline.currentTime * scale), 0, Math.ceil(pixelRatio.value * 1.5), h);
}
watch([drawing, () => timeline.currentTime], () => {
  if (!paintFrame) paintFrame = requestAnimationFrame(draw);
}, { immediate: true });

let gesture: { id: number; x: number; mode: "left" | "right" | "pan" | "center"; start: MinimapGeometry } | null = null;
let dragFrame = 0;
let latestX = 0;
function apply(x: number, final: boolean) {
  if (!gesture) return;
  const { mode, start } = gesture;
  const deltaPx = x - gesture.x;
  if (mode === "left" || mode === "right") {
    const next = resolveMinimapEdgeZoom({ ...start, edge: mode, deltaPx });
    emit("view", next.zoomScale, next.scrollLeft, final);
  } else {
    const leftPx = computeMinimapViewportRect(start).leftPx + deltaPx;
    const centerPx = x - bar.value!.getBoundingClientRect().left;
    const target = mode === "center" || (final && Math.abs(deltaPx) < 2) ? { centerPx } : { leftPx };
    emit("view", start.zoomScale, resolveMinimapPanScrollLeft({ ...start, ...target }), final);
  }
}
function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || gesture || !props.durationMs) return;
  const target = event.target as HTMLElement;
  const edge = target.dataset.edge;
  const mode = edge === "left" || edge === "right" ? edge : target.closest('[data-ui="minimap-thumb"]') ? "pan" : "center";
  bar.value!.setPointerCapture(event.pointerId);
  gesture = { id: event.pointerId, x: event.clientX, mode, start: geometry.value };
}
function move(event: PointerEvent) {
  if (event.pointerId !== gesture?.id) return;
  latestX = event.clientX;
  if (!dragFrame) dragFrame = requestAnimationFrame(() => {
    dragFrame = 0;
    apply(latestX, false);
  });
}
function finish(event?: PointerEvent) {
  if (!gesture || (event && event.pointerId !== gesture.id)) return;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  if (event?.type === "pointerup") apply(event.clientX, true);
  else if (event) emit("view", gesture.start.zoomScale, gesture.start.scrollLeft, true);
  const id = gesture.id;
  gesture = null;
  if (bar.value?.hasPointerCapture(id)) bar.value.releasePointerCapture(id);
}
onBeforeUnmount(() => {
  finish();
  cancelAnimationFrame(paintFrame);
});
</script>

<template>
  <div class="flex h-8 shrink-0 border-t border-divider bg-track-header">
    <div class="flex w-56 shrink-0 items-center gap-0.5 border-r border-divider px-2">
      <Button v-for="preset in presets" :key="preset.height" variant="ghost" size="icon-xs"
        class="w-12 font-mono tabular-nums aria-pressed:bg-accent aria-pressed:text-primary"
        :title="t(preset.key)" :aria-label="t(preset.key)" :aria-pressed="activeHeight === preset.height"
        :data-track-height="preset.height" @click="emit('height', preset.height)">
        <component :is="preset.icon" />{{ preset.height }}
      </Button>
      <Button variant="ghost" size="icon-xs" class="ml-auto" data-ui="collapse-channels"
        :disabled="!timeline.trackLanes.some(track => track.expanded)" :title="t('timeline.minimap.collapse')"
        :aria-label="t('timeline.minimap.collapse')" @click="emit('collapse')"><ChevronsDownUp /></Button>
    </div>
    <div ref="bar" data-ui="timeline-minimap" class="relative min-w-0 flex-1 touch-none overflow-hidden cursor-crosshair"
      :title="t('timeline.minimap.hint')" @pointerdown.prevent="start" @pointermove="move" @pointerup="finish"
      @pointercancel="finish" @lostpointercapture="finish" @dblclick.prevent="emit('fit')">
      <canvas ref="canvas" class="absolute inset-0 size-full" :aria-label="t('timeline.minimap.hint')" />
      <div data-ui="minimap-thumb" class="absolute inset-y-0 cursor-grab rounded-sm border border-primary bg-primary/10 active:cursor-grabbing"
        :style="{ left: `${thumb.leftPx}px`, width: `${thumb.widthPx}px` }">
        <div v-for="edge in ['left', 'right']" :key="edge" :data-edge="edge"
          class="absolute inset-y-0 flex w-1.5 cursor-ew-resize items-center justify-center bg-primary/75"
          :class="edge === 'left' ? 'left-0' : 'right-0'">
          <span class="pointer-events-none h-3 w-px bg-primary-foreground" />
        </div>
      </div>
    </div>
  </div>
</template>
