import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, effectScope, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { AnyDanmu } from "../src/types/danmu";
import type {
  TimelineCameraClip,
  TimelineClip,
  TimelineGroupClip,
  TimelineResourceClip,
  TimelineTrack
} from "../src/types/timeline";
import { basNameForClip, compileTimelineToBas } from "../src/core/compiler";
import { buildCameraSceneContext, resolveActiveCameraEntry } from "../src/core/camera";
import { editorShortcut } from "../src/core/shortcuts";
import { planExtractWorkArea, planInsertBlankTime, selectClipsRelativeToPlayhead } from "../src/core/timelineTimeRipple";
import { buildInstance, defaultEffectParams, resolveEffectColorAtTime } from "../src/core/effects";
import { evaluateClipZAtTime, getEffectiveDanmuAtTime } from "../src/core/keyframes";
import {
  computeSameTrackRippleDeletePlan,
  computeTrimClipToPlayhead,
  diagnoseParentClipLink
} from "../src/core/timelineTracks";
import colorGradient from "../src/effects/plugins/color-gradient";
import fadeIn from "../src/effects/plugins/fade-in";
import { GLOBAL_COMMANDS, MENU_REGISTRY } from "../src/config/menus";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas, pretreatBas } from "./helpers/basParser";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "res_text",
    type: "text",
    binId: null,
    danmu: { id: "res_text", type: "text", content: "hello", x: "0%", y: "50%" }
  });
  return {
    assets,
    danmu: useDanmuStore(),
    timeline: useTimelineStore(),
    audio: useAudioStore()
  };
};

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
  duration = 1000,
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

const makeAudioClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration = 5000,
  sourceInMs = 0
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "res_audio",
  trackId,
  startTime,
  duration,
  sourceInMs,
  keyframes: [],
  params: { volume: 0, muted: false }
});

const makeCameraClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration = 1000,
  extra: Partial<TimelineCameraClip> = {}
): TimelineCameraClip => ({
  id,
  kind: "camera",
  name: id,
  trackId,
  startTime,
  duration,
  cameraModel: "one-node",
  scope: "targets",
  camera: { camX: 0, camY: 0, camZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0, fov: 60 },
  keyframes: [],
  ...extra
});

const withDomStubs = async (
  fn: (dispatchWindow: (type: string, event: Record<string, unknown>) => Promise<void> | void) => Promise<void> | void
) => {
  const listeners = new Map<string, Set<(event: unknown) => unknown>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevHTMLElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");

  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (event: unknown) => unknown) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => unknown) {
      listeners.get(type)?.delete(cb);
    }
  };
  (globalThis as { document?: unknown }).document = {
    body: { style: { cursor: "" } },
    elementFromPoint: () => null,
    elementsFromPoint: () => []
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });

  const dispatchWindow = async (type: string, event: Record<string, unknown>) => {
    for (const cb of [...(listeners.get(type) ?? [])]) {
      await cb(event);
    }
  };

  try {
    await fn(dispatchWindow);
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

function mountHistory<T>(setupFn: () => T) {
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

const markerTimes = (...times: number[]) => times.map((timeMs) => ({ id: `m${timeMs}`, timeMs }));

test("global ripple: keep mode shifts starts, scoped markers and work area, undo restores the actual pre-edit view", async () => {
  await withDomStubs(async () => {
    const { timeline } = setup();
    timeline.loadTimeline([
      makeTrack("video", [makeTextClip("cross", "video", 500), makeTextClip("next", "video", 1500)]),
      makeTrack("second", [makeTextClip("at", "second", 1000)]),
      makeTrack("fixed", [makeTextClip("lock", "fixed", 1000)], { locked: true })
    ], { markers: markerTimes(999.9, 1000, 2500) });
    const { result: history, unmount } = mountHistory(() => useProjectHistory(ref(false), "insert"));
    try {
      timeline.setCurrentTime(1000);
      timeline.setWorkArea(800, 1800);
      const starts = () => timeline.trackLanes.flatMap(track => track.clips.map(clip => clip.startTime));
      const result = timeline.insertBlankTimeAtPlayhead(2000);
      assert.deepEqual(starts(), [500, 3500, 3000, 1000]);
      assert.equal(result.skippedLockedTracks, 1);
      assert.deepEqual(timeline.markers.map(marker => marker.timeMs), [999.9, 3000, 4500]);
      assert.deepEqual(timeline.workArea, { startMs: 800, endMs: 3800 });
      await nextTick();
      assert.equal(history.undoCount.value, 1);
      assert.ok(await history.undo());
      assert.deepEqual(starts(), [500, 1500, 1000, 1000]);
      assert.deepEqual(timeline.rootMarkers, markerTimes(999.9, 1000, 2500));
      assert.deepEqual(timeline.workArea, { startMs: 800, endMs: 1800 });
      assert.ok(await history.redo());
      assert.deepEqual(timeline.workArea, { startMs: 800, endMs: 3800 });
      assert.ok(await history.undo());
      timeline.insertBlankTimeAtPlayhead(500, { shiftMarkers: false });
      assert.deepEqual(timeline.rootMarkers, markerTimes(999.9, 1000, 2500));
      assert.deepEqual(starts(), [500, 2000, 1500, 1000]);
    } finally {
      unmount();
    }
  });
});

test("work-area-only ripple is one step, but a clamped or empty insertion is a no-op", async () => {
  await withDomStubs(async () => {
    const { timeline } = setup();
    timeline.loadTimeline([makeTrack("t", [makeTextClip("cross", "t", 0, 5000)])]);
    const { result: history, unmount } = mountHistory(() => useProjectHistory(ref(false), "area-only"));
    try {
      timeline.setCurrentTime(1000);
      assert.equal(timeline.insertBlankTimeAtPlayhead(500).reason, "empty");
      timeline.setWorkArea(500, 5000);
      assert.equal(timeline.insertBlankTimeAtPlayhead(500).reason, "empty");
      assert.equal(history.undoCount.value, 0);
      timeline.setWorkArea(null, 2000);
      assert.ok(timeline.insertBlankTimeAtPlayhead(500).applied);
      assert.equal(timeline.workAreaOutMs, 2500);
      assert.equal(history.undoCount.value, 1);
      assert.ok(await history.undo());
      assert.equal(timeline.workAreaInMs, null);
      assert.equal(timeline.workAreaOutMs, 2000);
      assert.ok(await history.redo());
      assert.equal(timeline.workAreaOutMs, 2500);
    } finally {
      unmount();
    }
  });
});

test("global ripple: extraction removes [In, Out), closes the gap and restores markers, area and playhead in one undo", async () => {
  await withDomStubs(async () => {
    const { timeline } = setup();
    timeline.loadTimeline([makeTrack("t", [
      makeTextClip("before", "t", 0), makeTextClip("inside", "t", 1000), makeTextClip("after", "t", 2000)
    ])], { markers: markerTimes(999.9, 1000, 1999.9, 2000, 2010) });
    const { result: history, unmount } = mountHistory(() => useProjectHistory(ref(false), "extract"));
    try {
      timeline.setWorkArea(1000, 2000);
      timeline.setCurrentTime(2345.6);
      timeline.extractWorkArea();
      assert.deepEqual(timeline.tracks[0]!.clips.map(c => [c.id, c.startTime]), [["before", 0], ["after", 1000]]);
      assert.deepEqual(timeline.markers.map(m => [m.id, m.timeMs]), [["m999.9", 999.9], ["m2000", 1000], ["m2010", 1010]]);
      assert.equal(timeline.currentTime, 1000);
      assert.equal(timeline.workArea, null);
      await nextTick();
      assert.equal(history.undoCount.value, 1);
      assert.ok(await history.undo());
      assert.deepEqual(timeline.rootMarkers, markerTimes(999.9, 1000, 1999.9, 2000, 2010));
      assert.equal(timeline.tracks[0]!.clips.length, 3);
      assert.deepEqual(timeline.workArea, { startMs: 1000, endMs: 2000 });
      assert.equal(timeline.currentTime, 2345.6);
      assert.ok(await history.redo());
      assert.equal(timeline.workArea, null);
      assert.equal(timeline.currentTime, 1000);
    } finally {
      unmount();
    }
  });
});

test("directional selection: A, Shift+A, Mod+A are distinct; ruler exposes all four actions", () => {
  const key = { code: "KeyA", key: "a" };
  assert.equal(editorShortcut(key), "selectForward");
  assert.equal(editorShortcut({ ...key, shiftKey: true }), "selectBackward");
  assert.equal(editorShortcut({ ...key, altKey: true }), undefined);
  for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
    assert.equal(editorShortcut({ ...key, ...mod }), "selectAll");
  }
  for (const action of ["timeline.insertBlank", "timeline.extract", "timeline.selectForward", "timeline.selectBackward"]) {
    assert.ok(MENU_REGISTRY["timeline-ruler"]!.items.some(item => item.action === action));
  }
});

test("directional selection: exact edges and stale single-clip editing state", () => {
  const { timeline } = setup();
  const effect = buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { span: [0, 500] }, 1000);
  timeline.loadTimeline([makeTrack("t", [makeTextClip("left", "t", 0), makeTextClip("right", "t", 1000, 1000, { effects: [effect] })])]);
  timeline.setCurrentTime(1000);
  timeline.setSelectedClip("right");
  timeline.selectedKeyframeId = "kf";
  timeline.selectedKeyframeChannel = "position";
  timeline.selectedKeyframeKeys = [{ clipId: "right", keyframeId: "kf", channel: "position" }];
  timeline.setEditingEffect("right", effect.id);
  assert.equal(timeline.editingEffect?.effect.id, effect.id);
  timeline.selectClipsFromPlayhead("forward");
  assert.equal(timeline.selectedKeyframeId, null);
  assert.equal(timeline.selectedKeyframeChannel, null);
  assert.deepEqual(timeline.selectedKeyframeKeys, []);
  assert.equal(timeline.editingEffect, null);
  assert.deepEqual(timeline.selectedClipIds, ["right"]);
  timeline.selectClipsFromPlayhead("backward");
  assert.deepEqual(timeline.selectedClipIds, ["left"]);
});

const rippleGroup = (id: string, startTime: number, duration: number): TimelineGroupClip => ({
  kind: "group", id, name: id, trackId: "groups", startTime, duration,
  tracks: [makeTrack(`${id}_track`, [makeTextClip(`${id}_inner`, `${id}_track`, 0, duration)])]
});

test("pure directional selection uses 0.1ms edges, expanded cameras and both lock levels, without descending groups", () => {
  const tracks = [
    makeTrack("groups", [makeTextClip("end", "groups", 0.1, 0.2), rippleGroup("cross", 0, 1), makeTextClip("start", "groups", 0.3)], {
      expanded: true,
      subTracks: [
        { id: "cam", kind: "camera", name: "cam", visible: true, locked: false, clips: [makeCameraClip("c", "cam", 0)] },
        { id: "fixed", kind: "camera", name: "fixed", visible: true, locked: true, clips: [makeCameraClip("f", "fixed", 0)] }
      ]
    }),
    makeTrack("locked", [makeTextClip("locked", "locked", 0)], {
      locked: true, expanded: true,
      subTracks: [{ id: "sub", kind: "camera", name: "sub", visible: true, locked: false, clips: [makeCameraClip("s", "sub", 0)] }]
    }),
    makeTrack("audio", [makeAudioClip("a", "audio", 0.3)], { type: "audio" })
  ];
  assert.deepEqual(selectClipsRelativeToPlayhead(tracks, 0.3, "forward"), ["cross", "start", "c", "a"]);
  assert.deepEqual(selectClipsRelativeToPlayhead(tracks, 0.3, "forward", { startsOnly: true }), ["start", "a"]);
  assert.deepEqual(selectClipsRelativeToPlayhead(tracks, 0.3, "backward"), ["end", "cross", "c"]);
  tracks[0]!.subTracksCollapsed = true;
  assert.deepEqual(selectClipsRelativeToPlayhead(tracks, 0.3, "forward"), ["cross", "start", "a"]);
  assert.deepEqual(selectClipsRelativeToPlayhead(tracks, 0, "backward"), []);
});

test("half-open edits classify empty groups by start and keep sub-frame edges exact", () => {
  const tracks = [makeTrack("groups", [
    makeTextClip("before", "groups", 0.1, 0.2),
    { ...rippleGroup("atIn", 0.3, 0), tracks: [] },
    { ...rippleGroup("atOut", 0.6, 0), tracks: [] },
    makeTextClip("after", "groups", 0.7, 0.3)
  ])];
  const options = { rootMarkers: markerTimes(0.2, 0.3, 0.5, 0.6), workArea: { inMs: 0.3, outMs: 0.6 } };
  const insert = planInsertBlankTime(tracks, 0.3, 0.1, options)!;
  assert.deepEqual(insert.tracks[0]!.clips.map(c => c.startTime), [0.1, 0.4, 0.7, 0.8]);
  assert.deepEqual(insert.rootMarkers.map(m => m.timeMs), [0.2, 0.4, 0.6, 0.7]);
  assert.deepEqual(insert.workArea, { inMs: 0.4, outMs: 0.7 });
  const extract = planExtractWorkArea(tracks, { startMs: 0.3, endMs: 0.6 }, options)!;
  assert.deepEqual(extract.tracks[0]!.clips.map(c => [c.id, c.startTime]), [["before", 0.1], ["atOut", 0.3], ["after", 0.4]]);
  assert.deepEqual(extract.rootMarkers.map(m => [m.id, m.timeMs]), [["m0.2", 0.2], ["m0.6", 0.3]]);
  assert.equal(planExtractWorkArea(tracks, { startMs: 1, endMs: 1 }), null);
});

test("both ripple plans preserve animation, sliced effects, audio source, same-cut and later references on collapsed lanes", () => {
  const { danmu } = setup();
  const base = danmu.danmus[0]!;
  const options = { resources: new Map([[base.id, base]]), audioDurations: new Map([["res_audio", 4500]]) };
  const parent = makeTextClip("p", "main", 0, 4000, {
    keyframes: [{ id: "k", timeMs: 4000, properties: { x: "100%" }, easing: "cubic-bezier(0.25,0.1,0.25,1)" }],
    effects: [buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { span: [500, 3500] }, 4000)]
  });
  const child = makeTextClip("ch", "kids", 0, 4000, {
    parentClipId: "p", keyframes: [{ id: "s", timeMs: 4000, properties: { x: "100%" }, easing: "steps(8,end)" }]
  });
  const camera = makeCameraClip("cam", "sub", 0, 4000, {
    targetClipIds: ["p", "ch"], inheritedTargets: { trackId: "main", clipIds: ["ch"] },
    keyframes: [{ id: "ck", timeMs: 4000, properties: { camX: 40 }, easing: "steps(8,end)" }]
  });
  const tracks = [
    makeTrack("kids", [child, makeTextClip("late", "kids", 3000, 500, { parentClipId: "p" })]),
    makeTrack("main", [parent], {
      subTracks: [{ id: "sub", kind: "camera", name: "camera", visible: true, locked: false, clips: [camera] }]
    }),
    makeTrack("audio", [makeAudioClip("a", "audio", 0, 4000, 500)], { type: "audio" }),
    makeTrack("groups", [rippleGroup("safe", 0, 3000), rippleGroup("move", 3000, 500)]),
    makeTrack("locked", [makeTextClip("fixed", "locked", 0, 4000)], { locked: true,
      subTracks: [{ id: "sub2", kind: "camera", name: "fixed", visible: true, locked: false, clips: [makeCameraClip("blocked", "sub2", 0, 4000)] }]
    })
  ];
  const before = structuredClone(tracks);
  for (const insert of [true, false]) {
    const plan = insert ? planInsertBlankTime(tracks, 1000, 2000, { ...options, mode: "split" })
      : planExtractWorkArea(tracks, { startMs: 1000, endMs: 2000 }, options);
    assert.ok(plan);
    const [kids, main, audio, groups, fixed] = plan.tracks;
    const [left, right] = main!.clips as TimelineResourceClip[];
    const rightChild = kids!.clips[1] as TimelineResourceClip;
    const rightCam = main!.subTracks![0]!.clips[1] as TimelineCameraClip;
    const start = insert ? 3000 : 1000;
    const offset = insert ? 1000 : 2000;
    assert.deepEqual([left!.duration, right!.startTime, right!.duration], [1000, start, 4000 - offset]);
    assert.equal(left!.id, "p");
    assert.notEqual(right!.id, "p");
    assert.equal(rightChild.parentClipId, right!.id);
    assert.equal(kids!.clips[2]!.parentClipId, right!.id);
    assert.deepEqual(rightCam.targetClipIds, [right!.id, rightChild.id]);
    assert.deepEqual(rightCam.inheritedTargets, { trackId: "main", clipIds: [rightChild.id] });
    assert.deepEqual(main!.subTracks![0]!.clips[0]!.targetClipIds, ["p", "ch"]);
    assert.equal(rightCam.camera.camX, offset / 100);
    assert.equal(rightCam.startTime, start);
    assert.equal(rightChild.keyframes![0]!.interpolation, "step");
    assert.match(right!.keyframes![0]!.easing!, /^cubic-bezier/);
    assert.deepEqual(left!.effects![0]!.span, [500, 1000]);
    assert.deepEqual(right!.effects![0]!.span, [0, 3500 - offset]);
    assert.notEqual(left!.effects![0]!.id, right!.effects![0]!.id);
    for (const t of [0, 250, 500, 999]) {
      const x = (clip: TimelineResourceClip, ms: number) => parseFloat(String(getEffectiveDanmuAtTime(base, clip, ms).x));
      assert.ok(Math.abs(x(parent, t) - x(left!, t)) < 0.01);
      assert.ok(Math.abs(x(parent, offset + t) - x(right!, start + t)) < 0.01);
      assert.equal(x(child, offset + t), x(rightChild, start + t));
    }
    assert.deepEqual(audio!.clips.map(c => [c.startTime, c.duration, c.sourceInMs]), [[0, 1000, 500], [start, 4000 - offset, offset + 500]]);
    assert.equal(plan.skippedLockedTracks, 2);
    assert.deepEqual(fixed, before[4]);
    assert.deepEqual(plan.protectedGroups, ["safe"]);
    assert.deepEqual(groups!.clips[0], before[3]!.clips[0]);
    assert.equal(groups!.clips[1]!.startTime, insert ? 5000 : 2000);
    assert.deepEqual(tracks, before);
  }
});

for (const operation of ["extract", "insert"] as const) {
  const apply = (timeline: ReturnType<typeof useTimelineStore>) => {
    timeline.setWorkArea(1000, 2000);
    timeline.setCurrentTime(1000);
    return operation === "extract" ? timeline.extractWorkArea() : timeline.insertBlankTimeAtPlayhead(500, { mode: "split" });
  };

  for (const scope of ["targets", "track"] as const) {
    test(`${operation} inside a group preserves the external ${scope} camera on both 3D halves`, () => {
      const { timeline } = setup();
      const offset = scope === "targets" ? 0 : 800;
      timeline.loadTimeline([makeTrack("main", [makeTextClip("layer", "main", offset, 5000, { threeD: true })])]);
      const camera = scope === "targets" ? timeline.addCameraForClip("layer")
        : timeline.addCameraClip({ trackId: "main", scope, startTime: offset, duration: 5000 });
      assert.ok(camera);
      timeline.setSelectedClip("layer");
      const group = timeline.createGroup()!;
      timeline.enterGroup(group.id);
      const original = timeline.rootTracks;
      const before = JSON.stringify(original);
      assert.ok(apply(timeline).applied);
      const [left, right] = timeline.tracks[0]!.clips;
      const scene = buildCameraSceneContext(timeline.rootTracks);
      for (const part of [left!, right!]) {
        assert.equal(resolveActiveCameraEntry(scene, part.id, offset + part.startTime + 100)?.clip.id, camera.id);
      }
      const external = timeline.rootTracks.find(t => t.id === "main")!.subTracks![0]!.clips[0]!;
      assert.deepEqual(scope === "targets" ? external.targetClipIds : external.inheritedTargets?.clipIds, ["layer", right!.id]);
      assert.equal(JSON.stringify(original), before);
    });
  }

  test(`${operation} moves a grouped child with the right parent without changing group-local time`, () => {
    const { timeline, danmu } = setup();
    timeline.loadTimeline([
      makeTrack("main", [makeTextClip("parent", "main", 0, 5000)]),
      makeTrack("kids", [makeTextClip("child", "kids", 3000, 1000, { parentClipId: "parent" })])
    ]);
    timeline.setSelectedClip("child");
    const group = timeline.createGroup()!;
    const original = JSON.stringify(group);
    assert.ok(apply(timeline).applied);
    const link = diagnoseParentClipLink(timeline.rootTracks, "child", danmu.danmus);
    assert.deepEqual(link.issues, []);
    assert.equal(link.parentClipId, timeline.tracks[0]!.clips[1]!.id);
    assert.equal(link.childGlobalStart, operation === "extract" ? 2000 : 3500);
    assert.equal(timeline.tracks[1]!.clips[0]!.tracks![0]!.clips[0]!.startTime, 0);
    assert.equal(JSON.stringify(group), original);
  });

  for (const locked of ["child", "camera"]) test(`${operation} rejects a required locked ${locked} rewrite atomically`, () => {
    const { timeline } = setup();
    const group = rippleGroup("kids", 3000, 1000);
    group.tracks[0]!.clips[0]!.parentClipId = "parent";
    group.tracks[0]!.locked = true;
    const inner = rippleGroup("inner", 2000, 5000);
    const camera = makeCameraClip("external", "sub", 2000, 5000, {
      scope: "track", inheritedTargets: { trackId: "main", clipIds: ["inner_inner"] }
    });
    const tracks = locked === "child"
      ? [makeTrack("main", [makeTextClip("parent", "main", 0, 5000)]), makeTrack("groups", [group])]
      : [makeTrack("groups", [inner]), makeTrack("main", [], { type: "danmu", locked: true,
          subTracks: [{ id: "sub", kind: "camera", name: "cam", visible: true, locked: false, clips: [camera] }]
        })];
    timeline.loadTimeline(tracks, { markers: markerTimes(1000, 3000) });
    if (locked === "camera") timeline.enterGroup("inner");
    const before = JSON.stringify(timeline.rootTracks);
    assert.equal(apply(timeline).reason, "references");
    assert.equal(JSON.stringify(timeline.rootTracks), before);
    assert.deepEqual(timeline.rootMarkers, markerTimes(1000, 3000));
    assert.deepEqual(timeline.workArea, { startMs: 1000, endMs: 2000 });
  });

  test(`${operation} uses global time for unsplit references and leaves earlier locked targets alone`, () => {
    const { timeline, danmu } = setup();
    const inner = rippleGroup("inner", 2000, 5000);
    const earlier = makeCameraClip("earlier", "sub", 2000, 1000, { targetClipIds: ["inner_inner"] });
    const later = makeCameraClip("later", "late", 4000, 1000, { targetClipIds: ["inner_inner"] });
    timeline.loadTimeline([makeTrack("groups", [inner]), makeTrack("outer", [
      makeTextClip("early", "outer", 2000, 1000, { parentClipId: "inner_inner" }),
      makeTextClip("lateChild", "outer", 4000, 1000, { parentClipId: "inner_inner" })
    ], { subTracks: [
      { id: "sub", kind: "camera", name: "early", visible: true, locked: true, clips: [earlier] },
      { id: "late", kind: "camera", name: "late", visible: true, locked: false, clips: [later] }
    ] })]);
    timeline.enterGroup("inner");
    assert.ok(apply(timeline).applied);
    const rightId = timeline.tracks[0]!.clips[1]!.id;
    const outer = timeline.rootTracks[1]!;
    assert.equal(outer.clips[0]!.parentClipId, "inner_inner");
    assert.deepEqual(outer.subTracks![0]!.clips[0], earlier);
    assert.equal(diagnoseParentClipLink(timeline.rootTracks, "lateChild", danmu.danmus).status, "ok");
    assert.equal(outer.clips[1]!.parentClipId, rightId);
    assert.deepEqual(outer.subTracks![1]!.clips[0]!.targetClipIds, [rightId]);
  });
}

const animatedResources: AnyDanmu[] = [
  { id: "text", type: "text", content: "base" },
  { id: "button", type: "button", text: "base" },
  { id: "path", type: "path", d: "M0 0L10 10" }
];
for (const resource of animatedResources) {
  for (const insert of [true, false]) {
    test(`${insert ? "split insertion" : "extraction"} preserves ${resource.type} before a delayed base and its later easing`, () => {
      const options = { resources: new Map([[resource.id, resource]]) };
      const clip = makeTextClip("animated", "t", 0, 5000, {
        resourceId: resource.id, overrides: { x: "20%" }, baseKeyframeTimeMs: 2000, z: 20,
        keyframes: [
          { id: "early", timeMs: 0, properties: { x: "80%", z: 80 } },
          { id: "late", timeMs: 4000, properties: { x: "60%", z: 60 }, easing: insert ? "ease-in" : "steps(4,end)" }
        ]
      });
      const tracks = [makeTrack("t", [clip])];
      const plan = insert ? planInsertBlankTime(tracks, 1000, 500, { ...options, mode: "split" })
        : planExtractWorkArea(tracks, { startMs: 500, endMs: 1000 }, options);
      const [left, right] = plan!.tracks[0]!.clips;
      const x = (part: TimelineClip, local: number) => getEffectiveDanmuAtTime(resource, part, part.startTime + local).x;
      assert.equal(x(right!, 500), "35%");
      assert.equal(right!.baseKeyframeTimeMs, 1000);
      assert.equal(right!.overrides?.x, "20%");
      assert.equal(right!.z, 20);
      assert.equal(right!.keyframes![0]!.timeMs, 0);
      assert.equal(right!.keyframes![0]!.properties.x, "50%");
      assert.equal(right!.keyframes!.at(-1)!.easing, clip.keyframes![1]!.easing);
      for (const t of [0, 250, left!.duration]) {
        assert.equal(x(left!, t), x(clip, t));
        assert.equal(evaluateClipZAtTime(left!, t), evaluateClipZAtTime(clip, t));
      }
      for (const t of [0, 500, 1000, 1499, 1500, 2000, 3000]) {
        assert.equal(x(right!, t), x(clip, t + 1000));
        assert.equal(evaluateClipZAtTime(right!, t), evaluateClipZAtTime(clip, t + 1000));
      }
    });
  }
}

for (const operation of ["split insertion", "extraction"] as const) {
  const insert = operation === "split insertion";
  const rightOffset = insert ? 1000 : 2000;
  const edit = (resource: AnyDanmu, clip: TimelineResourceClip) => {
    const tracks = [makeTrack("t", [clip])];
    assert.equal(parseBas(compileTimelineToBas(tracks, [resource])).defs.length, 1);
    const resources = new Map([[resource.id, resource]]);
    const plan = insert ? planInsertBlankTime(tracks, 1000, 500, { resources, mode: "split" })
      : planExtractWorkArea(tracks, { startMs: 1000, endMs: 2000 }, { resources });
    assert.ok(plan);
    const parsed = parseBas(compileTimelineToBas(plan.tracks, [resource]));
    assert.equal(parsed.defs.length, 2);
    return { parts: plan.tracks[0]!.clips, parsed };
  };

  for (const easing of [undefined, "steps(5,end)"]) {
    const label = `${operation} (${easing ?? "linear"})`;
    for (const type of ["text", "button"] as const) {
      test(`${label} keeps the ${type} gradient without creating host color keyframes`, () => {
        const resource: AnyDanmu = type === "text"
          ? { id: "r", type, content: "host", x: "0%", color: 0xffffff }
          : { id: "r", type, text: "host", x: "0%", textColor: 0xffffff };
        const clip = makeTextClip("host", "t", 0, 4000, {
          resourceId: resource.id,
          overrides: easing && type === "text" ? { color: 0x123456 } : undefined,
          keyframes: [{ id: "move", timeMs: 4000, properties: { x: "80%" }, easing }],
          effects: [buildInstance(colorGradient, type, defaultEffectParams(colorGradient), { span: [0, 4000] }, 4000)]
        });
        const { parts, parsed } = edit(resource, clip);
        const animations: Record<string, { duration: number; valueEnd: { color?: number } }[]> = pretreatBas(parsed).animations;
        for (const [index, part] of parts.entries()) {
          assert.ok(part.kind === "resource");
          const offset = index === 0 ? 0 : rightOffset;
          const end = index === 0 ? 1000 : 4000;
          const effect = part.effects?.[0];
          assert.ok(effect && effect.pluginId === colorGradient.id);
          assert.deepEqual(effect.span, [0, end - offset]);
          assert.deepEqual(effect.range, [offset / 4000, end / 4000]);
          assert.ok(part.keyframes?.length);
          for (const frame of part.keyframes) assert.equal("color" in frame.properties, false);
          const base = getEffectiveDanmuAtTime(resource, { ...part, effects: [] }, part.startTime);
          assert.ok(base.type === type);
          assert.equal(base.type === "text" ? base.color : base.textColor, easing && type === "text" ? 0x123456 : 0xffffff);
          for (const t of [0, part.duration / 2, part.duration]) {
            const sample = getEffectiveDanmuAtTime(resource, part, part.startTime + t);
            assert.ok(sample.type === type);
            assert.equal(sample.x, getEffectiveDanmuAtTime(resource, clip, offset + t).x);
            assert.equal(sample.type === "text" ? sample.color : sample.textColor,
              resolveEffectColorAtTime(clip.effects, offset + t, 4000));
          }
          const segments = animations[basNameForClip(part.id)]!;
          const gradient = segments.filter(s => s.duration > 0 && s.valueEnd.color !== undefined);
          assert.ok(gradient.length > 0);
          assert.equal(gradient.at(-1)!.valueEnd.color, resolveEffectColorAtTime(clip.effects, end, 4000));
        }
      });
    }

    test(`${label} preserves explicit host color animation, fade and the gradient conflict`, () => {
      const resource: AnyDanmu = { id: "r", type: "text", content: "host", color: 0x808080 };
      const clip = makeTextClip("host", "t", 0, 4000, {
        resourceId: resource.id,
        keyframes: [{ id: "black", timeMs: 4000, properties: { color: 0 }, easing }],
        effects: [buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { span: [0, 4000] }, 4000)]
      });
      const { parts } = edit(resource, clip);
      for (const [index, part] of parts.entries()) {
        assert.ok(part.kind === "resource");
        assert.equal(part.effects?.[0]?.pluginId, fadeIn.id);
        assert.ok(part.keyframes?.some(frame => frame.properties.color !== undefined));
        for (const t of [0, part.duration / 2, part.duration]) {
          const sample = getEffectiveDanmuAtTime(resource, part, part.startTime + t);
          const original = getEffectiveDanmuAtTime(resource, clip, (index === 0 ? 0 : rightOffset) + t);
          assert.ok(sample.type === "text" && original.type === "text");
          assert.equal(sample.color, original.color);
          assert.equal(sample.opacity, original.opacity);
        }
        const gradient = buildInstance(colorGradient, "text", defaultEffectParams(colorGradient), { span: [0, part.duration] }, part.duration);
        const conflict = { ...part, effects: [gradient] };
        assert.throws(() => compileTimelineToBas([makeTrack("t", [conflict])], [resource]), /Effect timing conflicts with animated color/);
      }
    });
  }
}

test("extract one-sided trims, removes whole groups and empty cameras, and cleans links across the root", () => {
  const { timeline, assets } = setup();
  assets.upsertAsset({ id: "res_audio", type: "audio-file", binId: null, audio: { id: "res_audio", name: "test", duration: 3000 } });
  timeline.loadTimeline([
    makeTrack("groups", [rippleGroup("whole", 1000, 1000), rippleGroup("protected", 1900, 500)], {
      subTracks: [{ id: "empty", kind: "camera", name: "empty", visible: true, locked: false, clips: [makeCameraClip("del", "empty", 1000)] }]
    }),
    makeTrack("t", [
      makeTextClip("left", "t", 0, 1500, {
        keyframes: [{ id: "outside", timeMs: 1400, properties: { x: "50%" } }],
        effects: [buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { span: [500, 1500] }, 1500)]
      }),
      makeTextClip("right", "t", 1500, 1000, { parentClipId: "whole_inner", keyframes: [
        { id: "r", timeMs: 1000, properties: { x: "100%" }, easing: "steps(4,end)" }
      ] })
    ], { subTracks: [{ id: "cam", kind: "camera", name: "cam", visible: true, locked: false, clips: [
      makeCameraClip("keep", "cam", 2000, 500, { targetClipIds: ["whole_inner", "right"], inheritedTargets: { trackId: "t", clipIds: ["whole_inner"] } })
    ] }] }),
    makeTrack("audio", [makeAudioClip("sound", "audio", 1400, 1800, 100)], { type: "audio" })
  ]);
  timeline.setWorkArea(1000, 2000);
  assert.deepEqual(timeline.extractWorkArea().protectedGroups, ["protected"]);
  assert.deepEqual(timeline.tracks[0]!.clips.map(c => [c.id, c.startTime]), [["protected", 1900]]);
  assert.equal(timeline.tracks[0]!.subTracks, undefined);
  const [left, right] = timeline.tracks[1]!.clips;
  assert.equal(left!.duration, 1000);
  assert.equal(left!.keyframes![0]!.timeMs, 1400);
  assert.deepEqual(left!.effects![0]!.span, [500, 1000]);
  assert.deepEqual([right!.id, right!.startTime, right!.duration, right!.parentClipId], ["right", 1000, 500, undefined]);
  assert.equal(right!.overrides?.x, "50%");
  const cam = timeline.tracks[1]!.subTracks![0]!.clips[0]!;
  assert.deepEqual(cam.targetClipIds, ["right"]);
  assert.deepEqual(cam.inheritedTargets!.clipIds, []);
  const sound = timeline.tracks[2]!.clips[0]!;
  assert.deepEqual([sound.startTime, sound.duration, sound.sourceInMs], [1000, 1200, 700]);
});

test("nested ripple filters markers by the old inclusive scope before retiming, and rejects locked ancestors", () => {
  const { timeline } = setup();
  const group = rippleGroup("nested", 200, 3000);
  timeline.loadTimeline([makeTrack("outer", [{ kind: "group", id: "g", trackId: "outer", startTime: 800, duration: 3200,
    tracks: [makeTrack("groups", [group])] }])], { markers: markerTimes(999.9, 1000, 1999.9, 2000, 3000, 4000, 4000.1) });
  timeline.enterGroup("g");
  timeline.enterGroup("nested");
  timeline.setCurrentTime(1000);
  timeline.setWorkArea(1000, 2000);
  timeline.rootTracks[0]!.locked = true;
  const original = JSON.stringify(timeline.rootTracks);
  assert.equal(timeline.insertBlankTimeAtPlayhead(500, { mode: "split" }).reason, "locked");
  assert.equal(timeline.extractWorkArea().reason, "locked");
  assert.equal(timeline.selectClipsFromPlayhead("forward").reason, "locked");
  assert.equal(JSON.stringify(timeline.rootTracks), original);
  assert.deepEqual(timeline.rootMarkers, markerTimes(999.9, 1000, 1999.9, 2000, 3000, 4000, 4000.1));
  timeline.rootTracks[0]!.locked = false;
  timeline.extractWorkArea();
  assert.deepEqual(timeline.rootMarkers.map(m => m.timeMs), [999.9, 1000, 1999.9, 2000, 3000, 4000.1]);
  timeline.insertBlankTimeAtPlayhead(1500);
  assert.deepEqual(timeline.rootMarkers.map(m => m.timeMs), [999.9, 1000, 1999.9, 3500, 4000.1, 4500]);
  assert.equal(timeline.rootDuration, 4500);
});

test("invalid times, bad animation and out-of-bounds source windows never partially apply a ripple", () => {
  const { timeline, assets } = setup();
  assets.upsertAsset({ id: "res_audio", type: "audio-file", binId: null, audio: { id: "res_audio", name: "test", duration: 3000 } });
  timeline.loadTimeline([makeTrack("t", [makeTextClip("shift", "t", 2000)]),
    makeTrack("audio", [makeAudioClip("a", "audio", 0, 3000, 0.1)], { type: "audio" })], { markers: markerTimes(1000) });
  timeline.setCurrentTime(1000);
  assert.equal(timeline.extractWorkArea().applied, false);
  timeline.setWorkArea(1000, 2000);
  const before = JSON.stringify(timeline.rootTracks);
  for (const delta of [0, -1, 0.01, NaN, Infinity, Number.MAX_VALUE]) assert.equal(timeline.insertBlankTimeAtPlayhead(delta).applied, false);
  assert.equal(timeline.insertBlankTimeAtPlayhead(500, { mode: "split" }).applied, false);
  assert.equal(timeline.extractWorkArea().applied, false);
  assert.equal(JSON.stringify(timeline.rootTracks), before);
  timeline.tracks[1] = makeTrack("bad", [makeTextClip("bad", "bad", 0, 3000, { keyframes: [
    { id: "k", timeMs: 3000, properties: { x: "80%" }, easing: "invalid" }
  ] })]);
  assert.equal(timeline.extractWorkArea().applied, false);
  assert.equal(timeline.tracks[0]!.clips[0]!.startTime, 2000);
  assert.deepEqual(timeline.workArea, { startMs: 1000, endMs: 2000 });
  assert.deepEqual(timeline.rootMarkers, markerTimes(1000));
});

test("a locked external camera prevents destructive cleanup; an unlocked one is cleaned across scopes", async () => {
  await withDomStubs(async () => {
    const { timeline } = setup();
    const nested = rippleGroup("nested", 500, 2000);
    const external = makeCameraClip("camera", "sub", 0, 3000, {
      targetClipIds: ["nested_inner"], inheritedTargets: { trackId: "main", clipIds: ["nested_inner"] }
    });
    timeline.loadTimeline([makeTrack("groups", [nested]), makeTrack("main", [], { type: "danmu", subTracks: [
      { id: "sub", name: "cam", kind: "camera", locked: true, visible: true, clips: [external] }
    ] })], { markers: markerTimes(499.9, 500, 2499.9, 2500, 2500.1) });
    const { result: history, unmount } = mountHistory(() => useProjectHistory(ref(false), "locked-reference"));
    try {
      timeline.enterGroup("nested");
      timeline.setWorkArea(0, 2000);
      const original = JSON.stringify(timeline.rootTracks);
      assert.equal(timeline.extractWorkArea().reason, "references");
      await nextTick();
      assert.equal(history.undoCount.value, 0);
      assert.equal(JSON.stringify(timeline.rootTracks), original);
      assert.deepEqual(timeline.markers.map(m => m.timeMs), [0, 1999.9, 2000]);
      timeline.leaveGroup();
      timeline.toggleTrackLock("sub");
      timeline.enterGroup("nested");
      timeline.setWorkArea(0, 2000);
      assert.ok(timeline.extractWorkArea().applied);
      assert.deepEqual(timeline.rootMarkers.map(m => m.timeMs), [499.9, 500, 2500.1]);
      assert.equal(timeline.duration, 0);
      const camera = timeline.rootTracks[1]!.subTracks![0]!.clips[0]!;
      assert.deepEqual(camera.targetClipIds, []);
      assert.deepEqual(camera.inheritedTargets?.clipIds, []);
      assert.equal(history.undoCount.value, 2);
      assert.ok(await history.undo());
      assert.deepEqual(timeline.activeGroupPath, ["nested"]);
      assert.equal(timeline.duration, 2000);
      assert.deepEqual(timeline.workArea, { startMs: 0, endMs: 2000 });
      assert.deepEqual(timeline.rootTracks[1]!.subTracks![0]!.clips[0]!.targetClipIds, ["nested_inner"]);
    } finally {
      unmount();
    }
  });
});

test("computeTrimClipToPlayhead validates boundaries, minDuration, group exclusion, and audio sourceInMs", () => {
  const text = makeTextClip("c1", "t1", 1000, 3000);
  assert.deepEqual(computeTrimClipToPlayhead(text, "start", 2000, { minDurationMs: 33.3 }), {
    startTime: 2000,
    duration: 2000
  });
  assert.deepEqual(computeTrimClipToPlayhead(text, "end", 2500, { minDurationMs: 33.3 }), {
    startTime: 1000,
    duration: 1500
  });

  // At or outside clip edges -> null
  assert.equal(computeTrimClipToPlayhead(text, "start", 1000, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(text, "start", 500, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(text, "start", 4000, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(text, "end", 4000, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(text, "end", 4500, { minDurationMs: 33.3 }), null);

  // Shorter than minDurationMs -> null
  assert.equal(computeTrimClipToPlayhead(text, "start", 3980, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(text, "end", 1020, { minDurationMs: 33.3 }), null);

  // Group clip excluded in MVP
  const grp: TimelineGroupClip = { kind: "group", id: "g1", trackId: "t1", startTime: 0, duration: 4000, tracks: [] };
  assert.equal(computeTrimClipToPlayhead(grp, "start", 2000, { minDurationMs: 33.3 }), null);
  assert.equal(computeTrimClipToPlayhead(grp, "end", 2000, { minDurationMs: 33.3 }), null);

  // Audio advances sourceInMs and validates audioDurationMs bounds
  const audio = makeAudioClip("a1", "ta", 1000, 5000, 500);
  assert.deepEqual(
    computeTrimClipToPlayhead(audio, "start", 2000, { minDurationMs: 33.3, isAudio: true, audioDurationMs: 6000 }),
    { startTime: 2000, duration: 4000, sourceInMs: 1500 }
  );
  // Audio sourceInMs + duration exceeds audioDurationMs -> null
  assert.equal(
    computeTrimClipToPlayhead(audio, "start", 2000, { minDurationMs: 33.3, isAudio: true, audioDurationMs: 4000 }),
    null
  );
});

test("computeSameTrackRippleDeletePlan closes gaps on same track, preserves subsequent spacing, and respects locks", () => {
  const track1 = makeTrack("t1", [
    makeTextClip("A", "t1", 0, 2000),
    makeTextClip("B", "t1", 2000, 3000),
    makeTextClip("C", "t1", 5500, 2000),
    makeTextClip("D", "t1", 8000, 1000)
  ]);
  const track2 = makeTrack("t2", [makeTextClip("other", "t2", 4000, 2000)]);
  const lockedTrack = makeTrack("t_locked", [
    makeTextClip("L1", "t_locked", 0, 1000),
    makeTextClip("L2", "t_locked", 1000, 1000)
  ], { locked: true });
  const parentLockedTrack = makeTrack("t_parent_locked", [], {
    locked: true,
    subTracks: [
      {
        id: "sub_locked",
        kind: "camera",
        name: "Cam",
        visible: true,
        locked: false,
        clips: [makeCameraClip("cam_l1", "sub_locked", 0, 1000), makeCameraClip("cam_l2", "sub_locked", 1500, 1000)]
      }
    ]
  });

  const plan = computeSameTrackRippleDeletePlan([track1, track2, lockedTrack, parentLockedTrack], ["B", "L1", "cam_l1"]);
  assert.deepEqual(plan, [
    {
      trackId: "t1",
      removedClipIds: ["B"],
      shifts: [
        { clipId: "C", startTime: 2000 },
        { clipId: "D", startTime: 4500 }
      ]
    }
  ]);

  // Deleting leading clip with gap before it snaps first surviving clip to 0 while keeping later relative gap
  const leadingTrack = makeTrack("t_lead", [
    makeTextClip("first", "t_lead", 1000, 2000),
    makeTextClip("second", "t_lead", 3500, 1500),
    makeTextClip("third", "t_lead", 5500, 1000)
  ]);
  assert.deepEqual(computeSameTrackRippleDeletePlan([leadingTrack], ["first"]), [
    {
      trackId: "t_lead",
      removedClipIds: ["first"],
      shifts: [
        { clipId: "second", startTime: 0 },
        { clipId: "third", startTime: 2000 }
      ]
    }
  ]);

  // Overlapping kept clips: stays non-negative and never pushes surviving clip rightward
  const overlapTrack = makeTrack("t_ov", [
    makeTextClip("K1", "t_ov", 0, 4000),
    makeTextClip("DEL", "t_ov", 1000, 1000),
    makeTextClip("K2", "t_ov", 3000, 2000),
    makeTextClip("K3", "t_ov", 5500, 1000)
  ]);
  assert.deepEqual(computeSameTrackRippleDeletePlan([overlapTrack], ["DEL"]), [
    {
      trackId: "t_ov",
      removedClipIds: ["DEL"],
      shifts: []
    }
  ]);
});

test("trimSelectedClipsStartToPlayhead & EndToPlayhead preserve absolute keyframes, slice effects, advance audio sourceInMs, and compile valid BAS", async () => {
  const { assets, timeline, audio } = setup();
  const baseText = assets.assets.find((item) => item.id === "res_text")!.danmu!;
  audio.add({
    id: "res_audio",
    type: "audio-file",
    name: "bgm.wav",
    url: "blob:bgm",
    file: new File(["a"], "bgm.wav"),
    duration: 10000
  });

  const clip: TimelineResourceClip = {
    ...makeTextClip("c_text", "t_danmu", 1000, 3000),
    overrides: { x: "0%" },
    keyframes: [
      { id: "kf_1", timeMs: 1000, interpolation: "linear", properties: { x: "50%" } },
      { id: "kf_2", timeMs: 2500, interpolation: "linear", properties: { x: "100%" } }
    ],
    effects: [buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { span: [0, 2500] }, 3000)]
  };
  const audioClip = makeAudioClip("c_audio", "t_audio", 1000, 5000, 500);
  const camClip = makeCameraClip("c_cam", "sub_cam", 1000, 3000, {
    keyframes: [{ id: "ckf_1", timeMs: 1500, properties: { camX: 20 } }]
  });
  timeline.loadTimeline([
    makeTrack("t_danmu", [clip], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "Cam",
          visible: true,
          locked: false,
          clips: [camClip]
        }
      ]
    }),
    makeTrack("t_audio", [audioClip], { type: "audio" })
  ]);

  timeline.setSelectedClips(["c_text", "c_audio", "c_cam"], "c_text");
  timeline.setCurrentTime(2000);
  assert.equal(timeline.canTrimClipStartToPlayhead("c_text"), true);
  assert.equal(timeline.canTrimClipStartToPlayhead("c_audio"), true);
  assert.equal(timeline.canTrimClipStartToPlayhead("c_cam"), true);

  const trimmedStartCount = timeline.trimSelectedClipsStartToPlayhead();
  assert.equal(trimmedStartCount, 3);

  const afterText = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.deepEqual([afterText.startTime, afterText.duration], [2000, 2000]);
  assert.equal(afterText.baseKeyframeTimeMs, -1000);
  assert.deepEqual(afterText.keyframes?.map((k) => k.timeMs), [0, 1500]);
  // Absolute time 2000ms still evaluates to 50%, and 3500ms still evaluates to 100%
  assert.equal(getEffectiveDanmuAtTime(baseText, afterText, 2000).x, "50%");
  assert.equal(getEffectiveDanmuAtTime(baseText, afterText, 3500).x, "100%");
  assert.deepEqual(afterText.effects?.[0]?.span, [0, 1500]);

  const afterAudio = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
  assert.deepEqual([afterAudio.startTime, afterAudio.duration, afterAudio.sourceInMs], [2000, 4000, 1500]);

  const afterCam = timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
  assert.deepEqual([afterCam.startTime, afterCam.duration, afterCam.baseKeyframeTimeMs], [2000, 2000, -1000]);
  assert.deepEqual(afterCam.keyframes?.map((k) => k.timeMs), [500]);

  // Right trim at 3200ms keeps 3500ms (local 1500ms) keyframe non-destructively and slices effects
  timeline.setCurrentTime(3200);
  assert.equal(timeline.canTrimClipEndToPlayhead("c_text"), true);
  assert.equal(timeline.trimSelectedClipsEndToPlayhead(), 3);
  assert.equal(afterText.duration, 1200);
  assert.deepEqual(afterText.keyframes?.map((k) => k.timeMs), [0, 1500]);
  assert.deepEqual(afterText.effects?.[0]?.span, [0, 1200]);
  assert.deepEqual([afterAudio.startTime, afterAudio.duration, afterAudio.sourceInMs], [2000, 1200, 1500]);

  // Compiles and parses cleanly in real public/bas.js
  const bas = compileTimelineToBas(timeline.rootTracks, [baseText]);
  assert.equal((await parseBas(bas)).defs.length, 1);
});

test("trimClip and left-edge audio resize advance sourceInMs uniformly", async () => {
  await withDomStubs((dispatchWindow) => {
    const { timeline, danmu, audio } = setup();
    audio.add({
      id: "res_audio",
      type: "audio-file",
      name: "bgm.wav",
      url: "blob:bgm",
      file: new File(["a"], "bgm.wav"),
      duration: 10000
    });
    const audioClip = makeAudioClip("c_audio", "t_audio", 1000, 4000, 500);
    timeline.loadTimeline([makeTrack("t_audio", [audioClip], { type: "audio" })]);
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
        getClipTimelineType: () => "audio"
      })
    )!;

    try {
      interactions.startResizeClip(
        { button: 0, clientX: 100, clientY: 10, stopPropagation() {}, preventDefault() {} } as unknown as MouseEvent,
        audioClip,
        "left"
      );
      dispatchWindow("mousemove", { clientX: 150, clientY: 10, shiftKey: false });
      dispatchWindow("mouseup", { clientX: 150, clientY: 10 });

      const updated = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
      assert.deepEqual([updated.startTime, updated.duration, updated.sourceInMs], [1500, 3500, 1000]);

      // Direct trimClip call also advances/rewinds sourceInMs without exceeding 0
      timeline.trimClip("c_audio", 1200, 3800);
      assert.deepEqual([updated.startTime, updated.duration, updated.sourceInMs], [1200, 3800, 700]);

      // Attempting to trim left past source start (sourceInMs < 0) is rejected cleanly
      timeline.trimClip("c_audio", 0, 5000);
      assert.deepEqual([updated.startTime, updated.duration, updated.sourceInMs], [1200, 3800, 700]);
    } finally {
      scope.stop();
    }
  });
});

test("trim-to-playhead boundary guards, track lock, and effectScopeLocked produce zero history entries", async () => {
  await withDomStubs(async (dispatchWindow) => {
    const { timeline } = setup();
    const isHydrating = ref(true);
    const { unmount } = mountHistory(() => useProjectHistory(isHydrating, ref("proj_trim_guard")));
    try {
      const clip = makeTextClip("c1", "t1", 1000, 1000);
      const lockedClip = makeTextClip("c_lock", "t_lock", 1000, 1000);
      timeline.loadTimeline([
        makeTrack("t1", [clip]),
        makeTrack("t_lock", [lockedClip], { locked: true })
      ]);
      isHydrating.value = false;
      await nextTick();

      // Make one baseline edit so we can verify rejected trims do NOT push an extra entry ahead of it
      timeline.updateClip("c1", { duration: 1200 });
      await nextTick();

      // Outside playhead & below min duration
      timeline.setSelectedClips(["c1", "c_lock"], "c1");
      timeline.setCurrentTime(500);
      assert.equal(timeline.canTrimClipStartToPlayhead("c1"), false);
      assert.equal(timeline.canTrimClipEndToPlayhead("c1"), false);
      assert.equal(timeline.trimSelectedClipsStartToPlayhead(), 0);
      assert.equal(timeline.trimSelectedClipsEndToPlayhead(), 0);

      timeline.setCurrentTime(2190);
      assert.equal(timeline.canTrimClipStartToPlayhead("c1"), false);
      assert.equal(timeline.trimSelectedClipsStartToPlayhead(), 0);

      // Locked track clip
      timeline.setCurrentTime(1500);
      assert.equal(timeline.canTrimClipStartToPlayhead("c_lock"), false);
      assert.equal(timeline.canTrimClipEndToPlayhead("c_lock"), false);

      // Only c_lock selected -> no-op
      timeline.setSelectedClip("c_lock");
      assert.equal(timeline.trimSelectedClipsStartToPlayhead(), 0);
      await nextTick();

      // One Ctrl+Z immediately undoes the baseline duration=1200 edit -> proving no empty entry was pushed
      await dispatchWindow("keydown", {
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {}
      });
      await nextTick();
      assert.equal(timeline.tracks[0]!.clips[0]!.duration, 1000);

      // Locked parent group blocks edits inside entered group
      const innerTrack = makeTrack("inner", [makeTextClip("inner_c", "inner", 0, 2000)]);
      const grp: TimelineGroupClip = {
        kind: "group",
        id: "grp_locked",
        trackId: "outer_locked",
        startTime: 0,
        duration: 2000,
        tracks: [innerTrack]
      };
      isHydrating.value = true;
      timeline.loadTimeline([makeTrack("outer_locked", [grp], { locked: true })]);
      isHydrating.value = false;
      await nextTick();
      timeline.enterGroup("grp_locked");
      timeline.setSelectedClip("inner_c");
      timeline.setCurrentTime(1000);
      assert.equal(timeline.effectScopeLocked, true);
      assert.equal(timeline.canTrimClipStartToPlayhead("inner_c"), false);
      assert.equal(timeline.trimSelectedClipsStartToPlayhead(), 0);
    } finally {
      unmount();
    }
  });
});

test("rippleRemoveSelectedClips shifts subsequent clips on same track, cascades parent/camera cleanup, and undoes in one step", async () => {
  await withDomStubs(async (dispatchWindow) => {
    const { timeline } = setup();
    const isHydrating = ref(true);
    const { unmount } = mountHistory(() => useProjectHistory(isHydrating, ref("proj_ripple")));
    try {
      const cam = makeCameraClip("cam1", "sub_cam", 0, 8000, { targetClipIds: ["B", "C"] });
      const t1 = makeTrack("t1", [
        makeTextClip("A", "t1", 0, 2000),
        makeTextClip("B", "t1", 2000, 3000),
        makeTextClip("C", "t1", 5500, 2000)
      ], {
        subTracks: [
          {
            id: "sub_cam",
            kind: "camera",
            name: "Cam",
            visible: true,
            locked: false,
            clips: [cam]
          }
        ]
      });
      const t2 = makeTrack("t2", [
        makeTextClip("D", "t2", 4000, 2000, { parentClipId: "B" })
      ]);
      timeline.loadTimeline([t1, t2]);
      isHydrating.value = false;
      await nextTick();

      timeline.setSelectedClip("B");
      assert.equal(timeline.canRippleRemoveSelectedClips(), true);
      const removedCount = timeline.rippleRemoveSelectedClips();
      assert.equal(removedCount, 1);

      assert.deepEqual(timeline.tracks[0]!.clips.map((c) => [c.id, c.startTime]), [
        ["A", 0],
        ["C", 2000]
      ]);
      // Track 2 is untouched in time, and orphaned parentClipId is cleared
      const childD = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
      assert.equal(childD.startTime, 4000);
      assert.equal(childD.parentClipId, undefined);
      // Camera targetClipIds cleaned up
      const camAfter = timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
      assert.deepEqual(camAfter.targetClipIds, ["C"]);

      await nextTick();

      // Single undo restores B, C's original startTime, child parentClipId, and camera targets
      await dispatchWindow("keydown", {
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {}
      });
      await nextTick();
      assert.deepEqual(timeline.tracks[0]!.clips.map((c) => [c.id, c.startTime]), [
        ["A", 0],
        ["B", 2000],
        ["C", 5500]
      ]);
      assert.equal((timeline.tracks[1]!.clips[0] as TimelineResourceClip).parentClipId, "B");
      assert.deepEqual((timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip).targetClipIds, ["B", "C"]);
    } finally {
      unmount();
    }
  });
});

test("rippleRemoveClips handles group clips with nested references and camera sub-tracks", () => {
  const { timeline } = setup();
  const grp: TimelineGroupClip = {
    kind: "group",
    id: "grp_del",
    trackId: "t1",
    startTime: 1000,
    duration: 2000,
    tracks: [makeTrack("inner", [makeTextClip("inner_parent", "inner", 0, 2000)])]
  };
  const cam1 = makeCameraClip("cam_del", "sub_cam", 0, 1000);
  const cam2 = makeCameraClip("cam_keep", "sub_cam", 1500, 1000);
  timeline.loadTimeline([
    makeTrack("t1", [
      makeTextClip("before_g", "t1", 0, 1000),
      grp,
      makeTextClip("after_g", "t1", 3500, 1000, { parentClipId: "inner_parent" })
    ], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "Cam",
          visible: true,
          locked: false,
          clips: [cam1, cam2]
        }
      ]
    })
  ]);

  timeline.setSelectedClips(["grp_del", "cam_del"], "grp_del");
  assert.equal(timeline.rippleRemoveSelectedClips(), 2);

  assert.deepEqual(timeline.tracks[0]!.clips.map((c) => [c.id, c.startTime]), [
    ["before_g", 0],
    ["after_g", 1000]
  ]);
  assert.equal((timeline.tracks[0]!.clips[1] as TimelineResourceClip).parentClipId, undefined);
  assert.deepEqual(timeline.tracks[0]!.subTracks![0]!.clips.map((c) => [c.id, c.startTime]), [
    ["cam_keep", 0]
  ]);

  // Removing last camera clip on sub-track cleans up empty sub-track
  timeline.setSelectedClip("cam_keep");
  assert.equal(timeline.rippleRemoveSelectedClips(), 1);
  assert.equal(timeline.tracks[0]!.subTracks?.length ?? 0, 0);
});

test("context menu items for trim-to-playhead and ripple delete are registered across clip menus", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    makeTrack("t1", [makeTextClip("c1", "t1", 1000, 3000)]),
    makeTrack("t_grp", [{ kind: "group", id: "g1", trackId: "t_grp", startTime: 0, duration: 2000, tracks: [] }])
  ]);
  timeline.setCurrentTime(2000);
  timeline.setSelectedClip("c1");

  for (const menuId of ["timeline-clip", "timeline-camera-clip", "timeline-audio-clip"] as const) {
    const items = MENU_REGISTRY[menuId]!.items;
    assert.ok(items.some((item) => item.action === "clip.trimStartToPlayhead"));
    assert.ok(items.some((item) => item.action === "clip.trimEndToPlayhead"));
    assert.ok(items.some((item) => item.action === "clip.rippleDelete"));
  }
  const groupItems = MENU_REGISTRY["timeline-group-clip"]!.items;
  assert.ok(groupItems.some((item) => item.action === "clip.rippleDelete"));

  assert.equal(typeof GLOBAL_COMMANDS["clip.trimStartToPlayhead"], "function");
  assert.equal(typeof GLOBAL_COMMANDS["clip.trimEndToPlayhead"], "function");
  assert.equal(typeof GLOBAL_COMMANDS["clip.rippleDelete"], "function");

  GLOBAL_COMMANDS["clip.trimStartToPlayhead"]!(timeline.tracks[0]!.clips[0]!);
  assert.equal(timeline.tracks[0]!.clips[0]!.startTime, 2000);
  assert.equal(timeline.tracks[0]!.clips[0]!.duration, 2000);
});

test("left-trim uses quantized deltaStart for sliceEffects, advances offline audio sourceInMs, and ripples multi-clip & nested group tracks", () => {
  const { assets, timeline } = setup();

  // 1. Fractional 30fps timestamps must not leave a sub-picosecond ghost effect when trimmed flush with effect end
  const fractionalClip: TimelineResourceClip = {
    ...makeTextClip("c_frac", "t_frac", 1033.3, 2000),
    effects: [buildInstance(fadeIn, "text", defaultEffectParams(fadeIn), { id: "fx_frac", span: [0, 1033.4] }, 2000)]
  };

  // 2. Offline audio clip (present in assets store & audio track, not loaded in useAudioStore, sourceInMs omitted)
  assets.upsertAsset({
    id: "res_offline_audio",
    type: "audio-file",
    binId: null,
    audio: { id: "res_offline_audio", name: "offline.wav", duration: 6000 }
  });
  const offlineAudioClip: TimelineResourceClip = {
    id: "c_offline_audio",
    kind: "resource",
    resourceId: "res_offline_audio",
    trackId: "t_offline_audio",
    startTime: 1000,
    duration: 5000,
    keyframes: [],
    params: { volume: 0, muted: false }
  };

  timeline.loadTimeline([
    makeTrack("t_frac", [fractionalClip]),
    makeTrack("t_offline_audio", [offlineAudioClip], { type: "audio", solo: true })
  ]);

  assert.equal(timeline.trimClipsStartToPlayhead(["c_frac"], 2066.7), 1);
  const trimmedFrac = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.deepEqual([trimmedFrac.startTime, trimmedFrac.duration], [2066.7, 966.6]);
  assert.equal(trimmedFrac.effects, undefined);

  assert.equal(timeline.trimClipsStartToPlayhead(["c_offline_audio"], 2000), 1);
  const trimmedOfflineAudio = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
  assert.deepEqual(
    [trimmedOfflineAudio.startTime, trimmedOfflineAudio.duration, trimmedOfflineAudio.sourceInMs],
    [2000, 4000, 1000]
  );

  // Offline audio exceeding asset duration on left-trim is rejected
  const overlongOfflineAudio: TimelineResourceClip = {
    id: "c_overlong_audio",
    kind: "resource",
    resourceId: "res_offline_audio",
    trackId: "t_offline_audio",
    startTime: 0,
    duration: 8000,
    keyframes: [],
    params: { volume: 0, muted: false }
  };
  timeline.tracks[1]!.clips.push(overlongOfflineAudio);
  assert.equal(timeline.canTrimClipStartToPlayhead("c_overlong_audio", 1000), false);

  // Ripple-deleting all clips on a solo audio track resets track type and clears solo
  assert.equal(timeline.rippleRemoveClips(["c_offline_audio", "c_overlong_audio"]), 2);
  assert.equal(timeline.tracks[1]!.type, undefined);
  assert.equal(timeline.tracks[1]!.solo, undefined);

  // 3. Multi-clip non-consecutive same-track ripple delete inside an unlocked nested group updates group duration
  const innerGroup: TimelineGroupClip = {
    kind: "group",
    id: "grp_nested_ripple",
    trackId: "t_root",
    startTime: 500,
    duration: 14000,
    tracks: [
      makeTrack("t_in", [
        makeTextClip("in_A", "t_in", 0, 2000),
        makeTextClip("in_B", "t_in", 2000, 2000),
        makeTextClip("in_C", "t_in", 5000, 2000),
        makeTextClip("in_D", "t_in", 7500, 2000),
        makeTextClip("in_E", "t_in", 10000, 2000),
        makeTextClip("in_F", "t_in", 13000, 1000)
      ])
    ]
  };
  timeline.loadTimeline([makeTrack("t_root", [innerGroup])]);
  timeline.enterGroup("grp_nested_ripple");
  assert.equal(timeline.rippleRemoveClips(["in_B", "in_D"]), 2);
  assert.deepEqual(
    timeline.tracks[0]!.clips.map((c) => [c.id, c.startTime]),
    [
      ["in_A", 0],
      ["in_C", 2000],
      ["in_E", 4000],
      ["in_F", 7000]
    ]
  );
  timeline.leaveGroup();
  assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineGroupClip).duration, 8000);
});
