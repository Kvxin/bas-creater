import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import {
  CANVAS_MAX_SIZE,
  CANVAS_MIN_SIZE,
  clampCanvasDimension,
  DEFAULT_COORDINATE_REFERENCE
} from "../src/core/coordinates";
import { AppError } from "../src/core/errors";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { useProjectAutoSave } from "../src/composables/useProjectAutoSave";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { i18n } from "../src/i18n";
import {
  createMemorySandboxProject,
  discardMemorySandboxProject
} from "../src/services/storage/projectStorage";
import { useTimelineStore } from "../src/stores/timeline";

function mountComposable<T>(setupFn: () => T) {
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

function installBrowserGlobals() {
  const savedDescriptors = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  };

  const windowListeners = new Map<string, Set<(event: unknown) => void>>();
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  const storageMap = new Map<string, string>();

  class MockHTMLElement {}

  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MockHTMLElement });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => storageMap.set(key, String(value)),
      removeItem: (key: string) => storageMap.delete(key)
    }
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        windowListeners.get(type)?.delete(fn);
      },
      alert: () => {}
    }
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        docListeners.get(type)?.delete(fn);
      }
    }
  });

  const dispatchKeyDown = (init: { key: string; ctrlKey?: boolean; shiftKey?: boolean }) => {
    const event = {
      key: init.key,
      ctrlKey: init.ctrlKey ?? false,
      metaKey: false,
      shiftKey: init.shiftKey ?? false,
      altKey: false,
      isComposing: false,
      keyCode: init.key.toUpperCase().charCodeAt(0),
      target: null,
      preventDefault: () => {},
      stopPropagation: () => {}
    };
    for (const listener of windowListeners.get("keydown") ?? []) {
      listener(event);
    }
  };

  return {
    dispatchKeyDown,
    restore: () => {
      for (const [key, desc] of Object.entries(savedDescriptors)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  };
}

test("projectSchema validates, defaults, and clamps project canvas dimensions", () => {
  const defaulted = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_default_canvas",
    name: "Default",
    assets: [],
    bins: [],
    tracks: []
  });
  assert.deepEqual(defaulted.canvas, DEFAULT_COORDINATE_REFERENCE);

  const custom = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_custom_canvas",
    name: "Custom",
    canvas: { width: 1080, height: 1920 },
    assets: [],
    bins: [],
    tracks: []
  });
  assert.deepEqual(custom.canvas, { width: 1080, height: 1920 });
  const roundTripped = normalizeProjectData(serializeProjectData(custom));
  assert.deepEqual(roundTripped.canvas, { width: 1080, height: 1920 });

  const clamped = normalizeProjectData({
    version: PROJECT_VERSION,
    id: "proj_clamped_canvas",
    name: "Clamped",
    canvas: { width: 1920.6, height: CANVAS_MAX_SIZE + 500, extra: true },
    assets: [],
    bins: [],
    tracks: []
  });
  assert.deepEqual(clamped.canvas, { width: 1921, height: CANVAS_MAX_SIZE });
  assert.equal(clampCanvasDimension(0), CANVAS_MIN_SIZE);
  assert.equal(clampCanvasDimension(CANVAS_MAX_SIZE + 1), CANVAS_MAX_SIZE);

  for (const badCanvas of [
    { width: 0, height: 450 },
    { width: -10, height: 450 },
    { width: Number.NaN, height: 450 },
    { width: "800", height: 450 },
    "800x450"
  ]) {
    assert.throws(
      () =>
        normalizeProjectData({
          version: PROJECT_VERSION,
          id: "proj_bad_canvas",
          name: "Bad",
          canvas: badCanvas,
          assets: [],
          bins: [],
          tracks: []
        }),
      (err: unknown) => err instanceof AppError && err.code === "INVALID_PROJECT_SCHEMA"
    );
  }
});

test("useTimelineStore manages projectCanvas independently from canvasReferenceSize", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();

  assert.deepEqual(timeline.projectCanvas, DEFAULT_COORDINATE_REFERENCE);
  assert.equal(timeline.canvasReferenceSize, null);

  timeline.setProjectCanvas(1920.4, 1080.6);
  assert.deepEqual(timeline.projectCanvas, { width: 1920, height: 1081 });
  assert.equal(timeline.canvasReferenceSize, null);

  timeline.setProjectCanvas(-50, 999999);
  assert.deepEqual(timeline.projectCanvas, { width: CANVAS_MIN_SIZE, height: CANVAS_MAX_SIZE });

  timeline.loadTimeline([], { canvas: { width: 1080, height: 1920 } });
  assert.deepEqual(timeline.projectCanvas, { width: 1080, height: 1920 });
  assert.equal(timeline.canvasReferenceSize, null);

  timeline.loadTimeline([]);
  assert.deepEqual(timeline.projectCanvas, DEFAULT_COORDINATE_REFERENCE);
});

test("useProjectAutoSave persists, restores, imports, and resets projectCanvas", async () => {
  const env = installBrowserGlobals();
  const sandbox = createMemorySandboxProject("Canvas Persistence", "Track 1");
  try {
    setActivePinia(createPinia());
    let timeline = useTimelineStore();
    const mounted1 = mountComposable(() => useProjectAutoSave(sandbox.id));
    try {
      const restoredInitial = await mounted1.result.restoreProject();
      assert.equal(restoredInitial, true);
      assert.deepEqual(timeline.projectCanvas, { width: 800, height: 450 });
      assert.equal(mounted1.result.isDirty.value, false);

      // Change canvas resolution -> must mark dirty and appear in snapshot & saved project
      timeline.setProjectCanvas(1920, 1080);
      await nextTick();
      assert.equal(mounted1.result.isDirty.value, true);
      assert.deepEqual(mounted1.result.getProjectSnapshot().canvas, { width: 1920, height: 1080 });

      const saved = await mounted1.result.saveNow();
      assert.equal(saved, true);
      assert.equal(mounted1.result.isDirty.value, false);
    } finally {
      mounted1.unmount();
    }

    // Reopen in fresh Pinia -> restoreProject must restore 1920x1080 cleanly without marking dirty
    setActivePinia(createPinia());
    timeline = useTimelineStore();
    const mounted2 = mountComposable(() => useProjectAutoSave(sandbox.id));
    try {
      const restored = await mounted2.result.restoreProject();
      assert.equal(restored, true);
      assert.deepEqual(timeline.projectCanvas, { width: 1920, height: 1080 });
      assert.equal(mounted2.result.isDirty.value, false);

      // importBackup with custom portrait canvas 1080x1920
      const exported = mounted2.result.getProjectSnapshot();
      const backupPayload = JSON.stringify({
        ...exported,
        canvas: { width: 1080, height: 1920 }
      });
      await mounted2.result.importBackup(
        new File([backupPayload], "portrait.basproj", { type: "application/json" })
      );
      assert.deepEqual(timeline.projectCanvas, { width: 1080, height: 1920 });
      assert.deepEqual(mounted2.result.getProjectSnapshot().canvas, { width: 1080, height: 1920 });

      // resetProject restores default 800x450
      await mounted2.result.resetProject();
      assert.deepEqual(timeline.projectCanvas, { width: 800, height: 450 });
      assert.deepEqual(mounted2.result.getProjectSnapshot().canvas, { width: 800, height: 450 });
    } finally {
      mounted2.unmount();
    }
  } finally {
    discardMemorySandboxProject(sandbox.id);
    env.restore();
  }
});

test("useProjectHistory records projectCanvas changes for undo and redo and drives autoSave dirty state", async () => {
  const env = installBrowserGlobals();
  const sandbox = createMemorySandboxProject("Canvas History", "Track 1");
  try {
    setActivePinia(createPinia());
    const timeline = useTimelineStore();
    const mounted = mountComposable(() => useProjectAutoSave(sandbox.id));
    try {
      await mounted.result.restoreProject();
      assert.deepEqual(timeline.projectCanvas, { width: 800, height: 450 });

      timeline.setProjectCanvas(1920, 1080);
      await nextTick();
      timeline.setProjectCanvas(1080, 1920);
      await nextTick();
      await mounted.result.saveNow();
      assert.equal(mounted.result.isDirty.value, false);

      // Undo 1080x1920 -> 1920x1080
      env.dispatchKeyDown({ key: "z", ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(timeline.projectCanvas, { width: 1920, height: 1080 });
      assert.equal(mounted.result.isDirty.value, true);

      // Undo 1920x1080 -> 800x450
      env.dispatchKeyDown({ key: "z", ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(timeline.projectCanvas, { width: 800, height: 450 });

      // Redo via Ctrl+Y -> 1920x1080
      env.dispatchKeyDown({ key: "y", ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(timeline.projectCanvas, { width: 1920, height: 1080 });

      // Redo via Ctrl+Shift+Z -> 1080x1920
      env.dispatchKeyDown({ key: "z", ctrlKey: true, shiftKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(timeline.projectCanvas, { width: 1080, height: 1920 });
    } finally {
      mounted.unmount();
    }
  } finally {
    discardMemorySandboxProject(sandbox.id);
    env.restore();
  }
});

test("standalone useProjectHistory includes projectCanvas in snapshots even without autoSave", async () => {
  const env = installBrowserGlobals();
  try {
    setActivePinia(createPinia());
    const timeline = useTimelineStore();
    const isHydrating = ref(true);
    const mounted = mountComposable(() => useProjectHistory(isHydrating, "proj_canvas_standalone"));
    try {
      timeline.loadTimeline([], { canvas: { width: 640, height: 360 } });
      isHydrating.value = false;
      await nextTick();

      timeline.setProjectCanvas(1280, 720);
      await nextTick();
      assert.deepEqual(timeline.projectCanvas, { width: 1280, height: 720 });

      env.dispatchKeyDown({ key: "z", ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(timeline.projectCanvas, { width: 640, height: 360 });
    } finally {
      mounted.unmount();
    }
  } finally {
    env.restore();
  }
});
