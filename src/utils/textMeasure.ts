import type { TextDanmu } from "@/types/danmu";
import { normalizeBasFontFamily } from "@/core/fontFamily";

export interface TextMeasureOptions {
  canvas?: HTMLCanvasElement;
  referenceWidth: number;
}

const toPixels = (value: number | string | undefined, reference: number, fallback: number): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return fallback;
  const raw = value.trim();
  if (raw.endsWith("%")) {
    const percent = Number(raw.slice(0, -1));
    return Number.isFinite(percent) ? (percent / 100) * reference : fallback;
  }
  const pixels = Number(raw.replace(/px$/i, ""));
  return Number.isFinite(pixels) ? pixels : fallback;
};

/** 在 DOM 边界测量 BAS 文本，Node/无 Canvas 环境返回稳定的近似宽度。 */
export const createTextMeasure = (resource: TextDanmu, options: TextMeasureOptions) => {
  const fontSizePx = toPixels(resource.fontSize, options.referenceWidth, 36);
  const fontFamily = resource.fontFamily || "sans-serif";
  const fontWeight = resource.bold ? "bold " : "";
  const canvas = options.canvas ?? (typeof document !== "undefined" ? document.createElement("canvas") : undefined);
  const context = canvas?.getContext("2d");
  if (context) context.font = `${fontWeight}${fontSizePx}px ${fontFamily}`;
  const measureText = (value: string) => {
    const measured = context?.measureText(value).width;
    return Number.isFinite(measured) && measured! > 0 ? measured! : Math.max(fontSizePx * 0.5, value.length * fontSizePx * 0.5);
  };
  return { fontSizePx, lineHeightPx: fontSizePx, measureText };
};

/** 无活动 DOM 的字幕按 BAS 字体栈、最长行及行数估算内层布局盒。 */
export function estimateTextAnchorSize(text: TextDanmu, referenceWidth: number) {
  const families = normalizeBasFontFamily(text.fontFamily) ?? "SimHei";
  const fontFamily = `${families.split(",").map(name => `"${name}"`).join(", ")}, sans-serif`;
  const { measureText, lineHeightPx } = createTextMeasure({ ...text, fontFamily }, { referenceWidth });
  const lines = (text.content ?? "").split(/\r\n?|\n/);
  return {
    width: lines.reduce((max, line) => Math.max(max, measureText(line)), 0),
    height: lineHeightPx * lines.length
  };
}
