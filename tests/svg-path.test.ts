import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { PathDanmu } from "../src/types/danmu";
import type { TimelineResourceClip } from "../src/types/timeline";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { createPathDanmu } from "../src/core/danmuFactory";
import {
  applySimpleTransformToPathD,
  circleToPathD,
  computeAutoPathViewBox,
  computePathBoundingBox,
  ellipseToPathD,
  lineToPathD,
  MAX_SVG_IMPORT_PATHS,
  normalizeSvgImportElements,
  normalizeViewBoxString,
  parseSimpleSvgTransform,
  parseSvgColor,
  polygonToPathD,
  polylineToPathD,
  rectToPathD,
  SVG_PATH_PRESETS
} from "../src/core/svgPath";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

test("createPathDanmu sets default single-space viewBox matching default path geometry", () => {
  const pathDanmu = createPathDanmu();
  assert.equal(pathDanmu.d, "M0 0 H100 V100 H0 Z");
  assert.equal(pathDanmu.viewBox, "0 0 100 100");

  const customD = createPathDanmu({ d: "M0 0 L20 20" });
  assert.equal(customD.viewBox, undefined);
});

test("compiler normalizes comma and multi-space viewBox into bas.js-safe single-space format", () => {
  const pathDanmu: PathDanmu = {
    id: "p_vb",
    type: "path",
    d: "M0 0 H100 V100 H0 Z",
    viewBox: "0, 0,  100,  50"
  };
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_pvb",
    resourceId: pathDanmu.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    keyframes: []
  };
  const bas = compileClipToBas(clip, pathDanmu);
  assert.match(bas, /viewBox = "0 0 100 50"/);
  const parsed = parseBas(bas);
  const viewBox = String(parsed.defs[0]!.attrs.viewBox ?? "");
  assert.equal(viewBox, "0 0 100 50");
  assert.equal(Number.parseInt(viewBox.split(" ")[2]!, 10), 100);
});

test("svgPath converts all 6 basic geometric primitives to valid BAS-parseable path data", () => {
  const shapes = [
    rectToPathD({ x: 10, y: 20, width: 80, height: 40 }),
    rectToPathD({ x: 0, y: 0, width: 100, height: 60, rx: 12 }),
    circleToPathD({ cx: 50, cy: 50, r: 25 }),
    ellipseToPathD({ cx: 40, cy: 30, rx: 40, ry: 20 }),
    lineToPathD({ x1: 5, y1: 10, x2: 95, y2: 40 }),
    polylineToPathD("0,0 25,40 60 10"),
    polygonToPathD("50,0 100,100 0,100")
  ];

  for (const [index, d] of shapes.entries()) {
    assert.ok(d && d.length > 0, `Expected non-empty path d for shape #${index}`);
    const auto = computeAutoPathViewBox(d, 2);
    assert.ok(auto, `Expected bounding box for shape #${index}`);
    const danmu: PathDanmu = { id: `p_${index}`, type: "path", d: auto.d, viewBox: auto.viewBox };
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: `c_${index}`,
      resourceId: danmu.id,
      trackId: "track_1",
      startTime: 0,
      duration: 2000,
      keyframes: []
    };
    const parsed = parseBas(compileClipToBas(clip, danmu));
    assert.equal(parsed.defs.length, 1);
    const vbWidth = Number.parseInt(String(parsed.defs[0]!.attrs.viewBox).split(" ")[2]!, 10);
    assert.ok(Number.isFinite(vbWidth) && vbWidth >= 1, `Invalid parsed viewBox width: ${vbWidth}`);
  }

  assert.equal(rectToPathD({ width: 0, height: 10 }), null);
  assert.equal(circleToPathD({ r: -5 }), null);
  assert.equal(ellipseToPathD({ rx: 10, ry: 0 }), null);
  assert.equal(polylineToPathD("10 20"), null);
});

test("svgPath presets all compile cleanly and pass real bas.js parseBas", () => {
  assert.equal(SVG_PATH_PRESETS.length, 5);
  for (const preset of SVG_PATH_PRESETS) {
    const danmu: PathDanmu = { id: `preset_${preset.id}`, type: "path", d: preset.d, viewBox: preset.viewBox };
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: `clip_${preset.id}`,
      resourceId: danmu.id,
      trackId: "track_1",
      startTime: 0,
      duration: 2000,
      keyframes: []
    };
    const parsed = parseBas(compileClipToBas(clip, danmu));
    assert.equal(parsed.defs.length, 1);
    assert.equal(parsed.defs[0]!.attrs.viewBox, "0 0 100 100");
  }
});

test("svgPath handles negative coordinates, scientific notation, viewBox normalization and width < 1 protection", () => {
  const negBox = computePathBoundingBox("M-2e1 -1.5e1 L3.5e1 2.5e1 C4e1 5e1 -1e1 6e1 0 1e1 Z");
  assert.ok(negBox);
  assert.ok(negBox.minX <= -20);
  assert.ok(negBox.minY <= -15);
  assert.ok(negBox.maxX >= 35);
  assert.ok(negBox.maxY > 25);

  assert.equal(normalizeViewBoxString(" -10, -20 ,  200 ,  150 "), "-10 -20 200 150");
  assert.equal(normalizeViewBoxString("0 0 0 100"), null);

  // width < 1 时自动放大 d 与 viewBox，规避 bas.js parseInt("0.5", 10) === 0
  const tiny = computeAutoPathViewBox("M0 0 H0.5 V0.25 H0 Z");
  assert.ok(tiny);
  assert.equal(tiny.scaled, true);
  assert.ok(tiny.scaleFactor >= 200);
  const parsedVbWidth = Number.parseInt(tiny.viewBox.split(" ")[2]!, 10);
  assert.ok(parsedVbWidth >= 100, `Expected scaled viewBox width >= 100, got ${tiny.viewBox}`);
});

test("svgPath parses CSS colors, alpha, simple transforms, and rejects complex transforms", () => {
  assert.deepEqual(parseSvgColor("#0af"), { kind: "color", color: 0x00aaff, alpha: 1 });
  assert.deepEqual(parseSvgColor("#12345680"), { kind: "color", color: 0x123456, alpha: Number((0x80 / 255).toFixed(4)) });
  assert.deepEqual(parseSvgColor("rgba(255, 128, 0, 0.5)"), { kind: "color", color: 0xff8000, alpha: 0.5 });
  assert.deepEqual(parseSvgColor("rgb(100%, 0%, 50%)"), { kind: "color", color: 0xff0080, alpha: 1 });
  assert.deepEqual(parseSvgColor("crimson"), { kind: "color", color: 0xdc143c, alpha: 1 });
  assert.deepEqual(parseSvgColor("none"), { kind: "none" });
  assert.deepEqual(parseSvgColor("transparent"), { kind: "none" });
  assert.deepEqual(parseSvgColor("url(#grad1)"), { kind: "url" });

  const simple = parseSimpleSvgTransform("translate(10, 20) scale(2)");
  assert.equal(simple.supported, true);
  if (simple.supported) {
    assert.equal(applySimpleTransformToPathD("M1 2 L3 4 Z", simple.transform), "M12 24 L16 28 Z");
  }

  for (const complex of ["rotate(45)", "skewX(15)", "scale(2, 3)", "scale(-1, 1)", "matrix(1, 0.2, 0, 1, 0, 0)"]) {
    assert.equal(parseSimpleSvgTransform(complex).supported, false, `Should reject complex transform: ${complex}`);
  }
});

test("normalizeSvgImportElements outputs percent coordinates, enforces path limit, and compiles cleanly to BAS", () => {
  const multi = normalizeSvgImportElements({
    baseName: "badge",
    rootViewBox: "0, 0,  0.5,  0.5",
    shapes: [
      { tag: "rect", name: "bg", attrs: { x: "0", y: "0", width: "0.5", height: "0.5" }, fill: "#00a1d6" },
      { tag: "circle", name: "dot", attrs: { cx: "0.25", cy: "0.25", r: "0.1" }, fill: "white", stroke: "#ff0000", strokeWidth: "0.02" }
    ]
  });

  assert.deepEqual(multi.warnings, []);
  assert.equal(multi.paths.length, 2);
  for (const item of multi.paths) {
    assert.match(String(item.resource.x), /%$/, "Imported x must be percentage string");
    assert.match(String(item.resource.y), /%$/, "Imported y must be percentage string");
    const vbWidth = Number.parseInt(String(item.resource.viewBox).split(" ")[2]!, 10);
    assert.ok(vbWidth >= 100, `Tiny SVG viewBox must be auto-scaled, got ${item.resource.viewBox}`);
  }
  assert.equal(multi.paths[0]!.resource.fillColor, 0x00a1d6);
  assert.equal(multi.paths[1]!.resource.fillColor, 0xffffff);
  assert.equal(multi.paths[1]!.resource.borderColor, 0xff0000);

  // 超过 MAX_SVG_IMPORT_PATHS 应截断并给出结构化警告
  const manyShapes = Array.from({ length: MAX_SVG_IMPORT_PATHS + 10 }, (_, idx) => ({
    tag: "rect" as const,
    attrs: { x: String(idx), y: "0", width: "10", height: "10" },
    fill: "#ffffff"
  }));
  const capped = normalizeSvgImportElements({ baseName: "heavy", rootViewBox: "0 0 200 200", shapes: manyShapes });
  assert.equal(capped.paths.length, MAX_SVG_IMPORT_PATHS);
  assert.deepEqual(capped.warnings, [
    { code: "pathLimitExceeded", params: { max: MAX_SVG_IMPORT_PATHS, total: MAX_SVG_IMPORT_PATHS + 10 } }
  ]);
});

test("timelineStore.importSvgPaths creates single clip or multi-path group atomically and compiles via real bas.js", () => {
  setActivePinia(createPinia());
  const assetsStore = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();

  const singleResult = normalizeSvgImportElements({
    baseName: "icon",
    rootViewBox: "0 0 100 100",
    shapes: [{ tag: "circle", attrs: { cx: "50", cy: "50", r: "40" }, fill: "#00a1d6" }]
  });
  const importedSingle = timelineStore.importSvgPaths(singleResult.paths, { name: "icon", startTimeMs: 500 });
  assert.equal(importedSingle.groupClipId, null);
  assert.equal(importedSingle.resourceIds.length, 1);
  assert.equal(danmuStore.danmus.length, 1);

  const multiResult = normalizeSvgImportElements({
    baseName: "logo",
    rootViewBox: "0 0 120 80",
    shapes: [
      { tag: "rect", name: "plate", attrs: { x: "0", y: "0", width: "120", height: "80", rx: "8" }, fill: "#222222" },
      { tag: "polygon", name: "play", attrs: { points: "45,20 85,40 45,60" }, fill: "#ffffff" }
    ]
  });
  const importedMulti = timelineStore.importSvgPaths(multiResult.paths, { name: "logo", startTimeMs: 1000 });
  assert.ok(importedMulti.groupClipId, "Multi-path SVG should import as a TimelineGroupClip");
  assert.equal(importedMulti.resourceIds.length, 2);
  assert.equal(assetsStore.assets.length, 3);

  const compiled = compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus);
  const parsed = parseBas(compiled);
  assert.equal(parsed.defs.length, 3);
  for (const def of parsed.defs) {
    assert.equal(def.type, "DefPath");
    const vbWidth = Number.parseInt(String(def.attrs.viewBox).split(" ")[2]!, 10);
    assert.ok(Number.isFinite(vbWidth) && vbWidth >= 1);
  }
});
