import { toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { unprojectCanvasPointToPath, updateSvgPathPoint, type PathCanvasViewport, type SvgPathPoint } from "@/core/svgPath";

type Point = { x: number; y: number };
type ParentInverse = { a: number; b: number; c: number; d: number };

export interface CanvasNudgeTarget {
  clipId: string;
  parent?: { size: CoordinateReferenceSize; inverse: ParentInverse };
}

export function canvasNudgeDelta(code: string, shift: boolean): Point | null {
  const step = shift ? 10 : 1;
  switch (code) {
    case "ArrowLeft": return { x: -step, y: 0 };
    case "ArrowRight": return { x: step, y: 0 };
    case "ArrowUp": return { x: 0, y: -step };
    case "ArrowDown": return { x: 0, y: step };
    default: return null;
  }
}

/** 只对位移向量应用父级逆矩阵的线性部分。透视反投影则必须同时给出两个屏幕坐标。 */
export function nudgePosition(
  point: Point, delta: Point, reference: CoordinateReferenceSize,
  options: { inverse?: ParentInverse; bothAxes?: boolean } = {}
) {
  const m = options.inverse;
  const dx = m ? m.a * delta.x + m.c * delta.y : delta.x;
  const dy = m ? m.b * delta.x + m.d * delta.y : delta.y;
  return {
    ...(options.bothAxes || Math.abs(dx) > 1e-9 ? { x: toPercentCoordinate(point.x + dx, "x", reference) } : {}),
    ...(options.bothAxes || Math.abs(dy) > 1e-9 ? { y: toPercentCoordinate(point.y + dy, "y", reference) } : {})
  };
}

/** 同选祖先已带动子孙。锁定或不在当前播放头的祖先不在 movable 中。 */
export function filterNudgeRoots(movable: readonly string[], items: ReadonlyMap<string, { parentClipId?: string }>) {
  const selected = new Set(movable);
  return movable.filter(id => {
    let parent = items.get(id)?.parentClipId;
    const seen = new Set<string>();
    while (parent) {
      if (selected.has(parent) || seen.has(parent)) return false;
      seen.add(parent);
      parent = items.get(parent)?.parentClipId;
    }
    return true;
  });
}

export function nudgePathAnchor(
  d: string, node: { segmentIndex: number; canvas: SvgPathPoint }, delta: Point, viewport: PathCanvasViewport
) {
  const point = unprojectCanvasPointToPath({ x: node.canvas.x + delta.x, y: node.canvas.y + delta.y }, viewport);
  return updateSvgPathPoint(d, { segmentIndex: node.segmentIndex, role: "anchor" }, point);
}
