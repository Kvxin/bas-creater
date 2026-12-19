export type PreviewBackdropMode = "black" | "checkerboard";

export type PreviewReferenceMediaKind = "image" | "video";

export interface PreviewReferenceMedia {
  kind: PreviewReferenceMediaKind;
  url: string;
  name: string;
}

export interface PreviewReferenceVideoSyncInput {
  rootTimeMs: number;
  offsetMs: number;
  durationSec?: number | null;
  isPlaying: boolean;
  sceneMode: boolean;
  publishingClock: boolean;
  previousSyncedRootWithOffsetMs?: number | null;
  videoPaused?: boolean;
}

export interface PreviewReferenceVideoSyncAction {
  shouldSeek: boolean;
  targetTimeSec: number;
  playback: "play" | "pause" | "keep";
}

export const PREVIEW_REFERENCE_MIN_OPACITY = 0;
export const PREVIEW_REFERENCE_MAX_OPACITY = 100;
export const PREVIEW_REFERENCE_DEFAULT_OPACITY = 100;

const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "mkv", "ogg", "ogv", "avi"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif"]);

/** Classify a local file into reference image or video using MIME type with extension fallback. */
export const classifyPreviewReferenceFile = (file: {
  type?: string | null;
  name?: string | null;
}): PreviewReferenceMediaKind | null => {
  const mime = (file.type ?? "").trim().toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";

  const name = (file.name ?? "").trim().toLowerCase();
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex < 0) return null;
  const ext = name.slice(dotIndex + 1);
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  return null;
};

/** Clamp reference layer opacity percentage to [0, 100]. */
export const clampPreviewReferenceOpacity = (value: number): number => {
  if (!Number.isFinite(value)) return PREVIEW_REFERENCE_DEFAULT_OPACITY;
  return Math.min(PREVIEW_REFERENCE_MAX_OPACITY, Math.max(PREVIEW_REFERENCE_MIN_OPACITY, Math.round(value)));
};

/** Normalize reference video timeline offset in milliseconds. */
export const normalizePreviewReferenceOffsetMs = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
};

/** Compute the target reference video timestamp in seconds, clamped to [0, durationSec]. */
export const computePreviewReferenceVideoTimeSec = (params: {
  rootTimeMs: number;
  offsetMs: number;
  durationSec?: number | null;
}): number => {
  const rawSec = Math.max(0, Math.round((params.rootTimeMs + params.offsetMs) * 10) / 10000);
  const durationSec = params.durationSec;
  if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(rawSec, durationSec);
  }
  return rawSec;
};

/**
 * Decide whether the reference <video> should seek and play/pause for a timeline state update.
 * Normal playback ticks under `publishingClock` avoid per-frame currentTime writes, while active
 * jumps (seek, group switch, loop-back, offset edits) resync immediately.
 */
export const resolvePreviewReferenceVideoSync = (
  input: PreviewReferenceVideoSyncInput
): PreviewReferenceVideoSyncAction => {
  const rawTimeMs = input.rootTimeMs + input.offsetMs;
  const durationSec =
    typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? input.durationSec
      : null;
  const targetTimeSec = computePreviewReferenceVideoTimeSec({
    rootTimeMs: input.rootTimeMs,
    offsetMs: input.offsetMs,
    durationSec
  });
  const isAtOrPastEnd = durationSec !== null && rawTimeMs / 1000 >= durationSec;

  if (input.sceneMode) {
    return { shouldSeek: false, targetTimeSec, playback: "pause" };
  }

  if (!input.isPlaying) {
    return { shouldSeek: true, targetTimeSec, playback: "pause" };
  }

  const prevMs = input.previousSyncedRootWithOffsetMs;
  const isBackwardJump = typeof prevMs === "number" && rawTimeMs < prevMs;

  if (input.publishingClock && !isBackwardJump) {
    if (rawTimeMs < 0) {
      return { shouldSeek: false, targetTimeSec: 0, playback: "pause" };
    }
    if (isAtOrPastEnd) {
      return { shouldSeek: false, targetTimeSec, playback: "pause" };
    }
    if (input.videoPaused && typeof prevMs === "number" && prevMs < 0 && rawTimeMs >= 0) {
      return { shouldSeek: true, targetTimeSec, playback: "play" };
    }
    return { shouldSeek: false, targetTimeSec, playback: "keep" };
  }

  if (rawTimeMs < 0) {
    return { shouldSeek: true, targetTimeSec: 0, playback: "pause" };
  }
  if (isAtOrPastEnd) {
    return { shouldSeek: true, targetTimeSec, playback: "pause" };
  }
  return { shouldSeek: true, targetTimeSec, playback: "play" };
};
