import { defineEffect, type EffectTextScrambleCharset, type EffectTextScrambleMode } from "@/core/effects";

export default defineEffect({
  id: "core.text-scramble",
  apiVersion: 2,
  version: "1.0.0",
  category: "animation",
  title: { "zh-CN": "乱码解密", en: "Text scramble", ja: "スクランブル" },
  description: {
    "zh-CN": "用确定性乱码逐字解码、擦除或持续故障跳变",
    en: "Reveals, erases, or glitches text with deterministic characters.",
    ja: "決定的な文字列で解読・消去・グリッチを演出します"
  },
  targets: ["text", "button"],
  params: {
    mode: {
      type: "select",
      label: { "zh-CN": "模式", en: "Mode", ja: "モード" },
      default: "reveal",
      options: [
        { value: "reveal", label: { "zh-CN": "逐字解密", en: "Reveal", ja: "解読" } },
        { value: "erase", label: { "zh-CN": "乱码擦除", en: "Erase", ja: "消去" } },
        { value: "glitch", label: { "zh-CN": "持续故障", en: "Glitch", ja: "グリッチ" } }
      ]
    },
    charset: {
      type: "select",
      label: { "zh-CN": "字符集", en: "Character set", ja: "文字セット" },
      default: "ascii",
      options: [
        { value: "ascii", label: { "zh-CN": "字母数字", en: "Letters and digits", ja: "英数字" } },
        { value: "digits", label: { "zh-CN": "数字", en: "Digits", ja: "数字" } },
        { value: "binary", label: { "zh-CN": "二进制", en: "Binary", ja: "バイナリ" } },
        { value: "katakana", label: { "zh-CN": "片假名", en: "Katakana", ja: "片仮名" } },
        { value: "blocks", label: { "zh-CN": "方块", en: "Blocks", ja: "ブロック" } }
      ]
    },
    percent: {
      type: "number",
      label: { "zh-CN": "动画占片段（%）", en: "Animation length (%)", ja: "アニメーションの割合（%）" },
      default: 75,
      min: 1,
      max: 100,
      step: 1
    },
    steps: {
      type: "number",
      label: { "zh-CN": "乱码步数", en: "Scramble steps", ja: "スクランブル手数" },
      default: 20,
      min: 4,
      max: 48,
      step: 1
    },
    seed: {
      type: "number",
      label: { "zh-CN": "随机种子", en: "Seed", ja: "シード" },
      default: 42,
      min: 1,
      max: 9999,
      step: 1
    }
  },
  preview: {
    sampleAt: 0.55,
    sampleText: { "zh-CN": "DANMAKUCUT", en: "DANMAKUCUT", ja: "DANMAKUCUT" }
  },
  build({ params }) {
    return {
      textScramble: {
        mode: params.mode as EffectTextScrambleMode,
        charset: params.charset as EffectTextScrambleCharset,
        steps: Math.round(params.steps),
        seed: Math.round(params.seed),
        start: 0,
        end: params.percent / 100
      }
    };
  }
});
