<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { onClickOutside } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import {
  Box,
  Camera,
  CornerUpRight,
  Grid3x3,
  Image as ImageIcon,
  Layers,
  Maximize,
  Minimize,
  Minus,
  PenTool,
  Pencil,
  Plus,
  Scan,
  Trash2,
  Upload
} from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import ScrubNumberInput from "@/components/ui/scrub-number-input/ScrubNumberInput.vue";
import { useInspectorPreview } from "@/composables/useInspectorPreview";
import { getTrackLanes } from "@/core/timelineGroups";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import CameraScene from "./preview/CameraScene.vue";
import OnionSkinCanvas from "./preview/OnionSkinCanvas.vue";
import OnionSkinSettings from "./preview/OnionSkinSettings.vue";
import { DEFAULT_ONION_SKIN, type OnionSkinConfig } from "@/core/onionSkin";
import ShotCutDetectDialog from "./preview/ShotCutDetectDialog.vue";
import FreehandPencil from "./preview/FreehandPencil.vue";
import basService, { parseBasDSL } from "@/utils/bas";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { useAudioStore } from "@/stores/audio";
import { usePreviewViewport } from "@/composables/usePreviewViewport";
import { usePreviewReference } from "@/composables/usePreviewReference";
import { useAudioMonitor } from "@/composables/useAudioMonitor";
import {
  PREVIEW_REFERENCE_MAX_OPACITY,
  PREVIEW_REFERENCE_MIN_OPACITY
} from "@/core/previewReference";
import { isSafeSeekParsedTarget } from "@/core/buttonTarget";
import { resolveGroupTarget, scopedCameraTracks, type GroupPreviewOptions } from "@/core/groupPreview";
import { buildCameraSceneContext, parsePercentOrPixels, unprojectScreenDanmuChanges } from "@/core/camera";
import { nudgePosition, type CanvasNudgeTarget } from "@/core/canvasNudge";
import { getActiveEffects } from "@/core/effects";
import {
  basNameForClip,
  compileTimelineToBas,
  resolveBasParseError,
  type BasDiagnostic
} from "@/core/compiler";
import { getAudioEngine } from "@/utils/audio/audio-engine";
import { scheduleAudioPlayback } from "@/utils/audio/audio-playback";
import { computePlayAroundRange } from "@/core/audioScrub";
import { useAudioScrub } from "@/composables/useAudioScrub";
import { measurePreviewPaint, startPreviewMeasurement } from "@/utils/previewPerformance";
import { editorShortcut } from "@/core/shortcuts";
import { usePanelCommands } from "@/composables/useEditorCommands";
import { isNavigationKeyReserved } from "@/utils/keyboard";
import TransformControls from "./controls/TransformControls.vue";
import PenOverlay from "./controls/PenOverlay.vue";
import PreviewPlaybackBar from "./preview/PreviewPlaybackBar.vue";
import {
  PREVIEW_RULE_OF_THIRDS_PERCENTS,
  PREVIEW_SAFE_AREA_INSETS,
  toPreviewTimecode
} from "./preview/previewConstants";
import { getFrameDurationMs, getKeyframeToleranceMs, getPlaybackLoopEpsilonMs, roundTimelineMs, stepPlaybackRate } from "@/core/timeline";
import { isClipActiveAtPlayhead } from "@/core/canvasZOrder";
import { isDanmuTrackEffectivelyVisible } from "@/core/timelineTracks";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
import { hasTextContentEffect } from "@/core/effects";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip } from "@/types/timeline";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveDanmuAtTime,
  pickKeyframeProperties,
  pickKeyframePropertiesForResource
} from "@/core/keyframes";

const { t } = useI18n();

const SKIP_FORWARD_MS = 5000;

// Stores
const timelineStore = useTimelineStore();
const danmuStore = useDanmuStore();
const audioStore = useAudioStore();

// 当前工程画布基准分辨率（由 timelineStore.projectCanvas 统一持久化与撤销重做）
const canvasWidth = computed(() => timelineStore.projectCanvas.width);
const canvasHeight = computed(() => timelineStore.projectCanvas.height);

const containerRef = ref<HTMLElement | null>(null);
const danmakuRef = ref<HTMLElement | null>(null);
let canvasObserver: ResizeObserver | null = null;
let measuredDefinitions: Array<{ name: string; type: string; attrs: Record<string, unknown> }> = [];
const measuredClipIds = shallowRef(new Map<string, string>());
let seekButtonNames = new Set<string>();

const {
  scale,
  isFullscreen,
  zoomPercent,
  isAtFit,
  zoomDisplayLabel,
  contentStyle,
  fitToScreen,
  setViewportPercent,
  nudgeViewportZoom,
  handleWheel,
  startDrag,
  toggleFullscreen,
  mountViewportListeners,
  unmountViewportListeners
} = usePreviewViewport({
  containerRef,
  canvasWidth,
  canvasHeight,
  translate: key => t(key)
});

const refreshParentReferenceSizes = () => {
  const canvas = danmakuRef.value;
  const context = document.createElement("canvas").getContext("2d");
  const sizes: Record<string, { width: number; height: number }> = {};
  if (canvas && context && canvas.offsetWidth > 0) {
    const numeric = (value: unknown, proportion: number) => {
      if (typeof value === "number") return value;
      if (!value || typeof value !== "object" || !("value" in value)) return NaN;
      const item = value as { value: number; numType?: string };
      return item.numType === "percent" ? (item.value * proportion) / 100 : item.value;
    };
    for (const definition of measuredDefinitions) {
      const id = measuredClipIds.value.get(definition.name);
      if (!id || definition.type !== "DefText") continue;
      const attrs = definition.attrs;
      const fontSize = numeric(attrs.fontSize, canvas.offsetWidth);
      let width = numeric(attrs.width, canvas.offsetWidth);
      let height = numeric(attrs.height, canvas.offsetHeight);
      if (!width || !height) {
        // 子坐标参照 BAS defSize 的 Canvas 字体串。只有渲染内层会额外追加 sans-serif。
        context.font = `${numeric(attrs.bold, canvas.offsetWidth) ? "bold " : ""}${fontSize}px ${attrs.fontFamily}`;
        width = context.measureText(String(attrs.content)).width;
        height = fontSize;
      }
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) sizes[id] = { width, height };
    }
  }
  timelineStore.parentReferenceSizes = sizes;
};

const isPlaying = computed(() => timelineStore.isPlaying);
const emit = defineEmits<{ sceneChange: [active: boolean] }>();
const sceneMode = ref(false);
const compositionGuidesEnabled = ref(false);
const groupContextEnabled = ref(false);
const groupPreview = computed<GroupPreviewOptions | undefined>(() => timelineStore.activeGroupPath.length
  ? { path: timelineStore.activeGroupPath, mode: groupContextEnabled.value ? "context" : "isolated" }
  : undefined);
const rootTimeMs = computed(() => timelineStore.activeGroupOffsetMs + timelineStore.currentTime);
// Store 始终使用组内播放头；参考视频独立对齐根时间，仅上下文舞台保留 BAS 根时钟。
const stageOriginMs = computed(() => groupPreview.value?.mode === "context" ? timelineStore.activeGroupOffsetMs : 0);
const stageSeconds = (localMs: number) => (stageOriginMs.value + localMs) / 1000;
const localClockMs = () => Math.max(0, basService.getCurrentTime() - stageOriginMs.value);
const onionSkin = ref<OnionSkinConfig>({ ...DEFAULT_ONION_SKIN });
const onionRevision = ref(0);
const transforming = ref(false);
const smartGuidesEnabled = ref(true);

const { draft: inspectorDraft, tracks: previewTracks, rootTracks: previewRoot, danmus: previewDanmus } = useInspectorPreview();
const danmuById = computed(() => new Map(previewDanmus.value.map(item => [item.id, item])));

const syncCanvasReferenceSize = (): boolean => {
  const canvas = danmakuRef.value;
  if (!canvas) return false;
  const width = canvas.offsetWidth;
  const height = canvas.offsetHeight;
  if (width <= 0 || height <= 0) {
    timelineStore.canvasReferenceSize = null;
    return false;
  }
  const prev = timelineStore.canvasReferenceSize;
  if (!prev || prev.width !== width || prev.height !== height) {
    timelineStore.canvasReferenceSize = { width, height };
  }
  return true;
};

const previewCameraScene = computed(() => {
  const tracks = previewRoot.value;
  const target = resolveGroupTarget(tracks, timelineStore.activeGroupPath);
  return buildCameraSceneContext(scopedCameraTracks(tracks, target, groupContextEnabled.value), {
    disabled: !timelineStore.cameraPreviewEnabled || timelineStore.activeScopeDisabled
  });
});

const drawingTool = ref<"pen" | "pencil" | null>(null);
const cameraInView = computed(() => {
  if (isPlaying.value || !timelineStore.cameraPreviewEnabled) return false;
  // The playback clock retains sub-tenth precision, while camera clips are stored in tenths.
  const time = roundTimelineMs(rootTimeMs.value);
  for (const cameras of previewCameraScene.value.camerasByScope.values()) {
    if (cameras.some(({ absStartMs, absEndMs }) =>
      time >= roundTimelineMs(absStartMs) && time < roundTimelineMs(absEndMs))) return true;
  }
  return false;
});
const canDraw = computed(() => timelineStore.canDrawPath && !sceneMode.value && !cameraInView.value);
const finishDrawing = (...args: Parameters<typeof timelineStore.addPenPath>) => {
  if (drawingTool.value === "pen" && canDraw.value && timelineStore.addPenPath(...args)) drawingTool.value = null;
};
watch([canDraw, canvasWidth, canvasHeight, () => timelineStore.navigationRevision, () => timelineStore.rootTracks], () => {
  drawingTool.value = null;
});

const previewEntryMeta = computed(() => {
  if (timelineStore.activeScopeDisabled) return [];
  const reference = timelineStore.canvasReferenceSize ?? undefined;
  const cameraScene = previewCameraScene.value;
  const resources = danmuById.value;
  const cameraEnabled = timelineStore.cameraPreviewEnabled;
  const offset = timelineStore.activeGroupOffsetMs;

  const entries: Array<{
    clip: Extract<TimelineClip, { kind: "resource" }>;
    danmu: AnyDanmu;
    staticEffectiveDanmu: AnyDanmu | null;
    cameraRig: boolean;
    trackLocked: boolean;
  }> = [];

  for (const track of getTrackLanes(previewTracks.value)) {
    if (!isDanmuTrackEffectivelyVisible(previewTracks.value, track)) continue;
    const trackLocked = timelineStore.isTrackLocked(track.id);
    for (const localClip of track.clips) {
      if (localClip.disabled || localClip.kind !== "resource") continue;
      const clip = offset ? { ...localClip, startTime: localClip.startTime + offset } : localClip;
      const resource = resources.get(clip.resourceId);
      if (!resource) continue;
      const danmu = (clip.overrides ? { ...resource, ...clip.overrides } : resource) as AnyDanmu;
      const isTimeVarying =
        Boolean(clip.keyframes?.length) ||
        getActiveEffects(clip.effects).length > 0 ||
        Boolean(cameraEnabled && clip.threeD && !clip.parentClipId);
      let staticEffectiveDanmu: AnyDanmu | null = null;
      if (!isTimeVarying) {
        try {
          staticEffectiveDanmu = getEffectiveDanmuAtTime(danmu, clip, clip.startTime, null, reference, cameraScene);
        } catch {
          continue;
        }
      }
      entries.push({
        clip,
        danmu,
        staticEffectiveDanmu,
        cameraRig: cameraEnabled && !!clip.threeD && !clip.parentClipId && resource.type !== "text",
        trackLocked
      });
    }
  }

  return entries;
});

const previewTransformItems = computed(() => {
  if (isPlaying.value || sceneMode.value) return [];

  const currentTime = rootTimeMs.value;
  const reference = timelineStore.canvasReferenceSize ?? undefined;
  const cameraScene = previewCameraScene.value;
  const items: Array<{
    clipId: string;
    parentClipId?: string;
    danmu: AnyDanmu;
    cameraRig?: boolean;
    projected?: boolean;
    activeAtPlayhead?: boolean;
    trackLocked?: boolean;
    editableText?: string;
  }> = [];

  for (const entry of previewEntryMeta.value) {
    const { clip, danmu, staticEffectiveDanmu, cameraRig, trackLocked } = entry;
    // 隔离模式下若父链在组外，BAS 没有这个子元素，也不能为其保留命中区域。
    if (groupPreview.value && clip.parentClipId && !measuredClipIds.value.has(basNameForClip(clip.id))) continue;
    let effectiveDanmu = staticEffectiveDanmu;
    if (!effectiveDanmu) {
      try {
        effectiveDanmu = getEffectiveDanmuAtTime(danmu, clip, currentTime, null, reference, cameraScene);
      } catch {
        continue;
      }
    }

    const activeAtPlayhead = isClipActiveAtPlayhead(clip, currentTime);
    const hasTypewriter = hasTextContentEffect(clip.effects);
    const editableText =
      hasTypewriter && (danmu.type === "text" || danmu.type === "button")
        ? danmu.type === "text"
          ? ((resolveDanmuDefaults(danmu) as { content?: string }).content ?? "")
          : ((resolveDanmuDefaults(danmu) as { text?: string }).text ?? "")
        : undefined;

    items.push({
      clipId: clip.id,
      parentClipId: clip.parentClipId,
      danmu: effectiveDanmu,
      cameraRig,
      projected: Boolean(timelineStore.cameraPreviewEnabled && clip.threeD && !clip.parentClipId),
      activeAtPlayhead,
      trackLocked,
      ...(editableText !== undefined ? { editableText } : {})
    });
  }

  return items;
});

const selectedMotionPathContext = computed(() => {
  if (isPlaying.value || sceneMode.value) return null;
  if (timelineStore.selectedClipIds.length !== 1) return null;
  const clipId = timelineStore.selectedClipId;
  if (!clipId) return null;
  const entry = previewEntryMeta.value.find(item => item.clip.id === clipId);
  if (!entry || entry.clip.parentClipId) return null;
  return {
    clip: entry.clip,
    resource: entry.danmu,
    cameraScene: previewCameraScene.value,
    trackLocked: entry.trackLocked
  };
});

const handleSelectMotionPathWaypoint = (payload: {
  clipId: string;
  waypointId: string;
  absoluteTimeMs: number;
}) => {
  timelineStore.selectChannelKeyframe(payload.clipId, payload.waypointId, "position");
  timelineStore.setCurrentTime(Math.max(0, payload.absoluteTimeMs - timelineStore.activeGroupOffsetMs));
};

const handleCommitMotionPathWaypoint = (payload: {
  clipId: string;
  waypointId: string;
  isBase: boolean;
  worldX?: string;
  worldY?: string;
}) => {
  const track = timelineStore.trackLanes.find(item => item.clips.some(clip => clip.id === payload.clipId));
  const clip = track?.clips.find(item => item.id === payload.clipId);
  if (!track || !clip || clip.kind !== "resource" || clip.parentClipId) return;
  if (timelineStore.isTrackLocked(track.id)) return;
  const changes = pickKeyframeProperties({
    ...(payload.worldX !== undefined ? { x: payload.worldX } : {}),
    ...(payload.worldY !== undefined ? { y: payload.worldY } : {})
  });
  if (Object.keys(changes).length === 0) return;
  if (payload.isBase) {
    timelineStore.updateClip(clip.id, {
      overrides: {
        ...clip.overrides,
        ...changes
      }
    });
    timelineStore.selectChannelKeyframe(clip.id, BASE_KEYFRAME_ID, "position");
    return;
  }
  const existing = clip.keyframes?.find(kf => kf.id === payload.waypointId);
  if (!existing) return;
  timelineStore.updateClipKeyframe(clip.id, payload.waypointId, {
    properties: {
      ...existing.properties,
      ...changes
    }
  });
  timelineStore.selectChannelKeyframe(clip.id, payload.waypointId, "position");
};

/** 设置画布分辨率 */
const setCanvasResolution = (w: number, h: number) => {
  timelineStore.setProjectCanvas(w, h);
};

watch(
  () => [timelineStore.projectCanvas.width, timelineStore.projectCanvas.height] as const,
  () => {
    ++previewRevision;
    timelineStore.parentReferenceSizes = {};
    needsRecompile.value = true;
    nextTick(() => {
      fitToScreen();
      if (syncCanvasReferenceSize()) {
        refreshParentReferenceSizes();
        if (!timelineStore.isPlaying && basInitialized.value && basService.isReady()) {
          void compileAndLoad(true);
        }
      }
    });
  }
);

const handleTransformSelection = (payload: {
  clipIds: string[];
  primaryClipId: string | null;
  primaryDanmuId: string | null;
}) => {
  timelineStore.setSelectedClips(payload.clipIds, payload.primaryClipId);

  if (!payload.primaryClipId) {
    timelineStore.setSelectedKeyframe(null);
  }

  danmuStore.select(payload.primaryDanmuId);
};

const handleTransformCommit = (updates: Array<{ clipId: string; changes: Partial<AnyDanmu> }>) => {
  const clipById = new Map(timelineStore.trackLanes.flatMap(track => track.clips.map(item => [item.id, item] as const)));
  for (const update of updates) {
    const clip = clipById.get(update.clipId);
    if (!clip || clip.kind !== "resource") continue;
    const resource = danmuById.value.get(clip.resourceId);
    if (!resource) continue;
    const { anchorX, anchorY } = update.changes;
    if (resource.type === "text" && (anchorX !== undefined || anchorY !== undefined)) {
      // 锚点为片段静态属性，补偿必须覆盖完整位移轨迹，不能按游标写入单帧。
      timelineStore.updateTextClipsAnchor([clip.id], { anchorX, anchorY });
      continue;
    }
    let resolvedChanges = update.changes;
    if (
      timelineStore.cameraPreviewEnabled &&
      clip.threeD &&
      !clip.parentClipId
    ) {
      const screenItem = previewTransformItems.value.find(item => item.clipId === clip.id);
      if (screenItem) {
        const localTimeMs = clampKeyframeTime(timelineStore.currentTime - clip.startTime, clip.duration);
        resolvedChanges = unprojectScreenDanmuChanges({
          changes: update.changes,
          currentScreenDanmu: screenItem.danmu,
          zWorld: evaluateClipZAtTime(clip, localTimeMs),
          clipId: clip.id,
          timelineTimeMs: rootTimeMs.value,
          scene: previewCameraScene.value,
          reference: timelineStore.canvasReferenceSize ?? undefined
        });
      }
    }
    const keyframeProperties = pickKeyframePropertiesForResource(resource, resolvedChanges);
    if (hasTextContentEffect(clip.effects)) {
      if (resource.type === "text") delete keyframeProperties.content;
      else if (resource.type === "button") delete keyframeProperties.text;
    }
    const hasAnimatableChanges = Object.keys(keyframeProperties).length > 0;

    const animatableKeys = new Set(Object.keys(keyframeProperties));
    const resourceChanges = Object.fromEntries(
      Object.entries(resolvedChanges).filter(([key]) => !animatableKeys.has(key))
    ) as Partial<AnyDanmu>;
    if (Object.keys(resourceChanges).length > 0) {
      timelineStore.updateClip(clip.id, { overrides: { ...clip.overrides, ...resourceChanges } });
    }
    if (!hasAnimatableChanges) continue;

    const selectedKeyframeId = clip.id === timelineStore.selectedClipId ? timelineStore.selectedKeyframeId : null;

    const rawLocalTimeMs = timelineStore.currentTime - clip.startTime;
    const localTimeMs = clampKeyframeTime(rawLocalTimeMs, clip.duration);
    const baseTimeMs = getBaseKeyframeTimeMs(clip);

    if (timelineStore.autoKeyframe && rawLocalTimeMs >= 0 && rawLocalTimeMs <= clip.duration && localTimeMs !== baseTimeMs) {
      timelineStore.upsertClipKeyframeAtTime(clip.id, localTimeMs, keyframeProperties, {
        select: updates.length === 1
      });
      continue;
    }

    if (timelineStore.autoKeyframe) {
      timelineStore.updateClip(clip.id, { overrides: { ...clip.overrides, ...keyframeProperties } });
      continue;
    }

    if (selectedKeyframeId && selectedKeyframeId !== BASE_KEYFRAME_ID) {
      const storedProperties = clip.keyframes?.find(keyframe => keyframe.id === selectedKeyframeId)?.properties ?? {};
      timelineStore.updateClipKeyframe(clip.id, selectedKeyframeId, {
        properties: {
          ...storedProperties,
          ...keyframeProperties
        }
      });
      continue;
    }

    timelineStore.updateClip(clip.id, { overrides: { ...clip.overrides, ...keyframeProperties } });
  }
};

// 同一渲染帧内可能收到多次按键。直接读取最新求值结果，不依赖上一轮 DOM 或子组件 props。
const handleCanvasNudge = (targets: CanvasNudgeTarget[], delta: { x: number; y: number }) => {
  const items = new Map(previewTransformItems.value.map(item => [item.clipId, item]));
  const reference = timelineStore.canvasReferenceSize ?? timelineStore.projectCanvas;
  handleTransformCommit(targets.flatMap(({ clipId, parent }) => {
    const item = items.get(clipId);
    if (!item?.activeAtPlayhead || item.trackLocked) return [];
    const size = parent?.size ?? reference;
    const point = {
      x: parsePercentOrPixels(item.danmu.x, "x", reference) * size.width / 100,
      y: parsePercentOrPixels(item.danmu.y, "y", reference) * size.height / 100
    };
    const changes = nudgePosition(point, delta, size, { inverse: parent?.inverse, bothAxes: item.projected });
    return [{ clipId, changes }];
  }));
};

const isReferenceMenuOpen = ref(false);
const referencePopoverRef = ref<HTMLElement | null>(null);
const referenceFileInputRef = ref<HTMLInputElement | null>(null);
const scene = ref<InstanceType<typeof CameraScene>>();
const sceneZoom = ref(100);
const displayZoom = computed(() => sceneMode.value ? sceneZoom.value + "%" : zoomDisplayLabel.value);
const toggleScene = () => {
  if (!sceneMode.value) {
    // 取消尚未完成异步编译的待启动播放，避免编译结束后立刻退出 3D 场景。
    playbackRequestId++;
    if (timelineStore.isPlaying) stopPlayback();
    sceneZoom.value = 100;
  }
  sceneMode.value = !sceneMode.value;
};
const fitView = () => sceneMode.value ? scene.value?.fitScene() : fitToScreen();
const changeZoom = (percent: number) => {
  if (sceneMode.value) sceneZoom.value = percent;
  else setViewportPercent(percent);
};
const nudgeZoom = (direction: 1 | -1) => {
  if (sceneMode.value) sceneZoom.value = Math.min(800, Math.max(10, sceneZoom.value + direction * 25));
  else nudgeViewportZoom(direction);
};
const currentTimecode = computed(() =>
  toPreviewTimecode(timelineStore.currentTime, timelineStore.fps, timelineStore.timeDisplayMode)
);
const durationTimecode = computed(() =>
  toPreviewTimecode(timelineStore.duration, timelineStore.fps, timelineStore.timeDisplayMode)
);

const basInitialized = ref(false);
let animationFrameId: number | null = null;
let publishingClock = false;
let playbackRequestId = 0;
const needsRecompile = ref(true);
const previewErrors = ref<BasDiagnostic[]>([]);
let previewRevision = 0;
let previewFrame: number | null = null;
let previewUnmounted = false;
let previewRequestedAt: number | undefined;
let loadedCode: string | undefined;
let loadedScope: string | undefined;

// 先发布切速瞬间的精确位置，再由参考视频的同步监听器校时。
watch(
  () => timelineStore.playbackRate,
  rate => {
    if (!basInitialized.value) return;
    basService.setPlaybackRate(rate);
    if (!timelineStore.isPlaying) return;
    const now = localClockMs();
    if (publishPlaybackTime(now)) void startAudioPlayback(now);
  },
  { flush: "sync" }
);

const audioEngine = getAudioEngine();
const monitor = useAudioMonitor(audioEngine, () => timelineStore.markers, localClockMs);
const { preferences: monitorPrefs, hasMarkers: hasMonitorMarkers } = monitor;

const {
  backdropMode,
  referenceMedia,
  referenceOpacity,
  referenceOffsetMs,
  referenceMuted,
  videoMuted,
  referenceVideoRef,
  setBackdropMode,
  setReferenceFile,
  setReferenceOpacity,
  setReferenceOffsetMs,
  setReferenceMuted,
  clearReferenceMedia,
  handleReferenceVideoLoadedMetadata,
  syncReferenceVideoNow,
  dispose: disposeReference
} = usePreviewReference({
  timelineStore,
  sceneMode,
  masterMuted: computed(() => monitorPrefs.value.masterMuted),
  isPublishingClock: () => publishingClock
});


watch(sceneMode, inScene => {
  emit("sceneChange", inScene);
  if (inScene) isReferenceMenuOpen.value = false;
});

onClickOutside(referencePopoverRef, () => {
  isReferenceMenuOpen.value = false;
});

const openReferenceFilePicker = () => {
  referenceFileInputRef.value?.click();
};

const handleReferenceFileChange = (event: Event) => {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (file) {
    setReferenceFile(file);
  }
  if (input) {
    input.value = "";
  }
};

const handleClearReferenceMedia = () => {
  clearReferenceMedia();
  if (referenceFileInputRef.value) {
    referenceFileInputRef.value.value = "";
  }
};

const reviewShotFrame = (timeMs: number) => {
  if (sceneMode.value) toggleScene();
  if (timelineStore.isPlaying) stopPlayback();
  timelineStore.seekToMarker(timeMs, true);
};

const handleReferenceOpacityChange = (values: number[] | undefined) => {
  if (!values?.length) return;
  setReferenceOpacity(values[0]!);
};

const schedulePreview = () => {
  if (previewFrame !== null || previewUnmounted) return;
  if (import.meta.env.DEV && previewRequestedAt === undefined) previewRequestedAt = performance.now();
  previewFrame = requestAnimationFrame(() => {
    previewFrame = null;
    if (!timelineStore.isPlaying) void compileAndLoad(true);
  });
};

// ---- Audio Engine 播放 ----

const { triggerAudioScrub } = useAudioScrub();
let audioPlaybackRequestId = 0;

const playAround = ref<ReturnType<typeof computePlayAroundRange>>(null);
const activeLoopBounds = computed(() => playAround.value ? null : timelineStore.playbackLoopBounds);

const isAtTimelineEnd = (timeMs = timelineStore.currentTime) => {
  const epsilonMs = Math.min(1000 / 60, getFrameDurationMs(timelineStore.fps) * 0.5);
  return timelineStore.duration > 0 && timeMs >= timelineStore.duration - epsilonMs;
};

async function startAudioPlayback(startTimeMs: number) {
  const around = playAround.value;
  if (!around && timelineStore.activeScopeDisabled) return stopAudioPlayback();
  monitor.stop();
  const requestId = ++audioPlaybackRequestId;
  const isStillActive = () => requestId === audioPlaybackRequestId && timelineStore.isPlaying;
  // 调度器统一映射到根音轨，试播和节拍标记共用局部出点。
  const endMs = around ? Math.min(around.endMs, timelineStore.duration) : activeLoopBounds.value?.endMs ?? null;
  await scheduleAudioPlayback({
    audioEngine,
    tracks: timelineStore.rootTracks,
    group: groupPreview.value
      ? { offsetMs: timelineStore.activeGroupOffsetMs, durationMs: timelineStore.duration }
      : undefined,
    audioResources: audioStore.audioResources,
    startTimeMs,
    playbackRate: timelineStore.playbackRate,
    windowEndMs: endMs,
    isStillActive,
    isClipMuted: clip => timelineStore.isClipMuted(clip),
    getEffectiveVolume: clip => timelineStore.getEffectiveVolume(clip),
    getCurrentTimeMs: localClockMs,
    onLoadError: (clipId, err) => {
      console.warn(`[PreviewPanel] Failed to load audio for clip ${clipId}:`, err);
    }
  }).catch(err => {
    if (isStillActive()) console.warn("[PreviewPanel] Audio playback unavailable:", err);
  });
  if (isStillActive()) {
    monitor.start(startTimeMs, endMs ?? timelineStore.duration, timelineStore.playbackRate);
  }
}

function stopAudioPlayback() {
  audioPlaybackRequestId++;
  monitor.stop();
  audioEngine.stopAll();
}

// 切速也可能跨过出点；回跳和片尾已自行重排或停止音频。
function publishPlaybackTime(currentTime: number): boolean {
  const around = playAround.value;
  if (around && currentTime >= Math.min(around.endMs, timelineStore.duration)) {
    stopPlayback(around.anchorMs);
    return false;
  }
  const bounds = activeLoopBounds.value;
  if (bounds && currentTime >= bounds.endMs - getPlaybackLoopEpsilonMs(timelineStore.fps, bounds)) {
    seekTimeline(bounds.startMs);
    return false;
  }
  if (!around && !bounds && isAtTimelineEnd(currentTime)) {
    finishPlaybackAtEnd();
    return false;
  }
  publishingClock = true;
  try {
    timelineStore.setCurrentTime(currentTime, "clock");
  } finally {
    publishingClock = false;
  }
  return true;
}

const startSyncLoop = () => {
  if (animationFrameId) cancelAnimationFrame(animationFrameId);
  const loop = () => {
    if (!timelineStore.isPlaying) return;
    const currentTime = localClockMs();
    if (publishPlaybackTime(currentTime)) monitor.tick(currentTime);
    if (timelineStore.isPlaying) animationFrameId = requestAnimationFrame(loop);
  };
  animationFrameId = requestAnimationFrame(loop);
};

const stopSyncLoop = () => {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
};

function stopPlayback(seekTimeMs?: number) {
  playAround.value = null;
  playbackRequestId++;
  stopAudioPlayback();
  basService.pause();
  timelineStore.isPlaying = false;
  stopSyncLoop();

  const targetTime = Math.max(0, Math.min(seekTimeMs ?? localClockMs(), timelineStore.duration));
  seekTimeline(targetTime);
}

function finishPlaybackAtEnd() {
  stopPlayback(timelineStore.duration);
}

function seekTimeline(timeMs: number) {
  const previousTime = timelineStore.currentTime;
  timelineStore.setCurrentTime(timeMs);
  if (timelineStore.currentTime === previousTime && basInitialized.value) {
    basService.seek(stageSeconds(timelineStore.currentTime), true);
    syncReferenceVideoNow(true);
    if (timelineStore.isPlaying) void startAudioPlayback(timelineStore.currentTime);
  }
}

const handleBasPlayerSeek = (sec: number) => {
  if (!timelineStore.isPlaying || !basInitialized.value || !Number.isFinite(sec)) return;
  const clampedMs = Math.max(0, Math.min(sec * 1000 - stageOriginMs.value, timelineStore.duration));
  const loopBounds = activeLoopBounds.value;
  if (loopBounds) {
    const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
    if (clampedMs >= loopBounds.endMs - epsilonMs || (groupPreview.value && clampedMs < loopBounds.startMs)) {
      seekTimeline(loopBounds.startMs);
      return;
    }
    seekTimeline(clampedMs);
    return;
  }
  if (isAtTimelineEnd(clampedMs)) {
    finishPlaybackAtEnd();
    return;
  }
  seekTimeline(clampedMs);
};

const handleDanmakuClickCapture = (event: MouseEvent) => {
  const target = event.target as HTMLElement | null;
  const buttonEl = target?.closest<HTMLElement>(".bas-danmaku-item-button");
  if (!buttonEl) return;
  if (!timelineStore.isPlaying) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const nameClass = Array.from(buttonEl.classList).find(cls => cls.startsWith("bas-danmaku-item--"));
  const defName = nameClass ? nameClass.slice("bas-danmaku-item--".length) : "";
  if (!defName || !seekButtonNames.has(defName)) {
    // 播放态拦截 av / bangumi 按钮点击，防止 public/bas.js 调用 window.open 弹出外部页面或异常窗口。
    event.preventDefault();
    event.stopPropagation();
  }
};

const compileAndLoad = async (seekToCurrent = true): Promise<boolean> => {
  if (previewFrame !== null) {
    cancelAnimationFrame(previewFrame);
    previewFrame = null;
  }
  const revision = ++previewRevision;
  const measurement = startPreviewMeasurement(previewRequestedAt ?? performance.now());
  previewRequestedAt = undefined;
  if (!basInitialized.value || !basService.isReady() || previewUnmounted) {
    previewErrors.value = [{ message: t("preview.errors.notInitialized") }];
    return false;
  }
  if (!syncCanvasReferenceSize()) {
    needsRecompile.value = true;
    if (measurement) measurement.outcome = "superseded";
    return false;
  }
  const diagnostics: BasDiagnostic[] = [];
  const ranges: Array<{ clipId: string; startLine: number; endLine: number }> = [];
  const scope = JSON.stringify(groupPreview.value ?? null);
  const fail = async (errors: BasDiagnostic[]) => {
    if (revision !== previewRevision || previewUnmounted) {
      if (measurement) measurement.outcome = "superseded";
      return false;
    }
    if (measurement) measurement.outcome = "error";
    measurePreviewPaint(measurement);
    previewErrors.value = errors;
    needsRecompile.value = true;
    // 同一范围仍可查看上次成功帧；跨范围时旧舞台的对象与时钟已不适用。
    if (loadedScope !== undefined && loadedScope !== scope) {
      loadedScope = undefined;
      loadedCode = undefined;
      measuredDefinitions = [];
      measuredClipIds.value = new Map();
      seekButtonNames.clear();
      timelineStore.parentReferenceSizes = {};
      await basService.replaceParsed(null, stageSeconds(timelineStore.currentTime));
    }
    return false;
  };
  try {
    const compileStart = measurement ? performance.now() : 0;
    const code = compileTimelineToBas(
      timelineStore.activeScopeDisabled ? [] : previewRoot.value,
      previewDanmus.value,
      {
        audioResourceIds: audioStore.audioResources.map(resource => resource.id),
        reference: timelineStore.canvasReferenceSize ?? undefined,
        disableCamera: !timelineStore.cameraPreviewEnabled,
        groupPreview: groupPreview.value,
        onDiagnostic: diag => diagnostics.push(diag),
        onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
      }
    );
    if (measurement) measurement.compileMs = performance.now() - compileStart;
    const blockingDiagnostics = diagnostics.filter(diag => diag.severity !== "warning");
    if (blockingDiagnostics.length) return fail(blockingDiagnostics);
    if (code === loadedCode) {
      loadedScope = scope;
      refreshParentReferenceSizes();
      if (seekToCurrent) basService.seek(stageSeconds(timelineStore.currentTime), true);
      previewErrors.value = [];
      needsRecompile.value = false;
      if (measurement) measurement.outcome = "unchanged";
      measurePreviewPaint(measurement);
      return true;
    }
    const parseStart = measurement ? performance.now() : 0;
    let parsed;
    try {
      parsed = code.trim() ? await parseBasDSL(code) : { defs: [], sets: [] };
    } catch (error) {
      return fail([resolveBasParseError(error, code, ranges, timelineStore.rootTracks)]);
    } finally {
      if (measurement) measurement.parseMs = performance.now() - parseStart;
    }
    if (revision !== previewRevision || previewUnmounted) {
      if (measurement) measurement.outcome = "superseded";
      return false;
    }
    const definitions = parsed.defs
      .filter(definition => definition.type === "DefText")
      .map(definition => ({
        name: definition.name as string,
        type: definition.type as string,
        attrs: { ...definition.attrs }
      }));
    const nextSeekButtonNames = new Set(
      parsed.defs
        .filter(definition => definition.type === "DefButton" && isSafeSeekParsedTarget(definition.attrs?.target))
        .map(definition => String(definition.name))
    );
    const loadStart = measurement ? performance.now() : 0;
    const targetSec = seekToCurrent ? stageSeconds(timelineStore.currentTime) : basService.getCurrentTime() / 1000;
    loadedCode = undefined;
    try {
      await basService.replaceParsed(code.trim() ? { ...parsed, stime: 0 } : null, targetSec);
    } finally {
      if (measurement) measurement.loadMs = performance.now() - loadStart;
    }
    if (revision !== previewRevision || previewUnmounted) {
      if (measurement) measurement.outcome = "superseded";
      return false;
    }
    measuredDefinitions = definitions;
    measuredClipIds.value = new Map(ranges.map(({ clipId }) => [basNameForClip(clipId), clipId]));
    seekButtonNames = nextSeekButtonNames;
    refreshParentReferenceSizes();
    loadedCode = code;
    loadedScope = scope;
    previewErrors.value = [];
    needsRecompile.value = false;
    if (measurement) measurement.outcome = "loaded";
    measurePreviewPaint(measurement);
    return true;
  } catch (error) {
    return fail([{ message: error instanceof Error ? error.message : String(error) }]);
  }
};

watch(
  [() => timelineStore.activeGroupPath.join("/"), () => timelineStore.activeScopeDisabled],
  () => {
    groupContextEnabled.value = false;
    stopPlayback(timelineStore.currentTime);
    ++previewRevision;
    needsRecompile.value = true;
    if (basInitialized.value && basService.isReady()) schedulePreview();
  }
);

watch(inspectorDraft, () => {
  ++previewRevision;
  needsRecompile.value = true;
  if (!timelineStore.isPlaying && basInitialized.value && basService.isReady()) schedulePreview();
});

watch(
  [() => danmuStore.danmus, () => timelineStore.rootTracks, () => audioStore.audioResources, () => timelineStore.cameraPreviewEnabled],
  () => {
    ++previewRevision;
    if (onionSkin.value.enabled && !isPlaying.value && !sceneMode.value) ++onionRevision.value;
    timelineStore.parentReferenceSizes = {};
    needsRecompile.value = true;
    if (!timelineStore.isPlaying && basInitialized.value && basService.isReady()) schedulePreview();
  },
  { deep: true }
);

watch(
  [() => timelineStore.rootTracks, () => audioStore.audioResources, () => timelineStore.playbackLoopBounds,
    () => timelineStore.activeGroupOffsetMs, () => timelineStore.activeScopeDisabled],
  ([, , loopBounds, offset], [, , , previousOffset]) => {
    if (!timelineStore.isPlaying) return;
    if (groupPreview.value && offset !== previousOffset) {
      // 原点已移动，旧舞台时钟不能减去新偏移。按组内播放头重建镜头、上下文和音频。
      void refreshGroupPreview(groupContextEnabled.value, timelineStore.currentTime);
      return;
    }
    const currentMs = localClockMs();
    if (!playAround.value && loopBounds) {
      const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
      if (currentMs >= loopBounds.endMs - epsilonMs || (groupPreview.value && currentMs < loopBounds.startMs)) {
        seekTimeline(loopBounds.startMs);
        return;
      }
    }
    void startAudioPlayback(currentMs);
  },
  { deep: true }
);

watch(
  () => timelineStore.currentTime,
  time => {
    if (publishingClock || !basInitialized.value) return;
    // 播放中从时间尺或快捷键跳到循环窗外时，须在重排根音频前回到入点。
    const bounds = timelineStore.isPlaying && groupPreview.value && activeLoopBounds.value;
    if (bounds && (time < bounds.startMs || time >= bounds.endMs)) {
      seekTimeline(bounds.startMs);
      return;
    }
    basService.seek(stageSeconds(time), true);
    if (timelineStore.isPlaying) void startAudioPlayback(time);
  },
  { flush: "sync" }
);

watch(
  () => timelineStore.isPlaying,
  isPlayingNow => {
    if (isPlayingNow) sceneMode.value = false;
    if (danmakuRef.value) {
      danmakuRef.value.style.overflow = isPlayingNow ? "hidden" : "";
    }

    if (!isPlayingNow) {
      playAround.value = null;
      playbackRequestId++;
      stopAudioPlayback();
      basService.pause();
      stopSyncLoop();
      if (needsRecompile.value) schedulePreview();
    }
  },
  { flush: "sync" }
);

watch(
  () => basInitialized.value,
  ready => {
    if (ready && !timelineStore.isPlaying && needsRecompile.value) schedulePreview();
  }
);

const onVisibilityChange = () => {
  if (document.hidden) stopPlayback();
};

const handleGlobalPlaybackKeyDown = (event: KeyboardEvent) => {
  if (event.ctrlKey || event.metaKey || isNavigationKeyReserved(event)) return;
  const target = event.target instanceof Element ? event.target : null;
  const shortcut = editorShortcut(event, timelineStore.isPlaying ? "playing" : "editor");
  if (shortcut === "onionSkin") {
    event.preventDefault();
    if (!event.repeat) onionSkin.value.enabled = !onionSkin.value.enabled;
    return;
  }
  if (shortcut === "slower" || shortcut === "faster") {
    event.preventDefault();
    if (!event.repeat) timelineStore.setPlaybackRate(stepPlaybackRate(timelineStore.playbackRate, shortcut === "slower" ? -1 : 1));
    return;
  }
  if (shortcut === "timelineStart" || shortcut === "timelineEnd" || shortcut === "workAreaStart" || shortcut === "workAreaEnd") {
    event.preventDefault();
    const area = shortcut === "workAreaStart" || shortcut === "workAreaEnd" ? timelineStore.workArea : null;
    const start = shortcut === "timelineStart" || shortcut === "workAreaStart";
    const time = start ? (area?.startMs ?? 0) : (area?.endMs ?? timelineStore.duration);
    if (timelineStore.isPlaying && isAtTimelineEnd(time)) finishPlaybackAtEnd();
    else seekTimeline(time);
    return;
  }
  if (shortcut === "previousFrame" || shortcut === "backTen") {
    event.preventDefault();
    stepByFrames(shortcut === "backTen" ? -10 : -1);
    return;
  }
  if (shortcut === "nextFrame" || shortcut === "forwardTen") {
    event.preventDefault();
    stepByFrames(shortcut === "forwardTen" ? 10 : 1);
    return;
  }
  if (shortcut === "loop" && !event.repeat) {
    event.preventDefault();
    timelineStore.toggleLoop();
    return;
  }
  if (shortcut === "playAround" && !event.repeat) {
    event.preventDefault();
    void playAroundPlayhead();
    return;
  }
  if (shortcut === "play" && !event.repeat && (playAround.value || !target?.closest("button, [role='button']"))) {
    event.preventDefault();
    void togglePlay();
  }
};

onMounted(() => {
  if (danmakuRef.value) {
    const canvas = danmakuRef.value;
    const updateCanvasSize = () => {
      const prev = timelineStore.canvasReferenceSize;
      const hasSize = syncCanvasReferenceSize();
      refreshParentReferenceSizes();
      const next = timelineStore.canvasReferenceSize;
      const sizeChanged = hasSize && (!prev || prev.width !== next?.width || prev.height !== next?.height);
      if (hasSize && (sizeChanged || needsRecompile.value)) {
        if (sizeChanged) {
          ++previewRevision;
          needsRecompile.value = true;
        }
        if (!timelineStore.isPlaying && basInitialized.value && basService.isReady()) {
          schedulePreview();
        }
      }
    };
    updateCanvasSize();
    canvasObserver = new ResizeObserver(updateCanvasSize);
    canvasObserver.observe(canvas);
  }

  mountViewportListeners();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("keydown", handleGlobalPlaybackKeyDown);

  nextTick(() => {
    if (previewUnmounted) return;
    const danmakuEl = document.getElementById("danmaku");
    if (danmakuEl) {
      try {
        basService.init({
          container: danmakuEl,
          player: {
            seek: handleBasPlayerSeek,
            pause: () => stopPlayback()
          }
        });
        basService.setPlaybackRate(timelineStore.playbackRate);
        basInitialized.value = true;
        console.log("[PreviewPanel] BAS initialized");
      } catch (err) {
        console.warn("[PreviewPanel] BAS init failed:", err);
      }
    }
  });
});

onUnmounted(() => {
  previewUnmounted = true;
  timelineStore.shotCutDialogOpen = false;
  ++previewRevision;
  if (previewFrame !== null) cancelAnimationFrame(previewFrame);
  unmountViewportListeners();
  canvasObserver?.disconnect();
  timelineStore.canvasReferenceSize = null;
  timelineStore.parentReferenceSizes = {};
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("keydown", handleGlobalPlaybackKeyDown);
  disposeReference();
  stopPlayback();
  basService.dispose();
});

const beginPlayback = () => {
  sceneMode.value = false;
  // 首次创建 AudioContext 可能同步阻塞首帧。先启动音频准备，在其异步调度前开启共用时钟。
  void startAudioPlayback(timelineStore.currentTime);
  basService.play();
  timelineStore.isPlaying = true;
  startSyncLoop();
};

const togglePlay = async () => {
  if (!basInitialized.value) return;

  if (timelineStore.isPlaying) {
    stopPlayback();
  } else {
    if (timelineStore.duration <= 0) {
      stopPlayback(0);
      return;
    }

    const loopBounds = activeLoopBounds.value;
    if (loopBounds) {
      const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
      if (loopBounds.isCustomWorkArea) {
        if (
          timelineStore.currentTime < loopBounds.startMs ||
          timelineStore.currentTime >= loopBounds.endMs - epsilonMs
        ) {
          seekTimeline(loopBounds.startMs);
        }
      } else if (isAtTimelineEnd()) {
        seekTimeline(0);
      }
    } else if (isAtTimelineEnd()) {
      seekTimeline(0);
    }
    const requestId = ++playbackRequestId;

    if (needsRecompile.value) {
      const compiled = await compileAndLoad(true);
      if (!compiled || requestId !== playbackRequestId) return;
    }

    beginPlayback();
  }
};

const canvasReason = () => sceneMode.value ? t("commands.exitScene") : "";
usePanelCommands({
  play: {
    run: togglePlay, checked: () => timelineStore.isPlaying,
    reason: () => !basInitialized.value ? t("commands.wait") : timelineStore.duration <= 0 ? t("commands.needClips") : ""
  },
  fitCanvas: { run: fitView },
  resetZoom: { run: () => changeZoom(100) },
  scene: { run: toggleScene, checked: () => sceneMode.value },
  cameraPreview: { run: timelineStore.toggleCameraPreview, checked: () => timelineStore.cameraPreviewEnabled, reason: canvasReason },
  guides: {
    run: () => { compositionGuidesEnabled.value = !compositionGuidesEnabled.value; },
    checked: () => compositionGuidesEnabled.value, reason: canvasReason
  },
  smartGuides: {
    run: () => { smartGuidesEnabled.value = !smartGuidesEnabled.value; },
    checked: () => smartGuidesEnabled.value, reason: canvasReason
  },
  checkerboard: {
    run: () => setBackdropMode(backdropMode.value === "black" ? "checkerboard" : "black"),
    checked: () => backdropMode.value === "checkerboard", reason: canvasReason
  }
});

const refreshGroupPreview = async (context: boolean, localMs: number) => {
  const resume = timelineStore.isPlaying;
  if (resume) stopPlayback(localMs);
  groupContextEnabled.value = context;
  const revision = ++previewRevision;
  needsRecompile.value = true;
  if (resume) {
    await nextTick();
    if (!previewUnmounted && revision === previewRevision) await togglePlay();
  } else {
    schedulePreview();
  }
};

const playFromStart = () => playWindow(null);

const playAroundPlayhead = () => {
  const range = computePlayAroundRange({ playheadMs: timelineStore.currentTime, durationMs: timelineStore.duration });
  if (range) return playWindow(range);
};

const playWindow = async (range: ReturnType<typeof computePlayAroundRange>) => {
  if (!basInitialized.value) return;
  if (timelineStore.duration <= 0) {
    stopPlayback(0);
    return;
  }
  // 试播先在锚点完成编译；失败或被用户操作取代时保持当前落点。
  stopPlayback(range?.anchorMs ?? (groupPreview.value ? timelineStore.playbackLoopBounds?.startMs ?? 0 : 0));
  const requestId = ++playbackRequestId;

  if (needsRecompile.value) {
    const compiled = await compileAndLoad(true);
    if (!compiled || requestId !== playbackRequestId) return;
  }

  if (range) {
    if (timelineStore.currentTime !== range.anchorMs) return;
    seekTimeline(range.startMs);
  }
  playAround.value = range;
  beginPlayback();
};

const seekToStart = () => {
  if (!basInitialized.value) return;
  seekTimeline(0);
};

const stepByFrames = (deltaFrames: number) => {
  if (!basInitialized.value) return;
  if (timelineStore.isPlaying) {
    stopPlayback(timelineStore.currentTime);
  }
  timelineStore.stepFrames(deltaFrames);
  triggerAudioScrub("frame");
};

const skipForward = () => {
  if (!basInitialized.value) return;
  const targetTime = Math.min(timelineStore.currentTime + SKIP_FORWARD_MS, timelineStore.duration);
  const loopBounds = activeLoopBounds.value;

  if (timelineStore.isPlaying && loopBounds) {
    const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
    if (targetTime >= loopBounds.endMs - epsilonMs) {
      seekTimeline(loopBounds.startMs);
      return;
    }
    seekTimeline(targetTime);
    return;
  }

  if (isAtTimelineEnd(targetTime)) {
    finishPlaybackAtEnd();
    return;
  }

  seekTimeline(targetTime);
};

const handleTimecodeJump = (timeMs: number) => {
  if (timelineStore.isPlaying) {
    const loopBounds = activeLoopBounds.value;
    if (loopBounds) {
      const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
      if (timeMs >= loopBounds.endMs - epsilonMs) {
        seekTimeline(loopBounds.startMs);
        return;
      }
    } else if (isAtTimelineEnd(timeMs)) {
      finishPlaybackAtEnd();
      return;
    }
  }
  seekTimeline(timeMs);
};
</script>

<template>
  <div class="preview-panel panel workbench-panel flex h-full w-full flex-col overflow-hidden" data-ui="preview-panel">
    <ShotCutDetectDialog
      v-if="timelineStore.shotCutDialogOpen"
      :video-url="referenceMedia?.kind === 'video' ? referenceMedia.url : undefined"
      :reference-offset-ms="referenceOffsetMs"
      :portal-target="isFullscreen ? containerRef ?? undefined : undefined"
      @seek="reviewShotFrame"
      @close="timelineStore.shotCutDialogOpen = false"
    />
    <!-- Canvas Area -->
    <div
      ref="containerRef"
      data-ui="preview-viewport"
      class="preview-viewport relative flex-1 cursor-grab overflow-hidden bg-preview active:cursor-grabbing"
      @wheel="handleWheel"
      @mousedown="startDrag"
    >
      <div
        v-if="previewErrors.length"
        role="alert"
        data-ui="preview-error-banner"
        class="absolute bottom-2 left-2 right-2 z-20 max-h-[65%] max-w-md overflow-y-auto space-y-1 rounded-sm bg-destructive p-2 text-xs text-destructive-foreground cursor-default"
        @mousedown.stop
        @wheel.stop
      >
        <p class="font-medium">{{ t("preview.errors.outOfDate") }}</p>
        <ul class="space-y-1">
          <li
            v-for="(diag, index) in previewErrors"
            :key="`${diag.clipId ?? 'preview-err'}-${index}`"
            class="flex items-start justify-between gap-2"
          >
            <span class="min-w-0 break-words font-mono">{{ diag.message }}</span>
            <button
              v-if="diag.clipId"
              type="button"
              data-ui="preview-locate-clip"
              class="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-destructive-foreground/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive-foreground hover:bg-destructive-foreground/25 transition-colors"
              @click.stop="timelineStore.locateAndSelectClip(diag.clipId)"
            >
              <CornerUpRight class="size-3" />
              {{ t("preview.errors.locateClip") }}
            </button>
          </li>
        </ul>
      </div>

      <!-- Controls Overlay: Camera View + Zoom + Fullscreen -->
      <div class="preview-view-tools absolute top-2.5 right-2.5 z-10 flex items-center gap-0.5 rounded-lg border p-0.5" @mousedown.stop @wheel.stop>
        <Button v-if="groupPreview" type="button" variant="ghost" size="icon" data-ui="toggle-group-context"
          class="size-7" :class="{ 'bg-secondary text-secondary-foreground': groupContextEnabled }"
          :aria-pressed="groupContextEnabled" :aria-label="t('preview.groupContext')" :title="t('preview.groupContext')"
          @click="refreshGroupPreview(!groupContextEnabled, localClockMs())">
          <Layers class="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="sm" data-ui="toggle-camera-scene"
          class="px-1.5 text-[11px]" :class="{ 'bg-secondary text-secondary-foreground': sceneMode }"
          :aria-pressed="sceneMode" :aria-label="t('camera.scene.title')" :title="t('camera.scene.hint')" @click="toggleScene">
          <Box /><span class="camera-label">{{ t("camera.scene.title") }}</span>
        </Button>
        <button
          v-if="!sceneMode"
          type="button"
          @click="timelineStore.toggleCameraPreview()"
          class="inline-flex h-7 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium transition-colors"
          :class="
            timelineStore.cameraPreviewEnabled
              ? 'bg-secondary text-secondary-foreground'
              : 'bg-surface text-muted-foreground hover:bg-accent hover:text-foreground'
          "
          :aria-pressed="timelineStore.cameraPreviewEnabled"
          :aria-label="timelineStore.cameraPreviewEnabled ? t('camera.preview.activeCamera') : t('camera.preview.orthographic2d')"
          :title="t('camera.preview.toggleTitle')"
          data-ui="toggle-camera-view"
        >
          <Camera class="size-3.5" />
          <span class="camera-label">{{
            timelineStore.cameraPreviewEnabled ? t("camera.preview.activeCamera") : t("camera.preview.orthographic2d")
          }}</span>
        </button>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-ui="toggle-pen-tool"
          class="size-7 p-0"
          :class="{ 'bg-secondary text-secondary-foreground': drawingTool === 'pen' }"
          :disabled="!canDraw"
          :aria-pressed="drawingTool === 'pen'"
          :aria-label="t('preview.pen.title')"
          :title="cameraInView || sceneMode ? t('preview.pen.requires2d') : t('preview.pen.hint')"
          @click="drawingTool = drawingTool === 'pen' ? null : 'pen'"
        >
          <PenTool />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-ui="toggle-freehand"
          class="size-7 p-0"
          :class="{ 'bg-secondary text-secondary-foreground': drawingTool === 'pencil' }"
          :disabled="!canDraw"
          :aria-pressed="drawingTool === 'pencil'"
          :aria-label="t('preview.pencil.tool')"
          :title="cameraInView || sceneMode ? t('preview.pen.requires2d') : t('preview.pencil.tool')"
          @click="drawingTool = drawingTool === 'pencil' ? null : 'pencil'"
        >
          <Pencil />
        </Button>
        <button
          v-if="!sceneMode"
          type="button"
          data-ui="toggle-composition-guides"
          class="inline-flex h-7 w-7 items-center justify-center rounded-sm transition-colors"
          :class="
            compositionGuidesEnabled
              ? 'bg-secondary text-secondary-foreground'
              : 'bg-surface text-muted-foreground hover:bg-accent hover:text-foreground'
          "
          :aria-pressed="compositionGuidesEnabled"
          :aria-label="t('preview.guides.toggle')"
          :title="t('preview.guides.toggle')"
          @click="compositionGuidesEnabled = !compositionGuidesEnabled"
        >
          <Grid3x3 class="size-3.5" />
        </button>

        <OnionSkinSettings
          v-if="!sceneMode"
          v-model="onionSkin"
          :empty-selection="!timelineStore.selectedClipIds.length"
          :portal-to="isFullscreen ? containerRef ?? undefined : undefined"
        />

        <div v-if="!sceneMode" ref="referencePopoverRef" class="preview-reference-anchor relative">
          <button
            type="button"
            data-ui="toggle-reference-popover"
            class="inline-flex h-7 w-7 items-center justify-center rounded-sm transition-colors"
            :class="
              isReferenceMenuOpen || backdropMode === 'checkerboard' || referenceMedia
                ? 'bg-secondary text-secondary-foreground'
                : 'bg-surface text-muted-foreground hover:bg-accent hover:text-foreground'
            "
            :aria-expanded="isReferenceMenuOpen"
            :aria-label="t('preview.reference.toggle')"
            :title="t('preview.reference.toggle')"
            @click="isReferenceMenuOpen = !isReferenceMenuOpen"
          >
            <ImageIcon class="size-3.5" />
          </button>

          <input
            ref="referenceFileInputRef"
            type="file"
            class="hidden"
            accept="video/*,image/*"
            data-ui="preview-reference-file-input"
            @change="handleReferenceFileChange"
          />

          <div
            v-if="isReferenceMenuOpen"
            data-ui="preview-reference-popover"
            class="preview-reference-popover absolute top-full right-0 z-30 mt-2 w-64 space-y-2.5 rounded-lg border border-border bg-popover p-2.5 text-xs text-popover-foreground select-none"
            @mousedown.stop
            @wheel.stop
            @keydown.esc.stop="isReferenceMenuOpen = false"
          >
            <div class="grid grid-cols-2 gap-1 rounded-md bg-surface p-0.5">
              <button
                type="button"
                data-ui="reference-backdrop-black"
                class="h-7 rounded-sm px-2 text-xs font-medium transition-colors"
                :class="
                  backdropMode === 'black'
                    ? 'bg-secondary text-secondary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                "
                :aria-pressed="backdropMode === 'black'"
                @click="setBackdropMode('black')"
              >
                {{ t("preview.reference.backdropBlack") }}
              </button>
              <button
                type="button"
                data-ui="reference-backdrop-checkerboard"
                class="h-7 rounded-sm px-2 text-xs font-medium transition-colors"
                :class="
                  backdropMode === 'checkerboard'
                    ? 'bg-secondary text-secondary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                "
                :aria-pressed="backdropMode === 'checkerboard'"
                @click="setBackdropMode('checkerboard')"
              >
                {{ t("preview.reference.backdropCheckerboard") }}
              </button>
            </div>

            <div class="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-ui="reference-media-upload"
                class="h-7 min-w-0 flex-1 justify-start gap-1.5 bg-surface px-2 text-xs"
                :title="referenceMedia ? referenceMedia.name : t('preview.reference.chooseMedia')"
                @click="openReferenceFilePicker"
              >
                <Upload class="size-3.5 shrink-0" />
                <span class="min-w-0 truncate">
                  {{ referenceMedia ? referenceMedia.name : t("preview.reference.chooseMedia") }}
                </span>
              </Button>
              <Button
                v-if="referenceMedia"
                type="button"
                variant="ghost"
                size="icon"
                data-ui="reference-media-clear"
                class="shrink-0 text-muted-foreground hover:text-destructive"
                :title="t('preview.reference.clearMedia')"
                :aria-label="t('preview.reference.clearMedia')"
                @click="handleClearReferenceMedia"
              >
                <Trash2 class="size-3.5" />
              </Button>
            </div>

            <template v-if="referenceMedia">
              <div class="space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-muted-foreground">{{ t("preview.reference.opacity") }}</span>
                  <span class="font-mono text-foreground tabular-nums" data-ui="reference-opacity-value">
                    {{ referenceOpacity }}%
                  </span>
                </div>
                <Slider
                  data-ui="reference-opacity-slider"
                  :model-value="[referenceOpacity]"
                  :min="PREVIEW_REFERENCE_MIN_OPACITY"
                  :max="PREVIEW_REFERENCE_MAX_OPACITY"
                  :step="1"
                  :aria-label="t('preview.reference.opacity')"
                  @update:model-value="handleReferenceOpacityChange"
                />
              </div>

              <template v-if="referenceMedia.kind === 'video'">
                <div class="flex items-center justify-between gap-2">
                  <label for="preview-reference-offset" class="text-muted-foreground">
                    {{ t("preview.reference.offsetMs") }}
                  </label>
                  <div class="flex items-center gap-1">
                    <ScrubNumberInput
                      id="preview-reference-offset"
                      field="offsetMs"
                      :model-value="referenceOffsetMs"
                      :step="10"
                      :precision="0"
                      data-ui="reference-offset-input"
                      class="w-24 flex-none px-2"
                      @commit="setReferenceOffsetMs"
                    />
                    <span class="font-mono text-[11px] text-muted-foreground">ms</span>
                  </div>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <label for="preview-reference-mute" class="text-muted-foreground">
                    {{ t("preview.reference.muteVideo") }}
                  </label>
                  <Switch
                    id="preview-reference-mute"
                    data-ui="reference-mute-switch"
                    :model-value="referenceMuted"
                    @update:model-value="value => setReferenceMuted(Boolean(value))"
                  />
                </div>
                <Button class="w-full" size="sm" variant="outline" data-ui="reference-detect-shots"
                  @click="isReferenceMenuOpen = false; timelineStore.shotCutDialogOpen = true">
                  <Scan />{{ t("timeline.shots.title") }}
                </Button>
              </template>
            </template>
          </div>
        </div>

        <div class="mx-0.5 h-4 border-l border-border"></div>

        <button @click="nudgeZoom(1)" class="ui-icon-button" :title="t('preview.zoom.in')">
          <Plus class="size-4" />
        </button>

        <button
          @click="fitView()"
          class="inline-flex h-7 min-w-12 items-center justify-center rounded-sm bg-surface px-1.5 font-mono text-xs text-foreground tabular-nums transition-colors hover:bg-accent"
          :title="t('preview.zoom.fitToWindow')"
        >
          {{ displayZoom }}
        </button>

        <button @click="nudgeZoom(-1)" class="ui-icon-button" :title="t('preview.zoom.out')">
          <Minus class="size-4" />
        </button>

        <div class="mx-0.5 h-4 border-l border-border"></div>

        <button
          @click="toggleFullscreen"
          class="ui-icon-button"
          :title="isFullscreen ? t('preview.fullscreen.exit') : t('preview.fullscreen.enter')"
        >
          <Minimize v-if="isFullscreen" class="size-4" />
          <Maximize v-else class="size-4" />
        </button>
      </div>

      <!-- Transform Wrapper -->
      <div class="absolute top-0 left-0" :class="{ 'invisible pointer-events-none': sceneMode }" :style="contentStyle">
        <div
          ref="danmakuRef"
          id="danmaku"
          class="preview-canvas group relative flex items-center justify-center select-none"
          :class="backdropMode === 'checkerboard' ? 'preview-canvas--checkerboard' : 'bg-black'"
          :style="{ width: canvasWidth + 'px', height: canvasHeight + 'px' }"
          @click.capture="handleDanmakuClickCapture"
        >
          <!-- Session-only local reference image/video layer (below .bas-danmaku z-10) -->
          <div
            v-if="referenceMedia"
            v-show="!sceneMode"
            data-ui="preview-reference-layer"
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden"
            :style="{ opacity: referenceOpacity / 100 }"
          >
            <img
              v-if="referenceMedia.kind === 'image'"
              :key="`ref-img-${referenceMedia.url}`"
              data-ui="preview-reference-image"
              :src="referenceMedia.url"
              alt=""
              draggable="false"
              class="h-full w-full object-contain select-none"
            />
            <video
              v-else
              :key="`ref-vid-${referenceMedia.url}`"
              ref="referenceVideoRef"
              data-ui="preview-reference-video"
              :src="referenceMedia.url"
              :muted="videoMuted"
              playsinline
              preload="auto"
              class="h-full w-full object-contain select-none"
              @loadedmetadata="handleReferenceVideoLoadedMetadata"
            />
          </div>

          <!-- BAS renders danmaku items here -->

          <OnionSkinCanvas
            v-if="onionSkin.enabled && !sceneMode && !isPlaying"
            :config="onionSkin"
            :revision="onionRevision"
            :frozen="transforming"
            :resources="danmuById"
            :camera-scene="previewCameraScene"
            :group-preview="groupPreview"
          />

          <!-- Safe Area & Rule-of-Thirds Overlay (inside scaled canvas, hidden in playback & 3D scene mode) -->
          <div
            v-if="compositionGuidesEnabled && !sceneMode && !isPlaying"
            data-ui="preview-composition-guides"
            aria-hidden="true"
            class="preview-composition-guides pointer-events-none absolute inset-0 overflow-hidden"
            :style="{ '--preview-inverse-scale': 1 / (scale || 1) }"
          >
            <div
              data-guide-part="safe-top"
              class="preview-guide-occlusion preview-guide-occlusion--top absolute inset-x-0 top-0"
              :style="{ height: `${PREVIEW_SAFE_AREA_INSETS.topPercent}%` }"
            />
            <div
              data-guide-part="safe-bottom"
              class="preview-guide-occlusion preview-guide-occlusion--bottom absolute inset-x-0 bottom-0"
              :style="{ height: `${PREVIEW_SAFE_AREA_INSETS.bottomPercent}%` }"
            />
            <div
              data-guide-part="safe-frame"
              class="preview-guide-safe-frame absolute"
              :style="{
                top: `${PREVIEW_SAFE_AREA_INSETS.topPercent}%`,
                bottom: `${PREVIEW_SAFE_AREA_INSETS.bottomPercent}%`,
                left: `${PREVIEW_SAFE_AREA_INSETS.leftPercent}%`,
                right: `${PREVIEW_SAFE_AREA_INSETS.rightPercent}%`
              }"
            />
            <div
              v-for="pct in PREVIEW_RULE_OF_THIRDS_PERCENTS"
              :key="`thirds-v-${pct}`"
              data-guide-part="thirds-vertical"
              class="preview-guide-thirds preview-guide-thirds--vertical absolute inset-y-0"
              :style="{ left: `${pct}%` }"
            />
            <div
              v-for="pct in PREVIEW_RULE_OF_THIRDS_PERCENTS"
              :key="`thirds-h-${pct}`"
              data-guide-part="thirds-horizontal"
              class="preview-guide-thirds preview-guide-thirds--horizontal absolute inset-x-0"
              :style="{ top: `${pct}%` }"
            />
          </div>

          <FreehandPencil
            v-if="containerRef"
            :active="drawingTool === 'pencil' && canDraw"
            :viewport="containerRef"
            :scale="scale"
            @cancel="drawingTool = null"
          />
          <PenOverlay
            v-if="drawingTool === 'pen' && canDraw"
            :scale="scale"
            @cancel="drawingTool = null"
            @finish="finishDrawing"
          />
          <TransformControls
            v-if="!drawingTool && !isPlaying && !sceneMode && previewTransformItems.length"
            :items="previewTransformItems"
            :smart-guides-enabled="smartGuidesEnabled"
            :selected-clip-id="timelineStore.selectedClipId"
            :selected-clip-ids="timelineStore.selectedClipIds"
            :container-width="canvasWidth"
            :container-height="canvasHeight"
            :canvas-scale="scale"
            :motion-path-context="selectedMotionPathContext"
            :selected-keyframe-id="timelineStore.selectedKeyframeId"
            :current-time-ms="rootTimeMs"
            :keyframe-tolerance-ms="getKeyframeToleranceMs(timelineStore.fps)"
            @select="handleTransformSelection"
            @gesture-change="transforming = $event"
            @commit="handleTransformCommit"
            @nudge="handleCanvasNudge"
            @select-motion-path-waypoint="handleSelectMotionPathWaypoint"
            @commit-motion-path-waypoint="handleCommitMotionPathWaypoint"
          />
        </div>
      </div>
      <CameraScene v-if="sceneMode" ref="scene" v-model:zoom="sceneZoom"
        :group-preview="groupPreview"
        :canvas-width="canvasWidth" :canvas-height="canvasHeight" />
    </div>

    <!-- Playback Controls -->
    <PreviewPlaybackBar
      :monitor-prefs="monitorPrefs"
      :meter="monitor.meter"
      :has-monitor-markers="hasMonitorMarkers"
      @update-monitor="monitor.update"
      :current-timecode="currentTimecode"
      :duration-timecode="durationTimecode"
      :is-playing="isPlaying"
      :playback-rate="timelineStore.playbackRate"
      :loop-enabled="timelineStore.loopEnabled"
      :zoom-display-label="displayZoom"
      :is-at-fit="sceneMode ? false : isAtFit"
      :zoom-percent="sceneMode ? sceneZoom : zoomPercent"
      :canvas-width="canvasWidth"
      :canvas-height="canvasHeight"
      :fps="timelineStore.fps"
      :time-display-mode="timelineStore.timeDisplayMode"
      :duration-ms="timelineStore.duration"
      @play-from-start="playFromStart"
      @play-around="playAroundPlayhead"
      @seek-to-start="seekToStart"
      @step-prev-frame="stepByFrames(-1)"
      @toggle-play="togglePlay"
      @step-next-frame="stepByFrames(1)"
      @skip-forward="skipForward"
      @toggle-loop="timelineStore.toggleLoop()"
      @set-playback-rate="timelineStore.setPlaybackRate"
      @cycle-time-mode="timelineStore.cycleTimeDisplayMode()"
      @seek-to-time="handleTimecodeJump"
      @fit-to-screen="fitView"
      @set-viewport-percent="changeZoom"
      @set-canvas-resolution="setCanvasResolution"
    />
  </div>
</template>

<style scoped>
.preview-panel {
  container: preview-panel / size;
}

.preview-viewport {
  container-type: size;
  background-image: radial-gradient(
    circle,
    color-mix(in oklab, var(--muted-foreground) 25%, transparent) 0.75px,
    transparent 1px
  );
  background-position: center;
  background-size: 16px 16px;
}

.preview-canvas {
  /* BAS 的百分比与选框必须共用整个工程画布，边线不能占用布局尺寸。 */
  outline: 1px solid color-mix(in oklab, var(--muted-foreground) 40%, var(--preview));
  outline-offset: -1px;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.16), 0 8px 24px rgb(0 0 0 / 0.24);
}

.preview-canvas--checkerboard {
  background-color: color-mix(in oklab, var(--muted-foreground) 38%, var(--background));
  background-image: conic-gradient(
    color-mix(in oklab, var(--muted-foreground) 52%, var(--background)) 90deg,
    transparent 90deg 180deg,
    color-mix(in oklab, var(--muted-foreground) 52%, var(--background)) 180deg 270deg,
    transparent 270deg
  );
  background-size: 16px 16px;
}

.preview-view-tools {
  max-width: calc(100% - 1.25rem);
  flex-wrap: wrap;
  justify-content: flex-end;
  border-color: var(--border);
  background: var(--panel);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.12);
}

@container preview-panel (width < 36rem) {
  .preview-view-tools .camera-label {
    display: none;
  }
}

.preview-reference-popover {
  max-height: calc(100cqh - 3.75rem);
  max-width: calc(100cqw - 1.5rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.24);
}

/* Keep the toolbar inside the clipped panel, above the measured canvas viewport. */
@container preview-panel (height < 20rem) {
  .preview-viewport:not(:fullscreen) {
    margin-top: 2.25rem;
    overflow: visible;
  }
  .preview-viewport:not(:fullscreen) .preview-view-tools {
    top: -2.125rem;
    right: 0.25rem;
  }
  .preview-viewport:not(:fullscreen) .preview-reference-popover {
    max-height: calc(100cqh - 0.75rem);
  }
}

@container preview-panel (width < 29rem) {
  .preview-view-tools {
    gap: 1px;
  }
  .preview-view-tools > button:not(.min-w-12),
  .preview-reference-anchor > button {
    width: 1.5rem;
    padding-inline: 0;
  }
  .preview-reference-anchor {
    position: static;
  }
  .preview-view-tools > .border-l {
    display: none;
  }
}

.preview-view-tools button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.preview-composition-guides {
  --preview-screen-pixel: calc(var(--preview-inverse-scale, 1) * 1px);
  z-index: 50;
}

.preview-guide-occlusion {
  background: var(--guide-safe-tint);
}

.preview-guide-occlusion--top {
  border-bottom: var(--preview-screen-pixel) dashed color-mix(in oklab, var(--guide-safe) 75%, transparent);
}

.preview-guide-occlusion--bottom {
  border-top: var(--preview-screen-pixel) dashed color-mix(in oklab, var(--guide-safe) 75%, transparent);
}

.preview-guide-safe-frame {
  border: var(--preview-screen-pixel) dashed color-mix(in oklab, var(--guide-safe) 65%, transparent);
}

.preview-guide-thirds--vertical {
  width: var(--preview-screen-pixel);
  background: var(--guide-thirds);
}

.preview-guide-thirds--horizontal {
  height: var(--preview-screen-pixel);
  background: var(--guide-thirds);
}
</style>
