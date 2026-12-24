import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, ref } from "vue";
import type { PathDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { basNameForClip, compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { splitClipAnimation } from "../src/core/splitClip";
import {
  insertSvgPathNodeAtSegment,
  removeSvgPathNode,
  toggleSvgPathClosed,
  toggleSvgPathSegmentCurve,
  updateSvgPathPoint
} from "../src/core/svgPath";
import { createTimelineId } from "../src/core/timelineGroups";
import { cloneClip } from "../src/core/timelineTracks";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const resource: TextDanmu = { id: "asset", type: "text", content: "shared", x: 0 };
const clip = (id: string, overrides: Partial<TextDanmu> = {}): TimelineResourceClip => ({
  id, kind: "resource", resourceId: "asset", trackId: "track", startTime: 0, duration: 1000, overrides
});
const track = (clips: TimelineResourceClip[]): TimelineTrack => ({
  id: "track", name: "track", type: "danmu", clips, visible: true, locked: false
});

test("BAS names preserve readable clip IDs without collisions for escaped IDs", () => {
  assert.equal(basNameForClip("clip_972utgp"), "obj_clip_972utgp");
  const ids = ["a-b", "a_b", "encoded_61_2d_62", "", "empty", "文字", "😀"];
  const names = ids.map(basNameForClip);
  assert.equal(new Set(names).size, ids.length);
  for (const name of names) assert.match(name, /^[A-Za-z_][A-Za-z0-9_]*$/);
});

test("shared asset instances keep independent base properties and export distinct names", () => {
  const first = clip("a-b", { content: "first", x: 10 });
  const second = clip("a_b", { content: "second", x: 20 });
  assert.equal(getEffectiveDanmuAtTime(resource, first, 0).x, 10);
  assert.equal(getEffectiveDanmuAtTime(resource, second, 0).x, 20);
  assert.equal(resource.x, 0);
  const code = compileTimelineToBas([track([first, second])], [resource]);
  assert.notEqual(basNameForClip(first.id), basNameForClip(second.id));
  assert.match(code, /content = "first"/);
  assert.match(code, /content = "second"/);
});

test("parent references use the target instance BAS name and reject cycles", () => {
  const parent = clip("parent");
  const child = { ...clip("child"), parentClipId: parent.id };
  const code = compileTimelineToBas([track([parent, child])], [resource]);
  assert.ok(code.includes(`parent = "${basNameForClip(parent.id)}"`));
  assert.throws(() => compileTimelineToBas([track([{ ...parent, parentClipId: child.id }, child])], [resource]), /Cyclic parent/);
  const button = { id: "button", type: "button" as const, text: "Not a parent" };
  const buttonParent = { ...parent, resourceId: button.id };
  assert.throws(() => compileTimelineToBas([track([buttonParent, child])], [resource, button]), /must be text/);
});

test("split samples per-instance base without changing the asset", () => {
  const source = { ...clip("one", { x: 20 }), keyframes: [{ id: "frame", timeMs: 1000, properties: { x: 100 } }] };
  const split = splitClipAnimation(source, resource, 500);
  assert.equal(split.rightProperties.x, 60);
  assert.equal(split.leftKeyframes.at(-1)?.properties.x, 60);
  assert.equal(resource.x, 0);
});

test("parented mixed coordinates sample and split in BAS root-normalized units", () => {
  const source = {
    ...clip("child", { x: 100, y: 90 }),
    parentClipId: "parent",
    keyframes: [{ id: "frame", timeMs: 1000, properties: { x: "50%", y: "50%" } }]
  };
  const reference = { width: 800, height: 450 };
  const sampled = getEffectiveDanmuAtTime(resource, source, 500, null, reference);
  assert.equal(sampled.x, 250);
  assert.equal(sampled.y, 157.5);
  const split = splitClipAnimation(source, resource, 500, reference);
  assert.equal(split.rightProperties.x, sampled.x);
  assert.equal(split.rightProperties.y, sampled.y);
  assert.throws(() => splitClipAnimation(source, resource, 500), /reference size/);
});

test("BAS schedules discrete text at its keyframe while position animates before it", async () => {
  const source = {
    ...clip("animated"),
    duration: 5000,
    keyframes: [
      { id: "first", timeMs: 3000, properties: { content: "new", x: 300 } },
      { id: "second", timeMs: 4000, properties: { content: "" } }
    ]
  };
  const code = compileTimelineToBas([track([source])], [resource]);
  const element = () => ({ setAttribute() {}, appendChild() {}, removeChild() {}, childNodes: [] });
  const window = {} as { BasDanmaku: new (options: object) => {
    workerDisabled: boolean;
    parse: (options: object) => void;
    pretreatDanmaku: (dm: object) => void;
  } };
  runInNewContext(readFileSync("public/bas.js", "utf8"), {
    window, console, navigator: { userAgent: "" }, Worker: undefined, setTimeout, clearTimeout,
    document: { createElement: element, querySelector: element, getElementById: element, createTextNode: element }
  });
  const engine = new window.BasDanmaku({ container: element(), timeSyncFunc: () => 0 });
  engine.workerDisabled = true;
  type Segment = { delay: number; duration: number; valueEnd: { content?: string; x?: { value: number } }; group: number };
  const { promise, resolve, reject } = Promise.withResolvers<{ def2set: Record<string, Segment[]> }>();
  engine.parse({ danmaku: { text: code }, success: resolve, error: reject });
  const parsed = await promise;
  engine.pretreatDanmaku(parsed);
  const segments = parsed.def2set[basNameForClip(source.id)]!.filter(segment => segment.group !== -1);
  const position = segments.find(segment => segment.valueEnd.x !== undefined);
  assert.equal(position?.delay, 0);
  assert.equal(position?.duration, 3);
  assert.equal(position?.valueEnd.x?.value, 300);
  const contentAt = (time: number) => segments.reduce(
    (content, segment) => segment.delay <= time && segment.valueEnd.content !== undefined
      ? segment.valueEnd.content : content,
    resource.content
  );
  assert.equal(contentAt(2.9), "shared");
  assert.equal(contentAt(3.1), "new");
  assert.equal(contentAt(4.1), "");
});

test("all clip creation, cloning, splitting, and import paths emit compact BAS object names without obj_encoded_ bloat", () => {
  setActivePinia(createPinia());
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();

  const textRes = danmuStore.add("text", { content: "短名检查" });
  const trackId = timelineStore.tracks[0]!.id;
  const added = timelineStore.addClip(textRes, trackId, 0)!;
  const splitRight = timelineStore.splitClip(added.id, 1000)!;
  const cloned = cloneClip(added, trackId);
  const basImported = timelineStore.importBasObjects(
    [{ name: "imp", resource: { type: "text", content: "hi" }, durationMs: 2000, keyframes: [] }],
    { createTrack: true }
  );
  const svgImported = timelineStore.importSvgPaths([
    { name: "shape", resource: { d: "M0 0 H10 V10 Z", viewBox: "0 0 10 10" } }
  ]);
  const subImported = timelineStore.importSubtitleCues([{ startTimeMs: 0, durationMs: 1500, text: "台词" }]);

  const generatedClipIds = [
    createTimelineId("clip"),
    added.id,
    splitRight.id,
    cloned.id,
    ...basImported.clipIds,
    ...svgImported.clipIds,
    ...subImported.clipIds
  ];

  for (const id of generatedClipIds) {
    assert.match(id, /^clip_[a-z0-9]{7,10}$/, `Expected short alphanumeric clip ID, got ${id}`);
    const basName = basNameForClip(id);
    assert.equal(basName.startsWith("obj_encoded_"), false, `Unexpected hex-encoded BAS name: ${basName}`);
    assert.ok(basName.length <= 24, `Expected compact BAS name <= 24 chars, got ${basName} (${basName.length})`);
  }

  // 历史已落盘的旧工程若含有 clip_<uuid>，也应压缩为无碰撞短名而非 143 字符 obj_encoded_...
  const legacyUuidClipId = "clip_d67acc62-9652-4917-8d88-1bec85dd4b08";
  const legacyBasName = basNameForClip(legacyUuidClipId);
  assert.equal(legacyBasName.startsWith("obj_encoded_"), false);
  assert.ok(legacyBasName.length <= 42, `Expected compacted legacy UUID BAS name, got ${legacyBasName}`);
  assert.notEqual(legacyBasName, basNameForClip("u_d67acc62965249178d881bec85dd4b08"));
});

test("Issue #60: editing path nodes writes only clip.overrides.d on unlocked clip, preserves shared asset and locked sibling, and undoes in one step", async () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  class StubHTMLElement {}
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: StubHTMLElement });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      }
    }
  });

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

  try {
    setActivePinia(createPinia());
    const danmuStore = useDanmuStore();
    const timelineStore = useTimelineStore();
    const isHydrating = ref(true);

    let historyMounted = false;
    const app = createApp(
      defineComponent({
        setup() {
          useProjectHistory(isHydrating, "proj_path_instance");
          historyMounted = true;
          return () => h("root");
        }
      })
    );
    app.use(i18n);
    app.mount({});
    assert.equal(historyMounted, true);

    try {
      const rectD = "M0 0 H100 V100 H0 Z";
      const triangleD = "M50 5 L95 95 H5 Z";
      const pathResource = danmuStore.add("path", { d: rectD, viewBox: "0 0 100 100" });

      timelineStore.loadTimeline([
        { id: "track_unlocked", name: "Unlocked", type: "danmu", visible: true, locked: false, clips: [] },
        { id: "track_locked", name: "Locked", type: "danmu", visible: true, locked: true, clips: [] }
      ]);

      const clipA = timelineStore.addClip(pathResource, "track_unlocked", 0)!;
      timelineStore.updateClip(clipA.id, { overrides: { d: triangleD } });

      // Temporarily unlock or load clip B on locked track directly
      timelineStore.toggleTrackLock("track_locked");
      const clipB = timelineStore.addClip(pathResource, "track_locked", 0)!;
      timelineStore.toggleTrackLock("track_locked");

      isHydrating.value = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Simulate dragging A's M50 5 vertex -> M60 5 and committing via clip.overrides (PreviewPanel.handleTransformCommit non-animatable path)
      const currentEffectiveA = getEffectiveDanmuAtTime(
        { ...danmuStore.danmus.find((d) => d.id === pathResource.id)!, ...clipA.overrides } as PathDanmu,
        clipA,
        0
      ) as PathDanmu;
      const nextD = updateSvgPathPoint(currentEffectiveA.d, { segmentIndex: 0, role: "anchor" }, { x: 60, y: 5 });
      assert.equal(nextD, "M60 5 L95 95 H5 Z");

      timelineStore.updateClip(clipA.id, { overrides: { ...clipA.overrides, d: nextD } });
      // Locked clip B must ignore updateClip even if attempted
      timelineStore.updateClip(clipB.id, { overrides: { ...clipB.overrides, d: nextD } });
      await new Promise((resolve) => setTimeout(resolve, 0));

      const sharedAsset = danmuStore.danmus.find((d) => d.id === pathResource.id) as PathDanmu;
      assert.equal(sharedAsset.d, rectD);
      assert.equal((timelineStore.tracks[0]!.clips[0] as TimelineResourceClip).overrides?.d, "M60 5 L95 95 H5 Z");
      assert.equal((timelineStore.tracks[1]!.clips[0] as TimelineResourceClip).overrides?.d, undefined);

      const bas = compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus);
      const parsed = parseBas(bas);
      const defA = parsed.defs.find((def) => def.name === basNameForClip(clipA.id));
      const defB = parsed.defs.find((def) => def.name === basNameForClip(clipB.id));
      assert.equal(defA?.attrs.d, "M60 5 L95 95 H5 Z");
      assert.equal(defB?.attrs.d, rectD);

      // Single undo restores clip A back to original triangleD
      for (const fn of listeners.get("keydown") ?? []) {
        fn({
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
      }
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal((timelineStore.tracks[0]!.clips[0] as TimelineResourceClip).overrides?.d, triangleD);
      assert.equal((danmuStore.danmus.find((d) => d.id === pathResource.id) as PathDanmu).d, rectD);
    } finally {
      app.unmount();
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

test("Issue #60: setSelectedClip to another clip/null and locking track clear pathNodeEditClipId", () => {
  setActivePinia(createPinia());
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();

  const pathA = danmuStore.add("path", { d: "M0 0 H100 V100 H0 Z", viewBox: "0 0 100 100" });
  const textB = danmuStore.add("text", { content: "other" });
  timelineStore.loadTimeline([
    { id: "t1", name: "Track 1", type: "danmu", visible: true, locked: false, clips: [] },
    { id: "t2", name: "Track 2", type: "danmu", visible: true, locked: false, clips: [] }
  ]);
  const clipA = timelineStore.addClip(pathA, "t1", 0)!;
  const clipB = timelineStore.addClip(textB, "t2", 0)!;

  timelineStore.setSelectedClip(clipA.id);
  timelineStore.setPathNodeEditClip(clipA.id);
  assert.equal(timelineStore.pathNodeEditClipId, clipA.id);

  // Selecting the same clip preserves path node editing
  timelineStore.setSelectedClip(clipA.id);
  assert.equal(timelineStore.pathNodeEditClipId, clipA.id);

  // Switching to another clip clears path node editing
  timelineStore.setSelectedClip(clipB.id);
  assert.equal(timelineStore.pathNodeEditClipId, null);

  // Clearing selection clears path node editing
  timelineStore.setSelectedClip(clipA.id);
  timelineStore.setPathNodeEditClip(clipA.id);
  timelineStore.setSelectedClip(null);
  assert.equal(timelineStore.pathNodeEditClipId, null);

  // Locking the clip's track clears path node editing
  timelineStore.setSelectedClip(clipA.id);
  timelineStore.setPathNodeEditClip(clipA.id);
  timelineStore.toggleTrackLock("t1");
  assert.equal(timelineStore.pathNodeEditClipId, null);
});

test("Issue #87: path topology edits isolate shared PathDanmu instances and undo in one step", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const keyListeners: Array<(e: unknown) => void> = [];
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, fn: (e: unknown) => void) {
      if (type === "keydown") keyListeners.push(fn);
    },
    removeEventListener() {}
  };

  try {
    setActivePinia(createPinia());
    const danmuStore = useDanmuStore();
    const timelineStore = useTimelineStore();
    const isHydrating = ref(true);

    const Harness = defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_path_topo_undo");
        return () => h("div");
      }
    });
    const app = createRenderer({
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText() {},
      setElementText() {},
      insert() {},
      remove() {},
      patchProp() {},
      parentNode: () => null,
      nextSibling: () => null
    }).createApp(Harness);

    app.use(i18n);
    app.mount({});
    try {
      const rectD = "M0 0 H100 V100 H0 Z";
      const pathResource = danmuStore.add("path", { d: rectD, viewBox: "0 0 100 100" }) as PathDanmu;
      timelineStore.loadTimeline([
        { id: "t1", name: "Track 1", type: "danmu", visible: true, locked: false, clips: [] },
        { id: "t2", name: "Track 2", type: "danmu", visible: true, locked: false, clips: [] }
      ]);
      const clipA = timelineStore.addClip(pathResource, "t1", 0)!;
      const clipB = timelineStore.addClip(pathResource, "t2", 0)!;

      isHydrating.value = false;
      await new Promise((resolve) => setTimeout(resolve, 10));

      const insertedD = insertSvgPathNodeAtSegment(rectD, 1, 0.5);
      const curvedD = toggleSvgPathSegmentCurve(insertedD, 1);
      const openedD = toggleSvgPathClosed(curvedD, 0);
      const trimmedD = removeSvgPathNode(openedD, 2);

      timelineStore.updateClip(clipA.id, { overrides: { d: trimmedD } });
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal((timelineStore.tracks[0]!.clips[0] as TimelineResourceClip).overrides?.d, trimmedD);
      assert.equal((timelineStore.tracks[1]!.clips[0] as TimelineResourceClip).overrides?.d, undefined);
      assert.equal((danmuStore.danmus.find((d) => d.id === pathResource.id) as PathDanmu).d, rectD);

      // Single Ctrl+Z undoes the topology commit completely
      for (const listener of keyListeners) {
        listener({
          key: "z",
          code: "KeyZ",
          ctrlKey: true,
          metaKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: () => {}
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal((timelineStore.tracks[0]!.clips[0] as TimelineResourceClip).overrides?.d, undefined);
      assert.equal((danmuStore.danmus.find((d) => d.id === pathResource.id) as PathDanmu).d, rectD);

      // Locked track refuses updateClip
      timelineStore.toggleTrackLock("t1");
      timelineStore.updateClip(clipA.id, { overrides: { d: insertedD } });
      assert.equal((timelineStore.tracks[0]!.clips[0] as TimelineResourceClip).overrides?.d, undefined);
    } finally {
      app.unmount();
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

