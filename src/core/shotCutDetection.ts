import { roundTimelineMs } from "@/core/timeline";
import type { TimelineWorkAreaRange } from "@/types/timeline";

export interface ShotFrameDescriptor {
  histogram: Float32Array;
  blocks: Float32Array;
  luma: number;
  contrast: number;
}

export interface ShotFrame {
  timeMs: number;
  descriptor: ShotFrameDescriptor;
}

export interface ShotFrameMetric extends ShotFrame {
  score: number;
}

export interface ShotCut {
  timeMs: number;
  score: number;
  fade?: "black" | "white";
}

export interface ShotScanScope {
  groupOffsetMs: number;
  groupDurationMs?: number;
  referenceOffsetMs: number;
  area?: TimelineWorkAreaRange;
}

/** 视频时刻 = 组内时刻 + 组偏移 + 参考偏移。负偏移不可提前钳制到零。 */
export function resolveShotScanWindow(options: ShotScanScope & { videoDurationMs: number }) {
  const offsetMs = Math.round((options.groupOffsetMs + options.referenceOffsetMs) * 10) / 10;
  const startMs = roundTimelineMs(offsetMs + (options.area?.startMs ?? 0));
  const limit = Math.min(options.area?.endMs ?? Infinity, (options.groupDurationMs ?? Infinity) + 0.1);
  const endMs = Number.isFinite(limit)
    ? Math.min(options.videoDurationMs, roundTimelineMs(offsetMs + limit))
    : options.videoDurationMs;
  return startMs < endMs ? { startMs, endMs, offsetMs } : null;
}

const bins = 16;
const columns = 8;
const rows = 6;

/** 亮度权重 1/2，两个色差通道各 1/4。每个样本按距离分配给相邻两桶。 */
export function extractShotFrameDescriptor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): ShotFrameDescriptor {
  const pixels = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < columns ||
    height < rows ||
    rgba.length !== pixels * 4
  )
    throw new RangeError("Invalid shot frame");
  const histogram = new Float32Array(bins * 3);
  const blocks = new Float32Array(columns * rows);
  const counts = new Uint32Array(blocks.length);
  const add = (offset: number, value: number, weight: number) => {
    const bin = Math.max(0, Math.min(bins - 1, value * (bins - 1)));
    const left = Math.floor(bin);
    const fraction = bin - left;
    histogram[offset + left]! += weight * (1 - fraction);
    if (fraction) histogram[offset + left + 1]! += weight * fraction;
  };
  let luma = 0;
  for (let i = 0; i < pixels; i++) {
    const r = rgba[i * 4]! / 255;
    const g = rgba[i * 4 + 1]! / 255;
    const b = rgba[i * 4 + 2]! / 255;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    add(0, y, 0.5);
    add(bins, (b - y) / 1.772 + 0.5, 0.25);
    add(bins * 2, (r - y) / 1.402 + 0.5, 0.25);
    const index =
      Math.floor(((i % width) * columns) / width) + columns * Math.floor((Math.floor(i / width) * rows) / height);
    blocks[index]! += y;
    counts[index]!++;
    luma += y;
  }
  luma /= pixels;
  let energy = 0;
  const mean = blocks.reduce((sum, v, i) => sum + v / counts[i]!, 0) / blocks.length;
  for (let i = 0; i < histogram.length; i++) histogram[i]! /= pixels;
  for (let i = 0; i < blocks.length; i++) {
    blocks[i] = blocks[i]! / counts[i]! - mean;
    energy += blocks[i]! ** 2;
  }
  const contrast = Math.sqrt(energy / blocks.length);
  if (contrast > 0.01) {
    const norm = Math.sqrt(energy);
    for (let i = 0; i < blocks.length; i++) blocks[i]! /= norm;
  }
  return { histogram, blocks, luma, contrast };
}

export function computeShotFrameDistance(a: ShotFrameDescriptor, b: ShotFrameDescriptor): number {
  let difference = 0;
  let correlation = 0;
  for (let i = 0; i < a.histogram.length; i++) difference += Math.abs(a.histogram[i]! - b.histogram[i]!);
  for (let i = 0; i < a.blocks.length; i++) correlation += a.blocks[i]! * b.blocks[i]!;
  // 平坦区域归一化会放大量化噪声；此时仅依赖颜色。
  const structure = Math.min(a.contrast, b.contrast) <= 0.01 ? 0 : (1 - correlation) / 2;
  return Math.min(1, Math.max(difference / 2, structure));
}

/** 一次性扣除前后各四个间隔的运动基线。滑块重筛不再读取像素或重复算中位数。 */
export function buildShotFrameMetrics(frames: readonly ShotFrame[]): ShotFrameMetric[] {
  const distances = frames.map((frame, i) =>
    i ? computeShotFrameDistance(frames[i - 1]!.descriptor, frame.descriptor) : 0
  );
  return frames.map((frame, i) => {
    const nearby: number[] = [];
    for (let j = Math.max(1, i - 4); j <= Math.min(frames.length - 1, i + 4); j++) {
      if (j !== i) nearby.push(distances[j]!);
    }
    nearby.sort((a, b) => a - b);
    const median = nearby[Math.floor(nearby.length / 2)] ?? 0;
    return { ...frame, score: Math.max(0, distances[i]! - median) };
  });
}

interface ShotFilter {
  sensitivity?: number;
  minShotMs?: number;
}

export function filterShotCuts<T extends ShotCut>(cuts: readonly T[], options: ShotFilter = {}): T[] {
  const threshold = 0.58 - Math.min(100, Math.max(0, options.sensitivity ?? 60)) * 0.005;
  const spacing = Math.max(0, options.minShotMs ?? 350);
  const ranked = cuts.filter(c => c.score >= threshold).sort((a, b) => b.score - a.score || a.timeMs - b.timeMs);
  if (!spacing) return ranked.sort((a, b) => a.timeMs - b.timeMs);
  const kept = new Map<number, T>();
  // 带小数的组内时刻相减时，恰好达到最小间隔的两点可能只差一个浮点尾数。
  const epsilon = 1e-6;
  for (const cut of ranked) {
    const slot = Math.floor((cut.timeMs + epsilon) / spacing);
    if (
      kept.has(slot) ||
      cut.timeMs - (kept.get(slot - 1)?.timeMs ?? -Infinity) < spacing - epsilon ||
      (kept.get(slot + 1)?.timeMs ?? Infinity) - cut.timeMs < spacing - epsilon
    )
      continue;
    kept.set(slot, cut);
  }
  return [...kept.values()].sort((a, b) => a.timeMs - b.timeMs);
}

export function isShotFlash(before: ShotFrameDescriptor, peak: ShotFrameDescriptor, after: ShotFrameDescriptor) {
  return (
    computeShotFrameDistance(before, after) < 0.12 &&
    (Math.abs(before.luma - peak.luma) > 0.1 || computeShotFrameDistance(before, peak) > 0.45)
  );
}

// 连续向黑/白移动再返回的区间，只保留最靠近极值的一帧。单侧硬切不视为淡变。
function findFade(frames: readonly ShotFrame[], i: number): { start: number; end: number; cut: ShotCut } | null {
  const peak = frames[i]!;
  const white = peak.descriptor.luma > 0.5;
  const level = (j: number) => (white ? 1 - frames[j]!.descriptor.luma : frames[j]!.descriptor.luma);
  const min = level(i);
  if (min > 0.16 || min >= level(i - 1) || min > level(i + 1)) return null;
  let start = i,
    end = i;
  while (start > 0 && level(start - 1) > level(start) + 0.002 && peak.timeMs - frames[start]!.timeMs < 1800) start--;
  while (end + 1 < frames.length && Math.abs(level(end + 1) - min) < 0.002) end++;
  const plateauEnd = end;
  while (
    end + 1 < frames.length &&
    level(end + 1) > level(end) + 0.002 &&
    frames[end]!.timeMs - frames[plateauEnd]!.timeMs < 1800
  )
    end++;
  const depth = Math.min(level(start), level(end)) - min;
  if (depth < 0.18 || (i - start < 2 && end - plateauEnd < 2)) return null;
  return { start, end, cut: { timeMs: peak.timeMs, score: Math.min(1, depth * 2), fade: white ? "white" : "black" } };
}

/** 短淡变的极值可能正好夹在两次粗采样之间。仅对缺少渐变斜坡证据的谷底补采一个中点。 */
export function findShotFadeProbes(frames: readonly ShotFrame[]): number[] {
  const probes: number[] = [];
  for (let i = 1; i + 1 < frames.length; i++) {
    const white = frames[i]!.descriptor.luma > 0.5;
    const level = (j: number) => (white ? 1 - frames[j]!.descriptor.luma : frames[j]!.descriptor.luma);
    const center = level(i);
    if (center > 0.32 || center >= level(i - 1) || center > level(i + 1)) continue;
    const left = Math.max(level(i - 1), level(Math.max(0, i - 2)));
    const right = Math.max(level(i + 1), level(Math.min(frames.length - 1, i + 2)));
    if (Math.min(left, right) - center < 0.18 || findFade(frames, i)) continue;
    probes.push(level(i - 1) <= level(i + 1) ? i - 1 : i);
  }
  return probes;
}

export function detectShotCutsFromMetrics(
  frames: readonly ShotFrameMetric[],
  options: ShotFilter & { mergeFades?: boolean; coarse?: boolean } = {}
): ShotCut[] {
  const excluded = new Set<number>();
  const cuts: ShotCut[] = [];
  for (let i = 1; i + 1 < frames.length; i++) {
    if (!options.coarse) {
      for (const length of [1, 2]) {
        const post = frames[i + length];
        if (post && isShotFlash(frames[i - 1]!.descriptor, frames[i]!.descriptor, post.descriptor)) {
          for (let j = i; j <= i + length; j++) excluded.add(j);
          break;
        }
      }
    }
    if (options.mergeFades === false || excluded.has(i)) continue;
    const fade = findFade(frames, i);
    if (!fade) continue;
    cuts.push(fade.cut);
    for (let j = fade.start + 1; j <= fade.end; j++) excluded.add(j);
    i = fade.end - 1;
  }
  for (let i = 1; i < frames.length; i++) {
    if (!excluded.has(i)) cuts.push({ timeMs: frames[i]!.timeMs, score: frames[i]!.score });
  }
  return filterShotCuts(cuts, options);
}
