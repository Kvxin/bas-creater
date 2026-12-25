<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Play } from "lucide-vue-next";
import {
  BEZIER_QUICK_CURVES,
  bezierPointToCanvas,
  buildCubicBezierSvgPath,
  canvasPointToBezier,
  evaluateEasing,
  formatCubicBezier,
  getCubicBezierViewport,
  type BezierQuickCurve,
  type CubicBezierCanvasLayout,
  type CubicBezierPoints
} from "@/core/easing";

type HandleId = "p1" | "p2";

const SVG_WIDTH = 220;
const SVG_HEIGHT = 176;
const PLOT_LEFT = 20;
const PLOT_RIGHT = 200;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 164;
const PREVIEW_DURATION_MS = 900;

const MINI_LAYOUT: CubicBezierCanvasLayout = {
  left: 3,
  right: 21,
  top: 2,
  bottom: 16,
  minY: -0.35,
  maxY: 1.65
};

const props = defineProps<{
  points: CubicBezierPoints;
  activePresetId?: string | null;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "commit", points: CubicBezierPoints): void;
  (e: "select-preset", easing: string): void;
}>();

const { t } = useI18n();

const svgRef = ref<SVGSVGElement | null>(null);
const draggingHandle = ref<HandleId | null>(null);
const focusedHandle = ref<HandleId | null>(null);
const draftPoints = ref<[number, number, number, number] | null>(null);
const frozenViewport = ref<{ minY: number; maxY: number } | null>(null);
let activePointerId: number | null = null;

// 顶部缓动预览条动画状态（按需播放单次，不循环打扰）
const previewProgress = ref<number | null>(null);
let previewRafId: number | null = null;
let previewStartTime = 0;

const displayPoints = computed<CubicBezierPoints>(() => draftPoints.value ?? props.points);

const viewport = computed(() => frozenViewport.value ?? getCubicBezierViewport(displayPoints.value));

const layout = computed<CubicBezierCanvasLayout>(() => ({
  left: PLOT_LEFT,
  right: PLOT_RIGHT,
  top: PLOT_TOP,
  bottom: PLOT_BOTTOM,
  minY: viewport.value.minY,
  maxY: viewport.value.maxY
}));

const unitTopLeft = computed(() => bezierPointToCanvas(0, 1, layout.value));
const unitBottomRight = computed(() => bezierPointToCanvas(1, 0, layout.value));
const unitRect = computed(() => ({
  x: unitTopLeft.value.x,
  y: unitTopLeft.value.y,
  width: unitBottomRight.value.x - unitTopLeft.value.x,
  height: unitBottomRight.value.y - unitTopLeft.value.y
}));

const gridLines = computed(() => {
  const ticks = [0.25, 0.5, 0.75];
  const vertical = ticks.map(tick => {
    const pt = bezierPointToCanvas(tick, 0, layout.value);
    return { x: pt.x, y1: unitTopLeft.value.y, y2: unitBottomRight.value.y };
  });
  const horizontal = ticks.map(tick => {
    const pt = bezierPointToCanvas(0, tick, layout.value);
    return { y: pt.y, x1: unitTopLeft.value.x, x2: unitBottomRight.value.x };
  });
  return { vertical, horizontal };
});

const startAnchor = computed(() => bezierPointToCanvas(0, 0, layout.value));
const endAnchor = computed(() => bezierPointToCanvas(1, 1, layout.value));
const p1Canvas = computed(() => bezierPointToCanvas(displayPoints.value[0], displayPoints.value[1], layout.value));
const p2Canvas = computed(() => bezierPointToCanvas(displayPoints.value[2], displayPoints.value[3], layout.value));
const curvePath = computed(() => buildCubicBezierSvgPath(displayPoints.value, layout.value));

const activeEasingString = computed(() => formatCubicBezier(displayPoints.value));
const readoutText = computed(() => {
  const [x1, y1, x2, y2] = displayPoints.value.map(v => Number(v.toFixed(2)));
  return `${x1}, ${y1}, ${x2}, ${y2}`;
});

// 顶部预览轨：将 y ∈ [0, 1] 映射到 [12%, 88%]，左右各留 12% 展示弹性/过冲效果
const mapProgressToTrackPercent = (value: number) => Math.min(97, Math.max(3, 12 + value * 76));

const ghostDots = computed(() => {
  const easing = activeEasingString.value;
  return [0.2, 0.4, 0.6, 0.8].map(tSample => ({
    t: tSample,
    leftPercent: mapProgressToTrackPercent(evaluateEasing(easing, tSample))
  }));
});

const previewDotPercent = computed(() => {
  if (previewProgress.value === null) return 12;
  const eased = evaluateEasing(activeEasingString.value, previewProgress.value);
  return mapProgressToTrackPercent(eased);
});

const previewCurvePoint = computed(() => {
  if (previewProgress.value === null) return null;
  const eased = evaluateEasing(activeEasingString.value, previewProgress.value);
  return bezierPointToCanvas(previewProgress.value, eased, layout.value);
});

const stopPreview = () => {
  if (previewRafId !== null) {
    cancelAnimationFrame(previewRafId);
    previewRafId = null;
  }
  previewProgress.value = null;
};

const triggerPreview = () => {
  stopPreview();
  previewProgress.value = 0;
  previewStartTime = performance.now();
  const step = (now: number) => {
    const progress = (now - previewStartTime) / PREVIEW_DURATION_MS;
    if (progress >= 1) {
      previewProgress.value = null;
      previewRafId = null;
      return;
    }
    previewProgress.value = progress;
    previewRafId = requestAnimationFrame(step);
  };
  previewRafId = requestAnimationFrame(step);
};

onBeforeUnmount(stopPreview);

watch(
  () => props.points,
  () => {
    if (!draggingHandle.value) {
      draftPoints.value = null;
    }
  }
);

const clientToSvgPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
  const svg = svgRef.value;
  if (!svg) return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * SVG_WIDTH,
    y: ((clientY - rect.top) / rect.height) * SVG_HEIGHT
  };
};

const updateDraftFromEvent = (handle: HandleId, event: PointerEvent) => {
  const svgPt = clientToSvgPoint(event.clientX, event.clientY);
  if (!svgPt) return;
  const snapped = canvasPointToBezier(svgPt.x, svgPt.y, layout.value, {
    snapStep: event.shiftKey ? 0.05 : undefined,
    precision: 2
  });
  const base = draftPoints.value ?? ([...props.points] as [number, number, number, number]);
  if (handle === "p1") {
    draftPoints.value = [snapped.x, snapped.y, base[2], base[3]];
  } else {
    draftPoints.value = [base[0], base[1], snapped.x, snapped.y];
  }
};

const beginDrag = (handle: HandleId, event: PointerEvent, moveImmediately = false) => {
  if (props.disabled || event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  stopPreview();
  draggingHandle.value = handle;
  activePointerId = event.pointerId;
  frozenViewport.value = getCubicBezierViewport(props.points);
  draftPoints.value = [...props.points] as [number, number, number, number];
  try {
    svgRef.value?.setPointerCapture(event.pointerId);
  } catch {
    // 合成事件或无真实指针时安全回退
  }
  if (moveImmediately) {
    updateDraftFromEvent(handle, event);
  }
};

const handleCanvasPointerDown = (event: PointerEvent) => {
  if (props.disabled) return;
  const svgPt = clientToSvgPoint(event.clientX, event.clientY);
  if (!svgPt) return;
  const d1 = Math.hypot(svgPt.x - p1Canvas.value.x, svgPt.y - p1Canvas.value.y);
  const d2 = Math.hypot(svgPt.x - p2Canvas.value.x, svgPt.y - p2Canvas.value.y);
  beginDrag(d1 <= d2 ? "p1" : "p2", event, true);
};

const handleSvgPointerMove = (event: PointerEvent) => {
  if (!draggingHandle.value || event.pointerId !== activePointerId) return;
  updateDraftFromEvent(draggingHandle.value, event);
};

const finishDrag = (event: PointerEvent, commit: boolean) => {
  if (!draggingHandle.value || event.pointerId !== activePointerId) return;
  try {
    if (svgRef.value?.hasPointerCapture(event.pointerId)) {
      svgRef.value.releasePointerCapture(event.pointerId);
    }
  } catch {
    // 忽略已释放指针
  }
  const next = draftPoints.value;
  draggingHandle.value = null;
  frozenViewport.value = null;
  activePointerId = null;
  draftPoints.value = null;

  if (!commit || !next) return;
  const changed = next.some((value, index) => Math.abs(value - props.points[index]!) > 1e-4);
  if (changed) {
    emit("commit", next);
  }
  triggerPreview();
};

const handleKeydown = (handle: HandleId, event: KeyboardEvent) => {
  if (props.disabled) return;
  const step = event.shiftKey ? 0.1 : 0.02;
  let dx = 0;
  let dy = 0;
  if (event.key === "ArrowLeft") dx = -step;
  else if (event.key === "ArrowRight") dx = step;
  else if (event.key === "ArrowUp") dy = step;
  else if (event.key === "ArrowDown") dy = -step;
  else return;

  event.preventDefault();
  const next: [number, number, number, number] = [...displayPoints.value] as [number, number, number, number];
  const ix = handle === "p1" ? 0 : 2;
  const iy = handle === "p1" ? 1 : 3;
  const clamp = (val: number, min: number, max: number) => Math.min(max, Math.max(min, val));
  const round2 = (val: number) => {
    const r = Math.round(val * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };
  next[ix] = round2(clamp(next[ix] + dx, 0, 1));
  next[iy] = round2(clamp(next[iy] + dy, viewport.value.minY, viewport.value.maxY));
  emit("commit", next);
  triggerPreview();
};

const getQuickCurveTitle = (curve: BezierQuickCurve): string => {
  switch (curve.id) {
    case "ease":
      return t("properties.animation.easingPresets.ease");
    case "ease-in":
      return t("properties.animation.easingPresets.easeIn");
    case "ease-out":
      return t("properties.animation.easingPresets.easeOut");
    case "ease-in-out":
      return t("properties.animation.easingPresets.easeInOut");
    case "back-out":
      return t("properties.animation.bezierQuickBackOut");
  }
};

const quickCurveItems = computed(() =>
  BEZIER_QUICK_CURVES.map(curve => ({
    ...curve,
    title: getQuickCurveTitle(curve),
    path: buildCubicBezierSvgPath(curve.points, MINI_LAYOUT)
  }))
);

const selectQuickCurve = (curve: BezierQuickCurve) => {
  if (props.disabled) return;
  emit("select-preset", curve.easing);
  triggerPreview();
};
</script>

<template>
  <div
    data-ui="cubic-bezier-editor"
    class="rounded-md border border-border bg-surface/60 overflow-hidden select-none"
    role="group"
    :aria-label="t('properties.animation.bezierEditorLabel')"
  >
    <!-- 顶部实时缓动预览轨 + 坐标读数 -->
    <div
      class="flex h-7 items-center gap-2 border-b border-divider bg-panel/70 px-2 cursor-pointer"
      data-ui="bezier-preview-strip"
      @click="triggerPreview"
    >
      <button
        type="button"
        class="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground transition-colors"
        :title="t('properties.animation.bezierPreviewReplay')"
        :aria-label="t('properties.animation.bezierPreviewReplay')"
        @click.stop="triggerPreview"
      >
        <Play class="size-3 fill-current" />
      </button>

      <div class="relative h-3 flex-1 min-w-0">
        <div class="absolute inset-x-[12%] top-1/2 h-px -translate-y-1/2 bg-border"></div>
        <span class="absolute left-[12%] top-1/2 h-2 w-px -translate-y-1/2 bg-muted-foreground/60"></span>
        <span class="absolute left-[88%] top-1/2 h-2 w-px -translate-y-1/2 bg-muted-foreground/60"></span>
        <span
          v-for="dot in ghostDots"
          :key="dot.t"
          class="absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/35"
          :style="{ left: `${dot.leftPercent}%` }"
        ></span>
        <span
          class="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary"
          :class="previewProgress === null ? 'opacity-80' : 'opacity-100'"
          :style="{ left: `${previewDotPercent}%` }"
        ></span>
      </div>

      <span
        data-ui="bezier-readout"
        class="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground"
        :title="activeEasingString"
      >
        {{ readoutText }}
      </span>
    </div>

    <!-- 主三次贝塞尔交互画布（支持顶部/底部过冲拖拽） -->
    <svg
      ref="svgRef"
      data-ui="bezier-canvas"
      :viewBox="`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`"
      class="block w-full aspect-[220/176] touch-none"
      :class="props.disabled ? 'pointer-events-none opacity-60 cursor-default' : 'cursor-crosshair'"
      @pointerdown="handleCanvasPointerDown"
      @pointermove="handleSvgPointerMove"
      @pointerup="finishDrag($event, true)"
      @pointercancel="finishDrag($event, false)"
    >
      <!-- [0, 1] × [0, 1] 单位方框，自然区分常态区间与过冲区间 -->
      <rect
        :x="unitRect.x"
        :y="unitRect.y"
        :width="unitRect.width"
        :height="unitRect.height"
        fill="var(--panel)"
        stroke="var(--border)"
        stroke-width="1"
        rx="2"
      />

      <!-- 4×4 参考网格 -->
      <line
        v-for="(line, idx) in gridLines.vertical"
        :key="`gv-${idx}`"
        :x1="line.x"
        :y1="line.y1"
        :x2="line.x"
        :y2="line.y2"
        stroke="var(--divider)"
        stroke-width="1"
      />
      <line
        v-for="(line, idx) in gridLines.horizontal"
        :key="`gh-${idx}`"
        :x1="line.x1"
        :y1="line.y"
        :x2="line.x2"
        :y2="line.y"
        stroke="var(--divider)"
        stroke-width="1"
      />

      <!-- 线性参考对角线 -->
      <line
        :x1="startAnchor.x"
        :y1="startAnchor.y"
        :x2="endAnchor.x"
        :y2="endAnchor.y"
        stroke="var(--border)"
        stroke-width="1"
        stroke-dasharray="3 3"
      />

      <!-- 预览播放时的曲线采样游标 -->
      <g v-if="previewCurvePoint" pointer-events="none">
        <line
          :x1="previewCurvePoint.x"
          :y1="unitRect.y"
          :x2="previewCurvePoint.x"
          :y2="unitRect.y + unitRect.height"
          stroke="var(--primary)"
          stroke-opacity="0.35"
          stroke-width="1"
        />
        <circle :cx="previewCurvePoint.x" :cy="previewCurvePoint.y" r="3.5" fill="var(--primary)" />
      </g>

      <!-- 控制柄切线 -->
      <line
        :x1="startAnchor.x"
        :y1="startAnchor.y"
        :x2="p1Canvas.x"
        :y2="p1Canvas.y"
        stroke="var(--primary)"
        stroke-opacity="0.55"
        stroke-width="1.5"
      />
      <line
        :x1="endAnchor.x"
        :y1="endAnchor.y"
        :x2="p2Canvas.x"
        :y2="p2Canvas.y"
        stroke="var(--primary)"
        stroke-opacity="0.55"
        stroke-width="1.5"
      />

      <!-- 三次贝塞尔曲线本体 -->
      <path
        data-ui="bezier-curve-path"
        :d="curvePath"
        fill="none"
        stroke="var(--primary)"
        stroke-width="2.5"
        stroke-linecap="round"
      />

      <!-- 固定端点 (0, 0) 与 (1, 1) -->
      <circle :cx="startAnchor.x" :cy="startAnchor.y" r="3" fill="var(--muted-foreground)" />
      <circle :cx="endAnchor.x" :cy="endAnchor.y" r="3" fill="var(--muted-foreground)" />

      <!-- 控制柄 P1 -->
      <g
        data-bezier-handle="p1"
        role="slider"
        :tabindex="props.disabled ? -1 : 0"
        :aria-label="t('properties.animation.bezierHandleP1')"
        :aria-valuetext="`${displayPoints[0]}, ${displayPoints[1]}`"
        class="cursor-grab active:cursor-grabbing outline-none"
        @pointerdown="beginDrag('p1', $event, false)"
        @focus="focusedHandle = 'p1'"
        @blur="focusedHandle = null"
        @keydown="handleKeydown('p1', $event)"
      >
        <circle :cx="p1Canvas.x" :cy="p1Canvas.y" r="13" fill="transparent" />
        <circle
          v-if="draggingHandle === 'p1' || focusedHandle === 'p1'"
          :cx="p1Canvas.x"
          :cy="p1Canvas.y"
          r="9"
          fill="var(--primary)"
          fill-opacity="0.22"
        />
        <circle
          :cx="p1Canvas.x"
          :cy="p1Canvas.y"
          r="5"
          :fill="draggingHandle === 'p1' ? 'var(--primary)' : 'var(--panel)'"
          stroke="var(--primary)"
          stroke-width="2"
        />
      </g>

      <!-- 控制柄 P2 -->
      <g
        data-bezier-handle="p2"
        role="slider"
        :tabindex="props.disabled ? -1 : 0"
        :aria-label="t('properties.animation.bezierHandleP2')"
        :aria-valuetext="`${displayPoints[2]}, ${displayPoints[3]}`"
        class="cursor-grab active:cursor-grabbing outline-none"
        @pointerdown="beginDrag('p2', $event, false)"
        @focus="focusedHandle = 'p2'"
        @blur="focusedHandle = null"
        @keydown="handleKeydown('p2', $event)"
      >
        <circle :cx="p2Canvas.x" :cy="p2Canvas.y" r="13" fill="transparent" />
        <circle
          v-if="draggingHandle === 'p2' || focusedHandle === 'p2'"
          :cx="p2Canvas.x"
          :cy="p2Canvas.y"
          r="9"
          fill="var(--primary)"
          fill-opacity="0.22"
        />
        <circle
          :cx="p2Canvas.x"
          :cy="p2Canvas.y"
          r="5"
          :fill="draggingHandle === 'p2' ? 'var(--primary)' : 'var(--panel)'"
          stroke="var(--primary)"
          stroke-width="2"
        />
      </g>
    </svg>

    <!-- 底部紧凑快捷曲线缩略条（AE Flow 风格） -->
    <div class="grid grid-cols-5 gap-1 border-t border-divider bg-panel/70 p-1" data-ui="bezier-quick-curves">
      <button
        v-for="curve in quickCurveItems"
        :key="curve.id"
        type="button"
        :disabled="props.disabled"
        :data-bezier-quick="curve.id"
        :title="curve.title"
        :aria-label="curve.title"
        :aria-pressed="props.activePresetId === curve.id"
        class="inline-flex h-6 items-center justify-center rounded-sm border transition-colors disabled:opacity-40 disabled:pointer-events-none"
        :class="
          props.activePresetId === curve.id
            ? 'border-secondary-border bg-secondary text-secondary-foreground'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
        "
        @click="selectQuickCurve(curve)"
      >
        <svg viewBox="0 0 24 18" class="h-4 w-5 overflow-visible" aria-hidden="true">
          <path :d="curve.path" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        </svg>
      </button>
    </div>
  </div>
</template>
