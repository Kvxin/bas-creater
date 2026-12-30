import { parseStartTimeInput } from "@/core/basImport";
import { getBaseKeyframeTimeMs, normalizeKeyframes } from "@/core/keyframes";
import { createTimelineId, getTrackLanes } from "@/core/timelineGroups";
import type {
  PlaybackLoopBounds,
  TimelineDisplayMode,
  KeyframeSelectionKey,
  TimelineMarker,
  TimelineSnapCandidate,
  TimelineSnapKind,
  TimelineClip,
  TimelineTrack,
  TimelineWorkArea,
  TimelineWorkAreaRange
} from "@/types/timeline";

export const DEFAULT_TIMELINE_FPS = 30;
export const TIMELINE_FPS_PRESETS = [24, 25, 30, 60] as const;
export const MIN_TIMELINE_FPS = 1;
export const MAX_TIMELINE_FPS = 240;

export const MIN_TIMELINE_ZOOM = 0.1;
export const MAX_TIMELINE_ZOOM = 1200;
export const DEFAULT_TIMELINE_ZOOM = 50;
export const DEFAULT_SNAP_SCREEN_PX = 6;
export const TIMELINE_FIT_PADDING_PX = 8;
export const TIMELINE_FIT_DEFAULT_TAIL_WIDTH_PX = 28;
export const DEFAULT_PLAYHEAD_FOLLOW_LEAD_PX = 48;
export const DEFAULT_PLAYHEAD_FOLLOW_RIGHT_MARGIN_PX = 24;
export const MIN_WORK_AREA_DURATION_MS = 100;

export const PREVIEW_PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
export const DEFAULT_PREVIEW_PLAYBACK_RATE = 1;

export function normalizePlaybackRate(value?: number) {
  return PREVIEW_PLAYBACK_RATES.find(rate => rate === value) ?? DEFAULT_PREVIEW_PLAYBACK_RATE;
}

export function stepPlaybackRate(current: number, delta: number) {
  const index = PREVIEW_PLAYBACK_RATES.indexOf(normalizePlaybackRate(current));
  const steps = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return PREVIEW_PLAYBACK_RATES[Math.max(0, Math.min(index + steps, PREVIEW_PLAYBACK_RATES.length - 1))]!;
}

/**
 * 将时间量化到 0.1ms（与 BAS 编译器 `toFixed(4)` 秒的最小精度对齐），消除浮点累积尾差。
 */
export function roundTimelineMs(timeMs: number): number {
  if (!Number.isFinite(timeMs)) return 0;
  return Math.round(Math.max(0, timeMs) * 10) / 10;
}

export function clampTimelineFps(fps: number | undefined): number {
  if (typeof fps !== "number" || !Number.isFinite(fps)) return DEFAULT_TIMELINE_FPS;
  return Math.min(MAX_TIMELINE_FPS, Math.max(MIN_TIMELINE_FPS, fps));
}

export function getFrameDurationMs(fps = DEFAULT_TIMELINE_FPS): number {
  return 1000 / clampTimelineFps(fps);
}

export function getMinClipDurationMs(fps = DEFAULT_TIMELINE_FPS): number {
  return Math.max(1, roundTimelineMs(getFrameDurationMs(fps)));
}

export function getKeyframeToleranceMs(fps = DEFAULT_TIMELINE_FPS): number {
  return Math.min(15, Math.max(1, Math.floor(450 / clampTimelineFps(fps))));
}

// 统一的缩放逻辑：pixelsPerSecond = scale * 2
export function getPixelsPerSecond(scale: number): number {
  return scale * 2;
}

/**
 * 将时间轴缩放倍率量化到 0.01%（保留适配长工程所需小数，避免浮点尾差）。
 */
export function roundTimelineZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_TIMELINE_ZOOM;
  return Math.round(zoom * 100) / 100;
}

/**
 * 计算将工程全长（及末段最小显示宽度片段）完整纳入当前视口的缩放倍率。
 * 空工程或视口无效时回退 `defaultZoom`（默认 50%）。
 */
export function computeFitTimelineZoom(
  durationMs: number,
  viewportWidthPx: number,
  options: {
    tracks?: TimelineTrack[];
    paddingPx?: number;
    minEndWidthPx?: number;
    defaultZoom?: number;
    minZoom?: number;
    maxZoom?: number;
  } = {}
): number {
  const minZoom = options.minZoom ?? MIN_TIMELINE_ZOOM;
  const maxZoom = options.maxZoom ?? MAX_TIMELINE_ZOOM;
  const clampZoom = (zoom: number) => Math.min(maxZoom, Math.max(minZoom, zoom));
  const defaultZoom = clampZoom(roundTimelineZoom(options.defaultZoom ?? DEFAULT_TIMELINE_ZOOM));

  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(viewportWidthPx) || viewportWidthPx <= 0) {
    return defaultZoom;
  }

  const paddingPx = Math.max(0, options.paddingPx ?? TIMELINE_FIT_PADDING_PX);
  const usableWidthPx = Math.max(1, viewportWidthPx - paddingPx);
  const durationSec = durationMs / 1000;
  let maxPps = usableWidthPx / durationSec;

  const lanes = options.tracks ? getTrackLanes(options.tracks) : [];
  let hasClips = false;
  for (const track of lanes) {
    for (const clip of track.clips) {
      hasClips = true;
      const startSec = Math.max(0, clip.startTime) / 1000;
      const endSec = Math.max(startSec, (clip.startTime + clip.duration) / 1000);
      const minClipWidthPx = clip.kind === "group" ? 28 : 2;
      if (endSec > 0) {
        maxPps = Math.min(maxPps, usableWidthPx / endSec);
      }
      if (startSec > 0 && usableWidthPx > minClipWidthPx) {
        maxPps = Math.min(maxPps, (usableWidthPx - minClipWidthPx) / startSec);
      }
    }
  }

  if (!hasClips || options.minEndWidthPx !== undefined) {
    const tailWidthPx = Math.max(0, options.minEndWidthPx ?? TIMELINE_FIT_DEFAULT_TAIL_WIDTH_PX);
    if (usableWidthPx > tailWidthPx) {
      maxPps = Math.min(maxPps, (usableWidthPx - tailWidthPx) / durationSec);
    }
  }

  const rawZoom = maxPps / 2;
  const flooredZoom = Math.floor((rawZoom + 1e-9) * 100) / 100;
  return clampZoom(flooredZoom);
}

/**
 * 播放态翻页式（Page-Scroll）自动跟随计算：
 * - 内容不溢出或播放头仍在安全可视区间 `[scrollLeft, scrollLeft + viewport - margin)` 内时返回 `null`；
 * - 越出右触发线或位于视口左侧时，返回将播放头置于左侧前导余量后的新 `scrollLeft`（钳制到可滚动范围）。
 */
export function resolvePlayheadFollowScrollLeft(options: {
  playheadTimeMs: number;
  pixelsPerSecond: number;
  scrollLeft: number;
  viewportWidthPx: number;
  contentWidthPx: number;
  leadPaddingPx?: number;
  trailingTriggerMarginPx?: number;
}): number | null {
  const {
    playheadTimeMs,
    pixelsPerSecond,
    scrollLeft,
    viewportWidthPx,
    contentWidthPx
  } = options;

  if (
    !Number.isFinite(playheadTimeMs) ||
    !Number.isFinite(pixelsPerSecond) ||
    pixelsPerSecond <= 0 ||
    !Number.isFinite(viewportWidthPx) ||
    viewportWidthPx <= 0 ||
    !Number.isFinite(contentWidthPx)
  ) {
    return null;
  }

  const maxScrollLeft = Math.max(0, contentWidthPx - viewportWidthPx);
  if (maxScrollLeft <= 0) return null;

  const currentScroll = Math.max(0, Math.min(Number.isFinite(scrollLeft) ? scrollLeft : 0, maxScrollLeft));
  const playheadX = Math.max(0, (playheadTimeMs / 1000) * pixelsPerSecond);
  const leadPadding = Math.min(
    Math.max(0, options.leadPaddingPx ?? DEFAULT_PLAYHEAD_FOLLOW_LEAD_PX),
    viewportWidthPx * 0.15
  );
  const trailingMargin = Math.min(
    Math.max(0, options.trailingTriggerMarginPx ?? DEFAULT_PLAYHEAD_FOLLOW_RIGHT_MARGIN_PX),
    viewportWidthPx * 0.1
  );

  const isOutLeft = playheadX < currentScroll;
  const isOutRight = playheadX >= currentScroll + viewportWidthPx - trailingMargin;
  if (!isOutLeft && !isOutRight) return null;

  const nextScroll = Math.max(0, Math.min(maxScrollLeft, playheadX - leadPadding));
  if (Math.abs(nextScroll - currentScroll) < 0.5) return null;
  return nextScroll;
}

/**
 * 判定滚轮事件是否表达明确的横向滚动意图：
 * - `Shift + 纵向滚轮` 视为横向滚动；
 * - 非 Shift 时要求横向位移严格大于纵向位移，避免触控板竖滚伴随轻微横向抖动误触发播放跟随让位。
 */
export function isHorizontalTimelineWheelGesture(
  deltaX: number,
  deltaY: number,
  shiftKey: boolean
): boolean {
  const absX = Number.isFinite(deltaX) ? Math.abs(deltaX) : 0;
  const absY = Number.isFinite(deltaY) ? Math.abs(deltaY) : 0;
  if (shiftKey && absY > 0) return true;
  return absX > 0 && absX > absY;
}

/**
 * 根据 scale 获取网格对齐的基准时间单元（毫秒）
 * 用于毫秒模式吸附和计算基础网格
 */
export function getGridSize(scale: number): number {
  const pps = getPixelsPerSecond(scale);
  if (pps >= 800) return 10;
  if (pps >= 400) return 20;
  if (pps >= 200) return 50;
  if (pps >= 100) return 100;
  if (pps >= 40) return 250;
  if (pps >= 20) return 500;
  if (pps >= 8) return 1000;
  if (pps >= 4) return 2000;
  if (pps >= 1.5) return 5000;
  if (pps >= 0.5) return 10000;
  return 30000;
}

/**
 * 将给定的时间（毫秒）转换为像素宽度
 * @param scale 缩放比例
 * @param timeMs 毫秒值
 */
export function getGridPixel(scale: number, timeMs: number): number {
  const pps = getPixelsPerSecond(scale);
  return (timeMs / 1000) * pps;
}

/**
 * 从屏幕像素计算对应的时间（毫秒）
 * @param offsetX 像素偏移
 * @param scale 缩放比例
 */
export function getGridTime(offsetX: number, scale: number): number {
  const pps = getPixelsPerSecond(scale);
  if (pps === 0) return 0;
  const rawMs = (offsetX / pps) * 1000;
  const gridSize = getGridSize(scale);
  return Math.round(rawMs / gridSize) * gridSize;
}

/**
 * 获取长文本（例如：00:00.250 或 01:23）
 * @param timeMs 时间毫秒
 */
export function getLongText(timeMs: number): string {
  return formatTime(timeMs).str;
}

/**
 * 获取短文本（毫秒显示，仅在毫秒级显示）
 * @param timeMs 毫秒
 * @param scale 缩放比例
 */
export function getShortText(timeMs: number, scale: number): string {
  if (scale >= 80) {
    return `${roundTimelineMs(timeMs)}ms`;
  }
  return "";
}

/**
 * 格式化时间，支持毫秒显示
 * 返回格式：hh:mm:ss.xxx
 */
export function formatTime(timeMs: number) {
  const safeMs = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
  const roundedIntMs = Math.round(safeMs);
  const ms = roundedIntMs % 1000;
  let totalSeconds = Math.floor(roundedIntMs / 1000);

  const s = totalSeconds % 60;
  totalSeconds = Math.floor(totalSeconds / 60);

  const m = totalSeconds % 60;
  const h = Math.floor(totalSeconds / 60);

  return {
    h,
    m,
    s,
    ms,
    str:
      (h > 0 ? `${h < 10 ? "0" : ""}${h}:` : "") +
      `${m < 10 ? "0" : ""}${m}:` +
      `${s < 10 ? "0" : ""}${s}` +
      `.${ms.toString().padStart(3, "0")}`
  };
}

/**
 * 格式化帧时间码：HH:MM:SS:FF（或 MM:SS:FF）。
 * 加 0.01 帧容差以补偿 0.1ms 量化后的浮点截断（例如 30fps 第 1 帧 33.3ms * 30 / 1000 = 0.999）。
 */
export function formatFrameTimecode(
  timeMs: number,
  fps = DEFAULT_TIMELINE_FPS,
  options: { alwaysShowHours?: boolean } = {}
): string {
  const safeMs = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
  const safeFps = clampTimelineFps(fps);
  const nominalFps = Math.max(1, Math.round(safeFps));
  const totalFrames = Math.floor((safeMs * safeFps) / 1000 + 1e-2);
  const frames = totalFrames % nominalFps;
  const totalSeconds = Math.floor(totalFrames / nominalFps);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const frameDigits = nominalFps >= 100 ? 3 : 2;
  const pad2 = (value: number) => String(value).padStart(2, "0");
  const prefix = options.alwaysShowHours || h > 0 ? `${pad2(h)}:` : "";
  return `${prefix}${pad2(m)}:${pad2(s)}:${String(frames).padStart(frameDigits, "0")}`;
}

export function formatTimelineTime(
  timeMs: number,
  options: {
    mode?: TimelineDisplayMode;
    fps?: number;
    alwaysShowHours?: boolean;
  } = {}
): string {
  const mode = options.mode ?? "frames";
  if (mode === "milliseconds") {
    const formatted = formatTime(timeMs);
    if (!options.alwaysShowHours || formatted.h > 0) return formatted.str;
    return `00:${formatted.str}`;
  }
  return formatFrameTimecode(timeMs, options.fps, { alwaysShowHours: options.alwaysShowHours });
}

/** 非零步进的帧序号，保留负号以区分片头和越过片头的采样。 */
export function getSteppedFrameIndex(currentTimeMs: number, deltaFrames: number, fps: number): number {
  const exactFrame = (Math.max(0, currentTimeMs) * clampTimelineFps(fps)) / 1000;
  const nearestFrame = Math.round(exactFrame);
  if (Math.abs(exactFrame - nearestFrame) <= 0.02) return nearestFrame + deltaFrames;
  return deltaFrames > 0
    ? Math.ceil(exactFrame) + (deltaFrames - 1)
    : Math.floor(exactFrame) + (deltaFrames + 1);
}

/**
 * 按参考帧率逐帧步进：若当前游标位于两帧之间，首次步进先对齐到紧邻帧边界，避免累积漂移。
 */
export function stepFrameTimeMs(
  currentTimeMs: number,
  deltaFrames: number,
  fps = DEFAULT_TIMELINE_FPS,
  maxDurationMs = Number.POSITIVE_INFINITY
): number {
  const safeMax = Math.max(0, Number.isFinite(maxDurationMs) ? maxDurationMs : Number.POSITIVE_INFINITY);
  if (!Number.isFinite(deltaFrames) || deltaFrames === 0) {
    return Math.min(Math.max(0, roundTimelineMs(currentTimeMs)), safeMax);
  }
  const safeFps = clampTimelineFps(fps);
  const targetFrame = getSteppedFrameIndex(currentTimeMs, deltaFrames, safeFps);
  const nextMs = roundTimelineMs((Math.max(0, targetFrame) * 1000) / safeFps);
  return Math.min(Math.max(0, nextMs), safeMax);
}

export type RulerTick = {
  timeMs: number;
  kind: "major" | "medium" | "minor";
  label?: string;
};

function resolveCoarseRulerStep(pps: number): {
  minorMs: number;
  mediumEvery: number;
  majorEvery: number;
} {
  if (pps >= 40) return { minorMs: 500, mediumEvery: 2, majorEvery: 10 };
  if (pps >= 18) return { minorMs: 1000, mediumEvery: 5, majorEvery: 5 };
  if (pps >= 9) return { minorMs: 1000, mediumEvery: 5, majorEvery: 10 };
  if (pps >= 3) return { minorMs: 2000, mediumEvery: 5, majorEvery: 15 };
  if (pps >= 1.5) return { minorMs: 5000, mediumEvery: 6, majorEvery: 12 };
  if (pps >= 0.75) return { minorMs: 10_000, mediumEvery: 6, majorEvery: 12 };
  if (pps >= 0.3) return { minorMs: 30_000, mediumEvery: 5, majorEvery: 10 };
  return { minorMs: 60_000, mediumEvery: 5, majorEvery: 10 };
}

/**
 * 使用整数步进索引生成可视区标尺刻度，避免非整除帧长（如 33.33ms @ 30fps）的浮点取模误差。
 */
export function getRulerTicks(options: {
  startTimeMs: number;
  endTimeMs: number;
  scale: number;
  mode?: TimelineDisplayMode;
  fps?: number;
}): RulerTick[] {
  const pps = getPixelsPerSecond(options.scale);
  if (pps <= 0 || options.endTimeMs < 0) return [];
  const mode = options.mode ?? "frames";
  const safeFps = clampTimelineFps(options.fps);

  let minorMs = 1000;
  let mediumEvery = 5;
  let majorEvery = 10;
  let showMediumFrameLabel = false;

  if (mode === "frames") {
    const nominalFps = Math.max(1, Math.round(safeFps));
    const frameMs = 1000 / safeFps;
    const pxPerFrame = (frameMs / 1000) * pps;
    if (pxPerFrame >= 6) {
      minorMs = frameMs;
      mediumEvery = nominalFps % 10 === 0 ? 5 : nominalFps % 12 === 0 ? 6 : 5;
      majorEvery = nominalFps;
      showMediumFrameLabel = pxPerFrame * mediumEvery >= 56;
    } else if (pxPerFrame * 5 >= 8) {
      const stepFrames =
        nominalFps % 5 === 0 ? 5 : nominalFps % 6 === 0 ? 6 : Math.max(1, Math.round(nominalFps / 5));
      minorMs = frameMs * stepFrames;
      const stepsPerSec = Math.max(2, Math.round(nominalFps / stepFrames));
      mediumEvery = stepsPerSec % 2 === 0 ? stepsPerSec / 2 : stepsPerSec;
      majorEvery = stepsPerSec;
    } else {
      ({ minorMs, mediumEvery, majorEvery } = resolveCoarseRulerStep(pps));
    }
  } else {
    if (pps >= 800) {
      minorMs = 10;
      mediumEvery = 5;
      majorEvery = 10;
    } else if (pps >= 400) {
      minorMs = 20;
      mediumEvery = 5;
      majorEvery = 25;
    } else if (pps >= 200) {
      minorMs = 50;
      mediumEvery = 5;
      majorEvery = 20;
    } else if (pps >= 100) {
      minorMs = 100;
      mediumEvery = 5;
      majorEvery = 10;
    } else {
      ({ minorMs, mediumEvery, majorEvery } = resolveCoarseRulerStep(pps));
    }
  }

  const clampedStart = Math.max(0, options.startTimeMs);
  const minStep = Math.floor(clampedStart / minorMs);
  const maxStep = Math.ceil(options.endTimeMs / minorMs);
  const ticks: RulerTick[] = [];

  for (let step = minStep; step <= maxStep; step += 1) {
    const rawTime = step * minorMs;
    if (rawTime < -1e-4) continue;
    const timeMs = Math.max(0, rawTime);
    const modMajor = ((step % majorEvery) + majorEvery) % majorEvery;
    const modMedium = ((step % mediumEvery) + mediumEvery) % mediumEvery;

    if (modMajor === 0) {
      ticks.push({
        timeMs,
        kind: "major",
        label: formatTimelineTime(timeMs, {
          mode,
          fps: safeFps
        })
      });
    } else if (modMedium === 0) {
      let label: string | undefined;
      if (showMediumFrameLabel) {
        const nominalFps = Math.max(1, Math.round(safeFps));
        const frame = Math.round(step) % nominalFps;
        label = `:${String(frame).padStart(2, "0")}`;
      }
      ticks.push({ timeMs, kind: "medium", ...(label ? { label } : {}) });
    } else {
      ticks.push({ timeMs, kind: "minor" });
    }
  }

  return ticks;
}

export function collectTimelineSnapCandidates(options: {
  tracks: TimelineTrack[];
  markers?: TimelineMarker[];
  playheadTimeMs?: number;
  excludeClipId?: string | null;
  excludeClipIds?: ReadonlySet<string>;
  excludeKeyframeId?: string | null;
  excludeKeyframeIds?: ReadonlySet<string>;
  maxTimeMs?: number;
}): TimelineSnapCandidate[] {
  const maxTime = options.maxTimeMs ?? Number.POSITIVE_INFINITY;
  const candidates = new Map<string, TimelineSnapCandidate>();
  const isExcludedClip = (clipId: string) =>
    clipId === options.excludeClipId || Boolean(options.excludeClipIds?.has(clipId));
  const addCandidate = (timeMs: number, kind: TimelineSnapCandidate["kind"]) => {
    const clamped = Math.min(Math.max(0, roundTimelineMs(timeMs)), maxTime);
    if (!Number.isFinite(clamped)) return;
    const key = clamped.toFixed(1);
    if (!candidates.has(key)) candidates.set(key, { timeMs: clamped, kind });
  };

  for (const marker of options.markers ?? []) {
    addCandidate(marker.timeMs, "marker");
  }
  if (options.playheadTimeMs !== undefined && Number.isFinite(options.playheadTimeMs)) {
    addCandidate(options.playheadTimeMs, "playhead");
  }
  for (const track of getTrackLanes(options.tracks)) {
    for (const clip of track.clips) {
      const excluded = isExcludedClip(clip.id);
      if (!excluded) {
        addCandidate(clip.startTime, "clipStart");
        addCandidate(clip.startTime + clip.duration, "clipEnd");
      }
      if (!excluded || (clip.id === options.excludeClipId && Boolean(options.excludeKeyframeId || options.excludeKeyframeIds?.size))) {
        const baseTimeMs = getBaseKeyframeTimeMs(clip);
        if (baseTimeMs > 0 && baseTimeMs <= clip.duration) {
          addCandidate(clip.startTime + baseTimeMs, "keyframe");
        }
        for (const keyframe of normalizeKeyframes(clip.keyframes)) {
          if (keyframe.id === options.excludeKeyframeId || options.excludeKeyframeIds?.has(keyframe.id)) continue;
          if (keyframe.timeMs < 0 || keyframe.timeMs > clip.duration) continue;
          addCandidate(clip.startTime + keyframe.timeMs, "keyframe");
        }
      }
    }
  }

  return [...candidates.values()].sort((left, right) => left.timeMs - right.timeMs);
}

function findNearestSemanticCandidate(
  targetTimeMs: number,
  candidates: TimelineSnapCandidate[],
  thresholdMs: number
): TimelineSnapCandidate | null {
  if (!candidates.length || thresholdMs <= 0) return null;
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((candidates[middle]?.timeMs ?? 0) < targetTimeMs) low = middle + 1;
    else high = middle;
  }

  let nearest: TimelineSnapCandidate | null = null;
  for (const candidate of [candidates[low - 1], candidates[low]]) {
    if (!candidate) continue;
    if (!nearest || Math.abs(candidate.timeMs - targetTimeMs) < Math.abs(nearest.timeMs - targetTimeMs)) {
      nearest = candidate;
    }
  }
  if (nearest && Math.abs(nearest.timeMs - targetTimeMs) <= thresholdMs) {
    return nearest;
  }
  return null;
}

export function quantizeTimeToGrid(
  rawTimeMs: number,
  options: {
    mode?: TimelineDisplayMode;
    fps?: number;
    maxTimeMs?: number;
  } = {}
): { timeMs: number; kind: "frame" | null } {
  const maxTime = options.maxTimeMs ?? Number.POSITIVE_INFINITY;
  const clamped = Math.min(Math.max(0, rawTimeMs), maxTime);
  const mode = options.mode ?? "frames";

  if (mode === "frames") {
    const frameMs = getFrameDurationMs(options.fps);
    const snapped = roundTimelineMs(Math.round(clamped / frameMs) * frameMs);
    return { timeMs: Math.min(maxTime, snapped), kind: "frame" };
  }

  return { timeMs: roundTimelineMs(clamped), kind: null };
}

/**
 * 统一解析时间轴吸附：语义吸附（标记点、播放头、片段首尾、关键帧）优先于帧网格。
 */
export function resolveTimelineSnap(
  rawTimeMs: number,
  options: {
    candidates?: TimelineSnapCandidate[];
    pixelsPerSecond: number;
    mode?: TimelineDisplayMode;
    fps?: number;
    snapEnabled?: boolean;
    disableSnap?: boolean;
    maxTimeMs?: number;
    screenThresholdPx?: number;
    clipDurationMs?: number;
  }
): { timeMs: number; kind: TimelineSnapKind | null } {
  const maxTime = options.maxTimeMs ?? Number.POSITIVE_INFINITY;
  const clamped = Math.min(Math.max(0, Number.isFinite(rawTimeMs) ? rawTimeMs : 0), maxTime);
  if (options.disableSnap || options.snapEnabled === false || options.pixelsPerSecond <= 0) {
    return { timeMs: roundTimelineMs(clamped), kind: null };
  }

  const thresholdMs = ((options.screenThresholdPx ?? DEFAULT_SNAP_SCREEN_PX) / options.pixelsPerSecond) * 1000;
  const candidates = options.candidates ?? [];
  const startMatch = findNearestSemanticCandidate(clamped, candidates, thresholdMs);
  const endMatch =
    options.clipDurationMs && options.clipDurationMs > 0
      ? findNearestSemanticCandidate(clamped + options.clipDurationMs, candidates, thresholdMs)
      : null;

  if (startMatch && endMatch) {
    const startDiff = Math.abs(startMatch.timeMs - clamped);
    const endDiff = Math.abs(endMatch.timeMs - (clamped + options.clipDurationMs!));
    if (endDiff < startDiff && endMatch.timeMs - options.clipDurationMs! >= 0) {
      return { timeMs: roundTimelineMs(endMatch.timeMs - options.clipDurationMs!), kind: endMatch.kind };
    }
    return { timeMs: roundTimelineMs(startMatch.timeMs), kind: startMatch.kind };
  }
  if (startMatch) {
    return { timeMs: roundTimelineMs(startMatch.timeMs), kind: startMatch.kind };
  }
  if (endMatch && endMatch.timeMs - options.clipDurationMs! >= 0) {
    return { timeMs: roundTimelineMs(endMatch.timeMs - options.clipDurationMs!), kind: endMatch.kind };
  }

  return quantizeTimeToGrid(clamped, {
    mode: options.mode,
    fps: options.fps,
    maxTimeMs: maxTime
  });
}

function roundSignedTimelineMs(deltaMs: number): number {
  if (!Number.isFinite(deltaMs)) return 0;
  const rounded = Math.round(deltaMs * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * 计算多选片段同步水平平移的共享时间差：
 * - 按 `minStartMs` 钳制 `deltaMs >= -minStartMs`，保证全部可移动片段保持相对间距且 `startTime >= 0`；
 * - 启用磁吸时按主拖拽片段首尾对齐语义候选/帧网格，若吸附结果越界则回退到 `-minStartMs` 并清除 `kind`。
 */
export function resolveBatchClipDragDelta(options: {
  rawDeltaMs: number;
  anchorStartMs: number;
  anchorDurationMs?: number;
  minStartMs: number;
  candidates?: TimelineSnapCandidate[];
  pixelsPerSecond: number;
  mode?: TimelineDisplayMode;
  fps?: number;
  snapEnabled?: boolean;
  disableSnap?: boolean;
  screenThresholdPx?: number;
}): { deltaMs: number; anchorStartTimeMs: number; kind: TimelineSnapKind | null } {
  const safeMinStart = Math.max(0, Number.isFinite(options.minStartMs) ? options.minStartMs : 0);
  const safeAnchorStart = Math.max(safeMinStart, Number.isFinite(options.anchorStartMs) ? options.anchorStartMs : 0);
  const minDeltaMs = roundSignedTimelineMs(-safeMinStart);
  const rawDelta = Number.isFinite(options.rawDeltaMs) ? options.rawDeltaMs : 0;
  const clampedRawDelta = Math.max(minDeltaMs, rawDelta);

  if (options.disableSnap || options.snapEnabled === false || options.pixelsPerSecond <= 0) {
    const deltaMs = Math.max(minDeltaMs, roundSignedTimelineMs(clampedRawDelta));
    return {
      deltaMs: Object.is(deltaMs, -0) ? 0 : deltaMs,
      anchorStartTimeMs: roundTimelineMs(safeAnchorStart + deltaMs),
      kind: null
    };
  }

  const snapped = resolveTimelineSnap(safeAnchorStart + clampedRawDelta, {
    candidates: options.candidates,
    pixelsPerSecond: options.pixelsPerSecond,
    mode: options.mode,
    fps: options.fps,
    snapEnabled: options.snapEnabled,
    disableSnap: options.disableSnap,
    screenThresholdPx: options.screenThresholdPx,
    clipDurationMs: options.anchorDurationMs
  });

  // 向左拖至 0 边界且仅命中帧网格时，允许最早片段紧贴 0ms 而不被帧网格回弹。
  if (rawDelta <= minDeltaMs && snapped.kind === "frame") {
    return {
      deltaMs: minDeltaMs,
      anchorStartTimeMs: roundTimelineMs(safeAnchorStart + minDeltaMs),
      kind: null
    };
  }

  const snappedDelta = roundSignedTimelineMs(snapped.timeMs - safeAnchorStart);
  if (snappedDelta < minDeltaMs) {
    return {
      deltaMs: minDeltaMs,
      anchorStartTimeMs: roundTimelineMs(safeAnchorStart + minDeltaMs),
      kind: null
    };
  }

  return {
    deltaMs: snappedDelta,
    anchorStartTimeMs: roundTimelineMs(safeAnchorStart + snappedDelta),
    kind: snapped.kind
  };
}

/**
 * 计算两个时间的差（毫秒）
 */
export function durationMs(startMs: number, endMs: number): number {
  return Math.max(0, roundTimelineMs(endMs - startMs));
}

/**
 * 解析时间轴/预览时间码直达输入，并量化、钳制到 `[0, durationMs]`。
 *
 * 支持：
 * - 帧时间码：`HH:MM:SS:FF`（双模式均按帧时间码解析）与 `MM:SS:FF`（`frames` 模式下优先按分:秒:帧解析）；
 * - 帧号：`f120` / `120f`，以及 `frames` 模式下的纯整数帧号（如 `75`）；
 * - 时长与时钟文本：复用 `parseStartTimeInput`（`5`、`5.5s`、`500ms`、`1m30s`、`00:05.500`、`01:00:05.000`）。
 */
export function parseTimelineJumpInput(
  input: string,
  options: {
    mode?: TimelineDisplayMode;
    fps?: number;
    durationMs?: number;
  } = {}
): number | null {
  const text = input.trim();
  if (!text) return null;

  const mode = options.mode ?? "frames";
  const safeFps = clampTimelineFps(options.fps);
  const nominalFps = Math.max(1, Math.round(safeFps));
  const maxDurationMs =
    options.durationMs !== undefined && Number.isFinite(options.durationMs)
      ? Math.max(0, roundTimelineMs(options.durationMs))
      : Number.POSITIVE_INFINITY;

  const clampResult = (rawMs: number): number | null => {
    if (!Number.isFinite(rawMs) || rawMs < 0) return null;
    return Math.min(roundTimelineMs(rawMs), maxDurationMs);
  };

  const frameIndexMatch = text.match(/^(?:f(\d+)|(\d+)f)$/i);
  if (frameIndexMatch) {
    const frames = Number(frameIndexMatch[1] ?? frameIndexMatch[2]);
    return clampResult((frames * 1000) / safeFps);
  }

  if (mode === "frames" && /^\d+$/.test(text)) {
    const frames = Number(text);
    return clampResult((frames * 1000) / safeFps);
  }

  const frameTimecodeMatch = text.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2}):(\d{1,3})$/);
  if (frameTimecodeMatch && (frameTimecodeMatch[1] !== undefined || mode === "frames")) {
    const [, hoursText, minutesText, secondsText, framesText] = frameTimecodeMatch;
    const totalSeconds = Number(hoursText ?? 0) * 3600 + Number(minutesText) * 60 + Number(secondsText);
    const totalFrames = totalSeconds * nominalFps + Number(framesText);
    return clampResult((totalFrames * 1000) / safeFps);
  }

  const parsedMs = parseStartTimeInput(text);
  if (parsedMs === null) return null;
  return clampResult(parsedMs);
}

export function getMinWorkAreaDurationMs(fps = DEFAULT_TIMELINE_FPS, durationMs?: number): number {
  const baseMin = Math.max(MIN_WORK_AREA_DURATION_MS, getMinClipDurationMs(fps));
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    return Math.min(roundTimelineMs(durationMs), baseMin);
  }
  return baseMin;
}

/**
 * 归一化入/出点工作区：自动交换反序 `in > out`、钳制最小跨度并约束在 `[0, durationMs]` 内。
 */
export function normalizeWorkArea(
  workArea: TimelineWorkArea,
  options: { durationMs: number; fps?: number }
): TimelineWorkArea {
  const safeDuration = Number.isFinite(options.durationMs) ? Math.max(0, roundTimelineMs(options.durationMs)) : 0;
  if (safeDuration <= 0) {
    return { inMs: null, outMs: null };
  }

  const clampPoint = (value: number | null): number | null =>
    value !== null && Number.isFinite(value)
      ? Math.min(safeDuration, Math.max(0, roundTimelineMs(value)))
      : null;

  let inMs = clampPoint(workArea.inMs);
  let outMs = clampPoint(workArea.outMs);
  if (inMs === null && outMs === null) {
    return { inMs: null, outMs: null };
  }

  const minSpan = getMinWorkAreaDurationMs(options.fps, safeDuration);
  if (inMs !== null && outMs !== null) {
    if (inMs > outMs) {
      [inMs, outMs] = [outMs, inMs];
    }
    if (outMs - inMs < minSpan) {
      outMs = Math.min(safeDuration, roundTimelineMs(inMs + minSpan));
      if (outMs - inMs < minSpan) {
        inMs = Math.max(0, roundTimelineMs(outMs - minSpan));
      }
    }
    return { inMs, outMs };
  }

  if (inMs !== null) {
    return {
      inMs: Math.min(inMs, Math.max(0, roundTimelineMs(safeDuration - minSpan))),
      outMs: null
    };
  }

  return {
    inMs: null,
    outMs: Math.min(safeDuration, Math.max(minSpan, outMs!))
  };
}

/**
 * 在保留已有合法出点（或在 `in > out` 时自动交换）的前提下更新入点。
 */
export function setWorkAreaInPoint(
  workArea: TimelineWorkArea,
  timeMs: number,
  options: { durationMs: number; fps?: number }
): TimelineWorkArea {
  const safeDuration = Number.isFinite(options.durationMs) ? Math.max(0, roundTimelineMs(options.durationMs)) : 0;
  if (safeDuration <= 0) return { inMs: null, outMs: null };

  const normalized = normalizeWorkArea(workArea, options);
  const nextPoint = Math.min(safeDuration, Math.max(0, Number.isFinite(timeMs) ? roundTimelineMs(timeMs) : 0));

  if (normalized.outMs === null) {
    return normalizeWorkArea({ inMs: nextPoint, outMs: null }, options);
  }
  if (nextPoint > normalized.outMs) {
    return normalizeWorkArea({ inMs: normalized.outMs, outMs: nextPoint }, options);
  }

  const minSpan = getMinWorkAreaDurationMs(options.fps, safeDuration);
  if (normalized.outMs - nextPoint < minSpan) {
    const pulledIn = Math.max(0, roundTimelineMs(normalized.outMs - minSpan));
    const adjustedOut =
      normalized.outMs - pulledIn < minSpan
        ? Math.min(safeDuration, roundTimelineMs(pulledIn + minSpan))
        : normalized.outMs;
    return { inMs: pulledIn, outMs: adjustedOut };
  }

  return { inMs: nextPoint, outMs: normalized.outMs };
}

/**
 * 在保留已有合法入点（或在 `out < in` 时自动交换）的前提下更新出点。
 */
export function setWorkAreaOutPoint(
  workArea: TimelineWorkArea,
  timeMs: number,
  options: { durationMs: number; fps?: number }
): TimelineWorkArea {
  const safeDuration = Number.isFinite(options.durationMs) ? Math.max(0, roundTimelineMs(options.durationMs)) : 0;
  if (safeDuration <= 0) return { inMs: null, outMs: null };

  const normalized = normalizeWorkArea(workArea, options);
  const nextPoint = Math.min(safeDuration, Math.max(0, Number.isFinite(timeMs) ? roundTimelineMs(timeMs) : 0));

  if (normalized.inMs === null) {
    return normalizeWorkArea({ inMs: null, outMs: nextPoint }, options);
  }
  if (nextPoint < normalized.inMs) {
    return normalizeWorkArea({ inMs: nextPoint, outMs: normalized.inMs }, options);
  }

  const minSpan = getMinWorkAreaDurationMs(options.fps, safeDuration);
  if (nextPoint - normalized.inMs < minSpan) {
    const pushedOut = Math.min(safeDuration, roundTimelineMs(normalized.inMs + minSpan));
    const adjustedIn =
      pushedOut - normalized.inMs < minSpan
        ? Math.max(0, roundTimelineMs(pushedOut - minSpan))
        : normalized.inMs;
    return { inMs: adjustedIn, outMs: pushedOut };
  }

  return { inMs: normalized.inMs, outMs: nextPoint };
}

export function resolveWorkAreaRange(options: {
  inMs: number | null;
  outMs: number | null;
  durationMs: number;
  fps?: number;
}): TimelineWorkAreaRange | null {
  const safeDuration = Number.isFinite(options.durationMs) ? Math.max(0, roundTimelineMs(options.durationMs)) : 0;
  if (safeDuration <= 0) return null;

  const normalized = normalizeWorkArea(
    { inMs: options.inMs, outMs: options.outMs },
    { durationMs: safeDuration, fps: options.fps }
  );
  if (normalized.inMs === null && normalized.outMs === null) return null;

  return {
    startMs: normalized.inMs ?? 0,
    endMs: normalized.outMs ?? safeDuration
  };
}

/**
 * 计算工作区单侧边界拖拽后的范围。拖拽过程中保持入/出点身份，
 * 不交换边界，并确保区间跨度满足当前帧率下的最小工作区时长。
 */
export function computeWorkAreaResize(
  initial: TimelineWorkAreaRange,
  edge: "in" | "out",
  targetTimeMs: number,
  options: { durationMs: number; fps?: number }
): TimelineWorkAreaRange {
  const duration = Number.isFinite(options.durationMs)
    ? Math.max(0, roundTimelineMs(options.durationMs))
    : 0;
  if (duration <= 0) return { startMs: 0, endMs: 0 };

  const initialStart = Math.min(duration, Math.max(0, roundTimelineMs(initial.startMs)));
  const initialEnd = Math.min(duration, Math.max(initialStart, roundTimelineMs(initial.endMs)));
  const minSpan = getMinWorkAreaDurationMs(options.fps, duration);
  const target = Math.min(duration, Math.max(0, roundTimelineMs(Number.isFinite(targetTimeMs) ? targetTimeMs : 0)));

  if (edge === "in") {
    return {
      startMs: Math.min(target, Math.max(0, roundTimelineMs(initialEnd - minSpan))),
      endMs: initialEnd
    };
  }

  return {
    startMs: initialStart,
    endMs: Math.max(initialStart, Math.min(duration, roundTimelineMs(Math.max(target, initialStart + minSpan))))
  };
}

/**
 * 计算工作区整体平移后的范围。区间跨度严格保持不变，并将结果钳制在工程时长内。
 */
export function computeWorkAreaShift(
  initial: TimelineWorkAreaRange,
  deltaMs: number,
  options: { durationMs: number }
): TimelineWorkAreaRange {
  const duration = Number.isFinite(options.durationMs)
    ? Math.max(0, roundTimelineMs(options.durationMs))
    : 0;
  if (duration <= 0) return { startMs: 0, endMs: 0 };

  const start = Math.min(duration, Math.max(0, roundTimelineMs(initial.startMs)));
  const end = Math.min(duration, Math.max(start, roundTimelineMs(initial.endMs)));
  const span = Math.min(duration, Math.max(0, roundTimelineMs(end - start)));
  const rawStart = roundTimelineMs(start + (Number.isFinite(deltaMs) ? deltaMs : 0));
  const nextStart = Math.min(Math.max(0, rawStart), Math.max(0, roundTimelineMs(duration - span)));
  return {
    startMs: nextStart,
    endMs: roundTimelineMs(nextStart + span)
  };
}

/**
 * 解析当前循环播放边界：未设置自定义工作区时回退到 `[0, durationMs)`。
 */
export function resolvePlaybackLoopBounds(options: {
  inMs: number | null;
  outMs: number | null;
  durationMs: number;
  fps?: number;
}): PlaybackLoopBounds | null {
  const safeDuration = Number.isFinite(options.durationMs) ? Math.max(0, roundTimelineMs(options.durationMs)) : 0;
  if (safeDuration <= 0) return null;

  const customRange = resolveWorkAreaRange({ ...options, durationMs: safeDuration });
  if (customRange) {
    return {
      ...customRange,
      isCustomWorkArea: true
    };
  }
  return {
    startMs: 0,
    endMs: safeDuration,
    isCustomWorkArea: false
  };
}

/** 左闭右开 `[startMs, endMs)` 区间判定。 */
export function isTimeWithinPlaybackLoop(
  timeMs: number,
  bounds: Pick<PlaybackLoopBounds, "startMs" | "endMs">
): boolean {
  return Number.isFinite(timeMs) && timeMs >= bounds.startMs && timeMs < bounds.endMs;
}

export function getPlaybackLoopEpsilonMs(
  fps: number,
  bounds: Pick<PlaybackLoopBounds, "startMs" | "endMs">
): number {
  const spanMs = Math.max(0, bounds.endMs - bounds.startMs);
  return Math.min(1000 / 60, getFrameDurationMs(fps) * 0.5, spanMs * 0.25);
}

export const MIN_BEAT_BPM = 20;
export const MAX_BEAT_BPM = 300;
export const DEFAULT_BEAT_BPM = 120;
export const MAX_GENERATED_BEAT_MARKERS = 512;
export const BEAT_MARKER_LABEL = "beat";
export const CUT_MARKER_LABEL = "cut";
export const BEAT_MARKER_DEDUPE_TOLERANCE_MS = 0.5;
export const BEAT_SUBDIVISION_OPTIONS = [0.5, 1, 2] as const;
export type BeatSubdivision = (typeof BEAT_SUBDIVISION_OPTIONS)[number];
export const TAP_TEMPO_RESET_MS = 2000;
export const TAP_TEMPO_MAX_SAMPLES = 8;

export function isCutMarker(marker: Pick<TimelineMarker, "label">): boolean {
  return marker.label === CUT_MARKER_LABEL;
}

export function isManualMarker(marker: Pick<TimelineMarker, "label">): boolean {
  return !isBeatMarker(marker) && !isCutMarker(marker);
}

export function isBeatMarker(marker: Pick<TimelineMarker, "label">): boolean {
  return marker.label?.trim().toLowerCase() === BEAT_MARKER_LABEL;
}

export function clampBeatBpm(bpm: number): number {
  if (typeof bpm !== "number" || !Number.isFinite(bpm)) return DEFAULT_BEAT_BPM;
  const clamped = Math.min(MAX_BEAT_BPM, Math.max(MIN_BEAT_BPM, bpm));
  return Math.round(clamped * 10) / 10;
}

export function normalizeBeatSubdivision(subdivision?: number): number {
  if (typeof subdivision !== "number" || !Number.isFinite(subdivision) || subdivision <= 0) {
    return 1;
  }
  return Math.min(8, Math.max(0.25, subdivision));
}

/**
 * 基于最近 N 次敲击间隔计算平均 BPM；若相邻两次间隔超过超时窗口则自动重置采样序列。
 */
export function computeTapTempo(
  timestampsMs: readonly number[],
  nextTapMs: number,
  options: { resetAfterMs?: number; maxSamples?: number } = {}
): { timestampsMs: number[]; bpm: number | null } {
  if (!Number.isFinite(nextTapMs)) {
    return { timestampsMs: [...timestampsMs], bpm: null };
  }
  const resetAfterMs = options.resetAfterMs ?? TAP_TEMPO_RESET_MS;
  const maxSamples = Math.max(2, Math.floor(options.maxSamples ?? TAP_TEMPO_MAX_SAMPLES));
  const lastTap = timestampsMs[timestampsMs.length - 1];

  if (lastTap === undefined || nextTapMs < lastTap || nextTapMs - lastTap > resetAfterMs) {
    return { timestampsMs: [nextTapMs], bpm: null };
  }

  const nextTimestamps = [...timestampsMs, nextTapMs].slice(-maxSamples);
  if (nextTimestamps.length < 2) {
    return { timestampsMs: nextTimestamps, bpm: null };
  }

  let intervalSum = 0;
  let intervalCount = 0;
  for (let index = 1; index < nextTimestamps.length; index += 1) {
    const delta = nextTimestamps[index]! - nextTimestamps[index - 1]!;
    if (delta > 0) {
      intervalSum += delta;
      intervalCount += 1;
    }
  }
  if (intervalCount === 0 || intervalSum <= 0) {
    return { timestampsMs: nextTimestamps, bpm: null };
  }

  const avgIntervalMs = intervalSum / intervalCount;
  return {
    timestampsMs: nextTimestamps,
    bpm: clampBeatBpm(60000 / avgIntervalMs)
  };
}

/**
 * 生成量化到 0.1ms 的确定性节拍时刻列表（受 `maxCount` 安全上限保护）。
 */
export function generateBeatMarkerTimes(options: {
  bpm: number;
  startOffsetMs: number;
  endMs: number;
  subdivision?: number;
  maxCount?: number;
}): number[] {
  const safeBpm = clampBeatBpm(options.bpm);
  const safeSubdivision = normalizeBeatSubdivision(options.subdivision);
  const stepMs = 60000 / (safeBpm * safeSubdivision);
  const startMs = roundTimelineMs(Math.max(0, Number.isFinite(options.startOffsetMs) ? options.startOffsetMs : 0));
  const endMs = roundTimelineMs(Math.max(0, Number.isFinite(options.endMs) ? options.endMs : 0));
  const maxCount = Math.max(0, Math.floor(options.maxCount ?? MAX_GENERATED_BEAT_MARKERS));

  if (maxCount === 0 || !Number.isFinite(stepMs) || stepMs <= 0 || endMs < startMs) {
    return [];
  }

  const result: number[] = [];
  for (let index = 0; index < maxCount; index += 1) {
    const timeMs = roundTimelineMs(startMs + index * stepMs);
    if (timeMs > endMs + 1e-6) break;
    if (result.length === 0 || Math.abs(result[result.length - 1]! - timeMs) > 1e-6) {
      result.push(timeMs);
    }
  }
  return result;
}

export const isTimeInMarkerScope = (timeMs: number, scopeRangeMs?: { minMs: number; maxMs: number } | null): boolean => {
  if (!scopeRangeMs) return true;
  return timeMs >= scopeRangeMs.minMs - 1e-6 && timeMs <= scopeRangeMs.maxMs + 1e-6;
};

export const matchesMarkerTime = (timeMs: number, otherMs: number, toleranceMs = BEAT_MARKER_DEDUPE_TOLERANCE_MS) =>
  Math.abs(timeMs - otherMs) <= toleranceMs + 1e-6;

interface MarkerMergeOptions {
  existingMarkers: readonly TimelineMarker[];
  toleranceMs?: number;
  scopeRangeMs?: { minMs: number; maxMs: number } | null;
  createId?: () => string;
}

export function mergeBeatMarkers(options: MarkerMergeOptions & {
  beatTimesMs: readonly number[];
  replaceExistingBeats?: boolean;
}): TimelineMarker[] {
  return mergeGeneratedMarkers(options, options.beatTimesMs, BEAT_MARKER_LABEL, options.replaceExistingBeats ?? true);
}

export function mergeCutMarkers(options: MarkerMergeOptions & {
  cutTimesMs: readonly number[];
  replaceExistingCuts?: boolean;
}): TimelineMarker[] {
  return mergeGeneratedMarkers(options, options.cutTimesMs, CUT_MARKER_LABEL, options.replaceExistingCuts ?? true);
}

// 仅替换同类、同作用域标记。去重时优先保留手动标记和其他类型已存在的标记。
function mergeGeneratedMarkers(
  options: MarkerMergeOptions,
  times: readonly number[],
  label: typeof BEAT_MARKER_LABEL | typeof CUT_MARKER_LABEL,
  replace: boolean
): TimelineMarker[] {
  const matches = label === CUT_MARKER_LABEL ? isCutMarker : isBeatMarker;
  const makeId = options.createId ?? (() => createTimelineId("marker"));

  const preserved: TimelineMarker[] = [];
  for (const marker of options.existingMarkers) {
    const inScope = isTimeInMarkerScope(marker.timeMs, options.scopeRangeMs);
    if (replace && inScope && matches(marker)) {
      continue;
    }
    preserved.push({ ...marker });
  }

  const added: TimelineMarker[] = [];
  for (const rawTime of times) {
    if (!Number.isFinite(rawTime) || rawTime < 0) continue;
    const timeMs = roundTimelineMs(rawTime);
    if (!isTimeInMarkerScope(timeMs, options.scopeRangeMs)) continue;
    const collides = (item: TimelineMarker) => matchesMarkerTime(item.timeMs, timeMs, options.toleranceMs);
    if (preserved.some(collides) || added.some(collides)) continue;
    added.push({
      id: makeId(),
      timeMs,
      label
    });
  }

  return [...preserved, ...added].sort((left, right) => left.timeMs - right.timeMs || left.id.localeCompare(right.id));
}

/**
 * 仅移除（可选作用域内的）节拍标记，保留所有手动标记及作用域外标记。
 */
export function removeBeatMarkers(
  existingMarkers: readonly TimelineMarker[],
  scopeRangeMs?: { minMs: number; maxMs: number } | null
): TimelineMarker[] {
  return existingMarkers
    .filter((marker) => !(isBeatMarker(marker) && isTimeInMarkerScope(marker.timeMs, scopeRangeMs)))
    .map((marker) => ({ ...marker }));
}

export function removeCutMarkers(
  existingMarkers: readonly TimelineMarker[],
  scopeRangeMs?: { minMs: number; maxMs: number } | null
): TimelineMarker[] {
  return existingMarkers
    .filter(marker => !(isCutMarker(marker) && isTimeInMarkerScope(marker.timeMs, scopeRangeMs)))
    .map(marker => ({ ...marker }));
}

export interface TimelineMarqueeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TimelineMarqueeClipBox {
  clipId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TimelineMarqueeKeyframeBox extends KeyframeSelectionKey {
  left: number;
  top: number;
  right: number;
  bottom: number;
  isBase?: boolean;
  locked?: boolean;
}

export type TimelineRazorClipCandidate = Pick<TimelineClip, "id" | "kind" | "startTime" | "duration" | "trackId"> & {
  locked: boolean;
};

/** Resolve the clip(s) a razor click may split without mutating timeline state. */
export function collectRazorSplitClipIds(
  clips: readonly TimelineRazorClipCandidate[],
  timeMs: number,
  options: { hitClipId?: string; acrossTracks?: boolean } = {}
): string[] {
  if (!Number.isFinite(timeMs)) return [];
  const splittable = clips.filter(
    clip =>
      !clip.locked &&
      clip.kind !== "group" &&
      timeMs > clip.startTime &&
      timeMs < clip.startTime + clip.duration
  );
  if (options.acrossTracks) return splittable.map(clip => clip.id);
  if (!options.hitClipId) return [];
  return splittable.some(clip => clip.id === options.hitClipId) ? [options.hitClipId] : [];
}

/** 将任意起止点归一化为 `[left, top, right, bottom]` 框选矩形。 */
export function normalizeMarqueeRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number
): TimelineMarqueeRect {
  return {
    left: Math.min(startX, endX),
    top: Math.min(startY, endY),
    right: Math.max(startX, endX),
    bottom: Math.max(startY, endY)
  };
}

/** 返回与时间轴框选矩形相交的片段 ID 列表（保持输入顺序）。 */
export function findMarqueeHitClipIds(
  rect: TimelineMarqueeRect,
  clips: readonly TimelineMarqueeClipBox[]
): string[] {
  const hit: string[] = [];
  for (const clip of clips) {
    if (
      clip.right >= rect.left &&
      clip.left <= rect.right &&
      clip.bottom >= rect.top &&
      clip.top <= rect.bottom
    ) {
      hit.push(clip.clipId);
    }
  }
  return hit;
}

/** 返回与时间轴框选矩形相交的属性关键帧身份键，保持 DOM 输入顺序并去重。 */
export function findMarqueeHitKeyframes(
  rect: TimelineMarqueeRect,
  keyframes: readonly TimelineMarqueeKeyframeBox[]
): KeyframeSelectionKey[] {
  const hit: KeyframeSelectionKey[] = [];
  const seen = new Set<string>();
  for (const keyframe of keyframes) {
    if (
      keyframe.isBase ||
      keyframe.locked ||
      keyframe.right < rect.left ||
      keyframe.left > rect.right ||
      keyframe.bottom < rect.top ||
      keyframe.top > rect.bottom
    ) continue;
    const token = `${keyframe.clipId}::${keyframe.keyframeId}::${keyframe.channel}`;
    if (seen.has(token)) continue;
    seen.add(token);
    hit.push({ clipId: keyframe.clipId, keyframeId: keyframe.keyframeId, channel: keyframe.channel });
  }
  return hit;
}
