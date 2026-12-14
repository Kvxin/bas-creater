import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_SCREEN_SIZE = "1440x900";
export const DEFAULT_SCREEN_DEPTH = "24";

/**
 * 按优先级定位已构建的 Tauri 桌面端二进制文件。
 * 优先级：TAURI_E2E_APP 显式指定 -> target/debug -> target/release。
 */
export function resolveTauriBinaryPath(
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  const explicit = env.TAURI_E2E_APP?.trim();
  if (explicit) {
    const resolved = path.resolve(rootDir, explicit);
    if (!fs.existsSync(resolved)) {
      throw new Error(`TAURI_E2E_APP does not exist: ${resolved}`);
    }
    return resolved;
  }

  const exeName = platform === "win32" ? "bas-creater.exe" : "bas-creater";
  const candidates = [
    path.join(rootDir, "src-tauri", "target", "debug", exeName),
    path.join(rootDir, "src-tauri", "target", "release", exeName)
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Tauri binary not found. Build it first with \`pnpm tauri build --debug --no-bundle\` (or set TAURI_E2E_APP). Checked:\n${candidates.join("\n")}`
  );
}

/** 决定 Linux 无 GUI 环境是否自动用 xvfb-run / Xvfb 包装执行，并构造标准启动命令。 */
export function buildTauriRunnerCommand(options: {
  wdioBin: string;
  configPath: string;
  extraArgs?: string[];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  screenSize?: string;
  hasXauth?: boolean;
}): { command: string; args: string[]; usesXvfb: boolean; directXvfb: boolean } {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const screenSize = options.screenSize ?? env.E2E_SCREEN_SIZE ?? DEFAULT_SCREEN_SIZE;
  const wdioArgs = ["run", options.configPath, ...(options.extraArgs ?? [])];

  if (platform === "linux" && !env.DISPLAY) {
    if (options.hasXauth === false) {
      return {
        command: options.wdioBin,
        args: wdioArgs,
        usesXvfb: true,
        directXvfb: true
      };
    }
    return {
      command: "xvfb-run",
      args: ["-a", "-s", `-screen 0 ${screenSize}x${DEFAULT_SCREEN_DEPTH}`, options.wdioBin, ...wdioArgs],
      usesXvfb: true,
      directXvfb: false
    };
  }

  return {
    command: options.wdioBin,
    args: wdioArgs,
    usesXvfb: false,
    directXvfb: false
  };
}

function commandExists(cmd: string): boolean {
  return spawnSync("which", [cmd], { stdio: "ignore" }).status === 0;
}

function findFreeXDisplay(): number {
  for (let d = 99; d < 200; d++) {
    if (!fs.existsSync(`/tmp/.X${d}-lock`) && !fs.existsSync(`/tmp/.X11-unix/X${d}`)) {
      return d;
    }
  }
  return 99;
}

function resolveLocalWdioBin(rootDir: string, platform: NodeJS.Platform = process.platform): string {
  const name = platform === "win32" ? "wdio.cmd" : "wdio";
  return path.join(rootDir, "node_modules", ".bin", name);
}

function runMain(): void {
  const rootDir = path.resolve(import.meta.dirname, "../..");
  if (process.platform === "darwin") {
    console.error("[e2e:tauri] tauri-driver does not support macOS (WKWebView has no WebDriver). Run Web E2E or use Linux/Windows.");
    process.exit(1);
  }

  // 先核对二进制已构建，给出清晰指引
  const binaryPath = resolveTauriBinaryPath(rootDir);
  const wdioBin = resolveLocalWdioBin(rootDir);
  if (!fs.existsSync(wdioBin)) {
    console.error(`[e2e:tauri] WebdriverIO CLI not found at ${wdioBin}. Run \`pnpm install\` first.`);
    process.exit(1);
  }

  const configPath = path.join(rootDir, "e2e", "tauri", "wdio.conf.ts");
  const extraArgs = process.argv.slice(2);
  const screenSize = process.env.E2E_SCREEN_SIZE ?? DEFAULT_SCREEN_SIZE;
  const hasXauth = process.platform === "linux" ? commandExists("xauth") && commandExists("xvfb-run") : true;
  const launch = buildTauriRunnerCommand({ wdioBin, configPath, extraArgs, screenSize, hasXauth });

  let directXvfbProc: ReturnType<typeof spawn> | null = null;
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TAURI_E2E_APP: binaryPath,
    E2E_SCREEN_SIZE: screenSize,
    ...(launch.usesXvfb ? { E2E_HEADLESS_XVFB: "1" } : {})
  };

  if (launch.directXvfb) {
    if (!commandExists("Xvfb")) {
      console.error("[e2e:tauri] No DISPLAY found and neither `xvfb-run`+`xauth` nor `Xvfb` is installed.");
      process.exit(1);
    }
    const displayNum = findFreeXDisplay();
    const display = `:${displayNum}`;
    directXvfbProc = spawn("Xvfb", [display, "-screen", "0", `${screenSize}x${DEFAULT_SCREEN_DEPTH}`, "-nolisten", "tcp"], {
      stdio: "ignore"
    });
    childEnv.DISPLAY = display;
  }

  const child = spawn(launch.command, launch.args, {
    cwd: rootDir,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: childEnv
  });

  const cleanup = () => {
    if (directXvfbProc && directXvfbProc.exitCode === null) {
      directXvfbProc.kill("SIGTERM");
    }
  };
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);

  child.on("exit", (code, signal) => {
    cleanup();
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMain();
}
