<script setup lang="ts">
import { isCoordinateField } from "@/core/coordinates";
import { computed, provide, ref, watch } from "vue";
import { numericEditScope } from "@/composables/useNumericScrub";
import { useNumericPreview } from "@/composables/useInspectorPreview";
import ScrubNumberInput from "@/components/ui/scrub-number-input/ScrubNumberInput.vue";
import { useI18n } from "vue-i18n";
import {
  Settings,
  FileText,
  Move,
  Palette,
  Sparkles,
  Layers2
} from "lucide-vue-next";
import { getMinCanvasAlignItems, type CanvasAlignAction, type CanvasAlignTarget } from "@/core/canvasAlign";
import { isClipActiveAtPlayhead } from "@/core/canvasZOrder";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import { useAudioStore } from "@/stores/audio";
import { useSplitTextStore } from "@/stores/splitText";
import EffectProperties from "./effects/EffectProperties.vue";
import { loadEffects } from "@/effects/registry";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { AnyDanmu } from "@/types/danmu";
import type {
  KeyframeInterpolation,
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties
} from "@/types/timeline";
import { VOLUME_STEP } from "@/utils/audio/constants";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
import type { TextAnchor } from "@/core/canvasAnchor";
import {
  resolveBatchEditableTargets,
  resolveBoundResourceClip,
  summarizeBatchClipFields
} from "@/core/batchClipProperties";
import { parseEditableSvgPath, parseViewBox } from "@/core/svgPath";
import { collectProjectFontFamilies } from "@/core/fontFamily";
import { getMinClipDurationMs } from "@/core/timeline";
import { countResourceReferences } from "@/core/timelineGroups";
import { collectParentClipCandidates, diagnoseParentClipLink, isAudioTrackAudible } from "@/core/timelineTracks";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveDanmuAtTime,
  pickKeyframePropertiesForResource
} from "@/core/keyframes";
import {
  resolveBatchEasingTargets,
  summarizeBatchKeyframeEasing,
  type KeyframeEasingPatch
} from "@/core/keyframeChannels";
import AudioClipProperties from "./properties/AudioClipProperties.vue";
import BatchClipProperties from "./properties/BatchClipProperties.vue";
import CameraClipProperties from "./properties/CameraClipProperties.vue";
import PropertiesAnimationTab from "./properties/PropertiesAnimationTab.vue";
import PropertiesIdentityTab from "./properties/PropertiesIdentityTab.vue";
import PropertiesStyleTab from "./properties/PropertiesStyleTab.vue";
import PropertiesTransformTab from "./properties/PropertiesTransformTab.vue";
import KeyframeEasingControls from "./properties/KeyframeEasingControls.vue";
import {
  CANVAS_ALIGN_BUTTONS,
  CANVAS_ALIGN_TARGET_OPTIONS,
  CANVAS_DISTRIBUTE_BUTTONS
} from "./properties/canvasAlignUi";
import {
  convertPercentagePropertyValue,
  isUnsetPropertyValue,
  type AnchorAxis,
  type PercentageField
} from "./properties/propertyInputHelpers";

const { t } = useI18n();

const danmuStore = useDanmuStore();
const timelineStore = useTimelineStore();
const audioStore = useAudioStore();
const splitTextStore = useSplitTextStore();

const selectedClip = computed(() => {
  if (!timelineStore.selectedClipId) return null;
  for (const track of timelineStore.trackLanes) {
    const clip = track.clips.find(c => c.id === timelineStore.selectedClipId);
    if (clip) return clip;
  }
  return null;
});

const boundSelectedClip = computed(() =>
  resolveBoundResourceClip(selectedClip.value, danmuStore.selected?.id, timelineStore.selectedClipIds.length)
);

const selected = computed(() => {
  if (
    timelineStore.selectedClipIds.length > 1 ||
    selectedClip.value?.kind === "group" ||
    selectedClip.value?.kind === "camera"
  ) {
    return null;
  }
  const resource = danmuStore.selected;
  const clip = boundSelectedClip.value;
  return resource && clip
    ? ({ ...resource, ...clip.overrides, id: resource.id, type: resource.type } as AnyDanmu)
    : resource;
});

const effectiveSelection = computed(() => {
  if (!selected.value) return { value: null, error: false };
  const clip = boundSelectedClip.value;
  if (!clip) {
    return { value: resolveDanmuDefaults(selected.value), error: false };
  }
  try {
    return {
      value: resolveDanmuDefaults(
        getEffectiveDanmuAtTime(
          selected.value,
          clip,
          timelineStore.currentTime,
          null,
          timelineStore.canvasReferenceSize ?? undefined
        )
      ),
      error: false
    };
  } catch {
    return { value: resolveDanmuDefaults(selected.value), error: true };
  }
});

const resolvedSelected = computed(() => effectiveSelection.value.value);

// ---- 音频片段检测 ----

const selectedAudioClip = computed(() => {
  if (timelineStore.selectedClipIds.length > 1) return null;
  if (!timelineStore.selectedClipId) return null;
  for (const track of timelineStore.trackLanes) {
    const clip = track.clips.find(c => c.id === timelineStore.selectedClipId);
    if (clip?.kind === "resource" && audioStore.resourceMap.has(clip.resourceId)) {
      return clip;
    }
  }
  return null;
});

const selectedAudioResource = computed(() => {
  if (!selectedAudioClip.value) return null;
  return audioStore.getById(selectedAudioClip.value.resourceId);
});

const audioVolumeDb = computed(() => {
  if (!selectedAudioClip.value) return 0;
  return timelineStore.getEffectiveVolume(selectedAudioClip.value);
});

const audioClipMuted = computed(() => {
  if (!selectedAudioClip.value) return false;
  return timelineStore.isClipMuted(selectedAudioClip.value);
});

const selectedAudioTrackAudible = computed(() => {
  const clip = selectedAudioClip.value;
  if (!clip) return true;
  const track = timelineStore.tracks.find((item) => item.clips.some((c) => c.id === clip.id));
  return track ? isAudioTrackAudible(timelineStore.tracks, track) : true;
});

const updateAudioVolume = (db: number) => {
  if (!selectedAudioClip.value) return;
  timelineStore.updateClipVolume(selectedAudioClip.value.id, Math.round(db / VOLUME_STEP) * VOLUME_STEP);
};

const toggleAudioClipMuted = () => {
  if (!selectedAudioClip.value) return;
  timelineStore.toggleClipMuted(selectedAudioClip.value.id);
};

const canvasAlignTarget = ref<CanvasAlignTarget>("selection");

const canvasAlignableCount = computed(() =>
  timelineStore.isPlaying ? 0 : timelineStore.canvasAlignTargetIds.length
);

const canAlignSingleToCanvas = computed(() =>
  Boolean(
    boundSelectedClip.value &&
      !effectiveSelection.value.error &&
      !timelineStore.isPlaying &&
      timelineStore.canvasAlignTargetIds.includes(boundSelectedClip.value.id)
  )
);

const handleCanvasAlign = (action: CanvasAlignAction, target: CanvasAlignTarget = canvasAlignTarget.value) => {
  timelineStore.alignCanvasSelection(action, target);
};

const batchTargets = computed(() =>
  timelineStore.selectedClipIds.length > 1
    ? resolveBatchEditableTargets(timelineStore.tracks, danmuStore.danmus, timelineStore.selectedClipIds, {
        scopeLocked: timelineStore.effectScopeLocked
      })
    : { editable: [], lockedCount: 0, skippedCount: 0, commonType: null }
);

const batchSummary = computed(() => summarizeBatchClipFields(batchTargets.value.editable));

const batchAnchor = computed(() => {
  const { editable, commonType } = batchTargets.value;
  if (commonType !== "text") return null;
  const anchors = editable.map(({ clip, resource }) => ({
    anchorX: clip.overrides?.anchorX ?? resource.anchorX ?? 0,
    anchorY: clip.overrides?.anchorY ?? resource.anchorY ?? 0
  }));
  const first = anchors[0]!;
  return anchors.every(a => a.anchorX === first.anchorX && a.anchorY === first.anchorY) ? first : null;
});

const updateAnchor = (anchor: Partial<TextAnchor>, keepPosition: boolean) => {
  const clip = boundSelectedClip.value;
  if (clip || timelineStore.selectedClipIds.length > 1) {
    timelineStore.updateTextClipsAnchor(clip ? [clip.id] : timelineStore.selectedClipIds, anchor, { keepPosition });
  } else if (selected.value?.type === "text") {
    danmuStore.updateSelected(anchor);
  }
};

const projectFontFamilies = computed(() => collectProjectFontFamilies(danmuStore.danmus, timelineStore.tracks));

const handleBatchOverrideUpdate = (key: string, value: unknown) => {
  timelineStore.batchUpdateResourceClips(timelineStore.selectedClipIds, {
    overrides: { [key]: value }
  });
};

const handleBatchDurationUpdate = (durationMs: number) => {
  timelineStore.batchUpdateResourceClips(timelineStore.selectedClipIds, {
    duration: durationMs
  });
};

const minClipDurationMs = computed(() => getMinClipDurationMs(timelineStore.fps));
const batchEqualDurationInput = ref(3000);
const batchStaggerStepInput = ref(100);
const markerFilter = ref<"all" | "beat" | "manual">("beat");
const markerStrideInput = ref<number | string>(1);
const markerToleranceInput = ref<number | string>(15);
const markerFitDuration = ref(false);

const unlockedTimingClips = computed(() => {
  if (timelineStore.selectedClipIds.length <= 1 || timelineStore.effectScopeLocked) return [];
  const wanted = new Set(timelineStore.selectedClipIds);
  const result: TimelineClip[] = [];
  for (const lane of timelineStore.trackLanes) {
    if (timelineStore.isTrackLocked(lane.id)) continue;
    for (const clip of lane.clips) {
      if (wanted.has(clip.id)) result.push(clip);
    }
  }
  return result;
});

const unlockedTimingClipCount = computed(() => unlockedTimingClips.value.length);
const unlockedDurationClipCount = computed(
  () => unlockedTimingClips.value.filter(clip => clip.kind !== "group").length
);

watch(
  () => timelineStore.selectedClipIds.join(","),
  () => {
    const firstNonGroup = unlockedTimingClips.value.find(clip => clip.kind !== "group");
    if (firstNonGroup) {
      batchEqualDurationInput.value = firstNonGroup.duration;
    }
  }
);

const handleBatchAlignPlayhead = () => {
  timelineStore.alignClipsStartToPlayhead(timelineStore.selectedClipIds);
};

const handleBatchEqualDuration = () => {
  const clamped = Math.max(minClipDurationMs.value, batchEqualDurationInput.value);
  batchEqualDurationInput.value = clamped;
  timelineStore.setClipsEqualDuration(timelineStore.selectedClipIds, clamped);
};

const handleBatchStagger = () => {
  timelineStore.staggerClips(timelineStore.selectedClipIds, batchStaggerStepInput.value);
};

const handleArrangeToMarkers = () => {
  const stride = Math.max(1, Math.floor(Number(markerStrideInput.value) || 1));
  markerStrideInput.value = stride;
  timelineStore.arrangeClipsToMarkers(timelineStore.selectedClipIds, {
    markerFilter: markerFilter.value,
    stride,
    from: "fromFirstClip",
    fitDurationToNextMarker: markerFitDuration.value
  });
};

const handleQuantizeToMarkers = () => {
  const tolerance = Math.max(0, Number(markerToleranceInput.value) || 0);
  markerToleranceInput.value = tolerance;
  timelineStore.quantizeClipsToMarkers(timelineStore.selectedClipIds, {
    markerFilter: markerFilter.value,
    toleranceMs: tolerance
  });
};

const sharedResourceRefCount = computed(() =>
  selected.value ? countResourceReferences(timelineStore.rootTracks, selected.value.id) : 0
);

const editMasterResource = () => {
  const resourceId = selected.value?.id;
  if (!resourceId) return;
  timelineStore.setSelectedClip(null);
  danmuStore.select(resourceId);
};

const syncUnlockedInstances = () => {
  if (boundSelectedClip.value) {
    timelineStore.syncClipStyleToUnlockedInstances(boundSelectedClip.value.id);
  } else if (selected.value) {
    timelineStore.clearUnlockedStyleOverrides(selected.value.id);
  }
};

const selectedGroup = computed(() => (selectedClip.value?.kind === "group" ? selectedClip.value : null));
const selectedCameraClip = computed(() =>
  timelineStore.selectedClipIds.length <= 1 && selectedClip.value?.kind === "camera" ? selectedClip.value : null
);
const cameraTargetCandidates = computed(() =>
  timelineStore.trackLanes
    .flatMap(track => track.clips)
    .filter((clip): clip is Extract<typeof clip, { kind: "resource" }> => {
      if (clip.kind !== "resource" || clip.parentClipId) return false;
      return danmuStore.danmus.some(item => item.id === clip.resourceId && item.type === "text");
    })
    .map(clip => {
      const res = danmuStore.danmus.find(item => item.id === clip.resourceId);
      const label = clip.name || (res?.type === "text" ? res.content : undefined) || res?.name || clip.id;
      return { id: clip.id, label };
    })
);
const effectiveClipZ = computed(() => {
  const clip = boundSelectedClip.value;
  if (!clip) return 0;
  const localTimeMs = clampKeyframeTime(timelineStore.currentTime - clip.startTime, clip.duration);
  return Number(evaluateClipZAtTime(clip, localTimeMs).toFixed(4));
});

const updateClip3d = (patch: { threeD?: boolean; billboard?: boolean; z?: number }) => {
  const clip = boundSelectedClip.value;
  if (!clip) return;
  if (patch.threeD !== undefined || patch.billboard !== undefined) {
    timelineStore.updateClip(clip.id, {
      ...(patch.threeD !== undefined ? { threeD: patch.threeD } : {}),
      ...(patch.billboard !== undefined ? { billboard: patch.billboard } : {})
    });
  }
  if (patch.z !== undefined) timelineStore.editDepthAtPlayhead(clip.id, patch.z);
};

const parentCandidates = computed(() => {
  const clip = boundSelectedClip.value;
  if (!clip) return [];
  return collectParentClipCandidates(timelineStore.rootTracks, danmuStore.danmus, clip.id, clip.parentClipId);
});

const parentDiagnosis = computed(() => {
  const clip = boundSelectedClip.value;
  if (!clip || !clip.parentClipId) return null;
  return diagnoseParentClipLink(timelineStore.rootTracks, clip.id, danmuStore.danmus);
});

const locateParentClip = () => {
  const clip = boundSelectedClip.value;
  if (clip?.parentClipId) {
    timelineStore.locateAndSelectClip(clip.parentClipId);
  }
};

const updateParentClip = (parentClipId: string | undefined) => {
  const clip = boundSelectedClip.value;
  if (!clip) return;
  timelineStore.updateClip(clip.id, { parentClipId });
};

const isSelectedTrackLocked = computed(() => {
  const activeClip = selectedGroup.value ?? selectedCameraClip.value ?? selectedAudioClip.value ?? boundSelectedClip.value;
  return activeClip ? timelineStore.effectScopeLocked || timelineStore.isTrackLocked(activeClip.trackId) : false;
});

const updateGroupStart = (value: string | number) => {
  const startTime = Number(value);
  if (selectedGroup.value && Number.isFinite(startTime)) {
    timelineStore.updateClip(selectedGroup.value.id, { startTime });
  }
};

type PropertyTabId = "identity" | "transform" | "style" | "animation" | "effects";

const activeTab = ref<PropertyTabId>("identity");
const previewGroup = useNumericPreview(() => [{ clip: selectedGroup.value }]);
provide(numericEditScope, () => [
  activeTab.value, danmuStore.selectedId, timelineStore.activeGroupPath.join("/"), timelineStore.selectedClipIds.join(","),
  timelineStore.selectedKeyframeId, timelineStore.selectedKeyframeChannel, timelineStore.autoKeyframe,
  timelineStore.isPlaying ? null : timelineStore.currentTime, isSelectedTrackLocked.value, batchTargets.value.lockedCount
]);

const propertyTabs = computed(
  () =>
    [
      {
        id: "identity",
        label: t("properties.tabs.identity.label"),
        title: t("properties.tabs.identity.title"),
        icon: FileText
      },
      {
        id: "transform",
        label: t("properties.tabs.transform.label"),
        title: t("properties.tabs.transform.title"),
        icon: Move
      },
      { id: "style", label: t("properties.tabs.style.label"), title: t("properties.tabs.style.title"), icon: Palette },
      {
        id: "animation",
        label: t("properties.tabs.animation.label"),
        title: t("properties.tabs.animation.title"),
        icon: Sparkles
      },
      ...(boundSelectedClip.value
        ? ([{ id: "effects", label: t("effects.title"), title: t("effects.applied"), icon: Layers2 }] as const)
        : [])
    ] as const
);

watch(
  () => boundSelectedClip.value?.effects?.map(effect => effect.id) ?? [],
  (ids, previous) => {
    if (ids.some(id => !previous.includes(id))) activeTab.value = "effects";
    if (activeTab.value === "effects" && !boundSelectedClip.value) activeTab.value = "identity";
  }
);

watch(activeTab, tab => {
  if (tab === "effects") void loadEffects();
});

watch(boundSelectedClip, clip => {
  if (clip && activeTab.value === "animation" && !timelineStore.selectedKeyframeId) {
    timelineStore.setSelectedKeyframe(BASE_KEYFRAME_ID);
  }
});

watch(
  () => timelineStore.selectedKeyframeChannel,
  channel => {
    if (!channel || !boundSelectedClip.value) return;
    activeTab.value = channel === "effects" ? "effects" : "animation";
  },
  { immediate: true }
);

const batchEditableKeyframeCount = computed(
  () =>
    resolveBatchEasingTargets(timelineStore.tracks, timelineStore.selectedKeyframeKeys, {
      scopeLocked: timelineStore.effectScopeLocked
    }).editable.length
);

const batchKeyframeEasingResolution = computed(() =>
  resolveBatchEasingTargets(timelineStore.tracks, timelineStore.selectedKeyframeKeys, {
    scopeLocked: timelineStore.effectScopeLocked
  })
);
const batchKeyframeEasingSummary = computed(() =>
  summarizeBatchKeyframeEasing(batchKeyframeEasingResolution.value.editable)
);
const batchKeyframeClipCount = computed(
  () => new Set(timelineStore.selectedKeyframeKeys.map(item => item.clipId)).size
);

watch(batchEditableKeyframeCount, (count, previous = 0) => {
  if (count > 1 && previous <= 1 && boundSelectedClip.value) {
    activeTab.value = "animation";
  }
});

const handleSelectChannel = (channel: PropertyKeyframeChannelId | null) => {
  timelineStore.setSelectedKeyframeChannel(channel);
};

const handleRemoveChannelKeyframe = (clipId: string, keyframeId: string, channel: PropertyKeyframeChannelId) => {
  timelineStore.removeChannelKeyframe(clipId, keyframeId, channel);
};

const handleSelectKeyframe = (keyframeId: string, absoluteTimeMs?: number) => {
  if (boundSelectedClip.value) {
    timelineStore.setSelectedClip(boundSelectedClip.value.id);
    if (absoluteTimeMs !== undefined) {
      timelineStore.setCurrentTime(absoluteTimeMs);
    }
  }
  timelineStore.setSelectedKeyframe(keyframeId);
  activeTab.value = "animation";
};

const handleAddKeyframe = (clipId: string, snapshot: TimelineKeyframe) => {
  const keyframe = timelineStore.addClipKeyframe(clipId, snapshot);
  if (keyframe) {
    activeTab.value = "animation";
  }
};

const handleRemoveKeyframe = (clipId: string, keyframeId: string) => {
  timelineStore.removeClipKeyframe(clipId, keyframeId);
};

const handleUpdateKeyframe = (
  clipId: string,
  keyframeId: string,
  patch: {
    timeMs?: number;
    properties?: TimelineKeyframeProperties;
    interpolation?: KeyframeInterpolation;
    easing?: string;
  }
) => {
  timelineStore.updateClipKeyframe(clipId, keyframeId, patch);
};

const handleBatchUpdateEasing = (patch: KeyframeEasingPatch) => {
  timelineStore.batchUpdateKeyframesEasing(timelineStore.selectedKeyframeKeys, patch);
};

const canEditPathNodes = computed(() => {
  const clip = selectedClip.value;
  const res = resolvedSelected.value;
  if (!clip || clip.kind !== "resource" || !res || res.type !== "path") return false;
  if (clip.parentClipId || (timelineStore.cameraPreviewEnabled && clip.threeD)) return false;
  if (timelineStore.isTrackLocked(clip.trackId) || timelineStore.isPlaying) return false;
  if (!isClipActiveAtPlayhead(clip, timelineStore.currentTime)) {
    return false;
  }
  const onVisibleLane = timelineStore.trackLanes.some(
    track => track.visible && track.clips.some(item => item.id === clip.id)
  );
  if (!onVisibleLane) return false;
  return parseEditableSvgPath(res.d ?? "").nodes.length > 0;
});

const isPathNodeEditing = computed(() =>
  Boolean(selectedClip.value && timelineStore.pathNodeEditClipId === selectedClip.value.id)
);

const togglePathNodeEdit = () => {
  if (!selectedClip.value || !canEditPathNodes.value) {
    timelineStore.setPathNodeEditClip(null);
    return;
  }
  timelineStore.setPathNodeEditClip(isPathNodeEditing.value ? null : selectedClip.value.id);
};

const openSplitTextDialog = () => {
  if (boundSelectedClip.value?.kind === "resource") splitTextStore.open(boundSelectedClip.value.id);
};

const updateResourceFields = (fields: Record<string, unknown>) => {
  const clip = boundSelectedClip.value;
  if (clip) {
    if (timelineStore.isTrackLocked(clip.trackId)) return;
    const nextOverrides = { ...clip.overrides } as Record<string, unknown>;
    const resourceClearPatch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) {
        delete nextOverrides[key];
        resourceClearPatch[key] = undefined;
      } else {
        nextOverrides[key] = value;
      }
    }
    if (Object.keys(resourceClearPatch).length > 0) {
      const resourceRefCount = countResourceReferences(timelineStore.rootTracks, clip.resourceId);
      if (resourceRefCount <= 1) {
        danmuStore.updateDanmu(clip.resourceId, resourceClearPatch as Partial<AnyDanmu>);
      }
    }
    timelineStore.updateClip(clip.id, {
      overrides: Object.keys(nextOverrides).length > 0 ? (nextOverrides as Partial<AnyDanmu>) : undefined
    });
  } else {
    danmuStore.updateSelected(fields as Partial<AnyDanmu>);
  }
};

const updateResourceField = (key: string, value: unknown) => {
  updateResourceFields({ [key]: value });
};

const tryAutoKeyframeProperty = (key: string, value: unknown) => {
  const resource = selected.value;
  const clip = boundSelectedClip.value;
  if (!timelineStore.autoKeyframe || !resource || !clip || timelineStore.isTrackLocked(clip.trackId)) {
    return false;
  }

  const properties = pickKeyframePropertiesForResource(resource, { [key]: value } as Partial<AnyDanmu>);
  if (Object.keys(properties).length === 0) return false;

  const rawLocalTimeMs = timelineStore.currentTime - clip.startTime;
  const localTimeMs = clampKeyframeTime(rawLocalTimeMs, clip.duration);
  if (rawLocalTimeMs < 0 || rawLocalTimeMs > clip.duration || localTimeMs === getBaseKeyframeTimeMs(clip)) return false;

  timelineStore.upsertClipKeyframeAtTime(clip.id, localTimeMs, properties);
  return true;
};

const updateField = (key: string, value: unknown, asNumber = false) => {
  let nextValue = value;
  if (asNumber) {
    const parsed = Number.parseFloat(String(value));
    if (Number.isNaN(parsed)) return;
    nextValue = parsed;
  }

  if (tryAutoKeyframeProperty(key, nextValue)) return;
  updateResourceField(key, nextValue);
};

const updateDuration = (value: string | number) => {
  const durationMs = Number(value);
  if (!Number.isFinite(durationMs)) return;

  const nextDuration = Math.max(0, durationMs);
  if (boundSelectedClip.value) {
    if (timelineStore.isTrackLocked(boundSelectedClip.value.trackId)) return;
    timelineStore.updateClip(boundSelectedClip.value.id, { duration: nextDuration });
  } else {
    danmuStore.updateSelected({ durationMs: nextDuration } as Partial<AnyDanmu>);
  }
};

const anchorPercentageMode = ref<Record<AnchorAxis, boolean>>({ x: true, y: true });
const updateAnchorPercentageMode = (axis: AnchorAxis, enabled: boolean) => {
  anchorPercentageMode.value[axis] = enabled;
};
const percentageModeOverrides = ref<Record<string, boolean>>({});

const getPercentageModeKey = (field: PercentageField) => `${selected.value?.id ?? "none"}:${field}`;

const getRawPercentageValue = (field: PercentageField) =>
  (resolvedSelected.value as unknown as Record<string, unknown> | null)?.[field];

const getPercentageInputValue = (field: PercentageField): string | number | undefined => {
  const rawValue = getRawPercentageValue(field);
  if (field === "fontSize" && isUnsetPropertyValue(rawValue)) return "";
  const value = isUnsetPropertyValue(rawValue)
    ? (resolvedSelected.value as unknown as Record<string, unknown> | null)?.[field]
    : rawValue;
  return typeof value === "string" || typeof value === "number" ? value : undefined;
};

const isPercentageValue = (field: PercentageField) => {
  if (isCoordinateField(field)) return true;
  const override = percentageModeOverrides.value[getPercentageModeKey(field)];
  if (override !== undefined) return override;

  const value = getRawPercentageValue(field);
  if (isUnsetPropertyValue(value)) return true;
  return typeof value === "string" && value.trim().endsWith("%");
};

// BAS sizes an unspecified path from its viewBox. Preserve the blank input until a real edit.
const pathDimension = (field: "width" | "height") => {
  const path = resolvedSelected.value;
  const box = path?.type === "path" && parseViewBox(path.viewBox);
  if (!box || !isUnsetPropertyValue(getRawPercentageValue(field))) return;
  const reference = timelineStore.canvasReferenceSize;
  const other = field === "width" ? "height" : "width";
  const otherValue = getRawPercentageValue(other);
  const pixels = isUnsetPropertyValue(otherValue)
    ? Math.trunc(box[2])
    : Number(convertPercentagePropertyValue(other, otherValue, false, reference)) * (other === "height" ? box[2] / box[3] : 1);
  const size = field === "width" ? pixels : pixels * box[3] / box[2];
  const converted = convertPercentagePropertyValue(field, size, isPercentageValue(field), reference);
  return typeof converted === "string" || typeof converted === "number" ? converted : undefined;
};

const updatePercentageValue = (field: PercentageField, value: string | number) => {
  const numericValue = Number.parseFloat(String(value));
  if (!Number.isFinite(numericValue)) return;

  updateField(field, isPercentageValue(field) ? `${numericValue}%` : numericValue);
};

const setPercentageMode = (field: PercentageField, enabled: boolean) => {
  const value = convertPercentagePropertyValue(
    field,
    getPercentageInputValue(field) ?? (field === "width" || field === "height" ? pathDimension(field) : undefined),
    enabled,
    timelineStore.canvasReferenceSize
  );
  if (value !== null) updateField(field, value);
};
</script>

<template>
  <div class="panel workbench-panel h-full w-full overflow-hidden flex flex-col text-sm" data-ui="properties-panel">
    <!-- 头部 -->
    <div
      class="panel-heading flex items-center px-3 font-semibold text-foreground justify-between shrink-0 bg-background"
    >
      <div class="flex items-center gap-2">
        <span>{{ t("properties.title") }}</span>
      </div>
      <Settings class="size-4 text-muted-foreground" />
    </div>

    <!-- 多选分组模式 -->
    <div v-if="timelineStore.selectedClipIds.length > 1" class="flex-1 overflow-y-auto p-3 space-y-3">
      <p class="font-medium">{{ t("groups.selection", { n: timelineStore.selectedClipIds.length }) }}</p>

      <div
        v-if="timelineStore.selectedKeyframeKeys.length > 0"
        class="space-y-2 border-t border-border/70 pt-3"
        data-ui="batch-keyframe-controls"
      >
        <div class="flex items-center justify-between gap-2">
          <Label class="text-xs font-medium text-muted-foreground">
            {{
              t("properties.animation.batchSelectedSummary", {
                count: batchKeyframeEasingSummary.editableCount,
                clips: batchKeyframeClipCount
              })
            }}
          </Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="h-6 px-2 text-[11px]"
            :aria-label="t('properties.animation.removeSelectedKeyframes')"
            :title="t('properties.animation.removeSelectedKeyframes')"
            @click="timelineStore.removeSelectedKeyframes()"
          >
            {{ t("common.delete") }}
          </Button>
        </div>
        <p
          v-if="batchKeyframeEasingResolution.lockedCount > 0 || batchKeyframeEasingResolution.skippedBaseCount > 0"
          class="text-[11px] text-muted-foreground"
          data-ui="batch-keyframe-skip-summary"
        >
          {{
            t("properties.animation.batchSkipSummary", {
              locked: batchKeyframeEasingResolution.lockedCount,
              base: batchKeyframeEasingResolution.skippedBaseCount
            })
          }}
        </p>
        <KeyframeEasingControls
          v-if="batchKeyframeEasingSummary.editableCount > 0"
          :interpolation="
            batchKeyframeEasingSummary.isMixed
              ? undefined
              : batchKeyframeEasingSummary.mode === 'step'
                ? 'step'
                : 'linear'
          "
          :easing="
            batchKeyframeEasingSummary.isMixed ||
            batchKeyframeEasingSummary.mode === 'step' ||
            batchKeyframeEasingSummary.mode === 'linear'
              ? undefined
              : (batchKeyframeEasingSummary.canonicalEasing ?? undefined)
          "
          :is-mixed="batchKeyframeEasingSummary.isMixed"
          :mixed-placeholder="t('properties.batch.mixed')"
          :cubic-bezier="batchKeyframeEasingSummary.cubicBezier"
          :steps="batchKeyframeEasingSummary.steps"
          :quick-curve-id="batchKeyframeEasingSummary.quickCurveId"
          select-id="batch-keyframe-easing-select"
          @update="handleBatchUpdateEasing"
        />
        <p v-else class="text-xs text-muted-foreground" data-ui="batch-keyframe-no-editable">
          {{ t("properties.animation.batchNoEditable") }}
        </p>
      </div>

      <div class="space-y-2 border-t border-border/70 pt-3" data-ui="canvas-align-controls">
        <div class="flex items-center justify-between gap-2">
          <Label class="text-xs font-medium text-muted-foreground">{{ t("properties.align.title") }}</Label>
          <div
            class="inline-grid grid-cols-2 gap-0.5 rounded-sm border border-border bg-surface p-0.5 shrink-0"
            role="group"
            :aria-label="t('properties.align.targetLabel')"
            data-ui="canvas-align-target-toggle"
          >
            <button
              v-for="option in CANVAS_ALIGN_TARGET_OPTIONS"
              :key="option.value"
              type="button"
              class="h-5 rounded-[3px] px-1.5 text-[11px] font-medium transition-colors"
              :class="
                canvasAlignTarget === option.value
                  ? 'bg-secondary text-secondary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              "
              :aria-pressed="canvasAlignTarget === option.value"
              :data-ui="`canvas-align-target-${option.value}`"
              @click="canvasAlignTarget = option.value"
            >
              {{ t(option.labelKey) }}
            </button>
          </div>
        </div>
        <div class="grid grid-cols-6 gap-1">
          <Button
            v-for="item in CANVAS_ALIGN_BUTTONS"
            :key="item.action"
            type="button"
            variant="outline"
            size="icon"
            class="h-7 w-full"
            :data-ui="`canvas-${item.action}`"
            :title="t(item.labelKey)"
            :aria-label="t(item.labelKey)"
            :disabled="canvasAlignableCount < getMinCanvasAlignItems(item.action, canvasAlignTarget)"
            @click="handleCanvasAlign(item.action)"
          >
            <component :is="item.icon" class="size-3.5" />
          </Button>
        </div>
        <div class="grid grid-cols-2 gap-1">
          <Button
            v-for="item in CANVAS_DISTRIBUTE_BUTTONS"
            :key="item.action"
            type="button"
            variant="outline"
            size="icon"
            class="h-7 w-full"
            :data-ui="`canvas-${item.action}`"
            :title="t(item.labelKey)"
            :aria-label="t(item.labelKey)"
            :disabled="canvasAlignableCount < getMinCanvasAlignItems(item.action, canvasAlignTarget)"
            @click="handleCanvasAlign(item.action, 'selection')"
          >
            <component :is="item.icon" class="size-3.5" />
          </Button>
        </div>
      </div>

      <div class="space-y-2 border-t border-border/70 pt-3" data-ui="batch-timing-controls">
        <Label class="text-xs font-medium text-muted-foreground">{{ t("properties.timing.title") }}</Label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-7 w-full text-xs"
          data-ui="batch-align-playhead"
          :disabled="unlockedTimingClipCount === 0"
          @click="handleBatchAlignPlayhead"
        >
          {{ t("properties.timing.alignPlayhead") }}
        </Button>
        <ScrubNumberInput
          v-slot="{ submit }"
          field="equalDuration"
          :model-value="batchEqualDurationInput"
          :disabled="unlockedDurationClipCount === 0"
          :min="minClipDurationMs"
          :step="100"
          :aria-label="t('properties.timing.durationLabel')"
          data-ui="batch-equal-duration-input"
          @commit="v => batchEqualDurationInput = v"
          @submit="handleBatchEqualDuration"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="h-7 shrink-0 px-2.5 text-xs"
            data-ui="batch-equal-duration-apply"
            :disabled="unlockedDurationClipCount === 0"
            @pointerdown.prevent
            @click="submit"
          >
            {{ t("properties.timing.equalDuration") }}
          </Button>
        </ScrubNumberInput>
        <ScrubNumberInput
          v-slot="{ submit }"
          field="staggerStep"
          :model-value="batchStaggerStepInput"
          :disabled="unlockedTimingClipCount < 2"
          :min="0"
          :step="50"
          :aria-label="t('properties.timing.staggerStepLabel')"
          data-ui="batch-stagger-step-input"
          @commit="v => batchStaggerStepInput = v"
          @submit="handleBatchStagger"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="h-7 shrink-0 px-2.5 text-xs"
            data-ui="batch-stagger-apply"
            :disabled="unlockedTimingClipCount < 2"
            @pointerdown.prevent
            @click="submit"
          >
            {{ t("properties.timing.stagger") }}
          </Button>
        </ScrubNumberInput>
        <div class="space-y-1.5 rounded-sm border border-border/70 bg-surface/50 p-1.5" data-ui="marker-choreography-controls">
          <Label class="text-[11px] font-medium text-muted-foreground">{{ t("properties.timing.markerTitle") }}</Label>
          <div class="grid grid-cols-3 gap-0.5 rounded-sm border border-border bg-surface p-0.5" role="group" :aria-label="t('properties.timing.markerFilter')">
            <button
              v-for="option in ['all', 'beat', 'manual'] as const"
              :key="option"
              type="button"
              class="h-6 rounded-[3px] px-1 text-[11px] font-medium"
              :class="markerFilter === option ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent'"
              :aria-pressed="markerFilter === option"
              @click="markerFilter = option"
            >
              {{ t(`properties.timing.marker${option === 'all' ? 'All' : option === 'beat' ? 'Beat' : 'Manual'}`) }}
            </button>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <Input
              v-model="markerStrideInput"
              type="number"
              min="1"
              step="1"
              :aria-label="t('properties.timing.markerStrideLabel')"
              class="h-7 min-w-0 px-2 font-mono text-xs tabular-nums"
              data-ui="marker-stride-input"
            />
            <Input
              v-model="markerToleranceInput"
              type="number"
              min="0"
              step="1"
              :aria-label="t('properties.timing.markerToleranceLabel')"
              class="h-7 min-w-0 px-2 font-mono text-xs tabular-nums"
              data-ui="marker-tolerance-input"
            />
          </div>
          <label class="flex items-center gap-2 text-[11px] text-muted-foreground">
            <Switch v-model:checked="markerFitDuration" class="scale-75 origin-left" />
            <span>{{ t("properties.timing.markerFitDuration") }}</span>
          </label>
          <div class="grid grid-cols-2 gap-1">
            <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-[11px]" data-ui="marker-arrange" :disabled="unlockedTimingClipCount === 0" @click="handleArrangeToMarkers">
              {{ t("properties.timing.markerArrange") }}
            </Button>
            <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-[11px]" data-ui="marker-quantize" :disabled="unlockedTimingClipCount === 0" @click="handleQuantizeToMarkers">
              {{ t("properties.timing.markerQuantize") }}
            </Button>
          </div>
        </div>
      </div>

      <div class="space-y-2 border-t border-border/70 pt-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="!timelineStore.canCreateGroup()"
          @click="timelineStore.createGroup()"
        >
          {{ t("groups.create") }}
        </Button>
      </div>

      <BatchClipProperties
        v-if="batchTargets.editable.length > 0 || batchTargets.lockedCount > 0"
        :editable-count="batchTargets.editable.length"
        :targets="batchTargets.editable"
        :locked-count="batchTargets.lockedCount"
        :total-count="timelineStore.selectedClipIds.length"
        :summary="batchSummary"
        :anchor="batchAnchor"
        @update-anchor="updateAnchor"
        :has-canvas-reference-size="Boolean(timelineStore.canvasReferenceSize)"
        :canvas-reference-size="timelineStore.canvasReferenceSize"
        :used-font-families="projectFontFamilies"
        @update-override="handleBatchOverrideUpdate"
        @update-duration="handleBatchDurationUpdate"
      />
    </div>

    <!-- 分组属性模式 -->
    <div v-else-if="selectedGroup" class="flex-1 overflow-y-auto p-3 space-y-4" data-ui="group-properties">
      <div class="space-y-2">
        <Label for="group-name">{{ t("groups.name") }}</Label>
        <Input
          id="group-name"
          :model-value="selectedGroup.name"
          :disabled="isSelectedTrackLocked"
          @update:model-value="value => timelineStore.updateClip(selectedGroup!.id, { name: String(value) })"
        />
      </div>
      <div class="space-y-2">
        <ScrubNumberInput
          id="group-start"
          field="startTime"
          :label="t('groups.start')"
          :min="0"
          :precision="1"
          :model-value="selectedGroup.startTime"
          :disabled="isSelectedTrackLocked"
          @preview="v => previewGroup('startTime', v)"
          @commit="updateGroupStart"
        />
      </div>
      <div class="space-y-2">
        <Label>{{ t("groups.duration") }}</Label>
        <p class="font-mono">{{ (selectedGroup.duration / 1000).toFixed(3) }} s</p>
        <p class="text-xs text-muted-foreground">{{ t("groups.durationHint") }}</p>
      </div>
      <div class="flex items-center justify-between border-t border-border/70 pt-3">
        <div class="space-y-0.5 pr-2">
          <Label>{{ t("camera.group.passthrough") }}</Label>
          <p class="text-xs text-muted-foreground">{{ t("camera.group.passthroughHint") }}</p>
        </div>
        <Switch
          :model-value="selectedGroup.cameraPassthrough !== false"
          :disabled="isSelectedTrackLocked"
          @update:model-value="v => timelineStore.updateClip(selectedGroup!.id, { cameraPassthrough: Boolean(v) })"
        />
      </div>
      <Button type="button" variant="outline" size="sm" @click="timelineStore.enterGroup(selectedGroup.id)">
        {{ t("groups.enter") }}
      </Button>
    </div>

    <!-- 摄像机片段属性模式 -->
    <CameraClipProperties
      v-else-if="selectedCameraClip"
      :clip="selectedCameraClip"
      :selected-keyframe-id="timelineStore.selectedKeyframeId"
      :selected-keyframe-keys="timelineStore.selectedKeyframeKeys"
      :current-time-ms="timelineStore.currentTime"
      :auto-keyframe="timelineStore.autoKeyframe"
      :locked="isSelectedTrackLocked || timelineStore.effectScopeLocked"
      :target-candidates="cameraTargetCandidates"
    />

    <!-- 常规弹幕资源编辑模式 -->
    <div v-else-if="selected" class="flex-1 min-h-0 flex overflow-hidden">
      <div class="min-w-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-hidden p-3">
        <div
          v-if="sharedResourceRefCount > 1"
          class="mb-3 flex flex-wrap items-center justify-between gap-1.5 rounded-sm border border-border/70 bg-surface px-2.5 py-1.5"
          data-ui="shared-resource-context"
        >
          <span class="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
            {{
              boundSelectedClip
                ? t("properties.context.instanceMode", { count: sharedResourceRefCount })
                : t("properties.context.masterMode", { count: sharedResourceRefCount })
            }}
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            <Button
              v-if="boundSelectedClip"
              type="button"
              variant="outline"
              size="sm"
              class="h-6 px-2 text-[11px]"
              data-ui="edit-master-resource"
              @click="editMasterResource"
            >
              {{ t("properties.context.editMaster") }}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-6 px-2 text-[11px]"
              :data-ui="boundSelectedClip ? 'sync-unlocked-instances' : 'sync-master-unlocked-instances'"
              @click="syncUnlockedInstances"
            >
              {{ t("properties.context.syncUnlocked") }}
            </Button>
          </div>
        </div>

        <section
          v-if="activeTab === 'effects' && boundSelectedClip"
          id="properties-tab-effects"
          role="tabpanel"
        >
          <h3 class="text-xs font-semibold text-foreground">{{ t("effects.applied") }}</h3>
          <p v-if="!boundSelectedClip.effects?.length" class="mt-2 text-xs text-muted-foreground">
            {{ t("effects.noEffects") }}
          </p>
          <ol v-else class="divide-y divide-divider">
            <EffectProperties
              v-for="(effect, index) in boundSelectedClip.effects"
              :key="effect.id"
              :clip-id="boundSelectedClip.id"
              :effect="effect"
              :first="index === 0"
              :last="index === boundSelectedClip.effects.length - 1"
              :locked="!timelineStore.getEffectTarget(boundSelectedClip.id)"
            />
          </ol>
        </section>

        <p v-if="effectiveSelection.error" role="alert" class="mb-3 text-xs text-destructive">
          无法获取混合单位的参照尺寸，当前值不可编辑。
        </p>

        <PropertiesIdentityTab
          v-show="activeTab === 'identity'"
          :selected="selected"
          :resolved-selected="resolvedSelected"
          :selected-clip="boundSelectedClip"
          :parent-candidates="parentCandidates"
          :parent-diagnosis="parentDiagnosis"
          :current-time-ms="timelineStore.currentTime"
          :path-node-editing="isPathNodeEditing"
          :can-edit-path-nodes="canEditPathNodes"
          :locked="isSelectedTrackLocked"
          :inert="effectiveSelection.error"
          @update-field="updateField"
          @update-resource-field="updateResourceField"
          @update-resource-fields="updateResourceFields"
          @update-parent-clip="updateParentClip"
          @locate-parent="locateParentClip"
          @toggle-path-node-edit="togglePathNodeEdit"
          @open-split-text="openSplitTextDialog"
        />

        <PropertiesTransformTab
          v-show="activeTab === 'transform'"
          :locked="isSelectedTrackLocked"
          :selected="selected"
          :resolved-selected="resolvedSelected"
          :selected-clip="boundSelectedClip"
          :can-align-to-canvas="canAlignSingleToCanvas"
          :effective-z="effectiveClipZ"
          :anchor-percentage-mode="anchorPercentageMode"
          :get-percentage-input-value="getPercentageInputValue"
          :inert="effectiveSelection.error"
          @update-field="updateField"
          @update-anchor="updateAnchor"
          @update-clip-3d="updateClip3d"
          @update-percentage-value="updatePercentageValue"
          @update-anchor-percentage-mode="updateAnchorPercentageMode"
          @align-to-canvas="action => handleCanvasAlign(action, 'canvas')"
        />

        <PropertiesStyleTab
          v-show="activeTab === 'style'"
          :selected="selected"
          :resolved-selected="resolvedSelected"
          :selected-clip="boundSelectedClip"
          :has-canvas-reference-size="Boolean(timelineStore.canvasReferenceSize)"
          :used-font-families="projectFontFamilies"
          :locked="isSelectedTrackLocked"
          :get-percentage-input-value="getPercentageInputValue"
          :path-dimension="pathDimension"
          :is-percentage-value="isPercentageValue"
          :inert="effectiveSelection.error"
          @update-field="updateField"
          @update-resource-field="updateResourceField"
          @update-duration="updateDuration"
          @update-percentage-value="updatePercentageValue"
          @set-percentage-mode="setPercentageMode"
        />

        <PropertiesAnimationTab
          v-show="activeTab === 'animation'"
          :locked="isSelectedTrackLocked"
          :selected="selected"
          :resolved-selected="resolvedSelected"
          :selected-clip="boundSelectedClip"
          :selected-keyframe-id="timelineStore.selectedKeyframeId"
          :selected-channel="timelineStore.selectedKeyframeChannel"
          :selected-keyframe-keys="timelineStore.selectedKeyframeKeys"
          :current-time-ms="timelineStore.currentTime"
          :auto-keyframe="timelineStore.autoKeyframe"
          :canvas-reference-size="timelineStore.canvasReferenceSize"
          @set-auto-keyframe="timelineStore.setAutoKeyframe"
          @select-keyframe="handleSelectKeyframe"
          @select-channel="handleSelectChannel"
          @add-keyframe="handleAddKeyframe"
          @remove-keyframe="handleRemoveKeyframe"
          @remove-channel-keyframe="handleRemoveChannelKeyframe"
          @update-keyframe="handleUpdateKeyframe"
          @batch-update-easing="handleBatchUpdateEasing"
          @update-resource-field="updateResourceField"
        />
      </div>

      <div
        class="w-12 shrink-0 border-l border-divider bg-workspace p-1 flex flex-col items-center gap-1"
        role="tablist"
        :aria-label="t('properties.tabs.ariaLabel')"
      >
        <button
          v-for="tab in propertyTabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          :aria-controls="`properties-tab-${tab.id}`"
          :title="tab.title"
          class="group flex h-11 w-full flex-col items-center justify-center gap-1 rounded-sm border text-[11px] leading-none transition-colors"
          :class="
            activeTab === tab.id
              ? 'border-primary/50 bg-primary/10 text-primary'
              : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
          "
          @click="activeTab = tab.id"
        >
          <component :is="tab.icon" class="size-4 shrink-0" />
          <span class="max-w-full truncate">{{ tab.label }}</span>
        </button>
      </div>
    </div>

    <!-- 音频片段编辑模式 -->
    <AudioClipProperties
      v-else-if="selectedAudioClip"
      :key="selectedAudioClip.id"
      :locked="isSelectedTrackLocked || timelineStore.effectScopeLocked"
      :fps="timelineStore.fps"
      :min-duration-ms="minClipDurationMs"
      :clip="selectedAudioClip"
      :resource="selectedAudioResource"
      :volume-db="audioVolumeDb"
      :muted="audioClipMuted"
      :track-audible="selectedAudioTrackAudible"
      @update-volume="updateAudioVolume"
      @toggle-mute="toggleAudioClipMuted"
    />

    <!-- 空状态 -->
    <div v-else class="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 text-center">
      <div class="size-12 rounded-sm bg-accent flex items-center justify-center mb-3">
        <Settings class="size-6 opacity-50" />
      </div>
      <span class="font-medium">{{ t("properties.empty.title") }}</span>
      <span class="text-xs mt-1">{{ t("properties.empty.hint") }}</span>
    </div>
  </div>
</template>
