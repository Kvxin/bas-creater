<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, Scan, Trash2 } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { filterShotCuts } from "@/core/shotCutDetection";
import { formatTimelineTime, isCutMarker } from "@/core/timeline";
import { useTimelineStore } from "@/stores/timeline";
import { detectVideoShots, type ShotPreview, type ShotProgress } from "@/utils/videoShotDetector";

const props = defineProps<{ videoUrl?: string; referenceOffsetMs: number; portalTarget?: HTMLElement }>();
const emit = defineEmits<{ close: []; seek: [timeMs: number] }>();
const { t, locale } = useI18n();
const timeline = useTimelineStore();
const useArea = ref(timeline.hasWorkArea);
const area = computed(() => (useArea.value ? (timeline.workArea ?? undefined) : undefined));
const stepMs = ref<100 | 200>(200);
const mergeFades = ref(true);
const sensitivity = ref(60);
const minimum = ref<number | string>(350);
const replace = ref(false);
const progress = shallowRef<ShotProgress>();
const failed = ref(false);
const candidates = shallowRef<ShotPreview[]>();
const ignored = ref(new Set<number>());
const cuts = computed(() =>
  filterShotCuts(candidates.value ?? [], {
    sensitivity: sensitivity.value,
    minShotMs: Number(minimum.value) || 0
  })
);
const selected = computed(() =>
  ignored.value.size ? cuts.value.filter(c => !ignored.value.has(c.timeMs)) : cuts.value
);
const canClear = computed(() =>
  timeline.markers.some(
    m => isCutMarker(m) && (!area.value || (m.timeMs >= area.value.startMs && m.timeMs < area.value.endMs))
  )
);
// 视口最多四行，前后各缓冲一行。重筛时复用控件，避免读取布局或反复挂载复选框。
const rowHeight = 64;
const viewport = ref<HTMLElement>();
const scrollTop = ref(0);
const firstRow = computed(() => Math.max(0, Math.floor(scrollTop.value / rowHeight) - 1));
const rows = computed(() => {
  const all = candidates.value ?? [];
  if (all.length <= 6) return all.map(cut => ({ cut, visible: cuts.value.includes(cut) }));
  return all.slice(0, 6).map((fallback, index) => {
    const cut = cuts.value[firstRow.value + index];
    return { cut: cut ?? fallback, visible: !!cut };
  });
});

function scrollRows() {
  scrollTop.value = viewport.value?.scrollTop ?? 0;
}
const timecode = (ms: number) => formatTimelineTime(ms, { mode: timeline.timeDisplayMode, fps: timeline.fps });
let active: AbortController | undefined;

function reset() {
  active?.abort();
  active = undefined;
  progress.value = undefined;
  candidates.value = undefined;
  ignored.value.clear();
  failed.value = false;
}

watch([stepMs, mergeFades, useArea], reset);
watch(
  [
    () => props.videoUrl,
    () => props.referenceOffsetMs,
    () => timeline.activeGroupPath,
    () => timeline.activeGroupOffsetMs,
    () => timeline.duration,
    () => timeline.fps,
    () => timeline.workArea
  ],
  () => {
    reset();
    emit("close");
  }
);
watch(cuts, () => {
  if (scrollTop.value && viewport.value) viewport.value.scrollTop = 0;
  scrollTop.value = 0;
});
onBeforeUnmount(reset);

async function scan() {
  if (!props.videoUrl || active) return;
  reset();
  const task = new AbortController();
  active = task;
  progress.value = { phase: "coarse", percent: 0, count: 0 };
  try {
    const results = await detectVideoShots(props.videoUrl, {
      fps: timeline.fps,
      groupOffsetMs: timeline.activeGroupOffsetMs,
      groupDurationMs: timeline.activeGroupPath.length ? timeline.duration : undefined,
      referenceOffsetMs: props.referenceOffsetMs,
      area: area.value,
      mergeFades: mergeFades.value,
      stepMs: stepMs.value,
      signal: task.signal,
      onProgress: value => {
        if (active === task) progress.value = value;
      }
    });
    if (active === task) candidates.value = results;
  } catch {
    if (active === task) failed.value = true;
  } finally {
    if (active === task) {
      active = undefined;
      progress.value = undefined;
    }
  }
}

function apply() {
  timeline.writeCutMarkers(
    selected.value.map(c => c.timeMs),
    replace.value,
    area.value
  );
  emit("close");
}

function clear() {
  timeline.clearCutMarkers(area.value);
  emit("close");
}
</script>

<template>
  <Dialog
    :open="true"
    @update:open="
      open => {
        if (!open) emit('close');
      }
    "
  >
    <DialogContent
      data-ui="shot-dialog"
      :aria-describedby="undefined"
      :portal-target="portalTarget"
      overlay-class="bg-background/20"
      class="max-h-[94vh] gap-3 overflow-y-auto text-xs sm:max-w-[456px] lg:left-auto lg:right-4 lg:translate-x-0"
      @mousedown.stop
      @wheel.stop
    >
      <DialogTitle class="flex items-center gap-2 pr-6 text-sm"
        ><Scan class="size-4" />{{ t("timeline.shots.title") }}</DialogTitle
      >
      <p v-if="!videoUrl" class="text-muted-foreground">{{ t("timeline.shots.noVideo") }}</p>
      <div v-if="timeline.hasWorkArea" class="grid grid-cols-2 gap-1">
        <Button
          v-for="local in [true, false]"
          :key="String(local)"
          :aria-pressed="useArea === local"
          :disabled="!!progress"
          :variant="useArea === local ? 'secondary' : 'outline'"
          @click="useArea = local"
        >
          {{ t(local ? "timeline.shots.area" : "timeline.shots.full") }}
        </Button>
      </div>
      <template v-if="videoUrl">
        <div class="grid grid-cols-2 gap-1 font-mono tabular-nums">
          <Button
            v-for="step in [200, 100] as const"
            :key="step"
            :aria-pressed="stepMs === step"
            :disabled="!!progress"
            :variant="stepMs === step ? 'secondary' : 'outline'"
            @click="stepMs = step"
          >
            {{ t(step === 200 ? "timeline.shots.quick" : "timeline.shots.fine") }}
          </Button>
        </div>
        <label class="flex items-center justify-between gap-2">
          {{ t("timeline.shots.merge") }}
          <Switch v-model="mergeFades" :disabled="!!progress" />
        </label>
        <label class="flex items-center justify-between gap-2">
          {{ t("timeline.shots.minimum") }}
          <Input
            v-model="minimum"
            type="number"
            min="0"
            step="50"
            data-ui="shot-minimum"
            class="w-24 font-mono text-xs tabular-nums"
            @blur="minimum = Math.max(0, Number(minimum) || 0)"
          />
        </label>
        <div v-if="progress" class="space-y-2">
          <p class="font-mono tabular-nums" role="status">
            {{ t("timeline.shots.progress", { ...progress, phase: t(`timeline.shots.${progress.phase}`) }) }}
          </p>
          <div
            class="h-1 overflow-hidden rounded-sm bg-accent"
            role="progressbar"
            :aria-valuenow="progress.percent"
            :aria-label="t('timeline.shots.title')"
          >
            <div class="h-full bg-primary" :style="{ width: `${progress.percent}%` }" />
          </div>
          <Button variant="outline" class="w-full" data-ui="shot-cancel" @click="reset">{{
            t("timeline.shots.cancel")
          }}</Button>
        </div>
        <Button v-else data-ui="shot-start" :variant="candidates ? 'outline' : 'default'" @click="scan">
          {{ t("timeline.shots.start") }}
        </Button>
        <p v-if="failed" role="alert" class="text-destructive">{{ t("timeline.shots.error") }}</p>
      </template>
      <template v-if="candidates">
        <div class="flex items-center gap-3">
          <span>{{ t("timeline.shots.sensitivity") }}</span>
          <Slider
            class="min-w-0 flex-1"
            data-ui="shot-sensitivity"
            :aria-label="t('timeline.shots.sensitivity')"
            v-memo="[sensitivity, locale]"
            :model-value="[sensitivity]"
            :min="0"
            :max="100"
            :step="1"
            @update:model-value="value => (sensitivity = value?.[0] ?? 60)"
          />
          <span class="w-7 text-right font-mono tabular-nums">{{ sensitivity }}</span>
        </div>
        <div v-if="cuts.length" class="flex justify-between font-mono tabular-nums text-muted-foreground">
          <span>{{ t("timeline.shots.summary", { selected: selected.length, total: cuts.length }) }}</span>
          <span>{{ t("timeline.shots.confidence") }}</span>
        </div>
        <p v-else class="text-muted-foreground">{{ t("timeline.shots.empty") }}</p>
        <div
          v-show="cuts.length"
          ref="viewport"
          class="max-h-[min(32vh,256px)] overflow-y-auto rounded-sm border border-border [overflow-anchor:none]"
          @scroll="scrollRows"
        >
          <div
            :style="{
              height: `${cuts.length * rowHeight}px`,
              paddingTop: `${candidates.length > 6 ? firstRow * rowHeight : 0}px`
            }"
          >
            <div
              v-for="({ cut, visible }, index) in rows"
              :key="index"
              v-show="visible"
              v-memo="[cut, visible, ignored.has(cut.timeMs), locale, timeline.timeDisplayMode]"
              :data-ui="visible ? 'shot-row' : undefined"
              :data-time="visible ? cut.timeMs : undefined"
              :style="{ height: `${rowHeight}px` }"
              class="flex items-center gap-2 border-b border-divider px-2 last:border-0"
            >
              <Checkbox
                :model-value="!ignored.has(cut.timeMs)"
                :aria-label="t('timeline.shots.select', { time: timecode(cut.timeMs) })"
                @update:model-value="checked => (checked ? ignored.delete(cut.timeMs) : ignored.add(cut.timeMs))"
              />
              <template v-for="side in ['before', 'after'] as const" :key="side">
                <ArrowRight v-if="side === 'after'" class="size-3 shrink-0 text-muted-foreground" />
                <Button
                  variant="ghost"
                  class="h-auto min-w-0 max-w-24 shrink p-0"
                  :title="
                    t(`timeline.shots.${side}`, { time: timecode(side === 'before' ? cut.beforeMs : cut.timeMs) })
                  "
                  @click="emit('seek', side === 'before' ? cut.beforeMs : cut.timeMs)"
                >
                  <img
                    class="aspect-video w-full rounded-sm"
                    :src="cut[side]"
                    :alt="
                      t(`timeline.shots.${side}`, { time: timecode(side === 'before' ? cut.beforeMs : cut.timeMs) })
                    "
                  />
                </Button>
              </template>
              <span class="ml-auto font-mono tabular-nums">{{ timecode(cut.timeMs) }}</span>
              <span class="w-9 text-right font-mono tabular-nums text-muted-foreground"
                >{{ Math.round(cut.score * 100) }}%</span
              >
            </div>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-1">
          <Button
            v-for="overwrite in [false, true]"
            :key="String(overwrite)"
            :aria-pressed="replace === overwrite"
            :variant="replace === overwrite ? 'secondary' : 'outline'"
            @click="replace = overwrite"
          >
            {{ t(overwrite ? "timeline.shots.replace" : "timeline.shots.append") }}
          </Button>
        </div>
      </template>
      <div v-if="canClear || candidates" class="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" :disabled="!!progress || !canClear" data-ui="shot-clear" @click="clear">
          <Trash2 />{{ t("timeline.shots.clear") }}
        </Button>
        <Button v-if="candidates" :disabled="!selected.length" data-ui="shot-apply" @click="apply">
          {{ t("timeline.shots.apply") }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
