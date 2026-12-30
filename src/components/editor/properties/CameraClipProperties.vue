<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeftRight, Camera, Plus, RotateCcw, Sparkles, Trash2 } from "lucide-vue-next";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  CAMERA_BASE_KEYFRAME_ID,
  CAMERA_TRANSFORM_KEYS,
  createCameraKeyframeId,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_TRANSFORM,
  getCameraBaseKeyframeTimeMs,
  getEffectiveCameraTransformAtTime,
  MAX_CAMERA_FOV,
  MIN_CAMERA_FOV,
  normalizeCameraKeyframes,
  resolveCameraKeyframeProperties,
  resolveCameraTransformDefaults,
  type CameraTransformKey
} from "@/core/camera";
import {
  formatChannelKeyframeSummary,
  getSupportedPropertyChannelsForClip,
  isPropertyKeyframeChannel,
  keyframeHasChannel,
  resolveBatchEasingTargets,
  snapshotChannelPropertiesAtTime,
  summarizeBatchKeyframeEasing,
  type KeyframeRepeatMode
} from "@/core/keyframeChannels";
import { formatEasingBadge, getClipChannelLabel } from "@/utils/keyframeChannelUi";
import KeyframeChannelFilterBar from "./KeyframeChannelFilterBar.vue";
import KeyframeEasingControls from "./KeyframeEasingControls.vue";
import KeyframeRepeatPopover from "./KeyframeRepeatPopover.vue";
import CameraMovePopover from "./CameraMovePopover.vue";
import { clampKeyframeTime } from "@/core/keyframes";
import { formatTimelineTime, getFrameDurationMs, roundTimelineMs } from "@/core/timeline";
import { useTimelineStore } from "@/stores/timeline";
import type {
  CameraModel,
  CameraScopeMode,
  CameraTransformProperties,
  KeyframeInterpolation,
  KeyframeSelectionKey,
  PropertyKeyframeChannelId,
  TimelineCameraClip
} from "@/types/timeline";
import {
  formatAnimationSeconds,
  handleNumericInputChange,
  handleNumericInputFocus,
  handleNumericInputKeydown
} from "./propertyInputHelpers";

const props = defineProps<{
  clip: TimelineCameraClip;
  selectedKeyframeId: string | null;
  selectedKeyframeKeys?: ReadonlyArray<KeyframeSelectionKey>;
  currentTimeMs: number;
  autoKeyframe: boolean;
  locked?: boolean;
  targetCandidates: Array<{ id: string; label: string }>;
}>();

const { t } = useI18n();
const timelineStore = useTimelineStore();

type CameraTabId = "transform" | "animation";
const activeTab = ref<CameraTabId>("transform");

watch(
  () => props.clip.id,
  () => {
    if (!timelineStore.selectedKeyframeId) {
      timelineStore.setSelectedKeyframe(CAMERA_BASE_KEYFRAME_ID);
    }
  }
);

watch(
  () => timelineStore.selectedKeyframeChannel,
  channel => {
    if (channel && isPropertyKeyframeChannel(channel)) {
      activeTab.value = "animation";
    }
  },
  { immediate: true }
);

const supportedChannels = computed(() => getSupportedPropertyChannelsForClip(props.clip));

const activeChannel = computed<PropertyKeyframeChannelId | null>(() => {
  const selected = timelineStore.selectedKeyframeChannel;
  if (!selected || !isPropertyKeyframeChannel(selected)) return null;
  return supportedChannels.value.includes(selected) ? selected : null;
});

const isChannelVisible = (channel: PropertyKeyframeChannelId) =>
  activeChannel.value === null || activeChannel.value === channel;

const getChannelLabel = (channel: PropertyKeyframeChannelId) => getClipChannelLabel(props.clip, channel, t);

const cameraModel = computed<CameraModel>(() => props.clip.cameraModel ?? "one-node");
const cameraScope = computed<CameraScopeMode>(() => props.clip.scope ?? "track");
const normalizedKeyframes = computed(() => normalizeCameraKeyframes(props.clip.keyframes));

const visibleKeyframes = computed(() => {
  const channel = activeChannel.value;
  if (!channel) return normalizedKeyframes.value;
  // 场景路点可能只记录旋转或 FOV。仍显示选中帧的继承位置，避免数值输入误写基态。
  const waypoint = channel === "position" && props.selectedKeyframeKeys?.some(key =>
    key.clipId === props.clip.id && key.keyframeId === props.selectedKeyframeId && key.channel === channel
  );
  return normalizedKeyframes.value.filter(kf =>
    (waypoint && kf.id === props.selectedKeyframeId) || keyframeHasChannel(kf.properties, props.clip, channel)
  );
});

const activeKeyframeId = computed(() => {
  const requested = props.selectedKeyframeId ?? CAMERA_BASE_KEYFRAME_ID;
  if (requested === CAMERA_BASE_KEYFRAME_ID) return CAMERA_BASE_KEYFRAME_ID;
  return visibleKeyframes.value.some(kf => kf.id === requested) ? requested : CAMERA_BASE_KEYFRAME_ID;
});

const currentClipLocalTime = computed(() =>
  clampKeyframeTime(props.currentTimeMs - props.clip.startTime, props.clip.duration)
);

const effectiveCamera = computed(() => {
  // 镜头参数面板默认在当前播放头采样，除非处于动画页并选中了特定关键帧
  if (activeTab.value === "animation") {
    return resolveCameraKeyframeProperties(props.clip, activeKeyframeId.value);
  }
  const sampled = getEffectiveCameraTransformAtTime(props.clip, currentClipLocalTime.value);
  const rounded = { ...sampled };
  for (const key of CAMERA_TRANSFORM_KEYS) {
    rounded[key] = Number(sampled[key].toFixed(4));
  }
  return rounded;
});

const activeKeyframeProperties = computed(() =>
  resolveCameraKeyframeProperties(props.clip, activeKeyframeId.value)
);

const activeKeyframeRecord = computed(() => {
  if (activeKeyframeId.value === CAMERA_BASE_KEYFRAME_ID) return null;
  return normalizedKeyframes.value.find(kf => kf.id === activeKeyframeId.value) ?? null;
});

const batchResolution = computed(() =>
  resolveBatchEasingTargets(timelineStore.tracks, props.selectedKeyframeKeys ?? [], {
    scopeLocked: timelineStore.effectScopeLocked
  })
);
const batchSummary = computed(() => summarizeBatchKeyframeEasing(batchResolution.value.editable));
const isBatchInterpolationMode = computed(() => batchSummary.value.editableCount > 1);

watch(isBatchInterpolationMode, (isBatch, wasBatch = false) => {
  if (isBatch && !wasBatch) {
    activeTab.value = "animation";
  }
});

const selectedClipKeyframeIdSet = computed(() => {
  const keys = props.selectedKeyframeKeys ?? [];
  if (!keys.length) return null;
  const ids = new Set<string>();
  for (const item of keys) {
    if (item.clipId === props.clip.id && item.keyframeId !== CAMERA_BASE_KEYFRAME_ID) {
      ids.add(item.keyframeId);
    }
  }
  return ids.size > 0 ? ids : null;
});

const isKeyframeRowSelected = (keyframeId: string) => {
  if (selectedClipKeyframeIdSet.value) {
    return selectedClipKeyframeIdSet.value.has(keyframeId);
  }
  return activeKeyframeId.value === keyframeId;
};

const keyframeTimeStep = computed(() =>
  timelineStore.timeDisplayMode === "frames" ? roundTimelineMs(getFrameDurationMs(timelineStore.fps)) : 10
);

const formatLocalTimeDisplay = (localTimeMs: number) => {
  const sign = localTimeMs < 0 ? "-" : "";
  const absMs = Math.abs(localTimeMs);
  if (timelineStore.timeDisplayMode === "milliseconds") return `${sign}${formatAnimationSeconds(absMs)}`;
  const code = formatTimelineTime(absMs, {
    mode: timelineStore.timeDisplayMode,
    fps: timelineStore.fps
  });
  return `${sign}${code} (${sign}${formatAnimationSeconds(absMs)})`;
};

const keyframeRows = computed(() => {
  const baseTimeMs = getCameraBaseKeyframeTimeMs(props.clip);
  const channel = activeChannel.value;
  const baseProps = resolveCameraTransformDefaults(props.clip.camera);
  return [
    {
      id: CAMERA_BASE_KEYFRAME_ID,
      label: t("common.keyframeBase"),
      timeMs: baseTimeMs,
      isBase: true,
      isOutOfBounds: baseTimeMs < 0 || baseTimeMs > props.clip.duration,
      properties: baseProps,
      easingBadge: "",
      summary: channel ? formatChannelKeyframeSummary(baseProps, props.clip, channel) : ""
    },
    ...visibleKeyframes.value.map((kf, index) => ({
      id: kf.id,
      label: t("common.keyframeLabel", { n: index + 2 }),
      timeMs: kf.timeMs,
      isBase: false,
      isOutOfBounds: kf.timeMs < 0 || kf.timeMs > props.clip.duration,
      properties: kf.properties,
      easingBadge: formatEasingBadge(kf.interpolation, kf.easing, t),
      summary: channel
        ? formatChannelKeyframeSummary(kf.properties, props.clip, channel)
        : Object.keys(kf.properties).join(", ")
    }))
  ];
});

const updateCameraParam = (key: CameraTransformKey, raw: string | number) => {
  if (props.locked) return;
  const parsed = Number.parseFloat(String(raw));
  if (!Number.isFinite(parsed)) return;
  const value = key === "fov" ? Math.min(MAX_CAMERA_FOV, Math.max(MIN_CAMERA_FOV, parsed)) : parsed;

  if (activeTab.value === "animation") {
    if (activeKeyframeId.value === CAMERA_BASE_KEYFRAME_ID) {
      timelineStore.updateClip(props.clip.id, { camera: { ...props.clip.camera, [key]: value } });
      return;
    }
    const stored = normalizedKeyframes.value.find(kf => kf.id === activeKeyframeId.value)?.properties ?? {};
    timelineStore.updateClipKeyframe(props.clip.id, activeKeyframeId.value, {
      properties: { ...stored, [key]: value }
    });
    return;
  }

  timelineStore.editCameraAtPlayhead(props.clip.id, { [key]: value });
};

const resetCameraPose = () => {
  if (props.locked) return;
  timelineStore.updateClip(props.clip.id, {
    camera: { ...DEFAULT_CAMERA_TRANSFORM },
    keyframes: []
  });
  timelineStore.setSelectedKeyframe(CAMERA_BASE_KEYFRAME_ID);
};

const updateCameraModel = (model: CameraModel) => {
  if (props.locked) return;
  timelineStore.updateClip(props.clip.id, { cameraModel: model });
};

const updateCameraScope = (scope: CameraScopeMode) => {
  if (props.locked) return;
  timelineStore.updateClip(props.clip.id, { scope, scopePriority: undefined });
};

const toggleTargetClip = (targetId: string) => {
  if (props.locked) return;
  const current = new Set(props.clip.targetClipIds ?? []);
  if (current.has(targetId)) current.delete(targetId);
  else current.add(targetId);
  timelineStore.updateClip(props.clip.id, { targetClipIds: [...current] });
};

const selectKeyframe = (keyframeId: string, event?: MouseEvent) => {
  const row = keyframeRows.value.find(item => item.id === keyframeId);
  if (
    event &&
    (event.ctrlKey || event.metaKey || event.shiftKey) &&
    keyframeId !== CAMERA_BASE_KEYFRAME_ID &&
    row
  ) {
    if (activeChannel.value) {
      if (!keyframeHasChannel(row.properties, props.clip, activeChannel.value)) return;
      timelineStore.toggleKeyframeSelection(props.clip.id, keyframeId, activeChannel.value);
    } else {
      timelineStore.toggleKeyframeSelection(props.clip.id, keyframeId, null);
    }
    return;
  }
  timelineStore.setSelectedClip(props.clip.id);
  if (row) timelineStore.setCurrentTime(Math.max(0, props.clip.startTime + row.timeMs));
  timelineStore.setSelectedKeyframe(keyframeId);
  activeTab.value = "animation";
};

const addKeyframe = () => {
  if (props.locked) return;
  const list = visibleKeyframes.value;
  const lastTime = list[list.length - 1]?.timeMs ?? 0;
  const nextTime = clampKeyframeTime(
    currentClipLocalTime.value > 0 ? currentClipLocalTime.value : lastTime + 1000,
    props.clip.duration
  );
  if (activeChannel.value) {
    const snapshot = snapshotChannelPropertiesAtTime(props.clip, activeChannel.value, nextTime);
    if (Object.keys(snapshot).length === 0) return;
    const created = timelineStore.upsertClipKeyframeAtTime(props.clip.id, nextTime, snapshot);
    if (created) activeTab.value = "animation";
    return;
  }
  const created = timelineStore.addClipKeyframe(props.clip.id, {
    id: createCameraKeyframeId(),
    timeMs: nextTime,
    interpolation: "linear",
    properties: {}
  });
  if (created) activeTab.value = "animation";
};

const removeSelectedKeyframe = () => {
  if (props.locked) return;
  if (isBatchInterpolationMode.value) {
    timelineStore.removeSelectedKeyframes();
    return;
  }
  if (activeKeyframeId.value === CAMERA_BASE_KEYFRAME_ID) return;
  if (activeChannel.value) {
    timelineStore.removeChannelKeyframe(props.clip.id, activeKeyframeId.value, activeChannel.value);
    return;
  }
  timelineStore.removeClipKeyframe(props.clip.id, activeKeyframeId.value);
};

const reverseError = ref("");

watch(
  () => [props.clip.id, activeChannel.value, props.clip.keyframes?.length],
  () => {
    reverseError.value = "";
  }
);

const canReverseKeyframes = computed(
  () => !props.locked && timelineStore.canReverseKeyframes(props.clip.id, { channel: activeChannel.value })
);

const handleReverseKeyframes = () => {
  if (props.locked) return;
  const res = timelineStore.reverseKeyframesWithDetail({
    clipId: props.clip.id,
    channel: activeChannel.value
  });
  reverseError.value = res.conflict ? t("properties.animation.reverseConflict") : "";
};

const repeatInspection = computed(() =>
  props.locked ? null : timelineStore.inspectRepeatKeyframes(props.clip.id, { channel: activeChannel.value })
);

const canRepeatKeyframes = computed(() => Boolean(!props.locked && repeatInspection.value?.canRepeat));

const handleRepeatKeyframes = (payload: { mode: KeyframeRepeatMode; count?: number; fillToEnd?: boolean }) => {
  if (props.locked) return;
  const res = timelineStore.repeatKeyframesWithDetail({
    clipId: props.clip.id,
    channel: activeChannel.value,
    mode: payload.mode,
    count: payload.count,
    fillToEnd: payload.fillToEnd
  });
  if (res.repeated) {
    reverseError.value = "";
  } else if (res.conflict) {
    reverseError.value = t("properties.animation.repeatConflict");
  } else if (res.reason === "insufficient-remaining-duration") {
    reverseError.value = t("properties.animation.repeatInsufficientRemaining");
  }
};

const updateKeyframeTime = (value: string | number) => {
  if (props.locked || activeKeyframeId.value === CAMERA_BASE_KEYFRAME_ID) return;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return;
  if (activeChannel.value) {
    timelineStore.moveChannelKeyframe(props.clip.id, activeKeyframeId.value, activeChannel.value, parsed);
    return;
  }
  timelineStore.updateClipKeyframe(props.clip.id, activeKeyframeId.value, { timeMs: parsed });
};

const updateKeyframeEasing = (patch: { interpolation: KeyframeInterpolation; easing?: string }) => {
  if (props.locked) return;
  if (isBatchInterpolationMode.value) {
    timelineStore.batchUpdateKeyframesEasing(props.selectedKeyframeKeys ?? [], patch);
    return;
  }
  if (activeKeyframeId.value === CAMERA_BASE_KEYFRAME_ID) return;
  timelineStore.updateClipKeyframe(props.clip.id, activeKeyframeId.value, {
    interpolation: patch.interpolation,
    easing: patch.easing
  });
};

const displayValues = computed<Required<CameraTransformProperties>>(() =>
  activeTab.value === "animation" ? activeKeyframeProperties.value : effectiveCamera.value
);
</script>

<template>
  <div class="flex-1 min-h-0 flex overflow-hidden" data-ui="camera-properties">
    <div class="min-w-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-hidden p-3 space-y-4">
      <div v-if="activeTab === 'transform'" class="space-y-4 pb-4">
        <div class="flex items-center justify-between select-none">
          <Label class="text-xs font-semibold text-primary flex items-center gap-2">
            <span class="w-1 h-3 bg-primary rounded-full"></span>
            {{ t("camera.title") }}
          </Label>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-sm border border-border bg-surface px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            :disabled="props.locked"
            data-ui="camera-reset-pose"
            @click="resetCameraPose"
          >
            <RotateCcw class="size-3" />
            {{ t("camera.reset") }}
          </button>
        </div>

        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("camera.name") }}</span>
          <Input
            :model-value="props.clip.name ?? ''"
            :disabled="props.locked"
            class="h-7 text-xs"
            @update:model-value="v => timelineStore.updateClip(props.clip.id, { name: String(v) })"
          />
        </div>

        <div class="space-y-1">
          <label class="text-xs text-muted-foreground" for="camera-model-select">{{ t("camera.model.label") }}</label>
          <Select
            :disabled="props.locked"
            :model-value="cameraModel"
            @update:model-value="v => { if (v === 'one-node' || v === 'two-node') updateCameraModel(v); }"
          >
            <SelectTrigger id="camera-model-select" size="sm" data-ui="camera-model-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="one-node">{{ t("camera.model.oneNode") }}</SelectItem>
              <SelectItem value="two-node">{{ t("camera.model.twoNode") }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="space-y-1.5">
          <label class="text-xs text-muted-foreground" for="camera-scope-select">{{ t("camera.scope.label") }}</label>
          <Select
            :disabled="props.locked"
            :model-value="cameraScope"
            @update:model-value="v => { if (v === 'track' || v === 'composition' || v === 'targets') updateCameraScope(v); }"
          >
            <SelectTrigger id="camera-scope-select" size="sm" data-ui="camera-scope-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="track">{{ t("camera.scope.track") }}</SelectItem>
              <SelectItem value="composition">{{ t("camera.scope.composition") }}</SelectItem>
              <SelectItem value="targets">{{ t("camera.scope.targets") }}</SelectItem>
            </SelectContent>
          </Select>

          <div
            v-if="cameraScope === 'targets'"
            class="rounded-sm border border-border bg-surface/60 p-2 space-y-1.5 max-h-36 overflow-y-auto"
            data-ui="camera-target-list"
          >
            <span class="block text-[11px] font-medium text-muted-foreground">
              {{ t("camera.scope.targetsLabel") }}
            </span>
            <p v-if="!props.targetCandidates.length" class="text-[11px] text-muted-foreground/80">
              {{ t("camera.scope.noTargets") }}
            </p>
            <label
              v-for="candidate in props.targetCandidates"
              :key="candidate.id"
              class="flex items-center gap-2 text-xs cursor-pointer hover:text-foreground"
            >
              <Checkbox
                :disabled="props.locked"
                :model-value="Boolean(props.clip.targetClipIds?.includes(candidate.id))"
                @update:model-value="() => toggleTargetClip(candidate.id)"
              />
              <span class="truncate">{{ candidate.label }}</span>
            </label>
          </div>
        </div>

        <div class="grid grid-cols-3 gap-2">
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camX") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.camX"
              data-camera-field="camX"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camX', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camY") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.camY"
              data-camera-field="camY"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camY', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camZ") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.camZ"
              data-camera-field="camZ"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camZ', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
        </div>

        <div v-if="cameraModel === 'two-node'" class="grid grid-cols-3 gap-2">
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiX") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.poiX"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiX', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiY") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.poiY"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiY', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiZ") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.poiZ"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiZ', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
        </div>

        <div class="grid gap-2" :class="cameraModel === 'one-node' ? 'grid-cols-3' : 'grid-cols-1'">
          <div v-if="cameraModel === 'one-node'" class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateX") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.rotateX"
              data-camera-field="rotateX"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateX', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div v-if="cameraModel === 'one-node'" class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateY") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.rotateY"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateY', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateZ") }}</span>
            <Input
              type="number"
              step="1"
              :disabled="props.locked"
              :model-value="displayValues.rotateZ"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateZ', v))"
              class="h-7 text-xs font-mono"
            />
          </div>
        </div>

        <div class="space-y-1">
          <div class="flex items-center justify-between">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.fov") }}</span>
            <span class="text-[10px] text-muted-foreground/75">{{ MIN_CAMERA_FOV }}° ~ {{ MAX_CAMERA_FOV }}°</span>
          </div>
          <Input
            type="number"
            step="1"
            :min="MIN_CAMERA_FOV"
            :max="MAX_CAMERA_FOV"
            :disabled="props.locked"
            :model-value="displayValues.fov"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('fov', v))"
            class="h-7 text-xs font-mono"
          />
          <p class="text-[11px] text-muted-foreground/80">{{ t("camera.params.fovHint") }}</p>
          <p v-if="displayValues.fov !== DEFAULT_CAMERA_FOV" class="text-[11px] text-caution" data-ui="camera-fov-approx-hint">{{ t("camera.params.fovApproxHint") }}</p>
        </div>
      </div>

      <div v-else class="space-y-4 pb-4">
        <div class="flex items-center justify-between select-none">
          <Label class="text-xs font-semibold text-primary flex items-center gap-2">
            <span class="w-1 h-3 bg-primary rounded-full"></span>
            {{ t("properties.tabs.animation.title") }}
          </Label>
          <label class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch :model-value="props.autoKeyframe" @update:model-value="timelineStore.setAutoKeyframe" />
            {{ t("properties.animation.autoKeyframe") }}
          </label>
        </div>

        <KeyframeChannelFilterBar
          :channels="supportedChannels"
          :active-channel="activeChannel"
          :get-channel-label="getChannelLabel"
          @select="channel => timelineStore.setSelectedKeyframeChannel(channel)"
        />

        <div class="grid grid-cols-[1fr_auto] gap-2">
          <div class="rounded-sm border border-border bg-accent/40 px-2.5 py-2">
            <div class="text-xs text-muted-foreground">{{ t("properties.animation.localTime") }}</div>
            <div class="mt-1 font-mono text-xs tabular-nums text-foreground">
              {{ formatLocalTimeDisplay(currentClipLocalTime) }}
            </div>
          </div>
          <button
            type="button"
            :disabled="props.locked"
            class="h-full min-w-9 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary transition-colors inline-flex items-center justify-center disabled:opacity-40"
            :title="
              activeChannel
                ? t('properties.animation.addChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                : t('properties.animation.addKeyframe')
            "
            :aria-label="
              activeChannel
                ? t('properties.animation.addChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                : t('properties.animation.addKeyframe')
            "
            data-ui="camera-add-keyframe"
            @click="addKeyframe"
          >
            <Plus class="size-4" />
          </button>
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.animation.keyframes") }}</span>
            <div class="flex items-center gap-1.5">
              <CameraMovePopover :clip="clip" :disabled="locked" />
              <KeyframeRepeatPopover
                :disabled="!canRepeatKeyframes"
                :max-fill-count="repeatInspection?.maxFillCount ?? 0"
                @apply="handleRepeatKeyframes"
              />
              <button
                type="button"
                :disabled="!canReverseKeyframes"
                class="size-6 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary transition-colors inline-flex items-center justify-center disabled:opacity-40 disabled:pointer-events-none"
                data-ui="animation-reverse-keyframes"
                :title="t('properties.animation.reverseKeyframes')"
                :aria-label="t('properties.animation.reverseKeyframes')"
                @click="handleReverseKeyframes"
              >
                <ArrowLeftRight class="size-3.5" />
              </button>
              <span class="text-xs text-muted-foreground font-mono tabular-nums">{{ keyframeRows.length }}</span>
            </div>
          </div>
          <p v-if="reverseError" role="alert" class="text-xs text-destructive">
            {{ reverseError }}
          </p>
          <button
            v-for="row in keyframeRows"
            :key="row.id"
            type="button"
            class="w-full rounded-sm border px-2.5 py-2 text-left transition-colors"
            :class="[
              isKeyframeRowSelected(row.id)
                ? 'border-primary/50 bg-primary/10 text-foreground'
                : 'border-border bg-accent/40 hover:border-border/80 hover:bg-accent text-muted-foreground',
              row.isOutOfBounds ? 'opacity-60' : ''
            ]"
            :data-keyframe-row="row.id"
            @click="selectKeyframe(row.id, $event)"
          >
            <div class="flex min-w-0 items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                <span
                  class="size-2 rotate-45 rounded-[1px] shrink-0"
                  :class="row.isBase ? 'bg-muted-foreground' : 'bg-primary'"
                ></span>
                <span class="truncate text-xs font-medium text-foreground">{{ row.label }}</span>
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                <span
                  v-if="row.easingBadge"
                  data-ui="keyframe-easing-badge"
                  class="rounded-sm border border-border bg-surface px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground"
                >
                  {{ row.easingBadge }}
                </span>
                <span class="shrink-0 text-xs font-mono tabular-nums text-muted-foreground">
                  {{ formatLocalTimeDisplay(row.timeMs) }}
                </span>
              </div>
            </div>
            <div class="mt-1 truncate text-xs text-muted-foreground">
              {{ row.summary || t("properties.animation.baseState") }}
            </div>
          </button>
        </div>

        <div class="space-y-3 border-t border-border/70 pt-3">
          <div class="flex items-center justify-between">
            <Label
              class="text-xs font-semibold text-primary"
              :data-ui="isBatchInterpolationMode ? 'batch-keyframe-count' : undefined"
            >
              {{
                isBatchInterpolationMode
                  ? t("properties.animation.batchSelectedCount", { count: batchSummary.editableCount })
                  : activeKeyframeId === CAMERA_BASE_KEYFRAME_ID
                    ? t("properties.animation.baseProperties")
                    : t("properties.animation.keyframeProperties")
              }}
            </Label>
            <button
              v-if="isBatchInterpolationMode || (activeKeyframeRecord && (!activeChannel || keyframeHasChannel(activeKeyframeRecord.properties, clip, activeChannel)))"
              type="button"
              :disabled="props.locked"
              class="text-destructive hover:bg-destructive/10 size-7 rounded-sm inline-flex items-center justify-center transition-colors"
              data-ui="camera-remove-keyframe"
              :title="
                isBatchInterpolationMode
                  ? t('properties.animation.removeSelectedKeyframes')
                  : activeChannel
                    ? t('properties.animation.removeChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                    : t('properties.animation.removeKeyframe')
              "
              :aria-label="
                isBatchInterpolationMode
                  ? t('properties.animation.removeSelectedKeyframes')
                  : activeChannel
                    ? t('properties.animation.removeChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                    : t('properties.animation.removeKeyframe')
              "
              @click="removeSelectedKeyframe"
            >
              <Trash2 class="size-4" />
            </button>
          </div>

          <div v-if="!isBatchInterpolationMode" class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.animation.timeMs") }}</Label>
            <Input
              type="number"
              :step="keyframeTimeStep"
              :disabled="props.locked || activeKeyframeId === CAMERA_BASE_KEYFRAME_ID"
              :model-value="
                activeKeyframeId === CAMERA_BASE_KEYFRAME_ID
                  ? getCameraBaseKeyframeTimeMs(props.clip)
                  : keyframeRows.find(item => item.id === activeKeyframeId)?.timeMs
              "
              class="h-7 text-xs font-mono"
              @update:model-value="updateKeyframeTime"
            />
          </div>

          <KeyframeEasingControls
            v-if="isBatchInterpolationMode || activeKeyframeId !== CAMERA_BASE_KEYFRAME_ID"
            :interpolation="
              isBatchInterpolationMode
                ? batchSummary.isMixed
                  ? undefined
                  : batchSummary.mode === 'step'
                    ? 'step'
                    : 'linear'
                : activeKeyframeRecord?.interpolation
            "
            :easing="
              isBatchInterpolationMode
                ? batchSummary.isMixed || batchSummary.mode === 'step' || batchSummary.mode === 'linear'
                  ? undefined
                  : (batchSummary.canonicalEasing ?? undefined)
                : activeKeyframeRecord?.easing
            "
            :is-mixed="isBatchInterpolationMode && batchSummary.isMixed"
            :mixed-placeholder="t('properties.batch.mixed')"
            :cubic-bezier="isBatchInterpolationMode ? batchSummary.cubicBezier : undefined"
            :steps="isBatchInterpolationMode ? batchSummary.steps : undefined"
            :quick-curve-id="isBatchInterpolationMode ? batchSummary.quickCurveId : undefined"
            :disabled="props.locked"
            select-id="camera-keyframe-easing-select"
            @update="updateKeyframeEasing"
          />

          <template v-if="!isBatchInterpolationMode">

          <div v-if="isChannelVisible('position')" class="grid grid-cols-3 gap-2">
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camX") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.camX"
                data-kf-input="camX"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camX', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camY") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.camY"
                data-kf-input="camY"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camY', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.camZ") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.camZ"
                data-kf-input="camZ"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('camZ', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
          </div>

          <div v-if="cameraModel === 'one-node' && isChannelVisible('rotation')" class="grid grid-cols-3 gap-2">
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateX") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.rotateX"
                data-kf-input="rotateX"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateX', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateY") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.rotateY"
                data-kf-input="rotateY"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateY', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <div class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateZ") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.rotateZ"
                data-kf-input="rotateZ"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateZ', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
          </div>

          <div
            v-if="cameraModel === 'two-node' && (isChannelVisible('position') || isChannelVisible('rotation'))"
            class="grid gap-2"
            :class="isChannelVisible('position') ? 'grid-cols-3' : 'grid-cols-1'"
          >
            <div v-if="isChannelVisible('position')" class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiX") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.poiX"
                data-kf-input="poiX"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiX', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <div v-if="isChannelVisible('position')" class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiY") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.poiY"
                data-kf-input="poiY"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiY', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
            <label v-if="isChannelVisible('position')" class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.poiZ") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked || timelineStore.effectScopeLocked"
                :model-value="displayValues.poiZ"
                data-kf-input="poiZ"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('poiZ', v))"
                class="h-7 text-xs font-mono tabular-nums"
              />
            </label>
            <div v-if="isChannelVisible('rotation')" class="space-y-1">
              <span class="text-[11px] text-muted-foreground">{{ t("camera.params.rotateZ") }}</span>
              <Input
                type="number"
                step="1"
                :disabled="props.locked"
                :model-value="displayValues.rotateZ"
                data-kf-input="rotateZ"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('rotateZ', v))"
                class="h-7 text-xs font-mono"
              />
            </div>
          </div>

          <div v-if="isChannelVisible('scale')" class="space-y-1">
            <span class="text-[11px] text-muted-foreground">{{ t("camera.params.fov") }}</span>
            <Input
              type="number"
              step="1"
              :min="MIN_CAMERA_FOV"
              :max="MAX_CAMERA_FOV"
              :disabled="props.locked"
              :model-value="displayValues.fov"
              data-kf-input="fov"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateCameraParam('fov', v))"
              class="h-7 text-xs font-mono"
            />
            <p v-if="displayValues.fov !== DEFAULT_CAMERA_FOV" class="text-[11px] text-caution" data-ui="camera-fov-approx-hint">{{ t("camera.params.fovApproxHint") }}</p>
          </div>
          </template>
        </div>
      </div>
    </div>

    <div
      class="w-12 shrink-0 border-l border-divider bg-workspace p-1 flex flex-col items-center gap-1"
      role="tablist"
    >
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'transform'"
        class="group flex h-11 w-full flex-col items-center justify-center gap-1 rounded-sm border text-[11px] leading-none transition-colors"
        :class="
          activeTab === 'transform'
            ? 'border-primary/50 bg-primary/10 text-primary'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
        "
        @click="activeTab = 'transform'"
      >
        <Camera class="size-4 shrink-0" />
        <span class="max-w-full truncate">{{ t("camera.tabs.transform") }}</span>
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'animation'"
        class="group flex h-11 w-full flex-col items-center justify-center gap-1 rounded-sm border text-[11px] leading-none transition-colors"
        :class="
          activeTab === 'animation'
            ? 'border-primary/50 bg-primary/10 text-primary'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
        "
        @click="activeTab = 'animation'"
      >
        <Sparkles class="size-4 shrink-0" />
        <span class="max-w-full truncate">{{ t("camera.tabs.animation") }}</span>
      </button>
    </div>
  </div>
</template>
