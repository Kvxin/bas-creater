import test from "node:test";
import assert from "node:assert/strict";
import {
  buildShotFrameMetrics,
  computeShotFrameDistance,
  detectShotCutsFromMetrics,
  extractShotFrameDescriptor,
  filterShotCuts,
  resolveShotScanWindow,
  type ShotFrameDescriptor
} from "../src/core/shotCutDetection";
import {
  isCutMarker,
  mergeBeatMarkers,
  mergeCutMarkers,
  removeBeatMarkers,
  removeCutMarkers
} from "../src/core/timeline";
import { scanShotFrames, type ShotProgress } from "../src/utils/videoShotDetector";

function frame(pixel: (x: number, y: number) => number[]) {
  const rgba = new Uint8ClampedArray(32 * 18 * 4);
  for (let i = 0; i < 32 * 18; i++) rgba.set([...pixel(i % 32, Math.floor(i / 32)), 255], i * 4);
  return extractShotFrameDescriptor(rgba, 32, 18);
}
const gray = (v: number) => frame(() => [v, v, v]);
const red = frame(() => [210, 30, 10]);
const blue = frame(() => [5, 20, 215]);
const split = (flip: boolean, gain = 1) =>
  frame((_, y) => {
    const v = (y < 9 === flip ? 52 : 184) * gain;
    return [v, v, v];
  });
const metrics = (frames: ShotFrameDescriptor[]) =>
  buildShotFrameMetrics(
    frames.map((descriptor, i) => ({
      timeMs: (i * 1000) / 30,
      descriptor
    }))
  );
const detect = (frames: ShotFrameDescriptor[], mergeFades = true) =>
  detectShotCutsFromMetrics(metrics(frames), { mergeFades, minShotMs: 0 }).map(c => Math.round(c.timeMs * 0.03));

test("soft binning has no quantization cliff; spatial correlation detects a palette-preserving flip", () => {
  assert.ok(computeShotFrameDistance(gray(16), gray(17)) < 0.04);
  assert.ok(computeShotFrameDistance(split(true), split(false)) > 0.99);
  assert.equal(computeShotFrameDistance(red, red), 0);
  assert.throws(() => extractShotFrameDescriptor(new Uint8ClampedArray(4), 32, 18));
  assert.deepEqual(detect([]), []);
  assert.deepEqual(detect([red]), []);
  assert.deepEqual(detect([red, blue]), [1]);
});

function shotSequence() {
  const pan = (n: number) => frame(x => ((x + n) % 32 < 16 ? [190, 60, 10] : [220, 90, 40]));
  return Array.from({ length: 600 }, (_, i) => {
    if (i < 90) return pan(Math.max(0, Math.min(60, i - 15)));
    if (i < 180) return blue;
    if (i === 240 || i === 241) return gray(255);
    if (i < 300) return split(false);
    if (i < 435) return split(true, 1 + Math.min(60, Math.max(0, i - 330)) / 300);
    if (i <= 442) return split(true, ((442 - i) / 8) * 1.2);
    return gray(Math.min(140, (i - 442) * 20));
  });
}

test("600 frames: pan, hard cuts, flash, identical-palette flip, exposure drift and a single fade valley", () => {
  const frames = shotSequence();
  assert.deepEqual(detect(frames), [90, 180, 300, 442]);
  const coarse = frames.flatMap((descriptor, i) => (i % 6 ? [] : [{ timeMs: (i * 1000) / 30, descriptor }]));
  const cuts = detectShotCutsFromMetrics(buildShotFrameMetrics(coarse));
  assert.deepEqual(
    cuts.filter(c => !c.fade).map(c => c.timeMs),
    [3000, 6000, 10000]
  );
  assert.equal(cuts.filter(c => c.fade).length, 1);
});

test("coarse-to-fine scanning refines to individual frames and snapshots only confirmed cuts", async t => {
  const frames = shotSequence();
  for (const stepMs of [200, 100] as const) {
    const progress: ShotProgress[] = [];
    const reads: number[] = [];
    const thumbnails: number[] = [];
    const cuts = await scanShotFrames(
      {
        durationMs: 20000,
        async describe(ms) {
          reads.push(ms);
          return frames[Math.round(ms * 0.03)]!;
        },
        async thumbnail(ms) {
          thumbnails.push(ms);
          return String(ms);
        }
      },
      {
        fps: 30,
        stepMs,
        mergeFades: true,
        signal: new AbortController().signal,
        groupOffsetMs: 0,
        referenceOffsetMs: 0,
        onProgress: p => progress.push(p)
      }
    );
    assert.deepEqual(
      cuts.map(c => c.timeMs),
      [3000, 6000, 10000, 14733.3]
    );
    assert.equal(thumbnails.length, 8);
    assert.ok(reads.length <= 20000 / stepMs + 20);
    assert.equal(new Set(reads).size, reads.length);
    t.diagnostic(`${stepMs}ms: ${reads.length} descriptor reads, ${thumbnails.length} thumbnails`);
    assert.deepEqual(progress[progress.length - 1], { phase: "refine", percent: 100, count: 4 });
    assert.ok(progress.every((p, i) => !i || p.percent >= progress[i - 1]!.percent));
  }
});

test("a one-frame flash crossing a work-area boundary cannot become a cut", async () => {
  const source = {
    durationMs: 4000,
    async describe(ms: number) {
      return Math.round(ms * 0.03) === 90 ? gray(255) : red;
    },
    async thumbnail(ms: number) {
      return String(ms);
    }
  };
  for (const area of [
    { startMs: 0, endMs: 3050 },
    { startMs: 3033.3, endMs: 4000 }
  ]) {
    const cuts = await scanShotFrames(source, {
      fps: 30,
      stepMs: 200,
      mergeFades: true,
      signal: new AbortController().signal,
      onProgress: () => {},
      groupOffsetMs: 0,
      referenceOffsetMs: 0,
      area
    });
    assert.deepEqual(cuts, []);
  }
});

test("coarse sampling merges short fades even when the valley falls between samples", async () => {
  for (const target of [0, 255]) {
    for (const framesPerSide of [7, 6, 5]) {
      for (let valley = 63; valley < 69; valley++) {
        const cuts = await scanShotFrames(
          {
            durationMs: 4000,
            async describe(ms) {
              const distance = Math.abs(Math.round(ms * 0.03) - valley);
              return gray(target + (128 - target) * Math.min(1, distance / framesPerSide));
            },
            async thumbnail(ms) {
              return String(ms);
            }
          },
          {
            fps: 30,
            stepMs: 200,
            mergeFades: true,
            signal: new AbortController().signal,
            onProgress: () => {},
            groupOffsetMs: 0,
            referenceOffsetMs: 0
          }
        );
        assert.deepEqual(
          cuts.map(c => [Math.round(c.timeMs * 0.03), c.fade]),
          [[valley, target ? "white" : "black"]],
          `target ${target}, half-width ${framesPerSide}, valley ${valley}`
        );
      }
    }
  }
});

test("scan covers off-grid cuts at the work area in point but never its out point", async () => {
  const source = {
    durationMs: 4000,
    async describe(ms: number) {
      return ms < 1200 ? red : ms < 1850 ? blue : ms < 2200 ? red : blue;
    },
    async thumbnail(ms: number) {
      return String(ms);
    }
  };
  const controller = new AbortController();
  const options = {
    fps: 30,
    stepMs: 200 as const,
    mergeFades: true,
    signal: controller.signal,
    onProgress: () => {},
    groupOffsetMs: 900.1,
    groupDurationMs: 3000,
    referenceOffsetMs: -200,
    area: { startMs: 499.9, endMs: 1499.9 }
  };
  const cuts = await scanShotFrames(source, options);
  assert.deepEqual(
    cuts.map(c => c.timeMs),
    [499.9, 1166.6]
  );
  assert.equal(cuts[0]?.beforeMs, 466.6);
  await assert.rejects(scanShotFrames(source, { ...options, onProgress: () => controller.abort() }), {
    name: "AbortError"
  });
});

test("one/two frame white and black flashes are removed on both edges; prolonged fades peak once", () => {
  for (const v of [0, 255]) {
    for (const length of [1, 2]) {
      assert.deepEqual(detect([...Array(9).fill(red), ...Array(length).fill(gray(v)), ...Array(9).fill(red)]), []);
    }
    const fade = Array.from({ length: 61 }, (_, i) => gray(v + (128 - v) * Math.min(1, Math.abs(i - 30) / 15)));
    assert.deepEqual(detect(fade), [30]);
    assert.deepEqual(detect(fade, false), []);
  }
  assert.deepEqual(detect(Array.from({ length: 90 }, (_, i) => gray(40 + 2 * i))), []);
  assert.deepEqual(detect(Array.from({ length: 60 }, (_, i) => (i % 2 ? red : blue))), []);
});

test("cached sensitivity is monotone and minimum spacing keeps the stronger local cut", () => {
  const cuts = [0.25, 0.8, 0.5, 0.15].map((score, i) => ({ score, timeMs: 200 * i }));
  let previous: typeof cuts = [];
  for (let sensitivity = 0; sensitivity <= 100; sensitivity++) {
    const next = filterShotCuts(cuts, { sensitivity, minShotMs: 350 });
    assert.ok(previous.every(c => next.includes(c)));
    previous = next;
  }
  assert.deepEqual(
    previous.map(c => c.timeMs),
    [200, 600]
  );
  assert.equal(filterShotCuts(cuts, { sensitivity: 100, minShotMs: 200 }).length, 4);
});

test("the exact minimum interval survives a fractional group or reference offset", () => {
  const cuts = [950.1, 1300.1, 1650].map(timeMs => ({ timeMs, score: 1 }));
  assert.deepEqual(filterShotCuts(cuts, { minShotMs: 350 }), cuts.slice(0, 2));
});

test("video time = local + group + reference offset; work area out is exclusive, group end inclusive", () => {
  const options = { videoDurationMs: 9000, groupOffsetMs: 2000.1, groupDurationMs: 1000, referenceOffsetMs: -250 };
  assert.deepEqual(resolveShotScanWindow(options), { startMs: 1750.1, endMs: 2750.2, offsetMs: 1750.1 });
  assert.deepEqual(resolveShotScanWindow({ ...options, area: { startMs: 100, endMs: 900 } }), {
    startMs: 1850.1,
    endMs: 2650.1,
    offsetMs: 1750.1
  });
  assert.equal(resolveShotScanWindow({ ...options, referenceOffsetMs: 8000 }), null);
  assert.deepEqual(resolveShotScanWindow({ ...options, referenceOffsetMs: -2400.1 }), {
    startMs: 0,
    endMs: 600.1,
    offsetMs: -400
  });
});

test("fractional 0.5 ms collisions preserve manual markers and deduplicate added cuts and beats", () => {
  const manual = { id: "manual", timeMs: 63.9 };
  const times = [64.4, 1.7, 2.2];
  for (const merged of [
    mergeCutMarkers({ existingMarkers: [manual], cutTimesMs: times }),
    mergeBeatMarkers({ existingMarkers: [manual], beatTimesMs: times })
  ]) {
    assert.deepEqual(merged.map(marker => marker.timeMs), [1.7, 63.9]);
    assert.deepEqual(merged[1], manual);
  }
});

test("marker merging protects existing manual, beat and out-of-scope cut IDs at the 0.5 ms boundary", () => {
  const scopeRangeMs = { minMs: 1000, maxMs: 2000 };
  const existingMarkers = [
    { id: "out", label: "cut", timeMs: 999.9 },
    { id: "beat", label: "beat", timeMs: 1100 },
    { id: "manual", label: "Verse", timeMs: 1300 },
    { id: "in", label: "cut", timeMs: 1500 }
  ];
  const merged = mergeCutMarkers({
    existingMarkers,
    scopeRangeMs,
    cutTimesMs: [1000, 1099.5, 1300.5, 1800, 1800.5, 2100]
  });
  assert.deepEqual(
    merged.map(m => m.timeMs),
    [999.9, 1100, 1300, 1800]
  );
  assert.deepEqual(removeCutMarkers(merged, scopeRangeMs), existingMarkers.slice(0, 3));
  const beats = mergeBeatMarkers({ existingMarkers: merged, beatTimesMs: [900, 1800] });
  assert.deepEqual(removeBeatMarkers(beats).filter(isCutMarker), merged.filter(isCutMarker));
});
