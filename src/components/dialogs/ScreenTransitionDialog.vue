<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Minus, Plus } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { compileTimelineToBas, computeBasCodeStats } from "@/core/compiler";
import {
  buildTransitionTracks, planScreenTransition, resolveSuggestedTransitionZIndex,
  transitionCounts, transitionDefaults, transitionPalette, TRANSITION_FAMILIES, TRANSITION_PALETTES
} from "@/core/screenTransitions";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import ScreenTransitionPreview from "./ScreenTransitionPreview.vue";

const props = defineProps<{ trackId: string | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const config = ref(transitionDefaults("ribbon-wipe"));
config.value.zIndex = resolveSuggestedTransitionZIndex(timeline.tracks, useDanmuStore().danmus);
const separate = ref(false);
const failed = ref(false);
const family = computed({
  get: () => config.value.family,
  set: value => {
    const { anchor, zIndex } = config.value;
    config.value = { ...transitionDefaults(value), anchor, zIndex };
  }
});
const doors = computed(() => family.value === "split-doors");
const blinds = computed(() => family.value === "venetian-blinds");
const colorLimit = computed(() => {
  const [min, max] = transitionCounts[family.value];
  const count = config.value.count;
  return blinds.value ? 2 : Number.isInteger(count) && count >= min && count <= max ? count : max;
});
const visibleColors = computed(() => config.value.colors.slice(0, colorLimit.value));
const numericFields = computed(() => {
  const [minimum, maximum] = transitionCounts[family.value];
  const fields: Array<{
    key: "count" | "angle" | "travelMs" | "staggerMs" | "holdMs" | "seed" | "zIndex";
    min: number; max: number;
  }> = [];
  if (!doors.value) fields.push({ key: "count", min: minimum, max: maximum });
  if (doors.value || family.value === "ribbon-wipe") {
    const angle = doors.value ? 25 : 35;
    fields.push({ key: "angle", min: -angle, max: angle });
  }
  if (family.value === "glitch-bars") fields.push({ key: "seed", min: 0, max: 4294967295 });
  fields.push({ key: "travelMs", min: 1, max: 60000 }, { key: "holdMs", min: 0, max: 60000 });
  if (!doors.value) fields.push({ key: "staggerMs", min: 0, max: 10000 });
  fields.push({ key: "zIndex", min: -2147483648, max: 2147483632 });
  return fields;
});
const settings = computed(() => [
  { key: "direction", items: family.value === "glitch-bars" ? ["right", "left"] : ["right", "left", "down", "up"] },
  { key: "easing", items: ["fast", "linear", "steps"] },
  { key: "anchor", items: ["center-cut", "from-playhead"] },
  ...(family.value === "stagger-sweep" ? [{ key: "order" as const, items: ["forward", "backward", "outward", "inward"] }] : [])
] as const);

const preview = computed(() => {
  if (numericFields.value.some(({ key, min, max }) => {
    const value = config.value[key];
    return !Number.isInteger(value) || value < min || value > max;
  })) return null;
  try {
    const plan = planScreenTransition(config.value, timeline.currentTime, timeline.projectCanvas);
    const draft = buildTransitionTracks(plan, t(`transitions.${family.value}`));
    // 导出以工程时间为准，预演以转场本地时间为准。
    const offset = timeline.activeGroupOffsetMs + plan.startTime;
    const tracks = draft.tracks.map(track => ({
      ...track, clips: track.clips.map(clip => ({ ...clip, startTime: clip.startTime + offset }))
    }));
    const stats = computeBasCodeStats(compileTimelineToBas(tracks, draft.resources, { reference: timeline.projectCanvas }));
    return { draft, plan, stats };
  } catch {
    return null;
  }
});
watch(preview, () => { failed.value = false; });
function insert() {
  if (!preview.value) return;
  try {
    if (timeline.insertScreenTransition(config.value, {
      name: t(`transitions.${family.value}`), trackId: props.trackId, separate: separate.value
    })) return emit("close");
  } catch {
    // Keep the draft open when validation fails.
  }
  failed.value = true;
}
</script>

<template>
  <Dialog open @update:open="!$event && emit('close')">
    <DialogContent class="max-h-[92vh] gap-3 overflow-y-auto text-xs sm:max-w-[620px]" data-ui="transition-dialog">
      <DialogHeader>
        <DialogTitle>{{ t("transitions.title") }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t("transitions.preview") }}</DialogDescription>
      </DialogHeader>
      <ScreenTransitionPreview v-if="preview" :draft="preview.draft" :duration="preview.plan.duration"
        :reference="timeline.projectCanvas" />
      <div v-else class="h-[calc(min(24vh,200px)+36px)] rounded-sm bg-workspace" />
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div class="min-w-0 space-y-1">
          <span class="text-muted-foreground">{{ t("transitions.family") }}</span>
          <Select v-model="family">
            <SelectTrigger size="sm" :aria-label="t('transitions.family')">
              <SelectValue>{{ t(`transitions.${family}`) }}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="key in TRANSITION_FAMILIES" :key="key" :value="key">{{ t(`transitions.${key}`) }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-for="field in settings" :key="field.key" class="min-w-0 space-y-1">
          <span class="text-muted-foreground">{{ t(`transitions.${field.key}`) }}</span>
          <Select v-model="config[field.key]">
            <SelectTrigger size="sm" :aria-label="t(`transitions.${field.key}`)">
              <SelectValue>{{ t(`transitions.${config[field.key]}`) }}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="key in field.items" :key="key" :value="key">{{ t(`transitions.${key}`) }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label v-for="field in numericFields" :key="field.key" class="min-w-0 space-y-1 text-muted-foreground">
          <span>{{ t(`transitions.${field.key}`) }}</span>
          <Input v-model="config[field.key]" type="number" :min="field.min" :max="field.max" step="1"
            class="h-7 font-mono text-xs text-foreground tabular-nums" />
        </label>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex gap-1">
          <Button v-for="(colors, key) in TRANSITION_PALETTES" :key="key" variant="outline" size="icon"
            :title="t(`transitions.${key}`)" :aria-label="t(`transitions.${key}`)" class="gap-0 overflow-hidden p-1"
            @click="config.colors = transitionPalette(key, colorLimit)">
            <span v-for="color in colors" :key="color" :style="{ backgroundColor: color }" class="h-full flex-1" />
          </Button>
        </div>
        <div class="flex flex-wrap items-center gap-1">
          <ColorPicker v-for="(_, i) in visibleColors" :key="i" v-model="config.colors[i]!"
            :aria-label="t('transitions.color', { n: i + 1 })" />
          <Button variant="ghost" size="icon" :aria-label="t('transitions.remove')" :title="t('transitions.remove')"
            :disabled="visibleColors.length <= 1" @click="config.colors = visibleColors.slice(0, -1)"><Minus /></Button>
          <Button variant="ghost" size="icon" :aria-label="t('transitions.add')" :title="t('transitions.add')"
            :disabled="config.colors.length >= colorLimit" @click="config.colors.push(TRANSITION_PALETTES.neon[0]!)"><Plus /></Button>
        </div>
      </div>
      <div class="flex flex-wrap gap-x-5 gap-y-2">
        <label v-if="blinds" class="flex items-center gap-2">
          <Switch v-model="config.alternating" />{{ t("transitions.alternating") }}
        </label>
        <label class="flex items-center gap-2"><Switch v-model="config.returnToStart" />{{ t("transitions.return") }}</label>
        <label class="flex items-center gap-2">
          <Switch v-model="separate" :aria-label="t('transitions.separate')" />{{ t("transitions.separate") }}
        </label>
      </div>
      <p v-if="failed || !preview" role="alert" class="text-destructive">{{ t("transitions.invalid") }}</p>
      <p v-else-if="preview.plan.warning" role="status" class="font-mono text-caution tabular-nums">
        {{ t("transitions.clamped", { time: preview.plan.warning.cutMs }) }}
      </p>
      <DialogFooter class="items-center border-t border-divider pt-3">
        <span v-if="preview" data-ui="transition-stats" class="mr-auto font-mono text-muted-foreground tabular-nums">
          {{ t("dialogs.basExport.stats", { objects: preview.stats.objectCount, lines: preview.stats.lineCount, chars: preview.stats.charCount }) }}
        </span>
        <Button variant="outline" @click="emit('close')">{{ t("common.cancel") }}</Button>
        <Button data-ui="transition-confirm" :disabled="!preview" @click="insert">{{ t("transitions.insert") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
