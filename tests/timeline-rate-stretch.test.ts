import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { effectScope, ref } from "vue";
import type { TimelineCameraClip, TimelineResourceClip } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import type { EffectInstance } from "../src/types/effects";
import { computeRateStretchClipPlan } from "../src/core/timelineTracks";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import { useDanmuStore } from "../src/stores/danmu";
import { useAudioStore } from "../src/stores/audio";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";

const withDomStubs = async (fn: (dispatch: (type: string, event: Record<string, unknown>) => void) => void | Promise<void>) => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevHTMLElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, callback: (event: unknown) => void) {
      const bucket = listeners.get(type) ?? new Set<(event: unknown) => void>();
      bucket.add(callback);
      listeners.set(type, bucket);
    },
    removeEventListener(type: string, callback: (event: unknown) => void) {
      listeners.get(type)?.delete(callback);
    }
  };
  (globalThis as { document?: unknown }).document = { body: { style: { cursor: "" } } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });
  try {
    await fn((type, event) => {
      for (const callback of [...(listeners.get(type) ?? [])]) callback(event);
    });
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
    if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
    else delete (globalThis as { navigator?: unknown }).navigator;
    if (prevHTMLElement) Object.defineProperty(globalThis, "HTMLElement", prevHTMLElement);
    else delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  }
};

const makeResourceClip = (extra: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  id: "stretch-text",
  kind: "resource",
  resourceId: "text",
  trackId: "track",
  startTime: 1000,
  duration: 2000,
  baseKeyframeTimeMs: 200,
  keyframes: [
    { id: "kf-a", timeMs: 500, properties: { x: "20%" }, easing: "ease-in" },
    { id: "kf-b", timeMs: 1200, properties: { x: "50%" }, interpolation: "step", easing: "steps(4, end)" },
    { id: "kf-c", timeMs: 2000, properties: { x: "80%" }, easing: "ease-out" }
  ],
  effects: [
    {
      id: "fx-dynamic",
      pluginId: "core.fade-in",
      pluginVersion: "1.0.0",
      apiVersion: 1,
      params: {},
      patch: { opacityLimit: [{ at: 0, value: 0 }, { at: 1, value: 1 }] },
      range: [0, 1],
      span: [0, 400]
    } as EffectInstance,
    {
      id: "fx-static",
      pluginId: "core.text-outline",
      pluginVersion: "1.0.0",
      apiVersion: 1,
      params: {},
      patch: { defStyle: { textStroke: "#fff" } },
      range: [0, 1],
      span: [0, 2000]
    } as EffectInstance
  ],
  ...extra
});

test("rate stretch maps right edge keyframes, base time, and effects proportionally", () => {
  const plan = computeRateStretchClipPlan(makeResourceClip(), 1000, 4000);
  assert.ok(plan);
  assert.deepEqual([plan.startTime, plan.duration], [1000, 4000]);
  assert.equal(plan.baseKeyframeTimeMs, 400);
  assert.deepEqual(plan.keyframes?.map((keyframe) => keyframe.timeMs), [1000, 2400, 4000]);
  assert.deepEqual(plan.effects?.map((effect) => effect.span), [[0, 800], [0, 4000]]);
  assert.equal(plan.keyframes?.[1]?.easing, "steps(4, end)");
});

test("rate stretch maps left edge around the original end and keeps camera keyframes", () => {
  const clip: TimelineCameraClip = {
    id: "stretch-camera",
    kind: "camera",
    name: "Camera",
    trackId: "camera-track",
    startTime: 1000,
    duration: 2000,
    baseKeyframeTimeMs: 200,
    camera: { ...DEFAULT_CAMERA_TRANSFORM },
    keyframes: [
      { id: "ckf-a", timeMs: 500, properties: { camX: 10 } },
      { id: "ckf-b", timeMs: 2000, properties: { camX: 30 } }
    ]
  };
  const plan = computeRateStretchClipPlan(clip, 2000, 1000);
  assert.ok(plan);
  assert.deepEqual([plan.startTime, plan.duration], [2000, 1000]);
  assert.equal(plan.baseKeyframeTimeMs, 100);
  assert.deepEqual(plan.keyframes?.map((keyframe) => keyframe.timeMs), [250, 1000]);
});

test("rate stretch rejects groups, audio clips, invalid edge gestures, and non-positive durations", () => {
  const source = makeResourceClip();
  assert.equal(computeRateStretchClipPlan({ ...source, sourceInMs: 0 }, 1000, 4000), null);
  assert.equal(computeRateStretchClipPlan(source, 900, 4000), null);
  assert.equal(computeRateStretchClipPlan(source, 1000, 0), null);
  assert.equal(
    computeRateStretchClipPlan(
      {
        id: "group",
        kind: "group",
        trackId: "track",
        startTime: 0,
        duration: 1000,
        tracks: []
      },
      0,
      2000
    ),
    null
  );
});

test("timeline store commits rate stretch once and respects track locks", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "text",
    type: "text",
    binId: null,
    danmu: { id: "text", type: "text", content: "stretch", x: "0%", y: "0%", duration: 6000 }
  });
  const timeline = useTimelineStore();
  const clip = makeResourceClip();
  timeline.loadTimeline([
    {
      id: "track",
      name: "Track",
      type: "danmu",
      clips: [clip],
      visible: true,
      locked: false
    }
  ]);
  const storeAny = timeline as unknown as { rateStretchClip?: (id: string, start: number, duration: number) => boolean };
  assert.equal(typeof storeAny.rateStretchClip, "function");
  assert.equal(storeAny.rateStretchClip!(clip.id, 1000, 4000), true);
  assert.deepEqual([clip.startTime, clip.duration], [1000, 4000]);
  assert.deepEqual(clip.keyframes?.map((keyframe) => keyframe.timeMs), [1000, 2400, 4000]);
  timeline.tracks[0]!.locked = true;
  assert.equal(storeAny.rateStretchClip!(clip.id, 1000, 2000), false);
  assert.equal(clip.duration, 4000);
});

test("Alt edge dragging previews rate stretch and commits only on mouseup", async () => {
  await withDomStubs((dispatch) => {
    setActivePinia(createPinia());
    const assets = useAssetsStore();
    assets.upsertAsset({
      id: "text",
      type: "text",
      binId: null,
      danmu: { id: "text", type: "text", content: "stretch", x: "0%", y: "0%", duration: 6000 }
    });
    const timeline = useTimelineStore();
    const danmu = useDanmuStore();
    const audio = useAudioStore();
    const clip = makeResourceClip();
    timeline.loadTimeline([
      { id: "track", name: "Track", type: "danmu", clips: [clip], visible: true, locked: false }
    ]);
    timeline.setSnapEnabled(false);
    const scope = effectScope();
    const interactions = scope.run(() =>
      useTimelineInteractions({
        timelineStore: timeline,
        danmuStore: danmu,
        audioStore: audio,
        pixelsPerSecond: ref(100),
        editingGroupId: ref(null),
        getTrackType: (track) => track.type ?? null,
        getClipTimelineType: () => "danmu"
      })
    )!;
    try {
      interactions.startResizeClip(
        { button: 0, clientX: 100, clientY: 10, stopPropagation() {}, preventDefault() {} } as unknown as MouseEvent,
        clip,
        "right"
      );
      dispatch("mousemove", { clientX: 300, clientY: 10, shiftKey: false, altKey: true });
      assert.equal(clip.duration, 2000);
      assert.equal(interactions.isRateStretchingClip.value, true);
      assert.equal(interactions.getKeyframeMarkerStyle(clip, { id: "kf-a", timeMs: 500 }, "position").left, "100px");
      dispatch("mouseup", { clientX: 300, clientY: 10, shiftKey: false, altKey: true });
      assert.equal(clip.duration, 4000);
      assert.deepEqual(clip.keyframes?.map((keyframe) => keyframe.timeMs), [1000, 2400, 4000]);
    } finally {
      scope.stop();
    }
  });
});

test("rate stretch is one undo step and redo restores the remapped timing", async () => {
  await withDomStubs(async dispatch => {
    setActivePinia(createPinia());
    const assets = useAssetsStore();
    assets.upsertAsset({
      id: "text",
      type: "text",
      binId: null,
      danmu: { id: "text", type: "text", content: "stretch history", x: "0%", y: "0%", duration: 6000 }
    });
    const timeline = useTimelineStore();
    const clip = makeResourceClip();
    timeline.loadTimeline([{ id: "track", name: "Track", type: "danmu", clips: [clip], visible: true, locked: false }]);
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
    const app = createApp(defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_rate_stretch_history");
        return () => h("root");
      }
    }));
    app.use(i18n);
    app.mount({});
    try {
      isHydrating.value = false;
      await nextTick();
      const getLiveClip = () => timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      // `useProjectHistory.apply()` replaces rootTracks with the restored snapshot;
      // assertions after undo/redo must therefore read the live Store object.
      assert.deepEqual([getLiveClip().startTime, getLiveClip().duration], [1000, 2000]);
      assert.equal(timeline.rateStretchClip(clip.id, 1000, 4000), true);
      await nextTick();
      assert.deepEqual([getLiveClip().startTime, getLiveClip().duration], [1000, 4000]);

      await dispatch("keydown", {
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
      await new Promise(resolve => setTimeout(resolve, 20));
      let liveClip = getLiveClip();
      assert.deepEqual([liveClip.startTime, liveClip.duration], [1000, 2000]);
      assert.deepEqual(liveClip.keyframes?.map(keyframe => keyframe.timeMs), [500, 1200, 2000]);

      await dispatch("keydown", {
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
      await new Promise(resolve => setTimeout(resolve, 20));
      liveClip = getLiveClip();
      assert.deepEqual([liveClip.startTime, liveClip.duration], [1000, 4000]);
      assert.deepEqual(liveClip.keyframes?.map(keyframe => keyframe.timeMs), [1000, 2400, 4000]);
    } finally {
      app.unmount();
    }
  });
});
