import assert from "node:assert/strict";
import test from "node:test";
import { messages } from "../src/i18n/messages";
import {
  EDITOR_COMMANDS, SHORTCUT_REGISTRY, SHORTCUT_CATEGORIES, editorShortcut, filterAndRankCommands,
  formatShortcutCombo, isMacUserAgent, projectShortcut, shortcutKeys
} from "../src/core/shortcuts";

test("shortcut badges use platform modifiers and omit the Windows redo alternative on macOS", () => {
  for (const platform of ["windows", "linux"] as const) {
    assert.deepEqual(formatShortcutCombo("Mod+Shift+Alt+D", platform), ["Ctrl", "Shift", "Alt", "D"]);
    assert.deepEqual(shortcutKeys("redo", platform), [["Ctrl", "Shift", "Z"], ["Ctrl", "Y"]]);
  }
  assert.deepEqual(formatShortcutCombo("Mod+Alt+Shift+D", "mac"), ["⌘", "⌥", "⇧", "D"]);
  assert.deepEqual(shortcutKeys("redo", "mac"), [["⌘", "⇧", "Z"]]);
  assert.ok(isMacUserAgent("MacIntel", ""));
  assert.ok(isMacUserAgent("", "Mozilla/5.0 (Macintosh)"));
  assert.ok(!isMacUserAgent("Win32", ""));
});

test("command and shortcut entries have three translations and non-conflicting scoped bindings", () => {
  for (const entries of [SHORTCUT_REGISTRY, EDITOR_COMMANDS]) {
    assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
    for (const { labelKey } of entries) {
      for (const locale of Object.values(messages)) {
        const label = labelKey.split(".").reduce<unknown>((node, key) =>
          node && typeof node === "object" ? Reflect.get(node, key) : undefined, locale);
        assert.ok(typeof label === "string" && label.trim(), labelKey);
      }
    }
  }
  assert.deepEqual(new Set(SHORTCUT_REGISTRY.map(item => item.category)), new Set(SHORTCUT_CATEGORIES));
  const used = new Set<string>();
  for (const item of SHORTCUT_REGISTRY) {
    assert.ok(item.scope && item.combos.length);
    for (const combo of item.combos) {
      const scope = item.scope === "selection" ? "editor" : item.scope;
      const chord = `${scope}:${combo}`;
      assert.ok(!used.has(chord), chord);
      used.add(chord);
    }
  }
});

test("physical shortcuts, Shift+E precedence and layout-specific question mark", () => {
  assert.equal(editorShortcut({ code: "KeyE", key: "E", shiftKey: true }), "toggleClips");
  assert.equal(editorShortcut({ code: "KeyE", key: "e" }), "effects");
  assert.equal(editorShortcut({ code: "KeyP", key: "P", shiftKey: true }), "addposition");
  assert.equal(editorShortcut({ code: "KeyK", key: "k", metaKey: true }), "palette");
  assert.equal(editorShortcut({ code: "KeyK", key: "K", ctrlKey: true, shiftKey: true }), undefined);
  assert.equal(editorShortcut({ code: "Minus", key: "?", shiftKey: true }), "shortcuts");
  assert.notEqual(editorShortcut({ code: "Slash", key: "?", altKey: true }), "shortcuts");
  assert.equal(editorShortcut({ code: "Space", key: " ", shiftKey: true }), "play");
  assert.equal(editorShortcut({ code: "KeyH", key: "H", shiftKey: true, ctrlKey: true }), "replace");
  assert.equal(editorShortcut({ code: "NumpadDecimal", key: "Delete" }), "remove");
  assert.equal(editorShortcut({ code: "Backspace", key: "Backspace", shiftKey: true }), "ripple");
  assert.equal(editorShortcut({ code: "Delete", key: "Unidentified" }), undefined);
  assert.equal(projectShortcut({ code: "KeyY", key: "z", ctrlKey: true }), "undo");
  assert.equal(projectShortcut({ code: "KeyZ", key: "y", ctrlKey: true }), "redo");
  assert.equal(projectShortcut({ code: "KeyZ", key: "Z", shiftKey: true, metaKey: true }), "redo");
  assert.equal(projectShortcut({ code: "KeyY", key: "y", metaKey: true }), undefined);
  assert.equal(projectShortcut({ code: "KeyS", key: "ы", ctrlKey: true }), "save");
  assert.equal(projectShortcut({ code: "KeyD", key: "s", metaKey: true }), "save");
});

test("layout-dependent project keys cannot also dispatch a physical clip shortcut", () => {
  for (const [code, key, action] of [["KeyD", "s", "save"], ["KeyX", "z", "undo"], ["KeyG", "y", "redo"]] as const) {
    const event = { code, key, ctrlKey: true };
    assert.equal(projectShortcut(event), action);
    assert.equal(editorShortcut(event), action);
  }
  assert.equal(editorShortcut({ code: "KeyD", key: "в", ctrlKey: true }), "duplicate");
});

test("shifted punctuation changes speed while playing and steps ten frames while paused", () => {
  for (const [code, playing, paused] of [["Comma", "slower", "backTen"], ["Period", "faster", "forwardTen"]]) {
    const key = { code, key: "", shiftKey: true };
    assert.equal(editorShortcut(key, "playing"), playing);
    assert.equal(editorShortcut(key), paused);
  }
  assert.equal(editorShortcut({ code: "ArrowLeft", key: "ArrowLeft", shiftKey: true }, "playing"), "backTen");
  assert.equal(editorShortcut({ code: "KeyO", key: "o", altKey: true }), "onionSkin");
  assert.equal(editorShortcut({ code: "KeyS", key: "s", altKey: true }), "scrub");
  assert.equal(editorShortcut({ code: "KeyK", key: "K", shiftKey: true }), "playAround");
});

test("navigation aliases, timeline nudging and focused canvas arrows share the shortcut catalog", () => {
  for (const [code, plain, shifted] of [
    ["Comma", "previousFrame", "backTen"], ["Period", "nextFrame", "forwardTen"],
    ["Home", "timelineStart", "workAreaStart"], ["End", "timelineEnd", "workAreaEnd"]
  ] as const) {
    assert.equal(editorShortcut({ code, key: code }), plain);
    assert.equal(editorShortcut({ code, key: code, shiftKey: true }), shifted);
    assert.equal(editorShortcut({ code, key: code, ctrlKey: true }), undefined);
  }
  for (const code of ["ArrowLeft", "ArrowRight"]) {
    assert.equal(editorShortcut({ code, key: code, altKey: true }), "nudgeFrame");
    assert.equal(editorShortcut({ code, key: code, altKey: true, shiftKey: true }), "nudgeTenFrames");
    assert.equal(editorShortcut({ code, key: code, altKey: true, metaKey: true }), undefined);
  }
  assert.deepEqual(shortcutKeys("nudgeTenFrames", "mac"), [["⌥", "⇧", "←"], ["⌥", "⇧", "→"]]);
  assert.deepEqual(shortcutKeys("nudgeCanvas", "windows"), [["←"], ["→"], ["↑"], ["↓"]]);
  assert.deepEqual(shortcutKeys("nudgeCanvasTen", "mac"), [["⇧", "←"], ["⇧", "→"], ["⇧", "↑"], ["⇧", "↓"]]);
  assert.equal(editorShortcut({ code: "ArrowUp", key: "ArrowUp" }), undefined);
  assert.equal(editorShortcut({ code: "ArrowRight", key: "ArrowRight" }), "nextFrame");
  for (const code of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
    assert.equal(editorShortcut({ code, key: code }, "canvas"), "nudgeCanvas");
    assert.equal(editorShortcut({ code, key: code, shiftKey: true }, "canvas"), "nudgeCanvasTen");
  }
  assert.equal(editorShortcut({ code: "Period", key: "." }, "canvas"), "nextFrame");
  assert.equal(editorShortcut({ code: "Comma", key: "?", shiftKey: true }, "canvas"), "shortcuts");
  assert.equal(editorShortcut({ code: "ArrowRight", key: "ArrowRight", altKey: true }, "canvas"), "nudgeFrame");
});

test("ranking prefers prefixes, words, substrings, then fuzzy matches; recency breaks ties", () => {
  const items = ["x-p-o-r-t", "Export", "File xport", "Xport BAS", "Xport SVG"].map(title => ({ id: title, title, category: "工程" }));
  const ids = (query: string, recent: string[] = []) => filterAndRankCommands(items, query, recent).map(item => item.id);
  assert.deepEqual(ids("xPort", ["Export", "Xport SVG"]), ["Xport SVG", "Xport BAS", "File xport", "Export", "x-p-o-r-t"]);
  assert.deepEqual(ids(" 工程   BAS "), ["Xport BAS"]);
  assert.deepEqual(ids("", ["Xport SVG", "File xport"]).slice(0, 3), ["Xport SVG", "File xport", "x-p-o-r-t"]);
  assert.deepEqual(ids("工程 hello"), []);
  const save = { id: "save", title: "保存工程", category: "项目", keywords: "save project", shortcut: "Ctrl+S" };
  for (const word of ["项目 Save", "保存", "pRoJeCt ctrl+s", "prjt", "保工"]) {
    assert.deepEqual(filterAndRankCommands([save], word), [save]);
  }
});
