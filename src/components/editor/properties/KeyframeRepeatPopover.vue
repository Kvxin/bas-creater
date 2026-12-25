<script setup lang="ts">
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Repeat } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MAX_REPEAT_KEYFRAME_CYCLES, type KeyframeRepeatMode } from "@/core/keyframeChannels";

const props = defineProps<{
  disabled?: boolean;
  maxFillCount: number;
}>();

const emit = defineEmits<{
  (e: "apply", payload: { mode: KeyframeRepeatMode; count?: number; fillToEnd?: boolean }): void;
}>();

const { t } = useI18n();

const isOpen = ref(false);
const mode = ref<KeyframeRepeatMode>("ping-pong");
const countInput = ref<string | number>(1);

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) isOpen.value = false;
  }
);

const clampCount = (raw: string | number): number => {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(MAX_REPEAT_KEYFRAME_CYCLES, Math.floor(parsed));
};

const applyWithCount = () => {
  if (props.disabled) return;
  const count = clampCount(countInput.value);
  countInput.value = count;
  isOpen.value = false;
  emit("apply", { mode: mode.value, count });
};

const applyFillClip = () => {
  if (props.disabled || props.maxFillCount < 1) return;
  isOpen.value = false;
  emit("apply", { mode: mode.value, fillToEnd: true });
};
</script>

<template>
  <Popover v-model:open="isOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        :disabled="props.disabled"
        class="size-6 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary transition-colors inline-flex items-center justify-center disabled:opacity-40 disabled:pointer-events-none"
        data-ui="animation-repeat-keyframes"
        :title="t('properties.animation.repeatKeyframes')"
        :aria-label="t('properties.animation.repeatKeyframes')"
        :aria-expanded="isOpen"
      >
        <Repeat class="size-3.5" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" class="w-56 p-2.5 space-y-2.5" data-ui="keyframe-repeat-popover">
      <Tabs v-model="mode">
        <TabsList class="grid w-full grid-cols-2 h-7">
          <TabsTrigger value="ping-pong" class="text-xs" data-ui="repeat-mode-ping-pong">
            {{ t("properties.animation.repeatModePingPong") }}
          </TabsTrigger>
          <TabsTrigger value="loop" class="text-xs" data-ui="repeat-mode-loop">
            {{ t("properties.animation.repeatModeLoop") }}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div class="flex items-center gap-2">
        <Label for="repeat-count-input" class="text-xs text-muted-foreground shrink-0">
          {{ t("properties.animation.repeatCount") }}
        </Label>
        <Input
          id="repeat-count-input"
          v-model="countInput"
          type="number"
          :min="1"
          :max="MAX_REPEAT_KEYFRAME_CYCLES"
          step="1"
          class="h-7 min-w-0 flex-1 text-xs font-mono tabular-nums"
          data-ui="repeat-count-input"
          @keydown.enter.prevent="applyWithCount"
        />
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 text-xs px-2"
          :disabled="props.maxFillCount < 1"
          data-ui="repeat-fill-clip"
          @click="applyFillClip"
        >
          {{ t("properties.animation.repeatFillClip") }}
        </Button>
        <Button
          type="button"
          size="sm"
          class="h-7 text-xs px-2"
          data-ui="repeat-apply"
          @click="applyWithCount"
        >
          {{ t("properties.animation.repeatApply") }}
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
