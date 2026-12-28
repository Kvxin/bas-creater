import { defineEffect, type EffectPoint } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(4));

export default defineEffect({
  id: "core.float-swing",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "悬浮摇摆", en: "Float swing", ja: "フロートスイング" },
  description: {
    "zh-CN": "以平滑的垂直浮动和轻微钟摆营造持续氛围",
    en: "Creates a floating ambience with a gentle vertical swing.",
    ja: "滑らかな上下移動と揺れで浮遊感を演出します"
  },
  targets: ["text", "button", "path"],
  params: {
    amplitude: {
      type: "number",
      label: { "zh-CN": "浮动幅度（%）", en: "Float amplitude (%)", ja: "浮動幅（%）" },
      default: 1.5,
      min: 0,
      max: 20,
      step: 0.1
    },
    angle: {
      type: "number",
      label: { "zh-CN": "摇摆角度", en: "Swing angle", ja: "揺れ角度" },
      default: 3,
      min: 0,
      max: 45,
      step: 0.5
    },
    cycles: {
      type: "number",
      label: { "zh-CN": "循环次数", en: "Cycles", ja: "サイクル数" },
      default: 2,
      min: 1,
      max: 8,
      step: 1
    },
    phase: {
      type: "select",
      label: { "zh-CN": "相位", en: "Phase", ja: "位相" },
      default: "up",
      options: [
        { value: "up", label: { "zh-CN": "向上开始", en: "Start up", ja: "上から開始" } },
        { value: "down", label: { "zh-CN": "向下开始", en: "Start down", ja: "下から開始" } }
      ]
    }
  },
  preview: { sampleAt: 0.35 },
  build({ targetType, params }) {
    const steps = 16;
    const dy: EffectPoint[] = [];
    const rotateZ: EffectPoint[] = [];
    const phase = params.phase === "down" ? Math.PI : 0;
    for (let index = 0; index <= steps; index += 1) {
      const at = index / steps;
      const angle = phase + at * Math.PI * 2 * params.cycles;
      dy.push({ at: roundValue(at), value: roundValue(Math.sin(angle) * params.amplitude) });
      rotateZ.push({ at: roundValue(at), value: roundValue(Math.sin(angle + Math.PI / 2) * params.angle) });
    }
    return targetType === "text" ? { transformDelta: { dy, rotateZ } } : { transformDelta: { dy } };
  }
});
