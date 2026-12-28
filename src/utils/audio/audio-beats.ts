import {
  computeRmsEnvelope,
  DEFAULT_AUDIO_BEAT_FRAME_INTERVAL_MS,
  detectAudioBeatsFromEnvelope,
  type AudioBeatDetectionOptions
} from "@/core/audioBeats";
import { getAudioEngine } from "@/utils/audio/audio-engine";

export type AudioBufferBeatDetectionOptions = Omit<AudioBeatDetectionOptions, "envelope" | "frameIntervalMs"> & {
  frameIntervalMs?: number;
};

/** Decode a referenced audio URL and detect onset markers from its PCM data. */
export async function detectAudioBeatsFromUrl(
  audioUrl: string,
  options: AudioBufferBeatDetectionOptions
): Promise<number[]> {
  if (!audioUrl) return [];
  const buffer = await getAudioEngine().loadAudioBuffer(audioUrl);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const frameIntervalMs = options.frameIntervalMs ?? DEFAULT_AUDIO_BEAT_FRAME_INTERVAL_MS;
  const envelope = computeRmsEnvelope(channels, buffer.sampleRate, frameIntervalMs);
  return detectAudioBeatsFromEnvelope({ ...options, envelope, frameIntervalMs });
}
