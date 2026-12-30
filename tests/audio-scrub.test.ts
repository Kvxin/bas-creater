import assert from "node:assert/strict";
import test from "node:test";
import {
  clampAudioClipTimingPatch, computeAudioClipSlip, computeAudioClipTrimReset,
  computeAudioScrubGrains, computePlayAroundRange
} from "../src/core/audioScrub";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const clip = (id: string, patch: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  id, trackId: id, kind: "resource", resourceId: "a", startTime: 0, duration: 2000, ...patch
});
const track = (id: string, patch: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id, name: id, type: "audio", visible: true, locked: false, clips: [clip(id)], ...patch
});
const grains = (rootTracks: TimelineTrack[], targetTimeMs: number, grainDurationMs?: number) => computeAudioScrubGrains({
  targetTimeMs, rootTracks, grainDurationMs, bufferDurationSecByResourceId: new Map([["a", 2]]),
  isClipMuted: c => !!c.params?.muted, getEffectiveVolume: c => c.params?.volume ?? 0
});

test("concurrent grains respect track Solo, mute, clip mute, missing resources and disabled clips", () => {
  const tracks = [track("a"), track("b", { solo: true }), track("c", { solo: true, muted: true }),
    track("d", { solo: true, clips: [clip("d", { params: { volume: -6 } }), clip("off", { disabled: true }),
      clip("muted", { params: { muted: true } }), clip("missing", { resourceId: "unloaded" })] })];
  assert.deepEqual(grains(tracks, 400).map(g => [g.clipId, g.volumeDb, g.durationSec, g.fadeSec]),
    [["b", 0, 0.055, 0.006], ["d", -6, 0.055, 0.006]]);
  assert.deepEqual(grains(tracks, 2000), []);
  assert.deepEqual(grains(tracks, NaN), []);
  assert.deepEqual(grains(tracks, 0, 0), []);
});

test("root offset reaches siblings and nested audio, clamped to source, ancestor and clip ends", () => {
  const group = track("parent", { type: "danmu", clips: [{
    id: "g", kind: "group", trackId: "parent", startTime: 1000, duration: 500,
    tracks: [track("child", { clips: [clip("inner", { startTime: 50, sourceInMs: 300 })] })]
  }] });
  const root = [track("root", { clips: [clip("root", { sourceInMs: 500 }), clip("short", { duration: 1496 })] }), group];
  const activeGroupOffsetMs = 1000;
  const items = grains(root, activeGroupOffsetMs + 490, 80);
  assert.deepEqual(items.map(g => [g.clipId, g.offsetSec, Math.round(g.durationSec * 1000), Math.round(g.fadeSec * 3000)]),
    [["root", 1.99, 10, 10], ["short", 1.49, 6, 6], ["inner", 0.74, 10, 10]]);
  assert.deepEqual(grains(root, 1500), []);
  assert.deepEqual(grains([group], 1049), []);
  group.visible = false;
  assert.deepEqual(grains([group], 1200), []);
});

test("one-shot play-around clamps only to the project and preserves sub-frame anchors", () => {
  assert.deepEqual(computePlayAroundRange({ playheadMs: 1250.25, durationMs: 3000 }),
    { startMs: 250.25, endMs: 2250.25, anchorMs: 1250.25 });
  assert.deepEqual(computePlayAroundRange({ playheadMs: 15, durationMs: 1 }), { startMs: 0, endMs: 1, anchorMs: 1 });
  assert.deepEqual(computePlayAroundRange({ playheadMs: -1, durationMs: 5000 }), { startMs: 0, endMs: 1000, anchorMs: 0 });
  assert.deepEqual(computePlayAroundRange({ playheadMs: 4990, durationMs: 5000, preRollMs: 400 }),
    { startMs: 4590, endMs: 5000, anchorMs: 4990 });
  assert.equal(computePlayAroundRange({ playheadMs: 1, durationMs: 0 }), null);
  assert.equal(computePlayAroundRange({ playheadMs: 1, durationMs: 2, preRollMs: -1, postRollMs: 0 }), null);
  assert.equal(computePlayAroundRange({ playheadMs: NaN, durationMs: 1 }), null);
});

test("timing, absolute source trim reset and relative slip preserve unrelated boundaries", () => {
  const c = { startTime: 750, duration: 1000, sourceInMs: 250 };
  const limits = { minDurationMs: 33.3, audioDurationMs: 3000 };
  assert.deepEqual(clampAudioClipTimingPatch(c, { startTime: -100, duration: 5000 }, limits),
    { startTime: 0, duration: 2750, sourceInMs: 250 });
  assert.deepEqual(clampAudioClipTimingPatch(c, { startTime: 1.18, duration: -1 }, limits),
    { startTime: 1.2, duration: 33.3, sourceInMs: 250 });
  assert.deepEqual(computeAudioClipSlip(c, 8000, limits), { ...c, sourceInMs: 2000 });
  assert.deepEqual(computeAudioClipSlip(c, -8000, limits), { ...c, sourceInMs: 0 });
  assert.deepEqual(computeAudioClipSlip(c, 100.06, limits), { ...c, sourceInMs: 350.1 });
  assert.deepEqual(computeAudioClipTrimReset(c, limits), { startTime: 750, duration: 3000, sourceInMs: 0 });
  assert.deepEqual(computeAudioClipTrimReset(c, { ...limits, audioDurationMs: 5 }), { startTime: 750, duration: 5, sourceInMs: 0 });
  assert.equal(computeAudioClipSlip(c, NaN, limits), null);
  assert.equal(clampAudioClipTimingPatch(c, { startTime: Number.MAX_VALUE }, limits), null);
  assert.equal(computeAudioClipTrimReset(c, { ...limits, audioDurationMs: 0 }), null);
});

test("slipping an existing sub-frame cut after an fps change never grows its window", () => {
  const clip = { startTime: 150, duration: 16.7, sourceInMs: 33.3 };
  const limits = { minDurationMs: 40, audioDurationMs: 500 };
  assert.deepEqual(computeAudioClipSlip(clip, 100, limits), { ...clip, sourceInMs: 133.3 });
});

test("duration edits at the source tail never slide the in-point to satisfy a new frame minimum", () => {
  const clip = { startTime: 150, duration: 16.7, sourceInMs: 480 };
  const limits = { minDurationMs: 40, audioDurationMs: 500 };
  assert.deepEqual(clampAudioClipTimingPatch(clip, { duration: 200 }, limits), { ...clip, duration: 20 });
});
