import { strict as assert } from "node:assert";
import { test } from "node:test";
import { applyTransformDeltaToProperties } from "../src/core/keyframes";
import {
  buildInstance,
  defaultEffectParams,
  effectTextSegments,
  evaluateTransformDeltaAtTime,
  evaluateTextScrambleAtProgress,
  resolveEffectTextAtTime,
  sampleEffectPreview,
  sliceEffects,
  validateEffectParams,
  validatePatch,
  type EffectInstance
} from "../src/core/effects";
import { compileClipToBas } from "../src/core/compiler";
import { parseBas } from "./helpers/basParser";

const instance = (patch: EffectInstance["patch"]): EffectInstance => ({
  id: "fx-test",
  pluginId: "test",
  pluginVersion: "1.0.0",
  apiVersion: 2,
  params: {},
  patch,
  range: [0, 1],
  span: [0, 1000]
});

test("transformDelta accepts and evaluates rotateX/rotateY channels", () => {
  const patch = {
    transformDelta: {
      rotateX: [{ at: 0, value: 0 }, { at: 1, value: 90 }],
      rotateY: [{ at: 0, value: 10 }, { at: 1, value: -10 }]
    }
  };
  validatePatch(patch, "text");
  const delta = evaluateTransformDeltaAtTime([instance(patch)], 500, 1000);
  assert.equal(delta.rotateX, 45);
  assert.equal(delta.rotateY, 0);
  const transformed = applyTransformDeltaToProperties(
    { rotateX: 10, rotateY: 5 },
    "text",
    [instance(patch)],
    500,
    1000
  );
  assert.equal(transformed.rotateX, 55);
  assert.equal(transformed.rotateY, 5);
  assert.throws(
    () => validatePatch({ transformDelta: { rotateX: [{ at: 0, value: 0 }, { at: 1, value: 10 }] } }, "button"),
    /Invalid button effect transformDelta/
  );
});

test("new transform plugins expose valid patches for their supported targets", async () => {
  const [{ default: slideOut }, { default: popOut }, { default: flip3d }, { default: floatSwing }] = await Promise.all([
    import("../src/effects/plugins/slide-out/index"),
    import("../src/effects/plugins/pop-out/index"),
    import("../src/effects/plugins/flip-3d/index"),
    import("../src/effects/plugins/float-swing/index")
  ]);
  for (const [plugin, target] of [
    [slideOut, "path"],
    [popOut, "text"],
    [flip3d, "text"],
    [floatSwing, "button"]
  ] as const) {
    const params = Object.fromEntries(Object.entries(plugin.params).map(([key, field]) => [key, field.default]));
    const patch = plugin.build({ targetType: target, params });
    validatePatch(patch, target);
  }
  const flipPatch = flip3d.build({
    targetType: "text",
    params: Object.fromEntries(Object.entries(flip3d.params).map(([key, field]) => [key, field.default]))
  });
  const preview = sampleEffectPreview(flipPatch, 0.5);
  assert.ok(preview.rotateX !== undefined || preview.rotateY !== undefined);
});

test("slide-out follows the Issue direction contract and accepts legacy vertical values", async () => {
  const { default: slideOut } = await import("../src/effects/plugins/slide-out/index");
  const direction = slideOut.params.direction;
  assert.deepEqual(direction.options.map(option => option.value), ["left", "right", "up", "down"]);

  const params = Object.fromEntries(Object.entries(slideOut.params).map(([key, field]) => [key, field.default]));
  validateEffectParams(slideOut, { ...params, direction: "up" });
  validateEffectParams(slideOut, { ...params, direction: "top" });
  const upPatch = slideOut.build({ targetType: "text", params: { ...params, direction: "up" } });
  const legacyTopPatch = slideOut.build({ targetType: "text", params: { ...params, direction: "top" } });
  assert.deepEqual(legacyTopPatch, upPatch);
});

test("dynamic text plugins build deterministic text patches", async () => {
  const [{ default: counter }, { default: textScramble }] = await Promise.all([
    import("../src/effects/plugins/counter/index"),
    import("../src/effects/plugins/text-scramble/index")
  ]);
  const counterPatch = counter.build({
    targetType: "text",
    params: Object.fromEntries(Object.entries(counter.params).map(([key, field]) => [key, field.default]))
  });
  validatePatch(counterPatch, "text");
  assert.ok(counterPatch.textFrames && counterPatch.textFrames.length >= 2);

  const percentPatch = counter.build({
    targetType: "text",
    params: {
      ...defaultEffectParams(counter),
      from: 0,
      to: 1,
      format: "percent",
      decimals: 1,
      steps: 2,
      easing: "linear"
    }
  });
  assert.equal(percentPatch.textFrames?.[0]?.text, "0.0%");
  assert.equal(percentPatch.textFrames?.at(-1)?.text, "100.0%");

  const scrambleParams = Object.fromEntries(
    Object.entries(textScramble.params).map(([key, field]) => [key, field.default])
  );
  const scramblePatch = textScramble.build({ targetType: "text", params: scrambleParams });
  validatePatch(scramblePatch, "text");
  assert.deepEqual(
    textScramble.build({ targetType: "text", params: scrambleParams }),
    scramblePatch
  );
  assert.throws(
    () => validatePatch({ textFrames: [{ at: 0, text: "" }, { at: 1, text: "x" }] }, "text"),
    /Invalid text frame/
  );
  assert.throws(
    () => validatePatch({ textScramble: { mode: "reveal", charset: "ascii", steps: 1, seed: 1, start: 0, end: 1 } }, "text"),
    /Invalid text scramble/
  );
  const effect = buildInstance(counter, "text", defaultEffectParams(counter), { span: [0, 1000], range: [0, 1] }, 1000);
  const sliced = sliceEffects([effect], 250, 500, true);
  assert.equal(sliced.length, 1);
  assert.equal(sliced[0]!.span[0], 0);
  assert.equal(sliced[0]!.range[0], 0.25);
  const segments = effectTextSegments([effect], "0", 1000);
  assert.ok(segments.length >= 2);
  assert.equal(segments.at(-1)?.at, 1000);
  assert.equal(resolveEffectTextAtTime([effect], "0", 1000, 1000), segments.at(-1)!.text);

  const emptyHostEffect = instance({
    textFrames: [
      { at: 0, text: "0" },
      { at: 1, text: "100" }
    ]
  });
  const emptyHostSegments = effectTextSegments([emptyHostEffect], "", 1000);
  assert.deepEqual(emptyHostSegments.at(0), { at: 0, text: "0" });
  assert.deepEqual(emptyHostSegments.at(-1), { at: 1000, text: "100" });
  assert.equal(resolveEffectTextAtTime([emptyHostEffect], "", 1000, 1000), "100");

  const emptyCounterEffect = buildInstance(counter, "text", defaultEffectParams(counter), {
    span: [0, 1000],
    range: [0, 1]
  }, 1000);
  const emptyCounterCode = compileClipToBas(
    {
      kind: "resource",
      id: "empty-counter-boundary",
      trackId: "track",
      resourceId: "empty-counter",
      startTime: 0,
      duration: 1000,
      keyframes: [],
      effects: [emptyCounterEffect]
    },
    { id: "empty-counter", type: "text", content: "" }
  );
  parseBas(emptyCounterCode);
  assert.match(emptyCounterCode, /content = "0"/);
  assert.match(emptyCounterCode, /content = "100"/);
  const scramble = textScramble.build({ targetType: "text", params: scrambleParams });
  const first = evaluateTextScrambleAtProgress("DANMAKU", scramble.textScramble!, 0.35);
  const second = evaluateTextScrambleAtProgress("DANMAKU", scramble.textScramble!, 0.35);
  assert.equal(first, second);
  const erase = { ...scramble.textScramble!, mode: "erase" as const };
  assert.equal(evaluateTextScrambleAtProgress("DANMAKU", erase, 0), "DANMAKU");
  assert.notEqual(evaluateTextScrambleAtProgress("DANMAKU", erase, 1), "DANMAKU");
});

test("new transform and text effects compile into valid BAS chains", async () => {
  const [{ default: flip3d }, { default: counter }, { default: textScramble }] = await Promise.all([
    import("../src/effects/plugins/flip-3d/index"),
    import("../src/effects/plugins/counter/index"),
    import("../src/effects/plugins/text-scramble/index")
  ]);
  const baseClip = {
    kind: "resource" as const,
    id: "fx-compile",
    trackId: "track",
    resourceId: "text",
    startTime: 0,
    duration: 1000,
    keyframes: []
  };
  const compileWith = (plugin: typeof flip3d | typeof counter | typeof textScramble) => {
    const targetType = "text" as const;
    const params = defaultEffectParams(plugin);
    const effect = buildInstance(plugin, targetType, params, { span: [0, 1000], range: [0, 1] }, 1000);
    const code = compileClipToBas({ ...baseClip, effects: [effect] }, { id: "text", type: "text", content: "DANMAKU" });
    parseBas(code);
    return code;
  };
  assert.match(compileWith(flip3d), /rotate[XY]/);
  assert.match(compileWith(counter), /content/);
  assert.match(compileWith(textScramble), /content/);
});
