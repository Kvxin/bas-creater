import { defineEffect, type EffectPoint } from "@/core/effects";

const STEPS = 6;
const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.slide-out",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "滑出", en: "Slide out", ja: "スライドアウト" },
  description: {
    "zh-CN": "从目标位置平滑滑向指定方向并离场",
    en: "Slides smoothly away from the target position.",
    ja: "目標位置から指定方向へ滑らかに退出します"
  },
  targets: ["text", "button", "path"],
  params: {
    direction: {
      type: "select",
      label: { "zh-CN": "滑出方向", en: "Direction", ja: "方向" },
      default: "right",
      options: [
        { value: "left", label: { "zh-CN": "向左", en: "To left", ja: "左へ" } },
        { value: "right", label: { "zh-CN": "向右", en: "To right", ja: "右へ" } },
        { value: "up", label: { "zh-CN": "向上", en: "Up", ja: "上へ" } },
        { value: "down", label: { "zh-CN": "向下", en: "Down", ja: "下へ" } }
      ]
    },
    distance: {
      type: "number",
      label: { "zh-CN": "滑出距离（%）", en: "Offset distance (%)", ja: "移動距離（%）" },
      default: 16,
      min: 1,
      max: 100,
      step: 1
    },
    percent: {
      type: "number",
      label: { "zh-CN": "滑出占片段（%）", en: "Exit length (%)", ja: "退出の割合（%）" },
      default: 30,
      min: 1,
      max: 100,
      step: 1
    },
    fade: {
      type: "select",
      label: { "zh-CN": "同步淡出", en: "Fade with motion", ja: "同時にフェード" },
      default: "yes",
      options: [
        { value: "yes", label: { "zh-CN": "是", en: "Yes", ja: "はい" } },
        { value: "no", label: { "zh-CN": "否", en: "No", ja: "いいえ" } }
      ]
    }
  },
  preview: { sampleAt: 0.84 },
  build({ params }) {
    const direction = params.direction === "top" ? "up" : params.direction === "bottom" ? "down" : params.direction;
    const start = 1 - params.percent / 100;
    const isHorizontal = direction === "left" || direction === "right";
    const sign = direction === "left" || direction === "up" ? -1 : 1;
    const points: EffectPoint[] = [{ at: 0, value: 0 }];
    if (start > 0) points.push({ at: roundValue(start), value: 0 });
    for (let step = 1; step <= STEPS; step += 1) {
      const progress = step / STEPS;
      const eased = Math.pow(progress, 1.8);
      points.push({
        at: roundValue(start + (1 - start) * progress),
        value: roundValue(sign * params.distance * eased)
      });
    }
    return {
      ...(isHorizontal ? { transformDelta: { dx: points } } : { transformDelta: { dy: points } }),
      ...(params.fade === "yes"
        ? {
            opacityLimit:
              start <= 0
                ? [
                    { at: 0, value: 1 },
                    { at: 1, value: 0 }
                  ]
                : [
                    { at: 0, value: 1 },
                    { at: roundValue(start), value: 1 },
                    { at: 1, value: 0 }
                  ]
          }
        : {})
    };
  }
});
