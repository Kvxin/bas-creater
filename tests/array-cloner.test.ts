import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { useTimelineStore } from "../src/stores/timeline";
import { useDanmuStore } from "../src/stores/danmu";
import { useAssetsStore } from "../src/stores/assets";
import { normalizeProjectData, serializeProjectData } from "../src/core/projectSchema";
import { compileTimelineToBas } from "../src/core/compiler";
import { convertParsedBas } from "../src/core/basImport";
import { parseBas } from "./helpers/basParser";
import { arrayLayout, planArrayCloneClips, type ArrayCloneOptions } from "../src/core/arrayCloner";
import { buildCameraSceneContext, resolveActiveCameraForClipAtTime } from "../src/core/camera";
import { flattenTimelineClips } from "../src/core/timelineGroups";
import { buildInstance } from "../src/core/effects";
import fadeIn from "../src/effects/plugins/fade-in";
import { computePathBoundingBox, parseViewBox, rotateSvgPathGeometry } from "../src/core/svgPath";
import type { PathDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const base: TextDanmu = { type: "text", id: "asset", content: "a", x: "10%", y: "30%", scale: 2, rotateZ: 5 };
const source: TimelineResourceClip = {
  kind: "resource", id: "original", trackId: "track", startTime: 100, duration: 2000, resourceId: base.id,
  parentClipId: "outer", overrides: { x: "20%", opacity: 0.8 }, z: 7,
  keyframes: [
    { id: "first", timeMs: 500, properties: { x: "25%", y: "50%", z: 5, rotateZ: 60, scale: 3, opacity: 0.25 }, easing: "ease-in" },
    { id: "last", timeMs: 1500, properties: { x: "55%" } }
  ],
  effects: [buildInstance(fadeIn, "text", { percent: 25 }, { span: [0, 500] })]
};
const reference = { width: 800, height: 450 };
const trackFor = (clip: TimelineResourceClip): TimelineTrack => ({
  id: clip.trackId, name: "Test", type: "danmu", visible: true, locked: false, muted: false, clips: [clip]
});
const near = (a: number, b: number, tolerance = 0.002) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);

test("#137 linear steps translate sparse motion, regenerate nested IDs and keep the master unchanged", () => {
  const before = structuredClone(source);
  const plan = planArrayCloneClips(source, base, {
    count: 999, dxPercent: 5, dyPercent: -2, dz: 8, rotateZStep: 15, scaleStep: 0.25, opacityStep: -0.2, staggerMs: 10.5
  })!;
  assert.equal(plan.clips.length, 64);
  const ids = plan.clips.flatMap(c => [c.id, c.trackId, ...c.keyframes!.map(k => k.id), c.effects![0]!.id]);
  assert.equal(new Set(ids).size, 64 * 5);
  assert.ok(ids.every(id => /^(track|clip|kf|fx)_[a-z0-9]{7}$/.test(id)));
  assert.ok(plan.clips.every(c => c.resourceId === base.id && !c.parentClipId && c.threeD));
  const c = plan.clips[2]!;
  assert.equal(c.startTime, 121);
  assert.equal(c.z, 23);
  assert.deepEqual(c.overrides, { x: "30%", y: "26%", rotateZ: 35, opacity: 0.4, scale: 3 });
  assert.deepEqual(c.keyframes![0]!.properties, { x: "35%", y: "46%", z: 21, rotateZ: 90, scale: 4.5, opacity: 0 });
  assert.deepEqual(c.keyframes![1]!.properties, { x: "65%" });
  assert.equal(c.keyframes![0]!.easing, "ease-in");
  assert.equal(plan.clips[63]!.overrides!.opacity, 0);
  assert.deepEqual(source, before);
  const other = planArrayCloneClips(source, base, { scaleStep: -2, opacityStep: 1, count: 1 })!;
  assert.equal(other.clips.length, 2);
  assert.ok(other.clips[1]!.overrides!.scale! > 0);
  assert.equal(other.clips[1]!.overrides!.opacity, 1);
  assert.equal(planArrayCloneClips(source, base, { count: NaN }), null);
  assert.equal(planArrayCloneClips(source, base, { staggerMs: -1 }), null);
});

test("#137 full rings are circular on both canvases, open sectors include both ends, buttons ignore orientation", () => {
  const params = { mode: "radial", count: 12, startAngleDeg: 0, orientation: "tangent", rotationOffsetDeg: 5 } as const;
  for (const ref of [reference, { width: 1080, height: 1920 }]) {
    const { points, clips } = planArrayCloneClips(source, base, params, ref)!;
    assert.equal(new Set(points.map(p => `${p.x}/${p.y}`)).size, 12);
    for (const [i, p] of points.entries()) {
      near(Math.hypot((p.x - 50) * ref.width / 100, (p.y - 50) * ref.height / 100), ref.width / 5, 1e-8);
      assert.equal(clips[i]!.overrides!.rotateZ, i * 30 + 100);
    }
  }
  const sector = planArrayCloneClips(source, base, { ...params, count: 3, sweepAngleDeg: 180, orientation: "radial" })!;
  assert.deepEqual(sector.clips.map(c => c.overrides!.x), ["70%", "50%", "30%"]);
  assert.deepEqual(sector.clips.map(c => c.overrides!.rotateZ), [10, 100, 190]);
  assert.equal(arrayLayout(source, base, { ...params, correctAspect: false })!.points[3]!.y, 70);
  const button = { type: "button", id: base.id, text: "Jump", target: { seek: { timeMs: 200 } } } as const;
  const copies = planArrayCloneClips({ ...source, keyframes: [], effects: [] }, button, params)!.clips;
  assert.ok(copies.every(c => c.overrides!.rotateZ === undefined));
  assert.equal(convertParsedBas(parseBas(compileTimelineToBas(copies.map(trackFor), [button]))).objects.length, 12);
});

test("#137 uncorrected ellipse uses the actual pixel tangent, including reverse sectors", () => {
  const ring = { mode: "radial", count: 4, startAngleDeg: 45, correctAspect: false } as const;
  const theta = Math.atan2(450, 800) * 180 / Math.PI;
  for (const [orientation, sweepAngleDeg, expected] of [
    ["radial", 360, theta], ["tangent", 360, 180 - theta], ["tangent", -180, -theta]
  ] as const) {
    const points = arrayLayout(source, base, { ...ring, orientation, sweepAngleDeg })!.points;
    near(points[0]!.angle, expected);
  }
});

test("#137 centered grids use four stable stagger orders and a rectangular safety limit", () => {
  const cases = {
    row: [0,1,2,3,4,5,6,7,8,9,10,11], col: [0,3,6,9,1,4,7,10,2,5,8,11],
    diagonal: [0,1,2,3,1,2,3,4,2,3,4,5], centerOut: [3,1,1,3,2,0,0,2,3,1,1,3]
  };
  for (const order of Object.keys(cases) as ArrayCloneOptions["order"][]) {
    const { clips } = planArrayCloneClips(source, base, { mode: "grid", centered: true, staggerMs: 20, order })!;
    assert.deepEqual(clips.map(c => (c.startTime - source.startTime) / 20), cases[order]);
    assert.equal(clips[0]!.overrides!.x, "5%");
    assert.equal(clips[0]!.overrides!.y, "15%");
    assert.equal(clips[11]!.overrides!.x, "35%");
    assert.equal(clips[11]!.overrides!.y, "45%");
  }
  assert.equal(arrayLayout(source, base, { mode: "grid", rows: 100, cols: 8 })!.points.length, 64);
});

const rectangle = "M0 0 H80 V40 H0 Z";
const curve = "M0 20 A40 20 0 0 1 80 20 C80 40 20 40 0 20 Z";
test("#137 rotating a diametric arc keeps its exact ellipse instead of shrinking the two halves", () => {
  const path: PathDanmu = { id: "ellipse", type: "path", viewBox: "0 0 80 40", d: "M0 20 A40 20 0 0 1 80 20 A40 20 0 0 1 0 20Z" };
  for (const angle of [45, 30, 135, -60]) {
    const result = rotateSvgPathGeometry(path, angle)!;
    const { width, height } = computePathBoundingBox(result.overrides.d!)!;
    const rad = angle * Math.PI / 180;
    near(width, 2 * Math.hypot(40 * Math.cos(rad), 20 * Math.sin(rad)));
    near(height, 2 * Math.hypot(40 * Math.sin(rad), 20 * Math.cos(rad)));
  }
});
test("#137 arbitrary SVG rotations preserve the original screen pivot and size, including arcs and cubic curves", () => {
  for (const angle of [30, 45, 135, -60]) for (const d of [rectangle, curve]) {
    for (const size of [{ width: "20%", height: "20%" }, { width: 160, height: 90 }, { width: 160 }, { height: 80 }, {}]) {
      const path: PathDanmu = { type: "path", id: "p", d, viewBox: "0  0,80 40", ...size };
      const { overrides, offsetX, offsetY, widthScale, heightScale } = rotateSvgPathGeometry(path, angle)!;
      const [x, y, w, h] = parseViewBox(overrides.viewBox)!;
      assert.equal(overrides.viewBox, [x,y,w,h].join(" "));
      assert.ok(w >= 1);
      const bounds = computePathBoundingBox(overrides.d!)!;
      near(bounds.minX, x); near(bounds.minY, y); near(bounds.width, w); near(bounds.height, h);
      if (d === curve) assert.match(overrides.d!, /A.*C/);
      if (d === rectangle) {
        const theta = angle * Math.PI / 180;
        near(w, Math.abs(80 * Math.cos(theta)) + Math.abs(40 * Math.sin(theta)));
        near(h, Math.abs(80 * Math.sin(theta)) + Math.abs(40 * Math.cos(theta)));
      }
      const oldW = Object.keys(size).length ? 160 : 80;
      const oldH = size.height && size.width ? 90 : oldW / 2;
      const px = (n: PathDanmu["width"], side: number) => typeof n === "string" ? parseFloat(n) / 100 * side : n!;
      near(px(overrides.width, 800), oldW * widthScale);
      near(px(overrides.height, 450), oldH * heightScale);
      near(offsetX + oldW * widthScale / 2 + (40 - x - w / 2) * oldW / 80, oldW / 2);
      near(offsetY + oldH * heightScale / 2 + (20 - y - h / 2) * oldW / 80, oldH / 2);
      const clip: TimelineResourceClip = { ...source, resourceId: path.id, overrides, parentClipId: undefined, keyframes: [], effects: [] };
      assert.equal(convertParsedBas(parseBas(compileTimelineToBas([trackFor(clip)], [path]))).objects.length, 1);
    }
  }
});

test("#137 path instances bake tangent orientation and translate position keyframes including sub-pixel paths", () => {
  const path: PathDanmu = { id: base.id, type: "path", d: rectangle, viewBox: "0 0 80 40", scale: 2 };
  const clip = { ...source, effects: [], keyframes: [{ id: "k", timeMs: 100, properties: { x: "25%", y: "40%" } }] };
  const { clips } = planArrayCloneClips(clip, path, { mode: "radial", count: 4, startAngleDeg: 0, orientation: "tangent" })!;
  const first = clips[0]!;
  const baked = first.overrides as Partial<PathDanmu>;
  assert.equal(baked.viewBox, "20 -20 40 80");
  assert.equal(baked.x, "75%");
  assert.equal(first.keyframes![0]!.properties.x, "80%");
  assert.equal(baked.rotateZ, undefined);
  assert.equal(convertParsedBas(parseBas(compileTimelineToBas(clips.map(trackFor), [path]))).objects.length, 4);
  const thin = rotateSvgPathGeometry({ ...path, d: "M0 0 H20 V0.2 H0 Z", borderWidth: 0.01 }, 90)!;
  assert.ok(parseViewBox(thin.overrides.viewBox)![2] >= 1);
  assert.ok(thin.overrides.borderWidth! > 0.01);
  const noBox = rotateSvgPathGeometry({ ...path, viewBox: undefined, d: "M10 10 H90 V50 H10 Z" }, 90)!;
  near(noBox.offsetX, 30); near(noBox.offsetY, -10);
  assert.equal(planArrayCloneClips(clip, { ...path, d: "bad" }, { rotateZStep: 45 }), null);
});

test("#137 all layouts compile and reimport with an active camera, including nested target references", () => {
  for (const mode of ["linear", "radial", "grid"] as const) for (const wrapInGroup of [true, false]) {
    const { timeline, track, clip, resource } = setup();
    clip.keyframes = [{ id: "end", timeMs: 1800, properties: { x: "40%", z: 10 } }];
    const camera = timeline.addCameraClip({ trackId: track.id, startTime: 0, duration: 4000, scope: "targets", targetClipIds: [clip.id] })!;
    timeline.setSelectedClip(clip.id);
    assert.ok(timeline.cloneClipAsArray(clip.id, { mode, wrapInGroup, dz: 5, staggerMs: 50 }));
    const scene = buildCameraSceneContext(timeline.rootTracks);
    const copies = flattenTimelineClips(timeline.rootTracks);
    assert.equal(copies.length, mode === "grid" ? 12 : 6);
    for (const c of copies) assert.equal(resolveActiveCameraForClipAtTime(scene, c.id, 1200).cameraClipId, camera.id);
    const diagnostics: string[] = [];
    const bas = compileTimelineToBas(timeline.rootTracks, [resource], { onDiagnostic: d => diagnostics.push(d.message) });
    assert.deepEqual(diagnostics, []);
    assert.doesNotMatch(bas, /obj_encoded_/);
    const imported = convertParsedBas(parseBas(bas));
    assert.equal(imported.objects.length, copies.length);
    assert.deepEqual(imported.warnings, []);
  }
});

test("#137 scope, selection, audio and locks are checked at commit, including inside a group", () => {
  const { timeline, clip, track } = setup();
  const blocked = (c: string) => {
    const before = JSON.stringify(timeline.rootTracks);
    assert.equal(timeline.cloneClipAsArray(c, {}), false);
    assert.equal(JSON.stringify(timeline.rootTracks), before);
  };
  track.locked = true;
  blocked(clip.id);
  track.locked = false;
  track.type = "audio";
  blocked(clip.id);
  track.type = "danmu";
  timeline.setSelectedClip(null);
  blocked(clip.id);
  timeline.setSelectedClip(clip.id);
  assert.ok(timeline.cloneClipAsArray(clip.id, { count: 2 }));
  const group = track.clips[0]!;
  assert.ok(group.kind === "group");
  blocked(group.id);
  timeline.enterGroup(group.id);
  const ids = group.tracks.map(t => t.clips[0]!.id);
  timeline.setSelectedClips(ids);
  blocked(ids[0]!);
  timeline.setSelectedClip(ids[0]!);
  track.locked = true;
  blocked(ids[0]!);
  track.locked = false;
  assert.ok(timeline.cloneClipAsArray(ids[0]!, { count: 3, staggerMs: 250 }));
  assert.equal(group.duration, 2500);
});

test("#137 stagger overflow uses a free track, preserving children and camera coverage across V7 reload", () => {
  const { timeline, track, resource, clip } = setup();
  clip.threeD = true;
  timeline.addClip(resource, track.id, 2500);
  const childTrackId = timeline.addTrack("child", "danmu")!;
  timeline.addClip(resource, childTrackId, 600);
  const childTrack = timeline.tracks.find(item => item.id === childTrackId)!;
  const child = childTrack.clips[0]!;
  assert.ok(child.kind === "resource");
  child.parentClipId = clip.id;
  child.duration = 1200;
  const camera = timeline.addCameraClip({ trackId: track.id, scope: "track", startTime: 0, duration: 8000 })!;
  timeline.setSelectedClip(clip.id);
  const options = { count: 64, dxPercent: 1, staggerMs: 20, dz: 0.5 };
  for (const dependent of [track.subTracks![0]!, childTrack]) {
    dependent.locked = true;
    const before = JSON.stringify(timeline.rootTracks);
    assert.equal(timeline.cloneClipAsArray(clip.id, options), false);
    assert.equal(JSON.stringify(timeline.rootTracks), before);
    dependent.locked = false;
  }
  assert.equal(timeline.cloneClipAsArray(clip.id, options), true);
  assert.deepEqual(track.clips.map(c => c.startTime), [2500]);
  const snapshot = normalizeProjectData({
    id: "array", name: "array", version: 7, createdAt: 1, updatedAt: 2,
    tracks: timeline.rootTracks, assets: useAssetsStore().assets, bins: useAssetsStore().bins, canvas: reference
  });
  const restored = normalizeProjectData(JSON.parse(JSON.stringify(serializeProjectData(snapshot))));
  const group = restored.tracks.flatMap(t => t.clips).find(c => c.kind === "group")!;
  const copies = flattenTimelineClips(group.tracks);
  assert.equal(copies.length, 64);
  assert.equal(child.parentClipId, copies[0]!.id);
  const scene = buildCameraSceneContext(restored.tracks);
  for (const c of copies) assert.equal(resolveActiveCameraForClipAtTime(scene, c.id, 1900).cameraClipId, camera.id);
  assert.equal(restored.assets.length, 1);
  const code = compileTimelineToBas(restored.tracks, restored.danmus);
  assert.equal(code, compileTimelineToBas(timeline.rootTracks, [resource]));
  assert.doesNotMatch(code, /obj_encoded_/);
  assert.ok(parseBas(code));
});

function setup() {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const resource = useDanmuStore().add("text", { content: "Star", x: "25%", y: "30%", durationMs: 2000 });
  const track = timeline.tracks[0]!;
  timeline.addClip(resource, track.id, 500);
  const clip = track.clips[0]!;
  assert.ok(clip.kind === "resource");
  timeline.setSelectedClip(clip.id);
  return { timeline, clip, track, resource };
}

for (const wrapInGroup of [true, false]) for (const keepSource of [true, false]) {
  test(`#137 group=${wrapInGroup}, keep=${keepSource}: one shared resource, local time and exact duration`, () => {
    const { timeline, clip, resource } = setup();
    assert.equal(timeline.cloneClipAsArray(clip.id, { mode: "linear", count: 4, staggerMs: 75, keepSource, wrapInGroup }), true);
    const clips = timeline.tracks.flatMap(t => t.clips);
    const generated = clips.filter(c => c.id !== clip.id);
    assert.equal(generated.length, wrapInGroup ? 1 : 4);
    assert.equal(clips.includes(clip), keepSource);
    const group = generated[0]!;
    const copies = group.kind === "group" ? group.tracks.flatMap(t => t.clips) : generated;
    assert.equal(group.startTime, 500);
    assert.equal(group.duration, wrapInGroup ? 2225 : 2000);
    assert.deepEqual(copies.map(c => c.startTime), [0, 75, 150, 225].map(ms => ms + (wrapInGroup ? 0 : 500)));
    assert.ok(copies.every(c => c.resourceId === resource.id));
    assert.equal(useDanmuStore().danmus.length, 1);
    assert.equal(timeline.duration, 2725);
    const parsed = convertParsedBas(parseBas(compileTimelineToBas(timeline.rootTracks, [resource])));
    assert.equal(parsed.objects.length, keepSource ? 5 : 4);
  });
}
