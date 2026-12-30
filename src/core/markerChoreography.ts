import { isBeatMarker, isManualMarker, roundTimelineMs } from "@/core/timeline";
import type {
  CameraTransformProperties,
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineKeyframeProperties,
  TimelineMarker
} from "@/types/timeline";

export type ChoreographyMarkerFilter = "all" | "beat" | "manual";
export type MarkerBeatPattern = "pulse" | "alternate" | "step";
export type MarkerBeatProperty =
  | keyof TimelineKeyframeProperties
  | keyof CameraTransformProperties;

export interface ChoreographyClipItem {
  clip: TimelineClip;
  trackIndex: number;
  clipIndex: number;
}

export interface ChoreographyClipUpdate {
  clipId: string;
  startTime: number;
  duration?: number;
}

export interface ArrangeClipsToMarkersOptions {
  stride?: number;
  from?: "fromPlayhead" | "fromFirstClip";
  playheadMs?: number;
  markerFilter?: ChoreographyMarkerFilter;
  fitDurationToNextMarker?: boolean;
  minClipDurationMs?: number;
  audioDurationByClipId?: ReadonlyMap<string, number>;
}

export interface QuantizeKeyframesToMarkersOptions {
  toleranceMs?: number;
  keyframeIds?: ReadonlySet<string>;
  markerFilter?: ChoreographyMarkerFilter;
}

export interface MarkerBeatKeyframe {
  timeMs: number;
  properties: Partial<TimelineKeyframeProperties & CameraTransformProperties>;
  interpolation?: "linear" | "step";
  easing?: string;
}

export interface MarkerBeatKeyframeOptions {
  property: MarkerBeatProperty;
  baseValue?: number | string;
  delta: number;
  pattern?: MarkerBeatPattern;
  markerFilter?: ChoreographyMarkerFilter;
  stride?: number;
  phaseOffset?: number;
  attackMs?: number;
  releaseMs?: number;
  easing?: string;
  returnToBase?: boolean;
  maxMarkers?: number;
}

const MARKER_DEDUPE_TOLERANCE_MS = 0.1;
export const MAX_BEAT_IMPULSE_MARKERS = 256;

export function filterChoreographyMarkers(
  markers: readonly TimelineMarker[],
  filter: ChoreographyMarkerFilter = "all"
): TimelineMarker[] {
  const sorted = markers
    .filter((marker) => filter === "all" || (filter === "beat" ? isBeatMarker(marker) : isManualMarker(marker)))
    .filter((marker) => Number.isFinite(marker.timeMs) && marker.timeMs >= 0)
    .map((marker) => ({ ...marker, timeMs: roundTimelineMs(marker.timeMs) }))
    .sort((left, right) => left.timeMs - right.timeMs || left.id.localeCompare(right.id));
  const deduped: TimelineMarker[] = [];
  for (const marker of sorted) {
    const previous = deduped[deduped.length - 1];
    if (previous && Math.abs(previous.timeMs - marker.timeMs) <= MARKER_DEDUPE_TOLERANCE_MS) {
      if (!isManualMarker(previous) && isManualMarker(marker)) {
        deduped[deduped.length - 1] = marker;
      }
      continue;
    }
    deduped.push(marker);
  }
  return deduped;
}

const sortClipItems = (items: readonly ChoreographyClipItem[]) =>
  [...items].sort(
    (left, right) =>
      left.clip.startTime - right.clip.startTime ||
      left.trackIndex - right.trackIndex ||
      left.clipIndex - right.clipIndex ||
      left.clip.id.localeCompare(right.clip.id)
  );

const resolveMarkerStartIndex = (
  markers: readonly TimelineMarker[],
  anchorMs: number
): number => {
  const index = markers.findIndex((marker) => marker.timeMs >= anchorMs - MARKER_DEDUPE_TOLERANCE_MS);
  return index === -1 ? markers.length : index;
};

export function computeArrangeClipsToMarkers(
  items: readonly ChoreographyClipItem[],
  markers: readonly TimelineMarker[],
  options: ArrangeClipsToMarkersOptions = {}
): ChoreographyClipUpdate[] {
  const sorted = sortClipItems(items);
  const filtered = filterChoreographyMarkers(markers, options.markerFilter ?? "all");
  if (sorted.length === 0 || filtered.length === 0) return [];
  const stride = Math.max(1, Math.floor(options.stride ?? 1));
  const anchor = options.from === "fromPlayhead"
    ? Math.max(0, options.playheadMs ?? 0)
    : Math.max(0, sorted[0]!.clip.startTime);
  const startIndex = resolveMarkerStartIndex(filtered, anchor);
  const minDuration = Math.max(1, roundTimelineMs(options.minClipDurationMs ?? 1));
  const updates: ChoreographyClipUpdate[] = [];

  for (let itemIndex = 0; itemIndex < sorted.length; itemIndex += 1) {
    const item = sorted[itemIndex]!;
    const markerIndex = startIndex + itemIndex * stride;
    const marker = filtered[markerIndex];
    if (!marker) break;
    const update: ChoreographyClipUpdate = {
      clipId: sorted[itemIndex]!.clip.id,
      startTime: roundTimelineMs(marker.timeMs)
    };
    const nextMarker = filtered[markerIndex + stride];
    if (options.fitDurationToNextMarker && item.clip.kind !== "group" && nextMarker) {
      let duration = Math.max(minDuration, roundTimelineMs(nextMarker.timeMs - marker.timeMs));
      if (item.clip.kind === "resource") {
        const sourceDuration = options.audioDurationByClipId?.get(item.clip.id);
        if (typeof sourceDuration === "number" && Number.isFinite(sourceDuration) && sourceDuration > 0) {
          const remainingSourceDuration = Math.max(0, roundTimelineMs(sourceDuration - (item.clip.sourceInMs ?? 0)));
          duration = Math.min(duration, remainingSourceDuration);
        }
      }
      update.duration = duration;
    }
    updates.push(update);
  }
  return updates;
}

const resolveNearestMarker = (timeMs: number, markers: readonly TimelineMarker[], toleranceMs: number) => {
  let nearest: TimelineMarker | undefined;
  let distance = Number.POSITIVE_INFINITY;
  for (const marker of markers) {
    const nextDistance = Math.abs(marker.timeMs - timeMs);
    if (nextDistance < distance) {
      distance = nextDistance;
      nearest = marker;
    }
  }
  return nearest && distance <= toleranceMs ? nearest : null;
};

export function computeQuantizeClipsToMarkers(
  items: readonly ChoreographyClipItem[],
  markers: readonly TimelineMarker[],
  toleranceMs = Number.POSITIVE_INFINITY,
  markerFilter: ChoreographyMarkerFilter = "all"
): ChoreographyClipUpdate[] {
  const filtered = filterChoreographyMarkers(markers, markerFilter);
  if (filtered.length === 0) return [];
  return sortClipItems(items).flatMap((item) => {
    const marker = resolveNearestMarker(item.clip.startTime, filtered, Math.max(0, toleranceMs));
    return marker ? [{ clipId: item.clip.id, startTime: roundTimelineMs(marker.timeMs) }] : [];
  });
}

const getClipKeyframes = (clip: TimelineClip) => {
  if (clip.kind === "group") return [];
  return clip.keyframes ?? [];
};

export function computeQuantizeKeyframesToMarkers(
  clip: TimelineClip,
  markers: readonly TimelineMarker[],
  options: QuantizeKeyframesToMarkersOptions = {}
): Array<{ keyframeId: string; timeMs: number }> {
  const filtered = filterChoreographyMarkers(markers, options.markerFilter ?? "all");
  const toleranceMs = Math.max(0, options.toleranceMs ?? Number.POSITIVE_INFINITY);
  const keyframes = getClipKeyframes(clip).filter(
    (keyframe) => !options.keyframeIds || options.keyframeIds.has(keyframe.id)
  );
  return keyframes.flatMap((keyframe) => {
    const absoluteTimeMs = clip.startTime + keyframe.timeMs;
    const marker = resolveNearestMarker(absoluteTimeMs, filtered, toleranceMs);
    if (!marker) return [];
    const nextLocalTime = roundTimelineMs(Math.max(0, marker.timeMs - clip.startTime));
    return [{ keyframeId: keyframe.id, timeMs: nextLocalTime }];
  });
}

const defaultBeatValue = (property: MarkerBeatProperty): number => {
  if (property === "scale") return 1;
  if (property === "opacity") return 1;
  if (property === "fov") return 45;
  return 0;
};

const clampBeatValue = (property: MarkerBeatProperty, value: number): number => {
  if (property === "opacity") return Math.min(1, Math.max(0, value));
  if (property === "scale") return Math.max(0.01, value);
  if (property === "fov") return Math.min(179, Math.max(1, value));
  return value;
};

const parseBeatValue = (value: number | string | undefined, property: MarkerBeatProperty): { value: number; suffix: string } => {
  if (typeof value === "number" && Number.isFinite(value)) return { value, suffix: "" };
  if (typeof value === "string") {
    const match = value.trim().match(/^(-?(?:\d+\.?\d*|\.\d+))(.*)$/);
    if (match) return { value: Number(match[1]), suffix: match[2] === "%" && (property === "x" || property === "y") ? "%" : "" };
  }
  return { value: defaultBeatValue(property), suffix: "" };
};

const createBeatProperties = (
  property: MarkerBeatProperty,
  value: number,
  suffix: string
): Partial<TimelineKeyframeProperties & CameraTransformProperties> => ({
  [property]: suffix ? `${roundTimelineMs(value)}${suffix}` : roundTimelineMs(value)
});

export function buildMarkerBeatKeyframes(
  clip: TimelineClip,
  markers: readonly TimelineMarker[],
  options: MarkerBeatKeyframeOptions
): MarkerBeatKeyframe[] {
  if (clip.kind === "group") return [];
  const filtered = filterChoreographyMarkers(markers, options.markerFilter ?? "beat")
    .filter((marker) => marker.timeMs >= clip.startTime - 0.1 && marker.timeMs <= clip.startTime + clip.duration + 0.1);
  const stride = Math.max(1, Math.floor(options.stride ?? 1));
  const phaseOffset = Math.max(0, Math.floor(options.phaseOffset ?? 0));
  const selected = filtered.filter((_, index) => index % stride === phaseOffset % stride).slice(0, options.maxMarkers ?? MAX_BEAT_IMPULSE_MARKERS);
  const { value: baseValue, suffix } = parseBeatValue(options.baseValue, options.property);
  const delta = Number.isFinite(options.delta) ? options.delta : 0;
  const pattern = options.pattern ?? "pulse";
  const result: MarkerBeatKeyframe[] = [];
  const push = (timeMs: number, value: number, interpolation: "linear" | "step" = "linear", easing?: string) => {
    if (timeMs < clip.startTime - 0.1 || timeMs > clip.startTime + clip.duration + 0.1) return;
    result.push({
      timeMs: roundTimelineMs(Math.max(0, timeMs - clip.startTime)),
      properties: createBeatProperties(options.property, clampBeatValue(options.property, value), suffix),
      interpolation,
      ...(easing && interpolation !== "step" ? { easing } : {})
    });
  };

  if (pattern === "pulse") {
    const requestedAttack = Math.max(0, options.attackMs ?? 80);
    const requestedRelease = Math.max(0, options.releaseMs ?? 120);
    for (let markerIndex = 0; markerIndex < selected.length; markerIndex += 1) {
      const marker = selected[markerIndex]!;
      const nextMarker = selected[markerIndex + 1];
      const gap = nextMarker ? Math.max(0, nextMarker.timeMs - marker.timeMs) : requestedAttack + requestedRelease;
      const total = requestedAttack + requestedRelease;
      const ratio = total > 0 ? Math.min(1, gap / total) : 1;
      const attack = roundTimelineMs(requestedAttack * ratio);
      const release = Math.max(0, roundTimelineMs(Math.min(requestedRelease * ratio, gap - attack)));
      push(marker.timeMs, baseValue);
      push(marker.timeMs + attack, baseValue + delta, "linear", options.easing ?? "ease-out");
      push(marker.timeMs + attack + release, baseValue);
    }
  } else {
    selected.forEach((marker, index) => {
      const sign = (index + phaseOffset) % 2 === 0 ? 1 : -1;
      const value = pattern === "step" ? baseValue + (sign > 0 ? delta : 0) : baseValue + sign * delta;
      push(marker.timeMs, value, pattern === "step" ? "step" : "linear", options.easing ?? "ease-out");
    });
    if (pattern === "alternate" && options.returnToBase !== false) {
      const last = selected[selected.length - 1];
      if (last) push(last.timeMs + Math.max(1, options.releaseMs ?? 80), baseValue);
    }
  }

  const deduped = new Map<string, MarkerBeatKeyframe>();
  for (const keyframe of result) deduped.set(`${keyframe.timeMs}:${String(options.property)}`, keyframe);
  return [...deduped.values()].sort((left, right) => left.timeMs - right.timeMs);
}
