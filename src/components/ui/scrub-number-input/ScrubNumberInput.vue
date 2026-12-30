<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, type HTMLAttributes } from "vue";
import { useI18n } from "vue-i18n";
import { inputClasses } from "@/components/ui/input/styles";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { evaluateNumericExpression, stepNumericValue } from "@/core/numericExpression";
import { useNumericScrub } from "@/composables/useNumericScrub";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  modelValue?: string | number;
  /** A derived size can supply a starting value without making an implicit property explicit. */
  fallback?: string | number;
  field: string;
  label?: string;
  id?: string;
  class?: HTMLAttributes["class"];
  disabled?: boolean;
  mixed?: boolean;
  step?: number;
  minStep?: number;
  min?: number;
  max?: number;
  precision?: number;
  nativeNumber?: boolean;
}>();
const emit = defineEmits<{
  preview: [value: number | null];
  commit: [value: number, explicitPercent: boolean];
  submit: [];
}>();
const { t } = useI18n();
const id = useId();
const input = ref<HTMLInputElement>();
const draft = ref<string>();
const textMode = ref(false);
const base = computed(() => props.mixed ? "" : String(props.modelValue ?? ""));
const origin = computed(() => props.mixed ? "" : base.value || String(props.fallback ?? ""));
const initial = computed(() => evaluateNumericExpression(origin.value));
const canScrub = computed(() => !props.disabled && initial.value !== null);
const tip = computed(() => t(canScrub.value && props.label ? "properties.numericHint" : "properties.expressionHint"));
let previewing = false;

function clearPreview() {
  if (previewing) emit("preview", null);
  previewing = false;
}
function clear() {
  clearPreview();
  draft.value = undefined;
  textMode.value = false;
}
// Read raw text even when the idle field was numeric. Vue's number modifier would truncate "1500*2" to 1500.
function edit(event: Event) {
  if (props.disabled || !(event.target instanceof HTMLInputElement)) return;
  clearPreview();
  draft.value = event.target.value;
}
function preview(value: number) {
  if (props.disabled || !Number.isFinite(value)) return;
  draft.value = `${value}${origin.value.endsWith("%") ? "%" : ""}`;
  previewing = true;
  emit("preview", value);
}
function commit(value: number, percent = false) {
  clear();
  if (!props.disabled && Number.isFinite(value)) emit("commit", value, percent);
}

const scrub = useNumericScrub({
  read: () => props.disabled ? null : initial.value,
  settings: () => props,
  preview,
  commit,
  cancel: clear,
  focus: () => {
    if (props.disabled) return;
    textMode.value = true;
    void nextTick(() => {
      input.value?.focus();
      input.value?.select();
    });
  }
});
watch([origin, () => props.disabled, () => props.mixed], scrub.cancel);

function finish(submit = false) {
  scrub.reset();
  const raw = draft.value;
  const value = evaluateNumericExpression(raw ?? base.value);
  if (value === null || props.disabled) return clear();
  if (raw !== undefined) commit(stepNumericValue(value, 0, props), raw.trimEnd().endsWith("%"));
  else clear();
  if (submit) emit("submit");
}

// The action button and Enter validate the same draft before blur can restore a rejected value.
function submit() {
  finish(true);
  input.value?.blur();
}

function keydown(event: KeyboardEvent) {
  if (props.disabled || event.isComposing) return;
  const key = event.key;
  if (key === "Enter" || key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (key === "Enter") submit();
    else {
      scrub.cancel();
      input.value?.blur();
    }
  } else if (key === "ArrowUp" || key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    const current = draft.value === undefined ? initial.value : evaluateNumericExpression(draft.value);
    if (current === null) return;
    scrub.begin();
    preview(stepNumericValue(current, key === "ArrowUp" ? 1 : -1, {
      ...props, shiftKey: event.shiftKey, altKey: event.altKey
    }));
  } else if (key.length === 1) textMode.value = true;
}
</script>

<template>
  <div class="min-w-0 space-y-1" :class="{ 'flex-1': !label }">
    <div v-if="label" class="flex items-center justify-between gap-1">
      <Label
        :for="props.id ?? id"
        :data-scrub-label="field"
        :title="disabled ? label : `${label} · ${tip}`"
        class="block min-w-0 truncate text-xs text-muted-foreground"
        :class="canScrub ? 'cursor-ew-resize touch-none hover:text-foreground' : 'cursor-default'"
        @pointerdown="!disabled && scrub.start($event)"
        @click.prevent
      >{{ label }}</Label>
      <slot name="hint" />
    </div>
    <div class="flex items-center gap-1.5">
      <input
        ref="input"
        :id="props.id ?? id"
        :type="nativeNumber && !textMode ? 'number' : 'text'"
        :value="draft ?? base"
        :disabled="disabled"
        :data-scrub-input="field"
        :step="step"
        :min="min"
        :max="max"
        :title="tip"
        :aria-description="tip"
        :class="cn(inputClasses, 'h-7 min-w-0 flex-1 text-xs font-mono tabular-nums bg-input', props.class)"
        v-bind="$attrs"
        @pointerdown="textMode = true"
        @paste="textMode = true"
        @focus="scrub.begin"
        @input="edit"
        @blur="finish()"
        @keydown="keydown"
      />
      <slot :submit="submit" />
    </div>
  </div>
</template>
