import { defineEffect, type EffectPoint } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.shake",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "抖动", en: "Shake", ja: "シェイク" },
  description: {
    "zh-CN": "在区间内生成水平或垂直高频衰减微震",
    en: "Generates a decaying horizontal and vertical shake across the span.",
    ja: "区間内で水平・垂直の減衰微振動を発生させます"
  },
  targets: ["text", "button", "path"],
  params: {
    amplitudeX: {
      type: "number",
      label: { "zh-CN": "水平振幅（%）", en: "Horizontal amplitude (%)", ja: "水平振幅（%）" },
      default: 2.5,
      min: 0,
      max: 25,
      step: 0.5
    },
    amplitudeY: {
      type: "number",
      label: { "zh-CN": "垂直振幅（%）", en: "Vertical amplitude (%)", ja: "垂直振幅（%）" },
      default: 1.5,
      min: 0,
      max: 25,
      step: 0.5
    },
    cycles: {
      type: "number",
      label: { "zh-CN": "震动周期数", en: "Cycles", ja: "振動回数" },
      default: 6,
      min: 1,
      max: 12,
      step: 1
    },
    decay: {
      type: "number",
      label: { "zh-CN": "衰减强度", en: "Decay", ja: "減衰" },
      default: 0.7,
      min: 0,
      max: 1,
      step: 0.05
    }
  },
  preview: {
    sampleAt: 0.1
  },
  build({ params }) {
    const cycles = Math.max(1, Math.min(12, Math.round(params.cycles)));
    const steps = cycles * 4;
    const ampX = params.amplitudeX;
    const ampY = params.amplitudeY;
    const decayPower = params.decay * 2;

    if (ampX <= 0 && ampY <= 0) {
      return {
        transformDelta: {
          dx: [
            { at: 0, value: 0 },
            { at: 1, value: 0 }
          ]
        }
      };
    }

    const dx: EffectPoint[] = [];
    const dy: EffectPoint[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const u = step === 0 ? 0 : step === steps ? 1 : step / steps;
      const envelope = step === steps ? 0 : Math.pow(1 - u, decayPower);
      if (ampX > 0) {
        const waveX = step === 0 || step === steps ? 0 : Math.sin(2 * Math.PI * cycles * u);
        dx.push({ at: u, value: roundValue(ampX * envelope * waveX) });
      }
      if (ampY > 0) {
        const waveY = step === 0 || step === steps ? 0 : -Math.sin(2 * Math.PI * cycles * 1.5 * u);
        dy.push({ at: u, value: roundValue(ampY * envelope * waveY) });
      }
    }

    return {
      transformDelta: {
        ...(dx.length ? { dx } : {}),
        ...(dy.length ? { dy } : {})
      }
    };
  }
});
