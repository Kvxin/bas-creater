import { defineEffect, type EffectPoint } from "@/core/effects";

const SLIDE_STEPS = 6;
const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.slide-in",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "滑入", en: "Slide in", ja: "スライドイン" },
  description: {
    "zh-CN": "从指定方向偏移位置平滑滑入目标坐标",
    en: "Smoothly slides in from an offset direction to the target position.",
    ja: "指定方向のオフセット位置から目標座標へ滑らかにスライドインします"
  },
  targets: ["text", "button", "path"],
  params: {
    direction: {
      type: "select",
      label: { "zh-CN": "滑入方向", en: "Direction", ja: "方向" },
      default: "left",
      options: [
        { value: "left", label: { "zh-CN": "从左", en: "From left", ja: "左から" } },
        { value: "right", label: { "zh-CN": "从右", en: "From right", ja: "右から" } },
        { value: "top", label: { "zh-CN": "从上", en: "From top", ja: "上から" } },
        { value: "bottom", label: { "zh-CN": "从下", en: "From bottom", ja: "下から" } }
      ]
    },
    distance: {
      type: "number",
      label: { "zh-CN": "偏移距离（%）", en: "Offset distance (%)", ja: "移動距離（%）" },
      default: 16,
      min: 1,
      max: 100,
      step: 1
    },
    percent: {
      type: "number",
      label: { "zh-CN": "滑入占片段（%）", en: "Slide length (%)", ja: "スライドの割合（%）" },
      default: 30,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: {
    sampleAt: 0.12
  },
  build({ params }) {
    const end = params.percent / 100;
    const isHorizontal = params.direction === "left" || params.direction === "right";
    const sign = params.direction === "left" || params.direction === "top" ? -1 : 1;
    const startOffset = sign * params.distance;

    const points: EffectPoint[] = [];
    for (let step = 0; step <= SLIDE_STEPS; step += 1) {
      const progress = step / SLIDE_STEPS;
      const eased = 1 - Math.pow(1 - progress, 2.5);
      points.push({
        at: step === SLIDE_STEPS ? end : roundValue(end * progress),
        value: step === SLIDE_STEPS ? 0 : roundValue(startOffset * (1 - eased))
      });
    }
    if (end < 1) {
      points.push({ at: 1, value: 0 });
    }

    return {
      transformDelta: isHorizontal ? { dx: points } : { dy: points }
    };
  }
});
