import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computed, effectScope, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";

import { useTimelinePlayhead } from "../src/composables/useTimelinePlayhead";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import basService from "../src/utils/bas";
import { loadBasDanmaku } from "./helpers/basParser";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const rootDir = path.resolve(import.meta.dirname, "..");

test("#115 #131 #208 the BAS drawing stage keeps the full project size for percentage geometry", () => {
  const preview = fs.readFileSync(path.join(rootDir, "src/components/editor/PreviewPanel.vue"), "utf8");
  const stage = preview.match(/<div\s+[^>]*id="danmaku"[^>]*>/)?.[0];
  assert.ok(stage);
  // The absolute BAS wrapper and drawing overlays fill the padding box. A border on
  // this border-box element would shrink 800×450 to 798×448 before a path merge.
  const classes = stage.match(/\sclass="([^"]+)"/)?.[1] ?? "";
  assert.doesNotMatch(classes, /(?:^|\s)border(?:$|\s|-[1-9])/);
});

test("main.css prefers-reduced-motion rule exempts #danmaku and .bas-danmaku subtrees so BAS lifetime animations survive", () => {
  const css = fs.readFileSync(path.join(rootDir, "src", "assets", "main.css"), "utf8");
  const mediaMatch = css.match(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mediaMatch, "Expected @media (prefers-reduced-motion: reduce) block in src/assets/main.css");
  const body = mediaMatch[1]!;

  // Must not apply bare universal `*` to BAS runtime nodes
  assert.equal(
    /^\s*\*\s*,/m.test(body),
    false,
    "prefers-reduced-motion must not target bare `*` because public/bas.js relies on CSS animationend for danmaku lifetime"
  );
  assert.match(body, /:not\([^)]*#danmaku[^)]*\.bas-danmaku[^)]*\)/);
});

test("basService.replaceParsed reloads parsed BAS data at target time in a single refresh without flashing t=0", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const calls: Array<{ op: string; timeSec?: number; noRefresh?: boolean; refresh?: boolean }> = [];

  class FakeBasDanmaku {
    paused = true;
    dmList: unknown[] = [];
    testDanmakus: unknown[] = [];
    workerDisabled = false;
    options: Record<string, unknown>;

    constructor(opts: Record<string, unknown>) {
      this.options = opts;
    }
    init() {
      calls.push({ op: "init" });
    }
    play() {
      this.paused = false;
      calls.push({ op: "play" });
    }
    pause() {
      this.paused = true;
      calls.push({ op: "pause" });
    }
    clear() {
      calls.push({ op: "clear" });
    }
    seek(sec: number, refresh = true) {
      calls.push({ op: "seek", timeSec: sec, refresh });
    }
    add(payload: {
      dm: unknown;
      parsed?: boolean;
      noRefresh?: boolean;
      success?: (dm: unknown) => void;
    }) {
      calls.push({ op: "add", noRefresh: Boolean(payload.noRefresh) });
      this.dmList.push(payload.dm);
      if (!payload.noRefresh) {
        calls.push({ op: "implicit-refresh" });
      }
      payload.success?.(payload.dm);
    }
  }

  (globalThis as { window?: unknown }).window = { BasDanmaku: FakeBasDanmaku };
  try {
    basService.init({ container: {} as HTMLElement });
    basService.seek(2.5, true);
    calls.length = 0;

    assert.equal(
      typeof (basService as { replaceParsed?: unknown }).replaceParsed,
      "function",
      "Expected basService.replaceParsed(dm, targetTimeSec) for single-pass atomic preview reload"
    );

    await (
      basService as unknown as {
        replaceParsed: (dm: { defs: unknown[]; sets: unknown[]; stime: number } | null, timeSec: number) => Promise<void>;
      }
    ).replaceParsed({ defs: [{ name: "obj_c1" }], sets: [], stime: 0 }, 2.5);

    const seekCalls = calls.filter(entry => entry.op === "seek");
    const addCalls = calls.filter(entry => entry.op === "add");
    const implicitRefreshes = calls.filter(entry => entry.op === "implicit-refresh");

    assert.equal(addCalls.length, 1);
    assert.equal(addCalls[0]?.noRefresh, true, "bas.add must receive noRefresh: true to avoid stale-pTime double draw");
    assert.equal(implicitRefreshes.length, 0, "bas.add must not trigger an implicit refresh before final seek");
    assert.equal(seekCalls.length, 1, "Reloading at t=2.5s must perform exactly one seek");
    assert.ok(
      Math.abs((seekCalls[0]?.timeSec ?? 0) - 2.5) < 0.001,
      `Expected single seek at 2.5s (never 0s), got ${seekCalls[0]?.timeSec}`
    );
    assert.ok(Math.abs(basService.getCurrentTime() - 2500) < 1);
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test("BAS virtual time, native updateTime and stage animations keep their position across rate changes", t => {
  const globals = globalThis as { window?: unknown; MutationObserver?: unknown };
  const { window, MutationObserver } = globals;
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const updateTime = loadBasDanmaku().prototype.updateTime;
  let stage!: Stage;
  let notify: (() => void) | undefined;
  let refreshes = 0;
  const animations = [{ playbackRate: 1 }, { playbackRate: 1 }];
  class Stage {
    cTime = 0;
    pTime = 0;
    time0 = 0;
    startTime = Date.now();
    wrap = {
      getAnimations(options: GetAnimationsOptions) {
        assert.equal(options.subtree, true);
        return animations;
      }
    };
    constructor(readonly options: { timeSyncFunc: () => number }) { stage = this; }
    refresh() { refreshes++; }
    play() {}
    pause() {}
    seek() { animations[0]!.playbackRate = 1; }
    resize() { animations[0]!.playbackRate = 1; }
    visible() { animations[0]!.playbackRate = 1; }
  }
  globals.window = { BasDanmaku: Stage };
  globals.MutationObserver = class {
    constructor(private callback: (changes: { addedNodes: number[] }[]) => void) {}
    observe(target: unknown, options: MutationObserverInit) {
      assert.equal(target, stage.wrap);
      assert.equal(options.childList, true);
      notify = () => this.callback([{ addedNodes: [1] }]);
    }
    disconnect() { notify = undefined; }
    takeRecords() { return []; }
  };
  try {
    basService.init({ container: {} as HTMLElement });
    basService.setPlaybackRate(0.5);
    basService.play();
    now = 2400;
    assert.equal(basService.getCurrentTime(), 1200);
    updateTime.call(stage);
    assert.equal(stage.cTime, 1200);
    assert.equal(stage.time0, 1200);
    assert.equal(stage.pTime, 0);
    assert.deepEqual(animations.map(a => a.playbackRate), [0.5, 0.5]);
    basService.setPlaybackRate(2);
    assert.equal(basService.getCurrentTime(), 1200);
    now += 2500;
    updateTime.call(stage);
    assert.equal(stage.pTime, 1200);
    assert.equal(stage.cTime, 6200);
    assert.equal(refreshes, 0);
    animations.push({ playbackRate: 1 });
    assert.ok(notify);
    notify();
    assert.deepEqual(animations.map(a => a.playbackRate), [2, 2, 2]);
    basService.pause();
    now += 2000;
    assert.equal(basService.getCurrentTime(), 6200);
    basService.seek(1.5);
    assert.equal(animations[0]!.playbackRate, 2);
    basService.resize(800, 450);
    assert.equal(animations[0]!.playbackRate, 2);
    basService.visible(true);
    assert.equal(animations[0]!.playbackRate, 2);
    basService.setPlaybackRate(1);
    assert.deepEqual(animations.map(a => a.playbackRate), [1, 1, 1]);
    basService.setPlaybackRate(2);
    basService.reset();
    assert.equal(notify, undefined);
    assert.equal(basService.getCurrentTime(), 0);
  } finally {
    basService.dispose();
    if (window === undefined) delete globals.window;
    else globals.window = window;
    if (MutationObserver === undefined) delete globals.MutationObserver;
    else globals.MutationObserver = MutationObserver;
  }
});

test("useTimelinePlayhead invokes onDragStart to pause playback, coalesces burst mousemove via rAF, and flushes on mouseup", () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;

  (globalThis as { window?: unknown }).window = {
    innerWidth: 1440,
    addEventListener(type: string, fn: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    }
  };
  (globalThis as { document?: unknown }).document = {
    body: { style: { cursor: "" } }
  };

  const dispatch = (type: string, event: Record<string, unknown>) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  const flushOneFrame = (ts = 16) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(ts);
  };

  try {
    const tracks = ref<TimelineTrack[]>([]);
    const duration = ref(10_000);
    const currentTime = ref(0);
    const setTimeCalls: number[] = [];
    let dragStartCount = 0;

    const scope = effectScope();
    const playhead = scope.run(() =>
      useTimelinePlayhead({
        tracks,
        duration,
        currentTime,
        pixelsPerSecond: ref(100),
        scrollLeft: ref(0),
        timelineContentRef: ref({
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 300 })
        } as unknown as HTMLElement),
        setCurrentTime: (ms) => {
          currentTime.value = ms;
          setTimeCalls.push(ms);
        },
        onDragStart: () => {
          dragStartCount += 1;
        },
        translate: (k) => k,
        snapEnabled: ref(false)
      })
    )!;

    playhead.startDragPlayhead({
      clientX: 0,
      preventDefault() {}
    } as unknown as MouseEvent);

    assert.equal(dragStartCount, 1, "startDragPlayhead must notify onDragStart so active playback pauses cleanly");

    // Burst 6 raw mousemove events within the same display frame
    for (const x of [10, 20, 30, 40, 50, 60]) {
      dispatch("mousemove", { clientX: x, shiftKey: false });
    }
    assert.equal(setTimeCalls.length, 0, "Raw mousemove burst must wait for rAF instead of running bas.seek per event");

    flushOneFrame();
    assert.equal(setTimeCalls.length, 1, "Coalesced rAF must invoke setCurrentTime exactly once for the burst");
    assert.equal(currentTime.value, 600);

    // Another move immediately followed by mouseup before next rAF must flush synchronously on mouseup
    dispatch("mousemove", { clientX: 125, shiftKey: false });
    assert.equal(setTimeCalls.length, 1);
    dispatch("mouseup", { clientX: 125 });
    assert.equal(setTimeCalls.length, 2, "stopDragPlayhead must flush pending scrub position synchronously on mouseup");
    assert.equal(currentTime.value, 1250);
    assert.equal(rafQueue.size, 0);

    scope.stop();
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  }
});

test("useTimelineInteractions coalesces burst clip-drag mousemove events via rAF and flushes on mouseup", () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  let hitTestCalls = 0;

  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;

  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    }
  };
  (globalThis as { document?: unknown }).document = {
    body: { style: { cursor: "" } },
    elementFromPoint: () => {
      hitTestCalls += 1;
      return null;
    },
    elementsFromPoint: () => {
      hitTestCalls += 1;
      return [];
    }
  };

  const dispatch = (type: string, event: Record<string, unknown>) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  const flushOneFrame = (ts = 16) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(ts);
  };

  try {
    setActivePinia(createPinia());
    const assets = useAssetsStore();
    assets.upsertAsset({
      id: "res_1",
      type: "text",
      binId: null,
      danmu: { id: "res_1", type: "text", content: "hello" }
    });
    const timelineStore = useTimelineStore();
    const danmuStore = useDanmuStore();
    const audioStore = useAudioStore();
    const clip: TimelineResourceClip = {
      id: "clip_1",
      kind: "resource",
      resourceId: "res_1",
      trackId: "track_1",
      startTime: 0,
      duration: 1000,
      keyframes: []
    };
    timelineStore.loadTimeline([
      {
        id: "track_1",
        name: "Track 1",
        type: "danmu",
        visible: true,
        muted: false,
        locked: false,
        clips: [clip]
      }
    ]);
    timelineStore.setSnapEnabled(false);

    const scope = effectScope();
    const interactions = scope.run(() =>
      useTimelineInteractions({
        timelineStore,
        danmuStore,
        audioStore,
        pixelsPerSecond: ref(100),
        editingGroupId: ref(null),
        getTrackType: (t) => t.type ?? null,
        getClipTimelineType: () => "danmu"
      })
    )!;

    interactions.startDragClip(
      {
        button: 0,
        clientX: 0,
        clientY: 20,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: {},
        stopPropagation() {},
        preventDefault() {}
      } as unknown as MouseEvent,
      timelineStore.tracks[0]!.clips[0]!
    );

    for (const x of [15, 30, 45, 60, 75]) {
      dispatch("mousemove", { clientX: x, clientY: 20, shiftKey: false, altKey: false });
    }
    assert.equal(hitTestCalls, 0, "Raw mousemove burst must not force DOM hit-testing before rAF");

    flushOneFrame();
    assert.equal(hitTestCalls, 1, "Single-clip drag frame must perform at most 1 combined DOM hit-test stack read");
    assert.equal(interactions.tempState.startTime, 750);

    // Move again and immediately mouseup without another rAF
    dispatch("mousemove", { clientX: 140, clientY: 20, shiftKey: false, altKey: false });
    dispatch("mouseup", { clientX: 140, clientY: 20 });

    assert.equal(timelineStore.tracks[0]!.clips[0]!.startTime, 1400);
    assert.equal(rafQueue.size, 0);

    scope.stop();
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  }
});
