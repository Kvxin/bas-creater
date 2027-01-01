import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, h, nextTick, ref } from "vue";
import { useProjectAutoSave } from "../src/composables/useProjectAutoSave";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { summarizeProjectHistoryChange, type ProjectHistoryData } from "../src/core/projectHistory";
import { i18n } from "../src/i18n";
import { useAppDialogStore } from "../src/stores/appDialog";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useTimelineStore } from "../src/stores/timeline";
import type { AudioResource } from "../src/types/resource";
import type { ProjectAsset } from "../src/types/storage";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const lane = (id: string): TimelineTrack => ({ id, name: id, visible: true, locked: false, clips: [] });
const clip: TimelineResourceClip = {
  id: "clip", kind: "resource", trackId: "one", resourceId: "path", startTime: 100, duration: 900
};
const base: ProjectHistoryData = {
  canvas: { width: 800, height: 450 }, fps: 30, markers: [], bins: [], loadedAudioIds: [],
  assets: [{ id: "path", type: "path", binId: null, danmu: { type: "path", id: "path", d: "M0 0L1 1" } }],
  tracks: [{ ...lane("one"), clips: [clip] }, lane("two")]
};

test("summary classifies canvas, fps, marker identity and counts, tracks, bins, assets and fallback", () => {
  const changed = (patch: Partial<ProjectHistoryData>) => summarizeProjectHistoryChange(base, { ...base, ...patch });
  assert.deepEqual(changed({ canvas: { width: 1000, height: 500 }, fps: 48 }), {
    code: "canvasResized", params: { width: 1000, height: 500 }
  });
  assert.deepEqual(changed({ fps: 60 }), { code: "fpsChanged", params: { fps: 60 } });
  const markers = [{ id: "a", timeMs: 100 }, { id: "b", timeMs: 200 }];
  const marked = { ...base, markers };
  assert.deepEqual(changed({ markers }), { code: "markersAdded", params: { count: 2 } });
  assert.deepEqual(summarizeProjectHistoryChange(marked, base), { code: "markersRemoved", params: { count: 2 } });
  assert.deepEqual(summarizeProjectHistoryChange(marked, { ...base, markers: [markers[1]!, { id: "a", timeMs: 300 }] }),
    { code: "markersUpdated", params: { count: 1 } });
  assert.equal(changed({ tracks: [...base.tracks, lane("three")] }).code, "trackAdded");
  assert.equal(changed({ tracks: base.tracks.slice(0, 1) }).code, "trackRemoved");
  assert.equal(changed({ tracks: [...base.tracks].reverse() }).code, "trackReordered");
  for (const patch of [{ locked: true }, { visible: false }, { muted: true }, { solo: true }, { name: "new" }]) {
    assert.equal(changed({ tracks: [base.tracks[0]!, { ...lane("two"), ...patch }] }).code, "trackUpdated");
  }
  assert.equal(changed({ bins: [{ id: "bin", name: "bin", parentId: null }] }).code, "binsChanged");
  assert.equal(changed({ assets: [] }).code, "assetsChanged");
  const asset = structuredClone(base.assets[0]!);
  assert.ok(asset.type === "path" && asset.danmu.type === "path");
  asset.danmu.d = "M0 0L4 4";
  assert.equal(changed({ assets: [asset] }).code, "assetUpdated");
  assert.equal(changed({ loadedAudioIds: ["sound"] }).code, "projectEdited");
});

test("summary follows stable clip ids through nested groups, track moves, trims, effects and camera subtracks", () => {
  const withClip = (patch: Partial<TimelineResourceClip>) => ({
    ...base, tracks: [{ ...lane("one"), clips: [{ ...clip, ...patch }] }, lane("two")]
  });
  const grouped = (tracks: TimelineTrack[]): ProjectHistoryData => ({
    ...base, tracks: [{ ...lane("shell"), clips: [
      { kind: "group", id: "group", trackId: "shell", startTime: 0, duration: 1000, tracks }
    ] }]
  });
  const nested = grouped(base.tracks);
  assert.equal(summarizeProjectHistoryChange(base, nested).code, "groupChanged");
  assert.equal(summarizeProjectHistoryChange(nested, base).code, "groupChanged");
  const empty = grouped([lane("one"), lane("two")]);
  assert.equal(summarizeProjectHistoryChange(empty, nested).code, "clipsAdded");
  assert.equal(summarizeProjectHistoryChange(nested, empty).code, "clipsRemoved");
  const moved = grouped([lane("one"), { ...lane("two"), clips: [{ ...clip, trackId: "two" }] }]);
  assert.equal(summarizeProjectHistoryChange(nested, moved).code, "clipsMoved");
  const delta = (patch: Partial<TimelineResourceClip>) => summarizeProjectHistoryChange(nested, grouped(withClip(patch).tracks));
  assert.equal(delta({ startTime: 200 }).code, "clipsMoved");
  assert.equal(delta({ startTime: 200, duration: 800, sourceInMs: 100 }).code, "clipsTrimmed");
  assert.equal(delta({ overrides: { d: "M0 0L2 2" } }).code, "clipPropertiesUpdated");
  assert.equal(delta({ params: { muted: true } }).code, "clipPropertiesUpdated");
  assert.deepEqual(delta({ keyframes: [{ id: "p", timeMs: 500, properties: { x: "50%" } }] }),
    { code: "keyframesUpdated", params: { kind: "danmu" } });
  const effect = (value: number) => withClip({ effects: [{ id: "fx", pluginId: "core.fade-in", pluginVersion: "1",
    apiVersion: 1, range: [0, 1], span: [0, 500], params: { value }, patch: {} }] });
  for (const [a, b] of [[base, effect(1)], [effect(1), base], [effect(1), effect(2)]] as const) {
    assert.equal(summarizeProjectHistoryChange(a, b).code, "effectsUpdated");
  }
  const camera = (fov: number) => grouped([{ ...lane("one"), subTracks: [{
    id: "cam", name: "cam", visible: true, locked: false, kind: "camera", clips: [{
      id: "c", kind: "camera", trackId: "cam", startTime: 0, duration: 900, camera: {},
      keyframes: [{ id: "k", timeMs: 400, properties: { fov } }]
    }]
  }] }]);
  assert.deepEqual(summarizeProjectHistoryChange(camera(50), camera(60)),
    { code: "keyframesUpdated", params: { kind: "camera" } });
});

function mount<T>(ctx: TestContext, setup: () => T) {
  const events = new EventTarget();
  const original = new Map(["window", "document", "HTMLElement"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, { window: events, document: new EventTarget(), HTMLElement: class {} });
  const noop = () => {};
  const renderer = createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp: noop, insert: noop, remove: noop, createElement: () => ({}), createText: () => ({}),
    createComment: () => ({}), setText: noop, setElementText: noop, parentNode: () => null, nextSibling: () => null
  });
  let result!: T;
  const app = renderer.createApp({
    setup() {
      result = setup();
      return () => h("root");
    }
  });
  const pinia = createPinia();
  setActivePinia(pinia);
  app.use(pinia).use(i18n);
  let mounted = false;
  const unmount = () => {
    if (mounted) app.unmount();
    mounted = false;
  };
  ctx.after(() => {
    unmount();
    useAudioStore(pinia).clear();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  app.mount({});
  mounted = true;
  return { result, events, unmount, timeline: useTimelineStore(), assets: useAssetsStore(), audio: useAudioStore() };
}

test("history is local to auto-save, jumps both ways and only forks on a document change", async ctx => {
  const { result, timeline, assets, events } = mount(ctx, () => useProjectAutoSave("history"));
  const { history } = result;
  result.isHydrating.value = false;
  assert.ok(history, "the editor needs a history controller from auto-save");
  const check = (index: number, total: number) => {
    assert.deepEqual([history.currentIndex.value, history.undoCount.value, history.redoCount.value], [index, index, total - index]);
    assert.deepEqual([history.canUndo.value, history.canRedo.value], [index > 0, index < total]);
    const rows = history.entries.value;
    assert.equal(rows.length, total + 1);
    assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
    rows.forEach((row, i) => {
      assert.ok(Number.isFinite(row.timestamp) && row.timestamp > 0);
      assert.deepEqual([row.index, row.isCurrent, row.isFuture], [i, i === index, i > index]);
      assert.ok(!("before" in row || "after" in row));
    });
  };
  check(0, 0);
  const original = { ...timeline.projectCanvas };
  events.dispatchEvent(new Event("pointerdown"));
  timeline.setProjectCanvas(1000, 500);
  await nextTick();
  timeline.setProjectCanvas(1200, 600);
  await nextTick();
  check(0, 0);
  events.dispatchEvent(new Event("pointerup"));
  await nextTick();
  assets.createBin("first");
  await nextTick();
  timeline.rootMarkers = [{ id: "m", timeMs: 500 }];
  // The pending edit must be committed before computing the undo target.
  assert.equal(await history.undo(), true);
  check(2, 3);
  assert.equal(timeline.rootMarkers.length, 0);
  assert.equal(await history.redo(), true);
  assert.equal(timeline.rootMarkers.length, 1);
  const ids = history.entries.value.map(row => row.id);
  assert.deepEqual(history.entries.value.map(row => row.summary.code), ["initial", "canvasResized", "binsChanged", "markersAdded"]);
  assert.equal(await history.jumpTo(0), true);
  check(0, 3);
  assert.deepEqual(timeline.projectCanvas, original);
  assert.equal(assets.bins.length, 0);
  for (const index of [0, -1, 0.5, 4, NaN]) assert.equal(await history.jumpTo(index), false);
  assert.equal(await history.jumpTo(3), true);
  check(3, 3);
  assert.equal(assets.bins[0]?.name, "first");
  assert.equal(timeline.rootMarkers[0]?.timeMs, 500);
  assert.equal(await history.jumpTo(1), true);
  timeline.selectTrack(timeline.rootTracks[0]!.id);
  timeline.setCurrentTime(200);
  await nextTick();
  check(1, 3);
  assert.deepEqual(history.entries.value.map(row => row.id), ids);
  timeline.setFps(48);
  await nextTick();
  check(2, 2);
  assert.notEqual(history.entries.value[2]?.id, ids[2]);
  assert.equal(await history.redo(), false);
  assert.equal(result.isDirty.value, true);
  assert.ok(!("history" in result.getProjectSnapshot()));
  result.isHydrating.value = true;
  assert.equal(history.entries.value.length, 0);
  assert.equal(await history.undo(), false);
  timeline.setProjectCanvas(900, 700);
  result.isHydrating.value = false;
  check(0, 0);
  assert.notEqual(history.entries.value[0]?.id, ids[0]);
  timeline.setProjectCanvas(800, 450);
  assert.equal(await history.jumpTo(0), true);
  assert.deepEqual(timeline.projectCanvas, { width: 900, height: 700 });
});

test("moving focus from an editor input into command search ends the text edit before a command runs", async ctx => {
  const { result: history, timeline, events } = mount(ctx, () => useProjectHistory(ref(false), "palette"));
  Object.assign(events, { matches: () => true });
  events.dispatchEvent(new Event("focusin"));
  timeline.setProjectCanvas(1200, 600);
  await nextTick();
  assert.equal(history.undoCount.value, 0);
  events.dispatchEvent(new Event("focusout"));
  events.dispatchEvent(new Event("focusin"));
  await nextTick();
  timeline.rootMarkers = [{ id: "m", timeMs: 100 }];
  events.dispatchEvent(new Event("focusout"));
  await nextTick();
  assert.deepEqual(history.entries.value.map(row => row.summary.code), ["initial", "canvasResized", "markersAdded"]);
  assert.equal(await history.undo(), true);
  assert.deepEqual(timeline.projectCanvas, { width: 1200, height: 600 });
  assert.equal(timeline.rootMarkers.length, 0);
});

test("window-dispatched shortcuts respect focused dialog controls and consumed keyboard events", async ctx => {
  const { result: history, timeline, events } = mount(ctx, () => useProjectHistory(ref(false), "dialog"));
  timeline.setProjectCanvas(1200, 600);
  await nextTick();
  const undo = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "z", ctrlKey: true });
  Object.assign(document, { activeElement: { closest: (selector: string) => selector.includes("[role='dialog']") } });
  events.dispatchEvent(undo());
  assert.equal(history.undoCount.value, 1);
  Object.assign(document, { activeElement: null });
  const consumed = undo();
  consumed.preventDefault();
  events.dispatchEvent(consumed);
  assert.equal(history.undoCount.value, 1);
  events.dispatchEvent(undo());
  assert.equal(history.undoCount.value, 0);
});

test("the oldest reachable state follows the 100 action and 10 MiB limits", async ctx => {
  const { result: history, timeline } = mount(ctx, () => useProjectHistory(ref(false), "limits"));
  for (let i = 1; i <= 102; i++) {
    timeline.setProjectCanvas(1000 + i, 500);
    await nextTick();
  }
  assert.ok(history, "retained history must be inspectable");
  assert.equal(history.entries.value.length, 101);
  assert.equal(history.currentIndex.value, 100);
  assert.equal(history.entries.value[0]?.summary.code, "earliest");
  assert.equal(await history.jumpTo(0), true);
  assert.equal(timeline.projectCanvas.width, 1002);
  assert.equal(await history.jumpTo(100), true);
  const track = timeline.rootTracks[0]!;
  track.name = "x".repeat(1_900_000);
  await nextTick();
  timeline.setProjectCanvas(1500, 500);
  await nextTick();
  assert.equal(history.undoCount.value, 1);
  assert.equal(await history.jumpTo(0), true);
  assert.equal(timeline.projectCanvas.width, 1102);
  assert.equal(history.redoCount.value, 1);
  timeline.rootTracks[0]!.name = "x".repeat(4_000_000);
  await nextTick();
  assert.equal(history.entries.value.length, 1);
  assert.equal(history.currentIndex.value, 0);
  assert.equal(await history.undo(), false);
});

type AudioAsset = Extract<ProjectAsset, { type: "audio-file" }>;
const audioAsset: AudioAsset = {
  id: "a", type: "audio-file", binId: null, location: { kind: "project", path: "a.audio" },
  audio: { id: "a", name: "a.wav", size: 3, type: "audio/wav", relativePath: "a.audio" }
};
const resource = (contents = "abc", type = "audio/wav"): AudioResource => {
  const file = new File([contents], "a.wav", { type });
  return { id: "a", name: file.name, type: "audio-file", file, url: URL.createObjectURL(file), relativePath: "a.audio" };
};

test("unreadable outgoing audio cancels keyboard undo and opens the application alert", async ctx => {
  const { events, assets, audio, result: history } = mount(ctx, () => useProjectHistory(ref(false), "missing"));
  let nativeAlerts = 0;
  Object.assign(events, { alert: () => nativeAlerts++ });
  events.dispatchEvent(new Event("pointerdown"));
  assets.upsertAsset(audioAsset);
  audio.add(resource());
  const loaded = audio.audioResources[0];
  events.dispatchEvent(new Event("pointerup"));
  await nextTick();
  events.dispatchEvent(Object.assign(new Event("keydown"), { ctrlKey: true, key: "z" }));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(nativeAlerts, 0, "audio errors must not use native alerts");
  const dialog = useAppDialogStore();
  assert.equal(dialog.current?.kind, "alert");
  assert.match(dialog.current!.message, /a\.wav/);
  dialog.settle(true);
  assert.equal(history.currentIndex.value, 1);
  assert.equal(audio.audioResources[0], loaded);
  assert.equal(assets.assets.length, 1);
});

test("a jump probes only outgoing and final audio once, rejects reentry, and rolls back invalid files", async ctx => {
  const reads: string[] = [];
  let read = () => resource();
  const { result: history, audio, assets, timeline } = mount(ctx, () =>
    useProjectHistory(ref(false), "audio", async (_, asset) => {
      reads.push(`${asset.location?.kind}:${asset.id}`);
      return read();
    }));
  const outgoing = resource();
  outgoing.sourcePath = "D:/a.wav";
  delete outgoing.relativePath;
  assets.upsertAsset({ ...audioAsset, location: { kind: "external", path: outgoing.sourcePath },
    audio: { ...audioAsset.audio, relativePath: undefined, sourcePath: outgoing.sourcePath } });
  audio.add(outgoing);
  await nextTick();
  timeline.setFps(48);
  await nextTick();
  timeline.setProjectCanvas(1200, 900);
  await nextTick();
  const undo = history.jumpTo(0);
  assert.equal(history.isRestoring.value, true);
  assert.equal(history.canUndo.value, false);
  assert.equal(await history.undo(), false);
  assert.equal(await undo, true);
  assert.equal(history.isRestoring.value, false);
  assert.deepEqual(reads, ["external:a"]);
  assert.equal(audio.audioResources.length, 0);
  const dialog = useAppDialogStore();
  for (const bad of [resource("x"), resource("abc", "audio/ogg")]) {
    read = () => bad;
    assert.equal(await history.jumpTo(3), false);
    assert.equal(history.currentIndex.value, 0);
    assert.equal(history.redoCount.value, 3);
    assert.equal(audio.audioResources.length, 0);
    assert.equal(assets.assets.length, 0);
    assert.notEqual(timeline.projectCanvas.width, 1200);
    assert.equal(dialog.current?.kind, "alert");
    dialog.settle(true);
    await assert.rejects(fetch(bad.url));
  }
  read = () => ({ ...resource(), sourcePath: "D:/a.wav", relativePath: undefined });
  reads.length = 0;
  assert.equal(await history.jumpTo(3), true);
  assert.deepEqual(reads, ["external:a"]);
  assert.equal(timeline.projectCanvas.width, 1200);
  assert.equal(audio.audioResources.length, 1);
  assert.equal(await history.jumpTo(1), true);
  assert.equal(reads.length, 1);
});

test("edits, rehydration and disposal supersede pending audio restores and release provisional URLs", async ctx => {
  const hydrating = ref(false);
  let resolve!: (value: AudioResource) => void;
  const { result: history, assets, audio, timeline, unmount } = mount(ctx, () =>
    useProjectHistory(hydrating, "stale", () => new Promise(done => { resolve = done; })));
  for (const cancel of [() => timeline.setFps(48), () => { hydrating.value = true; }, unmount]) {
    hydrating.value = false;
    assets.upsertAsset(audioAsset);
    audio.add(resource());
    await nextTick();
    const index = history.currentIndex.value;
    audio.remove("a");
    assets.removeAsset("a");
    await nextTick();
    const pending = history.jumpTo(index);
    cancel();
    const provisional = resource();
    resolve(provisional);
    assert.equal(await pending, false);
    await assert.rejects(fetch(provisional.url));
    assert.equal(audio.audioResources.length, 0);
    assert.equal(assets.assets.length, 0);
    assert.equal(useAppDialogStore().current, null);
    assert.equal(history.isRestoring.value, false);
  }
});

test("a work-area-only ripple forks history and supersedes an in-flight audio redo", async ctx => {
  const hydrating = ref(true);
  let resolve!: (value: AudioResource) => void;
  const { result: history, assets, audio, timeline } = mount(ctx, () =>
    useProjectHistory(hydrating, "ripple", () => new Promise(done => { resolve = done; })));
  assets.upsertAsset(base.assets[0]!);
  timeline.loadTimeline([{ ...lane("one"), type: "danmu", clips: [{ ...clip, startTime: 0, duration: 5000 }] }]);
  hydrating.value = false;
  assets.upsertAsset(audioAsset);
  audio.add(resource());
  await nextTick();
  timeline.setFps(48);
  await nextTick();
  const rewind = history.jumpTo(0);
  resolve(resource());
  assert.ok(await rewind);
  assert.equal(history.redoCount.value, 2);

  timeline.setCurrentTime(1000);
  timeline.setWorkArea(null, 2000);
  const tracks = timeline.rootTracks;
  const pending = history.jumpTo(2);
  assert.ok(history.isRestoring.value);
  assert.ok(timeline.insertBlankTimeAtPlayhead(500, { mode: "keep" }).applied);
  assert.equal(timeline.rootTracks, tracks);
  assert.equal(timeline.workAreaOutMs, 2500);
  const provisional = resource();
  resolve(provisional);
  assert.equal(await pending, false);
  await assert.rejects(fetch(provisional.url));
  assert.equal(audio.audioResources.length, 0);
  assert.equal(history.currentIndex.value, 1);
  assert.equal(history.redoCount.value, 0);
  assert.equal(await history.redo(), false);
  assert.ok(await history.undo());
  assert.equal(timeline.workAreaOutMs, 2000);
  assert.equal(history.currentIndex.value, 0);
  assert.equal(history.redoCount.value, 1);
  assert.ok(await history.redo());
  assert.equal(timeline.workAreaOutMs, 2500);
  assert.equal(audio.audioResources.length, 0);
});

test("the same audio path cannot silently substitute a file with a different size", async ctx => {
  const { result: history, audio, assets } = mount(ctx, () => useProjectHistory(ref(false), "relinked"));
  assets.upsertAsset(audioAsset);
  audio.add(resource());
  await nextTick();
  audio.remove("a");
  audio.add(resource("replacement"));
  assets.upsertAsset({ ...audioAsset, audio: { ...audioAsset.audio, size: 11 } });
  await nextTick();
  const replacement = audio.getById("a");
  assert.equal(await history.undo(), false);
  assert.equal(history.currentIndex.value, 2);
  assert.equal(audio.getById("a"), replacement);
  assert.equal(useAppDialogStore().current?.kind, "alert");
  useAppDialogStore().settle(true);
});

test("auto-save enrichment of legacy audio metadata after a jump preserves all future steps", async ctx => {
  const { result, audio, assets, timeline } = mount(ctx, () => useProjectAutoSave("legacy"));
  assets.upsertAsset({ ...audioAsset, audio: { id: "a", name: "a.wav", relativePath: "a.audio" } });
  audio.add(resource());
  await nextTick();
  result.isHydrating.value = false;
  timeline.setFps(48);
  await nextTick();
  timeline.setProjectCanvas(1200, 500);
  await nextTick();
  assert.equal(await result.history.jumpTo(0), true);
  await nextTick();
  assert.equal(result.history.redoCount.value, 2);
  assert.equal(await result.history.jumpTo(2), true);
  assert.equal(timeline.projectCanvas.width, 1200);
});

test("an offline audio reference without a location does not turn a jump into a new edit", async ctx => {
  const { result, assets, timeline, audio } = mount(ctx, () => useProjectAutoSave("offline"));
  assets.upsertAsset({ ...audioAsset, location: undefined });
  await nextTick();
  result.isHydrating.value = false;
  timeline.setFps(48);
  await nextTick();
  assert.equal(await result.history.jumpTo(0), true);
  await nextTick();
  assert.equal(result.history.redoCount.value, 1);
  assert.equal(audio.audioResources.length, 0);
  assert.equal(result.importedAudioMeta.value[0]?.relativePath, "a.audio");
  assert.equal(await result.history.redo(), true);
  assert.equal(timeline.fps, 48);
});
