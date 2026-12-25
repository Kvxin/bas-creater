import { defineEffect } from "@/core/effects";

export default defineEffect({
  id: "core.color-gradient",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "色彩渐变", en: "Color gradient", ja: "カラーグラデーション" },
  description: {
    "zh-CN": "在特效时间区间内平滑过渡文字颜色",
    en: "Smoothly transitions text color across the effect span.",
    ja: "エフェクト区間内で文字色を滑らかに変化させます"
  },
  targets: ["text", "button"],
  params: {
    startColor: {
      type: "color",
      label: { "zh-CN": "起始颜色", en: "Start color", ja: "開始色" },
      default: "#ff4d6d"
    },
    endColor: {
      type: "color",
      label: { "zh-CN": "结束颜色", en: "End color", ja: "終了色" },
      default: "#38bdf8"
    },
    mode: {
      type: "select",
      label: { "zh-CN": "渐变模式", en: "Transition mode", ja: "変化モード" },
      default: "once",
      options: [
        { value: "once", label: { "zh-CN": "单向渐变", en: "One-way", ja: "片道" } },
        { value: "pingpong", label: { "zh-CN": "往返呼吸", en: "Ping-pong", ja: "往復" } }
      ]
    }
  },
  preview: {
    sampleAt: 0.5
  },
  build({ params }) {
    const startColor = Number.parseInt(params.startColor.slice(1), 16);
    const endColor = Number.parseInt(params.endColor.slice(1), 16);
    return {
      colorStops:
        params.mode === "pingpong"
          ? [
              { at: 0, color: startColor },
              { at: 0.5, color: endColor },
              { at: 1, color: startColor }
            ]
          : [
              { at: 0, color: startColor },
              { at: 1, color: endColor }
            ]
    };
  }
});
