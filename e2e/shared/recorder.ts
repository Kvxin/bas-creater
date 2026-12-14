import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type RecorderPlatform = "linux" | "win32" | "darwin";

export interface ScreenRecordOptions {
  /** 输出视频文件路径（推荐 .mp4） */
  outputPath: string;
  /** 目标平台，默认取 process.platform */
  platform?: NodeJS.Platform;
  /** 帧率，默认 15fps（兼顾清晰度、体积与 CI CPU 开销） */
  fps?: number;
  /** Linux X11 DISPLAY（如 ":99"），默认取 process.env.DISPLAY */
  display?: string;
  /** Linux 录屏尺寸，默认 "1440x900" */
  videoSize?: string;
  /** Windows gdigrab 输入源，默认 "desktop"（完整覆盖应用窗口与系统弹窗） */
  windowsInput?: string;
  /** 自定义 ffmpeg 可执行文件路径，默认取 process.env.FFMPEG_PATH || "ffmpeg" */
  ffmpegPath?: string;
  /** 当 ffmpeg 缺失时是否直接抛错（设为 true 或 E2E_REQUIRE_VIDEO=1 时强制要求录像） */
  required?: boolean;
}

export interface ScreenRecorderHandle {
  readonly outputPath: string;
  readonly active: boolean;
  /** 优雅结束录制并等待 MP4 写入完整 moov 元数据，返回视频文件最终路径（未启用时返回 null） */
  stop(): Promise<string | null>;
}

/** 纯函数：按平台生成跨平台 ffmpeg 录屏参数（Linux x11grab / Windows gdigrab）。 */
export function buildFfmpegRecordArgs(options: {
  outputPath: string;
  platform: NodeJS.Platform;
  fps?: number;
  display?: string;
  videoSize?: string;
  windowsInput?: string;
}): string[] {
  const fps = String(options.fps ?? 15);
  const commonOut = [
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    options.outputPath
  ];

  if (options.platform === "linux") {
    const display = options.display || ":99";
    const size = options.videoSize || "1440x900";
    return ["-y", "-loglevel", "error", "-video_size", size, "-framerate", fps, "-f", "x11grab", "-i", display, ...commonOut];
  }

  if (options.platform === "win32") {
    const input = options.windowsInput || "desktop";
    return ["-y", "-loglevel", "error", "-framerate", fps, "-f", "gdigrab", "-i", input, ...commonOut];
  }

  throw new Error(`Unsupported screen recording platform: ${options.platform}`);
}

/** 探测 ffmpeg 可执行文件是否可用。 */
export function isFfmpegAvailable(ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg"): boolean {
  const probe = spawnSync(ffmpegPath, ["-version"], { stdio: "ignore" });
  return probe.status === 0;
}

/**
 * 启动跨平台桌面录像（用于 WebdriverIO + tauri-driver）。
 * - Linux 无 GUI 环境配合 Xvfb DISPLAY 使用 x11grab；
 * - Windows 本地与 CI 使用 gdigrab；
 * - 停止时向 stdin 发送 'q' 让 ffmpeg 正常写完 MP4 尾索引，避免产物损坏无法播放。
 */
export function startScreenRecording(options: ScreenRecordOptions): ScreenRecorderHandle {
  const platform = options.platform ?? process.platform;
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const required = options.required ?? process.env.E2E_REQUIRE_VIDEO === "1";

  const noop = (reason: string): ScreenRecorderHandle => {
    if (required) throw new Error(`Screen recording required but unavailable: ${reason}`);
    console.warn(`[e2e-recorder] Skipping screen recording: ${reason}`);
    return {
      outputPath: options.outputPath,
      active: false,
      stop: async () => null
    };
  };

  if (platform !== "linux" && platform !== "win32") {
    return noop(`unsupported platform ${platform}`);
  }
  if (platform === "linux" && !(options.display ?? process.env.DISPLAY)) {
    return noop("DISPLAY is not set on Linux (run under xvfb-run or set DISPLAY)");
  }
  if (!isFfmpegAvailable(ffmpegPath)) {
    return noop(`ffmpeg binary not found (${ffmpegPath})`);
  }

  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
  const args = buildFfmpegRecordArgs({
    outputPath: options.outputPath,
    platform,
    fps: options.fps,
    display: options.display ?? process.env.DISPLAY,
    videoSize: options.videoSize ?? process.env.E2E_SCREEN_SIZE ?? "1440x900",
    windowsInput: options.windowsInput
  });

  const stderrChunks: string[] = [];
  const child: ChildProcess = spawn(ffmpegPath, args, {
    stdio: ["pipe", "ignore", "pipe"],
    windowsHide: true
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk.toString("utf8"));
  });

  let stopped = false;
  const exitPromise = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
    child.once("error", () => resolve(null));
  });

  return {
    outputPath: options.outputPath,
    active: true,
    async stop(): Promise<string | null> {
      if (stopped) return fs.existsSync(options.outputPath) ? options.outputPath : null;
      stopped = true;

      if (child.exitCode === null && !child.killed) {
        try {
          child.stdin?.write("q\n");
          child.stdin?.end();
        } catch {
          // 忽略已关闭管道
        }

        const exitedCleanly = await Promise.race([
          exitPromise.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000))
        ]);

        if (!exitedCleanly) {
          child.kill("SIGINT");
          const exitedAfterInt = await Promise.race([
            exitPromise.then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
          ]);
          if (!exitedAfterInt) {
            child.kill("SIGKILL");
            await exitPromise;
          }
        }
      } else {
        await exitPromise;
      }

      if (fs.existsSync(options.outputPath) && fs.statSync(options.outputPath).size > 0) {
        return options.outputPath;
      }
      if (stderrChunks.length > 0) {
        console.warn(`[e2e-recorder] ffmpeg stderr:\n${stderrChunks.join("")}`);
      }
      return null;
    }
  };
}
