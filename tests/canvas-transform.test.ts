import test from "node:test";
import assert from "node:assert/strict";
import type { ButtonDanmu, PathDanmu, TextDanmu } from "../src/types/danmu";
import { compileDanmuDefinition } from "../src/core/compiler";
import {
  buildActualElementTransform,
  isDanmuCanvasTransformUnsupported,
  normalizeMeasuredDanmuRect,
  resolveBasAppliedPathScale,
  resolveCanvasDraftTransformFields
} from "../src/core/canvasTransform";

const makePath = (extra: Partial<PathDanmu> = {}): PathDanmu => ({
  id: "p1",
  type: "path",
  d: "M 10 10 H 90 V 90 H 10 Z",
  viewBox: "0 0 100 100",
  ...extra
});

const makeButton = (extra: Partial<ButtonDanmu> = {}): ButtonDanmu => ({
  id: "b1",
  type: "button",
  text: "GO",
  ...extra
});

const makeText = (extra: Partial<TextDanmu> = {}): TextDanmu => ({
  id: "t1",
  type: "text",
  content: "Hello",
  ...extra
});

test("DefPath with viewBox recovers unscaled base size for scale=2, scale=0.5, and explicit width/height", () => {
  // viewBox 0 0 100 100, scale=2 -> bas.js renders <svg width="200"> -> measured layout is 200x200
  const scaledUp = makePath({ viewBox: "0 0 100 100", scale: 2 });
  assert.equal(resolveBasAppliedPathScale(scaledUp), 2);
  assert.deepEqual(normalizeMeasuredDanmuRect(scaledUp, { width: 200, height: 200 }), {
    width: 100,
    height: 100
  });

  // scale=0.5 -> bas.js renders <svg width="50"> -> measured layout is 50x50
  const scaledDown = makePath({ viewBox: "0 0 100 100", scale: 0.5 });
  assert.equal(resolveBasAppliedPathScale(scaledDown), 0.5);
  assert.deepEqual(normalizeMeasuredDanmuRect(scaledDown, { width: 50, height: 50 }), {
    width: 100,
    height: 100
  });

  // explicit width/height with viewBox + scale=2 -> bas.js renders width=320, height=160
  const sized = makePath({ viewBox: "0 0 100 50", width: "20%", height: 80, scale: 2 });
  assert.deepEqual(normalizeMeasuredDanmuRect(sized, { width: 320, height: 160 }), {
    width: 160,
    height: 80
  });
});

test("DefPath without viewBox and DefButton/DefText keep measured layout size without double division", () => {
  // 无 viewBox 时 bas.js 用 CSS transform: scale(2) 缩放 <svg>，布局 offsetWidth/offsetHeight 仍为未缩放 300x150
  const noViewBox = makePath({ viewBox: "", scale: 2 });
  assert.deepEqual(normalizeMeasuredDanmuRect(noViewBox, { width: 300, height: 150 }), {
    width: 300,
    height: 150
  });

  const button = makeButton({ scale: 2 });
  assert.deepEqual(normalizeMeasuredDanmuRect(button, { width: 120, height: 45 }), {
    width: 120,
    height: 45
  });

  const text = makeText({ scale: 2 });
  assert.deepEqual(normalizeMeasuredDanmuRect(text, { width: 90, height: 25 }), {
    width: 90,
    height: 25
  });
});

test("buildActualElementTransform avoids double-scaling DefPath on drag and uses relative scale on corner resize", () => {
  const pathWithVb = makePath({ viewBox: "0 0 100 100", scale: 2 });

  // 纯位置拖拽期间 draft.scale === appliedScale (2) -> 只输出 translate，绝不再次叠加 scale(2) 或 rotate
  assert.equal(
    buildActualElementTransform(pathWithVb, {
      x: 120,
      y: 80,
      scale: 2,
      rotateX: 15,
      rotateY: 20,
      rotateZ: 45
    }),
    "translate(120px, 80px)"
  );

  // 角手柄缩放从 scale=2 拖到 scale=3 -> 输出相对缩放 scale(1.5)
  assert.equal(
    buildActualElementTransform(pathWithVb, {
      x: 70,
      y: 30,
      scale: 3,
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0
    }),
    "translate(70px, 30px) scale(1.5)"
  );

  // 无 viewBox 的 path 同样由 <svg> 承载基础 scale(2)，拖拽只 translate，缩放走相对倍率
  const pathNoVb = makePath({ viewBox: undefined, scale: 2 });
  assert.equal(
    buildActualElementTransform(pathNoVb, {
      x: 40,
      y: 60,
      scale: 2,
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0
    }),
    "translate(40px, 60px)"
  );
  assert.equal(
    buildActualElementTransform(pathNoVb, {
      x: 40,
      y: 60,
      scale: 1,
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0
    }),
    "translate(40px, 60px) scale(0.5)"
  );

  // DefButton 仅输出 translate + scale（无 rotate）
  const button = makeButton({ scale: 1.5 });
  assert.equal(
    buildActualElementTransform(button, {
      x: 10,
      y: 20,
      scale: 1.5,
      rotateX: 30,
      rotateY: 40,
      rotateZ: 50
    }),
    "translate(10px, 20px) scale(1.5)"
  );

  // DefText 保留完整 3D 旋转与缩放
  const text = makeText({ scale: 1.25 });
  assert.equal(
    buildActualElementTransform(text, {
      x: 10,
      y: 20,
      scale: 1.25,
      rotateX: 0,
      rotateY: 0,
      rotateZ: 30
    }),
    "translate(10px, 20px) rotateX(0deg) rotateY(0deg) rotate(30deg) scale(1.25)"
  );
});

test("non-text danmaku zero out rotation/anchor in canvas draft and are not locked by residual rotateX/rotateY", () => {
  const dirtyPath = makePath({ rotateX: 35, rotateY: -20, rotateZ: 45, anchorX: 0.5, anchorY: 0.5, scale: 1.5 });
  const dirtyButton = makeButton({ rotateX: 15, rotateY: 25, rotateZ: 90, anchorX: 0.5, anchorY: 1, scale: 1.2 });
  const rotatedText = makeText({ rotateX: 30, rotateY: 0, rotateZ: 45, anchorX: 0.5, anchorY: 0.25, scale: 1.2 });

  assert.deepEqual(resolveCanvasDraftTransformFields(dirtyPath), {
    rotateX: 0,
    rotateY: 0,
    rotateZ: 0,
    anchorX: 0,
    anchorY: 0
  });
  assert.deepEqual(resolveCanvasDraftTransformFields(dirtyButton), {
    rotateX: 0,
    rotateY: 0,
    rotateZ: 0,
    anchorX: 0,
    anchorY: 0
  });
  assert.deepEqual(resolveCanvasDraftTransformFields(rotatedText), {
    rotateX: 30,
    rotateY: 0,
    rotateZ: 45,
    anchorX: 0.5,
    anchorY: 0.25
  });

  // 残留 rotateX/rotateY 不得误锁非文本弹幕的画布变换，但仍应拦截 3D 旋转的文本弹幕
  assert.equal(isDanmuCanvasTransformUnsupported(dirtyPath), false);
  assert.equal(isDanmuCanvasTransformUnsupported(dirtyButton), false);
  assert.equal(isDanmuCanvasTransformUnsupported(rotatedText), true);
  assert.equal(isDanmuCanvasTransformUnsupported(makePath({ scale: 0.05 })), true);

  // 编译器不为 button/path 输出无效的 rotateX/rotateY/rotateZ
  const pathBas = compileDanmuDefinition(dirtyPath, "obj_p1", 3000);
  const btnBas = compileDanmuDefinition(dirtyButton, "obj_b1", 3000);
  assert.doesNotMatch(pathBas, /\brotate[XYZ]\b/);
  assert.doesNotMatch(btnBas, /\brotate[XYZ]\b/);
});
