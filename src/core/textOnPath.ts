import type { PathDanmu, TextDanmu } from "@/types/danmu";
import type { TimelineKeyframe, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import { EASING_PRESETS, evaluateEasing, type EasingPreset } from "./easing";
import { splitGraphemes } from "./effects";
import {
  arcTable, simplifyFollowPoints, timeAtPathProgress, vectorArcTables, type FollowPoint
} from "./followPath";
import { roundKeyframeTime } from "./keyframes";
import { createTimelineId } from "./timelineGroups";

export const MAX_TEXT_ON_PATH_CHARS = 80;
export const MAX_PATH_TEXT_FRAMES = 256;
export type TextOnPathMode = "static" | "stagger" | "flow";
export type PathTextSource =
  | { kind: "path"; path: PathDanmu; subpathIndex?: number }
  | { kind: "circle"; radius: number; start: number }
  | { kind: "arc"; radius: number; start: number; sweep: number }
  | { kind: "wave"; width: number; amplitude: number; cycles: number }
  | { kind: "arch"; width: number; rise: number };

export interface PathTextOptions {
  mode?: TextOnPathMode;
  duration?: number;
  align?: "start" | "center" | "end" | "spread";
  trackingPercent?: number;
  startOffsetPercent?: number;
  normalOffsetPercent?: number;
  alignToTangent?: boolean;
  keepUprightOnBottom?: boolean;
  flipSide?: boolean;
  order?: "forward" | "reverse" | "outward";
  staggerMs?: number;
  reveal?: "fade" | "pop";
  travelPercent?: number;
  easing?: EasingPreset;
}

// 工程像素与 (x%, y% × 高宽比) 只差一个常数因子。尺寸、字宽、误差统一用工程像素。
export function samplePathArcLengthTable(source: PathTextSource, reference: CoordinateReferenceSize) {
  const { width, height } = reference;
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) return null;
  let table;
  let indices = [0];
  if (source.kind === "path") {
    const paths = vectorArcTables(source.path, reference);
    indices = paths.map(p => p.index);
    table = source.subpathIndex === undefined
      ? paths.reduce<typeof paths[number] | undefined>((best, p) => !best || best.length < p.length ? p : best, undefined)
      : paths.find(p => p.index === source.subpathIndex);
  } else {
    if ("width" in source && !(source.width > 0)) return null;
    if ("radius" in source && !(source.radius > 0)) return null;
    if (source.kind === "wave" && !(source.cycles > 0 && source.cycles <= 20)) return null;
    if (source.kind === "arc" && !(Math.abs(source.sweep) <= 360)) return null;
    const count = source.kind === "wave" ? Math.ceil(8 * source.cycles) : 8;
    const point = (u: number) => {
      if (source.kind === "circle" || source.kind === "arc") {
        const angle = (source.start + u * (source.kind === "circle" ? 360 : source.sweep)) * Math.PI / 180;
        return { x: width / 2 + source.radius * Math.cos(angle), y: height / 2 + source.radius * Math.sin(angle) };
      }
      const y = source.kind === "wave" ? source.amplitude * Math.sin(u * source.cycles * 2 * Math.PI)
        : source.rise * (0.5 - 4 * u * (1 - u));
      return { x: width / 2 + (u - 0.5) * source.width, y: height / 2 + y };
    };
    table = arcTable(Array.from({ length: count }, (_, i) => t => point((i + t) / count)), 0);
  }
  if (!table) return null;
  const a = table.sample(0);
  const b = table.sample(1);
  const closed = Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
  const turn = Math.round((b.angle - a.angle) / 360) * 360;
  return { ...table, indices, closed, turn, reference };
}

export type PathTextTable = NonNullable<ReturnType<typeof samplePathArcLengthTable>>;

/** 闭合路径跨圈保留累计转角。开放路径越界时沿端点切线延伸，避免首尾字符堆叠。 */
export function evaluatePathAtDistance(table: PathTextTable, distance: number) {
  const { width, height } = table.reference;
  const lap = table.closed ? Math.floor(distance / table.length) : 0;
  const local = distance - lap * table.length;
  const extra = local - Math.min(table.length, Math.max(0, local));
  const p = table.sample(local / table.length);
  return {
    xPct: (p.x + extra * p.dxPx) * 100 / width, yPct: (p.y + extra * p.dyPx) * 100 / height,
    nxPct: -p.dyPx * 100 / width, nyPct: p.dxPx * 100 / height, tangentDeg: p.angle + lap * table.turn
  };
}

interface Glyph {
  content: string;
  base: FollowPoint;
  frames: FollowPoint[];
  delay: number;
}
export interface PathTextPlan {
  glyphs: Glyph[];
  duration: number;
  reference: CoordinateReferenceSize;
  reveal?: "fade" | "pop";
}

const upright = (angle: number) => angle - Math.round(angle / 180) * 180;
const reversed = (angle: number) => Math.abs(Math.round(angle / 180) % 2) === 1;
const POSITION_ERROR = 0.65;
const ANGLE_ERROR = 0.8;

interface Seat { content: string; distance: number; advance: number }
interface Placement { time: number; distance: number }

// 在切线越过竖直方向时重新确定哪些字需要倒序。只记录字盒换位的时刻，避免逐采样点重排整句。
function uprightPlacements(table: PathTextTable, seats: Seat[], travel: number, duration: number, easing: EasingPreset) {
  const times = new Set([0]);
  if (travel) {
    const cuts = [0];
    for (let i = 1; i < table.knots.length; i++) {
      const prev = table.knots[i - 1]!;
      const { startAngle, endAngle, length } = table.knots[i]!;
      if (i > 1 && reversed(prev.endAngle) !== reversed(startAngle)) cuts.push(prev.length);
      if (reversed(startAngle) === reversed(endAngle)) continue;
      const vertical = Math.floor((Math.max(startAngle, endAngle) + 90) / 180) * 180 - 90;
      const fraction = (vertical - startAngle) / (endAngle - startAngle);
      cuts.push(prev.length + fraction * (length - prev.length));
    }
    for (const { distance } of seats) {
      const first = Math.floor(Math.min(distance, distance + travel) / table.length);
      const last = Math.floor(Math.max(distance, distance + travel) / table.length);
      for (let lap = first; lap <= last; lap++) {
        for (const cut of cuts) {
          const progress = (cut + lap * table.length - distance) / travel;
          if (progress < 0 || progress > 1) continue;
          const t = roundKeyframeTime(duration * timeAtPathProgress(easing, progress));
          times.add(t);
          if (t < duration) times.add(roundKeyframeTime(t + 0.1));
          if (times.size > MAX_PATH_TEXT_FRAMES * seats.length * 2) return null;
        }
      }
    }
  }
  const placements = seats.map((): Placement[] => []);
  for (const time of [...times].sort((a, b) => a - b)) {
    const offset = travel * evaluateEasing(easing, time / duration);
    const reverse = seats.map(s => reversed(evaluatePathAtDistance(table, s.distance + offset).tangentDeg));
    for (let i = 0; i < seats.length;) {
      let j = i;
      if (reverse[i]) while (reverse[j + 1]) j++;
      // 以字盒外边缘为轴镜像；混排时直接交换中心会导致宽字重叠。
      const sum = seats[i]!.distance - seats[i]!.advance / 2 + seats[j]!.distance + seats[j]!.advance / 2;
      const mirror = j > i;
      for (; i <= j; i++) {
        const distance = mirror ? sum - seats[i]!.distance : seats[i]!.distance;
        const list = placements[i]!;
        if (list[list.length - 1]?.distance !== distance) list.push({ time, distance });
        if (list.length > MAX_PATH_TEXT_FRAMES) return null;
      }
    }
  }
  return placements;
}

function flowTimes(table: PathTextTable, placements: Placement[], travel: number, duration: number, easing: EasingPreset) {
  const times = new Set<number>();
  for (let i = 0; i <= 256; i++) times.add(roundKeyframeTime(duration * i / 256));
  // 开放路径和闭合路径均需采到短线段及尖角的两侧；只取等时样本会抹掉细小折返。
  for (const [index, { time, distance }] of placements.entries()) {
    times.add(time);
    if (time) times.add(roundKeyframeTime(time - 0.1));
    const until = placements[index + 1]?.time ?? duration;
    const a = distance + travel * evaluateEasing(easing, time / duration);
    const b = distance + travel * evaluateEasing(easing, until / duration);
    const first = Math.floor(Math.min(a, b) / table.length);
    const last = Math.floor(Math.max(a, b) / table.length);
    for (let lap = first; lap <= last; lap++) {
      const origin = lap * table.length;
      for (const [i, knot] of table.knots.entries()) {
        const point = knot.length + origin;
        if (point < Math.min(a, b)) continue;
        if (point > Math.max(a, b)) break;
        const progress = (point - distance) / travel;
        const t = roundKeyframeTime(duration * timeAtPathProgress(easing, progress));
        times.add(t);
        const next = table.knots[i + 1];
        if (!i || !next || Math.abs(knot.endAngle - next.startAngle) > 0.01) {
          if (t > 0) times.add(roundKeyframeTime(t - 0.1));
          if (t < duration) times.add(roundKeyframeTime(t + 0.1));
        }
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

function flowPoints(times: number[], at: (timeMs: number) => FollowPoint) {
  const points = simplifyFollowPoints(times.map(at), POSITION_ERROR, MAX_PATH_TEXT_FRAMES, ANGLE_ERROR);
  // 长直线的整体缓动也有插值误差。抽稀后检查段内四分点，直到达到容差或最小时间刻度。
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const mid = roundKeyframeTime((a.timeMs + b.timeMs) / 2);
    if (mid <= a.timeMs || mid >= b.timeMs) continue;
    const split = [0.25, 0.5, 0.75].some(f => {
      const point = at(a.timeMs + (b.timeMs - a.timeMs) * f);
      const dx = point.x - a.x - (b.x - a.x) * f;
      const dy = point.y - a.y - (b.y - a.y) * f;
      return Math.hypot(dx, dy) > POSITION_ERROR || Math.abs(point.angle - a.angle - (b.angle - a.angle) * f) > ANGLE_ERROR;
    });
    if (!split) continue;
    if (points.length > MAX_PATH_TEXT_FRAMES) return [];
    points.splice(i, 0, at(mid));
    i--;
  }
  return points;
}

export function layoutTextOnPath(
  table: PathTextTable, text: string, advances: number[], options: PathTextOptions
): PathTextPlan | "limit" | "empty" | "invalid" | "budget" {
  const chars = splitGraphemes(text);
  if (chars.length > MAX_TEXT_ON_PATH_CHARS) return "limit";
  if (!text.trim()) return "empty";
  const { mode = "static", align = "center", trackingPercent = 0, startOffsetPercent = 0, normalOffsetPercent = 0,
    alignToTangent = true, keepUprightOnBottom, flipSide, staggerMs = 100, order, reveal = "fade",
    travelPercent = 100, easing = "linear" } = options;
  const duration = roundKeyframeTime(options.duration ?? 4000);
  if (advances.length !== chars.length || advances.some(v => !(v >= 0 && Number.isFinite(v))) ||
      duration < 100 || duration > 600000 || ![trackingPercent, startOffsetPercent, normalOffsetPercent, staggerMs,
        travelPercent].every(v => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) ||
      staggerMs < 0 || !EASING_PRESETS.includes(easing) ||
      (mode === "flow" && (!travelPercent || Math.abs(travelPercent) > 400))) return "invalid";

  const { width, height } = table.reference;
  const total = advances.reduce((a, b) => a + b, 0);
  const spread = align === "spread" && chars.length > 1;
  const gap = spread ? (table.length - total) / (chars.length - (table.closed ? 0 : 1)) : trackingPercent * width / 100;
  const remaining = table.length - total - gap * (chars.length - 1);
  let cursor = startOffsetPercent * table.length / 100 + (align === "start" ? 0 : align === "end" ? remaining : remaining / 2);
  const seats = chars.map((content, i) => {
    const advance = advances[i]!;
    const distance = cursor + advance / 2;
    cursor += advance + gap;
    return { content, distance, advance };
  });
  if (seats.some(s => !Number.isFinite(s.distance) || Math.abs(s.distance / table.length) > 1e7)) return "invalid";
  const normal = normalOffsetPercent * width / 100 * (flipSide ? -1 : 1);
  const travel = mode === "flow" ? table.length * travelPercent / 100 : 0;
  // 跑马灯越过开放路径终点后从另一端重新进入；静态文字则允许超出端点。
  const trajectory = travel && !table.closed ? { ...table, closed: true } : table;
  const positions = keepUprightOnBottom && alignToTangent
    ? uprightPlacements(trajectory, seats, travel, duration, easing)
    : seats.map(s => [{ time: 0, distance: s.distance }]);
  if (!positions) return "budget";
  const visible = seats.map((s, i) => ({ content: s.content, placements: positions[i]! })).filter(s => s.content.trim());
  const glyphs: Glyph[] = [];
  for (const [i, { content, placements }] of visible.entries()) {
    const at = (timeMs: number): FollowPoint => {
      const progress = evaluateEasing(easing, timeMs / duration);
      let index = placements.length - 1;
      while (index > 0 && placements[index]!.time > timeMs) index--;
      const distance = placements[index]!.distance;
      const p = evaluatePathAtDistance(trajectory, distance + travel * progress);
      const angle = !alignToTangent ? 0 : keepUprightOnBottom ? upright(p.tangentDeg) : p.tangentDeg + (flipSide ? 180 : 0);
      return { timeMs, x: (p.xPct + p.nxPct * normal) * width / 100, y: (p.yPct + p.nyPct * normal) * height / 100,
        angle, rotateZ: angle };
    };
    let frames: FollowPoint[] = [];
    if (travel) {
      const points = flowPoints(flowTimes(table, placements, travel, duration, easing), at);
      if (!points.length || points.some((p, k) => k && Math.abs(p.angle - points[k - 1]!.angle) > 180.001)) return "budget";
      frames = points.slice(1);
    }
    const rank = order === "reverse" ? visible.length - 1 - i : order === "outward"
      ? Math.floor(Math.abs(i - (visible.length - 1) / 2)) : i;
    const delay = mode === "stagger" ? roundKeyframeTime(rank * staggerMs) : 0;
    if (duration - delay < 40) return "invalid";
    glyphs.push({ content, delay, base: at(0), frames });
  }
  return { glyphs, duration, reference: table.reference, reveal: mode === "stagger" ? reveal : undefined };
}

/** 预览、体量估算和写入都使用同一种标准片段；样式只存在于共享文本资源中。 */
export function buildPathTextTracks(plan: PathTextPlan, master: TextDanmu): TimelineTrack[] {
  const pose = (p: FollowPoint) => ({
    x: toPercentCoordinate(p.x, "x", plan.reference), y: toPercentCoordinate(p.y, "y", plan.reference),
    rotateZ: Number(p.angle.toFixed(4))
  });
  return plan.glyphs.map(({ content, delay, base, frames }) => {
    const trackId = createTimelineId("track");
    const duration = roundKeyframeTime(plan.duration - delay);
    const keyframes: TimelineKeyframe[] = frames.map(p => ({
      id: createTimelineId("kf"), timeMs: p.timeMs, properties: pose(p)
    }));
    const overrides: Partial<TextDanmu> = { content, ...pose(base) };
    const end = Math.min(duration, 300);
    if (plan.reveal === "fade") {
      overrides.opacity = 0;
      keyframes.push({ id: createTimelineId("kf"), timeMs: end, properties: { opacity: master.opacity ?? 1 } });
    } else if (plan.reveal === "pop") {
      const scale = master.scale ?? 1;
      overrides.scale = scale * 0.1;
      keyframes.push(
        { id: createTimelineId("kf"), timeMs: roundKeyframeTime(end * 0.7), properties: { scale: scale * 1.12 } },
        { id: createTimelineId("kf"), timeMs: end, properties: { scale } }
      );
    }
    const child: TimelineResourceClip = { id: createTimelineId("clip"), kind: "resource", resourceId: master.id,
      trackId, name: content, startTime: delay, duration, overrides, ...(keyframes.length ? { keyframes } : {}) };
    return { id: trackId, name: content, type: "danmu", visible: true, muted: false, locked: false, clips: [child] };
  });
}
