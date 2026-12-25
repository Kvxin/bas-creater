import test from "node:test";
import assert from "node:assert/strict";
import type { TextDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { convertParsedBas } from "../src/core/basImport";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import {
  BEZIER_QUICK_CURVES,
  bezierPointToCanvas,
  buildCubicBezierSvgPath,
  canonicalizeEasing,
  canvasPointToBezier,
  evaluateEasing,
  getCubicBezierViewport,
  isValidEasing,
  parseCubicBezier,
  reverseEasing,
  resolveCubicBezierPoints,
  resolveEasingBadge,
  resolveEasingMode,
  resolveEasingModeUpdate,
  resolveQuickBezierId,
  resolveStepsEasingValue,
  sliceEasingRange,
  splitEasingAtTime
} from "../src/core/easing";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import { AppError } from "../src/core/errors";
import { evaluateClipZAtTime, getEffectiveKeyframePropertiesAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION } from "../src/core/projectSchema";
import { splitClipAnimation } from "../src/core/splitClip";
import fadeInPlugin from "../src/effects/plugins/fade-in/index";
import { parseBas } from "./helpers/basParser";

const makeText = (id = "t1", extra: Partial<TextDanmu> = {}): TextDanmu => ({
  id,
  type: "text",
  content: "hello",
  x: "0%",
  y: "0%",
  opacity: 1,
  ...extra
});

test("easing evaluation: keyframes.ts applies ease-in and preserves cubic-bezier overshoot while clamping opacity", () => {
  const resource = makeText("t_eval", { x: "0%", opacity: 0 });
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_eval",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    z: 0,
    keyframes: [
      {
        id: "kf_1",
        timeMs: 1000,
        properties: { x: "100%", z: 100 },
        interpolation: "linear",
        easing: "ease-in"
      },
      {
        id: "kf_2",
        timeMs: 2000,
        properties: { x: "200%", opacity: 1 },
        interpolation: "linear",
        easing: "cubic-bezier(0.34, 1.56, 0.64, 1)"
      }
    ]
  };

  // ease-in 在中点 t=0.5 处进度约 0.3154，远小于线性 0.5。
  const midEaseIn = getEffectiveKeyframePropertiesAtTime(resource, clip, 500);
  const midX = Number.parseFloat(String(midEaseIn.x));
  assert.ok(midX > 25 && midX < 38, `Expected ease-in midpoint x around 31.5%, got ${midEaseIn.x}`);
  const midZ = evaluateClipZAtTime(clip, 500);
  assert.ok(midZ > 25 && midZ < 38, `Expected ease-in midpoint z around 31.5, got ${midZ}`);

  // cubic-bezier(0.34, 1.56, 0.64, 1) 是过冲曲线：位置应超过 200%，但 opacity 须属性级钳制到 [0, 1]。
  const midOvershoot = getEffectiveKeyframePropertiesAtTime(resource, clip, 1600);
  const overshootX = Number.parseFloat(String(midOvershoot.x));
  assert.ok(overshootX > 200, `Expected overshoot x > 200%, got ${midOvershoot.x}`);
  assert.ok(
    typeof midOvershoot.opacity === "number" && midOvershoot.opacity <= 1 && midOvershoot.opacity >= 0,
    `Expected opacity clamped to [0, 1], got ${midOvershoot.opacity}`
  );
});

test("easing compiler: compiles preset and cubic-bezier natively and passes real bas.js parseBas", () => {
  const resource = makeText("t_comp", { x: "10%", y: "20%" });
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_comp",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 3000,
    keyframes: [
      {
        id: "kf_1",
        timeMs: 1000,
        properties: { x: "60%" },
        interpolation: "linear",
        easing: "ease-out"
      },
      {
        id: "kf_2",
        timeMs: 2500,
        properties: { y: "80%" },
        interpolation: "linear",
        easing: "cubic-bezier(0.22, 1, 0.36, 1)"
      }
    ]
  };

  const bas = compileClipToBas(clip, resource);
  assert.match(bas, /set obj_c_comp \{ x = 60% \} 1s, "ease-out"/);
  assert.match(bas, /then set obj_c_comp \{ y = 80% \} 1\.5s, "cubic-bezier\(0\.22, 1, 0\.36, 1\)"/);

  const parsed = parseBas(bas);
  assert.equal(parsed.defs.length, 1);
  const reimported = convertParsedBas(parsed);
  assert.deepEqual(reimported.warnings, []);
  const reKeyframes = reimported.objects[0]!.keyframes;
  assert.equal(reKeyframes.find(kf => kf.timeMs === 1000)?.easing, "ease-out");
  assert.equal(reKeyframes.find(kf => kf.timeMs === 2500)?.easing, "cubic-bezier(0.22, 1, 0.36, 1)");
});

test("easing splitClip: splits an eased segment via De Casteljau so left+right match original curve", () => {
  const resource = makeText("t_split", { x: "0%" });
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_split",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    keyframes: [
      {
        id: "kf_1",
        timeMs: 2000,
        properties: { x: "100%" },
        interpolation: "linear",
        easing: "cubic-bezier(0.22, 1, 0.36, 1)"
      }
    ]
  };

  const split = splitClipAnimation(clip, resource, 800);
  const leftClip: TimelineResourceClip = { ...clip, duration: 800, keyframes: split.leftKeyframes };
  const rightClip: TimelineResourceClip = {
    ...clip,
    id: "c_split_r",
    startTime: 800,
    duration: 1200,
    overrides: split.rightProperties,
    keyframes: split.rightKeyframes
  };

  // 左右子曲线在任意采样点与原曲线误差应 < 0.05%（对应归一化误差 < 5e-4）
  for (const sampleMs of [100, 300, 600, 800, 1000, 1400, 1800]) {
    const origX = Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, clip, sampleMs).x));
    const subX =
      sampleMs <= 800
        ? Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, leftClip, sampleMs).x))
        : Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, rightClip, sampleMs - 800).x));
    assert.ok(
      Math.abs(origX - subX) < 0.05,
      `Mismatch at ${sampleMs}ms: orig=${origX}%, split=${subX}%`
    );
  }

  // 两半都能正常编译且通过真实 parseBas
  assert.doesNotThrow(() => parseBas(compileClipToBas(leftClip, resource)));
  assert.doesNotThrow(() => parseBas(compileClipToBas(rightClip, resource)));
});

test("easing compiler: trimmed eased window, fade-in effect composition, and 3D camera baking parse cleanly", () => {
  const resource = makeText("t_trim", { x: "0%", opacity: 1 });
  const fade = buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { id: "fx_1", span: [0, 500] }, 2000);
  const trimmedClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_trim",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 1200,
    baseKeyframeTimeMs: -400,
    keyframes: [
      {
        id: "kf_1",
        timeMs: 1600,
        properties: { x: "100%" },
        interpolation: "linear",
        easing: "ease-in-out"
      }
    ],
    effects: [fade]
  };
  const trimmedBas = compileClipToBas(trimmedClip, resource);
  assert.match(trimmedBas, /cubic-bezier\(/);
  assert.doesNotThrow(() => parseBas(trimmedBas));

  // 3D 摄像机烘焙含缓动关键帧
  const camTracks: TimelineTrack[] = [
    {
      id: "track_1",
      name: "Track 1",
      type: "danmu",
      visible: true,
      locked: false,
      clips: [
        {
          kind: "resource",
          id: "c_3d",
          resourceId: resource.id,
          trackId: "track_1",
          startTime: 0,
          duration: 2000,
          threeD: true,
          z: 20,
          keyframes: [
            {
              id: "kf_3d",
              timeMs: 2000,
              properties: { x: "80%" },
              interpolation: "linear",
              easing: "ease-in"
            }
          ]
        }
      ],
      subTracks: [
        {
          id: "cam_track",
          kind: "camera",
          name: "Camera 1",
          visible: true,
          locked: false,
          clips: [
            {
              kind: "camera",
              id: "cam_1",
              trackId: "cam_track",
              startTime: 0,
              duration: 2000,
              scope: "track",
              camera: { camX: 0, camY: 0, camZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0, fov: 55 },
              keyframes: [{ id: "ckf_1", timeMs: 2000, properties: { camX: 25 }, interpolation: "linear" }]
            }
          ]
        }
      ]
    }
  ];
  const bakedBas = compileTimelineToBas(camTracks, [resource]);
  assert.doesNotThrow(() => parseBas(bakedBas));
});

test("serial easing keeps tenths of a millisecond without inventing parallel conflicts", () => {
  const imported = convertParsedBas(parseBas(`
def text t { duration = 1s }
set t { scale = 3 } 0.0667s, "ease-in"
then set t { scale = 2 } 0.0666s, "ease-out"
then set t { scale = 1 } 0.0667s
`));
  assert.deepEqual(imported.warnings, []);
  assert.deepEqual(imported.objects[0]!.keyframes.map(k => [k.timeMs, k.properties.scale, k.easing]), [
    [0, 1, undefined],
    [66.7, 3, "ease-in"],
    [133.3, 2, "ease-out"],
    [200, 1, undefined]
  ]);
});

test("convertParsedBas quantizes declared duration to 0.1ms without promoting sub-tenth durations to 4s", () => {
  const imported = convertParsedBas(parseBas(`
def text a { duration = 2.0333s }
def text b { duration = 0.00001s }
def text c {}
`));
  assert.equal(imported.objects[0]!.durationMs, 2033.3);
  assert.equal(imported.objects[1]!.durationMs, 0);
  assert.equal(imported.objects[2]!.durationMs, 4000);
});

test("easing basImport: lossless round-trip for single chain and conflict fallback for parallel different easings", () => {
  const losslessSource = `
def text t {
    content = "curve"
    x = 10%
    duration = 3s
}
set t { x = 50% } 1s, "ease-in"
then set t { x = 90% } 1s, "cubic-bezier(0.22, 1, 0.36, 1)"
`;
  const imported = convertParsedBas(parseBas(losslessSource));
  assert.deepEqual(imported.warnings, []);
  const kfs = imported.objects[0]!.keyframes;
  assert.deepEqual(
    kfs.map(kf => ({ timeMs: kf.timeMs, easing: kf.easing })),
    [
      { timeMs: 0, easing: undefined },
      { timeMs: 1000, easing: "ease-in" },
      { timeMs: 2000, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    ]
  );

  const conflictSource = `
def text p {
    content = "conflict"
    alpha = 0.5
}
set p { x = 30% } 1s, "ease-in"
set p { alpha = 1 } 1s, "ease-out"
`;
  const conflicted = convertParsedBas(parseBas(conflictSource));
  assert.ok(conflicted.warnings.some(w => w.code === "easingApproximated"));
  assert.ok(conflicted.objects[0]!.keyframes.length > 3);
});

test("projectSchema validates keyframe easing and rejects invalid easing strings", () => {
  const buildProject = (easing: unknown) => ({
    version: PROJECT_VERSION,
    id: "proj_easing",
    name: "Easing",
    assets: [{ id: "t1", type: "text", binId: null, danmu: { id: "t1", type: "text", content: "hi" } }],
    bins: [],
    tracks: [
      {
        id: "track_1",
        name: "Track 1",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "c1",
            resourceId: "t1",
            trackId: "track_1",
            startTime: 0,
            duration: 2000,
            keyframes: [{ id: "kf_1", timeMs: 1000, properties: { x: "50%" }, interpolation: "linear", easing }]
          }
        ]
      }
    ]
  });

  for (const valid of [
    undefined,
    "linear",
    "ease",
    "ease-in",
    "ease-out",
    "ease-in-out",
    "cubic-bezier(0.22, 1, 0.36, 1)",
    "steps(4)",
    "steps(4, end)"
  ]) {
    assert.equal(normalizeProjectData(buildProject(valid)).version, PROJECT_VERSION);
  }

  for (const invalid of [
    "bogus",
    "cubic-bezier(-0.1, 0, 1, 1)",
    "cubic-bezier(0, 0, 1.5, 1)",
    123,
    "steps(0)",
    "steps(1, jump-none)"
  ]) {
    assert.throws(
      () => normalizeProjectData(buildProject(invalid)),
      (err: unknown) => err instanceof AppError && err.code === "INVALID_PROJECT_SCHEMA",
      `Expected INVALID_PROJECT_SCHEMA for easing ${JSON.stringify(invalid)}`
    );
  }
});

test("easing.ts: presets, cubic-bezier validation, De Casteljau split accuracy (< 1e-4) and degenerate overshoot guard", () => {
  assert.equal(evaluateEasing("linear", 0), 0);
  assert.equal(evaluateEasing("linear", 0.37), 0.37);
  assert.equal(evaluateEasing("linear", 1), 1);
  assert.equal(canonicalizeEasing("  EASE-OUT "), "ease-out");
  assert.equal(canonicalizeEasing("cubic-bezier(0.22, 1.0, 0.36, 1)"), "cubic-bezier(0.22, 1, 0.36, 1)");
  assert.equal(isValidEasing("cubic-bezier(0.34, 1.56, 0.64, 1)"), true);
  assert.equal(isValidEasing("cubic-bezier(-0.01, 0, 0.5, 1)"), false);
  assert.equal(isValidEasing("cubic-bezier(0, 0, 1.01, 1)"), false);
  assert.equal(parseCubicBezier("cubic-bezier(0.2, 0.5, 0.8)"), null);

  // De Casteljau 拆分拼接误差验证（含标准预设与过冲曲线）
  const monotonicCurves = ["ease", "ease-in", "ease-out", "ease-in-out", "cubic-bezier(0.22, 1, 0.36, 1)"];
  const verifySplitAccuracy = (curve: string, tSplit: number) => {
    const ySplit = evaluateEasing(curve, tSplit);
    const { left, right } = splitEasingAtTime(curve, tSplit);
    assert.equal(left.fallbackLinear, false, `Unexpected fallback on left split for ${curve} @ ${tSplit}`);
    assert.equal(right.fallbackLinear, false, `Unexpected fallback on right split for ${curve} @ ${tSplit}`);

    for (let step = 1; step < 20; step += 1) {
      const t = step / 20;
      const expected = evaluateEasing(curve, t);
      const reconstructed =
        t <= tSplit
          ? ySplit * evaluateEasing(left.easing, t / tSplit)
          : ySplit + (1 - ySplit) * evaluateEasing(right.easing, (t - tSplit) / (1 - tSplit));
      assert.ok(
        Math.abs(expected - reconstructed) < 1e-4,
        `Subdivision error >= 1e-4 for ${curve} @ split=${tSplit}, t=${t}: expected=${expected}, got=${reconstructed}`
      );
    }
  };
  for (const curve of monotonicCurves) {
    for (const tSplit of [0.2, 0.37, 0.5, 0.73]) {
      verifySplitAccuracy(curve, tSplit);
    }
  }
  for (const tSplit of [0.15, 0.55, 0.75]) {
    verifySplitAccuracy("cubic-bezier(0.34, 1.56, 0.64, 1)", tSplit);
  }

  // 退化过冲边界：cubic-bezier(0.34, 1.56, 0.64, 1) 在 y(u) 穿过 1.0 的切分点处 Δy ≈ 0，右段应安全降级不除零。
  let crossingT = 0.5;
  let low = 0.2;
  let high = 0.9;
  for (let i = 0; i < 40; i += 1) {
    const mid = (low + high) / 2;
    if (evaluateEasing("cubic-bezier(0.34, 1.56, 0.64, 1)", mid) < 1) low = mid;
    else high = mid;
    crossingT = mid;
  }
  const degenerate = sliceEasingRange("cubic-bezier(0.34, 1.56, 0.64, 1)", crossingT, 1);
  assert.equal(degenerate.fallbackLinear, true);
  assert.equal(degenerate.easing, undefined);
});

test("easing compiler: composeOpacity preserves disjoint eased opacity and samples overlapping fade-in", () => {
  const resource = makeText("t_op", { opacity: 1 });
  const fade = buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { id: "fx_fade", span: [0, 500] }, 2000);

  // 非重叠区间：[0, 500] 淡入，[1000, 2000] 宿主 ease-out 淡出，应直接保留 ease-out
  const disjointClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_disjoint",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    effects: [fade],
    keyframes: [
      { id: "kf_1", timeMs: 1000, properties: { opacity: 1 }, interpolation: "linear" },
      { id: "kf_2", timeMs: 2000, properties: { opacity: 0 }, interpolation: "linear", easing: "ease-out" }
    ]
  };
  const disjointBas = compileClipToBas(disjointClip, resource);
  assert.match(disjointBas, /then set obj_c_disjoint \{ alpha = 0 \} 1s, "ease-out"/);
  assert.doesNotThrow(() => parseBas(disjointBas));

  // 重叠区间：[0, 1000] 淡入叠加 [0, 1000] 宿主 ease-in 透明度变化，应安全采样合流并通过 parseBas
  const overlapFade = buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { id: "fx_ov", span: [0, 1000] }, 1000);
  const overlapClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_overlap",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 1000,
    effects: [overlapFade],
    keyframes: [{ id: "kf_1", timeMs: 1000, properties: { opacity: 0.2 }, interpolation: "linear", easing: "ease-in" }]
  };
  const overlapBas = compileClipToBas(overlapClip, resource);
  assert.doesNotThrow(() => parseBas(overlapBas));
});

test("cubic-bezier editor geometry: viewport bounds, canvas round-trip, clamping, snapping and SVG path", () => {
  // 默认视口范围容纳标准与经典弹性过冲（1.56），更极端过冲自动扩展
  assert.deepEqual(getCubicBezierViewport([0.22, 1, 0.36, 1]), { minY: -0.6, maxY: 1.6 });
  assert.deepEqual(getCubicBezierViewport([0.34, 1.56, 0.64, 1]), { minY: -0.6, maxY: 1.6 });
  const expanded = getCubicBezierViewport([0.3, -1.2, 0.7, 2.4]);
  assert.ok(expanded.minY <= -1.2 && expanded.maxY >= 2.4, `Expected expanded viewport, got ${JSON.stringify(expanded)}`);

  const layout = { left: 20, right: 200, top: 12, bottom: 168, minY: -0.6, maxY: 1.6 };
  const p = bezierPointToCanvas(0.22, 1.25, layout);
  const back = canvasPointToBezier(p.x, p.y, layout);
  assert.equal(back.x, 0.22);
  assert.equal(back.y, 1.25);

  // 超界拖拽：x 严格钳制在 [0, 1]，y 钳制在 [minY, maxY]
  const clampedLow = canvasPointToBezier(-50, 999, layout);
  assert.deepEqual(clampedLow, { x: 0, y: -0.6 });
  const clampedHigh = canvasPointToBezier(500, -50, layout);
  assert.deepEqual(clampedHigh, { x: 1, y: 1.6 });

  // Shift 步进吸附（0.05）且不出现 -0
  const nearZero = bezierPointToCanvas(0.24, -0.01, layout);
  const snapped = canvasPointToBezier(nearZero.x, nearZero.y, layout, { snapStep: 0.05 });
  assert.equal(snapped.x, 0.25);
  assert.equal(snapped.y, 0);
  assert.equal(Object.is(snapped.y, -0), false);

  // SVG 路径字符串与快速曲线预设合法性
  const path = buildCubicBezierSvgPath([0.25, 0.1, 0.25, 1], layout);
  assert.match(path, /^M \d+(\.\d+)? \d+(\.\d+)? C /);
  for (const curve of BEZIER_QUICK_CURVES) {
    assert.equal(isValidEasing(curve.easing), true, `Quick curve ${curve.id} easing must be valid`);
  }
});

test("Issue #83: steps(...) parsing, canonicalization, reversal, CSS spec evaluation, and schema validation", () => {
  const validCases: Array<[string, string]> = [
    ["steps(4)", "steps(4, end)"],
    ["steps(4, start)", "steps(4, start)"],
    ["steps(4, end)", "steps(4, end)"],
    ["steps(4, jump-start)", "steps(4, start)"],
    ["steps(4, jump-end)", "steps(4, end)"],
    ["steps(4, jump-none)", "steps(4, jump-none)"],
    ["steps(4, jump-both)", "steps(4, jump-both)"],
    ["step-start", "steps(1, start)"],
    ["step-end", "steps(1, end)"],
    ["  STEPS( 6 , JUMP-NONE ) ", "steps(6, jump-none)"]
  ];
  for (const [raw, expectedCanonical] of validCases) {
    assert.equal(isValidEasing(raw), true, `Expected valid steps easing: ${raw}`);
    assert.equal(canonicalizeEasing(raw), expectedCanonical, `Canonical mismatch for ${raw}`);
  }

  for (const invalid of ["steps(0)", "steps(-2, end)", "steps(2.5, end)", "steps(1, jump-none)", "steps(4, middle)"]) {
    assert.equal(isValidEasing(invalid), false, `Expected invalid steps easing: ${invalid}`);
    assert.equal(canonicalizeEasing(invalid), null);
  }

  // 时间+数值对偶反转：start <-> end，jump-none 与 jump-both 自对偶
  assert.equal(reverseEasing("steps(4, end)"), "steps(4, start)");
  assert.equal(reverseEasing("steps(4, start)"), "steps(4, end)");
  assert.equal(reverseEasing("step-start"), "steps(1, end)");
  assert.equal(reverseEasing("steps(4, jump-none)"), "steps(4, jump-none)");
  assert.equal(reverseEasing("steps(4, jump-both)"), "steps(4, jump-both)");

  // CSS Easing Level 1 阶梯求值精度：t = 0, 0.24, 0.25, 0.50, 0.99, 1
  const samples = [0, 0.24, 0.25, 0.5, 0.99, 1];
  const evalAll = (easing: string) => samples.map(t => Number(evaluateEasing(easing, t).toFixed(4)));
  assert.deepEqual(evalAll("steps(4, jump-end)"), [0, 0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(evalAll("steps(4, jump-start)"), [0, 0.25, 0.5, 0.75, 1, 1]);
  assert.deepEqual(evalAll("steps(4, jump-none)"), [0, 0, 0.3333, 0.6667, 1, 1]);
  assert.deepEqual(evalAll("steps(4, jump-both)"), [0, 0.2, 0.4, 0.6, 0.8, 1]);

  // .basproj Schema 无需迁移即接受合法 steps(...) 并拒绝 steps(1, jump-none)
  const validProject = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_steps",
    name: "Steps",
    canvas: { width: 1920, height: 1080 },
    assets: [{ id: "t_steps", type: "text", binId: null, danmu: makeText("t_steps") }],
    bins: [],
    tracks: [
      {
        id: "tr_1",
        name: "T1",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "c_steps",
            resourceId: "t_steps",
            trackId: "tr_1",
            startTime: 0,
            duration: 2000,
            keyframes: [{ id: "kf_1", timeMs: 2000, properties: { x: "90%" }, easing: "steps(4, end)" }]
          }
        ]
      }
    ]
  });
  assert.equal(
    (validProject.tracks[0]!.clips[0] as TimelineResourceClip).keyframes?.[0]?.easing,
    "steps(4, end)"
  );

  assert.throws(
    () =>
      normalizeProjectData({
        version: PROJECT_VERSION,
        id: "proj_steps_bad",
        name: "Steps Bad",
        canvas: { width: 1920, height: 1080 },
        assets: [{ id: "t_bad", type: "text", binId: null, danmu: makeText("t_bad") }],
        bins: [],
        tracks: [
          {
            id: "tr_1",
            name: "T1",
            type: "danmu",
            visible: true,
            locked: false,
            clips: [
              {
                kind: "resource",
                id: "c_bad",
                resourceId: "t_bad",
                trackId: "tr_1",
                startTime: 0,
                duration: 2000,
                keyframes: [{ id: "kf_1", timeMs: 2000, properties: { x: "90%" }, easing: "steps(1, jump-none)" }]
              }
            ]
          }
        ]
      }),
    (err: unknown) => err instanceof AppError && err.code === "INVALID_PROJECT_SCHEMA"
  );
});

test("Issue #83: lossless BAS import & round-trip export for all 9 BAS step syntaxes", () => {
  const basSource = [
    'def text a { content = "step" x = 10% y = 10% duration = 2s }',
    'set a { x = 90% } 2s, "steps(4, end)"'
  ].join("\n");
  const parsed = parseBas(basSource);
  const imported = convertParsedBas(parsed);
  assert.deepEqual(imported.warnings, [], "Expected zero easingApproximated warnings");
  assert.equal(imported.objects.length, 1);
  const obj = imported.objects[0]!;
  assert.equal(obj.keyframes.length, 2);
  assert.equal(obj.keyframes[0]!.timeMs, 0);
  assert.equal(obj.keyframes[1]!.timeMs, 2000);
  assert.equal(obj.keyframes[1]!.easing, "steps(4, end)");

  // 重新编译输出保持原生 steps(4, end) 并通过真实 public/bas.js
  const resource = obj.resource as TextDanmu;
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_roundtrip",
    resourceId: resource.id,
    trackId: "tr_1",
    startTime: 0,
    duration: obj.durationMs,
    keyframes: obj.keyframes
  };
  const compiled = compileClipToBas(clip, resource);
  assert.match(compiled, /then set obj_c_roundtrip \{ x = 90% \} 2s, "steps\(4, end\)"|set obj_c_roundtrip \{ x = 90% \} 2s, "steps\(4, end\)"/);
  assert.doesNotThrow(() => parseBas(compiled));

  // 全部 9 种 BAS 原生阶梯写法均可零告警无损导入（仅生成 0ms 与 1000ms 两帧）
  for (const syntax of [
    "steps(4)",
    "steps(4, start)",
    "steps(4, end)",
    "steps(4, jump-start)",
    "steps(4, jump-end)",
    "steps(4, jump-none)",
    "steps(4, jump-both)",
    "step-start",
    "step-end"
  ]) {
    const res = convertParsedBas(
      parseBas(`def text t { content = "s" x = 0% }\nset t { x = 80% } 1s, "${syntax}"`)
    );
    assert.deepEqual(res.warnings, [], `Unexpected warning for ${syntax}`);
    assert.equal(res.objects[0]!.keyframes.length, 2, `Expected 0ms + 1000ms keyframes for ${syntax}`);
  }
});

test("Issue #83: splitClipAnimation and trimmed resolveCompiledAnimation preserve discrete step jumps without linear degradation", () => {
  const resource = makeText("t_step_split", { x: "10%" });
  for (const easing of ["steps(4, end)", "steps(4, start)", "steps(4, jump-none)", "steps(4, jump-both)"]) {
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: "c_step_split",
      resourceId: resource.id,
      trackId: "track_1",
      startTime: 0,
      duration: 2000,
      keyframes: [
        {
          id: "kf_end",
          timeMs: 2000,
          properties: { x: "90%" },
          interpolation: "linear",
          easing
        }
      ]
    };

    // 1. 在非整步边界 700ms 处拆分：左右片段在每个采样点必须严格等于原阶梯值，绝不退化为平滑线性插值
    const split = splitClipAnimation(clip, resource, 700);
    const leftClip: TimelineResourceClip = { ...clip, duration: 700, keyframes: split.leftKeyframes };
    const rightClip: TimelineResourceClip = {
      ...clip,
      id: "c_step_split_r",
      startTime: 700,
      duration: 1300,
      overrides: split.rightProperties,
      keyframes: split.rightKeyframes
    };

    for (const sampleMs of [0, 1, 240, 499, 500, 699, 700, 701, 999, 1000, 1250, 1499, 1500, 1999, 2000]) {
      const origX = Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, clip, sampleMs).x));
      const subX =
        sampleMs <= 700
          ? Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, leftClip, sampleMs).x))
          : Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, rightClip, sampleMs - 700).x));
      assert.ok(
        Math.abs(origX - subX) < 1e-4,
        `[${easing}] Split mismatch at ${sampleMs}ms: orig=${origX}%, split=${subX}%`
      );
    }
    const leftBas = compileClipToBas(leftClip, resource);
    const rightBas = compileClipToBas(rightClip, resource);
    assert.doesNotThrow(() => parseBas(leftBas));
    assert.doesNotThrow(() => parseBas(rightBas));

    // 2. 非破坏性左右裁剪（模拟左裁 700ms、右裁至总长 900ms，即原 [700ms, 1600ms] 窗口）：编译再导入后仍严格保持阶梯跳变
    const trimmedClip: TimelineResourceClip = {
      ...clip,
      id: "c_step_trim",
      duration: 900,
      baseKeyframeTimeMs: -700,
      keyframes: [
        {
          id: "kf_end",
          timeMs: 1300,
          properties: { x: "90%" },
          interpolation: "linear",
          easing
        }
      ]
    };
    const trimmedBas = compileClipToBas(trimmedClip, resource);
    const trimmedParsed = parseBas(trimmedBas);
    const trimmedReimported = convertParsedBas(trimmedParsed);
    const reObj = trimmedReimported.objects[0]!;
    const reClip: TimelineResourceClip = {
      kind: "resource",
      id: "c_re",
      resourceId: "r",
      trackId: "tr",
      startTime: 0,
      duration: 900,
      keyframes: reObj.keyframes
    };
    for (const localMs of [0, 100, 299, 300, 500, 799, 800, 899]) {
      const expectedX = Number.parseFloat(String(getEffectiveKeyframePropertiesAtTime(resource, trimmedClip, localMs).x));
      const actualX = Number.parseFloat(
        String(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, localMs).x)
      );
      assert.ok(
        Math.abs(expectedX - actualX) < 1e-3,
        `[${easing}] Trimmed BAS mismatch at ${localMs}ms: expected=${expectedX}%, actual=${actualX}%`
      );
    }
  }
});

test("Issue #83: composeOpacityChains and transience serial merge preserve discrete step jumps", () => {
  const resource = makeText("t_step_fx", { x: "10%", opacity: 0.2 });
  const fade = buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { id: "fx_step", span: [100, 1500] }, 2000);
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_step_fx",
    resourceId: resource.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    effects: [fade],
    keyframes: [
      {
        id: "kf_1",
        timeMs: 1000,
        properties: { x: "50%", opacity: 0.6, content: "mid" },
        interpolation: "linear",
        easing: "steps(2, end)"
      },
      {
        id: "kf_2",
        timeMs: 2000,
        properties: { x: "90%", opacity: 1, content: "done" },
        interpolation: "linear",
        easing: "steps(2, end)"
      }
    ]
  };
  const bas = compileClipToBas(clip, resource);
  assert.doesNotThrow(() => parseBas(bas));
  const reimported = convertParsedBas(parseBas(bas));
  const reObj = reimported.objects[0]!;
  const offset = reObj.startTimeOffsetMs ?? 0;
  const reClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_re_fx",
    resourceId: "r",
    trackId: "tr",
    startTime: offset,
    duration: reObj.durationMs,
    keyframes: reObj.keyframes
  };
  // 490ms 时 x 仍必须保持 10%，500ms 时瞬间跳到 30%，不被 50ms/100ms 采样拉成斜坡
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 490 - offset).x, "10%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 500 - offset).x, "30%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 990 - offset).x, "30%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 1000 - offset).x, "50%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 1490 - offset).x, "50%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 1500 - offset).x, "70%");
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 1490 - offset).opacity, 0.6);
  assert.equal(getEffectiveKeyframePropertiesAtTime(reObj.resource as TextDanmu, reClip, 1500 - offset).opacity, 0.8);
});

test("Issue #98: shared easing UI mode, badge, and patch helpers handle presets, bezier, step, and steps", () => {
  assert.equal(resolveEasingMode("step", "ease-in"), "step");
  assert.equal(resolveEasingMode("linear", undefined), "linear");
  assert.equal(resolveEasingMode("linear", "ease-out"), "ease-out");
  assert.equal(resolveEasingMode("linear", "steps(4, end)"), "steps");
  assert.equal(resolveEasingMode("linear", "cubic-bezier(0.2, 1.4, 0.4, 1)"), "custom");

  assert.deepEqual(resolveEasingBadge("step", undefined), { kind: "step" });
  assert.deepEqual(resolveEasingBadge("linear", undefined), { kind: "none" });
  assert.deepEqual(resolveEasingBadge("linear", "ease-in-out"), { kind: "preset", label: "ease-in-out" });
  assert.deepEqual(resolveEasingBadge("linear", "steps(3, start)"), { kind: "steps" });
  assert.deepEqual(resolveEasingBadge("linear", "cubic-bezier(0.34, 1.56, 0.64, 1)"), { kind: "custom" });

  assert.equal(resolveQuickBezierId("linear", "cubic-bezier(0.34, 1.56, 0.64, 1)"), "back-out");
  assert.equal(resolveQuickBezierId("linear", "steps(4, end)"), null);

  assert.deepEqual(resolveEasingModeUpdate("step", "linear", "ease-out"), {
    interpolation: "step",
    easing: undefined
  });
  assert.deepEqual(resolveEasingModeUpdate("linear", "step", undefined), {
    interpolation: "linear",
    easing: undefined
  });
  assert.deepEqual(resolveEasingModeUpdate("steps", "linear", undefined), {
    interpolation: "linear",
    easing: "steps(4, end)"
  });
  assert.deepEqual(resolveEasingModeUpdate("custom", "linear", "ease-out"), {
    interpolation: "linear",
    easing: "cubic-bezier(0, 0, 0.58, 1)"
  });
  assert.deepEqual(resolveCubicBezierPoints("step", "ease-out"), [0.25, 0.1, 0.25, 1]);
  assert.deepEqual(resolveStepsEasingValue("linear", "steps(6, jump-both)"), {
    count: 6,
    position: "jump-both"
  });
});
