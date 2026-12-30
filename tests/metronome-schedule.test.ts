import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, ref } from "vue";
import {
  computeMetronomeEvents,
  computePeakMeterState,
  DEFAULT_AUDIO_MONITOR_PREFERENCES,
  monitorDecibels,
  normalizeAudioMonitorPreferences,
  type MetronomeEvent
} from "../src/core/metronomeSchedule";
import { useAudioMonitor } from "../src/composables/useAudioMonitor";
import { AudioEngine } from "../src/utils/audio/audio-engine";
import { scheduleAudioPlayback } from "../src/utils/audio/audio-playback";

function beat(timeMs: number) {
  return { id: `b${timeMs}`, timeMs, label: "beat" };
}

test("monitor preferences clamp finite gains and reject malformed, foreign or non-boolean fields", () => {
  const defaults = { masterVolume: 1, masterMuted: false, metronomeEnabled: false, metronomeVolume: 0.6,
    metronomeTimeSignature: "4/4", metronomeSource: "beat" };
  assert.deepEqual(DEFAULT_AUDIO_MONITOR_PREFERENCES, defaults);
  for (const input of [null, [], 0, "", undefined, { masterVolume: NaN, masterMuted: "true", metronomeVolume: Infinity,
    metronomeEnabled: 1, metronomeSource: "other", metronomeTimeSignature: "toString", extra: true }]) {
    assert.deepEqual(normalizeAudioMonitorPreferences(input), defaults);
  }
  const valid = { masterMuted: true, metronomeEnabled: true, metronomeTimeSignature: "none", metronomeSource: "manual" };
  assert.deepEqual(normalizeAudioMonitorPreferences({ ...valid, masterVolume: -1, metronomeVolume: 5 }),
    { ...valid, masterVolume: 0, metronomeVolume: 1 });
});

test("monitor maps -60..0 dBFS to 0..100%, preserving true silence and warning before overload", () => {
  assert.equal(monitorDecibels(0), -Infinity);
  assert.equal(monitorDecibels(0.1), -20);
  for (const peak of [0, 0.0002, 0.001, NaN]) assert.deepEqual(computePeakMeterState(peak), { percent: 0, clipping: false });
  assert.equal(computePeakMeterState(10 ** -1.5).percent, 50);
  assert.equal(computePeakMeterState(0.994).clipping, false);
  assert.equal(computePeakMeterState(0.995).clipping, true);
  assert.deepEqual(computePeakMeterState(2), { percent: 100, clipping: true });
});

const windowOptions = {
  markers: [beat(2000), beat(1000), beat(1500), beat(0), beat(500), beat(1000.5),
    { id: "manual", timeMs: 750 }, { id: "same", timeMs: 1000 }, { id: "late", timeMs: 2001 }],
  playbackTimeMs: 500, audioContextTimeSec: 10, windowEndMs: 2000, timeSignature: "4/4", source: "all"
} as const;

test("metronome sorts, deduplicates within 0.5 ms, filters by source and excludes Out", () => {
  assert.deepEqual(computeMetronomeEvents(windowOptions), { events: [
    { markerId: "b500", timeMs: 500, kind: "beat", whenSec: 10 },
    { markerId: "manual", timeMs: 750, kind: "manual", whenSec: 10.25 },
    { markerId: "b1000", timeMs: 1000, kind: "beat", whenSec: 10.5 },
    { markerId: "b1500", timeMs: 1500, kind: "beat", whenSec: 11 }
  ], nextWindowStartMs: null });
  for (const source of ["beat", "manual"] as const) {
    const { events } = computeMetronomeEvents({ ...windowOptions, source });
    assert.deepEqual(events.map(e => e.timeMs), source === "beat" ? [500, 1000, 1500] : [750, 1000]);
  }
  for (const maxLookaheadMs of [-1, NaN, 0]) {
    assert.deepEqual(computeMetronomeEvents({ ...windowOptions, maxLookaheadMs }), { events: [], nextWindowStartMs: null });
  }
});

test("seeking inside a bar keeps the original accent for every signature", () => {
  for (const [timeSignature, n] of [["4/4", 4], ["3/4", 3], ["2/4", 2], ["6/8", 6], ["none", 0]] as const) {
    const { events } = computeMetronomeEvents({ ...windowOptions, markers: Array.from({ length: 14 }, (_, i) => beat(i * 500)),
      timeSignature, playbackTimeMs: 500, windowEndMs: null });
    assert.equal(events.length, 13);
    events.forEach((e, i) => assert.equal(e.kind, n && (i + 1) % n === 0 ? "downbeat" : "beat"));
  }
});

test("half-open lookahead does not double-fire close markers across a seam", () => {
  const options = { ...windowOptions, markers: [beat(14999.8), beat(15000), beat(15000.4), beat(15500)], windowEndMs: 16000 };
  const first = computeMetronomeEvents({ ...options, playbackTimeMs: 0 });
  assert.equal(first.nextWindowStartMs, 15000);
  const second = computeMetronomeEvents({ ...options, playbackTimeMs: first.nextWindowStartMs });
  assert.deepEqual([...first.events, ...second.events].map(e => e.timeMs), [14999.8, 15000.4, 15500]);
  assert.equal(second.nextWindowStartMs, null);
});

class ClickLog extends AudioEngine {
  events: MetronomeEvent[] = [];
  stops = 0;
  now = 0;
  override getState(): AudioContextState { return "running"; }
  override getCurrentTime() { return this.now / 1000 + 5; }
  override scheduleMetronomeClicks(events: readonly MetronomeEvent[]) { this.events.push(...events); }
  override stopMetronome() { this.stops++; }
  override readOutputPeak() { return 1.25; }
}

function monitorScope(t: import("node:test").TestContext) {
  const scope = effectScope();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("disabled"); } });
  t.after(() => {
    scope.stop();
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  return scope;
}

test("metronome follows preview rate across lookahead windows, live edits and loop restarts", async t => {
  const scope = monitorScope(t);
  const engine = new ClickLog();
  const markers = ref([beat(0), beat(1000), beat(1500), beat(16000), beat(16500)]);
  let now = 1000;
  const monitor = scope.run(() => useAudioMonitor(engine, () => markers.value, () => now))!;
  monitor.update({ metronomeEnabled: true });
  await nextTick();
  for (const rate of [2, 0.25, 0.75, 1.5, NaN]) {
    const safeRate = rate || 1;
    now = 1000;
    engine.events.length = 0;
    monitor.start(1000, 16500, rate);
    monitor.tick(14000);
    assert.equal(engine.events.length, 3);
    for (const [index, delay] of [0, 0.5, 15].entries()) {
      assert.ok(Math.abs(engine.events[index]!.whenSec - 5 - delay / safeRate) < 1e-8);
    }
    now = 14000;
    monitor.update({ metronomeTimeSignature: "none" });
    markers.value = [...markers.value];
    await nextTick();
    assert.equal(engine.events.length, 4);
    assert.ok(Math.abs(engine.events.at(-1)!.whenSec - 5 - 15 / safeRate) < 1e-8);
    monitor.stop();
  }
});

test("marker-only previews resume Web Audio on demand and discard a late resume after stop", async t => {
  const scope = monitorScope(t);
  const engine = new ClickLog();
  let state: AudioContextState = "closed";
  t.mock.method(engine, "getState", () => state);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const resume = t.mock.method(engine, "ensureResumed", async () => { await pending; state = "running"; });
  const monitor = scope.run(() => useAudioMonitor(engine, () => [beat(500)], () => 0))!;
  monitor.start(0, 1000, 2);
  assert.equal(resume.mock.callCount(), 0);
  monitor.update({ metronomeEnabled: true });
  await nextTick();
  assert.equal(resume.mock.callCount(), 1);
  monitor.stop();
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(engine.events, []);
  monitor.start(0, 1000, 2);
  assert.equal(engine.events[0]?.whenSec, 5.25);
});

test("the playback loop replenishes over five minutes without duplicates; editing gain never restarts clicks", async t => {
  const scope = monitorScope(t);
  const engine = new ClickLog();
  const markers = ref(Array.from({ length: 660 }, (_, i) => beat(i * 500)));
  const monitor = scope.run(() => useAudioMonitor(engine, () => markers.value, () => engine.now))!;
  monitor.update({ metronomeEnabled: true });
  await nextTick();
  monitor.start(0, 330000);
  assert.equal(engine.events.length, 30);
  monitor.update({ masterMuted: true, masterVolume: 0, metronomeVolume: 0.8 });
  await nextTick();
  assert.equal(engine.stops, 0);
  // AudioContext advances in render quanta, independently of the frame clock.
  for (let frameMs = 0; frameMs < 330000; frameMs += 117) {
    engine.now = Math.floor(frameMs / 10) * 10;
    monitor.tick(frameMs);
  }
  assert.equal(engine.events.length, 660);
  engine.events.forEach((e, i) => {
    assert.equal(e.timeMs, i * 500);
    assert.ok(Math.abs(e.whenSec - 5 - i / 2) < 1e-8, `click ${i} shifted to ${e.whenSec}s`);
  });
  assert.equal(monitor.meter.clipping, true);
  engine.now = 10000;
  markers.value = [beat(10000), beat(10500)];
  await nextTick();
  assert.equal(engine.stops, 1);
  assert.equal(engine.events.length, 662);
  monitor.update({ metronomeTimeSignature: "none" });
  await nextTick();
  assert.equal(engine.events[662]?.kind, "beat");
  monitor.update({ metronomeSource: "manual" });
  await nextTick();
  assert.equal(monitor.hasMarkers.value, false);
  assert.equal(engine.stops, 3);
  monitor.stop();
  assert.deepEqual(monitor.meter, { percent: 0, clipping: false });
  markers.value = [];
  await nextTick();
  assert.equal(engine.events.length, 664);
});

test("preview degrades silently without Web Audio", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Reflect.deleteProperty(globalThis, "AudioContext");
  const engine = new AudioEngine();
  t.after(() => { engine.dispose(); if (previous) Object.defineProperty(globalThis, "AudioContext", previous); });
  await scheduleAudioPlayback({ audioEngine: engine, tracks: [], audioResources: [], startTimeMs: 0,
    isStillActive: () => true, isClipMuted: () => false, getCurrentTimeMs: () => 0, getEffectiveVolume: () => 0 });
  engine.scheduleMetronomeClicks(computeMetronomeEvents(windowOptions).events);
  assert.equal(engine.getState(), "closed");
  assert.equal(engine.readOutputPeak(), 0);
});
