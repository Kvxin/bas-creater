import type { AnyDanmu } from "@/types/danmu";
import type { TimelineResourceClip } from "@/types/timeline";
import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import { resolveDanmuDefaults } from "./danmuDefaults";
import { rotateSvgPathGeometry } from "./svgPath";
import { roundTimelineMs } from "./timeline";
import { createTimelineId } from "./timelineGroups";
import { cloneClip } from "./timelineTracks";

export const MAX_ARRAY_CLONE_COUNT = 64;
export type ArrayCloneMode = "linear" | "radial" | "grid";
export interface ArrayCloneOptions {
  mode: ArrayCloneMode;
  count: number;
  dxPercent: number;
  dyPercent: number;
  dz: number;
  scaleStep: number;
  rotateZStep: number;
  opacityStep: number;
  staggerMs: number;
  centerXPercent: number;
  centerYPercent: number;
  radiusPercent: number;
  correctAspect: boolean;
  startAngleDeg: number;
  sweepAngleDeg: number;
  orientation: "none" | "radial" | "tangent";
  rotationOffsetDeg: number;
  rows: number;
  cols: number;
  spacingXPercent: number;
  spacingYPercent: number;
  centered: boolean;
  order: "row" | "col" | "diagonal" | "centerOut";
  wrapInGroup: boolean;
  keepSource: boolean;
}

export const ARRAY_DEFAULTS: Readonly<ArrayCloneOptions> = {
  mode: "linear", count: 6, dxPercent: 8, dyPercent: 0, dz: 0, scaleStep: 0,
  rotateZStep: 0, opacityStep: 0, staggerMs: 0,
  centerXPercent: 50, centerYPercent: 50, radiusPercent: 20, correctAspect: true,
  startAngleDeg: -90, sweepAngleDeg: 360, orientation: "none", rotationOffsetDeg: 0,
  rows: 3, cols: 4, spacingXPercent: 10, spacingYPercent: 15, centered: false,
  order: "row", wrapInGroup: true, keepSource: false
};

const axisPercent = (value: number | string, axis: "x" | "y", ref: CoordinateReferenceSize) =>
  parseFloat(toPercentCoordinate(value, axis, ref)!);
const percent = (value: number, axis: "x" | "y", ref: CoordinateReferenceSize) =>
  toPercentCoordinate(`${value}%`, axis, ref)!;
const clampOpacity = (n: number) => Math.min(1, Math.max(0, n));
const count = (value: number, min: number) => Math.min(MAX_ARRAY_CLONE_COUNT, Math.max(min, Math.floor(value)));

function screenAngle(degrees: number, ref: CoordinateReferenceSize) {
  const rad = degrees * Math.PI / 180;
  const angle = Math.atan2(Math.sin(rad) * ref.height, Math.cos(rad) * ref.width) * 180 / Math.PI;
  return angle + 360 * Math.round((degrees - angle) / 360);
}

/** The dialog needs only the anchors. Do not allocate IDs, clone keyframes or parse SVG while typing. */
export function arrayLayout(source: TimelineResourceClip, resource: AnyDanmu, options: Partial<ArrayCloneOptions>,
  ref: CoordinateReferenceSize = DEFAULT_COORDINATE_REFERENCE) {
  const o = { ...ARRAY_DEFAULTS, ...options };
  if (Object.values(o).some(n => typeof n === "number" && (!Number.isFinite(n) || Math.abs(n) > 1e8)) ||
      o.staggerMs < 0 || o.radiusPercent < 0 || ![ref.width, ref.height].every(n => n > 0 && Number.isFinite(n))) return null;
  const base = resolveDanmuDefaults({ ...resource, ...source.overrides, type: resource.type } as AnyDanmu);
  const x0 = axisPercent(base.x, "x", ref), y0 = axisPercent(base.y, "y", ref);
  const cols = count(o.cols, 1);
  const rows = Math.min(count(o.rows, 1), Math.floor(MAX_ARRAY_CLONE_COUNT / cols));
  const size = o.mode === "grid" ? rows * cols : count(o.count, 2);
  if (size < 2) return null;
  // A closed ring omits the repeated endpoint; an open sector includes both ends.
  const step = o.sweepAngleDeg / (Math.abs(o.sweepAngleDeg) === 360 ? size : size - 1);
  const points = Array.from({ length: size }, (_, i) => {
    let x = x0, y = y0, angle = 0, wave = i;
    if (o.mode === "linear") {
      x += i * o.dxPercent;
      y += i * o.dyPercent;
      angle = i * o.rotateZStep;
    } else if (o.mode === "radial") {
      const degrees = o.startAngleDeg + i * step;
      const theta = degrees * Math.PI / 180;
      x = o.centerXPercent + o.radiusPercent * Math.cos(theta);
      y = o.centerYPercent + o.radiusPercent * Math.sin(theta) * (o.correctAspect ? ref.width / ref.height : 1);
      if (o.orientation !== "none") {
        const direction = degrees + (o.orientation === "tangent" ? (step < 0 ? -90 : 90) : 0);
        angle = (o.correctAspect ? direction : screenAngle(direction, ref)) + o.rotationOffsetDeg;
      }
    } else {
      const row = Math.floor(i / cols), col = i % cols;
      const cx = (cols - 1) / 2, cy = (rows - 1) / 2;
      x += (col - (o.centered ? cx : 0)) * o.spacingXPercent;
      y += (row - (o.centered ? cy : 0)) * o.spacingYPercent;
      if (o.order === "col") wave = col * rows + row;
      if (o.order === "diagonal") wave = row + col;
      if (o.order === "centerOut") wave = (row - cy) ** 2 + (col - cx) ** 2;
    }
    if (resource.type === "button") angle = 0;
    const heading = angle + (base.type === "text" ? base.rotateZ ?? 0 : 0);
    const multiplier = o.mode === "grid" ? 1 : Math.max(0.01, 1 + i * o.scaleStep);
    const opacity = clampOpacity((base.opacity ?? 1) + i * o.opacityStep);
    return { x, y, angle, wave, heading, multiplier, opacity, z: (source.z ?? 0) + i * o.dz };
  });
  // Cells on one diagonal or concentric ring start together, including grids with no unique center.
  const waves = [...new Set(points.map(p => p.wave))].sort((a, b) => a - b);
  for (const p of points) p.wave = waves.indexOf(p.wave);
  return { points, base, x0, y0, options: o };
}

export function planArrayCloneClips(source: TimelineResourceClip, resource: AnyDanmu,
  options: Partial<ArrayCloneOptions>, ref: CoordinateReferenceSize = DEFAULT_COORDINATE_REFERENCE) {
  const layout = arrayLayout(source, resource, options, ref);
  if (!layout || resource.id !== source.resourceId) return null;
  const { points, base, x0, y0, options: o } = layout;
  const clips: TimelineResourceClip[] = [];
  for (const [i, point] of points.entries()) {
    const clip = cloneClip(source, createTimelineId("track"));
    if (clip.kind !== "resource") return null;
    delete clip.parentClipId;
    clip.startTime = roundTimelineMs(source.startTime + point.wave * o.staggerMs);
    const overrides = clip.overrides ?? {};
    let dx = point.x - x0, dy = point.y - y0;
    const dz = i * o.dz, alpha = i * o.opacityStep;
    const { multiplier } = point;
    const scale = (value: number) => Math.max(0.0001, value * multiplier);
    if (multiplier !== 1) overrides.scale = scale(base.scale);
    if (alpha) overrides.opacity = point.opacity;
    if (o.dz) {
      clip.threeD = true;
      clip.z = point.z;
    }
    if (base.type === "text" && point.angle) overrides.rotateZ = point.heading;
    if (base.type === "path" && point.angle % 360) {
      const rotated = rotateSvgPathGeometry(base, point.angle, ref);
      if (!rotated) return null;
      Object.assign(overrides, rotated.overrides);
      const applied = overrides.scale || base.scale || 1;
      dx += rotated.offsetX * applied * 100 / ref.width;
      dy += rotated.offsetY * applied * 100 / ref.height;
    }
    overrides.x = percent(x0 + dx, "x", ref);
    overrides.y = percent(y0 + dy, "y", ref);
    clip.overrides = overrides;
    // Shift only channels actually present: expanding sparse frames would change interpolation.
    for (const { properties: p } of clip.keyframes ?? []) {
      if (p.x !== undefined) p.x = percent(axisPercent(p.x, "x", ref) + dx, "x", ref);
      if (p.y !== undefined) p.y = percent(axisPercent(p.y, "y", ref) + dy, "y", ref);
      if (p.z !== undefined) p.z += dz;
      if (p.opacity !== undefined && alpha) p.opacity = clampOpacity(p.opacity + alpha);
      if (base.type === "text") {
        if (p.rotateZ !== undefined) p.rotateZ += point.angle;
        if (p.scale !== undefined && multiplier !== 1) p.scale = scale(p.scale);
      }
    }
    clips.push(clip);
  }
  return { clips, points };
}
