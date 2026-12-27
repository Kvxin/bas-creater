import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { TimelineCameraClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const makeTextClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration: number,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "text",
  trackId,
  startTime,
  duration,
  keyframes: [],
  ...extra
});

const makeTrack = (id: string, clips: TimelineTrack["clips"], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  clips,
  visible: true,
  locked: false,
  ...extra
});

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "text",
    type: "text",
    binId: null,
    danmu: { id: "text", type: "text", content: "batch", x: "0%", y: "0%", duration: 6000 }
  });
  return useTimelineStore();
};

test("batch split creates aligned right halves and remaps parent and camera references", () => {
  const timeline = setup();
  const parent = makeTextClip("parent", "track-a", 0, 4000, {
    keyframes: [{ id: "parent-kf", timeMs: 1000, properties: { x: "20%" } }]
  });
  const child = makeTextClip("child", "track-b", 0, 4000, { parentClipId: "parent" });
  const camera: TimelineCameraClip = {
    id: "camera",
    kind: "camera",
    name: "Camera",
    trackId: "camera-sub",
    startTime: 0,
    duration: 4000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM },
    keyframes: [],
    targetClipIds: ["parent", "child"]
  };
  timeline.loadTimeline([
    makeTrack("track-a", [parent]),
    makeTrack("track-b", [child]),
    makeTrack("camera-parent", [], { subTracks: [makeTrack("camera-sub", [camera], { kind: "camera" })] })
  ]);
  timeline.setSelectedClips(["parent", "child", "camera"]);
  const storeAny = timeline as unknown as Record<string, (...args: unknown[]) => unknown>;
  assert.equal(typeof storeAny.splitClips, "function");
  const result = storeAny.splitClips(["parent", "child", "camera"], 2000) as TimelineClipResult;
  assert.equal(result.count, 3);

  const parentRight = timeline.tracks[0]!.clips.find((clip) => clip.id !== "parent")!;
  const childRight = timeline.tracks[1]!.clips.find((clip) => clip.id !== "child")!;
  const cameraRight = timeline.tracks[2]!.subTracks![0]!.clips.find((clip) => clip.id !== "camera")!;
  assert.equal(childRight.kind, "resource");
  assert.equal(childRight.parentClipId, parentRight.id);
  assert.equal(cameraRight.kind, "camera");
  assert.deepEqual(cameraRight.targetClipIds, [parentRight.id, childRight.id]);
  assert.deepEqual(timeline.selectedClipIds, [parentRight.id, childRight.id, cameraRight.id]);
});

type TimelineClipResult = { count: number; rightClipIds: string[] };

test("batch split skips locked clips and aborts atomically on invalid animation", () => {
  const timeline = setup();
  const good = makeTextClip("good", "open", 0, 3000);
  const locked = makeTextClip("locked", "locked", 0, 3000);
  const invalid = makeTextClip("invalid", "open", 0, 3000, {
    keyframes: [{ id: "bad", timeMs: 1000, properties: { x: "20%" }, easing: "invalid-easing" }]
  });
  timeline.loadTimeline([makeTrack("open", [good, invalid]), makeTrack("locked", [locked], { locked: true })]);
  const storeAny = timeline as unknown as Record<string, (...args: unknown[]) => unknown>;
  assert.throws(() => storeAny.splitClips(["good", "locked", "invalid"], 1000));
  assert.deepEqual(timeline.tracks[0]!.clips.map((clip) => clip.id), ["good", "invalid"]);
  assert.deepEqual(timeline.tracks[1]!.clips.map((clip) => clip.id), ["locked"]);
  const result = storeAny.splitClips(["good", "locked"], 1000) as TimelineClipResult;
  assert.equal(result.count, 1);
  assert.equal(timeline.tracks[0]!.clips.length, 3);
});

test("batch split left and right variants keep the requested half", () => {
  const timeline = setup();
  const first = makeTextClip("first", "track", 0, 3000);
  const second = makeTextClip("second", "track", 0, 3000);
  timeline.loadTimeline([makeTrack("track", [first, second])]);
  assert.equal(timeline.splitClipsLeft(["first", "second"], 1000), 2);
  assert.equal(timeline.tracks[0]!.clips.length, 2);
  assert.ok(timeline.tracks[0]!.clips.every((clip) => clip.startTime === 1000 && clip.duration === 2000));
  timeline.loadTimeline([makeTrack("track", [makeTextClip("first", "track", 0, 3000), makeTextClip("second", "track", 0, 3000)])]);
  assert.equal(timeline.splitClipsRight(["first", "second"], 1000), 2);
  assert.equal(timeline.tracks[0]!.clips.length, 2);
  assert.ok(timeline.tracks[0]!.clips.every((clip) => clip.startTime === 0 && clip.duration === 1000));
});
