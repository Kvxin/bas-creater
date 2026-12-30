import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { TimelineResourceClip } from "../src/types/timeline";
import { evaluateClipZAtTime, getEffectiveKeyframePropertiesAtTime } from "../src/core/keyframes";
import { compileTimelineToBas } from "../src/core/compiler";
import { convertParsedBas } from "../src/core/basImport";
import { parseBas } from "./helpers/basParser";
import { collectFollowSources, FOLLOW_PRESETS, mergeFollowPath, planFollowPath, vectorArcTables, type FollowPathOptions } from "../src/core/followPath";
import { EASING_PRESETS, evaluateEasing } from "../src/core/easing";
import type { PathDanmu, AnyDanmu } from "../src/types/danmu";
import { buildClipMotionPath } from "../src/core/motionPath";
import { buildInstance } from "../src/core/effects";
import fadeIn from "../src/effects/plugins/fade-in";

const preset = { kind: "orbit", anchor: "center", width: 200, height: 200, rotation: 0, turns: 1 } as const;
const options = { source: preset, segments: 24, autoOrient: true, offset: -90 };
const last = <T>(items: T[]) => items[items.length - 1]!;

test("#126 preserves every non-position property and identity when frames share a timestamp", () => {
  const clip = { ...target, keyframes: [
    { id: "a", timeMs: 2000, properties: { opacity: 0.4, x: "5%" } },
    { id: "b", timeMs: 2000, properties: { scale: 2, y: "25%" } }
  ] };
  const result = mergeFollowPath(clip, text, plan(options, clip));
  const both = result.keyframes.filter(k => k.timeMs === 2000);
  assert.deepEqual(both.map(k => k.id), ["a", "b"]);
  assert.equal(both[0]!.properties.opacity, 0.4);
  assert.equal(both[1]!.properties.scale, 2);
  assert.equal(both.filter(k => k.properties.x !== undefined).length, 1);
  const jump = { ...target, keyframes: [
    { id: "a", timeMs: 2000, properties: { x: "5%" } },
    { id: "b", timeMs: 2000, properties: { scale: 2 } }
  ] };
  const after = { ...jump, ...mergeFollowPath(jump, text, plan(options, jump)) };
  for (const t of [1999.9, 2000, 2000.1]) {
    assert.equal(getEffectiveKeyframePropertiesAtTime(text, after, t).scale, getEffectiveKeyframePropertiesAtTime(text, jump, t).scale);
  }
});

test("#126 dense generated batches keep frame identities distinct even with a repeated random suffix", context => {
  context.mock.method(Date, "now", () => 10);
  context.mock.method(Math, "random", () => 0.25);
  const result = mergeFollowPath(target, text, plan(options));
  assert.equal(new Set(result.keyframes.map(k => k.id)).size, 24);
});

function setup() {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const resource = useDanmuStore().add("text", { content: "Arrow", x: "10%", y: "20%", durationMs: 3000 });
  const track = timeline.tracks[0]!;
  timeline.addClip(resource, track.id, 0);
  const clip = track.clips[0] as TimelineResourceClip;
  return { timeline, clip, resource, track };
}

test("#126 orbit uses instance base + 24 editable frames, with continuous physical angles and real BAS round trip", () => {
  const { timeline, clip, resource } = setup();
  assert.equal(timeline.applyFollowPath(clip.id, options), true);
  assert.equal(resource.x, "10%");
  assert.equal(clip.overrides?.y, "50%");
  assert.equal(clip.keyframes?.length, 24);
  assert.ok(Math.abs(last(clip.keyframes!).properties.rotateZ! - 360) < 0.1);
  const result = convertParsedBas(parseBas(compileTimelineToBas(timeline.rootTracks, [resource])));
  assert.deepEqual(result.warnings, []);
  const imported = result.objects[0]!;
  const expected = [{ timeMs: 0, properties: clip.overrides! }, ...clip.keyframes!];
  assert.deepEqual(imported.keyframes.map(k => k.timeMs), expected.map(k => k.timeMs));
  for (const [i, { properties }] of expected.entries()) {
    const back = imported.keyframes[i]!.properties;
    for (const axis of ["x", "y", "rotateZ"] as const) {
      assert.ok(Math.abs(parseFloat(String(back[axis])) - parseFloat(String(properties[axis]))) < 0.001);
    }
  }
});

test("#126 generation respects locks, selection, empty input, parent space and window boundaries", () => {
  const { timeline, clip, track, resource } = setup();
  const outside = { id: "tail", timeMs: 3500, properties: { x: "5%" }, easing: "ease-out" };
  clip.keyframes = [
    { id: "mix", timeMs: 1500, properties: { x: "1%", scale: 2, color: 0x123456, opacity: 0.4, content: "Go" } },
    outside
  ];
  const saved = JSON.stringify(clip);
  track.locked = true;
  assert.equal(timeline.applyFollowPath(clip.id, options), false);
  track.locked = false;
  timeline.setSelectedClip(null);
  assert.equal(timeline.applyFollowPath(clip.id, options), false);
  timeline.setSelectedClip(clip.id);
  const path = { id: "p", type: "path", d: "M0 0Z" } as const;
  assert.equal(timeline.applyFollowPath(clip.id, { source: { kind: "path", path } }), false);
  assert.equal(JSON.stringify(clip), saved);
  clip.parentClipId = "parent";
  assert.equal(timeline.applyFollowPath(clip.id, { source: { kind: "path", path: { ...path, d: "M0 0H10" } } }), false);
  assert.equal(timeline.applyFollowPath(clip.id, options), false, "no canvas fallback for an unmeasured parent");
  timeline.parentReferenceSizes = { parent: { width: 400, height: 300 } };
  const before = getEffectiveKeyframePropertiesAtTime(resource, clip, 1000);
  assert.ok(timeline.applyFollowPath(clip.id, { ...options, startMs: 500, endMs: 2500 }));
  assert.equal(clip.keyframes![0]!.properties.x, "75%");
  assert.equal(clip.overrides, undefined);
  assert.deepEqual(last(clip.keyframes!), outside);
  const mix = clip.keyframes!.find(k => k.id === "mix")!.properties;
  assert.notEqual(mix.x, "1%");
  assert.deepEqual([mix.scale, mix.color, mix.opacity, mix.content], [2, 0x123456, 0.4, "Go"]);
  const after = getEffectiveKeyframePropertiesAtTime(resource, clip, 1000);
  assert.equal(after.scale, before.scale);
  assert.equal(after.opacity, before.opacity);
});

test("#126 inherited group and subtrack locks, multi-selection and scope cleanup", () => {
  const { timeline, clip, track } = setup();
  const sibling = { ...clip, id: "sibling", startTime: 3000 };
  track.clips.push(sibling);
  timeline.setSelectedClips([clip.id, sibling.id], clip.id);
  assert.equal(timeline.applyFollowPath(clip.id, options), false);
  track.subTracks = [{ id: "sub", name: "Cam", visible: true, locked: false, kind: "camera", clips: [
    { id: "cam", kind: "camera", trackId: "sub", startTime: 0, duration: 3000, scope: "track", camera: {} }
  ] }];
  timeline.rootTracks = [{ id: "outer", name: "outer", visible: true, locked: true, clips: [{ kind: "group", id: "group",
    trackId: "outer", startTime: 1000, duration: 6000, name: "group", tracks: [track] }] }];
  timeline.setSelectedClip("group");
  assert.equal(timeline.applyFollowPath("group", options), false);
  timeline.activeGroupPath = ["group"];
  timeline.setSelectedClip(clip.id);
  assert.equal(timeline.applyFollowPath(clip.id, options), false);
  timeline.rootTracks[0]!.locked = false;
  timeline.tracks[0]!.locked = true;
  assert.equal(timeline.applyFollowPath(clip.id, options), false);
  assert.equal(clip.keyframes?.length, 0);
  assert.equal(timeline.isTrackLocked("sub"), true);
  timeline.tracks[0]!.locked = false;
  timeline.setSelectedClip("cam");
  assert.equal(timeline.applyFollowPath("cam", options), false);
  timeline.setSelectedClip(clip.id);
  assert.ok(timeline.applyFollowPath(clip.id, options));
  assert.equal(clip.keyframes?.length, 24);
  assert.equal(sibling.keyframes?.length, 0);
  timeline.followPreview = { clipId: clip.id, reference: ref, points: [] };
  timeline.navigateToGroup(0);
  assert.equal(timeline.followPreview, null);
});

const ref = { width: 1920, height: 1080 };
const text: AnyDanmu = { type: "text", id: "dm", x: "10%", y: "15%", content: "test" };
const target: TimelineResourceClip = { kind: "resource", id: "clip_abc", trackId: "t", resourceId: text.id, startTime: 0, duration: 4000 };
const path = (d: string, props: Partial<PathDanmu> = {}): PathDanmu => ({ id: "line", type: "path", d, ...props });
const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} ±${eps}`);
function plan(args: FollowPathOptions, clip = target, resource = text) {
  const result = planFollowPath(clip, resource, ref, args);
  if (typeof result === "string") assert.fail(result);
  return result;
}

test("#126 arc length of nonuniform, reflected, elliptic and closed curves; exact corners and subpath indices", () => {
  for (const d of ["M0 0H200", "M0 0C0 0 0 0 200 0", "M0 0C0 60 100 60 100 0S200 -60 200 0",
    "M0 0Q50 60 100 0T200 0", "M0 0A130 90 32 0 1 200 0"]) {
    const table = vectorArcTables(path(d), ref)[0]!;
    const samples = Array.from({ length: 101 }, (_, i) => table.sample(i / 100));
    near(samples[0]!.x, 0);
    near(last(samples).x, 200);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      near(Math.hypot(a.x - b.x, a.y - b.y), table.length / 100, 0.015);
      near(Math.hypot(a.dxPx, a.dyPx), 1, 1e-10);
    }
  }
  const tables = vectorArcTables(path("M0 0L0 0Z M0 0h100v100h-100z m10 20l30 40"), ref);
  assert.deepEqual(tables.map(t => [t.index, t.length]), [[1, 400], [2, 50]]);
  const square = tables[0]!;
  near(square.sample(0.875).y, 50);
  near(square.sample(0.875).dyPx, -1);
  near(square.sample(0.125).angle, 0);
  near(square.sample(0.375).angle, 90);
  near(tables[1]!.sample(0.5).x, 25);
});

test("#126 uses physical tangents and the rendered xMidYMid meet projection, including fallback and letterboxing", () => {
  for (const width of ["25%", "480px", 480]) {
    const source = path("M10 20L110 120", { viewBox: "10 20 100 100", x: "25%", y: "10%", width, height: "25%", scale: 2 });
    const [a, b] = plan({ source: { kind: "path", path: source }, autoOrient: true, offset: -90 }).points;
    near(a!.x, 690); near(a!.y, 108); near(b!.x, 1230); near(b!.y, 648);
    near(a!.rotateZ!, -45);
  }
  const vb = { viewBox: "0 0 120.9 60", scale: 1.5 };
  for (const [props, endpoint] of [[vb, 180], [{ ...vb, height: 120 }, 362.7], [{ scale: 2 }, 241.8]] as const) {
    near(vectorArcTables(path("M0 0H120.9", props), ref)[0]!.sample(1).x, endpoint);
  }
});

test("#126 nested hidden instance overrides, selectable subpaths, percent-only output and Bezier BAS reimport", () => {
  const asset = path("M0 0H30");
  const instance = { ...target, id: "clip_p", resourceId: asset.id, overrides: {
    x: "20%", y: "30%", width: "25%", viewBox: "0 0 100 100", d: "M5 5Z M0 0C0 100 100 100 100 0 M0 0V20"
  } };
  const track = { id: "t", name: "t", locked: false, visible: false, clips: [instance] };
  const sources = collectFollowSources([{ ...track, clips: [{ kind: "group", id: "g", name: "g", trackId: "t",
    startTime: 0, duration: 4000, tracks: [track] }] }], [text, asset]);
  assert.equal(sources.length, 2);
  assert.equal(last(plan({ source: sources[1]! }).points).x, 30);
  const source = sources[0]!;
  assert.equal(last(plan({ source: { ...source, subpathIndex: 2 } }).points).y, 420);
  const route = plan({ source, segments: 20, autoOrient: true });
  near(route.points[10]!.x, 624); near(route.points[10]!.y, 684);
  const result = mergeFollowPath(target, text, route);
  const imported = convertParsedBas(parseBas(compileTimelineToBas([{ ...track, visible: true,
    clips: [{ ...target, ...result }] }], [text])));
  assert.deepEqual(imported.warnings, []);
  const frames = imported.objects[0]!.keyframes;
  assert.deepEqual(frames.map(k => k.timeMs), route.points.map(p => p.timeMs));
  for (const [i, { properties: p }] of frames.entries()) {
    assert.match(String(p.x), /%$/); assert.match(String(p.y), /%$/);
    near(parseFloat(String(p.x)) * 19.2, route.points[i]!.x, 0.011);
    near(parseFloat(String(p.y)) * 10.8, route.points[i]!.y, 0.006);
    near(p.rotateZ!, route.points[i]!.rotateZ!, 0.001);
  }
});

test("#126 fixed and adaptive profiles use global easing, reverse, partial arc and a custom local window", () => {
  const source = { kind: "path", path: path("M0 0L1000 0") } as const;
  for (const easing of EASING_PRESETS) {
    for (const segments of [undefined, 4, 60]) {
      const route = plan({ source, easing, segments, tolerance: 0.5, startMs: 1000, endMs: 3000, startProgress: 10,
        endProgress: 70, reverse: true, autoOrient: true });
      if (segments) assert.equal(route.points.length, segments + 1);
      else if (easing === "linear") assert.equal(route.points.length, 2);
      else assert.ok(route.points.length > 5);
      for (const p of route.points) {
        near(Math.abs(p.rotateZ!), 180);
        near(p.x, 700 - 600 * evaluateEasing(easing, (p.timeMs - 1000) / 2000));
      }
    }
  }
  const invalid = [{ startMs: 4000 }, { endMs: 4001 }, { endProgress: 0 }, { segments: 61 }, { startProgress: -1 },
    { endMs: 0.1, segments: 4 }, { tolerance: 0 }, { offset: NaN }];
  for (const opt of invalid) assert.equal(typeof planFollowPath(target, text, ref, { source, ...opt }), "string");
});

test("#126 blocks unrepresentable time, position and step densities before any write", () => {
  const source = { kind: "path", path: path("M0 0H0.0001") } as const;
  for (const args of [{ source }, { source: preset, endMs: 0.2 }, { source: preset, startMs: -0.01 },
    { source: preset, endMs: 4000.01 }, { source: preset, offset: 1e25, autoOrient: true }]) {
    assert.equal(typeof planFollowPath(target, text, ref, args), "string", JSON.stringify(args));
  }
  const clip = { ...target, keyframes: [{ id: "big", timeMs: 3000, properties: { scale: 2 }, easing: "steps(1000000000)" }] };
  assert.equal(planFollowPath(clip, text, ref, options), "precision");
});

test("#126 a partial window preserves incoming step and Bezier timing before its first waypoint", () => {
  for (const timing of [{ interpolation: "step" } as const, { easing: "ease-in" }]) {
    const clip = { ...target, keyframes: [{ id: "first", timeMs: 1000, properties: { scale: 3 }, ...timing }] };
    const route = plan({ ...options, startMs: 1000 }, clip);
    const after = { ...clip, ...mergeFollowPath(clip, text, route) };
    near(getEffectiveKeyframePropertiesAtTime(text, after, 500).scale!, getEffectiveKeyframePropertiesAtTime(text, clip, 500).scale!);
  }
  const clip = { ...target, keyframes: [{ id: "a", timeMs: 2000, properties: { scale: 2 }, easing: "ease" }] };
  const route = plan({ ...options, startMs: 1000 }, clip);
  const after = { ...clip, ...mergeFollowPath(clip, text, route) };
  near(getEffectiveKeyframePropertiesAtTime(text, after, 500).scale!, getEffectiveKeyframePropertiesAtTime(text, clip, 500).scale!);
});

test("#126 preserves the first held properties and depth before a shifted base frame", () => {
  const clip: TimelineResourceClip = { ...target, baseKeyframeTimeMs: 2000, threeD: true, z: 40,
    keyframes: [{ id: "first", timeMs: 1000, properties: { opacity: 0.2, scale: 3, content: "early", z: 200 } }]
  };
  const result = { ...clip, ...mergeFollowPath(clip, text, plan({ ...options, segments: 8 }, clip)) };
  for (const ms of [0, 500, 1000, 1250, 1500, 1750, 2000]) {
    const before = getEffectiveKeyframePropertiesAtTime(text, clip, ms);
    const after = getEffectiveKeyframePropertiesAtTime(text, result, ms);
    for (const key of ["opacity", "scale", "content"] as const) assert.equal(after[key], before[key], `${key} at ${ms}`);
    assert.equal(evaluateClipZAtTime(result, ms), evaluateClipZAtTime(clip, ms), `z at ${ms}`);
  }
});

test("#126 all rotated presets start at the evaluated clip position, continuous angles on loops, dynamic rotation support", () => {
  const moving = { ...target, keyframes: [{ id: "a", timeMs: 2000, properties: { x: "50%", y: "55%" } }] };
  for (const kind of FOLLOW_PRESETS) {
    const source = { ...preset, kind, anchor: "current", turns: 2, rotation: 65 } as const;
    const route = plan({ source, startMs: 1000, reverse: true, autoOrient: true, offset: 180 }, moving);
    const first = route.points[0]!;
    near(first.x, 576); near(first.y, 378);
    for (let i = 1; i < route.points.length; i++) {
      assert.ok(Math.abs(route.points[i]!.rotateZ! - route.points[i - 1]!.rotateZ!) < 180);
    }
    if (kind === "orbit") near(last(route.points).rotateZ! - first.rotateZ!, -720);
    if (kind === "figure8") near(last(route.points).rotateZ! - first.rotateZ!, 0);
    for (const type of ["button", "path"] as const) {
      const plain = plan({ source, autoOrient: true }, target, { type, id: "dm" });
      assert.ok(plain.points.every(p => p.rotateZ === undefined));
    }
  }
});

test("#126 refines several figure-eight turns when a rounded midpoint still exceeds the tolerance", () => {
  const source = { ...preset, kind: "figure8", width: 273, height: 379, turns: 3, rotation: -115 } as const;
  const route = plan({ source, autoOrient: true, tolerance: 0.75, easing: "ease-in-out" }, { ...target, duration: 2564 });
  assert.ok(route.points.length > 24);
  near(last(route.points).rotateZ!, route.points[0]!.rotateZ!);
});

test("#126 keeps non-position channels, holds, effects and signed trim base, including dense speed dots", () => {
  const clip: TimelineResourceClip = { ...target, baseKeyframeTimeMs: -100, overrides: { x: "5%", rotateZ: -10 },
    keyframes: [
      { id: "pre", timeMs: -50, properties: { x: "30%" } },
      { id: "curved", timeMs: 1500, properties: { scale: 2, opacity: 0.25, rotateZ: 15 }, easing: "ease" },
      { id: "jump", timeMs: 1800, properties: { opacity: 1, content: "new", fontSize: 50 }, interpolation: "step" },
      { id: "steps", timeMs: 3000, properties: { scale: 1 }, easing: "steps(4, end)" }
    ], effects: [buildInstance(fadeIn, "text", { percent: 25 }, { span: [0, 500] })] };
  const saved = structuredClone(clip);
  const route = plan({ source: preset, segments: 60 }, clip);
  const result = { ...clip, ...mergeFollowPath(clip, text, route) };
  assert.deepEqual(result.overrides, clip.overrides);
  assert.deepEqual(result.keyframes[0], clip.keyframes![0]);
  assert.deepEqual(clip, saved);
  assert.deepEqual(result.effects, saved.effects);
  const code = compileTimelineToBas([{ id: "t", name: "t", visible: true, locked: false, clips: [result] }], [text], { reference: ref });
  assert.equal(parseBas(code).defs.length, 1);
  for (const ms of [0, 150, 410, 1312, 1799.9, 1800, 2099.9, 2100, 2999.9, 3000]) {
    const before = getEffectiveKeyframePropertiesAtTime(text, clip, ms);
    const after = getEffectiveKeyframePropertiesAtTime(text, result, ms);
    for (const key of ["scale", "rotateZ", "opacity"] as const) near(after[key]!, before[key]!, key === "rotateZ" ? 0.1 : 0.005);
    for (const key of ["fontSize", "content"] as const) assert.equal(after[key], before[key]);
  }
  const dense = { ...target, ...mergeFollowPath(target, text, route) };
  assert.ok(buildClipMotionPath({ clip: dense, resource: text, reference: ref })!.speedDots.length > 0);
});
