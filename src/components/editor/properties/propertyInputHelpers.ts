import type { CoordinateReferenceSize } from "@/core/coordinates";
import { evaluateNumericExpression } from "@/core/numericExpression";

/** 从输入框失去焦点或回车时提交有效数值；按 Escape 还原焦点前的值。 */
export const handleNumericInputFocus = (event: FocusEvent) => {
  const input = event.target as HTMLInputElement;
  delete input.dataset.cancelled;
  input.dataset.originalValue = input.value;
};

export const handleNumericInputKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) return;
  const input = event.target as HTMLInputElement;
  if (event.key === "Escape") {
    input.dataset.cancelled = "true";
    input.value = input.dataset.originalValue ?? "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    event.preventDefault();
    input.blur();
  } else if (event.key === "Enter") {
    event.preventDefault();
    input.blur();
  }
};

export const handleNumericInputChange = (event: Event, commit: (value: string) => void) => {
  const input = event.target as HTMLInputElement;
  if (input.dataset.cancelled) {
    delete input.dataset.cancelled;
    return;
  }
  const value = evaluateNumericExpression(input.value);
  if (value === null) input.value = input.dataset.originalValue ?? "";
  else commit(`${value}${input.value.trimEnd().endsWith("%") ? "%" : ""}`);
};

export type PercentageField = "x" | "y" | "fontSize" | "width" | "height";
export type KeyframePercentageField = Extract<PercentageField, "x" | "y" | "fontSize">;
export type AnchorAxis = "x" | "y";

export const isUnsetPropertyValue = (value: unknown) => value === undefined || value === null || value === "";

/**
 * 在像素与百分比之间换算属性值。
 *
 * BAS 将子坐标数值也按根画布尺寸归一化，父尺寸只在渲染时相乘。
 */
export const convertPercentagePropertyValue = (
  field: PercentageField,
  value: unknown,
  enabled: boolean,
  reference: CoordinateReferenceSize | null | undefined
) => {
  const size = field === "y" || field === "height" ? reference?.height : reference?.width;
  const numeric = Number.parseFloat(String(value));
  if (!size || !Number.isFinite(size) || size <= 0 || !Number.isFinite(numeric)) return null;
  const wasPercent = typeof value === "string" && value.trim().endsWith("%");
  if (wasPercent === enabled) return value;
  return enabled ? `${(numeric / size) * 100}%` : (numeric * size) / 100;
};

/** 解析 `#RGB`、`#RRGGBB`、`0xRRGGBB` 或 24 位十进制颜色为 `[0, 0xffffff]` 整数，非法值返回 `null`。 */
export const parseColorHexInput = (val: string | number | null | undefined): number | null => {
  if (typeof val === "number") {
    return Number.isInteger(val) && val >= 0 && val <= 0xffffff ? val : null;
  }
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const expanded = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
      return Number.parseInt(expanded, 16);
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return Number.parseInt(hex, 16);
    }
    return null;
  }

  if (/^0[xX][0-9a-fA-F]{1,6}$/.test(trimmed)) {
    return Number.parseInt(trimmed.slice(2), 16);
  }

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 0xffffff ? parsed : null;
  }

  return null;
};

/** 将任意合法颜色值规范格式化为大写 `#RRGGBB`（空值或非法值返回空串）。 */
export const formatColorHexInput = (val: string | number | null | undefined): string => {
  const parsed = parseColorHexInput(val);
  if (parsed === null) return "";
  return `#${parsed.toString(16).padStart(6, "0").toUpperCase()}`;
};

/** 提交文本颜色输入框变更：合法值规范显示为 `#RRGGBB` 并以 24 位整数提交，非法值还原焦点前内容。 */
export const handleColorInputChange = (event: Event, commit: (colorInt: number) => void) => {
  const input = event.target as HTMLInputElement;
  if (input.dataset.cancelled) {
    delete input.dataset.cancelled;
    return;
  }
  const parsed = parseColorHexInput(input.value);
  if (parsed === null) {
    input.value = input.dataset.originalValue ?? "";
    return;
  }
  input.value = formatColorHexInput(parsed);
  commit(parsed);
};

/** 将 `0xRRGGBB`、`#RRGGBB`、`#RGB` 或数值转换为 `<input type="color">` 需要的 `#rrggbb`。 */
export const toHtmlColor = (val: string | number | undefined): string => {
  const parsed = parseColorHexInput(val);
  if (parsed === null) return "#000000";
  return `#${parsed.toString(16).padStart(6, "0")}`;
};

export const formatAnimationSeconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
