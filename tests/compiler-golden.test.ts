import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { convertParsedBas } from "../src/core/basImport";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { parseBas } from "./helpers/basParser";
import { assertGolden, stabilizeImport, toGoldenJson } from "./helpers/golden";
import { createPathDanmu } from "../src/core/danmuFactory";
import {
  buildParametricShapePath, buildScreenCutoutMaskPath, invertPathDanmuToCutoutMask, type ParametricShapeSpec
} from "../src/core/parametricShapes";

test("#181: all shape families and single-path masks round trip through the BAS runtime", () => {
  const reference = { width: 1920, height: 1080 };
  const size = { width: 100, height: 40 };
  const specs: ParametricShapeSpec[] = [
    { kind: "roundedRect", ...size, rx: [0, 10, 20, 5] },
    { kind: "polygonStar", sides: 7, innerRatio: 0.4, rotationDeg: -80 },
    { kind: "ringSector", innerRatio: 0.65, startAngleDeg: -90, sweepAngleDeg: 360 },
    { kind: "speechBubble", ...size, tailSide: "top", tailOffset: 0.25, tailLength: 15, tailWidth: 10, cornerRadius: 6 },
    { kind: "parametricArrow", ...size, shaftRatio: 0.6, headLengthRatio: 0.2, bidirectional: true },
    { kind: "cornerFrame", ...size, armRatio: 0.7, thickness: 2, crosshair: false }
  ];
  const paths = specs.map(spec => buildParametricShapePath(spec, reference));
  const inverted = invertPathDanmuToCutoutMask(createPathDanmu(paths[2]), reference, { pannable: false });
  assert.ok(inverted);
  paths.push(inverted, buildScreenCutoutMaskPath({ kind: "letterbox", ratio: 2.35, pannable: false }, reference),
    buildScreenCutoutMaskPath({ kind: "circle", pannable: true, cxPct: 50, cyPct: 50, widthPct: 25, heightPct: 25,
      cornerRadius: 0, sides: 5, innerRatio: 0.5 }, reference));
  const danmus = paths.map((path, i) => createPathDanmu({ ...path, id: `p${i}` }));
  const tracks: TimelineTrack[] = danmus.map((danmu, i) => ({
    id: `track${i}`, name: "", visible: true, locked: false, type: "danmu",
    clips: [{ kind: "resource", id: `c${i}`, trackId: `track${i}`, resourceId: danmu.id, startTime: 0, duration: 3000,
      keyframes: i === 8 ? [{ id: "move", timeMs: 2000, properties: { x: "-80%", y: "-90%" }, easing: "ease-in-out" }] : [] }]
  }));
  const diagnostics: unknown[] = [];
  const code = compileTimelineToBas(tracks, danmus, { onDiagnostic: d => diagnostics.push(d) });
  assert.deepEqual(diagnostics, []);
  const parsed = parseBas(code);
  assert.equal(parsed.defs.length, 9);
  const { objects, warnings } = convertParsedBas(parsed, { startTimeMs: 0, referenceSize: reference });
  assert.deepEqual(warnings, []);
  assert.equal(objects.length, 9);
  paths.forEach((path, i) => {
    const { resource, keyframes } = objects.find(o => o.name === `obj_c${i}`)!;
    assert.ok(resource.type === "path");
    for (const key of ["d", "viewBox", "width", "height", "x", "y"] as const) {
      assert.equal(resource[key] ?? (key === "x" || key === "y" ? "0%" : undefined), path[key], `${i}: ${key}`);
    }
    if (i === 8) {
      const move = keyframes.find(k => k.timeMs === 2000)!;
      assert.deepEqual(move.properties, { x: "-80%", y: "-90%" });
      assert.equal(move.easing, "ease-in-out");
    }
  });
});

type CompilerFixture = { danmus: AnyDanmu[]; tracks: TimelineTrack[] };

const fixtureDir = path.resolve(import.meta.dirname, "fixtures/compiler");
const fixtureNames = fs
  .readdirSync(fixtureDir)
  .filter((file) => file.endsWith(".json") && !file.endsWith(".import.json"))
  .map((file) => file.slice(0, -".json".length))
  .sort();

const readFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(fixtureDir, `${name}.json`), "utf8")) as CompilerFixture;

for (const name of fixtureNames) {
  test(`compiler golden: ${name}`, () => {
    const fixture = readFixture(name);
    const options = { audioResourceIds: ["audio_1"] };
    const code = compileTimelineToBas(fixture.tracks, fixture.danmus, options);
    assertGolden(path.join(fixtureDir, `${name}.bas`), code);
    assert.equal(compileTimelineToBas(fixture.tracks, fixture.danmus, { ...options, dedupeTemplates: false }), code);
    const templated = compileTimelineToBas(fixture.tracks, fixture.danmus, {
      ...options,
      dedupeTemplates: true
    });
    assert.ok(templated.length <= code.length);

    // 编译结果必须能被真实 bas.js 解析，并且能经导入链路还原为对象。
    const imported = stabilizeImport(convertParsedBas(parseBas(code)));
    assertGolden(path.join(fixtureDir, `${name}.import.json`), toGoldenJson(imported));
    assert.deepEqual(stabilizeImport(convertParsedBas(parseBas(templated))), imported);
  });
}

test("compiler: per-clip errors are reported through onError without dropping other clips", () => {
  const fixture = readFixture("button-and-path");
  const errors: string[] = [];
  const code = compileTimelineToBas(fixture.tracks, fixture.danmus.slice(1), { onError: (message) => errors.push(message) });
  assert.deepEqual(errors, ["Clip cb: Missing resource for clip cb"]);
  assert.match(code, /def path obj_cp/);
});

test("compiler: onRange line numbers point at each clip's code", () => {
  const fixture = readFixture("button-and-path");
  const ranges: Array<{ clipId: string; startLine: number; endLine: number }> = [];
  const code = compileTimelineToBas(fixture.tracks, fixture.danmus, {
    onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
  });
  const lines = code.split("\n");
  for (const range of ranges) {
    assert.match(lines[range.startLine - 1]!, new RegExp(`^def \\w+ obj_${range.clipId} \\{$`));
  }
  assert.deepEqual(
    ranges.map((range) => range.clipId),
    ["cb", "cp"]
  );
});

test("compiler: text strokeColor=0x000000 clamps to 0x000001 only when merged strokeWidth > 0, without mutating model", () => {
  const baseClip = (id: string, resourceId: string, effects?: TimelineResourceClip["effects"]): TimelineResourceClip => ({
    kind: "resource",
    id,
    resourceId,
    trackId: "track_1",
    startTime: 0,
    duration: 3000,
    keyframes: [],
    ...(effects ? { effects } : {})
  });

  for (const rawColor of [0, "0", "#000000", "#000", "0x000000", "0X000000", "0x0"] as unknown[]) {
    const text = {
      id: "t_black",
      type: "text",
      content: "白字黑边",
      strokeWidth: 2,
      strokeColor: rawColor
    } as AnyDanmu;
    const bas = compileClipToBas(baseClip("c_black", text.id), text);
    assert.match(bas, /\bstrokeWidth = 2\b/);
    assert.match(bas, /\bstrokeColor = 0x000001\b/);
    assert.equal(parseBas(bas).defs[0]!.attrs.strokeColor, 1);
    assert.equal((text as { strokeColor?: unknown }).strokeColor, rawColor);
  }

  // strokeWidth = 0 或未设置时不强行改写纯黑描边。
  const zeroWidth = { id: "t_sw0", type: "text", content: "无边", strokeWidth: 0, strokeColor: 0 } as AnyDanmu;
  const zeroWidthBas = compileClipToBas(baseClip("c_sw0", zeroWidth.id), zeroWidth);
  assert.match(zeroWidthBas, /\bstrokeColor = 0x000000\b/);

  // 合并特效 defStyle 后再判断 strokeWidth：特效把 strokeWidth 从 0 提到 2 时应钳制为 0x000001。
  const effectStrokeOn = {
    id: "fx_sw2",
    pluginId: "test-outline",
    pluginVersion: "1.0.0",
    apiVersion: 2 as const,
    params: {},
    patch: { defStyle: { strokeWidth: 2 } },
    range: [0, 1] as [number, number],
    span: [0, 3000] as [number, number]
  };
  const effectOnBas = compileClipToBas(baseClip("c_fx_on", zeroWidth.id, [effectStrokeOn]), zeroWidth);
  assert.match(effectOnBas, /\bstrokeWidth = 2\b/);
  assert.match(effectOnBas, /\bstrokeColor = 0x000001\b/);

  // 反之，特效把 strokeWidth 压回 0 时保留 0x000000。
  const withWidth = { id: "t_sw2", type: "text", content: "黑边", strokeWidth: 2, strokeColor: 0 } as AnyDanmu;
  const effectOffBas = compileClipToBas(
    baseClip("c_fx_off", withWidth.id, [{ ...effectStrokeOn, id: "fx_sw0", patch: { defStyle: { strokeWidth: 0 } } }]),
    withWidth
  );
  assert.match(effectOffBas, /\bstrokeColor = 0x000000\b/);

  // 空字符串不应被 Number("") 误当成 0x000000。
  const emptyColor = { id: "t_empty", type: "text", content: "空色", strokeWidth: 2, strokeColor: "" } as unknown as AnyDanmu;
  const emptyColorBas = compileClipToBas(baseClip("c_empty", emptyColor.id), emptyColor);
  assert.doesNotMatch(emptyColorBas, /\bstrokeColor = 0x000001\b/);

  // path 的 borderColor 走 rgbaFormat，不受影响（默认 0x000000 仍省略）。
  const pathDanmu = {
    id: "p_black",
    type: "path",
    d: "M0 0 L10 10",
    viewBox: "0 0 10 10",
    borderWidth: 2,
    borderColor: 0
  } as AnyDanmu;
  const pathBas = compileClipToBas(baseClip("c_path", pathDanmu.id), pathDanmu);
  assert.doesNotMatch(pathBas, /\bborderColor = 0x000001\b/);

  // 工程保存与重新加载保留原始 strokeColor（0），仅编译输出为 0x000001。
  const serialized = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_stroke",
    name: "Stroke",
    assets: [{ id: "t_sw2", type: "text", binId: null, danmu: withWidth }],
    bins: [],
    tracks: [{ id: "track_1", name: "T1", type: "danmu", visible: true, muted: false, locked: false, clips: [baseClip("c1", "t_sw2")] }]
  });
  const reloaded = normalizeProjectData(JSON.parse(JSON.stringify(serialized)));
  const reloadedAsset = reloaded.assets[0]!;
  assert.equal(reloadedAsset.type, "text");
  assert.equal(reloadedAsset.danmu.strokeColor, 0);
});
