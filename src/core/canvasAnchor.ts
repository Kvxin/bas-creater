import type { TextDanmu } from "@/types/danmu";
import type { TimelineResourceClip } from "@/types/timeline";
import { toPercentCoordinate, type CoordinateField, type CoordinateReferenceSize } from "./coordinates";

export interface TextAnchor {
  anchorX: number;
  anchorY: number;
}

const gridAxes = [0, 0.5, 1] as const;
export const ANCHOR_GRID_PRESETS = gridAxes.flatMap(anchorY => gridAxes.map(anchorX => ({ anchorX, anchorY })));

export function snapAnchorToGrid(options: TextAnchor & {
  elementWidthPx: number;
  elementHeightPx: number;
  scale: number;
  viewportScale: number;
  disableSnap?: boolean;
  thresholdPx?: number;
}) {
  const { anchorX, anchorY, elementWidthPx, elementHeightPx, scale, viewportScale } = options;
  let distance = options.thresholdPx ?? 8;
  let snappedIndex = -1;
  if (!options.disableSnap && scale > 0 && viewportScale > 0) {
    for (const [index, preset] of ANCHOR_GRID_PRESETS.entries()) {
      const pixels = Math.hypot((preset.anchorX - anchorX) * elementWidthPx, (preset.anchorY - anchorY) * elementHeightPx)
        * scale * viewportScale;
      if (pixels <= distance && (snappedIndex < 0 || pixels < distance)) {
        distance = pixels;
        snappedIndex = index;
      }
    }
  }
  return { ...(ANCHOR_GRID_PRESETS[snappedIndex] ?? { anchorX, anchorY }), snappedIndex };
}

/** 在父级或画布坐标系内旋转局部位移。参照不可测时只改锚点，不猜测父级尺寸。 */
export function computeAnchorPositionDeltaPercent(options: {
  from: TextAnchor;
  to: TextAnchor;
  size: CoordinateReferenceSize;
  reference?: CoordinateReferenceSize;
  scale: number;
  rotateZ: number;
}) {
  const { from, to, size, reference, scale, rotateZ } = options;
  if (!reference || ![size.width, size.height, reference.width, reference.height].every(n => n > 0 && Number.isFinite(n))) {
    return null;
  }
  const x = (to.anchorX - from.anchorX) * size.width * scale;
  const y = (to.anchorY - from.anchorY) * size.height * scale;
  const angle = rotateZ * Math.PI / 180;
  const dx = x * Math.cos(angle) - y * Math.sin(angle);
  const dy = x * Math.sin(angle) + y * Math.cos(angle);
  if (!Number.isFinite(dx / reference.width * 100) || !Number.isFinite(dy / reference.height * 100)) return null;
  return {
    x: Number.parseFloat(toPercentCoordinate(dx, "x", reference)!),
    y: Number.parseFloat(toPercentCoordinate(dy, "y", reference)!)
  };
}

/** 锚点全片段生效。只平移已经显式存储的轴，保留基态时间、裁剪窗口外帧和稀疏继承。 */
export function buildAnchorCompensationPatch(
  clip: TimelineResourceClip,
  resource: TextDanmu,
  target: Partial<TextAnchor>,
  canvas: CoordinateReferenceSize,
  geometry?: { size: CoordinateReferenceSize; reference?: CoordinateReferenceSize; scale: number; rotateZ: number }
): Pick<TimelineResourceClip, "overrides" | "keyframes"> | null {
  const base = { ...resource, ...clip.overrides };
  const from = { anchorX: base.anchorX ?? 0, anchorY: base.anchorY ?? 0 };
  const to = { anchorX: target.anchorX ?? from.anchorX, anchorY: target.anchorY ?? from.anchorY };
  if (to.anchorX === from.anchorX && to.anchorY === from.anchorY) return null;
  if (![to.anchorX, to.anchorY].every(value => value >= 0 && value <= 1)) return null;
  const overrides: TimelineResourceClip["overrides"] = { ...clip.overrides, ...to };
  const delta = geometry && computeAnchorPositionDeltaPercent({ ...geometry, from, to });
  if (!delta) return { overrides };

  const offset = (value: string | number, axis: CoordinateField) => {
    const percent = Number.parseFloat(toPercentCoordinate(value, axis, canvas)!);
    return toPercentCoordinate(`${percent + delta[axis]}%`, axis, canvas)!;
  };
  overrides.x = offset(base.x ?? "0%", "x");
  overrides.y = offset(base.y ?? "0%", "y");
  if (!clip.keyframes?.some(({ properties: p }) => p.x !== undefined || p.y !== undefined)) return { overrides };
  const keyframes = clip.keyframes.map(frame => {
    const properties = { ...frame.properties };
    if (properties.x !== undefined) properties.x = offset(properties.x, "x");
    if (properties.y !== undefined) properties.y = offset(properties.y, "y");
    return { ...frame, properties };
  });
  return { overrides, keyframes };
}
