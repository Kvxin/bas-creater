import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { computeAudioClipSchedule } from "./audioSchedule";
import { roundTimelineMs } from "./timeline";
import { isAudioTrackAudible } from "./timelineVisibility";

export interface AudioScrubGrain {
  clipId: string;
  resourceId: string;
  offsetSec: number;
  durationSec: number;
  volumeDb: number;
  fadeSec: number;
}

interface ScrubOptions {
  targetTimeMs: number;
  rootTracks: readonly TimelineTrack[];
  bufferDurationSecByResourceId: ReadonlyMap<string, number>;
  isClipMuted: (clip: TimelineClip) => boolean;
  getEffectiveVolume: (clip: TimelineClip) => number;
  grainDurationMs?: number;
}

/** 只试听命中根时刻的片段。递归时保留祖先的右边界和每层独立的 Solo 规则。 */
export function computeAudioScrubGrains(options: ScrubOptions): AudioScrubGrain[] {
  const { targetTimeMs, grainDurationMs = 55, bufferDurationSecByResourceId } = options;
  if (!Number.isFinite(grainDurationMs) || grainDurationMs <= 0 || !Number.isFinite(targetTimeMs)) return [];
  const grains: AudioScrubGrain[] = [];
  function visit(tracks: readonly TimelineTrack[], baseMs: number, windowEndMs: number) {
    for (const track of tracks) {
      if (!isAudioTrackAudible(tracks, track)) continue;
      for (const clip of track.clips) {
        const start = baseMs + clip.startTime;
        const end = start + clip.duration;
        if (clip.disabled || targetTimeMs < start || targetTimeMs >= end) continue;
        if (clip.kind === "group") {
          visit(clip.tracks, start, Math.min(windowEndMs, end));
          continue;
        }
        if (clip.kind !== "resource") continue;
        const bufferDurationSec = bufferDurationSecByResourceId.get(clip.resourceId);
        if (!bufferDurationSec || options.isClipMuted(clip)) continue;
        const schedule = computeAudioClipSchedule({
          clipStartMs: start, clipDurationMs: clip.duration, sourceInMs: clip.sourceInMs,
          bufferDurationSec, playbackTimeMs: targetTimeMs, audioContextTimeSec: 0, windowEndMs
        });
        if (!schedule || !Number.isFinite(schedule.offsetSec)) continue;
        const { offsetSec, durationSec } = schedule;
        grains.push({
          clipId: clip.id, resourceId: clip.resourceId, offsetSec, durationSec,
          volumeDb: options.getEffectiveVolume(clip), fadeSec: Math.min(0.006, durationSec / 3)
        });
      }
    }
  }
  visit(options.rootTracks, 0, targetTimeMs + grainDurationMs);
  return grains;
}

/** 工作区仅控制普通循环；试播始终以触发时的播放头为中心。 */
export function computePlayAroundRange({ playheadMs, durationMs, preRollMs = 1000, postRollMs = 1000 }: {
  playheadMs: number;
  durationMs: number;
  preRollMs?: number;
  postRollMs?: number;
}) {
  if (![playheadMs, durationMs, preRollMs, postRollMs].every(Number.isFinite)) return null;
  const anchorMs = Math.max(0, Math.min(playheadMs, durationMs));
  const startMs = Math.max(0, anchorMs - Math.max(0, preRollMs));
  const endMs = Math.min(durationMs, anchorMs + Math.max(0, postRollMs));
  return endMs > startMs ? { startMs, endMs, anchorMs } : null;
}

type Timing = Pick<TimelineResourceClip, "startTime" | "duration" | "sourceInMs">;
export type AudioTimingPatch = Partial<Timing>;
interface TrimLimits { audioDurationMs: number; minDurationMs: number }

/** 改时长时保留源入点；只改源入点时保留整个时间轴窗口。 */
export function clampAudioClipTimingPatch(clip: Timing, patch: AudioTimingPatch, limits: TrimLimits) {
  const total = roundTimelineMs(limits.audioDurationMs);
  if (!total || !Number.isSafeInteger(Math.round(total * 10)) || !Object.values(patch).every(Number.isFinite)) return null;
  // 单独改时长时，源尾余量可能短于新帧率的一帧；此时以余量为限，不能倒移入点。
  const available = patch.sourceInMs === undefined ? roundTimelineMs(total - (clip.sourceInMs ?? 0)) : total;
  const min = Math.min(available, Math.max(0.1, roundTimelineMs(limits.minDurationMs)));
  // 改帧率后已有片段可能短于一帧，滑移与对齐不能顺带延长这类片段。
  const keep = patch.duration === undefined ? roundTimelineMs(clip.duration) : min;
  if (keep > total || keep === 0) return null;
  const sourceInMs = Math.min(roundTimelineMs(total - keep), roundTimelineMs(patch.sourceInMs ?? clip.sourceInMs ?? 0));
  const duration = patch.duration === undefined
    ? keep
    : Math.min(roundTimelineMs(total - sourceInMs), Math.max(min, roundTimelineMs(patch.duration)));
  const startTime = roundTimelineMs(patch.startTime ?? clip.startTime);
  if (!Number.isSafeInteger(Math.round((startTime + duration) * 10))) return null;
  return { startTime, duration, sourceInMs };
}

export function computeAudioClipSlip(clip: Timing, deltaMs: number, limits: TrimLimits) {
  return clampAudioClipTimingPatch(clip, { sourceInMs: (clip.sourceInMs ?? 0) + deltaMs }, limits);
}

export function computeAudioClipTrimReset(clip: Timing, limits: TrimLimits) {
  return clampAudioClipTimingPatch(clip, { sourceInMs: 0, duration: limits.audioDurationMs }, limits);
}
