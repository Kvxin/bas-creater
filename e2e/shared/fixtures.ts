import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../../src/core/projectSchema";
import type { BasProjectData } from "../../src/types/storage";

export const APP_IDENTIFIER = "com.kvxin.bascreater";

export function createTestWavBuffer(durationSec = 1, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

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
export function buildSeededProjectData(options: SeededProjectOptions = {}): ReturnType<typeof serializeProjectData> {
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
  project: ReturnType<typeof buildSeededProjectData>;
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
