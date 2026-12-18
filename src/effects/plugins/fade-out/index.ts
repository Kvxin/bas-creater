import { defineEffect } from "@/core/effects";

export default defineEffect({
  id: "core.fade-out",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "淡出", en: "Fade out", ja: "フェードアウト" },
  description: {
    "zh-CN": "让弹幕在末尾逐渐隐去",
    en: "Gradually hide the clip at the end.",
    ja: "弾幕を末尾にかけて徐々に非表示にします"
  },
  targets: ["text", "button", "path"],
  params: {
    percent: {
      type: "number",
      label: { "zh-CN": "淡出占片段（%）", en: "Fade length (%)", ja: "フェードの割合（%）" },
      default: 25,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: {
    sampleAt: 0.86
  },
  build({ params }) {
    const start = (100 - params.percent) / 100;
    const opacityLimit = [{ at: 0, value: 1 }];
    if (start > 0) opacityLimit.push({ at: start, value: 1 });
    opacityLimit.push({ at: 1, value: 0 });
    return { opacityLimit };
  }
});
