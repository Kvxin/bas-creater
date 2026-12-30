<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MarkerBeatKeyframeOptions, MarkerBeatPattern, MarkerBeatProperty } from "@/core/markerChoreography";
import { Sparkles } from "lucide-vue-next";
import { isBeatMarker, isManualMarker } from "@/core/timeline";
import type { TimelineMarker } from "@/types/timeline";

const props = defineProps<{
  disabled?: boolean;
  markers: readonly TimelineMarker[];
  clipStartMs: number;
  clipDurationMs: number;
  supportedProperties: readonly MarkerBeatProperty[];
  markerFilter?: "all" | "beat" | "manual";
}>();

const emit = defineEmits<{
  (event: "apply", options: MarkerBeatKeyframeOptions): void;
}>();

const { t } = useI18n();
const isOpen = ref(false);
const property = ref<MarkerBeatProperty>(props.supportedProperties[0] ?? "scale");
const pattern = ref<MarkerBeatPattern>("pulse");
const markerFilter = ref<"all" | "beat" | "manual">(props.markerFilter ?? "beat");
const phaseOffset = ref<number | string>(0);
const delta = ref<number | string>(0.2);
const attackMs = ref<number | string>(80);
const releaseMs = ref<number | string>(120);
const easing = ref("ease-out");
const returnToBase = ref(true);
const stride = ref<number | string>(1);

const markerCount = computed(() => props.markers.filter(marker => {
  if (marker.timeMs < props.clipStartMs - 0.1 || marker.timeMs > props.clipStartMs + props.clipDurationMs + 0.1) {
    return false;
  }
  if (markerFilter.value === "all") return true;
  return markerFilter.value === "beat" ? isBeatMarker(marker) : isManualMarker(marker);
}).length);

const propertyOptions = computed(() => props.supportedProperties.map(value => ({
  value,
  label: t(`properties.animation.markerBeatProperties.${value}`)
})));
const easingOptions = computed(() => [
  { value: "linear", label: t("properties.animation.markerBeatEasingValues.linear") },
  { value: "ease-out", label: t("properties.animation.markerBeatEasingValues.easeOut") },
  { value: "ease-in-out", label: t("properties.animation.markerBeatEasingValues.easeInOut") },
  { value: "step", label: t("properties.animation.markerBeatEasingValues.step") }
]);

const parseNumber = (value: number | string, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const apply = () => {
  if (props.disabled || markerCount.value === 0) return;
  emit("apply", {
    property: property.value,
    delta: parseNumber(delta.value, 0),
    pattern: pattern.value,
    markerFilter: markerFilter.value,
    stride: Math.max(1, Math.floor(parseNumber(stride.value, 1))),
    phaseOffset: Math.max(0, Math.floor(parseNumber(phaseOffset.value, 0))),
    attackMs: Math.max(0, parseNumber(attackMs.value, 80)),
    releaseMs: Math.max(0, parseNumber(releaseMs.value, 120)),
    easing: easing.value,
    returnToBase: returnToBase.value,
  });
  isOpen.value = false;
};
</script>

<template>
  <Popover v-model:open="isOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        :disabled="props.disabled || markerCount === 0"
        class="size-6 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary inline-flex items-center justify-center disabled:opacity-40 disabled:pointer-events-none"
        data-ui="marker-beat-popover-trigger"
        :title="t('properties.animation.markerBeatPulse')"
        :aria-label="t('properties.animation.markerBeatPulse')"
        :aria-expanded="isOpen"
      >
        <Sparkles class="size-3.5" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" class="w-72 space-y-2.5" data-ui="marker-beat-popover">
      <div class="flex items-center justify-between">
        <Label class="text-xs font-medium">{{ t("properties.animation.markerBeat") }}</Label>
        <span class="font-mono text-[10px] tabular-nums text-muted-foreground">
          {{ t("properties.animation.markerBeatHitCount", { count: markerCount }) }}
        </span>
      </div>

      <div class="space-y-1">
        <Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatProperty") }}</Label>
        <Select v-model="property">
          <SelectTrigger size="sm" class="h-7 text-xs" data-ui="marker-beat-property-select"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="option in propertyOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Tabs v-model="pattern">
        <TabsList class="grid h-7 grid-cols-3">
          <TabsTrigger value="pulse" class="text-[11px]">{{ t("properties.animation.markerBeatPatterns.pulse") }}</TabsTrigger>
          <TabsTrigger value="alternate" class="text-[11px]">{{ t("properties.animation.markerBeatPatterns.alternate") }}</TabsTrigger>
          <TabsTrigger value="step" class="text-[11px]">{{ t("properties.animation.markerBeatPatterns.step") }}</TabsTrigger>
        </TabsList>
      </Tabs>

      <div class="grid grid-cols-2 gap-1.5">
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatDelta") }}</Label><Input v-model="delta" type="number" step="0.05" class="h-7 font-mono text-xs" data-ui="marker-beat-delta" /></div>
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatEasing") }}</Label><Select v-model="easing"><SelectTrigger size="sm" class="h-7 text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem v-for="option in easingOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem></SelectContent></Select></div>
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatAttack") }}</Label><Input v-model="attackMs" type="number" min="0" class="h-7 font-mono text-xs" /></div>
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatRelease") }}</Label><Input v-model="releaseMs" type="number" min="0" class="h-7 font-mono text-xs" /></div>
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatStride") }}</Label><Input v-model="stride" type="number" min="1" step="1" class="h-7 font-mono text-xs" /></div>
        <div class="space-y-1"><Label class="text-[11px] text-muted-foreground">{{ t("properties.animation.markerBeatPhase") }}</Label><Input v-model="phaseOffset" type="number" min="0" step="1" class="h-7 font-mono text-xs" /></div>
      </div>

      <div class="grid grid-cols-3 gap-0.5 rounded-sm border border-border bg-surface p-0.5">
        <button v-for="filter in ['all', 'beat', 'manual'] as const" :key="filter" type="button" class="h-6 rounded-[3px] text-[11px]" :class="markerFilter === filter ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent'" :aria-pressed="markerFilter === filter" @click="markerFilter = filter">{{ t(`properties.timing.marker${filter === 'all' ? 'All' : filter === 'beat' ? 'Beat' : 'Manual'}`) }}</button>
      </div>

      <label class="flex items-center gap-2 text-[11px] text-muted-foreground"><Switch v-model:checked="returnToBase" class="scale-75 origin-left" /><span>{{ t("properties.animation.markerBeatReturn") }}</span></label>
      <Button type="button" size="sm" class="h-7 w-full text-xs" data-ui="marker-beat-apply" @click="apply">{{ t("properties.animation.markerBeatApply") }}</Button>
    </PopoverContent>
  </Popover>
</template>
