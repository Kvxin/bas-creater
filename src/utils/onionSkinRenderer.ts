import type { CoordinateReferenceSize } from "@/core/coordinates";
import type { OnionSkinFrame } from "@/core/onionSkin";
import { drawDanmuItem } from "@/utils/danmuFilmstripRenderer";

export function renderOnionSkinCanvas(
  canvas: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  frames: readonly OnionSkinFrame[],
  { width, height }: CoordinateReferenceSize,
  pixelRatio: number
) {
  const w = Math.max(1, Math.round(width * pixelRatio));
  const h = Math.max(1, Math.round(height * pixelRatio));
  for (const surface of [canvas, scratch]) {
    if (surface.width !== w) surface.width = w;
    if (surface.height !== h) surface.height = h;
  }
  const output = canvas.getContext("2d");
  const ctx = scratch.getContext("2d");
  if (!output || !ctx) return;
  const style = getComputedStyle(canvas);
  const colors = {
    prev: style.getPropertyValue("--onion-skin-prev").trim(),
    next: style.getPropertyValue("--onion-skin-next").trim()
  };

  output.clearRect(0, 0, w, h);
  ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
  for (const frame of frames) {
    if (!frame.items.length) continue;
    ctx.clearRect(0, 0, width, height);
    for (const item of frame.items) drawDanmuItem(ctx, item, width, height);
    // 整帧统一着色和衰减，避免同一姿态内重叠的图层被重复增亮。
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = colors[frame.direction];
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
    output.globalAlpha = frame.alpha;
    output.drawImage(scratch, 0, 0);
  }
  output.globalAlpha = 1;
}
