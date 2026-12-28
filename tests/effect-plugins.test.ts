import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import fade from "../src/effects/plugins/fade-in";
import fadeOut from "../src/effects/plugins/fade-out";
import fadeInOut from "../src/effects/plugins/fade-in-out";
import pulseBlink from "../src/effects/plugins/pulse-blink";
import colorHighlight from "../src/effects/plugins/color-highlight";
import colorGradient from "../src/effects/plugins/color-gradient";
import textOutline from "../src/effects/plugins/text-outline";
import slideIn from "../src/effects/plugins/slide-in";
import popIn from "../src/effects/plugins/pop-in";
import shake from "../src/effects/plugins/shake";
import typewriter from "../src/effects/plugins/typewriter";
import { discoverEffects } from "../src/effects/registry";
import {
  assertPlugin,
  colorAt,
  defineEffect,
  effectColorSegments,
  getActiveEffects,
  isDynamicEffect,
  isEffectEnabled,
  MAX_CLIP_EFFECTS,
  resolveEffectColorAtTime,
  resolveEffectPreviewPatch,
  sampleEffectPreview,
  sliceColorStops,
  validatePatch
} from "../src/core/effects";
import { matchesEffect, type EffectInstance } from "../src/effects/types";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { basNameForClip, compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { AnyDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { getTrackEffectClips, resolveActiveTrackEffect } from "../src/core/timelineTracks";
import { parseBas } from "./helpers/basParser";

const outline = defineEffect({
  id: "test.text-outline",
  apiVersion: 2,
  version: "1.0.0",
  category: "style",
  title: { "zh-CN": "文字描边", en: "Text outline", ja: "文字の縁取り" },
  targets: ["text"],
  params: {
    width: {
      type: "number",
      label: { "zh-CN": "描边宽度", en: "Stroke width", ja: "線幅" },
      default: 2,
      min: 0,
      max: 12,
      step: 0.5
    },
    color: { type: "color", label: { "zh-CN": "描边颜色", en: "Stroke color", ja: "縁の色" }, default: "#334155" }
  },
  preview: {
    params: { width: 3, color: "#38bdf8" }
  },
  build({ params }) {
    return { defStyle: { strokeWidth: params.width, strokeColor: Number.parseInt(params.color.slice(1), 16) } };
  }
});

const resource: TextDanmu = { id: "shared", type: "text", content: "字幕" };
const instance = (id: string, extra: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  kind: "resource",
  id,
  trackId: "track",
  resourceId: resource.id,
  startTime: 0,
  duration: 2000,
  ...extra
});
const track = (clips: TimelineClip[], id = "track"): TimelineTrack => ({
  id,
  name: id,
  visible: true,
  locked: false,
  type: "danmu",
  clips
});
function setup(tracks = [track([instance("a"), instance("b")])], sources: AnyDanmu[] = [resource]) {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  danmu.danmus = structuredClone(sources);
  timeline.loadTimeline(tracks);
  const get = (id: string) => {
    const clip = timeline.tracks.flatMap(t => t.clips).find(c => c.id === id);
    assert.ok(clip?.kind === "resource");
    return clip;
  };
  const compile = () => compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const disk = () =>
    serializeProjectData(
      normalizeProjectData({
        version: PROJECT_VERSION,
        tracks: timeline.rootTracks,
        assets: danmu.danmus.map(danmu => ({ id: danmu.id, type: danmu.type, binId: null, danmu })),
        bins: []
      })
    );
  return { timeline, danmu, get, compile, disk };
}

type BasValue = { value: number } | number | string;
type BasSegment = {
  delay: number;
  duration: number;
  valueStart?: Record<string, BasValue>;
  valueEnd: Record<string, BasValue>;
  group: number;
};
interface Parsed {
  defs: { name: string; type: string; attrs: Record<string, BasValue> }[];
  def2set: Record<string, BasSegment[]>;
}
interface Engine {
  workerDisabled: boolean;
  parse(args: { danmaku: { text: string }; success: (result: Parsed) => void; error: (message: string) => void }): void;
  pretreatDanmaku(result: Parsed): void;
}
const element = () => ({ setAttribute() {}, appendChild() {}, removeChild() {}, childNodes: [] });
const windowObject = {} as { BasDanmaku: new (options: object) => Engine };
runInNewContext(readFileSync(new URL("../public/bas.js", import.meta.url), "utf8"), {
  window: windowObject,
  document: { createElement: element, querySelector: element, getElementById: element, createTextNode: element },
  console,
  navigator: { userAgent: "" },
  Worker: undefined,
  setTimeout,
  clearTimeout
});
async function render(script: string) {
  const engine = new windowObject.BasDanmaku({ container: element(), timeSyncFunc: () => 0 });
  engine.workerDisabled = true;
  const parsed = await new Promise<Parsed>((success, error) =>
    engine.parse({ danmaku: { text: script }, success, error })
  );
  engine.pretreatDanmaku(parsed);
  return parsed;
}
const numeric = (val: BasValue | undefined) => (typeof val === "object" ? val.value : Number(val));
function sample(parsed: Parsed, name: string, time: number) {
  let value = numeric(parsed.defs.find(def => def.name === name)?.attrs.alpha ?? 1);
  const segments = parsed.def2set[name]!.filter(s => s.valueEnd.alpha !== undefined);
  assert.ok(new Set(segments.map(s => s.group)).size <= 1);
  for (const s of segments) {
    if (time < s.delay) break;
    const to = numeric(s.valueEnd.alpha);
    if (s.duration > 0 && time < s.delay + s.duration) {
      const from = numeric(s.valueStart?.alpha ?? value);
      return from + ((to - from) * (time - s.delay)) / s.duration;
    }
    value = to;
  }
  return value;
}
function valueAt(parsed: Parsed, name: string, key: string, time: number) {
  let value = parsed.defs.find(def => def.name === name)?.attrs[key];
  const segments = parsed.def2set[name]!.filter(s => s.valueEnd[key] !== undefined).sort((a, b) => a.delay - b.delay);
  for (const s of segments) if (time >= s.delay + s.duration) value = s.valueEnd[key];
  return typeof value === "object" ? value.value : value;
}
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 0.001, [actual, expected].join(" ≠ "));

test("attach changes only the selected instance's BAS and removing the last effect restores the original export", async () => {
  const { timeline, get, danmu, compile } = setup();
  const original = compile();
  const untouched = JSON.stringify(get("b"));
  const fadeId = timeline.attachEffect("a", fade);
  const outlineId = timeline.attachEffect("a", outline);
  assert.equal(timeline.selectedClipId, "a");
  assert.deepEqual(
    timeline.rootTracks.map(t => t.clips.map(c => c.id)),
    [["a", "b"]]
  );
  assert.deepEqual(danmu.danmus, [resource]);
  assert.equal(JSON.stringify(get("b")), untouched);
  const script = compile();
  assert.equal(script.split("def text obj_b")[1], original.split("def text obj_b")[1]);
  assert.equal(compileClipToBas(get("a"), resource).trim(), script.split("def text obj_b")[0]!.trim());
  const graph = await render(script);
  assert.deepEqual(
    Array.from(graph.defs, def => def.name),
    ["obj_a", "obj_b"]
  );
  assert.equal(numeric(graph.defs[0]!.attrs.strokeWidth), 2);
  assert.equal(graph.defs[0]!.attrs.strokeColor, 0x334155);
  assert.equal(numeric(graph.defs[1]!.attrs.strokeWidth), 0);
  assert.ok([...script.matchAll(/\bset (\w+)/g)].every(match => match[1] === "obj_a"));
  close(sample(graph, "obj_a", 0.25), 0.5);
  close(sample(graph, "obj_b", 0.25), 1);
  timeline.removeEffect("a", fadeId);
  timeline.removeEffect("a", outlineId);
  assert.equal(compile(), original);
});

test("disabled effects are preserved but excluded from evaluation and BAS output", () => {
  const { timeline, get, compile } = setup();
  const original = compile();
  const effectId = timeline.attachEffect("a", fade);
  const effect = get("a").effects?.[0];
  assert.ok(effect);
  assert.equal(isEffectEnabled(effect), true);
  assert.equal(getActiveEffects([effect]).length, 1);
  assert.equal(timeline.toggleEffectEnabled("a", effectId), false);
  assert.equal(isEffectEnabled(get("a").effects?.[0]!), false);
  assert.equal(getActiveEffects(get("a").effects).length, 0);
  assert.equal(compile(), original);
  assert.equal(timeline.toggleEffectEnabled("a", effectId), true);
  assert.notEqual(compile(), original);
});

test("disabled instances bypass every patch channel and survive schema round-trips", () => {
  for (const plugin of [fade, outline, colorHighlight, colorGradient, typewriter, slideIn]) {
    const { timeline, get, compile, disk } = setup();
    const original = compile();
    const effectId = timeline.attachEffect("a", plugin);
    const clip = get("a");
    const effect = clip.effects?.find(item => item.id === effectId);
    assert.ok(effect, plugin.id);
    effect.enabled = false;
    assert.equal(compile(), original, plugin.id);
    const roundTripped = normalizeProjectData(disk());
    const savedClip = roundTripped.tracks[0]!.clips[0];
    assert.equal(savedClip.kind, "resource");
    assert.equal(savedClip.effects?.[0]?.enabled, false, plugin.id);
  }
});

test("disabled effects are excluded from track effect menus and cannot remain selected", () => {
  const { timeline, get } = setup([track([instance("a"), instance("b")])]);
  const disabledId = timeline.attachEffect("a", fade);
  const activeId = timeline.attachEffect("b", outline);
  get("a").effects![0]!.enabled = false;

  assert.deepEqual(getTrackEffectClips(timeline.tracks[0]!).map(clip => clip.id), ["b"]);
  assert.deepEqual(resolveActiveTrackEffect(timeline.tracks[0]!), { clipId: "b", effectId: activeId });
  assert.notEqual(disabledId, activeId);
});

test("re-enabling a bypassed color effect still checks host-channel conflicts", () => {
  const { timeline, get } = setup();
  const effectId = timeline.attachEffect("a", colorGradient);
  get("a").effects![0]!.enabled = false;
  get("a").keyframes = [{ id: "color-kf", timeMs: 1000, properties: { color: 0xff0000 } }];
  assert.throws(() => timeline.toggleEffectEnabled("a", effectId), /color/);
  assert.equal(get("a").effects![0]!.enabled, false);
});

test("duplicating an effect creates an independent instance and keeps the source untouched", () => {
  const { timeline, get } = setup();
  const effectId = timeline.attachEffect("a", outline);
  const duplicateId = timeline.duplicateEffect("a", effectId);
  const effects = get("a").effects!;
  assert.equal(effects.length, 2);
  assert.notEqual(duplicateId, effectId);
  assert.notEqual(effects[0], effects[1]);
  assert.deepEqual(effects[0]!.patch, effects[1]!.patch);
  effects[1]!.patch.defStyle = { strokeWidth: 9 };
  assert.notDeepEqual(effects[0]!.patch, effects[1]!.patch);
});

test("duplicating a dynamic effect at the clip boundary keeps the duplicate span inside the clip", () => {
  const { timeline, get } = setup([track([instance("a")])]);
  const effectId = timeline.attachEffect("a", fade);
  timeline.updateEffectSpan("a", effectId, [1700, 2000]);

  const duplicateId = timeline.duplicateEffect("a", effectId);
  const duplicate = get("a").effects!.find(effect => effect.id === duplicateId)!;
  assert.deepEqual(duplicate.span, [1700, 2000]);
  assert.ok(duplicate.span[0] >= 0 && duplicate.span[1] <= get("a").duration);
});

test("EffectProperties keeps color text input, guarded mutations, and localized errors in its contract", () => {
  const source = readFileSync(new URL("../src/components/editor/effects/EffectProperties.vue", import.meta.url), "utf8");
  const messages = readFileSync(new URL("../src/i18n/messages/effects.ts", import.meta.url), "utf8");
  assert.match(source, /field\.type === 'color'/);
  assert.match(source, /type="text"[\s\S]*data-effect-color-input/);
  assert.match(source, /#\[0-9a-f\]\{6\}/i);
  assert.match(source, /toggleEffectEnabled[\s\S]*catch/);
  assert.match(source, /duplicateEffect[\s\S]*catch/);
  assert.match(source, /role="alert"/);
  assert.match(messages, /invalidColor/);
});

test("stack order determines static property precedence and updates are atomic", async () => {
  const { timeline, get, compile } = setup();
  const first = timeline.attachEffect("a", outline);
  const second = timeline.attachEffect("a", outline);
  timeline.updateEffect("a", second, outline, { width: 4, color: "#000000" });
  // bas.js 在 strokeWidth > 0 时会把 0x000000 当 falsy 跳过描边，编译期输出 0x000001；特效模型保留 0。
  assert.match(compile(), /strokeWidth = 4\n\s+strokeColor = 0x000001/);
  const snapshot = JSON.stringify(get("a"));
  assert.throws(() => timeline.updateEffect("a", second, outline, { width: 20, color: "#000000" }));
  assert.throws(() =>
    timeline.attachEffect("a", {
      ...fade,
      build() {
        throw new Error("broken plugin");
      }
    })
  );
  assert.throws(() => timeline.attachEffect("a", { ...fade, build: () => ({ style: { strokeWidth: -1 } }) }));
  assert.equal(JSON.stringify(get("a")), snapshot);
  timeline.moveEffect("a", first, 1);
  const graph = await render(compile());
  assert.equal(numeric(graph.defs[0]!.attrs.strokeWidth), 2);
  assert.equal(graph.defs[0]!.attrs.strokeColor, 0x334155);
  timeline.removeEffect("a", first);
  assert.equal(get("a").effects?.[0]?.patch.defStyle?.strokeColor, 0);
  assert.equal((await render(compile())).defs[0]!.attrs.strokeColor, 1);
});

test("reject missing, locked, group, audio and incompatible targets before any write", async () => {
  const child = instance("child", { trackId: "nested" });
  const group: TimelineClip = {
    kind: "group",
    id: "grp",
    trackId: "track",
    startTime: 0,
    duration: 2000,
    tracks: [track([child], "nested")]
  };
  const { timeline, compile } = setup(
    [
      track([group, instance("path", { resourceId: "shape" }), instance("button", { resourceId: "btn" })]),
      { ...track([instance("sound", { trackId: "music", resourceId: "wav" })], "music"), type: "audio" }
    ],
    [resource, { type: "path", id: "shape", d: "M0 0 L10 10" }, { type: "button", id: "btn", text: "按钮" }]
  );
  const state = JSON.stringify(timeline.rootTracks);
  for (const id of [null, "missing", "grp", "child", "sound", "path", "button"])
    assert.throws(() => timeline.attachEffect(id, outline));
  assert.equal(JSON.stringify(timeline.rootTracks), state);
  for (const id of ["path", "button"]) timeline.attachEffect(id, fade);
  const graph = await render(compile());
  for (const name of ["obj_path", "obj_button"]) close(sample(graph, name, 0.25), 0.5);
  timeline.enterGroup("grp");
  timeline.rootTracks[0]!.locked = true;
  assert.throws(() => timeline.attachEffect("child", fade));
  timeline.rootTracks[0]!.locked = false;
  timeline.tracks[0]!.locked = true;
  assert.throws(() => timeline.attachEffect("child", fade));
});

test("delayed parented clip combines a fade with linear and step opacity without erasing position or text", async () => {
  const { timeline, compile } = setup([
    track([
      instance("parent", { duration: 5000 }),
      instance("child", {
        startTime: 1000,
        parentClipId: "parent",
        overrides: { opacity: 0.6 },
        keyframes: [
          { id: "k1", timeMs: 1000, properties: { opacity: 0.4, x: "25%" } },
          { id: "k2", timeMs: 1500, properties: { opacity: 0.8, content: "切换" }, interpolation: "step" }
        ]
      })
    ])
  ]);
  timeline.attachEffect("child", fade);
  const graph = await render(compile());
  assert.equal(graph.defs[1]!.attrs.parent, "obj_parent");
  const segments = graph.def2set.obj_child!;
  assert.ok(segments.some(s => s.delay === 1 && s.duration === 1 && numeric(s.valueEnd.x) === 25));
  assert.ok(segments.some(s => s.delay === 2.5 && s.valueEnd.content === "切换"));
  for (const [time, expected] of [
    [0.9, 0],
    [1, 0],
    [1.2, 0.4],
    [1.5, 0.5],
    [2, 0.4],
    [2.49, 0.4],
    [2.51, 0.8]
  ])
    close(sample(graph, "obj_child", time!), expected!);
});

test("legacy parallel position and delayed serial alpha survive multiple effects", async () => {
  const migrated = normalizeProjectData({
    version: 3,
    canvas: { width: 800, height: 450 },
    assets: [{ id: resource.id, type: resource.type, binId: null, danmu: resource }],
    bins: [],
    tracks: [
      track([
        Object.assign(instance("a", { startTime: 1000 }), {
          animations: [
            { id: "x", type: "set", duration: 1000, properties: { x: 250 } },
            { id: "alpha", type: "set", delay: 500, duration: 500, properties: { opacity: 0.5 } },
            { id: "hold", type: "then", duration: 100, properties: { content: "完成" } }
          ]
        })
      ])
    ]
  });
  const { timeline, compile } = setup(migrated.tracks);
  timeline.attachEffect("a", fade);
  const next = timeline.attachEffect("a", fade);
  timeline.updateEffect("a", next, fade, { percent: 50 });
  const graph = await render(compile());
  close(sample(graph, "obj_a", 1.25), 0.25);
  close(sample(graph, "obj_a", 1.8), 0.7);
  close(sample(graph, "obj_a", 2.5), 0.5);
  assert.equal(valueAt(graph, "obj_a", "x", 2), 31.25);
  assert.ok(graph.def2set.obj_a!.some(s => s.delay === 2 && s.valueEnd.content === "完成"));
});

test("composing opacity respects preceding and overlapping legacy animation groups", async () => {
  const migrated = normalizeProjectData({
    version: 3,
    canvas: { width: 800, height: 450 },
    assets: [{ id: resource.id, type: resource.type, binId: null, danmu: resource }],
    bins: [],
    tracks: [
      track([
        Object.assign(
          instance("successive", {
            startTime: 500,
            overrides: { opacity: 0.8 }
          }),
          {
            animations: [
              { id: "first", type: "set", duration: 400, properties: { opacity: 0.2, x: 120 } },
              { id: "later", type: "set", delay: 800, duration: 700, properties: { opacity: 0.8 } }
            ]
          }
        ),
        Object.assign(
          instance("overlap", {
            startTime: 500,
            overrides: { opacity: 0.8 }
          }),
          {
            animations: [
              { id: "replaced", type: "set", duration: 600, properties: { opacity: 0.2, x: 200 } },
              { id: "effective", type: "set", delay: 250, duration: 675, properties: { opacity: 0.7 } }
            ]
          }
        )
      ])
    ]
  });
  const { timeline, compile } = setup(migrated.tracks);
  const cap = {
    ...fade,
    build: () => ({
      opacityLimit: [
        { at: 0, value: 1 },
        { at: 1, value: 1 }
      ]
    })
  };
  timeline.attachEffect("successive", cap);
  timeline.attachEffect("overlap", cap);
  const graph = await render(compile());
  close(sample(graph, "obj_successive", 1.475), 0.35);
  assert.ok(graph.def2set.obj_successive!.some(s => numeric(s.valueEnd.x) === 15));
  close(sample(graph, "obj_overlap", 0.6), 0.7);
  close(sample(graph, "obj_overlap", 1.425), 0.7);
  assert.equal(valueAt(graph, "obj_overlap", "x", 1.1), 25);
});

test("a constant opacity limit only needs a definition for a static host", async () => {
  const { timeline, compile } = setup([track([instance("still")])]);
  timeline.attachEffect("still", {
    ...fade,
    build: () => ({
      opacityLimit: [
        { at: 0, value: 0.4 },
        { at: 1, value: 0.4 }
      ]
    })
  });
  const script = compile();
  assert.doesNotMatch(script, /\bset /);
  const graph = await render(script);
  close(sample(graph, "obj_still", 1.9), 0.4);
  close(Math.max(...graph.def2set.obj_still!.map(s => s.delay + s.duration)), 2);
});

test("copies, splits, trims and moves retain the correct portion of the host effect", async () => {
  const { timeline, get, compile, disk } = setup([track([instance("a")])]);
  const id = timeline.attachEffect("a", fade);
  timeline.updateEffect("a", id, fade, { percent: 100 });
  const right = timeline.splitClip("a", 500);
  assert.ok(right?.kind === "resource");
  assert.deepEqual(get("a").effects![0]!.range, [0, 0.25]);
  assert.deepEqual(right.effects![0]!.range, [0.25, 1]);
  assert.notEqual(right.effects![0]!.id, id);
  close(sample(await render(compile()), basNameForClip(right.id), 0.6), 0.3);
  timeline.trimClip(right.id, 1000, 750);
  assert.deepEqual(get(right.id).effects![0]!.range, [0.5, 0.875]);
  timeline.moveClipToTrack(right.id, "track", { startTime: 2000 });
  close(sample(await render(compile()), basNameForClip(right.id), 2.25), 0.625);
  timeline.copyClipToClipboard(get(right.id));
  const copy = timeline.pasteClipFromClipboard("track", 4000);
  assert.ok(copy?.kind === "resource");
  assert.notEqual(copy.effects![0]!.id, right.effects![0]!.id);
  timeline.updateEffect(copy.id, copy.effects![0]!.id, fade, { percent: 50 });
  assert.equal(get(right.id).effects![0]!.params.percent, 100);
  assert.equal(disk().version, PROJECT_VERSION);
});

test("round-trip renders without the original plugin and rejects invalid snapshots before reopening", async () => {
  const { timeline, disk, compile } = setup();
  const id = timeline.attachEffect("a", fade);
  const expected = compile();
  const data = disk();
  const stored = data.tracks[0]!.clips[0]!.effects![0]!;
  stored.pluginId = "uninstalled.fx";
  stored.pluginVersion = "2.5";
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(data)));
  assert.equal(matchesEffect(fade, stored), false);
  timeline.loadTimeline(reopened.tracks);
  assert.throws(() => timeline.updateEffect("a", id, fade, { percent: 50 }));
  assert.equal(compile(), expected);
  close(sample(await render(compile()), "obj_a", 0.25), 0.5);
  timeline.removeEffect("a", id);
  assert.doesNotMatch(compile(), /\bset /);
  const invalid = (change: (data: typeof stored) => void) => {
    const corrupted = structuredClone(data);
    change(corrupted.tracks[0]!.clips[0]!.effects![0]!);
    assert.throws(() => normalizeProjectData(corrupted));
  };
  invalid(effect => (effect.range = [0.6, 0.1]));
  invalid(effect => (effect.span = [0, 2500]));
  invalid(effect => (effect.span = [1500, 500]));
  invalid(effect => Reflect.deleteProperty(effect, "span"));
  invalid(
    effect =>
      (effect.patch.opacityLimit = [
        { at: 0, value: 0 },
        { at: 0, value: 1 },
        { at: 1, value: 1 }
      ])
  );
  invalid(effect => Object.assign(effect.patch, { layers: [] }));
  invalid(effect => Object.assign(effect.patch, { style: { d: "M0 0" } }));
  invalid(effect => (effect.id = "b"));
});

test("v4 independent effect groups migrate as ordinary editable groups with identical BAS", () => {
  const nested = track(
    [instance("layer", { trackId: "layers", keyframes: [{ id: "key", timeMs: 500, properties: { x: "3.75%" } }] })],
    "layers"
  );
  const group: TimelineClip = {
    kind: "group",
    id: "group",
    trackId: "track",
    startTime: 750,
    duration: 2000,
    tracks: [nested]
  };
  const { disk, compile } = setup([track([group])]);
  const input = disk();
  input.version = 4;
  Object.assign(input.tracks[0]!.clips[0]!, { effect: { pluginId: "core.echo-text", layerClipIds: ["layer"] } });
  const reopened = normalizeProjectData(input);
  assert.equal(reopened.version, PROJECT_VERSION);
  assert.equal(reopened.tracks[0]!.clips[0]!.kind, "group");
  assert.equal("effect" in reopened.tracks[0]!.clips[0]!, false);
  assert.equal(compileTimelineToBas(reopened.tracks, reopened.danmus), compile());
  assert.throws(() => normalizeProjectData({ ...input, version: 5 }));
});

test("dynamic effects (opacityLimit and color) act within their span while static defStyle applies to the whole clip", async () => {
  const { timeline, get, compile } = setup([track([instance("a", { startTime: 1000 })])]);
  const tint = { ...outline, id: "test.tint", params: {}, build: () => ({ color: 0x00ff00 }) };
  const fadeId = timeline.attachEffect("a", fade);
  timeline.updateEffect("a", fadeId, fade, { percent: 100 });
  const tintId = timeline.attachEffect("a", tint);
  const outlineId = timeline.attachEffect("a", outline);
  timeline.updateEffectSpan("a", fadeId, [500, 1500]);
  timeline.updateEffectSpan("a", tintId, [1000, 1500]);
  // 纯静态 defStyle（如文字描边 strokeWidth/strokeColor）在 BAS 中仅支持 def 初始化，不能缩小为局部时间段。
  assert.throws(() => timeline.updateEffectSpan("a", outlineId, [1000, 1500]));
  assert.deepEqual(
    get("a").effects!.map(effect => effect.span),
    [
      [500, 1500],
      [1000, 1500],
      [0, 2000]
    ]
  );
  const script = compile();
  assert.match(script, /strokeWidth = 2/);
  assert.doesNotMatch(script, /set obj_a \{[^}]*strokeWidth/);
  const graph = await render(script);
  for (const [time, expected] of [
    [0.9, 0],
    [1.25, 1],
    [1.49, 1],
    [1.75, 0.25],
    [2, 0.5],
    [2.25, 0.75],
    [2.75, 1]
  ])
    close(sample(graph, "obj_a", time!), expected!);
  for (const [time, color] of [
    [1.5, 0xffffff],
    [2.25, 0x00ff00],
    [2.75, 0xffffff]
  ]) {
    assert.equal(valueAt(graph, "obj_a", "color", time!), color);
  }
  timeline.updateEffectSpan("a", tintId, [0, 2000]);
  assert.match(compile(), /color = 0x00ff00/);
  assert.doesNotMatch(compile(), /set obj_a \{[^}]*color/);
});

test("clip edits keep effect durations and drop effects outside the remaining clip", () => {
  const { timeline, get } = setup([track([instance("a", { duration: 4000 })])]);
  const early = timeline.attachEffect("a", fade);
  const late = timeline.attachEffect("a", fade);
  timeline.updateEffectSpan("a", early, [0, 1000]);
  timeline.updateEffectSpan("a", late, [2000, 4000]);
  const timing = (id: string) => get(id).effects?.map(effect => [effect.span, effect.range]);
  timeline.trimClip("a", 0, 6000);
  assert.deepEqual(timing("a"), [
    [
      [0, 1000],
      [0, 1]
    ],
    [
      [2000, 4000],
      [0, 1]
    ]
  ]);
  timeline.trimClip("a", 500, 5500);
  timeline.updateClip("a", { duration: 2000 });
  assert.deepEqual(timing("a"), [
    [
      [0, 500],
      [0.5, 1]
    ],
    [
      [1500, 2000],
      [0, 0.25]
    ]
  ]);
  const right = timeline.splitClip("a", 1500);
  assert.ok(right?.kind === "resource");
  assert.deepEqual(get("a").effects!.map(effect => effect.id), [early]);
  assert.deepEqual(timing(right.id), [
    [
      [500, 1000],
      [0, 0.25]
    ]
  ]);
  assert.notEqual(right.effects![0]!.id, late);
  timeline.trimClip(right.id, 1500, 400);
  assert.equal(get(right.id).effects, undefined);
});

test("editing effect state follows the selected clip and rejects stale effect ids", () => {
  const { timeline } = setup([track([instance("a")]), track([instance("b")])]);
  const effectId = timeline.attachEffect("a", fade);

  timeline.setEditingEffect("a", effectId);
  assert.equal(timeline.editingEffect?.effect.id, effectId);

  timeline.selectedClipId = "b";
  assert.equal(timeline.editingEffect, null);

  timeline.setEditingEffect("a", effectId);
  timeline.setEditingEffect("a", "missing-effect");
  assert.equal(timeline.editingEffect?.effect.id, effectId);

  timeline.setEditingEffect("a", null);
  assert.equal(timeline.editingEffect, null);
});

test("effect spans are validated and cannot fight host keyframes over animated color, while static defStyle coexists", () => {
  const { timeline, get, compile } = setup([
    track([instance("a", { keyframes: [{ id: "k", timeMs: 1000, properties: { color: 0xff0000 } }] })])
  ]);
  const tint = { ...outline, id: "test.tint", params: {}, build: () => ({ color: 0x00ff00 }) };
  const id = timeline.attachEffect("a", tint);
  assert.doesNotThrow(compile);
  for (const span of [
    [-1, 500],
    [0, 2001],
    [800, 400],
    [500, 500]
  ] as [number, number][])
    assert.throws(() => timeline.updateEffectSpan("a", id, span));
  assert.throws(() => timeline.updateEffectSpan("a", id, [0, 1000]), /color/);
  assert.deepEqual(get("a").effects![0]!.span, [0, 2000]);
  const outlineId = timeline.attachEffect("a", outline);
  assert.throws(() => timeline.updateEffectSpan("a", outlineId, [0, 1000]));
  assert.doesNotThrow(compile);
});

test("v5 projects migrate effects to spans covering the whole clip", () => {
  const { timeline, disk, compile } = setup();
  timeline.attachEffect("a", fade);
  const expected = compile();
  const data = disk();
  data.version = 5;
  delete (data.tracks[0]!.clips[0]!.effects![0]! as Partial<EffectInstance>).span;
  const reopened = normalizeProjectData(structuredClone(data));
  assert.equal(reopened.version, PROJECT_VERSION);
  assert.deepEqual(reopened.tracks[0]!.clips[0]!.effects![0]!.span, [0, 2000]);
  assert.equal(compileTimelineToBas(reopened.tracks, reopened.danmus), expected);
  (data.tracks[0]!.clips[0]!.effects![0]! as EffectInstance).span = [0, 2000];
  assert.throws(() => normalizeProjectData(data));
});

test("catalog discovery isolates broken and duplicate plugins", async () => {
  const catalog = await discoverEffects({
    good: async () => fade,
    first: async () => outline,
    second: async () => outline,
    bad: async () => ({ ...fade, apiVersion: 1 }),
    missing: async () => {
      throw new Error("missing");
    }
  });
  assert.deepEqual(
    catalog.plugins.map(p => p.id),
    [fade.id]
  );
  assert.deepEqual(
    catalog.errors.map(error => error.entry),
    ["bad", "first", "missing", "second"]
  );
});

test("getEffectiveDanmuAtTime reflects attached clip effects (defStyle, color, and opacityLimit)", () => {
  const { timeline, get } = setup([track([instance("a", { startTime: 1000, duration: 2000 })])]);
  const fadeId = timeline.attachEffect("a", fade);
  timeline.updateEffect("a", fadeId, fade, { percent: 100 });
  timeline.updateEffectSpan("a", fadeId, [0, 1000]);
  timeline.attachEffect("a", outline);
  const tint = { ...outline, id: "test.tint", params: {}, build: () => ({ color: 0x00ff00 }) };
  const tintId = timeline.attachEffect("a", tint);
  timeline.updateEffectSpan("a", tintId, [500, 1500]);

  const clip = get("a");
  const at1250 = getEffectiveDanmuAtTime(resource, clip, 1250);
  assert.equal(at1250.type, "text");
  if (at1250.type === "text") {
    close(at1250.opacity ?? 1, 0.25);
    assert.equal(at1250.strokeWidth, 2);
    assert.equal(at1250.strokeColor, 0x334155);
    assert.equal(at1250.color, 0xffffff);
  }
  const at1750 = getEffectiveDanmuAtTime(resource, clip, 1750);
  if (at1750.type === "text") {
    close(at1750.opacity ?? 1, 0.75);
    assert.equal(at1750.color, 0x00ff00);
    assert.equal(at1750.strokeWidth, 2);
  }
});

test("declarative effect preview resolves real patches, samples animation progress, and rejects invalid preview configs", () => {
  const fadePreview = resolveEffectPreviewPatch(fade);
  assert.equal(fadePreview.animated, true);
  assert.equal(fadePreview.sampleAt, 0.14);
  close(sampleEffectPreview(fadePreview.patch, 0).opacity, 0);
  close(sampleEffectPreview(fadePreview.patch, fadePreview.sampleAt).opacity, 0.14 / 0.25);
  close(sampleEffectPreview(fadePreview.patch, 1).opacity, 1);

  const outlinePreview = resolveEffectPreviewPatch(outline);
  assert.equal(outlinePreview.animated, false);
  const outlineSample = sampleEffectPreview(outlinePreview.patch, 1);
  assert.equal(outlineSample.opacity, 1);
  assert.equal(outlineSample.strokeWidth, 3);
  assert.equal(outlineSample.strokeColor, "#38bdf8");

  assert.throws(() => assertPlugin({ ...fade, preview: { sampleAt: 1.5 } }), /preview sampleAt/);
  assert.throws(() => assertPlugin({ ...outline, preview: { params: { width: 999 } } }), /invalid parameter/);
});

test("core.fade-out fades opacity to 0 at clip end across targets, partial spans, splits, and previews", async () => {
  assert.equal(fadeOut.id, "core.fade-out");
  assert.equal(fadeOut.category, "animation");
  assert.deepEqual(fadeOut.targets, ["text", "button", "path"]);

  const { timeline, get, compile } = setup(
    [
      track([
        instance("a", { startTime: 1000, duration: 2000 }),
        instance("btn", { resourceId: "btnRes", startTime: 0, duration: 2000 }),
        instance("pth", { resourceId: "pathRes", startTime: 0, duration: 2000 })
      ])
    ],
    [
      resource,
      { type: "button", id: "btnRes", text: "按钮" },
      { type: "path", id: "pathRes", d: "M0 0 L10 10" }
    ]
  );

  const fadeOutId = timeline.attachEffect("a", fadeOut);
  timeline.attachEffect("btn", fadeOut);
  timeline.attachEffect("pth", fadeOut);

  const graph = await render(compile());
  for (const [time, expected] of [
    [1, 1],
    [2.5, 1],
    [2.75, 0.5],
    [3, 0]
  ]) {
    close(sample(graph, "obj_a", time!), expected!);
  }
  close(sample(graph, "obj_btn", 1.75), 0.5);
  close(sample(graph, "obj_pth", 1.75), 0.5);

  // percent = 100 collapses to a 2-point curve from 1 -> 0
  timeline.updateEffect("a", fadeOutId, fadeOut, { percent: 100 });
  assert.deepEqual(get("a").effects![0]!.patch.opacityLimit, [
    { at: 0, value: 1 },
    { at: 1, value: 0 }
  ]);
  close(sample(await render(compile()), "obj_a", 2), 0.5);

  // Partial span fades out over [500, 1500] and restores to 1 afterwards
  timeline.updateEffect("a", fadeOutId, fadeOut, { percent: 50 });
  timeline.updateEffectSpan("a", fadeOutId, [500, 1500]);
  const partialGraph = await render(compile());
  for (const [time, expected] of [
    [1.75, 1],
    [2, 1],
    [2.25, 0.5],
    [2.49, 0.02],
    [2.5, 1],
    [2.75, 1]
  ]) {
    close(sample(partialGraph, "obj_a", time!), expected!);
  }

  // getEffectiveDanmuAtTime and declarative preview match compiled curve
  const effective = getEffectiveDanmuAtTime(resource, get("a"), 2250);
  close(effective.opacity ?? 1, 0.5);
  const preview = resolveEffectPreviewPatch(fadeOut);
  assert.equal(preview.animated, true);
  close(sampleEffectPreview(preview.patch, 0).opacity, 1);
  close(sampleEffectPreview(preview.patch, preview.sampleAt).opacity, 0.56);
  close(sampleEffectPreview(preview.patch, 1).opacity, 0);

  // Splitting at 2500ms (1500ms into the clip) preserves the remaining fade-out range
  timeline.updateEffectSpan("a", fadeOutId, [0, 2000]);
  timeline.updateEffect("a", fadeOutId, fadeOut, { percent: 50 });
  const right = timeline.splitClip("a", 2500);
  assert.ok(right?.kind === "resource");
  assert.deepEqual(get("a").effects![0]!.range, [0, 0.75]);
  assert.deepEqual(right.effects![0]!.range, [0.75, 1]);
  close(sample(await render(compile()), basNameForClip(right.id), 2.75), 0.25);
});

test("core.fade-in-out handles default plateau, overlapping normalization, composition, and previews", async () => {
  assert.equal(fadeInOut.id, "core.fade-in-out");
  assert.equal(fadeInOut.category, "animation");
  assert.deepEqual(fadeInOut.targets, ["text", "button", "path"]);

  const { timeline, get, compile } = setup(
    [
      track([
        instance("a", { startTime: 500, duration: 2000 }),
        instance("stacked", { startTime: 0, duration: 2000 })
      ])
    ],
    [resource]
  );

  const fxId = timeline.attachEffect("a", fadeInOut);
  timeline.attachEffect("stacked", fade);
  timeline.attachEffect("stacked", fadeOut);

  const graph = await render(compile());
  for (const [time, expected] of [
    [0.5, 0],
    [0.7, 0.5],
    [0.9, 1],
    [1.5, 1],
    [2.1, 1],
    [2.3, 0.5],
    [2.5, 0]
  ]) {
    close(sample(graph, "obj_a", time!), expected!);
  }
  close(sample(graph, "obj_stacked", 0.25), 0.5);
  close(sample(graph, "obj_stacked", 1), 1);
  close(sample(graph, "obj_stacked", 1.75), 0.5);

  // inPercent + outPercent === 100 collapses plateau into single peak point
  timeline.updateEffect("a", fxId, fadeInOut, { inPercent: 30, outPercent: 70 });
  assert.deepEqual(get("a").effects![0]!.patch.opacityLimit, [
    { at: 0, value: 0 },
    { at: 0.3, value: 1 },
    { at: 1, value: 0 }
  ]);
  const exactGraph = await render(compile());
  close(sample(exactGraph, "obj_a", 1.1), 1);
  close(sample(exactGraph, "obj_a", 1.8), 0.5);

  // inPercent + outPercent > 100 normalizes proportionally to keep `at` strictly increasing
  for (const [inPercent, outPercent] of [
    [80, 20],
    [100, 100],
    [100, 1],
    [1, 100]
  ] as const) {
    timeline.updateEffect("a", fxId, fadeInOut, { inPercent, outPercent });
    const curve = get("a").effects![0]!.patch.opacityLimit!;
    assert.equal(curve.length, 3);
    assert.equal(curve[0]!.at, 0);
    assert.equal(curve[2]!.at, 1);
    assert.ok(curve[1]!.at > 0 && curve[1]!.at < 1);
    close(curve[1]!.at, inPercent / (inPercent + outPercent));
  }

  timeline.updateEffect("a", fxId, fadeInOut, { inPercent: 75, outPercent: 75 });
  const overlapGraph = await render(compile());
  close(sample(overlapGraph, "obj_a", 1.5), 1);
  close(sample(overlapGraph, "obj_a", 1), 0.5);
  close(sample(overlapGraph, "obj_a", 2), 0.5);

  const preview = resolveEffectPreviewPatch(fadeInOut);
  assert.equal(preview.animated, true);
  close(sampleEffectPreview(preview.patch, 0).opacity, 0);
  close(sampleEffectPreview(preview.patch, preview.sampleAt).opacity, 0.6);
  close(sampleEffectPreview(preview.patch, 1).opacity, 0);
});

test("batch attach on shared-template 1s and 3s subtitle cues builds independent instances, compiles per-clip spans, round-trips schema, and isolates edits", async () => {
  const { timeline, get, compile, disk } = setup([], []);
  const imported = timeline.importSubtitleCues(
    [
      { startTimeMs: 0, durationMs: 1000, text: "First line" },
      { startTimeMs: 1500, durationMs: 3000, text: "Second line" }
    ],
    { name: "Demo" }
  );
  const [clip1Id, clip2Id] = imported.clipIds as [string, string];
  timeline.setSelectedClips([clip1Id, clip2Id], clip1Id);

  const result = timeline.attachEffectToClips(timeline.selectedClipIds, fadeInOut);
  assert.equal(result.attached.length, 2);
  assert.equal(result.skippedCount, 0);
  // 批量挂载不塌缩多选状态
  assert.deepEqual(timeline.selectedClipIds, [clip1Id, clip2Id]);

  const clip1 = get(clip1Id);
  const clip2 = get(clip2Id);
  assert.equal(clip1.effects?.length, 1);
  assert.equal(clip2.effects?.length, 1);
  const fx1 = clip1.effects![0]!;
  const fx2 = clip2.effects![0]!;
  assert.notEqual(fx1.id, fx2.id);
  assert.deepEqual(fx1.span, [0, 1000]);
  assert.deepEqual(fx2.span, [0, 3000]);

  // 真实 bas.js 校验：第二条 3s 字幕在片段内第 1s（全局 2.5s）仍保持满透明度 1，而非沿用 1s 片段的淡出时刻
  const graph = await render(compile());
  close(sample(graph, basNameForClip(clip1.id), 0.1), 0.5);
  close(sample(graph, basNameForClip(clip1.id), 0.5), 1);
  close(sample(graph, basNameForClip(clip1.id), 0.9), 0.5);
  close(sample(graph, basNameForClip(clip2.id), 1.8), 0.5);
  close(sample(graph, basNameForClip(clip2.id), 2.5), 1);
  close(sample(graph, basNameForClip(clip2.id), 4.2), 0.5);
  close(sample(graph, basNameForClip(clip2.id), 4.5), 0);

  // 序列化与重新读取不能报 INVALID_PROJECT_SCHEMA（重复 effect.id 会报错）
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(disk())));
  const reopenedTrack = reopened.tracks.find(t => t.id === imported.trackId)!;
  const reopened1 = reopenedTrack.clips[0] as TimelineResourceClip;
  const reopened2 = reopenedTrack.clips[1] as TimelineResourceClip;
  assert.deepEqual(reopened1.effects![0]!.span, [0, 1000]);
  assert.deepEqual(reopened2.effects![0]!.span, [0, 3000]);

  // 单独调整第一条的区间与参数不会影响第二条
  timeline.updateEffectSpan(clip1Id, fx1.id, [100, 900]);
  timeline.updateEffect(clip1Id, fx1.id, fadeInOut, { inPercent: 40, outPercent: 40 });
  assert.deepEqual(get(clip1Id).effects![0]!.span, [100, 900]);
  assert.deepEqual(get(clip1Id).effects![0]!.params, { inPercent: 40, outPercent: 40 });
  assert.deepEqual(get(clip2Id).effects![0]!.span, [0, 3000]);
  assert.deepEqual(get(clip2Id).effects![0]!.params, { inPercent: 20, outPercent: 20 });
});

test("attachEffectToClips skips locked/incompatible/at-limit clips, preserves selection, stays atomic on build error, and undoes in one step", async () => {
  const { timeline, get } = setup(
    [
      track([instance("u1"), instance("u2")], "t_unlocked"),
      { ...track([instance("l1")], "t_locked"), locked: true },
      {
        id: "t_parent_locked",
        name: "t_parent_locked",
        type: "danmu",
        visible: true,
        locked: true,
        clips: [],
        subTracks: [
          {
            id: "sub_child",
            kind: "motion",
            name: "sub_child",
            visible: true,
            locked: false,
            clips: [instance("sub_locked", { trackId: "sub_child" })]
          }
        ]
      },
      { id: "t_audio", name: "t_audio", type: "audio", visible: true, locked: false, clips: [instance("aud1", { resourceId: "aud_res", trackId: "t_audio" })] },
      track(
        [
          {
            id: "grp1",
            kind: "group",
            trackId: "t_other",
            name: "grp",
            startTime: 0,
            duration: 1000,
            tracks: []
          },
          {
            id: "cam1",
            kind: "camera",
            trackId: "t_other",
            name: "cam",
            startTime: 0,
            duration: 1000,
            model: "one-node",
            scope: "track",
            camera: { camX: 0, camY: 0, camZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0, fov: 60 },
            keyframes: []
          },
          instance("pth1", { resourceId: "path_res", trackId: "t_other" })
        ],
        "t_other"
      )
    ],
    [
      resource,
      { id: "path_res", type: "path", d: "M0 0 L10 10" }
    ]
  );

  // 1. 混选 2 个未锁定 Text + 锁定轨 + 锁定父轨子轨 + 音频 + 分组 + 摄像机 + Path
  const mixed = ["u1", "u2", "l1", "sub_locked", "aud1", "grp1", "cam1", "pth1"];
  timeline.setSelectedClips(mixed, "u1");
  assert.deepEqual(
    timeline.getEffectTargets(timeline.selectedClipIds).map(t => t.clip.id),
    ["u1", "u2", "pth1"]
  );

  const textOnlyRes = timeline.attachEffectToClips(timeline.selectedClipIds, outline);
  assert.equal(textOnlyRes.attached.length, 2);
  assert.equal(textOnlyRes.skippedCount, 6);
  assert.deepEqual(timeline.selectedClipIds, mixed);
  assert.equal(get("u1").effects?.length, 1);
  assert.equal(get("u2").effects?.length, 1);
  assert.equal(get("l1").effects, undefined);
  assert.equal((timeline.tracks[2]!.subTracks![0]!.clips[0] as TimelineResourceClip).effects, undefined);
  assert.equal(get("aud1").effects, undefined);
  assert.equal(get("pth1").effects, undefined);

  // 2. 构建任意目标失败时保持整批原子性（不留下半截已挂载状态）
  const flakyPlugin = defineEffect({
    id: "test.flaky-batch",
    apiVersion: 2,
    version: "1.0.0",
    title: { "zh-CN": "故障", en: "Flaky", ja: "故障" },
    targets: ["text", "path"],
    params: {},
    build({ targetType }) {
      if (targetType === "path") throw new Error("path build boom");
      return { defStyle: { strokeWidth: 1 } };
    }
  });
  assert.throws(() => timeline.attachEffectToClips(["u1", "pth1"], flakyPlugin), /path build boom/);
  assert.equal(get("u1").effects?.length, 1);
  assert.equal(get("pth1").effects, undefined);

  // 3. MAX_CLIP_EFFECTS 上限处理：部分已满时跳过已满片段，全部已满时抛错
  const existing = Array.from({ length: MAX_CLIP_EFFECTS }, (_, index) => ({
    ...get("u1").effects![0]!,
    id: `fx_fill_${index}`
  }));
  get("u1").effects = existing;
  const partialLimit = timeline.attachEffectToClips(["u1", "u2"], fade);
  assert.deepEqual(
    partialLimit.attached.map(entry => entry.clipId),
    ["u2"]
  );
  assert.equal(get("u1").effects?.length, MAX_CLIP_EFFECTS);
  assert.equal(get("u2").effects?.length, 2);

  assert.throws(() => timeline.attachEffectToClips(["u1"], fade), /64/);
  assert.throws(() => timeline.attachEffectToClips(["l1", "aud1", "grp1", "cam1"], fade));
  assert.throws(() => timeline.attachEffectToClips(["pth1"], outline));

  // 4. useProjectHistory 单步 Ctrl+Z 完整撤销与 Ctrl+Shift+Z 重做
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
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
  (globalThis as { document?: unknown }).document = {
    addEventListener() {},
    removeEventListener() {}
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class MockHTMLElement {} });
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
  const isHydrating = ref(true);
  const app = createApp(
    defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_batch_fx");
        return () => h("root");
      }
    })
  );
  app.use(i18n);
  app.mount({});
  try {
    get("u1").effects = undefined;
    get("u2").effects = undefined;
    isHydrating.value = false;
    await nextTick();

    timeline.setSelectedClips(["u1", "u2"], "u1");
    timeline.attachEffectToClips(timeline.selectedClipIds, fadeInOut);
    await nextTick();
    assert.equal(get("u1").effects?.length, 1);
    assert.equal(get("u2").effects?.length, 1);

    const dispatchKeyDown = async (event: Record<string, unknown>) => {
      for (const fn of [...(listeners.get("keydown") ?? [])]) await fn(event);
      await nextTick();
    };
    await dispatchKeyDown({
      key: "z",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      target: {},
      preventDefault() {}
    });
    assert.equal(get("u1").effects, undefined);
    assert.equal(get("u2").effects, undefined);

    await dispatchKeyDown({
      key: "z",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      altKey: false,
      isComposing: false,
      target: {},
      preventDefault() {}
    });
    assert.equal(get("u1").effects?.length, 1);
    assert.equal(get("u2").effects?.length, 1);
  } finally {
    app.unmount();
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
    if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

test("core.pulse-blink generates strictly increasing opacity curve well below MAX_CURVE_POINTS and compiles cleanly (Issue #49)", async () => {
  assert.equal(pulseBlink.id, "core.pulse-blink");
  assert.equal(pulseBlink.category, "animation");
  assert.deepEqual(pulseBlink.targets, ["text", "button", "path"]);

  const { timeline, get, compile } = setup([track([instance("p", { startTime: 0, duration: 2000 })])], [resource]);
  const fxId = timeline.attachEffect("p", pulseBlink);
  timeline.updateEffect("p", fxId, pulseBlink, { cycles: 2, minOpacity: 0.2 });

  const points = get("p").effects![0]!.patch.opacityLimit!;
  assert.equal(points.length, 5);
  assert.ok(points.length <= 64);
  const graph = await render(compile());
  close(sample(graph, "obj_p", 0), 1);
  close(sample(graph, "obj_p", 0.5), 0.2);
  close(sample(graph, "obj_p", 1), 1);
  close(sample(graph, "obj_p", 1.5), 0.2);
  close(sample(graph, "obj_p", 2), 1);

  // Max cycles (16) remains well under MAX_CURVE_POINTS (64)
  timeline.updateEffect("p", fxId, pulseBlink, { cycles: 16, minOpacity: 0.1 });
  const maxPoints = get("p").effects![0]!.patch.opacityLimit!;
  assert.equal(maxPoints.length, 33);
  assert.ok(maxPoints.length < 64);
  await render(compile());

  const preview = resolveEffectPreviewPatch(pulseBlink);
  assert.equal(preview.animated, true);
  assert.ok(sampleEffectPreview(preview.patch, preview.sampleAt).opacity < 1);
});

test("core.color-highlight overrides text color inside span, restores outside, and blocks host color keyframes (Issue #49)", async () => {
  assert.equal(colorHighlight.id, "core.color-highlight");
  assert.equal(colorHighlight.category, "animation");
  assert.deepEqual(colorHighlight.targets, ["text"]);

  const whiteText: TextDanmu = { id: "t_hl", type: "text", content: "高亮", color: 0xffffff };
  const { timeline, get, compile } = setup(
    [track([instance("hl", { resourceId: "t_hl", startTime: 0, duration: 2000 })])],
    [whiteText]
  );

  const fxId = timeline.attachEffect("hl", colorHighlight);
  timeline.updateEffect("hl", fxId, colorHighlight, { color: "#00e5ff" });
  timeline.updateEffectSpan("hl", fxId, [500, 1500]);

  assert.equal(getEffectiveDanmuAtTime(whiteText, get("hl"), 200).color, 0xffffff);
  assert.equal(getEffectiveDanmuAtTime(whiteText, get("hl"), 1000).color, 0x00e5ff);
  assert.equal(getEffectiveDanmuAtTime(whiteText, get("hl"), 1800).color, 0xffffff);

  const code = compile();
  assert.match(code, /color = 0x00e5ff/);
  await render(code);

  // Conflict guard: narrowing a color effect span on a clip with host color keyframes throws
  const withColorKf = setup(
    [
      track([
        instance("hl_kf", {
          resourceId: "t_hl",
          startTime: 0,
          duration: 2000,
          keyframes: [{ id: "kf_c", timeMs: 1000, properties: { color: 0xff0000 } }]
        })
      ])
    ],
    [whiteText]
  );
  const hlKfFxId = withColorKf.timeline.attachEffect("hl_kf", colorHighlight);
  assert.throws(() => withColorKf.timeline.updateEffectSpan("hl_kf", hlKfFxId, [0, 1000]), /color/);
});

test("core.text-outline v2.0.0 applies stroke defStyle (pure black clamped to 0x000001) while keeping legacy v1.0.0 snapshots replayable (Issue #49)", async () => {
  assert.equal(textOutline.id, "core.text-outline");
  assert.equal(textOutline.version, "2.0.0");
  assert.equal(textOutline.category, "style");
  assert.deepEqual(textOutline.targets, ["text"]);

  const { timeline, get, compile } = setup([track([instance("o", { startTime: 0, duration: 2000 })])], [resource]);
  timeline.attachEffect("o", textOutline);

  const inst = get("o").effects![0]!;
  assert.deepEqual(inst.span, [0, 2000]);
  assert.equal(inst.patch.defStyle?.strokeWidth, 2);
  assert.equal(inst.patch.defStyle?.strokeColor, 0);

  // Compiled BAS clamps pure black stroke to 0x000001 for public/bas.js compatibility while preserving 0 in snapshot
  const code = compile();
  assert.match(code, /strokeWidth = 2/);
  assert.match(code, /strokeColor = 0x000001/);
  const graph = await render(code);
  assert.equal((graph.defs[0]!.attrs.strokeWidth as { value: number }).value, 2);
  assert.equal(graph.defs[0]!.attrs.strokeColor, 1);

  // Legacy v1.0.0 snapshot (params: width/color) does not match v2.0.0 for editing, yet replays & compiles via persisted patch
  const legacyV1: EffectInstance = {
    id: "fx_legacy_v1",
    pluginId: "core.text-outline",
    pluginVersion: "1.0.0",
    apiVersion: 2,
    params: { width: 3, color: "#334155" },
    patch: { defStyle: { strokeWidth: 3, strokeColor: 0x334155 } },
    range: [0, 1],
    span: [0, 2000]
  };
  assert.equal(matchesEffect(textOutline, legacyV1), false);
  const legacyCtx = setup(
    [track([instance("legacy", { startTime: 0, duration: 2000, effects: [legacyV1] })])],
    [resource]
  );
  const legacyGraph = await render(legacyCtx.compile());
  assert.equal((legacyGraph.defs[0]!.attrs.strokeWidth as { value: number }).value, 3);
  assert.equal(legacyGraph.defs[0]!.attrs.strokeColor, 0x334155);
});

test("colorStops validation enforces target, bounds, monotonicity, and exclusivity with color", () => {
  assert.throws(() => validatePatch({ colorStops: [{ at: 0, color: 0xff0000 }, { at: 1, color: 0x00ff00 }] }, "path"));
  assert.throws(() =>
    validatePatch({ color: 0xff0000, colorStops: [{ at: 0, color: 0xff0000 }, { at: 1, color: 0x00ff00 }] }, "text")
  );
  assert.throws(() => validatePatch({ colorStops: [{ at: 0, color: 0xff0000 }] }, "text"));
  assert.throws(() => validatePatch({ colorStops: [{ at: 0.1, color: 0xff0000 }, { at: 1, color: 0x00ff00 }] }, "text"));
  assert.throws(() => validatePatch({ colorStops: [{ at: 0, color: 0xff0000 }, { at: 0.9, color: 0x00ff00 }] }, "text"));
  assert.throws(() =>
    validatePatch(
      {
        colorStops: [
          { at: 0, color: 0xff0000 },
          { at: 0.5, color: 0x00ff00 },
          { at: 0.5, color: 0x0000ff },
          { at: 1, color: 0xffffff }
        ]
      },
      "text"
    )
  );
  assert.throws(() =>
    validatePatch({ colorStops: [{ at: 0, color: -1 }, { at: 1, color: 0x00ff00 }] }, "text")
  );
  assert.doesNotThrow(() =>
    validatePatch({ colorStops: [{ at: 0, color: 0xff0000 }, { at: 1, color: 0x00ff00 }] }, "button")
  );
});

test("core.color-gradient transitions color smoothly for text and button, slices cleanly across splits, and previews accurately (Issue #93)", async () => {
  assert.equal(colorGradient.id, "core.color-gradient");
  assert.equal(colorGradient.category, "animation");
  assert.deepEqual(colorGradient.targets, ["text", "button"]);

  const whiteText: TextDanmu = { id: "t_grad", type: "text", content: "渐变", color: 0xffffff };
  const btnRes: AnyDanmu = { id: "b_grad", type: "button", text: "按钮", textColor: 0x112233 };
  const { timeline, get, compile, disk } = setup(
    [
      track([
        instance("gt", { resourceId: "t_grad", startTime: 0, duration: 2000 }),
        instance("gb", { resourceId: "b_grad", startTime: 500, duration: 2000 })
      ])
    ],
    [whiteText, btnRes]
  );

  // 1. Text one-way gradient across partial span [500, 1500]
  const textFxId = timeline.attachEffect("gt", colorGradient);
  assert.equal(isDynamicEffect(get("gt").effects![0]!), true);
  timeline.updateEffect("gt", textFxId, colorGradient, {
    startColor: "#ff0000",
    endColor: "#0000ff",
    mode: "once"
  });
  timeline.updateEffectSpan("gt", textFxId, [500, 1500]);

  assert.equal(getEffectiveDanmuAtTime(whiteText, get("gt"), 200).color, 0xffffff);
  assert.equal(getEffectiveDanmuAtTime(whiteText, get("gt"), 500).color, 0xff0000);
  assert.equal(getEffectiveDanmuAtTime(whiteText, get("gt"), 1000).color, 0x800080);
  assert.equal(getEffectiveDanmuAtTime(whiteText, get("gt"), 1800).color, 0xffffff);

  // 2. Button pingpong gradient across full clip with delayed startTime = 500ms
  const btnFxId = timeline.attachEffect("gb", colorGradient);
  timeline.updateEffect("gb", btnFxId, colorGradient, {
    startColor: "#00ff00",
    endColor: "#0000ff",
    mode: "pingpong"
  });
  const btnAtMid = getEffectiveDanmuAtTime(btnRes, get("gb"), 1500);
  assert.equal(btnAtMid.type, "button");
  if (btnAtMid.type === "button") {
    assert.equal(btnAtMid.textColor, 0x0000ff);
  }

  // Compiled BAS passes real public/bas.js parseBas & pretreatDanmaku with timed set { color = ... } segments
  const code = compile();
  const graph = await render(code);
  const textColorSegs = graph.def2set.obj_gt!.filter(s => s.valueEnd.color !== undefined);
  assert.equal(textColorSegs.length, 3);
  assert.equal(textColorSegs[0]!.delay, 0.5);
  assert.equal(textColorSegs[0]!.duration, 0);
  assert.equal(textColorSegs[0]!.valueEnd.color, 0xff0000);
  assert.equal(textColorSegs[1]!.delay, 0.5);
  assert.equal(textColorSegs[1]!.duration, 1);
  assert.equal(textColorSegs[1]!.valueEnd.color, 0x0000ff);
  assert.equal(textColorSegs[2]!.delay, 1.5);
  assert.equal(textColorSegs[2]!.duration, 0);
  assert.equal(textColorSegs[2]!.valueEnd.color, 0xffffff);

  const btnColorSegs = graph.def2set.obj_gb!.filter(s => s.valueEnd.color !== undefined);
  assert.equal(btnColorSegs.length, 3);
  assert.equal(btnColorSegs[0]!.delay, 0.5);
  assert.equal(btnColorSegs[0]!.duration, 0);
  assert.equal(btnColorSegs[0]!.valueEnd.color, 0x00ff00);
  assert.equal(btnColorSegs[1]!.delay, 0.5);
  assert.equal(btnColorSegs[1]!.duration, 1);
  assert.equal(btnColorSegs[1]!.valueEnd.color, 0x0000ff);
  assert.equal(btnColorSegs[2]!.delay, 1.5);
  assert.equal(btnColorSegs[2]!.duration, 1);
  assert.equal(btnColorSegs[2]!.valueEnd.color, 0x00ff00);

  // 3. Schema round-trip preserves colorStops without bumping PROJECT_VERSION
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(disk())));
  assert.equal(reopened.version, PROJECT_VERSION);
  assert.equal(compileTimelineToBas(reopened.tracks, reopened.danmus), code);

  // 4. Splitting mid-gradient preserves endpoint colors and slope on both halves
  const triStops = [
    { at: 0, color: 0xff0000 },
    { at: 0.5, color: 0x00ff00 },
    { at: 1, color: 0x0000ff }
  ];
  const midSliced = sliceColorStops(triStops, 0.25, 0.75);
  assert.deepEqual(midSliced, [
    { at: 0, color: 0x808000 },
    { at: 0.5, color: 0x00ff00 },
    { at: 1, color: 0x008080 }
  ]);
  assert.equal(colorAt(midSliced, 0.25), 0x40c000);

  timeline.updateEffect("gt", textFxId, colorGradient, {
    startColor: "#000000",
    endColor: "#ffffff",
    mode: "once"
  });
  timeline.updateEffectSpan("gt", textFxId, [0, 2000]);
  const right = timeline.splitClip("gt", 500);
  assert.ok(right?.kind === "resource");
  assert.deepEqual(get("gt").effects![0]!.range, [0, 0.25]);
  assert.deepEqual(right.effects![0]!.range, [0.25, 1]);
  assert.equal(resolveEffectColorAtTime(get("gt").effects, 0, 500), 0x000000);
  assert.equal(resolveEffectColorAtTime(get("gt").effects, 500, 500), 0x404040);
  assert.equal(resolveEffectColorAtTime(right.effects, 0, 1500), 0x404040);
  assert.equal(resolveEffectColorAtTime(right.effects, 750, 1500), 0x9f9f9f);
  assert.equal(resolveEffectColorAtTime(right.effects, 1500, 1500), 0xffffff);

  const splitGraph = await render(compile());
  assert.equal(splitGraph.defs.find(d => d.name === "obj_gt")!.attrs.color, 0x000000);
  const leftSet = splitGraph.def2set.obj_gt!.find(s => s.valueEnd.color !== undefined)!;
  assert.equal(leftSet.duration, 0.5);
  assert.equal(leftSet.valueEnd.color, 0x404040);
  const rightName = basNameForClip(right.id);
  assert.equal(splitGraph.defs.find(d => d.name === rightName)!.attrs.color, 0x404040);
  const rightSet = splitGraph.def2set[rightName]!.find(s => s.valueEnd.color !== undefined)!;
  assert.equal(rightSet.duration, 1.5);
  assert.equal(rightSet.valueEnd.color, 0xffffff);

  // 5. Stacking order: later color-highlight overrides earlier gradient inside its span
  timeline.attachEffect(right.id, colorHighlight);
  const hlId = right.effects![1]!.id;
  timeline.updateEffect(right.id, hlId, colorHighlight, { color: "#ff00ff" });
  timeline.updateEffectSpan(right.id, hlId, [500, 1000]);
  assert.equal(resolveEffectColorAtTime(right.effects, 250, 1500), 0x606060);
  assert.equal(resolveEffectColorAtTime(right.effects, 750, 1500), 0xff00ff);
  assert.equal(resolveEffectColorAtTime(right.effects, 1250, 1500), 0xdfdfdf);
  await render(compile());

  // 6. Preview sampling is marked animated and interpolates at sampleAt
  const preview = resolveEffectPreviewPatch(colorGradient);
  assert.equal(preview.animated, true);
  assert.equal(preview.sampleAt, 0.5);
  assert.equal(sampleEffectPreview(preview.patch, 0).color, "#ff4d6d");
  assert.equal(sampleEffectPreview(preview.patch, 1).color, "#38bdf8");
  assert.notEqual(sampleEffectPreview(preview.patch, 0.5).color, "#ff4d6d");
  assert.notEqual(sampleEffectPreview(preview.patch, 0.5).color, "#38bdf8");
});

test("core.color-gradient rejects clips with animated host color keyframes and stays transience-safe with instant text/opacity", async () => {
  const whiteText: TextDanmu = { id: "t_kf", type: "text", content: "初始", color: 0xffffff };
  const conflictCtx = setup(
    [
      track([
        instance("kf_clip", {
          resourceId: "t_kf",
          keyframes: [{ id: "k1", timeMs: 1000, properties: { color: 0xff0000 } }]
        })
      ])
    ],
    [whiteText]
  );
  assert.throws(() => conflictCtx.timeline.attachEffect("kf_clip", colorGradient), /color/);
  assert.throws(() => conflictCtx.timeline.attachEffectToClips(["kf_clip"], colorGradient), /color/);

  // Composing color-gradient with fade-in and instant content keyframe stays transience-safe in bas.js
  const transienceCtx = setup(
    [
      track([
        instance("tr", {
          resourceId: "t_kf",
          startTime: 0,
          duration: 2000,
          keyframes: [{ id: "k_txt", timeMs: 1000, properties: { content: "切换" }, interpolation: "step" }]
        })
      ])
    ],
    [whiteText]
  );
  transienceCtx.timeline.attachEffect("tr", fade);
  transienceCtx.timeline.attachEffect("tr", colorGradient);
  const warnings: string[] = [];
  const bas = compileTimelineToBas(transienceCtx.timeline.rootTracks, transienceCtx.danmu.danmus, {
    onDiagnostic: diag => {
      if (diag.severity === "warning" && diag.code) warnings.push(diag.code);
    }
  });
  assert.deepEqual(warnings, []);
  await render(bas);
});

test("core.color-gradient restores button defStyle.textColor after partial span and merges overlapping gradients cleanly", async () => {
  const btnRes: AnyDanmu = { id: "b_style", type: "button", text: "按钮", textColor: 0x112233 };
  const btnStylePlugin = defineEffect({
    id: "test.button-text-color",
    apiVersion: 2,
    version: "1.0.0",
    category: "style",
    title: { "zh-CN": "按钮字色", en: "Button text color", ja: "ボタン文字色" },
    targets: ["button"],
    params: {},
    build: () => ({ defStyle: { textColor: 0xabcdef } })
  });
  const ctx = setup([track([instance("gb", { resourceId: "b_style", startTime: 0, duration: 2000 })])], [btnRes]);

  ctx.timeline.attachEffect("gb", btnStylePlugin);
  const grad1 = ctx.timeline.attachEffect("gb", colorGradient);
  ctx.timeline.updateEffect("gb", grad1, colorGradient, {
    startColor: "#000000",
    endColor: "#ffffff",
    mode: "once"
  });
  ctx.timeline.updateEffectSpan("gb", grad1, [500, 1500]);

  const previewBefore = getEffectiveDanmuAtTime(btnRes, ctx.get("gb"), 200);
  const previewAfter = getEffectiveDanmuAtTime(btnRes, ctx.get("gb"), 1800);
  assert.equal(previewBefore.type === "button" ? previewBefore.textColor : undefined, 0xabcdef);
  assert.equal(previewAfter.type === "button" ? previewAfter.textColor : undefined, 0xabcdef);

  const graph = await render(ctx.compile());
  const btnDef = graph.defs.find(d => d.name === "obj_gb")!;
  assert.equal(btnDef.attrs.textColor, 0xabcdef);
  const colorSegs = graph.def2set.obj_gb!.filter(s => s.valueEnd.color !== undefined);
  assert.equal(new Set(colorSegs.map(s => s.group)).size, 1);
  assert.equal(colorSegs[0]!.valueEnd.color, 0x000000);
  assert.equal(colorSegs[colorSegs.length - 1]!.delay, 1.5);
  assert.equal(colorSegs[colorSegs.length - 1]!.duration, 0);
  assert.equal(colorSegs[colorSegs.length - 1]!.valueEnd.color, 0xabcdef);

  // Overlapping second color-gradient must merge into a single serial color chain without bas.js conflict
  const grad2 = ctx.timeline.attachEffect("gb", colorGradient);
  ctx.timeline.updateEffect("gb", grad2, colorGradient, {
    startColor: "#ff0000",
    endColor: "#00ff00",
    mode: "once"
  });
  ctx.timeline.updateEffectSpan("gb", grad2, [1000, 1800]);
  const overlapGraph = await render(ctx.compile());
  const overlapSegs = overlapGraph.def2set.obj_gb!.filter(s => s.valueEnd.color !== undefined);
  assert.equal(new Set(overlapSegs.map(s => s.group)).size, 1);
  assert.equal(overlapSegs[overlapSegs.length - 1]!.valueEnd.color, 0xabcdef);
});

function sampleTransformChannel(parsed: Parsed, name: string, key: "x" | "y" | "scale" | "rotateZ", time: number) {
  const def = parsed.defs.find(entry => entry.name === name);
  const rawDefault = def?.attrs[key];
  let value = rawDefault !== undefined ? numeric(rawDefault) : key === "scale" ? 1 : 0;
  const transformKeys = ["x", "y", "scale", "rotateX", "rotateY", "rotateZ"];
  const allTransformSegs = parsed.def2set[name]!.filter(s =>
    transformKeys.some(k => s.valueEnd[k] !== undefined)
  );
  // 同一时间段内不允许多个不同 group 并发修改 transform 通道。
  assert.ok(new Set(allTransformSegs.map(s => s.group)).size <= 1, `transform channel conflict on ${name}`);

  const segments = parsed.def2set[name]!.filter(s => s.valueEnd[key] !== undefined);
  for (const s of segments) {
    if (time < s.delay) break;
    const to = numeric(s.valueEnd[key]);
    if (s.duration > 0 && time < s.delay + s.duration) {
      const from = s.valueStart?.[key] !== undefined ? numeric(s.valueStart[key]) : value;
      return from + ((to - from) * (time - s.delay)) / s.duration;
    }
    value = to;
  }
  return value;
}

test("transformDelta enforces BAS target capability boundaries, previews, compiles with host keyframes, and survives split/trim/3D camera", async () => {
  const slidePatch = {
    transformDelta: {
      dx: [
        { at: 0, value: -20 },
        { at: 0.5, value: 0 },
        { at: 1, value: 0 }
      ]
    }
  };
  const scalePatch = {
    transformDelta: {
      scaleFactor: [
        { at: 0, value: 0.5 },
        { at: 0.5, value: 1.2 },
        { at: 1, value: 1 }
      ]
    }
  };
  const rotatePatch = {
    transformDelta: {
      rotateZ: [
        { at: 0, value: -15 },
        { at: 1, value: 0 }
      ]
    }
  };

  const slidePlugin = defineEffect({
    id: "test.td-slide",
    apiVersion: 2,
    version: "1.0.0",
    targets: ["text", "button", "path"],
    title: "td-slide",
    params: {},
    build: () => slidePatch as never
  });
  const scalePlugin = defineEffect({
    id: "test.td-scale",
    apiVersion: 2,
    version: "1.0.0",
    targets: ["text", "button", "path"],
    title: "td-scale",
    params: {},
    build: () => scalePatch as never
  });
  const rotatePlugin = defineEffect({
    id: "test.td-rotate",
    apiVersion: 2,
    version: "1.0.0",
    targets: ["text", "button", "path"],
    title: "td-rotate",
    params: {},
    build: () => rotatePatch as never
  });

  const { timeline, get, compile } = setup(
    [
      track([
        instance("txt", {
          startTime: 1000,
          duration: 2000,
          overrides: { x: "50%", y: "80%", scale: 2 },
          keyframes: [
            { id: "kf_x", timeMs: 2000, properties: { x: "70%" } },
            { id: "kf_c", timeMs: 1000, properties: { content: "变化" }, interpolation: "step" }
          ]
        }),
        instance("btn", { resourceId: "btn_res", startTime: 0, duration: 2000, overrides: { x: "30%", scale: 1.5 } }),
        instance("pth", { resourceId: "pth_res", startTime: 0, duration: 2000, overrides: { x: "40%" } })
      ])
    ],
    [
      resource,
      { id: "btn_res", type: "button", text: "按钮" },
      { id: "pth_res", type: "path", d: "M0 0 L10 10" }
    ]
  );

  // 1. 能力边界校验：button / path 严禁传入 scaleFactor 或 rotateZ，但允许 dx / dy
  assert.throws(() => timeline.attachEffect("btn", scalePlugin));
  assert.throws(() => timeline.attachEffect("pth", scalePlugin));
  assert.throws(() => timeline.attachEffect("btn", rotatePlugin));
  assert.throws(() => timeline.attachEffect("pth", rotatePlugin));

  const txtSlideId = timeline.attachEffect("txt", slidePlugin);
  timeline.attachEffect("txt", scalePlugin);
  timeline.attachEffect("btn", slidePlugin);
  timeline.attachEffect("pth", slidePlugin);

  // 允许局部 span（isDynamicEffect 为 true）
  timeline.updateEffectSpan("pth", get("pth").effects![0]!.id, [500, 1500]);
  assert.deepEqual(get("pth").effects![0]!.span, [500, 1500]);

  // 2. 实时预览求值与宿主关键帧叠加一致
  const txtClip = get("txt");
  const effStart = getEffectiveDanmuAtTime(resource, txtClip, 1000);
  assert.equal(effStart.x, "30%"); // 50% + (-20%)
  close(effStart.scale ?? 1, 1); // 2 * 0.5
  const effMid = getEffectiveDanmuAtTime(resource, txtClip, 1500);
  assert.equal(effMid.x, "40%"); // host 50% (held before kf_c at 1000ms) + (-10%)
  close(effMid.scale ?? 1, 1.7); // host 2 * 0.85
  const effDone = getEffectiveDanmuAtTime(resource, txtClip, 2000);
  assert.equal(effDone.x, "50%"); // host 50% + 0%
  close(effDone.scale ?? 1, 2.4); // host 2 * 1.2

  // 3. 编译产物经真实 public/bas.js 解析通过，无 transform 通道冲突，且 button 静态 scale=1.5 走 _scale 支架
  const script = compile();
  assert.match(script, /def text obj_btn_scale/);
  const graph = await render(script);
  close(sampleTransformChannel(graph, "obj_txt", "x", 1.0), 30);
  close(sampleTransformChannel(graph, "obj_txt", "x", 1.5), 40);
  close(sampleTransformChannel(graph, "obj_txt", "x", 2.0), 50);
  close(sampleTransformChannel(graph, "obj_txt", "x", 3.0), 70);
  close(sampleTransformChannel(graph, "obj_txt", "scale", 1.0), 1);
  close(sampleTransformChannel(graph, "obj_txt", "scale", 2.0), 2.4);
  close(sampleTransformChannel(graph, "obj_txt", "scale", 3.0), 2);
  close(sampleTransformChannel(graph, "obj_btn_scale", "x", 0.0), 10);
  close(sampleTransformChannel(graph, "obj_btn_scale", "x", 1.0), 30);
  close(sampleTransformChannel(graph, "obj_pth", "x", 0.25), 40);
  close(sampleTransformChannel(graph, "obj_pth", "x", 0.5), 20);
  close(sampleTransformChannel(graph, "obj_pth", "x", 1.0), 40);

  // 4. 拆分与裁剪保真
  const right = timeline.splitClip("txt", 1500);
  assert.ok(right?.kind === "resource");
  assert.deepEqual(get("txt").effects![0]!.range, [0, 0.25]);
  assert.deepEqual(right.effects![0]!.range, [0.25, 1]);
  assert.equal(getEffectiveDanmuAtTime(resource, right, 1500).x, "40%");
  const splitGraph = await render(compile());
  close(sampleTransformChannel(splitGraph, basNameForClip(right.id), "x", 1.5), 40);
  close(sampleTransformChannel(splitGraph, basNameForClip(right.id), "x", 2.0), 50);

  timeline.removeEffect("txt", txtSlideId);

  // 5. 开启 threeD 摄像机后烘焙与预览一致且 parseBas 通过
  const camCtx = setup(
    [
      {
        id: "t_cam",
        name: "t_cam",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          instance("cam_txt", {
            startTime: 0,
            duration: 2000,
            threeD: true,
            z: 20,
            overrides: { x: "50%", y: "50%" }
          })
        ],
        subTracks: [
          {
            id: "sub_cam",
            kind: "camera",
            name: "cam",
            visible: true,
            locked: false,
            clips: [
              {
                id: "cam1",
                kind: "camera",
                trackId: "sub_cam",
                name: "cam1",
                startTime: 0,
                duration: 2000,
                cameraModel: "one-node",
                scope: "track",
                camera: { camX: 10, camY: 0, camZ: 0, rotateX: 0, rotateY: 0, rotateZ: 0, fov: 55 },
                keyframes: []
              }
            ]
          }
        ]
      }
    ],
    [resource]
  );
  camCtx.timeline.attachEffect("cam_txt", slidePlugin);
  const camScript = camCtx.compile();
  const camGraph = await render(camScript);
  const projectedStart = sampleTransformChannel(camGraph, "obj_cam_txt", "x", 0);
  const projectedEnd = sampleTransformChannel(camGraph, "obj_cam_txt", "x", 1.0);
  assert.ok(projectedStart < projectedEnd, "3D camera baked slide-in must advance screen x");
});

test("core.slide-in, core.pop-in, and core.shake compile via bas.js, compose with fade-in and eased host keyframes, and preview accurately", async () => {
  assert.equal(slideIn.id, "core.slide-in");
  assert.deepEqual(slideIn.targets, ["text", "button", "path"]);
  assert.equal(popIn.id, "core.pop-in");
  assert.deepEqual(popIn.targets, ["text"]);
  assert.equal(shake.id, "core.shake");
  assert.deepEqual(shake.targets, ["text", "button", "path"]);

  const { timeline, get, compile } = setup(
    [
      track([
        instance("hero", {
          startTime: 500,
          duration: 2000,
          overrides: { x: "50%", y: "60%", scale: 1.5, rotateZ: 10 },
          keyframes: [{ id: "kf_ease", timeMs: 2000, properties: { y: "40%" }, easing: "ease-out" }]
        }),
        instance("btn", { resourceId: "btn_res", startTime: 0, duration: 2000, overrides: { x: "20%", y: "70%" } }),
        instance("pth", { resourceId: "pth_res", startTime: 0, duration: 2000, overrides: { x: "80%", y: "50%" } })
      ])
    ],
    [
      resource,
      { id: "btn_res", type: "button", text: "点击" },
      { id: "pth_res", type: "path", d: "M0 0 L20 20" }
    ]
  );

  // Batch attach core.slide-in across all 3 selected types (text + button + path)
  const batchRes = timeline.attachEffectToClips(["hero", "btn", "pth"], slideIn);
  assert.equal(batchRes.attached.length, 3);
  assert.equal(batchRes.skippedCount, 0);

  // Invalid select option rejected atomically
  const slideFxId = batchRes.attached[0]!.effectId;
  assert.throws(() => timeline.updateEffect("hero", slideFxId, slideIn, { direction: "diagonal", distance: 16, percent: 30 }));
  timeline.updateEffect("hero", slideFxId, slideIn, { direction: "top", distance: 20, percent: 50 });

  // Stack pop-in + fade on hero, shake on btn (partial span) and pth
  timeline.attachEffect("hero", popIn);
  timeline.attachEffect("hero", fade);
  const shakeBtnId = timeline.attachEffect("btn", shake);
  timeline.updateEffectSpan("btn", shakeBtnId, [400, 1400]);
  timeline.attachEffect("pth", shake);

  // pop-in rejects button/path at store boundary
  assert.throws(() => timeline.attachEffect("btn", popIn));
  assert.throws(() => timeline.attachEffect("pth", popIn));

  const heroClip = get("hero");
  const heroAtStart = getEffectiveDanmuAtTime(resource, heroClip, 500);
  // top slide-in starts at y - 20% = 40%, pop-in starts at 1.5 * 0.2 = 0.3
  assert.equal(heroAtStart.y, "40%");
  close(heroAtStart.scale ?? 1, 0.3);

  const script = compile();
  const graph = await render(script);
  close(sampleTransformChannel(graph, "obj_hero", "y", 0.5), 40);
  close(sampleTransformChannel(graph, "obj_hero", "scale", 0.5), 0.3);
  // After slide-in + pop-in settle (t = 1.5s -> local 1.0s), scale settles to host 1.5 and continues eased y to 40%
  close(sampleTransformChannel(graph, "obj_hero", "scale", 1.5), 1.5);
  close(sampleTransformChannel(graph, "obj_hero", "y", 2.5), 40);
  close(sample(graph, "obj_hero", 0.75), 0.5);

  // Shake with both amplitudes 0 stays valid
  timeline.updateEffect("btn", shakeBtnId, shake, { amplitudeX: 0, amplitudeY: 0, cycles: 4, decay: 0.5 });
  await render(compile());

  // Preview metadata marks all three plugins as animated and produces transform deltas
  for (const plugin of [slideIn, popIn, shake]) {
    const meta = resolveEffectPreviewPatch(plugin);
    assert.equal(meta.animated, true);
    const previewSample = sampleEffectPreview(meta.patch, meta.sampleAt);
    assert.ok(
      previewSample.dx !== undefined ||
        previewSample.dy !== undefined ||
        previewSample.scaleFactor !== undefined
    );
  }
});

test("transformDelta preserves host step+linear keyframes, steps(...) easing, and 4-chain transience composition", async () => {
  // 1. step keyframe followed by linear keyframe must never snap back to stale step value after linear segment ends
  const stepLinearCtx = setup(
    [
      track([
        instance("sl", {
          startTime: 0,
          duration: 3000,
          overrides: { x: "10%", y: "50%" },
          keyframes: [
            { id: "k_step", timeMs: 1000, properties: { x: "50%" }, interpolation: "step" },
            { id: "k_lin", timeMs: 2000, properties: { x: "80%" }, interpolation: "linear" }
          ]
        })
      ])
    ],
    [resource]
  );
  const shakeId = stepLinearCtx.timeline.attachEffect("sl", shake);
  stepLinearCtx.timeline.updateEffect("sl", shakeId, shake, { amplitudeX: 0, amplitudeY: 5, cycles: 2, decay: 0.5 });
  const slGraph = await render(stepLinearCtx.compile());
  close(sampleTransformChannel(slGraph, "obj_sl", "x", 0.5), 10);
  close(sampleTransformChannel(slGraph, "obj_sl", "x", 1.5), 65);
  close(sampleTransformChannel(slGraph, "obj_sl", "x", 2.0), 80);
  close(sampleTransformChannel(slGraph, "obj_sl", "x", 2.5), 80);

  // 2. Host steps(2, end) and steps(2, start) must stay discrete plateaus instead of linear ramps
  const stepsCtx = setup(
    [
      track([
        instance("st_end", {
          startTime: 0,
          duration: 2000,
          overrides: { x: "10%", y: "50%" },
          keyframes: [{ id: "ks1", timeMs: 2000, properties: { x: "50%" }, easing: "steps(2, end)" }]
        }),
        instance("st_start", {
          startTime: 0,
          duration: 2000,
          overrides: { x: "10%", y: "50%" },
          keyframes: [{ id: "ks2", timeMs: 2000, properties: { x: "50%" }, easing: "steps(2, start)" }]
        })
      ])
    ],
    [resource]
  );
  const popEndId = stepsCtx.timeline.attachEffect("st_end", popIn);
  stepsCtx.timeline.updateEffectSpan("st_end", popEndId, [0, 400]);
  const popStartId = stepsCtx.timeline.attachEffect("st_start", popIn);
  stepsCtx.timeline.updateEffectSpan("st_start", popStartId, [0, 400]);

  const stGraph = await render(stepsCtx.compile());
  // steps(2, end): holds 10% on [0, 1.0s), jumps to 30% at 1.0s, holds 30% on [1.0s, 2.0s), jumps to 50% at 2.0s
  close(sampleTransformChannel(stGraph, "obj_st_end", "x", 0.5), 10);
  close(sampleTransformChannel(stGraph, "obj_st_end", "x", 0.9), 10);
  close(sampleTransformChannel(stGraph, "obj_st_end", "x", 1.0), 30);
  close(sampleTransformChannel(stGraph, "obj_st_end", "x", 1.5), 30);
  close(sampleTransformChannel(stGraph, "obj_st_end", "x", 2.0), 50);

  // steps(2, start): jumps immediately to 30% at 0s, holds 30% on [0, 1.0s), jumps to 50% at 1.0s
  close(sampleTransformChannel(stGraph, "obj_st_start", "x", 0.5), 30);
  close(sampleTransformChannel(stGraph, "obj_st_start", "x", 0.9), 30);
  close(sampleTransformChannel(stGraph, "obj_st_start", "x", 1.0), 50);
  close(sampleTransformChannel(stGraph, "obj_st_start", "x", 1.5), 50);

  // 3. Overlapping slide-in + pop-in + shake + fade + color-highlight + instant content compiles with zero warnings
  const fullCtx = setup(
    [
      track([
        instance("combo", {
          startTime: 250,
          duration: 2000,
          overrides: { x: "50%", y: "50%", scale: 1.5 },
          keyframes: [
            { id: "k_txt", timeMs: 350, properties: { content: "切换文本" }, interpolation: "step" },
            { id: "k_pos", timeMs: 1600, properties: { x: "75%", rotateZ: 25 }, easing: "ease-in-out" }
          ]
        })
      ])
    ],
    [resource]
  );
  fullCtx.timeline.attachEffect("combo", slideIn);
  fullCtx.timeline.attachEffect("combo", popIn);
  const comboShake = fullCtx.timeline.attachEffect("combo", shake);
  fullCtx.timeline.updateEffectSpan("combo", comboShake, [200, 1800]);
  fullCtx.timeline.attachEffect("combo", fade);
  const comboColor = fullCtx.timeline.attachEffect("combo", colorHighlight);
  fullCtx.timeline.updateEffectSpan("combo", comboColor, [300, 1200]);

  const warnings: string[] = [];
  const comboBas = compileTimelineToBas(fullCtx.timeline.rootTracks, fullCtx.danmu.danmus, {
    onDiagnostic: diag => {
      if (diag.severity === "warning" && diag.code) warnings.push(diag.code);
    }
  });
  assert.deepEqual(warnings, []);
  await render(comboBas);

  // 4. 3D clip with static camera + steps(2, end) + slide-in preserves crisp step hold/jump
  const camStepsCtx = setup(
    [
      {
        id: "t_cam_steps",
        name: "t_cam_steps",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          instance("cs", {
            startTime: 0,
            duration: 2000,
            threeD: true,
            z: 0,
            overrides: { x: "10%", y: "50%" },
            keyframes: [{ id: "kcs", timeMs: 2000, properties: { x: "50%" }, easing: "steps(2, end)" }]
          })
        ]
      }
    ],
    [resource]
  );
  const csSlideId = camStepsCtx.timeline.attachEffect("cs", slideIn);
  camStepsCtx.timeline.updateEffectSpan("cs", csSlideId, [0, 400]);
  const csGraph = await render(camStepsCtx.compile());
  close(sampleTransformChannel(csGraph, "obj_cs", "x", 0.5), 10);
  close(sampleTransformChannel(csGraph, "obj_cs", "x", 0.99), 10);
  close(sampleTransformChannel(csGraph, "obj_cs", "x", 1.0), 30);
  close(sampleTransformChannel(csGraph, "obj_cs", "x", 1.5), 30);
});

test("cross-PR integration: core.typewriter + core.color-gradient + core.slide-in + core.fade-in compose cleanly in 2D and 3D camera with 0 warnings", async () => {
  const textRes: TextDanmu = {
    id: "txt_combo",
    type: "text",
    content: "ABCD",
    x: "25%",
    y: "45%",
    color: 0xffffff,
    opacity: 1,
    duration: 3000
  };

  // 1. 2D clip combining all 4 dynamic effect channels (typewriter + colorStops + transformDelta + opacityLimit)
  const ctx2d = setup(
    [track([instance("combo_2d", { resourceId: textRes.id, startTime: 200, duration: 2400 })])],
    [textRes]
  );
  const tw2d = ctx2d.timeline.attachEffect("combo_2d", typewriter);
  ctx2d.timeline.updateEffectSpan("combo_2d", tw2d, [0, 1600]);
  const grad2d = ctx2d.timeline.attachEffect("combo_2d", colorGradient);
  ctx2d.timeline.updateEffectSpan("combo_2d", grad2d, [200, 2000]);
  const slide2d = ctx2d.timeline.attachEffect("combo_2d", slideIn);
  ctx2d.timeline.updateEffectSpan("combo_2d", slide2d, [0, 800]);
  const fade2d = ctx2d.timeline.attachEffect("combo_2d", fade);
  ctx2d.timeline.updateEffectSpan("combo_2d", fade2d, [0, 600]);

  const warnings2d: string[] = [];
  const bas2d = compileTimelineToBas(ctx2d.timeline.rootTracks, ctx2d.danmu.danmus, {
    onDiagnostic: diag => {
      if (diag.severity === "warning" && diag.code) warnings2d.push(diag.code);
    }
  });
  assert.deepEqual(warnings2d, []);
  const parsed2d = parseBas(bas2d);
  assert.ok(parsed2d.defs.some(d => d.name === "obj_combo_2d"));
  const graph2d = await render(bas2d);
  assert.ok(graph2d.def2set.obj_combo_2d && graph2d.def2set.obj_combo_2d.length > 0);
  // Preview agrees on combined channels at mid-progress
  const preview2d = getEffectiveDanmuAtTime(textRes, ctx2d.get("combo_2d"), 700);
  assert.equal(preview2d.type, "text");
  assert.ok(preview2d.type === "text" && preview2d.content && preview2d.content.length > 0);

  // 2. 3D camera clip combining all 4 dynamic effects + eased camera track
  const camTrack: TimelineTrack = {
    id: "t_combo_3d",
    name: "t_combo_3d",
    type: "danmu",
    visible: true,
    locked: false,
    clips: [
      instance("combo_3d", {
        resourceId: textRes.id,
        startTime: 0,
        duration: 2400,
        threeD: true,
        z: 20
      })
    ],
    subTracks: [
      {
        id: "t_combo_cam",
        kind: "camera",
        name: "Camera",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          {
            kind: "camera",
            id: "cam_combo",
            name: "Cam",
            trackId: "t_combo_cam",
            startTime: 0,
            duration: 2400,
            cameraModel: "one-node",
            scope: "track",
            camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: -20 },
            keyframes: [
              {
                id: "ck_combo_1",
                timeMs: 2400,
                properties: { camZ: 20, rotateY: 12 },
                interpolation: "linear",
                easing: "ease-out"
              }
            ]
          }
        ]
      }
    ]
  };
  const ctx3d = setup([camTrack], [textRes]);
  const tw3d = ctx3d.timeline.attachEffect("combo_3d", typewriter);
  ctx3d.timeline.updateEffectSpan("combo_3d", tw3d, [0, 1600]);
  const grad3d = ctx3d.timeline.attachEffect("combo_3d", colorGradient);
  ctx3d.timeline.updateEffectSpan("combo_3d", grad3d, [200, 2000]);
  const slide3d = ctx3d.timeline.attachEffect("combo_3d", slideIn);
  ctx3d.timeline.updateEffectSpan("combo_3d", slide3d, [0, 800]);
  const fade3d = ctx3d.timeline.attachEffect("combo_3d", fade);
  ctx3d.timeline.updateEffectSpan("combo_3d", fade3d, [0, 600]);

  const warnings3d: string[] = [];
  const bas3d = compileTimelineToBas(ctx3d.timeline.rootTracks, ctx3d.danmu.danmus, {
    onDiagnostic: diag => {
      if (diag.severity === "warning" && diag.code) warnings3d.push(diag.code);
    }
  });
  assert.deepEqual(warnings3d, []);
  const parsed3d = parseBas(bas3d);
  assert.ok(parsed3d.defs.some(d => d.name === "obj_combo_3d"));
  const graph3d = await render(bas3d);
  assert.ok(graph3d.def2set.obj_combo_3d && graph3d.def2set.obj_combo_3d.length > 0);
});

test("timeline effect subtrack never overlaps multiple effects, prioritizes last added effect, and follows explicit selection", () => {
  const { timeline } = setup([track([instance("a"), instance("b", { startTime: 3000 })])]);

  // 1. 添加首个特效「呼吸闪烁」，再添加「色彩渐变」：优先展示最后添加的「色彩渐变」
  const pulseId = timeline.attachEffect("a", pulseBlink);
  assert.equal(timeline.editingEffect?.effect.id, pulseId);
  timeline.setEditingEffect("a", pulseId);

  const gradId = timeline.attachEffect("a", colorGradient);
  assert.equal(timeline.editingEffect?.effect.id, gradId);

  const store = timeline as unknown as {
    getVisibleClipEffects?: (t: TimelineTrack, c: TimelineClip) => EffectInstance[];
    selectClipEffect?: (clipId: string, effectId: string) => void;
    isClipEffectActive?: (clipId: string, effectId: string) => boolean;
  };
  assert.equal(typeof store.getVisibleClipEffects, "function");
  assert.equal(typeof store.selectClipEffect, "function");
  assert.equal(typeof store.isClipEffectActive, "function");

  const t0 = timeline.tracks[0]!;
  const clipA = () => timeline.tracks[0]!.clips[0]!;
  const clipB = () => timeline.tracks[0]!.clips[1]!;

  // 同一片段存在 2 个特效时，可见列表严格只返回最后添加的 1 个（绝不重叠）
  assert.deepEqual(
    store.getVisibleClipEffects!(t0, clipA()).map(fx => fx.id),
    [gradId]
  );
  assert.equal(store.isClipEffectActive!("a", gradId), true);
  assert.equal(store.isClipEffectActive!("a", pulseId), false);

  // 2. 在「片段特效」中显式选择旧特效或静态特效（如粗描边样式）时，立即单选切换
  store.selectClipEffect!("a", pulseId);
  assert.deepEqual(
    store.getVisibleClipEffects!(t0, clipA()).map(fx => fx.id),
    [pulseId]
  );

  const outlineId = timeline.attachEffect("a", textOutline);
  assert.equal(timeline.editingEffect, null);
  assert.deepEqual(
    store.getVisibleClipEffects!(t0, clipA()).map(fx => fx.id),
    [outlineId]
  );

  store.selectClipEffect!("a", gradId);
  assert.deepEqual(
    store.getVisibleClipEffects!(t0, clipA()).map(fx => fx.id),
    [gradId]
  );

  // 3. 删除当前选中的特效后，回退到剩余列表中最后添加的特效
  timeline.removeEffect("a", outlineId);
  timeline.removeEffect("a", gradId);
  assert.deepEqual(
    store.getVisibleClipEffects!(t0, clipA()).map(fx => fx.id),
    [pulseId]
  );

  // 4. 打开含多特效的已保存工程（无运行时选中记忆）时，默认展示最后添加的特效而非首个
  const secondId = timeline.attachEffect("a", colorGradient);
  const rawTracks = JSON.parse(JSON.stringify(timeline.rootTracks)) as TimelineTrack[];
  timeline.loadTimeline(rawTracks);
  assert.deepEqual(
    store.getVisibleClipEffects!(timeline.tracks[0]!, clipA()).map(fx => fx.id),
    [secondId]
  );

  // 5. 同轨另一片段添加/切换选中时，轨道内依然只展示单个激活片段的单个特效
  const clipBFxId = timeline.attachEffect("b", fade);
  assert.deepEqual(store.getVisibleClipEffects!(timeline.tracks[0]!, clipA()), []);
  assert.deepEqual(
    store.getVisibleClipEffects!(timeline.tracks[0]!, clipB()).map(fx => fx.id),
    [clipBFxId]
  );
  timeline.setSelectedClip("a");
  assert.deepEqual(
    store.getVisibleClipEffects!(timeline.tracks[0]!, clipA()).map(fx => fx.id),
    [secondId]
  );
  assert.deepEqual(store.getVisibleClipEffects!(timeline.tracks[0]!, clipB()), []);

  // 6. 模板守卫：「特效 (E)」子轨道与胶片条叠层必须同源走 getVisibleClipEffects，禁止裸遍历 clip.effects 导致重叠
  const timelinePanelSource = readFileSync(
    new URL("../src/components/editor/TimelinePanel.vue", import.meta.url),
    "utf8"
  );
  const effectsChannelStart = timelinePanelSource.indexOf("<!-- Effects Timeline Channel Lane (E)");
  const effectsChannelEnd = timelinePanelSource.indexOf("<!-- 底部占位 -->");
  assert.ok(effectsChannelStart > 0 && effectsChannelEnd > effectsChannelStart);
  const effectsChannelBlock = timelinePanelSource.slice(effectsChannelStart, effectsChannelEnd);
  assert.ok(effectsChannelBlock.includes('v-for="effect in getVisibleClipEffects(track, clip)"'));
  assert.ok(!effectsChannelBlock.includes('v-for="effect in clip.effects'));
});
