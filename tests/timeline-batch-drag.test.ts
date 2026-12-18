import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, ref, watch } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { TimelineCameraClip, TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { collectTimelineSnapCandidates, resolveBatchClipDragDelta } from "../src/core/timeline";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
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
