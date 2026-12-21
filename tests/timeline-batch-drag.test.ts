import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, effectScope, h, nextTick, ref, watch } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { TimelineCameraClip, TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import {
  collectTimelineSnapCandidates,
  findMarqueeHitClipIds,
  getMinClipDurationMs,
  normalizeMarqueeRect,
  resolveBatchClipDragDelta
} from "../src/core/timeline";
import { computeAlignClipsToPlayhead, computeStaggerClipStarts } from "../src/core/timelineTracks";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";

const makeTrack = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...extra
});

const makeTextClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration = 500,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "res_text",
  trackId,
  startTime,
  duration,
  keyframes: [],
  ...extra
});

const withDomStubs = async (fn: (dispatchWindow: (type: string, event: Record<string, unknown>) => void) => Promise<void> | void) => {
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

const setupInteraction = (tracks: TimelineTrack[], pixelsPerSecond = 100) => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "res_text",
    type: "text",
    binId: null,
    danmu: { id: "res_text", type: "text", content: "hi" }
  });
  const timelineStore = useTimelineStore();
  const danmuStore = useDanmuStore();
  const audioStore = useAudioStore();
  timelineStore.loadTimeline(tracks);
  timelineStore.setSnapEnabled(false);

  const scope = effectScope();
  const interactions = scope.run(() =>
    useTimelineInteractions({
      timelineStore,
      danmuStore,
      audioStore,
      pixelsPerSecond: ref(pixelsPerSecond),
      editingGroupId: ref(null),
      getTrackType: (track) => track.type ?? null,
      getClipTimelineType: (clip) => (clip.kind === "resource" && clip.resourceId === "res_audio" ? "audio" : "danmu")
    })
  )!;

  return { timelineStore, interactions, dispose: () => scope.stop() };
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

test("collectTimelineSnapCandidates excludes all clips and keyframes in excludeClipIds while keeping others", () => {
  const lockedAudio = makeTextClip("audio_0", "t_audio", 0, 1200, { resourceId: "res_audio" });
  const sub1 = makeTextClip("sub_1", "t_sub", 300, 400, {
    keyframes: [{ id: "kf_1", timeMs: 150, properties: { opacity: 0.5 } }]
  });
  const sub2 = makeTextClip("sub_2", "t_sub", 900, 400, {
    keyframes: [{ id: "kf_2", timeMs: 100, properties: { opacity: 0.5 } }]
  });
  const other = makeTextClip("other", "t_other", 2000, 500);

  const candidates = collectTimelineSnapCandidates({
    tracks: [
      makeTrack("t_audio", [lockedAudio], { type: "audio", locked: true }),
      makeTrack("t_sub", [sub1, sub2]),
      makeTrack("t_other", [other])
    ],
    markers: [{ id: "m1", timeMs: 1600 }],
    playheadTimeMs: 250,
    excludeClipIds: new Set(["sub_1", "sub_2"])
  });

  const times = candidates.map((c) => c.timeMs);
  assert.deepEqual(times, [0, 250, 1200, 1600, 2000, 2500]);
});

test("batch drag: locked audio at 0ms does not block subtitles at 300/900ms shifting left to 0/600ms, no mid-drag store write, single batch flush", async () => {
  await withDomStubs(async (dispatchWindow) => {
    const audioClip = makeTextClip("audio_0", "t_audio", 0, 2000, { resourceId: "res_audio" });
    const sub1 = makeTextClip("sub_1", "t_sub", 300, 400);
    const sub2 = makeTextClip("sub_2", "t_sub", 900, 400);
    const { timelineStore, interactions, dispose } = setupInteraction(
      [
        makeTrack("t_audio", [audioClip], { type: "audio", locked: true }),
        makeTrack("t_sub", [sub1, sub2])
      ],
      100 // 100 px/s -> 10 ms/px
    );
    try {
      timelineStore.setSelectedClips(["audio_0", "sub_1", "sub_2"], "sub_2");

      let storeWrites = 0;
      let scheduledFlushes = 0;
      let scheduled = false;
      const stopWatch = watch(
        () => timelineStore.rootTracks,
        () => {
          storeWrites += 1;
          if (!scheduled) {
            scheduled = true;
            void nextTick(() => {
              scheduled = false;
              scheduledFlushes += 1;
            });
          }
        },
        { deep: true, flush: "sync" }
      );

      // 拖第二条字幕向左 500ms (-50px @ 100px/s)
      interactions.startDragClip(mouseEvent(100), sub2);
      dispatchWindow("mousemove", { clientX: 50, clientY: 20, shiftKey: false, altKey: false });

      // 拖拽中不写 Pinia Store，但预览样式按钳制后的 -300ms 同步平移两条字幕，锁定音轨保持 0px。
      assert.equal(storeWrites, 0);
      assert.equal(interactions.getClipStyle(timelineStore.tracks[1]!.clips[0]!).left, "0px");
      assert.equal(interactions.getClipStyle(timelineStore.tracks[1]!.clips[1]!).left, "60px");
      assert.equal(interactions.getClipStyle(timelineStore.tracks[0]!.clips[0]!).left, "0px");

      dispatchWindow("mouseup", { clientX: 50, clientY: 20 });
      await nextTick();
      stopWatch();

      assert.equal(timelineStore.tracks[0]!.clips[0]!.startTime, 0);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 0);
      assert.equal(timelineStore.tracks[1]!.clips[1]!.startTime, 600);
      assert.equal(scheduledFlushes, 1);
      // 选区保持完整，支持松手后继续拖动。
      assert.deepEqual(timelineStore.selectedClipIds, ["audio_0", "sub_1", "sub_2"]);

      // 松手后忽略紧随其后的同一手势 click，第二次拖动仍移动整批。
      assert.equal(interactions.consumeSuppressedClipClick(), true);
      assert.equal(interactions.consumeSuppressedClipClick(), false);

      // 第二次拖动向右 200ms (+20px)
      const movedSub2 = timelineStore.tracks[1]!.clips[1]!;
      interactions.startDragClip(mouseEvent(50), movedSub2);
      dispatchWindow("mousemove", { clientX: 70, clientY: 20, shiftKey: false, altKey: false });
      dispatchWindow("mouseup", { clientX: 70, clientY: 20 });
      assert.equal(interactions.consumeSuppressedClipClick(), true);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 200);
      assert.equal(timelineStore.tracks[1]!.clips[1]!.startTime, 800);

      // 原地单击（无位移）不抑制 click，保留切回单选行为。
      interactions.startDragClip(mouseEvent(70), timelineStore.tracks[1]!.clips[1]!);
      dispatchWindow("mouseup", { clientX: 70, clientY: 20 });
      assert.equal(interactions.consumeSuppressedClipClick(), false);
    } finally {
      dispose();
    }
  });
});

test("batch drag: camera clip inside locked parent track is skipped via isTrackLocked", async () => {
  await withDomStubs((dispatchWindow) => {
    const camClip: TimelineCameraClip = {
      id: "cam_1",
      kind: "camera",
      trackId: "sub_cam",
      startTime: 0,
      duration: 1000,
      model: "one-node",
      scope: "track",
      camera: { camX: 0, camY: 0, camZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0, fov: 60 },
      keyframes: []
    };
    const sub1 = makeTextClip("sub_1", "t_sub", 400, 400);
    const sub2 = makeTextClip("sub_2", "t_sub", 800, 400);
    const { timelineStore, interactions, dispose } = setupInteraction(
      [
        makeTrack("t_locked_parent", [], {
          locked: true,
          subTracks: [{ id: "sub_cam", kind: "camera", name: "Cam", visible: true, locked: false, clips: [camClip] }]
        }),
        makeTrack("t_sub", [sub1, sub2])
      ],
      100
    );
    try {
      timelineStore.setSelectedClips(["cam_1", "sub_1", "sub_2"], "sub_2");
      interactions.startDragClip(mouseEvent(100), sub2);
      // 拖动向左 300ms (-30px) 并按住 Alt：仅未锁定字幕左移，摄像机子轨不动且不触发 Alt 复制。
      dispatchWindow("mousemove", { clientX: 70, clientY: 20, shiftKey: false, altKey: true });
      assert.equal(interactions.isAltDragCopy.value, false);
      dispatchWindow("mouseup", { clientX: 70, clientY: 20 });

      assert.equal(timelineStore.tracks[0]!.subTracks![0]!.clips[0]!.startTime, 0);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 100);
      assert.equal(timelineStore.tracks[1]!.clips[1]!.startTime, 500);
      assert.equal(timelineStore.tracks[1]!.clips.length, 2);
    } finally {
      dispose();
    }
  });
});

test("batch drag: locked audio remains a snap target while moved clips do not self-snap, and snap respects minStart clamp", async () => {
  await withDomStubs((dispatchWindow) => {
    const audioClip = makeTextClip("audio_0", "t_audio", 0, 1200, { resourceId: "res_audio" });
    const sub1 = makeTextClip("sub_1", "t_sub", 300, 400);
    const sub2 = makeTextClip("sub_2", "t_sub", 900, 400);
    const { timelineStore, interactions, dispose } = setupInteraction(
      [
        makeTrack("t_audio", [audioClip], { type: "audio", locked: true }),
        makeTrack("t_sub", [sub1, sub2])
      ],
      100 // threshold 6px = 60ms
    );
    try {
      timelineStore.setSnapEnabled(true);
      timelineStore.setTimeDisplayMode("milliseconds");
      timelineStore.setSelectedClips(["audio_0", "sub_1", "sub_2"], "sub_2");

      // 将 sub_2 (900ms) 向右拖 280ms -> 1180ms，在 60ms 阈值内吸附到锁定音轨终点 1200ms (delta = +300ms)。
      interactions.startDragClip(mouseEvent(100), sub2);
      dispatchWindow("mousemove", { clientX: 128, clientY: 20, shiftKey: false, altKey: false });
      assert.equal(interactions.interactionSnapKind.value, "clipEnd");
      dispatchWindow("mouseup", { clientX: 128, clientY: 20 });

      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 600);
      assert.equal(timelineStore.tracks[1]!.clips[1]!.startTime, 1200);

      // 标记点位于 580ms；sub_1=600, sub_2=1200 -> 拖 sub_2 向左 610ms (raw 590ms) 会试图吸附 580ms (delta=-620ms)，
      // 但 minDelta=-600ms，因此必须钳制回 -600ms 以保持相对间距 600ms，且不报告无效 snapKind。
      timelineStore.addMarker(580);
      interactions.consumeSuppressedClipClick();
      interactions.startDragClip(mouseEvent(200), timelineStore.tracks[1]!.clips[1]!);
      dispatchWindow("mousemove", { clientX: 139, clientY: 20, shiftKey: false, altKey: false });
      assert.equal(interactions.interactionSnapKind.value, null);
      dispatchWindow("mouseup", { clientX: 139, clientY: 20 });

      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 0);
      assert.equal(timelineStore.tracks[1]!.clips[1]!.startTime, 600);
    } finally {
      dispose();
    }
  });
});

test("resolveBatchClipDragDelta pins cleanly to 0 when dragging past left edge in frame mode and avoids -0", () => {
  const pinned = resolveBatchClipDragDelta({
    rawDeltaMs: -500,
    anchorStartMs: 915,
    minStartMs: 300,
    pixelsPerSecond: 100,
    mode: "frames",
    fps: 30,
    snapEnabled: true
  });
  assert.deepEqual(pinned, { deltaMs: -300, anchorStartTimeMs: 615, kind: null });

  const zero = resolveBatchClipDragDelta({
    rawDeltaMs: -0.01,
    anchorStartMs: 0,
    minStartMs: 0,
    pixelsPerSecond: 100,
    snapEnabled: false
  });
  assert.equal(Object.is(zero.deltaMs, 0), true);
  assert.equal(Object.is(zero.anchorStartTimeMs, 0), true);
});

test("shiftClipsStartTime skips locked tracks, returns false on no-op, and re-sorts touched tracks once", () => {
  const locked = makeTextClip("l1", "t_locked", 500);
  const a = makeTextClip("a", "t1", 100);
  const b = makeTextClip("b", "t1", 600);
  const { timelineStore, dispose } = setupInteraction([
    makeTrack("t_locked", [locked], { locked: true }),
    makeTrack("t1", [a, b])
  ]);
  try {
    assert.equal(timelineStore.shiftClipsStartTime(["l1"], 200), false);
    assert.equal(timelineStore.shiftClipsStartTime(["a"], 0), false);
    assert.equal(timelineStore.shiftClipsStartTime(["a"], Number.NaN), false);
    assert.equal(timelineStore.shiftClipsStartTime([], 100), false);

    // 选 a (100ms) 向右移 1000ms，跨过 b (600ms) 后轨道片段按 startTime 重新排序。
    assert.equal(timelineStore.shiftClipsStartTime(["l1", "a", "a"], 1000), true);
    assert.equal(timelineStore.tracks[0]!.clips[0]!.startTime, 500);
    assert.deepEqual(
      timelineStore.tracks[1]!.clips.map((clip) => [clip.id, clip.startTime]),
      [
        ["b", 600],
        ["a", 1100]
      ]
    );
  } finally {
    dispose();
  }
});

test("computeAlignClipsToPlayhead and computeStaggerClipStarts order deterministically and support 0ms sequential chaining", () => {
  const items = [
    { clipId: "c_late", startTime: 900, duration: 400, trackIndex: 0, clipIndex: 1 },
    { clipId: "c_early_t2", startTime: 200, duration: 500, trackIndex: 1, clipIndex: 0 },
    { clipId: "c_early_t1", startTime: 200, duration: 300, trackIndex: 0, clipIndex: 0 }
  ];

  assert.deepEqual(computeAlignClipsToPlayhead(items, 1250.34), [
    { clipId: "c_late", startTime: 1250.3 },
    { clipId: "c_early_t2", startTime: 1250.3 },
    { clipId: "c_early_t1", startTime: 1250.3 }
  ]);
  assert.deepEqual(computeAlignClipsToPlayhead(items, -50), [
    { clipId: "c_late", startTime: 0 },
    { clipId: "c_early_t2", startTime: 0 },
    { clipId: "c_early_t1", startTime: 0 }
  ]);

  // Fixed step 100ms anchored at earliest start (200ms)
  assert.deepEqual(computeStaggerClipStarts(items, 100), [
    { clipId: "c_early_t1", startTime: 200 },
    { clipId: "c_early_t2", startTime: 300 },
    { clipId: "c_late", startTime: 400 }
  ]);

  // 0ms step chains clips end-to-end sequentially
  assert.deepEqual(computeStaggerClipStarts(items, 0), [
    { clipId: "c_early_t1", startTime: 200 },
    { clipId: "c_early_t2", startTime: 500 },
    { clipId: "c_late", startTime: 1000 }
  ]);
});

test("store batch timing actions align, equalize duration (slicing effects & keeping out-of-bounds keyframes), stagger, skip locked tracks, and undo in one step", async () => {
  await withDomStubs(async (dispatchWindow) => {
    const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
    const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });

    const lockedClip = makeTextClip("locked_c", "t_locked", 500, 1000);
    const clipA = makeTextClip("clip_a", "t_1", 100, 2000, {
      keyframes: [{ id: "kf_oob", timeMs: 1800, properties: { opacity: 0.2 } }],
      effects: [
        {
          id: "fx_1",
          pluginId: "core.fade-in",
          pluginVersion: "1.0.0",
          apiVersion: 2,
          range: [0, 1],
          span: [0, 1800],
          params: { percent: 100 },
          patch: {
            opacityLimit: [
              { at: 0, value: 0 },
              { at: 1, value: 1 }
            ]
          }
        }
      ]
    });
    const clipB = makeTextClip("clip_b", "t_2", 600, 1200);

    const { timelineStore, dispose } = setupInteraction([
      makeTrack("t_locked", [lockedClip], { locked: true }),
      makeTrack("t_1", [clipA]),
      makeTrack("t_2", [clipB])
    ]);

    const isHydrating = ref(true);
    const noop = () => {};
    const { createApp } = createRenderer<Record<string, unknown>, Record<string, unknown>>({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null
    });
    const app = createApp(
      defineComponent({
        setup() {
          useProjectHistory(isHydrating, "proj_batch_timing");
          return () => h("root");
        }
      })
    );
    app.use(i18n);
    app.mount({});

    try {
      timelineStore.setSelectedClips(["locked_c", "clip_a", "clip_b"], "clip_b");
      isHydrating.value = false;
      await nextTick();

      // 1. Align to playhead (1500ms) skips locked track & keeps multi-selection
      timelineStore.setCurrentTime(1500);
      assert.equal(timelineStore.alignClipsStartToPlayhead(timelineStore.selectedClipIds), 2);
      assert.equal(timelineStore.tracks[0]!.clips[0]!.startTime, 500);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 1500);
      assert.equal(timelineStore.tracks[2]!.clips[0]!.startTime, 1500);
      assert.deepEqual(timelineStore.selectedClipIds, ["locked_c", "clip_a", "clip_b"]);
      await nextTick();

      // Single-step undo restores both clips
      dispatchWindow("keydown", {
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: noop
      });
      await nextTick();
      await nextTick();
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 100);
      assert.equal(timelineStore.tracks[2]!.clips[0]!.startTime, 600);

      // 2. Equal duration (800ms) narrows clip_a effect span via sliceEffects while preserving out-of-bounds keyframe
      assert.equal(timelineStore.setClipsEqualDuration(timelineStore.selectedClipIds, 800), 2);
      const updatedA = timelineStore.tracks[1]!.clips[0] as TimelineResourceClip;
      const updatedB = timelineStore.tracks[2]!.clips[0] as TimelineResourceClip;
      assert.equal(timelineStore.tracks[0]!.clips[0]!.duration, 1000);
      assert.equal(updatedA.duration, 800);
      assert.equal(updatedB.duration, 800);
      assert.equal(updatedA.effects?.[0]?.span[1], 800);
      assert.equal(updatedA.keyframes?.[0]?.timeMs, 1800);

      // Clamp below min clip duration
      const minDur = getMinClipDurationMs(timelineStore.fps);
      assert.equal(timelineStore.setClipsEqualDuration(["clip_b"], 1), 1);
      assert.equal(timelineStore.tracks[2]!.clips[0]!.duration, minDur);
      assert.equal(timelineStore.setClipsEqualDuration(["clip_b"], 800), 1);
      await nextTick();

      // 3. Stagger by 100ms (clip_a anchored at 100ms, clip_b moves 600 -> 200), then sequential 0ms (clip_b -> 900)
      assert.equal(timelineStore.staggerClips(timelineStore.selectedClipIds, 100), 1);
      assert.equal(timelineStore.tracks[0]!.clips[0]!.startTime, 500);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 100);
      assert.equal(timelineStore.tracks[2]!.clips[0]!.startTime, 200);
      await nextTick();

      assert.equal(timelineStore.staggerClips(timelineStore.selectedClipIds, 0), 1);
      assert.equal(timelineStore.tracks[1]!.clips[0]!.startTime, 100);
      assert.equal(timelineStore.tracks[2]!.clips[0]!.startTime, 900);
      await nextTick();

      dispatchWindow("keydown", {
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: noop
      });
      await nextTick();
      await nextTick();
      assert.equal(timelineStore.tracks[2]!.clips[0]!.startTime, 200);
    } finally {
      app.unmount();
      dispose();
      if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
      else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
      if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
      else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
    }
  });
});

test("normalizeMarqueeRect and findMarqueeHitClipIds match overlapping timeline clips regardless of drag direction (Issue #39)", () => {
  // Reverse drag (bottom-right to top-left)
  const rect = normalizeMarqueeRect(260, 120, 80, 20);
  assert.deepEqual(rect, { left: 80, top: 20, right: 260, bottom: 120 });

  const boxes = [
    { clipId: "left_outside", left: 0, top: 30, right: 79, bottom: 70 },
    { clipId: "hit_touching_edge", left: 40, top: 30, right: 80, bottom: 70 },
    { clipId: "hit_inside", left: 100, top: 40, right: 200, bottom: 80 },
    { clipId: "hit_partial_bottom", left: 220, top: 100, right: 320, bottom: 150 },
    { clipId: "below_outside", left: 100, top: 121, right: 200, bottom: 160 }
  ];
  assert.deepEqual(findMarqueeHitClipIds(rect, boxes), [
    "hit_touching_edge",
    "hit_inside",
    "hit_partial_bottom"
  ]);
});
