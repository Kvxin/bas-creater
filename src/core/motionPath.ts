import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip, TimelineResourceClip } from "@/types/timeline";
import {
  projectDanmuSampleWithCamera,
  resolveActiveCameraForClipAtTime,
  type CameraSceneContext
} from "@/core/camera";
import { DEFAULT_COORDINATE_REFERENCE, type CoordinateReferenceSize } from "@/core/coordinates";
import { evaluateEasing, getStepsJumpEvents, parseStepsEasing } from "@/core/easing";
import {
  BASE_KEYFRAME_ID,
  getKeyframeTimelinePoints,
  interpolateValue,
  roundKeyframeTime,
  type KeyframeTimelinePoint
} from "@/core/keyframes";

export interface MotionPathPoint {
  x: number;
  y: number;
}

export interface MotionPathWaypoint {
  id: string;
  timeMs: number;
  absoluteTimeMs: number;
  isBase: boolean;
  isOutOfBounds: boolean;
  interpolation: "linear" | "step";
  easing?: string;
  worldX: number | string | undefined;
  worldY: number | string | undefined;
  worldZ: number;
  x: number;
  y: number;
}

export interface MotionPathStepJump {
  from: MotionPathPoint;
  to: MotionPathPoint;
}

export interface MotionPathWaypointOverride {
  waypointId: string;
  x?: number | string;
  y?: number | string;
}

export interface ClipMotionPath {
  clipId: string;
  waypoints: MotionPathWaypoint[];
  polylines: MotionPathPoint[][];
  stepJumps: MotionPathStepJump[];
  stepMarkers: MotionPathPoint[];
  speedDots: MotionPathPoint[];
}

const POSITION_EPSILON_PX = 0.25;
const SPEED_DOT_ENDPOINT_CLEARANCE_PX = 3;
const MIN_SEGMENT_POLYLINE_STEPS = 16;
const MAX_SEGMENT_POLYLINE_STEPS = 48;
const POLYLINE_TARGET_STEP_MS = 25;
const MIN_SPEED_DOT_INTERVAL_MS = 25;
const MAX_SPEED_DOT_INTERVAL_MS = 120;
const TARGET_TOTAL_SPEED_DOTS = 24;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const roundPoint = (value: number) => Number(value.toFixed(3));

const distanceBetween = (a: MotionPathPoint, b: MotionPathPoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

const pointsCoincide = (a: MotionPathPoint, b: MotionPathPoint, epsilon = POSITION_EPSILON_PX): boolean =>
  Math.abs(a.x - b.x) <= epsilon && Math.abs(a.y - b.y) <= epsilon;

const resolveCoordinatePixels = (
  value: number | string | undefined,
  axis: "x" | "y",
  reference: CoordinateReferenceSize
): number => {
  const size = axis === "x" ? reference.width : reference.height;
  if (value === undefined || value === null) return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const trimmed = value.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed);
    return Number.isFinite(pct) ? (pct / 100) * size : 0;
  }
  const numeric = Number.parseFloat(trimmed);
  return Number.isFinite(numeric) ? numeric : 0;
};

const applyWaypointOverrideToClip = (
  clip: TimelineResourceClip,
  override: MotionPathWaypointOverride | null | undefined
): TimelineResourceClip => {
  if (!override || (override.x === undefined && override.y === undefined)) return clip;
  const patch = {
    ...(override.x !== undefined ? { x: override.x } : {}),
    ...(override.y !== undefined ? { y: override.y } : {})
  };
  if (override.waypointId === BASE_KEYFRAME_ID) {
    return {
      ...clip,
      overrides: {
        ...clip.overrides,
        ...patch
      }
    };
  }
  if (!clip.keyframes?.length) return clip;
  let updated = false;
  const nextKeyframes = clip.keyframes.map((kf) => {
    if (kf.id !== override.waypointId) return kf;
    updated = true;
    return {
      ...kf,
      properties: {
        ...kf.properties,
        ...patch
      }
    };
  });
  return updated ? { ...clip, keyframes: nextKeyframes } : clip;
};

const resolvePointZ = (point: KeyframeTimelinePoint, baseZ: number): number => {
  const z = point.properties.z;
  return typeof z === "number" && Number.isFinite(z) ? z : baseZ;
};

export const projectWorldPositionToCanvas = (params: {
  x: number | string | undefined;
  y: number | string | undefined;
  z: number;
  clip: TimelineResourceClip;
  localTimeMs: number;
  reference: CoordinateReferenceSize;
  cameraScene?: CameraSceneContext;
}): MotionPathPoint => {
  const { x, y, z, clip, localTimeMs, reference, cameraScene } = params;
  if (cameraScene && !cameraScene.disabled && clip.threeD && !clip.parentClipId) {
    const camera = resolveActiveCameraForClipAtTime(cameraScene, clip.id, clip.startTime + localTimeMs);
    const projected = projectDanmuSampleWithCamera({
      danmu: { x, y, z },
      camera,
      billboard: clip.billboard,
      reference
    });
    return {
      x: roundPoint(resolveCoordinatePixels(projected.x, "x", reference)),
      y: roundPoint(resolveCoordinatePixels(projected.y, "y", reference))
    };
  }
  return {
    x: roundPoint(resolveCoordinatePixels(x, "x", reference)),
    y: roundPoint(resolveCoordinatePixels(y, "y", reference))
  };
};

const sampleInterpolatedCanvasPoint = (params: {
  prev: KeyframeTimelinePoint;
  next: KeyframeTimelinePoint;
  progress: number;
  rawProgress: number;
  localTimeMs: number;
  baseZ: number;
  clip: TimelineResourceClip;
  reference: CoordinateReferenceSize;
  cameraScene?: CameraSceneContext;
}): MotionPathPoint => {
  const { prev, next, progress, rawProgress, localTimeMs, baseZ, clip, reference, cameraScene } = params;
  const x = interpolateValue("x", prev.properties.x, next.properties.x, progress, reference, rawProgress) as
    | number
    | string
    | undefined;
  const y = interpolateValue("y", prev.properties.y, next.properties.y, progress, reference, rawProgress) as
    | number
    | string
    | undefined;
  const prevZ = resolvePointZ(prev, baseZ);
  const nextZ = resolvePointZ(next, baseZ);
  const z = prevZ + (nextZ - prevZ) * progress;

  return projectWorldPositionToCanvas({
    x,
    y,
    z,
    clip,
    localTimeMs,
    reference,
    cameraScene
  });
};

const appendContinuousPolyline = (polylines: MotionPathPoint[][], segmentPoints: MotionPathPoint[]) => {
  if (segmentPoints.length < 2) return;
  const lastPolyline = polylines[polylines.length - 1];
  if (lastPolyline && lastPolyline.length > 0) {
    const tail = lastPolyline[lastPolyline.length - 1]!;
    const head = segmentPoints[0]!;
    if (pointsCoincide(tail, head, 1e-2)) {
      lastPolyline.push(...segmentPoints.slice(1));
      return;
    }
  }
  polylines.push([...segmentPoints]);
};

export const constrainMotionPathDragPoint = (
  start: MotionPathPoint,
  current: MotionPathPoint,
  orthogonal: boolean
): MotionPathPoint => {
  if (!orthogonal) return current;
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  return Math.abs(dx) >= Math.abs(dy) ? { x: current.x, y: start.y } : { x: start.x, y: current.y };
};

export const buildClipMotionPath = (params: {
  clip: TimelineClip;
  resource: AnyDanmu;
  reference?: CoordinateReferenceSize;
  cameraScene?: CameraSceneContext;
  waypointOverride?: MotionPathWaypointOverride | null;
}): ClipMotionPath | null => {
  const { clip, resource, cameraScene, waypointOverride } = params;
  if (clip.kind !== "resource" || clip.parentClipId) return null;

  const reference =
    params.reference && params.reference.width > 0 && params.reference.height > 0
      ? params.reference
      : DEFAULT_COORDINATE_REFERENCE;

  const effectiveClip = applyWaypointOverrideToClip(clip, waypointOverride);
  const baseZ = typeof effectiveClip.z === "number" && Number.isFinite(effectiveClip.z) ? effectiveClip.z : 0;
  const points = getKeyframeTimelinePoints(resource, effectiveClip);

  const explicitPositionIds = new Set<string>(
    (effectiveClip.keyframes ?? [])
      .filter((kf) => kf.properties.x !== undefined || kf.properties.y !== undefined)
      .map((kf) => kf.id)
  );

  const waypointIndices: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]!;
    if (pt.isBase || explicitPositionIds.has(pt.id)) {
      waypointIndices.push(i);
    }
  }
  if (waypointIndices.length < 2) return null;

  const waypoints: MotionPathWaypoint[] = waypointIndices.map((idx) => {
    const pt = points[idx]!;
    const worldZ = resolvePointZ(pt, baseZ);
    const screen = projectWorldPositionToCanvas({
      x: pt.properties.x,
      y: pt.properties.y,
      z: worldZ,
      clip: effectiveClip,
      localTimeMs: pt.timeMs,
      reference,
      cameraScene
    });
    return {
      id: pt.id,
      timeMs: pt.timeMs,
      absoluteTimeMs: roundKeyframeTime(effectiveClip.startTime + pt.timeMs),
      isBase: pt.isBase,
      isOutOfBounds: pt.timeMs < 0 || pt.timeMs > effectiveClip.duration,
      interpolation: pt.interpolation,
      easing: pt.easing,
      worldX: pt.properties.x,
      worldY: pt.properties.y,
      worldZ,
      x: screen.x,
      y: screen.y
    };
  });

  const firstIdx = waypointIndices[0]!;
  const lastIdx = waypointIndices[waypointIndices.length - 1]!;
  const threeDActive = Boolean(cameraScene && !cameraScene.disabled && effectiveClip.threeD && !effectiveClip.parentClipId);

  const polylines: MotionPathPoint[][] = [];
  const stepJumps: MotionPathStepJump[] = [];
  const stepMarkers: MotionPathPoint[] = [];
  const continuousIntervals: Array<{
    prev: KeyframeTimelinePoint;
    next: KeyframeTimelinePoint;
    span: number;
    startPt: MotionPathPoint;
    endPt: MotionPathPoint;
  }> = [];

  for (let i = firstIdx; i < lastIdx; i += 1) {
    const prev = points[i]!;
    const next = points[i + 1]!;
    const span = next.timeMs - prev.timeMs;
    if (span <= 0) continue;

    const startPt = projectWorldPositionToCanvas({
      x: prev.properties.x,
      y: prev.properties.y,
      z: resolvePointZ(prev, baseZ),
      clip: effectiveClip,
      localTimeMs: prev.timeMs,
      reference,
      cameraScene
    });
    const endPt = projectWorldPositionToCanvas({
      x: next.properties.x,
      y: next.properties.y,
      z: resolvePointZ(next, baseZ),
      clip: effectiveClip,
      localTimeMs: next.timeMs,
      reference,
      cameraScene
    });

    if (next.interpolation === "step") {
      let jumpStart = startPt;
      if (threeDActive) {
        const stepsCount = clamp(Math.ceil(span / POLYLINE_TARGET_STEP_MS), MIN_SEGMENT_POLYLINE_STEPS, MAX_SEGMENT_POLYLINE_STEPS);
        const holdEndMs = Math.max(prev.timeMs, next.timeMs - 0.05);
        const driftPoints: MotionPathPoint[] = [];
        for (let s = 0; s <= stepsCount; s += 1) {
          const t = prev.timeMs + ((holdEndMs - prev.timeMs) * s) / stepsCount;
          driftPoints.push(
            projectWorldPositionToCanvas({
              x: prev.properties.x,
              y: prev.properties.y,
              z: resolvePointZ(prev, baseZ),
              clip: effectiveClip,
              localTimeMs: t,
              reference,
              cameraScene
            })
          );
        }
        const drifted = driftPoints.some((pt) => !pointsCoincide(pt, startPt));
        if (drifted) {
          appendContinuousPolyline(polylines, driftPoints);
          jumpStart = driftPoints[driftPoints.length - 1]!;
        }
      }
      if (!pointsCoincide(jumpStart, endPt, 1e-2)) {
        stepJumps.push({ from: jumpStart, to: endPt });
      }
      continue;
    }

    const parsedSteps = parseStepsEasing(next.easing);
    if (parsedSteps) {
      const jumpEvents = getStepsJumpEvents(parsedSteps, prev.timeMs, next.timeMs);
      const plateauSamples: MotionPathPoint[] = [startPt];
      for (const event of jumpEvents) {
        const pt = sampleInterpolatedCanvasPoint({
          prev,
          next,
          progress: event.progress,
          rawProgress: clamp((event.timeMs - prev.timeMs) / span, 0, 1),
          localTimeMs: event.timeMs,
          baseZ,
          clip: effectiveClip,
          reference,
          cameraScene
        });
        plateauSamples.push(pt);
      }
      if (jumpEvents.length === 0 || jumpEvents[jumpEvents.length - 1]!.progress < 1) {
        plateauSamples.push(endPt);
      }
      for (let p = 0; p + 1 < plateauSamples.length; p += 1) {
        const fromPt = plateauSamples[p]!;
        const toPt = plateauSamples[p + 1]!;
        if (!pointsCoincide(fromPt, toPt, 1e-2)) {
          stepJumps.push({ from: fromPt, to: toPt });
        }
      }
      for (let p = 1; p + 1 < plateauSamples.length; p += 1) {
        const marker = plateauSamples[p]!;
        if (!pointsCoincide(marker, startPt) && !pointsCoincide(marker, endPt)) {
          stepMarkers.push(marker);
        }
      }
      continue;
    }

    const worldChanged =
      prev.properties.x !== next.properties.x ||
      prev.properties.y !== next.properties.y ||
      (threeDActive && resolvePointZ(prev, baseZ) !== resolvePointZ(next, baseZ));
    if (!worldChanged && !threeDActive) continue;

    const stepsCount = clamp(
      Math.ceil(span / POLYLINE_TARGET_STEP_MS),
      MIN_SEGMENT_POLYLINE_STEPS,
      MAX_SEGMENT_POLYLINE_STEPS
    );
    const segmentPoints: MotionPathPoint[] = [];
    for (let s = 0; s <= stepsCount; s += 1) {
      const rawProgress = s / stepsCount;
      const progress = evaluateEasing(next.easing, rawProgress);
      const localTimeMs = prev.timeMs + span * rawProgress;
      segmentPoints.push(
        sampleInterpolatedCanvasPoint({
          prev,
          next,
          progress,
          rawProgress,
          localTimeMs,
          baseZ,
          clip: effectiveClip,
          reference,
          cameraScene
        })
      );
    }

    const hasMotion = segmentPoints.some((pt) => !pointsCoincide(pt, startPt, 1e-2));
    if (!hasMotion) continue;

    appendContinuousPolyline(polylines, segmentPoints);
    continuousIntervals.push({ prev, next, span, startPt, endPt });
  }

  const speedDots: MotionPathPoint[] = [];
  if (continuousIntervals.length > 0) {
    const totalContinuousMs = continuousIntervals.reduce((sum, seg) => sum + seg.span, 0);
    const dotIntervalMs = clamp(
      totalContinuousMs / TARGET_TOTAL_SPEED_DOTS,
      MIN_SPEED_DOT_INTERVAL_MS,
      MAX_SPEED_DOT_INTERVAL_MS
    );

    // 密集生成的路点可能每一段都短于点距。此时沿整条轨迹按等时距采样，避免每段重置后看不到速度点。
    const dense = continuousIntervals.every(seg => seg.span <= dotIntervalMs);
    let nextDot = dotIntervalMs / 2;
    for (const seg of continuousIntervals) {
      const first = dense ? nextDot : dotIntervalMs;
      if (dense) nextDot = (nextDot + dotIntervalMs - seg.span) % dotIntervalMs;
      for (let elapsed = first; elapsed < seg.span - 1e-3; elapsed += dotIntervalMs) {
        const rawProgress = clamp(elapsed / seg.span, 0, 1);
        const progress = evaluateEasing(seg.next.easing, rawProgress);
        const dot = sampleInterpolatedCanvasPoint({
          prev: seg.prev,
          next: seg.next,
          progress,
          rawProgress,
          localTimeMs: seg.prev.timeMs + elapsed,
          baseZ,
          clip: effectiveClip,
          reference,
          cameraScene
        });
        if (
          distanceBetween(dot, seg.startPt) >= SPEED_DOT_ENDPOINT_CLEARANCE_PX &&
          distanceBetween(dot, seg.endPt) >= SPEED_DOT_ENDPOINT_CLEARANCE_PX
        ) {
          speedDots.push(dot);
        }
      }
    }
  }

  const origin = waypoints[0]!;
  const hasVisibleMovement =
    waypoints.some((wp) => !pointsCoincide(wp, origin)) ||
    polylines.some((line) => line.some((pt) => !pointsCoincide(pt, origin))) ||
    stepJumps.some((jump) => !pointsCoincide(jump.from, origin) || !pointsCoincide(jump.to, origin));

  if (!hasVisibleMovement) return null;

  return {
    clipId: effectiveClip.id,
    waypoints,
    polylines,
    stepJumps,
    stepMarkers,
    speedDots
  };
};
