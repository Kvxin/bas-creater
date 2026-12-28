import { normalizePlaybackRate } from "@/core/timeline";

export interface AudioClipScheduleInput {
  clipStartMs: number;
  clipDurationMs: number;
  sourceInMs?: number;
  bufferDurationSec: number;
  playbackTimeMs: number;
  audioContextTimeSec: number;
  playbackRate?: number;
  windowEndMs?: number | null;
}

export interface AudioClipScheduleResult {
  whenSec: number;
  offsetSec: number;
  durationSec: number;
}

/**
 * 计算音频片段在当前播放位置与左闭右开播放窗口 `[playbackTimeMs, windowEndMs)` 内的调度参数。
 * 超出窗口、已被越过或有效时长 `<= 0` 时返回 `null`。
 */
export function computeAudioClipSchedule(input: AudioClipScheduleInput): AudioClipScheduleResult | null {
  const {
    clipStartMs,
    clipDurationMs,
    sourceInMs = 0,
    bufferDurationSec,
    playbackTimeMs,
    audioContextTimeSec,
    windowEndMs
  } = input;

  if (
    !Number.isFinite(clipStartMs) ||
    !Number.isFinite(clipDurationMs) ||
    clipDurationMs <= 0 ||
    !Number.isFinite(bufferDurationSec) ||
    bufferDurationSec <= 0 ||
    !Number.isFinite(playbackTimeMs) ||
    !Number.isFinite(audioContextTimeSec)
  ) {
    return null;
  }

  const clipEndMs = clipStartMs + clipDurationMs;
  const hasWindowEnd = windowEndMs !== null && windowEndMs !== undefined && Number.isFinite(windowEndMs);
  const effectiveEndMs = hasWindowEnd ? Math.min(clipEndMs, windowEndMs) : clipEndMs;
  const effectiveStartMs = Math.max(playbackTimeMs, clipStartMs);

  if (effectiveStartMs >= effectiveEndMs) {
    return null;
  }

  const remainingMs = effectiveEndMs - effectiveStartMs;
  const elapsedInClipMs = effectiveStartMs - clipStartMs;
  const offsetSec = (Math.max(0, sourceInMs) + elapsedInClipMs) / 1000;
  const durationSec = Math.min(remainingMs / 1000, bufferDurationSec - offsetSec);

  if (durationSec <= 0) {
    return null;
  }

  // start(when, offset, duration) 只有 when 使用 AudioContext 墙钟，后两项均为源音频秒数。
  const rate = normalizePlaybackRate(input.playbackRate);
  const whenSec = audioContextTimeSec + (effectiveStartMs - playbackTimeMs) / (1000 * rate);
  return {
    whenSec,
    offsetSec,
    durationSec
  };
}
