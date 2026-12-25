import { defineEffect, type EffectPoint } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.pop-in",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "弹入", en: "Pop in", ja: "ポップイン" },
  description: {
    "zh-CN": "从起始缩放弹出并轻微过冲后稳定回落到自身大小",
    en: "Pops in with an elastic overshoot before settling at original scale.",
    ja: "開始倍率から弾むように拡大し、元のサイズに落ち着きます"
  },
  targets: ["text"],
  params: {
    startScale: {
      type: "number",
      label: { "zh-CN": "起始缩放比", en: "Start scale", ja: "開始倍率" },
      default: 0.2,
      min: 0,
      max: 2,
      step: 0.05
    },
    overshoot: {
      type: "number",
      label: { "zh-CN": "过冲倍率", en: "Overshoot scale", ja: "オーバーシュート倍率" },
      default: 1.2,
      min: 1,
      max: 2,
      step: 0.05
    },
    percent: {
      type: "number",
      label: { "zh-CN": "弹入占片段（%）", en: "Pop length (%)", ja: "ポップの割合（%）" },
      default: 30,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: {
    sampleAt: 0.17
  },
  build({ params }) {
    const end = params.percent / 100;
    const start = params.startScale;
    const peak = params.overshoot;
    const rebound = Math.max(0, roundValue(1 - (peak - 1) * 0.2));

    const scaleFactor: EffectPoint[] = [
      { at: 0, value: roundValue(start) },
      { at: roundValue(end * 0.25), value: roundValue(start + (peak - start) * 0.65) },
      { at: roundValue(end * 0.55), value: roundValue(peak) },
      { at: roundValue(end * 0.8), value: rebound },
      { at: end, value: 1 }
    ];
    if (end < 1) {
      scaleFactor.push({ at: 1, value: 1 });
    }

    return {
      transformDelta: { scaleFactor }
    };
  }
});
