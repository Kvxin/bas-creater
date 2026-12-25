export type CanvasAlignAction =
  | "align-left"
  | "align-center-x"
  | "align-right"
  | "align-top"
  | "align-center-y"
  | "align-bottom"
  | "distribute-x"
  | "distribute-y";

export type CanvasAlignTarget = "selection" | "canvas";

export interface CanvasAlignBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ComputeCanvasAlignmentOptions {
  target?: CanvasAlignTarget;
  canvasBounds?: CanvasAlignBounds;
}

export interface CanvasBoundsItem {
  clipId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasPositionDelta {
  clipId: string;
  deltaX: number;
  deltaY: number;
}

const DELTA_EPSILON = 1e-6;

export const isCanvasDistributeAction = (action: CanvasAlignAction): boolean =>
  action === "distribute-x" || action === "distribute-y";

export const getMinCanvasAlignItems = (
  action: CanvasAlignAction,
  target: CanvasAlignTarget = "selection"
): number => {
  if (isCanvasDistributeAction(action)) return 3;
  return target === "canvas" ? 1 : 2;
};

interface NormalizedBounds {
  clipId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  order: number;
}

const normalizeBoundsItems = (items: readonly CanvasBoundsItem[]): NormalizedBounds[] => {
  const result: NormalizedBounds[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (
      !Number.isFinite(item.left) ||
      !Number.isFinite(item.top) ||
      !Number.isFinite(item.right) ||
      !Number.isFinite(item.bottom)
    ) {
      continue;
    }
    const left = Math.min(item.left, item.right);
    const right = Math.max(item.left, item.right);
    const top = Math.min(item.top, item.bottom);
    const bottom = Math.max(item.top, item.bottom);
    result.push({
      clipId: item.clipId,
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      centerX: (left + right) / 2,
      centerY: (top + bottom) / 2,
      order: index
    });
  }
  return result;
};

const resolveAlignReferenceBounds = (
  normalized: readonly NormalizedBounds[],
  target: CanvasAlignTarget,
  canvasBounds?: CanvasAlignBounds
): CanvasAlignBounds | null => {
  if (target === "canvas") {
    if (
      !canvasBounds ||
      !Number.isFinite(canvasBounds.left) ||
      !Number.isFinite(canvasBounds.top) ||
      !Number.isFinite(canvasBounds.right) ||
      !Number.isFinite(canvasBounds.bottom)
    ) {
      return null;
    }
    const left = Math.min(canvasBounds.left, canvasBounds.right);
    const right = Math.max(canvasBounds.left, canvasBounds.right);
    const top = Math.min(canvasBounds.top, canvasBounds.bottom);
    const bottom = Math.max(canvasBounds.top, canvasBounds.bottom);
    if (right - left <= DELTA_EPSILON || bottom - top <= DELTA_EPSILON) {
      return null;
    }
    return { left, top, right, bottom };
  }
  return {
    left: Math.min(...normalized.map(item => item.left)),
    right: Math.max(...normalized.map(item => item.right)),
    top: Math.min(...normalized.map(item => item.top)),
    bottom: Math.max(...normalized.map(item => item.bottom))
  };
};

/**
 * 计算画布元素的对齐与等距分布位移量（逻辑像素增量）。
 *
 * - 6 项对齐：选区模式下至少 2 个元素生效，对齐到多选整体外接框边缘/中心；
 *   画布模式下至少 1 个元素生效，对齐到 `canvasBounds` 边缘/中心；
 * - 2 项分布：始终至少 3 个元素生效且仅作用于选区首尾元素之间，首尾元素保持固定，中间元素按相邻等间隙均匀排列（支持重叠态稳定分布）；
 * - 位移量可直接叠加到草稿的 `x`/`y`（无论 `anchorX`/`anchorY`/`scale`/`rotateZ` 为何值，刚体平移等价）；
 * - 仅返回实际需要移动的条目，已对齐时不产生空修改或多余撤销记录。
 */
export const computeCanvasAlignment = (
  items: readonly CanvasBoundsItem[],
  action: CanvasAlignAction,
  options?: ComputeCanvasAlignmentOptions
): CanvasPositionDelta[] => {
  const target: CanvasAlignTarget = options?.target ?? "selection";
  const normalized = normalizeBoundsItems(items);
  if (normalized.length < getMinCanvasAlignItems(action, target)) return [];

  if (action === "distribute-x" || action === "distribute-y") {
    const horizontal = action === "distribute-x";
    const sorted = [...normalized].sort((a, b) => {
      const centerDiff = horizontal ? a.centerX - b.centerX : a.centerY - b.centerY;
      if (Math.abs(centerDiff) > DELTA_EPSILON) return centerDiff;
      const startDiff = horizontal ? a.left - b.left : a.top - b.top;
      if (Math.abs(startDiff) > DELTA_EPSILON) return startDiff;
      return a.order - b.order;
    });

    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const span = horizontal ? last.right - first.left : last.bottom - first.top;
    const totalSize = sorted.reduce((sum, item) => sum + (horizontal ? item.width : item.height), 0);
    const gap = (span - totalSize) / (sorted.length - 1);

    let cursor = horizontal ? first.left : first.top;
    const deltas: CanvasPositionDelta[] = [];
    for (const item of sorted) {
      const currentStart = horizontal ? item.left : item.top;
      const delta = cursor - currentStart;
      if (Math.abs(delta) > DELTA_EPSILON) {
        deltas.push({
          clipId: item.clipId,
          deltaX: horizontal ? delta : 0,
          deltaY: horizontal ? 0 : delta
        });
      }
      cursor += (horizontal ? item.width : item.height) + gap;
    }
    return deltas;
  }

  const refBounds = resolveAlignReferenceBounds(normalized, target, options?.canvasBounds);
  if (!refBounds) return [];
  const targetCenterX = (refBounds.left + refBounds.right) / 2;
  const targetCenterY = (refBounds.top + refBounds.bottom) / 2;

  const deltas: CanvasPositionDelta[] = [];
  for (const item of normalized) {
    let deltaX = 0;
    let deltaY = 0;
    switch (action) {
      case "align-left":
        deltaX = refBounds.left - item.left;
        break;
      case "align-center-x":
        deltaX = targetCenterX - item.centerX;
        break;
      case "align-right":
        deltaX = refBounds.right - item.right;
        break;
      case "align-top":
        deltaY = refBounds.top - item.top;
        break;
      case "align-center-y":
        deltaY = targetCenterY - item.centerY;
        break;
      case "align-bottom":
        deltaY = refBounds.bottom - item.bottom;
        break;
    }
    if (Math.abs(deltaX) > DELTA_EPSILON || Math.abs(deltaY) > DELTA_EPSILON) {
      deltas.push({ clipId: item.clipId, deltaX, deltaY });
    }
  }
  return deltas;
};

export interface CanvasAlignedPercentUpdate {
  clipId: string;
  nextX: number;
  nextY: number;
  changes: {
    x?: string;
    y?: string;
  };
}

const DRAFT_PIXEL_EPSILON = 0.0001;
const roundPercent = (value: number, digits = 4): number => Number(value.toFixed(digits));

export const resolveCanvasAlignmentPercentUpdates = (
  deltas: readonly CanvasPositionDelta[],
  initialPositions: ReadonlyMap<string, { x: number; y: number }>,
  canvasSize: { width: number; height: number },
  precision = 4
): CanvasAlignedPercentUpdate[] => {
  if (
    !Number.isFinite(canvasSize.width) ||
    !Number.isFinite(canvasSize.height) ||
    canvasSize.width <= 0 ||
    canvasSize.height <= 0
  ) {
    return [];
  }
  const updates: CanvasAlignedPercentUpdate[] = [];
  for (const delta of deltas) {
    const initial = initialPositions.get(delta.clipId);
    if (!initial) continue;
    const nextX = initial.x + delta.deltaX;
    const nextY = initial.y + delta.deltaY;
    const initialXPct = `${roundPercent((initial.x / canvasSize.width) * 100, precision)}%`;
    const initialYPct = `${roundPercent((initial.y / canvasSize.height) * 100, precision)}%`;
    const nextXPct = `${roundPercent((nextX / canvasSize.width) * 100, precision)}%`;
    const nextYPct = `${roundPercent((nextY / canvasSize.height) * 100, precision)}%`;
    const xChanged = Math.abs(delta.deltaX) > DRAFT_PIXEL_EPSILON && nextXPct !== initialXPct;
    const yChanged = Math.abs(delta.deltaY) > DRAFT_PIXEL_EPSILON && nextYPct !== initialYPct;
    if (!xChanged && !yChanged) continue;
    updates.push({
      clipId: delta.clipId,
      nextX: xChanged ? nextX : initial.x,
      nextY: yChanged ? nextY : initial.y,
      changes: {
        ...(xChanged ? { x: nextXPct } : {}),
        ...(yChanged ? { y: nextYPct } : {})
      }
    });
  }
  return updates;
};
