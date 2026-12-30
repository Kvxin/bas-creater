import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { resolveE2EPacing } from "./e2e/shared/pacing";

const port = Number(process.env.E2E_WEB_PORT || 5173);
const baseURL = `http://127.0.0.1:${port}/bas-creater/`;
const pacing = resolveE2EPacing();

// 无头 Linux 容器/沙盒下若 $HOME/.config 不可写，Chromium crashpad 会因缺少可写目录退出；
// 仅给浏览器进程指定临时 XDG 目录，不影响宿主或 pnpm 缓存。
const linuxBrowserEnv =
  process.platform === "linux"
    ? {
        ...process.env,
        XDG_CONFIG_HOME: path.join(os.tmpdir(), "danmakucut-pw-xdg-config"),
        XDG_CACHE_HOME: path.join(os.tmpdir(), "danmakucut-pw-xdg-cache")
      }
    : undefined;

export default defineConfig({
  testDir: "./e2e/web",
  outputDir: "test-results/web",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // CI 按文件并行，为录像上传留出时间；同一文件内仍按声明顺序运行。
  workers: process.env.CI ? 2 : 1,
  timeout: Math.max(60_000, 60_000 + pacing.stepDelayMs * 20),
  expect: {
    timeout: 15_000
  },
  reporter: [
    ["list"],
    ["json", { outputFile: "test-results/web/results.json" }],
    ["html", { outputFolder: "playwright-report/web", open: "never" }]
  ],
  use: {
    baseURL,
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
    // 全程录像（WebM），在 Windows 本地与无 GUI Linux 下均原生开箱即用
    video: {
      mode: "on",
      size: { width: 1440, height: 900 }
    },
    screenshot: "only-on-failure",
    trace: "retain-on-failure"
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        launchOptions: {
          ...(pacing.webSlowMoMs > 0 ? { slowMo: pacing.webSlowMoMs } : {}),
          ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
            ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
            : {}),
          ...(linuxBrowserEnv ? { env: linuxBrowserEnv } : {})
        }
      }
    }
  ],
  webServer: {
    command: `node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  }
});
