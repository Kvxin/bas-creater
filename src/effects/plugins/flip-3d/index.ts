import { defineEffect, type EffectPatch, type EffectPoint } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.flip-3d",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "3D 翻转", en: "3D flip", ja: "3D フリップ" },
  description: {
    "zh-CN": "使用 X/Y 轴透视翻牌切换文字",
    en: "Turns text in 3D perspective around the X or Y axis.",
    ja: "X/Y 軸の透視回転で文字をめくります"
  },
  targets: ["text"],
  params: {
    axis: {
      type: "select",
      label: { "zh-CN": "翻转轴", en: "Axis", ja: "軸" },
      default: "y",
      options: [
        { value: "x", label: { "zh-CN": "X 轴", en: "X axis", ja: "X 軸" } },
        { value: "y", label: { "zh-CN": "Y 轴", en: "Y axis", ja: "Y 軸" } }
      ]
    },
    mode: {
      type: "select",
      label: { "zh-CN": "翻转模式", en: "Mode", ja: "モード" },
      default: "in",
      options: [
        { value: "in", label: { "zh-CN": "翻入", en: "Flip in", ja: "イン" } },
        { value: "out", label: { "zh-CN": "翻出", en: "Flip out", ja: "アウト" } },
        { value: "spin", label: { "zh-CN": "整周旋转", en: "Spin", ja: "スピン" } }
      ]
    },
    angle: {
      type: "number",
      label: { "zh-CN": "翻转角度", en: "Angle", ja: "角度" },
      default: 180,
      min: -360,
      max: 360,
      step: 1
    },
    percent: {
      type: "number",
      label: { "zh-CN": "动画占片段（%）", en: "Animation length (%)", ja: "アニメーションの割合（%）" },
      default: 45,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: { sampleAt: 0.45 },
  build({ params }) {
    const amount = params.percent / 100;
    const angle = params.angle;
    const axis = params.axis === "x" ? "rotateX" : "rotateY";
    const inCurve: EffectPoint[] =
      params.mode === "spin"
        ? [{ at: 0, value: 0 }, { at: 1, value: angle }]
        : params.mode === "in"
          ? [{ at: 0, value: angle }, { at: roundValue(amount), value: 0 }, { at: 1, value: 0 }]
          : [{ at: 0, value: 0 }, { at: roundValue(1 - amount), value: 0 }, { at: 1, value: angle }];
    const sorted = inCurve
      .sort((a, b) => a.at - b.at)
      .filter((point, index, list) => index === 0 || point.at > list[index - 1]!.at);
    const patch: EffectPatch = {
      transformDelta: axis === "rotateX" ? { rotateX: sorted } : { rotateY: sorted }
    };
    if (params.mode !== "spin") {
      patch.opacityLimit =
        params.mode === "in"
          ? [{ at: 0, value: 0 }, { at: roundValue(amount * 0.55), value: 1 }, { at: 1, value: 1 }]
          : [{ at: 0, value: 1 }, { at: roundValue(1 - amount * 0.55), value: 1 }, { at: 1, value: 0 }];
    }
    return patch;
  }
});
