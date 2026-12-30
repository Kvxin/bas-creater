import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { AnyDanmu } from "../src/types/danmu";
import type {
  TimelineCameraClip,
  TimelineClip,
  TimelineGroupClip,
  TimelineResourceClip,
  TimelineTrack
} from "../src/types/timeline";
import {
  buildCameraMovePresetKeyframes,
  buildCameraSceneContext,
  cameraFrustum,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_TRANSFORM,
  getEffectiveCameraTransformAtTime,
  getFocalLengthFromFov,
  layerDirections,
  MAX_CAMERA_FOV,
  MIN_CAMERA_FOV,
  projectDanmuSampleWithCamera,
  resolveActiveCameraForClipAtTime,
  splitCameraClipAnimation,
  unprojectScreenDanmuChanges
} from "../src/core/camera";
import { AppError } from "../src/core/errors";
import { buildCameraMotionPath, frameLayer, sampleSceneLayers, sceneCameraChanges, sceneView } from "../src/core/cameraScene";
import { compileClipToBas, compileTimelineToBas, type BasExportScopeOptions } from "../src/core/compiler";
import { convertParsedBas } from "../src/core/basImport";
import { evaluateEasing } from "../src/core/easing";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import fadeInPlugin from "../src/effects/plugins/fade-in/index";
import { evaluateClipZAtTime, getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { areSubTracksExpanded, cloneClip, findClipLocation, getVisibleTrackLanes } from "../src/core/timelineTracks";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const REF = { width: 800, height: 450 };

test("scene edits merge changed camera axes in one keyframe and respect inherited locks", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const camera = timeline.addCameraClip({ duration: 3000, camera: { fov: 40 } })!;
  timeline.editCameraAtPlayhead(camera.id, { camZ: 11 });
  assert.equal(camera.camera.camZ, 11);
  assert.equal(camera.camera.fov, 40);
  assert.equal(camera.keyframes?.length, 0);
  timeline.setCurrentTime(700);
  timeline.editCameraAtPlayhead(camera.id, { camX: 3, camY: 4 });
  timeline.editCameraAtPlayhead(camera.id, { camZ: 5 });
  assert.equal(camera.keyframes?.length, 1);
  assert.deepEqual(camera.keyframes?.[0]?.properties, { camX: 3, camY: 4, camZ: 5 });
  timeline.setAutoKeyframe(false);
  timeline.editCameraAtPlayhead(camera.id, { rotateY: 20 });
  assert.equal(camera.camera.rotateY, 20);
  timeline.tracks[0]!.locked = true;
  timeline.editCameraAtPlayhead(camera.id, { rotateY: 45 });
  assert.equal(camera.camera.rotateY, 20);
});

test("editDepthAtPlayhead respects base frame, autoKeyframe, range, finiteness, and track locks", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const track = timeline.tracks[0]!;
  const clip = makeResourceClip("depth_clip", track.id, "res_depth", { startTime: 200, duration: 1000, threeD: true, z: 5 });
  track.clips.push(clip);

  timeline.setCurrentTime(200);
  timeline.editDepthAtPlayhead(clip.id, 12);
  assert.equal(clip.z, 12);
  assert.equal(clip.keyframes?.length, 0);

  timeline.setCurrentTime(700);
  timeline.editDepthAtPlayhead(clip.id, 24);
  assert.equal(clip.keyframes?.length, 1);
  assert.deepEqual(clip.keyframes?.[0]?.properties, { z: 24 });

  timeline.editDepthAtPlayhead(clip.id, Number.NaN);
  assert.equal(clip.keyframes?.[0]?.properties.z, 24);

  timeline.setCurrentTime(100);
  timeline.editDepthAtPlayhead(clip.id, -3);
  assert.equal(clip.z, -3);

  timeline.setAutoKeyframe(false);
  timeline.setCurrentTime(700);
  timeline.editDepthAtPlayhead(clip.id, 8);
  assert.equal(clip.z, 8);
  assert.equal(clip.keyframes?.length, 1);

  track.locked = true;
  timeline.editDepthAtPlayhead(clip.id, 99);
  assert.equal(clip.z, 8);
});

test("addCameraClip with visibleOnly skips hidden parent tracks and hidden camera sub-tracks", () => {
  // 1. 仅有一条轨道且隐藏时，自动新建可见轨道
  setActivePinia(createPinia());
  const tOnly = useTimelineStore();
  tOnly.tracks[0]!.visible = false;
  const c1 = tOnly.addCameraClip({ visibleOnly: true, duration: 1000 })!;
  const loc1 = findClipLocation(tOnly.tracks, c1.id)!;
  assert.equal(loc1.parentTrack?.visible, true);
  assert.equal(loc1.track.visible, true);

  // 2. 选中隐藏轨道但存在可见兄弟轨道时，落入可见兄弟轨道
  setActivePinia(createPinia());
  const tSibling = useTimelineStore();
  const visibleTrackId = tSibling.addTrack()!;
  tSibling.tracks[0]!.visible = false;
  tSibling.selectTrack(tSibling.tracks[0]!.id);
  const c2 = tSibling.addCameraClip({ visibleOnly: true, duration: 1000 })!;
  assert.equal(findClipLocation(tSibling.tracks, c2.id)?.parentTrack?.id, visibleTrackId);

  // 3. 父轨可见但空闲摄像机子轨隐藏时，新建可见子轨
  const host = tSibling.tracks.find(track => track.id === visibleTrackId)!;
  const hiddenSub = host.subTracks![0]!;
  hiddenSub.visible = false;
  tSibling.setCurrentTime(1000);
  const c3 = tSibling.addCameraClip({ visibleOnly: true, duration: 1000 })!;
  const loc3 = findClipLocation(tSibling.tracks, c3.id)!;
  assert.equal(loc3.parentTrack?.id, visibleTrackId);
  assert.notEqual(loc3.track.id, hiddenSub.id);
  assert.equal(loc3.track.visible, true);

  // 4. 默认调用保持原有行为，不跳过隐藏轨道
  setActivePinia(createPinia());
  const tDefault = useTimelineStore();
  tDefault.tracks[0]!.visible = false;
  const cDefault = tDefault.addCameraClip({ duration: 1000 })!;
  assert.equal(findClipLocation(tDefault.tracks, cDefault.id)?.parentTrack?.id, tDefault.tracks[0]!.id);
});

const makeText = (id: string, extra: Partial<Extract<AnyDanmu, { type: "text" }>> = {}): AnyDanmu => ({
  id,
  type: "text",
  content: id,
  x: "50%",
  y: "50%",
  anchorX: 0.5,
  anchorY: 0.5,
  fontSize: "5%",
  color: 0xffffff,
  ...extra
});

const makeResourceClip = (
  id: string,
  trackId: string,
  resourceId: string,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  trackId,
  resourceId,
  startTime: 0,
  duration: 4000,
  keyframes: [],
  ...extra
});

const makeCameraClip = (
  id: string,
  trackId: string,
  extra: Partial<TimelineCameraClip> = {}
): TimelineCameraClip => ({
  kind: "camera",
  id,
  trackId,
  name: id,
  startTime: 0,
  duration: 4000,
  cameraModel: "one-node",
  scope: "composition",
  camera: { ...DEFAULT_CAMERA_TRANSFORM },
  keyframes: [],
  ...extra
});

const makeTrack = (id: string, clips: TimelineClip[], visible = true): TimelineTrack => {
  const base = { name: id, type: "danmu" as const, visible, muted: false, locked: false };
  const cameras = clips.filter((clip) => clip.kind === "camera");
  if (!cameras.length) return { id, ...base, clips };
  // 摄像机片段只能放在子轨道：用同 ID 的子轨道承载，挂在一条空的父轨道下。
  assert.equal(cameras.length, clips.length, "camera clips need a camera-only test track");
  return { id: `${id}_host`, ...base, clips: [], subTracks: [{ id, kind: "camera", ...base, clips: cameras }] };
};

test("#136: a 180 degree orbit keeps its radius between keys and bakes into real BAS", () => {
  const radius = getFocalLengthFromFov();
  const source = makeCameraClip("orbit", "cam");
  const plan = buildCameraMovePresetKeyframes({ clip: source, aspect: 9 / 16, move: "orbit", angle: 180, easing: "ease-in-out" })!;
  const clip = { ...source, ...plan.patch };
  assert.equal(clip.cameraModel, "two-node");
  assert.equal(clip.keyframes.length + 1, plan.generatedCount);
  assert.ok(plan.chordError < 0.01);
  assert.ok(Math.abs(getEffectiveCameraTransformAtTime(clip, 2000).camX - radius) < 0.01);
  assert.ok(Math.abs(getEffectiveCameraTransformAtTime(clip, 4000).camZ - 2 * radius) < 0.01);
  for (let time = 0; time <= 4000; time += 10) {
    const transform = getEffectiveCameraTransformAtTime(clip, time);
    const { origin } = cameraFrustum({ transform, model: "two-node", cameraClipId: clip.id }, 9 / 16);
    assert.ok(Math.abs(Math.hypot(...origin) - radius) < 0.01, `lost orbit radius at ${time} ms`);
  }
  const tracks = [makeTrack("cam", [clip]), makeTrack("text", [makeResourceClip("title", "text", "t", { threeD: true })])];
  const parsed = parseBas(compileTimelineToBas(tracks, [makeText("t")], { reference: REF }));
  assert.equal(parsed.defs.length, 1);
  assert.ok(parsed.sets.length > 0);
  assert.equal(convertParsedBas(parsed).objects.length, 1);
});

test("#136: motion paths preserve overshoot, discrete cuts, POI, clipped waypoints and immutable previews", () => {
  for (const cameraModel of ["one-node", "two-node"] as const) {
    const clip = makeCameraClip("camera", "track", { startTime: 500, duration: 2000, cameraModel,
      baseKeyframeTimeMs: -100,
      keyframes: [
        { id: "a", timeMs: 900, properties: { camX: 25, poiY: 60 }, easing: "cubic-bezier(0.34,1.56,0.64,1)" },
        { id: "b", timeMs: 1800, properties: { camZ: 12, poiX: 20 }, easing: "steps(3, end)" },
        { id: "c", timeMs: 2500, properties: { camX: 0, poiX: 30 }, interpolation: "step" }
      ] });
    const original = structuredClone(clip);
    const sample = { clip, aspect: 0.5 };
    const result = buildCameraMotionPath(sample);
    assert.equal(result.traces.length, cameraModel === "two-node" ? 2 : 1);
    assert.equal(result.waypoints.length, result.traces.length * 4);
    const [base, a, b, c] = result.waypoints;
    assert.ok(base!.isBase && base!.isOutOfBounds && c!.isOutOfBounds);
    assert.equal(base!.absoluteTimeMs, 400);
    assert.equal(a!.absoluteTimeMs, 1400);
    assert.equal(b!.point[2], 12 - getFocalLengthFromFov());
    for (const trace of result.traces) {
      assert.equal(trace.polylines.length, 1);
      assert.equal(trace.stepJumps.length, 4);
      assert.equal(trace.stepMarkers.length, 2);
      assert.ok(trace.speedDots.length > 8);
      const axis = trace.kind === "origin" ? 0 : 1;
      const limit = trace.kind === "origin" ? 25 : 5;
      assert.ok(trace.polylines[0]!.some(p => p[axis] > limit));
      trace.speedDots.forEach((p, index) => {
        const expected = evaluateEasing(clip.keyframes![0]!.easing, (index + 1) * 2600 / 32 / 1000);
        assert.ok(Math.abs(p[axis] - expected * limit) < 1e-6);
      });
    }
    const draft = buildCameraMotionPath({ ...sample, waypointOverride: { id: "a", changes: { camX: -20, poiY: 20 } } });
    assert.equal(draft.waypoints[1]!.point[0], -20);
    assert.equal(draft.waypoints[2]!.point[0], -20);
    assert.equal(draft.traces[0]!.stepJumps[0]![0]![0], -20);
    assert.notDeepEqual(draft.traces[0]!.polylines, result.traces[0]!.polylines);
    if (cameraModel === "two-node") assert.equal(draft.waypoints[5]!.point[1], -15);
    const shifted = buildCameraMotionPath({ ...sample, waypointOverride: { id: base!.id, changes: { camY: 20 } } });
    assert.equal(shifted.waypoints[0]!.point[1], 10);
    assert.deepEqual(clip, original);
  }
});

test("#136: near clipping uses camera-space depth of affected 3D layers and never connects a hard cut", () => {
  const clip = makeCameraClip("camera", "cam", { keyframes: [
    { id: "through", timeMs: 1000, properties: { camZ: 120 } },
    { id: "back", timeMs: 2000, properties: { camZ: 0 }, interpolation: "step" }
  ] });
  const layers = sampleSceneLayers([makeTrack("cam", [clip]),
    makeTrack("words", [makeResourceClip("title", "words", "text", { threeD: true })])], [makeText("text")], 0, REF);
  const path = buildCameraMotionPath({ clip, aspect: 9 / 16, layers });
  assert.ok(Math.abs(path.nearClipSegments[0]!.startMs - (getFocalLengthFromFov() - 5) / 0.12) < 0.01);
  assert.ok(Math.abs(path.nearClipSegments[0]!.points[0]![2] + 5) < 0.001);
  assert.equal(path.nearClipSegments.at(-1)!.endMs, 2000);
  assert.ok(path.nearClipSegments.every(s => s.points[1]![2] >= s.points[0]![2]));
  assert.equal(buildCameraMotionPath({ clip: { ...clip, id: "other" }, aspect: 1, layers }).nearClipSegments.length, 0);
  const sideways = { ...clip, camera: { rotateY: 90 } };
  assert.equal(buildCameraMotionPath({ clip: sideways, aspect: 1, layers }).nearClipSegments[0]!.startMs, 0);
});

test("#136: signed orbits, elevation and world-space layer focus are aspect-correct", () => {
  for (const aspect of [9 / 16, 16 / 9]) for (const angle of [-360, -180, -90, 90, 180, 360]) {
    const clip = makeCameraClip("clip", "cam");
    const plan = buildCameraMovePresetKeyframes({ clip, aspect, angle, pitch: 30, stepDegrees: 15,
      move: "orbit", target: [10, -8, 24] })!;
    assert.equal(plan.generatedCount, Math.abs(angle) / 15 + 1);
    const path = buildCameraMotionPath({ clip: { ...clip, ...plan.patch }, aspect });
    const radius = Math.hypot(10, 8, 24 + getFocalLengthFromFov());
    for (const w of path.waypoints) {
      const [x, y, z] = w.point;
      assert.ok(Math.abs(Math.hypot(x - 10, y + 8, z - 24) - radius) < 1e-6);
      assert.ok(Math.abs(y + 8 + radius / 2) < 1e-6);
      assert.ok(Math.abs((w.sample.transform.poiY - 50) * aspect + 8) < 1e-6);
    }
    assert.equal(Math.sign(path.waypoints[1]!.point[0] - path.waypoints[0]!.point[0]), Math.sign(angle));
  }
});

test("#136: dolly follows the view, truck and pedestal can carry the POI, drift returns to its starting pose", () => {
  const clip = makeCameraClip("clip", "cam", { camera: { rotateY: 90, rotateZ: 7 } });
  for (const move of ["dollyIn", "dollyOut"] as const) {
    const plan = buildCameraMovePresetKeyframes({ clip, move, aspect: 1, distance: 11, easing: "ease-in" })!;
    const frame = plan.patch.keyframes[0]!;
    assert.equal(frame.easing, "ease-in");
    assert.ok(Math.abs(frame.properties.camX! - (move === "dollyIn" ? 11 : -11)) < 1e-6);
    assert.ok(Math.abs(frame.properties.camZ!) < 1e-6);
  }
  for (const move of ["truck", "pedestal"] as const) for (const fixedTarget of [false, true]) {
    const plan = buildCameraMovePresetKeyframes({ clip: { ...clip, cameraModel: "two-node" }, move, aspect: 0.5,
      distance: -12, fixedTarget })!;
    const p = plan.patch.keyframes[0]!.properties;
    assert.equal(p[move === "truck" ? "camX" : "camY"], -12);
    assert.equal(p[move === "truck" ? "poiX" : "poiY"], fixedTarget ? 50 : 38);
  }
  const drift = buildCameraMovePresetKeyframes({ clip, aspect: 1, move: "drift", easing: "ease-in-out" })!.patch;
  assert.deepEqual(drift.keyframes.at(-1)!.properties, drift.camera);
  for (const key of ["camX", "camY", "rotateZ"] as const) assert.notEqual(drift.keyframes[0]!.properties[key], drift.camera[key]);
});

test("#136: applying a fixed interval preserves preceding steps and later sparse poses", () => {
  const clip = makeCameraClip("clip", "track", { keyframes: [
    { id: "prior", timeMs: -100, properties: { rotateX: 10 } },
    { id: "jump", timeMs: 1000, properties: { camX: 30 }, easing: "steps(3, end)" },
    { id: "after", timeMs: 3000, properties: { fov: 72 } },
    { id: "roll", timeMs: 4000, properties: { rotateZ: 12 } }
  ] });
  const plan = buildCameraMovePresetKeyframes({ clip, move: "truck", startMs: 800, durationMs: 1000, aspect: 1 })!;
  const next = { ...clip, ...plan.patch };
  for (const time of [0, 300, 333.3, 333.4, 650, 700, 800, 3000, 4000]) {
    assert.deepEqual(getEffectiveCameraTransformAtTime(next, time), getEffectiveCameraTransformAtTime(clip, time), `${time} ms`);
  }
  assert.equal(getEffectiveCameraTransformAtTime(next, 1800).camX, 40);
  // 区间外只补回受新端点影响的轴，不能凭空生成其它通道的帧。
  assert.deepEqual(next.keyframes[0]!.properties, { rotateX: 10 });
  assert.deepEqual(next.keyframes.find(k => k.id === "after")!.properties, { fov: 72, camX: 30 });
  assert.deepEqual(next.keyframes.at(-1)!.properties, { rotateZ: 12 });
});

test("#136: moving the base to the preset start keeps earlier steps, cuts and easing intact", () => {
  for (const incoming of [
    { easing: "steps(3, end)" }, { easing: "steps(3, start)" }, { easing: "steps(3, jump-both)" },
    { easing: "steps(3, jump-none)" }, { interpolation: "step" as const }, { easing: "ease-in-out" }
  ]) {
    const clip = makeCameraClip("clip", "camera", { baseKeyframeTimeMs: 1500, camera: { camX: 50 }, keyframes: [
      { id: "prior", timeMs: 0, properties: { camX: 0 } },
      { id: "middle", timeMs: 1000, properties: { camX: 30 }, ...incoming }
    ] });
    for (const startMs of [666.7, 800, 1000]) {
      const plan = buildCameraMovePresetKeyframes({ clip, move: "truck", startMs, durationMs: 1000, aspect: 1 })!;
      const next = { ...clip, ...plan.patch };
      assert.equal(next.baseKeyframeTimeMs, startMs);
      assert.equal(new Set(next.keyframes.map(k => k.timeMs)).size, next.keyframes.length);
      for (const time of [0, 0.1, 200, 333.3, 333.4, 500, 666.6, startMs - 0.1, startMs]) {
        const actual = getEffectiveCameraTransformAtTime(next, time).camX;
        const expected = getEffectiveCameraTransformAtTime(clip, time).camX;
        assert.ok(Math.abs(actual - expected) < 0.001, `${JSON.stringify(incoming)} at ${time}: ${actual} vs ${expected}`);
      }
      assert.equal(getEffectiveCameraTransformAtTime(next, startMs + 1000).camX,
        getEffectiveCameraTransformAtTime(clip, startMs).camX + 20);
    }
  }
});

test("#136: preset rejects invalid ranges, tiny steps, invalid parameters and inherited locks without writing", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const clip = timeline.addCameraClip({ duration: 2000 })!;
  const options = { move: "orbit", aspect: 1 } as const;
  const original = JSON.stringify(clip);
  for (const invalid of [{ startMs: -1 }, { durationMs: 0 }, { durationMs: 0.5 }, { aspect: 0 }, { angle: NaN },
    { stepDegrees: 0.0001 }, { pitch: 95 }, { durationMs: 2001 }, { startMs: Infinity }]) {
    assert.equal(timeline.applyCameraMove(clip.id, { ...options, ...invalid }), false);
  }
  const parent = timeline.tracks[0]!;
  for (const track of [parent, parent.subTracks![0]!]) {
    track.locked = true;
    assert.equal(timeline.applyCameraMove(clip.id, options), false);
    track.locked = false;
  }
  assert.equal(JSON.stringify(clip), original);
  assert.ok(timeline.applyCameraMove(clip.id, options));
  assert.equal(clip.cameraModel, "two-node");
  assert.ok(clip.keyframes!.length > 1 && clip.keyframes!.every(k => !k.id.startsWith("preview_")));
});

test("#134/#136: inherited camera waypoints use the nested group's clock and keep the source camera unchanged", () => {
  const pan = makeCameraClip("pan", "camera", { startTime: 500,
    keyframes: [{ id: "middle", timeMs: 2000, properties: { camX: 20 } }] });
  const inner: TimelineGroupClip = {
    kind: "group", id: "inner", trackId: "nested", startTime: 1500, duration: 2000,
    tracks: [makeTrack("local", [makeResourceClip("title", "local", "r", { threeD: true, duration: 2000 })])]
  };
  const outer: TimelineGroupClip = {
    kind: "group", id: "outer", trackId: "host", startTime: 10000, duration: 4500,
    tracks: [makeTrack("camera", [pan]), makeTrack("nested", [inner])]
  };
  for (const mode of ["context", "isolated"] as const) {
    const [layer] = sampleSceneLayers([makeTrack("host", [outer])], [makeText("r")], 12500, REF,
      { path: ["outer", "inner"], mode });
    assert.ok(layer?.cameraClip);
    const path = buildCameraMotionPath({ clip: layer.cameraClip, aspect: 9 / 16 });
    assert.deepEqual(path.waypoints.map(w => w.absoluteTimeMs), [-1000, 1000]);
    assert.deepEqual(path.waypoints[1]!.sample, layer.camera);
    assert.equal(pan.startTime, 500);
  }
});

test("#134/#136: ancestor lock blocks camera and depth handles at the playhead", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const group: TimelineGroupClip = {
    kind: "group", id: "g", trackId: "host", startTime: 1000, duration: 4000,
    tracks: [makeTrack("camera", [makeCameraClip("pan", "camera")]),
      makeTrack("local", [makeResourceClip("title", "local", "r", { threeD: true })])]
  };
  timeline.loadTimeline([makeTrack("host", [group])]);
  timeline.enterGroup(group.id);
  timeline.rootTracks[0]!.locked = true;
  const before = JSON.stringify(timeline.rootTracks);
  for (const time of [0, 500]) {
    timeline.setCurrentTime(time);
    timeline.editCameraAtPlayhead("pan", { camX: 30 });
    timeline.editDepthAtPlayhead("title", 20);
    assert.equal(JSON.stringify(timeline.rootTracks), before);
  }
});

test("#136: nested presets respect ancestor locks, preserve trim and round-trip via v7", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const clip = makeCameraClip("clip", "cam", { baseKeyframeTimeMs: -200,
    keyframes: [{ id: "after", timeMs: 5000, properties: { fov: 35 } }] });
  const group: TimelineGroupClip = { id: "g", kind: "group", name: "G", trackId: "root", startTime: 500,
    duration: 4000, tracks: [makeTrack("cam", [clip])] };
  timeline.loadTimeline([makeTrack("root", [group])]);
  timeline.enterGroup(group.id);
  const options = { move: "orbit", aspect: 9 / 16, angle: -90 } as const;
  timeline.rootTracks[0]!.locked = true;
  assert.equal(timeline.effectScopeLocked, true);
  assert.equal(timeline.applyCameraMove(clip.id, options), false);
  timeline.rootTracks[0]!.locked = false;
  assert.ok(timeline.applyCameraMove(clip.id, options));
  const project = normalizeProjectData(serializeProjectData({
    version: PROJECT_VERSION, id: "nested", name: "Camera", createdAt: 1, updatedAt: 1, canvas: REF,
    timeline: { duration: timeline.rootDuration, ...timeline.getTimelineSettings() },
    tracks: timeline.rootTracks, assets: [], bins: [], danmus: [], audioMeta: []
  }));
  assert.equal(project.version, 7);
  const outer = project.tracks[0]!.clips[0]!;
  assert.ok(outer.kind === "group");
  const restored = outer.tracks[0]!.subTracks![0]!.clips[0]!;
  assert.ok(restored.kind === "camera");
  assert.equal(restored.baseKeyframeTimeMs, -200);
  assert.equal(restored.keyframes!.at(-1)!.id, "after");
  assert.ok(getEffectiveCameraTransformAtTime(restored, 4000).camX < -95);
  assert.equal(getEffectiveCameraTransformAtTime(restored, 5000).camX, 0);
});

test("orbit drag inverts orthographic projection and constrained axes never leak", () => {
  for (const yaw of [0, 1.02, Math.PI / 2, Math.PI]) {
    for (const pitch of [0, -0.34, Math.PI / 2]) {
      const view = sceneView(yaw, pitch);
      const p = view.project(view.drag(17, -9));
      assert.ok(Math.hypot(p.x - 17, p.y + 9) < 1e-8);
      const z = view.drag(20, -7, 2);
      assert.ok(z[0] === 0 && z[1] === 0 && Number.isFinite(z[2]));
    }
  }
  assert.deepEqual(sceneView(0, 0).drag(3, 4, 2), [0, 0, 0]);
});

test("frustum corners agree with the BAS projection for rotated and two-node cameras", () => {
  for (const model of ["one-node", "two-node"] as const) {
    const camera = {
      cameraClipId: "cam", model,
      transform: { ...DEFAULT_CAMERA_TRANSFORM, camX: 6, camY: 8, camZ: 14, rotateX: 21, rotateY: -15,
        rotateZ: 37, poiX: 32, poiY: 28, poiZ: -10, fov: 72 }
    };
    for (const ref of [REF, { width: 450, height: 800 }]) {
      const aspect = ref.height / ref.width;
      const { corners, target } = cameraFrustum(camera, aspect);
      const projected = [...corners, target].map(([x, y, z]) => {
        const sample = projectDanmuSampleWithCamera({
          camera, reference: ref, danmu: { x: (x + 50) + "%", y: (y / aspect + 50) + "%", z }
        });
        return [sample.x, sample.y];
      });
      assert.deepEqual(projected, [["0%", "0%"], ["100%", "0%"], ["100%", "100%"], ["0%", "100%"], ["50%", "50%"]]);
      assert.deepEqual(sceneCameraChanges(camera, aspect, "position", [2, 3 * aspect, 4]), { camX: 8, camY: 11, camZ: 18 });
      const changes = sceneCameraChanges(camera, aspect, "target", [4, 3 * aspect, 6]);
      if (model === "two-node") assert.deepEqual(changes, { poiX: 36, poiY: 31, poiZ: -4 });
      else {
        const after = { ...camera, transform: { ...camera.transform, ...changes } };
        const aimed = projectDanmuSampleWithCamera({ camera: after, reference: ref, danmu: {
          x: (target[0] + 54) + "%", y: (target[1] / aspect + 53) + "%", z: target[2] + 6
        } });
        assert.ok(Math.abs(parseFloat(aimed.x) - 50) < 0.001 && Math.abs(parseFloat(aimed.y) - 50) < 0.001);
      }
    }
  }
});

test("layerDirections ignores rotations on non-text danmaku and guards non-finite angles", () => {
  const aspect = REF.height / REF.width;
  for (const type of ["button", "path"] as const) {
    const danmu = (type === "button"
      ? { id: "b", type, text: "Go", rotateX: 35, rotateY: -40, rotateZ: 90 }
      : { id: "p", type, d: "M0 0L10 10", rotateX: 35, rotateY: -40, rotateZ: 90 }) as AnyDanmu;
    const flat = layerDirections(danmu, undefined, aspect);
    assert.deepEqual(flat, { right: [1, 0, 0], down: [0, 1, 0] });

    const cam = {
      cameraClipId: "cam",
      model: "one-node" as const,
      transform: { ...DEFAULT_CAMERA_TRANSFORM, rotateX: 15, rotateY: -20, rotateZ: 30 }
    };
    assert.deepEqual(
      layerDirections(danmu, cam, aspect),
      layerDirections(makeText("ref", { rotateZ: 0 }), cam, aspect)
    );
  }
  const nanText = makeText("nan", { rotateX: Number.NaN, rotateY: Number.POSITIVE_INFINITY, rotateZ: 90 });
  const basis = layerDirections(nanText, undefined, aspect);
  assert.ok(basis.right.every(Number.isFinite) && basis.down.every(Number.isFinite));
  assert.ok(Math.abs(basis.right[0]) < 1e-12 && Math.abs(basis.right[1] - 1) < 1e-12);
});

test("sceneCameraChanges omits unchanged rounded deltas, avoids -0, and preserves inverted pitch", () => {
  const aspect = REF.height / REF.width;
  const baseCam = { cameraClipId: "cam", model: "one-node" as const, transform: { ...DEFAULT_CAMERA_TRANSFORM } };
  assert.deepEqual(sceneCameraChanges(baseCam, aspect, "position", [2e-5, -2e-5 * aspect, 0]), {});
  const movedToZero = sceneCameraChanges(
    { ...baseCam, transform: { ...DEFAULT_CAMERA_TRANSFORM, camY: 1 } },
    aspect,
    "position",
    [0, -(1 + 2e-5) * aspect, 0]
  );
  assert.equal(Object.is(movedToZero.camY, 0), true);

  const inverted = {
    cameraClipId: "cam",
    model: "one-node" as const,
    transform: { ...DEFAULT_CAMERA_TRANSFORM, rotateX: 150, rotateY: 20 }
  };
  const { target } = cameraFrustum(inverted, aspect);
  const changes = sceneCameraChanges(inverted, aspect, "target", [3, -2 * aspect, 4]);
  const after = { ...inverted, transform: { ...inverted.transform, ...changes } };
  assert.ok(Math.cos((after.transform.rotateX * Math.PI) / 180) < 0);
  const aimed = projectDanmuSampleWithCamera({
    camera: after,
    reference: REF,
    danmu: { x: `${target[0] + 53}%`, y: `${target[1] / aspect + 48}%`, z: target[2] + 4 }
  });
  assert.ok(Math.abs(parseFloat(aimed.x) - 50) < 0.001 && Math.abs(parseFloat(aimed.y) - 50) < 0.001);
});

test("scene depth follows 3D keyframes and parent chains independently of static BAS stacking order", () => {
  const text = makeText("res");
  const camera = makeCameraClip("cam", "camera", { camera: { camX: 12 } });
  const tracks = [makeTrack("camera", [camera]), makeTrack("main", [
    makeResourceClip("parent", "main", text.id, { threeD: true, z: -10, overrides: { zIndex: 20 },
      keyframes: [{ id: "k", timeMs: 1000, properties: { z: 30 } }] }),
    makeResourceClip("flat", "main", text.id, { z: -25 }),
    makeResourceClip("child", "main", text.id, { parentClipId: "parent", z: -99 }),
    makeResourceClip("future", "main", text.id, { startTime: 501 })
  ]), makeTrack("hidden", [makeResourceClip("hidden", "hidden", text.id)], false)];
  const layers = sampleSceneLayers(tracks, [text], 500, REF);
  assert.deepEqual(layers.map(l => [l.clip.id, l.point[2], l.camera?.cameraClipId]), [
    ["flat", 0, undefined], ["child", 10, "cam"], ["parent", 10, "cam"]
  ]);
  const child = layers[1]!;
  const projected = frameLayer(child, child.camera, REF);
  assert.equal(projected.danmu.x, "50%");
  assert.notEqual(projected.parentChain[0]!.x, "50%");
  assert.equal(projected.parentChain[0]!.x, frameLayer(layers[2]!, child.camera, REF).danmu.x);
});

test("camera zero-pose identity: 3D clip at z=0 with default camera produces exact 2D result", () => {
  const danmu = makeText("t1", { x: "35%", y: "62%", scale: 1.4, rotateX: 15, rotateY: -20, rotateZ: 30 });
  const clip = makeResourceClip("c1", "tr_danmu", "t1", { threeD: true, z: 0 });
  const cam = makeCameraClip("cam1", "tr_cam");
  const tracks = [makeTrack("tr_cam", [cam]), makeTrack("tr_danmu", [clip])];

  const basWithCamera = compileTimelineToBas(tracks, [danmu], { reference: REF });
  const basWithoutCamera = compileTimelineToBas(tracks, [danmu], { reference: REF, disableCamera: true });

  assert.equal(basWithCamera, basWithoutCamera);
  assert.doesNotMatch(basWithCamera, /def \w+ obj_cam1/);
  const parsed = parseBas(basWithCamera);
  assert.equal(parsed.defs.length, 1);
});

test("camera parallax & perspective: camX pan and camZ dolly scale near/far layers proportionally", () => {
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const cam = {
    cameraClipId: "cam",
    model: "one-node" as const,
    transform: { ...DEFAULT_CAMERA_TRANSFORM, camX: 20, camZ: 0 }
  };

  const near = projectDanmuSampleWithCamera({
    danmu: { x: "50%", y: "50%", z: -f0 * 0.5 },
    camera: cam,
    reference: REF
  });
  const mid = projectDanmuSampleWithCamera({
    danmu: { x: "50%", y: "50%", z: 0 },
    camera: cam,
    reference: REF
  });
  const far = projectDanmuSampleWithCamera({
    danmu: { x: "50%", y: "50%", z: f0 },
    camera: cam,
    reference: REF
  });

  // 相机右移 +20，前景偏移最大(-40%)、中景(-20%)、远景最小(-10%)，且近大远小。
  assert.ok(Math.abs(Number.parseFloat(near.x) - 10) < 1e-3);
  assert.ok(Math.abs(Number.parseFloat(mid.x) - 30) < 1e-3);
  assert.ok(Math.abs(Number.parseFloat(far.x) - 40) < 1e-3);
  assert.ok(Math.abs(near.scale - 2) < 1e-3);
  assert.ok(Math.abs(mid.scale - 1) < 1e-3);
  assert.ok(Math.abs(far.scale - 0.5) < 1e-3);
});

test("360-degree starfield panorama: cardinal texts, behind-camera near clipping, billboard, and valid BAS compilation", () => {
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const radius = 100;

  // 相机位于世界原点 (camZ = f0)，四周半径 100 摆放四面文案 + 始终朝向相机的星星粒子
  const front = makeText("front", { content: "FRONT", x: "50%", y: "50%", rotateY: 0 });
  const right = makeText("right", { content: "RIGHT", x: `${50 + radius}%`, y: "50%", rotateY: -90 });
  const back = makeText("back", { content: "BACK", x: "50%", y: "50%", rotateY: 180 });
  const left = makeText("left", { content: "LEFT", x: `${50 - radius}%`, y: "50%", rotateY: 90 });
  const star = makeText("star", { content: "✦", x: `${50 + radius * 0.7}%`, y: "35%" });

  const cFront = makeResourceClip("c_front", "t_front", "front", { threeD: true, z: radius, duration: 8000 });
  const cRight = makeResourceClip("c_right", "t_right", "right", { threeD: true, z: 0, duration: 8000 });
  const cBack = makeResourceClip("c_back", "t_back", "back", { threeD: true, z: -radius, duration: 8000 });
  const cLeft = makeResourceClip("c_left", "t_left", "left", { threeD: true, z: 0, duration: 8000 });
  const cStar = makeResourceClip("c_star", "t_star", "star", {
    threeD: true,
    billboard: true,
    z: 40,
    duration: 8000
  });

  const cam = makeCameraClip("cam_orbit", "t_cam", {
    duration: 8000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: f0, rotateY: 0 },
    keyframes: [
      { id: "ck1", timeMs: 8000, properties: { rotateY: 360 }, interpolation: "linear" }
    ]
  });

  const tracks = [
    makeTrack("t_cam", [cam]),
    makeTrack("t_front", [cFront]),
    makeTrack("t_right", [cRight]),
    makeTrack("t_back", [cBack]),
    makeTrack("t_left", [cLeft]),
    makeTrack("t_star", [cStar])
  ];
  const danmus = [front, right, back, left, star];
  const scene = buildCameraSceneContext(tracks);

  // t=0ms (0°): 正前文案居中、正后文案在镜头背后被近裁剪消隐
  const front0 = getEffectiveDanmuAtTime(front, cFront, 0, null, REF, scene);
  const back0 = getEffectiveDanmuAtTime(back, cBack, 0, null, REF, scene);
  assert.ok(Math.abs(Number.parseFloat(String(front0.x)) - 50) < 0.05);
  assert.ok(Math.abs((front0.rotateY ?? 0)) < 0.05);
  assert.equal(front0.opacity, 1);
  assert.equal(back0.opacity, 0);

  // t=2000ms (90°): 右侧文案居中并正面朝向观众，星点保持 billboard rotateX=0, rotateY=0
  const right90 = getEffectiveDanmuAtTime(right, cRight, 2000, null, REF, scene);
  const star90 = getEffectiveDanmuAtTime(star, cStar, 2000, null, REF, scene);
  assert.ok(Math.abs(Number.parseFloat(String(right90.x)) - 50) < 0.1);
  assert.ok(Math.abs((right90.rotateY ?? 0)) < 0.1);
  assert.equal(right90.opacity, 1);
  assert.equal(star90.rotateX, 0);
  assert.equal(star90.rotateY, 0);

  // t=4000ms (180°): 正后文案转到视野正中且正放（rotateY 绝对值模 360 为 0）
  const back180 = getEffectiveDanmuAtTime(back, cBack, 4000, null, REF, scene);
  assert.ok(Math.abs(Number.parseFloat(String(back180.x)) - 50) < 0.1);
  assert.ok(Math.abs(((back180.rotateY ?? 0) % 360 + 360) % 360) < 0.1);
  assert.equal(back180.opacity, 1);

  // t=6000ms (270°): 左侧文案转到视野正中
  const left270 = getEffectiveDanmuAtTime(left, cLeft, 6000, null, REF, scene);
  assert.ok(Math.abs(Number.parseFloat(String(left270.x)) - 50) < 0.1);
  assert.equal(left270.opacity, 1);

  // 完整编译并通过真实 public/bas.js 解析器校验
  const basCode = compileTimelineToBas(tracks, danmus, { reference: REF });
  const parsed = parseBas(basCode);
  assert.equal(parsed.defs.length, 5);
  const imported = convertParsedBas(parsed);
  assert.equal(imported.objects.length, 5);
});

test("two-node camera always aims at Point of Interest during orbit", () => {
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const cam = {
    cameraClipId: "cam2",
    model: "two-node" as const,
    transform: { ...DEFAULT_CAMERA_TRANSFORM, camX: f0, camZ: f0, poiX: 50, poiY: 50, poiZ: 0 }
  };

  // 相机位于目标点右侧距离 f0 处且锁向 (50%, 50%, 0)，正对相机右侧来向的文字（rotateY = +90）应投影在画布中心 (50%, 50%) 且 scale ≈ 1、rotateY ≈ 0
  const projected = projectDanmuSampleWithCamera({
    danmu: { x: "50%", y: "50%", z: 0, rotateY: 90 },
    camera: cam,
    reference: REF
  });
  assert.ok(Math.abs(Number.parseFloat(projected.x) - 50) < 1e-3);
  assert.ok(Math.abs(Number.parseFloat(projected.y) - 50) < 1e-3);
  assert.ok(Math.abs(projected.scale - 1) < 1e-3);
  assert.ok(Math.abs(projected.rotateY) < 1e-3);
});

test("camera scopes, track stacking priority, group passthrough, and unprojection", () => {
  const above = makeResourceClip("c_above", "t1", "d1", { threeD: true, z: 0 });
  const target = makeResourceClip("c_target", "t3", "d2", { threeD: true, z: 0 });
  const groupChild = makeResourceClip("c_child", "gt1", "d3", { threeD: true, z: 0 });

  const camTop = makeCameraClip("cam_top", "t_cam_top", {
    scope: "targets",
    targetClipIds: ["c_target"],
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 30 }
  });
  const camTrack = makeCameraClip("cam_track", "t4_cam", {
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 15 }
  });
  const camGlobal = makeCameraClip("cam_global", "t_cam_global", {
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 5 }
  });
  const groupClip: TimelineGroupClip = {
    kind: "group",
    id: "g1",
    trackId: "t4",
    name: "G1",
    startTime: 0,
    duration: 4000,
    cameraPassthrough: false,
    tracks: [makeTrack("gt1", [groupChild])]
  };

  const groupTrack = makeTrack("t4", [groupClip]);
  groupTrack.subTracks = [{ ...makeTrack("t4_cam", []), kind: "camera", clips: [camTrack] }];
  const tracks = [
    makeTrack("t_cam_top", [camTop]),
    makeTrack("t1", [above]),
    makeTrack("t3", [target]),
    groupTrack,
    makeTrack("t_cam_global", [camGlobal])
  ];
  const scene = buildCameraSceneContext(tracks);

  // 指定片段 > 父轨道 > 全局；父轨道摄像机不影响其他轨道
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_above", 1000).cameraClipId, "cam_global");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_target", 1000).cameraClipId, "cam_top");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_child", 1000).cameraClipId, null);

  // 开启透传后，组内片段受分组所在 t4 轨道的父轨道摄像机驱动
  groupClip.cameraPassthrough = true;
  const passthroughScene = buildCameraSceneContext(tracks);
  assert.equal(resolveActiveCameraForClipAtTime(passthroughScene, "c_child", 1000).cameraClipId, "cam_track");

  // 隐藏摄像机子轨道或其父轨道后，摄像机不再生效
  groupTrack.subTracks[0]!.visible = false;
  assert.equal(resolveActiveCameraForClipAtTime(buildCameraSceneContext(tracks), "c_child", 1000).cameraClipId, "cam_global");
  groupTrack.subTracks[0]!.visible = true;

  // 逆投影校验：将屏幕坐标改动反推回世界平面 Z=0
  const unprojected = unprojectScreenDanmuChanges({
    changes: { x: "30%", y: "50%" },
    currentScreenDanmu: makeText("d2", { x: "20%", y: "50%" }),
    zWorld: 0,
    clipId: "c_target",
    timelineTimeMs: 1000,
    scene: passthroughScene,
    reference: REF
  });
  assert.ok(Math.abs(Number.parseFloat(String(unprojected.x)) - 60) < 0.05);
});

test("timeline store camera workflows, group ungroup scope preservation, and v7 schema persistence", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timeline = useTimelineStore();

  const d1 = makeText("res_1", { content: "Star Title" });
  assets.upsertAsset({ id: d1.id, type: "text", binId: null, danmu: d1 });
  timeline.loadTimeline([makeTrack("tr1", [])]);

  const clip = timeline.addClip(danmuStore.danmus[0]!, "tr1", 500)!;
  assert.equal(timeline.canAddCameraForClip(clip.id), true);

  // 为单个元素添加专属摄像机
  const dedicatedCam = timeline.addCameraForClip(clip.id)!;
  assert.equal(dedicatedCam.kind, "camera");
  assert.equal(dedicatedCam.scope, "targets");
  assert.deepEqual(dedicatedCam.targetClipIds, [clip.id]);
  // 摄像机挂在片段所在轨道的子轨道里，不再新增平级轨道
  assert.equal(timeline.tracks.length, 1);
  assert.equal(findClipLocation(timeline.tracks, dedicatedCam.id)?.parentTrack?.id, "tr1");
  assert.equal(timeline.tracks[0]!.subTracks?.[0]?.kind, "camera");
  assert.equal((findClipLocation(timeline.tracks, clip.id)?.clip as TimelineResourceClip).threeD, true);

  // 在摄像机片段上打关键帧并分割
  timeline.addClipKeyframe(dedicatedCam.id, {
    timeMs: 2500,
    properties: { rotateY: 90 }
  });
  const rightHalf = timeline.splitClip(dedicatedCam.id, 1750) as TimelineCameraClip;
  assert.equal(rightHalf.kind, "camera");
  assert.ok(Math.abs((rightHalf.camera.rotateY ?? 0) - 45) < 0.1);

  // 编组后在组内加入全局相机，再解除编组时相机作用域自动收敛为原组内片段
  timeline.setSelectedClips([clip.id]);
  const grp = timeline.createGroup()!;
  timeline.enterGroup(grp.id);
  const groupCam = timeline.addCameraClip({ scope: "composition", duration: 3000 })!;
  timeline.leaveGroup();
  assert.equal(timeline.ungroupClip(grp.id), true);
  const ungroupedCam = timeline.trackLanes.flatMap(t => t.clips).find(c => c.id === groupCam.id) as TimelineCameraClip;
  assert.equal(ungroupedCam.scope, "targets");
  assert.deepEqual(ungroupedCam.targetClipIds, [clip.id]);

  // 工程持久化与校验往返（v7）
  const serialized = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_cam",
    name: "Camera Demo",
    createdAt: 1,
    updatedAt: 1,
    canvas: REF,
    timeline: { duration: timeline.rootDuration, ...timeline.getTimelineSettings() },
    tracks: timeline.rootTracks,
    assets: assets.assets,
    bins: assets.bins
  });
  assert.equal(serialized.version, 7);
  const reloaded = normalizeProjectData(serialized);
  assert.equal(reloaded.version, PROJECT_VERSION);

  // compileClipToBas 应能为受控 3D 单片段输出烘焙后 BAS
  const singleBas = compileClipToBas(
    findClipLocation(timeline.tracks, clip.id)!.clip,
    d1,
    REF,
    buildCameraSceneContext(timeline.rootTracks)
  );
  assert.doesNotThrow(() => parseBas(singleBas));
});

test("button/path 3D layers are wrapped in a hidden text camera rig carrying the projected transform", () => {
  const button: AnyDanmu = { id: "btn", type: "button", text: "GO", x: "50%", y: "50%", anchorX: 0.5, anchorY: 0.5, zIndex: 3 };
  const path: AnyDanmu = {
    id: "pth",
    type: "path",
    d: "M0 0 L100 0 L100 50 Z",
    viewBox: "0 0 100 50",
    x: "70%",
    y: "40%",
    anchorX: 0.5,
    anchorY: 0.5,
    scale: 2
  };
  const cBtn = makeResourceClip("c_btn", "t_btn", "btn", { threeD: true, z: 0, startTime: 1000, duration: 4000 });
  const cPath = makeResourceClip("c_pth", "t_pth", "pth", { threeD: true, z: 30, startTime: 1000, duration: 4000 });
  const cam = makeCameraClip("cam", "t_cam", {
    duration: 6000,
    keyframes: [{ id: "k", timeMs: 6000, properties: { rotateY: 40, rotateX: 15 }, interpolation: "linear" }]
  });
  const tracks = [makeTrack("t_cam", [cam]), makeTrack("t_btn", [cBtn]), makeTrack("t_pth", [cPath])];
  const bas = compileTimelineToBas(tracks, [button, path], { reference: REF });

  for (const [name, type] of [["obj_c_btn", "button"], ["obj_c_pth", "path"]] as const) {
    const rigName = `${name}_cam`;
    const rigDef = bas.match(new RegExp(`def text ${rigName} \\{[^}]*\\}`))?.[0] ?? "";
    const childDef = bas.match(new RegExp(`def ${type} ${name} \\{[^}]*\\}`))?.[0] ?? "";
    assert.ok(rigDef, `${type} rig def`);
    assert.match(childDef, new RegExp(`parent = "${rigName}"`));
    // 支架从 0 秒存在到片段结束，覆盖子元素生命周期
    assert.match(rigDef, /duration = 5s/);
    assert.doesNotMatch(rigDef, /alpha = 0/);
    assert.doesNotMatch(childDef, /\n\s+(x|y|scale|zIndex|rotate[XYZ]) = /);
    const rigSets = bas.split("\n").filter(line => line.includes(` ${rigName} `) && line.includes("set"));
    assert.ok(rigSets.some(line => /rotateY = /.test(line) && /scale = /.test(line)), `${type} rig animates rotation and scale`);
    const total = rigSets.reduce((sum, line) => sum + Number.parseFloat(line.match(/ ([\d.]+)s(?:, |$)/)?.[1] ?? "0"), 0);
    assert.ok(Math.abs(total - 5) < 0.01, `${type} rig chain spans the full lifetime (${total})`);
    assert.ok(
      bas.split("\n").every(line => !line.includes(` ${name} {`) || !/ (x|y|scale|rotate[XYZ]) = /.test(line)),
      `${type} child keeps no transform sets`
    );
  }
  assert.match(bas.match(/def text obj_c_btn_cam \{[^}]*\}/)?.[0] ?? "", /zIndex = 3/);
  assert.match(bas.match(/def text obj_c_pth_cam \{[^}]*\}/)?.[0] ?? "", /scale = 1\.5/);

  const parsed = parseBas(bas);
  assert.equal(parsed.defs.length, 4);

  // 预览路径同样作用于 button，位置与缩放随镜头变化
  const scene = buildCameraSceneContext(tracks);
  const preview = getEffectiveDanmuAtTime(path, cPath, 2000, null, REF, scene);
  assert.notEqual(preview.x, "70%");
  assert.ok(Math.abs((preview.scale ?? 1) - 2) > 0.01);
});

/** 按 BAS 单条 set 链的实际时长和共享缓动求值，保留亚毫秒时刻。 */
const basValueAt = (bas: string, name: string, key: "x" | "y" | "alpha" | "scale" | "rotateZ", timeSec: number) => {
  const def = bas.match(new RegExp(`def \\w+ ${name} \\{([^}]*)\\}`))?.[1] ?? "";
  const fallback = key === "scale" || key === "alpha" ? "1" : "0";
  let value = Number.parseFloat(def.match(new RegExp(`\\n\\s+${key} = (-?[\\d.]+)`))?.[1] ?? fallback);
  let time = 0;
  for (const line of bas.split("\n")) {
    const match = line.match(new RegExp(`^(?:then )?set ${name} \\{(.*)\\} ([\\d.]+)s(?:, "([^"]+)")?$`));
    if (!match) continue;
    const duration = Number.parseFloat(match[2]!);
    const target = match[1]!.match(new RegExp(`(?:^|\\s)${key} = (-?[\\d.]+)`));
    const next = target ? Number.parseFloat(target[1]!) : value;
    if (timeSec < time + duration) return value + (next - value) * evaluateEasing(match[3], (timeSec - time) / duration);
    value = next;
    time += duration;
  }
  return value;
};

// 从实际 BAS 的首尾缩放反推机位。原线性烘焙在 1 秒内输出 18 段，之后保持 4 秒。
const dollyShot = (roll: number, reverse = false, extra: Partial<TimelineResourceClip> = {}) => {
  const camZ = (scale: number) => getFocalLengthFromFov() * (1 - 1 / scale);
  const camera = makeCameraClip("cam", "tc", {
    duration: 5000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: camZ(reverse ? 0.997791 : 5.925959), rotateZ: roll },
    keyframes: [
      { id: "end", timeMs: 1000, properties: { camZ: camZ(reverse ? 5.925959 : 0.997791), rotateZ: 0 }, interpolation: "linear" }
    ]
  });
  const clip = makeResourceClip("clip_efhlg8v", "tt", "t", { duration: 5000, threeD: true, ...extra });
  const text = makeText("t", { content: "请输入内容", fontSize: undefined });
  const tracks = [makeTrack("tc", [camera]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [text], { reference: REF });
  const imported = convertParsedBas(parseBas(bas));
  assert.deepEqual(imported.warnings, []);
  assert.equal(imported.objects[0]!.durationMs, 5000);
  const scene = buildCameraSceneContext(tracks);
  return {
    bas,
    segments: bas.match(/^(?:then )?set /gm)?.length ?? 0,
    keyframes: imported.objects[0]!.keyframes,
    previewAt: (ms: number) => getEffectiveDanmuAtTime(text, clip, ms, null, REF, scene)
  };
};

test("dolly and roll shorten the exported BAS while respecting both transform tolerances", () => {
  const { bas, segments, keyframes, previewAt } = dollyShot(90);
  assert.ok(segments <= 10, `expected at most 10 segments, got ${segments}`);
  assert.ok(bas.length < 1402, `BAS length including easing: ${bas.length}`);
  assert.ok(keyframes.some(k => k.easing?.startsWith("cubic-bezier(")));
  assert.equal(keyframes.at(-1)!.timeMs, 1000);
  for (const ms of [...Array.from({ length: 201 }, (_, i) => i * 5), 3000, 4999]) {
    const expected = previewAt(ms);
    const scale = basValueAt(bas, "obj_clip_efhlg8v", "scale", ms / 1000);
    const roll = basValueAt(bas, "obj_clip_efhlg8v", "rotateZ", ms / 1000);
    assert.ok(Math.abs(scale - expected.scale!) <= 0.008, `scale at ${ms}ms`);
    assert.ok(Math.abs(roll - expected.rotateZ!) <= 0.5, `rotation at ${ms}ms`);
  }
});

test("pure perspective push and pull compress off-centre motion and preserve position", () => {
  for (const reverse of [false, true]) {
    const { bas, segments, previewAt } = dollyShot(0, reverse, { overrides: { x: "58%", y: "44%" } });
    assert.ok(segments <= 2, `got ${segments} segments`);
    for (let ms = 0; ms <= 1000; ms += 5) {
      const expected = previewAt(ms);
      for (const key of ["x", "y", "scale"] as const) {
        const value = basValueAt(bas, "obj_clip_efhlg8v", key, ms / 1000);
        const error = Math.abs(value - Number.parseFloat(String(expected[key])));
        assert.ok(error <= (key === "scale" ? 0.008 : 0.15), `${key} at ${ms}ms: ${error}`);
      }
    }
  }
});

test("dolly does not retime simultaneous colour or opacity changes", () => {
  for (const properties of [{ opacity: 0.2 }, { color: 0 }]) {
    const { bas } = dollyShot(0, false, {
      keyframes: [{ id: "fade", timeMs: 1000, properties, interpolation: "linear" }]
    });
    assert.doesNotMatch(bas, /cubic-bezier/);
    if (properties.opacity !== undefined) assert.ok(Math.abs(basValueAt(bas, "obj_clip_efhlg8v", "alpha", 0.5) - 0.6) < 0.001);
    else assert.match(bas, /color = 0x808080/);
  }
});

test("a simultaneous fade effect still round-trips without parallel easing conflicts", () => {
  const fade = buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { id: "fade", span: [0, 1000] }, 5000);
  const { bas, keyframes } = dollyShot(0, false, { effects: [fade] });
  assert.doesNotMatch(bas, /cubic-bezier/);
  assert.equal(keyframes.find(k => k.timeMs === 250)?.properties.opacity, 1);
});

test("an overlapping dynamic color effect keeps linear baking while zero-length span still allows easing", () => {
  const colorEffect = (span: [number, number]) => ({
    id: "tint",
    pluginId: "tint",
    pluginVersion: "1.0.0",
    apiVersion: 2,
    params: {},
    patch: { color: 0xff0000 },
    range: [0, 1] as [number, number],
    span
  });
  assert.doesNotMatch(dollyShot(0, false, { effects: [colorEffect([200, 800])] }).bas, /cubic-bezier/);
  assert.match(dollyShot(0, false, { effects: [colorEffect([200, 200])] }).bas, /cubic-bezier/);
  assert.match(dollyShot(0, false, { effects: [colorEffect([1000, 1500])] }).bas, /cubic-bezier/);
});

test("camera baking keeps holds, step cuts, camera end cuts and source fades on their original times", () => {
  const danmu = makeText("t", { x: "50%", y: "50%" });
  const compile = (camera: TimelineCameraClip, clipExtra: Partial<TimelineResourceClip> = {}) =>
    compileTimelineToBas(
      [makeTrack("tc", [camera]), makeTrack("tt", [makeResourceClip("c", "tt", "t", { threeD: true, ...clipExtra })])],
      [danmu],
      { reference: REF }
    );

  // 静止 1 秒后再平移：前 1 秒不能被并入后续移动
  const hold = compile(
    makeCameraClip("cam", "tc", {
      keyframes: [
        { id: "k1", timeMs: 1000, properties: { camX: 0 }, interpolation: "linear" },
        { id: "k2", timeMs: 3000, properties: { camX: 30 }, interpolation: "linear" }
      ]
    })
  );
  assert.ok(Math.abs(basValueAt(hold, "obj_c", "x", 0.9) - 50) < 0.01);
  assert.ok(Math.abs(basValueAt(hold, "obj_c", "x", 2) - 35) < 0.1);

  // 2 秒处的 step 切换：切点前保持原位，切点后立即到位
  const step = compile(
    makeCameraClip("cam", "tc", {
      keyframes: [{ id: "k1", timeMs: 2000, properties: { camX: 20 }, interpolation: "step" }]
    })
  );
  assert.ok(Math.abs(basValueAt(step, "obj_c", "x", 1.95) - 50) < 0.01);
  assert.ok(Math.abs(basValueAt(step, "obj_c", "x", 2.01) - 30) < 0.01);

  // 摄像机只覆盖前 1.5 秒：结束后立即回到默认视角
  const ended = compile(makeCameraClip("cam", "tc", { duration: 1500, camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 20 } }));
  assert.ok(Math.abs(basValueAt(ended, "obj_c", "x", 1.4) - 30) < 0.01);
  assert.ok(Math.abs(basValueAt(ended, "obj_c", "x", 1.6) - 50) < 0.01);

  // 宿主 0→3 秒从 1 淡到 0.1，摄像机在 1 秒和 3 秒有关键帧：淡出仍从 0 秒开始
  const fade = compile(
    makeCameraClip("cam", "tc", {
      keyframes: [
        { id: "k1", timeMs: 1000, properties: { camX: 10 }, interpolation: "linear" },
        { id: "k2", timeMs: 3000, properties: { camX: 30 }, interpolation: "linear" }
      ]
    }),
    { keyframes: [{ id: "f", timeMs: 3000, properties: { opacity: 0.1 }, interpolation: "linear" }] }
  );
  assert.ok(Math.abs(basValueAt(fade, "obj_c", "alpha", 1) - 0.7) < 0.02);
  assert.ok(Math.abs(basValueAt(fade, "obj_c", "alpha", 2) - 0.4) < 0.02);
});

test("near-clip visibility multiplies the host opacity in both preview and export", () => {
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const danmu = makeText("t", { opacity: 0.4 });
  const cam = makeCameraClip("cam", "tc");
  let partial: { z: number; opacity: number } | null = null;
  for (let z = 0; z > -2 * f0 && !partial; z -= 0.5) {
    const clip = makeResourceClip("c", "tt", "t", { threeD: true, z });
    const tracks = [makeTrack("tc", [cam]), makeTrack("tt", [clip])];
    const opacity = getEffectiveDanmuAtTime(danmu, clip, 0, null, REF, buildCameraSceneContext(tracks)).opacity ?? 1;
    if (opacity > 0.02 && opacity < 0.38) partial = { z, opacity };
  }
  assert.ok(partial, "found a partially clipped depth");
  const clip = makeResourceClip("c", "tt", "t", { threeD: true, z: partial.z });
  const bas = compileTimelineToBas([makeTrack("tc", [cam]), makeTrack("tt", [clip])], [danmu], { reference: REF });
  assert.ok(Math.abs(basValueAt(bas, "obj_c", "alpha", 0.5) - partial.opacity) < 0.01);
});

test("splitting keeps depth and dedicated camera targets on the right half", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timeline = useTimelineStore();
  const d1 = makeText("res_split");
  assets.upsertAsset({ id: d1.id, type: "text", binId: null, danmu: d1 });
  timeline.loadTimeline([makeTrack("tr1", [])]);
  const clip = timeline.addClip(danmuStore.danmus[0]!, "tr1", 0)!;
  const cam = timeline.addCameraForClip(clip.id)!;
  const located = findClipLocation(timeline.tracks, clip.id)!.clip as TimelineResourceClip;
  located.z = 0;
  located.keyframes = [{ id: "z", timeMs: 2000, properties: { z: 100 }, interpolation: "linear" }];

  const right = timeline.splitClip(clip.id, 1000) as TimelineResourceClip;
  const left = findClipLocation(timeline.tracks, clip.id)!.clip as TimelineResourceClip;
  assert.equal(right.z, 50);
  assert.equal(left.keyframes.find(keyframe => keyframe.timeMs === 1000)?.properties.z, 50);
  const camera = findClipLocation(timeline.tracks, cam.id)!.clip as TimelineCameraClip;
  assert.deepEqual(camera.targetClipIds, [clip.id, right.id]);
});

test("ungrouping narrows a group-wide camera to its clips and keeps parent-track cameras on their track", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const above = makeResourceClip("above", "g_t0", "r");
  const below = makeResourceClip("below", "g_t2", "r");
  const nested = makeResourceClip("nested", "n_t0", "r");
  const nestedGroup: TimelineGroupClip = {
    kind: "group",
    id: "nested_group",
    trackId: "g_t3",
    name: "nested",
    startTime: 0,
    duration: 4000,
    tracks: [makeTrack("n_t0", [nested])]
  };
  const cam = makeCameraClip("cam", "g_t1");
  const trackCam = makeCameraClip("track_cam", "g_t0_cam", { scope: "track" });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "group",
    trackId: "root",
    name: "group",
    startTime: 0,
    duration: 4000,
    tracks: [
      { ...makeTrack("g_t0", [above]), subTracks: [{ ...makeTrack("g_t0_cam", []), kind: "camera", clips: [trackCam] }] },
      makeTrack("g_t1", [cam]),
      makeTrack("g_t2", [below]),
      makeTrack("g_t3", [nestedGroup])
    ]
  };
  timeline.loadTimeline([makeTrack("root", [group])]);
  timeline.setSelectedClips([group.id]);
  assert.equal(timeline.ungroupClip(group.id), true);
  const ungrouped = findClipLocation(timeline.tracks, cam.id)!.clip as TimelineCameraClip;
  assert.equal(ungrouped.scope, "targets");
  assert.deepEqual(ungrouped.targetClipIds, ["above", "below", "nested"]);
  const ungroupedTrackCam = findClipLocation(timeline.tracks, trackCam.id)!;
  assert.equal((ungroupedTrackCam.clip as TimelineCameraClip).scope, "track");
  assert.equal(ungroupedTrackCam.parentTrack?.id, "g_t0");
});

test("parented clips follow their 3D parent's camera instead of baking their own", () => {
  const parent = makeText("parent", { content: "PARENT", x: "60%" });
  const child = makeText("child", { content: "CHILD", x: "10%", y: "10%" });
  const cParent = makeResourceClip("c_parent", "t_parent", "parent", { threeD: true, z: 20 });
  const cChild = makeResourceClip("c_child", "t_child", "child", { threeD: true, z: 80, parentClipId: "c_parent" });
  const cam = makeCameraClip("cam", "t_cam", {
    keyframes: [{ id: "k", timeMs: 4000, properties: { rotateY: 30 }, interpolation: "linear" }]
  });
  const bas = compileTimelineToBas(
    [makeTrack("t_cam", [cam]), makeTrack("t_parent", [cParent]), makeTrack("t_child", [cChild])],
    [parent, child],
    { reference: REF }
  );
  assert.match(bas, /set obj_c_parent \{[^}]*rotateY = /);
  assert.doesNotMatch(bas, /set obj_c_child /);
  assert.match(bas.match(/def text obj_c_child \{[^}]*\}/)?.[0] ?? "", /x = 10%[\s\S]*parent = "obj_c_parent"/);
  assert.equal(parseBas(bas).defs.length, 2);
});

test("v6 projects open as v7 with clips, keyframes and effects preserved", () => {
  const danmu = makeText("res_v6", { content: "Legacy" });
  const v6 = {
    version: 6,
    id: "proj_v6",
    name: "Legacy",
    createdAt: 1,
    updatedAt: 2,
    canvas: REF,
    timeline: { duration: 4000 },
    assets: [{ id: danmu.id, type: "text", binId: null, danmu }],
    bins: [],
    tracks: [
      makeTrack("tr", [
        makeResourceClip("c_v6", "tr", danmu.id, {
          keyframes: [{ id: "k", timeMs: 2000, properties: { x: "70%", opacity: 0.5 }, interpolation: "linear" }]
        })
      ])
    ]
  };
  const before = structuredClone(v6);
  const normalized = normalizeProjectData(structuredClone(v6));
  assert.equal(normalized.version, PROJECT_VERSION);
  const clip = normalized.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.deepEqual(clip.keyframes, before.tracks[0]!.clips[0]!.keyframes);
  assert.equal(clip.threeD, undefined);
  assert.deepEqual(normalized.assets, before.assets);
  const roundTrip = normalizeProjectData(serializeProjectData(normalized));
  assert.equal(roundTrip.version, PROJECT_VERSION);
  assert.deepEqual(roundTrip.tracks, normalized.tracks);
});

test("splitting before a later base keyframe keeps its depth and moves the split depth to a right-side keyframe", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timeline = useTimelineStore();
  const d1 = makeText("res_base");
  assets.upsertAsset({ id: d1.id, type: "text", binId: null, danmu: d1 });
  timeline.loadTimeline([makeTrack("tr1", [])]);
  const clip = timeline.addClip(danmuStore.danmus[0]!, "tr1", 0)!;
  const located = findClipLocation(timeline.tracks, clip.id)!.clip as TimelineResourceClip;
  Object.assign(located, {
    threeD: true,
    z: 0,
    baseKeyframeTimeMs: 2000,
    keyframes: [{ id: "z", timeMs: 500, properties: { z: 80 }, interpolation: "linear" }]
  });
  const before = (t: number) => evaluateClipZAtTime(located, t);
  const expected = [1000, 1500, 2000, 3000].map(before);

  const right = timeline.splitClip(clip.id, 1000) as TimelineResourceClip;
  assert.equal(right.z, 0);
  expected.forEach((z, i) => {
    assert.ok(Math.abs(evaluateClipZAtTime(right, [0, 500, 1000, 2000][i]!) - z) < 0.01);
  });
});

test("off-screen sample skipping uses the font size animated at each sample time", () => {
  const ref = { width: 1000, height: 562 };
  const danmu = makeText("han", { content: "漢", x: "110%", anchorX: 1, fontSize: 20 });
  const clip = makeResourceClip("c", "tt", "han", {
    threeD: true,
    z: 0,
    keyframes: [
      { id: "k1", timeMs: 1000, properties: { fontSize: 300, z: -12 }, interpolation: "linear" },
      { id: "k2", timeMs: 4000, properties: { z: -48 }, interpolation: "linear" }
    ]
  });
  const tracks = [makeTrack("tc", [makeCameraClip("cam", "tc")]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [danmu], { reference: ref });
  const scene = buildCameraSceneContext(tracks);
  for (const t of [1500, 2500, 3500]) {
    const expected = getEffectiveDanmuAtTime(danmu, clip, t, null, ref, scene);
    assert.ok(
      Math.abs(basValueAt(bas, "obj_c", "scale", t / 1000) - (expected.scale ?? 1)) < 0.02,
      `scale at ${t}`
    );
    assert.ok(
      Math.abs(basValueAt(bas, "obj_c", "x", t / 1000) - Number.parseFloat(String(expected.x))) < 0.5,
      `x at ${t}`
    );
  }
});

test("off-screen sample skipping keeps the last non-empty text that BAS still displays", () => {
  const ref = { width: 1000, height: 562 };
  const danmu = makeText("wide", { content: "漢".repeat(20), x: "120%", anchorX: 1, fontSize: 20 });
  const clip = makeResourceClip("c", "tt", "wide", {
    threeD: true,
    z: 0,
    keyframes: [
      { id: "k1", timeMs: 1000, properties: { content: "" }, interpolation: "linear" },
      { id: "k2", timeMs: 4000, properties: { z: -36 }, interpolation: "linear" }
    ]
  });
  const tracks = [makeTrack("tc", [makeCameraClip("cam", "tc")]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [danmu], { reference: ref });
  const scene = buildCameraSceneContext(tracks);
  for (const t of [1500, 2500, 3500]) {
    const expected = getEffectiveDanmuAtTime(danmu, clip, t, null, ref, scene);
    assert.ok(
      Math.abs(basValueAt(bas, "obj_c", "x", t / 1000) - Number.parseFloat(String(expected.x))) < 0.5,
      `x at ${t}`
    );
  }
});

test("camera baking compiles clips with hundreds of distinct text and font size keyframes", () => {
  const danmu = makeText("counter", { content: "0", fontSize: 15 });
  const keyframes = Array.from({ length: 400 }, (_, i) => ({
    id: `k${i}`,
    timeMs: (i + 1) * 33,
    properties: { content: String(i + 1), fontSize: 15.02 + i * 0.02 },
    interpolation: "step" as const
  }));
  const clip = makeResourceClip("c", "tt", "counter", { threeD: true, z: 10, duration: 13200, keyframes });
  const tracks = [makeTrack("tc", [makeCameraClip("cam", "tc", { duration: 13200 })]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [danmu], { reference: REF });
  assert.doesNotThrow(() => parseBas(bas));
});

test("off-screen sample skipping sizes mirrored text by the absolute font size", () => {
  const ref = { width: 1000, height: 562 };
  const danmu = makeText("mirror", { content: "ABCDEFG", x: "-20%", fontSize: -100 });
  const clip = makeResourceClip("c", "tt", "mirror", {
    threeD: true,
    z: 0,
    keyframes: [{ id: "k1", timeMs: 4000, properties: { fontSize: 5, z: -36 }, interpolation: "linear" }]
  });
  const tracks = [makeTrack("tc", [makeCameraClip("cam", "tc")]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [danmu], { reference: ref });
  const scene = buildCameraSceneContext(tracks);
  for (const t of [1000, 2000, 3000]) {
    const expected = getEffectiveDanmuAtTime(danmu, clip, t, null, ref, scene);
    assert.ok(
      Math.abs(basValueAt(bas, "obj_c", "scale", t / 1000) - (expected.scale ?? 1)) < 0.02,
      `scale at ${t}`
    );
    assert.ok(
      Math.abs(basValueAt(bas, "obj_c", "x", t / 1000) - Number.parseFloat(String(expected.x))) < 0.5,
      `x at ${t}`
    );
  }
});

test("baking does not drop samples of partially visible layers whose anchor is off screen", () => {
  const danmu = makeText("big", { x: "155%", anchorX: 1, fontSize: "40%" });
  const clip = makeResourceClip("c", "tt", "big", {
    threeD: true,
    z: -19,
    keyframes: [{ id: "z", timeMs: 4000, properties: { z: -77 }, interpolation: "linear" }]
  });
  const tracks = [makeTrack("tc", [makeCameraClip("cam", "tc")]), makeTrack("tt", [clip])];
  const bas = compileTimelineToBas(tracks, [danmu], { reference: REF });
  const scene = buildCameraSceneContext(tracks);
  for (const t of [1000, 2000, 3000]) {
    const expected = getEffectiveDanmuAtTime(danmu, clip, t, null, REF, scene).scale ?? 1;
    assert.ok(Math.abs(basValueAt(bas, "obj_c", "scale", t / 1000) - expected) < 0.02, `scale at ${t}`);
  }
});

test("camera sub-tracks: track menu creates a parent-scoped camera, moves/pastes stay in sub-tracks, deletion cascades", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timeline = useTimelineStore();
  const text = makeText("res_sub");
  assets.upsertAsset({ id: text.id, type: "text", binId: null, danmu: text });
  timeline.loadTimeline([makeTrack("a", []), makeTrack("b", [])]);
  const clipA = timeline.addClip(danmuStore.danmus[0]!, "a", 0)!;

  assert.equal(timeline.canAddCameraToTrack("a"), true);
  const cam = timeline.addCameraClip({ trackId: "a", startTime: 0, duration: 1000 })!;
  assert.equal(cam.scope, "track");
  const subTrack = timeline.tracks[0]!.subTracks![0]!;
  assert.equal(cam.trackId, subTrack.id);
  assert.equal(timeline.canAddCameraToTrack(subTrack.id), false);
  assert.deepEqual(
    timeline.trackLanes.map((track) => track.id),
    ["a", subTrack.id, "b"]
  );

  // 资源片段不能放进摄像机子轨道；摄像机片段移到普通轨道时改投该轨道的摄像机子轨道
  assert.equal(timeline.moveClipToTrack(clipA.id, subTrack.id, { startTime: 0 }), false);
  assert.equal(timeline.moveClipToTrack(cam.id, "b", { startTime: 0 }), true);
  assert.equal(timeline.tracks[0]!.subTracks, undefined);
  assert.equal(findClipLocation(timeline.tracks, cam.id)?.parentTrack?.id, "b");

  timeline.copyClipToClipboard(findClipLocation(timeline.tracks, cam.id)!.clip);
  const pasted = timeline.pasteClipFromClipboard("a", 2000)!;
  assert.equal(pasted.kind, "camera");
  assert.equal(findClipLocation(timeline.tracks, pasted.id)?.parentTrack?.id, "a");
  const pastedSubTrack = timeline.tracks[0]!.subTracks![0]!;
  assert.equal(timeline.tracks[0]!.expanded, true);
  assert.equal(areSubTracksExpanded(timeline.tracks[0]!), true);
  assert.deepEqual(
    getVisibleTrackLanes(timeline.tracks).map((track) => track.id),
    ["a", pastedSubTrack.id, "b", timeline.tracks[1]!.subTracks![0]!.id]
  );

  // 折叠主轨道时，关键帧与子轨道一并折叠；再展开主轨道时一并恢复
  timeline.toggleTrackExpand("a");
  assert.equal(timeline.tracks[0]!.expanded, false);
  assert.equal(areSubTracksExpanded(timeline.tracks[0]!), false);
  assert.deepEqual(
    getVisibleTrackLanes(timeline.tracks).map((track) => track.id),
    ["a", "b", timeline.tracks[1]!.subTracks![0]!.id]
  );

  // 主轨道折叠时点击子轨道开关，同时展开主轨道和子轨道
  timeline.toggleSubTracksCollapsed("a");
  assert.equal(timeline.tracks[0]!.expanded, true);
  assert.equal(timeline.tracks[0]!.subTracksCollapsed, false);
  assert.equal(areSubTracksExpanded(timeline.tracks[0]!), true);

  // 主轨道展开时仍可单独折叠子轨道
  timeline.toggleSubTracksCollapsed("a");
  assert.equal(timeline.tracks[0]!.subTracksCollapsed, true);
  assert.equal(areSubTracksExpanded(timeline.tracks[0]!), false);
  assert.deepEqual(
    getVisibleTrackLanes(timeline.tracks).map((track) => track.id),
    ["a", "b", timeline.tracks[1]!.subTracks![0]!.id]
  );

  timeline.removeTrack(timeline.tracks[0]!.subTracks![0]!.id);
  assert.equal(timeline.tracks[0]!.subTracks, undefined);
  assert.equal(findClipLocation(timeline.tracks, clipA.id)?.track.id, "a");

  timeline.removeTrack("b");
  assert.equal(findClipLocation(timeline.tracks, cam.id), null);
  assert.equal(timeline.trackLanes.some((track) => track.kind === "camera"), false);
});

test("early v7 projects move root camera tracks under the nearest regular track and drop the below scope", () => {
  const danmu = makeText("res_legacy_cam");
  const camTrack = {
    id: "cam_track",
    name: "Camera",
    type: "danmu",
    visible: true,
    locked: false,
    clips: [{ ...makeCameraClip("cam_old", "cam_track"), scope: "below" }]
  };
  const mixed = {
    ...makeTrack("mixed", [makeResourceClip("c_mixed", "mixed", danmu.id)]),
    clips: [makeResourceClip("c_mixed", "mixed", danmu.id), makeCameraClip("cam_mixed", "mixed", { startTime: 5000 })]
  };
  const project = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_legacy_cam",
    name: "Legacy camera",
    createdAt: 1,
    updatedAt: 1,
    canvas: REF,
    timeline: { duration: 9000 },
    tracks: [camTrack, makeTrack("text", [makeResourceClip("c_text", "text", danmu.id)]), mixed],
    assets: [{ id: danmu.id, type: "text", binId: null, danmu }],
    bins: []
  });
  assert.deepEqual(
    project.tracks.map((track) => track.id),
    ["text", "mixed"]
  );
  const moved = project.tracks[0]!.subTracks![0]!;
  assert.equal(moved.id, "cam_track");
  assert.equal(moved.kind, "camera");
  assert.equal((moved.clips[0] as TimelineCameraClip).scope, "composition");
  const own = project.tracks[1]!.subTracks![0]!;
  assert.deepEqual(own.clips.map((clip) => clip.id), ["cam_mixed"]);
  assert.equal(own.clips[0]!.trackId, own.id);
  assert.deepEqual(project.tracks[1]!.clips.map((clip) => clip.id), ["c_mixed"]);

  // 新格式往返保持不变；摄像机片段不能放在普通轨道、子轨道不能放资源片段
  const reloaded = normalizeProjectData(serializeProjectData(project));
  assert.deepEqual(reloaded.tracks, project.tracks);
  const invalid = JSON.parse(JSON.stringify(project));
  invalid.tracks[0].subTracks[0].clips.push(makeResourceClip("c_bad", "cam_track", danmu.id));
  assert.throws(() => normalizeProjectData(invalid));
});

test("grouping and ungrouping keep camera sub-tracks unique, on their host track and at the same priority", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const timeline = useTimelineStore();
  const text = makeText("res_group_cam");
  assets.upsertAsset({ id: text.id, type: "text", binId: null, danmu: text });
  const first = makeResourceClip("first", "host", text.id, { threeD: true });
  const second = makeResourceClip("second", "host", text.id, { threeD: true, startTime: 5000 });
  const other = makeResourceClip("c_other", "other", text.id, { threeD: true });
  const trackCam = makeCameraClip("track_cam", "host_cam", { scope: "track", duration: 9000 });
  const globalCam = makeCameraClip("global_cam", "other_cam", { scope: "composition", duration: 9000 });
  timeline.loadTimeline([
    { ...makeTrack("host", [first, second]), subTracks: [{ ...makeTrack("host_cam", []), kind: "camera", clips: [trackCam] }] },
    { ...makeTrack("other", [other]), subTracks: [{ ...makeTrack("other_cam", []), kind: "camera", clips: [globalCam] }] }
  ]);
  const save = () =>
    normalizeProjectData(
      serializeProjectData({
        version: PROJECT_VERSION,
        id: "proj_group_cam",
        name: "Group camera",
        createdAt: 1,
        updatedAt: 1,
        canvas: REF,
        timeline: { duration: timeline.rootDuration, ...timeline.getTimelineSettings() },
        tracks: timeline.rootTracks,
        assets: assets.assets,
        bins: assets.bins
      })
    );

  // 部分片段成组：子轨道留在原轨道，不会重复；父轨道摄像机额外作用于移走的片段
  timeline.setSelectedClips(["second"]);
  const partial = timeline.createGroup()!;
  assert.equal(timeline.trackLanes.filter((track) => track.id === "host_cam").length, 1);
  assert.deepEqual(trackCam.inheritedTargets, { trackId: "host", clipIds: ["second"] });
  assert.equal(trackCam.scope, "track");
  assert.doesNotThrow(save);
  let scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "second", 6000).cameraClipId, trackCam.id);
  timeline.setSelectedClips([partial.id]);
  assert.equal(timeline.ungroupClip(partial.id), true);
  assert.deepEqual(trackCam.inheritedTargets, { trackId: "host", clipIds: ["second"] });

  // 全部片段成组：带摄像机的轨道保留，分组放在新轨道
  timeline.setSelectedClips(["first", "c_other"]);
  const full = timeline.createGroup()!;
  assert.notEqual(full.trackId, "host");
  assert.equal(findClipLocation(timeline.tracks, trackCam.id)?.parentTrack?.id, "host");
  assert.deepEqual(trackCam.inheritedTargets, { trackId: "host", clipIds: ["second", "first"] });
  assert.doesNotThrow(save);
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "first", 1000).cameraClipId, trackCam.id);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_other", 1000).cameraClipId, globalCam.id);

  // 解组后父轨道摄像机仍按父轨道动态匹配，新加到父轨道的片段也受影响
  timeline.setSelectedClips([full.id]);
  assert.equal(timeline.ungroupClip(full.id), true);
  assert.equal(trackCam.scope, "track");
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "first", 1000).cameraClipId, trackCam.id);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_other", 1000).cameraClipId, globalCam.id);
  const added = timeline.addClip(useDanmuStore().danmus[0]!, "host", 0)!;
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, added.id, 1000).cameraClipId, trackCam.id);
  assert.doesNotThrow(save);
});

test("an empty track whose last camera was removed takes the type of a pasted audio clip", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline([makeTrack("music", []), makeTrack("host", [])]);
  const audio = { id: "aud_paste", type: "audio-file", name: "aud", url: "", file: {} as File, duration: 1000 } as const;
  timeline.addClip(audio, "music", 0);
  const cam = timeline.addCameraClip({ trackId: "host", startTime: 0, duration: 1000 })!;
  timeline.removeClip(cam.id);
  const host = timeline.tracks[1]!;
  assert.equal(host.subTracks, undefined);
  assert.equal(host.type, undefined);
  timeline.copyClipToClipboard(timeline.tracks[0]!.clips[0]!);
  assert.ok(timeline.pasteClipFromClipboard("host", 0));
  assert.equal(host.type, "audio");
});

test("ungrouping keeps a parent-track camera ahead of a group-wide camera", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const title = makeResourceClip("title", "g_title", "r", { threeD: true });
  const rest = makeResourceClip("rest", "g_rest", "r", { threeD: true });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_priority",
    trackId: "root",
    name: "group",
    startTime: 0,
    duration: 4000,
    tracks: [
      {
        ...makeTrack("g_title", [title]),
        subTracks: [{ ...makeTrack("g_title_cam", []), kind: "camera", clips: [makeCameraClip("pan", "g_title_cam", { scope: "track" })] }]
      },
      {
        ...makeTrack("g_rest", [rest]),
        subTracks: [{ ...makeTrack("g_rest_cam", []), kind: "camera", clips: [makeCameraClip("wide", "g_rest_cam")] }]
      }
    ]
  };
  timeline.loadTimeline([makeTrack("root", [group])]);
  let scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "title", 1000).cameraClipId, "pan");
  timeline.setSelectedClips([group.id]);
  assert.equal(timeline.ungroupClip(group.id), true);
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "title", 1000).cameraClipId, "pan");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "rest", 1000).cameraClipId, "wide");
});

test("cameras from an ungrouped group stay ahead of the outer parent-track camera", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const a = makeResourceClip("a", "host", "r", { threeD: true });
  const b = makeResourceClip("b", "g_b", "r", { threeD: true });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_inner",
    trackId: "host",
    name: "group",
    startTime: 0,
    duration: 4000,
    tracks: [
      {
        ...makeTrack("g_b", [b]),
        subTracks: [
          { ...makeTrack("g_b_cam", []), kind: "camera", clips: [makeCameraClip("inner", "g_b_cam", { scope: "composition" })] }
        ]
      }
    ]
  };
  timeline.loadTimeline([
    {
      ...makeTrack("host", [a, group]),
      subTracks: [{ ...makeTrack("host_cam", []), kind: "camera", clips: [makeCameraClip("outer", "host_cam", { scope: "track" })] }]
    }
  ]);
  let scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "b", 1000).cameraClipId, "inner");
  timeline.setSelectedClips([group.id]);
  assert.equal(timeline.ungroupClip(group.id), true);
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "b", 1000).cameraClipId, "inner");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "a", 1000).cameraClipId, "outer");
});

test("parent-track cameras ignore manual targets and targets inherited from another parent track", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const moved = makeCameraClip("moved", "other_cam", {
    scope: "track",
    targetClipIds: ["kept"],
    inheritedTargets: { trackId: "host", clipIds: ["kept"] }
  });
  timeline.loadTimeline([
    makeTrack("host", [makeResourceClip("kept", "host", "r", { threeD: true })]),
    {
      ...makeTrack("other", [makeResourceClip("own", "other", "r", { threeD: true })]),
      subTracks: [{ ...makeTrack("other_cam", []), kind: "camera", clips: [moved] }]
    }
  ]);
  let scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "own", 1000).cameraClipId, "moved");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "kept", 1000).cameraClipId, null);
  timeline.updateClip("moved", { scope: "targets" });
  scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "kept", 1000).cameraClipId, "moved");
  assert.equal(resolveActiveCameraForClipAtTime(scene, "own", 1000).cameraClipId, null);
});

test("copying a group remaps inherited parent-track camera targets to the copied tracks", () => {
  const inner: TimelineGroupClip = {
    kind: "group",
    id: "grp_b",
    trackId: "g_host",
    name: "b",
    startTime: 0,
    duration: 4000,
    tracks: [makeTrack("b_track", [makeResourceClip("moved_text", "b_track", "r", { threeD: true })])]
  };
  const outer: TimelineGroupClip = {
    kind: "group",
    id: "grp_a",
    trackId: "root",
    name: "a",
    startTime: 0,
    duration: 4000,
    tracks: [
      {
        ...makeTrack("g_host", [inner]),
        subTracks: [
          {
            ...makeTrack("g_host_cam", []),
            kind: "camera",
            clips: [
              makeCameraClip("inherit_cam", "g_host_cam", {
                scope: "track",
                inheritedTargets: { trackId: "g_host", clipIds: ["moved_text"] }
              })
            ]
          }
        ]
      }
    ]
  };
  const copy = cloneClip(outer, "root") as TimelineGroupClip;
  const copiedHost = copy.tracks[0]!;
  const copiedCam = copiedHost.subTracks![0]!.clips[0]!;
  const copiedText = (copiedHost.clips[0] as TimelineGroupClip).tracks[0]!.clips[0]!;
  assert.ok(copiedCam.kind === "camera");
  assert.deepEqual(copiedCam.inheritedTargets, { trackId: copiedHost.id, clipIds: [copiedText.id] });
  const scene = buildCameraSceneContext([makeTrack("root", [outer, copy])]);
  assert.equal(resolveActiveCameraForClipAtTime(scene, copiedText.id, 1000).cameraClipId, copiedCam.id);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "moved_text", 1000).cameraClipId, "inherit_cam");

  const lone = cloneClip(copiedCam, "elsewhere_cam");
  assert.ok(lone.kind === "camera");
  assert.equal(lone.inheritedTargets?.trackId, copiedHost.id);
});

test("cameras dropped into a group land in a camera sub-track and keep absolute times when the group start moves", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const timeline = useTimelineStore();
  const text = makeText("res_drop_cam");
  assets.upsertAsset({ id: text.id, type: "text", binId: null, danmu: text });
  const inside = makeResourceClip("inside", "g_in", text.id, { threeD: true });
  const groupCam = makeCameraClip("group_cam", "g_in_cam", { startTime: 0, duration: 2000 });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_drop",
    trackId: "root",
    name: "group",
    startTime: 5000,
    duration: 4000,
    tracks: [{ ...makeTrack("g_in", [inside]), subTracks: [{ ...makeTrack("g_in_cam", []), kind: "camera", clips: [groupCam] }] }]
  };
  const early = makeResourceClip("early", "src", text.id, { startTime: 2000 });
  const looseCam = makeCameraClip("loose_cam", "src_cam", { startTime: 3000, duration: 1000, scope: "track" });
  timeline.loadTimeline([
    makeTrack("root", [group]),
    { ...makeTrack("src", [early]), subTracks: [{ ...makeTrack("src_cam", []), kind: "camera", clips: [looseCam] }] }
  ]);

  assert.equal(timeline.moveClipIntoGroup("early", group.id), true);
  const grp = findClipLocation(timeline.tracks, group.id)!.clip as TimelineGroupClip;
  assert.equal(grp.startTime, 2000);
  assert.equal(grp.startTime + groupCam.startTime, 5000);

  assert.equal(timeline.moveClipIntoGroup("loose_cam", group.id), true);
  assert.equal(timeline.tracks.find((track) => track.id === "src")!.subTracks, undefined);
  const lane = grp.tracks.at(-1)!;
  assert.equal(lane.clips.length, 0);
  assert.equal(lane.subTracks![0]!.clips[0]!.id, "loose_cam");
  assert.equal(looseCam.trackId, lane.subTracks![0]!.id);
  assert.equal(looseCam.scope, "composition");
  assert.equal(grp.startTime + looseCam.startTime, 3000);
  const scene = buildCameraSceneContext(timeline.rootTracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "inside", 3500).cameraClipId, "loose_cam");
});

test("audio cannot land on a camera host track and the toolbar camera skips a selected audio track", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline([makeTrack("music", []), makeTrack("host", [])]);
  const audio = { id: "aud", type: "audio-file", name: "aud", url: "", file: {} as File, duration: 1000 } as const;
  timeline.addClip(audio, "music", 0);
  assert.equal(timeline.tracks[0]!.type, "audio");

  assert.ok(timeline.addCameraClip({ trackId: "host", startTime: 0, duration: 1000 }));
  assert.equal(timeline.tracks[1]!.type, "danmu");
  timeline.addClip(audio, "host", 2000);
  assert.equal(timeline.tracks[1]!.clips.length, 0);
  assert.equal(timeline.tracks[1]!.type, "danmu");

  timeline.setSelectedClip(timeline.tracks[0]!.clips[0]!.id);
  const cam = timeline.addCameraClip({ startTime: 0, duration: 1000 });
  assert.ok(cam);
  assert.equal(findClipLocation(timeline.tracks, cam.id)?.parentTrack?.id, "host");
});

test("early v7 camera tracks are not moved under a hidden track", () => {
  const danmu = makeText("res_hidden_host");
  const project = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_hidden_host",
    name: "Hidden host",
    createdAt: 1,
    updatedAt: 1,
    canvas: REF,
    timeline: { duration: 4000 },
    tracks: [
      { id: "cam_track", name: "Camera", type: "danmu", visible: true, locked: false, clips: [makeCameraClip("cam", "cam_track")] },
      makeTrack("subs", [makeResourceClip("c_subs", "subs", danmu.id)], false),
      makeTrack("title", [makeResourceClip("c_title", "title", danmu.id, { threeD: true })])
    ],
    assets: [{ id: danmu.id, type: "text", binId: null, danmu }],
    bins: []
  });
  assert.deepEqual(
    project.tracks.map((track) => track.id),
    ["subs", "title"]
  );
  assert.equal(project.tracks[1]!.subTracks![0]!.id, "cam_track");
  const scene = buildCameraSceneContext(project.tracks);
  assert.equal(resolveActiveCameraForClipAtTime(scene, "c_title", 1000).cameraClipId, "cam");
});

test("#134 group previews preserve leading silence and sample the inherited or composition camera in root time", () => {
  const text = makeText("title");
  const camera = makeCameraClip("pan", "cam", {
    duration: 20000, keyframes: [{ id: "end", timeMs: 20000, properties: { camX: 20 } }]
  });
  const group: TimelineGroupClip = {
    kind: "group", id: "G", trackId: "host", name: "G", startTime: 10000, duration: 4000,
    tracks: [makeTrack("fg", [makeResourceClip("A", "fg", text.id, { startTime: 500, duration: 2000, threeD: true })])]
  };
  const tracks = [makeTrack("cam", [camera]), makeTrack("host", [group]),
    makeTrack("bg", [makeResourceClip("B", "bg", text.id, { duration: 20000 })])];
  const groupPreview = { path: ["G"], mode: "isolated" } as const;
  const preview = () => compileTimelineToBas(tracks, [text], { reference: REF, groupPreview });
  for (const scope of ["composition", "track"] as const) {
    camera.scope = scope;
    if (scope === "track") camera.inheritedTargets = { trackId: "cam_host", clipIds: ["A"] };
    const full = compileTimelineToBas(tracks, [text], { reference: REF });
    const local = preview();
    assert.deepEqual(Array.from(parseBas(local).defs, def => def.name), ["obj_A"]);
    assert.match(local, /set obj_A \{\} 0\.5s/);
    for (const sec of [0.5, 1, 2.5]) {
      const x = basValueAt(local, "obj_A", "x", sec);
      assert.ok(Math.abs(x - (40 - sec)) < 0.01);
      assert.equal(x, basValueAt(full, "obj_A", "x", sec + 10));
    }
    const layers = sampleSceneLayers(tracks, [text], 11000, REF, groupPreview);
    assert.deepEqual(layers.map(l => l.clip.id), ["A"]);
    assert.equal(layers[0]?.camera?.cameraClipId, "pan");
    assert.equal(layers[0]?.camera?.transform.camX, 11);
  }
  group.cameraPassthrough = false;
  assert.equal(basValueAt(preview(), "obj_A", "x", 1), 50);
  group.cameraPassthrough = true;
  tracks[1]!.visible = false;
  camera.scope = "composition";
  tracks[2]!.clips[0] = makeResourceClip("B", "bg", text.id, { duration: 20000, threeD: true });
  const context = { ...groupPreview, mode: "context" } as const;
  const code = compileTimelineToBas(tracks, [text], { reference: REF, groupPreview: context });
  assert.equal(basValueAt(code, "obj_A", "x", 11), 50);
  assert.equal(basValueAt(code, "obj_B", "x", 11), 39);
  const layers = sampleSceneLayers(tracks, [text], 11000, REF, context);
  assert.equal(layers.find(l => l.clip.id === "A")?.camera?.cameraClipId, null);
  assert.equal(layers.find(l => l.clip.id === "B")?.camera?.cameraClipId, "pan");
  tracks[1]!.visible = true;
  tracks[2]!.solo = true;
  assert.equal(basValueAt(preview(), "obj_A", "x", 1), 50);
  tracks[2]!.solo = false;
  group.startTime = 1500;
  const outer: TimelineGroupClip = {
    kind: "group", id: "outer", trackId: "outerTrack", startTime: 10000, duration: 5500,
    tracks: [tracks[1]!]
  };
  const nested = [tracks[0]!, makeTrack("outerTrack", [outer])];
  const options = { ...groupPreview, path: ["outer", "G"] };
  const renderNested = () => compileTimelineToBas(nested, [text], { reference: REF, groupPreview: options });
  assert.equal(basValueAt(renderNested(), "obj_A", "x", 1), 37.5);
  assert.equal(sampleSceneLayers(nested, [text], 12500, REF, options)[0]?.camera?.transform.camX, 12.5);
  outer.cameraPassthrough = false;
  assert.equal(basValueAt(renderNested(), "obj_A", "x", 1), 50);
  outer.tracks.push(makeTrack("innerCam", [makeCameraClip("tilt", "innerCam", { camera: { camX: 4 } })]));
  assert.equal(basValueAt(renderNested(), "obj_A", "x", 1), 46);
  assert.equal(sampleSceneLayers(nested, [text], 12500, REF, options)[0]?.cameraClip?.id, "tilt");
  outer.disabled = true;
  assert.equal(renderNested(), "");
  assert.deepEqual(sampleSceneLayers(nested, [text], 12500, REF, options), []);
});

test("Issue #84: scoped group export preserves full-project camera projection when rebased to 0s and respects cameraPassthrough", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timeline = useTimelineStore();

  const textRes = makeText("res_scoped_cam", { content: "CamGroup", x: "50%", y: "50%" });
  const btnRes: AnyDanmu = { id: "res_scoped_btn", type: "button", text: "Go", x: "50%", y: "50%" };
  assets.upsertAsset({ id: textRes.id, type: "text", binId: null, danmu: textRes });
  assets.upsertAsset({ id: btnRes.id, type: "button", binId: null, danmu: btnRes });

  const cam = makeCameraClip("cam_parent", "t_cam", {
    startTime: 0,
    duration: 20000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [{ id: "ckf_end", timeMs: 20000, properties: { camX: 20 } }]
  });
  const textClip = makeResourceClip("clip_3d_txt", "t_host", textRes.id, {
    startTime: 10000,
    duration: 2000,
    threeD: true
  });
  const btnClip = makeResourceClip("clip_3d_btn", "t_host", btnRes.id, {
    startTime: 10000,
    duration: 2000,
    threeD: true
  });
  const hostTrack: TimelineTrack = {
    ...makeTrack("t_host", [textClip, btnClip]),
    subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [cam] }]
  };
  timeline.loadTimeline([hostTrack]);

  timeline.setSelectedClips([textClip.id, btnClip.id]);
  const group = timeline.createGroup()!;
  assert.equal(group.startTime, 10000);

  const fullBas = compileTimelineToBas(timeline.rootTracks, danmuStore.danmus, { reference: REF });
  assert.doesNotThrow(() => parseBas(fullBas));
  assert.ok(Math.abs(basValueAt(fullBas, "obj_clip_3d_txt", "x", 10) - 40) < 0.1);
  assert.ok(Math.abs(basValueAt(fullBas, "obj_clip_3d_txt", "x", 11) - 39) < 0.1);
  assert.ok(Math.abs(basValueAt(fullBas, "obj_clip_3d_txt", "x", 12) - 38) < 0.1);

  const scopedOptions: BasExportScopeOptions = {
    scope: "currentGroup",
    activeGroupPath: [group.id],
    rebaseToZero: true
  };
  const rebasedGroupBas = compileTimelineToBas(timeline.rootTracks, danmuStore.danmus, {
    reference: REF,
    ...scopedOptions
  });
  assert.doesNotThrow(() => parseBas(rebasedGroupBas));
  assert.doesNotMatch(rebasedGroupBas, /\bset obj_clip_3d_txt \{\} 10s\b/);
  assert.doesNotMatch(rebasedGroupBas, /\bset obj_clip_3d_btn_cam \{\} 10s\b/);
  assert.ok(Math.abs(basValueAt(rebasedGroupBas, "obj_clip_3d_txt", "x", 0) - 40) < 0.1);
  assert.ok(Math.abs(basValueAt(rebasedGroupBas, "obj_clip_3d_txt", "x", 1) - 39) < 0.1);
  assert.ok(Math.abs(basValueAt(rebasedGroupBas, "obj_clip_3d_txt", "x", 2) - 38) < 0.1);
  assert.ok(Math.abs(basValueAt(rebasedGroupBas, "obj_clip_3d_btn_cam", "x", 0) - 40) < 0.1);
  assert.ok(Math.abs(basValueAt(rebasedGroupBas, "obj_clip_3d_btn_cam", "x", 1) - 39) < 0.1);

  // 原工程时间保持不变
  assert.equal(group.startTime, 10000);
  assert.equal(textClip.startTime, 0);

  // 关闭 cameraPassthrough 后应不再受父轨外部摄像机影响，保持 50%
  group.cameraPassthrough = false;
  const blockedBas = compileTimelineToBas(timeline.rootTracks, danmuStore.danmus, {
    reference: REF,
    ...scopedOptions
  });
  assert.doesNotThrow(() => parseBas(blockedBas));
  assert.ok(Math.abs(basValueAt(blockedBas, "obj_clip_3d_txt", "x", 0) - 50) < 0.05);
  assert.ok(Math.abs(basValueAt(blockedBas, "obj_clip_3d_txt", "x", 1) - 50) < 0.05);
});

test("Issue #123: work-area export bakes 3D camera motion at global time before rebasing", () => {
  const text = makeText("res_work_area_camera", { content: "Work area camera", x: "50%", y: "50%" });
  const camera = makeCameraClip("cam_work_area", "cam_track", {
    duration: 10_000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [{ id: "cam_end", timeMs: 10_000, properties: { camX: 20 } }]
  });
  const clip = makeResourceClip("clip_work_area_camera", "host_track", text.id, {
    startTime: 1_000,
    duration: 4_000,
    threeD: true
  });
  const tracks = [
    {
      ...makeTrack("host_track", [clip]),
      subTracks: [{ ...makeTrack("cam_track", []), kind: "camera" as const, clips: [camera] }]
    }
  ];

  const fullBas = compileTimelineToBas(tracks, [text], { reference: REF });
  const workAreaBas = compileTimelineToBas(tracks, [text], {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 2_000, endMs: 3_500 },
    rebaseToZero: true
  });

  assert.doesNotThrow(() => parseBas(fullBas));
  assert.doesNotThrow(() => parseBas(workAreaBas));
  assert.match(workAreaBas, /def text obj_clip_work_area_camera[\s\S]*duration = 1\.5s/);
  assert.doesNotMatch(workAreaBas, /set obj_clip_work_area_camera \{\} 2s/);
  assert.ok(
    Math.abs(
      basValueAt(workAreaBas, "obj_clip_work_area_camera", "x", 0) -
        basValueAt(fullBas, "obj_clip_work_area_camera", "x", 2)
    ) < 0.2
  );
  assert.equal(clip.startTime, 1_000);
  assert.equal(clip.duration, 4_000);
});

test("Issue #83: 3D moving-camera baking preserves sharp step jumps (490ms -> 7.55%, 500ms -> 27.5%) while static/2D keeps native steps easing", () => {
  const textRes = makeText("t_step_cam", { content: "STEP-3D", x: "10%", y: "50%" });
  const movingCam = makeCameraClip("cam_pan", "t_cam", {
    startTime: 0,
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [{ id: "ckf_1", timeMs: 2000, properties: { camX: 10 }, interpolation: "linear" }]
  });
  const stepClip = makeResourceClip("clip_step_3d", "t_host", textRes.id, {
    startTime: 0,
    duration: 2000,
    threeD: true,
    z: 0,
    keyframes: [
      {
        id: "kf_step_end",
        timeMs: 2000,
        properties: { x: "90%" },
        interpolation: "linear",
        easing: "steps(4, end)"
      }
    ]
  });
  const hostTrack: TimelineTrack = {
    ...makeTrack("t_host", [stepClip]),
    subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [movingCam] }]
  };

  const bakedBas = compileTimelineToBas([hostTrack], [textRes], { reference: REF });
  assert.doesNotThrow(() => parseBas(bakedBas));

  // 490ms（第 1 次跳变前 10ms）：x 应仅随 camX 平移至 10 - 2.45 = 7.55%，绝不可提前插值到 ~21.54%
  const xAt490 = basValueAt(bakedBas, "obj_clip_step_3d", "x", 0.49);
  const xAt500 = basValueAt(bakedBas, "obj_clip_step_3d", "x", 0.5);
  const xAt990 = basValueAt(bakedBas, "obj_clip_step_3d", "x", 0.99);
  const xAt1000 = basValueAt(bakedBas, "obj_clip_step_3d", "x", 1.0);
  const xAt1990 = basValueAt(bakedBas, "obj_clip_step_3d", "x", 1.99);
  assert.ok(Math.abs(xAt490 - 7.55) < 0.1, `Expected x(490ms) ≈ 7.55%, got ${xAt490}%`);
  assert.ok(Math.abs(xAt500 - 27.5) < 0.1, `Expected x(500ms) ≈ 27.5%, got ${xAt500}%`);
  assert.ok(Math.abs(xAt990 - 25.05) < 0.1, `Expected x(990ms) ≈ 25.05%, got ${xAt990}%`);
  assert.ok(Math.abs(xAt1000 - 45.0) < 0.1, `Expected x(1000ms) ≈ 45.0%, got ${xAt1000}%`);
  assert.ok(Math.abs(xAt1990 - 60.05) < 0.1, `Expected x(1990ms) ≈ 60.05%, got ${xAt1990}%`);

  // 非整除步数 steps(3, end) 在 2000ms 下（666.7ms / 1333.4ms）亦不丢第 2 阶跳变
  const step3Clip: TimelineResourceClip = {
    ...stepClip,
    id: "clip_step3_3d",
    keyframes: [{ id: "kf_s3", timeMs: 2000, properties: { x: "70%" }, interpolation: "linear", easing: "steps(3, end)" }]
  };
  const step3Bas = compileTimelineToBas(
    [{ ...hostTrack, clips: [step3Clip] }],
    [textRes],
    { reference: REF }
  );
  assert.doesNotThrow(() => parseBas(step3Bas));
  const xAt1320 = basValueAt(step3Bas, "obj_clip_step3_3d", "x", 1.32);
  const xAt1340 = basValueAt(step3Bas, "obj_clip_step3_3d", "x", 1.34);
  assert.ok(Math.abs(xAt1320 - (30 - 6.6)) < 0.15, `Expected x(1320ms) ≈ 23.4%, got ${xAt1320}%`);
  assert.ok(Math.abs(xAt1340 - (50 - 6.7)) < 0.15, `Expected x(1340ms) ≈ 43.3%, got ${xAt1340}%`);

  // 普通 2D 片段仍原样保留原生 , "steps(4, end)" 缓动字符串
  const clip2d: TimelineResourceClip = { ...stepClip, id: "clip_step_2d", threeD: false };
  const bas2d = compileTimelineToBas([{ ...hostTrack, clips: [clip2d] }], [textRes], { reference: REF });
  assert.match(bas2d, /set obj_clip_step_2d \{ x = 90% \} 2s, "steps\(4, end\)"/);
});

test("Issue #86: 3D button and path camera rigs preserve t=0 opacity/instant keyframes without double-multiplying rig alpha and preserve opacity across splitClip", () => {
  const buttonRes: AnyDanmu = { id: "btn_3d_op", type: "button", text: "Init", scale: 1.5 };
  const pathRes: AnyDanmu = {
    id: "path_3d_op",
    type: "path",
    d: "M0 0 H100 V100 H0 Z",
    viewBox: "0 0 100 100"
  };
  const cam = makeCameraClip("cam_3d_op", "t_cam", {
    startTime: 0,
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: -30, rotateY: 15 },
    keyframes: [{ id: "ck_op", timeMs: 2000, properties: { camZ: 20 }, interpolation: "linear" }]
  });
  const btnClip = makeResourceClip("cb_3d_op", "t_host", buttonRes.id, {
    startTime: 0,
    duration: 2000,
    threeD: true,
    keyframes: [
      { id: "bk0", timeMs: 0, properties: { opacity: 0.1, text: "Ready", fontSize: 30 }, interpolation: "linear" },
      { id: "bk1", timeMs: 1000, properties: { opacity: 0.8 }, interpolation: "linear" }
    ]
  });
  const pathClip = makeResourceClip("cp_3d_op", "t_host", pathRes.id, {
    startTime: 0,
    duration: 2000,
    threeD: true,
    keyframes: [
      { id: "pk0", timeMs: 0, properties: { opacity: 0 }, interpolation: "linear" },
      { id: "pk1", timeMs: 1000, properties: { opacity: 1 }, interpolation: "linear" }
    ]
  });
  const hostTrack: TimelineTrack = {
    ...makeTrack("t_host", [btnClip, pathClip]),
    subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [cam] }]
  };

  const bas = compileTimelineToBas([hostTrack], [buttonRes, pathRes], { reference: REF });
  assert.doesNotThrow(() => parseBas(bas));

  // Hidden _cam rigs keep default alpha = 1 so child opacity is never double-multiplied
  const btnRigDef = bas.match(/def text obj_cb_3d_op_cam \{[^}]*\}/)?.[0] ?? "";
  const pathRigDef = bas.match(/def text obj_cp_3d_op_cam \{[^}]*\}/)?.[0] ?? "";
  assert.doesNotMatch(btnRigDef, /alpha = /);
  assert.doesNotMatch(pathRigDef, /alpha = /);

  // Child button/path definitions start at t=0 keyframe opacity (0.1 and 0) and t=0 instant text/fontSize
  const btnChildDef = bas.match(/def button obj_cb_3d_op \{[^}]*\}/)?.[0] ?? "";
  const pathChildDef = bas.match(/def path obj_cp_3d_op \{[^}]*\}/)?.[0] ?? "";
  assert.match(btnChildDef, /text = "Ready"/);
  assert.match(btnChildDef, /fontSize = 30/);
  assert.match(btnChildDef, /alpha = 0\.1/);
  assert.match(pathChildDef, /alpha = 0\n/);
  // No unrounded IEEE-754 float tails in baked alpha set statements
  assert.doesNotMatch(bas, /alpha = 0\.\d{7,}/);

  const scene = buildCameraSceneContext([hostTrack]);
  for (const ms of [0, 500, 1000]) {
    const previewPathOpacity = getEffectiveDanmuAtTime(pathRes, pathClip, ms, null, REF, scene).opacity ?? 1;
    const compiledPathAlpha = basValueAt(bas, "obj_cp_3d_op", "alpha", ms / 1000);
    assert.ok(
      Math.abs(compiledPathAlpha - previewPathOpacity) < 0.015,
      `path alpha at ${ms}ms: compiled=${compiledPathAlpha}, preview=${previewPathOpacity}`
    );
    const previewBtnOpacity = getEffectiveDanmuAtTime(buttonRes, btnClip, ms, null, REF, scene).opacity ?? 1;
    const compiledBtnAlpha = basValueAt(bas, "obj_cb_3d_op", "alpha", ms / 1000);
    assert.ok(
      Math.abs(compiledBtnAlpha - previewBtnOpacity) < 0.015,
      `button alpha at ${ms}ms: compiled=${compiledBtnAlpha}, preview=${previewBtnOpacity}`
    );
  }

  // Splitting button & path clips mid-fade preserves exact opacity trajectory across both halves
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const timeline = useTimelineStore();
  assets.upsertAsset({ id: buttonRes.id, type: "button", binId: null, danmu: buttonRes });
  assets.upsertAsset({ id: pathRes.id, type: "path", binId: null, danmu: pathRes });
  timeline.loadTimeline([JSON.parse(JSON.stringify(hostTrack))]);
  const rightPath = timeline.splitClip("cp_3d_op", 400) as TimelineResourceClip;
  assert.ok(rightPath);
  assert.ok(Math.abs((rightPath.overrides?.opacity ?? -1) - 0.4) < 1e-6);
  assert.equal(rightPath.keyframes?.[0]?.timeMs, 600);
  assert.equal(rightPath.keyframes?.[0]?.properties.opacity, 1);
});

test("Issue #98: getEffectiveCameraTransformAtTime evaluates presets, cubic-bezier overshoot, and steps while clamping FOV", () => {
  const bezierCam = makeCameraClip("cam_bezier", "t_cam", {
    duration: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0, fov: 55 },
    keyframes: [
      {
        id: "ck_1",
        timeMs: 2000,
        properties: { camX: 20, fov: 148 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.4, 0.4, 1)"
      }
    ]
  });

  const expectedOvershoot = evaluateEasing("cubic-bezier(0.2, 1.4, 0.4, 1)", 0.5);
  assert.ok(expectedOvershoot > 1, `Expected overshoot > 1, got ${expectedOvershoot}`);
  const midBezier = getEffectiveCameraTransformAtTime(bezierCam, 1000);
  assert.ok(Math.abs(midBezier.camX - 20 * expectedOvershoot) < 1e-4);
  assert.ok(midBezier.camX > 20, `Camera camX should overshoot past 20, got ${midBezier.camX}`);
  assert.equal(midBezier.fov, MAX_CAMERA_FOV);

  const easeInOutCam = makeCameraClip("cam_ease", "t_cam", {
    duration: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camY: 0, fov: 20 },
    keyframes: [
      {
        id: "ck_ease",
        timeMs: 2000,
        properties: { camY: 40, fov: 12 },
        interpolation: "linear",
        easing: "ease-in-out"
      }
    ]
  });
  const atQuarter = getEffectiveCameraTransformAtTime(easeInOutCam, 500);
  assert.ok(Math.abs(atQuarter.camY - 40 * evaluateEasing("ease-in-out", 0.25)) < 1e-4);

  const underFovCam = makeCameraClip("cam_under_fov", "t_cam", {
    duration: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, fov: 12 },
    keyframes: [
      {
        id: "ck_uf",
        timeMs: 2000,
        properties: { fov: 60 },
        interpolation: "linear",
        easing: "cubic-bezier(0.5, -0.8, 0.5, 1)"
      }
    ]
  });
  const negSample = getEffectiveCameraTransformAtTime(underFovCam, 300);
  assert.ok(negSample.fov >= MIN_CAMERA_FOV);

  const stepsCam = makeCameraClip("cam_steps", "t_cam", {
    duration: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [
      {
        id: "ck_steps",
        timeMs: 2000,
        properties: { camX: 40 },
        interpolation: "linear",
        easing: "steps(4, end)"
      }
    ]
  });
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 499.9).camX, 0);
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 500).camX, 10);
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 999.9).camX, 10);
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 1000).camX, 20);
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 1999.9).camX, 30);
  assert.equal(getEffectiveCameraTransformAtTime(stepsCam, 2000).camX, 40);
});

test("Issue #98: bakeClipWithCamera samples eased & overshoot cameras and preserves sharp steps jumps through parseBas", () => {
  const staticText = makeText("t_cam_ease", { content: "CAM-EASE", x: "50%", y: "50%" });
  const staticClip = makeResourceClip("c_cam_ease", "t_host", staticText.id, {
    startTime: 0,
    duration: 2000,
    threeD: true,
    z: 0
  });

  // 1. 过冲 cubic-bezier 摄像机驱动静止 3D 弹幕：中间时刻应超出终点偏移，且通过真实 public/bas.js 解析
  const overshootCam = makeCameraClip("cam_over", "t_cam", {
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [
      {
        id: "ck_over",
        timeMs: 2000,
        properties: { camX: 20 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.4, 0.4, 1)"
      }
    ]
  });
  const overshootTrack: TimelineTrack = {
    ...makeTrack("t_host", [staticClip]),
    subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [overshootCam] }]
  };
  const overshootBas = compileTimelineToBas([overshootTrack], [staticText], { reference: REF });
  assert.doesNotThrow(() => parseBas(overshootBas));
  const xAt1000 = basValueAt(overshootBas, "obj_c_cam_ease", "x", 1.0);
  const expectedCamX1000 = 20 * evaluateEasing("cubic-bezier(0.2, 1.4, 0.4, 1)", 0.5);
  assert.ok(xAt1000 < 30, `Expected overshoot x(1s) < 30%, got ${xAt1000}%`);
  assert.ok(Math.abs(xAt1000 - (50 - expectedCamX1000)) < 0.35, `Expected x(1s) ≈ ${50 - expectedCamX1000}%, got ${xAt1000}%`);

  // 2. steps(4, end) 摄像机驱动静止 3D 弹幕：跳变前后保持阶梯平台不平滑，末尾 1999.9ms -> 2000ms 同样保持硬切
  const stepsEndCam = makeCameraClip("cam_steps_end", "t_cam", {
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [
      {
        id: "ck_se",
        timeMs: 2000,
        properties: { camX: 40 },
        interpolation: "linear",
        easing: "steps(4, end)"
      }
    ]
  });
  const stepsEndTrack: TimelineTrack = {
    ...makeTrack("t_host", [staticClip]),
    subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [stepsEndCam] }]
  };
  const stepsEndBas = compileTimelineToBas([stepsEndTrack], [staticText], { reference: REF });
  assert.doesNotThrow(() => parseBas(stepsEndBas));
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 0.49) - 50) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 0.5) - 40) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 0.99) - 40) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 1.0) - 30) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 1.99) - 20) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsEndBas, "obj_c_cam_ease", "x", 2.0) - 10) < 0.05);

  // 3. steps(4, start) 摄像机：0.1ms 首跳立即生效
  const stepsStartCam = makeCameraClip("cam_steps_start", "t_cam", {
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [
      {
        id: "ck_ss",
        timeMs: 2000,
        properties: { camX: 40 },
        interpolation: "linear",
        easing: "steps(4, start)"
      }
    ]
  });
  const stepsStartBas = compileTimelineToBas(
    [{ ...makeTrack("t_host", [staticClip]), subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [stepsStartCam] }] }],
    [staticText],
    { reference: REF }
  );
  assert.doesNotThrow(() => parseBas(stepsStartBas));
  assert.ok(Math.abs(basValueAt(stepsStartBas, "obj_c_cam_ease", "x", 0.01) - 40) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsStartBas, "obj_c_cam_ease", "x", 0.49) - 40) < 0.05);
  assert.ok(Math.abs(basValueAt(stepsStartBas, "obj_c_cam_ease", "x", 0.5) - 30) < 0.05);
});

test("Issue #98: splitCameraClipAnimation preserves cubic-bezier (with overshoot) and steps(...) across split boundary", () => {
  const bezierCam = makeCameraClip("cam_split_bz", "t_cam", {
    duration: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0, camZ: -20, rotateY: 0 },
    keyframes: [
      {
        id: "ck_bz",
        timeMs: 2000,
        properties: { camX: 30, camZ: 20, rotateY: 60 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.4, 0.4, 1)"
      }
    ]
  });
  const splitBz = splitCameraClipAnimation(bezierCam, 700);
  assert.notEqual(splitBz.leftKeyframes.at(-1)?.easing, "cubic-bezier(0.2, 1.4, 0.4, 1)");
  assert.notEqual(splitBz.rightKeyframes[0]?.easing, "cubic-bezier(0.2, 1.4, 0.4, 1)");
  const leftBz: TimelineCameraClip = { ...bezierCam, duration: 700, keyframes: splitBz.leftKeyframes };
  const rightBz: TimelineCameraClip = {
    ...bezierCam,
    id: "cam_split_bz_r",
    startTime: 700,
    duration: 1300,
    camera: splitBz.rightCamera,
    keyframes: splitBz.rightKeyframes,
    ...(splitBz.rightBaseKeyframeTimeMs ? { baseKeyframeTimeMs: splitBz.rightBaseKeyframeTimeMs } : {})
  };
  for (const t of [0, 150, 400, 699, 700, 701, 1000, 1400, 1800, 2000]) {
    const orig = getEffectiveCameraTransformAtTime(bezierCam, t);
    const sub =
      t <= 700
        ? getEffectiveCameraTransformAtTime(leftBz, t)
        : getEffectiveCameraTransformAtTime(rightBz, t - 700);
    assert.ok(Math.abs(orig.camX - sub.camX) < 0.02, `camX mismatch at ${t}ms: orig=${orig.camX}, sub=${sub.camX}`);
    assert.ok(Math.abs(orig.camZ - sub.camZ) < 0.02, `camZ mismatch at ${t}ms: orig=${orig.camZ}, sub=${sub.camZ}`);
    assert.ok(Math.abs(orig.rotateY - sub.rotateY) < 0.05, `rotateY mismatch at ${t}ms`);
  }

  for (const easing of ["steps(4, end)", "steps(4, start)", "steps(4, jump-none)", "steps(4, jump-both)"]) {
    const stepsCam = makeCameraClip("cam_split_steps", "t_cam", {
      duration: 2000,
      camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
      keyframes: [
        {
          id: "ck_st",
          timeMs: 2000,
          properties: { camX: 40 },
          interpolation: "linear",
          easing
        }
      ]
    });
    const splitSt = splitCameraClipAnimation(stepsCam, 700);
    assert.ok(
      splitSt.leftKeyframes.every(kf => kf.interpolation === "step" && kf.easing === undefined),
      `[${easing}] left split keyframes should expand steps into discrete step keyframes`
    );
    assert.ok(
      splitSt.rightKeyframes.every(kf => kf.interpolation === "step" && kf.easing === undefined),
      `[${easing}] right split keyframes should expand steps into discrete step keyframes`
    );
    const leftSt: TimelineCameraClip = { ...stepsCam, duration: 700, keyframes: splitSt.leftKeyframes };
    const rightSt: TimelineCameraClip = {
      ...stepsCam,
      id: "cam_split_steps_r",
      startTime: 700,
      duration: 1300,
      camera: splitSt.rightCamera,
      keyframes: splitSt.rightKeyframes
    };
    for (const t of [0, 0.1, 240, 499.9, 500, 699.9, 700, 700.1, 999.9, 1000, 1499.9, 1500, 1999.9, 2000]) {
      const orig = getEffectiveCameraTransformAtTime(stepsCam, t);
      const sub =
        t <= 700
          ? getEffectiveCameraTransformAtTime(leftSt, t)
          : getEffectiveCameraTransformAtTime(rightSt, t - 700);
      assert.ok(
        Math.abs(orig.camX - sub.camX) < 1e-4,
        `[${easing}] split camX mismatch at ${t}ms: orig=${orig.camX}, sub=${sub.camX}`
      );
    }
  }
});

test("Issue #98: projectSchema validates camera keyframe interpolation and easing", () => {
  const buildCameraProject = (kfPatch: Record<string, unknown>) => ({
    version: PROJECT_VERSION,
    id: "proj_cam_easing",
    name: "Camera Easing",
    createdAt: 1,
    updatedAt: 1,
    canvas: REF,
    timeline: { duration: 4000 },
    assets: [],
    bins: [],
    tracks: [
      {
        id: "host",
        name: "Host",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [],
        subTracks: [
          {
            id: "cam_sub",
            kind: "camera",
            name: "Cam",
            visible: true,
            locked: false,
            clips: [
              {
                kind: "camera",
                id: "cam_1",
                trackId: "cam_sub",
                startTime: 0,
                duration: 2000,
                camera: { ...DEFAULT_CAMERA_TRANSFORM },
                keyframes: [
                  {
                    id: "ckf_1",
                    timeMs: 2000,
                    properties: { camX: 20 },
                    ...kfPatch
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  });

  for (const valid of [
    { interpolation: "linear", easing: "ease-out" },
    { interpolation: "linear", easing: "cubic-bezier(0.2, 1.4, 0.4, 1)" },
    { interpolation: "linear", easing: "steps(4, end)" },
    { interpolation: "step" }
  ]) {
    const normalized = normalizeProjectData(buildCameraProject(valid));
    assert.equal(normalized.version, PROJECT_VERSION);
  }

  for (const invalid of [
    { interpolation: "bezier" },
    { interpolation: "linear", easing: "" },
    { interpolation: "linear", easing: "invalid-curve" },
    { interpolation: "linear", easing: "cubic-bezier(1.5, 0, 0.5, 1)" },
    { interpolation: "linear", easing: "steps(1, jump-none)" },
    { interpolation: "linear", easing: 42 }
  ]) {
    assert.throws(
      () => normalizeProjectData(buildCameraProject(invalid)),
      (err: unknown) => err instanceof AppError && err.code === "INVALID_PROJECT_SCHEMA",
      `Expected INVALID_PROJECT_SCHEMA for camera keyframe ${JSON.stringify(invalid)}`
    );
  }
});

test("Issue #98: splitting camera clip before a later baseKeyframeTimeMs preserves base pose and curve/steps continuity", () => {
  // 1. Shifted baseKeyframeTimeMs = 2000 with pre-base cubic-bezier overshoot keyframe + post-base keyframe
  const shiftedBezierCam = makeCameraClip("cam_shift_bz", "t_cam", {
    duration: 3000,
    baseKeyframeTimeMs: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 60, camZ: 20 },
    keyframes: [
      {
        id: "ck_pre1",
        timeMs: 200,
        properties: { camX: 0, camZ: -20 },
        interpolation: "linear"
      },
      {
        id: "ck_pre2",
        timeMs: 1200,
        properties: { camX: 30, camZ: 10 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.4, 0.4, 1)"
      },
      {
        id: "ck_post",
        timeMs: 2800,
        properties: { camX: 90, camZ: 40 },
        interpolation: "linear",
        easing: "ease-in-out"
      }
    ]
  });

  for (const splitAt of [700, 1200, 1600]) {
    const splitRes = splitCameraClipAnimation(shiftedBezierCam, splitAt);
    const leftCam: TimelineCameraClip = {
      ...shiftedBezierCam,
      duration: splitAt,
      keyframes: splitRes.leftKeyframes
    };
    const rightCam: TimelineCameraClip = {
      ...shiftedBezierCam,
      id: `cam_shift_bz_r_${splitAt}`,
      startTime: splitAt,
      duration: 3000 - splitAt,
      camera: splitRes.rightCamera,
      keyframes: splitRes.rightKeyframes,
      ...(splitRes.rightBaseKeyframeTimeMs ? { baseKeyframeTimeMs: splitRes.rightBaseKeyframeTimeMs } : {})
    };
    for (const t of [0, 200, 450, 700, 950, 1200, 1600, 2000, 2400, 2800, 3000]) {
      const orig = getEffectiveCameraTransformAtTime(shiftedBezierCam, t);
      const sub =
        t <= splitAt
          ? getEffectiveCameraTransformAtTime(leftCam, t)
          : getEffectiveCameraTransformAtTime(rightCam, t - splitAt);
      assert.ok(
        Math.abs(orig.camX - sub.camX) < 0.02,
        `[split@${splitAt}] camX mismatch at ${t}ms: orig=${orig.camX}, sub=${sub.camX}`
      );
      assert.ok(
        Math.abs(orig.camZ - sub.camZ) < 0.02,
        `[split@${splitAt}] camZ mismatch at ${t}ms: orig=${orig.camZ}, sub=${sub.camZ}`
      );
    }
  }

  // 2. Shifted baseKeyframeTimeMs = 2000 with pre-base steps(4, jump-both) split mid-steps at 700ms
  const shiftedStepsCam = makeCameraClip("cam_shift_steps", "t_cam", {
    duration: 2400,
    baseKeyframeTimeMs: 2000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 80 },
    keyframes: [
      {
        id: "ck_s0",
        timeMs: 200,
        properties: { camX: 0 },
        interpolation: "linear"
      },
      {
        id: "ck_s1",
        timeMs: 1200,
        properties: { camX: 40 },
        interpolation: "linear",
        easing: "steps(4, jump-both)"
      }
    ]
  });
  const splitSt = splitCameraClipAnimation(shiftedStepsCam, 700);
  const leftSt: TimelineCameraClip = { ...shiftedStepsCam, duration: 700, keyframes: splitSt.leftKeyframes };
  const rightSt: TimelineCameraClip = {
    ...shiftedStepsCam,
    id: "cam_shift_steps_r",
    startTime: 700,
    duration: 1700,
    camera: splitSt.rightCamera,
    keyframes: splitSt.rightKeyframes,
    ...(splitSt.rightBaseKeyframeTimeMs ? { baseKeyframeTimeMs: splitSt.rightBaseKeyframeTimeMs } : {})
  };
  for (const t of [0, 200, 200.1, 449.9, 450, 699.9, 700, 949.9, 950, 1199.9, 1200, 1600, 2000, 2300]) {
    const orig = getEffectiveCameraTransformAtTime(shiftedStepsCam, t);
    const sub =
      t <= 700
        ? getEffectiveCameraTransformAtTime(leftSt, t)
        : getEffectiveCameraTransformAtTime(rightSt, t - 700);
    assert.ok(
      Math.abs(orig.camX - sub.camX) < 1e-4,
      `[shifted steps] camX mismatch at ${t}ms: orig=${orig.camX}, sub=${sub.camX}`
    );
  }
});

test("Issue #98: bakeClipWithCamera handles 3-root S-wave cubic-bezier, steps jump-both/jump-none, and camZ overshoot behind camera", () => {
  const staticText = makeText("t_cam_wave", { content: "WAVE", x: "50%", y: "50%" });

  // 1. Symmetric S-wave cubic-bezier(0.2, 2, 0.8, -1) crosses y = 0.5 at x ≈ 0.08167, 0.5, 0.91833.
  // A clip spanning [163.3ms, 1836.7ms] has identical camera pose at start, midpoint, and end, yet swings widely inside!
  const waveCam = makeCameraClip("cam_wave", "t_cam", {
    startTime: 0,
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
    keyframes: [
      {
        id: "ck_wave",
        timeMs: 2000,
        properties: { camX: 40 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 2, 0.8, -1)"
      }
    ]
  });
  const subSpanClip = makeResourceClip("c_sub_wave", "t_host", staticText.id, {
    startTime: 163.3,
    duration: 1673.4,
    threeD: true,
    z: 0
  });
  const waveBas = compileTimelineToBas(
    [{ ...makeTrack("t_host", [subSpanClip]), subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [waveCam] }] }],
    [staticText],
    { reference: REF }
  );
  assert.doesNotThrow(() => parseBas(waveBas));
  // At timeline t = 500ms (0.5s), camX > 26 -> projected x < 24% (not flat 30%!)
  const xAt500 = basValueAt(waveBas, "obj_c_sub_wave", "x", 0.5);
  assert.ok(xAt500 < 25, `Expected S-wave camera swing x(0.5s) < 25%, got ${xAt500}%`);

  // 2. steps(4, jump-both) and steps(4, jump-none) + camZ overshoot past near-clip plane pass real parseBas
  for (const easing of ["steps(4, jump-both)", "steps(4, jump-none)"]) {
    const cam = makeCameraClip("cam_jump_modes", "t_cam", {
      duration: 2000,
      scope: "track",
      camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0 },
      keyframes: [{ id: "ck_jm", timeMs: 2000, properties: { camX: 40 }, interpolation: "linear", easing }]
    });
    const clip = makeResourceClip("c_jm", "t_host", staticText.id, { startTime: 0, duration: 2000, threeD: true, z: 0 });
    const bas = compileTimelineToBas(
      [{ ...makeTrack("t_host", [clip]), subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [cam] }] }],
      [staticText],
      { reference: REF }
    );
    assert.doesNotThrow(() => parseBas(bas));
  }

  // 3. camZ overshoot past z = 0 layer (behind camera near-clip -> visibility drops to 0 and returns)
  const dollyOvershootCam = makeCameraClip("cam_dolly_over", "t_cam", {
    duration: 2000,
    scope: "track",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: 0 },
    keyframes: [
      {
        id: "ck_dolly",
        timeMs: 2000,
        properties: { camZ: 85 },
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.6, 0.4, 1)"
      }
    ]
  });
  const nearClip = makeResourceClip("c_near_over", "t_host", staticText.id, {
    startTime: 0,
    duration: 2000,
    threeD: true,
    z: 0
  });
  const nearBas = compileTimelineToBas(
    [{ ...makeTrack("t_host", [nearClip]), subTracks: [{ ...makeTrack("t_cam", []), kind: "camera", clips: [dollyOvershootCam] }] }],
    [staticText],
    { reference: REF }
  );
  assert.doesNotThrow(() => parseBas(nearBas));
  assert.match(nearBas, /\balpha = 0\b/);
});
