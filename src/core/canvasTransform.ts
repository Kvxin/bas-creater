import type { AnyDanmu } from "@/types/danmu";

export interface ElementRect {
  width: number;
  height: number;
}

export interface CanvasDraftGeometry {
  x: number;
  y: number;
  scale: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
}

export const DEFAULT_MIN_CANVAS_SCALE = 0.1;

const clampUnit = (value: number) => Math.min(Math.max(value, 0), 1);
const roundStyleNumber = (value: number) => Number(value.toFixed(4));

/**
 * 返回 `public/bas.js` 在 `DefPath` 渲染中已直接作用到 `<svg>` 上的基础缩放倍率。
 *
 * - 有 `viewBox` 时：`bas.js` 把 `width` / `height` 属性直接乘以 `o.scale || 1`；
 * - 无 `viewBox` 时：`bas.js` 在 `<svg>` 上写 `style="transform:scale(o.scale);transform-origin:0 0;"`。
 * 两分支均在 `o.scale` 为非正数/未设置时退回 `1`。
 */
export const resolveBasAppliedPathScale = (danmu: Pick<AnyDanmu, "type" | "scale">): number => {
  if (danmu.type !== "path") return 1;
  const raw = danmu.scale;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 1;
};

/**
 * 将从 BAS DOM 布局盒（`offsetWidth`/`offsetHeight`）测得的尺寸还原为未乘 `scale` 的基态尺寸。
 *
 * - `DefText` / `DefButton`：`scale` 作用在外层 CSS `transform`，布局尺寸未包含 `scale`；
 * - 无 `viewBox` 的 `DefPath`：`scale` 作用在 `<svg>` 的 CSS `transform`，布局尺寸未包含 `scale`；
 * - 带非空 `viewBox` 的 `DefPath`：`bas.js` 直接把 `<svg>` 的 `width`/`height` 属性乘以 `scale`，
 *   布局尺寸已包含一次 `scale`，必须除以 `appliedScale` 还原基态尺寸，否则选框会出现 `scale²` 双重缩放。
 */
export const normalizeMeasuredDanmuRect = (danmu: AnyDanmu, measured: ElementRect): ElementRect => {
  if (danmu.type === "path" && typeof danmu.viewBox === "string" && danmu.viewBox.trim().length > 0) {
    const appliedScale = resolveBasAppliedPathScale(danmu);
    return {
      width: measured.width / appliedScale,
      height: measured.height / appliedScale
    };
  }
  return {
    width: measured.width,
    height: measured.height
  };
};

/**
 * 规范化画布草稿的旋转与锚点字段：仅 `DefText` 支持 `rotateX/Y/Z` 与 `anchorX/Y`，
 * `DefButton` / `DefPath` 统一归零，避免残留模型字段污染选框与拖拽。
 */
export const resolveCanvasDraftTransformFields = (danmu: AnyDanmu) => {
  if (danmu.type !== "text") {
    return {
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0,
      anchorX: 0,
      anchorY: 0
    };
  }
  return {
    rotateX: danmu.rotateX ?? 0,
    rotateY: danmu.rotateY ?? 0,
    rotateZ: danmu.rotateZ ?? 0,
    anchorX: clampUnit(danmu.anchorX ?? 0),
    anchorY: clampUnit(danmu.anchorY ?? 0)
  };
};

/**
 * 判定弹幕在当前状态下是否禁止画布 2D 变换手势：
 * 仅对 `text` 检查 `rotateX`/`rotateY`（`button` 与 `path` 在 `bas.js` 中无 3D 旋转，不被残留字段误锁）。
 */
export const isDanmuCanvasTransformUnsupported = (
  danmu: AnyDanmu,
  options: { hasParentWithoutGeometry?: boolean; cameraRig?: boolean; minScale?: number } = {}
): boolean => {
  const minScale = options.minScale ?? DEFAULT_MIN_CANVAS_SCALE;
  const hasUnsupported3DRotation = danmu.type === "text" && (Boolean(danmu.rotateX) || Boolean(danmu.rotateY));
  return (
    Boolean(options.hasParentWithoutGeometry) ||
    Boolean(options.cameraRig) ||
    hasUnsupported3DRotation ||
    !Number.isFinite(danmu.scale ?? 1) ||
    (danmu.scale ?? 1) < minScale
  );
};

/**
 * 生成画布手势预览期间写入外层 `.bas-danmaku-item` 的 CSS `transform` 字符串，
 * 与 `public/bas.js` 的 DOM 渲染模型保持 100% 对齐，避免拖拽/角手柄缩放跳变。
 */
export const buildActualElementTransform = (danmu: AnyDanmu, draft: CanvasDraftGeometry): string => {
  const translate = `translate(${roundStyleNumber(draft.x)}px, ${roundStyleNumber(draft.y)}px)`;

  if (danmu.type === "path") {
    const appliedScale = resolveBasAppliedPathScale(danmu);
    const relativeScale = draft.scale / appliedScale;
    return Math.abs(relativeScale - 1) <= 1e-4 ? translate : `${translate} scale(${roundStyleNumber(relativeScale)})`;
  }

  if (danmu.type === "button") {
    return `${translate} scale(${roundStyleNumber(draft.scale)})`;
  }

  return [
    translate,
    `rotateX(${roundStyleNumber(draft.rotateX)}deg)`,
    `rotateY(${roundStyleNumber(draft.rotateY)}deg)`,
    `rotate(${roundStyleNumber(draft.rotateZ)}deg)`,
    `scale(${roundStyleNumber(draft.scale)})`
  ].join(" ");
};
