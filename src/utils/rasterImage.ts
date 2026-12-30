import { rasterGrid, type RasterOptions, type RasterPixels } from "@/core/rasterToPath";

export const isRasterImage = (file: File) =>
  /\.(png|webp|jpe?g|gif)$/i.test(file.name) || /^image\/(png|webp|jpeg|gif)$/i.test(file.type);

// 文件扩展名和剪贴板 MIME 只是提示。拒绝伪装为位图的 SVG 等非预期格式。
const hasRasterHeader = async (file: File) => {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  return header.startsWith("\x89PNG\r\n\x1a\n") || header.startsWith("\xff\xd8\xff") ||
    header.startsWith("GIF87a") || header.startsWith("GIF89a") ||
    (header.startsWith("RIFF") && header.slice(8) === "WEBP");
};

export const decodeRaster = async (file: File) => {
  if (!isRasterImage(file) || !await hasRasterHeader(file)) throw new Error("Invalid raster");
  if (typeof createImageBitmap === "function") return createImageBitmap(file);

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
};

export type RasterSource = Awaited<ReturnType<typeof decodeRaster>>;

export const drawRaster = (
  source: RasterSource, canvas: HTMLCanvasElement, width: number, height: number, smooth: boolean
) => {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.imageSmoothingEnabled = smooth;
  ctx.drawImage(source, 0, 0, width, height);
  return ctx;
};

/** 只向 Worker 传递工作网格，避免每次调参分配全尺寸 RGBA 数组。 */
export const sampleRaster = (source: RasterSource, options: RasterOptions): RasterPixels => {
  const { width, height } = rasterGrid(source.width, source.height, options);
  const ctx = drawRaster(source, document.createElement("canvas"), width, height, options.mode !== "pixel");
  const { data } = ctx.getImageData(0, 0, width, height);
  return { width, height, data };
};
