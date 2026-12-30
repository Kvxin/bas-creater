import assert from "node:assert/strict";
import test from "node:test";
import { drawDanmuItem } from "../src/utils/danmuFilmstripRenderer";
import { buildCameraSceneContext } from "../src/core/camera";
import { resolveGroupPreviewCompilation } from "../src/core/groupPreview";
import {
  buildOnionSkinScene,
  collectOnionSkinKeyframes,
  computeOnionSkinSamples,
  DEFAULT_ONION_SKIN,
  ONION_FRAME_STEPS,
  sampleOnionSkinFrames
} from "../src/core/onionSkin";
import type { TimelineCameraClip, TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import type { AnyDanmu } from "../src/types/danmu";

const enabled = { ...DEFAULT_ONION_SKIN, enabled: true };
const reference = { width: 800, height: 450 };
const resources = new Map<string, AnyDanmu>([
  ["text", { type: "text", id: "text", x: "50%", y: "50%", content: "A", zIndex: 2 }],
  ["button", { type: "button", id: "button", text: "B", zIndex: 3 }],
  ["path", { type: "path", id: "path", d: "M0 0H10V10Z", zIndex: 100 }]
]);
const clip = (id: string, patch: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  kind: "resource", id, trackId: "main", startTime: 0, duration: 2000, resourceId: "text", ...patch
});
const track = (clips: TimelineClip[], patch: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id: "main", name: "main", type: "danmu", visible: true, locked: false, clips, ...patch
});
function scene(tracks: TimelineTrack[], selection?: string[], disabled = false) {
  return buildOnionSkinScene(tracks, resources, buildCameraSceneContext(tracks, { disabled }),
    selection ? new Set(selection) : null);
}
function itemsAt(context: ReturnType<typeof scene>, timeMs: number) {
  return sampleOnionSkinFrames(context, [{ direction: "prev", timeMs, rank: 1, alpha: 0.38 }], reference)[0]!.items;
}

test("session defaults, exact frame grid, bounded slots and far-to-near falloff", () => {
  assert.deepEqual(DEFAULT_ONION_SKIN, {
    enabled: false, mode: "frames", scope: "selection", prevCount: 2, nextCount: 2,
    frameStep: 1, maxOpacity: 0.38, layerOrder: "below"
  });
  assert.deepEqual(computeOnionSkinSamples(DEFAULT_ONION_SKIN, 1000, 2000, 30), []);
  for (const fps of [24, 29.97, 30, 60]) {
    for (const frameStep of ONION_FRAME_STEPS) {
      const samples = computeOnionSkinSamples({ ...enabled, prevCount: 6, nextCount: 5, frameStep },
        Math.round(100 * 10000 / fps) / 10, 6000, fps);
      assert.equal(samples.length, 10);
      for (const [index, sample] of samples.entries()) {
        const rank = 5 - Math.floor(index / 2);
        const frame = 100 + (sample.direction === "prev" ? -1 : 1) * rank * frameStep;
        assert.equal(sample.timeMs, Math.round(frame * 10000 / fps) / 10);
        assert.equal(sample.rank, rank);
        assert.equal(sample.alpha, 0.38 * (1 - (rank - 1) / 5.6));
        if (index >= 2) assert.ok(sample.alpha > samples[index - 2]!.alpha);
      }
    }
  }
});

test("stepping between frames never clamps overshoots to a phantom boundary or repeats the playhead", () => {
  const times = (now: number, step: 1 | 2 | 3 | 5, end = 100) => computeOnionSkinSamples(
    { ...enabled, frameStep: step }, now, end, 30).map(s => s.timeMs).sort((a, b) => a - b);
  assert.deepEqual(times(0, 1), [33.3, 66.7]);
  assert.deepEqual(times(0.1, 1), [33.3, 66.7]);
  assert.deepEqual(times(0, 2, 65), []);
  assert.deepEqual(times(33.3, 2), [100]);
  assert.deepEqual(times(66.7, 2), [0]);
  assert.deepEqual(times(50, 1), [0, 33.3, 66.7, 100]);
  assert.deepEqual(times(50, 3), []);
  assert.deepEqual(times(100, 5), []);
  assert.deepEqual(computeOnionSkinSamples({ ...enabled, prevCount: 0, nextCount: 0 }, 50, 100, 30), []);
});

test("keyframe planning resolves active camera IDs without evaluating the entire curve at every candidate", () => {
  let reads = 0;
  const camera: TimelineCameraClip = {
    kind: "camera", id: "cam", trackId: "sub", startTime: 0, duration: 2000, camera: {},
    keyframes: Array.from({ length: 100 }, (_, i) => ({
      id: `k${i}`, timeMs: i + 1,
      get properties() { reads++; return { camX: i }; }
    }))
  };
  const context = scene([track([clip("a", { threeD: true })], {
    subTracks: [{ kind: "camera", id: "sub", name: "sub", clips: [camera], visible: true, locked: false }]
  })]);
  assert.equal(collectOnionSkinKeyframes(context).length, 101);
  assert.equal(reads, 0);
});

test("nested selection expands visible descendants once, respects solo, disabled ancestors, audio and exclusive ends", () => {
  const group: TimelineClip = {
    kind: "group", id: "outer", trackId: "main", startTime: 500, duration: 1500,
    tracks: [track([{
      kind: "group", id: "inner", trackId: "main", startTime: 200, duration: 1300,
      tracks: [track([clip("first", { duration: 300 }), clip("second", { startTime: 300, duration: 1000 }),
        clip("off", { disabled: true })], { solo: true, locked: true }),
      track([clip("muted")]), track([clip("hidden")], { visible: false, solo: true })]
    }])]
  };
  const tracks = [track([group, clip("sibling")]), track([clip("audio")], { type: "audio" })];
  const selected = scene(tracks, ["outer", "first"]);
  assert.deepEqual(collectOnionSkinKeyframes(selected), [700, 1000]);
  assert.deepEqual(itemsAt(selected, 699.9), []);
  assert.deepEqual(itemsAt(selected, 700).map(i => i.clipId), ["first"]);
  assert.deepEqual(itemsAt(selected, 1000).map(i => i.clipId), ["second"]);
  assert.deepEqual(itemsAt(selected, 2000), []);
  assert.deepEqual(itemsAt(scene(tracks, []), 750), []);
  assert.deepEqual(itemsAt(scene(tracks), 750).map(i => i.clipId), ["first", "sibling"]);
  group.disabled = true;
  assert.deepEqual(itemsAt(scene(tracks), 750).map(i => i.clipId), ["sibling"]);
});

test("decimal clip boundaries exclude the ending pose even when start + duration has a floating-point tail", () => {
  const cut = scene([track([
    clip("out", { startTime: 128.3, duration: 33.3, keyframes: [{ id: "last", timeMs: 33.3, properties: { scale: 2 } }] }),
    clip("in", { startTime: 161.6, baseKeyframeTimeMs: 20 })
  ])]);
  assert.deepEqual(itemsAt(cut, 161.5).map(i => i.clipId), ["out"]);
  assert.deepEqual(itemsAt(cut, 161.6).map(i => i.clipId), ["in"]);
  assert.deepEqual(collectOnionSkinKeyframes(cut), [128.3, 181.6]);
});

test("#134/#175: nested onion samples use the local frame grid and the root camera clock", () => {
  const pan: TimelineCameraClip = {
    kind: "camera", id: "pan", trackId: "cam", startTime: 10000, duration: 6000, scope: "composition", camera: {},
    keyframes: [{ id: "middle", timeMs: 2500, properties: { camX: 20 } }]
  };
  const tracks = [track([{
    kind: "group", id: "outer", trackId: "host", startTime: 10000, duration: 3500,
    tracks: [track([{
      kind: "group", id: "inner", trackId: "main", startTime: 1500, duration: 2000,
      tracks: [track([clip("title", { threeD: true })]),
        track([clip("child", { parentClipId: "parent", resourceId: "path" })], { id: "childTrack" })]
    }])]
  }], { id: "host" }), track([clip("parent", { startTime: 9000, duration: 5000, threeD: true,
    keyframes: [{ id: "scale", timeMs: 3000, properties: { scale: 2 } }] })], {
    id: "background", subTracks: [{ kind: "camera", id: "cam", name: "cam", clips: [pan], visible: true, locked: false }]
  })];
  const preview = (mode: "isolated" | "context", selected: string[] | null = null) => {
    const group = { path: ["outer", "inner"], mode };
    const scene = buildCameraSceneContext(resolveGroupPreviewCompilation(tracks, group).cameraTracks);
    return buildOnionSkinScene(tracks, resources, scene, selected && new Set(selected), group);
  };
  const isolated = preview("isolated");
  assert.deepEqual(collectOnionSkinKeyframes(isolated), [0, 1000]);
  const samples = computeOnionSkinSamples({ ...enabled, mode: "keyframes" }, 500, 2000, 30,
    collectOnionSkinKeyframes(isolated));
  assert.deepEqual(sampleOnionSkinFrames(isolated, samples, reference).map(frame =>
    [frame.timeMs, frame.items.map(item => [item.clipId, item.danmu.x])]),
    [[0, [["title", "38%"]]], [1000, [["title", "30%"]]]]);
  assert.deepEqual(itemsAt(isolated, 2000), []);
  const child = preview("context", ["child"]);
  assert.deepEqual(collectOnionSkinKeyframes(child), [0, 500, 1000]);
  assert.deepEqual(itemsAt(child, 1000).map(i => [i.clipId, i.parentChain[0]?.x]), [["child", "30%"]]);
  assert.deepEqual(itemsAt(preview("context"), 1000).map(i => i.clipId), ["title", "parent", "child"]);
  tracks[0]!.visible = false;
  assert.equal(itemsAt(preview("context", ["title"]), 1000)[0]?.danmu.x, "50%");
  tracks[0]!.clips[0]!.disabled = true;
  assert.deepEqual(itemsAt(preview("context"), 1000), []);
});

test("only the effective camera contributes keyframes; sparse channels, moved base, trims and repeated times", () => {
  const camera: TimelineCameraClip = {
    kind: "camera", trackId: "cam", id: "specific", startTime: 200, duration: 1200,
    scope: "targets", targetClipIds: ["root"], camera: { camX: 0 }, baseKeyframeTimeMs: 200,
    keyframes: [{ id: "pan", timeMs: 800, properties: { camX: 20 } }]
  };
  const root = clip("root", { threeD: true, baseKeyframeTimeMs: 300, keyframes: [
    { id: "trim", timeMs: -30, properties: { x: "50%" } },
    { id: "turn", timeMs: 600, properties: { rotateZ: 80 } },
    { id: "alpha", timeMs: 1000, properties: { opacity: 0.6 } },
    { id: "scale", timeMs: 1550, properties: { scale: 3 } },
    { id: "outside", timeMs: 2500, properties: { scale: 5 } }
  ] });
  const tracks = [track([root, clip("child", { parentClipId: "root", resourceId: "button", baseKeyframeTimeMs: 700 })], {
    subTracks: [{ kind: "camera", id: "cam", name: "cam", visible: true, locked: false, clips: [camera,
      { ...camera, id: "other", targetClipIds: ["other"], baseKeyframeTimeMs: 150 },
      { ...camera, id: "lower", scope: "composition", baseKeyframeTimeMs: 155 } ] }]
  })];
  const selected = scene(tracks, ["child"]);
  const times = collectOnionSkinKeyframes(selected);
  assert.deepEqual(times, [300, 400, 600, 700, 1000, 1550]);
  const samples = computeOnionSkinSamples({ ...enabled, mode: "keyframes" }, 700, 2000, 30, times);
  assert.deepEqual(samples.map(s => s.timeMs), [400, 1550, 600, 1000]);
  const projected = itemsAt(selected, 1000)[0]!;
  assert.equal(projected.parentChain[0]!.x, "30%");
  assert.equal(projected.parentChain[0]!.rotateZ, 80);
  assert.equal(projected.parentChain[0]!.opacity, 0.6);
  assert.equal(projected.danmu.type, "button");
  const flat = scene(tracks, ["child"], true);
  assert.deepEqual(collectOnionSkinKeyframes(flat), [300, 600, 700, 1000, 1550]);
  assert.equal(itemsAt(flat, 1000)[0]!.parentChain[0]!.x, "50%");
  root.keyframes = root.keyframes!.filter(key => key.id !== "alpha");
  assert.ok(collectOnionSkinKeyframes(scene(tracks)).includes(1000));
  assert.ok(!collectOnionSkinKeyframes(scene(tracks, undefined, true)).includes(1000));
});

test("parent contexts precede siblings even with a high child zIndex; effects, inactive and broken parents", () => {
  const tracks = [track([
    clip("top", { resourceId: "button" }),
    clip("parent", { duration: 1000, effects: [{
      id: "fade", pluginId: "core.fade", apiVersion: 2, pluginVersion: "1", params: {}, range: [0, 1], span: [0, 1000],
      patch: { opacityLimit: [{ at: 0, value: 0 }, { at: 1, value: 1 }] }
    }] }),
    clip("child", { resourceId: "path", parentClipId: "parent" }),
    clip("back", { resourceId: "button", overrides: { zIndex: -1 } }),
    clip("missing", { parentClipId: "unknown" }), clip("loop", { parentClipId: "loop" })
  ])];
  assert.deepEqual(itemsAt(scene(tracks), 500).map(i => i.clipId), ["back", "parent", "child", "top"]);
  const selected = scene(tracks, ["top", "child"]);
  const items = itemsAt(selected, 500);
  assert.deepEqual(items.map(i => i.clipId), ["child", "top"]);
  assert.equal(items[0]!.parentChain[0]!.opacity, 0.5);
  assert.deepEqual(itemsAt(selected, 1000).map(i => i.clipId), ["top"]);
});

test("Canvas path uses the same centered meet transform as SVG for both aspect ratios and a nonzero origin", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "Path2D");
  Object.defineProperty(globalThis, "Path2D", { configurable: true, value: class {} });
  try {
    for (const [width, height, expected, viewport] of [
      [200, 50, [2, 2, 80, -20], [400, 100]],
      [100, 150, [2, 2, -20, 80], [200, 300]],
      ["25%", "10%", [1.8, 1.8, 92, -18], [400, 90]],
      [100, undefined, [2, 2, -20, -20], [200, 100]],
      [undefined, 50, [2, 2, -20, -20], [200, 100]]
    ] as const) {
      let sx = 1, sy = 1, tx = 0, ty = 0;
      let clipped = false;
      const ctx = {
        globalAlpha: 1,
        save() {}, restore() {}, beginPath() {},
        rect(x: number, y: number, w: number, h: number) { assert.deepEqual([x, y, w * sx, h * sy], [0, 0, ...viewport]); },
        clip() { clipped = true; },
        translate(x: number, y: number) { tx += x * sx; ty += y * sy; },
        scale(x: number, y: number) { sx *= x; sy *= y; },
        fill() { assert.deepEqual([sx, sy, tx, ty], expected); assert.equal(clipped, true); }
      };
      drawDanmuItem(ctx as unknown as CanvasRenderingContext2D, {
        danmu: { id: "p", type: "path", d: "M10 10H110V60Z", viewBox: "10 10 100 50", width, height, scale: 2 },
        parentChain: []
      }, 800, 450);
      assert.notEqual(sx, 1);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "Path2D", original);
    else Reflect.deleteProperty(globalThis, "Path2D");
  }
});
