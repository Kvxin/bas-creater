import { computed, onBeforeUnmount, shallowRef } from "vue";
import { useEventListener, useWindowSize } from "@vueuse/core";
import { computeVisibleWorkspaceLayout, DEFAULT_WORKSPACE_LAYOUT } from "@/core/editorPreferences";
import { useEditorPreferencesStore } from "@/stores/editorPreferences";
import { isEditableEventTarget } from "@/utils/keyboard";
import { editorShortcut } from "@/core/shortcuts";

type Side = "left" | "right";
type Panel = Side | "bottom";
const dimension = { left: "leftWidth", right: "rightWidth", bottom: "bottomHeight" } as const;

export function useWorkspaceLayout(enabled: () => boolean, sceneMode: () => boolean) {
  const preferences = useEditorPreferencesStore();
  const { width, height } = useWindowSize();
  const draft = shallowRef<{ panel: Panel; size: number }>();
  const visible = computed(() => {
    const patch = draft.value ? resizePatch(draft.value.panel, draft.value.size) : {};
    return computeVisibleWorkspaceLayout({ ...preferences.layout, ...patch }, width.value, height.value, sceneMode());
  });
  // When even one sidebar cannot fit beside the canvas, show the requested panel over it.
  const floating = computed(() => {
    const { leftCollapsed, rightCollapsed } = preferences.layout;
    if (leftCollapsed === rightCollapsed || visible.value.leftWidth || visible.value.rightWidth) return null;
    return leftCollapsed ? "right" : "left";
  });
  const shown = (side: Side) => visible.value[dimension[side]] > 0 || floating.value === side;

  function resizePatch(panel: Panel, size: number) {
    const key = panel === "bottom" && preferences.layout.timelineExpanded ? "expandedHeight" : dimension[panel];
    return { [key]: size };
  }

  function clampSize(panel: Panel, size: number) {
    const view = visible.value;
    return Math.min(view[`${panel}Max`], Math.max(view[`${panel}Min`], size));
  }

  function resizeBy(panel: Panel, delta: number) {
    const size = visible.value[dimension[panel]];
    const next = clampSize(panel, size + delta);
    if (next !== size) preferences.updateLayout(resizePatch(panel, next));
  }

  function resetPanel(panel: Panel) {
    const key = dimension[panel];
    preferences.updateLayout({
      [key]: DEFAULT_WORKSPACE_LAYOUT[key],
      ...(panel === "bottom" ? { timelineExpanded: false, expandedHeight: undefined } : {})
    });
  }

  let drag: { panel: Panel; start: number; size: number; latest: number } | undefined;
  let frame: number | undefined;
  const coordinate = (panel: Panel, event: MouseEvent) =>
    panel === "bottom" ? -event.clientY : panel === "right" ? -event.clientX : event.clientX;

  function startResize(panel: Panel, event: MouseEvent) {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    const start = coordinate(panel, event);
    drag = { panel, start, latest: start, size: visible.value[dimension[panel]] };
    document.body.classList.add("resizing", panel === "bottom" ? "resizing-row" : "resizing-column");
  }

  function flushResize() {
    frame = undefined;
    if (!drag) return;
    const { panel, start, size, latest } = drag;
    const next = clampSize(panel, size + latest - start);
    draft.value = next === size ? undefined : { panel, size: next };
  }

  function stopResize() {
    if (!drag) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    flushResize();
    drag = undefined;
    document.body.classList.remove("resizing", "resizing-row", "resizing-column");
    if (draft.value) preferences.updateLayout(resizePatch(draft.value.panel, draft.value.size));
    draft.value = undefined;
  }

  useEventListener("mousemove", event => {
    if (!drag) return;
    event.preventDefault();
    drag.latest = coordinate(drag.panel, event);
    frame ??= requestAnimationFrame(flushResize);
  });
  useEventListener("mouseup", event => {
    if (!drag || event.button !== 0) return;
    drag.latest = coordinate(drag.panel, event);
    stopResize();
  });
  useEventListener("blur", stopResize);
  useEventListener("mouseleave", stopResize);
  onBeforeUnmount(stopResize);

  let restoreSide: Side | undefined;
  function toggle(panel: Panel | "focus") {
    stopResize();
    const { leftCollapsed, rightCollapsed, timelineExpanded } = preferences.layout;
    if (panel === "bottom") {
      preferences.updateLayout({ timelineExpanded: !timelineExpanded });
    } else if (panel === "focus") {
      if (leftCollapsed && rightCollapsed) {
        preferences.updateLayout({ leftCollapsed: restoreSide === "left", rightCollapsed: restoreSide === "right" });
        restoreSide = undefined;
      } else {
        restoreSide = leftCollapsed ? "left" : rightCollapsed ? "right" : undefined;
        preferences.updateLayout({ leftCollapsed: true, rightCollapsed: true });
      }
    } else {
      restoreSide = undefined;
      preferences.updateLayout({
        ...(visible.value.compact ? { leftCollapsed: true, rightCollapsed: true } : {}),
        [`${panel}Collapsed`]: shown(panel)
      });
    }
  }

  useEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented || event.isComposing || !enabled()) return;
    const action = editorShortcut(event);
    if (action !== "panelLeft" && action !== "panelRight" && action !== "panelFocus" && action !== "panelBottom") return;
    const controls = "[role='slider'], [role='combobox'], [role='listbox']";
    if (isEditableEventTarget(event.target, controls) || isEditableEventTarget(document.activeElement, controls)
      || document.querySelector("[role='dialog'], [role='alertdialog']")) return;
    event.preventDefault();
    if (!event.repeat) toggle(action === "panelBottom" ? "bottom" : action === "panelFocus" ? "focus" : action === "panelRight" ? "right" : "left");
  });

  return { visible, floating, shown, toggle, startResize, resizeBy, resetPanel };
}
