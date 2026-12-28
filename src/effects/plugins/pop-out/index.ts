import { defineEffect, type EffectPoint } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.pop-out",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "弹出退场", en: "Pop out", ja: "ポップアウト" },
  description: {
    "zh-CN": "带轻微蓄力过冲的缩放退场",
    en: "Scales away with a small anticipation overshoot.",
    ja: "軽い予備動作を含む縮小退場"
  },
  targets: ["text"],
  params: {
    endScale: {
      type: "number",
      label: { "zh-CN": "结束缩放比", en: "End scale", ja: "終了倍率" },
      default: 0,
      min: 0,
      max: 1,
      step: 0.05
    },
    overshoot: {
      type: "number",
      label: { "zh-CN": "蓄力过冲", en: "Anticipation", ja: "予備過剰" },
      default: 1.08,
      min: 1,
      max: 1.5,
      step: 0.01
    },
    percent: {
      type: "number",
      label: { "zh-CN": "退场占片段（%）", en: "Exit length (%)", ja: "退出の割合（%）" },
      default: 30,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: { sampleAt: 0.84 },
  build({ params }) {
    const start = roundValue(1 - params.percent / 100);
    const mid = roundValue(start + (1 - start) * 0.35);
    const end = roundValue(Math.min(1, start + (1 - start) * 0.55));
    const scaleFactor: EffectPoint[] = [
      { at: 0, value: 1 },
      { at: start, value: 1 },
      { at: mid, value: params.overshoot },
      { at: end, value: Math.max(params.endScale, params.overshoot * 0.72) },
      { at: 1, value: params.endScale }
    ];
    return { transformDelta: { scaleFactor } };
  }
});
