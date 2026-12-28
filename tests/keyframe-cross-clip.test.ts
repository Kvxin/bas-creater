import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import { findMarqueeHitKeyframes } from "../src/core/timeline";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const makeClip = (id: string, trackId: string, startTime: number): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "text",
  trackId,
  startTime,
  duration: 5000,
  keyframes: [
    { id: `${id}-a`, timeMs: 500, properties: { x: "10%" } },
    { id: `${id}-b`, timeMs: 1500, properties: { x: "20%" } }
  ]
});

const makeTrack = (id: string, clips: TimelineResourceClip[]): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  clips,
  visible: true,
  locked: false
});

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "text",
    type: "text",
    binId: null,
    danmu: { id: "text", type: "text", content: "cross", x: "0%", y: "0%", duration: 6000 }
  });
  const timeline = useTimelineStore();
  const first = makeClip("first", "track-a", 0);
  const second = makeClip("second", "track-b", 2000);
  timeline.loadTimeline([makeTrack("track-a", [first]), makeTrack("track-b", [second])]);
  return { timeline, first, second };
};

test("cross-clip keyframe selection moves with one absolute delta", () => {
  const { timeline, first, second } = setup();
  timeline.setSelectedKeyframeKeys([
    { clipId: first.id, keyframeId: `${first.id}-a`, channel: "position" },
    { clipId: second.id, keyframeId: `${second.id}-a`, channel: "position" }
  ]);
  assert.equal(timeline.selectedClipIds.length, 2);
  assert.equal(timeline.moveSelectedKeyframes(250), true);
  assert.equal(first.keyframes?.find(item => item.id === `${first.id}-a`)?.timeMs, 750);
  assert.equal(second.keyframes?.find(item => item.id === `${second.id}-a`)?.timeMs, 750);
  assert.equal(timeline.selectedKeyframeKeys.length, 2);
});

test("cross-clip keyframe stretch keeps absolute spacing", () => {
  const { timeline, first, second } = setup();
  timeline.setSelectedKeyframeKeys([
    { clipId: first.id, keyframeId: `${first.id}-a`, channel: "position" },
    { clipId: second.id, keyframeId: `${second.id}-b`, channel: "position" }
  ]);
  assert.equal(timeline.stretchSelectedKeyframes("right", 5000), true);
  assert.equal(first.keyframes?.find(item => item.id === `${first.id}-a`)?.timeMs, 500);
  assert.equal(second.keyframes?.find(item => item.id === `${second.id}-b`)?.timeMs, 3000);
});

test("keyframe marquee returns deduplicated channel identities", () => {
  const hit = findMarqueeHitKeyframes(
    { left: 0, top: 0, right: 10, bottom: 10 },
    [
      { clipId: "a", keyframeId: "k", channel: "position", left: 1, top: 1, right: 4, bottom: 4 },
      { clipId: "a", keyframeId: "k", channel: "position", left: 1, top: 1, right: 4, bottom: 4 },
      { clipId: "a", keyframeId: "k", channel: "scale", left: 1, top: 1, right: 4, bottom: 4 },
      { clipId: "locked", keyframeId: "locked-k", channel: "opacity", left: 1, top: 1, right: 4, bottom: 4, locked: true },
      { clipId: "base", keyframeId: "base", channel: "position", left: 1, top: 1, right: 4, bottom: 4, isBase: true },
      { clipId: "b", keyframeId: "k2", channel: "opacity", left: 30, top: 30, right: 40, bottom: 40 }
    ]
  );
  assert.deepEqual(hit, [
    { clipId: "a", keyframeId: "k", channel: "position" },
    { clipId: "a", keyframeId: "k", channel: "scale" }
  ]);
});

test("razor split candidates only include the hit clip unless Alt requests across-track splitting", async () => {
  const { collectRazorSplitClipIds } = await import("../src/core/timeline");
  const clips = [
    { id: "hit", kind: "resource" as const, trackId: "a", startTime: 0, duration: 3000, locked: false },
    { id: "other", kind: "resource" as const, trackId: "b", startTime: 0, duration: 3000, locked: false },
    { id: "locked", kind: "resource" as const, trackId: "c", startTime: 0, duration: 3000, locked: true },
    { id: "group", kind: "group" as const, trackId: "d", startTime: 0, duration: 3000, locked: false },
    { id: "outside", kind: "resource" as const, trackId: "e", startTime: 3000, duration: 1000, locked: false }
  ];

  assert.deepEqual(collectRazorSplitClipIds(clips, 1000, { hitClipId: "hit" }), ["hit"]);
  assert.deepEqual(collectRazorSplitClipIds(clips, 1000, { hitClipId: "other" }), ["other"]);
  assert.deepEqual(collectRazorSplitClipIds(clips, 1000, { acrossTracks: true }), ["hit", "other"]);
  assert.deepEqual(collectRazorSplitClipIds(clips, 1000, { acrossTracks: false }), []);
  assert.deepEqual(collectRazorSplitClipIds(clips, 1000), []);
});
