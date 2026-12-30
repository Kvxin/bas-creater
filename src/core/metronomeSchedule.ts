import type { TimelineMarker } from "../types/timeline";
import { BEAT_MARKER_DEDUPE_TOLERANCE_MS, isBeatMarker, normalizePlaybackRate } from "./timeline";

export const METRONOME_SIGNATURES = ["4/4", "3/4", "6/8", "2/4", "none"] as const;
export const METRONOME_SOURCES = ["beat", "all", "manual"] as const;

export interface AudioMonitorPreferences {
  masterVolume: number;
  masterMuted: boolean;
  metronomeEnabled: boolean;
  metronomeVolume: number;
  metronomeTimeSignature: (typeof METRONOME_SIGNATURES)[number];
  metronomeSource: (typeof METRONOME_SOURCES)[number];
}

export const DEFAULT_AUDIO_MONITOR_PREFERENCES: Readonly<AudioMonitorPreferences> = {
  masterVolume: 1,
  masterMuted: false,
  metronomeEnabled: false,
  metronomeVolume: 0.6,
  metronomeTimeSignature: "4/4",
  metronomeSource: "beat"
};

// Both controls store linear gain. Zero is true silence, not a -60 dB floor.
export function monitorGain(value: unknown, fallback = 1): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

export function monitorDecibels(volume: number): number {
  return 20 * Math.log10(monitorGain(volume, 0));
}

export function normalizeAudioMonitorPreferences(value: unknown): AudioMonitorPreferences {
  const defaults = DEFAULT_AUDIO_MONITOR_PREFERENCES;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...defaults };
  const input = value as Record<string, unknown>;
  return {
    masterVolume: monitorGain(input.masterVolume),
    masterMuted: input.masterMuted === true,
    metronomeEnabled: input.metronomeEnabled === true,
    metronomeVolume: monitorGain(input.metronomeVolume, defaults.metronomeVolume),
    metronomeTimeSignature: METRONOME_SIGNATURES.find(s => s === input.metronomeTimeSignature) ?? defaults.metronomeTimeSignature,
    metronomeSource: METRONOME_SOURCES.find(s => s === input.metronomeSource) ?? defaults.metronomeSource
  };
}

export function computePeakMeterState(peak: number) {
  const db = monitorDecibels(peak);
  return { percent: Math.max(0, (db + 60) * (100 / 60)), clipping: peak >= 0.995 };
}

export interface MetronomeEvent {
  markerId: string;
  timeMs: number;
  whenSec: number;
  kind: "downbeat" | "beat" | "manual";
}

interface MetronomeWindow {
  markers: readonly TimelineMarker[];
  playbackTimeMs: number;
  playbackRate?: number;
  audioContextTimeSec: number;
  windowEndMs?: number | null;
  maxLookaheadMs?: number;
  source: AudioMonitorPreferences["metronomeSource"];
  timeSignature: AudioMonitorPreferences["metronomeTimeSignature"];
}

const beatsPerBar = { "4/4": 4, "3/4": 3, "6/8": 6, "2/4": 2, none: 0 };

export function computeMetronomeEvents({
  markers, playbackTimeMs, playbackRate, audioContextTimeSec, windowEndMs, maxLookaheadMs = 15_000, source, timeSignature
}: MetronomeWindow): { events: MetronomeEvent[]; nextWindowStartMs: number | null } {
  const events: MetronomeEvent[] = [];
  const limit = windowEndMs ?? Infinity;
  const end = Math.min(limit, playbackTimeMs + maxLookaheadMs);
  if (!Number.isFinite(playbackTimeMs) || !Number.isFinite(audioContextTimeSec) || !(end > playbackTimeMs)) {
    return { events, nextWindowStartMs: null };
  }

  const bar = beatsPerBar[timeSignature];
  const rate = normalizePlaybackRate(playbackRate);
  let beatIndex = 0;
  let previousTime = -Infinity;
  let previousBeat = -Infinity;
  // Resolve near-coincident markers before slicing, including pairs straddling a lookahead boundary.
  const ordered = markers.filter(m => Number.isFinite(m.timeMs) && m.timeMs >= 0 && m.timeMs < limit)
    .sort((a, b) => a.timeMs - b.timeMs || Number(isBeatMarker(b)) - Number(isBeatMarker(a)));
  for (const marker of ordered) {
    const { timeMs } = marker;
    if (timeMs >= end) break;
    const beat = isBeatMarker(marker);
    if (beat && timeMs - previousBeat <= BEAT_MARKER_DEDUPE_TOLERANCE_MS) continue;
    const downbeat = beat && bar > 0 && beatIndex % bar === 0;
    if (beat) {
      beatIndex++;
      previousBeat = timeMs;
    }
    if (source !== "all" && beat !== (source === "beat")) continue;
    if (timeMs - previousTime <= BEAT_MARKER_DEDUPE_TOLERANCE_MS) continue;
    previousTime = timeMs;
    if (timeMs < playbackTimeMs) continue;
    events.push({
      markerId: marker.id, timeMs,
      whenSec: audioContextTimeSec + (timeMs - playbackTimeMs) / (1000 * rate),
      kind: beat ? (downbeat ? "downbeat" : "beat") : "manual"
    });
  }
  return { events, nextWindowStartMs: end < limit ? end : null };
}
