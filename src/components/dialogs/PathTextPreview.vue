<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Pause, Play } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import type { PathTextPlan, PathTextTable } from "@/core/textOnPath";
import type { TextDanmu } from "@/types/danmu";
import { toHtmlColor } from "@/components/editor/properties/propertyInputHelpers";

const props = defineProps<{ table: PathTextTable; plan: PathTextPlan; master: TextDanmu; font: string }>();
const { t } = useI18n();
const elapsed = ref(0);
const paused = ref(false);
const animated = computed(() => !!props.plan.reveal || !!props.plan.glyphs[0]?.frames.length);
const outline = computed(() => props.table.knots.map(p => `${p.x},${p.y}`).join(" "));
const arrows = computed(() => [0, props.table.closed ? 0.5 : 1].map(u => props.table.sample(u)));
const toggleLabel = computed(() => paused.value ? t("transitions.play") : t("transitions.pause"));
const lightText = computed(() => {
  const rgb = Number(props.master.color);
  return 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) > 135;
});

watch([() => props.plan, paused], ([plan, stop], previous, cleanup) => {
  if (previous[0] !== plan) elapsed.value = 0;
  if (!animated.value || stop) return;
  const start = performance.now() - elapsed.value;
  let frame = requestAnimationFrame(tick);
  function tick(now: number) {
    elapsed.value = Math.max(0, now - start) % plan.duration;
    frame = requestAnimationFrame(tick);
  }
  cleanup(() => cancelAnimationFrame(frame));
}, { immediate: true });

// 逐帧只插值已抽稀的片段，主舞台、编译器与工程时间均不参与。
const items = computed(() => props.plan.glyphs.map(({ content, delay, base, frames }) => {
  const time = elapsed.value - delay;
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.timeMs < time) lo = mid + 1;
    else hi = mid;
  }
  const a = frames[lo - 1] ?? base;
  const b = frames[lo] ?? a;
  const f = a === b ? 0 : (time - a.timeMs) / (b.timeMs - a.timeMs);
  const x = a.x + (b.x - a.x) * f;
  const y = a.y + (b.y - a.y) * f;
  const angle = a.angle + (b.angle - a.angle) * f;
  const enter = Math.max(0, Math.min(1, time / Math.min(300, props.plan.duration - delay)));
  const pop = enter < 0.7 ? 0.1 + 1.02 * enter / 0.7 : 1 + 0.12 * (1 - enter) / 0.3;
  const scale = (props.master.scale ?? 1) * (props.plan.reveal === "pop" ? pop : 1);
  const opacity = time < 0 ? 0 : (props.master.opacity ?? 1) * (props.plan.reveal === "fade" ? enter : 1);
  return { content, opacity, transform: `translate(${x} ${y}) rotate(${angle}) scale(${scale})` };
}));
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <svg class="min-h-0 w-full rounded-md border border-border" data-ui="path-text-preview"
      :class="lightText ? 'bg-foreground text-background dark:bg-workspace dark:text-foreground'
        : 'bg-workspace text-foreground dark:bg-foreground dark:text-background'"
      :viewBox="`0 0 ${table.reference.width} ${table.reference.height}`" :aria-label="t('pathText.preview')"
      :style="{ aspectRatio: `${table.reference.width}/${table.reference.height}`, maxHeight: 'min(54vh, 420px)' }">
      <polyline :points="outline" fill="none" stroke="currentColor" stroke-dasharray="5 4"
        opacity="0.45" vector-effect="non-scaling-stroke" />
      <path v-for="(p, i) in arrows" :key="i" class="fill-primary" d="M-9 -6 L4 0 L-9 6 L-6 0 Z"
        :transform="`translate(${p.x} ${p.y}) rotate(${p.angle}) scale(${table.reference.width / 650})`" />
      <g text-anchor="middle" dominant-baseline="central" :font-size="master.fontSize" :font-family="font"
        :font-weight="master.bold ? 'bold' : 'normal'" :fill="toHtmlColor(master.color)"
        :stroke="toHtmlColor(master.strokeColor)" :stroke-width="master.strokeWidth ?? 0" paint-order="stroke">
        <text v-for="(item, i) in items" :key="i" :transform="item.transform" :opacity="item.opacity">{{ item.content }}</text>
      </g>
    </svg>
    <div class="flex items-center gap-2">
      <Button v-if="animated" size="icon" class="size-7" variant="outline" :aria-pressed="paused"
        :title="toggleLabel" :aria-label="toggleLabel" @click="paused = !paused">
        <Play v-if="paused" /><Pause v-else />
      </Button>
      <slot />
    </div>
  </div>
</template>
