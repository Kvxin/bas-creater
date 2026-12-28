import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRmsEnvelope,
  detectAudioBeatsFromEnvelope,
  type AudioBeatDetectionOptions
} from "../src/core/audioBeats";

const makeEnvelope = (length: number, pulses: ReadonlyArray<{ index: number; level?: number }>) => {
  const values = new Float32Array(length);
  for (const pulse of pulses) {
    values[pulse.index] = pulse.level ?? 1;
  }
  return values;
};

const detect = (overrides: Partial<AudioBeatDetectionOptions> = {}) =>
  detectAudioBeatsFromEnvelope({
    envelope: makeEnvelope(500, [
      { index: 20 }, // before sourceInMs, must be ignored
      { index: 210 },
      { index: 250 },
      { index: 290 },
      { index: 320, level: 0.8 },
      { index: 324, level: 1.2 } // 40ms apart, keep the stronger onset
    ]),
    frameIntervalMs: 10,
    clipStartMs: 5000,
    clipDurationMs: 1300,
    sourceInMs: 2000,
    sourceDurationMs: 6000,
    sensitivity: 0.8,
    minIntervalMs: 100,
    ...overrides
  });

test("detectAudioBeatsFromEnvelope maps source windows and merges close onsets", () => {
  assert.deepEqual(detect(), [5100, 5500, 5900, 6240]);
});

test("detectAudioBeatsFromEnvelope clamps to the clip window and maximum count", () => {
  const beats = detect({ clipDurationMs: 400, maxCount: 2 });
  assert.deepEqual(beats, [5100]);
});

test("computeRmsEnvelope downmixes channels without leaking peaks between frames", () => {
  const left = Float32Array.from([0, 0, 1, 0, 0, 0]);
  const right = Float32Array.from([0, 0, 1, 0, 0, 1]);
  const envelope = computeRmsEnvelope([left, right], 1000, 2);
  assert.equal(envelope.length, 3);
  assert.ok(envelope[0]! < 0.01);
  assert.ok(envelope[1]! > 0.6);
  assert.ok(envelope[2]! > 0.4);
});
