import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import fade from "../src/effects/plugins/fade-in";
import { DEFAULT_CAMERA_FOV, DEFAULT_CAMERA_TRANSFORM, getFocalLengthFromFov } from "../src/core/camera";
import { buildInstance, defaultEffectParams, defineEffect } from "../src/core/effects";
import { compileTimelineToBas, type BasDiagnostic } from "../src/core/compiler";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

type BasValue = { value: number } | number | string;
type BasSegment = {
  name: string;
  delay: number;
  duration: number;
  easing: string;
  valueStart?: Record<string, BasValue>;
  valueEnd: Record<string, BasValue>;
  group: number;
};

interface ParsedWithDef2Set {
  defs: { name: string; type: string; attrs: Record<string, BasValue> }[];
  sets: unknown[];
  def2set: Record<string, BasSegment[]>;
}

interface BasEngineStub {
  workerDisabled: boolean;
  parse(args: {
    danmaku: { text: string };
    success: (result: ParsedWithDef2Set) => void;
    error: (message: string) => void;
  }): void;
  pretreatDanmaku(result: ParsedWithDef2Set): void;
}

const noopElement = () => ({ setAttribute() {}, appendChild() {}, removeChild() {}, childNodes: [] });
const windowObj = {} as { BasDanmaku: new (options: object) => BasEngineStub };
runInNewContext(readFileSync(new URL("../public/bas.js", import.meta.url), "utf8"), {
  window: windowObj,
  document: { createElement: noopElement, querySelector: noopElement, getElementById: noopElement, createTextNode: noopElement },
  console,
  navigator: { userAgent: "" },
  Worker: undefined,
  setTimeout,
  clearTimeout
});

async function parseAndPretreat(script: string): Promise<ParsedWithDef2Set> {
  const engine = new windowObj.BasDanmaku({ container: noopElement(), timeSyncFunc: () => 0 });
  engine.workerDisabled = true;
  const parsed = await new Promise<ParsedWithDef2Set>((success, error) =>
    engine.parse({ danmaku: { text: script }, success, error })
  );
  engine.pretreatDanmaku(parsed);
  return parsed;
}

const numeric = (val: BasValue | undefined): number => (typeof val === "object" ? val.value : Number(val));

interface TransienceEvent {
  timeSec: number;
  property: "content" | "text" | "fontSize";
  value: unknown;
}

/**
 * 严格按 public/bas.js 的 `animationCallback` + `transience` 语义模拟 CSS `animationend` 触发：
 * 每次任意动画结束，共享计数器 `endProgress` 自增并读取 `def2set[name][endProgress]`。
 * 同一毫秒内结束的多个动画可能以任意顺序到达，分别验证正向与逆向同刻到达顺序。
 */
function simulateTransienceEvents(
  parsed: ParsedWithDef2Set,
  name: string,
  tieBreak: "forward" | "reverse"
): TransienceEvent[] {
  const def = parsed.defs.find(entry => entry.name === name);
  const segments = parsed.def2set[name]!;
  const events: TransienceEvent[] = [];
  const state: { content: unknown; text: unknown; fontSize: unknown } = {
    content: def?.attrs.content,
    text: def?.attrs.text,
    fontSize: def?.attrs.fontSize !== undefined ? numeric(def.attrs.fontSize) : undefined
  };

  const inspect = (seg: BasSegment | undefined, timeSec: number) => {
    if (!seg?.valueEnd) return;
    if (seg.valueEnd.content && seg.valueEnd.content !== state.content) {
      state.content = seg.valueEnd.content;
      events.push({ timeSec, property: "content", value: seg.valueEnd.content });
    }
    if (seg.valueEnd.text && seg.valueEnd.text !== state.text) {
      state.text = seg.valueEnd.text;
      events.push({ timeSec, property: "text", value: seg.valueEnd.text });
    }
    if (seg.valueEnd.fontSize) {
      const nextFont = numeric(seg.valueEnd.fontSize);
      if (nextFont !== state.fontSize) {
        state.fontSize = nextFont;
        events.push({ timeSec, property: "fontSize", value: nextFont });
      }
    }
  };

  let endProgress = 0;
  inspect(segments[0], 0);

  const completions = segments.map((seg, index) => ({
    index,
    endSec: Number((seg.delay + seg.duration).toFixed(6))
  }));
  completions.sort((a, b) => {
    if (Math.abs(a.endSec - b.endSec) > 1e-6) return a.endSec - b.endSec;
    return tieBreak === "forward" ? a.index - b.index : b.index - a.index;
  });

  for (const item of completions) {
    endProgress += 1;
    inspect(segments[endProgress], item.endSec);
  }
  return events;
}

const assertTransienceMatches = (
  parsed: ParsedWithDef2Set,
  name: string,
  expected: TransienceEvent[]
) => {
  for (const tieBreak of ["forward", "reverse"] as const) {
    const actual = simulateTransienceEvents(parsed, name, tieBreak);
    assert.deepEqual(
      actual,
      expected,
      `transience mismatch under ${tieBreak} animationend order for ${name}`
    );
  }
};

const track = (clips: TimelineClip[], id = "track"): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  visible: true,
  muted: false,
  locked: false,
  clips
});

const clip = (id: string, overrides: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  kind: "resource",
  id,
  trackId: "track",
  resourceId: "r1",
  startTime: 0,
  duration: 4000,
  ...overrides
});

test("Issue #41: text content keyframe with core.fade-in triggers at 2s, not prematurely at 1s", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "A" }];
  const fadeEffect = buildInstance(fade, "text", defaultEffectParams(fade), { span: [0, 4000] }, 4000);
  const c1 = clip("c1", {
    effects: [fadeEffect],
    keyframes: [{ id: "k1", timeMs: 2000, properties: { content: "B" }, interpolation: "step" }]
  });
  const diagnostics: BasDiagnostic[] = [];
  const code = compileTimelineToBas([track([c1])], resources, {
    onDiagnostic: d => diagnostics.push(d)
  });

  assert.deepEqual(diagnostics, []);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [{ timeSec: 2, property: "content", value: "B" }]);
});

test("Issue #41: multiple content keyframes straddling fade-in endpoint fire at exact timestamps", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "A0" }];
  const fadeEffect = buildInstance(fade, "text", defaultEffectParams(fade), { span: [0, 1500] }, 4000);
  const c1 = clip("c1", {
    effects: [fadeEffect],
    keyframes: [
      { id: "k1", timeMs: 1000, properties: { content: "A1" }, interpolation: "step" },
      { id: "k2", timeMs: 2000, properties: { content: "B" }, interpolation: "step" }
    ]
  });
  const code = compileTimelineToBas([track([c1])], resources);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [
    { timeSec: 1, property: "content", value: "A1" },
    { timeSec: 2, property: "content", value: "B" }
  ]);
});

test("Issue #41: eased host transform with straddling fade-in/fade-out and content keyframes stays aligned", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "A", x: "0%" }];
  const fadeIn = buildInstance(fade, "text", { percent: 100 }, { span: [0, 1000] }, 4000);
  const fadeOut = buildInstance(
    defineEffect({
      id: "test.fade-out",
      apiVersion: 2,
      version: "1.0.0",
      category: "animation",
      title: { "zh-CN": "淡出", en: "Fade out", ja: "フェードアウト" },
      targets: ["text"],
      params: {},
      build: () => ({ opacityLimit: [{ at: 0, value: 1 }, { at: 1, value: 0 }] })
    }),
    "text",
    {},
    { span: [3000, 4000] },
    4000
  );
  const c1 = clip("c1", {
    effects: [fadeIn, fadeOut],
    keyframes: [
      { id: "k1", timeMs: 2000, properties: { content: "B" }, interpolation: "step" },
      { id: "k2", timeMs: 4000, properties: { x: "80%", content: "C" }, easing: "ease-out" }
    ]
  });
  const code = compileTimelineToBas([track([c1])], resources);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [
    { timeSec: 2, property: "content", value: "B" },
    { timeSec: 4, property: "content", value: "C" }
  ]);
});

test("Issue #41: eased host transform + trailing content preserves ease-out when reordering alpha chain first", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "A", x: "0%" }];
  const fadeIn = buildInstance(fade, "text", defaultEffectParams(fade), { span: [0, 4000] }, 4000);
  const c1 = clip("c1", {
    effects: [fadeIn],
    keyframes: [{ id: "k1", timeMs: 2000, properties: { x: "60%", content: "B" }, easing: "ease-out" }]
  });
  const code = compileTimelineToBas([track([c1])], resources);
  assert.match(code, /"ease-out"/);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [{ timeSec: 2, property: "content", value: "B" }]);
});

test("Issue #41: partial-span dynamic color effect with content keyframes fires in exact chronological order", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "A", color: 0xffffff }];
  const tintPlugin = defineEffect({
    id: "test.tint",
    apiVersion: 2,
    version: "1.0.0",
    category: "style",
    title: { "zh-CN": "染色", en: "Tint", ja: "色" },
    targets: ["text"],
    params: {},
    build: () => ({ color: 0x00ff00 })
  });
  const tint = buildInstance(tintPlugin, "text", {}, { span: [500, 1500] }, 4000);
  const fadeIn = buildInstance(fade, "text", defaultEffectParams(fade), { span: [0, 4000] }, 4000);
  const c1 = clip("c1", {
    effects: [tint, fadeIn],
    keyframes: [
      { id: "k1", timeMs: 1000, properties: { content: "B" }, interpolation: "step" },
      { id: "k2", timeMs: 2000, properties: { content: "C" }, interpolation: "step" }
    ]
  });
  const code = compileTimelineToBas([track([c1])], resources);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [
    { timeSec: 1, property: "content", value: "B" },
    { timeSec: 2, property: "content", value: "C" }
  ]);
});

test("Issue #41: button text & fontSize keyframes with startTime > 0 and fade-in stay aligned", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "button", text: "开始", fontSize: 25 }];
  const fadeIn = buildInstance(fade, "button", defaultEffectParams(fade), { span: [0, 4000] }, 4000);
  const c1 = clip("c1", {
    startTime: 1000,
    effects: [fadeIn],
    keyframes: [
      { id: "k1", timeMs: 1500, properties: { text: "进行中", fontSize: 32 }, interpolation: "step" },
      { id: "k2", timeMs: 2500, properties: { text: "结束" }, interpolation: "step" }
    ]
  });
  const code = compileTimelineToBas([track([c1])], resources);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [
    { timeSec: 2.5, property: "text", value: "进行中" },
    { timeSec: 2.5, property: "fontSize", value: 32 },
    { timeSec: 3.5, property: "text", value: "结束" }
  ]);
});

test("Issue #41: 3D near-clipping opacity + content keyframe triggers at exact time", async () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "3D", x: "50%", y: "50%" }];
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const c1 = clip("c1", {
    threeD: true,
    z: -f0 + 2.5,
    keyframes: [
      { id: "kz", timeMs: 1000, properties: { z: 0 } },
      { id: "k1", timeMs: 2000, properties: { content: "后半段" }, interpolation: "step" }
    ]
  });
  const camHostTrack: TimelineTrack = {
    ...track([c1]),
    subTracks: [
      {
        id: "camSub",
        name: "camSub",
        kind: "camera",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "camera",
            id: "cam1",
            trackId: "camSub",
            startTime: 0,
            duration: 4000,
            cameraModel: "free",
            scope: "track",
            camera: { ...DEFAULT_CAMERA_TRANSFORM }
          }
        ]
      }
    ]
  };
  // 片段在 0..1s 从 near-clipping 区间退远，产生 alpha 曲线且在 2s 前结束
  const code = compileTimelineToBas([camHostTrack], resources, {
    reference: { width: 800, height: 450 }
  });
  assert.match(code, /\balpha = /);
  const parsed = await parseAndPretreat(code);
  assertTransienceMatches(parsed, "obj_c1", [{ timeSec: 2, property: "content", value: "后半段" }]);
});

test("Issue #41: emits structured non-blocking warnings for bas.js transience hard limits", () => {
  const resources: AnyDanmu[] = [
    { id: "r1", type: "text", content: "初始", anchorX: 0.5 },
    { id: "r2", type: "button", text: "按钮" },
    { id: "r3", type: "text", content: "子" }
  ];
  const emptyText = clip("c_empty", {
    resourceId: "r1",
    keyframes: [{ id: "k1", timeMs: 1000, properties: { content: "" }, interpolation: "step" }]
  });
  const emptyButton = clip("c_btn_empty", {
    resourceId: "r2",
    keyframes: [{ id: "k1", timeMs: 1000, properties: { text: "" }, interpolation: "step" }]
  });
  const parentText = clip("c_parent", {
    resourceId: "r1",
    keyframes: [{ id: "k1", timeMs: 1000, properties: { content: "新父文案" }, interpolation: "step" }]
  });
  const childText = clip("c_child", {
    resourceId: "r3",
    parentClipId: "c_parent"
  });
  const smallFontAnchor = clip("c_small_font", {
    resourceId: "r1",
    keyframes: [
      { id: "k1", timeMs: 500, properties: { fontSize: 10 }, interpolation: "step" },
      { id: "k2", timeMs: 1500, properties: { fontSize: 24 }, interpolation: "step" }
    ]
  });

  const diagnostics: BasDiagnostic[] = [];
  const errors: string[] = [];
  const code = compileTimelineToBas(
    [track([emptyText, emptyButton, parentText, childText, smallFontAnchor])],
    resources,
    {
      onError: msg => errors.push(msg),
      onDiagnostic: diag => diagnostics.push(diag)
    }
  );

  // 警告不得阻塞导出或触发 onError，且不传 onDiagnostic 时也不得抛错
  assert.deepEqual(errors, []);
  assert.match(code, /def text obj_c_empty/);
  assert.doesNotThrow(() =>
    compileTimelineToBas([track([emptyText, emptyButton, parentText, childText, smallFontAnchor])], resources)
  );

  assert.ok(diagnostics.every(d => d.severity === "warning"));
  assert.ok(diagnostics.some(d => d.clipId === "c_empty" && d.code === "emptyInstantText" && d.property === "content"));
  assert.ok(diagnostics.some(d => d.clipId === "c_btn_empty" && d.code === "emptyInstantText" && d.property === "text"));
  assert.ok(diagnostics.some(d => d.clipId === "c_parent" && d.code === "parentContentChange" && d.property === "content"));
  assert.ok(diagnostics.some(d => d.clipId === "c_small_font" && d.code === "smallFontSizeWithAnchor" && d.property === "fontSize"));
  assert.ok(diagnostics.some(d => d.clipId === "c_small_font" && d.code === "smallFontSizeScaleResidue" && d.property === "fontSize"));
});
