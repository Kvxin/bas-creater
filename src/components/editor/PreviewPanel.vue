<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Box, Camera, CornerUpRight, Grid3x3, Minus, Plus, Maximize, Minimize } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import CameraScene from "./preview/CameraScene.vue";
import basService, { parseBasDSL } from "@/utils/bas";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { useAudioStore } from "@/stores/audio";
import { usePreviewViewport } from "@/composables/usePreviewViewport";
import { isSafeSeekParsedTarget } from "@/core/buttonTarget";
import { buildCameraSceneContext, unprojectScreenDanmuChanges } from "@/core/camera";
import {
  basNameForClip,
  compileTimelineToBas,
  resolveBasParseError,
  type BasDiagnostic
} from "@/core/compiler";
import { getAudioEngine } from "@/utils/audio/audio-engine";
import { scheduleAudioPlayback } from "@/utils/audio/audio-playback";
import { measurePreviewPaint, startPreviewMeasurement } from "@/utils/previewPerformance";
import { isEditableEventTarget } from "@/utils/keyboard";
import TransformControls from "./controls/TransformControls.vue";
import PreviewPlaybackBar from "./preview/PreviewPlaybackBar.vue";
import {
  PREVIEW_RULE_OF_THIRDS_PERCENTS,
  PREVIEW_SAFE_AREA_INSETS,
  clampCanvasDimension,
  toPreviewTimecode
} from "./preview/previewConstants";
import { getFrameDurationMs, getPlaybackLoopEpsilonMs } from "@/core/timeline";
import { isClipActiveAtPlayhead } from "@/core/canvasZOrder";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip } from "@/types/timeline";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveDanmuAtTime,
  pickKeyframePropertiesForResource
} from "@/core/keyframes";

const { t } = useI18n();

const SKIP_FORWARD_MS = 5000;

// 当前画布分辨率（默认匹配原有 800×450）
const canvasWidth = ref(800);
const canvasHeight = ref(450);

// Stores
const timelineStore = useTimelineStore();
const danmuStore = useDanmuStore();
const audioStore = useAudioStore();

const containerRef = ref<HTMLElement | null>(null);
const danmakuRef = ref<HTMLElement | null>(null);
let canvasObserver: ResizeObserver | null = null;
let measuredDefinitions: Array<{ name: string; type: string; attrs: Record<string, unknown> }> = [];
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
    const names = new Map(
      timelineStore.tracks
        .flatMap(track => track.clips)
        .filter(clip => clip.kind === "resource")
        .map(clip => [basNameForClip(clip.id), clip.id])
    );
    const numeric = (value: unknown, proportion: number) => {
      if (typeof value === "number") return value;
      if (!value || typeof value !== "object" || !("value" in value)) return NaN;
      const item = value as { value: number; numType?: string };
      return item.numType === "percent" ? (item.value * proportion) / 100 : item.value;
    };
    for (const definition of measuredDefinitions) {
      const id = names.get(definition.name);
      if (!id || definition.type !== "DefText") continue;
      const attrs = definition.attrs;
      const fontSize = numeric(attrs.fontSize, canvas.offsetWidth);
      let width = numeric(attrs.width, canvas.offsetWidth);
      let height = numeric(attrs.height, canvas.offsetHeight);
      if (!width || !height) {
        context.font = `${numeric(attrs.bold, canvas.offsetWidth) ? "bold " : ""} ${fontSize}px ${attrs.fontFamily}`;
        width = context.measureText(String(attrs.content)).width;
        height = fontSize;
      }
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) sizes[id] = { width, height };
    }
  }
  timelineStore.parentReferenceSizes = sizes;
};

const isPlaying = computed(() => timelineStore.isPlaying);
const sceneMode = ref(false);
const compositionGuidesEnabled = ref(false);

const danmuById = computed(() => new Map(danmuStore.danmus.map(item => [item.id, item])));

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

const previewCameraScene = computed(() =>
  buildCameraSceneContext(timelineStore.tracks, { disabled: !timelineStore.cameraPreviewEnabled })
);

const previewEntryMeta = computed(() => {
  const reference = timelineStore.canvasReferenceSize ?? undefined;
  const cameraScene = previewCameraScene.value;
  const resources = danmuById.value;
  const cameraEnabled = timelineStore.cameraPreviewEnabled;

  const entries: Array<{
    clip: Extract<TimelineClip, { kind: "resource" }>;
    danmu: AnyDanmu;
    staticEffectiveDanmu: AnyDanmu | null;
    cameraRig: boolean;
    trackLocked: boolean;
  }> = [];

  for (const track of timelineStore.trackLanes) {
    if (!track.visible) continue;
    const trackLocked = Boolean(track.locked);
    for (const clip of track.clips) {
      if (clip.kind !== "resource") continue;
      const resource = resources.get(clip.resourceId);
      if (!resource) continue;
      const danmu = (clip.overrides ? { ...resource, ...clip.overrides } : resource) as AnyDanmu;
      const isTimeVarying =
        Boolean(clip.keyframes?.length) ||
        Boolean(clip.effects?.length) ||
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

  const currentTime = timelineStore.currentTime;
  const reference = timelineStore.canvasReferenceSize ?? undefined;
  const cameraScene = previewCameraScene.value;
  const items: Array<{
    clipId: string;
    parentClipId?: string;
    danmu: AnyDanmu;
    cameraRig?: boolean;
    activeAtPlayhead?: boolean;
    trackLocked?: boolean;
  }> = [];

  for (const entry of previewEntryMeta.value) {
    const { clip, danmu, staticEffectiveDanmu, cameraRig, trackLocked } = entry;
    let effectiveDanmu = staticEffectiveDanmu;
    if (!effectiveDanmu) {
      try {
        effectiveDanmu = getEffectiveDanmuAtTime(danmu, clip, currentTime, null, reference, cameraScene);
      } catch {
        continue;
      }
    }

    const activeAtPlayhead = isClipActiveAtPlayhead(clip, currentTime);

    items.push({
      clipId: clip.id,
      parentClipId: clip.parentClipId,
      danmu: effectiveDanmu,
      cameraRig,
      activeAtPlayhead,
      trackLocked
    });
  }

  return items;
});

/** 设置画布分辨率 */
const setCanvasResolution = (w: number, h: number) => {
  canvasWidth.value = clampCanvasDimension(w);
  canvasHeight.value = clampCanvasDimension(h);
  nextTick(() => {
    fitToScreen();
    if (needsRecompile.value) void compileAndLoad(true);
  });
};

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
          timelineTimeMs: timelineStore.currentTime,
          scene: previewCameraScene.value,
          reference: timelineStore.canvasReferenceSize ?? undefined
        });
      }
    }
    const keyframeProperties = pickKeyframePropertiesForResource(resource, resolvedChanges);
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

const schedulePreview = () => {
  if (previewFrame !== null || previewUnmounted) return;
  if (import.meta.env.DEV && previewRequestedAt === undefined) previewRequestedAt = performance.now();
  previewFrame = requestAnimationFrame(() => {
    previewFrame = null;
    if (!timelineStore.isPlaying) void compileAndLoad(true);
  });
};

// ---- Audio Engine 播放 ----

const audioEngine = getAudioEngine();
let audioPlaybackRequestId = 0;

const activeLoopBounds = computed(() => timelineStore.playbackLoopBounds);

const isAtTimelineEnd = (timeMs = timelineStore.currentTime) => {
  const epsilonMs = Math.min(1000 / 60, getFrameDurationMs(timelineStore.fps) * 0.5);
  return timelineStore.duration > 0 && timeMs >= timelineStore.duration - epsilonMs;
};

async function startAudioPlayback(startTimeMs: number) {
  const requestId = ++audioPlaybackRequestId;
  const loopBounds = activeLoopBounds.value;
  await scheduleAudioPlayback({
    audioEngine,
    tracks: timelineStore.tracks,
    audioResources: audioStore.audioResources,
    startTimeMs,
    windowEndMs: loopBounds?.endMs ?? null,
    isStillActive: () => requestId === audioPlaybackRequestId && timelineStore.isPlaying,
    isClipMuted: clip => timelineStore.isClipMuted(clip),
    getEffectiveVolume: clip => timelineStore.getEffectiveVolume(clip),
    getCurrentTimeMs: () => basService.getCurrentTime(),
    onLoadError: (clipId, err) => {
      console.warn(`[PreviewPanel] Failed to load audio for clip ${clipId}:`, err);
    }
  });
}

function stopAudioPlayback() {
  audioPlaybackRequestId++;
  audioEngine.stopAll();
}

const startSyncLoop = () => {
  if (animationFrameId) cancelAnimationFrame(animationFrameId);
  const loop = () => {
    if (timelineStore.isPlaying) {
      const currentTime = basService.getCurrentTime();
      const loopBounds = activeLoopBounds.value;

      if (loopBounds) {
        const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
        if (currentTime >= loopBounds.endMs - epsilonMs) {
          seekTimeline(loopBounds.startMs);
          animationFrameId = requestAnimationFrame(loop);
          return;
        }
      } else if (isAtTimelineEnd(currentTime)) {
        finishPlaybackAtEnd();
        return;
      }

      publishingClock = true;
      timelineStore.setCurrentTime(currentTime);
      publishingClock = false;
      animationFrameId = requestAnimationFrame(loop);
    }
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
  playbackRequestId++;
  stopAudioPlayback();
  basService.pause();
  timelineStore.isPlaying = false;
  stopSyncLoop();

  const targetTime = Math.max(0, Math.min(seekTimeMs ?? basService.getCurrentTime(), timelineStore.duration));
  seekTimeline(targetTime);
}

function finishPlaybackAtEnd() {
  stopPlayback(timelineStore.duration);
}

function seekTimeline(timeMs: number) {
  const previousTime = timelineStore.currentTime;
  timelineStore.setCurrentTime(timeMs);
  if (timelineStore.currentTime === previousTime && basInitialized.value) {
    basService.seek(timelineStore.currentTime / 1000, true);
    if (timelineStore.isPlaying) void startAudioPlayback(timelineStore.currentTime);
  }
}

const handleBasPlayerSeek = (sec: number) => {
  if (!timelineStore.isPlaying || !basInitialized.value || !Number.isFinite(sec)) return;
  const clampedMs = Math.max(0, Math.min(sec * 1000, timelineStore.duration));
  const loopBounds = activeLoopBounds.value;
  if (loopBounds) {
    const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
    if (clampedMs >= loopBounds.endMs - epsilonMs) {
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
  try {
    const compileStart = measurement ? performance.now() : 0;
    const code = compileTimelineToBas(timelineStore.tracks, danmuStore.danmus, {
      audioResourceIds: audioStore.audioResources.map(resource => resource.id),
      reference: timelineStore.canvasReferenceSize ?? undefined,
      disableCamera: !timelineStore.cameraPreviewEnabled,
      onDiagnostic: diag => diagnostics.push(diag),
      onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
    });
    if (measurement) measurement.compileMs = performance.now() - compileStart;
    const blockingDiagnostics = diagnostics.filter(diag => diag.severity !== "warning");
    if (blockingDiagnostics.length) {
      if (revision !== previewRevision || previewUnmounted) {
        if (measurement) measurement.outcome = "superseded";
        return false;
      }
      if (measurement) measurement.outcome = "error";
      measurePreviewPaint(measurement);
      previewErrors.value = blockingDiagnostics;
      needsRecompile.value = true;
      return false;
    }
    if (code === loadedCode) {
      refreshParentReferenceSizes();
      if (seekToCurrent) basService.seek(timelineStore.currentTime / 1000, true);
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
      if (revision !== previewRevision || previewUnmounted) {
        if (measurement) measurement.outcome = "superseded";
        return false;
      }
      if (measurement) measurement.outcome = "error";
      measurePreviewPaint(measurement);
      previewErrors.value = [resolveBasParseError(error, code, ranges, timelineStore.tracks)];
      needsRecompile.value = true;
      return false;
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
    const targetSec = seekToCurrent ? timelineStore.currentTime / 1000 : basService.getCurrentTime() / 1000;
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
    seekButtonNames = nextSeekButtonNames;
    refreshParentReferenceSizes();
    loadedCode = code;
    previewErrors.value = [];
    needsRecompile.value = false;
    if (measurement) measurement.outcome = "loaded";
    measurePreviewPaint(measurement);
    return true;
  } catch (error) {
    if (revision !== previewRevision || previewUnmounted) {
      if (measurement) measurement.outcome = "superseded";
      return false;
    }
    if (measurement) measurement.outcome = "error";
    measurePreviewPaint(measurement);
    previewErrors.value = [{ message: error instanceof Error ? error.message : String(error) }];
    needsRecompile.value = true;
    return false;
  }
};

watch(
  () => timelineStore.activeGroupPath.join("/"),
  () => {
    stopPlayback(timelineStore.currentTime);
    ++previewRevision;
    needsRecompile.value = true;
    if (basInitialized.value && basService.isReady()) schedulePreview();
  }
);

watch(
  [() => danmuStore.danmus, () => timelineStore.tracks, () => audioStore.audioResources, () => timelineStore.cameraPreviewEnabled],
  () => {
    ++previewRevision;
    timelineStore.parentReferenceSizes = {};
    needsRecompile.value = true;
    if (!timelineStore.isPlaying && basInitialized.value && basService.isReady()) schedulePreview();
  },
  { deep: true }
);

watch(
  [() => timelineStore.tracks, () => audioStore.audioResources, activeLoopBounds],
  ([, , loopBounds]) => {
    if (!timelineStore.isPlaying) return;
    const currentMs = basService.getCurrentTime();
    if (loopBounds) {
      const epsilonMs = getPlaybackLoopEpsilonMs(timelineStore.fps, loopBounds);
      if (currentMs >= loopBounds.endMs - epsilonMs) {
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
    basService.seek(time / 1000, true);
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
      playbackRequestId++;
      stopAudioPlayback();
      basService.pause();
      stopSyncLoop();
      if (needsRecompile.value) schedulePreview();
    }
  }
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
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (
    isEditableEventTarget(event.target, "[role='slider'], [role='dialog']") ||
    isEditableEventTarget(document.activeElement, "[role='slider'], [role='dialog']") ||
    document.querySelector("[role='dialog']")
  ) {
    return;
  }
  if (event.code === "ArrowLeft") {
    event.preventDefault();
    stepByFrames(event.shiftKey ? -10 : -1);
    return;
  }
  if (event.code === "ArrowRight") {
    event.preventDefault();
    stepByFrames(event.shiftKey ? 10 : 1);
    return;
  }
  if (event.code === "KeyL" && !event.shiftKey && !event.repeat) {
    event.preventDefault();
    timelineStore.toggleLoop();
    return;
  }
  if (event.code === "Space" && !event.repeat && !target?.closest("button, [role='button']")) {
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
    const danmakuEl = document.getElementById("danmaku");
    if (danmakuEl) {
      try {
        basService.pause();
        basService.clear();
        basService.init({
          container: danmakuEl,
          player: {
            seek: handleBasPlayerSeek,
            pause: () => stopPlayback()
          }
        });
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
  ++previewRevision;
  if (previewFrame !== null) cancelAnimationFrame(previewFrame);
  unmountViewportListeners();
  canvasObserver?.disconnect();
  timelineStore.canvasReferenceSize = null;
  timelineStore.parentReferenceSizes = {};
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("keydown", handleGlobalPlaybackKeyDown);
  stopPlayback();
});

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

    basService.play();
    timelineStore.isPlaying = true;
    void startAudioPlayback(timelineStore.currentTime);
    startSyncLoop();
  }
};

const playFromStart = async () => {
  if (!basInitialized.value) return;
  if (timelineStore.duration <= 0) {
    stopPlayback(0);
    return;
  }
  stopPlayback();
  const requestId = ++playbackRequestId;

  seekTimeline(0);

  if (needsRecompile.value) {
    const compiled = await compileAndLoad(true);
    if (!compiled || requestId !== playbackRequestId) return;
  }

  basService.play();
  timelineStore.isPlaying = true;
  void startAudioPlayback(timelineStore.currentTime);
  startSyncLoop();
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
        class="absolute top-2 left-2 z-20 max-w-md space-y-1 rounded-sm bg-destructive p-2 text-xs text-destructive-foreground cursor-default"
        @mousedown.stop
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
        <Button type="button" variant="ghost" size="sm" data-ui="toggle-camera-scene"
          class="px-1.5 text-[11px]" :class="{ 'bg-secondary text-secondary-foreground': sceneMode }"
          :aria-pressed="sceneMode" :title="t('camera.scene.hint')" @click="toggleScene">
          <Box />{{ t("camera.scene.title") }}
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
          :title="t('camera.preview.toggleTitle')"
          data-ui="toggle-camera-view"
        >
          <Camera class="size-3.5" />
          <span>{{
            timelineStore.cameraPreviewEnabled ? t("camera.preview.activeCamera") : t("camera.preview.orthographic2d")
          }}</span>
        </button>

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
          class="preview-canvas group relative flex items-center justify-center border bg-black select-none"
          :style="{ width: canvasWidth + 'px', height: canvasHeight + 'px' }"
          @click.capture="handleDanmakuClickCapture"
        >
          <!-- BAS renders danmaku items here -->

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

          <!-- Transform Controls Overlay -->
          <TransformControls
            v-if="!isPlaying && !sceneMode && previewTransformItems.length"
            :items="previewTransformItems"
            :selected-clip-id="timelineStore.selectedClipId"
            :selected-clip-ids="timelineStore.selectedClipIds"
            :container-width="canvasWidth"
            :container-height="canvasHeight"
            :canvas-scale="scale"
            @select="handleTransformSelection"
            @commit="handleTransformCommit"
          />
        </div>
      </div>
      <CameraScene v-if="sceneMode" ref="scene" v-model:zoom="sceneZoom"
        :canvas-width="canvasWidth" :canvas-height="canvasHeight" />
    </div>

    <!-- Playback Controls -->
    <PreviewPlaybackBar
      :current-timecode="currentTimecode"
      :duration-timecode="durationTimecode"
      :is-playing="isPlaying"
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
      @seek-to-start="seekToStart"
      @step-prev-frame="stepByFrames(-1)"
      @toggle-play="togglePlay"
      @step-next-frame="stepByFrames(1)"
      @skip-forward="skipForward"
      @toggle-loop="timelineStore.toggleLoop()"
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
  container: preview-panel / inline-size;
}

.preview-viewport {
  background-image: radial-gradient(
    circle,
    color-mix(in oklab, var(--muted-foreground) 25%, transparent) 0.75px,
    transparent 1px
  );
  background-position: center;
  background-size: 16px 16px;
}

.preview-canvas {
  border-color: color-mix(in oklab, var(--muted-foreground) 40%, var(--preview));
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.16), 0 8px 24px rgb(0 0 0 / 0.24);
}

.preview-view-tools {
  border-color: var(--border);
  background: var(--panel);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.12);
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
