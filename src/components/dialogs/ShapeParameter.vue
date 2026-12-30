<script setup lang="ts">
import { ref } from "vue";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";

const model = defineModel<number>({ required: true });
const props = withDefaults(defineProps<{ label: string; min: number; max: number; step?: number }>(), { step: 1 });
const draft = ref<string>();
const edit = (value: number | string) => {
  draft.value = String(value);
  const n = Number(value);
  if (value !== "" && Number.isFinite(n)) {
    const snapped = Math.round(n / props.step) * props.step;
    model.value = Math.max(props.min, Math.min(props.max, Number(snapped.toFixed(3))));
  }
};
</script>

<template>
  <div class="grid grid-cols-[minmax(0,1.2fr)_1fr_4.5rem] items-center gap-2 text-xs">
    <span class="truncate" :title="label">{{ label }}</span>
    <Slider
      :aria-label="label"
      :model-value="[model]"
      :min="min"
      :max="max"
      :step="step"
      @update:model-value="
        v => {
          if (v?.[0] !== undefined) model = v[0];
        }
      "
    />
    <Input
      :aria-label="label"
      type="number"
      :model-value="draft ?? model"
      :min="min"
      :max="max"
      :step="step"
      class="h-7 px-1.5 font-mono text-xs tabular-nums"
      @update:model-value="edit"
      @blur="draft = undefined"
      @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
    />
  </div>
</template>
