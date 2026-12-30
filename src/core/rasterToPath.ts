import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import { formatViewBox, MAX_SVG_IMPORT_PATHS, type SvgImportedPathItem } from "./svgPath";
import { pixelContours, removeSpeckles, serializeContours, traceContours } from "./rasterContours";

export interface RasterPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface RasterOptions {
  mode: "pixel" | "alpha" | "luma" | "poster";
  gridSize: number;
  resolution: number;
  maxColors: number;
  posterColors: number;
  alphaThreshold: number;
  lumaThreshold: number;
  invert: boolean;
  fillColor: string;
  speckleMinArea: number;
  simplifyTolerance: number;
  smooth: boolean;
  precision: 0 | 1;
}

export const DEFAULT_RASTER_OPTIONS: RasterOptions = {
  mode: "pixel", gridSize: 64, resolution: 128, maxColors: 8, posterColors: 4,
  alphaThreshold: 128, lumaThreshold: 128, invert: false, fillColor: "#ffffff",
  speckleMinArea: 1, simplifyTolerance: 0.25, smooth: false, precision: 1
};

const limit = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

export const rasterGrid = (width: number, height: number, options: RasterOptions) => {
  const max = options.mode === "pixel" ? limit(options.gridSize, 8, 64) : limit(options.resolution, 64, 256);
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

const channel = (color: number, shift: number) => (color >> shift) & 255;
const shifts = [16, 8, 0];

// 保留重复采样的权重；相同通道跨度按 RGB 顺序，次序相同时按色值排序。
const colorBox = (colors: number[]) => {
  let axis = 0, span = -1;
  for (const shift of shifts) {
    let min = 255, max = 0;
    for (const color of colors) {
      const value = channel(color, shift);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    if (max - min > span) {
      span = max - min;
      axis = shift;
    }
  }
  return { colors, axis, span };
};

const quantize = (pixels: Int32Array, max: number) => {
  const colors = [...pixels].filter(c => c >= 0);
  if (new Set(colors).size <= max) return;
  const boxes = [colorBox(colors)];
  while (boxes.length < max) {
    boxes.sort((a, b) => b.span - a.span || b.colors.length - a.colors.length);
    const { colors, axis, span } = boxes[0]!;
    if (!span) break;
    colors.sort((a, b) => channel(a, axis) - channel(b, axis) || a - b);
    // 选离中位数最近的不同色边界，避免同一种颜色被拆到两个箱中。
    let split = 0;
    for (let i = 1; i < colors.length; i++) {
      if (colors[i] !== colors[i - 1] && Math.abs(i * 2 - colors.length) < Math.abs(split * 2 - colors.length)) split = i;
    }
    boxes.splice(0, 1, colorBox(colors.slice(0, split)), colorBox(colors.slice(split)));
  }
  const replacements = new Map<number, number>();
  for (const { colors } of boxes) {
    let rgb = 0;
    for (const shift of shifts) {
      const sum = colors.reduce((n, color) => n + channel(color, shift), 0);
      rgb |= Math.round(sum / colors.length) << shift;
    }
    for (const color of colors) replacements.set(color, rgb);
  }
  pixels.forEach((c, i) => { if (c >= 0) pixels[i] = replacements.get(c)!; });
};

export const rasterToPath = (
  image: RasterPixels,
  options: Partial<RasterOptions> = {},
  reference: CoordinateReferenceSize = DEFAULT_COORDINATE_REFERENCE,
  baseName = "image"
) => {
  const settings = { ...DEFAULT_RASTER_OPTIONS, ...options };
  const { mode, invert, smooth, precision, simplifyTolerance, speckleMinArea } = settings;
  const { width, height } = rasterGrid(image.width, image.height, settings);
  const pixels = new Int32Array(width * height).fill(-1);
  const values = new Float32Array(width * height).fill(-255);
  const alpha = limit(settings.alphaThreshold, 1, 255);
  const threshold = limit(settings.lumaThreshold, 0, 255);
  const fill = Number.parseInt(settings.fillColor.slice(1), 16);
  const { data } = image;
  for (let y = 0; y < height; y++) {
    const sy = Math.floor((y + 0.5) * image.height / height);
    for (let x = 0; x < width; x++) {
      const pos = y * width + x;
      const sx = Math.floor((x + 0.5) * image.width / width);
      const i = (sy * image.width + sx) * 4;
      const a = data[i + 3] ?? 0;
      values[pos] = a - alpha + 0.5;
      if (a < alpha) continue;
      const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
      if (mode === "luma") {
        const luma = Math.round((299 * r + 587 * g + 114 * b) / 1000);
        values[pos] = (threshold - luma + 0.5) * (invert ? -1 : 1);
        if (values[pos]! <= 0) continue;
      }
      pixels[pos] = mode === "alpha" || mode === "luma" ? fill : (r << 16) | (g << 8) | b;
    }
  }
  if (mode === "pixel") quantize(pixels, limit(settings.maxColors, 1, 16));
  if (mode === "poster") quantize(pixels, limit(settings.posterColors, 2, 8));
  if (mode !== "pixel") removeSpeckles(pixels, width, speckleMinArea);
  const counts = new Map<number, number>();
  for (const color of pixels) {
    if (color >= 0) counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const palette = [...counts].sort(([a, n], [b, m]) => m - n || a - b).slice(0, MAX_SVG_IMPORT_PATHS);
  const fit = Math.min(0.4 * reference.width / width, 0.6 * reference.height / height);
  const x = toPercentCoordinate((reference.width - width * fit) / 2, "x", reference);
  const y = toPercentCoordinate((reference.height - height * fit) / 2, "y", reference);
  // 宽度用有效数字保留比例；极宽画布中的单列图片若按位置保留四位小数，会被舍入成 0%。
  const displayWidth = `${Number((width * fit / reference.width * 100).toPrecision(6))}%`;
  const paths: SvgImportedPathItem[] = [];
  let nodes = 0;
  for (const [color] of palette) {
    const name = `${baseName}_${paths.length + 1}`;
    let geometry;
    if (mode === "pixel") {
      const mask = Uint8Array.from(pixels, v => Number(v === color));
      geometry = { ...pixelContours(mask, width, height), scale: 1 };
    } else {
      // 色块从大到小叠印：底层覆盖所有尚未绘制的颜色，保留透明孔洞，避免相邻边缘露底。
      pixels.forEach((v, i) => {
        if (mode === "poster") values[i] = v >= 0 ? 1 : -1;
        else if (v < 0 && values[i]! > 0) values[i] = -255;
        if (v === color) pixels[i] = -1;
      });
      geometry = serializeContours(traceContours(values, width, height), simplifyTolerance, smooth, precision);
    }
    nodes += geometry.nodes;
    paths.push({ name, resource: {
      type: "path", name, d: geometry.d, viewBox: formatViewBox(0, 0, width * geometry.scale, height * geometry.scale),
      x, y, width: displayWidth, durationMs: 3000, fillColor: color, fillAlpha: 1, borderWidth: 0
    } });
  }
  return { paths, nodes, width, height, palette: palette.map(([color, area]) => ({ color, area })) };
};

export type RasterResult = ReturnType<typeof rasterToPath>;
