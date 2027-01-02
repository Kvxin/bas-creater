import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, nextTick, ref } from "vue";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import type { BasImportObject } from "../src/core/basImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { normalizeProjectData, serializeProjectData } from "../src/core/projectSchema";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import { formatFrameTimecode, parseTimelineJumpInput } from "../src/core/timeline";
import { collectMinimapOverviewItems } from "../src/core/timelineMinimap";
import { GLOBAL_COMMANDS, MENU_REGISTRY } from "../src/config/menus";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { useEditorPreferencesStore } from "../src/stores/editorPreferences";
import { mountHistory } from "./helpers/mountHistory";
import { parseBas } from "./helpers/basParser";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "hello" } });
  return { timeline: useTimelineStore(), danmu: useDanmuStore(), audio: useAudioStore() };
};

const track = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id, name: id, type: clips.length ? "danmu" : undefined, visible: true, muted: false, locked: false, clips, ...extra
});

const textClip = (id: string, trackId: string, startTime: number, extra: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  id, kind: "resource", resourceId: "text", trackId, startTime, duration: 1000, keyframes: [], ...extra
});

const group = (id: string, trackId: string, startTime: number, tracks: TimelineTrack[]): TimelineGroupClip => ({
  kind: "group", id, trackId, startTime, duration: 1000, tracks
});

const allIds = (clip: TimelineClip): string[] =>
  clip.kind === "group" ? [clip.id, ...clip.tracks.flatMap((item) => [item.id, ...item.clips.flatMap(allIds)])] : [clip.id];

test("outliner moves across group boundaries recheck locks, preserve overrides and undo together", async () => {
  const { timeline, danmu } = setup();
  const hydrating = ref(true);
  const history = mountHistory(hydrating, "scene-layers");
  try {
    const layer = (id: string) => track(`t${id}`, [textClip(id, `t${id}`, 0, { overrides: { opacity: 0.8 } })]);
    timeline.loadTimeline([layer("a"), layer("b"), track("outer", [group("g", "outer", 100, [layer("c"), layer("d")])]), layer("e")]);
    timeline.enterGroup("g");
    timeline.setCurrentTime(400);
    const state = () => JSON.stringify(timeline.rootTracks);
    timeline.rootTracks[2]!.locked = true;
    const locked = state();
    assert.equal(timeline.moveSceneLayer("c", "e", true), false);
    assert.equal(state(), locked);
    timeline.rootTracks[2]!.locked = false;
    timeline.isPlaying = true;
    const revision = timeline.playbackSeekRevision;
    timeline.setCurrentTime(401, "clock");
    assert.equal(timeline.playbackSeekRevision, revision);
    timeline.setCurrentTime(410);
    assert.equal(timeline.playbackSeekRevision, revision + 1);
    assert.equal(timeline.moveSceneLayer("e", "c", true), false);
    timeline.isPlaying = false;
    hydrating.value = false;
    await nextTick();
    const before = state();
    assert.equal(timeline.moveSceneLayer("e", "b", true), true);
    await nextTick();
    const after = state();
    assert.equal(after.match(/"zIndex"/g)?.length, 2);
    assert.equal(after.match(/"opacity":0.8/g)?.length, 5);
    assert.equal(danmu.danmus[0]!.zIndex, undefined);
    assert.deepEqual(timeline.activeGroupPath, ["g"]);
    history.dispatchKeyDown({ key: "z", ctrlKey: true });
    await nextTick();
    assert.equal(state(), before);
    history.dispatchKeyDown({ key: "y", ctrlKey: true });
    await nextTick();
    assert.equal(state(), after);
    timeline.toggleTrackVisibility("ta", []);
    assert.equal(timeline.rootTracks[0]!.visible, false);
    assert.deepEqual(timeline.activeGroupPath, ["g"]);
  } finally {
    history.unmount();
  }
});

test("locked group protects child audio volume, mute and trim even on an unlocked inner track", () => {
  const { timeline, audio } = setup();
  audio.add({ id: "a", type: "audio-file", name: "a.wav", url: "blob:a", file: new File([], "a.wav"), duration: 3000 });
  const inner = track("inner", [textClip("clip", "inner", 0, { resourceId: "a", sourceInMs: 500 })], { type: "audio" });
  timeline.loadTimeline([track("root", [group("g", "root", 500, [inner])])]);
  timeline.enterGroup("g");
  timeline.rootTracks[0]!.locked = true;
  assert.equal(timeline.effectScopeLocked, true);
  const clip = timeline.tracks[0]!.clips[0]!;
  const before = JSON.stringify(clip);
  timeline.updateClipVolume("clip", -10);
  timeline.toggleClipMuted("clip");
  timeline.previewClipParams("clip", { volume: -6 });
  timeline.commitPreview();
  assert.equal(JSON.stringify(clip), before);
  assert.equal(timeline.updateAudioClipTiming("clip", { duration: 250 }), false);
  assert.equal(timeline.slipAudioClipSource("clip", 0), false);
  assert.equal(timeline.resetAudioClipTrim("clip"), false);
  assert.equal(JSON.stringify(clip), before);
});

test("audio timing edits respect source bounds, locked tracks, fps and timeline order", () => {
  const { timeline, audio } = setup();
  audio.add({ id: "a", type: "audio-file", name: "a.wav", url: "blob:a", file: new File([], "a.wav"), duration: 3000 });
  const clip = textClip("clip", "au", 0, { resourceId: "a", sourceInMs: 500 });
  timeline.loadTimeline([track("au", [clip, { ...clip, id: "other", startTime: 2000 }], { type: "audio" }),
    track("dm", [textClip("text", "dm", 0)])]);
  timeline.fps = 25;
  assert.equal(timeline.updateAudioClipTiming("text", { duration: 400 }), false);
  assert.equal(timeline.updateAudioClipTiming("clip", { duration: NaN }), false);
  assert.equal(timeline.updateAudioClipTiming("clip", { startTime: 3000.08, duration: 0 }), true);
  const lane = timeline.tracks[0]!;
  const edited = lane.clips[1]!;
  assert.deepEqual([edited.id, edited.startTime, edited.duration], ["clip", 3000.1, 40]);
  assert.equal(timeline.slipAudioClipSource("clip", 5000), true);
  assert.equal(edited.sourceInMs, 2960);
  assert.equal(timeline.updateAudioClipTiming("clip", { duration: 2000 }), false);
  lane.locked = true;
  assert.equal(timeline.slipAudioClipSource("clip", 0), false);
  assert.equal(timeline.updateAudioClipTiming("clip", { startTime: 100 }), false);
  assert.equal(timeline.resetAudioClipTrim("clip"), false);
  assert.deepEqual([edited.startTime, edited.duration, edited.sourceInMs], [3000.1, 40, 2960]);
  lane.locked = false;
  assert.equal(timeline.resetAudioClipTrim("clip"), true);
  assert.deepEqual([edited.startTime, edited.duration, edited.sourceInMs], [3000.1, 3000, 0]);
  assert.equal(timeline.duration, 6000.1);
});

test("timing, slip and reset each undo and redo in one step without saving the waveform preview", async () => {
  const { timeline } = setup();
  const hydrating = ref(true);
  const history = mountHistory(hydrating, "audio-timing");
  try {
    useAssetsStore().upsertAsset({ id: "a", type: "audio-file", binId: null,
      audio: { id: "a", name: "a.wav", duration: 3000 }, location: { kind: "project", path: "a.wav" } });
    timeline.loadTimeline([track("au", [textClip("clip", "au", 0, { resourceId: "a", sourceInMs: 0 })], { type: "audio" })]);
    timeline.setSelectedClip("clip");
    hydrating.value = false;
    const state = () => JSON.stringify(timeline.rootTracks);
    for (const change of [
      () => timeline.updateAudioClipTiming("clip", { startTime: 700, duration: 1200 }),
      () => timeline.slipAudioClipSource("clip", 800),
      () => timeline.resetAudioClipTrim("clip")
    ]) {
      const before = state();
      timeline.slipPreview = { clipId: "clip", sourceInMs: 700 };
      await nextTick();
      timeline.discardPreview();
      assert.equal(change(), true);
      await nextTick();
      const after = state();
      assert.notEqual(after, before);
      history.dispatchKeyDown({ key: "z", ctrlKey: true });
      await nextTick();
      assert.equal(state(), before);
      history.dispatchKeyDown({ key: "y", ctrlKey: true });
      await nextTick();
      assert.equal(state(), after);
    }
  } finally {
    history.unmount();
  }
});

const penPoints = [{ x: 30, y: 25 }, { x: 90, y: 50 }];

test("pen tool prefers the selected free lane and skips hidden, locked, audio, camera and occupied lanes (#115)", () => {
  const { timeline, danmu } = setup();
  assert.equal(typeof timeline.addPenPath, "function");
  const parent = track("parent", [textClip("base", "parent", 0)], {
    subTracks: [{ id: "camera", name: "camera", visible: true, locked: false, kind: "camera", clips: [] }]
  });
  timeline.loadTimeline([track("hidden", [], { visible: false }), track("audio", [], { type: "audio" }),
    track("locked", [], { locked: true }), track("other"), parent]);
  timeline.setCurrentTime(1000);
  timeline.selectTrack("parent");
  const clip = timeline.addPenPath(penPoints, false)!;
  assert.deepEqual([clip.trackId, clip.startTime, clip.duration], ["parent", 1000, 5000]);
  assert.deepEqual(timeline.selectedClipIds, [clip.id]);
  assert.equal(danmu.selected?.type, "path");
  assert.equal(danmu.selectedId, clip.resourceId);
  assert.equal(timeline.addPenPath(penPoints, true)!.trackId, "other");
  timeline.selectTrack("camera");
  const third = timeline.addPenPath(penPoints, false)!;
  assert.equal(timeline.tracks.length, 6);
  assert.equal(third.trackId, timeline.tracks[5]!.id);
  assert.equal(danmu.danmus.length, 4);
  assert.equal(parseBas(compileTimelineToBas(timeline.rootTracks, danmu.danmus)).defs.length, 4);
});

test("pen tool keeps nested edits local and rejects blocked or degenerate drafts without writing (#115)", () => {
  const { timeline, danmu } = setup();
  useEditorPreferencesStore().updateCreation({ defaultClipDurationMs: 2000 });
  assert.equal(typeof timeline.addPenPath, "function");
  const inner = track("inner", [textClip("base", "inner", 0)], { solo: true });
  timeline.loadTimeline([track("root", [group("g", "root", 2000, [inner])], { locked: true })]);
  timeline.enterGroup("g");
  assert.equal(timeline.addPenPath(penPoints, false), null);
  timeline.rootTracks[0]!.locked = false;
  timeline.rootTracks[0]!.clips[0]!.disabled = true;
  assert.equal(timeline.addPenPath(penPoints, false), null);
  timeline.rootTracks[0]!.clips[0]!.disabled = false;
  timeline.isPlaying = true;
  assert.equal(timeline.addPenPath(penPoints, false), null);
  timeline.isPlaying = false;
  timeline.setPathNodeEditClip("base");
  assert.equal(timeline.addPenPath(penPoints, false), null);
  timeline.setPathNodeEditClip(null);
  assert.equal(timeline.addPenPath(penPoints.slice(0, 1), false), null);
  assert.equal(danmu.danmus.length, 1);
  assert.equal(timeline.tracks.length, 1);
  timeline.setCurrentTime(500);
  const clip = timeline.addPenPath(penPoints, false)!;
  assert.equal(clip.startTime, 500);
  assert.equal(timeline.tracks.length, 2);
  assert.equal(timeline.isTrackEffectivelyVisible(clip.trackId), true);
  assert.equal(timeline.tracks[0]!.solo, true);
  assert.equal(timeline.rootTracks[0]!.clips[0]!.duration, 2500);
  assert.equal(timeline.rootTracks.length, 1);
});

const roundTripTimeline = (timeline: ReturnType<typeof useTimelineStore>, id: string) => {
  const assets = useAssetsStore();
  return normalizeProjectData(serializeProjectData({
    version: 7, id, name: id, createdAt: 1, updatedAt: 1, canvas: timeline.projectCanvas,
    assets: assets.assets, bins: assets.bins, danmus: useDanmuStore().danmus, audioMeta: [],
    tracks: timeline.rootTracks, timeline: { duration: timeline.rootDuration, ...timeline.getTimelineSettings() }
  }));
};

test("#147 anchor edit offsets only explicit position axes, ignoring auto-keying and selection", () => {
  const { timeline, danmu } = setup();
  const original = JSON.stringify(danmu.danmus);
  timeline.loadTimeline([track("t", [textClip("a", "t", 0, {
    threeD: true, z: 200, overrides: { x: "20%", y: "50%", content: "Track" },
    keyframes: [
      { id: "x", timeMs: 250, properties: { x: "30%", opacity: 0.4 }, easing: "ease-in" },
      { id: "s", timeMs: 500, properties: { scale: 2, rotateZ: 90 } },
      { id: "y", timeMs: 1250, properties: { y: "60%" }, interpolation: "step" }
    ]
  }), textClip("other", "t", 1000)])], { canvas: { width: 1000, height: 500 } });
  timeline.setSelectedClips(["a"]);
  timeline.setSelectedKeyframe("x");
  timeline.setCurrentTime(500);
  timeline.setAutoKeyframe(true);
  timeline.registerTextSizeHandler(() => ({ width: 120, height: 30 }));
  const target = { anchorX: 0.5, anchorY: 0.5 };
  assert.equal(timeline.updateTextClipsAnchor(["a", "a"], target), 1);
  const [clip, sibling] = timeline.tracks[0]!.clips;
  assert.deepEqual(clip?.overrides, { ...target, x: "17%", y: "74%", content: "Track" });
  assert.deepEqual(clip?.keyframes, [
    { id: "x", timeMs: 250, properties: { x: "27%", opacity: 0.4 }, easing: "ease-in" },
    { id: "s", timeMs: 500, properties: { scale: 2, rotateZ: 90 } },
    { id: "y", timeMs: 1250, properties: { y: "84%" }, interpolation: "step" }
  ]);
  assert.equal(timeline.updateTextClipsAnchor(["a"], target), 0);
  assert.equal(timeline.selectedKeyframeId, "x");
  assert.equal(sibling?.overrides, undefined);
  assert.equal(JSON.stringify(danmu.danmus), original);
  assert.equal(parseBas(compileTimelineToBas(timeline.tracks, danmu.danmus)).defs.length, 2);
  const reopened = roundTripTimeline(timeline, "anchor");
  assert.equal(reopened.version, 7);
  assert.deepEqual(reopened.tracks[0]!.clips[0]!.overrides, clip!.overrides);
  assert.deepEqual(reopened.tracks[0]!.clips[0]!.keyframes, clip!.keyframes);
  assert.equal(reopened.tracks[0]!.clips[1]!.overrides, undefined);
});

test("#147 batch anchor edit respects text instances, ancestor locks, parent sizes and missing references", () => {
  const { timeline, danmu } = setup();
  useAssetsStore().upsertAsset({ id: "button", binId: null, type: "button", danmu: { id: "button", type: "button" } });
  timeline.loadTimeline([
    track("t", [textClip("p", "t", 0), textClip("c", "t", 0, { parentClipId: "p" }),
      textClip("b", "t", 0, { resourceId: "button" })]),
    track("locked", [textClip("l", "locked", 0), group("g", "locked", 1000, [track("nested", [textClip("n", "nested", 0)])])], {
      locked: true, subTracks: [{ ...track("sub", [textClip("s", "sub", 0)]), kind: "camera", subTracks: undefined,
        subTracksCollapsed: undefined, solo: undefined }]
    })
  ]);
  const target = { anchorX: 0.5, anchorY: 0.5 };
  timeline.canvasReferenceSize = { width: 1200, height: 600 };
  timeline.parentReferenceSizes = { p: { width: 300, height: 50 } };
  timeline.registerTextSizeHandler(id => id === "p" ? { width: 240, height: 60 } : { width: 60, height: 20 });
  const locked = JSON.stringify(timeline.tracks[1]);
  assert.equal(timeline.updateTextClipsAnchor(["p", "c", "l", "g", "s", "b", "missing"], target), 2);
  const [p, c, button] = timeline.tracks[0]!.clips;
  assert.deepEqual(p?.overrides, { ...target, x: "10%", y: "5%" });
  assert.deepEqual(c?.overrides, { ...target, x: "10%", y: "20%" });
  assert.equal(button?.overrides, undefined);
  assert.equal(danmu.danmus[0]!.anchorX, undefined);
  timeline.parentReferenceSizes = {};
  timeline.updateTextClipsAnchor(["c"], { anchorX: 1 });
  assert.deepEqual(c?.overrides, { ...target, anchorX: 1, x: "10%", y: "20%" });
  timeline.updateTextClipsAnchor(["p"], { anchorY: 1 }, { keepPosition: false });
  assert.deepEqual(p?.overrides, { ...target, anchorY: 1, x: "10%", y: "5%" });
  timeline.enterGroup("g");
  assert.equal(timeline.effectScopeLocked, true);
  assert.equal(timeline.updateTextClipsAnchor(["n"], target), 0);
  assert.equal(JSON.stringify(timeline.rootTracks[1]), locked);
});

test("#147 inactive multiline text uses its effective size, percent font and project dimensions", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("t", [textClip("a", "t", 5000, { overrides: { content: "ABCD\nZ", fontSize: "5%" } })])]);
  timeline.updateTextClipsAnchor(["a"], { anchorX: 0.5, anchorY: 0.5 });
  assert.deepEqual(timeline.tracks[0]!.clips[0]!.overrides, {
    content: "ABCD\nZ", fontSize: "5%", anchorX: 0.5, anchorY: 0.5, x: "5%", y: "8.8889%"
  });
});

test("track and all clip menus support label editing and selecting a label group", () => {
  for (const id of ["track-header", "subtrack-header", "timeline-clip", "timeline-camera-clip", "timeline-audio-clip", "timeline-group-clip"]) {
    const items = MENU_REGISTRY[id]!.items;
    assert.ok(items.some(item => item.id === "labelColors"), id);
    assert.ok(items.some(item => item.action === "label.select"), id);
  }
});

test("label inheritance, overrides, clearing, visibility, scope and locks are independent of resource identity", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    track("a", [textClip("a1", "a", 0), textClip("a2", "a", 1000)]),
    track("b", [textClip("b1", "b", 0)]),
    track("hidden", [textClip("h", "hidden", 0)], { visible: false, labelColor: "red" }),
    track("lock", [group("g", "lock", 0, [track("inner", [textClip("i", "inner", 0)], { labelColor: "red" })])], {
      locked: true, labelColor: "red"
    })
  ]);
  assert.ok(timeline.setTrackLabelColor("a", "red"));
  assert.equal(timeline.setClipsLabelColor(["b1", "a1", "b1", "g", "i"], "red"), 2);
  assert.equal(timeline.setClipsLabelColor(["a2"], "blue"), 1);
  assert.equal(timeline.setTrackLabelColor("lock", "blue"), false);
  timeline.selectClipsByLabelColor("red");
  assert.deepEqual(timeline.selectedClipIds, ["a1", "b1", "g"]);
  timeline.setClipsLabelColor(["a2"], undefined);
  timeline.selectClipsByLabelColor("red");
  assert.deepEqual(timeline.selectedClipIds, ["a1", "a2", "b1", "g"]);
  timeline.setTrackLabelColor("a", undefined);
  timeline.selectClipsByLabelColor("red");
  timeline.selectClipsByLabelColor(undefined);
  assert.deepEqual(timeline.selectedClipIds, ["a1", "b1", "g"]);
  timeline.enterGroup("g");
  assert.equal(timeline.setTrackLabelColor("inner", "teal"), false);
  assert.equal(timeline.setClipsLabelColor(["i"], "blue"), 0);
  timeline.selectClipsByLabelColor("red");
  assert.deepEqual(timeline.selectedClipIds, ["i"]);
});

test("explicit labels survive split and copy, without changing BAS", () => {
  const { timeline, danmu } = setup();
  timeline.loadTimeline([track("a", [textClip("c", "a", 0)]), track("b")]);
  const before = compileTimelineToBas(timeline.tracks, danmu.danmus);
  timeline.setTrackLabelColor("a", "orange");
  timeline.setClipsLabelColor(["c"], "purple");
  assert.equal(compileTimelineToBas(timeline.tracks, danmu.danmus), before);
  assert.equal(timeline.splitClip("c", 500)?.labelColor, "purple");
  assert.equal(timeline.copyClipToTrack("c", "b", { startTime: 2000 })?.labelColor, "purple");
  timeline.selectClipsByLabelColor("purple");
  assert.equal(timeline.selectedClipIds.length, 3);
});

test("track and batch clip labels are separate history steps; minimap navigation adds no step", async () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    track("a", [textClip("a1", "a", 0)]),
    track("b", [textClip("b1", "b", 0), group("g", "b", 1000, [track("inner", [textClip("i", "inner", 0)])])])
  ], { zoomScale: 80 });
  const hydrating = ref(true);
  const noop = () => {};
  const renderer = createRenderer<object, object>({
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
    createElement: () => ({}), createComment: () => ({}), createText: () => ({}),
    parentNode: () => null, nextSibling: () => null
  });
  const app = renderer.createApp({ setup() {
    useProjectHistory(hydrating, "label-history");
    return () => null;
  } });
  const keys = new Set<(e: KeyboardEvent) => Promise<void>>();
  const globals = {
    window: {
      addEventListener(type: string, fn: (e: KeyboardEvent) => Promise<void>) { if (type === "keydown") keys.add(fn); },
      removeEventListener(type: string, fn: (e: KeyboardEvent) => Promise<void>) { if (type === "keydown") keys.delete(fn); }
    },
    navigator: { platform: "Win32" }, HTMLElement: class {}
  };
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const keypress = async (key: string) => {
    for (const listener of keys) await listener({ key, ctrlKey: true, preventDefault: noop } as KeyboardEvent);
    await nextTick();
  };
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
    app.use(i18n);
    app.mount({});
    hydrating.value = false;
    await nextTick();
    timeline.setTrackLabelColor("a", "pink");
    await nextTick();
    timeline.setClipsLabelColor(["a1", "b1"], "green");
    await nextTick();
    timeline.setMinimapZoom(375);
    await nextTick();
    const labels = () => timeline.tracks.map(item => item.clips[0]!.labelColor);
    await keypress("z");
    assert.deepEqual(labels(), [undefined, undefined]);
    assert.equal(timeline.tracks[0]!.labelColor, "pink");
    await keypress("z");
    assert.equal(timeline.tracks[0]!.labelColor, undefined);
    await keypress("y");
    await keypress("y");
    assert.deepEqual(labels(), ["green", "green"]);
    assert.equal(timeline.tracks[0]!.labelColor, "pink");
    assert.equal(timeline.zoomScale, 375);

    timeline.timelineScroll = { left: 401, top: 29 };
    timeline.enterGroup("g");
    timeline.setMinimapZoom(700);
    timeline.timelineScroll = { left: 222, top: 10 };
    timeline.setTrackLabelColor("inner", "blue");
    await nextTick();
    const revision = timeline.navigationRevision;
    await keypress("z");
    assert.deepEqual(timeline.activeGroupPath, []);
    assert.equal(timeline.zoomScale, 375, "undo returning to the root must restore the root minimap zoom");
    assert.equal(timeline.getTimelineSettings().zoomScale, 80);
    assert.deepEqual(timeline.timelineScroll, { left: 401, top: 29 });
    assert.equal(timeline.navigationRevision, revision + 1);
    await keypress("y");
    assert.deepEqual(timeline.activeGroupPath, ["g"]);
    assert.equal(timeline.zoomScale, 700);
    assert.deepEqual(timeline.timelineScroll, { left: 222, top: 10 });
    assert.equal(timeline.tracks[0]!.labelColor, "blue");
  } finally {
    app.unmount();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  assert.equal(keys.size, 0);
});

test("addClip types empty tracks, rejects mismatched resources, and removing the last clip clears the type", () => {
  const { timeline, danmu, audio } = setup();
  audio.add({ id: "audio", type: "audio-file", name: "a.wav", url: "blob:a", file: new File(["a"], "a.wav"), duration: 3000 });
  timeline.loadTimeline([track("t")]);
  const clip = timeline.addClip(danmu.danmus[0]!, "t", 500)!;
  const target = timeline.tracks[0]!;
  assert.equal(target.type, "danmu");
  assert.deepEqual([clip.startTime, clip.duration], [500, 5000]);
  assert.equal(timeline.selectedClipId, clip.id);
  assert.equal(timeline.selectedKeyframeId, BASE_KEYFRAME_ID);
  assert.equal(danmu.selectedId, "text");
  assert.equal(timeline.addClip(audio.audioResources[0]!, "t", 0), undefined);
  assert.equal(target.clips.length, 1);
  timeline.removeClip(clip.id);
  assert.equal(target.type, undefined);
  assert.equal(timeline.selectedClipId, null);
});

test("moveClipToTrack only moves between compatible unlocked tracks", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("a", [textClip("c", "a", 0)]), track("b"), track("au", [], { type: "audio" })]);
  assert.equal(timeline.moveClipToTrack("c", "au"), false);
  assert.equal(timeline.moveClipToTrack("c", "b", { startTime: 200 }), true);
  const [a, b] = timeline.tracks;
  assert.equal(a!.type, undefined);
  assert.equal(b!.type, "danmu");
  assert.deepEqual([b!.clips[0]!.trackId, b!.clips[0]!.startTime], ["b", 200]);
  a!.locked = true;
  assert.equal(timeline.moveClipToTrack("c", "a"), false);
});

test("copyClipToTrack and clipboard paste clone nested groups with fresh ids and remapped parents", () => {
  const { timeline } = setup();
  const inner = track("inner", [textClip("p", "inner", 0), textClip("ch", "inner", 0, { parentClipId: "p" })]);
  timeline.loadTimeline([track("root", [group("g", "root", 0, [inner])]), track("empty")]);
  const source = timeline.tracks[0]!.clips[0]!;
  const sourceIds = allIds(source);

  const copy = timeline.copyClipToTrack("g", "root", { startTime: 2000 }) as TimelineGroupClip;
  assert.equal(copy.startTime, 2000);
  assert.ok(allIds(copy).every((id) => !sourceIds.includes(id)));
  const [copiedParent, copiedChild] = copy.tracks[0]!.clips as TimelineResourceClip[];
  assert.equal(copiedChild!.parentClipId, copiedParent!.id);
  assert.deepEqual(allIds(source), sourceIds);

  timeline.copyClipToClipboard(source);
  assert.equal(timeline.hasClipboardClip(), true);
  const pasted = timeline.pasteClipFromClipboard("empty", 300)!;
  assert.equal(pasted.startTime, 300);
  assert.equal(timeline.tracks[1]!.type, "danmu");
  assert.equal(timeline.selectedClipId, pasted.id);
  assert.ok(allIds(pasted).every((id) => !sourceIds.includes(id)));
  timeline.clearClipboard();
  assert.equal(timeline.pasteClipFromClipboard("empty", 0), null);
});

test("createGroup and ungroupClip round-trip keeps absolute times", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("a", [textClip("c1", "a", 1000)]), track("b", [textClip("c2", "b", 3000)])]);
  timeline.setSelectedClips(["c1", "c2", "missing"]);
  assert.deepEqual(timeline.selectedClipIds, ["c1", "c2"]);
  assert.equal(timeline.canCreateGroup(), true);
  const created = timeline.createGroup()!;
  assert.equal(created.name, i18n.global.t("groups.defaultName", { n: 1 }));
  assert.deepEqual([created.startTime, created.duration], [1000, 3000]);
  assert.equal(timeline.tracks.length, 1);
  assert.deepEqual(created.tracks.map((item) => item.clips[0]!.startTime), [0, 2000]);
  assert.equal(timeline.selectedClipId, created.id);

  assert.equal(timeline.ungroupClip(created.id), true);
  assert.deepEqual(timeline.tracks.map((item) => item.clips[0]!.startTime), [1000, 3000]);
  assert.deepEqual(timeline.selectedClipIds, ["c1", "c2"]);
});

test("moving or copying a clip into a later group shifts the group to keep absolute times", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    track("r", [group("g", "r", 2000, [track("inner", [textClip("ic", "inner", 0)])])]),
    track("s", [textClip("c1", "s", 500)]),
    track("s2", [textClip("c2", "s2", 3000)])
  ]);
  assert.equal(timeline.canMoveClipIntoGroup("g", "g"), false);
  assert.equal(timeline.moveClipIntoGroup("c1", "g"), true);
  const target = timeline.tracks[0]!.clips[0] as TimelineGroupClip;
  assert.equal(target.startTime, 500);
  assert.equal(target.tracks[0]!.clips[0]!.startTime, 1500);
  assert.deepEqual([target.tracks[1]!.clips[0]!.id, target.tracks[1]!.clips[0]!.startTime], ["c1", 0]);
  assert.equal(timeline.tracks[1]!.type, undefined);

  assert.equal(timeline.copyClipIntoGroup("c2", "g"), true);
  const copied = target.tracks[2]!.clips[0]!;
  assert.notEqual(copied.id, "c2");
  assert.equal(copied.startTime, 2500);
  assert.equal(timeline.tracks[2]!.clips[0]!.id, "c2");
  assert.equal(timeline.selectedClipId, "g");
});

test("entering and leaving a group converts the playhead between local and parent time", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("inner", [textClip("ic", "inner", 0)])])])]);
  timeline.setCurrentTime(2500);
  timeline.enterGroup("g");
  assert.deepEqual(timeline.activeGroupPath, ["g"]);
  assert.equal(timeline.currentTime, 500);
  assert.equal(timeline.tracks[0]!.id, "inner");
  timeline.setCurrentTime(700);
  timeline.leaveGroup();
  assert.deepEqual(timeline.activeGroupPath, []);
  assert.equal(timeline.currentTime, 2700);
  assert.equal(timeline.selectedClipId, "g");
});

test("keyframe edits clamp times, merge nearby keyframes, and keep the base keyframe selected", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t", 0)])]);
  const clip = () => timeline.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.equal(timeline.addClipKeyframe("c", { timeMs: 0, properties: { x: "10%" } }), null);
  assert.equal(timeline.selectedKeyframeId, BASE_KEYFRAME_ID);
  const first = timeline.addClipKeyframe("c", { timeMs: 500, properties: { x: "10%" } })!;
  assert.equal(first.interpolation, "linear");
  assert.equal(timeline.selectedKeyframeId, first.id);
  assert.equal(timeline.upsertClipKeyframeAtTime("c", 510, { y: "5%" })!.id, first.id);
  assert.deepEqual(clip().keyframes![0]!.properties, { x: "10%", y: "5%" });
  const second = timeline.upsertClipKeyframeAtTime("c", 800, { x: "20%" })!;
  assert.equal(clip().keyframes!.length, 2);
  timeline.updateClipKeyframe("c", first.id, { timeMs: 0 });
  assert.equal(clip().keyframes![0]!.timeMs, 1);
  timeline.removeClipKeyframe("c", second.id);
  assert.equal(clip().keyframes!.length, 1);
  assert.equal(timeline.selectedKeyframeId, BASE_KEYFRAME_ID);
});

test("preview overlay changes effective params until committed", () => {
  const { timeline } = setup();
  const audioClip: TimelineResourceClip = { ...textClip("ac", "au", 0), resourceId: "audio", params: { volume: 0, muted: false } };
  timeline.loadTimeline([track("au", [audioClip], { type: "audio" })]);
  const clip = timeline.tracks[0]!.clips[0]!;
  timeline.previewClipParams("ac", { volume: -6 });
  assert.equal(timeline.getEffectiveVolume(clip), -6);
  assert.equal(clip.params?.volume, 0);
  timeline.discardPreview();
  assert.equal(timeline.getEffectiveVolume(clip), 0);
  timeline.previewClipParams("ac", { volume: -6 });
  timeline.commitPreview();
  assert.equal(clip.params?.volume, -6);
  timeline.toggleClipMuted("ac");
  assert.equal(timeline.isClipMuted(clip), true);
  clip.disabled = true;
  clip.params = { volume: -6, muted: false };
  assert.equal(timeline.isClipMuted(clip), true);
});

test("splitClipLeft and splitClipRight keep the requested half selected", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("t", [textClip("l", "t", 0), textClip("r", "t", 2000)])]);
  const left = timeline.splitClipRight("l", 400)!;
  assert.deepEqual([left.id, left.duration], ["l", 400]);
  assert.equal(timeline.selectedClipId, "l");
  const right = timeline.splitClipLeft("r", 2400)!;
  assert.deepEqual([right.startTime, right.duration], [2400, 600]);
  assert.deepEqual(timeline.tracks[0]!.clips.map((clip) => clip.id), ["l", right.id]);
});

const basObject = (name: string, extra: Partial<BasImportObject> = {}): BasImportObject => ({
  name, resource: { type: "text", content: name }, durationMs: 1000, keyframes: [], ...extra
});

test("#203 BAS imports into an existing track keep the group and every child on their actual host", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("target")]);
  const result = timeline.importBasObjects([
    basObject("parent"),
    basObject("child", { resource: { type: "path", d: "M0 0 L5 5" }, parentName: "parent" })
  ], { trackId: "target" });
  const host = timeline.tracks[0]!;
  const imported = host.clips[0]!;
  assert.equal(imported.kind, "group");
  assert.equal(imported.trackId, host.id);
  assert.equal(result.trackId, host.id);
  for (const child of imported.tracks) assert.equal(child.clips[0]!.trackId, child.id);
});

test("importBasObjects groups multiple objects, links parents, and rolls back on failure", () => {
  const { timeline, danmu } = setup();
  timeline.loadTimeline([track("t")]);
  const result = timeline.importBasObjects([basObject("a"), basObject("b", { durationMs: 2000, parentName: "a" })], {
    createTrack: true,
    startTimeMs: 500
  });
  const imported = timeline.tracks[1]!.clips[0] as TimelineGroupClip;
  assert.equal(result.groupClipId, imported.id);
  assert.equal(imported.name, i18n.global.t("dialogs.basImport.groupName", { n: 1 }));
  assert.deepEqual([imported.startTime, imported.duration], [500, 2000]);
  const [a, b] = imported.tracks.map((item) => item.clips[0] as TimelineResourceClip);
  assert.equal(b!.parentClipId, a!.id);
  assert.equal(danmu.danmus.length, 3);

  const before = JSON.stringify(timeline.rootTracks);
  const button = basObject("btn", { resource: { type: "button", text: "x" } });
  assert.throws(() => timeline.importBasObjects([button, basObject("c", { parentName: "btn" })], { createTrack: true }));
  assert.equal(JSON.stringify(timeline.rootTracks), before);
  assert.equal(danmu.danmus.length, 3);

  const single = timeline.importBasObjects([basObject("solo")], { trackId: "t", startTimeMs: 250 });
  assert.equal(single.groupClipId, null);
  assert.deepEqual([timeline.tracks[0]!.type, timeline.tracks[0]!.clips[0]!.startTime], ["danmu", 250]);

  // Issue #67: 延时显隐偏移在单片段和分组导入时按起点叠加，回编译时间精确对齐。
  const delayedSingle = timeline.importBasObjects(
    [basObject("delayed_path", { resource: { type: "path", d: "M0 0 H10 V10 Z", viewBox: "0 0 10 10", opacity: 1 }, durationMs: 4000, startTimeOffsetMs: 2000 })],
    { createTrack: true, startTimeMs: 5000 }
  );
  const delayedClip = timeline.tracks.find((item) => item.id === delayedSingle.trackId)!.clips[0] as TimelineResourceClip;
  assert.deepEqual([delayedClip.startTime, delayedClip.duration], [7000, 4000]);
  const recompiledSingle = compileTimelineToBas(
    [timeline.tracks.find((item) => item.id === delayedSingle.trackId)!],
    danmu.danmus
  );
  assert.match(recompiledSingle, /duration = 11s/);
  assert.match(recompiledSingle, /set obj_[^\s]+ \{\} 7s\nthen set obj_[^\s]+ \{ alpha = 1 \} 0s/);

  const staggeredGroup = timeline.importBasObjects(
    [
      basObject("first", { durationMs: 2000 }),
      basObject("second", { durationMs: 3000, startTimeOffsetMs: 2000 })
    ],
    { createTrack: true, startTimeMs: 1000 }
  );
  const groupClip = timeline.tracks.find((item) => item.id === staggeredGroup.trackId)!.clips[0] as TimelineGroupClip;
  assert.deepEqual([groupClip.startTime, groupClip.duration], [1000, 5000]);
  const [groupFirst, groupSecond] = groupClip.tracks.map((item) => item.clips[0] as TimelineResourceClip);
  assert.deepEqual([groupFirst!.startTime, groupFirst!.duration], [0, 2000]);
  assert.deepEqual([groupSecond!.startTime, groupSecond!.duration], [2000, 3000]);
});

test("disposing timeline drag and playhead scopes cancels active drags without committing on mouseup", async () => {
  const { computed, effectScope, ref } = await import("vue");
  const { useTimelineInteractions } = await import("../src/composables/useTimelineInteractions");
  const { useTimelinePlayhead } = await import("../src/composables/useTimelinePlayhead");

  const listeners = new Map<string, Set<(event: any) => void>>();
  const stubWindow = {
    innerWidth: 1200,
    addEventListener(type: string, fn: (event: any) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: any) => void) {
      listeners.get(type)?.delete(fn);
    }
  };
  const stubDocument = {
    body: { style: { cursor: "" } },
    elementFromPoint: () => null,
    elementsFromPoint: () => []
  };
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  (globalThis as any).window = stubWindow;
  (globalThis as any).document = stubDocument;

  const dispatch = (type: string, event: Record<string, unknown> = {}) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };

  try {
    const { timeline, danmu, audio } = setup();
    const initialClip: TimelineResourceClip = {
      ...textClip("c1", "t", 0, { duration: 1000, labelColor: "orange" }),
      keyframes: [{ id: "kf1", timeMs: 200, interpolation: "linear", properties: { x: "10%" } }]
    };
    timeline.loadTimeline([track("t", [initialClip])]);

    const scope = effectScope();
    const api = scope.run(() => {
      const pixelsPerSecond = ref(100);
      const scrollLeft = ref(0);
      const editingGroupId = ref<string | null>(null);
      const timelineContentRef = ref<HTMLElement | null>({
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 300 })
      } as unknown as HTMLElement);

      const interactions = useTimelineInteractions({
        timelineStore: timeline,
        danmuStore: danmu,
        audioStore: audio,
        pixelsPerSecond,
        editingGroupId,
        getTrackType: (t) => t.type ?? null,
        getClipTimelineType: () => "danmu"
      });
      const playhead = useTimelinePlayhead({
        tracks: computed(() => timeline.tracks),
        duration: computed(() => timeline.duration),
        currentTime: computed(() => timeline.currentTime),
        pixelsPerSecond,
        scrollLeft,
        timelineContentRef,
        setCurrentTime: (ms) => timeline.setCurrentTime(ms),
        translate: (k) => k
      });
      return { interactions, playhead };
    })!;

    const clip = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
    const mouseEvent = (clientX: number) =>
      ({
        button: 0,
        clientX,
        clientY: 10,
        target: { dataset: {} },
        stopPropagation() {},
        preventDefault() {}
      }) as unknown as MouseEvent;

    // 启动片段拖拽、拉伸、关键帧拖拽与播放头拖拽
    api.interactions.startDragClip(mouseEvent(0), clip);
    dispatch("mousemove", { clientX: 50, clientY: 10, altKey: false });
    assert.equal(api.interactions.tempState.startTime, 500);

    api.interactions.startResizeClip(mouseEvent(0), clip, "right");
    dispatch("mousemove", { clientX: 80, clientY: 10 });

    api.interactions.startDragKeyframe(mouseEvent(0), clip, { id: "kf1", timeMs: 200, isBase: false });
    dispatch("mousemove", { clientX: 40, clientY: 10 });

    api.playhead.startDragPlayhead(mouseEvent(0));

    // 先卸载作用域，再触发 mouseup
    scope.stop();
    assert.equal(stubDocument.body.style.cursor, "");
    assert.equal(listeners.get("mousemove")?.size ?? 0, 0);
    assert.equal(listeners.get("mouseup")?.size ?? 0, 0);

    dispatch("mouseup", { clientX: 50, clientY: 10 });

    const afterClip = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
    assert.equal(afterClip.startTime, 0);
    assert.equal(afterClip.duration, 1000);
    assert.equal(afterClip.keyframes?.[0]?.timeMs, 200);
    const overview = collectMinimapOverviewItems(timeline.tracks, timeline.markers, timeline.workArea);
    assert.equal(overview.clips[0]!.labelColor, "orange");
    assert.equal(overview.clips[0]!.startMs, 0);
    assert.equal(overview.clips[0]!.durationMs, 1000);
  } finally {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
  }
});

test("frame timecode and stepFrameTimeMs round-trip across 30fps and 60fps without truncation drift", async () => {
  const { formatFrameTimecode, stepFrameTimeMs } = await import("../src/core/timeline");

  for (const fps of [24, 25, 30, 60]) {
    let timeMs = 0;
    for (let frame = 0; frame < fps * 2; frame += 1) {
      const sec = Math.floor(frame / fps);
      const rem = frame % fps;
      const expected = `00:${String(sec).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
      assert.equal(formatFrameTimecode(timeMs, fps), expected);
      timeMs = stepFrameTimeMs(timeMs, 1, fps, 10000);
    }
  }

  // 从两帧中间位置（112ms @ 30fps，位于第 3 帧 100ms 与第 4 帧 133.3ms 之间）步进先对齐紧邻帧边界
  assert.equal(stepFrameTimeMs(112, 1, 30, 5000), 133.3);
  assert.equal(stepFrameTimeMs(112, -1, 30, 5000), 100);
});

test("frame & millisecond ruler ticks, frame grid snapping, Shift bypass, and clip-end magnetic snapping", async () => {
  const {
    collectTimelineSnapCandidates,
    getRulerTicks,
    resolveTimelineSnap
  } = await import("../src/core/timeline");

  const frameTicks = getRulerTicks({
    startTimeMs: 0,
    endTimeMs: 1000,
    scale: 120, // 240px/s -> 1 frame @ 30fps = 8px >= 7px
    mode: "frames",
    fps: 30
  });
  const majorFrameLabels = frameTicks.filter((tick) => tick.kind === "major").map((tick) => tick.label);
  assert.deepEqual(majorFrameLabels, ["00:00:00", "00:01:00"]);
  assert.equal(frameTicks.some((tick) => tick.kind === "minor"), true);

  const msTicks = getRulerTicks({
    startTimeMs: 0,
    endTimeMs: 1000,
    scale: 100,
    mode: "milliseconds"
  });
  assert.deepEqual(
    msTicks.filter((tick) => tick.kind === "major").map((tick) => tick.label),
    ["00:00.000", "00:01.000"]
  );

  // 帧网格吸附 & Shift 临时旁路
  const frameSnap = resolveTimelineSnap(31, {
    pixelsPerSecond: 200,
    mode: "frames",
    fps: 30,
    snapEnabled: true
  });
  assert.deepEqual(frameSnap, { timeMs: 33.3, kind: "frame" });
  assert.deepEqual(
    resolveTimelineSnap(31, {
      pixelsPerSecond: 200,
      mode: "frames",
      fps: 30,
      snapEnabled: true,
      disableSnap: true
    }),
    { timeMs: 31, kind: null }
  );

  // 语义候选（标记点）优先于帧网格，且支持片段尾部吸附到标记点
  const candidates = collectTimelineSnapCandidates({
    tracks: [],
    markers: [{ id: "m1", timeMs: 1500 }]
  });
  const endSnapped = resolveTimelineSnap(985, {
    candidates,
    pixelsPerSecond: 200, // threshold 6px = 30ms; 985 + 500 = 1485 is 15ms from 1500
    mode: "frames",
    fps: 30,
    snapEnabled: true,
    clipDurationMs: 500
  });
  assert.deepEqual(endSnapped, { timeMs: 1000, kind: "marker" });
});

test("60fps consecutive single-frame keyframes, sub-frame splits, and timeline markers inside nested groups", async () => {
  const { compileTimelineToBas } = await import("../src/core/compiler");
  const { parseBas } = await import("./helpers/basParser");
  const { timeline, danmu } = setup();

  timeline.loadTimeline([track("t", [textClip("c", "t", 0, { duration: 1000 })])], { fps: 60 });
  assert.equal(timeline.fps, 60);

  // 60fps 下相邻三帧（16.7ms、33.3ms、50ms）各自独立保存，不会被合并容差吞掉
  timeline.stepFrames(1);
  assert.equal(timeline.currentTime, 16.7);
  const kf1 = timeline.upsertClipKeyframeAtTime("c", timeline.currentTime, { x: "10%" })!;
  timeline.stepFrames(1);
  assert.equal(timeline.currentTime, 33.3);
  const kf2 = timeline.upsertClipKeyframeAtTime("c", timeline.currentTime, { x: "20%" })!;
  timeline.stepFrames(1);
  assert.equal(timeline.currentTime, 50);
  const kf3 = timeline.upsertClipKeyframeAtTime("c", timeline.currentTime, { x: "30%" })!;
  assert.notEqual(kf1.id, kf2.id);
  assert.notEqual(kf2.id, kf3.id);

  // 编译为 BAS 并经真实 bas.js 解析器验证
  const compiled = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const parsed = parseBas(compiled);
  assert.equal(parsed.defs.length, 1);

  // 在 16.7ms 帧边界分割片段保留 0.1ms 精度
  const right = timeline.splitClip("c", 16.7)!;
  const left = timeline.tracks[0]!.clips[0]!;
  assert.deepEqual([left.duration, right.startTime, right.duration], [16.7, 16.7, 983.3]);

  // 根时间轴标记点在进入嵌套分组后自动映射为局部时间，并支持按局部游标增删与跳转
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("in", [textClip("ic", "in", 0)])])])]);
  timeline.addMarker(2250, "Marker 1");
  timeline.addMarker(2750, "Marker 2");
  timeline.enterGroup("g");
  assert.deepEqual(
    timeline.markers.map((marker) => marker.timeMs),
    [250, 750]
  );
  assert.equal(timeline.seekToAdjacentMarker(1), true);
  assert.equal(timeline.currentTime, 250);
  assert.equal(timeline.toggleMarkerAtCurrentTime().action, "removed");
  assert.deepEqual(
    timeline.rootMarkers.map((marker) => marker.timeMs),
    [2750]
  );

  // 回归校验（#73）：根时间轴含组前/组内/组后节拍时，进组仅映射组内拍点（不把负时间钳为 0），组内删改/重生成/清除节拍均保留组外标记
  timeline.leaveGroup();
  timeline.clearMarkers();
  timeline.loadTimeline([track("r", [group("g", "r", 2000, [track("in", [textClip("ic", "in", 0)])])])]);
  timeline.generateBeatMarkers({ bpm: 120, startOffsetMs: 250, endMs: 4250, subdivision: 1 });
  assert.deepEqual(
    timeline.rootMarkers.map((marker) => marker.timeMs),
    [250, 750, 1250, 1750, 2250, 2750, 3250, 3750, 4250]
  );
  timeline.setMinimapZoom(375);
  const roundTripped = roundTripTimeline(timeline, "proj_group_beats");
  timeline.loadTimeline(roundTripped.tracks, roundTripped.timeline);
  assert.equal(timeline.zoomScale, 50);
  timeline.enterGroup("g");
  const overview = collectMinimapOverviewItems(timeline.tracks, timeline.markers, timeline.workArea);
  assert.deepEqual(overview.markers, [{ timeMs: 250, beat: true }, { timeMs: 750, beat: true }]);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.timeMs),
    [250, 750]
  );
  // 删除组内第一个拍点（250ms -> 根 2250ms），绝不误删组外 250ms
  timeline.removeMarker(timeline.markers[0]!.id);
  assert.deepEqual(
    timeline.rootMarkers.map((marker) => marker.timeMs),
    [250, 750, 1250, 1750, 2750, 3250, 3750, 4250]
  );
  // 组内放置手动标记并重生成节拍：组外节拍与手动标记均保留
  timeline.addMarker(400, "inside-manual");
  timeline.generateBeatMarkers({ bpm: 240, startOffsetMs: 0, endMs: 1000, subdivision: 1 });
  assert.deepEqual(
    timeline.markers.map((marker) => marker.timeMs),
    [0, 250, 400, 500, 750, 1000]
  );
  assert.deepEqual(
    timeline.rootMarkers.map((marker) => marker.timeMs),
    [250, 750, 1250, 1750, 2000, 2250, 2400, 2500, 2750, 3000, 3250, 3750, 4250]
  );
  // 组内仅清除节拍：保留组内手动标记与全部组外节拍
  timeline.clearBeatMarkers();
  assert.deepEqual(
    timeline.markers.map((marker) => marker.timeMs),
    [400]
  );
  assert.deepEqual(
    timeline.rootMarkers.map((marker) => marker.timeMs),
    [250, 750, 1250, 1750, 2400, 3250, 3750, 4250]
  );
});

test("non-destructive trim preserves out-of-bounds keyframes, shifts left trims, compiles to BAS, and round-trips schema", async () => {
  const { compileTimelineToBas } = await import("../src/core/compiler");
  const { getEffectiveDanmuAtTime } = await import("../src/core/keyframes");
  const { normalizeProjectData, serializeProjectData, PROJECT_VERSION } = await import("../src/core/projectSchema");
  const { parseBas } = await import("./helpers/basParser");

  const { timeline, danmu } = setup();
  const baseText = danmu.danmus.find((item) => item.id === "text")!;
  const initialClip: TimelineResourceClip = {
    ...textClip("c", "t", 1000, { duration: 5000 }),
    overrides: { x: "0%" },
    keyframes: [
      { id: "kf_2s", timeMs: 2000, interpolation: "linear", properties: { x: "100%" } },
      { id: "kf_3s", timeMs: 3000, interpolation: "linear", properties: { y: "50%" } }
    ]
  };
  timeline.loadTimeline([track("t", [initialClip])]);
  const clip = () => timeline.tracks[0]!.clips[0] as TimelineResourceClip;

  // 1. 5s 缩到 1s：关键帧保留原位（不 clamp、不堆叠），1s 处保持原速走到 50%
  timeline.trimClip("c", 1000, 1000);
  assert.deepEqual(
    clip().keyframes!.map((kf) => kf.timeMs),
    [2000, 3000]
  );
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 2000).x, "50%");

  const shortBas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.match(shortBas, /x = 50%/);
  assert.equal(parseBas(shortBas).defs.length, 1);

  // 拉回 10s：原本在 2s 和 3s 的关键帧完好恢复，且不再堆叠
  timeline.trimClip("c", 1000, 10000);
  assert.deepEqual(
    clip().keyframes!.map((kf) => kf.timeMs),
    [2000, 3000]
  );
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 3000).x, "100%");
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 11000).x, "100%");

  // 2. 左边缘向内裁剪 +1s（start 1000 -> 2000, duration 10000 -> 9000）：
  //    baseKeyframeTimeMs 变为 -1000，关键帧平移为 1000 和 2000，绝对时间轴位置保持 3000 和 4000 不动
  timeline.trimClip("c", 2000, 9000);
  assert.equal(clip().baseKeyframeTimeMs, -1000);
  assert.deepEqual(
    clip().keyframes!.map((kf) => kf.timeMs),
    [1000, 2000]
  );
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 2000).x, "50%");
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 3000).x, "100%");

  const leftTrimmedBas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.match(leftTrimmedBas, /x = 50%/);
  assert.match(leftTrimmedBas, /x = 100%/);
  assert.equal(parseBas(leftTrimmedBas).defs.length, 1);

  // 持久化 schema 支持负关键帧时间与 baseKeyframeTimeMs 往返校验
  const project = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_trim",
    name: "TrimTest",
    createdAt: 1,
    updatedAt: 1,
    canvas: { width: 800, height: 450 },
    assets: [{ id: baseText.id, type: baseText.type, binId: null, danmu: baseText }],
    bins: [],
    danmus: [baseText],
    audioMeta: [],
    tracks: timeline.rootTracks,
    timeline: { duration: timeline.duration }
  });
  const restored = normalizeProjectData(project);
  const restoredClip = restored.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.equal(restoredClip.baseKeyframeTimeMs, -1000);
  assert.deepEqual(
    restoredClip.keyframes!.map((kf) => kf.timeMs),
    [1000, 2000]
  );

  // 3. 左边缘向外拉回原起点 1000，再继续向左扩展到 500：无损还原并正确产生 +500ms 前置保持段
  timeline.trimClip("c", 1000, 10000);
  assert.equal(clip().baseKeyframeTimeMs, undefined);
  assert.deepEqual(
    clip().keyframes!.map((kf) => kf.timeMs),
    [2000, 3000]
  );

  timeline.trimClip("c", 500, 10500);
  assert.equal(clip().baseKeyframeTimeMs, 500);
  assert.deepEqual(
    clip().keyframes!.map((kf) => kf.timeMs),
    [2500, 3500]
  );
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 750).x, "0%");
  assert.equal(getEffectiveDanmuAtTime(baseText, clip(), 2000).x, "50%");

  const leftExtendedBas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.equal(parseBas(leftExtendedBas).defs.length, 1);
  // 0.5s 延时进场 + 0.5s 保持基础帧，随后 2s 动画到 100%
  assert.match(leftExtendedBas, /then set obj_c \{\} 0\.5s/);
  assert.match(leftExtendedBas, /then set obj_c \{ x = 100% \} 2s/);

  // 在左扩展片段的前置保持段（绝对时间 700ms，即局部 200ms < baseKeyframeTimeMs 500ms）分割
  const rightHalf = timeline.splitClip("c", 700) as TimelineResourceClip;
  assert.equal(rightHalf.baseKeyframeTimeMs, 300);
  assert.deepEqual(
    rightHalf.keyframes!.map((kf) => kf.timeMs),
    [2300, 3300]
  );
});

test("renameTrack renames both regular tracks and sub-tracks and rejects empty names", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("main_track", [])]);
  const cam = timeline.addCameraClip({ trackId: "main_track", startTime: 0, duration: 1000 });
  assert.ok(cam);
  const subTrackId = timeline.tracks[0]!.subTracks![0]!.id;

  assert.equal(timeline.renameTrack("main_track", "  主弹幕轨道  "), true);
  assert.equal(timeline.tracks[0]!.name, "主弹幕轨道");

  assert.equal(timeline.renameTrack(subTrackId, "  特写机位  "), true);
  assert.equal(timeline.tracks[0]!.subTracks![0]!.name, "特写机位");

  assert.equal(timeline.renameTrack("main_track", "   "), false);
  assert.equal(timeline.tracks[0]!.name, "主弹幕轨道");

  assert.equal(timeline.renameTrack("missing_track", "新名称"), false);
});

test("parseTimelineJumpInput supports frame timecodes, frame numbers, compound durations, and clamps bounds", () => {
  assert.equal(parseTimelineJumpInput("00:02:15", { mode: "frames", fps: 30, durationMs: 120000 }), 2500);
  assert.equal(parseTimelineJumpInput("00:00:02:15", { mode: "frames", fps: 30, durationMs: 120000 }), 2500);
  assert.equal(parseTimelineJumpInput("f120", { mode: "frames", fps: 30, durationMs: 120000 }), 4000);
  assert.equal(parseTimelineJumpInput("120F", { mode: "frames", fps: 30, durationMs: 120000 }), 4000);
  assert.equal(parseTimelineJumpInput("f1", { mode: "frames", fps: 30, durationMs: 120000 }), 33.3);
  assert.equal(parseTimelineJumpInput("75", { mode: "frames", fps: 30, durationMs: 120000 }), 2500);
  assert.equal(parseTimelineJumpInput("0", { mode: "frames", fps: 30, durationMs: 120000 }), 0);
  assert.equal(parseTimelineJumpInput("1m30s", { mode: "frames", fps: 30, durationMs: 120000 }), 90000);
  assert.equal(parseTimelineJumpInput("45.5s", { mode: "frames", fps: 30, durationMs: 120000 }), 45500);
  assert.equal(parseTimelineJumpInput("45.5", { mode: "frames", fps: 30, durationMs: 120000 }), 45500);
  assert.equal(parseTimelineJumpInput("500ms", { mode: "frames", fps: 30, durationMs: 120000 }), 500);
  assert.equal(parseTimelineJumpInput("00:02.500", { mode: "frames", fps: 30, durationMs: 120000 }), 2500);
  assert.equal(parseTimelineJumpInput("99:99:00", { mode: "frames", fps: 30, durationMs: 120000 }), 120000);
  assert.equal(parseTimelineJumpInput("00:02:15", { mode: "frames", fps: 30, durationMs: 0 }), 0);

  // High FPS (3-digit frame field) and fractional FPS round-trip
  assert.equal(parseTimelineJumpInput("00:01:060", { mode: "frames", fps: 120, durationMs: 120000 }), 1500);
  const formatted2997 = formatFrameTimecode(5000, 29.97);
  const parsed2997 = parseTimelineJumpInput(formatted2997, { mode: "frames", fps: 29.97, durationMs: 120000 });
  assert.ok(parsed2997 !== null);
  assert.equal(formatFrameTimecode(parsed2997, 29.97), formatted2997);

  // Milliseconds mode
  assert.equal(parseTimelineJumpInput("00:00:02:15", { mode: "milliseconds", fps: 30, durationMs: 300000 }), 2500);
  assert.equal(parseTimelineJumpInput("00:02:15", { mode: "milliseconds", fps: 30, durationMs: 300000 }), 135000);
  assert.equal(parseTimelineJumpInput("00:02.500", { mode: "milliseconds", fps: 30, durationMs: 300000 }), 2500);
  assert.equal(parseTimelineJumpInput("5", { mode: "milliseconds", fps: 30, durationMs: 300000 }), 5000);
  assert.equal(parseTimelineJumpInput("f60", { mode: "milliseconds", fps: 30, durationMs: 300000 }), 2000);

  // Invalid inputs
  for (const invalid of ["", "   ", "abc", "-5", "-00:01:00", "1:2:3:4:5", "10s extra"]) {
    assert.equal(parseTimelineJumpInput(invalid, { mode: "frames", fps: 30, durationMs: 120000 }), null);
  }
});

test("timeline.jumpToTimecode seeks playhead and rejects invalid input without moving", () => {
  const { timeline } = setup();
  timeline.loadTimeline([track("t", [textClip("c", "t", 0, { duration: 100000 })])]);

  assert.equal(timeline.jumpToTimecode("00:02:15"), true);
  assert.equal(timeline.currentTime, 2500);

  assert.equal(timeline.jumpToTimecode("1m30s"), true);
  assert.equal(timeline.currentTime, 90000);

  assert.equal(timeline.jumpToTimecode("99:99:00"), true);
  assert.equal(timeline.currentTime, 100000);

  assert.equal(timeline.jumpToTimecode("not-a-timecode"), false);
  assert.equal(timeline.currentTime, 100000);

  timeline.setTimeDisplayMode("milliseconds");
  assert.equal(timeline.jumpToTimecode("00:05.250"), true);
  assert.equal(timeline.currentTime, 5250);
});

test("toggleTrackLock toggles regular and sub-track locks and enforces lock guards on sub-tracks, audio, and menus", () => {
  const { timeline, audio } = setup();
  audio.add({ id: "audio", type: "audio-file", name: "bgm.wav", url: "blob:bgm", file: new File(["a"], "bgm.wav"), duration: 5000 });
  timeline.loadTimeline([
    track("danmu_track", [textClip("c1", "danmu_track", 0)]),
    track("audio_track", [], { type: "audio" })
  ]);
  const audioClip = timeline.addClip(audio.audioResources[0]!, "audio_track", 0)!;
  const cam = timeline.addCameraClip({ trackId: "danmu_track", startTime: 0, duration: 2000 });
  assert.ok(cam);
  const subTrackId = timeline.tracks[0]!.subTracks![0]!.id;

  // Toggle main track lock via store and verify sub-track inherits lock
  timeline.toggleTrackLock("danmu_track");
  assert.equal(timeline.tracks[0]!.locked, true);
  assert.equal(timeline.tracks[0]!.subTracks![0]!.locked, false);
  assert.equal(timeline.isTrackLocked("danmu_track"), true);
  assert.equal(timeline.isTrackLocked(subTrackId), true);

  // Parent lock blocks camera sub-track mutations
  timeline.updateClip(cam.id, { startTime: 500 });
  assert.equal(cam.startTime, 0);
  timeline.trimClip(cam.id, 300, 1500);
  assert.deepEqual([cam.startTime, cam.duration], [0, 2000]);
  assert.equal(timeline.canSplitClip(cam.id, 1000), false);
  assert.equal(timeline.splitClip(cam.id, 1000), null);
  assert.equal(timeline.addCameraClip({ trackId: "danmu_track", startTime: 2500, duration: 1000 }), null);
  timeline.removeSubTrack(subTrackId);
  assert.equal(timeline.tracks[0]!.subTracks!.length, 1);

  // Context menu items reflect own lock state (sub-track stays unlocked even when parent is locked)
  const trackLockMenuItem = MENU_REGISTRY["track-header"]!.items.find((item) => item.id === "toggleLock")!;
  const subTrackLockMenuItem = MENU_REGISTRY["subtrack-header"]!.items.find((item) => item.id === "toggleLock")!;
  assert.ok(trackLockMenuItem);
  assert.ok(subTrackLockMenuItem);
  const resolveLabel = (item: typeof trackLockMenuItem, id: string) =>
    typeof item.labelKey === "function" ? item.labelKey({ id }) : item.labelKey;
  assert.equal(resolveLabel(trackLockMenuItem, "danmu_track"), "menus.trackUnlock");
  assert.equal(resolveLabel(subTrackLockMenuItem, subTrackId), "menus.trackLock");

  // Sub-track toggles independently via command
  GLOBAL_COMMANDS["track.toggleLock"]!({ id: subTrackId });
  assert.equal(timeline.tracks[0]!.subTracks![0]!.locked, true);
  assert.equal(resolveLabel(subTrackLockMenuItem, subTrackId), "menus.trackUnlock");

  // Unlock parent -> sub-track remains locked until explicitly unlocked
  timeline.toggleTrackLock("danmu_track");
  assert.equal(timeline.tracks[0]!.locked, false);
  assert.equal(timeline.isTrackLocked(subTrackId), true);
  timeline.toggleTrackLock(subTrackId);
  assert.equal(timeline.isTrackLocked(subTrackId), false);

  // Audio track lock blocks volume & mute mutations
  timeline.toggleTrackLock("audio_track");
  assert.equal(timeline.isTrackLocked("audio_track"), true);
  timeline.updateClipVolume(audioClip.id, -12);
  timeline.toggleClipMuted(audioClip.id);
  timeline.previewClipParams(audioClip.id, { volume: -6 });
  timeline.commitPreview();
  assert.equal(timeline.getEffectiveVolume(audioClip), 0);
  assert.equal(timeline.isClipMuted(audioClip), false);
});

test("moveTrack and moveTrackBy reorder current-scope tracks with subTracks intact and update menu boundary states", async () => {
  const { timeline } = setup();
  const inner = [
    track("g_t1", [textClip("gc1", "g_t1", 0)]),
    track("g_t2", [textClip("gc2", "g_t2", 200)])
  ];
  timeline.loadTimeline([
    track("t1", [textClip("c1", "t1", 0)]),
    track("t2", [group("g1", "t2", 100, inner)]),
    track("t3", [textClip("c3", "t3", 300)])
  ]);
  const cam = timeline.addCameraClip({ trackId: "t1", startTime: 0, duration: 1000 })!;
  assert.ok(cam);
  const subTrackId = timeline.tracks[0]!.subTracks![0]!.id;

  timeline.selectTrack("t1");
  timeline.toggleTrackChannel("t1", "position");
  timeline.setSelectedClips(["c1", "c3"], "c1");

  // Boundary checks
  assert.equal(timeline.canMoveTrack("t1", -1), false);
  assert.equal(timeline.canMoveTrack("t1", 1), true);
  assert.equal(timeline.canMoveTrack("t3", 1), false);
  assert.equal(timeline.canMoveTrack(subTrackId, 1), false);
  assert.equal(timeline.moveTrackBy(subTrackId, 1), false);
  assert.equal(timeline.moveTrack("t1", -1), false);
  assert.equal(timeline.moveTrack("t1", 99), false);

  // Move t1 down to index 2: subTrack follows parent, selection & expanded channels stay intact
  assert.equal(timeline.moveTrack("t1", 2), true);
  assert.deepEqual(
    timeline.tracks.map((item) => item.id),
    ["t2", "t3", "t1"]
  );
  assert.equal(timeline.tracks[2]!.subTracks![0]!.id, subTrackId);
  assert.equal(timeline.selectedTrackId, "t1");
  assert.deepEqual(timeline.getTrackExpandedChannels("t1"), ["position"]);
  assert.deepEqual(timeline.selectedClipIds, ["c1", "c3"]);

  // Context menu items & GLOBAL_COMMANDS
  const moveUpItem = MENU_REGISTRY["track-header"]!.items.find((item) => item.id === "moveUp")!;
  const moveDownItem = MENU_REGISTRY["track-header"]!.items.find((item) => item.id === "moveDown")!;
  assert.ok(moveUpItem && moveDownItem);
  const isDisabled = (item: typeof moveUpItem, id: string) =>
    typeof item.disabled === "function" ? item.disabled({ id }) : Boolean(item.disabled);
  assert.equal(isDisabled(moveUpItem, "t2"), true);
  assert.equal(isDisabled(moveDownItem, "t2"), false);
  assert.equal(isDisabled(moveUpItem, "t1"), false);
  assert.equal(isDisabled(moveDownItem, "t1"), true);

  GLOBAL_COMMANDS["track.moveUp"]!({ id: "t1" });
  assert.deepEqual(
    timeline.tracks.map((item) => item.id),
    ["t2", "t1", "t3"]
  );
  GLOBAL_COMMANDS["track.moveDown"]!({ id: "t2" });
  assert.deepEqual(
    timeline.tracks.map((item) => item.id),
    ["t1", "t2", "t3"]
  );

  // Group-scoped track reordering does not alter root track order
  timeline.enterGroup("g1");
  assert.deepEqual(timeline.activeGroupPath, ["g1"]);
  assert.deepEqual(
    timeline.tracks.map((item) => item.id),
    ["g_t1", "g_t2"]
  );
  assert.equal(timeline.moveTrackBy("g_t2", -1), true);
  assert.deepEqual(
    timeline.tracks.map((item) => item.id),
    ["g_t2", "g_t1"]
  );
  timeline.leaveGroup();
  assert.deepEqual(
    timeline.rootTracks.map((item) => item.id),
    ["t1", "t2", "t3"]
  );
});

test("toggleTrackSolo enforces single/multi-solo audibility, restores muted state, and round-trips schema v7", async () => {
  const { isAudioTrackAudible, hasSoloAudioTrack } = await import("../src/core/timelineTracks");
  const { normalizeProjectData, serializeProjectData, PROJECT_VERSION } = await import("../src/core/projectSchema");
  const { timeline, audio, danmu } = setup();
  const baseText = danmu.danmus.find((item) => item.id === "text")!;
  audio.add({ id: "a1_res", type: "audio-file", name: "bgm.wav", url: "blob:a1", file: new File(["a"], "bgm.wav"), duration: 3000 });
  audio.add({ id: "a2_res", type: "audio-file", name: "vocal.wav", url: "blob:a2", file: new File(["b"], "vocal.wav"), duration: 3000 });
  audio.add({ id: "a3_res", type: "audio-file", name: "sfx.wav", url: "blob:a3", file: new File(["c"], "sfx.wav"), duration: 3000 });

  timeline.loadTimeline([
    track("danmu_t", [textClip("c1", "danmu_t", 0)]),
    track("audio_1", [], { type: "audio" }),
    track("audio_2", [], { type: "audio" }),
    track("audio_3", [], { type: "audio", muted: true })
  ]);
  const ac1 = timeline.addClip(audio.audioResources[0]!, "audio_1", 0)!;
  timeline.addClip(audio.audioResources[1]!, "audio_2", 0);
  timeline.addClip(audio.audioResources[2]!, "audio_3", 0);

  // Danmu track uses visual solo independently from audio solo
  timeline.toggleTrackSolo("danmu_t");
  assert.equal(timeline.tracks[0]!.solo, true);
  const soloItem = MENU_REGISTRY["track-header"]!.items.find((item) => item.id === "toggleSolo")!;
  assert.ok(soloItem);
  const isHidden = (id: string) => (typeof soloItem.hidden === "function" ? soloItem.hidden({ id }) : Boolean(soloItem.hidden));
  assert.equal(isHidden("danmu_t"), false);
  assert.equal(isHidden("audio_1"), false);
  timeline.toggleTrackSolo("danmu_t");

  // Default: no solo active -> audio_1 & audio_2 audible, audio_3 muted
  assert.equal(hasSoloAudioTrack(timeline.tracks), false);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[1]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[2]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[3]!), false);

  // Solo audio_2 via GLOBAL_COMMANDS: only audio_2 audible
  GLOBAL_COMMANDS["track.toggleSolo"]!({ id: "audio_2" });
  assert.equal(hasSoloAudioTrack(timeline.tracks), true);
  assert.equal(timeline.tracks[2]!.solo, true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[1]!), false);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[2]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[3]!), false);

  // Multi-solo: solo muted audio_3 -> still silenced by its own muted=true, while audio_2 stays audible
  timeline.toggleTrackSolo("audio_3");
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[3]!), false);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[2]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[1]!), false);

  // Unmute audio_3 while both audio_2 and audio_3 are soloed -> both audible, audio_1 silenced
  timeline.toggleTrackMute("audio_3");
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[3]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[2]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[1]!), false);

  // Removing soloed clips / un-soloing restores audio_1 audibility and clears solo when track becomes empty
  timeline.toggleTrackSolo("audio_1");
  timeline.removeClip(ac1.id);
  assert.equal(timeline.tracks[1]!.type, undefined);
  assert.equal(timeline.tracks[1]!.solo, undefined);

  // Un-solo remaining tracks -> audio_3 returns to unmuted audible, audio_1 stays unmuted
  timeline.toggleTrackSolo("audio_2");
  timeline.toggleTrackSolo("audio_3");
  assert.equal(hasSoloAudioTrack(timeline.tracks), false);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[2]!), true);
  assert.equal(isAudioTrackAudible(timeline.tracks, timeline.tracks[3]!), true);

  // Schema v7 compatibility: round-trip solo: true, accept legacy v7 without solo, reject solo on sub-tracks
  timeline.toggleTrackSolo("audio_2");
  const serialized = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_solo",
    name: "SoloTest",
    createdAt: 1,
    updatedAt: 1,
    canvas: { width: 800, height: 450 },
    assets: [
      { id: baseText.id, type: baseText.type, binId: null, danmu: baseText },
      { id: "a2_res", type: "audio-file", binId: null, audio: { id: "a2_res", name: "vocal.wav", duration: 3000 } },
      { id: "a3_res", type: "audio-file", binId: null, audio: { id: "a3_res", name: "sfx.wav", duration: 3000 } }
    ],
    bins: [],
    danmus: [baseText],
    audioMeta: [],
    tracks: timeline.rootTracks,
    timeline: { duration: timeline.duration }
  });
  const reloaded = normalizeProjectData(serialized);
  assert.equal(reloaded.tracks.find((item) => item.id === "audio_2")?.solo, true);

  assert.throws(() =>
    normalizeProjectData({
      ...serialized,
      tracks: [
        {
          id: "bad_parent",
          name: "bad",
          type: "danmu",
          visible: true,
          muted: false,
          locked: false,
          clips: [],
          subTracks: [
            {
              id: "bad_sub",
              kind: "camera",
              name: "cam",
              visible: true,
              locked: false,
              solo: true,
              clips: []
            }
          ]
        }
      ]
    })
  );
});

test("Issue #102: alignCanvasSelection forwards align target defaulting to selection", () => {
  const { timeline } = setup();
  const calls: Array<{ action: string; target?: string }> = [];
  timeline.registerCanvasAlignHandler((action, target) => {
    calls.push({ action, target });
    return true;
  });
  assert.equal(timeline.alignCanvasSelection("align-left"), true);
  assert.equal(timeline.alignCanvasSelection("align-center-x", "canvas"), true);
  assert.deepEqual(calls, [
    { action: "align-left", target: "selection" },
    { action: "align-center-x", target: "canvas" }
  ]);
  timeline.registerCanvasAlignHandler(null);
  assert.equal(timeline.alignCanvasSelection("align-left", "canvas"), false);
});
