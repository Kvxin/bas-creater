import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import typewriterPlugin from "../src/effects/plugins/typewriter";
import fadeInPlugin from "../src/effects/plugins/fade-in";
import fadeOutPlugin from "../src/effects/plugins/fade-out";
import colorHighlightPlugin from "../src/effects/plugins/color-highlight";
import { convertParsedBas } from "../src/core/basImport";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import {
  assertPlugin,
  buildInstance,
  buildTypewriterSteps,
  defaultEffectParams,
  defineEffect,
  effectTypewriterSegments,
  evaluateTypewriterAtProgress,
  isDynamicEffect,
  matchesEffect,
  resolveEffectPreviewPatch,
  sampleEffectPreview,
  splitGraphemes,
  validateEffectParams,
  validatePatch
} from "../src/core/effects";
import { compileClipToBas, compileTimelineToBas, type BasDiagnostic } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { AnyDanmu, ButtonDanmu, PathDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { parseBas } from "./helpers/basParser";

type BasValue = { value: number } | number | string;
type BasSegment = {
  delay: number;
  duration: number;
  valueStart?: Record<string, BasValue>;
  valueEnd: Record<string, BasValue>;
  group: number;
};
interface ParsedPretreated {
  defs: { name: string; type: string; attrs: Record<string, BasValue> }[];
  sets: unknown[];
  def2set: Record<string, BasSegment[]>;
}
interface BasEngine {
  workerDisabled: boolean;
  parse(args: {
    danmaku: { text: string };
    success: (result: ParsedPretreated) => void;
    error: (message: string) => void;
  }): void;
  pretreatDanmaku(result: ParsedPretreated): void;
}

const noopElement = () => ({ setAttribute() {}, appendChild() {}, removeChild() {}, childNodes: [] });
const basWindow = {} as { BasDanmaku: new (options: object) => BasEngine };
runInNewContext(readFileSync(new URL("../public/bas.js", import.meta.url), "utf8"), {
  window: basWindow,
  document: {
    createElement: noopElement,
    querySelector: noopElement,
    getElementById: noopElement,
    createTextNode: noopElement
  },
  console,
  navigator: { userAgent: "" },
  Worker: undefined,
  setTimeout,
  clearTimeout
});

async function parseAndPretreat(script: string): Promise<ParsedPretreated> {
  const engine = new basWindow.BasDanmaku({ container: noopElement(), timeSyncFunc: () => 0 });
  engine.workerDisabled = true;
  const parsed = await new Promise<ParsedPretreated>((success, error) =>
    engine.parse({ danmaku: { text: script }, success, error })
  );
  engine.pretreatDanmaku(parsed);
  return parsed;
}

function simulateTransienceContent(
  parsed: ParsedPretreated,
  name: string,
  field: "content" | "text",
  tieBreak: "forward" | "reverse"
): Array<{ timeSec: number; value: unknown }> {
  const def = parsed.defs.find(entry => entry.name === name);
  const segments = parsed.def2set[name] ?? [];
  const events: Array<{ timeSec: number; value: unknown }> = [];
  let current = def?.attrs[field];
  events.push({ timeSec: 0, value: current });

  const inspect = (seg: BasSegment | undefined, timeSec: number) => {
    if (!seg?.valueEnd) return;
    if (seg.valueEnd[field] && seg.valueEnd[field] !== current) {
      current = seg.valueEnd[field];
      events.push({ timeSec, value: current });
    }
  };

  let endProgress = 0;
  inspect(segments[0], 0);
  const completions = segments.map((seg, index) => ({
    index,
    endSec: Number((seg.delay + seg.duration).toFixed(6))
  }));
  completions.sort((a, b) => {
    if (Math.abs(a.endSec - b.endSec) > 1e-6) return a.endSec - b.endSec;
    return tieBreak === "forward" ? a.index - b.index : b.index - a.index;
  });
  for (const item of completions) {
    endProgress += 1;
    inspect(segments[endProgress], item.endSec);
  }
  return events;
}

const makeTrack = (clips: TimelineClip[], id = "track"): TimelineTrack => ({
  id,
  name: id,
  visible: true,
  locked: false,
  type: "danmu",
  clips
});

test("splitGraphemes, buildTypewriterSteps, and select/typewriter validation uphold BAS non-empty invariants", () => {
  assert.deepEqual(splitGraphemes("你好👋\nBAS"), ["你", "好", "👋", "\n", "B", "A", "S"]);
  assert.deepEqual(splitGraphemes("👨‍👩‍👧‍👦!"), ["👨‍👩‍👧‍👦", "!"]);
  assert.deepEqual(splitGraphemes(""), []);

  // Reveal and erase never emit empty string "" (which public/bas.js transience silently skips)
  assert.deepEqual(buildTypewriterSteps("ABC", "reveal"), ["A", "AB", "ABC"]);
  assert.deepEqual(buildTypewriterSteps("ABC", "reveal", "_"), ["_", "A_", "AB_", "ABC"]);
  assert.deepEqual(buildTypewriterSteps("ABC", "erase"), ["ABC", "AB", "A"]);
  assert.deepEqual(buildTypewriterSteps("ABC", "erase", "|"), ["ABC", "AB|", "A|", "|"]);
  assert.deepEqual(buildTypewriterSteps("X", "reveal", "_"), ["_", "X"]);
  assert.deepEqual(buildTypewriterSteps("", "reveal", "_"), []);

  // Plugin schema & select parameter validation
  assert.doesNotThrow(() => assertPlugin(typewriterPlugin));
  assert.equal(typewriterPlugin.id, "core.typewriter");
  assert.equal(typewriterPlugin.category, "animation");
  assert.deepEqual(typewriterPlugin.targets, ["text", "button"]);
  assert.throws(() => validateEffectParams(typewriterPlugin, { mode: "bogus", percent: 60, cursor: "" }));
  assert.throws(() =>
    assertPlugin(
      defineEffect({
        id: "test.bad-select",
        apiVersion: 2,
        version: "1.0.0",
        title: "Bad",
        targets: ["text"],
        params: {
          mode: {
            type: "select",
            label: "Mode",
            default: "missing",
            options: [{ value: "a", label: "A" }]
          }
        },
        build: () => ({ typewriter: { mode: "reveal", start: 0, end: 1 } })
      })
    )
  );

  // Patch validation rejects path targets, reversed range, control chars, or oversized cursor
  assert.throws(() => validatePatch({ typewriter: { mode: "reveal", start: 0, end: 1 } }, "path"));
  assert.throws(() => validatePatch({ typewriter: { mode: "reveal", start: 0.5, end: 0.5 } }, "text"));
  assert.throws(() => validatePatch({ typewriter: { mode: "reveal", start: 0.7, end: 0.2 } }, "text"));
  assert.throws(() => validatePatch({ typewriter: { mode: "reveal", start: 0, end: 1, cursor: "\n" } }, "text"));
  assert.throws(() =>
    validatePatch({ typewriter: { mode: "reveal", start: 0, end: 1, cursor: "x".repeat(17) } }, "text")
  );
  assert.doesNotThrow(() => validatePatch({ typewriter: { mode: "erase", start: 0.4, end: 1, cursor: "▌" } }, "button"));

  // Preview metadata & card sampling
  const preview = resolveEffectPreviewPatch(typewriterPlugin);
  assert.equal(preview.animated, true);
  assert.equal(evaluateTypewriterAtProgress("ABCD", preview.patch.typewriter!, 0), "_");
  assert.equal(sampleEffectPreview(preview.patch, 0.45, "逐字打字机").text, "逐字_");
  assert.equal(sampleEffectPreview(preview.patch, 1, "逐字打字机").text, "逐字打字机");
});

test("core.typewriter drives preview, BAS compilation, span narrowing, stacking, split/trim, and offline replay", async () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  const textRes: TextDanmu = { id: "tw_text", type: "text", content: "你好👋\nBAS" };
  const btnRes: ButtonDanmu = { id: "tw_btn", type: "button", text: "GO!" };
  const pathRes: PathDanmu = { id: "tw_path", type: "path", d: "M0 0 H10 V10 Z" };
  danmu.danmus = [textRes, btnRes, pathRes];

  const textClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_text",
    trackId: "track",
    resourceId: textRes.id,
    startTime: 500,
    duration: 2000,
    keyframes: [{ id: "kf_pos", timeMs: 1600, interpolation: "linear", properties: { x: "60%", y: "40%" } }]
  };
  const btnClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_btn",
    trackId: "track",
    resourceId: btnRes.id,
    startTime: 0,
    duration: 1200
  };
  const pathClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_path",
    trackId: "track",
    resourceId: pathRes.id,
    startTime: 0,
    duration: 1000
  };
  timeline.loadTimeline([makeTrack([textClip, btnClip, pathClip])]);

  // Path clips cannot receive core.typewriter
  assert.throws(() => timeline.attachEffect("c_path", typewriterPlugin));

  // Attach to text clip and customize cursor + percent + partial span
  const fxId = timeline.attachEffect("c_text", typewriterPlugin);
  const getClip = (id: string) =>
    timeline.tracks.flatMap(t => t.clips).find(c => c.id === id) as TimelineResourceClip;
  assert.equal(isDynamicEffect(getClip("c_text").effects![0]!), true);
  timeline.updateEffect("c_text", fxId, typewriterPlugin, { mode: "reveal", percent: 100, cursor: "_" });
  timeline.updateEffectSpan("c_text", fxId, [0, 1200]);

  // Preview evaluation matches segment steps and keeps position interpolation intact
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500).content, "_");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 200).content, "你_");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 500).content, "你好👋_");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 1190).content, "你好👋\nBAS");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 1800).content, "你好👋\nBAS");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 1600).x, "60%");

  // Also stack core.fade-out and core.color-highlight on the same text clip -> zero transience warnings
  const fadeOutId = timeline.attachEffect("c_text", fadeOutPlugin);
  const hlId = timeline.attachEffect("c_text", colorHighlightPlugin);
  timeline.updateEffectSpan("c_text", hlId, [600, 1400]);

  // Attach typewriter (erase mode) to button clip too
  const btnFxId = timeline.attachEffect("c_btn", typewriterPlugin);
  timeline.updateEffect("c_btn", btnFxId, typewriterPlugin, { mode: "erase", percent: 100, cursor: "" });

  const diagnostics: BasDiagnostic[] = [];
  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus, undefined, undefined, {
    onDiagnostic: diag => diagnostics.push(diag)
  });
  assert.equal(
    diagnostics.some(d => d.code === "emptyInstantText" || d.code === "concurrentTransienceOrder"),
    false,
    `Unexpected transience warnings: ${JSON.stringify(diagnostics)}`
  );
  assert.equal(bas.includes('content = ""'), false);
  assert.equal(bas.includes('text = ""'), false);

  const parsed = parseBas(bas);
  assert.equal(parsed.defs.length, 3);
  const pretreated = await parseAndPretreat(bas);
  for (const tieBreak of ["forward", "reverse"] as const) {
    const textEvents = simulateTransienceContent(pretreated, "obj_c_text", "content", tieBreak);
    assert.deepEqual(
      textEvents.map(event => event.value),
      ["_", "你_", "你好_", "你好👋_", "你好👋<br>_", "你好👋<br>B_", "你好👋<br>BA_", "你好👋<br>BAS"]
    );
    const btnEvents = simulateTransienceContent(pretreated, "obj_c_btn", "text", tieBreak);
    assert.deepEqual(
      btnEvents.map(event => event.value),
      ["GO!", "GO", "G"]
    );
  }

  // Stack a second typewriter effect (erase at [1400, 2000]) alongside reveal at [0, 1200]
  const eraseId = timeline.attachEffect("c_text", typewriterPlugin);
  timeline.updateEffect("c_text", eraseId, typewriterPlugin, { mode: "erase", percent: 100, cursor: "" });
  timeline.updateEffectSpan("c_text", eraseId, [1400, 2000]);
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 1300).content, "你好👋\nBAS");
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500 + 1950).content, "你");

  // Clean up stacked effects and test splitClip + offline Schema v7 round-trip
  timeline.removeEffect("c_text", fadeOutId);
  timeline.removeEffect("c_text", hlId);
  timeline.removeEffect("c_text", eraseId);
  timeline.updateEffect("c_text", fxId, typewriterPlugin, { mode: "reveal", percent: 100, cursor: "" });
  timeline.updateEffectSpan("c_text", fxId, [0, 2000]);

  const splitRight = timeline.splitClip("c_text", 1500) as TimelineResourceClip; // 1000ms into 2000ms clip
  assert.ok(splitRight?.kind === "resource");
  assert.deepEqual(getClip("c_text").effects![0]!.range, [0, 0.5]);
  assert.deepEqual(splitRight.effects![0]!.range, [0.5, 1]);
  assert.equal(getEffectiveDanmuAtTime(textRes, getClip("c_text"), 500).content, "你");
  assert.equal(getEffectiveDanmuAtTime(textRes, splitRight, 1500).content, "你好👋\n");
  assert.equal(getEffectiveDanmuAtTime(textRes, splitRight, 2400).content, "你好👋\nBAS");

  // Schema v7 offline replay even when plugin version/id no longer matches
  const serialized = serializeProjectData(
    normalizeProjectData({
      version: PROJECT_VERSION,
      tracks: timeline.rootTracks,
      assets: danmu.danmus.map(item => ({ id: item.id, type: item.type, binId: null, danmu: item })),
      bins: []
    })
  );
  const storedEffect = serialized.tracks[0]!.clips[0]!.effects![0]!;
  storedEffect.pluginId = "uninstalled.typewriter";
  assert.equal(matchesEffect(typewriterPlugin, storedEffect), false);
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(serialized)));
  const reopenedBas = compileTimelineToBas(reopened.tracks, reopened.danmus);
  assert.equal(parseBas(reopenedBas).defs.length, 4);

  // Removing the typewriter effect restores original static text cleanly
  const originalStatic = compileClipToBas(
    { kind: "resource", id: "clean", trackId: "track", resourceId: btnRes.id, startTime: 0, duration: 1200 },
    btnRes
  );
  timeline.removeEffect("c_btn", btnFxId);
  assert.equal(
    compileClipToBas(getClip("c_btn"), btnRes).replace(/obj_c_btn/g, "obj_clean"),
    originalStatic
  );
});

test("core.typewriter blocks conflicting host content/text keyframes, supports batch attach, isolates shared resources, and undoes in one Ctrl+Z", async () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    }
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });

  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const sharedText = danmu.add("text", { content: "共享文本" }) as TextDanmu;
  const t1 = timeline.addTrack("T1", "danmu")!;
  const tLocked = timeline.addTrack("Locked", "danmu")!;
  const clipA = timeline.addClip(sharedText, t1, 0) as TimelineResourceClip;
  const clipB = timeline.addClip(sharedText, t1, 2500) as TimelineResourceClip;
  const clipConflict = timeline.addClip(sharedText, t1, 5000) as TimelineResourceClip;
  const clipLocked = timeline.addClip(sharedText, tLocked, 0) as TimelineResourceClip;

  timeline.updateClip(clipA.id, { duration: 2000 });
  timeline.updateClip(clipB.id, { duration: 1500, overrides: { content: "第二句字幕" } });
  timeline.addClipKeyframe(clipConflict.id, {
    timeMs: 1000,
    interpolation: "step",
    properties: { content: "关键帧改字" }
  });
  timeline.toggleTrackLock(tLocked);

  // Single attach rejects clip with animated content keyframes and locked clips
  assert.throws(() => timeline.attachEffect(clipConflict.id, typewriterPlugin), /content/);
  assert.throws(() => timeline.attachEffect(clipLocked.id, typewriterPlugin));

  // Direct compile guard also rejects clip if content keyframe was injected alongside a typewriter effect
  const conflictingRawClip: TimelineResourceClip = {
    ...clipConflict,
    effects: [buildInstance(typewriterPlugin, "text", defaultEffectParams(typewriterPlugin), { span: [0, 4000] }, 4000)]
  };
  assert.throws(() => compileClipToBas(conflictingRawClip, sharedText), /content/);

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
  const app = createApp(
    defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_tw_fx");
        return () => h("root");
      }
    })
  );
  app.use(i18n);
  app.mount({});

  try {
    isHydrating.value = false;
    await nextTick();

    // Multi-select batch attach skips locked & conflicting clips and creates independent instances
    timeline.setSelectedClips([clipA.id, clipB.id, clipConflict.id, clipLocked.id], clipA.id);
    const result = timeline.attachEffectToClips(timeline.selectedClipIds, typewriterPlugin);
    assert.equal(result.attached.length, 2);
    assert.equal(result.skippedCount, 2);
    await nextTick();

    const get = (id: string) =>
      timeline.tracks.flatMap(t => t.clips).find(c => c.id === id) as TimelineResourceClip;
    assert.equal(get(clipA.id).effects?.length, 1);
    assert.equal(get(clipB.id).effects?.length, 1);
    assert.deepEqual(get(clipA.id).effects![0]!.span, [0, 2000]);
    assert.deepEqual(get(clipB.id).effects![0]!.span, [0, 1500]);
    assert.equal(get(clipConflict.id).effects, undefined);
    assert.equal(get(clipLocked.id).effects, undefined);

    // Master resource remains untouched and each clip types its own text
    assert.equal(danmu.danmus.find(item => item.id === sharedText.id)?.content, "共享文本");
    assert.equal(getEffectiveDanmuAtTime(sharedText, get(clipA.id), 0).content, "共");
    assert.equal(getEffectiveDanmuAtTime(sharedText, get(clipB.id), 2500).content, "第");

    // Empty text clip gracefully produces zero segments without crashing
    assert.deepEqual(effectTypewriterSegments(get(clipA.id).effects!, "", 2000), []);

    // Single Ctrl+Z removes batch-attached typewriter effects atomically
    for (const listener of listeners.get("keydown") ?? []) {
      listener({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault() {}
      });
    }
    await nextTick();
    await nextTick();

    assert.equal(get(clipA.id).effects, undefined);
    assert.equal(get(clipB.id).effects, undefined);
    assert.equal(getEffectiveDanmuAtTime(sharedText, get(clipA.id), 0).content, "共享文本");
  } finally {
    app.unmount();
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

test("core.typewriter preserves editable source text without false conflicts after splitClip or style-channel fontSize keyframe", async () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  const textRes: TextDanmu = { id: "tw_edit_split", type: "text", content: "初始台词" };
  const btnRes: ButtonDanmu = { id: "tw_btn_split", type: "button", text: "START" };
  danmu.danmus = [textRes, btnRes];

  const c1: TimelineResourceClip = {
    kind: "resource",
    id: "c_tw_split_after",
    trackId: "track",
    resourceId: textRes.id,
    startTime: 0,
    duration: 2000,
    keyframes: [{ id: "kf_move", timeMs: 1600, interpolation: "linear", properties: { x: "70%" } }]
  };
  const c2: TimelineResourceClip = {
    kind: "resource",
    id: "c_tw_split_before",
    trackId: "track",
    resourceId: btnRes.id,
    startTime: 2500,
    duration: 2000,
    keyframes: [{ id: "kf_bmove", timeMs: 1600, interpolation: "linear", properties: { y: "65%" } }]
  };
  timeline.loadTimeline([makeTrack([c1, c2])]);

  // Case 1: Attach typewriter -> splitClip -> edit source text on both halves
  timeline.attachEffect("c_tw_split_after", typewriterPlugin);
  const right1 = timeline.splitClip("c_tw_split_after", 1000) as TimelineResourceClip;
  assert.ok(right1);
  timeline.updateClip("c_tw_split_after", { overrides: { content: "左半新词" } });
  timeline.updateClip(right1.id, { overrides: { ...right1.overrides, content: "右半新词" } });

  // Case 2: Split clip first -> attach typewriter -> edit button text
  const right2 = timeline.splitClip("c_tw_split_before", 3500) as TimelineResourceClip;
  assert.ok(right2);
  timeline.attachEffect(right2.id, typewriterPlugin);
  timeline.updateClip(right2.id, { overrides: { ...right2.overrides, text: "NEXT!" } });

  // Case 3: Toggle "style" channel keyframe (to animate fontSize) on a typewriter clip, then edit source text
  const styleToggle = timeline.toggleChannelKeyframeAtTime("c_tw_split_after", "style", 500, textRes);
  assert.equal(styleToggle?.action, "added");
  if (styleToggle?.action === "added") {
    timeline.updateClipKeyframe("c_tw_split_after", styleToggle.keyframe.id, {
      properties: { ...styleToggle.keyframe.properties, fontSize: 36 }
    });
  }
  timeline.updateClip("c_tw_split_after", { overrides: { content: "字号缩放新词" } });

  const diagnostics: BasDiagnostic[] = [];
  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus, {
    onDiagnostic: diag => diagnostics.push(diag)
  });
  assert.equal(diagnostics.length, 0, `Unexpected diagnostics: ${JSON.stringify(diagnostics)}`);
  assert.doesNotThrow(() => parseBas(bas));
  assert.match(bas, /字号缩放新/);
  assert.match(bas, /右半新词/);
  assert.match(bas, /NEXT!/);
});

test("core.typewriter composes safely with scaled moving button (_scale rig + basImport round-trip) and 3D camera baking", async () => {
  const scaledBtn: ButtonDanmu = {
    id: "btn_scaled_tw",
    type: "button",
    text: "CLICK!",
    x: "20%",
    y: "30%",
    scale: 1.5
  };
  const btnClip: TimelineResourceClip = {
    kind: "resource",
    id: "c_btn_rig",
    trackId: "t_main",
    resourceId: scaledBtn.id,
    startTime: 200,
    duration: 1800,
    keyframes: [{ id: "kf_xy", timeMs: 1800, interpolation: "linear", properties: { x: "75%", y: "60%" } }],
    effects: [
      buildInstance(typewriterPlugin, "button", { mode: "reveal", percent: 100, cursor: "_" }, { span: [0, 1200] }, 1800),
      buildInstance(fadeInPlugin, "button", defaultEffectParams(fadeInPlugin), { span: [0, 600] }, 1800)
    ]
  };

  const rigDiagnostics: BasDiagnostic[] = [];
  const rigBas = compileTimelineToBas([makeTrack([btnClip], "t_main")], [scaledBtn], {
    onDiagnostic: diag => rigDiagnostics.push(diag)
  });
  assert.equal(rigDiagnostics.length, 0, `Unexpected rig diagnostics: ${JSON.stringify(rigDiagnostics)}`);
  const parsedRig = parseBas(rigBas);
  assert.equal(parsedRig.defs.length, 2); // _scale text rig + child button
  const pretreatedRig = await parseAndPretreat(rigBas);
  for (const tieBreak of ["forward", "reverse"] as const) {
    const events = simulateTransienceContent(pretreatedRig, "obj_c_btn_rig", "text", tieBreak);
    assert.deepEqual(
      events.map(e => e.value),
      ["_", "C_", "CL_", "CLI_", "CLIC_", "CLICK_", "CLICK!"]
    );
  }
  const reimported = convertParsedBas(parsedRig);
  assert.equal(reimported.objects.length, 1, "Expected _scale rig to fold back without leaking phantom text object");
  assert.equal(reimported.objects[0]!.resource.type, "button");

  // 3D camera baking with moving camera + core.typewriter + core.fade-in + core.color-highlight on 3D text & 3D button
  const text3d: TextDanmu = { id: "txt_3d_tw", type: "text", content: "3D字幕", x: "50%", y: "50%" };
  const btn3d: ButtonDanmu = { id: "btn_3d_tw", type: "button", text: "OK!", x: "50%", y: "70%" };
  const clipText3d: TimelineResourceClip = {
    kind: "resource",
    id: "c_txt_3d",
    trackId: "t_3d",
    resourceId: text3d.id,
    startTime: 0,
    duration: 1800,
    threeD: true,
    z: 20,
    effects: [
      buildInstance(typewriterPlugin, "text", { mode: "reveal", percent: 100, cursor: "|" }, { span: [0, 1200] }, 1800),
      buildInstance(fadeInPlugin, "text", defaultEffectParams(fadeInPlugin), { span: [0, 600] }, 1800),
      buildInstance(colorHighlightPlugin, "text", defaultEffectParams(colorHighlightPlugin), { span: [400, 1400] }, 1800)
    ]
  };
  const clipBtn3d: TimelineResourceClip = {
    kind: "resource",
    id: "c_btn_3d",
    trackId: "t_3d",
    resourceId: btn3d.id,
    startTime: 0,
    duration: 1800,
    threeD: true,
    z: 10,
    effects: [
      buildInstance(typewriterPlugin, "button", { mode: "erase", percent: 100, cursor: "" }, { span: [0, 1200] }, 1800)
    ]
  };
  const track3d: TimelineTrack = {
    ...makeTrack([clipText3d, clipBtn3d], "t_3d"),
    subTracks: [
      {
        id: "t_cam_tw",
        kind: "camera",
        name: "Camera",
        type: "danmu",
        visible: true,
        locked: false,
        clips: [
          {
            kind: "camera",
            id: "cam_tw",
            trackId: "t_cam_tw",
            startTime: 0,
            duration: 1800,
            scope: "track",
            camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: -15, camZ: -20 },
            keyframes: [{ id: "ck_tw", timeMs: 1800, interpolation: "linear", properties: { camX: 15, camZ: 20, rotateY: 18 } }]
          }
        ]
      }
    ]
  };
  const camDiagnostics: BasDiagnostic[] = [];
  const camBas = compileTimelineToBas([track3d], [text3d, btn3d], {
    reference: { width: 1280, height: 720 },
    onDiagnostic: diag => camDiagnostics.push(diag)
  });
  assert.equal(camDiagnostics.length, 0, `Unexpected 3D camera + typewriter diagnostics: ${JSON.stringify(camDiagnostics)}`);
  assert.doesNotThrow(() => parseBas(camBas));
  const pretreatedCam = await parseAndPretreat(camBas);
  for (const tieBreak of ["forward", "reverse"] as const) {
    const txtEvents = simulateTransienceContent(pretreatedCam, "obj_c_txt_3d", "content", tieBreak);
    assert.deepEqual(
      txtEvents.map(e => e.value),
      ["|", "3|", "3D|", "3D字|", "3D字幕"]
    );
    const bEvents = simulateTransienceContent(pretreatedCam, "obj_c_btn_3d", "text", tieBreak);
    assert.deepEqual(
      bEvents.map(e => e.value),
      ["OK!", "OK", "O", "OK!"]
    );
  }
});
