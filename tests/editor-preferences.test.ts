import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { convertParsedBas } from "../src/core/basImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { parseBas } from "./helpers/basParser";
import { normalizeProjectData } from "../src/core/projectSchema";
import {
  DEFAULT_CREATION_PREFERENCES,
  DEFAULT_WORKSPACE_LAYOUT,
  computeVisibleWorkspaceLayout,
  sanitizeCreationPreferences,
  sanitizeWorkspaceLayout
} from "../src/core/editorPreferences";
import { useEditorPreferencesStore } from "../src/stores/editorPreferences";
import { useTimelineStore } from "../src/stores/timeline";
import { useDanmuStore } from "../src/stores/danmu";
import {
  createDesktopFolderProject,
  createMemorySandboxProject,
  discardMemorySandboxProject,
  loadProjectDraft
} from "../src/services/storage/projectStorage";

test("sandbox stores a detached copy of the requested canvas and FPS, with defaults for omitted options", async t => {
  for (const options of [undefined, { canvas: { width: 1440, height: 1080 }, fps: 24 }]) {
    const project = createMemorySandboxProject("Sandbox", "Track", options);
    t.after(() => discardMemorySandboxProject(project.id));
    const stored = normalizeProjectData((await loadProjectDraft(project.id))?.project);
    assert.deepEqual(stored.canvas, options?.canvas ?? { width: 800, height: 450 });
    assert.equal(stored.timeline.fps, options?.fps ?? 30);
    assert.equal(project.timeline.fps, stored.timeline.fps);
    assert.notEqual(project.canvas, options?.canvas);
  }
});

function replaceGlobal(key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  return () => {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  };
}

test("desktop create sends the initial V7 project with the selected canvas and FPS to disk", async t => {
  const options = { canvas: { width: 1080, height: 1080 }, fps: 60 };
  const directory = await mkdtemp(join(tmpdir(), "danmakucut-create-"));
  const file = join(directory, "Desktop.basproj");
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.after(replaceGlobal("localStorage", { getItem: () => null }));
  t.after(replaceGlobal("isTauri", true));
  t.after(replaceGlobal("window", { __TAURI_INTERNALS__: {
    async invoke(command: string, args: { contents: string; directory: string }) {
      if (command === "read_recent_projects") return "[]";
      if (command === "write_recent_projects") return;
      assert.equal(normalize(args.directory), file);
      if (command === "reserve_project_support") return;
      assert.equal(command, "create_disk_project");
      await writeFile(file, args.contents, { flag: "wx" });
    }
  } }));
  const project = await createDesktopFolderProject("Desktop", "Track", directory, options);
  const raw = JSON.parse(await readFile(file, "utf8"));
  const disk = normalizeProjectData(raw);
  assert.equal(raw.version, 7);
  assert.equal(disk.id, project.id);
  assert.deepEqual(disk.canvas, options.canvas);
  assert.equal(disk.timeline.fps, options.fps);
});

test("user-created resources use editor defaults without changing the import factory", () => {
  setActivePinia(createPinia());
  const store = useDanmuStore();
  for (const type of ["text", "button", "path"] as const) {
    const resource = store.add(type);
    assert.equal(resource.durationMs, 5000);
    assert.equal("fontSize" in resource, false);
  }
});

test("preferences ignore obsolete data, non-finite numbers and malformed fields, and clamp valid numbers", () => {
  for (const value of [undefined, null, 12, "corrupt", [], { old: true }, {
    leftWidth: "500", rightWidth: NaN, timelineExpanded: 1, leftCollapsed: "true", bottomHeight: Infinity,
    defaultCanvas: { width: NaN, height: null }, defaultFps: "60", defaultClipDurationMs: Infinity,
    defaultFontSizeUnit: "%"
  }]) {
    assert.deepEqual(sanitizeCreationPreferences(value), DEFAULT_CREATION_PREFERENCES);
    assert.deepEqual(sanitizeWorkspaceLayout(value), DEFAULT_WORKSPACE_LAYOUT);
  }
  assert.deepEqual(sanitizeCreationPreferences({
    defaultCanvas: { width: 0, height: 12000 }, defaultFps: 500, defaultClipDurationMs: -5, defaultFontSizeUnit: "percent"
  }), { defaultCanvas: { width: 1, height: 9999 }, defaultFps: 240, defaultClipDurationMs: 500, defaultFontSizeUnit: "percent" });
  assert.deepEqual(sanitizeCreationPreferences({
    defaultCanvas: { width: 600.6 }, defaultFps: 0, defaultClipDurationMs: 80000
  }), { defaultCanvas: { width: 601, height: 450 }, defaultFps: 1, defaultClipDurationMs: 60000, defaultFontSizeUnit: "px" });
  assert.deepEqual(sanitizeWorkspaceLayout({ leftWidth: -1, rightWidth: 10000, bottomHeight: 0 }), {
    ...DEFAULT_WORKSPACE_LAYOUT, leftWidth: 180, rightWidth: 600, bottomHeight: 100
  });
});

test("visible layout preserves the preview, including very short, narrow and collapsed windows", () => {
  const layout = { ...DEFAULT_WORKSPACE_LAYOUT, leftWidth: 600, rightWidth: 600, bottomHeight: 900 };
  for (const leftCollapsed of [true, false]) for (const rightCollapsed of [true, false]) {
    for (const timelineExpanded of [true, false]) {
      const settings = { ...layout, leftCollapsed, rightCollapsed, timelineExpanded };
      for (const width of [0, 200, 374, 558, 700, 773, 774, 960, 1100, 1920]) {
        for (const height of [0, 126, 244, 300, 480, 680, 900, 1080]) {
          const view = computeVisibleWorkspaceLayout(settings, width, height);
          const consumed = view.leftWidth + view.rightWidth + (view.leftWidth && 6) + (view.rightWidth && 6);
          assert.ok(consumed <= Math.max(0, width - 372));
          assert.ok(view.bottomHeight >= 0 && view.bottomHeight <= Math.max(0, height - 246));
          assert.ok(view.bottomHeight <= height * (timelineExpanded ? 0.72 : 0.5));
          if (width >= 774) {
            assert.equal(view.leftWidth > 0, !leftCollapsed);
            assert.equal(view.rightWidth > 0, !rightCollapsed);
          }
          if (leftCollapsed) assert.equal(view.leftWidth, 0);
          if (rightCollapsed) assert.equal(view.rightWidth, 0);
        }
      }
      const wide = computeVisibleWorkspaceLayout(settings, 1920, 900);
      assert.equal(wide.bottomHeight, timelineExpanded ? 648 : 450);
      assert.equal(wide.leftWidth, leftCollapsed ? 0 : 600);
      assert.equal(wide.rightWidth, rightCollapsed ? 0 : 600);
      assert.equal(settings.bottomHeight, 900);
    }
  }
  const resized = { ...DEFAULT_WORKSPACE_LAYOUT, timelineExpanded: true, expandedHeight: 570 };
  assert.equal(computeVisibleWorkspaceLayout(resized, 1200, 900).bottomHeight, 570);
  assert.equal(computeVisibleWorkspaceLayout({ ...resized, timelineExpanded: false }, 1200, 900).bottomHeight, 280);
  // A remembered expanded height from a smaller display must not shrink the normal timeline.
  const taller = { ...resized, bottomHeight: 510, expandedHeight: 350 };
  assert.ok(computeVisibleWorkspaceLayout(taller, 1440, 1100).bottomHeight > 510);
  // Scene view needs room for its own toolbar, camera handles and the two-row playback bar.
  const scene = computeVisibleWorkspaceLayout(resized, 1100, 680, true);
  assert.ok(680 - 66 - scene.bottomHeight >= 322);
  assert.equal(computeVisibleWorkspaceLayout(resized, 1100, 680).bottomHeight, 434);
  assert.equal(resized.expandedHeight, 570);
});

test("Pinia recovers per key, persists once per edit, and keeps in-memory settings if storage fails", t => {
  const values = new Map<string, string>();
  let writes = 0;
  let unavailable = false;
  t.after(replaceGlobal("localStorage", {
    getItem(key: string) {
      if (unavailable) throw new Error("blocked");
      return values.get(key) ?? "{";
    },
    setItem(key: string, value: string) {
      if (unavailable) throw new Error("quota");
      writes++;
      values.set(key, value);
    }
  }));
  const first = useEditorPreferencesStore(createPinia());
  assert.deepEqual(first.creation, DEFAULT_CREATION_PREFERENCES);
  assert.deepEqual(first.layout, DEFAULT_WORKSPACE_LAYOUT);
  assert.equal(writes, 0);
  first.updateCreation({ defaultFps: 23.976 });
  first.updateLayout({ leftCollapsed: true, timelineExpanded: true, expandedHeight: 440 });
  const second = useEditorPreferencesStore(createPinia());
  assert.equal(writes, 2);
  assert.deepEqual(second.layout, first.layout);
  assert.equal(second.projectDefaults.fps, 23.976);
  second.resetLayout();
  const third = useEditorPreferencesStore(createPinia());
  assert.deepEqual(third.layout, DEFAULT_WORKSPACE_LAYOUT);
  assert.deepEqual(third.creation, first.creation);
  unavailable = true;
  const isolated = useEditorPreferencesStore(createPinia());
  assert.deepEqual(isolated.creation, DEFAULT_CREATION_PREFERENCES);
  isolated.updateCreation({ defaultFps: 120 });
  assert.equal(isolated.projectDefaults.fps, 120);
  assert.ok(isolated.hasStorageError);
  unavailable = false;
  isolated.resetLayout();
  assert.ok(isolated.hasStorageError);
  isolated.updateCreation({ defaultFps: 24 });
  assert.equal(isolated.hasStorageError, false);
});

test("new text and buttons use the current project width; explicit, imported and duplicated values take priority", () => {
  setActivePinia(createPinia());
  const prefs = useEditorPreferencesStore();
  const store = useDanmuStore();
  const timeline = useTimelineStore();
  const existing = store.add("button", { durationMs: 3200 });
  prefs.updateCreation({ defaultCanvas: { width: 1440, height: 1080 }, defaultClipDurationMs: 6500, defaultFontSizeUnit: "percent" });
  for (const [width, expected] of [[800, "3.125%"], [1920, "1.3021%"], [1080, "2.3148%"]] as const) {
    timeline.setProjectCanvas(width, 1080);
    for (const type of ["text", "button", "path"] as const) {
      const created = store.add(type);
      assert.equal(created.durationMs, 6500);
      assert.equal("fontSize" in created ? created.fontSize : undefined, type === "path" ? undefined : expected);
    }
  }
  const explicit = store.add("text", { durationMs: 1250, fontSize: 48 }, { select: false });
  assert.equal(explicit.durationMs, 1250);
  assert.equal(explicit.type === "text" && explicit.fontSize, 48);
  for (const copy of [store.duplicate(existing.id), store.add("button", { durationMs: 3200 }, { imported: true })]) {
    assert.equal(copy?.durationMs, 3200);
    assert.ok(copy && !("fontSize" in copy));
  }
  assert.equal(store.add("path", {}, { imported: true }).durationMs, 2000);
  assert.deepEqual(timeline.projectCanvas, { width: 1080, height: 1080 });
});

test("BAS, SVG and subtitle imports stay independent from creation preferences", () => {
  setActivePinia(createPinia());
  const prefs = useEditorPreferencesStore();
  const store = useDanmuStore();
  const timeline = useTimelineStore();
  prefs.updateCreation({ defaultClipDurationMs: 7800, defaultFontSizeUnit: "percent" });
  const source = 'def text original { content = "Example" }\nset original {} 2s';
  timeline.importBasObjects(convertParsedBas(parseBas(source)).objects, { createTrack: true });
  timeline.importSvgPaths([{ name: "shape", resource: { type: "path", d: "M0 0 H10 V10 Z", viewBox: "0 0 10 10" } }]);
  timeline.importSubtitleCues([{ startTimeMs: 0, durationMs: 1700, text: "Example" }]);
  const [bas, svg, subtitle] = store.danmus;
  assert.ok(bas?.type === "text" && bas.fontSize === 25 && bas.durationMs === 5000);
  assert.ok(svg?.type === "path" && svg.durationMs === 2000);
  assert.ok(subtitle?.type === "text" && subtitle.fontSize === undefined && subtitle.durationMs === 1700);
  assert.deepEqual(timeline.tracks.flatMap(track => track.clips.map(clip => clip.duration)), [2000, 2000, 1700]);
  for (const format of ["readable", "compact"] as const) {
    const exported = compileTimelineToBas(timeline.tracks, store.danmus, { format });
    assert.equal(convertParsedBas(parseBas(exported)).objects.length, 3);
    assert.doesNotMatch(exported, /3\.125%/);
  }
});
