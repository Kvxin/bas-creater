const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/**
 * 安全判断事件目标或当前焦点节点是否位于可编辑表单/富文本控件内。
 *
 * `window.dispatchEvent(new KeyboardEvent(...))` 触发时 `event.target` 为 `Window`
 * 而非 `HTMLElement`（没有 `.matches` / `.closest`）；此处按能力特征检查避免抛出 `TypeError`。
 */
export const isEditableEventTarget = (
  target: EventTarget | null | undefined,
  extraSelector?: string
): boolean => {
  if (!target || typeof target !== "object") return false;
  const candidate = target as {
    isContentEditable?: unknown;
    matches?: unknown;
    closest?: unknown;
    parentElement?: EventTarget | null;
  };
  if (candidate.isContentEditable === true) return true;
  const selector = extraSelector ? `${EDITABLE_SELECTOR}, ${extraSelector}` : EDITABLE_SELECTOR;
  if (typeof candidate.matches === "function" && (candidate.matches as (s: string) => boolean)(selector)) {
    return true;
  }
  if (typeof candidate.closest === "function" && Boolean((candidate.closest as (s: string) => unknown)(selector))) {
    return true;
  }
  if (candidate.parentElement && candidate.parentElement !== target) {
    return isEditableEventTarget(candidate.parentElement, extraSelector);
  }
  return false;
};
