import test from "node:test";
import assert from "node:assert/strict";
import { buildActiveLayerStack, buildSceneHierarchyTree, buildSceneRelationsView, planSceneLayerDrop } from "../src/core/sceneOutliner";
import type { TimelineCameraClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import type { AnyDanmu } from "../src/types/danmu";
import {
  computeLayerZIndexChanges,
  computeLayerZIndexMoveChanges,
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

test("a crowded insertion can keep the moving layer's value and push just one neighbour", () => {
  const items = [2, 0, 0, 0, 0, 0].map((z, index) => makeItem(String(index), z));
  assert.deepEqual(computeLayerZIndexChanges(items, "0", "backward"), [{ clipId: "5", zIndex: 2 }]);
});

test("arbitrary layer moves preserve the exact sibling order with a minimum number of writes", () => {
  // 穷举小栈的整数解，与规划算法独立：每种顺序枚举 -3..4 的全部非降排列。
  const positions = [0, 1, 2, 3];
  for (let mask = 0; mask < 256; mask++) {
    const items = positions.map(i => makeItem(String(i), (mask >> i) & 1, { trackLocked: !!(mask & (16 << i)) }));
    for (const target of items) {
      const sorted = sortCanvasOverlayItems(items);
      for (const index of positions) {
        const desired = sorted.filter(item => item !== target);
        desired.splice(index, 0, target);
        let best = Infinity;
        function solve(i: number, lower: number, edits: number) {
          if (edits >= best) return;
          if (i === desired.length) { best = edits; return; }
          const row = desired[i]!;
          for (let z = lower; z <= 4; z++) {
            if (z === lower && i && desired[i - 1]!.clipId > row.clipId) continue;
            if (row.trackLocked && z !== row.danmu.zIndex) continue;
            solve(i + 1, z, edits + Number(z !== row.danmu.zIndex));
          }
        }
        if (!target.trackLocked) solve(0, -3, 0);
        const changes = computeLayerZIndexMoveChanges(items, target.clipId, index);
        assert.equal(changes.length, best === Infinity ? 0 : best, JSON.stringify({ mask, target, index }));
        if (!changes.length) continue;
        const result = items.map(item => {
          const change = changes.find(c => c.clipId === item.clipId);
          if (!change) return item;
          assert.ok(!item.trackLocked && Number.isInteger(change.zIndex));
          return makeItem(item.clipId, change.zIndex);
        });
        assert.deepEqual(sortCanvasOverlayItems(result).map(i => i.clipId), desired.map(i => i.clipId));
      }
    }
  }
});

test("only active siblings count towards the destination, even for front/back and locked ties", () => {
  const sibling = (id: string, trackLocked = false) => makeItem(id, 0, { parentClipId: "p", trackLocked });
  const items = [makeItem("p", 99), sibling("a", true), sibling("b", true), sibling("c"),
    makeItem("other", 30, { parentClipId: "q" }), makeItem("off", 10, { parentClipId: "p", activeAtPlayhead: false })];
  assert.deepEqual(computeLayerZIndexMoveChanges(items, "c", 0), [{ clipId: "c", zIndex: -1 }]);
  for (const index of [1, 2, 3, -1, 0.5, NaN]) assert.deepEqual(computeLayerZIndexMoveChanges(items, "c", index), []);
  assert.deepEqual(computeLayerZIndexMoveChanges(items, "b", 0), []);
});

const assets: AnyDanmu[] = [
  { id: "text", type: "text", content: "Text" }, { id: "button", type: "button", text: "Action" },
  { id: "path", type: "path", d: "M0 0 L10 10" }
];
const resource = (id: string, options: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  id, kind: "resource", trackId: `t${id}`, startTime: 0, duration: 1000, resourceId: "text", ...options
});
const group = (id: string, tracks: TimelineTrack[], startTime = 0): TimelineGroupClip => ({
  id, name: id, kind: "group", tracks, trackId: `t${id}`, startTime, duration: 1000
});
const lane = (clip: TimelineResourceClip | TimelineGroupClip, extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id: clip.trackId, name: clip.id, type: "danmu", clips: [clip], locked: false, visible: true, ...extra
});

test("active layers resolve root time, ancestor visibility and locks, DOM context and inherited opacity", () => {
  const tracks = [
    lane(resource("parent", { startTime: 0.6, threeD: true, overrides: { opacity: 0.2 } })),
    lane(group("A", [lane(group("B", [lane(group("C", [
      lane(resource("child", { parentClipId: "parent", resourceId: "button", duration: 33.3,
        overrides: { zIndex: 70, opacity: 0.5 }, keyframes: [{ id: "kf", timeMs: 10, properties: { opacity: 0.04 } }] })),
      lane(resource("hidden"), { visible: false })
    ], 0.3))], 0.2))], 0.1), { locked: true }),
    lane(resource("top", { resourceId: "path", overrides: { zIndex: 1 } })),
    lane(resource("disabled", { disabled: true })),
    lane(group("off", [lane(resource("nested"))]), { visible: false })
  ];
  const tree = buildSceneHierarchyTree(tracks, assets);
  const ids = (time: number) => buildActiveLayerStack(tree, time).map(item => item.clipId);
  assert.deepEqual(ids(0.5), ["top"]);
  assert.deepEqual(ids(0.6), ["top", "child", "parent"]);
  assert.deepEqual(ids(33.9), ["top", "parent"]);
  assert.equal(buildActiveLayerStack(tree, 0.6)[1]!.transparent, false);
  const layers = buildActiveLayerStack(tree, 10.6);
  const child = layers[1]!;
  assert.deepEqual([child.depth, child.trackLocked, child.node.groupLabel, child.resourceType, child.transparent],
    [1, true, "A / B / C", "button", true]);
  assert.equal(child.effectiveOpacity, 0.008);
  assert.equal(planSceneLayerDrop(layers, "top", "child", true), null);
  assert.equal(tree.roots[1]!.children[0]!.children[0]!.children[0]!.clip?.id, "B");
  tracks[2]!.solo = true;
  assert.deepEqual(buildActiveLayerStack(buildSceneHierarchyTree(tracks, assets), 10).map(i => i.clipId), ["top"]);
});

test("relations retain orphan children, disabled and hidden parents, type errors and both lifecycle boundaries", () => {
  const tree = buildSceneHierarchyTree([
    lane(resource("bad", { resourceId: "path", disabled: true }), { visible: false }),
    lane(resource("a", { parentClipId: "bad" })), lane(resource("orphan", { parentClipId: "gone" })),
    lane(resource("short", { startTime: 100, duration: 500 })),
    lane(group("outer", [lane(resource("b", { parentClipId: "short" }))], 50)),
    lane(resource("c", { parentClipId: "b", startTime: 100, duration: 300 }))
  ], assets);
  const view = buildSceneRelationsView(tree);
  assert.deepEqual(view.issues.map(n => [n.clip?.id, n.diagnosis?.status, n.diagnosis?.issues]), [
    ["a", "error", ["invalidParentType", "parentHidden", "parentDisabled"]],
    ["orphan", "error", ["missingParent"]], ["b", "warning", ["startsBeforeParent", "endsAfterParent"]]
  ]);
  assert.deepEqual(view.parents.map(n => n.clip?.id), ["bad", "orphan", "short"]);
  assert.equal(view.parents[2]!.children[0]!.children[0]!.clip?.id, "c");
  assert.equal(buildActiveLayerStack(tree, 200).find(i => i.clipId === "orphan")!.transparent, true);
  const hiddenChain = buildSceneHierarchyTree([
    lane(resource("root")), lane(resource("parent", { parentClipId: "root", duration: 50 })),
    lane(resource("child", { parentClipId: "parent" }))
  ], assets);
  const descendant = buildActiveLayerStack(hiddenChain, 50).find(i => i.clipId === "child")!;
  assert.deepEqual([descendant.depth, descendant.transparent], [2, true]);
});

test("relations list only actual winners across all camera intervals, including inherited targets and isolated groups", () => {
  const camera = (id: string, extra: Partial<TimelineCameraClip>): TimelineCameraClip => ({
    id, kind: "camera", camera: {}, trackId: `sub${id}`, startTime: 0, duration: 1000, ...extra
  });
  const cameras = [camera("wide", { scope: "composition" }), camera("track", {
    scope: "track", inheritedTargets: { trackId: "thost", clipIds: ["inherited", "isolated"] }
  }), camera("direct", { scope: "targets", targetClipIds: ["host", "partial"], duration: 300 }),
  camera("hidden", { scope: "composition" })];
  const layer = (id: string, options?: Partial<TimelineResourceClip>) => resource(id, { threeD: true, ...options });
  const tree = buildSceneHierarchyTree([
    lane(layer("host", { duration: 300 }), { subTracks: cameras.map(c => ({ id: c.trackId, name: c.id,
      kind: "camera", clips: [c], visible: c.id !== "hidden", locked: false })) }),
    lane(layer("partial")), lane(layer("other")), lane(resource("flat")), lane(layer("child", { parentClipId: "host" })),
    lane(group("inside", [lane(layer("inherited"))])),
    lane({ ...group("barrier", [lane(layer("isolated"))]), cameraPassthrough: false }),
    lane(layer("late", { startTime: 1000 })), lane(layer("off", { disabled: true }))
  ], assets);
  assert.equal(tree.roots[0]!.children[1]!.track.kind, "camera");
  const result = buildSceneRelationsView(tree);
  assert.deepEqual(result.cameras.map(cam => [cam.clip?.id, cam.children.map(n => n.clip?.id)]), [
    ["wide", ["partial", "other"]], ["track", ["inherited"]], ["direct", ["host", "partial"]], ["hidden", []]
  ]);
  assert.equal(result.cameras[1]!.children[0]!.inherited, true);
  assert.deepEqual(result.isolated.map(n => n.clip?.id), ["barrier"]);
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
