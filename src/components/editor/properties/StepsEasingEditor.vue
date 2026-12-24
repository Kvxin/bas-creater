<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Play } from "lucide-vue-next";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  evaluateEasing,
  formatStepsEasing,
  type NormalizedStepsPosition,
  type StepsEasing
} from "@/core/easing";
import { handleNumericInputFocus, handleNumericInputKeydown } from "./propertyInputHelpers";

const PREVIEW_DURATION_MS = 900;
const MAX_STEP_COUNT = 1000;
const MAX_PREVIEW_DOTS = 16;

const props = defineProps<{
  steps: StepsEasing;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "commit", steps: StepsEasing): void;
}>();

const { t } = useI18n();

const previewProgress = ref<number | null>(null);
let previewRafId: number | null = null;
let previewStartTime = 0;

const minStepCount = computed(() => (props.steps.position === "jump-none" ? 2 : 1));
const activeEasingString = computed(() => formatStepsEasing(props.steps));

const mapProgressToTrackPercent = (value: number) => Math.min(97, Math.max(3, 12 + value * 76));

const stepDots = computed(() => {
  const easing = activeEasingString.value;
  const count = Math.min(MAX_PREVIEW_DOTS, Math.max(1, props.steps.count));
  const samples: Array<{ key: number; leftPercent: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const tSample = (i + 0.5) / count;
    samples.push({
      key: i,
      leftPercent: mapProgressToTrackPercent(evaluateEasing(easing, tSample))
    });
  }
  return samples;
});

const previewDotPercent = computed(() => {
  if (previewProgress.value === null) return 12;
  return mapProgressToTrackPercent(evaluateEasing(activeEasingString.value, previewProgress.value));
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

const onCountUpdate = (raw: string | number) => {
  if (props.disabled) return;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minStepCount.value || parsed > MAX_STEP_COUNT) return;
  if (parsed !== props.steps.count) {
    emit("commit", { count: parsed, position: props.steps.position });
  }
};

const onCountChange = (event: Event) => {
  if (props.disabled) return;
  const target = event.target as HTMLInputElement | null;
  if (!target) return;
  const parsed = Number.parseInt(target.value, 10);
  const clamped = Number.isFinite(parsed)
    ? Math.min(MAX_STEP_COUNT, Math.max(minStepCount.value, parsed))
    : Math.max(minStepCount.value, props.steps.count);
  target.value = String(clamped);
  if (clamped !== props.steps.count) {
    emit("commit", { count: clamped, position: props.steps.position });
  }
  triggerPreview();
};

const onPositionChange = (value: unknown) => {
  if (props.disabled || typeof value !== "string") return;
  const position = value as NormalizedStepsPosition;
  if (position !== "end" && position !== "start" && position !== "jump-none" && position !== "jump-both") return;
  const count = position === "jump-none" && props.steps.count < 2 ? 2 : props.steps.count;
  if (position !== props.steps.position || count !== props.steps.count) {
    emit("commit", { count, position });
  }
  triggerPreview();
};
</script>

<template>
  <div
    data-ui="steps-easing-editor"
    class="rounded-md border border-border bg-surface/60 overflow-hidden select-none"
    role="group"
    :aria-label="t('properties.animation.stepsEditorLabel')"
  >
    <div
      class="flex h-7 items-center gap-2 border-b border-divider bg-panel/70 px-2 cursor-pointer"
      data-ui="steps-preview-strip"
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
          v-for="dot in stepDots"
          :key="dot.key"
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
        data-ui="steps-readout"
        class="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground"
        :title="activeEasingString"
      >
        {{ activeEasingString }}
      </span>
    </div>

    <div class="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-1.5 p-2">
      <Input
        type="number"
        :min="minStepCount"
        :max="MAX_STEP_COUNT"
        step="1"
        :disabled="props.disabled"
        :model-value="props.steps.count"
        data-ui="steps-count-input"
        :title="t('properties.animation.stepsCountLabel')"
        :aria-label="t('properties.animation.stepsCountLabel')"
        class="h-7 bg-input text-xs font-mono tabular-nums"
        @focus="handleNumericInputFocus"
        @keydown="handleNumericInputKeydown"
        @update:model-value="onCountUpdate"
        @change="onCountChange"
      />
      <Select :disabled="props.disabled" :model-value="props.steps.position" @update:model-value="onPositionChange">
        <SelectTrigger
          size="sm"
          data-ui="steps-position-select"
          class="h-7 min-w-0 bg-input text-xs"
          :aria-label="t('properties.animation.stepsPositionLabel')"
        >
          <SelectValue class="truncate" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="end">{{ t("properties.animation.stepsPositions.end") }}</SelectItem>
          <SelectItem value="start">{{ t("properties.animation.stepsPositions.start") }}</SelectItem>
          <SelectItem value="jump-none">{{ t("properties.animation.stepsPositions.jumpNone") }}</SelectItem>
          <SelectItem value="jump-both">{{ t("properties.animation.stepsPositions.jumpBoth") }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  </div>
</template>
