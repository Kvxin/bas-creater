import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Options } from "@wdio/types";
import { resolveE2EPacing } from "../shared/pacing";
import { startScreenRecording, type ScreenRecorderHandle } from "../shared/recorder";
import { resolveTauriBinaryPath } from "../shared/tauriRunner";
import { cleanupDesktopE2EEnv, prepareDesktopE2EEnv, type DesktopE2EState } from "./helpers/desktopEnv";

const rootDir = path.resolve(import.meta.dirname, "../..");
const driverHost = "127.0.0.1";
const driverPort = Number(process.env.TAURI_DRIVER_PORT || 4444);
const resultsDir = path.join(rootDir, "test-results", "tauri");
const stateFilePath = path.join(resultsDir, ".session-state.json");

let tauriDriver: ChildProcess | null = null;
let windowManager: ChildProcess | null = null;
let activeRecorder: ScreenRecorderHandle | null = null;

function waitForPort(host: string, port: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ host, port });
      socket.once("connect", () => {
        socket.end();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for tauri-driver on ${host}:${port}`));
          return;
        }
        setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

function sanitizeFileName(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "test"
  );
}

function readStateFile(): DesktopE2EState | null {
  if (!fs.existsSync(stateFilePath)) return null;
  return JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as DesktopE2EState;
}

const binaryPath = resolveTauriBinaryPath(rootDir);
const pacing = resolveE2EPacing();

export const config: Options.Testrunner = {
  hostname: driverHost,
  port: driverPort,
  specs: ["./editor.spec.ts"],
  maxInstances: 1,
  capabilities: [
    {
      maxInstances: 1,
      // 强制使用 WebDriver Classic，避免 WDIO v10 向 WebKitWebDriver / msedgedriver 探测 BiDi 引发卡死
      "wdio:enforceWebDriverClassic": true,
      "tauri:options": {
        application: binaryPath
      }
    } as Record<string, unknown>
  ],
  logLevel: "warn",
  bail: 0,
  waitforTimeout: 15_000,
  connectionRetryTimeout: 60_000,
  connectionRetryCount: 1,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    timeout: Math.max(90_000, 90_000 + pacing.stepDelayMs * 15)
  },

  onPrepare() {
    fs.mkdirSync(resultsDir, { recursive: true });
    const state = prepareDesktopE2EEnv({
      id: "e2e_tauri_seeded",
      name: "Tauri E2E Project",
      trackName: "轨道 1",
      danmuContent: "Tauri 初始弹幕"
    });
    fs.writeFileSync(stateFilePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  },

  async beforeSession() {
    // 无 GUI Linux Xvfb 下若安装了轻量窗口管理器（openbox），提前拉起以确保 GTK 窗口正确居中且获得焦点
    if (
      process.platform === "linux" &&
      process.env.E2E_HEADLESS_XVFB === "1" &&
      process.env.DISPLAY &&
      spawnSync("which", ["openbox"], { stdio: "ignore" }).status === 0
    ) {
      windowManager = spawn("openbox", [], {
        stdio: "ignore",
        env: process.env
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    const state = readStateFile();
    const driverBin = process.env.TAURI_DRIVER_PATH || "tauri-driver";
    const driverArgs = ["--port", String(driverPort)];
    if (process.env.TAURI_NATIVE_DRIVER_PATH) {
      driverArgs.push("--native-driver", process.env.TAURI_NATIVE_DRIVER_PATH);
    }

    tauriDriver = spawn(driverBin, driverArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(state?.isolatedEnv ?? {})
      }
    });

    tauriDriver.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) console.log(`[tauri-driver] ${text}`);
    });
    tauriDriver.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) console.warn(`[tauri-driver] ${text}`);
    });

    await waitForPort(driverHost, driverPort);
  },

  beforeTest(test) {
    const baseName = sanitizeFileName(`${test.parent}-${test.title}`);
    const videoPath = path.join(resultsDir, "videos", `${baseName}.mp4`);
    activeRecorder = startScreenRecording({
      outputPath: videoPath,
      fps: Number(process.env.E2E_VIDEO_FPS || 15)
    });
  },

  async afterTest(test, _context, { error, passed }) {
    if (!passed && error) {
      console.error("[e2e-tauri] Test failure:", error);
    }
    // Linux WebKitWebDriver 在无头软件渲染下 GET /screenshot 会阻塞超时，且已有全程 MP4 录像，仅在非 Linux 额外截屏
    if (!passed && process.platform !== "linux") {
      const shotDir = path.join(resultsDir, "screenshots");
      fs.mkdirSync(shotDir, { recursive: true });
      const shotPath = path.join(shotDir, `${sanitizeFileName(`${test.parent}-${test.title}`)}.png`);
      try {
        await browser.saveScreenshot(shotPath);
        console.log(`[e2e-tauri] Failure screenshot saved: ${shotPath}`);
      } catch (shotErr) {
        console.warn(`[e2e-tauri] Failed to capture screenshot: ${String(shotErr)}`);
      }
    }
    if (activeRecorder) {
      const recorded = await activeRecorder.stop();
      if (recorded) console.log(`[e2e-tauri] Video saved: ${recorded}`);
      activeRecorder = null;
    }
  },

  afterSession() {
    if (tauriDriver && tauriDriver.exitCode === null) {
      tauriDriver.kill();
    }
    tauriDriver = null;
    if (windowManager && windowManager.exitCode === null) {
      windowManager.kill("SIGTERM");
    }
    windowManager = null;
  },

  onComplete() {
    const state = readStateFile();
    cleanupDesktopE2EEnv(state);
    try {
      fs.rmSync(stateFilePath, { force: true });
    } catch {
      // ignore
    }
  }
};
