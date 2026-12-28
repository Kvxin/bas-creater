import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, h, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { TextDanmu } from "../src/types/danmu";
import type {
  KeyframeSelectionKey,
  TimelineCameraClip,
  TimelineResourceClip,
  TimelineTrack
} from "../src/types/timeline";
import { CAMERA_BASE_KEYFRAME_ID, DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { compileTimelineToBas } from "../src/core/compiler";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import * as keyframeChannels from "../src/core/keyframeChannels";
import { GLOBAL_COMMANDS } from "../src/config/menus";
import { i18n } from "../src/i18n";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const createTextDanmu = (id = "text_1"): TextDanmu => ({
  id,
  type: "text",
  content: "批量缓动测试",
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
    danmu
  };
};

test("pure resolveBatchEasingTargets and summarizeBatchKeyframeEasing deduplicate multi-channel keyframes, skip base/locked, and detect mixed vs canonical equality", () => {
  const resolveBatchEasingTargets = (keyframeChannels as Record<string, any>).resolveBatchEasingTargets;
  const summarizeBatchKeyframeEasing = (keyframeChannels as Record<string, any>).summarizeBatchKeyframeEasing;
  assert.equal(typeof resolveBatchEasingTargets, "function", "resolveBatchEasingTargets must exist");
  assert.equal(typeof summarizeBatchKeyframeEasing, "function", "summarizeBatchKeyframeEasing must exist");

  const clip1 = createResourceClip("clip_1", "track_1", {
    keyframes: [
      { id: "kf_1", timeMs: 1000, properties: { x: "30%", scale: 1.4 }, interpolation: "linear", easing: "steps(4, jump-end)" },
      { id: "kf_2", timeMs: 2000, properties: { x: "70%" }, interpolation: "linear", easing: "steps(4, end)" },
      { id: "kf_3", timeMs: 3000, properties: { x: "90%" }, interpolation: "step" }
    ]
  });
  const clipLocked = createResourceClip("clip_locked", "track_locked", {
    keyframes: [{ id: "kf_locked", timeMs: 1000, properties: { x: "40%" }, interpolation: "linear" }]
  });
  const camClip = createCameraClip("cam_1", "cam_sub", {
    keyframes: [{ id: "ckf_1", timeMs: 1500, properties: { camX: 12 }, interpolation: "linear" }]
  });

  const tracks: TimelineTrack[] = [
    createTrack("track_1", [clip1], {
      subTracks: [
        {
          id: "cam_sub",
          kind: "camera",
          name: "Cam",
          type: "danmu",
          visible: true,
          locked: false,
          clips: [camClip]
        }
      ]
    }),
    createTrack("track_locked", [clipLocked], { locked: true })
  ];

  // Selecting 2 channels on kf_1 plus kf_2 -> deduplicates to 2 unique keyframes; base & locked are skipped
  const keysSameCanonical: KeyframeSelectionKey[] = [
    { clipId: "clip_1", keyframeId: BASE_KEYFRAME_ID, channel: "position" },
    { clipId: "clip_1", keyframeId: "kf_1", channel: "position" },
    { clipId: "clip_1", keyframeId: "kf_1", channel: "scale" },
    { clipId: "clip_1", keyframeId: "kf_2", channel: "position" },
    { clipId: "clip_locked", keyframeId: "kf_locked", channel: "position" }
  ];
  const resolvedSame = resolveBatchEasingTargets(tracks, keysSameCanonical);
  assert.equal(resolvedSame.editable.length, 2);
  assert.equal(resolvedSame.skippedBaseCount, 1);
  assert.equal(resolvedSame.lockedCount, 1);
  assert.equal(resolvedSame.supportsFullEasing, true);

  // steps(4, jump-end) and steps(4, end) normalize to the same canonical steps(4, end)
  const summarySame = summarizeBatchKeyframeEasing(resolvedSame.editable);
  assert.equal(summarySame.editableCount, 2);
  assert.equal(summarySame.isMixed, false);
  assert.equal(summarySame.mode, "steps");
  assert.equal(summarySame.canonicalEasing, "steps(4, end)");
  assert.deepEqual(summarySame.steps, { count: 4, position: "end" });

  // Single unique keyframe across 2 channels -> editableCount is 1 (not batch mode)
  const singleMultiChannel = resolveBatchEasingTargets(tracks, [
    { clipId: "clip_1", keyframeId: "kf_1", channel: "position" },
    { clipId: "clip_1", keyframeId: "kf_1", channel: "scale" }
  ]);
  assert.equal(singleMultiChannel.editable.length, 1);

  // Including kf_3 (step) makes summary mixed
  const resolvedMixed = resolveBatchEasingTargets(tracks, [
    { clipId: "clip_1", keyframeId: "kf_1", channel: "position" },
    { clipId: "clip_1", keyframeId: "kf_3", channel: "position" }
  ]);
  const summaryMixed = summarizeBatchKeyframeEasing(resolvedMixed.editable);
  assert.equal(summaryMixed.isMixed, true);
  assert.equal(summaryMixed.mode, "mixed");

  // Mixed resource + camera supports full easing (PR #101 + #95)
  const resolvedWithCam = resolveBatchEasingTargets(tracks, [
    { clipId: "clip_1", keyframeId: "kf_1", channel: "position" },
    { clipId: "cam_1", keyframeId: CAMERA_BASE_KEYFRAME_ID, channel: "position" },
    { clipId: "cam_1", keyframeId: "ckf_1", channel: "position" }
  ]);
  assert.equal(resolvedWithCam.editable.length, 2);
  assert.equal(resolvedWithCam.hasCamera, true);
  assert.equal(resolvedWithCam.supportsFullEasing, true);
});

test("store batchUpdateKeyframesEasing updates same-clip and cross-clip resource keyframes, canonicalizes easing, cleans linear easing, and compiles valid BAS", () => {
  const { timeline, danmu } = setupStores();
  const clipA = createResourceClip("clip_a", "track_1", {
    keyframes: [
      { id: "kf_a1", timeMs: 1000, properties: { x: "30%", scale: 1.5 }, interpolation: "linear" },
      { id: "kf_a2", timeMs: 2000, properties: { x: "60%" }, interpolation: "step" }
    ]
  });
  const clipB = createResourceClip("clip_b", "track_2", {
    startTime: 2500,
    keyframes: [
      { id: "kf_b1", timeMs: 500, properties: { x: "80%" }, interpolation: "linear", easing: "ease-in" }
    ]
  });
  timeline.loadTimeline([createTrack("track_1", [clipA]), createTrack("track_2", [clipB])]);

  const storeAny = timeline as Record<string, any>;
  assert.equal(typeof storeAny.batchUpdateKeyframesEasing, "function", "timeline.batchUpdateKeyframesEasing must exist");

  const multiClipKeys: KeyframeSelectionKey[] = [
    { clipId: "clip_a", keyframeId: BASE_KEYFRAME_ID, channel: "position" },
    { clipId: "clip_a", keyframeId: "kf_a1", channel: "position" },
    { clipId: "clip_a", keyframeId: "kf_a1", channel: "scale" },
    { clipId: "clip_a", keyframeId: "kf_a2", channel: "position" },
    { clipId: "clip_b", keyframeId: "kf_b1", channel: "position" }
  ];
  timeline.selectedKeyframeKeys = multiClipKeys;

  // Invalid easing is rejected without mutation
  const rejected = storeAny.batchUpdateKeyframesEasing(multiClipKeys, {
    interpolation: "linear",
    easing: "cubic-bezier(2, 0, 0.5, 1)"
  });
  assert.equal(rejected.updatedCount, 0);
  assert.equal(clipA.keyframes![1]!.interpolation, "step");

  // Apply custom cubic-bezier with whitespace/precision normalization across both clips
  const appliedBezier = storeAny.batchUpdateKeyframesEasing(multiClipKeys, {
    interpolation: "linear",
    easing: "cubic-bezier(0.1000, 0.2, 0.30, 1)"
  });
  assert.equal(appliedBezier.updatedCount, 3);
  assert.equal(clipA.keyframes![0]!.interpolation, "linear");
  assert.equal(clipA.keyframes![0]!.easing, "cubic-bezier(0.1, 0.2, 0.3, 1)");
  assert.equal(clipA.keyframes![1]!.interpolation, "linear");
  assert.equal(clipA.keyframes![1]!.easing, "cubic-bezier(0.1, 0.2, 0.3, 1)");
  assert.equal(clipB.keyframes![0]!.easing, "cubic-bezier(0.1, 0.2, 0.3, 1)");
  // Selection preserved
  assert.equal(timeline.selectedKeyframeKeys.length, 5);

  // BAS compiler & real public/bas.js parseBas pass
  const bas = compileTimelineToBas(timeline.tracks, [danmu]);
  assert.match(bas, /cubic-bezier\(0\.1,\s*0\.2,\s*0\.3,\s*1\)/);
  assert.ok(parseBas(bas));

  // Switching back to linear removes redundant easing field
  const appliedLinear = storeAny.batchUpdateKeyframesEasing(multiClipKeys, { interpolation: "linear" });
  assert.equal(appliedLinear.updatedCount, 3);
  assert.equal(clipA.keyframes![0]!.easing, undefined);
  assert.equal("easing" in clipA.keyframes![0]!, false);
  assert.equal("easing" in clipB.keyframes![0]!, false);

  // Switching to step sets interpolation: "step" and omits easing
  const appliedStep = storeAny.batchUpdateKeyframesEasing(multiClipKeys, { interpolation: "step" });
  assert.equal(appliedStep.updatedCount, 3);
  assert.equal(clipA.keyframes![0]!.interpolation, "step");
  assert.equal(clipB.keyframes![0]!.interpolation, "step");
});

test("camera keyframes support full batch easing (presets, cubic-bezier, steps), enforce parent-track lock, expose menu presets, and compile valid BAS", () => {
  const { timeline, danmu } = setupStores();
  const resClip = createResourceClip("clip_res", "track_1", {
    threeD: true,
    keyframes: [{ id: "kf_r1", timeMs: 1000, properties: { x: "50%" }, interpolation: "linear" }]
  });
  const camClip = createCameraClip("clip_cam", "cam_sub", {
    keyframes: [
      { id: "ckf_1", timeMs: 1000, properties: { camX: 50 }, interpolation: "linear" },
      { id: "ckf_2", timeMs: 2000, properties: { camX: 120 }, interpolation: "step" }
    ]
  });
  timeline.loadTimeline([
    createTrack("track_1", [resClip], {
      subTracks: [
        {
          id: "cam_sub",
          kind: "camera",
          name: "Cam",
          type: "danmu",
          visible: true,
          locked: false,
          clips: [camClip]
        }
      ]
    })
  ]);

  const storeAny = timeline as Record<string, any>;
  const mixedKeys: KeyframeSelectionKey[] = [
    { clipId: "clip_res", keyframeId: "kf_r1", channel: "position" },
    { clipId: "clip_cam", keyframeId: "ckf_1", channel: "position" },
    { clipId: "clip_cam", keyframeId: "ckf_2", channel: "position" }
  ];

  // Full easing updates both resource and camera keyframes uniformly
  const appliedEaseOut = storeAny.batchUpdateKeyframesEasing(mixedKeys, {
    interpolation: "linear",
    easing: "ease-out"
  });
  assert.equal(appliedEaseOut.updatedCount, 3);
  assert.equal(appliedEaseOut.resourceUpdatedCount, 1);
  assert.equal(appliedEaseOut.cameraUpdatedCount, 2);
  assert.equal(appliedEaseOut.skippedCameraUnsupportedCount, 0);
  assert.equal(resClip.keyframes![0]!.easing, "ease-out");
  assert.equal(camClip.keyframes![0]!.easing, "ease-out");
  assert.equal(camClip.keyframes![1]!.interpolation, "linear");
  assert.equal(camClip.keyframes![1]!.easing, "ease-out");

  // Batch summary reflects unified non-linear easing across resource + camera keyframes
  const unifiedResolution = keyframeChannels.resolveBatchEasingTargets(timeline.tracks, mixedKeys);
  const unifiedSummary = keyframeChannels.summarizeBatchKeyframeEasing(unifiedResolution.editable);
  assert.equal(unifiedSummary.isMixed, false);
  assert.equal(unifiedSummary.mode, "ease-out");
  assert.equal(unifiedSummary.supportsFullEasing, true);

  // Custom cubic-bezier and steps(...) apply to camera keyframes and pass real public/bas.js parseBas
  const appliedBezier = storeAny.batchUpdateKeyframesEasing(mixedKeys, {
    interpolation: "linear",
    easing: "cubic-bezier(0.34, 1.56, 0.64, 1)"
  });
  assert.equal(appliedBezier.cameraUpdatedCount, 2);
  assert.equal(camClip.keyframes![0]!.easing, "cubic-bezier(0.34, 1.56, 0.64, 1)");
  const basBezier = compileTimelineToBas(timeline.tracks, [danmu]);
  assert.ok(parseBas(basBezier));

  const appliedSteps = storeAny.batchUpdateKeyframesEasing(mixedKeys, {
    interpolation: "linear",
    easing: "steps(4, jump-end)"
  });
  assert.equal(appliedSteps.cameraUpdatedCount, 2);
  assert.equal(camClip.keyframes![0]!.easing, "steps(4, end)");
  const basSteps = compileTimelineToBas(timeline.tracks, [danmu]);
  assert.ok(parseBas(basSteps));

  // Parent track lock blocks batch easing updates on child camera sub-track and resource track
  timeline.tracks[0]!.locked = true;
  const blocked = storeAny.batchUpdateKeyframesEasing(mixedKeys, { interpolation: "step" });
  assert.equal(blocked.updatedCount, 0);
  assert.equal(blocked.skippedLockedCount, 3);
  timeline.tracks[0]!.locked = false;

  // Common step interpolation updates both resource and camera keyframes and clears easing
  const commonStep = storeAny.batchUpdateKeyframesEasing(mixedKeys, { interpolation: "step" });
  assert.equal(commonStep.resourceUpdatedCount, 1);
  assert.equal(commonStep.cameraUpdatedCount, 2);
  assert.equal(resClip.keyframes![0]!.interpolation, "step");
  assert.equal(resClip.keyframes![0]!.easing, undefined);
  assert.equal(camClip.keyframes![0]!.interpolation, "step");
  assert.equal(camClip.keyframes![0]!.easing, undefined);
  assert.equal(camClip.keyframes![1]!.interpolation, "step");

  // Context menu action reuses batchUpdateKeyframesEasing including ease-out on camera keyframes
  timeline.selectedKeyframeKeys = [
    { clipId: "clip_cam", keyframeId: "ckf_1", channel: "position" },
    { clipId: "clip_cam", keyframeId: "ckf_2", channel: "position" }
  ];
  GLOBAL_COMMANDS["keyframe.easing.easeOut"]?.({
    clipId: "clip_cam",
    keyframeId: "ckf_1",
    channel: "position",
    isBase: false
  });
  assert.equal(camClip.keyframes![0]!.interpolation, "linear");
  assert.equal(camClip.keyframes![0]!.easing, "ease-out");
  assert.equal(camClip.keyframes![1]!.interpolation, "linear");
  assert.equal(camClip.keyframes![1]!.easing, "ease-out");

  GLOBAL_COMMANDS["keyframe.easing.linear"]?.({
    clipId: "clip_cam",
    keyframeId: "ckf_1",
    channel: "position",
    isBase: false
  });
  assert.equal(camClip.keyframes![0]!.interpolation, "linear");
  assert.equal(camClip.keyframes![0]!.easing, undefined);
  assert.equal(camClip.keyframes![1]!.interpolation, "linear");
  assert.equal(camClip.keyframes![1]!.easing, undefined);
});

test("useProjectHistory records single undo step for cross-clip batch easing and restores each keyframe original easing + selection", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const windowListeners = new Map<string, Set<(event: unknown) => void>>();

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
    const clip1 = createResourceClip("clip_h1", "track_1", {
      keyframes: [
        { id: "kf_1", timeMs: 1000, properties: { x: "20%", scale: 1.5 }, interpolation: "linear" },
        { id: "kf_2", timeMs: 2000, properties: { x: "60%" }, interpolation: "step" }
      ]
    });
    const clip2 = createResourceClip("clip_h2", "track_2", {
      keyframes: [
        { id: "kf_3", timeMs: 1500, properties: { opacity: 0.4 }, interpolation: "linear", easing: "ease-in" }
      ]
    });

    const isHydrating = ref(true);
    const Host = defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_batch_easing_hist");
        return () => h("div");
      }
    });
    const app = createApp(Host);
    app.use(i18n);
    app.mount({} as never);

    try {
      timeline.loadTimeline([createTrack("track_1", [clip1]), createTrack("track_2", [clip2])]);
      const keys: KeyframeSelectionKey[] = [
        { clipId: "clip_h1", keyframeId: "kf_1", channel: "position" },
        { clipId: "clip_h1", keyframeId: "kf_1", channel: "scale" },
        { clipId: "clip_h1", keyframeId: "kf_2", channel: "position" },
        { clipId: "clip_h2", keyframeId: "kf_3", channel: "opacity" }
      ];
      timeline.selectedKeyframeKeys = keys;
      isHydrating.value = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      const storeAny = timeline as Record<string, any>;
      const res = storeAny.batchUpdateKeyframesEasing(keys, {
        interpolation: "linear",
        easing: "ease-out"
      });
      assert.equal(res.updatedCount, 3);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const live1 = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      const live2 = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
      assert.equal(live1.keyframes![0]!.easing, "ease-out");
      assert.equal(live1.keyframes![1]!.interpolation, "linear");
      assert.equal(live1.keyframes![1]!.easing, "ease-out");
      assert.equal(live2.keyframes![0]!.easing, "ease-out");

      // Single Ctrl+Z reverts all 3 keyframes back to their distinct original interpolation/easing values
      dispatchKeyDown({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      const undone1 = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      const undone2 = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
      assert.equal(undone1.keyframes![0]!.interpolation, "linear");
      assert.equal(undone1.keyframes![0]!.easing, undefined);
      assert.equal(undone1.keyframes![1]!.interpolation, "step");
      assert.equal(undone1.keyframes![1]!.easing, undefined);
      assert.equal(undone2.keyframes![0]!.interpolation, "linear");
      assert.equal(undone2.keyframes![0]!.easing, "ease-in");
      assert.equal(timeline.selectedKeyframeKeys.length, 4);

      // Re-applying ease-out and then calling batchUpdateKeyframesEasing with identical easing is a no-op (no extra undo step)
      assert.equal(
        storeAny.batchUpdateKeyframesEasing(keys, { interpolation: "linear", easing: "ease-out" }).updatedCount,
        3
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(
        storeAny.batchUpdateKeyframesEasing(keys, { interpolation: "linear", easing: "ease-out" }).updatedCount,
        0
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      dispatchKeyDown({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const undoneAfterNoop = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.equal(undoneAfterNoop.keyframes![1]!.interpolation, "step");

      // Redo restores the cross-clip batch easing in the same single history step.
      dispatchKeyDown({
        key: "y",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 89,
        target: null,
        preventDefault: () => {}
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const redone1 = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      const redone2 = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
      assert.equal(redone1.keyframes![0]!.easing, "ease-out");
      assert.equal(redone1.keyframes![1]!.easing, "ease-out");
      assert.equal(redone2.keyframes![0]!.easing, "ease-out");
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

test("toggleKeyframeSelection with null channel (All-channels inspector row) toggles all channels of multi-channel keyframes and preserves null channel filter", () => {
  const { timeline } = setupStores();
  const clip = createResourceClip("clip_row", "track_1", {
    keyframes: [
      { id: "kf_1", timeMs: 1000, properties: { x: "30%", scale: 1.5 }, interpolation: "linear" },
      { id: "kf_2", timeMs: 2000, properties: { opacity: 0.4 }, interpolation: "linear" }
    ]
  });
  timeline.loadTimeline([createTrack("track_1", [clip])]);
  timeline.setSelectedClip("clip_row");

  // Simulate timeline multi-channel selection on kf_1 (position + scale) + kf_2 (opacity), then switching filter to All (null)
  timeline.selectChannelKeyframe("clip_row", "kf_1", "position");
  timeline.toggleKeyframeSelection("clip_row", "kf_1", "scale");
  timeline.toggleKeyframeSelection("clip_row", "kf_2", "opacity");
  timeline.setSelectedKeyframeChannel(null);

  // Deselecting kf_1 row in All-channels view must remove BOTH position & scale entries in one click and keep channel filter null
  timeline.toggleKeyframeSelection("clip_row", "kf_1", null);
  assert.equal(timeline.selectedKeyframeChannel, null);
  assert.deepEqual(timeline.selectedKeyframeKeys, [
    { clipId: "clip_row", keyframeId: "kf_2", channel: "opacity" }
  ]);

  // Re-selecting kf_1 row in All-channels view selects all channels on kf_1 so batch delete removes the whole keyframe
  timeline.toggleKeyframeSelection("clip_row", "kf_1", null);
  assert.equal(timeline.selectedKeyframeChannel, null);
  assert.equal(
    keyframeChannels.resolveBatchEasingTargets(timeline.tracks, timeline.selectedKeyframeKeys).editable.length,
    2
  );
  assert.equal(timeline.removeSelectedKeyframes(), true);
  assert.deepEqual((timeline.tracks[0]!.clips[0] as TimelineResourceClip).keyframes, []);
});
