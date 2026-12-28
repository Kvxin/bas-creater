import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, ref } from "vue";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import type { AnyDanmu } from "../src/types/danmu";
import { compileTimelineToBas, type BasDiagnostic } from "../src/core/compiler";
import { buildInstance } from "../src/core/effects";
import { searchTimelineMatches } from "../src/core/timelineSearch";
import type { TextDanmu } from "../src/types/danmu";
import typewriterPlugin from "../src/effects/plugins/typewriter";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const track = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  clips,
  visible: true,
  locked: false,
  ...extra
});

const clip = (
  id: string,
  resourceId: string,
  trackId: string,
  startTime: number,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId,
  trackId,
  startTime,
  duration: 1000,
  keyframes: [],
  ...extra
});

const group = (id: string, trackId: string, startTime: number, tracks: TimelineTrack[]): TimelineGroupClip => ({
  id,
  kind: "group",
  trackId,
  startTime,
  duration: 2000,
  tracks
});

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const resources: AnyDanmu[] = [
    { id: "text", type: "text", name: "字幕资源", content: "共享文本" },
    { id: "button", type: "button", name: "按钮资源", text: "打开" }
  ];
  for (const resource of resources) {
    assets.upsertAsset({ id: resource.id, type: resource.type, binId: null, danmu: resource });
  }
  return useTimelineStore();
};

test("searchTimelineMatches orders nested text, keyframes, and names by global time", () => {
  const timeline = setup();
  const nested = group("g", "root", 1000, [
    track("inner", [
      clip("nested", "text", "inner", 300, {
        overrides: { content: "共享文本 / 共享文本" },
        keyframes: [{ id: "kf", timeMs: 200, properties: { content: "关键共享文本" } }]
      })
    ])
  ]);
  timeline.loadTimeline([track("root", [clip("top", "text", "root", 0, { name: "共享片段" }), nested])]);

  const matches = searchTimelineMatches(
    timeline.rootTracks,
    useAssetsStore().assets.map(asset => asset.danmu),
    "共享"
  );
  assert.deepEqual(
    matches.map(item => [item.clipId, item.field, item.globalStartTimeMs]),
    [
      ["top", "content", 0],
      ["top", "clipName", 0],
      ["nested", "content", 1300],
      ["nested", "keyframeContent", 1500]
    ]
  );
  assert.equal(matches.find(item => item.field === "content" && item.clipId === "nested")?.occurrenceCount, 2);
  assert.deepEqual(
    searchTimelineMatches(
      timeline.rootTracks,
      useAssetsStore().assets.map(asset => asset.danmu),
      "共享",
      {
        scope: "currentGroup",
        currentGroupPath: ["g"]
      }
    ).map(item => item.clipId),
    ["nested", "nested"]
  );
});

test("replaceAllTimelineMatches counts locked text occurrences across fields and groups, excluding names", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("editable", [
      clip("editable_clip", "text", "editable", 0, {
        keyframes: [{ id: "kf", timeMs: 250, properties: { content: "旧词" } }]
      })
    ]),
    track("locked", [clip("locked_clip", "text", "locked", 0, {
      name: "共享文本",
      keyframes: [{ id: "locked_kf", timeMs: 200, properties: { content: "共享文本 / 共享文本" } }]
    })], { locked: true }),
    track("locked_parent", [group("locked_group", "locked_parent", 0, [track("inner", [clip("locked_nested", "text", "inner", 0)])])], { locked: true })
  ]);
  const summary = timeline.replaceAllTimelineMatches("共享文本", "新文本");
  assert.equal(summary.replacedClips, 1);
  assert.equal(summary.replacedOccurrences, 1);
  assert.equal(summary.skippedLockedCount, 4);
  const editable = timeline.rootTracks[0]!.clips[0] as TimelineResourceClip;
  const locked = timeline.rootTracks[1]!.clips[0] as TimelineResourceClip;
  assert.equal(editable.overrides?.content, "新文本");
  assert.equal(locked.overrides, undefined);
  assert.equal(locked.keyframes?.[0]?.properties.content, "共享文本 / 共享文本");

  const keyframeSummary = timeline.replaceAllTimelineMatches("旧词", "新词");
  assert.equal(keyframeSummary.replacedOccurrences, 1);
  assert.equal(editable.keyframes?.[0]?.properties.content, "新词");
});

test("replaceTimelineMatch reports a locked current match without changing it", () => {
  const timeline = setup();
  const lockedClip = clip("locked_current", "text", "locked", 0, {
    keyframes: [{ id: "locked_current_kf", timeMs: 100, properties: { content: "共享文本 / 共享文本" } }]
  });
  timeline.loadTimeline([track("locked", [lockedClip], { locked: true })]);
  const match = timeline.searchTimelineMatches("共享文本").find(item => item.keyframeId === "locked_current_kf");
  assert.ok(match);
  const result = timeline.replaceTimelineMatch(match, "共享文本", "新文本");
  assert.deepEqual(result, { replacedClips: 0, replacedOccurrences: 0, skippedLockedCount: 2 });
  assert.equal(lockedClip.keyframes?.[0]?.properties.content, "共享文本 / 共享文本");
});

test("timeline search includes resource, group, and camera names and keeps keyboard/highlight contracts semantic", () => {
  const timeline = setup();
  const camera = {
    id: "camera",
    kind: "camera" as const,
    name: "Camera Search Name",
    trackId: "camera-track",
    startTime: 1000,
    duration: 500,
    camera: {}
  };
  timeline.loadTimeline([
    track("root", [
      clip("named_clip", "text", "root", 0, { name: "Clip Search Name" }),
      { ...group("named_group", "root", 500, [track("inner", [])]), name: "Group Search Name" },
      camera
    ])
  ]);
  const find = (query: string) => timeline.searchTimelineMatches(query).map(item => [item.clipId, item.field]);
  assert.deepEqual(find("Clip Search"), [["named_clip", "clipName"]]);
  assert.deepEqual(find("字幕资源"), [["named_clip", "resourceName"]]);
  assert.deepEqual(find("Group Search"), [["named_group", "clipName"]]);
  assert.deepEqual(find("Camera Search"), [["camera", "clipName"]]);

  const panel = readFileSync(new URL("../src/components/editor/TimelinePanel.vue", import.meta.url), "utf8");
  assert.match(panel, /navigateTimelineSearch\(\$event\.shiftKey \? -1 : 1\)/);
  assert.match(panel, /timelineSearchClipIds\.has\(clip\.id\)/);
  assert.match(panel, /text-caution/);
  assert.match(panel, /ring-caution/);
  assert.match(panel, /:disabled="!activeTimelineSearchMatch\?\.replaceable \|\| activeTimelineSearchMatch\.locked"/);
  assert.match(panel, /data-ui="timeline-search-locked-status"/);
  assert.match(panel, /returnFocus\.focus\(\{ preventScroll: true \}\)/);
});

test("timeline search supports buttons, case sensitivity, Unicode whole words, and multiline text", () => {
  const timeline = setup();
  const assets = useAssetsStore();
  const text = assets.assets.find(asset => asset.id === "text")?.danmu as TextDanmu;
  text.content = "Shared 共享文本\n共享";
  timeline.loadTimeline([
    track("root", [
      clip("text_clip", "text", "root", 0),
      clip("button_clip", "button", "root", 1000, { overrides: { text: "打开 / 打开" } })
    ])
  ]);

  const shared = searchTimelineMatches(timeline.rootTracks, assets.assets.map(asset => asset.danmu), "共享", {
    wholeWord: true
  });
  assert.equal(shared.length, 1);
  assert.equal(shared[0]?.previewText, "Shared 共享文本\n共享");
  assert.equal(
    searchTimelineMatches(timeline.rootTracks, assets.assets.map(asset => asset.danmu), "shared").length,
    1
  );
  assert.equal(
    searchTimelineMatches(timeline.rootTracks, assets.assets.map(asset => asset.danmu), "shared", {
      caseSensitive: true
    }).length,
    0
  );
  const button = searchTimelineMatches(timeline.rootTracks, assets.assets.map(asset => asset.danmu), "打开");
  assert.equal(button[0]?.field, "text");
  const result = timeline.replaceAllTimelineMatches("打开", "关闭");
  assert.equal(result.replacedOccurrences, 2);
  const buttonClip = timeline.rootTracks[0]!.clips[1] as TimelineResourceClip;
  assert.equal(buttonClip.overrides?.text, "关闭 / 关闭");
  assert.equal((assets.assets.find(asset => asset.id === "button")?.danmu as AnyDanmu & { text?: string }).text, "打开");
});

test("timeline replacement keeps typewriter compilation legal, reports empty keyframes, and preserves control-character diagnostics", () => {
  const timeline = setup();
  const assets = useAssetsStore();
  const typewriterClip = clip("typewriter_clip", "text", "root", 0, {
    effects: [
      buildInstance(
        typewriterPlugin,
        "text",
        { mode: "reveal", percent: 100, cursor: "_" },
        { span: [0, 1000] },
        1000
      )
    ]
  });
  const keyframeClip = clip("keyframe_clip", "text", "root", 1200, {
    keyframes: [{ id: "kf_text", timeMs: 250, properties: { content: "共享" } }]
  });
  timeline.loadTimeline([track("root", [typewriterClip, keyframeClip])]);
  const emptyResult = timeline.replaceAllTimelineMatches("共享", "");
  assert.equal(emptyResult.replacedOccurrences, 3);
  const diagnostics: BasDiagnostic[] = [];
  const bas = compileTimelineToBas(timeline.rootTracks, assets.assets.map(asset => asset.danmu), {
    onDiagnostic: diagnostic => diagnostics.push(diagnostic)
  });
  assert.doesNotThrow(() => bas);
  assert.ok(diagnostics.some(diagnostic => diagnostic.message.includes("empty content")));

  const controlResult = timeline.replaceAllTimelineMatches("文本", "坏\u0001");
  assert.equal(controlResult.replacedOccurrences, 2);
  const controlDiagnostics: BasDiagnostic[] = [];
  assert.doesNotThrow(() =>
    compileTimelineToBas(timeline.rootTracks, assets.assets.map(asset => asset.danmu), {
      onDiagnostic: diagnostic => controlDiagnostics.push(diagnostic)
    })
  );
  assert.ok(controlDiagnostics.some(diagnostic => diagnostic.message.includes("control character")));
});

test("replaceAllTimelineMatches is one undo step and supports redo", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, callback: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set<(event: unknown) => void>();
      set.add(callback);
      listeners.set(type, set);
    },
    removeEventListener(type: string, callback: (event: unknown) => void) {
      listeners.get(type)?.delete(callback);
    }
  };
  Object.defineProperty(globalThis, "navigator", { value: { platform: "Win32" }, configurable: true });
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};
  const dispatch = (event: Record<string, unknown>) => {
    for (const callback of [...(listeners.get("keydown") ?? [])]) callback(event);
  };
  const { createApp } = createRenderer({
    patchProp: () => undefined,
    insert: () => undefined,
    remove: () => undefined,
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText: () => undefined,
    setElementText: () => undefined,
    parentNode: () => null,
    nextSibling: () => null
  });
  try {
    const timeline = setup();
    timeline.loadTimeline([track("root", [clip("one", "text", "root", 0), clip("two", "text", "root", 1000)])]);
    const isHydrating = ref(true);
    const Host = defineComponent({
      setup() {
        useProjectHistory(isHydrating, "timeline-search-history");
        return () => h("div");
      }
    });
    const app = createApp(Host);
    app.use(i18n);
    app.mount({} as never);
    try {
      isHydrating.value = false;
      await new Promise(resolve => setTimeout(resolve, 0));
      const result = timeline.replaceAllTimelineMatches("共享文本", "替换文本");
      assert.equal(result.replacedClips, 2);
      await new Promise(resolve => setTimeout(resolve, 0));
      dispatch({ key: "z", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, target: {}, preventDefault() {} });
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineResourceClip).overrides, undefined);
      assert.equal((timeline.rootTracks[0]!.clips[1] as TimelineResourceClip).overrides, undefined);
      dispatch({ key: "y", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, target: {}, preventDefault() {} });
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineResourceClip).overrides?.content, "替换文本");
      assert.equal((timeline.rootTracks[0]!.clips[1] as TimelineResourceClip).overrides?.content, "替换文本");
    } finally {
      app.unmount();
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNavigator === undefined) Reflect.deleteProperty(globalThis, "navigator");
    else Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
  }
});

test("currentGroup replacement does not touch sibling groups or shared resource masters", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("root", [
      group("g1", "root", 0, [track("one", [clip("one", "text", "one", 0)])]),
      group("g2", "root", 2000, [track("two", [clip("two", "text", "two", 0)])])
    ])
  ]);
  timeline.enterGroup("g1");
  const result = timeline.replaceAllTimelineMatches("共享文本", "仅第一组", { scope: "currentGroup" });
  assert.equal(result.replacedClips, 1);
  const first = (timeline.rootTracks[0]!.clips[0] as TimelineGroupClip).tracks[0]!.clips[0] as TimelineResourceClip;
  const second = (timeline.rootTracks[0]!.clips[1] as TimelineGroupClip).tracks[0]!.clips[0] as TimelineResourceClip;
  assert.equal(first.overrides?.content, "仅第一组");
  assert.equal(second.overrides, undefined);
  assert.equal(useAssetsStore().assets.find(asset => asset.id === "text")?.danmu.content, "共享文本");
});
