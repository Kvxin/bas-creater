import { KEYFRAME_CHANNEL_SPECS } from "./keyframeChannels";

export const SHORTCUT_CATEGORIES = ["playback", "timeline", "keyframes", "canvas", "project"] as const;
type Category = (typeof SHORTCUT_CATEGORIES)[number];
type KeyScope = "editor" | "canvas" | "playing";
type Scope = KeyScope | "selection" | "search" | "replace" | "path" | "scene" | "text" | "toolbar" | "motion" | "workArea" | "marquee";
export type ShortcutPlatform = "mac" | "windows" | "linux";

export function isMacUserAgent(platform: string, userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform || userAgent);
}

export function formatShortcutCombo(combo: string, platform: ShortcutPlatform): string[] {
  const modifiers: Record<string, string> = platform === "mac"
    ? { Mod: "⌘", Alt: "⌥", Shift: "⇧" }
    : { Mod: "Ctrl" };
  return combo.split("+").map(key => modifiers[key] ?? key);
}

function binding<const T extends string>(category: Category, id: T, combo: string, scope: Scope = "editor", ...other: string[]) {
  return { id, labelKey: `commands.${id}`, category, scope, combos: [combo, ...other], kind: "keyboard" as const };
}

function gesture<const T extends string>(category: Category, id: T, combo: string, scope: string, ...other: string[]) {
  return { ...binding(category, id, combo, "editor", ...other), scope, kind: "pointer" as const };
}

export const SHORTCUT_REGISTRY = [
  binding("playback", "play", "Space", "editor", "Shift+Space"),
  binding("playback", "previousFrame", "←", "editor", ","),
  binding("playback", "nextFrame", "→", "editor", "."),
  binding("playback", "backTen", "Shift+←", "editor", "Shift+,"),
  binding("playback", "forwardTen", "Shift+→", "editor", "Shift+."),
  binding("playback", "slower", "Shift+,", "playing"),
  binding("playback", "faster", "Shift+.", "playing"),
  binding("playback", "playAround", "Shift+K"),
  binding("playback", "scrub", "Alt+S"),
  binding("canvas", "onionSkin", "Alt+O"),
  binding("project", "panelLeft", "Mod+B"),
  binding("project", "panelRight", "Mod+Alt+B"),
  binding("project", "panelBottom", "Mod+J"),
  binding("project", "panelFocus", "Mod+Shift+B"),
  binding("playback", "timelineStart", "Home"),
  binding("playback", "timelineEnd", "End"),
  binding("playback", "workAreaStart", "Shift+Home"),
  binding("playback", "workAreaEnd", "Shift+End"),
  binding("playback", "loop", "L"),
  binding("playback", "areaIn", "I"),
  binding("playback", "areaOut", "O"),
  binding("playback", "areaClear", "Alt+X"),
  binding("playback", "marker", "M"),
  binding("playback", "previousMarker", "["),
  binding("playback", "nextMarker", "]"),
  binding("playback", "previousManual", "Shift+["),
  binding("playback", "nextManual", "Shift+]"),
  binding("playback", "dismissToolbar", "Escape", "toolbar"),
  binding("playback", "cancelArea", "Escape", "workArea"),
  gesture("playback", "clearAreaByClick", "doubleClick", "workArea"),
  gesture("playback", "editMarker", "doubleClick", "marker"),
  gesture("playback", "removeMarker", "Alt+click", "marker"),
  gesture("playback", "cancelSnap", "Shift+drag", "ruler"),
  binding("timeline", "selectAll", "Mod+A"),
  binding("timeline", "selectForward", "A"),
  binding("timeline", "selectBackward", "Shift+A"),
  binding("timeline", "copy", "Mod+C"),
  binding("timeline", "cut", "Mod+X"),
  binding("timeline", "paste", "Mod+V"),
  binding("timeline", "copyStyle", "Mod+Shift+C"),
  binding("timeline", "pasteStyle", "Mod+Shift+V"),
  binding("timeline", "duplicate", "Mod+D"),
  binding("timeline", "split", "Mod+Shift+D"),
  binding("timeline", "group", "Mod+G"),
  binding("timeline", "ungroup", "Mod+Shift+G"),
  binding("timeline", "trimStart", "Alt+["),
  binding("timeline", "trimEnd", "Alt+]"),
  binding("timeline", "nudgeFrame", "Alt+←", "selection", "Alt+→"),
  binding("timeline", "nudgeTenFrames", "Alt+Shift+←", "selection", "Alt+Shift+→"),
  binding("timeline", "remove", "Delete", "editor", "Backspace"),
  binding("timeline", "ripple", "Shift+Delete", "editor", "Shift+Backspace"),
  binding("timeline", "fitTimeline", "Shift+Z"),
  binding("timeline", "razor", "C"),
  binding("timeline", "selectTool", "V"),
  // Shift+E is consumed before the channel shortcuts in the timeline.
  binding("timeline", "toggleClips", "Shift+E"),
  binding("timeline", "find", "Mod+F", "editor", "Mod+Shift+F"),
  binding("timeline", "replace", "Mod+H", "editor", "Mod+Shift+H"),
  binding("timeline", "findNext", "Enter", "search"),
  binding("timeline", "findPrevious", "Shift+Enter", "search"),
  binding("timeline", "replaceOne", "Enter", "replace"),
  binding("timeline", "replaceAll", "Mod+Alt+Enter", "replace"),
  binding("timeline", "closeSearch", "Escape", "search"),
  binding("timeline", "cancelMarquee", "Escape", "marquee"),
  gesture("timeline", "extendTimeline", "Shift+drag", "timelineMarquee", "Mod+drag"),
  gesture("timeline", "zoomTimeline", "Mod+wheel", "timeline"),
  gesture("timeline", "multiSelect", "Shift+click", "clips", "Mod+click"),
  gesture("timeline", "cloneDrag", "Alt+drag", "clip"),
  gesture("timeline", "stretchClip", "Alt+drag", "clipEdge"),
  gesture("timeline", "razorAll", "Alt+click", "razor"),
  ...KEYFRAME_CHANNEL_SPECS.flatMap(({ id, shortcut }) => shortcut ? [
    binding("keyframes", id, shortcut, "selection"),
    ...(id === "effects" ? [] : [binding("keyframes", `add${id}`, `Shift+${shortcut}`, "selection")])
  ] : []),
  binding("keyframes", "reveal", "U", "selection"),
  gesture("keyframes", "stretchKeys", "Alt+drag", "keyframeEdge"),
  gesture("keyframes", "multiKeys", "Shift+click", "keyframe", "Mod+click"),
  gesture("canvas", "pan", "middleDrag", "canvas", "Alt+drag"),
  gesture("canvas", "zoomCanvas", "wheel", "canvas"),
  gesture("canvas", "multiCanvas", "Shift+click", "canvas", "Mod+click"),
  gesture("canvas", "extendMarquee", "Shift+drag", "marquee", "Mod+drag"),
  gesture("canvas", "editText", "doubleClick", "text"),
  gesture("canvas", "editPath", "doubleClick", "path"),
  gesture("canvas", "moveFreely", "Shift+drag", "canvas"),
  gesture("canvas", "constrainPath", "Shift+drag", "node"),
  gesture("canvas", "constrainMotion", "Shift+drag", "motion"),
  gesture("canvas", "scaleHandle", "drag", "scaleHandle"),
  gesture("canvas", "orbit", "rightDrag", "scene"),
  gesture("canvas", "scenePan", "middleDrag", "scene", "drag"),
  gesture("canvas", "sceneZoom", "wheel", "scene"),
  binding("canvas", "nudgeCanvas", "←", "canvas", "→", "↑", "↓"),
  binding("canvas", "nudgeCanvasTen", "Shift+←", "canvas", "Shift+→", "Shift+↑", "Shift+↓"),
  binding("canvas", "exitNudge", "Escape", "canvas"),
  binding("canvas", "removeNode", "Delete", "path", "Backspace"),
  binding("canvas", "exitPath", "Escape", "path"),
  binding("canvas", "cancelMotion", "Escape", "motion"),
  binding("canvas", "cancelScene", "Escape", "scene"),
  binding("canvas", "commitText", "Mod+Enter", "text"),
  binding("canvas", "commitButton", "Enter", "text"),
  binding("canvas", "cancelText", "Escape", "text"),
  binding("project", "save", "Mod+S"),
  binding("project", "undo", "Mod+Z"),
  binding("project", "redo", "Mod+Shift+Z", "editor", "Ctrl+Y"),
  binding("project", "palette", "Mod+K"),
  binding("project", "shortcuts", "?")
];

export type ShortcutId = (typeof SHORTCUT_REGISTRY)[number]["id"];
const byId = new Map<string, (typeof SHORTCUT_REGISTRY)[number]>(SHORTCUT_REGISTRY.map(entry => [entry.id, entry]));

export function shortcutKeys(id: string, platform: ShortcutPlatform): string[][] {
  const combos = byId.get(id)?.combos ?? [];
  return combos.filter(combo => platform !== "mac" || combo !== "Ctrl+Y").map(combo => formatShortcutCombo(combo, platform));
}

const keyboardBindings = new Map<string, ShortcutId>();
const canvasBindings = new Map<string, ShortcutId>();
const playingBindings = new Map<string, ShortcutId>();
for (const item of SHORTCUT_REGISTRY) {
  if (item.kind !== "keyboard") continue;
  if (item.scope !== "editor" && item.scope !== "selection" && item.scope !== "canvas" && item.scope !== "playing") continue;
  const bindings = item.scope === "canvas" ? canvasBindings : item.scope === "playing" ? playingBindings : keyboardBindings;
  for (const combo of item.combos) bindings.set(combo, item.id);
}

interface KeyStroke {
  code: string;
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const keyNames: Record<string, string> = {
  ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", BracketLeft: "[", BracketRight: "]", Comma: ",", Period: "."
};

/** The layout determines '?' and deletion (including Delete on the numeric keypad). */
function resolveShortcut(event: KeyStroke, scope: KeyScope = "editor"): ShortcutId | undefined {
  const mod = event.ctrlKey || event.metaKey;
  if (event.key === "?" && !mod && !event.altKey) return keyboardBindings.get("?");
  const code = event.code;
  let key = keyNames[code] ?? (code?.startsWith("Key") ? code.slice(3) : code || event.key?.toUpperCase());
  if (event.key === "Delete" || event.key === "Backspace") key = event.key;
  else if (code === "Delete" || code === "Backspace") return;
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    const specific = keyboardBindings.get(`Ctrl+${key}`);
    if (specific) return specific;
  }
  const combo = `${mod ? "Mod+" : ""}${event.altKey ? "Alt+" : ""}${event.shiftKey ? "Shift+" : ""}${key}`;
  const scoped = scope === "canvas" ? canvasBindings : scope === "playing" ? playingBindings : undefined;
  return scoped?.get(combo) ?? keyboardBindings.get(combo);
}

/** History uses the typed letter. Save historically accepts either the letter or the physical key. */
export function projectShortcut(event: KeyStroke): ShortcutId | undefined {
  const letter = event.key?.toUpperCase();
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) return;
  const physical = event.code?.replace(/^Key/, "");
  if ([letter, physical].some(key => keyboardBindings.get(`Mod+${key}`) === "save")) return "save";
  return resolveShortcut({ code: "", key: letter, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    shiftKey: event.shiftKey, altKey: event.altKey });
}

export function editorShortcut(event: KeyStroke, scope: KeyScope = "editor"): ShortcutId | undefined {
  // 同一事件会到达面板与工程监听器；布局映射出的保存、撤销或重做不能再触发物理键对应的剪辑。
  if (event.ctrlKey || event.metaKey) {
    const project = projectShortcut(event);
    if (project === "save" || project === "undo" || project === "redo") return project;
  }
  return resolveShortcut(event, scope);
}

function command<const T extends string>(id: T, category: Category | "create", keywords = "") {
  return { id, category, keywords, labelKey: `commands.${id}` };
}

/** Order is also the default order for commands without a recent invocation. */
export const EDITOR_COMMANDS = [
  command("newText", "create", "add text danmaku"), command("newButton", "create", "interactive"),
  command("newPath", "create", "vector"), command("newTrack", "create"),
  command("trackCamera", "create", "3d camera"), command("clipCamera", "create", "3d camera"),
  command("importBas", "create", "script"), command("importSvg", "create", "vector"),
  command("importSubtitle", "create", "lyrics srt lrc ass ssa"), command("importAudio", "create", "sound music"),
  command("save", "project"), command("exportBas", "project", "export"), command("bundle", "project", "pack collect"),
  command("settings", "project", "preferences"), command("projects", "project", "back close"),
  command("play", "playback", "pause"), command("loop", "playback"), command("areaLoop", "playback"),
  command("areaIn", "playback"), command("areaOut", "playback"), command("areaClear", "playback"),
  command("marker", "playback"), command("fitTimeline", "timeline", "zoom"), command("snap", "timeline"),
  command("follow", "playback"), command("autoKeyframe", "keyframes"),
  command("split", "timeline"), command("trimStart", "timeline"), command("trimEnd", "timeline"),
  command("group", "timeline"), command("ungroup", "timeline"), command("duplicate", "timeline", "clone"),
  command("ripple", "timeline"), command("selectAll", "timeline"),
  command("fitCanvas", "canvas", "zoom"), command("resetZoom", "canvas", "zoom"),
  command("guides", "canvas", "safe area thirds"), command("smartGuides", "canvas", "snap"),
  command("scene", "canvas", "3d viewport"), command("cameraPreview", "canvas"),
  command("checkerboard", "canvas", "transparency"), command("theme", "canvas", "dark light"),
  command("shortcuts", "project", "help keyboard hotkeys")
];
export type CommandId = (typeof EDITOR_COMMANDS)[number]["id"];

interface SearchItem {
  id: string;
  title: string;
  category: string;
  keywords?: string;
  shortcut?: string;
}

function score(field: string, term: string) {
  if (field.startsWith(term)) return 4;
  if (field.split(/[\s+/()·-]/).some(word => word.startsWith(term))) return 3;
  if (field.includes(term)) return 2;
  let offset = 0;
  for (const char of term) {
    const index = field.indexOf(char, offset);
    if (index < 0) return 0;
    offset = index + char.length;
  }
  return 1;
}

export function filterAndRankCommands<T extends SearchItem>(items: readonly T[], query: string, recent: readonly string[] = []): T[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.flatMap(item => {
    const rank = recent.indexOf(item.id);
    let weight = rank >= 0 && rank < 5 ? 5 - rank : 0;
    if (terms.length) {
      const fields = [item.title, item.category, item.shortcut, item.keywords].map(value => value?.toLowerCase() ?? "");
      for (const term of terms) {
        const best = Math.max(...fields.map(field => score(field, term)));
        if (!best) return [];
        weight += best * 10;
      }
    }
    return [{ item, weight }];
  }).sort((a, b) => b.weight - a.weight).map(({ item }) => item);
}
