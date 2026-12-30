import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { collectTimelineSnapCandidates, isBeatMarker, resolveTimelineSnap } from "../src/core/timeline";
import { filterChoreographyMarkers } from "../src/core/markerChoreography";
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

test("#210 cut markers survive manual/beat cleanup and are skipped by manual navigation", () => {
  const timeline = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t")])]);
  timeline.addMarker(500, "cut");
  timeline.addMarker(1000, "Intro");
  timeline.addMarker(1500, "beat");
  assert.deepEqual(filterChoreographyMarkers(timeline.markers, "manual").map(m => m.label), ["Intro"]);
  assert.deepEqual(filterChoreographyMarkers(timeline.markers).map(m => m.timeMs), [500, 1000, 1500]);
  const candidates = collectTimelineSnapCandidates({ tracks: timeline.tracks, markers: timeline.markers });
  assert.deepEqual(resolveTimelineSnap(502, { candidates, pixelsPerSecond: 100 }), { timeMs: 500, kind: "marker" });
  assert.equal(timeline.clearMarkers("manual"), 1);
  timeline.clearBeatMarkers();
  assert.deepEqual(timeline.markers.map(m => m.label), ["cut"]);
  assert.equal(timeline.seekToAdjacentMarker(1, { manualOnly: true }), false);
  assert.equal(timeline.seekToAdjacentMarker(1), true);
  assert.equal(timeline.currentTime, 500);
});

test("#210 root cuts beyond the last clip remain editable and navigable without extending playback", () => {
  const timeline = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t")])]);
  timeline.writeCutMarkers([61000, 63000], false);
  timeline.writeCutMarkers([NaN, -1], true);
  timeline.writeCutMarkers([], true);
  assert.equal(timeline.markers.length, 2);
  assert.equal(timeline.seekToAdjacentMarker(1), true);
  assert.equal(timeline.currentTime, 61000);
  assert.equal(timeline.parseMarkerTime(timeline.markers[0]!.id, "62s"), 62000);
  assert.equal(timeline.updateMarker(timeline.markers[0]!.id, { timeMs: 62000 })?.timeMs, 62000);
  assert.equal(timeline.duration, 5000);
  timeline.setCurrentTime(65000);
  assert.equal(timeline.currentTime, 5000);
  assert.equal(timeline.updateMarker(timeline.addMarker(1000).id, { timeMs: 61000 })?.timeMs, 5000);
});

test("#210 editing a cut retains its identity, including nested group offsets", () => {
  const timeline = setup();
  timeline.loadTimeline([track("root", [group("outer", "root", 2000, [
    track("mid", [group("inner", "mid", 500, [track("leaf", [textClip("c", "leaf")])])])
  ])])]);
  const cut = timeline.addMarker(3000, "cut");
  timeline.enterGroup("outer");
  timeline.enterGroup("inner");
  assert.equal(timeline.updateMarker(cut.id, { timeMs: 300, label: "" })?.label, "cut");
  assert.equal(timeline.rootMarkers[0]?.timeMs, 2800);
  timeline.addMarker(900, "cut");
  timeline.writeCutMarkers([-1, 0, 400, 800, 900, 5001], true, { startMs: 300, endMs: 900 });
  assert.deepEqual(timeline.rootMarkers.map(m => m.timeMs), [2900, 3300, 3400]);
  timeline.writeCutMarkers([-1, 0, 5000, 5001], false);
  assert.deepEqual(timeline.rootMarkers.map(m => m.timeMs), [2500, 2900, 3300, 3400, 7500]);
  assert.equal(timeline.clearCutMarkers({ startMs: 400, endMs: 900 }), 2);
  assert.deepEqual(timeline.markers.map(m => m.timeMs), [0, 900, 5000]);
});

test("#210: group cleanup protects cuts one tick outside the visible scope", () => {
  const timeline = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("inner", [textClip("c", "inner")])])])]);
  timeline.writeCutMarkers([1999.9, 3000, 7000.1], false);
  const outside = timeline.rootMarkers.filter(marker => marker.timeMs !== 3000).map(marker => ({ ...marker }));
  timeline.enterGroup("g");
  assert.deepEqual(timeline.markers.map(marker => marker.timeMs), [1000]);
  assert.equal(timeline.clearMarkers(), 1);
  assert.deepEqual(timeline.rootMarkers, outside);
});

test("#210: adding and toggling markers at the group boundaries cannot edit nearby hidden cuts", () => {
  const timeline = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("inner", [textClip("c", "inner")])])])]);
  timeline.writeCutMarkers([1999.9, 7000.1], false);
  const outside = timeline.rootMarkers.map(marker => ({ ...marker }));
  timeline.enterGroup("g");
  for (const ms of [0, 5000]) {
    timeline.setCurrentTime(ms);
    assert.equal(timeline.toggleMarkerAtCurrentTime().action, "added");
    assert.equal(timeline.markers[0]?.timeMs, ms);
    assert.equal(timeline.toggleMarkerAtCurrentTime().action, "removed");
  }
  assert.deepEqual(timeline.rootMarkers, outside);
});

test("#210: an empty group exposes only its local zero, including for clear-all", () => {
  const timeline = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("inner")])])]);
  timeline.writeCutMarkers([2000, 3000], false);
  timeline.enterGroup("g");
  assert.deepEqual(timeline.markers.map(marker => marker.timeMs), [0]);
  assert.equal(timeline.clearMarkers(), 1);
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.timeMs), [3000]);
});

test("#210: stale deletion and time edits cannot move cuts across an empty group boundary", () => {
  const timeline = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("inner")])])]);
  timeline.writeCutMarkers([2000, 3000], false);
  const [inside, outside] = timeline.rootMarkers;
  timeline.enterGroup("g");
  timeline.removeMarker(outside!.id);
  timeline.updateMarker(inside!.id, { timeMs: 500 });
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.timeMs), [2000, 3000]);
});

test("#210: group-local additions stay in range and respect the 0.5 ms marker tolerance", () => {
  const timeline = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 63.9, [track("inner", [textClip("c", "inner")])])])]);
  timeline.writeCutMarkers([63.9], false);
  timeline.enterGroup("g");
  timeline.addMarker(0.5);
  timeline.addMarker(6000);
  assert.deepEqual(timeline.rootMarkers.map(marker => marker.timeMs), [63.9, 5063.9]);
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
