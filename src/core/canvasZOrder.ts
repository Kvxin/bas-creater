import type { AnyDanmu } from "@/types/danmu";

export interface CanvasOverlayZItem {
  clipId: string;
  parentClipId?: string;
  danmu: Pick<AnyDanmu, "zIndex">;
  activeAtPlayhead?: boolean;
  trackLocked?: boolean;
}

export interface CanvasHitPoint {
  x: number;
  y: number;
}

export interface CanvasHitDraft {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  rotateZ: number;
  anchorX: number;
  anchorY: number;
}

export type CanvasLayerAction = "front" | "forward" | "backward" | "back";

export interface CanvasZIndexChange {
  clipId: string;
  zIndex: number;
}

const HIT_EPSILON = 1e-4;

/**
 * 与 `public/bas.js` 元素 DOM 存活周期保持一致的半开区间 `[startTime, startTime + duration)`。
 */
export const isClipActiveAtPlayhead = (
  clip: { startTime: number; duration: number },
  currentTimeMs: number
): boolean => {
  if (!Number.isFinite(clip.startTime) || !Number.isFinite(clip.duration) || !Number.isFinite(currentTimeMs)) {
    return false;
  }
  if (clip.duration <= 0) return false;
  // 先换算到工程的 0.1ms 单位再相加，避免 128.3 + 33.3 在 161.6ms 仍命中结束片段。
  return currentTimeMs >= clip.startTime && currentTimeMs * 10 < clip.startTime * 10 + clip.duration * 10;
};

/**
 * 返回弹幕当前生效的整数 `zIndex`（未设置或非有限数值按 `bas.js` 默认 `0` 处理）。
 */
export const getEffectiveZIndex = (danmu: Pick<AnyDanmu, "zIndex">): number =>
  typeof danmu.zIndex === "number" && Number.isFinite(danmu.zIndex) ? Math.trunc(danmu.zIndex) : 0;

/**
 * 过滤出当前播放头时刻处于活动态的画布候选元素。
 */
export const filterActiveCanvasItems = <T extends { activeAtPlayhead?: boolean }>(items: readonly T[]): T[] =>
  items.filter((item) => item.activeAtPlayhead !== false);

type StackPair = readonly [zIndex: number, order: number];

const buildStackKey = <T extends CanvasOverlayZItem>(
  item: T,
  byId: ReadonlyMap<string, { item: T; order: number }>
): StackPair[] => {
  const key: StackPair[] = [];
  const visited = new Set<string>();
  let current: T | undefined = item;
  while (current) {
    if (visited.has(current.clipId)) break;
    visited.add(current.clipId);
    const entry = byId.get(current.clipId);
    if (!entry) break;
    key.unshift([getEffectiveZIndex(current.danmu), entry.order]);
    current = current.parentClipId ? byId.get(current.parentClipId)?.item : undefined;
  }
  return key;
};

const compareStackKeys = (a: readonly StackPair[], b: readonly StackPair[]): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const [zA, orderA] = a[i]!;
    const [zB, orderB] = b[i]!;
    if (zA !== zB) return zA - zB;
    if (orderA !== orderB) return orderA - orderB;
  }
  return a.length - b.length;
};

/**
 * 按 `public/bas.js` 实际渲染层叠顺位（从底到顶）排序：
 * 顶层元素按生效 `zIndex` 升序排列，同 `zIndex` 保留轨道/DOM 顺序作确定性 tie-break；
 * 子元素嵌套在其父元素所在层叠上下文内部，确保父级之上的兄弟元素永远位于子元素上方。
 */
export const sortCanvasOverlayItems = <T extends CanvasOverlayZItem>(items: readonly T[]): T[] => {
  const byId = new Map<string, { item: T; order: number }>();
  items.forEach((item, order) => {
    byId.set(item.clipId, { item, order });
  });

  return items
    .map((item) => ({
      item,
      key: buildStackKey(item, byId)
    }))
    .sort((a, b) => compareStackKeys(a.key, b.key))
    .map((entry) => entry.item);
};

/**
 * 判断画布逻辑坐标点是否落在指定变换草稿的命中框内（支持旋转、缩放与锚点）。
 */
export const isPointInCanvasDraft = (point: CanvasHitPoint, draft: CanvasHitDraft): boolean => {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(draft.width) ||
    !Number.isFinite(draft.height) ||
    !Number.isFinite(draft.scale) ||
    draft.width <= 0 ||
    draft.height <= 0 ||
    draft.scale <= 0
  ) {
    return false;
  }

  const dx = point.x - draft.x;
  const dy = point.y - draft.y;
  const radians = (-draft.rotateZ * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;

  const u = localX / (draft.width * draft.scale) + draft.anchorX;
  const v = localY / (draft.height * draft.scale) + draft.anchorY;
  return u >= -HIT_EPSILON && u <= 1 + HIT_EPSILON && v >= -HIT_EPSILON && v <= 1 + HIT_EPSILON;
};

/**
 * 返回指定画布逻辑坐标命中的所有活动元素，顺序为**从顶层到底层**。
 */
export const findHitItemsAtCanvasPoint = <T extends CanvasOverlayZItem>(
  sortedBottomToTopItems: readonly T[],
  point: CanvasHitPoint,
  getDraft: (clipId: string) => CanvasHitDraft | undefined | null
): T[] => {
  const hits: T[] = [];
  for (let i = sortedBottomToTopItems.length - 1; i >= 0; i -= 1) {
    const item = sortedBottomToTopItems[i]!;
    if (item.activeAtPlayhead === false) continue;
    const draft = getDraft(item.clipId);
    if (!draft) continue;
    if (isPointInCanvasDraft(point, draft)) {
      hits.push(item);
    }
  }
  return hits;
};

/**
 * 在从顶到底的重叠命中栈中解析下层（或循环）候选元素 ID；少于 2 个重叠项时返回 `null`。
 */
export const resolveNextLayerBelowClipId = (
  hitClipIdsTopToBottom: readonly string[],
  currentClipId: string
): string | null => {
  if (hitClipIdsTopToBottom.length < 2) return null;
  const currentIndex = hitClipIdsTopToBottom.indexOf(currentClipId);
  if (currentIndex === -1) return hitClipIdsTopToBottom[0] ?? null;
  return hitClipIdsTopToBottom[(currentIndex + 1) % hitClipIdsTopToBottom.length] ?? null;
};

const isOrderValidPair = (zBelow: number, orderBelow: number, zAbove: number, orderAbove: number): boolean =>
  zBelow < zAbove || (zBelow === zAbove && orderBelow < orderAbove);

const minNextZ = (zBelow: number, orderBelow: number, orderAbove: number): number =>
  orderBelow < orderAbove ? zBelow : zBelow + 1;

const maxPrevZ = (zAbove: number, orderBelow: number, orderAbove: number): number =>
  orderBelow < orderAbove ? zAbove : zAbove - 1;

/**
 * 计算画布层序调整（置顶 / 上移一层 / 下移一层 / 置底）的最小整数 `zIndex` 变更集合：
 * - 仅在同级活动元素作用域（共享相同 `parentClipId`）内重排；
 * - 尊重 `trackLocked`：目标锁定或受锁定邻居夹死无可用整数位时返回空数组；
 * - 存在整数空位时只修改目标自身，仅在同 `zIndex` 拥挤时顺延调整未锁定相邻元素。
 */
export const computeLayerZIndexChanges = (
  items: readonly CanvasOverlayZItem[],
  targetClipId: string,
  action: CanvasLayerAction
): CanvasZIndexChange[] => {
  const activeIndexed = items
    .map((item, order) => ({ item, order }))
    .filter(({ item }) => item.activeAtPlayhead !== false);

  const targetEntry = activeIndexed.find(({ item }) => item.clipId === targetClipId);
  if (!targetEntry || targetEntry.item.trackLocked) return [];

  const scope = activeIndexed
    .filter(({ item }) => item.parentClipId === targetEntry.item.parentClipId)
    .map(({ item, order }) => ({
      clipId: item.clipId,
      order,
      zIndex: getEffectiveZIndex(item.danmu),
      locked: Boolean(item.trackLocked)
    }))
    .sort((a, b) => a.zIndex - b.zIndex || a.order - b.order);

  if (scope.length <= 1) return [];
  const currentIdx = scope.findIndex((entry) => entry.clipId === targetClipId);
  if (currentIdx === -1) return [];

  if ((action === "front" || action === "forward") && currentIdx === scope.length - 1) return [];
  if ((action === "back" || action === "backward") && currentIdx === 0) return [];

  const targetNewIdx =
    action === "front"
      ? scope.length - 1
      : action === "back"
        ? 0
        : action === "forward"
          ? currentIdx + 1
          : currentIdx - 1;

  if (targetNewIdx === scope.length - 1) {
    const topZ = scope[scope.length - 1]!.zIndex;
    return [{ clipId: targetClipId, zIndex: topZ + 1 }];
  }

  if (targetNewIdx === 0) {
    const bottomZ = scope[0]!.zIndex;
    return [{ clipId: targetClipId, zIndex: bottomZ - 1 }];
  }

  const desired = [...scope];
  const [moved] = desired.splice(currentIdx, 1);
  desired.splice(targetNewIdx, 0, moved!);

  const below = desired[targetNewIdx - 1]!;
  const above = desired[targetNewIdx + 1]!;
  const candidatePool =
    action === "forward"
      ? [below.zIndex + 1, above.zIndex - 1, below.zIndex, above.zIndex]
      : [above.zIndex - 1, below.zIndex + 1, above.zIndex, below.zIndex];

  for (const candidateZ of candidatePool) {
    if (
      isOrderValidPair(below.zIndex, below.order, candidateZ, moved!.order) &&
      isOrderValidPair(candidateZ, moved!.order, above.zIndex, above.order)
    ) {
      return candidateZ !== moved!.zIndex ? [{ clipId: targetClipId, zIndex: candidateZ }] : [];
    }
  }

  const tryPushUp = (): number[] | null => {
    const zs = desired.map((entry) => entry.zIndex);
    zs[targetNewIdx] = minNextZ(zs[targetNewIdx - 1]!, desired[targetNewIdx - 1]!.order, desired[targetNewIdx]!.order);
    for (let k = targetNewIdx + 1; k < desired.length; k += 1) {
      const minReq = minNextZ(zs[k - 1]!, desired[k - 1]!.order, desired[k]!.order);
      if (zs[k]! < minReq) {
        if (desired[k]!.locked) return null;
        zs[k] = minReq;
      }
    }
    return zs;
  };

  const tryPushDown = (): number[] | null => {
    const zs = desired.map((entry) => entry.zIndex);
    const maxAtTarget = maxPrevZ(zs[targetNewIdx + 1]!, desired[targetNewIdx]!.order, desired[targetNewIdx + 1]!.order);
    if (zs[targetNewIdx]! > maxAtTarget) {
      zs[targetNewIdx] = maxAtTarget;
    }
    for (let k = targetNewIdx - 1; k >= 0; k -= 1) {
      const maxAllow = maxPrevZ(zs[k + 1]!, desired[k]!.order, desired[k + 1]!.order);
      if (zs[k]! > maxAllow) {
        if (desired[k]!.locked) return null;
        zs[k] = maxAllow;
      }
    }
    return zs;
  };

  const toChanges = (zs: number[] | null): CanvasZIndexChange[] | null => {
    if (!zs) return null;
    for (let k = 1; k < desired.length; k += 1) {
      if (!isOrderValidPair(zs[k - 1]!, desired[k - 1]!.order, zs[k]!, desired[k]!.order)) {
        return null;
      }
    }
    const changes: CanvasZIndexChange[] = [];
    for (let k = 0; k < desired.length; k += 1) {
      const item = desired[k]!;
      const nextZ = zs[k]!;
      if (nextZ !== item.zIndex) {
        if (item.locked) return null;
        changes.push({ clipId: item.clipId, zIndex: nextZ });
      }
    }
    return changes;
  };

  const upChanges = toChanges(tryPushUp());
  const downChanges = toChanges(tryPushDown());
  if (upChanges && downChanges) {
    return upChanges.length <= downChanges.length ? upChanges : downChanges;
  }
  return upChanges ?? downChanges ?? [];
};
