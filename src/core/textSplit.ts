import { splitGraphemes } from "@/core/effects";
import type { CoordinateReferenceSize } from "@/core/coordinates";

export type TextSplitMode = "character" | "line";

export interface TextSplitLayoutOptions {
  text: string;
  mode: TextSplitMode;
  originXPercent: number;
  originYPercent: number;
  anchorX: number;
  anchorY: number;
  rotateZ?: number;
  canvas: CoordinateReferenceSize;
  fontSizePx: number;
  lineHeightPx?: number;
  measureText?: (text: string) => number;
}

export interface TextSplitLayoutUnit {
  text: string;
  xPercent: number;
  yPercent: number;
  widthPx: number;
  heightPx: number;
}

const roundPercent = (value: number) => Number(value.toFixed(4));

const defaultMeasure = (text: string, fontSizePx: number) => Math.max(fontSizePx * 0.5, text.length * fontSizePx * 0.5);

/**
 * 计算文本拆分后的锚点坐标。测量函数由浏览器边界注入，核心保持纯函数并可在 Node 中用确定性宽度测试。
 */
export const planTextSplitLayout = (options: TextSplitLayoutOptions): TextSplitLayoutUnit[] => {
  const text = options.text;
  const lines = text.split(/\r\n|\r|\n/);
  const rows = options.mode === "line"
    ? lines.map((line) => [line || " "])
    : lines.map((line) => {
        const graphemes = splitGraphemes(line);
        return graphemes.length > 0 ? graphemes : [" "];
      });
  if (text.length === 0 && options.mode === "character") return [];

  const lineHeightPx = Math.max(1, options.lineHeightPx ?? options.fontSizePx);
  const measure = options.measureText ?? ((value: string) => defaultMeasure(value, options.fontSizePx));
  const rowWidths = rows.map((row) => row.reduce((sum, unit) => sum + measure(unit), 0));
  const totalHeight = rows.length * lineHeightPx;
  const angle = ((options.rotateZ ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const result: TextSplitLayoutUnit[] = [];

  rows.forEach((row, rowIndex) => {
    const rowWidth = rowWidths[rowIndex] ?? 0;
    let cursor = -rowWidth * options.anchorX;
    const rowCenterY = (rowIndex + 0.5) * lineHeightPx - totalHeight * options.anchorY;
    for (const unit of row) {
      const widthPx = Math.max(0.1, measure(unit));
      const localX = cursor + widthPx * 0.5;
      const localY = rowCenterY;
      const rotatedX = localX * cos - localY * sin;
      const rotatedY = localX * sin + localY * cos;
      result.push({
        text: unit,
        xPercent: roundPercent(options.originXPercent + (rotatedX / options.canvas.width) * 100),
        yPercent: roundPercent(options.originYPercent + (rotatedY / options.canvas.height) * 100),
        widthPx,
        heightPx: lineHeightPx
      });
      cursor += widthPx;
    }
  });
  return result;
};
