<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import type { PopoverContentEmits, PopoverContentProps } from "reka-ui";
import { reactiveOmit } from "@vueuse/core";
import { PopoverContent, PopoverPortal, useForwardPropsEmits } from "reka-ui";
import { cn } from "@/lib/utils";

defineOptions({
  inheritAttrs: false
});

const props = withDefaults(defineProps<PopoverContentProps & {
  class?: HTMLAttributes["class"];
  portalTo?: HTMLElement;
}>(), {
  align: "center",
  sideOffset: 4,
  collisionPadding: 8
});
const emits = defineEmits<PopoverContentEmits>();

const delegatedProps = reactiveOmit(props, "class", "portalTo");
const forwarded = useForwardPropsEmits(delegatedProps, emits);
</script>

<template>
  <PopoverPortal :to="portalTo">
    <PopoverContent
      data-slot="popover-content"
      v-bind="{ ...$attrs, ...forwarded }"
      :class="
        cn(
          'z-50 w-64 rounded-md border border-border bg-popover p-3 text-popover-foreground shadow-sm outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
          props.class
        )
      "
    >
      <slot />
    </PopoverContent>
  </PopoverPortal>
</template>
