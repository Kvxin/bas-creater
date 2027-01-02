import type { AnyDanmu, PathDanmu } from "@/types/danmu";
import type { TimelineKeyframe, TimelineKeyframeProperties, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { parsePercentOrPixels } from "./camera";
import { toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import { ANIMATABLE_KEYS_BY_TYPE } from "./danmuProperties";
import {
  EASING_PRESETS, evaluateCubicBezierAtU, evaluateEasing, getStepsJumpTimesMs, parseStepsEasing,
  PRESET_CUBIC_BEZIERS, sliceEasingRange, solveCubicBezierUForX, type EasingPreset
} from "./easing";
import {
  getBaseKeyframeTimeMs, getEffectiveKeyframePropertiesAtTime, getKeyframeTimelinePoints,
  interpolateValue, roundKeyframeTime
} from "./keyframes";
import { getSvgSubpathCurves, parseViewBox, projectPathPointToCanvas, type SvgPathPoint } from "./svgPath";
import { createTimelineId, visitTimelineClips } from "./timelineGroups";

export const FOLLOW_PRESETS = ["orbit", "arc", "wave", "figure8", "spiral"] as const;
export interface FollowPreset {
  kind: typeof FOLLOW_PRESETS[number];
  anchor: "center" | "current";
  width: number;
  height: number;
  rotation: number;
  turns: number;
}
interface FollowVector {
  kind: "path";
  path: PathDanmu;
  subpathIndex?: number;
  parentClipId?: string;
}
export interface FollowPathOptions {
  source: FollowPreset | FollowVector;
  startMs?: number;
  endMs?: number;
  startProgress?: number;
  endProgress?: number;
  reverse?: boolean;
  easing?: EasingPreset;
  /** 固定段数；缺省时按同一时刻的像素误差抽稀。 */
  segments?: number;
  tolerance?: number;
  autoOrient?: boolean;
  offset?: number;
}

export function collectFollowSources(tracks: TimelineTrack[], resources: AnyDanmu[]) {
  const paths = new Map(resources.filter(item => item.type === "path").map(item => [item.id, item]));
  const result: Array<FollowVector & { id: string; name: string; clip: boolean }> = [];
  visitTimelineClips(tracks, clip => {
    if (clip.kind !== "resource") return;
    const path = paths.get(clip.resourceId);
    if (!path) return;
    result.push({
      kind: "path", clip: true, id: clip.id, name: clip.name || path.name || clip.id, parentClipId: clip.parentClipId,
      path: { ...path, ...clip.overrides, type: "path", id: path.id }
    });
  });
  for (const path of paths.values()) {
    result.push({ kind: "path", clip: false, id: path.id, name: path.name || path.id, path });
  }
  return result;
}

type Point = SvgPathPoint;
type Curve = (t: number) => Point;
interface Knot extends Point { length: number; startAngle: number; endAngle: number }
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const degrees = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
const continuous = (prev: number, angle: number) => angle + Math.round((prev - angle) / 360) * 360;
const pixels = (value: number | string | undefined, axis: "x" | "y", ref: CoordinateReferenceSize) =>
  parsePercentOrPixels(value, axis, ref) * (axis === "x" ? ref.width : ref.height) / 100;

/** 在投影后建表，不能直接在百分比空间算长度或用贝塞尔参数代替弧长。 */
export function arcTable(curves: Curve[], index: number) {
  const knots: Knot[] = [];
  let length = 0;
  for (const curve of curves) {
    const start = curve(0);
    if (!knots.length) knots.push({ ...start, length, startAngle: 0, endAngle: 0 });
    const append = (a: Point, b: Point, t0: number, t1: number, depth: number): boolean => {
      if (knots.length > 65536 || !Number.isFinite(b.x + b.y)) return false;
      const mid = (t0 + t1) / 2;
      // 四分点同时捕获 S 形拐弯、回环及共线但参数密度不均的控制柄。
      const bent = [0.5, 0.25, 0.75].some(f => distance(curve(lerp(t0, t1, f)), {
        x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f)
      }) > 0.005);
      if (bent) {
        const m = curve(mid);
        return depth < 18 && append(a, m, t0, mid, depth + 1) && append(m, b, mid, t1, depth + 1);
      }
      const span = distance(a, b);
      if (span < 1e-9) return true;
      const prev = knots[knots.length - 1]!;
      const heading = degrees(a, b);
      // 每条微段单独保留首尾切线。不能跨尖角平均，否则矩形直边上也会缓慢转向。
      const dt = (t1 - t0) * 1e-5;
      const after = curve(t0 + dt);
      const before = curve(t1 - dt);
      const initial = distance(a, after) > 1e-10 ? degrees(a, after) : heading;
      const startAngle = knots.length === 1 ? initial : continuous(prev.endAngle, initial);
      const endAngle = continuous(startAngle, distance(before, b) > 1e-10 ? degrees(before, b) : heading);
      length += span;
      knots.push({ ...b, length, startAngle, endAngle });
      return true;
    };
    if (!append(start, curve(1), 0, 1, 0)) return null;
  }
  if (!(length > 0 && Number.isFinite(length))) return null;

  const sample = (u: number, backwards = false) => {
    const target = Math.min(1, Math.max(0, u)) * length;
    let lo = 0;
    let hi = knots.length - 1;
    while (hi > lo + 1) {
      const mid = (lo + hi) >> 1;
      if (knots[mid]!.length < target || (!backwards && knots[mid]!.length === target)) lo = mid;
      else hi = mid;
    }
    const a = knots[lo]!;
    const b = knots[hi]!;
    const f = (target - a.length) / (b.length - a.length);
    const angle = lerp(b.startAngle, b.endAngle, f);
    const rad = angle * Math.PI / 180;
    return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), dxPx: Math.cos(rad), dyPx: Math.sin(rad), angle };
  };
  return { index, knots, length, sample };
}

export function vectorArcTables(path: PathDanmu, ref: CoordinateReferenceSize) {
  const viewBox = parseViewBox(path.viewBox);
  const scale = path.scale || 1;
  const width = pixels(path.width, "x", ref) * scale;
  const height = pixels(path.height, "y", ref) * scale;
  const aspect = viewBox ? viewBox[2] / viewBox[3] : 1;
  const w = width || height * aspect || (viewBox ? Math.trunc(viewBox[2]) * scale : 0);
  const viewport = { left: pixels(path.x, "x", ref), top: pixels(path.y, "y", ref),
    width: w, height: height || w / aspect, viewBox, fallbackScale: scale };
  if (!path.d || scale <= 0 || (viewBox && !(w > 0 && viewport.height > 0))) return [];
  try {
    return getSvgSubpathCurves(path.d).map((curves, i) =>
      arcTable(curves.map(curve => t => projectPathPointToCanvas(curve(t), viewport)), i)
    ).filter(table => table !== null);
  } catch {
    return [];
  }
}

function presetTable(source: FollowPreset) {
  const { width, height, turns, rotation, kind } = source;
  if (!(width > 0 && height > 0 && turns > 0 && turns <= 20 && Number.isFinite(width + height + rotation))) return null;
  const rad = rotation * Math.PI / 180;
  const curve = (u: number) => {
    const phase = 2 * Math.PI * turns * u;
    let x = u - 0.5;
    let y = 0;
    switch (kind) {
      case "arc": y = 4 * x * x - 0.5; break;
      case "wave": y = Math.sin(phase) / 2; break;
      case "figure8": x = Math.sin(phase) / 2; y = Math.sin(2 * phase) / 2; break;
      case "orbit": case "spiral": {
        const r = kind === "orbit" ? 0.5 : u / 2;
        x = r * Math.cos(phase);
        y = r * Math.sin(phase);
      }
    }
    return { x: x * width * Math.cos(rad) - y * height * Math.sin(rad),
      y: x * width * Math.sin(rad) + y * height * Math.cos(rad) };
  };
  // 多圈不能仅靠整段首尾和中点判断曲率。
  const pieces = kind === "arc" ? 1 : Math.ceil(8 * turns);
  return arcTable(Array.from({ length: pieces }, (_, i) => t => curve((i + t) / pieces)), 0);
}

export interface FollowPoint extends Point { timeMs: number; angle: number; rotateZ?: number }
export interface FollowPreview {
  clipId: string;
  parentClipId?: string;
  reference: CoordinateReferenceSize;
  points: FollowPoint[];
}
export type FollowError = "invalid" | "empty" | "parent" | "precision";
const MAX_SEGMENTS = 1024;

/** 以时间为自变量的折线抽稀。点到直线的垂距会抹去直线上的整体缓动。 */
export function simplifyFollowPoints(points: FollowPoint[], tolerance: number, maxSegments = MAX_SEGMENTS, degrees = 3) {
  const kept = new Set([0, points.length - 1]);
  const ranges: Array<[number, number]> = [[0, points.length - 1]];
  while (ranges.length) {
    const [lo, hi] = ranges.pop()!;
    const a = points[lo]!;
    const b = points[hi]!;
    let worst = 1;
    let split = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = points[i]!;
      const f = (p.timeMs - a.timeMs) / (b.timeMs - a.timeMs);
      const error = Math.max(
        distance(p, { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f) }) / tolerance,
        p.rotateZ === undefined ? 0 : Math.abs(p.angle - lerp(a.angle, b.angle, f)) / degrees
      );
      if (error > worst) { worst = error; split = i; }
    }
    if (split < 0 && hi > lo + 1 && a.rotateZ !== undefined && Math.abs(b.angle - a.angle) > 180) split = (lo + hi) >> 1;
    if (split < 0) continue;
    kept.add(split);
    if (kept.size > maxSegments + 1) return [];
    ranges.push([lo, split], [split, hi]);
  }
  return points.filter((_, i) => kept.has(i));
}

export function timeAtPathProgress(easing: EasingPreset, progress: number) {
  if (easing === "linear") return progress;
  const curve = PRESET_CUBIC_BEZIERS[easing];
  const [x1, y1, x2, y2] = curve;
  return evaluateCubicBezierAtU(curve, solveCubicBezierUForX([y1, x1, y2, x2], progress)).x;
}

export function planFollowPath(
  clip: TimelineResourceClip, resource: AnyDanmu, reference: CoordinateReferenceSize, options: FollowPathOptions
): FollowPreview | FollowError {
  const { source, startMs = 0, endMs = clip.duration, startProgress = 0, endProgress = 100,
    segments, tolerance = 1, easing = "linear", offset = 0 } = options;
  const start = roundKeyframeTime(startMs);
  const end = roundKeyframeTime(endMs);
  if (![startMs, endMs, clip.duration, startProgress, endProgress, offset, tolerance, reference.width, reference.height].every(Number.isFinite) ||
      startMs < 0 || endMs > clip.duration || start >= end || startProgress === endProgress ||
      Math.abs(offset) > Number.MAX_SAFE_INTEGER ||
      Math.min(startProgress, endProgress) < 0 || Math.max(startProgress, endProgress) > 100 ||
      !EASING_PRESETS.includes(easing) || tolerance <= 0 || !(reference.width > 0 && reference.height > 0) ||
      (segments !== undefined && (!Number.isInteger(segments) || segments < 4 || segments > 60))) return "invalid";
  if (source.kind === "path" && (clip.parentClipId || source.parentClipId)) return "parent";
  // 在生成阶梯补点前先限量，防止导入的巨大 steps 参数拖住 UI 线程。
  let steps = 0;
  if (clip.keyframes?.some(frame => frame.easing)) {
    const original = getKeyframeTimelinePoints(resource, clip);
    for (let i = 1; i < original.length; i++) {
      const a = original[i - 1]!;
      const b = original[i]!;
      if (a.timeMs >= end) break;
      if (b.timeMs <= start || b.interpolation === "step" || b.timeMs === a.timeMs) continue;
      steps += parseStepsEasing(b.easing)?.count ?? 0;
      if (steps > MAX_SEGMENTS) return "precision";
    }
  }
  const table = source.kind === "path"
    ? vectorArcTables(source.path, reference).find(t => source.subpathIndex === undefined || t.index === source.subpathIndex)
    : presetTable(source);
  if (!table) return source.kind === "path" ? "empty" : "invalid";

  const from = (options.reverse ? endProgress : startProgress) / 100;
  const to = (options.reverse ? startProgress : endProgress) / 100;
  const orient = options.autoOrient && ANIMATABLE_KEYS_BY_TYPE[resource.type].includes("rotateZ");
  const origin = { x: 0, y: 0 };
  const first = table.sample(from, from > to);
  if (source.kind !== "path") {
    if (source.anchor === "current") {
      const base = getEffectiveKeyframePropertiesAtTime(resource, clip, start, reference);
      origin.x = pixels(base.x, "x", reference) - first.x;
      origin.y = pixels(base.y, "y", reference) - first.y;
    } else {
      origin.x = reference.width / 2;
      origin.y = reference.height / 2;
    }
  }
  const angleShift = continuous(0, first.angle + (from > to ? 180 : 0)) - first.angle;
  const at = (timeMs: number): FollowPoint => {
    const u = evaluateEasing(easing, (timeMs - start) / (end - start));
    const p = table.sample(lerp(from, to, u), from > to);
    const angle = p.angle + angleShift;
    return { timeMs, x: p.x + origin.x, y: p.y + origin.y, angle,
      ...(orient ? { rotateZ: Number((angle + offset).toFixed(4)) } : {}) };
  };
  const times = new Set<number>();
  const count = segments ?? 512;
  for (let i = 0; i <= count; i++) times.add(roundKeyframeTime(lerp(start, end, i / count)));
  if (segments && times.size !== segments + 1) return "precision";
  if (!segments) {
    // 包含精确折点，避免长直线两端的短折返落在规则采样间隙内。
    for (const knot of table.knots) {
      const p = (knot.length / table.length - from) / (to - from);
      if (p <= 0 || p >= 1) continue;
      const t = timeAtPathProgress(easing, p);
      times.add(roundKeyframeTime(lerp(start, end, t)));
    }
  }
  const samples = [...times].sort((a, b) => a - b).map(at);
  const points = segments ? samples : simplifyFollowPoints(samples, tolerance);
  if (!points.length || points.some(p => !Number.isFinite(p.x + p.y + p.angle)) ||
      (orient && points.some((p, i) => i && Math.abs(p.angle - points[i - 1]!.angle) > 180.0001))) return "precision";
  // 抽稀后检查两帧之间的实际轨迹。超过容差时继续细分，直至满足精度或到达时间网格极限。
  if (!segments) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const split = [0.5, 0.25, 0.75].some(f => distance(at(lerp(a.timeMs, b.timeMs, f)), {
        x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f)
      }) > tolerance);
      if (!split) continue;
      const time = roundKeyframeTime((a.timeMs + b.timeMs) / 2);
      if (time <= a.timeMs || time >= b.timeMs || points.length > MAX_SEGMENTS) return "precision";
      points.splice(i, 0, at(time));
      i--;
    }
  }
  const x = toPercentCoordinate(points[0]!.x, "x", reference);
  const y = toPercentCoordinate(points[0]!.y, "y", reference);
  if (points.every(p => toPercentCoordinate(p.x, "x", reference) === x &&
      toPercentCoordinate(p.y, "y", reference) === y)) return "precision";
  return { clipId: clip.id, parentClipId: clip.parentClipId, reference, points };
}

/** 同一时间段共用一个缓动。插入位置帧时同步采样正在变化的原通道，避免延迟到最后一个微段才变化。 */
export function mergeFollowPath(clip: TimelineResourceClip, resource: AnyDanmu, plan: FollowPreview) {
  const { points, reference } = plan;
  const start = points[0]!.timeMs;
  const end = points[points.length - 1]!.timeMs;
  const orient = points[0]!.rotateZ !== undefined;
  const times = new Set(points.map(p => p.timeMs));
  const existing = new Map<number, TimelineKeyframe[]>();
  const keyframes: TimelineKeyframe[] = [];
  const retainedProperties = (frame: TimelineKeyframe) => {
    const properties = { ...frame.properties };
    delete properties.x;
    delete properties.y;
    if (orient) delete properties.rotateZ;
    return properties;
  };
  const baseTime = getBaseKeyframeTimeMs(clip);
  if (baseTime >= start && baseTime <= end) times.add(baseTime);
  for (const frame of clip.keyframes ?? []) {
    if (frame.timeMs < start || frame.timeMs > end) {
      keyframes.push(frame);
      continue;
    }
    const properties = retainedProperties(frame);
    const timeMs = roundKeyframeTime(frame.timeMs);
    if (Object.keys(properties).length) times.add(timeMs);
    const bucket = existing.get(timeMs) ?? [];
    bucket.push({ ...frame, timeMs, properties });
    existing.set(timeMs, bucket);
  }

  const original = getKeyframeTimelinePoints(resource, clip);
  // 左侧扩展过的片段在第一帧之前保持该帧的值。插入更早的路点时让它继承同样的稀疏字段。
  const first = original[0]!;
  const held = start < first.timeMs && !first.isBase ? clip.keyframes?.find(frame => frame.id === first.id) : undefined;
  const channels = ["opacity", "scale", "color", "rotateX", "rotateY", "rotateZ", "z"] as const;
  const spans = original.slice(1).map((b, i) => {
    const a = original[i]!;
    const keys = channels.filter(k => !(orient && k === "rotateZ") && a.properties[k] !== b.properties[k]);
    const span = b.timeMs - a.timeMs;
    if (keys.length && span > 0 && b.timeMs > start && a.timeMs < end) {
      const add = (t: number) => {
        const time = roundKeyframeTime(t);
        if (time > start && time < end) times.add(time);
      };
      add(a.timeMs);
      add(b.timeMs);
      const steps = parseStepsEasing(b.easing);
      if (b.interpolation === "step" || steps) {
        const jumps = b.interpolation === "step" ? [b.timeMs] : getStepsJumpTimesMs(steps!, a.timeMs, b.timeMs);
        for (const time of jumps) { add(time - 0.1); add(time); }
      } else if (b.easing && b.easing !== "linear") {
        // 原通道与新轨迹缓动不同时按原曲线加密，保留原端点值和离散属性。
        for (let j = 1; j < 32; j++) add(a.timeMs + span * j / 32);
      }
    }
    return { a, b, keys, span };
  });
  let overrides = clip.overrides;
  let segment = 1;
  let source = 0;
  const hasProperties = (item: TimelineKeyframe) => Object.keys(item.properties).length > 0;
  for (const timeMs of [...times].sort((a, b) => a - b)) {
    while (points[segment]!.timeMs < timeMs) segment++;
    const a = points[segment - 1]!;
    const b = points[segment]!;
    const f = (timeMs - a.timeMs) / (b.timeMs - a.timeMs);
    const position = {
      x: toPercentCoordinate(lerp(a.x, b.x, f), "x", reference),
      y: toPercentCoordinate(lerp(a.y, b.y, f), "y", reference),
      ...(orient ? { rotateZ: Number(lerp(a.rotateZ!, b.rotateZ!, f).toFixed(4)) } : {})
    };
    // 同刻可有多条稀疏帧；只给按引擎排序的首帧加位置，保留其余帧的属性和身份。
    const frames = existing.get(timeMs) ?? [];
    // 即使首帧原来只有位置，也要用它承接新位置，否则同刻第二帧中的瞬间缩放会提前开始插值。
    const [frame, ...rest] = frames.sort((left, right) => left.id.localeCompare(right.id));
    if (timeMs === baseTime) {
      overrides = { ...overrides, ...position };
      keyframes.push(...frames.filter(hasProperties));
      continue;
    }
    const properties: TimelineKeyframeProperties = {
      ...(timeMs === start && held ? retainedProperties(held) : frame?.properties),
      ...position
    };
    while (source < spans.length && spans[source]!.b.timeMs < timeMs) source++;
    const part = spans[source];
    if (part && timeMs > part.a.timeMs && timeMs < part.b.timeMs && part.b.interpolation !== "step") {
      const raw = (timeMs - part.a.timeMs) / part.span;
      const progress = evaluateEasing(part.b.easing, raw);
      for (const key of part.keys) {
        const from = part.a.properties[key] ?? (key === "z" ? clip.z ?? 0 : undefined);
        const to = part.b.properties[key] ?? (key === "z" ? clip.z ?? 0 : undefined);
        if (from === undefined || to === undefined) continue;
        const value = key === "z" ? lerp(Number(from), Number(to), progress)
          : interpolateValue(key, from, to, progress, reference, raw);
        if (typeof value === "number") properties[key] = value;
      }
    }
    // 窗口首帧的入段仍属于原动画；窗口之内才采用新路径的线性衔接。
    const incoming = timeMs === start && part && part.b.timeMs >= start && part.a.timeMs < start ? part : null;
    const easing = incoming && (incoming.b.timeMs === start ? incoming.b.easing
      : sliceEasingRange(incoming.b.easing, 0, (start - incoming.a.timeMs) / incoming.span).easing);
    keyframes.push({
      id: frame?.id ?? createTimelineId("kf", 12), timeMs, interpolation: incoming?.b.interpolation ?? "linear",
      ...(easing ? { easing } : {}), properties
    }, ...rest.filter(hasProperties));
  }
  return { overrides, keyframes: keyframes.sort((a, b) => a.timeMs - b.timeMs) };
}
