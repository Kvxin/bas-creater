import { computeAudioClipSchedule } from "@/core/audioSchedule";
import { isAudioTrackAudible } from "@/core/timelineTracks";
import type { AudioResource } from "@/types/resource";
import type { TimelineClip, TimelineTrack } from "@/types/timeline";
import type { AudioEngine } from "@/utils/audio/audio-engine";

export interface ScheduleAudioPlaybackOptions {
  audioEngine: AudioEngine;
  tracks: TimelineTrack[];
  audioResources: AudioResource[];
  startTimeMs: number;
  windowEndMs?: number | null;
  isStillActive: () => boolean;
  isClipMuted: (clip: TimelineClip) => boolean;
  getEffectiveVolume: (clip: TimelineClip) => number;
  getCurrentTimeMs: () => number;
  onLoadError?: (clipId: string, error: unknown) => void;
}

/**
 * 按左闭右开 `[startTimeMs, windowEndMs)` 窗口重新调度时间轴（含嵌套分组）内的音频片段。
 */
export async function scheduleAudioPlayback(options: ScheduleAudioPlaybackOptions): Promise<void> {
  const {
    audioEngine,
    tracks,
    audioResources,
    startTimeMs,
    windowEndMs,
    isStillActive,
    isClipMuted,
    getEffectiveVolume,
    getCurrentTimeMs,
    onLoadError
  } = options;

  audioEngine.stopAll();
  await audioEngine.ensureResumed();

  if (!isStillActive()) return;

  const hasWindowEnd = windowEndMs !== null && windowEndMs !== undefined && Number.isFinite(windowEndMs);
  const resourceById = new Map(audioResources.map((resource) => [resource.id, resource]));

  const scheduleTracks = (scopeTracks: TimelineTrack[], offsetMs = 0) => {
    for (const track of scopeTracks) {
      if (!isAudioTrackAudible(scopeTracks, track)) continue;
      for (const clip of track.clips) {
        if (clip.disabled) continue;
        const clipStart = offsetMs + clip.startTime;
        if (clip.kind === "group") {
          scheduleTracks(clip.tracks, clipStart);
          continue;
        }
        if (clip.kind !== "resource") continue;
        const resource = resourceById.get(clip.resourceId);
        if (!resource?.url || clipStart + clip.duration <= startTimeMs) continue;
        if (hasWindowEnd && clipStart >= windowEndMs) continue;
        if (isClipMuted(clip)) continue;

        const volumeDb = getEffectiveVolume(clip);
        const signal = audioEngine.bufferSignal(resource.url);
        void audioEngine
          .loadAudioBuffer(resource.url)
          .then((buffer) => {
            if (signal.aborted || !isStillActive()) return;
            const schedule = computeAudioClipSchedule({
              clipStartMs: clipStart,
              clipDurationMs: clip.duration,
              sourceInMs: clip.sourceInMs ?? 0,
              bufferDurationSec: buffer.duration,
              playbackTimeMs: getCurrentTimeMs(),
              audioContextTimeSec: audioEngine.getCurrentTime(),
              windowEndMs
            });
            if (!schedule) return;
            audioEngine.scheduleClip(
              clip.id,
              buffer,
              schedule.whenSec,
              schedule.offsetSec,
              schedule.durationSec,
              volumeDb
            );
          })
          .catch((error) => {
            if (!signal.aborted) onLoadError?.(clip.id, error);
          });
      }
    }
  };

  scheduleTracks(tracks);
}
