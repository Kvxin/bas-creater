import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu, ButtonDanmu, PathDanmu, TextDanmu } from "../src/types/danmu";
import type { BasParseResult } from "../src/utils/bas";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import {
  convertParsedBas,
  decodeBasText,
  formatStartTimeInput,
  parseStartTimeInput
} from "../src/core/basImport";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import fadeInPlugin from "../src/effects/plugins/fade-in/index";
import { parseBas } from "./helpers/basParser";

/**
 * 这些 fixture 直接取自 public/bas.js 解析真实源码后的输出形状：
 * 数值被包装成 `{ numType, value }`，颜色是整数，字符串经过 HTML 实体编码。
 */
const number = (value: number) => ({ numType: "number", value });
const percent = (value: number) => ({ numType: "percent", value });

const textDefaults = {
  alpha: number(1),
  color: 16777215,
  anchorX: number(0),
  anchorY: number(0),
  fontSize: number(25),
  fontFamily: "SimHei",
  bold: number(1),
  textShadow: number(1),
  strokeWidth: number(0),
  strokeColor: 16777215,
  rotateX: number(0),
  rotateY: number(0),
  rotateZ: number(0),
  x: number(0),
  y: number(0),
  zIndex: number(0),
  scale: number(1)
};

const textDef = (name: string, attrs: Record<string, unknown>) => ({
  type: "DefText",
  obj_type: "text",
  name,
  attrs: { ...textDefaults, ...attrs }
});

const unit = (
  targetName: string,
  duration: number,
  attrs: Record<string, unknown>,
  defaultEasing?: string
) => ({
  type: "Unit",
  duration,
  targetName,
  ...(defaultEasing ? { defaultEasing } : {}),
  attrs
});

const parse = (defs: unknown[], sets: unknown[]) =>
  ({ defs, sets }) as unknown as BasParseResult;

const keyframeAt = <K extends { timeMs: number }>(keyframes: K[], timeMs: number): K => {
  const keyframe = keyframes.find(item => item.timeMs === timeMs);
  assert.ok(keyframe, `expected a keyframe at ${timeMs}ms`);
  return keyframe;
};

test("bas import: a plain text object maps to a resource without keyframes", () => {
  const result = convertParsedBas(
    parse(
      [
        textDef("t", {
          content: "你&lt;好",
          x: percent(10),
          y: number(20),
          fontSize: percent(5),
          color: 16711680,
          duration: 6000
        })
      ],
      []
    )
  );

  assert.equal(result.warnings.length, 0);
  assert.equal(result.objects.length, 1);
  const object = result.objects[0]!;
  assert.equal(object.name, "t");
  assert.equal(object.durationMs, 6000);
  assert.deepEqual(object.keyframes, []);

  const resource = object.resource as TextDanmu;
  assert.equal(resource.type, "text");
  assert.equal(resource.content, "你<好");
  assert.equal(resource.x, "10%");
  assert.equal(resource.y, "4.4444%");
  assert.equal(resource.fontSize, "5%");
  assert.equal(resource.color, 0xff0000);
  assert.equal(resource.opacity, 1);
  assert.equal(result.durationMs, 6000);
});

test("bas import: bas.js html encoded strings are decoded", () => {
  assert.equal(decodeBasText("&lt;b&gt;换行<br>新行&nbsp;&amp;&nbsp;空格"), "<b>换行\n新行 & 空格");
  assert.equal(decodeBasText("A&amp;lt;B"), "A&lt;B");
});

test("bas import: serial `then` sets produce keyframes at every boundary", () => {
  const result = convertParsedBas(
    parse(
      [textDef("t", { content: "a" })],
      [
        {
          type: "Serial",
          items: [unit("t", 1000, { x: percent(50) }), unit("t", 2000, { alpha: number(0) })]
        }
      ]
    )
  );

  const object = result.objects[0]!;
  assert.deepEqual(
    object.keyframes.map(keyframe => keyframe.timeMs),
    [0, 1000, 3000]
  );
  assert.equal(object.durationMs, 3000);
  assert.equal(result.durationMs, 3000);

  const start = keyframeAt(object.keyframes, 0);
  // 该属性只要出现过百分比，整条时间线都会统一成百分比，避免混用单位。
  assert.equal(start.properties.x, "0%");
  assert.equal(start.properties.opacity, 1);

  const middle = keyframeAt(object.keyframes, 1000);
  assert.equal(middle.properties.x, "50%");
  assert.equal(middle.properties.opacity, 1);
  assert.equal(middle.interpolation, "linear");

  const end = keyframeAt(object.keyframes, 3000);
  assert.equal(end.properties.opacity, 0);
});

test("bas import: omitted duration follows the last effective set while explicit duration truncates animation", () => {
  const omitted = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
}
set t { x = 50% } 1s
`)
  );
  assert.equal(omitted.objects[0]!.durationMs, 1000);
  assert.equal(omitted.durationMs, 1000);

  const noAnimation = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
}
`)
  );
  assert.equal(noAnimation.objects[0]!.durationMs, 4000);

  const explicit = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
    duration = 2s
}
set t { x = 50% } 5s
`)
  );
  assert.equal(explicit.objects[0]!.durationMs, 2000);
  assert.deepEqual(explicit.objects[0]!.keyframes.map(keyframe => keyframe.timeMs), [0, 2000]);
  assert.equal(explicit.objects[0]!.keyframes.at(-1)!.properties.x, "20%");
});

test("bas import: zero-duration sets establish a zero lifecycle, including visibility changes", () => {
  const emptySet = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
}
set t {} 0s
`)
  );
  assert.equal(emptySet.objects[0]!.durationMs, 0);
  assert.equal(emptySet.durationMs, 0);
  assert.deepEqual(emptySet.objects[0]!.keyframes, []);

  const hiddenSet = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
    alpha = 0
}
set t { alpha = 1 } 0s
`)
  );
  assert.equal(hiddenSet.objects[0]!.durationMs, 0);
  assert.equal(hiddenSet.durationMs, 0);
  assert.equal(hiddenSet.objects[0]!.resource.opacity, 0);
  assert.deepEqual(hiddenSet.objects[0]!.keyframes.map(keyframe => keyframe.timeMs), [0]);
  assert.equal(hiddenSet.objects[0]!.keyframes[0]!.properties.opacity, 1);

  const visibleSet = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
    alpha = 1
}
set t { alpha = 0 } 0s
`)
  );
  assert.equal(visibleSet.objects[0]!.durationMs, 0);
  assert.equal(visibleSet.durationMs, 0);
  assert.equal(visibleSet.objects[0]!.resource.opacity, 1);
  assert.deepEqual(visibleSet.objects[0]!.keyframes.map(keyframe => keyframe.timeMs), [0]);
  assert.equal(visibleSet.objects[0]!.keyframes[0]!.properties.opacity, 0);
});

test("bas import: mixed pixel and percent fontSize uses the reference canvas", () => {
  const result = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
    fontSize = 25
}
set t { fontSize = 5% } 1s
`),
    { startTimeMs: 0, referenceSize: { width: 800, height: 450 } }
  );
  const object = result.objects[0]!;
  assert.equal(object.resource.fontSize, "3.125%");
  assert.equal(object.keyframes.at(-1)!.properties.fontSize, "5%");

  const widescreen = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
    fontSize = 25
}
set t { fontSize = 5% } 1s
`),
    { startTimeMs: 0, referenceSize: { width: 1920, height: 1080 } }
  );
  assert.equal(widescreen.objects[0]!.resource.fontSize, "1.302%");
});

test("bas import: runtime channel conflicts drop the earlier top-level group", () => {
  const result = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
}
set t { x = 50% } 2s
set t { rotateZ = 180 } 2s
`)
  );
  assert.deepEqual(result.warnings, [
    { code: "channelConflictDropped", params: { object: "t", channel: "transform" } }
  ]);
  assert.ok(result.objects[0]!.keyframes.every(keyframe => keyframe.properties.x === undefined));
  assert.equal(result.objects[0]!.keyframes.at(-1)!.properties.rotateZ, 180);
});

test("bas import: unsupported property easing and nested Parallel are reported structurally", () => {
  const propertyEasing = convertParsedBas(
    parseBas(`
def text t {
    content = "x"
}
set t { x = [50%, "ease-in"] } 1s
`)
  );
  assert.deepEqual(propertyEasing.warnings, [
    { code: "unsupportedPropertyEasing", params: { object: "t", property: "x" } }
  ]);

  const nestedParallel = convertParsedBas(
    parse(
      [textDef("t", { content: "x" })],
      [
        {
          type: "Serial",
          items: [
            {
              type: "Parallel",
              items: [unit("t", 500, { x: percent(50) }), unit("t", 500, { y: percent(50) })]
            }
          ]
        }
      ]
    )
  );
  assert.deepEqual(nestedParallel.warnings, [{ code: "unsupportedNestedParallel" }]);
});

test("bas import: missing color uses the BAS text default as interpolation origin", () => {
  const result = convertParsedBas(
    parse(
      [
        {
          type: "DefText",
          obj_type: "text",
          name: "t",
          attrs: { content: "x", fontSize: number(25) }
        }
      ],
      [unit("t", 1000, { color: 0xff0000 })]
    )
  );
  assert.equal(result.objects[0]!.keyframes[0]!.properties.color, 0xffffff);
  assert.equal(result.objects[0]!.keyframes.at(-1)!.properties.color, 0xff0000);
});

test("bas import: parallel segments are sampled on their boundaries", () => {
  const result = convertParsedBas(
    parse(
      [textDef("t", { content: "a" })],
      [
        {
          type: "Parallel",
          items: [unit("t", 1000, { x: percent(50) }), unit("t", 2000, { scale: number(2) })]
        }
      ]
    )
  );

  const keyframes = result.objects[0]!.keyframes;
  assert.deepEqual(
    keyframes.map(keyframe => keyframe.timeMs),
    [0, 1000, 2000]
  );

  const middle = keyframeAt(keyframes, 1000);
  assert.equal(middle.properties.x, "50%");
  assert.equal(middle.properties.scale, 1.5);
  assert.equal(keyframeAt(keyframes, 0).properties.x, "0%");

  const end = keyframeAt(keyframes, 2000);
  assert.equal(end.properties.x, "50%");
  assert.equal(end.properties.scale, 2);
});

test("bas import: zero duration sets and content changes become step keyframes", () => {
  // 瞬时设置：段时长为 0，编辑器侧必须用 step 才能在同一时刻跳变。
  const instantaneous = convertParsedBas(
    parse([textDef("t", { content: "a" })], [unit("t", 0, { alpha: number(0) })])
  );
  const start = keyframeAt(instantaneous.objects[0]!.keyframes, 0);
  assert.equal(start.interpolation, "step");
  assert.equal(start.properties.opacity, 0);

  // BAS 在段开始时切换 content：空段占位 1s 后立刻切换，因此 1000ms 处是 step。
  const contentChange = convertParsedBas(
    parse(
      [textDef("t", { content: "a" })],
      [{ type: "Serial", items: [unit("t", 1000, {}), unit("t", 0, { content: "b" })] }]
    )
  );
  const change = keyframeAt(contentChange.objects[0]!.keyframes, 1000);
  assert.equal(change.interpolation, "step");
  assert.equal(change.properties.content, "b");
});

test("bas import: single-chain easing is preserved losslessly while conflicting parallel easing falls back with warning", () => {
  const lossless = convertParsedBas(
    parse(
      [textDef("t", { content: "a" })],
      [unit("t", 2000, { x: percent(50) }, "ease-in")]
    )
  );

  assert.deepEqual(lossless.warnings, []);
  assert.equal(lossless.objects[0]!.keyframes.length, 2);
  assert.equal(keyframeAt(lossless.objects[0]!.keyframes, 2000).easing, "ease-in");

  const conflicted = convertParsedBas(
    parse(
      [textDef("t", { content: "a" })],
      [
        unit("t", 2000, { x: percent(50) }, "ease-in"),
        unit("t", 2000, { alpha: number(0) }, "linear")
      ]
    )
  );

  const keyframes = conflicted.objects[0]!.keyframes;
  assert.ok(keyframes.length > 2, "conflicting parallel easing should sample intermediate keyframes");
  assert.deepEqual(conflicted.warnings.map(warning => warning.code), ["easingApproximated"]);
  assert.deepEqual(conflicted.warnings[0]?.params, { object: "t", property: "x", easing: "ease-in" });

  // ease-in 起步慢：一半时间只走完不到 1/3 的进度（百分比属性保持 % 单位）。
  const middle = keyframeAt(keyframes, 1000);
  assert.equal(typeof middle.properties.x, "string");
  assert.ok(Number(String(middle.properties.x).replace("%", "")) < 25);
  assert.equal(keyframeAt(keyframes, 2000).properties.x, "50%");
});

test("bas import: unsupported animations warn, single t=0 sets merge into the resource", () => {
  const pathDefaults = {
    borderColor: 0,
    borderAlpha: number(1),
    borderWidth: number(0),
    fillColor: 16777215,
    fillAlpha: number(1),
    x: number(0),
    y: number(0),
    zIndex: number(0),
    scale: number(1)
  };
  const pathDef = {
    type: "DefPath",
    obj_type: "path",
    name: "p",
    attrs: { ...pathDefaults, d: "M0 0 H10 V10 Z" }
  };

  const merged = convertParsedBas(parse([pathDef], [unit("p", 0, { fillAlpha: number(0.5) })]));
  assert.equal(merged.warnings.length, 0);
  assert.equal((merged.objects[0]!.resource as Record<string, unknown>).fillAlpha, 0.5);
  assert.deepEqual(merged.objects[0]!.keyframes, []);

  const ignored = convertParsedBas(
    parse(
      [pathDef],
      [{ type: "Serial", items: [unit("p", 1000, { fillAlpha: number(0) }), unit("p", 1000, { fillAlpha: number(1) })] }]
    )
  );
  assert.deepEqual(ignored.warnings.map(warning => warning.code), ["unsupportedAnimation"]);
  assert.deepEqual(ignored.warnings[0]?.params, { object: "p", property: "fillAlpha" });
  assert.deepEqual(ignored.objects[0]!.keyframes, []);

  // Issue #86: button/path alpha 动画不再报 unsupportedAnimation，无损还原为 opacity 关键帧
  const losslessAlpha = convertParsedBas(
    parseBas(`
      def path p { d = "M0 0 H100 V100 H0 Z" viewBox = "0 0 100 100" alpha = 0 duration = 2s }
      set p { alpha = 1 } 1s
      def button b { text = "hi" alpha = 0 duration = 2s }
      set b { alpha = 0.8 } 1s
    `)
  );
  assert.deepEqual(losslessAlpha.warnings, []);
  assert.equal(losslessAlpha.objects[0]!.resource.opacity, 0);
  assert.deepEqual(
    losslessAlpha.objects[0]!.keyframes.map(kf => ({ timeMs: kf.timeMs, opacity: kf.properties.opacity })),
    [
      { timeMs: 0, opacity: 0 },
      { timeMs: 1000, opacity: 1 }
    ]
  );
  assert.equal(losslessAlpha.objects[1]!.resource.opacity, 0);
  assert.deepEqual(
    losslessAlpha.objects[1]!.keyframes.map(kf => ({ timeMs: kf.timeMs, opacity: kf.properties.opacity })),
    [
      { timeMs: 0, opacity: 0 },
      { timeMs: 1000, opacity: 0.8 }
    ]
  );
});

test("bas import: parent references are validated against text objects", () => {
  const withText = convertParsedBas(
    parse([textDef("t", { content: "a" }), textDef("child", { content: "b", parent: "t" })], [])
  );
  assert.equal(withText.objects[1]!.parentName, "t");
  assert.equal(withText.warnings.length, 0);

  const withButton = convertParsedBas(
    parse(
      [
        {
          type: "DefButton",
          obj_type: "button",
          name: "b",
          attrs: { text: "按钮", x: number(0), y: number(0), fontSize: number(25) }
        },
        textDef("child", { content: "b", parent: "b" })
      ],
      []
    )
  );
  assert.equal(withButton.objects[1]!.parentName, undefined);
  assert.deepEqual(withButton.warnings.map(warning => warning.code), ["invalidParent"]);
});

test("bas import: button targets are wrapped into the editor shape", () => {
  const result = convertParsedBas(
    parse(
      [
        {
          type: "DefButton",
          obj_type: "button",
          name: "b",
          attrs: {
            text: "去追番",
            x: number(10),
            y: number(20),
            fontSize: number(25),
            target: { objType: "av", av: 123, page: 2, time: 5000 }
          }
        },
        {
          type: "DefButton",
          obj_type: "button",
          name: "seek",
          attrs: { text: "跳转", target: { objType: "seek" } }
        },
        {
          type: "DefButton",
          obj_type: "button",
          name: "unknownTarget",
          attrs: { text: "未知", target: { objType: "external" } }
        }
      ],
      []
    )
  );

  assert.deepEqual((result.objects[0]!.resource as Record<string, unknown>).target, {
    av: { av: 123, page: 2, timeMs: 5000 }
  });
  assert.deepEqual((result.objects[1]!.resource as Record<string, unknown>).target, {
    seek: { timeMs: 0 }
  });
  assert.equal((result.objects[2]!.resource as Record<string, unknown>).target, undefined);
  assert.deepEqual(result.warnings.map(warning => warning.code), ["unsupportedTarget"]);
  assert.equal(result.warnings[0]?.params?.object, "unknownTarget");
});

test("bas import: imported clips can be compiled back to BAS", () => {
  const result = convertParsedBas(
    parse(
      [textDef("t", { content: "a", duration: 3000 }), textDef("child", { content: "b", parent: "t" })],
      [
        {
          type: "Serial",
          items: [unit("t", 0, { alpha: number(0) }), unit("t", 1000, { x: percent(50) }, "ease-out")]
        },
        unit("child", 500, { alpha: number(0.2) })
      ]
    )
  );

  assert.equal(result.objects.length, 2);
  for (const object of result.objects) {
    const resource = { ...object.resource, id: `res_${object.name}` } as TextDanmu;
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: `clip_${object.name}`,
      resourceId: resource.id,
      trackId: "track_1",
      startTime: 0,
      duration: object.durationMs,
      keyframes: object.keyframes
    };
    assert.doesNotThrow(() => compileClipToBas(clip, resource));
  }
});

test("bas import: start time input accepts seconds, units and clock notation", () => {
  assert.equal(parseStartTimeInput("5"), 5000);
  assert.equal(parseStartTimeInput("5.5s"), 5500);
  assert.equal(parseStartTimeInput("500ms"), 500);
  assert.equal(parseStartTimeInput("00:05.500"), 5500);
  assert.equal(parseStartTimeInput("01:00:05.000"), 3605000);
  assert.equal(parseStartTimeInput(""), null);
  assert.equal(parseStartTimeInput("abc"), null);
  assert.equal(parseStartTimeInput("-1"), null);

  assert.equal(formatStartTimeInput(0), "00:00.000");
  assert.equal(formatStartTimeInput(5500), "00:05.500");
  assert.equal(formatStartTimeInput(3605000), "01:00:05.000");
  assert.equal(parseStartTimeInput(formatStartTimeInput(73250)), 73250);
});

test("bas import: Issue #67 restores delayed-reveal offset, duration, and opacity for text, button, and path", () => {
  const pathDanmu: PathDanmu = {
    id: "p_delay",
    type: "path",
    d: "M0 0 L100 0 L100 100 Z",
    viewBox: "0 0 100 100",
    opacity: 0.75
  };
  const buttonDanmu: ButtonDanmu = {
    id: "b_delay",
    type: "button",
    text: "点我",
    x: "20%",
    y: "30%",
    scale: 1.5,
    opacity: 0.9
  };
  const textDanmu: TextDanmu = {
    id: "t_delay",
    type: "text",
    content: "延迟文本",
    opacity: 0.8
  };
  const tracks: TimelineTrack[] = [
    {
      id: "t1",
      name: "t1",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [
        {
          kind: "resource",
          id: "cp",
          resourceId: "p_delay",
          trackId: "t1",
          startTime: 2000,
          duration: 3000,
          keyframes: []
        },
        {
          kind: "resource",
          id: "cb",
          resourceId: "b_delay",
          trackId: "t1",
          startTime: 1500,
          duration: 2500,
          keyframes: [{ id: "kb", timeMs: 1000, properties: { x: "60%" }, interpolation: "linear" }]
        },
        {
          kind: "resource",
          id: "ct",
          resourceId: "t_delay",
          trackId: "t1",
          startTime: 500,
          duration: 2000,
          keyframes: []
        }
      ]
    }
  ];

  const code = compileTimelineToBas(tracks, [pathDanmu, buttonDanmu, textDanmu]);
  const imported = convertParsedBas(parseBas(code));
  assert.deepEqual(imported.warnings, []);
  assert.equal(imported.objects.length, 3);

  const [impPath, impButton, impText] = imported.objects;
  assert.equal(impPath!.startTimeOffsetMs, 2000);
  assert.equal(impPath!.durationMs, 3000);
  assert.equal(impPath!.resource.opacity, 0.75);
  assert.deepEqual(impPath!.keyframes, []);

  assert.equal(impButton!.startTimeOffsetMs, 1500);
  assert.equal(impButton!.durationMs, 2500);
  assert.equal(impButton!.resource.opacity, 0.9);
  assert.equal(impButton!.resource.scale, 1.5);
  assert.deepEqual(
    impButton!.keyframes.map(kf => kf.timeMs),
    [0, 1000]
  );

  assert.equal(impText!.startTimeOffsetMs, 500);
  assert.equal(impText!.durationMs, 2000);
  assert.equal(impText!.resource.opacity, 0.8);
  assert.deepEqual(impText!.keyframes, []);
  assert.equal(imported.durationMs, 5000);
});

test("bas import: Issue #86 4s path with core.fade-in round-trips opacity keyframes losslessly at 0s and 2s", () => {
  const pathDanmu: PathDanmu = {
    id: "p_fade",
    type: "path",
    d: "M0 0 L100 0 L100 100 Z",
    viewBox: "0 0 100 100"
  };
  const fadeEffect = buildInstance(
    fadeInPlugin,
    "path",
    { ...defaultEffectParams(fadeInPlugin) },
    { id: "fx_fade", span: [0, 4000] },
    4000
  );

  // 从 0s 起播：无损保留 0->1s 淡入关键帧且无警告。
  const atZeroClip: TimelineResourceClip = {
    kind: "resource",
    id: "cf0",
    resourceId: "p_fade",
    trackId: "t1",
    startTime: 0,
    duration: 4000,
    keyframes: [],
    effects: [fadeEffect]
  };
  const zeroCode = compileClipToBas(atZeroClip, pathDanmu);
  const zeroImported = convertParsedBas(parseBas(zeroCode));
  assert.deepEqual(zeroImported.warnings, []);
  assert.equal(zeroImported.objects[0]!.startTimeOffsetMs, undefined);
  assert.equal(zeroImported.objects[0]!.durationMs, 4000);
  assert.equal(zeroImported.objects[0]!.resource.opacity, 0);
  assert.deepEqual(
    zeroImported.objects[0]!.keyframes.map(kf => ({ timeMs: kf.timeMs, opacity: kf.properties.opacity })),
    [
      { timeMs: 0, opacity: 0 },
      { timeMs: 1000, opacity: 1 }
    ]
  );

  // 从 2s 起播：淡入前仅有空等待，保留 2s 偏移、4s 有效时长与 0->1s 淡入关键帧且无警告。
  const atTwoClip: TimelineResourceClip = {
    ...atZeroClip,
    id: "cf2",
    startTime: 2000
  };
  const twoCode = compileClipToBas(atTwoClip, pathDanmu);
  const twoImported = convertParsedBas(parseBas(twoCode));
  assert.deepEqual(twoImported.warnings, []);
  assert.equal(twoImported.objects[0]!.startTimeOffsetMs, 2000);
  assert.equal(twoImported.objects[0]!.durationMs, 4000);
  assert.equal(twoImported.objects[0]!.resource.opacity, 0);
  assert.deepEqual(
    twoImported.objects[0]!.keyframes.map(kf => ({ timeMs: kf.timeMs, opacity: kf.properties.opacity })),
    [
      { timeMs: 0, opacity: 0 },
      { timeMs: 1000, opacity: 1 }
    ]
  );

  // text 挂 core.fade-in 从 2s 起播：无损保留 2s 偏移、4s 时长与 0->1s 淡入关键帧且无警告。
  const textDanmu: TextDanmu = { id: "t_fade", type: "text", content: "淡入" };
  const textFade = buildInstance(
    fadeInPlugin,
    "text",
    { ...defaultEffectParams(fadeInPlugin) },
    { id: "fx_tfade", span: [0, 4000] },
    4000
  );
  const textClip: TimelineResourceClip = {
    kind: "resource",
    id: "ctf2",
    resourceId: "t_fade",
    trackId: "t1",
    startTime: 2000,
    duration: 4000,
    keyframes: [],
    effects: [textFade]
  };
  const textImported = convertParsedBas(parseBas(compileClipToBas(textClip, textDanmu)));
  assert.deepEqual(textImported.warnings, []);
  assert.equal(textImported.objects[0]!.startTimeOffsetMs, 2000);
  assert.equal(textImported.objects[0]!.durationMs, 4000);
  assert.equal(textImported.objects[0]!.resource.opacity, 0);
  assert.deepEqual(
    textImported.objects[0]!.keyframes.map(kf => ({ timeMs: kf.timeMs, opacity: kf.properties.opacity })),
    [
      { timeMs: 0, opacity: 0 },
      { timeMs: 1000, opacity: 1 }
    ]
  );
});

test("bas import: Issue #67 does not strip leading time when non-empty animation precedes reveal or alpha conflicts", () => {
  const preAnimated = convertParsedBas(
    parseBas(`
def path p_anim {
    d = "M0 0 L10 10"
    viewBox = "0 0 10 10"
    duration = 4s
    alpha = 0
}
set p_anim { x = 50% } 1s
then set p_anim { alpha = 1 } 0s
`)
  );
  assert.equal(preAnimated.objects[0]!.startTimeOffsetMs, undefined);
  assert.equal(preAnimated.objects[0]!.durationMs, 4000);
  assert.equal(preAnimated.objects[0]!.resource.opacity, 0);
  assert.deepEqual(preAnimated.warnings, []);
  assert.deepEqual(
    preAnimated.objects[0]!.keyframes.map(kf => ({
      timeMs: kf.timeMs,
      x: kf.properties.x,
      opacity: kf.properties.opacity,
      interpolation: kf.interpolation
    })),
    [
      { timeMs: 0, x: "0%", opacity: 0, interpolation: "linear" },
      { timeMs: 1000, x: "50%", opacity: 1, interpolation: "linear" }
    ]
  );

  const contradictory = convertParsedBas(
    parse(
      [
        {
          type: "DefText",
          obj_type: "text",
          name: "t_conflict",
          attrs: { ...textDefaults, content: "c", alpha: number(0), duration: 4000 }
        }
      ],
      [
        { type: "Serial", items: [unit("t_conflict", 1000, {}), unit("t_conflict", 0, { alpha: number(1) })] },
        { type: "Serial", items: [unit("t_conflict", 1000, {}), unit("t_conflict", 0, { alpha: number(0.3) })] }
      ]
    )
  );
  assert.equal(contradictory.objects[0]!.startTimeOffsetMs, undefined);
  assert.equal(contradictory.objects[0]!.durationMs, 4000);
});

test("bas import & compiler: Issue #86 button and path opacity keyframes (easing, steps, delayed reveal, _scale rig, and fade-in composition) round-trip cleanly", () => {
  const buttonDanmu: ButtonDanmu = {
    id: "b_op",
    type: "button",
    text: "Click",
    x: "20%",
    y: "30%",
    scale: 1.5,
    opacity: 0.2
  };
  const pathDanmu: PathDanmu = {
    id: "p_op",
    type: "path",
    d: "M0 0 H100 V100 H0 Z",
    viewBox: "0 0 100 100"
  };

  const buttonClip: TimelineResourceClip = {
    kind: "resource",
    id: "cb_op",
    resourceId: "b_op",
    trackId: "t1",
    startTime: 1000,
    duration: 3000,
    keyframes: [
      { id: "kb1", timeMs: 1000, properties: { x: "50%", opacity: 0.9 }, interpolation: "linear", easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      { id: "kb2", timeMs: 2000, properties: { opacity: 0.4 }, interpolation: "linear", easing: "steps(4, end)" }
    ]
  };
  const fadeEffect = buildInstance(
    fadeInPlugin,
    "path",
    { ...defaultEffectParams(fadeInPlugin) },
    { id: "fx_p_fade", span: [0, 4000] },
    4000
  );
  const pathClip: TimelineResourceClip = {
    kind: "resource",
    id: "cp_op",
    resourceId: "p_op",
    trackId: "t1",
    startTime: 0,
    duration: 4000,
    keyframes: [
      { id: "kp1", timeMs: 2000, properties: { opacity: 0.6 }, interpolation: "linear" }
    ],
    effects: [fadeEffect]
  };

  const tracks: TimelineTrack[] = [
    {
      id: "t1",
      name: "t1",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [buttonClip, pathClip]
    }
  ];

  const code = compileTimelineToBas(tracks, [buttonDanmu, pathDanmu]);
  // button 初始 opacity=0.2、startTime=1000 -> def alpha=0, 1s 显现为 0.2, _scale 支架承载移动
  assert.match(code, /def text obj_cb_op_scale \{/);
  assert.doesNotMatch(code, /def path obj_cp_op \{[^}]*alpha = 1/);

  const parsed = parseBas(code);
  const imported = convertParsedBas(parsed);
  assert.deepEqual(imported.warnings, []);
  assert.equal(imported.objects.length, 2);

  const [impButton, impPath] = imported.objects;
  assert.equal(impButton!.name, "obj_cb_op");
  assert.equal(impButton!.startTimeOffsetMs, 1000);
  assert.equal(impButton!.resource.opacity, 0.2);
  assert.equal(impButton!.resource.scale, 1.5);
  assert.equal(impButton!.keyframes[1]!.properties.opacity, 0.9);
  assert.equal(impButton!.keyframes[1]!.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)");
  assert.equal(impButton!.keyframes[2]!.properties.opacity, 0.4);
  assert.equal(impButton!.keyframes[2]!.easing, "steps(4, end)");

  assert.equal(impPath!.name, "obj_cp_op");
  assert.equal(impPath!.resource.opacity, 0);
  const pathEndKf = impPath!.keyframes.find(kf => kf.timeMs === 2000);
  assert.ok(pathEndKf);
  assert.equal(pathEndKf.properties.opacity, 0.6);
});
