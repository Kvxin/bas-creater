import { getCameraBaseKeyframeTimeMs, normalizeCameraKeyframes } from "./camera";
import { buildAnchorCompensationPatch, type TextAnchorGeometry } from "./canvasAnchor";
import type { CoordinateReferenceSize } from "./coordinates";
import { moveClipChannelKeyframe } from "./keyframeChannels";
import {
  BASE_KEYFRAME_ID,
  getBaseKeyframeTimeMs,
  normalizeKeyframes,
  pickKeyframePropertiesForResource,
  roundKeyframeTime
} from "./keyframes";
import { applyClipUpdates } from "./timelineTracks";
import type { AnyDanmu } from "@/types/danmu";
import type { PropertyKeyframeChannelId, TimelineClip, TimelineTrack } from "@/types/timeline";

export interface NumericEditTarget {
  clip: TimelineClip | null;
  resource?: AnyDanmu;
  anchorGeometry?: TextAnchorGeometry & { canvas: CoordinateReferenceSize };
  /** Omitted for the transform/style tabs. The animation tab always targets a specific frame. */
  keyframeId?: string;
  channel?: PropertyKeyframeChannelId | null;
}

/** Preview on copies only. In particular, never allocate or select a real automatic keyframe during a gesture. */
export function previewNumericClip(
  target: NumericEditTarget,
  field: string,
  value: number | string,
  currentTime: number,
  tolerance: number,
  autoKeyframe: boolean
): TimelineClip | null {
  const { clip, resource, keyframeId, channel } = target;
  if (!clip) return null;
  const copy = { ...clip };
  if (copy.kind === "group") return { ...copy, startTime: Number(value) };
  const geometry = target.anchorGeometry;
  if (geometry && copy.kind === "resource" && resource?.type === "text" && (field === "anchorX" || field === "anchorY")) {
    const anchor = { [field]: Number(value) };
    return { ...copy, ...buildAnchorCompensationPatch(copy, resource, anchor, geometry.canvas, geometry) };
  }
  if (field === "durationMs" || field === "duration") {
    applyClipUpdates(copy, { duration: Number(value) });
    return copy;
  }

  const base = copy.kind === "camera" ? getCameraBaseKeyframeTimeMs(copy) : getBaseKeyframeTimeMs(copy);
  const local = currentTime - copy.startTime;
  const timeMs = roundKeyframeTime(local);
  const patch = { [field]: value };
  const auto = keyframeId === undefined && autoKeyframe && local >= 0 && local <= copy.duration && timeMs !== base &&
    (copy.kind === "camera" || (resource && Object.keys(pickKeyframePropertiesForResource(resource, patch)).length > 0));
  if (!auto && (!keyframeId || keyframeId === BASE_KEYFRAME_ID)) {
    if (copy.kind === "camera") copy.camera = { ...copy.camera, ...patch };
    else if (field === "z") copy.z = Number(value);
    else applyClipUpdates(copy, { overrides: { ...copy.overrides, ...patch } });
    return copy;
  }

  if (field === "timeMs" && keyframeId && channel) {
    const moved = moveClipChannelKeyframe(copy, keyframeId, channel, Number(value), tolerance);
    if (moved) copy.keyframes = moved.keyframes;
    return copy;
  }
  const frames = [...(copy.keyframes ?? [])];
  const index = frames.findIndex(frame => auto
    ? Math.abs(roundKeyframeTime(frame.timeMs) - timeMs) <= tolerance
    : frame.id === keyframeId);
  const previous = frames[index];
  if (field === "timeMs" && previous) {
    const next = roundKeyframeTime(Math.max(-copy.startTime, Number(value)));
    frames[index] = { ...previous, timeMs: next === base && copy.duration > 0 ? roundKeyframeTime(base + 1) : next };
  } else if (previous) {
    frames[index] = {
      ...previous,
      timeMs: auto ? timeMs : previous.timeMs,
      properties: { ...previous.properties, ...patch }
    };
  } else if (auto) {
    frames.push({ id: "__preview__", timeMs, properties: patch, interpolation: "linear" });
  }
  copy.keyframes = copy.kind === "camera" ? normalizeCameraKeyframes(frames) : normalizeKeyframes(frames);
  return copy;
}

export function projectInspectorTracks(
  tracks: TimelineTrack[], clips: ReadonlyMap<string, TimelineClip>, path: readonly string[] = []
): TimelineTrack[] {
  if (!clips.size) return tracks;
  if (path.length) {
    const [id, ...rest] = path;
    return tracks.map(track => {
      if (!track.clips.some(clip => clip.kind === "group" && clip.id === id)) return track;
      return { ...track, clips: track.clips.map(clip => clip.kind === "group" && clip.id === id
        ? { ...clip, tracks: projectInspectorTracks(clip.tracks, clips, rest) }
        : clip) };
    });
  }
  function projectLane<T extends TimelineTrack>(track: T): T {
    if (!track.clips.some(clip => clips.has(clip.id))) return track;
    return { ...track, clips: track.clips.map(clip => clips.get(clip.id) ?? clip) };
  }
  return tracks.map(track => {
    const lane = projectLane(track);
    return track.subTracks ? { ...lane, subTracks: track.subTracks.map(projectLane) } : lane;
  });
}
