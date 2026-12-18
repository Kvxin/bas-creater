import test from "node:test";
import assert from "node:assert/strict";
import {
  PREVIEW_RULE_OF_THIRDS_PERCENTS,
  PREVIEW_SAFE_AREA_INSETS,
  computeCanvasSnap,
  computeUnionCanvasBounds,
  filterCanvasSnapReferenceItems,
  type CanvasBoundsRect
} from "../src/core/canvasSnap";

const rectAabbFromRotatedBox = (
  centerX: number,
  centerY: number,
  width: number,
  height: number,
  rotateDeg: number
): CanvasBoundsRect => {
  const rad = (rotateDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const halfW = (width * cos + height * sin) / 2;
  const halfH = (width * sin + height * cos) / 2;
  return {
    left: centerX - halfW,
    top: centerY - halfH,
    right: centerX + halfW,
    bottom: centerY + halfH
  };
};

test("computeCanvasSnap snaps independently along X and Y to sibling edges and centers with tight line spans", () => {
  const result = computeCanvasSnap({
    dragBounds: { left: 196, top: 243, right: 296, bottom: 293 },
    targets: [
      { id: "sibling-x", left: 200, top: 60, right: 320, bottom: 110 },
      { id: "sibling-y", left: 500, top: 220, right: 620, bottom: 320 }
    ],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });

  // X: dragBounds.left (196) -> sibling-x.left (200), delta = +4
  assert.equal(result.deltaX, 4);
  // Y: dragBounds.centerY (268) -> sibling-y.centerY (270), delta = +2
  assert.equal(result.deltaY, 2);

  assert.equal(result.lines.length, 2);
  const vLine = result.lines.find(line => line.type === "vertical");
  const hLine = result.lines.find(line => line.type === "horizontal");
  assert.deepEqual(vLine, {
    type: "vertical",
    position: 200,
    start: 60,
    end: 295, // snapped drag bottom = 293 + 2
    source: "element"
  });
  assert.deepEqual(hLine, {
    type: "horizontal",
    position: 270,
    start: 200, // snapped drag left = 196 + 4
    end: 620,
    source: "element"
  });
});

test("computeCanvasSnap handles multi-select union bounds and excludes the entire drag selection set", () => {
  const union = computeUnionCanvasBounds([
    { left: 100, top: 100, right: 160, bottom: 140 },
    { left: 180, top: 150, right: 260, bottom: 210 }
  ]);
  assert.deepEqual(union, { left: 100, top: 100, right: 260, bottom: 210 });

  // Multi-select dragged by +4px in X should not snap to itself even if passed in targets,
  // and snaps its union right edge (264) to external sibling's left edge (268).
  const result = computeCanvasSnap({
    dragBounds: { left: 104, top: 100, right: 264, bottom: 210 },
    targets: [
      { id: "sel-1", left: 103, top: 100, right: 163, bottom: 140 },
      { id: "sel-2", left: 183, top: 150, right: 263, bottom: 210 },
      { id: "other", left: 268, top: 300, right: 368, bottom: 350 }
    ],
    excludeIds: new Set(["sel-1", "sel-2"]),
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });

  assert.equal(result.deltaX, 4);
  assert.equal(result.deltaY, 0);
  assert.deepEqual(result.lines, [
    {
      type: "vertical",
      position: 268,
      start: 100,
      end: 350,
      source: "element"
    }
  ]);
});

test("computeCanvasSnap supports rotated element AABBs and deterministic equidistant tie-break", () => {
  // 45-degree rotated 100x40 box -> halfW = (100+40)*sqrt(2)/4 ≈ 49.4975
  const rotated = rectAabbFromRotatedBox(200, 200, 100, 40, 45);
  const siblingAlignedX = { id: "rot-target", left: rotated.right + 3, top: 20, right: rotated.right + 83, bottom: 60 };

  const rotatedSnap = computeCanvasSnap({
    dragBounds: rotated,
    targets: [siblingAlignedX],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });
  assert.ok(Math.abs(rotatedSnap.deltaX - 3) < 1e-6);
  assert.equal(rotatedSnap.lines[0]?.source, "element");

  // Equidistant candidates (distance = 4 on both sides): order of targets must not affect tie-break winner.
  const candA = { id: "a", left: 154, top: 50, right: 254, bottom: 90 }; // centerX = 204 (+4)
  const candB = { id: "b", left: 146, top: 320, right: 246, bottom: 360 }; // centerX = 196 (-4)
  const forward = computeCanvasSnap({
    dragBounds: { left: 150, top: 180, right: 250, bottom: 220 },
    targets: [candA, candB],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });
  const reversed = computeCanvasSnap({
    dragBounds: { left: 150, top: 180, right: 250, bottom: 220 },
    targets: [candB, candA],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });

  assert.deepEqual(forward, reversed);
  assert.equal(forward.deltaX, -4); // smaller coordinate position (196 < 204) wins deterministically
  assert.equal(forward.lines[0]?.position, 196);
});

test("computeCanvasSnap disables snapping when Shift is held (enabled=false) and merges coincident targets", () => {
  const disabled = computeCanvasSnap({
    dragBounds: { left: 199, top: 224, right: 299, bottom: 274 },
    targets: [{ id: "sibling", left: 200, top: 50, right: 300, bottom: 100 }],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: false
  });
  assert.deepEqual(disabled, { deltaX: 0, deltaY: 0, lines: [] });

  // Two siblings share left=200 at top=40..80 and top=340..390 -> single vertical line spans 40..390
  const merged = computeCanvasSnap({
    dragBounds: { left: 197, top: 110, right: 297, bottom: 150 },
    targets: [
      { id: "s1", left: 200, top: 40, right: 280, bottom: 80 },
      { id: "s2", left: 200, top: 340, right: 280, bottom: 390 }
    ],
    containerWidth: 800,
    containerHeight: 450,
    threshold: 8,
    enabled: true
  });
  assert.equal(merged.deltaX, 3);
  assert.deepEqual(merged.lines, [
    {
      type: "vertical",
      position: 200,
      start: 40,
      end: 390,
      source: "element"
    }
  ]);
});

test("filterCanvasSnapReferenceItems excludes selection, child items, and inactive playhead clips while keeping locked tracks", () => {
  const items = [
    { clipId: "dragged", activeAtPlayhead: true, trackLocked: false },
    { clipId: "child", parentClipId: "dragged", activeAtPlayhead: true, trackLocked: false },
    { clipId: "inactive-before-start", activeAtPlayhead: false, trackLocked: false },
    { clipId: "locked-ref", activeAtPlayhead: true, trackLocked: true },
    { clipId: "active-sibling", activeAtPlayhead: true, trackLocked: false }
  ];

  const refs = filterCanvasSnapReferenceItems(items, new Set(["dragged"]));
  assert.deepEqual(
    refs.map(item => item.clipId),
    ["locked-ref", "active-sibling"]
  );
});

test("preview safe-area and rule-of-thirds constants specify explicit non-zero Bilibili occlusion insets", () => {
  assert.equal(PREVIEW_SAFE_AREA_INSETS.topPercent, 8);
  assert.equal(PREVIEW_SAFE_AREA_INSETS.bottomPercent, 14);
  assert.equal(PREVIEW_SAFE_AREA_INSETS.leftPercent, 5);
  assert.equal(PREVIEW_SAFE_AREA_INSETS.rightPercent, 5);
  assert.ok(PREVIEW_SAFE_AREA_INSETS.topPercent + PREVIEW_SAFE_AREA_INSETS.bottomPercent < 100);
  assert.ok(PREVIEW_SAFE_AREA_INSETS.leftPercent + PREVIEW_SAFE_AREA_INSETS.rightPercent < 100);
  assert.deepEqual(PREVIEW_RULE_OF_THIRDS_PERCENTS, [100 / 3, 200 / 3]);
});
