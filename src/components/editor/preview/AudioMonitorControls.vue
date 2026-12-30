<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, Drum, Volume2, VolumeX } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  METRONOME_SIGNATURES,
  METRONOME_SOURCES,
  monitorDecibels,
  type AudioMonitorPreferences,
  type computePeakMeterState
} from "@/core/metronomeSchedule";

const props = defineProps<{
  preferences: AudioMonitorPreferences;
  meter: ReturnType<typeof computePeakMeterState>;
  hasMarkers: boolean;
}>();
const emit = defineEmits<{ update: [patch: Partial<AudioMonitorPreferences>] }>();
const { t } = useI18n();
const open = ref(false);
const muteLabel = computed(() => props.preferences.masterMuted ? t("preview.monitor.unmute") : t("preview.monitor.mute"));
const sources = computed(() => ({
  beat: t("preview.monitor.beat"), all: t("preview.monitor.all"), manual: t("preview.monitor.manual")
}));
const volumes = ["masterVolume", "metronomeVolume"] as const;
const volumeLabels = computed(() => ({
  masterVolume: t("preview.monitor.volume"), metronomeVolume: t("preview.monitor.clickVolume")
}));
function toggleClick() {
  const enabled = !props.preferences.metronomeEnabled;
  emit("update", { metronomeEnabled: enabled });
  if (enabled && !props.hasMarkers) open.value = true;
}
function changeVolume(key: (typeof volumes)[number], values?: number[]) {
  if (values?.[0] !== undefined) emit("update", { [key]: values[0] / 100 });
}
function changeSignature(value: unknown) {
  const metronomeTimeSignature = METRONOME_SIGNATURES.find(s => s === value);
  if (metronomeTimeSignature) emit("update", { metronomeTimeSignature });
}
function changeSource(value: unknown) {
  const metronomeSource = METRONOME_SOURCES.find(s => s === value);
  if (metronomeSource) emit("update", { metronomeSource });
}
</script>

<template>
  <div class="ml-1 flex items-center border-l border-divider pl-1 text-muted-foreground" data-ui="audio-monitor">
    <Button
      :variant="preferences.metronomeEnabled ? 'secondary' : 'ghost'"
      size="icon"
      :aria-pressed="preferences.metronomeEnabled"
      :title="t('preview.monitor.metronome')"
      :aria-label="t('preview.monitor.metronome')"
      data-ui="metronome-toggle"
      @click="toggleClick"
    >
      <Drum />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      :class="{ 'text-caution': preferences.masterMuted }"
      :aria-pressed="preferences.masterMuted"
      :title="muteLabel"
      :aria-label="muteLabel"
      data-ui="monitor-mute"
      @click="emit('update', { masterMuted: !preferences.masterMuted })"
    >
      <VolumeX v-if="preferences.masterMuted" />
      <Volume2 v-else />
    </Button>
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <Button
          variant="ghost"
          size="icon-xs"
          class="gap-0.5"
          :title="t('preview.monitor.settings')"
          :aria-label="t('preview.monitor.settings')"
          data-ui="monitor-settings"
        >
          <span class="flex h-4 w-[3px] items-end overflow-hidden rounded-full bg-border" aria-hidden="true">
            <span
              data-ui="monitor-peak"
              class="h-full w-full origin-bottom"
              :class="meter.clipping ? 'bg-destructive' : 'bg-constructive'"
              :style="{ transform: `scaleY(${meter.percent / 100})` }"
            />
          </span>
          <ChevronDown class="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        class="grid max-h-[var(--reka-popover-content-available-height)] gap-3 overflow-auto text-xs"
        :aria-label="t('preview.monitor.settings')"
        data-ui="monitor-popover"
      >
        <div v-for="key in volumes" :key="key" class="grid gap-2">
          <div v-if="key === 'metronomeVolume'" class="flex items-center justify-between border-t border-divider pt-3">
            <label for="monitor-click">{{ t('preview.monitor.metronome') }}</label>
            <Switch id="monitor-click" :model-value="preferences.metronomeEnabled" @update:model-value="toggleClick" />
          </div>
          <label class="grid gap-1">
            <span class="flex items-center justify-between gap-2">
              {{ volumeLabels[key] }}
              <span class="font-mono text-muted-foreground tabular-nums">
                {{ preferences[key] === 0 ? '−∞' : monitorDecibels(preferences[key]).toFixed(1) }} dB
              </span>
            </span>
            <Slider
              class="h-4"
              :thumb-label="volumeLabels[key]"
              :model-value="[Math.round(preferences[key] * 100)]"
              :min="0" :max="100" :step="1"
              @update:model-value="changeVolume(key, $event)"
            />
          </label>
        </div>
        <div class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
          <label for="monitor-signature">{{ t('preview.monitor.signature') }}</label>
          <Select :model-value="preferences.metronomeTimeSignature" @update:model-value="changeSignature">
            <SelectTrigger id="monitor-signature" size="sm" class="font-mono tabular-nums"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="s in METRONOME_SIGNATURES" :key="s" :value="s" class="font-mono tabular-nums">
                {{ s === 'none' ? t('preview.monitor.noAccent') : s }}
              </SelectItem>
            </SelectContent>
          </Select>
          <label for="monitor-source">{{ t('preview.monitor.source') }}</label>
          <Select :model-value="preferences.metronomeSource" @update:model-value="changeSource">
            <SelectTrigger id="monitor-source" size="sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="s in METRONOME_SOURCES" :key="s" :value="s">{{ sources[s] }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p v-if="preferences.metronomeEnabled && !hasMarkers" class="text-caution" role="status">
          {{ t('preview.monitor.noMarkers') }}
        </p>
      </PopoverContent>
    </Popover>
  </div>
</template>
