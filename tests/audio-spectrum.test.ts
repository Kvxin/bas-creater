import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeAudioSpectrumSummary,
  computeSpectrogramColumns,
  createSpectrumAnalyzer,
  resolveFrequencyBandColor,
  SPECTRUM_FLOOR_DB,
  SPECTRUM_ROWS
} from "../src/core/audioSpectrum";
import { buildWaveformSampleBuckets, sampleWaveformBar } from "../src/utils/audio/waveform-cache";

const tone = (hz: number, rate = 44100) => Float32Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * hz * i / rate));

test("independent Butterworth bands isolate bass, vocals and treble; slicing preserves filter history", () => {
  for (const rate of [44100, 48000]) {
    for (const [hz, band] of [[80, "lowBand"], [1000, "midBand"], [8000, "highBand"]] as const) {
      const channels = [tone(hz, rate)];
      const full = analyzeAudioSpectrumSummary(channels, rate);
      const purity = full[band].reduce((sum, x) => sum + x, 0) / (full.peaks.length * 255);
      assert.ok(purity > 0.95, `${hz} Hz at ${rate}: ${purity}`);
      const sliced = createSpectrumAnalyzer(rate, rate, 1, 128);
      assert.equal(sliced.advance(channels, 17), false);
      assert.equal(sliced.advance(channels, 512), true);
      assert.deepEqual(sliced.summary, full);
    }
  }
  assert.deepEqual(resolveFrequencyBandColor(1, 2, 1, [[100, 0, 0], [0, 100, 0], [0, 0, 100]]), [25, 50, 25]);
});

test("silent, short, nonfinite and multichannel PCM use actual sample counts without phase cancellation", () => {
  const silent = analyzeAudioSpectrumSummary([new Float32Array([NaN, Infinity, 0])], 8000);
  for (const values of [silent.peaks, silent.rms, silent.lowBand, silent.midBand, silent.highBand]) {
    assert.deepEqual([...values], [0]);
  }
  assert.equal(analyzeAudioSpectrumSummary([], 48000).peaks.length, 0);
  const stereo = analyzeAudioSpectrumSummary([Float32Array.of(1, -1), Float32Array.of(-0.5, 0.5)], 44100);
  assert.equal(stereo.stereo?.[0].peaks[0], 1);
  assert.equal(stereo.stereo?.[1].rms[0], 0.5);
  assert.ok(Math.abs(stereo.rms[0]! - Math.sqrt(0.625)) < 1e-6);
  const multi = analyzeAudioSpectrumSummary([Float32Array.of(NaN), Float32Array.of(0), Float32Array.of(-1)], 48000);
  assert.equal(multi.peaks[0], 1);
  assert.ok(Math.abs(multi.rms[0]! - Math.sqrt(1 / 3)) < 1e-6);
  assert.equal(multi.stereo, undefined);
});

test("FFT maps visible column centres onto logarithmic bins with Hann gain correction and a finite floor", () => {
  const rate = 48000;
  const signal = new Float32Array(rate * 2);
  signal.set(tone(937.5, rate));
  signal.set(tone(7500, rate).map(x => x * 0.5), rate);
  const db = computeSpectrogramColumns([signal, signal.map(x => -x)], rate, 0, signal.length, 2);
  assert.equal(db.length, SPECTRUM_ROWS * 2);
  for (const [x, hz] of [937.5, 7500].entries()) {
    const column = db.slice(x * SPECTRUM_ROWS, (x + 1) * SPECTRUM_ROWS);
    const peak = Math.max(...column);
    assert.equal(column.indexOf(peak), Math.floor(SPECTRUM_ROWS * Math.log(hz / 40) / Math.log(400)));
    assert.ok(Math.abs(peak + x * 6.0206) < 0.01);
    assert.ok(column.every(level => level >= -70 && level <= 0));
  }
  const cropped = computeSpectrogramColumns([signal], rate, rate, rate * 3, 1);
  assert.deepEqual(cropped, db.slice(SPECTRUM_ROWS));
  const short = computeSpectrogramColumns([Float32Array.of(NaN, 0)], 8000, -1, 20, 4);
  assert.ok(short.length === SPECTRUM_ROWS * 4 && short.every(level => level === SPECTRUM_FLOOR_DB));
  for (const [start, end, count] of [[0, 0, 5], [-8, -2, 1], [signal.length, Infinity, 2], [1, 4, 0]] as const) {
    assert.equal(computeSpectrogramColumns([signal], rate, start, end, count).length, 0);
  }
});

test("expanded stereo waveforms use each channel's own band colors and compact waveforms keep the mix", () => {
  const sampleRate = 48000;
  const channels = [tone(80, sampleRate), tone(8000, sampleRate)];
  const spectrum = analyzeAudioSpectrumSummary(channels, sampleRate);
  const summary = {
    sourceKey: "stereo", totalSamples: sampleRate, sampleRate, bucketSize: 128, amplitudes: spectrum.peaks, spectrum
  };
  const bucket = { bucketStart: 0, bucketEnd: sampleRate };
  const left = sampleWaveformBar(summary, bucket, 0);
  const right = sampleWaveformBar(summary, bucket, 1);
  const mix = sampleWaveformBar(summary, bucket);
  assert.ok(left.low > 19 * (left.mid + left.high), "left channel should be predominantly bass");
  assert.ok(right.high > 19 * (right.low + right.mid), "right channel should be predominantly treble");
  assert.ok(mix.low > mix.high * 0.9 && mix.high > mix.low * 0.9);
  const sliced = createSpectrumAnalyzer(sampleRate, sampleRate, 2, 128);
  assert.equal(sliced.advance(channels, 31), false);
  assert.equal(sliced.advance(channels, Infinity), true);
  assert.deepEqual(sliced.summary, spectrum);
});

test("viewport sampling preserves source trim, stereo peaks, energy and partial bucket RMS", () => {
  const channels = [Float32Array.of(0, 0, 1, 1, 0), Float32Array.of(0, 0, 0, 0, 0)];
  const spectrum = analyzeAudioSpectrumSummary(channels, 1000, 2);
  const summary = { sourceKey: "trim", totalSamples: 5, sampleRate: 1000, bucketSize: 2, amplitudes: spectrum.peaks, spectrum };
  const [bucket] = buildWaveformSampleBuckets({
    clipLeftPx: 1, clipRightPx: 6, pixelsPerSecond: 1000, sourceStartSec: 0.001, clipDurationSec: 0.004,
    barCount: 1, barStepPx: 5, maxSampleExclusive: 5, sampleRate: 1000
  });
  assert.deepEqual(bucket, { bucketStart: 2, bucketEnd: 5 });
  const left = sampleWaveformBar(summary, bucket!, 0);
  assert.equal(left.peak, 1);
  assert.ok(left.low + left.mid + left.high > 0);
  assert.equal(left.rms, Math.sqrt(2 / 3));
  assert.equal(sampleWaveformBar(summary, bucket!, 1).peak, 0);
  assert.equal(sampleWaveformBar(summary, { bucketStart: 6, bucketEnd: 5 }).rms, 0);
});
