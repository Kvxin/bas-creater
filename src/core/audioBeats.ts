import { roundTimelineMs } from "@/core/timeline";

export const DEFAULT_AUDIO_BEAT_FRAME_INTERVAL_MS = 10;
export const DEFAULT_AUDIO_BEAT_SENSITIVITY = 0.65;
export const DEFAULT_AUDIO_BEAT_MIN_INTERVAL_MS = 180;
export const MAX_AUDIO_BEAT_MARKERS = 512;

export interface AudioBeatDetectionOptions {
  /** RMS or energy samples at a constant interval. */
  envelope: ArrayLike<number>;
  frameIntervalMs: number;
  clipStartMs: number;
  clipDurationMs: number;
  sourceInMs?: number;
  sourceDurationMs?: number;
  sensitivity?: number;
  minIntervalMs?: number;
  maxCount?: number;
}

/** Convert interleaved channel samples into a single-channel RMS envelope. */
export function computeRmsEnvelope(
  channels: ReadonlyArray<ArrayLike<number>>,
  sampleRate: number,
  frameIntervalMs = DEFAULT_AUDIO_BEAT_FRAME_INTERVAL_MS
): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(frameIntervalMs) || frameIntervalMs <= 0) {
    return new Float32Array();
  }
  const frameSize = Math.max(1, Math.round((sampleRate * frameIntervalMs) / 1000));
  const length = channels.reduce((max, channel) => Math.max(max, channel.length), 0);
  if (length === 0 || channels.length === 0) return new Float32Array();

  const frameCount = Math.ceil(length / frameSize);
  const envelope = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSize;
    const end = Math.min(length, start + frameSize);
    let sumSquares = 0;
    let sampleCount = 0;
    for (const channel of channels) {
      for (let index = start; index < end && index < channel.length; index += 1) {
        const sample = Number(channel[index] ?? 0);
        if (!Number.isFinite(sample)) continue;
        sumSquares += sample * sample;
        sampleCount += 1;
      }
    }
    envelope[frame] = sampleCount > 0 ? Math.sqrt(sumSquares / sampleCount) : 0;
  }
  return envelope;
}

type OnsetCandidate = { index: number; score: number };

const clampSensitivity = (value: number | undefined): number => {
  if (!Number.isFinite(value)) return DEFAULT_AUDIO_BEAT_SENSITIVITY;
  return Math.min(1, Math.max(0, value as number));
};

const collectOnsetCandidates = (
  envelope: ArrayLike<number>,
  startIndex: number,
  endIndex: number,
  sensitivity: number
): OnsetCandidate[] => {
  const flux: number[] = [];
  for (let index = 0; index < envelope.length; index += 1) {
    const current = Math.max(0, Number(envelope[index] ?? 0));
    const previous = index > 0 ? Math.max(0, Number(envelope[index - 1] ?? 0)) : 0;
    const currentLog = Math.log1p(Number.isFinite(current) ? current : 0);
    const previousLog = Math.log1p(Number.isFinite(previous) ? previous : 0);
    flux[index] = Math.max(0, currentLog - previousLog);
  }

  const candidates: OnsetCandidate[] = [];
  const radius = 8;
  const thresholdFactor = 2.5 - sensitivity * 2;
  for (let index = Math.max(1, startIndex); index < Math.min(endIndex - 1, flux.length - 1); index += 1) {
    const score = flux[index] ?? 0;
    if (!(score > 0) || score < (flux[index - 1] ?? 0) || score < (flux[index + 1] ?? 0)) continue;

    const from = Math.max(0, index - radius);
    const to = Math.min(flux.length, index + radius + 1);
    let sum = 0;
    let sumSquares = 0;
    for (let cursor = from; cursor < to; cursor += 1) {
      const value = flux[cursor] ?? 0;
      sum += value;
      sumSquares += value * value;
    }
    const count = Math.max(1, to - from);
    const mean = sum / count;
    const variance = Math.max(0, sumSquares / count - mean * mean);
    const threshold = Math.max(1e-9, mean + Math.sqrt(variance) * thresholdFactor);
    if (score >= threshold) candidates.push({ index, score });
  }
  return candidates;
};

/**
 * Detect positive energy-flux peaks and map them from the source audio window
 * to absolute timeline milliseconds.
 */
export function detectAudioBeatsFromEnvelope(options: AudioBeatDetectionOptions): number[] {
  const frameIntervalMs = Number.isFinite(options.frameIntervalMs) && options.frameIntervalMs > 0
    ? options.frameIntervalMs
    : DEFAULT_AUDIO_BEAT_FRAME_INTERVAL_MS;
  const clipStartMs = Math.max(0, Number.isFinite(options.clipStartMs) ? options.clipStartMs : 0);
  const clipDurationMs = Math.max(0, Number.isFinite(options.clipDurationMs) ? options.clipDurationMs : 0);
  const sourceInMs = Math.max(0, Number.isFinite(options.sourceInMs) ? options.sourceInMs ?? 0 : 0);
  const sourceDurationMs = Number.isFinite(options.sourceDurationMs) && (options.sourceDurationMs ?? 0) > 0
    ? options.sourceDurationMs as number
    : Number.POSITIVE_INFINITY;
  const sourceEndMs = Math.min(sourceDurationMs, sourceInMs + clipDurationMs);
  const startIndex = Math.max(1, Math.floor(sourceInMs / frameIntervalMs));
  const endIndex = Math.min(options.envelope.length, Math.ceil(sourceEndMs / frameIntervalMs) + 1);
  if (endIndex <= startIndex || clipDurationMs <= 0 || options.envelope.length === 0) return [];

  const candidates = collectOnsetCandidates(
    options.envelope,
    startIndex,
    endIndex,
    clampSensitivity(options.sensitivity)
  );
  const minIntervalMs = Math.max(0, Number.isFinite(options.minIntervalMs)
    ? options.minIntervalMs as number
    : DEFAULT_AUDIO_BEAT_MIN_INTERVAL_MS);
  const maxCount = Math.max(0, Math.floor(options.maxCount ?? MAX_AUDIO_BEAT_MARKERS));
  if (maxCount === 0 || candidates.length === 0) return [];

  const strongest = [...candidates].sort((a, b) => b.score - a.score || a.index - b.index);
  const kept: OnsetCandidate[] = [];
  for (const candidate of strongest) {
    const candidateMs = candidate.index * frameIntervalMs;
    if (kept.some((item) => Math.abs(item.index * frameIntervalMs - candidateMs) < minIntervalMs)) continue;
    kept.push(candidate);
    if (kept.length >= maxCount) break;
  }

  return kept
    .map((candidate) => {
      const sourceTimeMs = candidate.index * frameIntervalMs;
      const timelineTimeMs = clipStartMs + sourceTimeMs - sourceInMs;
      return roundTimelineMs(Math.min(clipStartMs + clipDurationMs, Math.max(clipStartMs, timelineTimeMs)));
    })
    .sort((left, right) => left - right);
}
