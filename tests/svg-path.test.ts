import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { PathDanmu } from "../src/types/danmu";
import type { TimelineResourceClip } from "../src/types/timeline";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { createPathDanmu } from "../src/core/danmuFactory";
import {
  applySimpleTransformToPathD,
  applyTransformToPathD,
  circleToPathD,
  composeSvgTransforms,
  computeAutoPathViewBox,
  computePathBoundingBox,
  ellipseToPathD,
  lineToPathD,
  MAX_SVG_IMPORT_PATHS,
  normalizeSvgImportElements,
  normalizeViewBoxString,
  parseSimpleSvgTransform,
  parseSvgTransform,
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

test("svgPath treats initial lowercase m as absolute coordinates under transforms and matches uppercase M", () => {
  const simple = parseSimpleSvgTransform("translate(10, 20) scale(2)");
  assert.equal(simple.supported, true);
  if (!simple.supported) return;

  const absTransformed = applySimpleTransformToPathD("M1 2 L3 4 H1 Z", simple.transform);
  const relTransformed = applySimpleTransformToPathD("m1 2 l2 2 h-2 z", simple.transform);
  const absBox = computePathBoundingBox(absTransformed);
  const relBox = computePathBoundingBox(relTransformed);
  assert.deepEqual(relBox, absBox);
  assert.deepEqual(relBox, { minX: 12, minY: 24, maxX: 16, maxY: 28, width: 4, height: 4 });

  // Multi-subpath: second `m` after `Z` is relative to previous subpath start `(10, 10)`, not origin.
  const multiSub = applySimpleTransformToPathD("M10 10 L20 10 L20 20 Z m5 5 l10 0 l0 10 z", simple.transform);
  const multiBox = computePathBoundingBox(multiSub);
  assert.deepEqual(multiBox, { minX: 30, minY: 40, maxX: 60, maxY: 70, width: 30, height: 30 });

  // Relative vs absolute equivalence across all path commands (m/l/h/v/c/s/q/t/a/z) under general 2D affine matrix
  const affine = parseSvgTransform("translate(25, -10) rotate(33, 10, 20) scale(-1.5, 0.8) skewX(12)");
  assert.equal(affine.supported, true);
  if (affine.supported) {
    const absCmds = "M10 10 L20 15 H30 V25 C35 25 40 35 45 30 S55 20 60 30 Q65 40 70 30 T80 30 A12 6 20 0 1 92 40 Z";
    const relCmds = "m10 10 l10 5 h10 v10 c5 0 10 10 15 5 s10 -10 15 0 q5 10 10 0 t10 0 a12 6 20 0 1 12 10 z";
    assert.equal(applyTransformToPathD(relCmds, affine.transform), applyTransformToPathD(absCmds, affine.transform));
    assert.deepEqual(
      computePathBoundingBox(applyTransformToPathD(relCmds, affine.transform)),
      computePathBoundingBox(applyTransformToPathD(absCmds, affine.transform))
    );
  }

  // Full pipeline inside 0 0 100 100 viewBox -> timeline -> compile -> real bas.js parseBas
  setActivePinia(createPinia());
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();
  const imported = normalizeSvgImportElements({
    baseName: "rel-vs-abs",
    rootViewBox: "0 0 100 100",
    shapes: [
      { tag: "path", name: "abs", attrs: { d: "M1 2 L3 4 H1 Z" }, transform: simple.transform, fill: "#ffffff" },
      { tag: "path", name: "rel", attrs: { d: "m1 2 l2 2 h-2 z" }, transform: simple.transform, fill: "#ffffff" }
    ]
  });
  assert.deepEqual(
    computePathBoundingBox(imported.paths[1]!.resource.d),
    computePathBoundingBox(imported.paths[0]!.resource.d)
  );
  timelineStore.importSvgPaths(imported.paths, { name: "rel-vs-abs", startTimeMs: 0 });
  const parsed = parseBas(compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus));
  assert.equal(parsed.defs.length, 2);
  assert.deepEqual(
    computePathBoundingBox(String(parsed.defs[1]!.attrs.d)),
    computePathBoundingBox(String(parsed.defs[0]!.attrs.d))
  );
});

test("svgPath parses and applies full 2D affine transforms (rotate, non-uniform/negative scale, skew, matrix) and compiles to BAS", () => {
  const closeTo = (actual: number, expected: number, eps = 0.02) =>
    assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} to be within ${eps} of ${expected}`);

  // 1. rotate(angle, cx, cy): center (50, 50) remains invariant; H/V expand to L
  const rotCenter = parseSvgTransform("rotate(45, 50, 50)");
  assert.equal(rotCenter.supported, true);
  if (rotCenter.supported) {
    const centerTransformed = applyTransformToPathD("M50 50 L60 50", rotCenter.transform);
    assert.match(centerTransformed, /^M50 50 L/);

    const rot90 = parseSvgTransform("rotate(90)");
    assert.equal(rot90.supported, true);
    if (rot90.supported) {
      const rectD = applyTransformToPathD("M0 0 H10 V20 H0 Z", rot90.transform);
      assert.equal(/[HVhv]/.test(rectD), false, "Rotated path must expand H/V to L");
      const box = computePathBoundingBox(rectD)!;
      closeTo(box.minX, -20);
      closeTo(box.maxX, 0);
      closeTo(box.minY, 0);
      closeTo(box.maxY, 10);
    }
  }

  // 2. Non-uniform scale + negative mirror (including A arc sweep flip when det < 0)
  const nonUniform = parseSvgTransform("scale(2, 0.5)");
  assert.equal(nonUniform.supported, true);
  if (nonUniform.supported) {
    const circleScaled = applyTransformToPathD("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z", nonUniform.transform);
    const box = computePathBoundingBox(circleScaled)!;
    closeTo(box.minX, 0);
    closeTo(box.maxX, 200);
    closeTo(box.minY, 0);
    closeTo(box.maxY, 50);
  }

  const mirrorX = parseSvgTransform("scale(-1, 1)");
  assert.equal(mirrorX.supported, true);
  if (mirrorX.supported) {
    const mirroredArc = applyTransformToPathD("M0 50 A50 50 0 1 0 100 50", mirrorX.transform);
    assert.match(mirroredArc, /A50 50 0 1 1 -100 50/, "Negative det must flip arc sweep flag");
    const box = computePathBoundingBox(mirroredArc)!;
    closeTo(box.minX, -100);
    closeTo(box.maxX, 0);
    closeTo(box.minY, 50);
    closeTo(box.maxY, 100);
  }

  // Double negative mirror (det > 0) preserves sweep flag
  const mirrorBoth = parseSvgTransform("scale(-1, -1)");
  assert.equal(mirrorBoth.supported, true);
  if (mirrorBoth.supported) {
    const rotated180 = applyTransformToPathD("M0 50 A50 50 0 1 0 100 50", mirrorBoth.transform);
    assert.match(rotated180, /A50 50 0 1 0 -100 -50/);
  }

  // 3. Skew + general matrix + nested transform composition
  const skewX = parseSvgTransform("skewX(30)");
  assert.equal(skewX.supported, true);
  if (skewX.supported) {
    const skewed = applyTransformToPathD("M0 0 H10 V10 H0 Z", skewX.transform);
    const box = computePathBoundingBox(skewed)!;
    closeTo(box.minX, 0);
    closeTo(box.maxX, 10 + 10 * Math.tan((30 * Math.PI) / 180));
    closeTo(box.minY, 0);
    closeTo(box.maxY, 10);

    // Skewing a circle transforms the ellipse smoothly and matches analytical bounds
    const skewedArc = applyTransformToPathD("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z", skewX.transform);
    const arcBox = computePathBoundingBox(skewedArc)!;
    const t30 = Math.tan((30 * Math.PI) / 180);
    // For x' = 50 + 50 cos t + t30*(50 + 50 sin t), max/min offset is 50 * sqrt(1 + t30^2)
    const expectedHalfWidth = 50 * Math.hypot(1, t30);
    closeTo(arcBox.minX, 50 + 50 * t30 - expectedHalfWidth, 0.2);
    closeTo(arcBox.maxX, 50 + 50 * t30 + expectedHalfWidth, 0.2);
    closeTo(arcBox.minY, 0, 0.2);
    closeTo(arcBox.maxY, 100, 0.2);
  }

  const nestedOuter = parseSvgTransform("translate(100, 50) rotate(90)");
  const nestedInner = parseSvgTransform("scale(-2, 1)");
  const combinedInline = parseSvgTransform("translate(100, 50) rotate(90) scale(-2, 1)");
  assert.equal(nestedOuter.supported && nestedInner.supported && combinedInline.supported, true);
  if (nestedOuter.supported && nestedInner.supported && combinedInline.supported) {
    const composed = composeSvgTransforms(nestedOuter.transform, nestedInner.transform);
    assert.equal(
      applyTransformToPathD("m1 2 l3 4 h-2 z", composed),
      applyTransformToPathD("m1 2 l3 4 h-2 z", combinedInline.transform)
    );
  }

  // 4. borderWidth scales by sqrt(|det|) and compiles cleanly via real bas.js parseBas
  const scaledNegative = parseSvgTransform("scale(-2, 2)");
  const skewedUnit = parseSvgTransform("skewY(-20)");
  assert.equal(scaledNegative.supported && skewedUnit.supported, true);
  if (scaledNegative.supported && skewedUnit.supported) {
    const normalized = normalizeSvgImportElements({
      baseName: "affine-shapes",
      rootViewBox: "-120 -120 240 240",
      shapes: [
        {
          tag: "rect",
          name: "mirrored-rect",
          attrs: { x: "10", y: "10", width: "40", height: "20", rx: "5" },
          fill: "#00a1d6",
          stroke: "#ffffff",
          strokeWidth: "3",
          transform: scaledNegative.transform
        },
        {
          tag: "ellipse",
          name: "skewed-ellipse",
          attrs: { cx: "30", cy: "30", rx: "20", ry: "10" },
          fill: "#ff6699",
          stroke: "#112233",
          strokeWidth: "2",
          transform: skewedUnit.transform
        }
      ]
    });
    assert.equal(normalized.paths[0]!.resource.borderWidth, 6);
    assert.equal(normalized.paths[1]!.resource.borderWidth, 2);

    setActivePinia(createPinia());
    const danmuStore = useDanmuStore();
    const timelineStore = useTimelineStore();
    timelineStore.importSvgPaths(normalized.paths, { name: "affine-shapes", startTimeMs: 0 });
    const parsed = parseBas(compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus));
    assert.equal(parsed.defs.length, 2);
  }

  // 5. Invalid syntax or singular/degenerate matrices remain rejected
  for (const invalid of [
    "scale(0)",
    "scale(2, 0)",
    "rotate(45, 10)",
    "rotate(45deg)",
    "skewX(90)",
    "skewY(-90)",
    "matrix(1, 2, 2, 4, 0, 0)",
    "translate(10,,20)",
    "unknownFn(1, 2)"
  ]) {
    assert.equal(parseSvgTransform(invalid).supported, false, `Should reject invalid/singular transform: ${invalid}`);
  }
});
