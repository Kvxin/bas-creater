import { compileClipToBas } from "./compiler";
import { toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import {
  computePathBoundingBox,
  serializeEditableSvgPathSegments,
  type SvgPathPoint as Point,
  type SvgPathSegment
} from "./svgPath";
import type { PathDanmu } from "@/types/danmu";

export interface FreehandStroke {
  points: readonly Point[];
  /** Freeze the close threshold at pen-up, even if the viewport is zoomed later. */
  scale: number;
}

export interface FreehandOptions {
  smoothness: number;
  autoClose: boolean;
  borderWidth: number;
  borderColor: number;
  fillColor: number;
  fillAlpha: number;
}

type Cubic = Extract<SvgPathSegment, { kind: "C" }>;
type Segment = Extract<SvgPathSegment, { kind: "M" | "C" | "Z" }>;
const delta = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: Point, b: Point) => {
  const length = distance(a, b) || 1;
  return { x: (a.x - b.x) / length, y: (a.y - b.y) / length };
};
const round = (value: number) => Math.round(value * 10) / 10;

// Schneider fit: control points lie on the endpoint tangents. Solve the 2×2
// normal equations for their distances, with chord thirds for singular data.
function fitSpan(
  points: Point[],
  filtered: Point[],
  lengths: number[],
  first: number,
  last: number,
  left: Point,
  right: Point,
  tolerance: number,
  result: Cubic[],
  depth = 0
) {
  const start = points[first]!;
  const end = points[last]!;
  const length = lengths[last]! - lengths[first]!;
  let aa = 0,
    ab = 0,
    bb = 0,
    ax = 0,
    bx = 0;
  for (let i = first + 1; i < last; i++) {
    const t = (lengths[i]! - lengths[first]!) / length;
    const s = 1 - t;
    const a = 3 * t * s * s;
    const b = 3 * t * t * s;
    const p = filtered[i]!;
    const offset = {
      x: p.x - (s ** 3 + a) * start.x - (t ** 3 + b) * end.x,
      y: p.y - (s ** 3 + a) * start.y - (t ** 3 + b) * end.y
    };
    aa += a * a;
    ab += a * b * dot(left, right);
    bb += b * b;
    ax += a * dot(left, offset);
    bx += b * dot(right, offset);
  }
  const determinant = aa * bb - ab * ab;
  let u = (ax * bb - bx * ab) / determinant;
  let v = (bx * aa - ax * ab) / determinant;
  if (!(determinant > 1e-9 && u > 0 && v > 0 && u <= length && v <= length)) {
    u = v = distance(start, end) / 3;
  }
  const curve: Cubic = {
    kind: "C",
    x1: round(start.x + u * left.x),
    y1: round(start.y + u * left.y),
    x2: round(end.x + v * right.x),
    y2: round(end.y + v * right.y),
    x: round(end.x),
    y: round(end.y)
  };
  // Check the serialized curve against the unsmoothed samples. A rejected span
  // splits at its worst sample, with a shared tangent on the two new halves.
  let worst = tolerance;
  let split = -1;
  for (let i = first + 1; i < last; i++) {
    const t = (lengths[i]! - lengths[first]!) / length;
    const s = 1 - t;
    const error = distance(points[i]!, {
      x: s ** 3 * round(start.x) + 3 * s * t * (s * curve.x1 + t * curve.x2) + t ** 3 * curve.x,
      y: s ** 3 * round(start.y) + 3 * s * t * (s * curve.y1 + t * curve.y2) + t ** 3 * curve.y
    });
    if (error > worst) {
      worst = error;
      split = i;
    }
  }
  if (split === -1) {
    result.push(curve);
    return;
  }
  // Bound the stack even for a long stroke repeatedly splitting near one end.
  if (depth >= 24) split = Math.floor((first + last) / 2);
  const tangent = unit(filtered[split + 1]!, filtered[split - 1]!);
  fitSpan(
    points,
    filtered,
    lengths,
    first,
    split,
    left,
    { x: -tangent.x, y: -tangent.y },
    tolerance,
    result,
    depth + 1
  );
  fitSpan(points, filtered, lengths, split, last, tangent, right, tolerance, result, depth + 1);
}

function fitStroke(stroke: FreehandStroke, smoothness: number, autoClose: boolean): Segment[] {
  const points: Point[] = [];
  const lengths: number[] = [];
  const spacing = Math.min(0.75, smoothness * 0.2);
  const end = stroke.points[stroke.points.length - 1];
  if (!end) return [];
  // Keep the actual pen-up sample even if the last few moves are closer than
  // the jitter threshold. At high zoom those fractions change closure and position.
  let tail = stroke.points.length - 1;
  while (tail > 1 && distance(stroke.points[tail - 1]!, end) < spacing) tail--;
  for (let i = 0; i <= tail; i++) {
    const p = i === tail ? end : stroke.points[i]!;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return [];
    const previous = points[points.length - 1];
    const step = previous ? distance(p, previous) : 0;
    if (previous && step < spacing && (i < tail || points.length === 1 || step === 0)) continue;
    lengths.push((lengths[lengths.length - 1] ?? 0) + step);
    points.push(p);
  }
  if (points.length < 2) return [];
  const last = points.length - 1;
  const cuts = [0];
  const filtered = points.map((p, index) => {
    if (!index || index === last) return p;
    const a = points[index - 1]!;
    const b = points[index + 1]!;
    // Preserve turns of 60° or more before the moving average rounds them off.
    if (dot(unit(p, a), unit(b, p)) <= 0.5) {
      cuts.push(index);
      return p;
    }
    return { x: (a.x + 4 * p.x + b.x) / 6, y: (a.y + 4 * p.y + b.y) / 6 };
  });
  cuts.push(last);
  const curves: Cubic[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1]!;
    const b = cuts[i]!;
    fitSpan(
      points,
      filtered,
      lengths,
      a,
      b,
      unit(filtered[a + 1]!, points[a]!),
      unit(filtered[b - 1]!, points[b]!),
      smoothness - spacing,
      curves
    );
  }
  const first = points[0]!;
  const segments: Segment[] = [{ kind: "M", x: round(first.x), y: round(first.y) }, ...curves];
  if (
    autoClose &&
    last >= 2 &&
    lengths[last]! * stroke.scale >= 24 &&
    distance(first, points[last]!) * stroke.scale < 8
  ) {
    segments.push({ kind: "Z" });
  }
  return segments;
}

// SVG's default miter join can protrude beyond the ordinary half-stroke pad.
// Include the actual tips (up to the default miter limit of 4) at sharp turns.
function strokeBounds(segments: Segment[], width: number) {
  const bounds = computePathBoundingBox(serializeEditableSvgPathSegments(segments));
  if (!bounds) return null;
  const pad = width > 0 ? Math.ceil(width / 2 + 1) : 0;
  let left = bounds.minX - pad,
    top = bounds.minY - pad;
  let right = bounds.maxX + pad,
    bottom = bounds.maxY + pad;
  function join(p: Point, incoming: Point, outgoing: Point) {
    const factor = 1 + dot(incoming, outgoing);
    if (factor < 1 / 8) return;
    const dx = (Math.abs(incoming.y + outgoing.y) * width) / (2 * factor);
    const dy = (Math.abs(incoming.x + outgoing.x) * width) / (2 * factor);
    left = Math.min(left, p.x - dx);
    right = Math.max(right, p.x + dx);
    top = Math.min(top, p.y - dy);
    bottom = Math.max(bottom, p.y + dy);
  }
  let start: Point | undefined, previous: Point | undefined;
  let incoming: Point | undefined, firstDirection: Point | undefined;
  for (const seg of segments) {
    if (seg.kind === "M") {
      previous = start = seg;
      firstDirection = incoming = undefined;
    } else if (seg.kind === "C" && previous) {
      const outgoing = unit({ x: seg.x1, y: seg.y1 }, previous);
      if (incoming) join(previous, incoming, outgoing);
      firstDirection ??= outgoing;
      incoming = unit(seg, { x: seg.x2, y: seg.y2 });
      previous = seg;
    } else if (seg.kind === "Z" && previous && start && incoming && firstDirection) {
      const closing = unit(start, previous);
      if (distance(start, previous)) {
        join(previous, incoming, closing);
        join(start, closing, firstDirection);
      } else join(start, incoming, firstDirection);
    }
  }
  return { left: Math.floor(left), top: Math.floor(top), right: Math.ceil(right), bottom: Math.ceil(bottom) };
}

export function fitFreehandStrokesToPath(
  strokes: readonly FreehandStroke[],
  reference: CoordinateReferenceSize,
  options: FreehandOptions,
  startTime = 0
) {
  if (
    ![reference.width, reference.height].every(n => Number.isFinite(n) && n > 0) ||
    !Number.isFinite(options.smoothness) ||
    !Number.isFinite(options.borderWidth) ||
    options.borderWidth < 0
  )
    return null;
  const tolerance = Math.max(1, Math.min(12, options.smoothness));
  const segments = strokes.flatMap(stroke => fitStroke(stroke, tolerance, options.autoClose));
  const bounds = strokeBounds(segments, options.borderWidth);
  if (!bounds) return null;
  const { left, top, right, bottom } = bounds;
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const local = segments.map((seg): Segment => {
    if (seg.kind === "Z") return seg;
    const point = delta(seg, { x: left, y: top });
    if (seg.kind === "M") return { kind: "M", ...point };
    return { kind: "C", ...point, x1: seg.x1 - left, y1: seg.y1 - top, x2: seg.x2 - left, y2: seg.y2 - top };
  });
  const duration = 3000;
  const resource = {
    type: "path",
    durationMs: duration,
    d: serializeEditableSvgPathSegments(local),
    viewBox: `0 0 ${width} ${height}`,
    x: toPercentCoordinate(left, "x", reference),
    y: toPercentCoordinate(top, "y", reference),
    width: toPercentCoordinate(width, "x", reference),
    borderWidth: options.borderWidth,
    borderAlpha: 1,
    borderColor: options.borderColor,
    fillColor: options.fillColor,
    fillAlpha: options.fillAlpha
  } satisfies Omit<PathDanmu, "id">;
  const bas = compileClipToBas(
    {
      kind: "resource",
      id: "clip_0000000",
      resourceId: "path",
      trackId: "",
      startTime,
      duration,
      keyframes: []
    },
    { ...resource, id: "path" },
    reference
  );
  return {
    resource,
    left,
    top,
    anchorCount: segments.filter(s => s.kind !== "Z").length,
    curveCount: segments.filter(s => s.kind === "C").length,
    characters: bas.length
  };
}
