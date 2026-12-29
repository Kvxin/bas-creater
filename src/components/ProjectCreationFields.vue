<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CANVAS_PRESETS } from "@/components/editor/preview/previewConstants";
import { CANVAS_MAX_SIZE, CANVAS_MIN_SIZE, type CoordinateReferenceSize } from "@/core/coordinates";
import { MAX_TIMELINE_FPS, MIN_TIMELINE_FPS, TIMELINE_FPS_PRESETS } from "@/core/timeline";
import PreferenceNumber from "./PreferenceNumber.vue";

const { t } = useI18n();
const canvas = defineModel<CoordinateReferenceSize>("canvas", { required: true });
const fps = defineModel<number>("fps", { required: true });
const editSize = ref(false);
const editFps = ref(false);
const sizePreset = computed(() => {
  if (editSize.value) return "custom";
  return CANVAS_PRESETS.find(p => p.width === canvas.value.width && p.height === canvas.value.height)?.label ?? "custom";
});
const fpsPreset = computed(() => !editFps.value && TIMELINE_FPS_PRESETS.some(n => n === fps.value)
  ? String(fps.value) : "custom");

function chooseSize(key: unknown) {
  const preset = CANVAS_PRESETS.find(p => p.label === key);
  editSize.value = key === "custom";
  if (preset) canvas.value = { width: preset.width, height: preset.height };
}

function chooseFps(key: unknown) {
  const preset = TIMELINE_FPS_PRESETS.find(n => String(n) === key);
  editFps.value = key === "custom";
  if (preset) fps.value = preset;
}
</script>

<template>
  <div class="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] items-start gap-3">
    <div class="min-w-0 space-y-2">
      <label for="canvas-preset" class="block text-sm font-medium">{{ t("preview.resolution.menu") }}</label>
      <Select :model-value="sizePreset" @update:model-value="chooseSize">
        <SelectTrigger id="canvas-preset" data-ui="canvas-preset" class="font-mono text-xs tabular-nums">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="item in CANVAS_PRESETS" :key="item.label" :value="item.label" class="font-mono tabular-nums">
            {{ item.label }} · {{ item.aspect }}
          </SelectItem>
          <SelectItem value="custom">{{ t("app.custom") }}</SelectItem>
        </SelectContent>
      </Select>
      <div v-if="sizePreset === 'custom'" class="flex items-center gap-1">
        <PreferenceNumber
          v-for="axis in (['width', 'height'] as const)" :key="axis"
          :aria-label="axis === 'width' ? t('preview.resolution.canvasWidth') : t('preview.resolution.canvasHeight')"
          :data-ui="`canvas-${axis}`" :min="CANVAS_MIN_SIZE" :max="CANVAS_MAX_SIZE" :model-value="canvas[axis]"
          @update:model-value="editSize = true; canvas = { ...canvas, [axis]: $event }"
        />
      </div>
    </div>
    <div class="min-w-0 space-y-2">
      <label for="fps-preset" class="block text-sm font-medium">{{ t("timeline.timebase.fpsLabel") }}</label>
      <Select :model-value="fpsPreset" @update:model-value="chooseFps">
        <SelectTrigger id="fps-preset" data-ui="fps-preset" class="font-mono text-xs tabular-nums">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="n in TIMELINE_FPS_PRESETS" :key="n" :value="String(n)" class="font-mono tabular-nums">
            {{ n }} FPS
          </SelectItem>
          <SelectItem value="custom">{{ t("app.custom") }}</SelectItem>
        </SelectContent>
      </Select>
      <PreferenceNumber
        v-if="fpsPreset === 'custom'" v-model="fps" fractional data-ui="custom-fps"
        :min="MIN_TIMELINE_FPS" :max="MAX_TIMELINE_FPS" :aria-label="t('timeline.timebase.customFps')"
      />
    </div>
  </div>
</template>
