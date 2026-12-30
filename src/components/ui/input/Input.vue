<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { ref } from "vue";
import { useVModel } from "@vueuse/core";
import { cn } from "@/lib/utils";
import { inputClasses } from "./styles";

const props = defineProps<{
  defaultValue?: string | number;
  modelValue?: string | number;
  class?: HTMLAttributes["class"];
}>();

const emits = defineEmits<{
  (e: "update:modelValue", payload: string | number): void;
}>();

const modelValue = useVModel(props, "modelValue", emits, {
  passive: true,
  defaultValue: props.defaultValue
});

const inputRef = ref<HTMLInputElement | null>(null);

// 暴露方法给父组件
defineExpose({
  focus: () => inputRef.value?.focus(),
  select: () => inputRef.value?.select(),
  blur: () => inputRef.value?.blur(),
  el: inputRef
});
</script>

<template>
  <input
    ref="inputRef"
    v-model="modelValue"
    :class="cn(inputClasses, props.class)"
  />
</template>
