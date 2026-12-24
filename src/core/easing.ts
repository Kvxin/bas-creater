/**
 * BAS 原生缓动曲线（Easing）纯领域模块：
 * - 统一维护 CSS / BAS 标准预设与 `cubic-bezier(x1, y1, x2, y2)` 解析、校验与规范化；
 * - 数值求值支持过冲曲线（y 可超出 [0, 1]），由调用方按属性语义决定是否钳制（如 opacity / color）；
 * - 提供基于 De Casteljau 的任意区间精确细分（先反解 x(u)=t，再细分并重归一化），并含过冲除零阈值保护。
 */

export const EASING_PRESETS = ["linear", "ease", "ease-in", "ease-out", "ease-in-out"] as const;
export type EasingPreset = (typeof EASING_PRESETS)[number];
export type CubicBezierPoints = readonly [number, number, number, number];

export const STEPS_POSITIONS = ["jump-start", "jump-end", "jump-none", "jump-both", "start", "end"] as const;
export type StepsPosition = (typeof STEPS_POSITIONS)[number];
export type NormalizedStepsPosition = "end" | "start" | "jump-none" | "jump-both";

export interface StepsEasing {
  count: number;
  position: NormalizedStepsPosition;
}

export interface StepsJumpEvent {
  timeMs: number;
  progress: number;
}

export const PRESET_CUBIC_BEZIERS: Readonly<Record<Exclude<EasingPreset, "linear">, CubicBezierPoints>> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1]
};

const PRESET_SET: ReadonlySet<string> = new Set(EASING_PRESETS);
const CUBIC_BEZIER_RE =
  /^cubic-bezier\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*\)$/i;
const STEPS_EASING_RE =
  /^steps\(\s*([+-]?\d+)\s*(?:,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/i;
const STEP_BOUNDARY_EPSILON = 1e-9;

const MAX_NORMALIZED_CONTROL_Y = 50;
const MIN_RENORMALIZE_DELTA_Y = 1e-4;
const MIN_RENORMALIZE_DELTA_X = 1e-6;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const roundBezier = (value: number): number => {
  const rounded = Number(value.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
};

export const normalizeStepsPosition = (position: StepsPosition): NormalizedStepsPosition => {
  if (position === "jump-start" || position === "start") return "start";
  if (position === "jump-end" || position === "end") return "end";
  return position;
};

export const parseStepsEasing = (raw: string | undefined): StepsEasing | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "step-start") return { count: 1, position: "start" };
  if (lower === "step-end") return { count: 1, position: "end" };
  const match = trimmed.match(STEPS_EASING_RE);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count < 1) return null;
  const rawPos = (match[2]?.toLowerCase() ?? "end") as StepsPosition;
  const position = normalizeStepsPosition(rawPos);
  if (position === "jump-none" && count < 2) return null;
  return { count, position };
};

export const formatStepsEasing = (steps: StepsEasing): string =>
  `steps(${steps.count}, ${normalizeStepsPosition(steps.position)})`;

export const isStepsEasing = (easing: string | undefined): boolean => parseStepsEasing(easing) !== null;

export const evaluateStepsEasing = (steps: StepsEasing, progress: number): number => {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  const pos = normalizeStepsPosition(steps.position);
  const stepIndex = Math.min(
    steps.count - 1,
    Math.max(0, Math.floor(progress * steps.count + STEP_BOUNDARY_EPSILON))
  );
  const currentStep = pos === "start" || pos === "jump-both" ? stepIndex + 1 : stepIndex;
  const jumps = pos === "jump-none" ? steps.count - 1 : pos === "jump-both" ? steps.count + 1 : steps.count;
  return currentStep / jumps;
};

/**
 * 返回 `steps(...)` 在区间 `[startMs, endMs]` 内的全部连续跳变事件（含 `start`/`jump-both` 在 `startMs` 的瞬时跳变），
 * 供 `EffectPoint` 透明度曲线与零时长串联 `then set` 合流使用。
 */
export const getStepsJumpEvents = (steps: StepsEasing, startMs: number, endMs: number): StepsJumpEvent[] => {
  const span = endMs - startMs;
  if (span <= 0) return [];
  const pos = normalizeStepsPosition(steps.position);
  const jumps = pos === "jump-none" ? steps.count - 1 : pos === "jump-both" ? steps.count + 1 : steps.count;
  const events: StepsJumpEvent[] = [];

  if (pos === "start" || pos === "jump-both") {
    events.push({ timeMs: Number(startMs.toFixed(4)), progress: 1 / jumps });
  }
  for (let k = 1; k < steps.count; k += 1) {
    const timeMs = Number((startMs + (span * k) / steps.count).toFixed(4));
    const stepIdx = pos === "start" || pos === "jump-both" ? k + 1 : k;
    events.push({ timeMs, progress: stepIdx / jumps });
  }
  if (pos === "end" || pos === "jump-both") {
    events.push({ timeMs: Number(endMs.toFixed(4)), progress: 1 });
  }
  return events;
};

/**
 * 返回对齐到 `0.1ms` 关键帧网格的区间内离散跳变时刻（严格 `> startMs` 且 `<= endMs`）：
 * - 对非整除步长使用向上取整到首个满足 `(t - startMs) / span >= k / count` 的 `0.1ms` 网格点，确保 `t - 0.1ms` 仍处上一阶；
 * - 对 `start` / `jump-both` 的 `startMs⁺` 首跳映射为 `startMs + 0.1ms`，避免与段起点关键帧时间戳碰撞。
 */
export const getStepsJumpTimesMs = (steps: StepsEasing, startMs: number, endMs: number): number[] => {
  const qStart = Math.round(startMs * 10) / 10;
  const qEnd = Math.round(endMs * 10) / 10;
  const span = qEnd - qStart;
  if (span <= 0) return [];
  const pos = normalizeStepsPosition(steps.position);
  const times = new Set<number>();

  if (pos === "start" || pos === "jump-both") {
    const initialJump = Math.round((qStart + 0.1) * 10) / 10;
    if (initialJump > qStart && initialJump <= qEnd) {
      times.add(initialJump);
    }
  }
  for (let k = 1; k < steps.count; k += 1) {
    const tExact = qStart + (span * k) / steps.count;
    const tGrid = Math.ceil(tExact * 10 - 1e-7) / 10;
    const rounded = Math.round(tGrid * 10) / 10;
    if (rounded > qStart && rounded <= qEnd) {
      times.add(rounded);
    }
  }
  if (pos === "end" || pos === "jump-both") {
    times.add(qEnd);
  }
  return [...times].sort((a, b) => a - b);
};

export const parseCubicBezier = (raw: string): CubicBezierPoints | null => {
  const match = raw.trim().match(CUBIC_BEZIER_RE);
  if (!match) return null;
  const x1 = Number(match[1]);
  const y1 = Number(match[2]);
  const x2 = Number(match[3]);
  const y2 = Number(match[4]);
  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
    return null;
  }
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    return null;
  }
  return [x1, y1, x2, y2];
};

export const formatCubicBezier = (points: CubicBezierPoints): string =>
  `cubic-bezier(${roundBezier(points[0])}, ${roundBezier(points[1])}, ${roundBezier(points[2])}, ${roundBezier(points[3])})`;

export const isDefaultLinearEasing = (easing: string | undefined): boolean =>
  !easing || easing.trim().toLowerCase() === "linear";

/** 返回标准化的缓动字符串（预设小写、格式化 `cubic-bezier(...)` 或 `steps(...)`），非法返回 null。 */
export const canonicalizeEasing = (easing: string | undefined): string | null => {
  if (easing === undefined) return "linear";
  const trimmed = easing.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (PRESET_SET.has(lower)) return lower;
  const parsedBezier = parseCubicBezier(trimmed);
  if (parsedBezier) return formatCubicBezier(parsedBezier);
  const parsedSteps = parseStepsEasing(trimmed);
  return parsedSteps ? formatStepsEasing(parsedSteps) : null;
};

/** 规范化可选缓动字段：默认 linear 省略为 undefined，其余返回标准形式；非法输入返回 null。 */
export const normalizeOptionalEasing = (easing: string | undefined): string | undefined | null => {
  if (easing === undefined) return undefined;
  const canonical = canonicalizeEasing(easing);
  if (canonical === null) return null;
  return canonical === "linear" ? undefined : canonical;
};

export const isValidEasing = (value: unknown): value is string =>
  typeof value === "string" && canonicalizeEasing(value) !== null;

export const easingToCubicBezier = (easing: string | undefined): CubicBezierPoints | null => {
  if (isDefaultLinearEasing(easing)) return [0, 0, 1, 1];
  const lower = easing!.trim().toLowerCase();
  if (lower in PRESET_CUBIC_BEZIERS) {
    return PRESET_CUBIC_BEZIERS[lower as Exclude<EasingPreset, "linear">];
  }
  return parseCubicBezier(easing!);
};

export const reverseCubicBezier = (points: CubicBezierPoints): CubicBezierPoints => [
  roundBezier(1 - points[2]),
  roundBezier(1 - points[3]),
  roundBezier(1 - points[0]),
  roundBezier(1 - points[1])
];

const matchPresetCubicBezier = (points: CubicBezierPoints): EasingPreset | null => {
  if (
    Math.abs(points[0]) < 1e-4 &&
    Math.abs(points[1]) < 1e-4 &&
    Math.abs(points[2] - 1) < 1e-4 &&
    Math.abs(points[3] - 1) < 1e-4
  ) {
    return "linear";
  }
  for (const [preset, target] of Object.entries(PRESET_CUBIC_BEZIERS) as Array<
    [Exclude<EasingPreset, "linear">, CubicBezierPoints]
  >) {
    if (
      Math.abs(points[0] - target[0]) < 1e-4 &&
      Math.abs(points[1] - target[1]) < 1e-4 &&
      Math.abs(points[2] - target[2]) < 1e-4 &&
      Math.abs(points[3] - target[3]) < 1e-4
    ) {
      return preset;
    }
  }
  return null;
};

/**
 * 计算时间与数值同时镜像反转后的对称缓动曲线：
 * - 三次贝塞尔 `[x1, y1, x2, y2]` 的精确对偶控制点为 `[1 - x2, 1 - y2, 1 - x1, 1 - y1]`（`ease-in` <-> `ease-out`）；
 * - 阶梯缓动 `steps(n, start)` <-> `steps(n, end)`，`jump-none` 与 `jump-both` 自对偶；
 * - 线性缓动返回 `undefined`（表示默认 `linear`）。
 */
export const reverseEasing = (easing: string | undefined): string | undefined => {
  if (isDefaultLinearEasing(easing)) return undefined;
  const canonical = canonicalizeEasing(easing);
  if (!canonical || canonical === "linear") return undefined;
  const steps = parseStepsEasing(canonical);
  if (steps) {
    const reversedPos: NormalizedStepsPosition =
      steps.position === "start" ? "end" : steps.position === "end" ? "start" : steps.position;
    return formatStepsEasing({ count: steps.count, position: reversedPos });
  }
  const points = easingToCubicBezier(canonical);
  if (!points) return canonical;
  const reversed = reverseCubicBezier(points);
  const matchedPreset = matchPresetCubicBezier(reversed);
  if (matchedPreset === "linear") return undefined;
  if (matchedPreset) return matchedPreset;
  return formatCubicBezier(reversed);
};

const sampleAxis = (p1: number, p2: number, u: number): number => {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return ((a * u + b) * u + c) * u;
};

const sampleAxisDerivative = (p1: number, p2: number, u: number): number => {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return (3 * a * u + 2 * b) * u + c;
};

export const evaluateCubicBezierAtU = (points: CubicBezierPoints, u: number): { x: number; y: number } => ({
  x: sampleAxis(points[0], points[2], u),
  y: sampleAxis(points[1], points[3], u)
});

/** 给定时间比例 targetX ∈ [0, 1]，数值反解满足 x(u) = targetX 的曲线参数 u ∈ [0, 1]。 */
export const solveCubicBezierUForX = (points: CubicBezierPoints, targetX: number): number => {
  if (targetX <= 0) return 0;
  if (targetX >= 1) return 1;
  const [x1, , x2] = points;

  // 优先 Newton-Raphson 快速收敛
  let u = targetX;
  for (let i = 0; i < 8; i += 1) {
    const err = sampleAxis(x1, x2, u) - targetX;
    if (Math.abs(err) < 1e-7) return clamp01(u);
    const derivative = sampleAxisDerivative(x1, x2, u);
    if (Math.abs(derivative) < 1e-6) break;
    const next = u - err / derivative;
    if (next < 0 || next > 1) break;
    u = next;
  }

  // 二分兜底（x1, x2 ∈ [0, 1] 保证 x(u) 单调不减）
  let low = 0;
  let high = 1;
  u = targetX;
  for (let i = 0; i < 40; i += 1) {
    const x = sampleAxis(x1, x2, u);
    if (Math.abs(x - targetX) < 1e-7 || high - low < 1e-9) break;
    if (x < targetX) low = u;
    else high = u;
    u = (low + high) / 2;
  }
  return clamp01(u);
};

/**
 * 求缓动曲线在归一化时间 progress ∈ [0, 1] 处的输出进度 y。
 * 注意：故意不对输出 y 做 [0, 1] 截断，以完整保留过冲曲线（y1 < 0 或 y2 > 1）的弹性表现。
 */
export const evaluateEasing = (easing: string | undefined, progress: number): number => {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  if (isDefaultLinearEasing(easing)) return progress;
  const steps = parseStepsEasing(easing);
  if (steps) return evaluateStepsEasing(steps, progress);
  const points = easingToCubicBezier(easing);
  if (!points) return progress;
  const u = solveCubicBezierUForX(points, progress);
  return sampleAxis(points[1], points[3], u);
};

interface Point2D {
  x: number;
  y: number;
}

const lerpPoint = (a: Point2D, b: Point2D, u: number): Point2D => ({
  x: a.x + (b.x - a.x) * u,
  y: a.y + (b.y - a.y) * u
});

const deCasteljauSplit = (
  pts: readonly [Point2D, Point2D, Point2D, Point2D],
  u: number
): {
  left: [Point2D, Point2D, Point2D, Point2D];
  right: [Point2D, Point2D, Point2D, Point2D];
} => {
  const [p0, p1, p2, p3] = pts;
  const q0 = lerpPoint(p0, p1, u);
  const q1 = lerpPoint(p1, p2, u);
  const q2 = lerpPoint(p2, p3, u);
  const r0 = lerpPoint(q0, q1, u);
  const r1 = lerpPoint(q1, q2, u);
  const s = lerpPoint(r0, r1, u);
  return {
    left: [p0, q0, r0, s],
    right: [s, r1, q2, p3]
  };
};

export interface SubdividedEasingResult {
  /** 重归一化后的子曲线（undefined 表示 linear）。 */
  easing: string | undefined;
  /** 过冲曲线在切分点附近发生 Δy ≈ 0、控制点超限或非整段阶梯缓动无法表达为单条曲线时触发。 */
  fallbackLinear: boolean;
}

/**
 * 使用 De Casteljau 算法截取缓动曲线在时间子区间 [tStart, tEnd] ⊆ [0, 1] 上的精确子曲线并重归一化到 [0, 1]×[0, 1]。
 */
export const sliceEasingRange = (
  easing: string | undefined,
  tStart: number,
  tEnd: number
): SubdividedEasingResult => {
  const start = clamp01(tStart);
  const end = clamp01(tEnd);
  if (end <= start + MIN_RENORMALIZE_DELTA_X) {
    return { easing: undefined, fallbackLinear: false };
  }
  if (isDefaultLinearEasing(easing)) {
    return { easing: undefined, fallbackLinear: false };
  }

  const canonical = canonicalizeEasing(easing);
  if (!canonical) {
    return { easing: undefined, fallbackLinear: true };
  }
  if (start <= 1e-7 && end >= 1 - 1e-7) {
    return { easing: canonical === "linear" ? undefined : canonical, fallbackLinear: false };
  }
  const points = easingToCubicBezier(easing);
  if (!points) {
    return { easing: undefined, fallbackLinear: true };
  }

  const uA = solveCubicBezierUForX(points, start);
  const uB = solveCubicBezierUForX(points, end);
  if (uB <= 1e-9 || uB <= uA + 1e-9) {
    return { easing: undefined, fallbackLinear: true };
  }

  const raw: [Point2D, Point2D, Point2D, Point2D] = [
    { x: 0, y: 0 },
    { x: points[0], y: points[1] },
    { x: points[2], y: points[3] },
    { x: 1, y: 1 }
  ];

  const prefix = uB < 1 - 1e-9 ? deCasteljauSplit(raw, uB).left : raw;
  const localU = uA > 1e-9 ? clamp01(uA / uB) : 0;
  const sub = localU > 1e-9 ? deCasteljauSplit(prefix, localU).right : prefix;

  const [a0, a1, a2, a3] = sub;
  const dx = a3.x - a0.x;
  const dy = a3.y - a0.y;

  // 过冲曲线在切分点若 y(uB) ≈ y(uA) 会导致重归一化除零或极大控制点，按阈值安全降级为线性。
  if (dx <= MIN_RENORMALIZE_DELTA_X || Math.abs(dy) < MIN_RENORMALIZE_DELTA_Y) {
    return { easing: undefined, fallbackLinear: true };
  }

  const nx1 = clamp01((a1.x - a0.x) / dx);
  const ny1 = (a1.y - a0.y) / dy;
  const nx2 = clamp01((a2.x - a0.x) / dx);
  const ny2 = (a2.y - a0.y) / dy;

  if (
    !Number.isFinite(ny1) ||
    !Number.isFinite(ny2) ||
    Math.abs(ny1) > MAX_NORMALIZED_CONTROL_Y ||
    Math.abs(ny2) > MAX_NORMALIZED_CONTROL_Y
  ) {
    return { easing: undefined, fallbackLinear: true };
  }

  if (Math.abs(nx1 - ny1) < 1e-4 && Math.abs(nx2 - ny2) < 1e-4) {
    return { easing: undefined, fallbackLinear: false };
  }

  return {
    easing: formatCubicBezier([nx1, ny1, nx2, ny2]),
    fallbackLinear: false
  };
};

export const splitEasingAtTime = (
  easing: string | undefined,
  tSplit: number
): { left: SubdividedEasingResult; right: SubdividedEasingResult } => ({
  left: sliceEasingRange(easing, 0, tSplit),
  right: sliceEasingRange(easing, tSplit, 1)
});

export const BEZIER_EDITOR_DEFAULT_MIN_Y = -0.6;
export const BEZIER_EDITOR_DEFAULT_MAX_Y = 1.6;
const BEZIER_EDITOR_ABS_Y_LIMIT = 10;

export interface CubicBezierCanvasLayout {
  left: number;
  right: number;
  top: number;
  bottom: number;
  minY: number;
  maxY: number;
}

export interface BezierQuickCurve {
  id: "ease" | "ease-in" | "ease-out" | "ease-in-out" | "back-out";
  easing: string;
  points: CubicBezierPoints;
}

export const BEZIER_QUICK_CURVES: readonly BezierQuickCurve[] = [
  { id: "ease", easing: "ease", points: PRESET_CUBIC_BEZIERS.ease },
  { id: "ease-in", easing: "ease-in", points: PRESET_CUBIC_BEZIERS["ease-in"] },
  { id: "ease-out", easing: "ease-out", points: PRESET_CUBIC_BEZIERS["ease-out"] },
  { id: "ease-in-out", easing: "ease-in-out", points: PRESET_CUBIC_BEZIERS["ease-in-out"] },
  { id: "back-out", easing: "cubic-bezier(0.34, 1.56, 0.64, 1)", points: [0.34, 1.56, 0.64, 1] }
];

const roundFixed = (value: number, precision: number): number => {
  const factor = 10 ** precision;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/** 计算可视化贝塞尔画布的纵轴视口范围：默认 [-0.6, 1.6]，若既有曲线过冲更极端则自动扩展。 */
export const getCubicBezierViewport = (points: CubicBezierPoints): { minY: number; maxY: number } => {
  const rawMin = Math.min(points[1], points[3]);
  const rawMax = Math.max(points[1], points[3]);
  const minY =
    rawMin < BEZIER_EDITOR_DEFAULT_MIN_Y
      ? Math.max(-BEZIER_EDITOR_ABS_Y_LIMIT, Math.floor((rawMin - 0.15) * 10) / 10)
      : BEZIER_EDITOR_DEFAULT_MIN_Y;
  const maxY =
    rawMax > BEZIER_EDITOR_DEFAULT_MAX_Y
      ? Math.min(BEZIER_EDITOR_ABS_Y_LIMIT, Math.ceil((rawMax + 0.15) * 10) / 10)
      : BEZIER_EDITOR_DEFAULT_MAX_Y;
  return { minY, maxY };
};

export const bezierPointToCanvas = (
  x: number,
  y: number,
  layout: CubicBezierCanvasLayout
): { x: number; y: number } => {
  const spanX = layout.right - layout.left;
  const spanY = layout.bottom - layout.top;
  const rangeY = layout.maxY - layout.minY || 1;
  return {
    x: roundFixed(layout.left + x * spanX, 2),
    y: roundFixed(layout.bottom - ((y - layout.minY) / rangeY) * spanY, 2)
  };
};

export const canvasPointToBezier = (
  cx: number,
  cy: number,
  layout: CubicBezierCanvasLayout,
  options?: { snapStep?: number; precision?: number }
): { x: number; y: number } => {
  const spanX = layout.right - layout.left || 1;
  const spanY = layout.bottom - layout.top || 1;
  const rangeY = layout.maxY - layout.minY || 1;
  const precision = options?.precision ?? 2;
  const snapStep = options?.snapStep;

  let x = clamp01((cx - layout.left) / spanX);
  let y = Math.min(layout.maxY, Math.max(layout.minY, layout.minY + ((layout.bottom - cy) / spanY) * rangeY));

  if (snapStep && snapStep > 0) {
    x = clamp01(Math.round(x / snapStep) * snapStep);
    y = Math.min(layout.maxY, Math.max(layout.minY, Math.round(y / snapStep) * snapStep));
  }

  return {
    x: roundFixed(x, precision),
    y: roundFixed(y, precision)
  };
};

export const buildCubicBezierSvgPath = (points: CubicBezierPoints, layout: CubicBezierCanvasLayout): string => {
  const p0 = bezierPointToCanvas(0, 0, layout);
  const p1 = bezierPointToCanvas(points[0], points[1], layout);
  const p2 = bezierPointToCanvas(points[2], points[3], layout);
  const p3 = bezierPointToCanvas(1, 1, layout);
  return `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y}, ${p2.x} ${p2.y}, ${p3.x} ${p3.y}`;
};

export type EasingSelectValue = EasingPreset | "step" | "steps" | "custom";

export const DEFAULT_STEPS_EASING: StepsEasing = { count: 4, position: "end" };
export const DEFAULT_CUSTOM_BEZIER_POINTS: CubicBezierPoints = [0.25, 0.1, 0.25, 1];

export const resolveEasingMode = (
  interpolation: "linear" | "step" | undefined,
  easing: string | undefined
): EasingSelectValue => {
  if (interpolation === "step") return "step";
  if (isDefaultLinearEasing(easing)) return "linear";
  const lower = easing!.trim().toLowerCase();
  if (PRESET_SET.has(lower)) return lower as EasingSelectValue;
  if (parseStepsEasing(easing!)) return "steps";
  return parseCubicBezier(easing!) ? "custom" : "linear";
};

export const resolveCubicBezierPoints = (
  interpolation: "linear" | "step" | undefined,
  easing: string | undefined
): CubicBezierPoints => {
  if (interpolation === "step") return DEFAULT_CUSTOM_BEZIER_POINTS;
  return parseCubicBezier(easing ?? "") ?? easingToCubicBezier(easing) ?? DEFAULT_CUSTOM_BEZIER_POINTS;
};

export const resolveStepsEasingValue = (
  interpolation: "linear" | "step" | undefined,
  easing: string | undefined
): StepsEasing => {
  if (interpolation === "step") return DEFAULT_STEPS_EASING;
  return parseStepsEasing(easing) ?? DEFAULT_STEPS_EASING;
};

export const resolveEasingModeUpdate = (
  mode: EasingSelectValue,
  currentInterpolation: "linear" | "step" | undefined,
  currentEasing: string | undefined
): { interpolation: "linear" | "step"; easing?: string } => {
  if (mode === "step") {
    return { interpolation: "step", easing: undefined };
  }
  if (mode === "linear") {
    return { interpolation: "linear", easing: undefined };
  }
  if (mode === "steps") {
    const baseSteps = parseStepsEasing(currentEasing) ?? DEFAULT_STEPS_EASING;
    return { interpolation: "linear", easing: formatStepsEasing(baseSteps) };
  }
  if (mode === "custom") {
    const currentMode = resolveEasingMode(currentInterpolation, currentEasing);
    const basePoints =
      currentMode === "custom"
        ? resolveCubicBezierPoints(currentInterpolation, currentEasing)
        : currentMode === "linear" || currentMode === "step" || currentMode === "steps"
          ? DEFAULT_CUSTOM_BEZIER_POINTS
          : (easingToCubicBezier(currentEasing) ?? DEFAULT_CUSTOM_BEZIER_POINTS);
    return { interpolation: "linear", easing: formatCubicBezier(basePoints) };
  }
  return { interpolation: "linear", easing: mode };
};

export const resolveQuickBezierId = (
  interpolation: "linear" | "step" | undefined,
  easing: string | undefined
): string | null => {
  const mode = resolveEasingMode(interpolation, easing);
  if (mode === "step" || mode === "steps") return null;
  const canonical = easing?.trim().toLowerCase();
  if (!canonical) return null;
  return BEZIER_QUICK_CURVES.find(curve => curve.easing === canonical)?.id ?? null;
};

export type EasingBadgeDescriptor =
  | { kind: "none" }
  | { kind: "preset"; label: string }
  | { kind: "step" | "steps" | "custom" };

export const resolveEasingBadge = (
  interpolation: "linear" | "step" | undefined,
  easing: string | undefined
): EasingBadgeDescriptor => {
  if (interpolation === "step") return { kind: "step" };
  if (isDefaultLinearEasing(easing)) return { kind: "none" };
  const lower = easing!.trim().toLowerCase();
  if (PRESET_SET.has(lower)) return { kind: "preset", label: lower };
  if (parseStepsEasing(easing!)) return { kind: "steps" };
  return { kind: "custom" };
};
