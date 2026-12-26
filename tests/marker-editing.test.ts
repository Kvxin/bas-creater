import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { isBeatMarker } from "../src/core/timeline";
import type { TimelineClip, TimelineGroupClip, TimelineMarker, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "hello" } });
  return useTimelineStore();
};

const track = (id: string, clips: TimelineClip[] = []): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips
});

const textClip = (id: string, trackId: string, startTime = 0): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "text",
  trackId,
  startTime,
  duration: 5000,
  keyframes: []
});

const group = (id: string, trackId: string, startTime: number, tracks: TimelineTrack[]): TimelineGroupClip => ({
  kind: "group",
  id,
  trackId,
  startTime,
  duration: 2000,
  tracks
});

test("updateMarker edits manual marker time and label, sorts it, and preserves beat identity", () => {
  const timeline = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t")])]);
  const intro = timeline.addMarker(1000, "Intro");
  const outro = timeline.addMarker(3000, "Outro");
  const beat = timeline.addMarker(4000, "beat");
  const updateMarker = (timeline as unknown as {
    updateMarker: (markerId: string, patch: { timeMs?: number; label?: string }) => TimelineMarker | null;
  }).updateMarker;

  const updated = updateMarker(intro.id, { timeMs: 3500, label: " Chorus " });
  assert.equal(updated?.timeMs, 3500);
  assert.equal(updated?.label, "Chorus");
  assert.deepEqual(timeline.markers.map(marker => marker.id), [outro.id, intro.id, beat.id]);

  const updatedBeat = updateMarker(beat.id, { label: "custom" });
  assert.equal(updatedBeat?.label, "beat");
  assert.equal(isBeatMarker(updatedBeat!), true);

  updateMarker(intro.id, { label: "   " });
  assert.equal(timeline.markers.find(marker => marker.id === intro.id)?.label, undefined);
});

test("updateMarker maps local group time back to root time and rejects hidden markers", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("root", [group("g", "root", 2000, [track("inner", [textClip("c", "inner")])])])
  ]);
  const marker = timeline.addMarker(2250, "Verse");
  timeline.enterGroup("g");
  assert.deepEqual(timeline.markers.map(item => item.timeMs), [250]);

  const updateMarker = (timeline as unknown as {
    updateMarker: (markerId: string, patch: { timeMs?: number; label?: string }) => TimelineMarker | null;
  }).updateMarker;
  const updated = updateMarker(marker.id, { timeMs: 500, label: " Chorus " });
  assert.equal(updated?.timeMs, 2500);
  assert.equal(updated?.label, "Chorus");
  assert.deepEqual(timeline.markers.map(item => item.timeMs), [500]);
  assert.equal(updateMarker("missing", { timeMs: 700 }), null);
});

test("manualOnly marker navigation skips beat markers in both directions", () => {
  const timeline = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t")])]);
  const intro = timeline.addMarker(1000, "Intro");
  timeline.addMarker(2000, "beat");
  const outro = timeline.addMarker(3000, "Outro");
  const seekToAdjacentMarker = (timeline as unknown as {
    seekToAdjacentMarker: (direction: -1 | 1, options?: { manualOnly?: boolean }) => boolean;
  }).seekToAdjacentMarker;

  timeline.setCurrentTime(0);
  assert.equal(seekToAdjacentMarker(1, { manualOnly: true }), true);
  assert.equal(timeline.currentTime, intro.timeMs);
  assert.equal(seekToAdjacentMarker(1, { manualOnly: true }), true);
  assert.equal(timeline.currentTime, outro.timeMs);
  assert.equal(seekToAdjacentMarker(-1, { manualOnly: true }), true);
  assert.equal(timeline.currentTime, intro.timeMs);
});

test("clearMarkers can remove only manual markers, only beat markers, or all markers", () => {
  const timeline = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t")])]);
  timeline.addMarker(500, "Intro");
  timeline.addMarker(1000, "beat");
  timeline.addMarker(1500, "Outro");
  timeline.addMarker(2000, "beat");

  assert.equal(timeline.clearMarkers("manual"), 2);
  assert.deepEqual(timeline.markers.map(marker => marker.label), ["beat", "beat"]);
  assert.equal(timeline.clearMarkers("beat"), 2);
  assert.equal(timeline.markers.length, 0);

  timeline.addMarker(2500, "manual");
  assert.equal(timeline.clearMarkers(), 1);
  assert.equal(timeline.markers.length, 0);
});

test("clearMarkers respects the active nested group scope", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("root", [group("g", "root", 2000, [track("inner", [textClip("c", "inner")])])])
  ]);
  timeline.addMarker(1000, "before");
  timeline.addMarker(2250, "inside");
  timeline.addMarker(2500, "beat");
  timeline.addMarker(8000, "after");

  timeline.enterGroup("g");
  assert.equal(timeline.clearMarkers("manual"), 1);
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.label), ["before", "beat", "after"]);
  assert.equal(timeline.clearMarkers("beat"), 1);
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.label), ["before", "after"]);
  assert.equal(timeline.clearMarkers(), 0);
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.label), ["before", "after"]);
});
