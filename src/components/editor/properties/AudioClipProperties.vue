<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { AlignStartVertical, Music2, RotateCcw, Volume2 } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { roundTimelineMs } from "@/core/timeline";
import { useTimelineStore } from "@/stores/timeline";
import { VOLUME_DB_MIN, VOLUME_DB_MAX, VOLUME_STEP } from "@/utils/audio/constants";
import { formatNumberForDisplay } from "@/utils/audio/audio-math";
import type { TimelineResourceClip } from "@/types/timeline";
import type { AudioResource } from "@/types/resource";

const props = defineProps<{
  clip: TimelineResourceClip;
  resource: AudioResource | null | undefined;
  volumeDb: number;
  muted: boolean;
  trackAudible: boolean;
  locked: boolean;
  fps: number;
  minDurationMs: number;
}>();

const emit = defineEmits<{
  (e: "update-volume", db: number): void;
  (e: "toggle-mute"): void;
}>();

const { t } = useI18n();
const timeline = useTimelineStore();
const total = computed(() => roundTimelineMs(props.resource?.duration ?? 0));
const available = computed(() => roundTimelineMs(total.value - (props.clip.sourceInMs ?? 0)));
const maxSlip = computed(() => roundTimelineMs(total.value - props.clip.duration));
const draft = ref<number | null>(null);
const source = computed(() => draft.value ?? props.clip.sourceInMs ?? 0);
const timing = computed(() => [
  { key: "startTime", label: t("audio.start"), min: 0, max: undefined, value: props.clip.startTime },
  { key: "duration", label: t("audio.length"), min: Math.min(available.value, props.minDurationMs),
    max: available.value, value: props.clip.duration },
  { key: "sourceInMs", label: t("audio.offset"), min: 0, max: maxSlip.value, value: source.value }
] as const);

let frame: number | null = null;
function clearSlip() {
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
  draft.value = null;
  if (timeline.slipPreview?.clipId === props.clip.id) timeline.slipPreview = null;
}

function previewSlip(value: number | undefined) {
  if (props.locked || value === undefined || !Number.isFinite(value)) return;
  draft.value = Math.min(maxSlip.value, roundTimelineMs(value));
  if (frame !== null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    if (!props.locked && draft.value !== null) {
      timeline.slipPreview = { clipId: props.clip.id, sourceInMs: draft.value };
    }
  });
}

function commitSlip(value: number) {
  clearSlip();
  if (!props.locked) timeline.slipAudioClipSource(props.clip.id, value);
}

function editTiming(key: "startTime" | "duration" | "sourceInMs", event: Event) {
  const input = event.target as HTMLInputElement;
  if (event.type === "keydown") {
    clearSlip();
    input.value = String(props.clip[key] ?? 0);
    input.blur();
    return;
  }
  if (event.type === "input") {
    if (key === "sourceInMs") previewSlip(input.valueAsNumber);
    return;
  }
  if (key === "sourceInMs") commitSlip(input.valueAsNumber);
  else if (!props.locked) timeline.updateAudioClipTiming(props.clip.id, { [key]: input.valueAsNumber });
  input.value = String(props.clip[key] ?? 0);
}

watch(() => [props.locked, props.clip, props.clip.sourceInMs, props.clip.duration], clearSlip);
useEventListener("blur", clearSlip);
onBeforeUnmount(clearSlip);
</script>

<template>
  <div class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden scrollbar-hidden p-3 space-y-4 pb-4" data-ui="audio-controls">
    <Label class="text-xs font-semibold text-primary flex items-center gap-2">
      <span class="w-1 h-3 bg-primary rounded-full"></span>
      {{ t("properties.audio.title") }}
    </Label>
    <div class="rounded-sm border border-border bg-accent/40 px-3 py-2 space-y-1 text-xs">
      <div class="flex items-center gap-2">
        <Music2 class="size-3.5 shrink-0" />
        <span class="truncate font-medium">{{ props.clip.name || t("properties.audio.clipFallbackName") }}</span>
      </div>
      <div v-if="props.resource" class="text-muted-foreground truncate">
        {{ props.resource.file?.name ?? props.resource.name }}
      </div>
      <div class="text-muted-foreground font-mono tabular-nums">
        {{ t("properties.audio.duration", { value: (props.clip.duration / 1000).toFixed(2) }) }}
      </div>
    </div>
    <div class="space-y-2" data-ui="audio-timing">
      <div class="flex items-center justify-between gap-2">
        <span class="truncate text-xs font-semibold text-muted-foreground">{{ t("audio.timing") }}</span>
        <span class="shrink-0 text-xs font-mono tabular-nums text-muted-foreground">{{ props.fps }} fps</span>
      </div>
      <Label v-for="field in timing" :key="field.key" class="grid grid-cols-2 gap-2 items-center text-xs">
        <span class="truncate" :title="field.label">{{ field.label }}</span>
        <Input
          type="number"
          step="0.1"
          :min="field.min"
          :max="field.max"
          :disabled="props.locked || !total"
          :model-value="field.value"
          :data-ui="`audio-${field.key}`"
          class="min-w-0 h-7 text-xs font-mono tabular-nums"
          @input="editTiming(field.key, $event)"
          @change="editTiming(field.key, $event)"
          @keydown.esc.prevent.stop="editTiming(field.key, $event)"
          @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        />
      </Label>
      <Slider
        class="mx-1.5 h-5 w-auto"
        thumb-alignment="overflow"
        :thumb-label="t('audio.offset')"
        :min="0"
        :max="maxSlip || 1"
        :step="0.1"
        :model-value="[source]"
        :disabled="props.locked || !maxSlip"
        @update:model-value="v => previewSlip(v?.[0])"
        @value-commit="v => commitSlip(v[0] ?? source)"
        @pointercancel="clearSlip"
        @lostpointercapture="clearSlip"
      />
      <div class="grid grid-cols-2 gap-1">
        <Button variant="outline" size="sm" class="min-w-0 px-1" data-ui="audio-align" :title="t('properties.timing.alignPlayhead')"
          :aria-label="t('properties.timing.alignPlayhead')"
          :disabled="props.locked || !total" @click="timeline.updateAudioClipTiming(props.clip.id, { startTime: timeline.currentTime })">
          <AlignStartVertical class="shrink-0" /><span class="truncate">{{ t("audio.align") }}</span>
        </Button>
        <Button variant="outline" size="sm" class="min-w-0 px-1" data-ui="audio-reset" :title="t('audio.reset')"
          :disabled="props.locked || !total" @click="timeline.resetAudioClipTrim(props.clip.id)">
          <RotateCcw class="shrink-0" /><span class="truncate">{{ t("audio.reset") }}</span>
        </Button>
      </div>
    </div>

    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <Label class="text-xs font-semibold text-muted-foreground flex items-center gap-2">
          <Volume2 class="size-3" />
          {{ t("properties.audio.volume") }}
        </Label>
        <span class="text-xs font-mono tabular-nums text-muted-foreground">{{ formatNumberForDisplay(props.volumeDb, 1) }} dB</span>
      </div>
      <div class="flex items-center gap-3 font-mono tabular-nums text-xs text-muted-foreground">
        <span>{{ VOLUME_DB_MIN }}</span>
        <Slider
          :model-value="[props.volumeDb]"
          :disabled="props.locked"
          :thumb-label="t('properties.audio.volume')"
          :min="VOLUME_DB_MIN"
          :max="VOLUME_DB_MAX"
          :step="VOLUME_STEP"
          @update:model-value="v => emit('update-volume', v?.[0] ?? props.volumeDb)"
          class="flex-1 h-7"
        />
        <span>{{ VOLUME_DB_MAX }}</span>
      </div>
    </div>

    <div class="rounded-sm border border-border bg-accent/40 px-3 py-2.5 space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-xs text-muted-foreground">{{ t("properties.audio.muteClip") }}</span>
        <Switch
          :model-value="props.muted"
          :disabled="props.locked"
          :aria-label="t('properties.audio.muteClip')"
          @update:model-value="emit('toggle-mute')"
        />
      </div>
      <p v-if="!props.trackAudible" class="text-[11px] text-caution" data-ui="audio-track-silenced">
        {{ t("properties.audio.silencedByTrack") }}
      </p>
    </div>
  </div>
</template>
