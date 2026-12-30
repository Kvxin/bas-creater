interface ChannelEnvelope {
  peaks: Float32Array;
  rms: Float32Array;
  lowBand: Uint8Array;
  midBand: Uint8Array;
  highBand: Uint8Array;
}

export interface AudioSpectrumSummary extends ChannelEnvelope {
  stereo?: [ChannelEnvelope, ChannelEnvelope];
}

function envelope(count: number): ChannelEnvelope {
  return {
    peaks: new Float32Array(count),
    rms: new Float32Array(count),
    lowBand: new Uint8Array(count),
    midBand: new Uint8Array(count),
    highBand: new Uint8Array(count)
  };
}

function writeBands(target: ChannelEnvelope, index: number, low: number, mid: number, high: number) {
  const total = low + mid + high;
  if (!total) return;
  target.lowBand[index] = Math.round(255 * low / total);
  target.midBand[index] = Math.round(255 * mid / total);
  target.highBand[index] = Math.round(255 * high / total);
}

// Second-order Butterworth, transposed direct form II. Each channel and branch owns its delay state.
function biquad(rate: number, cutoff: number, highPass: boolean) {
  if (cutoff >= rate / 2) return (value: number) => highPass ? 0 : value;
  const angle = (2 * Math.PI * cutoff) / rate;
  const cos = Math.cos(angle);
  const alpha = Math.sin(angle) * Math.SQRT1_2;
  const b0 = (1 + (highPass ? cos : -cos)) / (2 * (1 + alpha));
  const b1 = (highPass ? -2 : 2) * b0;
  const a1 = (-2 * cos) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  let z1 = 0, z2 = 0;
  return (x: number) => {
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b0 * x - a2 * y;
    return y;
  };
}

function splitBands(rate: number) {
  return {
    low: biquad(rate, 250, false),
    midHighPass: biquad(rate, 250, true),
    midLowPass: biquad(rate, 4000, false),
    high: biquad(rate, 4000, true)
  };
}

/** Advance in whole buckets; reread channel views between slices because playback can detach them. */
export function createSpectrumAnalyzer(length: number, sampleRate: number, channelCount: number, bucketSize: number) {
  const count = Math.ceil(length / bucketSize);
  const summary: AudioSpectrumSummary = {
    ...envelope(count),
    stereo: channelCount === 2 ? [envelope(count), envelope(count)] : undefined
  };
  const filters = Array.from({ length: channelCount }, () => splitBands(sampleRate));
  let index = 0;
  function advance(channels: readonly Float32Array[], buckets: number): boolean {
    const limit = Math.min(count, index + buckets);
    for (; index < limit; index++) {
      const start = index * bucketSize;
      const end = Math.min(length, start + bucketSize);
      let peak = 0, power = 0, low = 0, mid = 0, high = 0;
      for (let c = 0; c < channelCount; c++) {
        const data = channels[c]!;
        const f = filters[c]!;
        let channelPeak = 0, channelPower = 0;
        let channelLow = 0, channelMid = 0, channelHigh = 0;
        for (let j = start; j < end; j++) {
          const raw = data[j]!;
          const x = Number.isFinite(raw) ? raw : 0;
          channelPeak = Math.max(channelPeak, Math.abs(x));
          channelPower += x * x;
          channelLow += f.low(x) ** 2;
          channelMid += f.midLowPass(f.midHighPass(x)) ** 2;
          channelHigh += f.high(x) ** 2;
        }
        peak = Math.max(peak, channelPeak);
        power += channelPower;
        low += channelLow;
        mid += channelMid;
        high += channelHigh;
        const stereo = summary.stereo?.[c];
        if (stereo) {
          stereo.peaks[index] = channelPeak;
          stereo.rms[index] = Math.sqrt(channelPower / (end - start));
          if (channelPower > 0) writeBands(stereo, index, channelLow, channelMid, channelHigh);
        }
      }
      summary.peaks[index] = peak;
      summary.rms[index] = Math.sqrt(power / ((end - start) * channelCount));
      if (power > 0) writeBands(summary, index, low, mid, high);
    }
    return index === count;
  }
  return { advance, summary };
}

export function analyzeAudioSpectrumSummary(channels: readonly Float32Array[], sampleRate: number, bucketSize = 128) {
  const length = Math.max(0, ...channels.map(channel => channel.length));
  const analyzer = createSpectrumAnalyzer(length, sampleRate, channels.length, Math.max(1, Math.floor(bucketSize) || 1));
  analyzer.advance(channels, Infinity);
  return analyzer.summary;
}

export type RGB = readonly [number, number, number];

export function resolveFrequencyBandColor(low: number, mid: number, high: number, colors: readonly [RGB, RGB, RGB]): RGB {
  const total = low + mid + high;
  if (!total) return colors[1];
  const mix = (i: number) => Math.round((low * colors[0][i]! + mid * colors[1][i]! + high * colors[2][i]!) / total);
  return [mix(0), mix(1), mix(2)];
}

const SIZE = 512;
const HALF = SIZE / 2;
export const SPECTRUM_ROWS = 128;
export const SPECTRUM_FLOOR_DB = -70;
const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const cos = Float64Array.from({ length: HALF }, (_, i) => Math.cos(-2 * Math.PI * i / SIZE));
const sin = Float64Array.from({ length: HALF }, (_, i) => Math.sin(-2 * Math.PI * i / SIZE));
const reversed = new Uint16Array(SIZE);
for (let i = 1; i < SIZE; i++) reversed[i] = (reversed[i >> 1]! >> 1) | ((i & 1) * HALF);

function fft(real: Float64Array, imag: Float64Array) {
  for (let step = 1; step < SIZE; step *= 2) {
    const stride = HALF / step;
    for (let base = 0; base < SIZE; base += 2 * step) {
      for (let j = base, k = 0; j < base + step; j++, k += stride) {
        const other = j + step;
        const re = real[other]! * cos[k]! - imag[other]! * sin[k]!;
        const im = real[other]! * sin[k]! + imag[other]! * cos[k]!;
        real[other] = real[j]! - re;
        imag[other] = imag[j]! - im;
        real[j] = real[j]! + re;
        imag[j] = imag[j]! + im;
      }
    }
  }
}

/** Column-major dB, low to high. Sample window centres lie in [startSample, endSample). */
export function computeSpectrogramColumns(
  channels: readonly Float32Array[], sampleRate: number, startSample: number, endSample: number, colCount: number
): Float32Array {
  const length = Math.max(0, ...channels.map(channel => channel.length));
  const start = Math.max(0, startSample);
  const end = Math.min(length, endSample);
  if (!(end > start) || !Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isInteger(colCount) || colCount <= 0) {
    return new Float32Array();
  }
  const db = new Float32Array(colCount * SPECTRUM_ROWS).fill(SPECTRUM_FLOOR_DB);
  const real = new Float64Array(SIZE), imag = new Float64Array(SIZE), power = new Float64Array(HALF + 1);
  const bins = Float64Array.from({ length: SPECTRUM_ROWS + 1 }, (_, i) =>
    (SIZE * 40 * 400 ** (i / SPECTRUM_ROWS)) / sampleRate
  );
  // A periodic Hann has coherent gain 1/2. Combine channel power so opposite phases do not cancel.
  const scale = (4 / SIZE) ** 2 / channels.length;
  for (let x = 0; x < colCount; x++) {
    const offset = Math.floor(start + (x + 0.5) * (end - start) / colCount) - HALF;
    power.fill(0);
    for (const channel of channels) {
      for (let i = 0; i < SIZE; i++) {
        const v = channel[offset + i]!;
        real[reversed[i]!] = Number.isFinite(v) ? v * hann[i]! : 0;
      }
      imag.fill(0);
      fft(real, imag);
      for (let i = 0; i <= HALF; i++) power[i] = power[i]! + real[i]! ** 2 + imag[i]! ** 2;
    }
    for (let y = 0; y < SPECTRUM_ROWS; y++) {
      const left = bins[y]!, right = bins[y + 1]!;
      if (left > HALF) break;
      // Interpolate narrow bass rows; keep the strongest bin inside wide treble rows.
      const center = Math.min(HALF, Math.sqrt(left * right));
      const lo = Math.floor(center);
      let peak = power[lo]! + (center - lo) * (power[Math.min(HALF, lo + 1)]! - power[lo]!);
      for (let k = Math.ceil(left); k < right && k <= HALF; k++) peak = Math.max(peak, power[k]!);
      if (peak > 0) db[x * SPECTRUM_ROWS + y] = Math.min(0, Math.max(SPECTRUM_FLOOR_DB, 10 * Math.log10(peak * scale)));
    }
  }
  return db;
}
