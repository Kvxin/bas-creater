import test from "node:test";
import assert from "node:assert/strict";
import {
  computeLayerZIndexChanges,
  filterActiveCanvasItems,
  findHitItemsAtCanvasPoint,
  getEffectiveZIndex,
  isClipActiveAtPlayhead,
  isPointInCanvasDraft,
  resolveNextLayerBelowClipId,
  sortCanvasOverlayItems,
  type CanvasOverlayZItem
} from "../src/core/canvasZOrder";

const makeItem = (
  clipId: string,
  zIndex?: number,
  extra: Partial<CanvasOverlayZItem> = {}
): CanvasOverlayZItem => ({
  clipId,
  danmu: { zIndex },
  activeAtPlayhead: true,
  trackLocked: false,
  ...extra
});

test("isClipActiveAtPlayhead uses half-open [startTime, startTime + duration) matching bas.js DOM lifetime", () => {
  const clipA = { startTime: 0, duration: 6000 };
  const clipB = { startTime: 2000, duration: 2000 };

  assert.equal(isClipActiveAtPlayhead(clipA, 0), true);
  assert.equal(isClipActiveAtPlayhead(clipA, 1000), true);
  assert.equal(isClipActiveAtPlayhead(clipA, 4000), true);
  assert.equal(isClipActiveAtPlayhead(clipA, 6000), false);

  assert.equal(isClipActiveAtPlayhead(clipB, 1000), false);
  assert.equal(isClipActiveAtPlayhead(clipB, 1999.9), false);
  assert.equal(isClipActiveAtPlayhead(clipB, 2000), true);
  assert.equal(isClipActiveAtPlayhead(clipB, 3999), true);
  assert.equal(isClipActiveAtPlayhead(clipB, 4000), false);

  assert.equal(isClipActiveAtPlayhead({ startTime: 500, duration: 0 }, 500), false);
});

test("sortCanvasOverlayItems orders by effective zIndex with track order tie-break and parent stacking context", () => {
  // Track 0: text zIndex=10, Track 1: rect path zIndex=0 -> rect sits below text visually
  const sorted = sortCanvasOverlayItems([
    makeItem("text_top", 10),
    makeItem("rect_bg", 0)
  ]);
  assert.deepEqual(
    sorted.map((item) => item.clipId),
    ["rect_bg", "text_top"]
  );

  // Equal zIndex preserves track/DOM order (later track paints on top)
  const tied = sortCanvasOverlayItems([
    makeItem("first", undefined),
    makeItem("second", 0),
    makeItem("negative", -3)
  ]);
  assert.deepEqual(
    tied.map((item) => item.clipId),
    ["negative", "first", "second"]
  );
  assert.equal(getEffectiveZIndex({ zIndex: undefined }), 0);

  // Child inside parent(z=0) stays beneath top-level sibling(z=5) even if child has zIndex=100
  const nested = sortCanvasOverlayItems([
    makeItem("parent", 0),
    makeItem("child", 100, { parentClipId: "parent" }),
    makeItem("sibling_above", 5)
  ]);
  assert.deepEqual(
    nested.map((item) => item.clipId),
    ["parent", "child", "sibling_above"]
  );
});

test("hit testing and select-layer-below only consider active [start, end) items in top-to-bottom order", () => {
  const drafts = new Map([
    [
      "clip_a",
      { x: 100, y: 100, width: 200, height: 100, scale: 1, rotateZ: 0, anchorX: 0, anchorY: 0 }
    ],
    [
      "clip_b",
      { x: 120, y: 110, width: 120, height: 60, scale: 1, rotateZ: 0, anchorX: 0, anchorY: 0 }
    ],
    [
      "clip_c",
      { x: 110, y: 105, width: 160, height: 80, scale: 1, rotateZ: 0, anchorX: 0, anchorY: 0 }
    ]
  ]);

  // At t=1s or t=4s: clip_b is inactive -> only clip_a is candidate
  const atInactiveB = sortCanvasOverlayItems(
    filterActiveCanvasItems([
      makeItem("clip_a", 0, { activeAtPlayhead: true }),
      makeItem("clip_b", 10, { activeAtPlayhead: false })
    ])
  );
  const hitsInactiveB = findHitItemsAtCanvasPoint(atInactiveB, { x: 150, y: 130 }, (id) => drafts.get(id));
  assert.deepEqual(
    hitsInactiveB.map((item) => item.clipId),
    ["clip_a"]
  );
  assert.equal(resolveNextLayerBelowClipId(["clip_a"], "clip_a"), null);

  // At t=2s: A(z=0), C(z=5), B(z=10) all active -> top-to-bottom [B, C, A]
  const atActiveAll = sortCanvasOverlayItems(
    filterActiveCanvasItems([
      makeItem("clip_b", 10, { activeAtPlayhead: true }),
      makeItem("clip_a", 0, { activeAtPlayhead: true }),
      makeItem("clip_c", 5, { activeAtPlayhead: true })
    ])
  );
  const hitsActiveAll = findHitItemsAtCanvasPoint(atActiveAll, { x: 150, y: 130 }, (id) => drafts.get(id));
  const hitIds = hitsActiveAll.map((item) => item.clipId);
  assert.deepEqual(hitIds, ["clip_b", "clip_c", "clip_a"]);

  assert.equal(resolveNextLayerBelowClipId(hitIds, "clip_b"), "clip_c");
  assert.equal(resolveNextLayerBelowClipId(hitIds, "clip_c"), "clip_a");
  assert.equal(resolveNextLayerBelowClipId(hitIds, "clip_a"), "clip_b");
});

test("isPointInCanvasDraft respects rotation, scale, and anchor", () => {
  const rotatedDraft = {
    x: 200,
    y: 200,
    width: 100,
    height: 40,
    scale: 2,
    rotateZ: 90,
    anchorX: 0.5,
    anchorY: 0.5
  };
  // After 90deg rotation and scale=2, visual span is width=80 (x: 160..240), height=200 (y: 100..300)
  assert.equal(isPointInCanvasDraft({ x: 200, y: 280 }, rotatedDraft), true);
  assert.equal(isPointInCanvasDraft({ x: 260, y: 200 }, rotatedDraft), false);
});

test("computeLayerZIndexChanges handles bringToFront, bringForward, sendBackward, sendToBack, ties, and locks", () => {
  // Single-clip changes when integer gap exists
  const two = [makeItem("text", 10), makeItem("rect", 0)];
  assert.deepEqual(computeLayerZIndexChanges(two, "text", "front"), []);
  assert.deepEqual(computeLayerZIndexChanges(two, "text", "forward"), []);
  assert.deepEqual(computeLayerZIndexChanges(two, "text", "backward"), [{ clipId: "text", zIndex: -1 }]);
  assert.deepEqual(computeLayerZIndexChanges(two, "text", "back"), [{ clipId: "text", zIndex: -1 }]);
  assert.deepEqual(computeLayerZIndexChanges(two, "rect", "front"), [{ clipId: "rect", zIndex: 11 }]);
  assert.deepEqual(computeLayerZIndexChanges(two, "rect", "forward"), [{ clipId: "rect", zIndex: 11 }]);
  assert.deepEqual(computeLayerZIndexChanges(two, "rect", "back"), []);

  // Tied zIndex (all 0): moving topmost backward places it strictly between bottom and middle
  const threeTied = [makeItem("a", 0), makeItem("b", 0), makeItem("c", 0)];
  const backwardUpdates = computeLayerZIndexChanges(threeTied, "c", "backward");
  assert.ok(backwardUpdates.length > 0);
  const updatedMap = new Map(threeTied.map((it) => [it.clipId, it.danmu.zIndex ?? 0]));
  for (const u of backwardUpdates) {
    assert.equal(Number.isInteger(u.zIndex), true);
    updatedMap.set(u.clipId, u.zIndex);
  }
  const reSorted = sortCanvasOverlayItems(
    threeTied.map((it) => makeItem(it.clipId, updatedMap.get(it.clipId)))
  );
  assert.deepEqual(
    reSorted.map((it) => it.clipId),
    ["a", "c", "b"]
  );

  // Locked target is blocked
  const withLocked = [makeItem("locked_a", 0, { trackLocked: true }), makeItem("b", 0)];
  assert.deepEqual(computeLayerZIndexChanges(withLocked, "locked_a", "front"), []);
  assert.deepEqual(computeLayerZIndexChanges(withLocked, "locked_a", "forward"), []);

  // Unlocked target can still move around a locked neighbor without mutating the locked neighbor
  const unlockAroundLocked = computeLayerZIndexChanges(
    [makeItem("locked_a", 0, { trackLocked: true }), makeItem("b", 0), makeItem("c", 0)],
    "c",
    "backward"
  );
  assert.ok(unlockAroundLocked.length > 0);
  assert.equal(
    unlockAroundLocked.some((u) => u.clipId === "locked_a"),
    false
  );

  // When order tie-break permits (locked_a order 0 < c order 2, c z=0 < locked_b z=1), c=0 fits cleanly
  assert.deepEqual(
    computeLayerZIndexChanges(
      [makeItem("locked_a", 0, { trackLocked: true }), makeItem("locked_b", 1, { trackLocked: true }), makeItem("c", 5)],
      "c",
      "backward"
    ),
    [{ clipId: "c", zIndex: 0 }]
  );

  // Locked tied adjacent bounds with c earlier in track order (c order 0 < locked_a order 1 < locked_b order 2) have no integer gap
  assert.deepEqual(
    computeLayerZIndexChanges(
      [makeItem("c", 5), makeItem("locked_a", 0, { trackLocked: true }), makeItem("locked_b", 0, { trackLocked: true })],
      "c",
      "backward"
    ),
    []
  );
});
