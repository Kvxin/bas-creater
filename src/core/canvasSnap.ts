export interface CanvasBoundsRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasSnapTargetRect extends CanvasBoundsRect {
  id: string;
}

export type CanvasSnapLineSource = "canvas" | "element";

export interface CanvasSnapLine {
  type: "vertical" | "horizontal";
  /** Snapped logical coordinate on the aligned axis (X for vertical, Y for horizontal). */
  position: number;
  /** Span start along the orthogonal axis in canvas coordinates. */
  start: number;
  /** Span end along the orthogonal axis in canvas coordinates. */
  end: number;
  source: CanvasSnapLineSource;
}

export interface CanvasSnapOptions {
  dragBounds: CanvasBoundsRect;
  targets: readonly CanvasSnapTargetRect[];
  containerWidth: number;
  containerHeight: number;
  threshold: number;
  enabled: boolean;
  excludeIds?: ReadonlySet<string>;
}

export interface CanvasSnapResult {
  deltaX: number;
  deltaY: number;
  lines: CanvasSnapLine[];
}

/**
 * B 站播放器参考安全区百分比（相对于画布宽高）：
 * - top: 顶部标题栏与状态栏遮挡区（8%）
 * - bottom: 底部控制条与弹幕输入栏遮挡区（14%）
 * - left / right: 左右动作安全留白（5%）
 */
export const PREVIEW_SAFE_AREA_INSETS = {
  topPercent: 8,
  bottomPercent: 14,
  leftPercent: 5,
  rightPercent: 5
} as const;

/** 九宫格三分线百分比位置（33.3333% / 66.6667%）。 */
export const PREVIEW_RULE_OF_THIRDS_PERCENTS = [100 / 3, 200 / 3] as const;

interface NormalizedCanvasRect extends CanvasBoundsRect {
  id?: string;
  centerX: number;
  centerY: number;
}

interface AxisSnapCandidate {
  delta: number;
  distance: number;
  position: number;
  sourcePriority: 0 | 1;
  dragAnchorOrder: 0 | 1 | 2;
  targetAnchorOrder: 0 | 1 | 2;
  order: number;
}

const SNAP_EPSILON = 1e-6;
const LINE_MATCH_EPSILON = 1e-4;

const normalizeCanvasRect = (rect: CanvasBoundsRect, id?: string): NormalizedCanvasRect | null => {
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.right) ||
    !Number.isFinite(rect.bottom)
  ) {
    return null;
  }
  const left = Math.min(rect.left, rect.right);
  const right = Math.max(rect.left, rect.right);
  const top = Math.min(rect.top, rect.bottom);
  const bottom = Math.max(rect.top, rect.bottom);
  return {
    id,
    left,
    top,
    right,
    bottom,
    centerX: (left + right) / 2,
    centerY: (top + bottom) / 2
  };
};

/**
 * 合并多个画布包围盒为联合外接框（用于多选拖拽整体吸附）。
 */
export const computeUnionCanvasBounds = (rects: readonly CanvasBoundsRect[]): CanvasBoundsRect | null => {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let count = 0;

  for (const rect of rects) {
    const normalized = normalizeCanvasRect(rect);
    if (!normalized) continue;
    left = Math.min(left, normalized.left);
    top = Math.min(top, normalized.top);
    right = Math.max(right, normalized.right);
    bottom = Math.max(bottom, normalized.bottom);
    count += 1;
  }

  return count > 0 ? { left, top, right, bottom } : null;
};

/**
 * 过滤可作为 Smart Guides 参照的同画面顶层活动元素：
 * 排除当前拖拽选区、`parentClipId` 子元素及 `activeAtPlayhead === false` 的片段；
 * 保留锁定轨道（`trackLocked`）的可见顶层元素作为静止对齐参照。
 */
export const filterCanvasSnapReferenceItems = <
  T extends { clipId: string; parentClipId?: string; activeAtPlayhead?: boolean; trackLocked?: boolean }
>(
  items: readonly T[],
  excludedIds: ReadonlySet<string>
): T[] =>
  items.filter(
    item => !excludedIds.has(item.clipId) && !item.parentClipId && item.activeAtPlayhead !== false
  );

const getAxisAnchors = (rect: NormalizedCanvasRect, axis: "x" | "y"): readonly [number, number, number] =>
  axis === "x"
    ? [rect.centerX, rect.left, rect.right] // order: center(0), start(1), end(2)
    : [rect.centerY, rect.top, rect.bottom];

const getCanvasAxisAnchors = (containerSize: number): readonly number[] =>
  Number.isFinite(containerSize) && containerSize > 0 ? [containerSize / 2, 0, containerSize] : [];

const compareCandidates = (a: AxisSnapCandidate, b: AxisSnapCandidate): number => {
  const distDiff = a.distance - b.distance;
  if (Math.abs(distDiff) > SNAP_EPSILON) return distDiff;
  if (a.sourcePriority !== b.sourcePriority) return a.sourcePriority - b.sourcePriority;
  if (a.dragAnchorOrder !== b.dragAnchorOrder) return a.dragAnchorOrder - b.dragAnchorOrder;
  if (a.targetAnchorOrder !== b.targetAnchorOrder) return a.targetAnchorOrder - b.targetAnchorOrder;
  const posDiff = a.position - b.position;
  if (Math.abs(posDiff) > SNAP_EPSILON) return posDiff;
  return a.order - b.order;
};

const findBestAxisSnap = (
  dragRect: NormalizedCanvasRect,
  targets: readonly NormalizedCanvasRect[],
  containerSize: number,
  threshold: number,
  axis: "x" | "y"
): AxisSnapCandidate | null => {
  const dragAnchors = getAxisAnchors(dragRect, axis);
  const canvasAnchors = getCanvasAxisAnchors(containerSize);
  let best: AxisSnapCandidate | null = null;

  const consider = (candidate: AxisSnapCandidate) => {
    if (candidate.distance > threshold + SNAP_EPSILON) return;
    if (!best || compareCandidates(candidate, best) < 0) {
      best = candidate;
    }
  };

  for (let cIndex = 0; cIndex < canvasAnchors.length; cIndex += 1) {
    const position = canvasAnchors[cIndex]!;
    const targetAnchorOrder: 0 | 1 | 2 = cIndex === 0 ? 0 : cIndex === 1 ? 1 : 2;
    for (let dIndex = 0; dIndex < dragAnchors.length; dIndex += 1) {
      const delta = position - dragAnchors[dIndex]!;
      consider({
        delta,
        distance: Math.abs(delta),
        position,
        sourcePriority: 0,
        dragAnchorOrder: dIndex as 0 | 1 | 2,
        targetAnchorOrder,
        order: cIndex
      });
    }
  }

  for (let tIndex = 0; tIndex < targets.length; tIndex += 1) {
    const targetAnchors = getAxisAnchors(targets[tIndex]!, axis);
    for (let aIndex = 0; aIndex < targetAnchors.length; aIndex += 1) {
      const position = targetAnchors[aIndex]!;
      for (let dIndex = 0; dIndex < dragAnchors.length; dIndex += 1) {
        const delta = position - dragAnchors[dIndex]!;
        consider({
          delta,
          distance: Math.abs(delta),
          position,
          sourcePriority: 1,
          dragAnchorOrder: dIndex as 0 | 1 | 2,
          targetAnchorOrder: aIndex as 0 | 1 | 2,
          order: tIndex
        });
      }
    }
  }

  return best;
};

const buildAxisSnapLine = (
  axis: "x" | "y",
  position: number,
  snappedDrag: NormalizedCanvasRect,
  targets: readonly NormalizedCanvasRect[],
  containerAxisSize: number,
  orthoContainerSize: number
): CanvasSnapLine => {
  const type = axis === "x" ? "vertical" : "horizontal";
  const canvasAnchors = getCanvasAxisAnchors(containerAxisSize);
  const hitsCanvas = canvasAnchors.some(anchor => Math.abs(anchor - position) <= LINE_MATCH_EPSILON);
  if (hitsCanvas) {
    return {
      type,
      position,
      start: 0,
      end: Number.isFinite(orthoContainerSize) && orthoContainerSize > 0 ? orthoContainerSize : 0,
      source: "canvas"
    };
  }

  let start = axis === "x" ? snappedDrag.top : snappedDrag.left;
  let end = axis === "x" ? snappedDrag.bottom : snappedDrag.right;

  for (const target of targets) {
    const anchors = getAxisAnchors(target, axis);
    if (anchors.some(anchor => Math.abs(anchor - position) <= LINE_MATCH_EPSILON)) {
      start = Math.min(start, axis === "x" ? target.top : target.left);
      end = Math.max(end, axis === "x" ? target.bottom : target.right);
    }
  }

  return { type, position, start, end, source: "element" };
};

/**
 * 计算预览画布拖拽时的 Smart Guides 吸附增量与参考线（按 X/Y 轴独立求最优且保证同距 tie-break 确定性）。
 */
export const computeCanvasSnap = (options: CanvasSnapOptions): CanvasSnapResult => {
  if (!options.enabled || !Number.isFinite(options.threshold) || options.threshold < 0) {
    return { deltaX: 0, deltaY: 0, lines: [] };
  }

  const dragRect = normalizeCanvasRect(options.dragBounds);
  if (!dragRect) {
    return { deltaX: 0, deltaY: 0, lines: [] };
  }

  const excludeIds = options.excludeIds;
  const targets: NormalizedCanvasRect[] = [];
  for (const target of options.targets) {
    if (excludeIds?.has(target.id)) continue;
    const normalized = normalizeCanvasRect(target, target.id);
    if (normalized) targets.push(normalized);
  }

  const xMatch = findBestAxisSnap(dragRect, targets, options.containerWidth, options.threshold, "x");
  const yMatch = findBestAxisSnap(dragRect, targets, options.containerHeight, options.threshold, "y");

  const deltaX = xMatch?.delta ?? 0;
  const deltaY = yMatch?.delta ?? 0;
  const snappedDrag: NormalizedCanvasRect = {
    left: dragRect.left + deltaX,
    top: dragRect.top + deltaY,
    right: dragRect.right + deltaX,
    bottom: dragRect.bottom + deltaY,
    centerX: dragRect.centerX + deltaX,
    centerY: dragRect.centerY + deltaY
  };

  const lines: CanvasSnapLine[] = [];
  if (xMatch) {
    lines.push(
      buildAxisSnapLine("x", xMatch.position, snappedDrag, targets, options.containerWidth, options.containerHeight)
    );
  }
  if (yMatch) {
    lines.push(
      buildAxisSnapLine("y", yMatch.position, snappedDrag, targets, options.containerHeight, options.containerWidth)
    );
  }

  return { deltaX, deltaY, lines };
};
