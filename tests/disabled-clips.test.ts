import test from "node:test";
import assert from "node:assert/strict";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { flattenTimelineClips } from "../src/core/timelineGroups";
import { compileTimelineToBas } from "../src/core/compiler";
import { normalizeProjectData } from "../src/core/projectSchema";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { MENU_REGISTRY } from "../src/config/menus";
import { i18n } from "../src/i18n";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const makeClip = (id: string, trackId: string, startTime: number, disabled = false): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId: "text",
  trackId,
  startTime,
  duration: 1000,
  keyframes: [],
  ...(disabled ? { disabled: true } : {})
});

const mountHistory = (isHydrating: ReturnType<typeof ref<boolean>>) => {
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
      useProjectHistory(isHydrating, "disabled-history-test");
      return () => h("root");
    }
  });
  const app = createApp(Root);
  app.use(i18n);
  app.mount({});
  return () => app.unmount();
};

test("disabled clips are omitted from flattening and BAS compilation", () => {
  const track: TimelineTrack = {
    id: "track",
    name: "Track",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [makeClip("enabled", "track", 0), makeClip("disabled", "track", 1000, true)]
  };
  const resource = { id: "text", type: "text" as const, content: "hello" };
  assert.deepEqual(flattenTimelineClips([track]).map((clip) => clip.id), ["enabled"]);
  const code = compileTimelineToBas([track], [resource]);
  assert.match(code, /enabled/);
  assert.doesNotMatch(code, /disabled/);
});

test("timeline store toggles disabled state as one batch and respects locked tracks", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();
  const resource = danmu.add("text", { id: "text", content: "hello" });
  assets.upsertAsset({ id: resource.id, type: resource.type, binId: null, danmu: resource });
  const unlocked: TimelineTrack = {
    id: "unlocked",
    name: "Unlocked",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [makeClip("a", "unlocked", 0), makeClip("b", "unlocked", 1000, true)]
  };
  const locked: TimelineTrack = {
    id: "locked",
    name: "Locked",
    type: "danmu",
    visible: true,
    muted: false,
    locked: true,
    clips: [makeClip("c", "locked", 0)]
  };
  timeline.loadTimeline([unlocked, locked]);
  timeline.setSelectedClips(["a", "b", "c"]);
  assert.equal(timeline.canToggleClipsDisabled(), true);
  assert.equal(timeline.toggleClipsDisabled(), 2);
  assert.equal(unlocked.clips[0]!.disabled, true);
  assert.equal(unlocked.clips[1]!.disabled, true);
  assert.equal(locked.clips[0]!.disabled, undefined);
  timeline.toggleClipsDisabled(["a", "b"]);
  assert.equal(unlocked.clips[0]!.disabled, undefined);
  assert.equal(unlocked.clips[1]!.disabled, undefined);
});

test("project schema accepts optional disabled and rejects non-boolean values", () => {
  const base = {
    version: 7,
    name: "Disabled",
    canvas: { width: 800, height: 450 },
    assets: [{ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "x" } }],
    bins: [],
    tracks: [{
      id: "track",
      name: "Track",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeClip("clip", "track", 0, true)]
    }]
  };
  assert.equal(normalizeProjectData(base).tracks[0]!.clips[0]!.disabled, true);
  assert.throws(() => normalizeProjectData({ ...base, tracks: [{ ...base.tracks[0], clips: [{ ...base.tracks[0]!.clips[0], disabled: "yes" }] }] }));
});

test("timeline menus expose the same non-destructive toggle command for clip kinds", () => {
  for (const menuId of ["timeline-clip", "timeline-camera-clip", "timeline-group-clip", "timeline-audio-clip"] as const) {
    const item = MENU_REGISTRY[menuId]?.items.find((entry) => entry.action === "clip.toggleDisabled");
    assert.ok(item, `${menuId} should expose clip.toggleDisabled`);
  }
});

test("disabled clip toggles are undoable and redoable as one timeline history step", async () => {
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousNavigator = (globalThis as { navigator?: unknown }).navigator;
  const previousHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const listeners = new Set<(event: KeyboardEvent) => void | Promise<void>>();
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, listener: (event: KeyboardEvent) => void | Promise<void>) {
      if (type === "keydown") listeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: KeyboardEvent) => void | Promise<void>) {
      if (type === "keydown") listeners.delete(listener);
    }
  };
  Object.defineProperty(globalThis, "navigator", { value: { platform: "Win32" }, configurable: true });

  try {
    setActivePinia(createPinia());
    const assets = useAssetsStore();
    const danmu = useDanmuStore();
    const timeline = useTimelineStore();
    const resource = danmu.add("text", { id: "history-text", content: "history" });
    assets.upsertAsset({ id: resource.id, type: resource.type, binId: null, danmu: resource });
    const track: TimelineTrack = {
      id: "history-track",
      name: "History",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeClip("history-clip", "history-track", 0)]
    };
    timeline.loadTimeline([track]);

    const isHydrating = ref(true);
    const unmount = mountHistory(isHydrating);
    isHydrating.value = false;
    await nextTick();

    timeline.toggleClipsDisabled(["history-clip"]);
    await nextTick();
    assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineResourceClip).disabled, true);

    for (const listener of [...listeners]) {
      await listener({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      } as unknown as KeyboardEvent);
    }
    await nextTick();
    assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineResourceClip).disabled, undefined);

    for (const listener of [...listeners]) {
      await listener({
        key: "y",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 89,
        target: null,
        preventDefault: () => {}
      } as unknown as KeyboardEvent);
    }
    await nextTick();
    assert.equal((timeline.rootTracks[0]!.clips[0] as TimelineResourceClip).disabled, true);
    unmount();
  } finally {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = previousWindow;
    if (previousNavigator === undefined) {
      delete (globalThis as { navigator?: unknown }).navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", { value: previousNavigator, configurable: true });
    }
    if (previousHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = previousHTMLElement;
  }
});
