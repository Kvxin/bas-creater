import { onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import { planSceneLayerDrop, type SceneLayer } from "@/core/sceneOutliner";
import { useTimelineStore } from "@/stores/timeline";

export function useSceneLayerDrag(list: Ref<HTMLElement | null>, layers: Readonly<Ref<SceneLayer[]>>) {
  const timeline = useTimelineStore();
  const insertion = shallowRef<{ id: string; before: boolean }>();
  const blocked = ref(false);
  let pointer: { id: number; source: string; x: number; y: number } | undefined;
  let frame = 0;

  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pointer = undefined;
    insertion.value = undefined;
    blocked.value = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", escape);
    window.removeEventListener("blur", cancel);
  }

  function escape(event: KeyboardEvent) {
    if (event.key === "Escape") cancel();
  }

  function update() {
    frame = 0;
    const viewport = list.value;
    if (!pointer || !viewport) return;
    const { x, y, source } = pointer;
    const bounds = viewport.getBoundingClientRect();
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-scene-clip]");
    const id = row?.dataset.sceneClip;
    if (!id || !row || !viewport.contains(row)) {
      insertion.value = undefined;
      blocked.value = false;
      return;
    }
    const rect = row.getBoundingClientRect();
    const before = y < rect.top + rect.height / 2;
    if (id !== insertion.value?.id || before !== insertion.value?.before) {
      blocked.value = planSceneLayerDrop(layers.value, source, id, before) === null;
      insertion.value = { id, before };
    }
    const previous = viewport.scrollTop;
    if (y < bounds.top + 16) viewport.scrollTop -= 6;
    else if (y > bounds.bottom - 16) viewport.scrollTop += 6;
    if (viewport.scrollTop !== previous) frame = requestAnimationFrame(update);
  }

  function move(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (!frame) frame = requestAnimationFrame(update);
  }

  function finish(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const source = pointer.source;
    move(event);
    cancelAnimationFrame(frame);
    update();
    const anchor = insertion.value;
    cancel();
    if (anchor && !timeline.moveSceneLayer(source, anchor.id, anchor.before)) blocked.value = true;
  }

  function start(event: PointerEvent, layer: SceneLayer) {
    if (pointer || event.button !== 0 || layer.trackLocked || timeline.isPlaying) return;
    event.preventDefault();
    blocked.value = false;
    pointer = { id: event.pointerId, source: layer.clipId, x: event.clientX, y: event.clientY };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
  }

  watch([layers, () => timeline.isPlaying], cancel);
  onScopeDispose(cancel);
  return { insertion, blocked, start, cancel };
}
