import fs from "node:fs";
import path from "node:path";
import {
  APP_IDENTIFIER,
  cleanupTempDir,
  createSeededDiskProject,
  createTestWavBuffer,
  type SeededProjectOptions
} from "../../shared/fixtures";

export interface DesktopE2EState {
  tempRoot: string;
  projectId: string;
  projectName: string;
  projectFilePath: string;
  recentProjectsPath: string;
  recentProjectsBackupPath: string | null;
  hadOriginalRecentProjects: boolean;
  isolatedEnv: Record<string, string>;
}

/**
 * 计算不同平台上 Tauri `app_config_dir()` 对应的 `recent-projects.json` 路径及隔离环境变量。
 * - Linux：通过 XDG_CONFIG_HOME / XDG_DATA_HOME / XDG_CACHE_HOME 彻底隔离，不触碰宿主用户目录；
 * - Windows：Win32 SHGetKnownFolderPath 读注册表而非环境变量，因此通过 WEBVIEW2_USER_DATA_FOLDER
 *   隔离 WebView2 存储，并在写入测试用 recent-projects.json 前完整备份原文件，测试结束原样恢复。
 */
export function resolveDesktopIsolation(
  tempRoot: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { recentProjectsPath: string; isolatedEnv: Record<string, string> } {
  if (platform === "linux") {
    const xdgConfig = path.join(tempRoot, "xdg-config");
    const xdgData = path.join(tempRoot, "xdg-data");
    const xdgCache = path.join(tempRoot, "xdg-cache");
    return {
      recentProjectsPath: path.join(xdgConfig, APP_IDENTIFIER, "recent-projects.json"),
      isolatedEnv: {
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
        XDG_CACHE_HOME: xdgCache,
        WEBKIT_DISABLE_DMABUF_RENDERER: "1"
      }
    };
  }

  if (platform === "win32") {
    const appData = env.APPDATA;
    if (!appData) {
      throw new Error("APPDATA environment variable is missing on Windows");
    }
    const webview2Dir = path.join(tempRoot, "webview2-user-data");
    return {
      recentProjectsPath: path.join(appData, APP_IDENTIFIER, "recent-projects.json"),
      isolatedEnv: {
        WEBVIEW2_USER_DATA_FOLDER: webview2Dir
      }
    };
  }

  throw new Error(`Unsupported Tauri E2E platform: ${platform}`);
}

/**
 * 零侵入准备桌面端 E2E 测试环境：在临时目录预置合法 `.basproj` 并写入 `recent-projects.json`。
 */
export function prepareDesktopE2EEnv(options: SeededProjectOptions = {}): DesktopE2EState {
  const seeded = createSeededDiskProject(options);
  const sourcePath = path.join(seeded.rootDir, "tones.wav");
  const wav = createTestWavBuffer(2, 44100);
  fs.writeFileSync(sourcePath, wav);
  seeded.project.assets.push({
    id: "audio196", type: "audio-file", binId: null, location: { kind: "external", path: sourcePath },
    audio: { id: "audio196", name: "tones.wav", duration: 2000, size: wav.length, type: "audio/wav", sourcePath }
  });
  seeded.project.tracks.push({
    id: "track196", name: "Audio", type: "audio", visible: true, locked: false,
    clips: [{ id: "clip196", kind: "resource", trackId: "track196", resourceId: "audio196", startTime: 0, duration: 2000 }]
  });
  fs.writeFileSync(seeded.projectFilePath, JSON.stringify(seeded.project));
  const { recentProjectsPath, isolatedEnv } = resolveDesktopIsolation(seeded.rootDir);

  fs.mkdirSync(path.dirname(recentProjectsPath), { recursive: true });

  const hadOriginalRecentProjects = fs.existsSync(recentProjectsPath);
  let recentProjectsBackupPath: string | null = null;
  if (hadOriginalRecentProjects) {
    recentProjectsBackupPath = path.join(seeded.rootDir, "recent-projects.backup.json");
    fs.copyFileSync(recentProjectsPath, recentProjectsBackupPath);
  }

  const recentEntries = [
    {
      id: seeded.project.id,
      name: seeded.project.name,
      createdAt: seeded.project.createdAt,
      updatedAt: seeded.project.updatedAt,
      directory: seeded.projectFilePath
    }
  ];
  fs.writeFileSync(recentProjectsPath, `${JSON.stringify(recentEntries, null, 2)}\n`, "utf8");

  return {
    tempRoot: seeded.rootDir,
    projectId: seeded.project.id,
    projectName: seeded.project.name,
    projectFilePath: seeded.projectFilePath,
    recentProjectsPath,
    recentProjectsBackupPath,
    hadOriginalRecentProjects,
    isolatedEnv
  };
}

/** 恢复宿主原 `recent-projects.json`（若存在备份）并清理临时目录。 */
export function cleanupDesktopE2EEnv(state: DesktopE2EState | null): void {
  if (!state) return;
  try {
    if (state.hadOriginalRecentProjects && state.recentProjectsBackupPath && fs.existsSync(state.recentProjectsBackupPath)) {
      fs.mkdirSync(path.dirname(state.recentProjectsPath), { recursive: true });
      fs.copyFileSync(state.recentProjectsBackupPath, state.recentProjectsPath);
    } else if (!state.hadOriginalRecentProjects && fs.existsSync(state.recentProjectsPath)) {
      fs.rmSync(state.recentProjectsPath, { force: true });
    }
  } finally {
    cleanupTempDir(state.tempRoot);
  }
}
