<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import type { CheckboxRootEmits, CheckboxRootProps } from "reka-ui";
import { reactiveOmit } from "@vueuse/core";
import { Check, Minus } from "lucide-vue-next";
import { CheckboxIndicator, CheckboxRoot, useForwardPropsEmits } from "reka-ui";
import { cn } from "@/lib/utils";

const props = defineProps<CheckboxRootProps & { class?: HTMLAttributes["class"] }>();
const emits = defineEmits<CheckboxRootEmits>();

const delegatedProps = reactiveOmit(props, "class");
const forwarded = useForwardPropsEmits(delegatedProps, emits);
</script>

<template>
  <CheckboxRoot
    data-slot="checkbox"
    v-bind="forwarded"
    :class="
      cn(
        'peer size-4 shrink-0 rounded-sm border border-border bg-input text-primary-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary',
        props.class
      )
    "
  >
    <CheckboxIndicator data-slot="checkbox-indicator" class="flex size-full items-center justify-center text-current">
      <Minus v-if="props.modelValue === 'indeterminate'" class="size-3" />
      <Check v-else class="size-3" />
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
