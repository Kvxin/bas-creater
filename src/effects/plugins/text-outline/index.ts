import { defineEffect } from "@/core/effects";

/**
 * 2.0.0 使用 `strokeWidth` / `strokeColor` 参数名，刻意提升主版本以与早期已下线的 1.0.0
 *（`width` / `color`）隔离：旧工程 1.0.0 快照因 `matchesEffect` 为 false 而继续按持久化 `patch` 无损回放。
 */
export default defineEffect({
  id: "core.text-outline",
  apiVersion: 2,
  version: "2.0.0",
  category: "style",
  title: { "zh-CN": "粗描边样式", en: "Text outline", ja: "文字フチ取り" },
  description: {
    "zh-CN": "为文本弹幕应用高对比度描边宽度与描边颜色预设",
    en: "Applies a high-contrast stroke width and color preset to text.",
    ja: "テキスト弾幕に視認性の高い縁取りスタイルを適用します"
  },
  targets: ["text"],
  params: {
    strokeWidth: {
      type: "number",
      label: { "zh-CN": "描边宽度 (px)", en: "Stroke width (px)", ja: "縁取りの太さ (px)" },
      default: 2,
      min: 0.5,
      max: 12,
      step: 0.5
    },
    strokeColor: {
      type: "color",
      label: { "zh-CN": "描边颜色", en: "Stroke color", ja: "縁取りの色" },
      default: "#000000"
    }
  },
  build({ params }) {
    return {
      defStyle: {
        strokeWidth: params.strokeWidth,
        strokeColor: Number.parseInt(params.strokeColor.slice(1), 16)
      }
    };
  }
});
