<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Spline, Undo2, X } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { fitFreehandStrokesToPath, type FreehandStroke } from "@/core/freehandPath";
import type { SvgPathPoint } from "@/core/svgPath";
import { useTimelineStore } from "@/stores/timeline";
import { isEditableEventTarget } from "@/utils/keyboard";

const props = defineProps<{ viewport: HTMLElement; scale: number; active: boolean }>();
const emit = defineEmits<{ cancel: [] }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const surface = ref<SVGSVGElement>();
const strokes = shallowRef<FreehandStroke[]>([]);
const ink = ref("");
const multi = ref(false);
const autoClose = ref(false);
const stroke = ref("#ffffff");
const fill = ref("#ffffff");
const width = ref([4]);
const smooth = ref([3]);
const opacity = ref([0]);
// The BAS container fills the stage's padding box. Its percentage origin and
// dimensions exclude the stage border at every preview zoom.
const reference = shallowRef(timeline.projectCanvas);
function fit(input: FreehandStroke[]) {
  return fitFreehandStrokesToPath(
    input,
    reference.value,
    {
      smoothness: smooth.value[0]!,
      autoClose: autoClose.value,
      borderWidth: width.value[0]!,
      borderColor: parseInt(stroke.value.slice(1), 16),
      fillColor: parseInt(fill.value.slice(1), 16),
      fillAlpha: opacity.value[0]! / 100
    },
    timeline.currentTime
  );
}
const draft = computed(() => (strokes.value.length ? fit(strokes.value) : null));
const estimate = shallowRef<ReturnType<typeof fit>>(null);
const stats = computed(() => estimate.value ?? draft.value);

let drawing: { id: number; points: SvgPathPoint[]; rect: DOMRect; scale: number } | null = null;
let frame = 0;
let rendered = 0;
let nextEstimate = 0;

function flushInk(time: number) {
  frame = 0;
  if (!drawing) return;
  const pending = drawing.points.slice(rendered);
  ink.value += pending.map(p => `${p.x},${p.y} `).join("");
  rendered = drawing.points.length;
  // Keep fitting off the per-sample hot path. Pen-up always fits all samples.
  if (rendered > 1 && time >= nextEstimate) {
    estimate.value = fit([...strokes.value, drawing]);
    nextEstimate = time + 150;
  }
}

function append(event: PointerEvent) {
  if (!drawing || drawing.id !== event.pointerId) return;
  const { rect, points, scale } = drawing;
  const samples = event.getCoalescedEvents?.();
  for (const sample of samples?.length ? samples : [event]) {
    const x = (sample.clientX - rect.left) / scale;
    const y = (sample.clientY - rect.top) / scale;
    const last = points[points.length - 1];
    if (!last || last.x !== x || last.y !== y) points.push({ x, y });
  }
  if (!frame) frame = requestAnimationFrame(flushInk);
}

function start(event: PointerEvent) {
  const target = surface.value;
  if (!target || drawing || event.button !== 0 || event.altKey || !event.isPrimary) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  try {
    target.setPointerCapture(event.pointerId);
  } catch {
    // The device was disconnected before capture. Do not start a partial stroke.
    return;
  }
  if (!strokes.value.length) reference.value = { width: target.clientWidth, height: target.clientHeight };
  drawing = { id: event.pointerId, points: [], rect: target.getBoundingClientRect(), scale: props.scale };
  append(event);
}

function clearPointer(event?: PointerEvent) {
  if (!drawing || (event && event.pointerId !== drawing.id)) return;
  const { id } = drawing;
  drawing = null;
  if (surface.value?.hasPointerCapture(id)) surface.value.releasePointerCapture(id);
  if (frame) cancelAnimationFrame(frame);
  rendered = frame = nextEstimate = 0;
  estimate.value = null;
  ink.value = "";
}

function cancel() {
  clearPointer();
  strokes.value = [];
  if (props.active) emit("cancel");
}

function commit() {
  if (!props.active || drawing || !draft.value) return;
  if (timeline.insertFreehandPath({ ...draft.value.resource, name: t("preview.pencil.name") })) cancel();
}

function finish(event: PointerEvent) {
  if (drawing?.id !== event.pointerId) return;
  append(event);
  const { points, scale } = drawing;
  clearPointer();
  if (!points.some(p => Math.hypot(p.x - points[0]!.x, p.y - points[0]!.y) >= 1)) return;
  strokes.value = [...strokes.value, { points, scale }];
  if (!multi.value) commit();
}

function undoStroke() {
  if (drawing) clearPointer();
  else strokes.value = strokes.value.slice(0, -1);
}

function onKey(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    isEditableEventTarget(event.target) ||
    document.querySelector('[role="dialog"]')
  )
    return;
  if (event.key === "Escape") cancel();
  else if (event.key === "Backspace" && multi.value) undoStroke();
  else if (event.key === "Enter" && multi.value && !isEditableEventTarget(event.target, 'button, [role="slider"]'))
    commit();
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

// Suspend completed strokes on tool/playback changes. Never apply a draft to
// another group or to a canvas with different coordinates.
watch(
  [() => timeline.navigationRevision, () => timeline.rootTracks, () => timeline.projectCanvas.width, () => timeline.projectCanvas.height],
  cancel
);
watch(() => props.active, (enabled, _, cleanup) => {
  if (!enabled) return;
  const blur = () => clearPointer();
  window.addEventListener("blur", blur);
  window.addEventListener("keydown", onKey, true);
  cleanup(() => {
    clearPointer();
    window.removeEventListener("blur", blur);
    window.removeEventListener("keydown", onKey, true);
  });
}, { immediate: true });
onBeforeUnmount(clearPointer);
</script>

<template>
  <svg
    v-if="active"
    ref="surface"
    tabindex="-1"
    data-ui="freehand-ink"
    :aria-label="t('preview.pencil.tool')"
    class="absolute left-0 top-0 z-40 size-full cursor-crosshair touch-none outline-none"
    :stroke="stroke"
    :stroke-width="width[0]"
    :fill="fill"
    :fill-opacity="opacity[0]! / 100"
    @pointerdown="start"
    @pointermove="append"
    @pointerup="finish"
    @pointercancel="clearPointer"
    @lostpointercapture="clearPointer"
    @wheel="drawing && $event.stopPropagation()"
  >
    <path v-if="draft" :d="draft.resource.d" :transform="`translate(${draft.left} ${draft.top})`" />
    <polyline v-if="ink" :points="ink" />
  </svg>
  <Teleport v-if="active" :to="viewport">
    <div
      class="absolute bottom-2 left-1/2 z-10 flex w-max max-w-[96%] -translate-x-1/2 cursor-default flex-wrap items-center justify-center gap-2 rounded-lg border border-border bg-popover p-1.5 text-xs text-popover-foreground"
      data-ui="freehand-tools"
      @mousedown.stop
      @wheel.stop
    >
      <span :title="t('preview.pencil.stroke')">
        <ColorPicker v-model="stroke" :aria-label="t('preview.pencil.stroke')" />
      </span>
      <label class="flex items-center gap-1" :title="t('preview.pencil.width')">
        <Slider v-model="width" class="w-14" :min="1" :max="32" :aria-label="t('preview.pencil.width')" />
        <span class="w-5 font-mono tabular-nums">{{ width[0] }}</span>
      </label>
      <span :title="t('preview.pencil.fill')">
        <ColorPicker v-model="fill" :aria-label="t('preview.pencil.fill')" />
      </span>
      <label class="flex items-center gap-1" :title="t('preview.pencil.opacity')">
        <Slider v-model="opacity" class="w-12" :min="0" :max="100" :aria-label="t('preview.pencil.opacity')" />
        <span class="w-8 font-mono tabular-nums">{{ opacity[0] }}%</span>
      </label>
      <label class="flex items-center gap-1" :title="t('preview.pencil.smooth')">
        <Spline class="size-4" />
        <Slider
          v-model="smooth"
          class="w-16"
          data-ui="freehand-smooth"
          :min="1"
          :max="12"
          :aria-label="t('preview.pencil.smooth')"
        />
        <span class="w-5 font-mono tabular-nums">{{ smooth[0] }}</span>
      </label>
      <label class="flex items-center gap-1">
        <Switch v-model="autoClose" data-ui="freehand-close" />{{ t("preview.pencil.close") }}
      </label>
      <label class="flex items-center gap-1">
        <Switch v-model="multi" :disabled="!!draft" data-ui="freehand-multi" />{{ t("preview.pencil.multi") }}
      </label>
      <span v-if="stats" class="font-mono tabular-nums" data-ui="freehand-stats">{{
        t("preview.pencil.stats", {
          anchors: stats.anchorCount,
          curves: stats.curveCount,
          chars: stats.characters
        })
      }}</span>
      <Button
        v-if="multi"
        variant="ghost"
        size="sm"
        class="size-7 p-0"
        :disabled="!draft"
        :title="t('preview.pencil.undo')"
        :aria-label="t('preview.pencil.undo')"
        @click="undoStroke"
      >
        <Undo2 />
      </Button>
      <Button
        v-if="multi"
        size="sm"
        class="size-7 p-0"
        :disabled="!draft"
        :title="t('preview.pencil.apply')"
        :aria-label="t('preview.pencil.apply')"
        @click="commit"
      >
        <Check />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        class="size-7 p-0"
        :title="t('preview.pencil.cancel')"
        :aria-label="t('preview.pencil.cancel')"
        @click="cancel"
      >
        <X />
      </Button>
    </div>
  </Teleport>
</template>
