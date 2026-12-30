import { computed, inject, onScopeDispose, provide, ref, shallowReactive, type InjectionKey } from "vue";
import { useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { editorShortcut, isMacUserAgent, projectShortcut, shortcutKeys, type CommandId, type ShortcutId } from "@/core/shortcuts";
import { isEditableEventTarget } from "@/utils/keyboard";

interface CommandAction {
  run: () => void;
  reason?: () => string;
  checked?: () => boolean;
}
type Actions = Partial<Record<CommandId, CommandAction>>;
const actionsKey: InjectionKey<Actions> = Symbol("editor commands");

/** The editor owns the callbacks; panel state never outlives its component. */
export function usePanelCommands(actions: Actions) {
  const registry = inject(actionsKey);
  if (!registry) return;
  Object.assign(registry, actions);
  onScopeDispose(() => {
    for (const id of Object.keys(actions) as CommandId[]) {
      if (registry[id] === actions[id]) delete registry[id];
    }
  });
}

export function provideEditorCommands(available: () => boolean, project: Actions) {
  const paletteOpen = ref(false);
  const shortcutsOpen = ref(false);
  const actions = shallowReactive<Actions>({
    ...project,
    shortcuts: { run: () => { shortcutsOpen.value = true; } }
  });
  provide(actionsKey, actions);

  const canOpen = () => available() && !shortcutsOpen.value && !document.querySelector("[role='dialog'], [role='alertdialog']");
  function open(palette: boolean) {
    if (!canOpen()) return;
    // A body-level dialog would be hidden behind the browser's fullscreen layer.
    if (document.fullscreenElement) {
      void document.exitFullscreen().then(() => open(palette)).catch(() => {});
      return;
    }
    if (palette) paletteOpen.value = true;
    else shortcutsOpen.value = true;
  }
  useEventListener(window, "keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const shortcut = editorShortcut(event);
    if (shortcut !== "palette" && shortcut !== "shortcuts") return;
    if (shortcut === "shortcuts" && (paletteOpen.value || isEditableEventTarget(event.target) || isEditableEventTarget(document.activeElement))) return;
    if (!paletteOpen.value && !canOpen()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (paletteOpen.value) paletteOpen.value = false;
    else open(shortcut === "palette");
  }, { capture: true });
  return { paletteOpen, shortcutsOpen, openPalette: () => open(true) };
}

export function useCommandLabels() {
  const { t } = useI18n();
  const platform = isMacUserAgent(navigator.platform, navigator.userAgent) ? "mac" : "windows";
  function keys(id: string) {
    return shortcutKeys(id, platform).map(combo => combo.map(key => /^[a-z]/.test(key) ? t(`commands.${key}`) : key));
  }
  const combo = (id: ShortcutId) => keys(id)[0]?.join("+");
  const shortcutText = (id: ShortcutId) => keys(id).map(chord => chord.join("+")).join(" / ");
  function describe(entry: { id: string; labelKey: string; category: string; keywords?: string }) {
    const english = (key: string) => t(key, {}, { locale: "en" });
    const categoryKey = `commands.${entry.category}`;
    const badges = keys(entry.id);
    return {
      title: t(entry.labelKey), category: t(categoryKey), badges,
      shortcut: badges.map(combo => combo.join("+")).join(" / "),
      keywords: [english(entry.labelKey), english(categoryKey), entry.keywords].join(" ")
    };
  }
  const paletteTitle = computed(() => `${t("commands.palette")} (${combo("palette")})`);
  return { keys, combo, shortcutText, describe, paletteTitle };
}

/** Keep native input undo, but never undo a project behind a focused dialog button. */
export function isolateDialogHistory(event: KeyboardEvent) {
  const action = projectShortcut(event);
  if (action === "undo" || action === "redo") event.stopPropagation();
}

export function useCommandActions() {
  const actions = inject(actionsKey);
  if (!actions) throw new Error("Missing editor command provider");
  return actions;
}
