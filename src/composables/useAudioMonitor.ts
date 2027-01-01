import { computed, onScopeDispose, reactive, ref, watch } from "vue";
import { createSharedComposable } from "@vueuse/core";
import {
  computeMetronomeEvents,
  computePeakMeterState,
  normalizeAudioMonitorPreferences,
  type AudioMonitorPreferences
} from "@/core/metronomeSchedule";
import { isBeatMarker, normalizePlaybackRate } from "@/core/timeline";
import type { TimelineMarker } from "@/types/timeline";
import type { AudioEngine } from "@/utils/audio/audio-engine";

const preferenceKey = "danmakucut.audioMonitor";

function readPreferences() {
  try {
    return normalizeAudioMonitorPreferences(JSON.parse(localStorage.getItem(preferenceKey) ?? "null"));
  } catch {
    return normalizeAudioMonitorPreferences(null);
  }
}

// The library player shares output preferences, never the transport or metronome scheduler.
export const useAudioMonitorPreferences = createSharedComposable(() => ref(readPreferences()));

export function useAudioMonitor(
  engine: AudioEngine,
  markers: () => readonly TimelineMarker[],
  currentTimeMs: () => number
) {
  const preferences = useAudioMonitorPreferences();
  const meter = reactive(computePeakMeterState(0));
  const hasMarkers = computed(() => {
    const source = preferences.value.metronomeSource;
    return markers().some(marker => source === "all" || isBeatMarker(marker) === (source === "beat"));
  });
  let endMs: number | null = null;
  let nextMs: number | null = null;
  let audioOriginSec: number | null = null;
  let playbackRate = 1;
  let clickRequest = 0;
  let peak = 0;

  function update(patch: Partial<AudioMonitorPreferences>) {
    preferences.value = normalizeAudioMonitorPreferences({ ...preferences.value, ...patch });
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(preferences.value));
    } catch {
      // In private or storage-restricted webviews the settings still apply for this session.
    }
  }

  watch(preferences, prefs => {
    engine.setMasterVolume(prefs.masterVolume);
    engine.setMasterMuted(prefs.masterMuted);
    engine.setMetronomeVolume(prefs.metronomeVolume);
  }, { immediate: true, flush: "sync" });

  function appendWindow(startMs: number) {
    const prefs = preferences.value;
    if (endMs === null || audioOriginSec === null || !prefs.metronomeEnabled || !hasMarkers.value) return;
    const plan = computeMetronomeEvents({
      markers: markers(), playbackTimeMs: startMs, windowEndMs: endMs,
      playbackRate, audioContextTimeSec: audioOriginSec + startMs / (1000 * playbackRate),
      source: prefs.metronomeSource, timeSignature: prefs.metronomeTimeSignature
    });
    engine.scheduleMetronomeClicks(plan.events);
    nextMs = plan.nextWindowStartMs;
  }

  async function scheduleClicks(startMs: number) {
    const request = ++clickRequest;
    nextMs = null;
    if (!preferences.value.metronomeEnabled || !hasMarkers.value) return;
    // An otherwise silent project may enable the click track in the middle of playback.
    if (engine.getState() !== "running") {
      try {
        await engine.ensureResumed();
      } catch {
        return;
      }
      if (request !== clickRequest || engine.getState() !== "running") return;
      audioOriginSec = null;
    }
    const now = currentTimeMs();
    // Keep the same clock mapping through lookahead windows and marker edits until a seek or rate change.
    audioOriginSec ??= engine.getCurrentTime() - now / (1000 * playbackRate);
    appendWindow(now - startMs > 50 * playbackRate ? now : startMs);
  }

  // Only the click track changes during a marker edit. Leave decoded clips and the transport alone.
  watch([
    () => preferences.value.metronomeEnabled,
    () => preferences.value.metronomeTimeSignature,
    () => preferences.value.metronomeSource,
    computed(() => markers().map(({ id, label, timeMs }) => [id, label, timeMs]))
  ], () => {
    if (endMs === null) return;
    engine.stopMetronome();
    void scheduleClicks(currentTimeMs());
  });

  function start(startMs: number, windowEndMs: number, rate = 1) {
    endMs = windowEndMs;
    audioOriginSec = null;
    playbackRate = normalizePlaybackRate(rate);
    void scheduleClicks(startMs);
  }

  function tick(nowMs: number) {
    if (nextMs !== null && nextMs - nowMs < 3000) appendWindow(Math.max(nowMs, nextMs));
    const sample = engine.readOutputPeak();
    const nextPeak = Math.max(sample, peak * 0.92);
    if (peak === 0 && nextPeak === 0) return;
    peak = nextPeak < 0.001 ? 0 : nextPeak;
    Object.assign(meter, computePeakMeterState(peak));
  }

  function stop() {
    clickRequest++;
    endMs = nextMs = null;
    peak = 0;
    Object.assign(meter, computePeakMeterState(0));
    engine.stopMetronome();
  }
  onScopeDispose(stop);

  return { preferences, meter, hasMarkers, update, start, tick, stop };
}
