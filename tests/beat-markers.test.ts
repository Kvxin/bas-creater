import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { normalizeProjectData, serializeProjectData } from "../src/core/projectSchema";
import {
  BEAT_MARKER_LABEL,
  clampBeatBpm,
  collectTimelineSnapCandidates,
  computeTapTempo,
  generateBeatMarkerTimes,
  isBeatMarker,
  MAX_BEAT_BPM,
  MAX_GENERATED_BEAT_MARKERS,
  mergeBeatMarkers,
  MIN_BEAT_BPM,
  removeBeatMarkers,
  resolveTimelineSnap
} from "../src/core/timeline";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "hello" } });
  return { timeline: useTimelineStore(), assets };
};

function mountComposable<T>(setupFn: () => T) {
  let result!: T;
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
  const Root = defineComponent({
    setup() {
      result = setupFn();
      return () => h("root");
    }
  });
  const app = createApp(Root);
  app.use(i18n);
  app.mount({});
  return {
    result,
    unmount: () => app.unmount()
  };
}

test("generateBeatMarkerTimes produces deterministic quantized beats, supports subdivisions, and enforces maxCount", () => {
  const beats = generateBeatMarkerTimes({
    bpm: 120,
    startOffsetMs: 250,
    endMs: 4250,
    subdivision: 1
  });
  assert.deepEqual(beats, [250, 750, 1250, 1750, 2250, 2750, 3250, 3750, 4250]);

  const halfBeats = generateBeatMarkerTimes({
    bpm: 120,
    startOffsetMs: 0,
    endMs: 1000,
    subdivision: 2
  });
  assert.deepEqual(halfBeats, [0, 250, 500, 750, 1000]);

  const doubleBeats = generateBeatMarkerTimes({
    bpm: 120,
    startOffsetMs: 0,
    endMs: 2000,
    subdivision: 0.5
  });
  assert.deepEqual(doubleBeats, [0, 1000, 2000]);

  assert.equal(clampBeatBpm(5), MIN_BEAT_BPM);
  assert.equal(clampBeatBpm(999), MAX_BEAT_BPM);

  // 130 BPM quantized via index multiplication without cumulative drift
  const oddBpm = generateBeatMarkerTimes({
    bpm: 130,
    startOffsetMs: 0,
    endMs: 1500,
    subdivision: 1
  });
  assert.deepEqual(oddBpm, [0, 461.5, 923.1, 1384.6]);

  // Safety cap for extreme duration + BPM
  const capped = generateBeatMarkerTimes({
    bpm: 300,
    startOffsetMs: 0,
    endMs: 600_000,
    subdivision: 2
  });
  assert.equal(capped.length, MAX_GENERATED_BEAT_MARKERS);
});

test("computeTapTempo averages recent tap intervals and resets after idle timeout", () => {
  let state = computeTapTempo([], 1000);
  assert.equal(state.bpm, null);
  assert.deepEqual(state.timestampsMs, [1000]);

  state = computeTapTempo(state.timestampsMs, 1500);
  assert.equal(state.bpm, 120);

  state = computeTapTempo(state.timestampsMs, 2000);
  state = computeTapTempo(state.timestampsMs, 2500);
  assert.equal(state.bpm, 120);

  // Idle timeout (> 2000ms) resets sample window
  state = computeTapTempo(state.timestampsMs, 5000);
  assert.equal(state.bpm, null);
  assert.deepEqual(state.timestampsMs, [5000]);

  state = computeTapTempo(state.timestampsMs, 5400);
  assert.equal(state.bpm, 150);
});

test("mergeBeatMarkers and removeBeatMarkers preserve manual markers within tolerance", () => {
  const merged = mergeBeatMarkers({
    existingMarkers: [
      { id: "m_manual", timeMs: 1250.2 },
      { id: "m_custom", timeMs: 2000, label: "chorus" },
      { id: "m_old_beat", timeMs: 500, label: BEAT_MARKER_LABEL }
    ],
    beatTimesMs: [250, 750, 1250, 1750],
    createId: (() => {
      let i = 0;
      return () => `beat_${++i}`;
    })()
  });

  assert.deepEqual(
    merged.map((m) => ({ timeMs: m.timeMs, isBeat: isBeatMarker(m), id: m.id })),
    [
      { timeMs: 250, isBeat: true, id: "beat_1" },
      { timeMs: 750, isBeat: true, id: "beat_2" },
      { timeMs: 1250.2, isBeat: false, id: "m_manual" },
      { timeMs: 1750, isBeat: true, id: "beat_3" },
      { timeMs: 2000, isBeat: false, id: "m_custom" }
    ]
  );

  const cleared = removeBeatMarkers(merged);
  assert.deepEqual(
    cleared.map((m) => m.id),
    ["m_manual", "m_custom"]
  );
});

test("store generateBeatMarkers & clearBeatMarkers integrate with snapping, marker navigation, and single-step undo", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    }
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });
  const dispatchKey = async (key: string, shiftKey = false) => {
    for (const fn of [...(listeners.get("keydown") ?? [])]) {
      await fn({
        key,
        ctrlKey: true,
        metaKey: false,
        shiftKey,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {}
      });
    }
  };

  const { timeline, assets } = setup();
  const isHydrating = ref(true);
  const mounted = mountComposable(() => useProjectHistory(isHydrating, "proj_beat_test"));

  try {
    timeline.loadTimeline([
      {
        id: "t1",
        name: "Track 1",
        type: "danmu",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            id: "c1",
            kind: "resource",
            resourceId: "text",
            trackId: "t1",
            startTime: 0,
            duration: 5000,
            keyframes: []
          }
        ]
      }
    ]);
    const manual = timeline.addMarker(1000);
    isHydrating.value = false;
    await nextTick();

    const generated = timeline.generateBeatMarkers({
      bpm: 120,
      startOffsetMs: 250,
      endMs: 4250,
      subdivision: 1
    });
    assert.equal(generated.length, 9);
    assert.deepEqual(
      timeline.markers.map((m) => m.timeMs),
      [250, 750, 1000, 1250, 1750, 2250, 2750, 3250, 3750, 4250]
    );

    // Snap to generated beat marker at 1250ms
    const candidates = collectTimelineSnapCandidates({
      tracks: timeline.tracks,
      markers: timeline.markers
    });
    const snapped = resolveTimelineSnap(1244, {
      candidates,
      pixelsPerSecond: 100,
      snapEnabled: true
    });
    assert.deepEqual(snapped, { timeMs: 1250, kind: "marker" });

    // Jump across markers with seekToAdjacentMarker
    timeline.setCurrentTime(0);
    assert.equal(timeline.seekToAdjacentMarker(1), true);
    assert.equal(timeline.currentTime, 250);
    assert.equal(timeline.seekToAdjacentMarker(1), true);
    assert.equal(timeline.currentTime, 750);

    // Single-step undo rolls back the entire batch of beat markers while preserving the manual marker
    await nextTick();
    await dispatchKey("z");
    assert.deepEqual(
      timeline.markers.map((m) => ({ id: m.id, timeMs: m.timeMs })),
      [{ id: manual.id, timeMs: 1000 }]
    );

    await dispatchKey("z", true);
    assert.equal(timeline.markers.length, 10);

    // clearBeatMarkers removes only beat markers and keeps manual marker
    timeline.clearBeatMarkers();
    assert.deepEqual(
      timeline.markers.map((m) => ({ id: m.id, timeMs: m.timeMs })),
      [{ id: manual.id, timeMs: 1000 }]
    );

    timeline.addMarker(1250, "beat");
    await nextTick();
    for (const [write, expected] of [
      [() => timeline.writeCutMarkers([500, 999.5, 1250, 2000, 2000.5], false), [500, 1000, 1250, 2000]],
      [() => timeline.writeCutMarkers([250, 750], true), [250, 750, 1000, 1250]],
      [() => timeline.clearCutMarkers(), [1000, 1250]]
    ] as const) {
      const before = structuredClone(timeline.rootMarkers.map(m => ({ ...m })));
      write();
      await nextTick();
      const after = timeline.rootMarkers.map(m => ({ ...m }));
      assert.deepEqual(after.map(m => m.timeMs), expected);
      const saved = serializeProjectData(normalizeProjectData({
        version: 7, id: "cuts", name: "cuts", assets: assets.assets, bins: assets.bins,
        tracks: timeline.rootTracks, timeline: { ...timeline.getTimelineSettings(), duration: timeline.rootDuration }
      }));
      assert.equal(saved.version, 7);
      assert.deepEqual(normalizeProjectData(JSON.parse(JSON.stringify(saved))).timeline?.markers, after);
      await dispatchKey("z");
      assert.deepEqual(timeline.rootMarkers, before);
      await dispatchKey("z", true);
      assert.deepEqual(timeline.rootMarkers, after);
    }
  } finally {
    mounted.unmount();
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

test("store generateBeatMarkers preserves existing beat markers when endMs < startOffsetMs or maxCount === 0", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    {
      id: "t1",
      name: "Track 1",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [
        {
          id: "c1",
          kind: "resource",
          resourceId: "text",
          trackId: "t1",
          startTime: 0,
          duration: 3000,
          keyframes: []
        }
      ]
    }
  ]);

  const initial = timeline.generateBeatMarkers({
    bpm: 120,
    startOffsetMs: 0,
    endMs: 2000,
    subdivision: 1
  });
  assert.deepEqual(
    initial.map((m) => m.timeMs),
    [0, 500, 1000, 1500, 2000]
  );

  // Inverted range (e.g. stale offset > group duration) must NOT wipe existing beat markers
  const afterInvalidRange = timeline.generateBeatMarkers({
    bpm: 120,
    startOffsetMs: 2500,
    endMs: 1000,
    subdivision: 1
  });
  assert.deepEqual(
    afterInvalidRange.map((m) => m.timeMs),
    [0, 500, 1000, 1500, 2000]
  );

  const afterZeroCount = timeline.generateBeatMarkers({
    bpm: 120,
    startOffsetMs: 0,
    endMs: 2000,
    subdivision: 1,
    maxCount: 0
  });
  assert.deepEqual(
    afterZeroCount.map((m) => m.timeMs),
    [0, 500, 1000, 1500, 2000]
  );
});
