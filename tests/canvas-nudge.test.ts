import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { useTimelineStore } from "../src/stores/timeline";
import { canvasNudgeDelta, filterNudgeRoots, nudgePathAnchor, nudgePosition } from "../src/core/canvasNudge";
import { buildCameraSceneContext, projectDanmuSampleWithCamera, resolveActiveCameraForClipAtTime,
  unprojectScreenDanmuChanges } from "../src/core/camera";
import { compileClipToBas } from "../src/core/compiler";
import { parseBas } from "./helpers/basParser";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const clip = (id: string, startTime: number): TimelineResourceClip => ({
  id, trackId: id, startTime, kind: "resource", resourceId: "text", duration: 2000,
  keyframes: [
    { id: "a", timeMs: 200, properties: { x: "30%", scale: 1 } },
    { id: "b", timeMs: 500, properties: { x: "50%" } },
    { id: "c", timeMs: 534, properties: { opacity: 0.5 } }
  ]
});
const track = (item: TimelineClip, locked = false): TimelineTrack => ({
  id: item.trackId, name: item.trackId, type: "danmu",
  clips: [item], visible: true, locked
});
const setup = (tracks: TimelineTrack[]) => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline(tracks);
  timeline.setFps(30);
  timeline.setSelectedClips(tracks.map(item => item.clips[0]!.id));
  return timeline;
};

test("canvas uses 1 or 10 logical pixels and rounds only the final percentages", () => {
  for (const [width, height] of [[800, 450], [1920, 1080], [1080, 1920]] as const) {
    const reference = { width, height };
    const origin = { x: width / 4, y: height / 2 };
    for (const shift of [false, true]) {
      const step = shift ? 10 : 1;
      for (const [code, dx, dy] of [["Right", step, 0], ["Left", -step, 0], ["Up", 0, -step], ["Down", 0, step]] as const) {
        const delta = canvasNudgeDelta(`Arrow${code}`, shift)!;
        assert.deepEqual(delta, { x: dx, y: dy });
        const result = nudgePosition(origin, delta, reference);
        assert.deepEqual(result, dx ? { x: `${Number((25 + dx * 100 / width).toFixed(4))}%` }
          : { y: `${Number((50 + dy * 100 / height).toFixed(4))}%` });
      }
    }
  }
  assert.equal(canvasNudgeDelta("Home", false), null);
});

test("nested selections move once, and a rotated 2x parent maps a 10px screen move to -5 local px", () => {
  const items = new Map([["a", {}], ["b", { parentClipId: "a" }], ["c", { parentClipId: "b" }]]);
  assert.deepEqual(filterNudgeRoots(["c", "a", "b"], items), ["a"]);
  assert.deepEqual(filterNudgeRoots(["c", "a"], items), ["a"]);
  assert.deepEqual(filterNudgeRoots(["c"], items), ["c"]);
  assert.deepEqual(nudgePosition({ x: 10, y: 30 }, { x: 10, y: 0 }, { width: 200, height: 50 }, {
    inverse: { a: 0, b: -0.5, c: 0.5, d: 0 }
  }), { y: "50%" });
});

test("path anchor uses the scaled viewBox and survives the actual BAS parser", () => {
  const d = nudgePathAnchor("M10 10 L90 10 L90 90 L10 90 Z", { segmentIndex: 0, canvas: { x: 70, y: 50 } },
    { x: 1, y: 0 }, { left: 50, top: 30, width: 200, height: 200, viewBox: [0, 0, 100, 100] });
  assert.equal(d, "M10.5 10 L90 10 L90 90 L10 90 Z");
  const bas = compileClipToBas({ ...clip("path", 0), keyframes: [] }, {
    id: "text", type: "path", d, viewBox: "0 0 100 100", width: "25%"
  });
  assert.equal(parseBas(bas).defs[0]!.attrs.d, d);
});

test("tilted camera round trips a nudge at the waypoint world depth within 0.01px on both axes", () => {
  const layer = track({ ...clip("layer", 0), threeD: true, z: 30 });
  layer.subTracks = [{
    id: "sub", kind: "camera", name: "sub", visible: true, locked: false,
    clips: [{ id: "camera", trackId: "sub", kind: "camera", startTime: 0, duration: 2000,
      camera: { camX: 8, camY: -4, camZ: -15, rotateX: 6, rotateY: -12, fov: 55 } }]
  }];
  const scene = buildCameraSceneContext([layer]);
  const camera = resolveActiveCameraForClipAtTime(scene, "layer", 500);
  assert.equal(camera.transform.camX, 8);
  const reference = { width: 1920, height: 1080 };
  const project = (x: string, y: string) => {
    const screen = projectDanmuSampleWithCamera({ danmu: { x, y, z: 30 }, camera, reference });
    return { x: parseFloat(screen.x) * 19.2, y: parseFloat(screen.y) * 10.8 };
  };
  const before = project("50%", "45%");
  for (const delta of [{ x: 10, y: -1 }, { x: 1, y: 0 }]) {
    const changes = nudgePosition(before, delta, reference, { bothAxes: true });
    const world = unprojectScreenDanmuChanges({
      changes, currentScreenDanmu: { type: "text", id: "text", content: "a", ...changes }, zWorld: 30,
      clipId: "layer", timelineTimeMs: 500, scene, reference
    });
    const after = project(String(world.x), String(world.y));
    assert.ok(Math.abs(after.x - before.x - delta.x) < 0.01);
    assert.ok(Math.abs(after.y - before.y - delta.y) < 0.01);
  }
});

test("frame nudge skips locks and clamps resource, audio, camera and group together at zero", () => {
  const timeline = setup([
    track(clip("locked", 0), true), track(clip("first", 20)),
    { ...track({ ...clip("audio", 100), sourceInMs: 12, resourceId: "sound" }), type: "audio" },
    track({ id: "cam", trackId: "cam", kind: "camera", camera: {}, duration: 500, startTime: 200 }),
    track({ id: "group", trackId: "group", kind: "group", tracks: [], duration: 500, startTime: 300 })
  ]);
  const starts = () => timeline.tracks.map(item => item.clips[0]!.startTime);
  timeline.nudgeSelectionByFrames(-10);
  assert.deepEqual(starts(), [0, 0, 80, 180, 280]);
  timeline.setFps(29.97);
  timeline.nudgeSelectionByFrames(1);
  assert.deepEqual(starts(), [0, 33.4, 113.4, 213.4, 313.4]);
  assert.equal(timeline.tracks[2]!.clips[0]!.sourceInMs, 12);
});

test("camera subtrack respects parent locks and moves only the selected channel", () => {
  const parent = track(clip("parent", 0), true);
  parent.subTracks = [{
    id: "sub", name: "sub", kind: "camera", visible: true, locked: false,
    clips: [{ id: "cam", trackId: "sub", kind: "camera", camera: {}, startTime: 50, duration: 1000,
      keyframes: [{ id: "k", timeMs: 400, properties: { camX: 5, fov: 40 } }] }]
  }];
  const timeline = setup([parent]);
  timeline.selectChannelKeyframe("cam", "k", "position");
  const camera = parent.subTracks[0]!.clips[0]!;
  assert.equal(timeline.nudgeSelectionByFrames(1), false);
  assert.equal(camera.keyframes?.length, 1);
  timeline.toggleTrackLock("parent");
  assert.equal(timeline.nudgeSelectionByFrames(-10), true);
  assert.deepEqual(camera.keyframes?.map(k => [k.timeMs, k.properties]), [[66.7, { camX: 5 }], [400, { fov: 40 }]]);
});

test("a base-frame collision does not distort spacing when the clip starts after zero", () => {
  const item = clip("one", 300);
  item.keyframes![0]!.timeMs = 33.3;
  const timeline = setup([track(item)]);
  timeline.setSelectedKeyframeKeys(["a", "b"].map(keyframeId => ({ clipId: item.id, keyframeId, channel: "position" })));
  timeline.nudgeSelectionByFrames(-1);
  const times = item.keyframes!.filter(k => k.properties.x).map(k => k.timeMs);
  assert.ok(times[0]! > 0 && times[0]! < 33.3);
  assert.equal(times[1]! - times[0]!, 466.7);
});

test("frame nudge splits only selected channels, preserving spacing even near stationary frames", () => {
  const first = clip("first", 0);
  const second = clip("second", 300);
  const locked = clip("locked", 0);
  const timeline = setup([track(first), track(second), track(locked, true)]);
  timeline.setSelectedKeyframeKeys([first, second, locked].flatMap(item => ["a", "b"].map(keyframeId => ({
    clipId: item.id, keyframeId, channel: "position" as const
  }))));
  timeline.nudgeSelectionByFrames(1);
  for (const item of [first, second]) {
    assert.deepEqual(item.keyframes?.map(k => k.timeMs), [200, 233.3, 533.3, 534]);
    assert.deepEqual(item.keyframes?.[0]?.properties, { scale: 1 });
    assert.equal(item.keyframes?.[3]?.properties.opacity, 0.5);
  }
  assert.deepEqual(locked.keyframes?.map(k => k.timeMs), [200, 500, 534]);
  timeline.nudgeSelectionByFrames(-1);
  assert.deepEqual(first.keyframes?.map(k => k.timeMs), [200, 500, 534]);
  assert.equal(second.startTime, 300);
});

test("a selected whole keyframe with no channel takes precedence over the clip", () => {
  const item = clip("one", 70);
  const timeline = setup([track(item)]);
  timeline.setSelectedKeyframe("a");
  timeline.nudgeSelectionByFrames(10);
  assert.equal(item.keyframes?.find(k => k.properties.scale)?.timeMs, 533.3);
  assert.equal(item.keyframes?.find(k => k.properties.x === "30%")?.timeMs, 533.3);
  assert.equal(item.startTime, 70);
});
