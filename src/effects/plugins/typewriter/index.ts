import { defineEffect, type TypewriterMode } from "@/core/effects";

export default defineEffect({
  id: "core.typewriter",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "打字机", en: "Typewriter", ja: "タイプライター" },
  description: {
    "zh-CN": "在特效时间区间内按字符逐字显现或擦除文案（支持可选光标）",
    en: "Reveals or erases text character by character within the effect span.",
    ja: "エフェクト区間内で文字を一文字ずつ表示または消去します"
  },
  targets: ["text", "button"],
  params: {
    mode: {
      type: "select",
      label: { "zh-CN": "模式", en: "Mode", ja: "モード" },
      default: "reveal",
      options: [
        { value: "reveal", label: { "zh-CN": "逐字显现", en: "Reveal", ja: "順に表示" } },
        { value: "erase", label: { "zh-CN": "逐字擦除", en: "Erase", ja: "順に消去" } }
      ]
    },
    percent: {
      type: "number",
      label: { "zh-CN": "打字占区间（%）", en: "Typing length (%)", ja: "入力の割合（%）" },
      default: 60,
      min: 1,
      max: 100,
      step: 1
    },
    cursor: {
      type: "string",
      label: { "zh-CN": "光标字符", en: "Cursor", ja: "カーソル文字" },
      default: "",
      placeholder: { "zh-CN": "可选，如 _ / ▌", en: "Optional, e.g. _ / ▌", ja: "任意（例: _ / ▌）" }
    }
  },
  preview: {
    params: { mode: "reveal", percent: 100, cursor: "_" },
    sampleAt: 0.45,
    sampleText: { "zh-CN": "逐字打字机", en: "Typewriter", ja: "タイプライター" }
  },
  build({ params }) {
    const mode: TypewriterMode = params.mode === "erase" ? "erase" : "reveal";
    const ratio = Math.max(0.01, Math.min(1, params.percent / 100));
    const start = mode === "erase" ? Number((1 - ratio).toFixed(6)) : 0;
    const end = mode === "erase" ? 1 : Number(ratio.toFixed(6));
    const cursor = params.cursor;
    return {
      typewriter: {
        mode,
        start,
        end,
        ...(cursor ? { cursor } : {})
      }
    };
  }
});
