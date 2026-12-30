<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Orbit } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { buildCameraMovePresetKeyframes, CAMERA_MOVES, type CameraMoveOptions } from "@/core/camera";
import { sampleSceneLayers } from "@/core/cameraScene";
import { EASING_PRESETS, type EasingPreset } from "@/core/easing";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import type { TimelineCameraClip } from "@/types/timeline";

const props = defineProps<{ clip: TimelineCameraClip; disabled?: boolean }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const danmus = useDanmuStore();
const open = ref(false);
const locked = computed(() => props.disabled || timeline.effectScopeLocked || timeline.isPlaying);
const move = ref<CameraMoveOptions["move"]>("orbit");
const range = ref("whole");
const duration = ref<number | string>(1000);
const distance = ref<number | string>(20);
const angle = ref<number | string>(90);
const pitch = ref<number | string>("");
const step = ref("0");
const fixedTarget = ref(true);
const targetId = ref("poi");
const easing = ref<EasingPreset>("linear");
const start = computed(() => range.value === "whole" ? 0 : timeline.currentTime - props.clip.startTime);
const reference = computed(() => timeline.canvasReferenceSize ?? timeline.projectCanvas);
const targets = computed(() => {
  if (!open.value || move.value !== "orbit" || timeline.activeScopeDisabled) return [];
  return sampleSceneLayers(timeline.tracks, danmus.danmus, props.clip.startTime + start.value, reference.value)
    .filter(layer => layer.root.threeD && layer.root.id === layer.clip.id)
    .map(({ clip, base, point }) => ({ id: clip.id, point, name: clip.name || base.name ||
      (base.type === "text" ? base.content : base.type === "button" ? base.text : clip.id) }));
});
watch([locked, () => props.clip.id], () => { open.value = false; });
watch(move, value => {
  distance.value = value === "drift" ? 1 : 20;
  easing.value = value === "drift" ? "ease-in-out" : "linear";
});
watch(targets, items => {
  if (!items.some(item => item.id === targetId.value)) targetId.value = "poi";
});
const options = computed<CameraMoveOptions>(() => ({
  move: move.value, startMs: start.value,
  durationMs: range.value === "whole" ? props.clip.duration : Number(duration.value),
  aspect: reference.value.height / reference.value.width,
  angle: Number(angle.value), pitch: pitch.value === "" ? undefined : Number(pitch.value),
  stepDegrees: Number(step.value), target: targets.value.find(item => item.id === targetId.value)?.point,
  distance: Number(distance.value), fixedTarget: fixedTarget.value, easing: easing.value
}));
const plan = computed(() => open.value && !locked.value
  ? buildCameraMovePresetKeyframes({ ...options.value, clip: props.clip }) : null);
const apply = () => {
  if (plan.value && timeline.applyCameraMove(props.clip.id, options.value)) open.value = false;
};
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button size="icon-xs" variant="outline" :disabled="locked" :title="t('camera.moves.title')"
        :aria-label="t('camera.moves.title')" data-ui="camera-move"><Orbit /></Button>
    </PopoverTrigger>
    <PopoverContent align="end" class="max-h-[var(--reka-popover-content-available-height)] w-72 space-y-2 overflow-y-auto p-3 text-xs"
      data-ui="camera-move-popover">
      <div class="font-medium">{{ t('camera.moves.title') }}</div>
      <Select v-model="move">
        <SelectTrigger id="move-type" size="sm" :aria-label="t('camera.moves.title')"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="value in CAMERA_MOVES" :key="value" :value="value">{{ t(`camera.moves.${value}`) }}</SelectItem>
        </SelectContent>
      </Select>
      <Select v-model="range">
        <SelectTrigger id="move-range" size="sm" :aria-label="t('camera.moves.range')"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="whole">{{ t('camera.moves.whole') }}</SelectItem>
          <SelectItem value="fromPlayhead">{{ t('camera.moves.fromPlayhead') }}</SelectItem>
        </SelectContent>
      </Select>
      <label v-if="range === 'fromPlayhead'" class="grid grid-cols-2 items-center gap-2">
        {{ t('camera.moves.duration') }}
        <Input v-model="duration" type="number" min="0.1" step="0.1" :max="clip.duration - start" class="h-7 font-mono text-xs tabular-nums" />
      </label>
      <template v-if="move === 'orbit'">
        <div class="grid grid-cols-2 gap-2">
          <label class="space-y-1">{{ t('camera.moves.angle') }}
            <Input id="move-angle" v-model="angle" type="number" min="-360" max="360" step="15" class="h-7 font-mono text-xs tabular-nums" />
          </label>
          <label class="space-y-1">{{ t('camera.moves.pitch') }}
            <Input v-model="pitch" type="number" min="-89" max="89" :placeholder="t('camera.moves.current')" class="h-7 font-mono text-xs tabular-nums" />
          </label>
        </div>
        <div class="grid grid-cols-2 items-center gap-2">
          <label for="move-step">{{ t('camera.moves.step') }}</label>
          <Select v-model="step">
            <SelectTrigger id="move-step" size="sm" class="font-mono tabular-nums"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="0">{{ t('camera.moves.auto') }}</SelectItem>
              <SelectItem v-for="n in [1, 5, 10, 15, 20, 30]" :key="n" :value="String(n)">{{ n }}°</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Select v-model="targetId">
          <SelectTrigger id="move-target" size="sm" :aria-label="t('camera.moves.focus')"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="poi">{{ t('camera.moves.currentTarget') }}</SelectItem>
            <SelectItem v-for="item in targets" :key="item.id" :value="item.id" class="max-w-72 truncate">
              {{ t('camera.moves.focusLayer', { name: item.name }) }}
            </SelectItem>
          </SelectContent>
        </Select>
        <p v-if="clip.cameraModel !== 'two-node'" class="text-muted-foreground">{{ t('camera.moves.model') }}</p>
        <p v-if="plan && plan.chordError >= 0.01" class="font-mono text-caution tabular-nums">
          {{ t('camera.moves.error', { n: plan.chordError.toFixed(3) }) }}
        </p>
      </template>
      <template v-else>
        <label class="grid grid-cols-2 items-center gap-2">
          {{ t('camera.moves.distance') }}
          <Input v-model="distance" type="number" step="0.1" class="h-7 font-mono text-xs tabular-nums" />
        </label>
        <label v-if="(move === 'truck' || move === 'pedestal') && clip.cameraModel === 'two-node'" class="flex items-center justify-between">
          {{ t('camera.moves.fixedTarget') }}<Switch v-model="fixedTarget" />
        </label>
      </template>
      <div class="grid grid-cols-2 items-center gap-2">
        <label for="move-easing">{{ t('camera.moves.easing') }}</label>
        <Select v-model="easing">
          <SelectTrigger id="move-easing" size="sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="curve in EASING_PRESETS" :key="curve" :value="curve">{{ curve }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p v-if="plan?.replacedCount" class="text-caution">{{ t('camera.moves.replace', { n: plan.replacedCount }) }}</p>
      <p v-if="!plan" role="alert" class="text-destructive">{{ t('camera.moves.invalid') }}</p>
      <Button class="w-full text-xs tabular-nums" size="sm" :disabled="!plan" data-ui="apply-camera-move" @click="apply">
        {{ t('camera.moves.apply', { n: plan?.generatedCount ?? 0 }) }}
      </Button>
    </PopoverContent>
  </Popover>
</template>
