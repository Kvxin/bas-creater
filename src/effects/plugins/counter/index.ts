import { defineEffect, type EffectTextFrame } from "@/core/effects";

const roundValue = (value: number) => Number(value.toFixed(6));

const formatNumber = (value: number, format: string, decimals: number) => {
  if (format === "percent") {
    return `${(value * 100).toFixed(decimals)}%`;
  }
  const fixed = value.toFixed(format === "mmss" ? 0 : decimals);
  if (format === "mmss") {
    const seconds = Math.max(0, Math.round(value));
    return `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
  }
  if (format === "grouped") {
    const [integer, fraction] = fixed.split(".");
    return `${Number(integer).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
  }
  return fixed;
};

export default defineEffect({
  id: "core.counter",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "数字滚动", en: "Counter", ja: "カウンター" },
  description: {
    "zh-CN": "在片段区间内滚动数字或倒计时",
    en: "Scrolls a number or countdown through the clip.",
    ja: "区間内で数値やカウントダウンを表示します"
  },
  targets: ["text", "button"],
  params: {
    from: {
      type: "number",
      label: { "zh-CN": "起始值", en: "From", ja: "開始値" },
      default: 0,
      min: -1000000000,
      max: 1000000000,
      step: 1
    },
    to: {
      type: "number",
      label: { "zh-CN": "目标值", en: "To", ja: "終了値" },
      default: 100,
      min: -1000000000,
      max: 1000000000,
      step: 1
    },
    format: {
      type: "select",
      label: { "zh-CN": "格式", en: "Format", ja: "形式" },
      default: "plain",
      options: [
        { value: "plain", label: { "zh-CN": "数字", en: "Number", ja: "数字" } },
        { value: "grouped", label: { "zh-CN": "千分位", en: "Grouped", ja: "桁区切り" } },
        { value: "percent", label: { "zh-CN": "百分比", en: "Percent", ja: "パーセント" } },
        { value: "mmss", label: { "zh-CN": "分秒", en: "MM:SS", ja: "分:秒" } }
      ]
    },
    decimals: {
      type: "number",
      label: { "zh-CN": "小数位", en: "Decimals", ja: "小数桁" },
      default: 0,
      min: 0,
      max: 3,
      step: 1
    },
    prefix: {
      type: "string",
      label: { "zh-CN": "前缀", en: "Prefix", ja: "接頭辞" },
      default: ""
    },
    suffix: {
      type: "string",
      label: { "zh-CN": "后缀", en: "Suffix", ja: "接尾辞" },
      default: ""
    },
    steps: {
      type: "number",
      label: { "zh-CN": "采样步数", en: "Steps", ja: "ステップ数" },
      default: 24,
      min: 2,
      max: 60,
      step: 1
    },
    easing: {
      type: "select",
      label: { "zh-CN": "缓动", en: "Easing", ja: "イージング" },
      default: "ease-out",
      options: [
        { value: "linear", label: { "zh-CN": "线性", en: "Linear", ja: "リニア" } },
        { value: "ease-in", label: { "zh-CN": "加速", en: "Ease in", ja: "イーズイン" } },
        { value: "ease-out", label: { "zh-CN": "减速", en: "Ease out", ja: "イーズアウト" } },
        { value: "ease-in-out", label: { "zh-CN": "先加速后减速", en: "Ease in-out", ja: "イーズインアウト" } }
      ]
    }
  },
  preview: {
    sampleAt: 0.55,
    sampleText: { "zh-CN": "HP 0", en: "HP 0", ja: "HP 0" }
  },
  build({ params }) {
    const steps = Math.max(2, Math.min(60, Math.round(params.steps)));
    const frames: EffectTextFrame[] = [];
    let previous = "";
    const ease = (value: number) =>
      params.easing === "ease-in"
        ? value * value
        : params.easing === "ease-out"
          ? 1 - (1 - value) * (1 - value)
          : params.easing === "ease-in-out"
            ? value < 0.5
              ? 2 * value * value
              : 1 - Math.pow(-2 * value + 2, 2) / 2
            : value;
    for (let index = 0; index <= steps; index += 1) {
      const progress = index / steps;
      const value = params.from + (params.to - params.from) * ease(progress);
      const number = formatNumber(value, params.format, Math.round(params.decimals));
      const text = `${params.prefix}${number}${params.suffix}`;
      if (text !== previous || index === steps) {
        frames.push({ at: roundValue(progress), text: text || "0" });
        previous = text;
      }
    }
    if (frames[0]!.at !== 0) frames.unshift({ at: 0, text: frames[0]!.text });
    if (frames[frames.length - 1]!.at !== 1) frames.push({ at: 1, text: frames[frames.length - 1]!.text });
    return { textFrames: frames };
  }
});
