import { inject, onScopeDispose, watch, type InjectionKey, type WatchSource } from "vue";
import { stepNumericValue, type NumericStepOptions } from "@/core/numericExpression";

// A selection change can reuse the same input with the same displayed value.
export const numericEditScope: InjectionKey<WatchSource<unknown>> = Symbol("numericEditScope");

export function useNumericScrub(options: {
  read: () => number | null;
  settings: () => NumericStepOptions;
  preview: (value: number) => void;
  commit: (value: number) => void;
  cancel: () => void;
  focus: () => void;
}) {
  const scope = inject(numericEditScope, null);
  let release: (() => void) | undefined;
  let unwatch: (() => void) | undefined;
  function reset() {
    release?.();
    release = undefined;
    unwatch?.();
    unwatch = undefined;
  }
  function cancel() {
    reset();
    options.cancel();
  }
  function begin() {
    if (scope && !unwatch) unwatch = watch(scope, cancel);
  }
  onScopeDispose(cancel);

  function start(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || release) return;
    event.preventDefault();
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const initial = options.read();
    if (initial === null) return options.focus();
    const { pointerId, clientX } = event;
    target.setPointerCapture(pointerId);
    begin();
    let active = false;
    let pending = initial;
    let frame: number | undefined;
    function sample(e: PointerEvent) {
      const dx = Math.round(e.clientX - clientX);
      if (!active && Math.abs(dx) <= 3) return;
      active = true;
      pending = stepNumericValue(initial!, dx, { ...options.settings(), shiftKey: e.shiftKey, altKey: e.altKey });
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      sample(e);
      if (!active || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        options.preview(pending);
      });
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      sample(e);
      reset();
      if (!active) options.focus();
      else if (pending === initial) options.cancel();
      else options.commit(pending);
    }
    function interrupted(e: PointerEvent) {
      if (e.pointerId === pointerId) cancel();
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", interrupted);
    target.addEventListener("lostpointercapture", interrupted);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    release = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", interrupted);
      target.removeEventListener("lostpointercapture", interrupted);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    };
  }
  return { start, begin, reset, cancel };
}
