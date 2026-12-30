import type { AnyDanmu, PathDanmu } from "@/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { getEffectiveZIndex } from "./canvasZOrder";
import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import { formatCubicBezier, formatStepsEasing } from "./easing";
import { normalizeViewBoxString } from "./svgPath";
import { createTimelineId, flattenTimelineClips } from "./timelineGroups";

export const TRANSITION_FAMILIES = [
  "ribbon-wipe", "split-doors", "venetian-blinds", "glitch-bars", "stagger-sweep"
] as const;
export type TransitionFamily = (typeof TRANSITION_FAMILIES)[number];
export const TRANSITION_PALETTES = {
  bilibili: ["#00a1d6", "#ffffff", "#fb7299"],
  neon: ["#101323", "#cbff24", "#ff3068"],
  mono: ["#000000", "#ffffff"],
  cinema: ["#e85424", "#ffb347", "#33191b"],
  cyber: ["#8338ec", "#00e5ff", "#221444"]
};

export interface ScreenTransitionConfig {
  family: TransitionFamily;
  direction: "right" | "left" | "down" | "up";
  order: "forward" | "backward" | "outward" | "inward";
  alternating: boolean;
  returnToStart: boolean;
  count: number;
  angle: number;
  seed: number;
  travelMs: number;
  staggerMs: number;
  holdMs: number;
  anchor: "center-cut" | "from-playhead";
  easing: "fast" | "linear" | "steps";
  colors: string[];
  zIndex: number;
}

export const transitionCounts = {
  "ribbon-wipe": [1, 5, 3], "split-doors": [2, 2, 2], "venetian-blinds": [2, 12, 6],
  "glitch-bars": [4, 16, 8], "stagger-sweep": [3, 10, 6]
} as const;

export function transitionPalette(key: keyof typeof TRANSITION_PALETTES, limit: number) {
  const colors = TRANSITION_PALETTES[key];
  if (key === "bilibili" && limit === 2) return [colors[0]!, colors[2]!];
  return colors.slice(0, limit);
}

export function transitionDefaults(family: TransitionFamily): ScreenTransitionConfig {
  const glitch = family === "glitch-bars";
  return {
    family, direction: family === "stagger-sweep" ? "down" : "right", order: "forward",
    alternating: true, returnToStart: family === "split-doors", count: transitionCounts[family][2],
    angle: family === "split-doors" ? 12 : 20, seed: 42,
    travelMs: glitch ? 120 : 320, staggerMs: glitch ? 12 : 36, holdMs: glitch ? 50 : 100,
    anchor: "center-cut", easing: glitch ? "steps" : "fast", zIndex: 100,
    colors: transitionPalette("bilibili", family === "venetian-blinds" || family === "split-doors" ? 2 : 3)
  };
}

export function resolveSuggestedTransitionZIndex(tracks: TimelineTrack[], resources: AnyDanmu[]) {
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  let maximum = 90;
  for (const clip of flattenTimelineClips(tracks)) {
    const resource = byId.get(clip.resourceId);
    if (resource) maximum = Math.max(maximum, getEffectiveZIndex({ zIndex: clip.overrides?.zIndex ?? resource.zIndex }));
  }
  return maximum + 10;
}

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
  return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
};

const waveRank = (index: number, count: number, order: ScreenTransitionConfig["order"]) => {
  const edge = Math.min(index, count - 1 - index);
  switch (order) {
    case "forward": return index;
    case "backward": return count - 1 - index;
    case "inward": return edge;
    case "outward": return Math.floor((count - 1) / 2) - edge;
  }
};

const BLEED = 2;
const FULL = 100 + 2 * BLEED;
const DOOR_OVERLAP = 0.6;
const STRIP_OVERLAP = 0.5;

// u 沿运动轴，v 沿拼接轴，均以所在轴百分比计。输出时再统一成画布宽度的百分之一。
function makePanel(vertical: boolean, aspect: number, u: number, v: number, span: number, breadth: number, skew: number) {
  const point = (a: number, b: number) => vertical ? [b, a * aspect] : [a, b * aspect];
  const width = vertical ? breadth : span + Math.abs(skew);
  const height = (vertical ? span + Math.abs(skew) : breadth) * aspect;
  // viewBox 仅保留三位小数。纵向向外取整，路径本身保留更多精度，避免超宽画布放大接缝误差。
  const scale = Math.max(1, Math.ceil(1 / width));
  const vbWidth = Number((width * scale).toFixed(3));
  const vbHeight = Math.ceil(height * scale * 1000) / 1000;
  const format = (n: number, axis: number) => Number((n * scale).toFixed(axis === 1 && aspect < 0.1 ? 6 : 3));
  const leading = Math.max(0, -skew);
  const trailing = Math.max(0, skew);
  const corners = [point(leading, 0), point(leading + span, 0), point(trailing + span, breadth), point(trailing, breadth)];
  const d = `M${corners.map(pair => pair.map(format).join(" ")).join(" L")} Z`;
  const viewBox = normalizeViewBoxString(`0 0 ${vbWidth} ${vbHeight}`);
  if (!viewBox) throw new Error("Invalid transition geometry");
  const position = (offset: number) => ({
    x: toPercentCoordinate(`${vertical ? v : offset}%`, "x", DEFAULT_COORDINATE_REFERENCE)!,
    y: toPercentCoordinate(`${vertical ? offset : v}%`, "y", DEFAULT_COORDINATE_REFERENCE)!
  });
  return {
    d, viewBox, width: `${vbWidth / scale}%`,
    peak: position(u), before: position(-BLEED - span - Math.abs(skew)), after: position(100 + BLEED)
  };
}

export function planScreenTransition(
  config: ScreenTransitionConfig, playheadMs: number, canvas: CoordinateReferenceSize = DEFAULT_COORDINATE_REFERENCE
) {
  const { family, direction, count, colors, angle, zIndex, travelMs, holdMs, seed } = config;
  const [min, max] = transitionCounts[family];
  const doors = family === "split-doors";
  const ribbon = family === "ribbon-wipe";
  const blinds = family === "venetian-blinds";
  const glitch = family === "glitch-bars";
  const vertical = direction === "down" || direction === "up";
  if (!Number.isInteger(count) || count < min || count > max || !Number.isFinite(playheadMs) || playheadMs < 0 ||
      ![canvas.width, canvas.height, travelMs].every(n => Number.isFinite(n) && n > 0) ||
      ![travelMs, holdMs, config.staggerMs, seed].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(zIndex) || !Number.isFinite(angle) || Math.abs(angle) > (doors ? 25 : 35) ||
       !colors.length || colors.length > (blinds ? 2 : max) || colors.some(c => !/^#[\da-f]{6}$/i.test(c)) ||
      (glitch && vertical)) throw new Error("Invalid transition parameters");

  const random = mulberry32(seed);
  const aspect = canvas.height / canvas.width;
  const skew = doors || ribbon ? Math.tan(angle * Math.PI / 180) * FULL * (vertical ? 1 / aspect : aspect) : 0;
  const drift = Math.abs(skew);
  const fromEnd = direction === "left" || direction === "up";
  // 16 条时最细一条仍超过 2% 的出血，首尾两条不会完全落在画布外。
  const weights = Array.from({ length: count }, () => glitch ? 0.5 + random() : 1);
  const sum = weights.reduce((a, b) => a + b);
  const indices = weights.map((_, i) => i);
  if (glitch) {
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [indices[i], indices[j]] = [indices[j]!, indices[i]!];
    }
  }
  let cursor = -BLEED;
  const layers = weights.map((weight, i) => {
    const size = FULL * weight / sum;
    const rank = family === "stagger-sweep" ? waveRank(i, count, config.order) : indices[i]!;
    const delay = doors ? 0 : rank * config.staggerMs;
    const flip = glitch ? random() < 0.5 : blinds && config.alternating && i % 2 === 1;
    const reverse = doors ? i === 1 : flip !== fromEnd;
    const exitBefore = doors && !config.returnToStart ? fromEnd : reverse !== config.returnToStart;
    const colorIndex = doors && fromEnd ? 1 - i : i;
    let panel;
    if (ribbon) {
      panel = makePanel(vertical, aspect, -BLEED - drift, -BLEED, FULL + drift, FULL, skew);
    } else if (doors) {
      // 两扇门共用平行四边形，将相交的两条边对称地放在画布中线两侧。
      const span = (FULL + drift + DOOR_OVERLAP) / 2;
      const origin = -BLEED - drift + i * (span - DOOR_OVERLAP);
      panel = makePanel(vertical, aspect, origin, -BLEED, span, FULL, skew);
    } else {
      panel = makePanel(vertical, aspect, -BLEED, cursor - STRIP_OVERLAP / 2, FULL, size + STRIP_OVERLAP, 0);
    }
    cursor += size;
    const { before, after, peak, ...geometry } = panel;
    return {
      delay, geometry, peak, start: reverse ? after : before,
      end: exitBefore ? before : after,
      fillColor: parseInt(colors[colorIndex % colors.length]!.slice(1), 16), zIndex: zIndex + i
    };
  });
  const peakStart = travelMs + Math.max(...layers.map(layer => layer.delay));
  const peakEnd = peakStart + holdMs;
  const duration = peakStart + peakEnd;
  const requested = config.anchor === "center-cut" ? playheadMs - duration / 2 : playheadMs;
  const startTime = Math.max(0, requested);
  const steps = formatStepsEasing({ count: 3, position: "end" });
  const easing = config.easing === "steps" ? steps : "linear";
  return {
    startTime, duration, peakStart, peakEnd, travelMs, layers,
    warning: requested < 0 ? { code: "startClamped" as const, cutMs: duration / 2 } : null,
    enter: config.easing === "fast" ? formatCubicBezier([0.22, 1, 0.36, 1]) : easing,
    exit: config.easing === "fast" ? formatCubicBezier([0.64, 0, 0.78, 0]) : easing
  };
}

export function buildTransitionTracks(plan: ReturnType<typeof planScreenTransition>, name: string) {
  const masters = new Map<string, PathDanmu>();
  const tracks = plan.layers.map((layer, index): TimelineTrack => {
    const title = `${name} · ${index + 1}`;
    const { geometry, fillColor, delay, peak } = layer;
    const key = `${geometry.d}/${geometry.viewBox}/${geometry.width}/${fillColor}`;
    const duration = plan.peakEnd + plan.travelMs;
    let resource = masters.get(key);
    if (!resource) {
      resource = { type: "path", id: createTimelineId("path"), name: title, durationMs: duration, ...geometry, fillColor };
      masters.set(key, resource);
    }
    const trackId = createTimelineId("track");
    const clip: TimelineResourceClip = {
      kind: "resource", id: createTimelineId("clip"), trackId, resourceId: resource.id, name: title,
      startTime: delay, duration, overrides: { ...layer.start, zIndex: layer.zIndex },
      keyframes: [
        { id: createTimelineId("kf"), timeMs: plan.travelMs, properties: { ...peak }, easing: plan.enter },
        ...(plan.peakEnd > plan.travelMs
          ? [{ id: createTimelineId("kf"), timeMs: plan.peakEnd, properties: { ...peak } }] : []),
        { id: createTimelineId("kf"), timeMs: duration, properties: { ...layer.end }, easing: plan.exit }
      ]
    };
    return { id: trackId, type: "danmu", name: title, visible: true, locked: false, muted: false, clips: [clip] };
  });
  return { tracks, resources: [...masters.values()] };
}
