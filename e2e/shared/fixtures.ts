import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../../src/core/projectSchema";
import type { BasProjectData } from "../../src/types/storage";

export const APP_IDENTIFIER = "com.kvxin.bascreater";

export interface SeededProjectOptions {
  id?: string;
  name?: string;
  trackName?: string;
  danmuContent?: string;
}

/**
 * 构造一份通过现行 Schema（PROJECT_VERSION）校验的测试工程对象。
 * 统一复用 src/core/projectSchema.ts，保证测试夹具始终与最新工程格式一致。
 */
export function buildSeededProjectData(options: SeededProjectOptions = {}): BasProjectData {
  const id = options.id ?? "e2e_proj_seeded";
  const name = options.name ?? "E2E Seeded Project";
  const trackName = options.trackName ?? "轨道 1";
  const danmuContent = options.danmuContent ?? "E2E 初始弹幕";
  const now = Date.now();

  const raw: Record<string, unknown> = {
    version: PROJECT_VERSION,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    fps: 30,
    timeDisplayMode: "frames",
    snapEnabled: true,
    assets: [
      {
        id: "e2e_danmu_1",
        type: "text",
        binId: null,
        danmu: {
          id: "e2e_danmu_1",
          type: "text",
          name: "开场字幕",
          content: danmuContent,
          x: "50%",
          y: "40%",
          fontSize: 32,
          durationMs: 4000
        }
      }
    ],
    bins: [],
    tracks: [
      {
        id: "e2e_track_1",
        name: trackName,
        type: "danmu",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "e2e_clip_1",
            resourceId: "e2e_danmu_1",
            name: "开场字幕",
            trackId: "e2e_track_1",
            startTime: 0,
            duration: 4000,
            keyframes: []
          }
        ]
      }
    ],
    markers: []
  };

  return serializeProjectData(normalizeProjectData(raw));
}

export interface SeededDiskProject {
  rootDir: string;
  projectDir: string;
  projectFilePath: string;
  project: BasProjectData;
}

/** 在系统临时目录创建一份合法的磁盘 `.basproj` 工程文件，不触碰宿主用户文件。 */
export function createSeededDiskProject(options: SeededProjectOptions = {}): SeededDiskProject {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "danmakucut-e2e-"));
  const projectDir = path.join(rootDir, "projects");
  fs.mkdirSync(projectDir, { recursive: true });

  const project = buildSeededProjectData(options);
  const fileName = `${project.id}.basproj`;
  const projectFilePath = path.join(projectDir, fileName);
  fs.writeFileSync(projectFilePath, `${JSON.stringify(project, null, 2)}\n`, "utf8");

  return { rootDir, projectDir, projectFilePath, project };
}

/** 读取并按 Schema 校验磁盘上的 `.basproj` 文件，用于验证桌面端保存落盘。 */
export function readDiskProjectSnapshot(projectFilePath: string): BasProjectData {
  const raw = JSON.parse(fs.readFileSync(projectFilePath, "utf8")) as unknown;
  return normalizeProjectData(raw);
}

/** 安全移除临时目录，忽略已被清理的路径。 */
export function cleanupTempDir(dirPath: string | undefined): void {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // 清理阶段不覆盖原始测试失败原因
  }
}
