import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createPinia, setActivePinia } from "pinia";
import type { TextDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { basNameForClip, compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { splitClipAnimation } from "../src/core/splitClip";
import { createTimelineId } from "../src/core/timelineGroups";
import { cloneClip } from "../src/core/timelineTracks";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";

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
