import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildSeededProjectData,
  cleanupTempDir,
  createSeededDiskProject,
  readDiskProjectSnapshot
} from "../e2e/shared/fixtures";
import {
  DEFAULT_END_HOLD_MS,
  DEFAULT_STEP_DELAY_MS,
  DEFAULT_WEB_SLOW_MO_MS,
  resolveE2EPacing
} from "../e2e/shared/pacing";
import { buildFfmpegRecordArgs, startScreenRecording } from "../e2e/shared/recorder";
import { buildTauriRunnerCommand, resolveTauriBinaryPath } from "../e2e/shared/tauriRunner";
import { resolveDesktopIsolation } from "../e2e/tauri/helpers/desktopEnv";
import { PROJECT_VERSION } from "../src/core/projectSchema";

test("seeded disk project conforms to PROJECT_VERSION and round-trips cleanly", () => {
  const seeded = createSeededDiskProject({
    id: "e2e_unit_proj",
    name: "Unit Seeded",
    danmuContent: "测试弹幕"
  });
  try {
    assert.ok(fs.existsSync(seeded.projectFilePath));
    const snapshot = readDiskProjectSnapshot(seeded.projectFilePath);
    assert.equal(snapshot.version, PROJECT_VERSION);
    assert.equal(snapshot.id, "e2e_unit_proj");
    assert.equal(snapshot.name, "Unit Seeded");
    assert.equal(snapshot.assets.length, 1);
    assert.equal(snapshot.tracks.length, 1);

    const direct = buildSeededProjectData();
    assert.equal(direct.version, PROJECT_VERSION);
  } finally {
    cleanupTempDir(seeded.rootDir);
  }
});

test("buildFfmpegRecordArgs emits valid cross-platform x11grab (Linux) and gdigrab (Windows) args", () => {
  const linuxArgs = buildFfmpegRecordArgs({
    outputPath: "/tmp/out.mp4",
    platform: "linux",
    fps: 15,
    display: ":99",
    videoSize: "1440x900"
  });
  assert.ok(linuxArgs.includes("x11grab"));
  assert.ok(linuxArgs.includes(":99"));
  assert.ok(linuxArgs.includes("1440x900"));
  assert.ok(linuxArgs.includes("+faststart"));
  assert.equal(linuxArgs.at(-1), "/tmp/out.mp4");

  const winArgs = buildFfmpegRecordArgs({
    outputPath: "C:\\temp\\out.mp4",
    platform: "win32",
    fps: 15
  });
  assert.ok(winArgs.includes("gdigrab"));
  assert.ok(winArgs.includes("desktop"));
  assert.ok(winArgs.includes("+faststart"));
  assert.equal(winArgs.at(-1), "C:\\temp\\out.mp4");

  assert.throws(
    () => buildFfmpegRecordArgs({ outputPath: "/tmp/out.mp4", platform: "darwin" }),
    /Unsupported screen recording platform/
  );
});

test("startScreenRecording respects required flag when unavailable", async () => {
  const handle = startScreenRecording({
    outputPath: path.join(os.tmpdir(), "nonexistent.mp4"),
    platform: "darwin",
    required: false
  });
  assert.equal(handle.active, false);
  assert.equal(await handle.stop(), null);

  assert.throws(
    () =>
      startScreenRecording({
        outputPath: path.join(os.tmpdir(), "nonexistent.mp4"),
        platform: "linux",
        display: "",
        ffmpegPath: "definitely-not-a-real-ffmpeg-binary",
        required: true
      }),
    /Screen recording required/
  );
});

test("buildTauriRunnerCommand wraps headless Linux with xvfb-run and runs Windows directly", () => {
  const headlessLinux = buildTauriRunnerCommand({
    wdioBin: "/repo/node_modules/.bin/wdio",
    configPath: "/repo/e2e/tauri/wdio.conf.ts",
    extraArgs: ["--spec", "editor.spec.ts"],
    platform: "linux",
    env: {}
  });
  assert.equal(headlessLinux.usesXvfb, true);
  assert.equal(headlessLinux.command, "xvfb-run");
  assert.ok(headlessLinux.args.includes("/repo/node_modules/.bin/wdio"));
  assert.ok(headlessLinux.args.includes("--spec"));

  const guiLinux = buildTauriRunnerCommand({
    wdioBin: "/repo/node_modules/.bin/wdio",
    configPath: "/repo/e2e/tauri/wdio.conf.ts",
    platform: "linux",
    env: { DISPLAY: ":0" }
  });
  assert.equal(guiLinux.usesXvfb, false);
  assert.equal(guiLinux.command, "/repo/node_modules/.bin/wdio");

  const windows = buildTauriRunnerCommand({
    wdioBin: "C:\\repo\\node_modules\\.bin\\wdio.cmd",
    configPath: "C:\\repo\\e2e\\tauri\\wdio.conf.ts",
    platform: "win32",
    env: {}
  });
  assert.equal(windows.usesXvfb, false);
  assert.equal(windows.command, "C:\\repo\\node_modules\\.bin\\wdio.cmd");
});

test("resolveTauriBinaryPath honors TAURI_E2E_APP, then debug, then release", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "danmakucut-bin-test-"));
  try {
    const debugDir = path.join(temp, "src-tauri", "target", "debug");
    const releaseDir = path.join(temp, "src-tauri", "target", "release");
    fs.mkdirSync(debugDir, { recursive: true });
    fs.mkdirSync(releaseDir, { recursive: true });

    const releaseBin = path.join(releaseDir, "bas-creater.exe");
    fs.writeFileSync(releaseBin, "");
    assert.equal(resolveTauriBinaryPath(temp, "win32", {}), releaseBin);

    const debugBin = path.join(debugDir, "bas-creater.exe");
    fs.writeFileSync(debugBin, "");
    assert.equal(resolveTauriBinaryPath(temp, "win32", {}), debugBin);

    const explicitBin = path.join(temp, "custom.exe");
    fs.writeFileSync(explicitBin, "");
    assert.equal(resolveTauriBinaryPath(temp, "win32", { TAURI_E2E_APP: explicitBin }), explicitBin);

    assert.throws(() => resolveTauriBinaryPath(temp, "linux", {}), /Tauri binary not found/);
  } finally {
    cleanupTempDir(temp);
  }
});

test("resolveDesktopIsolation isolates XDG on Linux and WebView2 on Windows", () => {
  const linux = resolveDesktopIsolation("/tmp/e2e-root", "linux", {});
  assert.equal(linux.recentProjectsPath, path.join("/tmp/e2e-root", "xdg-config", "com.kvxin.bascreater", "recent-projects.json"));
  assert.equal(linux.isolatedEnv.XDG_CONFIG_HOME, path.join("/tmp/e2e-root", "xdg-config"));
  assert.equal(linux.isolatedEnv.WEBKIT_DISABLE_DMABUF_RENDERER, "1");

  const win = resolveDesktopIsolation("C:\\temp\\e2e-root", "win32", { APPDATA: "C:\\Users\\dev\\AppData\\Roaming" });
  assert.equal(
    win.recentProjectsPath,
    path.join("C:\\Users\\dev\\AppData\\Roaming", "com.kvxin.bascreater", "recent-projects.json")
  );
  assert.equal(win.isolatedEnv.WEBVIEW2_USER_DATA_FOLDER, path.join("C:\\temp\\e2e-root", "webview2-user-data"));
});

test("resolveE2EPacing defaults to readable pacing and honors master-off / overrides", () => {
  assert.deepEqual(resolveE2EPacing({}), {
    stepDelayMs: DEFAULT_STEP_DELAY_MS,
    endHoldMs: DEFAULT_END_HOLD_MS,
    webSlowMoMs: DEFAULT_WEB_SLOW_MO_MS
  });

  // E2E_STEP_DELAY_MS=0 作为总开关一键切回全速模式
  assert.deepEqual(resolveE2EPacing({ E2E_STEP_DELAY_MS: "0" }), {
    stepDelayMs: 0,
    endHoldMs: 0,
    webSlowMoMs: 0
  });

  // 自定义每步停顿与单独覆盖
  assert.deepEqual(resolveE2EPacing({ E2E_STEP_DELAY_MS: "1200", E2E_SLOW_MO: "400" }), {
    stepDelayMs: 1200,
    endHoldMs: 1200,
    webSlowMoMs: 400
  });

  // 非法或负数回退默认值
  assert.deepEqual(resolveE2EPacing({ E2E_STEP_DELAY_MS: "-50", E2E_END_HOLD_MS: "abc" }), {
    stepDelayMs: DEFAULT_STEP_DELAY_MS,
    endHoldMs: DEFAULT_END_HOLD_MS,
    webSlowMoMs: DEFAULT_WEB_SLOW_MO_MS
  });
});
