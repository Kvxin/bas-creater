import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { convertParsedBas } from "../src/core/basImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { fitFreehandStrokesToPath, type FreehandStroke } from "../src/core/freehandPath";
import { normalizeProjectData, serializeProjectData } from "../src/core/projectSchema";
import {
  buildPenPath,
  computePathBoundingBox,
  insertSvgPathNodeAtSegment,
  mergePathDanmusToCompound,
  parseEditableSvgPath,
  removeSvgPathNode,
  serializeEditableSvgPathSegments,
  splitCompoundPathDanmu,
  transformSvgPathGeometry,
  type SvgPathPoint
} from "../src/core/svgPath";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const reference = { width: 800, height: 450 };
const options = {
  borderWidth: 4,
  borderColor: 0,
  fillColor: 0xaabbcc,
  fillAlpha: 0.25,
  autoClose: false,
  smoothness: 3
};
const wave = (y: number): FreehandStroke => ({
  scale: 1,
  points: Array.from({ length: 80 }, (_, i) => ({ x: 9 + i * 3, y: y + 50 * Math.sin(i / 12) }))
});

// Independent dense evaluation of the emitted, rounded cubic geometry.
function sample(d: string, left: number, top: number) {
  const samples: SvgPathPoint[] = [];
  let a = { x: 0, y: 0 };
  for (const seg of parseEditableSvgPath(d).segments) {
    if (seg.kind === "C") {
      for (let i = 0; i <= 1000; i++) {
        const t = i / 1000;
        const s = 1 - t;
        samples.push({
          x: left + a.x * s ** 3 + 3 * s * t * (s * seg.x1 + t * seg.x2) + seg.x * t ** 3,
          y: top + a.y * s ** 3 + 3 * s * t * (s * seg.y1 + t * seg.y2) + seg.y * t ** 3
        });
      }
    }
    if (seg.kind !== "Z") a = seg;
  }
  return samples;
}

test("#208 bounds raw point deviation including jitter, compression, decimal budget and curve extrema", () => {
  const input = wave(100).points.flatMap(p => [p, p, { x: p.x + 0.05, y: p.y - 0.1 }]);
  const counts: number[] = [];
  for (const smoothness of [1, 3, 12]) {
    const result = fitFreehandStrokesToPath([{ points: input, scale: 1 }], reference, { ...options, smoothness })!;
    counts.push(result.curveCount);
    const { resource, left, top } = result;
    assert.doesNotMatch(resource.d, /\.\d{2}/);
    const sampled = sample(resource.d, left, top);
    for (const point of input) {
      assert.ok(sampled.some(p => Math.hypot(p.x - point.x, p.y - point.y) <= smoothness));
    }
    const box = computePathBoundingBox(resource.d)!;
    const [, , w, h] = resource.viewBox!.split(" ").map(Number);
    assert.ok(Math.min(box.minX, box.minY, w! - box.maxX, h! - box.maxY) >= 3 - 1e-6);
    assert.equal(resource.x, `${left / 8}%`);
    assert.equal(resource.y, `${Number((top / 4.5).toFixed(4))}%`);
    assert.equal(resource.width, `${w! / 8}%`);
  }
  assert.ok(counts[0]! < 20 && counts[2]! < counts[0]!);
});

test("#208 preserves sharp corners and miter tips, minimum viewport, negative origins and empty samples", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 20, y: 60 },
    { x: 40, y: 0 }
  ];
  const result = fitFreehandStrokesToPath([{ points, scale: 1 }], reference, {
    ...options,
    borderWidth: 16,
    smoothness: 12
  })!;
  const nodes = parseEditableSvgPath(result.resource.d).nodes;
  assert.deepEqual(
    nodes.map(p => ({ x: p.x + result.left, y: p.y + result.top })),
    points
  );
  assert.ok(result.top + Number(result.resource.viewBox!.split(" ")[3]) >= 60 + 8 * Math.sqrt(10));
  assert.ok(result.left < 0);
  const vertical = [
    {
      points: [
        { x: 1, y: 1 },
        { x: 1, y: 100 }
      ],
      scale: 1
    }
  ];
  const zero = fitFreehandStrokesToPath(vertical, reference, { ...options, borderWidth: 0 })!;
  assert.equal(zero.resource.viewBox, "0 0 1 99");
  assert.equal(fitFreehandStrokesToPath(vertical, { width: 0, height: 10 }, options), null);
  for (const points of [
    [],
    [{ x: 4, y: 5 }],
    [
      { x: NaN, y: 5 },
      { x: 1, y: 5 }
    ]
  ]) {
    assert.equal(fitFreehandStrokesToPath([{ points, scale: 1 }], reference, options), null);
  }
});

test("#115 #131 #208 merging and splitting drawn strokes keeps miter tips inside the BAS viewport", () => {
  const points = [{ x: 0, y: 0 }, { x: 20, y: 60 }, { x: 40, y: 0 }];
  const freehand = fitFreehandStrokesToPath([{ points, scale: 1 }], reference, { ...options, borderWidth: 16 })!;
  const pen = buildPenPath(points.map(p => ({ x: p.x + 80, y: p.y })), false, reference)!;
  const merged = mergePathDanmusToCompound([
    { id: "pencil", ...freehand.resource }, { id: "pen", type: "path", ...pen }
  ], reference)!;
  const split = splitCompoundPathDanmu(merged, reference);
  assert.ok(split.ok);
  assert.equal(split.paths.length, 2);
  for (const path of [merged, ...split.paths]) {
    const height = Number(path.viewBox!.split(" ")[3]);
    const tip = computePathBoundingBox(path.d!)!.maxY + 8 * Math.sqrt(10);
    assert.ok(height >= tip - 0.01, `miter tip ${tip} exceeds viewport height ${height}`);
    const origin = parseFloat(String(path.y)) * reference.height / 100;
    assert.ok(Math.abs(origin + computePathBoundingBox(path.d!)!.maxY - 60) < 0.01);
  }
});

test("#208 auto-close tests screen distance and length independently for each stroke", () => {
  const points = Array.from({ length: 40 }, (_, i) => ({
    x: 30 * Math.cos((i * Math.PI) / 20),
    y: 30 * Math.sin((i * Math.PI) / 20)
  }));
  const strokes = [
    { points, scale: 1 },
    { points, scale: 2 },
    { points: points.slice(0, 3), scale: 0.5 }
  ];
  const closed = fitFreehandStrokesToPath(strokes, reference, { ...options, autoClose: true })!;
  assert.match(closed.resource.d, /^M[^M]+Z M[^MZ]+M[^MZ]+$/);
  assert.doesNotMatch(fitFreehandStrokesToPath(strokes, reference, options)!.resource.d, /Z/);
});

test("#208 at 400% the real pen-up sample controls position and the open/closed threshold", () => {
  const fitEnd = (previous: number, end: number) => {
    const points = [
      { x: 0, y: 0 },
      { x: 20, y: 20 },
      { x: previous, y: 0 },
      { x: end, y: 0 }
    ];
    const result = fitFreehandStrokesToPath([{ points, scale: 4 }], reference, { ...options, autoClose: true })!;
    const { nodes } = parseEditableSvgPath(result.resource.d);
    assert.ok(Math.abs(nodes[nodes.length - 1]!.x + result.left - end) * 4 < 0.5);
    return result.resource.d;
  };
  assert.doesNotMatch(fitEnd(1.75, 2.1), /Z/);
  assert.doesNotMatch(fitEnd(1.75, 2), /Z/);
  assert.match(fitEnd(2.25, 1.9), /Z$/);
  const jitter = [
    { x: 0, y: 0 },
    { x: 20, y: 20 },
    { x: 1.75, y: 0 },
    { x: 1.4, y: 0 },
    { x: 2.1, y: 0 }
  ];
  const result = fitFreehandStrokesToPath([{ points: jitter, scale: 4 }], reference, { ...options, autoClose: true })!;
  assert.doesNotMatch(result.resource.d, /Z/);
});

test("#208 two strokes make one editable V7 path, exact BAS size and real parser round trip", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const danmus = useDanmuStore();
  const assets = useAssetsStore();
  timeline.loadTimeline([]);
  const fitted = fitFreehandStrokesToPath([wave(100), wave(250)], reference, options)!;
  const clip = timeline.insertFreehandPath(fitted.resource)!;
  assert.equal(timeline.selectedClipId, clip.id);
  assert.equal(danmus.selectedId, clip.resourceId);
  const model = parseEditableSvgPath(fitted.resource.d);
  assert.equal(serializeEditableSvgPathSegments(model.segments), fitted.resource.d);
  assert.equal(model.nodes.length, fitted.anchorCount);
  assert.equal(fitted.anchorCount, fitted.curveCount + 2);
  assert.equal(model.handles.length, fitted.curveCount * 2);
  const split = insertSvgPathNodeAtSegment(fitted.resource.d, 1);
  assert.equal(parseEditableSvgPath(split).nodes.length, fitted.anchorCount + 1);
  const removed = removeSvgPathNode(split, 1);
  assert.equal(parseEditableSvgPath(removed).nodes.length, fitted.anchorCount);
  assert.equal(removed.split("M")[2], fitted.resource.d.split("M")[2]);
  assert.ok(fitted.curveCount <= 12);
  const saved = serializeProjectData(
    normalizeProjectData({
      version: 7,
      id: "pencil",
      name: "Pencil",
      assets: assets.assets,
      bins: [],
      tracks: timeline.rootTracks
    })
  );
  const restored = normalizeProjectData(JSON.parse(JSON.stringify(saved)));
  const diagnostics: string[] = [];
  const code = compileTimelineToBas(restored.tracks, restored.danmus, {
    onDiagnostic: d => diagnostics.push(d.message)
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(code.length, fitted.characters);
  const result = convertParsedBas(parseBas(code));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.objects.length, 1);
  const path = result.objects[0]!.resource;
  assert.ok(path.type === "path");
  assert.equal(path.d, fitted.resource.d);
  assert.equal(path.viewBox, fitted.resource.viewBox);
  assert.equal(path.borderColor, 0);
  assert.equal(path.fillAlpha, options.fillAlpha);
  for (const op of ["rotate-90", "rotate-270", "flip-x", "flip-y"] as const) {
    assert.ok(transformSvgPathGeometry(path.d, path.viewBox, op)?.d);
  }
});

test("#115 #208 both drawing tools reject a late commit during playback, node editing or in a disabled group", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const path = fitFreehandStrokesToPath([wave(100)], reference, options)!.resource;
  timeline.loadTimeline([]);
  const a = timeline.insertFreehandPath(path)!;
  const b = timeline.insertFreehandPath(path)!;
  timeline.setSelectedClips([a.id, b.id]);
  const group = timeline.createGroup()!;
  timeline.enterGroup(group.id);
  const before = JSON.stringify(timeline.rootTracks);
  const blocked = () => {
    assert.equal(timeline.addPenPath(wave(90).points, false), null);
    assert.equal(timeline.insertFreehandPath(path), null);
  };
  timeline.isPlaying = true;
  blocked();
  timeline.isPlaying = false;
  timeline.setPathNodeEditClip(a.id);
  blocked();
  timeline.setPathNodeEditClip(null);
  const outer = timeline.rootTracks.find(track => track.id === group.trackId)!.clips.find(clip => clip.id === group.id)!;
  outer.disabled = true;
  blocked();
  delete outer.disabled;
  assert.equal(JSON.stringify(timeline.rootTracks), before);
  assert.equal(useAssetsStore().assets.length, 2);
});

test("#208 selected track, lock/solo, audio and camera fallback, nested local time and ancestor lock", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const path = fitFreehandStrokesToPath([wave(100)], reference, options)!.resource;
  timeline.loadTimeline([]);
  const main = timeline.addTrack("main", "danmu")!;
  timeline.selectTrack(main);
  const a = timeline.insertFreehandPath(path)!;
  assert.equal(a.trackId, main);
  timeline.setCurrentTime(333.3);
  const b = timeline.insertFreehandPath(path)!;
  assert.equal(b.trackId, main);
  assert.equal(b.startTime, 333.3);
  timeline.setSelectedClips([a.id, b.id]);
  const group = timeline.createGroup()!;
  timeline.enterGroup(group.id);
  timeline.setCurrentTime(123.4);
  const c = timeline.insertFreehandPath(path)!;
  assert.equal(c.startTime, 123.4);
  assert.ok(timeline.tracks.some(t => t.id === c.trackId));
  const outer = timeline.rootTracks.find(t => t.id === group.trackId)!;
  outer.locked = true;
  assert.equal(timeline.insertFreehandPath(path), null);
  assert.equal(useAssetsStore().assets.length, 3);
  outer.locked = false;
  timeline.leaveGroup();
  outer.locked = outer.solo = true;
  timeline.selectTrack(outer.id);
  const d = timeline.insertFreehandPath(path)!;
  assert.notEqual(d.trackId, outer.id);
  assert.equal(timeline.tracks.find(t => t.id === d.trackId)?.solo, true);
  const camera = timeline.addCameraClip()!;
  const e = timeline.insertFreehandPath(path)!;
  assert.notEqual(e.trackId, camera.trackId);
  const audio = timeline.addTrack("audio", "audio")!;
  timeline.selectTrack(audio);
  assert.notEqual(timeline.insertFreehandPath(path)!.trackId, audio);
});
