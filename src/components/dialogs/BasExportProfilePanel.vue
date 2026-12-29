<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { CornerUpRight, Crosshair, Info, TriangleAlert, UsersRound } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HEAVY_CLIP_CHARS, type BasExportProfile, type BasPreflightWarning } from "@/core/basProfiler";
import { formatTimelineTime } from "@/core/timeline";

const props = defineProps<{
  profile: BasExportProfile;
  compilerNotices: { message: string; clipId?: string }[];
}>();
const emit = defineEmits<{ locate: [clipId: string]; jump: [timeMs: number] }>();
const { t } = useI18n();
const stats = computed(() => props.profile.concurrency);
const peakClips = computed(() => {
  const active = new Set(stats.value.peakClipIds);
  return props.profile.clips.filter(clip => active.has(clip.clipId));
});
const timecode = (ms: number) => formatTimelineTime(ms, { mode: "milliseconds" });
const hovered = ref<number | null>(null);
const focused = ref(0);
const bars = computed(() => stats.value.buckets.map(bucket => ({
  ...bucket,
  height: bucket.peakNodes ? Math.max(2, 44 * bucket.peakNodes / stats.value.peakActiveNodes) : 0,
  atPeak: stats.value.peakActiveNodes > 0 && bucket.startMs <= stats.value.peakTimeMs && stats.value.peakTimeMs < bucket.endMs,
  label: t("dialogs.basExport.profile.bucket", {
    start: timecode(bucket.startMs), end: timecode(bucket.endMs), count: bucket.peakNodes
  })
})));

const focusBar = (event: KeyboardEvent, index: number) => {
  const bar = event.currentTarget;
  if (!(bar instanceof SVGElement)) return;
  bar.parentElement?.querySelectorAll<SVGGElement>("[data-ui=profile-bucket]")[index]?.focus();
};

const messageFor = ({ code, params, timeMs }: BasPreflightWarning) => {
  if (code === "parentLifecycleOutOfRange") return t(`dialogs.basExport.profile.parent.${params.reason}`, params);
  if (code === "highPeakConcurrency") {
    return t("dialogs.basExport.profile.highPeakConcurrency", { ...params, time: timecode(timeMs ?? 0) });
  }
  return t(`dialogs.basExport.profile.${code}`, params);
};
const notices = computed(() => [
  ...props.compilerNotices.map(item => ({ ...item, timeMs: undefined, severity: "warning" })),
  ...props.profile.warnings.map(item => ({ ...item, message: messageFor(item) }))
]);
</script>

<template>
  <div class="max-h-[clamp(14rem,calc(94vh-21rem),29rem)] space-y-3 overflow-y-auto pr-1 text-xs">
    <div class="grid grid-cols-3 gap-2">
      <div class="rounded-sm border border-border bg-surface p-2">
        <p class="text-muted-foreground">{{ t("dialogs.basExport.profile.defs") }}</p>
        <strong data-ui="profile-defs" class="font-mono text-lg tabular-nums">{{ stats.totalDefs }}</strong>
        <p class="font-mono text-[11px] text-muted-foreground tabular-nums">
          {{ t("dialogs.basExport.profile.rigs", { count: stats.rigCount }) }}
        </p>
      </div>
      <div class="rounded-sm border border-border bg-surface p-2">
        <p class="text-muted-foreground">{{ t("dialogs.basExport.profile.peak") }}</p>
        <div class="flex flex-wrap items-center justify-between gap-x-1">
          <strong data-ui="profile-peak" class="font-mono text-lg tabular-nums">{{ stats.peakActiveNodes }}</strong>
          <Button
            type="button" variant="ghost" size="icon-xs" class="-my-1 text-primary" data-ui="profile-jump"
            :disabled="!stats.peakActiveNodes"
            :title="t('dialogs.basExport.profile.jump')" :aria-label="t('dialogs.basExport.profile.jump')"
            @click="emit('jump', stats.peakTimeMs)"
          >
            <Crosshair />
          </Button>
        </div>
        <p class="font-mono text-[11px] text-muted-foreground tabular-nums">{{ timecode(stats.peakTimeMs) }}</p>
      </div>
      <div class="rounded-sm border border-border bg-surface p-2">
        <p class="text-muted-foreground">{{ t("dialogs.basExport.profile.sets") }}</p>
        <strong data-ui="profile-sets" class="font-mono text-lg tabular-nums">{{ stats.totalSets }}</strong>
      </div>
    </div>

    <div class="space-y-1">
      <div class="flex flex-wrap items-center justify-between gap-x-2">
        <span v-if="hovered !== null" data-ui="profile-hover" class="font-mono text-[11px] tabular-nums">
          {{ bars[hovered]?.label }}
        </span>
        <span v-else class="font-mono text-[11px] text-muted-foreground tabular-nums">
          {{ t("dialogs.basExport.profile.average", { count: stats.averageActiveNodes.toFixed(1) }) }}
        </span>
        <Popover v-if="peakClips.length">
          <PopoverTrigger as-child>
            <Button type="button" variant="ghost" size="sm" class="h-6 px-1 font-mono text-[11px] tabular-nums">
              <UsersRound />{{ t("dialogs.basExport.profile.active", { count: peakClips.length }) }}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" class="max-h-52 overflow-y-auto p-1">
            <Button
              v-for="item in peakClips" :key="item.clipId" type="button" variant="ghost" size="sm"
              class="w-full justify-between" :title="item.clipLabel" @click="emit('locate', item.clipId)"
            >
              <span class="truncate">{{ item.clipLabel }}</span><CornerUpRight />
            </Button>
          </PopoverContent>
        </Popover>
      </div>
      <svg
        class="h-12 w-full rounded-sm bg-muted/60" viewBox="0 0 600 48" preserveAspectRatio="none"
        role="group" :aria-label="t('dialogs.basExport.profile.peak')"
      >
        <g
          v-for="(bar, index) in bars" :key="index" :transform="`translate(${index * 10} 0)`"
          role="button" data-ui="profile-bucket" :aria-label="bar.label" :tabindex="focused === index ? 0 : -1"
          class="group cursor-pointer outline-none" @mouseenter="hovered = index" @mouseleave="hovered = null"
          @focus="focused = hovered = index" @blur="hovered = null"
          @keydown.left.prevent="focusBar($event, index - 1)" @keydown.right.prevent="focusBar($event, index + 1)"
          @click="emit('jump', bar.peakTimeMs)" @keydown.enter.prevent="emit('jump', bar.peakTimeMs)"
          @keydown.space.prevent="emit('jump', bar.peakTimeMs)"
        >
          <rect width="10" height="48" class="fill-transparent group-hover:fill-primary/20 group-focus:fill-primary/20" />
          <rect
            x="1" :y="47 - bar.height" width="8" :height="bar.height" rx="1"
            :class="bar.atPeak ? 'fill-caution' : 'fill-primary/70 group-hover:fill-primary group-focus:fill-primary'"
          />
        </g>
      </svg>
    </div>

    <section>
      <h3 class="mb-1 font-medium">{{ t("dialogs.basExport.profile.ranking") }}</h3>
      <ol class="divide-y divide-divider">
        <li
          v-for="item in profile.top" :key="item.clipId" data-ui="profile-row"
          class="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] items-center gap-x-2 py-1 sm:flex"
        >
          <div class="col-span-4 flex min-w-0 flex-1 items-center gap-2">
            <span class="shrink-0 rounded-sm bg-muted px-1 text-[11px]">{{ t(`danmu.short.${item.type}`) }}</span>
            <span class="truncate" :title="item.clipLabel">{{ item.clipLabel }}</span>
          </div>
          <span class="font-mono text-[11px] tabular-nums" data-ui="profile-chars">
            {{ t("dialogs.basExport.profile.chars", { count: item.charCount }) }}
          </span>
          <span class="h-1.5 overflow-hidden rounded-sm bg-muted sm:w-24">
            <span
              class="block h-full" :class="item.charCount >= HEAVY_CLIP_CHARS ? 'bg-caution' : 'bg-primary'"
              :style="{ width: `${item.sharePercent}%` }"
            />
          </span>
          <span class="w-11 text-right font-mono text-[11px] tabular-nums">{{ item.sharePercent.toFixed(1) }}%</span>
          <span class="min-w-14 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
            {{ t("dialogs.basExport.profile.units", { count: item.setCount }) }}
          </span>
          <Button
            type="button" size="icon-xs" variant="ghost" class="col-start-5 row-span-2 row-start-1" :title="t('dialogs.basExport.locateClip')"
            :aria-label="t('dialogs.basExport.locateClip')" @click="emit('locate', item.clipId)"
          >
            <CornerUpRight />
          </Button>
        </li>
      </ol>
    </section>

    <section>
      <h3 class="mb-1 font-medium">{{ t("dialogs.basExport.profile.preflight") }}</h3>
      <p v-if="!notices.length" class="text-muted-foreground">{{ t("dialogs.basExport.profile.clear") }}</p>
      <ul v-else class="space-y-1">
        <li
          v-for="(notice, index) in notices" :key="index" data-ui="profile-notice"
          class="flex items-center gap-2 rounded-sm bg-surface px-2 py-1"
        >
          <Info v-if="notice.severity === 'info'" class="size-3.5 shrink-0 text-muted-foreground" />
          <TriangleAlert v-else class="size-3.5 shrink-0 text-caution" />
          <span class="min-w-0 flex-1 wrap-anywhere tabular-nums">{{ notice.message }}</span>
          <Button
            v-if="notice.clipId" type="button" variant="ghost" size="icon-xs"
            :title="t('dialogs.basExport.locateClip')" :aria-label="t('dialogs.basExport.locateClip')"
            @click="emit('locate', notice.clipId)"
          >
            <CornerUpRight />
          </Button>
          <Button
            v-else-if="notice.timeMs !== undefined" type="button" variant="ghost" size="icon-xs"
            :title="t('dialogs.basExport.profile.jump')" :aria-label="t('dialogs.basExport.profile.jump')"
            @click="emit('jump', notice.timeMs)"
          >
            <Crosshair />
          </Button>
        </li>
      </ul>
    </section>
  </div>
</template>
