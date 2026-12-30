import { resolveFrequencyBandColor, SPECTRUM_FLOOR_DB, SPECTRUM_ROWS, type RGB } from "@/core/audioSpectrum";
import { BAR_STEP, BAR_WIDTH, type WaveformView } from "./constants";
import { getBarFractionFromOutputAmplitude } from "./audio-math";
import { buildWaveformSampleBuckets, sampleWaveformBar, waveformCache, type SourceWaveformSummary } from "./waveform-cache";

export interface WaveformViewport {
  summary: SourceWaveformSummary;
  view: WaveformView;
  left: number;
  right: number;
  dpr: number;
  pixelsPerSecond: number;
  duration: number;
  sourceStart: number;
  gain: number;
  gainSamples?: number[];
  splitStereo: boolean;
  color?: string;
  burnColor?: string;
}

function gainAt(viewport: WaveformViewport, pixel: number) {
  const { gain, gainSamples, duration, pixelsPerSecond } = viewport;
  if (!gainSamples?.length || !gain) return gain;
  const index = Math.min(1, pixel / (duration * pixelsPerSecond)) * (gainSamples.length - 1);
  const start = Math.floor(index);
  const a = gainSamples[start]!;
  const b = gainSamples[start + 1] ?? a;
  return gain * Math.max(0, a + (b - a) * (index - start));
}

/** Waveform tokens in main.css are six-digit sRGB hex values in both themes. */
function rgb(style: CSSStyleDeclaration, token: string): RGB {
  const value = parseInt(style.getPropertyValue(token).trim().slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

export function drawWaveform(ctx: CanvasRenderingContext2D, v: WaveformViewport) {
  const { summary, left, right, dpr } = v;
  const style = getComputedStyle(ctx.canvas);
  const mono = v.color ?? style.getPropertyValue("--waveform-rms");
  const clip = v.burnColor ?? style.getPropertyValue("--waveform-clip");
  const bands = [rgb(style, "--waveform-low"), rgb(style, "--waveform-mid"), rgb(style, "--waveform-high")] as const;
  const count = v.splitStereo && summary.spectrum?.stereo ? 2 : 1;
  const buckets = buildWaveformSampleBuckets({
    clipLeftPx: left, clipRightPx: right, barCount: Math.ceil((right - left) / BAR_STEP),
    pixelsPerSecond: v.pixelsPerSecond, clipDurationSec: v.duration, sourceStartSec: v.sourceStart,
    sampleRate: summary.sampleRate, maxSampleExclusive: summary.totalSamples, barStepPx: BAR_STEP
  });
  for (let c = 0; c < count; c++) {
    const bottom = Math.round(ctx.canvas.height * (c + 1) / count);
    const height = bottom - Math.round(ctx.canvas.height * c / count);
    for (let i = 0; i < buckets.length; i++) {
      const pixel = i * BAR_STEP;
      const gain = gainAt(v, left + pixel + BAR_WIDTH / 2);
      const bar = sampleWaveformBar(summary, buckets[i]!, count === 2 ? c : undefined);
      const peak = getBarFractionFromOutputAmplitude(bar.peak * gain);
      if (!peak) continue;
      const x = Math.round(pixel * dpr);
      const width = Math.max(1, Math.round((pixel + BAR_WIDTH) * dpr) - x);
      const peakHeight = Math.max(1, Math.round(peak * height));
      ctx.fillStyle = v.view === "frequency" && summary.spectrum
        ? `rgb(${resolveFrequencyBandColor(bar.low, bar.mid, bar.high, bands).join(",")})` : mono;
      ctx.globalAlpha = 0.48;
      ctx.fillRect(x, bottom - peakHeight, width, peakHeight);
      ctx.globalAlpha = 1;
      const rms = getBarFractionFromOutputAmplitude(bar.rms * gain);
      if (rms > 0) {
        const rmsHeight = Math.max(1, Math.round(rms * height));
        ctx.globalAlpha = 0.82;
        ctx.fillRect(x, bottom - rmsHeight, width, rmsHeight);
        ctx.globalAlpha = 1;
      }
      if (bar.peak * gain > 1) {
        ctx.fillStyle = clip;
        ctx.fillRect(x, bottom - peakHeight, width, Math.max(1, Math.round(dpr)));
      }
    }
  }
}

function heatPalette(style: CSSStyleDeclaration) {
  const cool = rgb(style, "--spectrogram-cool");
  const warm = rgb(style, "--spectrogram-warm");
  const hot = rgb(style, "--spectrogram-hot");
  const palette = new Uint8ClampedArray(256 * 4);
  for (let i = 1; i < 256; i++) {
    const t = i / 255;
    const color = resolveFrequencyBandColor(Math.max(0, 1 - 2*t), 1 - Math.abs(2*t - 1), Math.max(0, 2*t - 1), [cool, warm, hot]);
    palette.set(color, i * 4);
    palette[i * 4 + 3] = Math.round(255 * t);
  }
  return new Uint32Array(palette.buffer);
}

/** Yield between visible tiles so cold FFT work can span frames. Clip-relative columns stay fixed on scroll. */
export function* drawSpectrogram(ctx: CanvasRenderingContext2D, v: WaveformViewport) {
  const { summary, left, right, dpr, pixelsPerSecond, sourceStart } = v;
  const palette = heatPalette(getComputedStyle(ctx.canvas));
  const tileWidth = 64;
  const sampleAt = (x: number) => (sourceStart + x / pixelsPerSecond) * summary.sampleRate;
  const end = Math.min(right, v.duration * pixelsPerSecond, (summary.totalSamples / summary.sampleRate - sourceStart) * pixelsPerSecond);
  const height = ctx.canvas.height;
  for (let x = left; x < end; ) {
    const next = Math.min(end, (Math.floor(x / tileWidth) + 1) * tileWidth);
    const count = Math.ceil(next - x);
    const db = waveformCache.getSpectrogram(summary.sourceKey, sampleAt(x), sampleAt(next), count);
    if (!db?.length) return;
    const startPx = Math.round((x - left) * dpr);
    const width = Math.max(1, Math.round((next - left) * dpr) - startPx);
    const image = ctx.createImageData(width, height);
    const pixels = new Uint32Array(image.data.buffer);
    for (let col = 0; col < width; col++) {
      const index = Math.floor(col * count / width);
      const gainDb = 20 * Math.log10(gainAt(v, x + index + 0.5));
      for (let row = 0; row < height; row++) {
        const from = Math.floor(row * SPECTRUM_ROWS / height);
        const to = Math.max(from + 1, Math.floor((row + 1) * SPECTRUM_ROWS / height));
        let peak = SPECTRUM_FLOOR_DB;
        for (let k = from; k < to; k++) peak = Math.max(peak, db[index * SPECTRUM_ROWS + k]!);
        if (peak <= SPECTRUM_FLOOR_DB) continue;
        const intensity = Math.min(1, Math.max(0, 1 - (peak + gainDb) / SPECTRUM_FLOOR_DB));
        pixels[(height - 1 - row) * width + col] = palette[Math.round(intensity * 255)]!;
      }
    }
    ctx.putImageData(image, startPx, 0);
    x = next;
    yield;
  }
}
