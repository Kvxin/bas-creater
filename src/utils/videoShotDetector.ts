import {
  buildShotFrameMetrics,
  computeShotFrameDistance,
  detectShotCutsFromMetrics,
  extractShotFrameDescriptor,
  findShotFadeProbes,
  isShotFlash,
  resolveShotScanWindow,
  type ShotCut,
  type ShotFrameDescriptor,
  type ShotScanScope
} from "@/core/shotCutDetection";
import { getFrameDurationMs, roundTimelineMs } from "@/core/timeline";

export interface ShotPreview extends ShotCut {
  before: string;
  after: string;
  beforeMs: number;
}

export interface ShotProgress {
  phase: "coarse" | "refine";
  percent: number;
  count: number;
}

interface ScanOptions extends ShotScanScope {
  fps: number;
  stepMs: 100 | 200;
  mergeFades: boolean;
  signal: AbortSignal;
  onProgress: (progress: ShotProgress) => void;
}

interface FrameSource {
  durationMs: number;
  describe(timeMs: number): Promise<ShotFrameDescriptor>;
  thumbnail(timeMs: number): Promise<string>;
}

/** 只在候选窗口细分，按帧号乘帧长取样，避免 29.97fps 等逐次累加漂移。 */
export async function scanShotFrames(source: FrameSource, options: ScanOptions): Promise<ShotPreview[]> {
  const { signal, onProgress } = options;
  signal.throwIfAborted();
  const window = resolveShotScanWindow({ ...options, videoDurationMs: source.durationMs });
  if (!window) return [];
  const { offsetMs, startMs, endMs } = window;
  const frameMs = getFrameDurationMs(options.fps);
  const first = Math.max(0, Math.ceil((startMs - 0.05) / frameMs) - 1);
  const last = Math.ceil((endMs - 0.05) / frameMs) - 1;
  if (last <= first) return [];
  const cache = new Map<number, ShotFrameDescriptor>();
  const read = async (index: number) => {
    signal.throwIfAborted();
    const cached = cache.get(index);
    if (cached) return cached;
    const descriptor = await source.describe(index * frameMs);
    cache.set(index, descriptor);
    return descriptor;
  };
  const frames = [];
  const stride = Math.max(1, options.stepMs / frameMs);
  for (let step = 0; ; step++) {
    const i = Math.min(first + Math.round(step * stride), last);
    frames.push({ timeMs: i * frameMs, descriptor: await read(i) });
    onProgress({ phase: "coarse", percent: Math.round((70 * (i - first)) / (last - first)), count: 0 });
    if (i === last) break;
  }
  if (options.mergeFades && stride >= 3) {
    const probes = findShotFadeProbes(frames);
    const extra = [];
    for (const i of probes) {
      const a = frames[i]!;
      const b = frames[i + 1]!;
      const mid = Math.round((a.timeMs + b.timeMs) / (2 * frameMs));
      const descriptor = await read(mid);
      // 闪帧及硬切的中点一般与某个端点相同，不应改变原来的候选区间。
      if (
        Math.min(Math.abs(descriptor.luma - a.descriptor.luma), Math.abs(descriptor.luma - b.descriptor.luma)) > 0.005
      ) {
        extra.push({ timeMs: mid * frameMs, descriptor });
      }
    }
    if (extra.length) {
      frames.push(...extra);
      frames.sort((a, b) => a.timeMs - b.timeMs);
    }
  }
  // 按最高灵敏度建候选集。复核期间降低阈值、缩短最小间隔均不必再解码。
  const metrics = buildShotFrameMetrics(frames);
  const candidates = detectShotCutsFromMetrics(metrics, {
    sensitivity: 100,
    minShotMs: 0,
    mergeFades: options.mergeFades,
    coarse: true
  });
  const results: ShotPreview[] = [];
  let cursor = 1;
  for (const [index, candidate] of candidates.entries()) {
    onProgress({ phase: "refine", percent: 70 + Math.round((30 * index) / candidates.length), count: results.length });
    while (frames[cursor]!.timeMs < candidate.timeMs) cursor++;
    const lower = frames[cursor - 1]!;
    const upper = frames[cursor]!;
    const lowerIndex = Math.round(lower.timeMs / frameMs);
    let lo = lowerIndex;
    let hi = Math.round(upper.timeMs / frameMs);
    if (candidate.fade) {
      hi = Math.round(frames[cursor + 1]!.timeMs / frameMs);
      const sign = candidate.fade === "black" ? 1 : -1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (sign * (await read(mid)).luma <= sign * (await read(mid + 1)).luma) hi = mid;
        else lo = mid + 1;
      }
    } else {
      while (hi - lo > 1) {
        const mid = Math.ceil((lo + hi) / 2);
        const sample = await read(mid);
        if (computeShotFrameDistance(sample, lower.descriptor) < computeShotFrameDistance(sample, upper.descriptor))
          lo = mid;
        else hi = mid;
      }
    }
    const timeMs = roundTimelineMs(hi * frameMs);
    if (timeMs < startMs || timeMs >= endMs || hi === 0) continue;
    const before = await read(hi - 1);
    const after = await read(hi);
    if (!candidate.fade) {
      // 工作区边缘仍可借用相邻视频帧核验，但绝不写入范围外的切点。
      const post = Math.min(hi + 2, Math.ceil(source.durationMs / frameMs) - 1);
      if (post > hi && isShotFlash(before, after, await read(post))) continue;
      // 若下界本身就是闪帧，二分会找到退出沿。仅当退出沿距下界不超过两帧时需要回看。
      if (hi - lowerIndex <= 2 && hi >= 2 && isShotFlash(after, before, await read(Math.max(0, hi - 3)))) continue;
    }
    const score = candidate.fade ? candidate.score : Math.min(candidate.score, computeShotFrameDistance(before, after));
    if (score < 0.08) continue;
    results.push({
      ...candidate,
      score,
      timeMs: roundTimelineMs(timeMs - offsetMs),
      beforeMs: roundTimelineMs((hi - 1) * frameMs - offsetMs),
      before: await source.thumbnail((hi - 1) * frameMs),
      after: await source.thumbnail(hi * frameMs)
    });
  }
  signal.throwIfAborted();
  onProgress({ phase: "refine", percent: 100, count: results.length });
  return results;
}

function waitForVideo(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal, start: () => void) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener(event, ready);
      video.removeEventListener("error", fail);
      signal.removeEventListener("abort", fail);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(signal.reason ?? video.error ?? new Error("Video decode timeout"));
    };
    const timeout = window.setTimeout(fail, 15000);
    video.addEventListener(event, ready);
    video.addEventListener("error", fail);
    signal.addEventListener("abort", fail);
    try {
      start();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

// 某些解码器发出 seeked 时仍在展示前一次 seek 的画面。后台窗口可能暂停 rAF。
function waitForPresentation(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    const frame = requestAnimationFrame(finish);
    const timeout = window.setTimeout(finish, 80);
    signal.addEventListener("abort", finish);
  });
}

/** 借用参考视频的本地 URL，所有权和撤销仍由 usePreviewReference 管理。 */
export async function detectVideoShots(url: string, options: ScanOptions): Promise<ShotPreview[]> {
  if (!url.startsWith("blob:")) throw new Error("Local reference required");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 54;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const { signal } = options;
  try {
    if (!ctx) throw new Error("Canvas unavailable");
    await waitForVideo(video, "loadeddata", signal, () => {
      video.src = url;
    });
    // MediaRecorder 产生的 WebM 可能没有时长头，先让解码器定位到文件尾。
    if (video.duration === Infinity) {
      await waitForVideo(video, "seeked", signal, () => {
        video.currentTime = Number.MAX_SAFE_INTEGER;
      });
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("Missing video duration");
    let lastTimestamp: number | undefined;
    const draw = async (timeMs: number, width: number, height: number) => {
      signal.throwIfAborted();
      // 容忍封装时间戳向上取整到整毫秒。
      const seconds = Math.min(video.duration, (timeMs + 0.5) / 1000);
      const seeking = video.currentTime !== seconds;
      if (seeking) {
        await waitForVideo(video, "seeked", signal, () => {
          video.currentTime = seconds;
        });
      }
      signal.throwIfAborted();
      if (typeof VideoFrame === "undefined") {
        await waitForPresentation(signal);
        ctx.drawImage(video, 0, 0, width, height);
        return;
      }
      let frame = new VideoFrame(video);
      // 帧率不同或可变帧率时，同一帧也可能覆盖两个采样时刻，只等一次。
      if (seeking && frame.timestamp === lastTimestamp) {
        frame.close();
        await waitForPresentation(signal);
        frame = new VideoFrame(video);
      }
      try {
        lastTimestamp = frame.timestamp;
        ctx.drawImage(frame, 0, 0, width, height);
      } finally {
        frame.close();
      }
    };
    return await scanShotFrames(
      {
        durationMs: video.duration * 1000,
        async describe(timeMs) {
          await draw(timeMs, 32, 18);
          return extractShotFrameDescriptor(ctx.getImageData(0, 0, 32, 18).data, 32, 18);
        },
        async thumbnail(timeMs) {
          await draw(timeMs, 96, 54);
          return canvas.toDataURL("image/jpeg", 0.7);
        }
      },
      options
    );
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    canvas.width = canvas.height = 0;
  }
}
