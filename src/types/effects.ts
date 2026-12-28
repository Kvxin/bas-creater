import type { DanmuType } from "@/types/danmu";

export type EffectText = string | { "zh-CN": string; en?: string; ja?: string };
export type EffectCategory = "animation" | "style";
export interface EffectSelectOption {
  value: string;
  label: EffectText;
}
export type EffectParam =
  | { type: "string"; label: EffectText; default: string; placeholder?: EffectText }
  | { type: "color"; label: EffectText; default: string }
  | { type: "number"; label: EffectText; default: number; min: number; max: number; step: number }
  | { type: "select"; label: EffectText; default: string; options: readonly EffectSelectOption[] };
export type EffectSchema = Record<string, EffectParam>;
export type EffectParams = Record<string, string | number>;

export interface EffectPoint {
  at: number;
  value: number;
}

export interface EffectColorStop {
  at: number;
  color: number;
}

export type TypewriterMode = "reveal" | "erase";

/**
 * 逐字打字机特效中间表示：
 * - `mode`: `"reveal"`（逐字显现）或 `"erase"`（逐字擦除）；
 * - `start` / `end`: 归一化生效区间（`0 <= start < end <= 1`）；
 * - `cursor`: 可选跟随光标字符（仅在中间步骤拼接，避免输出 BAS `transience` 会静默跳过的空串 `""`）。
 */
export interface EffectTypewriterPatch {
  mode: TypewriterMode;
  start: number;
  end: number;
  cursor?: string;
}

export interface EffectTextFrame {
  at: number;
  text: string;
}

export type EffectTextScrambleMode = "reveal" | "erase" | "glitch";
export type EffectTextScrambleCharset = "ascii" | "digits" | "binary" | "katakana" | "blocks";

export interface EffectTextScramblePatch {
  mode: EffectTextScrambleMode;
  charset: EffectTextScrambleCharset;
  steps: number;
  seed: number;
  start: number;
  end: number;
}

export interface EffectTransformDelta {
  /** 画布宽度百分比增量（叠加到目标基准 `x` 上）。 */
  dx?: EffectPoint[];
  /** 画布高度百分比增量（叠加到目标基准 `y` 上）。 */
  dy?: EffectPoint[];
  /** 乘法缩放系数（基准为 `1`，仅 `text` 支持）。 */
  scaleFactor?: EffectPoint[];
  /** Z 轴旋转角度增量（单位 `deg`，基准为 `0`，仅 `text` 支持）。 */
  rotateZ?: EffectPoint[];
  /** X 轴旋转角度增量（单位 `deg`，基准为 `0`，仅 `text` 支持）。 */
  rotateX?: EffectPoint[];
  /** Y 轴旋转角度增量（单位 `deg`，基准为 `0`，仅 `text` 支持）。 */
  rotateY?: EffectPoint[];
}

export type EffectTransformDeltaKey = keyof EffectTransformDelta;

/**
 * 特效产出的中间表示（与 BAS 引擎能力严格对齐）：
 * - `defStyle`: BAS 仅在 `def` 初始化 DOM 时读取一次、不支持 `set` 动态变化的静态样式属性（全片段生效）；
 * - `color`: BAS 支持在 `set` 中通过 CSS `@keyframes` 动态切换的常量文字颜色；
 * - `colorStops`: 归一化 `[0, 1]` 多色标渐变序列，编译为带时长的 `set { color = ... }` 过渡链；
 * - `opacityLimit`: 时间与透明度均归一化的上限曲线，分割后两个片段可以各自采样原曲线的一段；
 * - `typewriter`: 仅 `text` / `button` 支持的逐字显现/擦除文本切换，编译为按时间递增的 `0s` `content` / `text` `set` 序列；
 * - `transformDelta`: 相对变换曲线（`dx`/`dy` 支持全类型，`scaleFactor`/`rotateZ` 仅 `text` 支持）。
 */
export interface EffectPatch {
  defStyle?: Partial<Record<"strokeWidth" | "strokeColor" | "fillColor" | "textColor" | "borderColor", number>>;
  color?: number;
  colorStops?: EffectColorStop[];
  opacityLimit?: EffectPoint[];
  typewriter?: EffectTypewriterPatch;
  textFrames?: EffectTextFrame[];
  textScramble?: EffectTextScramblePatch;
  transformDelta?: EffectTransformDelta;
}

export interface EffectPreviewConfig<S extends EffectSchema = EffectSchema> {
  /** 预览卡片覆盖的参数；缺省字段沿用插件默认值。 */
  params?: Partial<{ [K in keyof S]: S[K]["default"] }>;
  /** 静态缩略图的归一化采样时刻（0..1），用于动态特效的静帧展示。 */
  sampleAt?: number;
  /** 预览展示的示例文本。 */
  sampleText?: EffectText;
}

export interface EffectPreviewSample {
  opacity: number;
  color?: string;
  text?: string;
  dx?: number;
  dy?: number;
  scaleFactor?: number;
  rotateZ?: number;
  rotateX?: number;
  rotateY?: number;
  strokeWidth?: number;
  strokeColor?: string;
  fillColor?: string;
  textColor?: string;
  borderColor?: string;
}

export interface EffectPlugin<S extends EffectSchema = EffectSchema> {
  id: string;
  apiVersion: 2;
  version: string;
  category?: EffectCategory;
  title: EffectText;
  description?: EffectText;
  targets: DanmuType[];
  params: S;
  preview?: EffectPreviewConfig<S>;
  build(context: { targetType: DanmuType; params: { readonly [K in keyof S]: S[K]["default"] } }): EffectPatch;
}

export interface EffectInstance {
  id: string;
  pluginId: string;
  pluginVersion: string;
  apiVersion: number;
  params: EffectParams;
  patch: EffectPatch;
  /** Whether this effect participates in preview, compilation, and evaluation. Omitted means enabled. */
  enabled?: boolean;
  range: [number, number];
  // 相对片段起点的毫秒区间，始终位于 [0, 片段时长] 内；range 描述该区间采样插件曲线的哪一段。
  span: [number, number];
}
