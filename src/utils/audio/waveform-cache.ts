import { DEFAULT_WAVEFORM_BUCKET_SIZE } from "./constants";
import { getAudioEngine } from "./audio-engine";
import {
  analyzeAudioSpectrumSummary,
  computeSpectrogramColumns,
  createSpectrumAnalyzer,
  type AudioSpectrumSummary
} from "@/core/audioSpectrum";

// ============================================================
// 类型定义
// ============================================================

export interface SampleBucket {
  bucketStart: number;
  bucketEnd: number;
}

export interface SourceWaveformSummary {
  sourceKey: string;
  sampleRate: number;
  totalSamples: number;
  bucketSize: number;
  amplitudes: Float32Array;
  spectrum?: AudioSpectrumSummary;
}

// ============================================================
// 波形摘要构建
// ============================================================

function channelsOf(buffer: AudioBuffer) {
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
}

/**
 * 为音频文件构建波形摘要。
 * 将 AudioBuffer 划分为固定大小的桶，每个桶记录峰值振幅。
 */
export function buildSourceWaveformSummary(
  sourceKey: string,
  buffer: AudioBuffer,
  bucketSize = DEFAULT_WAVEFORM_BUCKET_SIZE,
): SourceWaveformSummary {
  const safeBucketSize = Math.max(1, Math.floor(bucketSize) || 1);
  const spectrum = analyzeAudioSpectrumSummary(channelsOf(buffer), buffer.sampleRate, safeBucketSize);

  return {
    sourceKey,
    sampleRate: buffer.sampleRate,
    totalSamples: buffer.length,
    bucketSize: safeBucketSize,
    amplitudes: spectrum.peaks,
    spectrum
  };
}

// ============================================================
// 可视区域采样桶构建
// ============================================================

/**
 * 根据可视区域参数构建采样桶列表。
 * 每个桶对应一个波形条形，确定需要从摘要中读取哪个范围的样本。
 */
export function buildWaveformSampleBuckets(params: {
  clipLeftPx: number;
  clipRightPx: number;
  barCount: number;
  pixelsPerSecond: number;
  clipDurationSec: number;
  sourceStartSec: number;
  sampleRate: number;
  maxSampleExclusive: number;
  barStepPx: number;
}): SampleBucket[] {
  const {
    clipLeftPx,
    clipRightPx,
    barCount,
    pixelsPerSecond,
    clipDurationSec,
    sourceStartSec,
    sampleRate,
    maxSampleExclusive,
    barStepPx,
  } = params;

  return Array.from({ length: barCount }, (_, index) => {
    const bucketLeftPx = clipLeftPx + index * barStepPx;
    const bucketRightPx = Math.min(clipRightPx, bucketLeftPx + barStepPx);
    const clipStartSec = Math.max(0, Math.min(clipDurationSec, bucketLeftPx / pixelsPerSecond));
    const clipEndSec = Math.max(clipStartSec, Math.min(clipDurationSec, bucketRightPx / pixelsPerSecond));
    const sourceBucketStartSec = sourceStartSec + clipStartSec;
    const sourceBucketEndSec = sourceStartSec + clipEndSec;

    return {
      bucketStart: Math.max(0, Math.floor(sourceBucketStartSec * sampleRate)),
      bucketEnd: Math.min(maxSampleExclusive, Math.max(0, Math.ceil(sourceBucketEndSec * sampleRate))),
    };
  });
}

/** Weight partial buckets and band ratios by duration and energy when zoomed out. */
export function sampleWaveformBar(summary: SourceWaveformSummary, bucket: SampleBucket, channel?: number) {
  const { spectrum, bucketSize, totalSamples } = summary;
  const envelope = channel === undefined ? spectrum : spectrum?.stereo?.[channel];
  const peaks = envelope?.peaks ?? summary.amplitudes;
  const start = Math.max(0, bucket.bucketStart);
  const end = Math.min(totalSamples, bucket.bucketEnd);
  let peak = 0, power = 0, low = 0, mid = 0, high = 0;
  const limit = end > start ? Math.ceil(end / bucketSize) : 0;
  for (let i = Math.floor(start / bucketSize); i < limit; i++) {
    peak = Math.max(peak, peaks[i]!);
    if (!envelope || !spectrum) continue;
    const samples = Math.min(end, (i + 1) * bucketSize) - Math.max(start, i * bucketSize);
    const weight = samples * envelope.rms[i]! ** 2;
    power += weight;
    low += weight * spectrum.lowBand[i]!;
    mid += weight * spectrum.midBand[i]!;
    high += weight * spectrum.highBand[i]!;
  }
  return { peak, rms: end > start ? Math.sqrt(power / (end - start)) : 0, low, mid, high };
}

export function sampleSourceWaveformSummary(summary: SourceWaveformSummary, buckets: SampleBucket[]): number[] {
  return buckets.map(bucket => sampleWaveformBar(summary, bucket).peak);
}

// ============================================================
// 波形缓存（内存中）
// ============================================================

interface CacheEntry {
  peaks: Promise<SourceWaveformSummary>;
  promise: Promise<SourceWaveformSummary>;
  ready: boolean;
}

function yieldToUI(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 0);
    signal.addEventListener("abort", finish, { once: true });
  });
}

const BUCKET = DEFAULT_WAVEFORM_BUCKET_SIZE;
const SLICE_BUCKETS = 65536 / BUCKET;

async function buildPeaks(sourceKey: string, buffer: AudioBuffer, signal: AbortSignal): Promise<SourceWaveformSummary> {
  const amplitudes = new Float32Array(Math.ceil(buffer.length / BUCKET));
  let deadline = performance.now() + 4;
  for (let i = 0; i < amplitudes.length && !signal.aborted; i += SLICE_BUCKETS) {
    const end = Math.min(i + SLICE_BUCKETS, amplitudes.length);
    for (const data of channelsOf(buffer)) {
      for (let b = i; b < end; b++) {
        const stop = Math.min(buffer.length, (b + 1) * BUCKET);
        let peak = amplitudes[b]!;
        for (let j = b * BUCKET; j < stop; j++) {
          const sample = Math.abs(data[j]!);
          if (sample > peak && Number.isFinite(sample)) peak = sample;
        }
        amplitudes[b] = peak;
      }
    }
    if (performance.now() >= deadline && end < amplitudes.length) {
      await yieldToUI(signal);
      deadline = performance.now() + 4;
    }
  }
  return { sourceKey, sampleRate: buffer.sampleRate, totalSamples: buffer.length, bucketSize: BUCKET, amplitudes };
}

export class WaveformCache {
  private cache = new Map<string, CacheEntry>();
  private tiles = new Map<string, { url: string; data: Float32Array }>();

  has(audioUrl: string): boolean {
    return Boolean(this.cache.get(audioUrl)?.ready);
  }

  get size(): number {
    return this.cache.size;
  }

  getSourceSummary(url: string, onPeaks?: (summary: SourceWaveformSummary) => void): Promise<SourceWaveformSummary> {
    const engine = getAudioEngine();
    const signal = engine.bufferSignal(url);
    let entry = this.cache.get(url);
    if (!entry) {
      const peaks = engine.loadAudioBuffer(url).then(buffer => buildPeaks(url, buffer, signal));
      const discard = () => {
        if (this.cache.get(url) !== entry) return;
        this.cache.delete(url);
        for (const [key, tile] of this.tiles) if (tile.url === url) this.tiles.delete(key);
      };
      signal.addEventListener("abort", discard, { once: true });
      const promise = peaks.then(async summary => {
        if (signal.aborted) return summary;
        await yieldToUI(signal);
        const buffer = engine.getCachedBuffer(url);
        if (signal.aborted || !buffer) return summary;
        const analyzer = createSpectrumAnalyzer(buffer.length, buffer.sampleRate, buffer.numberOfChannels, BUCKET);
        let deadline = performance.now() + 4;
        while (!analyzer.advance(channelsOf(buffer), SLICE_BUCKETS)) {
          if (performance.now() < deadline) continue;
          await yieldToUI(signal);
          if (signal.aborted) return summary;
          deadline = performance.now() + 4;
        }
        summary.amplitudes = analyzer.summary.peaks;
        summary.spectrum = analyzer.summary;
        if (entry && this.cache.get(url) === entry) entry.ready = true;
        return summary;
      }).catch(error => {
        signal.removeEventListener("abort", discard);
        discard();
        throw error;
      });
      entry = { peaks, promise, ready: false };
      this.cache.set(url, entry);
    }
    if (onPeaks && !entry.ready) {
      return Promise.all([entry.promise, entry.peaks.then(summary => {
        if (!signal.aborted) onPeaks(summary);
      })]).then(([result]) => result);
    }
    return entry.promise;
  }

  /** Visible, clip-aligned tiles only. Reuse overlapping tiles on scroll and all tiles on gain/theme changes. */
  getSpectrogram(url: string, start: number, end: number, columns: number): Float32Array | undefined {
    const buffer = getAudioEngine().getCachedBuffer(url);
    if (!buffer || !this.cache.has(url)) return;
    const key = `${url}:${start}:${end}:${columns}`;
    let tile = this.tiles.get(key);
    if (tile) {
      this.tiles.delete(key);
    } else {
      const data = computeSpectrogramColumns(channelsOf(buffer), buffer.sampleRate, start, end, columns);
      tile = { url, data };
      if (this.tiles.size >= 256) this.tiles.delete(this.tiles.keys().next().value!);
    }
    this.tiles.set(key, tile);
    return tile.data;
  }

  /** 清除指定 URL 的缓存 */
  invalidate(audioUrl: string): void {
    if (this.cache.has(audioUrl)) getAudioEngine().invalidateBuffer(audioUrl);
  }

  /** 清除所有缓存 */
  clear(): void {
    for (const url of this.cache.keys()) this.invalidate(url);
  }
}

/** 全局波形缓存单例 */
export const waveformCache = new WaveformCache();
