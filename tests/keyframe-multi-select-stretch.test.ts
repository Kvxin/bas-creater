import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, effectScope, h, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { TextDanmu } from "../src/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { compileTimelineToBas } from "../src/core/compiler";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import * as keyframeChannels from "../src/core/keyframeChannels";
import { i18n } from "../src/i18n";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const createTextDanmu = (id = "text_1"): TextDanmu => ({
  id,
  type: "text",
  content: "多选关键帧测试",
  x: "20%",
  y: "50%",
  anchorX: 0.5,
  anchorY: 0.5,
  scale: 1,
  rotateZ: 0,
  opacity: 1,
  duration: 6000
});

const createResourceClip = (
  id: string,
  trackId = "track_1",
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId: "text_1",
  trackId,
  startTime: 0,
  duration: 6000,
  keyframes: [],
  ...extra
});

const createCameraClip = (
  id: string,
  trackId = "cam_sub",
  extra: Partial<TimelineCameraClip> = {}
): TimelineCameraClip => ({
  kind: "camera",
  id,
  name: "Camera 1",
  trackId,
  startTime: 0,
  duration: 6000,
  cameraModel: "one-node",
  scope: "track",
  camera: { ...DEFAULT_CAMERA_TRANSFORM },
  keyframes: [],
  ...extra
});

const createTrack = (
  id: string,
  clips: TimelineTrack["clips"] = [],
  extra: Partial<TimelineTrack> = {}
): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...extra
});

const setupStores = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = createTextDanmu();
  assets.upsertAsset({ id: danmu.id, type: "text", binId: null, danmu });
  return {
    timeline: useTimelineStore(),
    danmuStore: useDanmuStore(),
    audioStore: useAudioStore(),
    danmu
  };
};

const withDomStubs = async (
  fn: (dispatchWindow: (type: string, event: Record<string, unknown>) => void) => Promise<void> | void
) => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;

  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    }
  };
  (globalThis as { document?: unknown }).document = {
    body: { style: { cursor: "" } },
    elementFromPoint: () => null,
    elementsFromPoint: () => []
  };

  const dispatchWindow = (type: string, event: Record<string, unknown>) => {
    for (const cb of [...(listeners.get(type) ?? [])]) cb(event);
  };

  try {
    await fn(dispatchWindow);
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  }
};

const mouseEvent = (clientX: number, extra: Record<string, unknown> = {}) =>
  ({
    button: 0,
    clientX,
    clientY: 20,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: {},
    stopPropagation() {},
    preventDefault() {},
    ...extra
  }) as unknown as MouseEvent;

test("pure batch move keeps unselected channels on shared keyframes, avoids negative absolute time and base time, and resolves collisions deterministically", () => {
  const computeBatchMove = (keyframeChannels as Record<string, any>).computeClipKeyframeBatchMovePlan;
  const applyBatch = (keyframeChannels as Record<string, any>).applyBatchClipChannelKeyframes;
  assert.equal(typeof computeBatchMove, "function", "computeClipKeyframeBatchMovePlan must exist");
  assert.equal(typeof applyBatch, "function", "applyBatchClipChannelKeyframes must exist");

  const clip = createResourceClip("clip_1", "track_1", {
    startTime: 0,
    duration: 5000,
    keyframes: [
      { id: "kf_1", timeMs: 500, properties: { x: "30%", scale: 1.5, rotateZ: 30 } },
      { id: "kf_2", timeMs: 1500, properties: { x: "70%" } },
      { id: "kf_static", timeMs: 2500, properties: { x: "90%", opacity: 0.4 } }
    ]
  });

  // Only select position on kf_1 and position on kf_2 (scale & rotateZ on kf_1 are NOT selected)
  const plan = computeBatchMove(
    clip,
    [
      { keyframeId: "kf_1", channel: "position" },
      { keyframeId: "kf_2", channel: "position" }
    ],
    1000
  );
  assert.ok(plan);
  // kf_2 moves to 2500ms (collides with kf_static -> overwrites x: "70%" while keeping opacity: 0.4)
  // kf_1's position splits to 1500ms while kf_1 keeps scale: 1.5 & rotateZ: 30 at 500ms!
  const applied = applyBatch(clip, plan.targets, 15);
  assert.ok(applied);
  assert.equal(applied.keyframes.length, 3);

  const kf1 = applied.keyframes.find((kf: any) => kf.id === "kf_1");
  assert.ok(kf1);
  assert.equal(kf1.timeMs, 500);
  assert.deepEqual(kf1.properties, { scale: 1.5, rotateZ: 30 });

  const splitPos = applied.keyframes.find((kf: any) => kf.timeMs === 1500);
  assert.ok(splitPos);
  assert.deepEqual(splitPos.properties, { x: "30%" });

  const mergedStatic = applied.keyframes.find((kf: any) => kf.id === "kf_static");
  assert.ok(mergedStatic);
  assert.equal(mergedStatic.timeMs, 2500);
  assert.deepEqual(mergedStatic.properties, { x: "70%", opacity: 0.4 });

  // Dragging left past 0ms clamps shared deltaMs to preserve spacing and avoid baseTimeMs=0
  const leftPlan = computeBatchMove(
    clip,
    [
      { keyframeId: "kf_1", channel: "position" },
      { keyframeId: "kf_2", channel: "position" }
    ],
    -900
  );
  assert.ok(leftPlan);
  assert.equal(leftPlan.deltaMs, -499);
  assert.deepEqual(
    leftPlan.targets.map((t: any) => t.targetTimeMs),
    [1, 1001]
  );
});

test("pure time-stretch preserves out-of-window keyframes and baseKeyframeTimeMs, rounds to 0.1ms, and merges same-timestamp collisions", () => {
  const computeStretch = (keyframeChannels as Record<string, any>).computeClipKeyframeStretchPlan;
  const applyBatch = (keyframeChannels as Record<string, any>).applyBatchClipChannelKeyframes;
  assert.equal(typeof computeStretch, "function", "computeClipKeyframeStretchPlan must exist");
  assert.equal(typeof applyBatch, "function", "applyBatchClipChannelKeyframes must exist");

  // Left-trimmed clip: startTime=1000, baseKeyframeTimeMs=500, out-of-window keyframes at -200ms and 5200ms
  const clip = createResourceClip("clip_trim", "track_1", {
    startTime: 1000,
    duration: 4000,
    baseKeyframeTimeMs: 500,
    keyframes: [
      { id: "kf_a", timeMs: -200, properties: { x: "10%" }, interpolation: "linear", easing: "ease-in" },
      { id: "kf_b", timeMs: 1800, properties: { x: "40%" } },
      { id: "kf_c", timeMs: 5200, properties: { x: "80%" }, interpolation: "linear", easing: "ease-out" }
    ]
  });

  // Stretch left boundary (-200ms) further left to -600ms around right anchor (5200ms) -> must NOT clamp to [0, duration]
  // Original span = 5400, new span = 5800 -> ratio = 5800 / 5400
  const leftStretch = computeStretch(
    clip,
    [
      { keyframeId: "kf_a", channel: "position" },
      { keyframeId: "kf_b", channel: "position" },
      { keyframeId: "kf_c", channel: "position" }
    ],
    "left",
    -600
  );
  assert.ok(leftStretch);
  assert.equal(leftStretch.anchorTimeMs, 5200);
  assert.equal(leftStretch.boundaryTimeMs, -600);
  assert.equal(leftStretch.targets[0].targetTimeMs, -600);
  assert.equal(leftStretch.targets[2].targetTimeMs, 5200);
  assert.ok(leftStretch.targets[1].targetTimeMs > 1500 && leftStretch.targets[1].targetTimeMs < 1800);

  // Attempting to drag left boundary past -clip.startTime (-1000ms) clamps to -1000ms (absolute 0ms)
  const clampedNegative = computeStretch(
    clip,
    [
      { keyframeId: "kf_a", channel: "position" },
      { keyframeId: "kf_c", channel: "position" }
    ],
    "left",
    -1500
  );
  assert.ok(clampedNegative);
  assert.equal(clampedNegative.boundaryTimeMs, -1000);

  // Compressing frames until roundKeyframeTime produces identical timestamps merges deterministically (later wins)
  const denseClip = createResourceClip("clip_dense", "track_1", {
    startTime: 0,
    duration: 5000,
    keyframes: [
      { id: "kf_1", timeMs: 1000, properties: { x: "10%" } },
      { id: "kf_2", timeMs: 1000.4, properties: { x: "20%" } },
      { id: "kf_3", timeMs: 1010, properties: { x: "90%" } }
    ]
  });
  const compressed = computeStretch(
    denseClip,
    [
      { keyframeId: "kf_1", channel: "position" },
      { keyframeId: "kf_2", channel: "position" },
      { keyframeId: "kf_3", channel: "position" }
    ],
    "right",
    1001
  );
  assert.ok(compressed);
  // kf_1 -> 1000, kf_2 -> 1000 + 0.4 * (1/10) = 1000.04 -> rounds to 1000!
  assert.equal(compressed.targets[0].targetTimeMs, 1000);
  assert.equal(compressed.targets[1].targetTimeMs, 1000);
  const merged = applyBatch(denseClip, compressed.targets, 15);
  assert.ok(merged);
  assert.equal(merged.keyframes.length, 2);
  // Later sourceTimeMs (kf_2) wins over kf_1 at 1000ms
  assert.deepEqual(merged.keyframes[0].properties, { x: "20%" });
  assert.equal(merged.keyframes[1].timeMs, 1001);

  // Same-timestamp selection cannot be stretched (requires >= 2 distinct timestamps)
  const flatClip = createResourceClip("clip_flat", "track_1", {
    keyframes: [{ id: "kf_same", timeMs: 1000, properties: { x: "20%", scale: 2 } }]
  });
  assert.equal(
    computeStretch(
      flatClip,
      [
        { keyframeId: "kf_same", channel: "position" },
        { keyframeId: "kf_same", channel: "scale" }
      ],
      "right",
      2000
    ),
    null
  );
});

test("store multi-keyframe selection tracks clip+channel identity, resets on clip switch, enforces parent lock, and compiles valid BAS", () => {
  const { timeline, danmu } = setupStores();
  const clipA = createResourceClip("clip_a", "track_1", {
    keyframes: [
      { id: "kf_1", timeMs: 1000, properties: { x: "40%", scale: 1.5, rotateZ: 45 } },
      { id: "kf_2", timeMs: 2000, properties: { x: "80%" } }
    ]
  });
  const clipB = createResourceClip("clip_b", "track_1", {
    startTime: 3000,
    keyframes: [{ id: "kf_b1", timeMs: 500, properties: { opacity: 0.3 } }]
  });
  timeline.loadTimeline([createTrack("track_1", [clipA, clipB])]);
  const storeAny = timeline as Record<string, any>;

  assert.equal(typeof storeAny.toggleKeyframeSelection, "function", "timeline.toggleKeyframeSelection must exist");
  assert.equal(typeof storeAny.moveSelectedKeyframes, "function", "timeline.moveSelectedKeyframes must exist");
  assert.equal(typeof storeAny.stretchSelectedKeyframes, "function", "timeline.stretchSelectedKeyframes must exist");
  assert.equal(typeof storeAny.removeSelectedKeyframes, "function", "timeline.removeSelectedKeyframes must exist");

  // Select position on kf_1, scale on kf_1 (distinct channel identity!), and position on kf_2
  storeAny.selectChannelKeyframe(clipA.id, "kf_1", "position");
  storeAny.toggleKeyframeSelection(clipA.id, "kf_1", "scale");
  storeAny.toggleKeyframeSelection(clipA.id, "kf_2", "position");
  // Base keyframe is ignored by multi-select toggle
  storeAny.toggleKeyframeSelection(clipA.id, BASE_KEYFRAME_ID, "position");

  assert.equal(storeAny.selectedKeyframeKeys.length, 3);

  // Batch move +500ms: rotateZ on kf_1 stays at 1000ms while position+scale move to 1500ms, kf_2 moves to 2500ms
  assert.equal(storeAny.moveSelectedKeyframes(500), true);
  const liveA = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.equal(liveA.keyframes!.length, 3);
  const at1000 = liveA.keyframes!.find((kf) => kf.timeMs === 1000)!;
  const at1500 = liveA.keyframes!.find((kf) => kf.timeMs === 1500)!;
  const at2500 = liveA.keyframes!.find((kf) => kf.timeMs === 2500)!;
  assert.deepEqual(at1000.properties, { rotateZ: 45 });
  assert.deepEqual(at1500.properties, { x: "40%", scale: 1.5 });
  assert.deepEqual(at2500.properties, { x: "80%" });

  // Stretch right boundary (2500ms) to 3500ms around anchor 1500ms (ratio 2.0) -> 1500 stays 1500, 2500 -> 3500
  assert.equal(storeAny.stretchSelectedKeyframes("right", 3500), true);
  assert.ok(liveA.keyframes!.some((kf) => kf.timeMs === 1500 && kf.properties.x === "40%"));
  assert.ok(liveA.keyframes!.some((kf) => kf.timeMs === 3500 && kf.properties.x === "80%"));

  // BAS compilation remains valid
  const parsed = parseBas(compileTimelineToBas(timeline.tracks, [danmu]));
  assert.ok(parsed);

  // Toggle off scale on the moved 1500ms keyframe before deleting -> removes only position on 1500ms and position on 3500ms; scale stays!
  storeAny.toggleKeyframeSelection(clipA.id, at1500.id, "scale");
  assert.equal(storeAny.selectedKeyframeKeys.length, 2);

  // Lock track blocks removeSelectedKeyframes / moveSelectedKeyframes / stretchSelectedKeyframes
  timeline.tracks[0]!.locked = true;
  assert.equal(storeAny.moveSelectedKeyframes(100), false);
  assert.equal(storeAny.stretchSelectedKeyframes("right", 4000), false);
  assert.equal(storeAny.removeSelectedKeyframes(), false);
  timeline.tracks[0]!.locked = false;

  assert.equal(storeAny.removeSelectedKeyframes(), true);
  assert.deepEqual(
    liveA.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
    [
      { timeMs: 1000, properties: { rotateZ: 45 } },
      { timeMs: 1500, properties: { scale: 1.5 } }
    ]
  );

  // Switching to clipB resets multi-keyframe selection
  storeAny.selectChannelKeyframe(clipA.id, liveA.keyframes![0]!.id, "rotation");
  timeline.setSelectedClip(clipB.id);
  assert.equal(storeAny.selectedKeyframeKeys.length, 0);
});

test("camera clip parent-track lock blocks batch move/stretch/delete while unlocked allows multi-channel edits", () => {
  const { timeline } = setupStores();
  timeline.loadTimeline([createTrack("parent_track")]);
  const camClip = timeline.addCameraClip({
    trackId: "parent_track",
    startTime: 0,
    duration: 5000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0, fov: 40 }
  })!;
  const kf1 = timeline.addClipKeyframe(camClip.id, { timeMs: 1000, properties: { camX: 100, fov: 50 } })!;
  const kf2 = timeline.addClipKeyframe(camClip.id, { timeMs: 2000, properties: { camX: 250, rotateZ: 15 } })!;
  const storeAny = timeline as Record<string, any>;

  storeAny.selectChannelKeyframe(camClip.id, kf1.id, "position");
  storeAny.toggleKeyframeSelection(camClip.id, kf2.id, "position");

  // Lock parent track -> blocks batch mutations on child camera sub-track
  timeline.tracks[0]!.locked = true;
  assert.equal(storeAny.moveSelectedKeyframes(400), false);
  assert.equal(storeAny.stretchSelectedKeyframes("right", 3000), false);
  assert.equal(storeAny.removeSelectedKeyframes(), false);
  assert.deepEqual(
    camClip.keyframes!.map((kf) => kf.timeMs),
    [1000, 2000]
  );

  // Unlock parent track -> batch move moves ONLY camX, leaving fov at 1000ms and rotateZ at 2000ms
  timeline.tracks[0]!.locked = false;
  assert.equal(storeAny.moveSelectedKeyframes(500), true);
  assert.deepEqual(
    camClip.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
    [
      { timeMs: 1000, properties: { fov: 50 } },
      { timeMs: 1500, properties: { camX: 100 } },
      { timeMs: 2000, properties: { rotateZ: 15 } },
      { timeMs: 2500, properties: { camX: 250 } }
    ]
  );
});

test("useTimelineInteractions keeps transient drag state until mouseup, suppresses trailing click, and supports Alt time-stretch", async () => {
  await withDomStubs((dispatchWindow) => {
    const { timeline, danmuStore, audioStore } = setupStores();
    const clip = createResourceClip("clip_drag", "track_1", {
      keyframes: [
        { id: "kf_1", timeMs: 1000, properties: { x: "20%", scale: 1.2 } },
        { id: "kf_2", timeMs: 2000, properties: { x: "60%" } },
        { id: "kf_3", timeMs: 3000, properties: { x: "90%" } }
      ]
    });
    timeline.loadTimeline([createTrack("track_1", [clip])]);
    timeline.setSnapEnabled(false);

    const scope = effectScope();
    const interactions = scope.run(() =>
      useTimelineInteractions({
        timelineStore: timeline,
        danmuStore,
        audioStore,
        pixelsPerSecond: ref(100), // 100px = 1000ms
        editingGroupId: ref(null),
        getTrackType: (track) => track.type ?? null,
        getClipTimelineType: () => "danmu"
      })
    )!;

    // Select kf_1(position), kf_2(position), kf_3(position) via Shift+Click
    interactions.selectKeyframeMarker(clip, { id: "kf_1", isBase: false }, mouseEvent(100), "position");
    interactions.selectKeyframeMarker(
      clip,
      { id: "kf_2", isBase: false },
      mouseEvent(200, { shiftKey: true }),
      "position"
    );
    interactions.selectKeyframeMarker(
      clip,
      { id: "kf_3", isBase: false },
      mouseEvent(300, { shiftKey: true }),
      "position"
    );

    const storeAny = timeline as Record<string, any>;
    assert.equal(storeAny.selectedKeyframeKeys.length, 3);

    // Drag kf_2 right by 50px (+500ms): store must NOT mutate during mousemove
    interactions.startDragKeyframe(
      mouseEvent(200),
      clip,
      { id: "kf_2", timeMs: 2000, isBase: false },
      "position"
    );
    dispatchWindow("mousemove", { clientX: 250, shiftKey: false, altKey: false });

    const liveClip = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
    // Store timestamps unchanged during drag!
    assert.deepEqual(
      liveClip.keyframes!.map((kf) => kf.timeMs),
      [1000, 2000, 3000]
    );
    // Visual style for position diamonds reflects transient +500ms, while kf_1's unselected scale diamond stays at 1000ms
    assert.equal(
      interactions.getKeyframeMarkerStyle(liveClip, { id: "kf_1", timeMs: 1000 }, "position").left,
      "150px"
    );
    assert.equal(
      interactions.getKeyframeMarkerStyle(liveClip, { id: "kf_1", timeMs: 1000 }, "scale").left,
      "100px"
    );
    assert.equal(
      interactions.getKeyframeMarkerStyle(liveClip, { id: "kf_3", timeMs: 3000 }, "position").left,
      "350px"
    );

    // Mouseup commits once and trailing click does not collapse selection
    dispatchWindow("mouseup", { clientX: 250, shiftKey: false, altKey: false });
    assert.deepEqual(
      liveClip.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
      [
        { timeMs: 1000, properties: { scale: 1.2 } },
        { timeMs: 1500, properties: { x: "20%" } },
        { timeMs: 2500, properties: { x: "60%" } },
        { timeMs: 3500, properties: { x: "90%" } }
      ]
    );

    const movedKf3 = liveClip.keyframes!.find((kf) => kf.timeMs === 3500)!;
    // Trailing click after drag must be suppressed so selection stays multi-selected
    interactions.selectKeyframeMarker(liveClip, { id: movedKf3.id, isBase: false }, mouseEvent(350), "position");
    assert.equal(storeAny.selectedKeyframeKeys.length, 3);

    // Alt-drag right boundary (movedKf3 at 3500ms) right by +200px (+2000ms -> 5500ms around anchor 1500ms, ratio = 2.0)
    interactions.startDragKeyframe(
      mouseEvent(350, { altKey: true }),
      liveClip,
      { id: movedKf3.id, timeMs: 3500, isBase: false },
      "position"
    );
    dispatchWindow("mousemove", { clientX: 550, shiftKey: false, altKey: true });
    // Store untouched mid-drag
    assert.deepEqual(
      liveClip.keyframes!.map((kf) => kf.timeMs),
      [1000, 1500, 2500, 3500]
    );
    // Transient stretch preview doubles distance from 1500ms anchor: 1500, 3500, 5500
    const movedKf2 = liveClip.keyframes!.find((kf) => kf.timeMs === 2500)!;
    assert.equal(
      interactions.getKeyframeMarkerStyle(liveClip, { id: movedKf2.id, timeMs: 2500 }, "position").left,
      "350px"
    );
    assert.equal(
      interactions.getKeyframeMarkerStyle(liveClip, { id: movedKf3.id, timeMs: 3500 }, "position").left,
      "550px"
    );

    dispatchWindow("mouseup", { clientX: 550, shiftKey: false, altKey: true });
    assert.deepEqual(
      liveClip.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
      [
        { timeMs: 1000, properties: { scale: 1.2 } },
        { timeMs: 1500, properties: { x: "20%" } },
        { timeMs: 3500, properties: { x: "60%" } },
        { timeMs: 5500, properties: { x: "90%" } }
      ]
    );

    scope.stop();
  });
});

test("useProjectHistory records single undo step for batch move, Alt stretch, and batch delete, and restores selectedKeyframeKeys", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const windowListeners = new Map<string, Set<(event: unknown, capture?: boolean) => void>>();

  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      windowListeners.get(type)?.delete(cb);
    }
  };
  Object.defineProperty(globalThis, "navigator", { value: { platform: "Win32" }, configurable: true });
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};

  const dispatchKeyDown = (event: Record<string, unknown>) => {
    for (const cb of [...(windowListeners.get("keydown") ?? [])]) cb(event);
  };

  const noop = () => null;
  const { createApp } = createRenderer({
    patchProp: noop,
    insert: noop,
    remove: noop,
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText: noop,
    setElementText: noop,
    parentNode: noop,
    nextSibling: noop
  });

  try {
    const { timeline } = setupStores();
    const clip = createResourceClip("clip_hist", "track_1", {
      keyframes: [
        { id: "kf_1", timeMs: 1000, properties: { x: "20%", scale: 1.5 } },
        { id: "kf_2", timeMs: 2000, properties: { x: "60%" } },
        { id: "kf_3", timeMs: 3000, properties: { x: "90%" } }
      ]
    });
    const isHydrating = ref(true);
    const Host = defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_kf_hist");
        return () => h("div");
      }
    });
    const app = createApp(Host);
    app.use(i18n);
    app.mount({} as never);

    try {
      timeline.loadTimeline([createTrack("track_1", [clip])]);
      isHydrating.value = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      timeline.selectChannelKeyframe("clip_hist", "kf_1", "position");
      timeline.toggleKeyframeSelection("clip_hist", "kf_2", "position");
      timeline.toggleKeyframeSelection("clip_hist", "kf_3", "position");
      assert.equal(timeline.selectedKeyframeKeys.length, 3);

      // 1. Batch move -> 1 history entry
      assert.equal(timeline.moveSelectedKeyframes(500), true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      let live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => kf.timeMs),
        [1000, 1500, 2500, 3500]
      );

      // 2. Alt stretch -> 1 history entry
      assert.equal(timeline.stretchSelectedKeyframes("right", 5500), true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => kf.timeMs),
        [1000, 1500, 3500, 5500]
      );

      // 3. Batch delete -> 1 history entry
      assert.equal(timeline.removeSelectedKeyframes(), true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
        [{ timeMs: 1000, properties: { scale: 1.5 } }]
      );

      const ctrlZ = {
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      };

      // Undo #1 restores stretched keyframes & 3-key selection
      dispatchKeyDown(ctrlZ);
      await new Promise((resolve) => setTimeout(resolve, 20));
      live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => kf.timeMs),
        [1000, 1500, 3500, 5500]
      );
      assert.equal(timeline.selectedKeyframeKeys.length, 3);

      // Undo #2 restores batch-moved keyframes
      dispatchKeyDown(ctrlZ);
      await new Promise((resolve) => setTimeout(resolve, 20));
      live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => kf.timeMs),
        [1000, 1500, 2500, 3500]
      );

      // Undo #3 restores original pre-move keyframes
      dispatchKeyDown(ctrlZ);
      await new Promise((resolve) => setTimeout(resolve, 20));
      live = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual(
        live.keyframes!.map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
        [
          { timeMs: 1000, properties: { x: "20%", scale: 1.5 } },
          { timeMs: 2000, properties: { x: "60%" } },
          { timeMs: 3000, properties: { x: "90%" } }
        ]
      );
    } finally {
      app.unmount();
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
  }
});
