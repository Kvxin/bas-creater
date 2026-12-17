export type CanvasAlignAction =
  | "align-left"
  | "align-center-x"
  | "align-right"
  | "align-top"
  | "align-center-y"
  | "align-bottom"
  | "distribute-x"
  | "distribute-y";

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

export const getMinCanvasAlignItems = (action: CanvasAlignAction): number =>
  isCanvasDistributeAction(action) ? 3 : 2;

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

/**
 * 计算多选画布元素的对齐与等距分布位移量（逻辑像素增量）。
 *
 * - 6 项对齐：至少 2 个元素生效，对齐到多选整体外接框边缘/中心；
 * - 2 项分布：至少 3 个元素生效，首尾元素保持固定，中间元素按相邻等间隙均匀排列（支持重叠态稳定分布）；
 * - 位移量可直接叠加到草稿的 `x`/`y`（无论 `anchorX`/`anchorY`/`scale`/`rotateZ` 为何值，刚体平移等价）；
 * - 仅返回实际需要移动的条目，已对齐时不产生空修改或多余撤销记录。
 */
export const computeCanvasAlignment = (
  items: readonly CanvasBoundsItem[],
  action: CanvasAlignAction
): CanvasPositionDelta[] => {
  const normalized = normalizeBoundsItems(items);
  if (normalized.length < getMinCanvasAlignItems(action)) return [];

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

  const minLeft = Math.min(...normalized.map(item => item.left));
  const maxRight = Math.max(...normalized.map(item => item.right));
  const minTop = Math.min(...normalized.map(item => item.top));
  const maxBottom = Math.max(...normalized.map(item => item.bottom));
  const groupCenterX = (minLeft + maxRight) / 2;
  const groupCenterY = (minTop + maxBottom) / 2;

  const deltas: CanvasPositionDelta[] = [];
  for (const item of normalized) {
    let deltaX = 0;
    let deltaY = 0;
    switch (action) {
      case "align-left":
        deltaX = minLeft - item.left;
        break;
      case "align-center-x":
        deltaX = groupCenterX - item.centerX;
        break;
      case "align-right":
        deltaX = maxRight - item.right;
        break;
      case "align-top":
        deltaY = minTop - item.top;
        break;
      case "align-center-y":
        deltaY = groupCenterY - item.centerY;
        break;
      case "align-bottom":
        deltaY = maxBottom - item.bottom;
        break;
    }
    if (Math.abs(deltaX) > DELTA_EPSILON || Math.abs(deltaY) > DELTA_EPSILON) {
      deltas.push({ clipId: item.clipId, deltaX, deltaY });
    }
  }
  return deltas;
};
