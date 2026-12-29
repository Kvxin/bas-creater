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

let translationProbe: { pixelRatio: number; roundsToPixel: boolean } | undefined;

/** WebKit 的 translate(%) 按设备像素对齐参照盒，计算样式里的宽高和矩阵仍保留小数。 */
function roundsTranslationBox(pixelRatio: number) {
  if (translationProbe?.pixelRatio === pixelRatio) return translationProbe.roundsToPixel;
  if (typeof document === "undefined" || !document.body) return false;

  // 仅在首次操作或换屏时测一次。让宽度落在两个设备像素之间，对照实际位移与布局宽度。
  const probe = document.createElement("div");
  probe.style.cssText = `position:fixed;left:0;top:0;visibility:hidden;
    width:${10.25 / pixelRatio}px;height:1px;transform:translateX(100%)`;
  document.body.append(probe);
  try {
    const { left, width } = probe.getBoundingClientRect();
    const roundsToPixel = Math.abs(left - width) * pixelRatio > 0.1;
    translationProbe = { pixelRatio, roundsToPixel };
    return roundsToPixel;
  } finally {
    probe.remove();
  }
}

/** BAS 先按内层盒执行百分比平移，再对小于 12px 的文本整体缩放。 */
export function resolveTextAnchorSize(width: number, height: number, scale: number) {
  const pixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  if (roundsTranslationBox(pixelRatio)) {
    width = Math.round(width * pixelRatio) / pixelRatio;
    height = Math.round(height * pixelRatio) / pixelRatio;
  }
  return { width: width * scale, height: height * scale };
}

/** 无活动 DOM 的字幕按 BAS 字体栈、最长行及行数估算内层布局盒。 */
export function estimateTextAnchorSize(text: TextDanmu, referenceWidth: number) {
  const families = normalizeBasFontFamily(text.fontFamily) ?? "SimHei";
  const fontFamily = `${families.split(",").map(name => `"${name}"`).join(", ")}, sans-serif`;
  const fontSize = toPixels(text.fontSize, referenceWidth, 36);
  const layoutSize = Math.max(12, fontSize);
  const { measureText } = createTextMeasure({ ...text, fontFamily, fontSize: layoutSize }, { referenceWidth });
  const lines = (text.content ?? "").split(/\r\n?|\n/);
  const width = lines.reduce((max, line) => Math.max(max, measureText(line)), 0);
  return resolveTextAnchorSize(width, layoutSize * lines.length, fontSize / layoutSize);
}
