import { toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { interpolateRgbColor } from "@/core/danmuDefaults";
import { formatCubicBezier, sliceEasingRange } from "@/core/easing";
import { clampKeyframeTime, roundKeyframeTime } from "@/core/keyframes";
import type { TimelineKeyframe, TimelineKeyframeProperties } from "@/types/timeline";

export interface SubtitleCueFade {
  inMs: number;
  outMs: number;
}

export interface AssValues {
  x: number;
  y: number;
  scale: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  color: number;
  opacity: number;
  fade: number;
}

export interface AssTransition {
  start: number;
  end: number;
  accel: number;
  target: Partial<AssValues>;
}

export interface AssAnimation {
  initial: TimelineKeyframeProperties;
  keyframes: Omit<TimelineKeyframe, "id">[];
}

export const assTimeRange = (from: number, to: number, duration: number) => ({
  start: clampKeyframeTime(Math.min(from, to), duration),
  end: clampKeyframeTime(Math.max(from, to), duration)
});

// 两种淡化共用一个乘法包络。保留原有 \fad 超长时按比例压缩的行为。
export const assFadeTransitions = (fade: SubtitleCueFade | number[], duration: number): AssTransition[] => {
  let levels: number[];
  let times: number[];
  if (Array.isArray(fade)) {
    levels = fade.slice(0, 3).map(a => 1 - Math.min(255, Math.max(0, a)) / 255);
    times = fade.slice(3).map(ms => clampKeyframeTime(ms, duration)).sort((a, b) => a - b);
  } else {
    const inMs = Math.max(0, roundKeyframeTime(fade.inMs));
    const outMs = Math.max(0, roundKeyframeTime(fade.outMs));
    if (!inMs && !outMs) return [];
    const ratio = Math.min(1, duration / (inMs + outMs));
    const endIn = roundKeyframeTime(inMs * ratio);
    levels = [inMs ? 0 : 1, 1, outMs ? 0 : 1];
    times = [0, endIn, Math.max(endIn, roundKeyframeTime(duration - outMs * ratio)), duration];
  }
  const segments: AssTransition[] = [];
  const add = (start: number, end: number, value: number) => {
    segments.push({ start, end, accel: 1, target: { fade: value } });
  };
  if (levels[0] !== 1) add(0, 0, levels[0]!);
  if (levels[1] !== levels[0]) add(times[0]!, times[1]!, levels[1]!);
  if (levels[2] !== levels[1]) add(times[2]!, times[3]!, levels[2]!);
  return segments;
};

// 固定横向控制点后，B(t).y 对两个纵坐标是线性的。加权最小二乘偏重起步陡峭的分数幂，
// 再按最大偏差选取单调曲线。网格包含线性时间轴、平方和立方，常见整数幂无需采样展开。
const powerEasing = (power: number): string => {
  if (power === 1) return "linear";
  let best = Infinity;
  let easing = "linear";
  const grid = 24;
  for (let i = 0; i <= grid; i++) {
    for (let j = i; j <= grid; j++) {
      const x1 = i / grid;
      const x2 = j / grid;
      let aa = 0;
      let ab = 0;
      let bb = 0;
      let ay = 0;
      let by = 0;
      const samples: [number, number, number][] = [];
      for (let k = 1; k < 32; k++) {
        const t = k / 32;
        const a = 3 * t * (1 - t) ** 2;
        const b = 3 * t ** 2 * (1 - t);
        const x = a * x1 + b * x2 + t ** 3;
        if (x < 0.009) continue;
        const y = x ** power - t ** 3;
        const weight = 1 / Math.sqrt(x);
        samples.push([a, b, y]);
        aa += a * a * weight;
        ab += a * b * weight;
        bb += b * b * weight;
        ay += a * y * weight;
        by += b * y * weight;
      }
      const y1 = Math.max(0, (bb * ay - ab * by) / (aa * bb - ab * ab));
      const y2 = Math.max(0, (by - ab * y1) / bb);
      if (y1 > y2 || y2 > 1) continue;
      const error = Math.max(...samples.map(([a, b, y]) => Math.abs(a * y1 + b * y2 - y)));
      if (error < best) {
        best = error;
        easing = formatCubicBezier([x1, y1, x2, y2]);
      }
    }
  }
  return easing;
};

const transitionKeys = (target: Partial<AssValues>) => Object.keys(target) as (keyof AssValues)[];
const roundValue = (n: number) => Number(n.toFixed(6));

/** 所有属性共享同一条 BAS set 链，时间点取并集，避免并行链争用 transform 或 alpha。 */
export const buildAssAnimation = (
  base: AssValues,
  transitions: AssTransition[],
  reference: CoordinateReferenceSize,
  curves = new Map<number, string>()
): AssAnimation | undefined => {
  if (!transitions.length) return undefined;
  const segments = transitions.map(segment => ({ ...segment, keys: transitionKeys(segment.target) }));
  const keys = new Set(segments.flatMap(segment => segment.keys));
  const times = new Set<number>([0]);
  const jumps = new Set<number>();
  for (const { start, end } of segments) {
    times.add(start);
    times.add(end);
    if (start === end && start > 0) {
      jumps.add(start);
      // step 会保持整帧。若另一个通道正在移动，前一个量化刻度仍须保留其连续值。
      if (segments.some(s => s.start < start && s.end >= start)) times.add(roundKeyframeTime(start - 0.1));
    }
  }

  const sample = (ms: number) => {
    const state = { ...base };
    for (const { start, end, accel, target, keys } of segments) {
      if (ms < start) continue;
      const progress = ms >= end ? 1 : ((ms - start) / (end - start)) ** accel;
      for (const key of keys) {
        const value = target[key]!;
        if (progress === 1) state[key] = value;
        else if (key === "color") state.color = interpolateRgbColor(state.color, value, progress);
        else state[key] += (value - state[key]) * progress;
      }
    }
    const result: TimelineKeyframeProperties = {};
    for (const key of keys) {
      if (key === "x" || key === "y") result[key] = toPercentCoordinate(state[key], key, reference);
      else if (key === "opacity" || key === "fade") result.opacity = roundValue(state.opacity * state.fade);
      else result[key] = roundValue(state[key]);
    }
    return result;
  };

  const initial = sample(0);
  const keyframes: AssAnimation["keyframes"] = [];
  const cuts = [...times].sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i++) {
    const left = cuts[i - 1]!;
    const right = cuts[i]!;
    if (jumps.has(right)) {
      keyframes.push({ timeMs: right, properties: sample(right), interpolation: "step" });
      continue;
    }
    const active = segments.filter(s => s.start < right && s.end > left);
    const first = active[0];
    const channels = active.flatMap(s => s.keys.map(k => k === "fade" ? "opacity" : k));
    const overlapping = new Set(channels).size !== channels.length;
    const commonPower = first && active.every(s =>
      s.accel === first.accel && s.start === first.start && s.end === first.end
    );
    const linear = active.every(s => s.accel === 1);
    if (!overlapping && (linear || (commonPower && first.accel >= 0.25 && first.accel <= 4))) {
      let easing = "linear";
      if (first && !linear) {
        const curve = curves.get(first.accel) ?? powerEasing(first.accel);
        curves.set(first.accel, curve);
        const span = first.end - first.start;
        easing = sliceEasingRange(curve, (left - first.start) / span, (right - first.start) / span).easing ?? "linear";
      }
      keyframes.push({ timeMs: right, properties: sample(right), interpolation: "linear", easing });
      continue;
    }

    // 多种曲线并发、透明度相乘或极端幂时，按时间和幂函数值域分别布点，限制单段展开量。
    const points = new Set<number>([right]);
    const subdivisions = Math.max(2, Math.floor(64 / (1 + active.length)));
    for (let k = 1; k < subdivisions; k++) {
      const u = k / subdivisions;
      points.add(roundKeyframeTime(left + (right - left) * u));
      for (const { start, end, accel } of active) {
        if (accel === 1) continue;
        const span = end - start;
        const a = ((left - start) / span) ** accel;
        const b = ((right - start) / span) ** accel;
        points.add(roundKeyframeTime(start + span * (a + (b - a) * u) ** (1 / accel)));
      }
    }
    for (const timeMs of [...points].sort((a, b) => a - b)) {
      if (timeMs > left && timeMs <= right) keyframes.push({ timeMs, properties: sample(timeMs), interpolation: "linear" });
    }
  }
  return { initial, keyframes };
};
