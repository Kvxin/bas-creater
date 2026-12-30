<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import { constrainPathDragPoint, penPathData, type PenAnchor, type SvgPathPoint } from "@/core/svgPath";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { isEditableEventTarget } from "@/utils/keyboard";

const props = defineProps<{ scale: number }>();
const emit = defineEmits<{
  finish: [anchors: PenAnchor[], closed: boolean, reference: CoordinateReferenceSize];
  cancel: [];
}>();
const { t } = useI18n();
const layer = ref<SVGSVGElement>();
const anchors = shallowRef<PenAnchor[]>([]);
const pending = shallowRef<PenAnchor>();
const hover = shallowRef<{ point: SvgPathPoint; shift: boolean }>();
const first = computed(() => anchors.value[0]);
const last = computed(() => anchors.value[anchors.value.length - 1]);
const distance = (a: SvgPathPoint, b: SvgPathPoint) => Math.hypot(a.x - b.x, a.y - b.y) * props.scale;
const atStart = (point: SvgPathPoint) => anchors.value.length >= 2 && distance(first.value!, point) <= 8;
const closing = computed(() => !!hover.value && atStart(hover.value.point));
const draft = computed(() => penPathData(anchors.value, false));
const next = computed(() => {
  if (!last.value) return "";
  const cursor = hover.value;
  const target = pending.value ?? (cursor && (closing.value
    ? first.value
    : constrainPathDragPoint(last.value, cursor.point, cursor.shift)));
  if (!target || distance(last.value, target) < 1) return "";
  return penPathData([last.value, target], false);
});
const active = computed(() => pending.value ?? last.value);
const handles = computed(() => [active.value?.incoming, active.value?.outgoing].filter(p => p !== undefined));

let drag: { id: number; origin: SvgPathPoint; anchor: SvgPathPoint; closing: boolean } | undefined;
let appendedOnRelease = false;
let frame: number | undefined;
let latest: PointerEvent | undefined;

function pointer(event: PointerEvent): SvgPathPoint {
  const rect = layer.value!.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / props.scale, y: (event.clientY - rect.top) / props.scale };
}

function finish(closed: boolean) {
  if (drag || anchors.value.length < 2 || !layer.value) return;
  // 与 bas.js 的 .bas-danmaku 同处画布内框；边框不参与百分比投影。
  emit("finish", anchors.value, closed, { width: layer.value.clientWidth, height: layer.value.clientHeight });
}

function clearFrame() {
  if (frame !== undefined) cancelAnimationFrame(frame);
  frame = undefined;
  latest = undefined;
}

function resetPointer() {
  clearFrame();
  if (drag && layer.value?.hasPointerCapture(drag.id)) layer.value.releasePointerCapture(drag.id);
  drag = undefined;
  pending.value = undefined;
  hover.value = undefined;
}

function down(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || drag) return;
  event.preventDefault(); // Alt + 左键调柄时不触发视口平移。
  clearFrame();
  appendedOnRelease = false;
  layer.value!.focus({ preventScroll: true });
  layer.value!.setPointerCapture(event.pointerId);
  const origin = pointer(event);
  const close = atStart(origin);
  const anchor = last.value ? constrainPathDragPoint(last.value, origin, event.shiftKey) : origin;
  drag = { id: event.pointerId, origin, anchor, closing: close };
  if (close) hover.value = { point: origin, shift: false };
  else {
    hover.value = undefined;
    pending.value = anchor;
  }
}

function update(event: PointerEvent, point = pointer(event)) {
  if (!drag) {
    hover.value = { point, shift: event.shiftKey };
    return;
  }
  if (drag.closing) return;
  const { origin, anchor } = drag;
  if (distance(origin, point) < 2) {
    pending.value = anchor;
    return;
  }
  const outgoing = constrainPathDragPoint(anchor, point, event.shiftKey);
  // 按下 Alt 后冻结入柄；从按下起就持有 Alt 时，入柄留在尖角处。
  const incoming = event.altKey ? pending.value?.incoming : { x: 2 * anchor.x - outgoing.x, y: 2 * anchor.y - outgoing.y };
  pending.value = { ...anchor, incoming, outgoing };
}

function move(event: PointerEvent) {
  if (!event.isPrimary || (drag && drag.id !== event.pointerId)) return;
  latest = event;
  if (frame !== undefined) return;
  frame = requestAnimationFrame(() => {
    frame = undefined;
    if (latest) update(latest);
    latest = undefined;
  });
}

function up(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId || event.button !== 0) return;
  const close = drag.closing;
  const point = pointer(event);
  update(event, point);
  const anchor = pending.value;
  resetPointer();
  if (close) finish(true);
  else if (anchor && (!last.value || distance(last.value, anchor) >= 1)) {
    anchors.value = [...anchors.value, anchor];
    // 保留光标位置，退点时无需等下一次 pointermove 就能重绘预览线。
    hover.value = { point, shift: event.shiftKey };
    appendedOnRelease = true;
  }
}

function doubleClick() {
  // 浏览器在两轮 pointerup 之后才发出 dblclick。Shift 投影或轻微手抖可能让第二击落在不同坐标。
  if (appendedOnRelease && anchors.value.length > 1) anchors.value = anchors.value.slice(0, -1);
  finish(false);
}

function keydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return;
  if (!["Escape", "Backspace", "Delete", "Enter"].includes(event.key)) return;
  const controls = "[role='slider'], [role='menu'], [data-ui='preview-reference-popover']";
  if (isEditableEventTarget(event.target, controls) || isEditableEventTarget(document.activeElement, controls) ||
    document.querySelector("[role='dialog']")) return;
  if (event.key === "Escape") emit("cancel");
  else if (event.key === "Backspace" || event.key === "Delete") {
    if (drag) resetPointer();
    else anchors.value = anchors.value.slice(0, -1);
  } else if (event.key === "Enter" && !(event.target instanceof Element && event.target.closest("button"))) {
    finish(false);
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

onMounted(() => {
  layer.value?.focus({ preventScroll: true });
  window.addEventListener("keydown", keydown, true);
});
onBeforeUnmount(() => {
  resetPointer();
  window.removeEventListener("keydown", keydown, true);
});
</script>

<template>
  <svg
    ref="layer"
    tabindex="-1"
    data-ui="pen-overlay"
    :aria-label="t('preview.pen.hint')"
    class="pen-overlay absolute inset-0 size-full touch-none cursor-crosshair overflow-visible outline-none"
    :style="{ '--preview-inverse-scale': 1 / scale }"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="resetPointer"
    @lostpointercapture="drag && resetPointer()"
    @pointerleave="!drag && resetPointer()"
    @dblclick.stop.prevent="doubleClick"
  >
    <g pointer-events="none" fill="none">
      <path v-if="draft" :d="draft" class="outline-stroke" />
      <path v-if="draft" :d="draft" />
      <path v-if="next" data-ui="pen-next" :d="next" class="next" />
      <template v-if="active">
        <g v-for="(handle, i) in handles" :key="i">
          <line :x1="active.x" :y1="active.y" :x2="handle.x" :y2="handle.y" />
          <circle data-ui="pen-handle" :cx="handle.x" :cy="handle.y" :r="3 / scale" />
        </g>
      </template>
      <circle
        v-for="(point, index) in anchors"
        :key="index"
        data-ui="pen-anchor"
        :data-closing="index === 0 && closing"
        :cx="point.x"
        :cy="point.y"
        :r="(index === 0 && closing ? 7 : 4) / scale"
      />
      <circle v-if="pending" :cx="pending.x" :cy="pending.y" :r="4 / scale" />
    </g>
  </svg>
</template>

<style scoped>
.pen-overlay {
  --pixel: calc(var(--preview-inverse-scale) * 1px);
  z-index: 100;
  stroke: var(--primary);
  stroke-width: calc(2 * var(--pixel));
}
.outline-stroke {
  stroke: var(--guide-canvas);
  stroke-width: calc(4 * var(--pixel));
}
.next {
  stroke-dasharray: calc(5 * var(--pixel)) calc(3 * var(--pixel));
}
circle {
  fill: var(--primary-foreground);
}
circle[data-closing="true"] {
  fill: var(--guide-smart);
  stroke: var(--primary-foreground);
}
</style>
