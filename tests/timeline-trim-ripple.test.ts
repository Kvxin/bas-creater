import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, effectScope, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type {
  TimelineCameraClip,
  TimelineClip,
  TimelineGroupClip,
  TimelineResourceClip,
  TimelineTrack
} from "../src/types/timeline";
import { compileTimelineToBas } from "../src/core/compiler";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import {
  computeSameTrackRippleDeletePlan,
  computeTrimClipToPlayhead
} from "../src/core/timelineTracks";
import fadeIn from "../src/effects/plugins/fade-in";
import { GLOBAL_COMMANDS, MENU_REGISTRY } from "../src/config/menus";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineInteractions } from "../src/composables/useTimelineInteractions";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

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
