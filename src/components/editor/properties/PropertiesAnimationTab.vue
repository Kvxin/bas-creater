<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeftRight, Plus, Trash2 } from "lucide-vue-next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { isCoordinateField, type CoordinateReferenceSize } from "@/core/coordinates";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  createKeyframeSnapshot,
  getBaseKeyframeProperties,
  getBaseKeyframeTimeMs,
  normalizeKeyframes,
  pickKeyframePropertiesForResource,
  resolveKeyframeProperties
} from "@/core/keyframes";
import {
  formatChannelKeyframeSummary,
  getKeyframeChannelSpec,
  getSupportedPropertyChannelsForClip,
  getSupportedPropertyChannelsForResourceType,
  isPropertyKeyframeChannel,
  keyframeHasChannel,
  resolveBatchEasingTargets,
  snapshotChannelPropertiesAtTime,
  summarizeBatchKeyframeEasing,
  type KeyframeEasingPatch,
  type KeyframeRepeatMode
} from "@/core/keyframeChannels";
import { formatEasingBadge, getClipChannelLabel, translateChannelLabelKey } from "@/utils/keyframeChannelUi";
import KeyframeChannelFilterBar from "./KeyframeChannelFilterBar.vue";
import KeyframeEasingControls from "./KeyframeEasingControls.vue";
import KeyframeRepeatPopover from "./KeyframeRepeatPopover.vue";
import FollowPathPopover from "./FollowPathPopover.vue";
import MarkerBeatPopover from "./MarkerBeatPopover.vue";
import { formatTimelineTime, getFrameDurationMs, roundTimelineMs } from "@/core/timeline";
import { useTimelineStore } from "@/stores/timeline";
import type { AnyDanmu } from "@/types/danmu";
import type { ResolvedDanmu } from "@/core/danmuDefaults";
import type {
  KeyframeChannelId,
  KeyframeInterpolation,
  KeyframeSelectionKey,
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineKeyframeProperties
} from "@/types/timeline";
import type { MarkerBeatProperty } from "@/core/markerChoreography";
import {
  convertPercentagePropertyValue,
  formatAnimationSeconds,
  formatColorHexInput,
  handleColorInputChange,
  handleNumericInputChange,
  handleNumericInputFocus,
  handleNumericInputKeydown,
  isUnsetPropertyValue,
  parseColorHexInput,
  toHtmlColor,
  type KeyframePercentageField
} from "./propertyInputHelpers";

const props = defineProps<{
  selected: AnyDanmu;
  resolvedSelected: ResolvedDanmu<AnyDanmu> | null;
  selectedClip: TimelineClip | null;
  selectedKeyframeId: string | null;
  selectedChannel: KeyframeChannelId | null;
  selectedKeyframeKeys?: ReadonlyArray<KeyframeSelectionKey>;
  currentTimeMs: number;
  autoKeyframe: boolean;
  canvasReferenceSize: CoordinateReferenceSize | null;
}>();

const emit = defineEmits<{
  (e: "set-auto-keyframe", enabled: boolean): void;
  (e: "select-keyframe", keyframeId: string, absoluteTimeMs?: number): void;
  (e: "select-channel", channel: PropertyKeyframeChannelId | null): void;
  (e: "add-keyframe", clipId: string, snapshot: ReturnType<typeof createKeyframeSnapshot>): void;
  (e: "remove-keyframe", clipId: string, keyframeId: string): void;
  (e: "remove-channel-keyframe", clipId: string, keyframeId: string, channel: PropertyKeyframeChannelId): void;
  (
    e: "update-keyframe",
    clipId: string,
    keyframeId: string,
    patch: {
      timeMs?: number;
      properties?: TimelineKeyframeProperties;
      interpolation?: KeyframeInterpolation;
      easing?: string;
    }
  ): void;
  (e: "batch-update-easing", patch: KeyframeEasingPatch): void;
  (e: "update-resource-field", key: string, value: unknown): void;
}>();

const { t } = useI18n();
const timelineStore = useTimelineStore();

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

const keyframeTimeStep = computed(() =>
  timelineStore.timeDisplayMode === "frames" ? roundTimelineMs(getFrameDurationMs(timelineStore.fps)) : 10
);

const keyframePercentageModeOverrides = ref<Record<string, boolean>>({});

const supportedChannels = computed(() =>
  props.selectedClip
    ? getSupportedPropertyChannelsForClip(props.selectedClip, { resource: props.selected })
    : getSupportedPropertyChannelsForResourceType(props.selected.type)
);

const activeChannel = computed<PropertyKeyframeChannelId | null>(() => {
  if (!props.selectedChannel || !isPropertyKeyframeChannel(props.selectedChannel)) return null;
  return supportedChannels.value.includes(props.selectedChannel) ? props.selectedChannel : null;
});

const isChannelVisible = (channel: PropertyKeyframeChannelId) =>
  activeChannel.value === null || activeChannel.value === channel;

const getChannelLabel = (channel: PropertyKeyframeChannelId) =>
  props.selectedClip
    ? getClipChannelLabel(props.selectedClip, channel, t)
    : translateChannelLabelKey(getKeyframeChannelSpec(channel).labelKey, t);

const clipKeyframes = computed(() => {
  const clip = props.selectedClip;
  if (!clip) return [];

  const normalized = normalizeKeyframes(clip.keyframes);
  const resource = props.selected;
  if (!resource || clip.resourceId !== resource.id) return normalized;

  return normalized.map(keyframe => ({
    ...keyframe,
    properties: pickKeyframePropertiesForResource(resource, keyframe.properties)
  }));
});

const visibleClipKeyframes = computed(() => {
  const channel = activeChannel.value;
  if (!channel) return clipKeyframes.value;
  return clipKeyframes.value.filter(keyframe => keyframeHasChannel(keyframe.properties, "resource", channel));
});

const activeKeyframeId = computed(() => {
  const requested = props.selectedKeyframeId ?? BASE_KEYFRAME_ID;
  if (requested === BASE_KEYFRAME_ID) return BASE_KEYFRAME_ID;
  return visibleClipKeyframes.value.some(keyframe => keyframe.id === requested) ? requested : BASE_KEYFRAME_ID;
});

const activeKeyframeProperties = computed<TimelineKeyframeProperties>(() => {
  if (!props.resolvedSelected || !props.selectedClip) return {};
  return resolveKeyframeProperties(props.resolvedSelected, props.selectedClip, activeKeyframeId.value);
});

const activeKeyframeRecord = computed(() => {
  if (!props.selectedClip || activeKeyframeId.value === BASE_KEYFRAME_ID) return null;
  return clipKeyframes.value.find(keyframe => keyframe.id === activeKeyframeId.value) ?? null;
});

const activeKeyframeStoredProperties = computed<TimelineKeyframeProperties>(
  () => activeKeyframeRecord.value?.properties ?? {}
);

const batchResolution = computed(() =>
  resolveBatchEasingTargets(timelineStore.tracks, props.selectedKeyframeKeys ?? [], {
    scopeLocked: timelineStore.effectScopeLocked
  })
);
const batchSummary = computed(() => summarizeBatchKeyframeEasing(batchResolution.value.editable));
const isBatchEasingMode = computed(() => batchSummary.value.editableCount > 1);

const selectedClipKeyframeIdSet = computed(() => {
  const clipId = props.selectedClip?.id;
  const keys = props.selectedKeyframeKeys ?? [];
  if (!clipId || keys.length === 0) return null;
  const ids = new Set<string>();
  for (const item of keys) {
    if (item.clipId === clipId && item.keyframeId !== BASE_KEYFRAME_ID) {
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

const updateKeyframeEasing = (patch: KeyframeEasingPatch) => {
  if (isBatchEasingMode.value) {
    emit("batch-update-easing", patch);
    return;
  }
  if (!props.selectedClip || activeKeyframeId.value === BASE_KEYFRAME_ID) return;
  emit("update-keyframe", props.selectedClip.id, activeKeyframeId.value, patch);
};

const activeKeyframeZ = computed(() => {
  if (props.selectedClip?.kind !== "resource") return 0;
  const baseZ = props.selectedClip.z ?? 0;
  if (activeKeyframeId.value === BASE_KEYFRAME_ID) return baseZ;
  let currentZ = baseZ;
  for (const keyframe of clipKeyframes.value) {
    if (typeof keyframe.properties.z === "number" && Number.isFinite(keyframe.properties.z)) {
      currentZ = keyframe.properties.z;
    }
    if (keyframe.id === activeKeyframeId.value) break;
  }
  return currentZ;
});

const updateKeyframeZ = (raw: string | number) => {
  if (props.selectedClip?.kind !== "resource") return;
  const parsed = Number.parseFloat(String(raw));
  if (!Number.isFinite(parsed)) return;
  if (activeKeyframeId.value === BASE_KEYFRAME_ID) {
    timelineStore.updateClip(props.selectedClip.id, { z: parsed });
    return;
  }
  emit("update-keyframe", props.selectedClip.id, activeKeyframeId.value, {
    properties: {
      ...activeKeyframeStoredProperties.value,
      z: parsed
    }
  });
};

const currentClipLocalTime = computed(() => {
  if (!props.selectedClip) return 0;
  return clampKeyframeTime(props.currentTimeMs - props.selectedClip.startTime, props.selectedClip.duration);
});

const keyframeRows = computed(() => {
  if (!props.resolvedSelected || !props.selectedClip) return [];
  const baseTimeMs = getBaseKeyframeTimeMs(props.selectedClip);
  const clipDuration = props.selectedClip.duration;
  const channel = activeChannel.value;
  const baseProps = getBaseKeyframeProperties(props.resolvedSelected);

  return [
    {
      id: BASE_KEYFRAME_ID,
      index: 1,
      label: t("common.keyframeBase"),
      timeMs: baseTimeMs,
      isBase: true,
      isOutOfBounds: baseTimeMs < 0 || baseTimeMs > clipDuration,
      properties: baseProps,
      easingBadge: "",
      summary: channel ? formatChannelKeyframeSummary(baseProps, "resource", channel) : ""
    },
    ...visibleClipKeyframes.value.map((keyframe, index) => ({
      id: keyframe.id,
      index: index + 2,
      label: t("common.keyframeLabel", { n: index + 2 }),
      timeMs: keyframe.timeMs,
      isBase: false,
      isOutOfBounds: keyframe.timeMs < 0 || keyframe.timeMs > clipDuration,
      properties: keyframe.properties,
      easingBadge: formatEasingBadge(keyframe.interpolation, keyframe.easing, t),
      summary: channel
        ? formatChannelKeyframeSummary(keyframe.properties, "resource", channel)
        : Object.keys(keyframe.properties).join(", ")
    }))
  ];
});

const selectKeyframe = (keyframeId: string, event?: MouseEvent) => {
  const keyframe = keyframeRows.value.find(row => row.id === keyframeId);
  if (
    event &&
    (event.ctrlKey || event.metaKey || event.shiftKey) &&
    keyframeId !== BASE_KEYFRAME_ID &&
    props.selectedClip &&
    keyframe
  ) {
    if (activeChannel.value) {
      if (!keyframeHasChannel(keyframe.properties, props.selectedClip, activeChannel.value)) return;
      timelineStore.toggleKeyframeSelection(props.selectedClip.id, keyframeId, activeChannel.value);
    } else {
      timelineStore.toggleKeyframeSelection(props.selectedClip.id, keyframeId, null);
    }
    return;
  }
  const absoluteTimeMs =
    props.selectedClip && keyframe ? Math.max(0, props.selectedClip.startTime + keyframe.timeMs) : undefined;
  emit("select-keyframe", keyframeId, absoluteTimeMs);
};

const getNextKeyframeTime = () => {
  if (!props.selectedClip) return 0;
  const list = visibleClipKeyframes.value;
  const lastKeyframe = list[list.length - 1];
  const lastTime = lastKeyframe?.timeMs ?? 0;
  const current = currentClipLocalTime.value > 0 ? currentClipLocalTime.value : lastTime + 1000;
  return clampKeyframeTime(current, props.selectedClip.duration);
};

const addKeyframe = () => {
  if (!props.selected || !props.selectedClip || props.selectedClip.kind !== "resource") return;
  const timeMs = getNextKeyframeTime();
  if (activeChannel.value) {
    const snapshot = snapshotChannelPropertiesAtTime(props.selectedClip, activeChannel.value, timeMs, {
      resource: props.selected,
      reference: props.canvasReferenceSize ?? undefined
    });
    if (Object.keys(snapshot).length === 0) return;
    timelineStore.upsertClipKeyframeAtTime(props.selectedClip.id, timeMs, snapshot);
    return;
  }
  const snapshot = createKeyframeSnapshot(props.selected, props.selectedClip, timeMs);
  emit("add-keyframe", props.selectedClip.id, snapshot);
};

const removeSelectedKeyframe = () => {
  if (isBatchEasingMode.value) {
    timelineStore.removeSelectedKeyframes();
    return;
  }
  if (!props.selectedClip || activeKeyframeId.value === BASE_KEYFRAME_ID) return;
  if (activeChannel.value) {
    emit("remove-channel-keyframe", props.selectedClip.id, activeKeyframeId.value, activeChannel.value);
    return;
  }
  emit("remove-keyframe", props.selectedClip.id, activeKeyframeId.value);
};

const reverseError = ref("");

watch(
  () => [props.selectedClip?.id, activeChannel.value, props.selectedClip?.keyframes?.length],
  () => {
    reverseError.value = "";
  }
);

const canReverseKeyframes = computed(() =>
  props.selectedClip
    ? timelineStore.canReverseKeyframes(props.selectedClip.id, { channel: activeChannel.value })
    : false
);

const handleReverseKeyframes = () => {
  if (!props.selectedClip) return;
  const res = timelineStore.reverseKeyframesWithDetail({
    clipId: props.selectedClip.id,
    channel: activeChannel.value
  });
  reverseError.value = res.conflict ? t("properties.animation.reverseConflict") : "";
};

const repeatInspection = computed(() =>
  props.selectedClip
    ? timelineStore.inspectRepeatKeyframes(props.selectedClip.id, { channel: activeChannel.value })
    : null
);

const canRepeatKeyframes = computed(() => Boolean(repeatInspection.value?.canRepeat));

const handleRepeatKeyframes = (payload: { mode: KeyframeRepeatMode; count?: number; fillToEnd?: boolean }) => {
  if (!props.selectedClip) return;
  const res = timelineStore.repeatKeyframesWithDetail({
    clipId: props.selectedClip.id,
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

const keyframeMarkerFilter = ref<"all" | "beat" | "manual">("all");
const markerBeatProperties = computed<MarkerBeatProperty[]>(() => {
  const properties: MarkerBeatProperty[] = ["x", "y", "scale", "opacity", "rotateZ"];
  if (props.selected.type === "text" || props.selected.type === "button") properties.push("fontSize");
  return properties;
});
const handleGenerateMarkerBeat = (options: Parameters<typeof timelineStore.generateMarkerBeatKeyframes>[1]) => {
  if (!props.selectedClip) return;
  timelineStore.generateMarkerBeatKeyframes(props.selectedClip.id, options);
};
const handleQuantizeSelectedKeyframes = () => {
  if (!props.selectedClip) return;
  timelineStore.quantizeKeyframesToMarkers({
    clipId: props.selectedClip.id,
    markerFilter: keyframeMarkerFilter.value
  });
};

const updateKeyframeTime = (value: string | number) => {
  if (!props.selectedClip || activeKeyframeId.value === BASE_KEYFRAME_ID) return;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return;
  if (activeChannel.value) {
    timelineStore.moveChannelKeyframe(props.selectedClip.id, activeKeyframeId.value, activeChannel.value, parsed);
    return;
  }
  emit("update-keyframe", props.selectedClip.id, activeKeyframeId.value, { timeMs: parsed });
};

const updateKeyframeProperty = (key: keyof TimelineKeyframeProperties, value: string | number, asNumber = true) => {
  if (!props.selected || !props.selectedClip) return;

  const parsedValue = asNumber ? Number(value) : value;
  if (asNumber && !Number.isFinite(parsedValue as number)) return;

  // 动画页签始终直接编辑当前选中的那一帧。
  if (activeKeyframeId.value === BASE_KEYFRAME_ID) {
    emit("update-resource-field", key, parsedValue);
    return;
  }

  emit("update-keyframe", props.selectedClip.id, activeKeyframeId.value, {
    properties: {
      ...activeKeyframeStoredProperties.value,
      [key]: parsedValue
    }
  });
};

const updateKeyframeColor = (key: keyof TimelineKeyframeProperties, htmlHex: string) => {
  const parsed = parseColorHexInput(htmlHex);
  if (parsed === null) return;
  updateKeyframeProperty(key, parsed, false);
};

const activeKeyframeText = computed(() =>
  props.selected.type === "button" ? activeKeyframeProperties.value.text : activeKeyframeProperties.value.content
);

const updateKeyframeText = (value: string | number) => {
  updateKeyframeProperty(props.selected.type === "button" ? "text" : "content", value, false);
};

const getKeyframePercentageSource = (field: KeyframePercentageField) => {
  let value = props.selected ? getBaseKeyframeProperties(props.selected)[field] : undefined;
  if (activeKeyframeId.value !== BASE_KEYFRAME_ID) {
    for (const keyframe of clipKeyframes.value) {
      const storedValue = keyframe.properties[field];
      if (!isUnsetPropertyValue(storedValue)) value = storedValue;
      if (keyframe.id === activeKeyframeId.value) break;
    }
  }
  return value;
};

const isKeyframePercentageValue = (field: KeyframePercentageField) => {
  if (isCoordinateField(field)) return true;
  const overrideKey = `${props.selectedClip?.id ?? "none"}:${activeKeyframeId.value}:${field}`;
  const override = keyframePercentageModeOverrides.value[overrideKey];
  if (override !== undefined) return override;

  const value = getKeyframePercentageSource(field);
  if (isUnsetPropertyValue(value)) return true;
  return typeof value === "string" && value.trim().endsWith("%");
};

const getKeyframePercentageInputValue = (field: KeyframePercentageField) => {
  if (field === "fontSize" && isUnsetPropertyValue(getKeyframePercentageSource(field))) return "";
  return activeKeyframeProperties.value[field];
};

const updateKeyframePercentageValue = (field: KeyframePercentageField, value: string | number) => {
  const numericValue = Number.parseFloat(String(value));
  if (!Number.isFinite(numericValue)) return;
  updateKeyframeProperty(field, isKeyframePercentageValue(field) ? `${numericValue}%` : numericValue, false);
};

const setKeyframePercentageMode = (field: KeyframePercentageField, enabled: boolean) => {
  const value = convertPercentagePropertyValue(
    field,
    activeKeyframeProperties.value[field],
    enabled,
    props.canvasReferenceSize
  );
  if (value !== null && (typeof value === "string" || typeof value === "number")) {
    updateKeyframeProperty(field, value, false);
  }
};
</script>

<template>
  <div id="properties-tab-animation" role="tabpanel" class="space-y-4 pb-4">
    <div class="flex items-center justify-between select-none">
      <Label class="text-xs font-semibold text-primary flex items-center gap-2 cursor-pointer">
        <span class="w-1 h-3 bg-primary rounded-full"></span>
        {{ t("properties.tabs.animation.title") }}
      </Label>
      <label class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Switch :model-value="props.autoKeyframe" @update:model-value="emit('set-auto-keyframe', $event)" />
        {{ t("properties.animation.autoKeyframe") }}
      </label>
    </div>

    <div v-if="props.selectedClip" class="space-y-4 pt-1">
      <!-- AE 抽象属性通道快速筛选条 -->
      <KeyframeChannelFilterBar
        :channels="supportedChannels"
        :active-channel="activeChannel"
        :get-channel-label="getChannelLabel"
        @select="emit('select-channel', $event)"
      />

      <div class="grid grid-cols-[1fr_auto] gap-2">
        <div class="rounded-sm border border-border bg-accent/40 px-2.5 py-2">
          <div class="text-xs text-muted-foreground">{{ t("properties.animation.localTime") }}</div>
          <div class="mt-1 font-mono text-xs tabular-nums text-foreground">
            {{ formatLocalTimeDisplay(currentClipLocalTime) }}
          </div>
        </div>
        <button
          @click="addKeyframe"
          class="h-full min-w-9 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary transition-colors inline-flex items-center justify-center"
          data-ui="animation-add-keyframe"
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
        >
          <Plus class="size-4" />
        </button>
      </div>

      <div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground font-medium">
            {{ t("properties.animation.keyframes") }} <span class="font-mono tabular-nums">{{ keyframeRows.length }}</span>
          </span>
          <div class="flex flex-wrap items-center gap-1">
            <FollowPathPopover v-if="props.selectedClip.kind === 'resource'" :key="props.selectedClip.id"
              :clip="props.selectedClip" :resource="props.selected" />
            <KeyframeRepeatPopover
              :disabled="!canRepeatKeyframes"
              :max-fill-count="repeatInspection?.maxFillCount ?? 0"
              @apply="handleRepeatKeyframes"
            />
            <div class="flex items-center gap-0.5 rounded-sm border border-border bg-surface p-0.5" data-ui="keyframe-marker-filter">
              <button
                v-for="filter in ['all', 'beat', 'manual'] as const"
                :key="filter"
                type="button"
                class="h-5 rounded-[3px] px-1 text-[10px]"
                :class="keyframeMarkerFilter === filter ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent'"
                :aria-pressed="keyframeMarkerFilter === filter"
                :title="t(`properties.timing.marker${filter === 'all' ? 'All' : filter === 'beat' ? 'Beat' : 'Manual'}`)"
                @click="keyframeMarkerFilter = filter"
              >
                {{ filter === "all" ? "A" : filter === "beat" ? "B" : "M" }}
              </button>
            </div>
            <button
              type="button"
              class="size-6 rounded-sm border border-border bg-accent hover:bg-primary/10 hover:text-primary inline-flex items-center justify-center disabled:opacity-40"
              :disabled="timelineStore.markers.length === 0 || timelineStore.isTrackLocked(props.selectedClip?.trackId)"
              :title="t('menus.quantizeKeyframesToMarkers')"
              :aria-label="t('menus.quantizeKeyframesToMarkers')"
              data-ui="keyframe-quantize-to-markers"
              @click="handleQuantizeSelectedKeyframes"
            >
              <span class="text-[10px] font-mono">≈</span>
            </button>
            <MarkerBeatPopover
              :disabled="timelineStore.isTrackLocked(props.selectedClip?.trackId)"
              :markers="timelineStore.markers"
              :clip-start-ms="props.selectedClip?.startTime ?? 0"
              :clip-duration-ms="props.selectedClip?.duration ?? 0"
              :supported-properties="markerBeatProperties"
              marker-filter="beat"
              @apply="handleGenerateMarkerBeat"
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
          </div>
        </div>
        <p v-if="reverseError" role="alert" class="text-xs text-destructive">
          {{ reverseError }}
        </p>

        <button
          v-for="keyframe in keyframeRows"
          :key="keyframe.id"
          type="button"
          class="w-full rounded-sm border px-2.5 py-2 text-left transition-colors"
          :class="[
            isKeyframeRowSelected(keyframe.id)
              ? 'border-primary/50 bg-primary/10 text-foreground'
              : 'border-border bg-accent/40 hover:border-border/80 hover:bg-accent text-muted-foreground',
            keyframe.isOutOfBounds ? 'opacity-60' : ''
          ]"
          :data-keyframe-row="keyframe.id"
          @click="selectKeyframe(keyframe.id, $event)"
        >
          <div class="flex min-w-0 items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <span
                class="size-2 rotate-45 rounded-[1px] shrink-0"
                :class="keyframe.isBase ? 'bg-muted-foreground' : 'bg-primary'"
              ></span>
              <span class="truncate text-xs font-medium text-foreground">
                {{ keyframe.label }}
              </span>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <span
                v-if="keyframe.easingBadge"
                data-ui="keyframe-easing-badge"
                class="rounded-sm border border-border bg-surface px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground"
              >
                {{ keyframe.easingBadge }}
              </span>
              <span class="text-xs font-mono tabular-nums text-muted-foreground">
                {{ formatLocalTimeDisplay(keyframe.timeMs) }}
              </span>
            </div>
          </div>
          <div class="mt-1 truncate text-xs text-muted-foreground">
            {{ keyframe.summary || t("properties.animation.baseState") }}
          </div>
        </button>
      </div>

      <div class="space-y-4 border-t border-border/70 pt-4">
        <div class="flex items-center justify-between">
          <Label
            class="text-xs font-semibold text-primary"
            :data-ui="isBatchEasingMode ? 'batch-keyframe-count' : undefined"
          >
            {{
              isBatchEasingMode
                ? t("properties.animation.batchSelectedCount", { count: batchSummary.editableCount })
                : activeKeyframeId === BASE_KEYFRAME_ID
                  ? t("properties.animation.baseProperties")
                  : t("properties.animation.keyframeProperties")
            }}
          </Label>
          <button
            v-if="isBatchEasingMode ? !timelineStore.isTrackLocked(props.selectedClip.trackId) : activeKeyframeId !== BASE_KEYFRAME_ID"
            @click="removeSelectedKeyframe"
            class="text-destructive hover:bg-destructive/10 size-7 rounded-sm inline-flex items-center justify-center transition-colors"
            data-ui="animation-remove-keyframe"
            :title="
              isBatchEasingMode
                ? t('properties.animation.removeSelectedKeyframes')
                : activeChannel
                  ? t('properties.animation.removeChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                  : t('properties.animation.removeKeyframe')
            "
            :aria-label="
              isBatchEasingMode
                ? t('properties.animation.removeSelectedKeyframes')
                : activeChannel
                  ? t('properties.animation.removeChannelKeyframe', { channel: getChannelLabel(activeChannel) })
                  : t('properties.animation.removeKeyframe')
            "
          >
            <Trash2 class="size-4" />
          </button>
        </div>

        <div
          v-if="!isBatchEasingMode"
          class="grid gap-3"
          :class="isChannelVisible('opacity') ? 'grid-cols-2' : 'grid-cols-1'"
        >
          <div class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.animation.timeMs") }}</Label>
            <Input
              type="number"
              :step="keyframeTimeStep"
              :disabled="activeKeyframeId === BASE_KEYFRAME_ID"
              :model-value="
                activeKeyframeId === BASE_KEYFRAME_ID
                  ? getBaseKeyframeTimeMs(props.selectedClip)
                  : keyframeRows.find(item => item.id === activeKeyframeId)?.timeMs
              "
              @update:model-value="updateKeyframeTime"
              class="h-8 text-xs font-mono"
            />
          </div>
          <div v-if="isChannelVisible('opacity')" class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.style.opacity") }}</Label>
            <Input
              type="number"
              step="0.1"
              :min="0"
              :max="1"
              :model-value="activeKeyframeProperties.opacity"
              data-kf-input="opacity"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframeProperty('opacity', v))"
              class="h-8 text-xs font-mono"
            />
          </div>
        </div>

        <KeyframeEasingControls
          v-if="isBatchEasingMode || activeKeyframeId !== BASE_KEYFRAME_ID"
          :interpolation="
            isBatchEasingMode
              ? batchSummary.isMixed
                ? undefined
                : batchSummary.mode === 'step'
                  ? 'step'
                  : 'linear'
              : activeKeyframeRecord?.interpolation
          "
          :easing="
            isBatchEasingMode
              ? batchSummary.isMixed || batchSummary.mode === 'step' || batchSummary.mode === 'linear'
                ? undefined
                : (batchSummary.canonicalEasing ?? undefined)
              : activeKeyframeRecord?.easing
          "
          :is-mixed="isBatchEasingMode && batchSummary.isMixed"
          :mixed-placeholder="t('properties.batch.mixed')"
          :cubic-bezier="isBatchEasingMode ? batchSummary.cubicBezier : undefined"
          :steps="isBatchEasingMode ? batchSummary.steps : undefined"
          :quick-curve-id="isBatchEasingMode ? batchSummary.quickCurveId : undefined"
          @update="updateKeyframeEasing"
        />

        <template v-if="!isBatchEasingMode">

        <div
          v-if="(props.selected.type === 'text' || props.selected.type === 'button') && isChannelVisible('style')"
          class="space-y-1"
        >
          <Label class="text-xs text-muted-foreground">
            {{
              props.selected.type === "text"
                ? t("properties.animation.textContent")
                : t("properties.animation.buttonText")
            }}
          </Label>
          <Input :model-value="activeKeyframeText" @update:model-value="updateKeyframeText" class="h-8 text-xs" />
        </div>

        <div v-if="isChannelVisible('position')" class="grid grid-cols-2 gap-3">
          <div class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.transform.x") }}</Label>
            <div class="flex gap-2">
              <Input
                :model-value="getKeyframePercentageInputValue('x')"
                data-kf-input="x"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframePercentageValue('x', v))"
                class="h-8 min-w-0 flex-1 text-xs font-mono"
              />
            </div>
          </div>
          <div class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.transform.y") }}</Label>
            <div class="flex gap-2">
              <Input
                :model-value="getKeyframePercentageInputValue('y')"
                data-kf-input="y"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframePercentageValue('y', v))"
                class="h-8 min-w-0 flex-1 text-xs font-mono"
              />
            </div>
          </div>
        </div>

        <div
          v-if="
            (props.selected.type === 'text' && isChannelVisible('scale')) ||
            (props.selectedClip?.kind === 'resource' && props.selectedClip.threeD && isChannelVisible('position'))
          "
          class="grid gap-3"
          :class="
            props.selected.type === 'text' &&
            isChannelVisible('scale') &&
            props.selectedClip?.kind === 'resource' &&
            props.selectedClip.threeD &&
            isChannelVisible('position')
              ? 'grid-cols-2'
              : 'grid-cols-1'
          "
        >
          <div v-if="props.selected.type === 'text' && isChannelVisible('scale')" class="space-y-1">
            <Label class="text-xs text-muted-foreground">{{ t("properties.animation.scale") }}</Label>
            <Input
              type="number"
              step="0.1"
              :model-value="activeKeyframeProperties.scale"
              data-kf-input="scale"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframeProperty('scale', v))"
              class="h-8 text-xs font-mono"
            />
          </div>
          <div
            v-if="props.selectedClip?.kind === 'resource' && props.selectedClip.threeD && isChannelVisible('position')"
            class="space-y-1"
          >
            <Label class="text-xs text-muted-foreground">{{ t("camera.danmu3d.z") }}</Label>
            <Input
              type="number"
              step="1"
              :model-value="activeKeyframeZ"
              data-kf-input="z"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, updateKeyframeZ)"
              class="h-8 text-xs font-mono"
            />
          </div>
        </div>

        <div
          v-if="(props.selected.type === 'text' || props.selected.type === 'button') && isChannelVisible('style')"
          class="space-y-1"
        >
          <Label class="text-xs text-muted-foreground">{{ t("properties.style.fontSize") }}</Label>
          <div class="flex gap-2">
            <Input
              :model-value="getKeyframePercentageInputValue('fontSize')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframePercentageValue('fontSize', v))"
              class="h-8 min-w-0 flex-1 text-xs font-mono"
              :placeholder="t('properties.animation.fontSizePlaceholder')"
            />
            <label
              class="flex items-center gap-1 text-xs text-muted-foreground"
              :title="t('properties.animation.fontSizePercentHint')"
              ><Switch
                :model-value="isKeyframePercentageValue('fontSize')"
                :disabled="!props.canvasReferenceSize"
                @update:model-value="setKeyframePercentageMode('fontSize', $event)"
              />%</label
            >
          </div>
        </div>

        <div v-if="props.selected.type === 'text' && isChannelVisible('rotation')" class="grid grid-cols-3 gap-2">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.transform.rotateX") }}</span>
            <Input
              type="number"
              :model-value="activeKeyframeProperties.rotateX"
              data-kf-input="rotateX"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframeProperty('rotateX', v))"
              class="h-8 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.transform.rotateY") }}</span>
            <Input
              type="number"
              :model-value="activeKeyframeProperties.rotateY"
              data-kf-input="rotateY"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframeProperty('rotateY', v))"
              class="h-8 text-xs font-mono"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.transform.rotateZ") }}</span>
            <Input
              type="number"
              :model-value="activeKeyframeProperties.rotateZ"
              data-kf-input="rotateZ"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => updateKeyframeProperty('rotateZ', v))"
              class="h-8 text-xs font-mono"
            />
          </div>
        </div>

        <div v-if="props.selected.type === 'text' && isChannelVisible('style')" class="space-y-1">
          <Label class="text-xs text-muted-foreground">{{ t("properties.animation.textColor") }}</Label>
          <div class="flex items-center gap-2">
            <ColorPicker
              :model-value="toHtmlColor(activeKeyframeProperties.color)"
              aria-label="Keyframe text color"
              @update:model-value="value => updateKeyframeColor('color', value)"
            />
            <Input
              :model-value="formatColorHexInput(activeKeyframeProperties.color)"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleColorInputChange(e, v => updateKeyframeProperty('color', v, false))"
              class="h-8 text-xs font-mono"
            />
          </div>
        </div>
        </template>
      </div>
    </div>

    <div
      v-else
      class="rounded-sm border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground"
    >
      {{ t("properties.animation.noClipHint") }}
    </div>
  </div>
</template>
