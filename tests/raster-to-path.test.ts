import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { compileTimelineToBas } from "../src/core/compiler";
import { rasterToPath } from "../src/core/rasterToPath";
import { computePathBoundingBox, parseSvgPathCommands } from "../src/core/svgPath";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const pixels = (...rows: string[]) => {
  const width = rows[0]!.length;
  const colors: Record<string, number> = { r: 0xff0000, b: 0x0000ff, w: 0xffffff, k: 0 };
  const data = new Uint8ClampedArray(rows.join("").split("").flatMap(c => {
    const rgb = colors[c] ?? 0;
    return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, c === "." ? 0 : 255];
  }));
  return { width, height: rows.length, data };
};

test("pixel cells cancel internal edges, keep opposite hole winding and split diagonal corners", () => {
  const block = rasterToPath(pixels("kkkk", "kkkk", "kkkk", "kkkk"));
  assert.equal(block.nodes, 4);
  assert.equal(block.paths[0]!.resource.d, "M0 0H4V4H0Z");
  const ring = rasterToPath(pixels("rrrr", "r..r", "r..r", "rrrr"));
  assert.equal(ring.paths[0]!.resource.d, "M0 0H4V4H0ZM1 1V3H3V1Z");
  const checker = rasterToPath(pixels("rb", "br"));
  assert.equal(checker.paths.length, 2);
  for (const { resource } of checker.paths) {
    assert.match(resource.d!, /^(M\d \dH\dV\dH\dZ){2}$/);
    assert.equal(parseSvgPathCommands(resource.d!).length, 10);
    assert.equal(computePathBoundingBox(resource.d!)?.width, 2);
  }
});

test("exact palette sorted by pixel count, deterministic weighted median cut and nearest neighbour", () => {
  const image = pixels("wrrbb", "krrr.");
  const result = rasterToPath(image);
  assert.deepEqual(result.palette.map(p => p.area), [5, 2, 1, 1]);
  assert.deepEqual(result.paths.map(p => p.resource.fillColor), [0xff0000, 255, 0, 0xffffff]);
  const merged = rasterToPath(image, { maxColors: 2 });
  assert.deepEqual(merged, rasterToPath(image, { maxColors: 2 }));
  assert.equal(merged.palette.length, 2);
  assert.equal(rasterToPath(pixels("rbbb"), { maxColors: 1 }).palette[0]!.color, 0x4000bf);
  const large = pixels("rb".repeat(512));
  assert.equal(rasterToPath(large).width, 64);
  assert.deepEqual(rasterToPath(large, { gridSize: 8 }).palette, [{ color: 0xff0000, area: 8 }]);
  assert.equal(rasterToPath(large, { mode: "alpha", resolution: 500 }).width, 256);
});

test("silhouette, luma inversion, transparent pixels and speckle filtering", () => {
  const image = pixels(".kkww.k");
  const options = { mode: "luma", fillColor: "#fb7299", speckleMinArea: 2 } as const;
  const dark = rasterToPath(image, options);
  assert.deepEqual(dark.palette, [{ color: 0xfb7299, area: 2 }]);
  assert.equal(computePathBoundingBox(dark.paths[0]!.resource.d!)?.minX, 1);
  const light = rasterToPath(image, { ...options, invert: true });
  assert.equal(light.palette[0]!.area, 2);
  assert.equal(computePathBoundingBox(light.paths[0]!.resource.d!)?.minX, 3);
  assert.equal(rasterToPath(pixels("www"), options).paths.length, 0);
  for (const mode of ["pixel", "poster", "alpha", "luma"] as const) {
    assert.equal(rasterToPath(pixels("..."), { mode }).paths.length, 0);
    const dot = rasterToPath(pixels("k"), { mode, simplifyTolerance: 5 });
    assert.ok(computePathBoundingBox(dot.paths[0]!.resource.d!)!.width > 0);
  }
  image.data[7] = 127;
  assert.equal(rasterToPath(image, { mode: "alpha" }).palette[0]!.area, 4);
  assert.equal(rasterToPath(image, { alphaThreshold: 127 }).palette[0]!.area, 3);
});

test("marching squares uses signed center samples at both saddles and preserves holes", () => {
  for (const image of [pixels("w.", ".w"), pixels(".w", "w.")]) {
    const rings = (alphaThreshold: number) => rasterToPath(image, { mode: "alpha", alphaThreshold })
      .paths[0]!.resource.d!.match(/Z/g)?.length;
    assert.equal(rings(180), 2);
    assert.equal(rings(60), 1);
  }
  const donut = rasterToPath(pixels("www", "w.w", "www"), { mode: "alpha", simplifyTolerance: 0 });
  assert.equal(donut.paths[0]!.resource.d!.match(/Z/g)?.length, 2);
});

test("poster underpainting, closed RDP monotonicity, quadratic midpoints and precision", () => {
  const image = pixels(".rrrr..", "rrbrrr.", "rbbbbrr", "rrrbrr.", ".rr.r..");
  let previous = Infinity;
  for (const simplifyTolerance of [0, 0.1, 0.3, 0.5, 1, 2, 5]) {
    const result = rasterToPath(image, { mode: "poster", simplifyTolerance });
    assert.equal(result.paths.length, 2);
    assert.equal(result.paths[0]!.resource.d!.match(/M/g)?.length, 1);
    assert.ok(result.nodes <= previous);
    previous = result.nodes;
  }
  assert.equal(previous, 6);
  const smooth = rasterToPath(image, { mode: "poster", smooth: true, precision: 0 });
  for (const { resource } of smooth.paths) {
    assert.match(resource.d!, /^M[\d Q]+Z$/);
    assert.ok(computePathBoundingBox(resource.d!)!.height > 0);
  }
  const fine = rasterToPath(image, { mode: "alpha", smooth: true, precision: 1 });
  assert.match(fine.paths[0]!.resource.d!, /\.\d/);
  assert.doesNotMatch(fine.paths[0]!.resource.d!, /\.\d\d/);
});

test("a single column on the widest project canvas keeps a positive, proportional BAS width", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const image = pixels(...Array<string>(256).fill("k"));
  const canvas = { width: 9999, height: 1 };
  const result = rasterToPath(image, { mode: "alpha", resolution: 256 }, canvas);
  timeline.importSvgPaths(result.paths);
  for (const format of ["readable", "compact"] as const) {
    const code = compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus, { format });
    const { width, viewBox } = parseBas(code).defs[0]!.attrs;
    assert.equal(viewBox, "0 0 1 256");
    assert.ok(width && typeof width === "object" && "value" in width && typeof width.value === "number");
    assert.ok(width.value > 0);
    assert.ok(Math.abs(width.value * canvas.width / 100 * 256 - 0.6) < 0.00001);
  }
});

test("SVG and raster imports reject a locked ancestor before adding any paths or nested groups", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const assets = useAssetsStore();
  const { paths } = rasterToPath(pixels("rb"));
  const outer = timeline.importSvgPaths(paths);
  timeline.enterGroup(outer.groupClipId!);
  const inner = timeline.importSvgPaths(paths);
  timeline.enterGroup(inner.groupClipId!);
  const parent = timeline.rootTracks.find(track => track.id === outer.trackId)!;
  parent.locked = true;
  assert.equal(timeline.effectScopeLocked, true);
  const snapshot = () => JSON.stringify([timeline.rootTracks, assets.assets, timeline.selectedClipIds]);
  const before = snapshot();
  for (const items of [paths.slice(0, 1), paths]) {
    assert.throws(() => timeline.importSvgPaths(items));
    assert.equal(snapshot(), before);
  }
  parent.locked = false;
  assert.equal(timeline.importSvgPaths(paths).resourceIds.length, 2);
});

test("both pipelines import into the active bin as ordinary aligned paths, group and parse through bas.js", () => {
  for (const mode of ["pixel", "poster", "alpha", "luma"] as const) {
    setActivePinia(createPinia());
    const timeline = useTimelineStore();
    const assets = useAssetsStore();
    const bin = assets.createBin("stickers");
    const result = rasterToPath(pixels("rrbw", "brwb"), { mode }, { width: 1920, height: 1080 }, "badge");
    const imported = timeline.importSvgPaths(result.paths, { name: "badge", binId: bin.id, startTimeMs: 800 });
    assert.equal(!!imported.groupClipId, result.paths.length > 1);
    assert.equal(assets.assets.length, result.paths.length);
    assert.ok(assets.assets.every(a => a.binId === bin.id));
    const parsed = parseBas(compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus));
    assert.equal(parsed.defs.length, result.paths.length);
    parsed.defs.forEach((def, i) => {
      assert.equal(def.type, "DefPath");
      assert.equal(def.attrs.viewBox, "0 0 4 2");
      assert.equal(def.attrs.d, result.paths[i]!.resource.d);
      assert.deepEqual(def.attrs.x, parsed.defs[0]!.attrs.x);
      assert.deepEqual(def.attrs.y, parsed.defs[0]!.attrs.y);
      assert.equal(result.paths[i]!.resource.width, "40%");
      assert.equal(result.paths[i]!.resource.x, "30%");
      assert.equal(result.paths[i]!.resource.y, "32.2222%");
    });
  }
});
