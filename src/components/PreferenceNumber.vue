<script setup lang="ts">
import { ref, watch } from "vue";
import { Input } from "@/components/ui/input";

const props = defineProps<{ min: number; max: number; fractional?: boolean }>();
const value = defineModel<number>({ required: true });
const draft = ref<string | number>(value.value);
watch(value, next => { draft.value = next; });

function commit() {
  const next = Number(draft.value);
  if (draft.value !== "" && Number.isFinite(next)) {
    value.value = Math.max(props.min, Math.min(props.max, props.fractional ? next : Math.round(next)));
  }
  draft.value = value.value;
}
</script>

<template>
  <Input
    v-model="draft"
    type="number"
    :min="min"
    :max="max"
    :step="fractional ? 'any' : 1"
    class="min-w-0 font-mono tabular-nums"
    @blur="commit"
    @keydown.enter="commit"
  />
</template>
