<script setup lang="ts">
import { computed, ref, watch, watchPostEffect } from "vue";
import { useRafFn } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { Crosshair, Pause, Play } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { sampleClipDanmusAtTime } from "@/core/filmstrip";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import type { buildTransitionTracks } from "@/core/screenTransitions";
import { drawDanmuItem } from "@/utils/danmuFilmstripRenderer";

const props = defineProps<{
  draft: ReturnType<typeof buildTransitionTracks>;
  reference: CoordinateReferenceSize;
  duration: number;
}>();
const { t } = useI18n();
const canvas = ref<HTMLCanvasElement>();
const time = ref(0);
const { pause, resume, isActive } = useRafFn(({ delta }) => {
  time.value = (time.value + delta) % props.duration;
});
const toggleLabel = computed(() => isActive.value ? t("transitions.pause") : t("transitions.play"));
function seek(ms: number) {
  pause();
  time.value = ms;
}
watch(() => props.duration, (next, previous) => { time.value *= next / previous; });

const resources = computed(() => new Map(props.draft.resources.map(item => [item.id, item])));
const scale = computed(() => Math.min(900 / props.reference.width, 480 / props.reference.height));
const sceneColors = computed(() => {
  if (!canvas.value) return [];
  const css = getComputedStyle(canvas.value);
  return ["--clip-text", "--clip-button"].map(key => css.getPropertyValue(key).trim());
});
watchPostEffect(() => {
  const ctx = canvas.value?.getContext("2d");
  if (!ctx) return;
  const { width, height } = ctx.canvas;
  const afterCut = time.value >= props.duration / 2;
  ctx.fillStyle = sceneColors.value[afterCut ? 1 : 0]!;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = sceneColors.value[afterCut ? 0 : 1]!;
  ctx.fillRect(afterCut ? width * 0.65 : 0, 0, width * 0.35, height);
  for (const track of props.draft.tracks) {
    const clip = track.clips[0]!;
    const localTimeMs = time.value - clip.startTime;
    if (localTimeMs < 0 || localTimeMs >= clip.duration) continue;
    const items = sampleClipDanmusAtTime({ clip, localTimeMs, resourcesById: resources.value, reference: props.reference });
    for (const item of items) drawDanmuItem(ctx, item, width, height);
  }
});
</script>

<template>
  <div class="min-w-0 space-y-2">
    <div class="grid h-[min(24vh,200px)] place-items-center rounded-sm bg-workspace">
      <canvas
        ref="canvas"
        :width="Math.max(1, Math.round(reference.width * scale))"
        :height="Math.max(1, Math.round(reference.height * scale))"
        :aria-label="t('transitions.preview')"
        class="h-[min(24vh,200px)] w-full object-contain"
      />
    </div>
    <div class="flex items-center gap-2">
      <Button variant="ghost" size="icon" :aria-label="toggleLabel" :title="toggleLabel" :aria-pressed="isActive"
        @click="isActive ? pause() : resume()">
        <Pause v-if="isActive" /><Play v-else />
      </Button>
      <Slider :model-value="[Math.round(time)]" :min="0" :max="duration" :step="1" thumb-alignment="overflow"
        class="mx-1 h-6" :aria-label="t('transitions.scrub')"
        @pointerdown="pause()" @update:model-value="seek($event?.[0] ?? 0)" />
      <Button variant="ghost" size="icon" :aria-label="t('transitions.cut')" :title="t('transitions.cut')"
        @click="seek(duration / 2)">
        <Crosshair />
      </Button>
      <span class="shrink-0 text-right font-mono tabular-nums" :style="{ minWidth: `${2 * String(duration).length + 6}ch` }">
        {{ Math.round(time) }} / {{ duration }} ms
      </span>
    </div>
  </div>
</template>
