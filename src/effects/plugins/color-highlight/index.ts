import { defineEffect } from "@/core/effects";

export default defineEffect({
  id: "core.color-highlight",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "区间高亮变色", en: "Color highlight", ja: "カラーハイライト" },
  description: {
    "zh-CN": "在特效时间区间内切换文字高亮颜色，结束后恢复底色",
    en: "Highlights text with a custom color within the effect span.",
    ja: "エフェクト区間内の文字色を強調し、終了後に元の色へ戻します"
  },
  targets: ["text"],
  params: {
    color: {
      type: "color",
      label: { "zh-CN": "高亮颜色", en: "Highlight color", ja: "ハイライト色" },
      default: "#ff4d6d"
    }
  },
  preview: {
    sampleAt: 0.5
  },
  build({ params }) {
    return {
      color: Number.parseInt(params.color.slice(1), 16)
    };
  }
});
