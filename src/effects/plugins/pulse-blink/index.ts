import { defineEffect } from "@/core/effects";

export default defineEffect({
  id: "core.pulse-blink",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "呼吸闪烁", en: "Pulse blink", ja: "パルス点滅" },
  description: {
    "zh-CN": "在片段内按节拍往复渐变不透明度",
    en: "Rhythmically pulses opacity across the effect span.",
    ja: "区間内で不透明度を滑らかに繰り返し点滅させます"
  },
  targets: ["text", "button", "path"],
  params: {
    cycles: {
      type: "number",
      label: { "zh-CN": "呼吸次数", en: "Cycles", ja: "点滅回数" },
      default: 3,
      min: 1,
      max: 16,
      step: 1
    },
    minOpacity: {
      type: "number",
      label: { "zh-CN": "最低不透明度", en: "Min opacity", ja: "最小不透明度" },
      default: 0.2,
      min: 0,
      max: 0.95,
      step: 0.05
    }
  },
  preview: {
    sampleAt: 0.17
  },
  build({ params }) {
    const cycles = Math.max(1, Math.min(16, Math.round(params.cycles)));
    const low = Math.max(0, Math.min(1, params.minOpacity));
    const totalHalfSteps = cycles * 2;
    const opacityLimit = [];
    for (let step = 0; step <= totalHalfSteps; step += 1) {
      opacityLimit.push({
        at: step === 0 ? 0 : step === totalHalfSteps ? 1 : step / totalHalfSteps,
        value: step % 2 === 0 ? 1 : low
      });
    }
    return { opacityLimit };
  }
});
