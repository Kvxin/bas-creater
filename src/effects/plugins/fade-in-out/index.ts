import { defineEffect } from "@/core/effects";

export default defineEffect({
  id: "core.fade-in-out",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "淡入淡出", en: "Fade in & out", ja: "フェードイン・アウト" },
  description: {
    "zh-CN": "在弹幕首尾分别平滑显现与隐去",
    en: "Gradually reveal and hide the clip.",
    ja: "弾幕の始まりと終わりを滑らかに表示・非表示にします"
  },
  targets: ["text", "button", "path"],
  params: {
    inPercent: {
      type: "number",
      label: { "zh-CN": "淡入占片段（%）", en: "Fade-in (%)", ja: "フェードイン（%）" },
      default: 20,
      min: 1,
      max: 100,
      step: 1
    },
    outPercent: {
      type: "number",
      label: { "zh-CN": "淡出占片段（%）", en: "Fade-out (%)", ja: "フェードアウト（%）" },
      default: 20,
      min: 1,
      max: 100,
      step: 1
    }
  },
  preview: {
    sampleAt: 0.12
  },
  build({ params }) {
    const total = params.inPercent + params.outPercent;
    // 当淡入与淡出占比之和达到或超过 100% 时按比例压缩至单峰值点，保证 `at` 严格递增。
    if (total >= 100) {
      return {
        opacityLimit: [
          { at: 0, value: 0 },
          { at: params.inPercent / total, value: 1 },
          { at: 1, value: 0 }
        ]
      };
    }
    return {
      opacityLimit: [
        { at: 0, value: 0 },
        { at: params.inPercent / 100, value: 1 },
        { at: (100 - params.outPercent) / 100, value: 1 },
        { at: 1, value: 0 }
      ]
    };
  }
});
