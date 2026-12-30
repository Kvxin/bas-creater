import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { useParametricShapesStore } from "../src/stores/parametricShapes";
import { useTimelineStore } from "../src/stores/timeline";
import { useDanmuStore } from "../src/stores/danmu";
import { compileTimelineToBas } from "../src/core/compiler";
import { parseBas } from "./helpers/basParser";
import { createPathDanmu } from "../src/core/danmuFactory";
import { rasterToPath } from "../src/core/rasterToPath";
import {
  buildParametricShapePath,
  buildScreenCutoutMaskPath,
  invertPathDanmuToCutoutMask,
  type ParametricShapeSpec,
  type ShapePath
} from "../src/core/parametricShapes";
import {
  computePathBoundingBox,
  computeSvgSubpathSignedArea,
  parseEditableSvgPath,
  parseViewBox
} from "../src/core/svgPath";

const reference = { width: 800, height: 450 };
const areas = (d: string) => d.split(/ (?=M)/).map(s => computeSvgSubpathSignedArea(parseEditableSvgPath(s).segments));
const signs = (d: string) => areas(d).map(Math.sign);
const validate = (path: ShapePath) => {
  const box = parseViewBox(path.viewBox)!;
  assert.ok(box && box[2] >= 1 && box[3] > 0);
  assert.equal(path.viewBox, box.join(" "));
  assert.doesNotMatch(path.d + path.viewBox, /NaN|Infinity|undefined|\.\d{4}/);
  assert.ok(path.d.length < 900, path.d);
  const segments = parseEditableSvgPath(path.d, true).segments;
  assert.equal(segments[0]?.kind, "M");
  assert.equal(segments.at(-1)?.kind, "Z");
  return path;
};
const shape = (spec: ParametricShapeSpec) => validate(buildParametricShapePath(spec, reference));

test("independent corner radii fit adjacent sides, stars and polygons use the requested point count", () => {
  const size = { width: 80, height: 20 };
  for (const rx of [0, 0.001, 10, 1e6]) {
    const { d } = shape({ kind: "roundedRect", ...size, rx });
    assert.ok(areas(d)[0]! > 1400);
    if (rx > 10) assert.match(d, /A10 10/);
  }
  const { d } = shape({ kind: "roundedRect", ...size, rx: [40, 10, 0, 60] });
  assert.match(d, /^M8 0 H78 A2 2/);
  assert.match(d, /A12 12/);
  for (const sides of [3, 24])
    for (const innerRatio of [0.15, 0.95, 1]) {
      const path = shape({ kind: "polygonStar", sides, innerRatio, rotationDeg: 90 });
      assert.match(path.d, /^M50 100/);
      assert.equal(parseEditableSvgPath(path.d).nodes.length, sides * (innerRatio === 1 ? 1 : 2));
    }
});

test("5 to 360 degree sectors and bands use exact arcs with opposite inner winding", () => {
  for (const sweepAngleDeg of [5, 180, 270, 360])
    for (const innerRatio of [0, 0.05, 0.95]) {
      const { d } = shape({ kind: "ringSector", innerRatio, startAngleDeg: -90, sweepAngleDeg });
      const circles = sweepAngleDeg === 360 ? 2 : 1;
      assert.equal(d.match(/A/g)?.length, circles * (innerRatio ? 2 : 1));
      assert.deepEqual(signs(d), circles === 2 && innerRatio ? [1, -1] : [1]);
      const expected = (Math.PI * 2500 * (1 - innerRatio ** 2) * sweepAngleDeg) / 360;
      assert.ok(Math.abs(areas(d).reduce((sum, a) => sum + a, 0) / expected - 1) < 0.002, d);
    }
});

test("all bubble tails stay in view, double arrow, four frame corners and centered cross", () => {
  const size = { width: 150, height: 60 };
  for (const tailSide of ["left", "right", "top", "bottom"] as const)
    for (const tailOffset of [0.15, 0.85]) {
      const path = shape({
        kind: "speechBubble",
        ...size,
        tailSide,
        tailOffset,
        cornerRadius: 80,
        tailWidth: 30,
        tailLength: 25
      });
      const box = computePathBoundingBox(path.d)!;
      assert.deepEqual([box.minX, box.minY, box.width, box.height], parseViewBox(path.viewBox));
      assert.ok(areas(path.d)[0]! > 0);
    }
  for (const bidirectional of [true, false]) {
    const arrow = shape({ kind: "parametricArrow", ...size, shaftRatio: 0.3, headLengthRatio: 0.2, bidirectional });
    assert.equal(parseEditableSvgPath(arrow.d).nodes.length, bidirectional ? 10 : 7);
    const frame = shape({ kind: "cornerFrame", ...size, armRatio: 0.6, thickness: 8, crosshair: bidirectional });
    assert.deepEqual(signs(frame.d), bidirectional ? [1] : [1, 1, 1, 1]);
  }
});

test("project aspect, opposite holes, centered letterbox, custom margins and 3x coverage", () => {
  for (const [width, height] of [
    [800, 450],
    [1920, 1080],
    [800, 600],
    [1080, 1920],
    [2520, 1080]
  ] as const) {
    const h = (height * 100) / width;
    for (const pannable of [true, false]) {
      for (const kind of ["circle", "ellipse", "star", "roundedRect"] as const) {
        const path = validate(
          buildScreenCutoutMaskPath(
            {
              kind,
              pannable,
              cxPct: 45,
              cyPct: 65,
              widthPct: 23,
              heightPct: 25,
              cornerRadius: 4,
              sides: 7,
              innerRatio: 0.45
            },
            { width, height }
          )
        );
        assert.deepEqual(signs(path.d), [1, -1]);
        assert.equal(path.height, undefined);
        assert.equal(path.width, pannable ? "300%" : "100%");
        assert.equal(path.x, pannable ? "-100%" : "0%");
        assert.equal(path.y, path.x);
        const box = parseViewBox(path.viewBox)!;
        assert.deepEqual(
          box,
          (pannable ? [-100, -h, 300, h * 3] : [0, 0, 100, h]).map(n => Number(n.toFixed(3)))
        );
        const frame = computePathBoundingBox(path.d.split(/ (?=M)/)[0]!)!;
        for (const x of pannable ? [-200, -185, -100, -27, 0] : [0]) {
          for (const y of pannable ? [-200, -140, -100, -12, 0] : [0]) {
            const left = x + frame.minX - box[0];
            const top = (y * h) / 100 + frame.minY - box[1];
            assert.ok(left <= 0 && left + frame.width >= 100);
            assert.ok(top <= 0 && top + frame.height >= h - 0.001);
          }
        }
        assert.equal(path.fillColor, 0);
        assert.equal(path.fillAlpha, 0.75);
        if (kind === "circle") {
          const bounds = computePathBoundingBox(path.d.split(/ (?=M)/)[1]!)!;
          assert.ok(Math.abs(bounds.width - bounds.height) < 0.001);
          assert.ok(path.d.length < 150);
        }
      }
    }
    for (const ratio of [2.35, 2.39, 4 / 3, 1]) {
      const path = validate(
        buildScreenCutoutMaskPath({ kind: "letterbox", ratio, pannable: false }, { width, height })
      );
      const bounds = computePathBoundingBox(path.d.split(/ (?=M)/)[1]!)!;
      assert.ok(Math.abs(bounds.width / bounds.height - ratio) < 0.001);
      assert.deepEqual(signs(path.d), [1, -1]);
    }
  }
  const custom = buildScreenCutoutMaskPath(
    { kind: "margins", left: 5, right: 10, top: 8, bottom: 12, cornerRadius: 2, pannable: false },
    reference
  );
  assert.deepEqual(signs(custom.d), [1, -1]);
  assert.match(custom.d, /A2 2 0 0 0/);
});

test("inversion respects meet offsets, negative origins, scale, open fills and nonzero compound islands", () => {
  const invert = (d: string) =>
    invertPathDanmuToCutoutMask(
      createPathDanmu({ d, viewBox: "-10 -10 100 100", width: "50%", height: 100, x: "10%", y: "20%", scale: 2 }),
      reference,
      { pannable: true }
    );
  const simple = invert("M-10 -10h100v100h-100")!;
  assert.deepEqual(signs(simple.d), [1, -1]);
  const box = computePathBoundingBox(simple.d.split(/ (?=M)/)[1]!)!;
  assert.deepEqual([box.minX, box.minY, box.width, box.height], [47.5, 11.25, 25, 25]);
  for (const outer of ["M0 0H80V80H0Z", "M0 0V80H80V0Z"]) {
    const inner = outer.includes("H80V80") ? "M10 10V70H70V10Z" : "M10 10H70V70H10Z";
    const island = outer.includes("H80V80") ? "M20 20h30v30h-30Z" : "M20 20v30h30v-30Z";
    assert.deepEqual(signs(invert(`${inner}${island}${outer}`)!.d), [1, 1, -1, -1]);
  }
  assert.deepEqual(signs(invert("M0 0H80V80H0Z M10 10H70V70H10Z")!.d), [1, -1]);
  assert.equal(invert("M0 0L1 1"), null);
  assert.equal(invert("M0 0H80V80H0Z ?"), null);
  assert.equal(
    invertPathDanmuToCutoutMask(createPathDanmu({ viewBox: "0 0 0 10" }), reference, { pannable: false }),
    null
  );
  assert.equal(invertPathDanmuToCutoutMask(createPathDanmu({ width: "oops" }), reference, { pannable: false }), null);
});

test("inversion rejects malformed viewBox text containing four otherwise valid numbers", () => {
  for (const viewBox of ["not0 0 10 10", "0 0 10 10px", "0 0,,10 10"]) {
    assert.equal(invertPathDanmuToCutoutMask(createPathDanmu({ viewBox }), reference, { pannable: false }), null);
  }
});

test("a very tall shape stays proportional and centered on the widest canvas", () => {
  const canvas = { width: 9999, height: 1 };
  const shape = buildParametricShapePath({ kind: "roundedRect", width: 1, height: 500, rx: 0 }, canvas);
  const height = parseFloat(String(shape.width)) * canvas.width * 500 / canvas.height;
  assert.ok(Math.abs(height - 40) < 0.001, String(shape.width));
  assert.equal(shape.y, "30%");
});

test("inverting a narrow raster layer preserves its width and height instead of falling back to viewBox pixels", () => {
  const canvas = { width: 9999, height: 1 };
  const image = { width: 1, height: 256, data: new Uint8ClampedArray(256 * 4).fill(255) };
  const layer = rasterToPath(image, { mode: "alpha", resolution: 256 }, canvas).paths[0]!.resource;
  for (const pannable of [true, false]) {
    const inverted = invertPathDanmuToCutoutMask(createPathDanmu(layer), canvas, { pannable })!;
    const box = parseViewBox(inverted.viewBox)!;
    const hole = computePathBoundingBox(inverted.d.split(/ (?=M)/)[1]!)!;
    const scale = (pannable ? 3 : 1) * canvas.width / box[2];
    assert.ok(Math.abs(hole.height * scale - 0.6) < 0.001, inverted.d);
    assert.ok(Math.abs(hole.width * scale * 256 - 0.6) < 0.001, inverted.d);
    assert.deepEqual(signs(inverted.d), [1, -1]);
  }
});

test("camera and audio lanes never receive shape clips; locked parents and stale targets reject writes", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore(),
    shapes = useParametricShapesStore(),
    danmu = useDanmuStore();
  const parent = timeline.addTrack(undefined, "danmu")!;
  const camera = timeline.addCameraClip({ trackId: parent, duration: 1500 })!;
  const audio = timeline.addTrack(undefined, "audio")!;
  const path = shape({ kind: "roundedRect", width: 90, height: 50, rx: 15 });
  timeline.selectTrack(camera.trackId);
  timeline.toggleTrackLock(parent);
  shapes.open();
  assert.equal(shapes.request, null);
  timeline.toggleTrackLock(parent);
  for (const trackId of [camera.trackId, audio]) {
    timeline.selectTrack(trackId);
    shapes.open();
    assert.equal(shapes.apply(path, false, false), true);
    assert.notEqual(timeline.selectedTrackId, trackId);
    assert.equal(timeline.tracks.find(t => t.id === timeline.selectedTrackId)?.type, "danmu");
  }
  shapes.open({ clipId: timeline.selectedClipId! });
  timeline.removeTrack(timeline.selectedTrackId!);
  assert.equal(shapes.apply(path, false, false), false);
  assert.equal(danmu.danmus.length, 2);
});

test("inversion handles tiny glyphs before rounding, relative contours after Z and height-only viewports", () => {
  const path = createPathDanmu({
    d: "M0 0h0.0004v0.0004h-0.0004Z m0.0001 0.0001v0.0002h0.0002v-0.0002Z",
    viewBox: "0 0 1 1",
    height: 8000
  });
  const inverted = invertPathDanmuToCutoutMask(path, reference, { pannable: false })!;
  assert.deepEqual(signs(inverted.d), [1, -1, 1]);
  assert.equal(computePathBoundingBox(inverted.d.split(/ (?=M)/)[1]!)!.width, 0.4);
});

test("create uses selected track and playhead, rejects locked tracks and locked group scopes before writing", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore(),
    shapes = useParametricShapesStore(),
    danmu = useDanmuStore();
  const second = timeline.addClip(danmu.add("text"), timeline.addTrack()!, 500)!;
  const track = timeline.addTrack()!;
  timeline.selectTrack(track);
  timeline.setCurrentTime(750);
  assert.equal(timeline.currentTime, 750);
  const path = shape({ kind: "roundedRect", width: 90, height: 50, rx: 15 });
  shapes.open();
  assert.equal(shapes.apply(path, false, false), true);
  const first = timeline.tracks.find(t => t.id === track)!.clips[0]!;
  assert.equal(first.startTime, 750);
  assert.equal(first.id, timeline.selectedClipId);
  timeline.setSelectedClips([first.id, second.id]);
  const group = timeline.createGroup()!;
  timeline.enterGroup(group.id);
  shapes.open({ clipId: first.id });
  assert.equal(shapes.canReplace, true);
  timeline.rootTracks.find(t => t.id === group.trackId)!.locked = true;
  assert.equal(shapes.apply(path, true, false), false);
  assert.equal(shapes.apply(path, false, false), false);
  assert.equal(first.overrides, undefined);
  assert.equal(danmu.danmus.length, 2);
  shapes.close();
  shapes.open();
  assert.equal(shapes.request, null);
});

test("mask replacement isolates explicit height on shared assets, shifts sparse keys and survives JSON", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore(),
    shapes = useParametricShapesStore(),
    danmu = useDanmuStore();
  const path = danmu.add("path", { width: 240, height: 120, x: "20%", y: "30%" });
  const track = timeline.addTrack()!;
  const first = timeline.addClip(path, track, 0)!;
  const sibling = timeline.addClip(path, track, 3000)!;
  timeline.updateClip(first.id, {
    keyframes: [
      { id: "x", timeMs: 500, properties: { x: "25%" } },
      { id: "y", timeMs: 1000, properties: { y: "20%" }, easing: "ease-in" }
    ]
  });
  const mask = buildScreenCutoutMaskPath({ kind: "letterbox", pannable: true, ratio: 2.39 }, reference);
  shapes.open({ clipId: first.id });
  assert.equal(shapes.apply(mask, true, true), true);
  assert.notEqual(first.resourceId, sibling.resourceId);
  assert.equal(sibling.resourceId, path.id);
  assert.deepEqual(
    first.keyframes?.map(k => k.properties),
    [{ x: "-95%" }, { y: "-110%" }]
  );
  assert.equal(first.keyframes?.[1]?.easing, "ease-in");
  const tracks = JSON.parse(JSON.stringify(timeline.tracks));
  const assets = JSON.parse(JSON.stringify(danmu.danmus));
  const code = compileTimelineToBas(tracks, assets);
  const defs = parseBas(code).defs;
  assert.equal(defs.length, 2);
  assert.equal(defs[0]!.attrs.height, undefined);
  assert.equal(defs[0]!.attrs.viewBox, mask.viewBox);
  assert.ok(defs[1]!.attrs.height);
});

test("invalid position data cannot leave half a mask replacement in the asset bin", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore(),
    shapes = useParametricShapesStore(),
    danmu = useDanmuStore();
  const path = danmu.add("path", { width: 240, height: 120 });
  const clip = timeline.addClip(path, timeline.addTrack()!, 0)!;
  clip.keyframes = [{ id: "bad", timeMs: 500, properties: { x: "bad%" } }];
  const mask = buildScreenCutoutMaskPath({ kind: "letterbox", pannable: true, ratio: 2.39 }, reference);
  shapes.open({ clipId: clip.id });
  assert.equal(shapes.apply(mask, true, true), false);
  assert.equal(danmu.danmus.length, 1);
  assert.equal(clip.overrides, undefined);
  assert.equal(clip.resourceId, path.id);
});
