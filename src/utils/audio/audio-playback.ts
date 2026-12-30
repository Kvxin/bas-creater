import { computeAudioClipSchedule } from "@/core/audioSchedule";
import { normalizePlaybackRate } from "@/core/timeline";
import { isAudioTrackAudible } from "@/core/timelineTracks";
import type { AudioResource } from "@/types/resource";
import type { TimelineClip, TimelineTrack } from "@/types/timeline";
import type { AudioEngine } from "@/utils/audio/audio-engine";

export interface ScheduleAudioPlaybackOptions {
  audioEngine: AudioEngine;
  tracks: TimelineTrack[];
  audioResources: AudioResource[];
  startTimeMs: number;
  playbackRate?: number;
  windowEndMs?: number | null;
  /** 有分组时，起点、循环出点和播放时钟均为组内时间，轨道始终来自根工程。 */
  group?: { offsetMs: number; durationMs: number };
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
    group,
    isStillActive,
    isClipMuted,
    getEffectiveVolume,
    getCurrentTimeMs,
    onLoadError
  } = options;

  const playbackRate = normalizePlaybackRate(options.playbackRate);
  audioEngine.stopAll();
  if (!audioResources.length || typeof AudioContext === "undefined") return;
  await audioEngine.ensureResumed();

  if (!isStillActive()) return;

  const originMs = group?.offsetMs ?? 0;
  const startTimeMs = originMs + options.startTimeMs;
  const windowEndMs = group
    ? originMs + Math.min(options.windowEndMs ?? group.durationMs, group.durationMs)
    : options.windowEndMs;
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
            // 资源失效后旧解码仍可返回；同一 URL 的新缓冲不能授权旧请求发声。
            if (signal.aborted || !isStillActive() || !audioEngine.hasCachedBuffer(resource.url, buffer)) return;
            const schedule = computeAudioClipSchedule({
              clipStartMs: clipStart,
              clipDurationMs: clip.duration,
              sourceInMs: clip.sourceInMs ?? 0,
              bufferDurationSec: buffer.duration,
              playbackTimeMs: originMs + getCurrentTimeMs(),
              audioContextTimeSec: audioEngine.getCurrentTime(),
              playbackRate,
              windowEndMs
            });
            if (!schedule) return;
            audioEngine.scheduleClip(
              clip.id,
              buffer,
              schedule.whenSec,
              schedule.offsetSec,
              schedule.durationSec,
              volumeDb,
              playbackRate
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
