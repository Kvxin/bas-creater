<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import type { SelectTriggerProps } from "reka-ui";
import { reactiveOmit } from "@vueuse/core";
import { ChevronDown } from "lucide-vue-next";
import { SelectIcon, SelectTrigger, useForwardProps } from "reka-ui";
import { cn } from "@/lib/utils";

const props = withDefaults(
  defineProps<SelectTriggerProps & { class?: HTMLAttributes["class"]; size?: "default" | "sm" }>(),
  { size: "default" }
);

const delegatedProps = reactiveOmit(props, "class", "size");
const forwardedProps = useForwardProps(delegatedProps);
</script>

<template>
  <SelectTrigger
    data-slot="select-trigger"
    :data-size="props.size"
    v-bind="forwardedProps"
    :class="
      cn(
        'flex w-full items-center justify-between gap-2 rounded-sm border border-border bg-input text-foreground whitespace-nowrap transition-colors outline-none focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-tertiary [&>span]:truncate [&_svg]:pointer-events-none [&_svg]:shrink-0',
        props.size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8 px-2.5 text-sm',
        props.class
      )
    "
  >
    <slot />
    <SelectIcon as-child>
      <ChevronDown class="size-3.5 text-muted-foreground" />
    </SelectIcon>
  </SelectTrigger>
</template>
