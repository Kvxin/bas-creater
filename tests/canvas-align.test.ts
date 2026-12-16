import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCanvasAlignment,
  getMinCanvasAlignItems,
  type CanvasBoundsItem
} from "../src/core/canvasAlign";

const applyDeltas = (
  items: readonly CanvasBoundsItem[],
  deltas: ReadonlyArray<{ clipId: string; deltaX: number; deltaY: number }>
): CanvasBoundsItem[] => {
  const map = new Map(deltas.map(item => [item.clipId, item]));
  return items.map(item => {
    const d = map.get(item.clipId);
    if (!d) return { ...item };
    return {
      clipId: item.clipId,
      left: item.left + d.deltaX,
      right: item.right + d.deltaX,
      top: item.top + d.deltaY,
      bottom: item.bottom + d.deltaY
    };
  });
};

const approx = (actual: number, expected: number, label = "") => {
  assert.ok(Math.abs(actual - expected) < 1e-4, `${label}: expected ${expected}, got ${actual}`);
};

/** 模拟带 anchorX/anchorY/scale/rotateZ 的画布草稿外接矩形（与 TransformControls.getDraftAabb 一致）。 */
const draftAabb = (draft: {
  clipId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  rotateZ: number;
  anchorX: number;
  anchorY: number;
}): CanvasBoundsItem => {
  const rad = (draft.rotateZ * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const pts = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1]
  ].map(([rx, ry]) => {
    const lx = (rx! - draft.anchorX) * draft.width * draft.scale;
    const ly = (ry! - draft.anchorY) * draft.height * draft.scale;
    return {
      x: draft.x + lx * cos - ly * sin,
      y: draft.y + lx * sin + ly * cos
    };
  });
  return {
    clipId: draft.clipId,
    left: Math.min(...pts.map(p => p.x)),
    right: Math.max(...pts.map(p => p.x)),
    top: Math.min(...pts.map(p => p.y)),
    bottom: Math.max(...pts.map(p => p.y))
  };
};

test("Issue #35: all 6 alignment actions align visual edges/centers accurately with anchor, scale, and rotateZ", () => {
  const d1 = { clipId: "c1", x: 120, y: 80, width: 100, height: 40, scale: 1.5, rotateZ: 30, anchorX: 0.5, anchorY: 0.5 };
  const d2 = { clipId: "c2", x: 420, y: 260, width: 80, height: 60, scale: 2, rotateZ: 0, anchorX: 0, anchorY: 1 };
  const boxes = [draftAabb(d1), draftAabb(d2)];
  const minLeft = Math.min(boxes[0]!.left, boxes[1]!.left);
  const maxRight = Math.max(boxes[0]!.right, boxes[1]!.right);
  const minTop = Math.min(boxes[0]!.top, boxes[1]!.top);
  const maxBottom = Math.max(boxes[0]!.bottom, boxes[1]!.bottom);
  const groupCenterX = (minLeft + maxRight) / 2;
  const groupCenterY = (minTop + maxBottom) / 2;

  // align-left
  const leftDeltas = computeCanvasAlignment(boxes, "align-left");
  assert.ok(leftDeltas.length > 0);
  const afterLeft = applyDeltas(boxes, leftDeltas);
  approx(afterLeft[0]!.left, minLeft, "align-left c1");
  approx(afterLeft[1]!.left, minLeft, "align-left c2");
  // 验证直接叠加到 draft.x 后重算 AABB 与目标左缘一致
  const movedD2 = { ...d2, x: d2.x + (leftDeltas.find(d => d.clipId === "c2")?.deltaX ?? 0) };
  approx(draftAabb(movedD2).left, minLeft, "align-left shifted draft AABB");

  // align-center-x
  const cxDeltas = computeCanvasAlignment(boxes, "align-center-x");
  const afterCx = applyDeltas(boxes, cxDeltas);
  approx((afterCx[0]!.left + afterCx[0]!.right) / 2, groupCenterX, "align-center-x c1");
  approx((afterCx[1]!.left + afterCx[1]!.right) / 2, groupCenterX, "align-center-x c2");

  // align-right
  const rightDeltas = computeCanvasAlignment(boxes, "align-right");
  const afterRight = applyDeltas(boxes, rightDeltas);
  approx(afterRight[0]!.right, maxRight, "align-right c1");
  approx(afterRight[1]!.right, maxRight, "align-right c2");

  // align-top
  const topDeltas = computeCanvasAlignment(boxes, "align-top");
  const afterTop = applyDeltas(boxes, topDeltas);
  approx(afterTop[0]!.top, minTop, "align-top c1");
  approx(afterTop[1]!.top, minTop, "align-top c2");

  // align-center-y
  const cyDeltas = computeCanvasAlignment(boxes, "align-center-y");
  const afterCy = applyDeltas(boxes, cyDeltas);
  approx((afterCy[0]!.top + afterCy[0]!.bottom) / 2, groupCenterY, "align-center-y c1");
  approx((afterCy[1]!.top + afterCy[1]!.bottom) / 2, groupCenterY, "align-center-y c2");

  // align-bottom
  const bottomDeltas = computeCanvasAlignment(boxes, "align-bottom");
  const afterBottom = applyDeltas(boxes, bottomDeltas);
  approx(afterBottom[0]!.bottom, maxBottom, "align-bottom c1");
  approx(afterBottom[1]!.bottom, maxBottom, "align-bottom c2");

  // 已经对齐后再次调用返回空数组（避免污染撤销栈）
  assert.deepEqual(computeCanvasAlignment(afterLeft, "align-left"), []);
});

test("Issue #35: distribute-x and distribute-y produce equal spacing while keeping outer items fixed", () => {
  const horiz: CanvasBoundsItem[] = [
    { clipId: "right", left: 210, right: 230, top: 10, bottom: 30 },
    { clipId: "left", left: 10, right: 50, top: 10, bottom: 30 },
    { clipId: "mid", left: 60, right: 120, top: 10, bottom: 30 }
  ];
  const dx = computeCanvasAlignment(horiz, "distribute-x");
  assert.equal(dx.length, 1);
  assert.equal(dx[0]!.clipId, "mid");
  approx(dx[0]!.deltaX, 40, "mid shift");
  approx(dx[0]!.deltaY, 0, "mid deltaY");
  const afterH = applyDeltas(horiz, dx).sort((a, b) => a.left - b.left);
  approx(afterH[0]!.left, 10);
  approx(afterH[2]!.right, 230);
  approx(afterH[1]!.left - afterH[0]!.right, afterH[2]!.left - afterH[1]!.right, "equal horizontal gaps");

  const vert: CanvasBoundsItem[] = [
    { clipId: "top", left: 0, right: 40, top: 20, bottom: 50 },
    { clipId: "mid1", left: 0, right: 40, top: 60, bottom: 100 },
    { clipId: "mid2", left: 0, right: 40, top: 110, bottom: 130 },
    { clipId: "bot", left: 0, right: 40, top: 260, bottom: 310 }
  ];
  const dy = computeCanvasAlignment(vert, "distribute-y");
  const afterV = applyDeltas(vert, dy).sort((a, b) => a.top - b.top);
  const gap1 = afterV[1]!.top - afterV[0]!.bottom;
  const gap2 = afterV[2]!.top - afterV[1]!.bottom;
  const gap3 = afterV[3]!.top - afterV[2]!.bottom;
  approx(afterV[0]!.top, 20, "top anchored");
  approx(afterV[3]!.bottom, 310, "bottom anchored");
  approx(gap1, 50, "vertical gap 1");
  approx(gap2, 50, "vertical gap 2");
  approx(gap3, 50, "vertical gap 3");
});

test("Issue #35: boundary counts (<2 align, <3 distribute) and overlapping items remain stable", () => {
  const one: CanvasBoundsItem[] = [{ clipId: "a", left: 10, right: 60, top: 10, bottom: 40 }];
  const two: CanvasBoundsItem[] = [
    { clipId: "a", left: 10, right: 60, top: 10, bottom: 40 },
    { clipId: "b", left: 100, right: 160, top: 50, bottom: 90 }
  ];
  assert.equal(getMinCanvasAlignItems("align-left"), 2);
  assert.equal(getMinCanvasAlignItems("distribute-x"), 3);
  assert.deepEqual(computeCanvasAlignment([], "align-left"), []);
  assert.deepEqual(computeCanvasAlignment(one, "align-left"), []);
  assert.deepEqual(computeCanvasAlignment(two, "distribute-x"), []);
  assert.deepEqual(computeCanvasAlignment(two, "distribute-y"), []);

  // 完全重叠的 3 个等宽元素分布不会产生 NaN 或抖动
  const identical: CanvasBoundsItem[] = [
    { clipId: "a", left: 100, right: 200, top: 50, bottom: 100 },
    { clipId: "b", left: 100, right: 200, top: 50, bottom: 100 },
    { clipId: "c", left: 100, right: 200, top: 50, bottom: 100 }
  ];
  assert.deepEqual(computeCanvasAlignment(identical, "distribute-x"), []);
  assert.deepEqual(computeCanvasAlignment(identical, "distribute-y"), []);

  // 部分重叠的 3 个元素分布保持首尾锚定且相邻重叠间距相等
  const overlapping: CanvasBoundsItem[] = [
    { clipId: "a", left: 0, right: 100, top: 0, bottom: 40 },
    { clipId: "b", left: 10, right: 110, top: 0, bottom: 40 },
    { clipId: "c", left: 80, right: 180, top: 0, bottom: 40 }
  ];
  const overlapDeltas = computeCanvasAlignment(overlapping, "distribute-x");
  const afterOverlap = applyDeltas(overlapping, overlapDeltas);
  approx(afterOverlap[0]!.left, 0);
  approx(afterOverlap[1]!.left, 40);
  approx(afterOverlap[2]!.left, 80);
  approx(afterOverlap[1]!.left - afterOverlap[0]!.right, afterOverlap[2]!.left - afterOverlap[1]!.right);
});
