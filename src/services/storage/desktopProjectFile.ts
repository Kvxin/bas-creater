import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { BasProjectData } from "@/types/storage";
import { AppError, toAppError } from "@/core/errors";
import { normalizeProjectData, serializeProjectData } from "@/core/projectSchema";
export type DesktopProjectSession = { directory: string; contents: string; project: BasProjectData };

/** Must be called directly from the user's click. */
export async function pickDesktopDirectory(): Promise<string | null> {
  return await open({ directory: true, multiple: false });
}

export async function pickDesktopProjectFile(): Promise<string | null> {
  return await open({ multiple: false, filters: [{ name: "BAS Project", extensions: ["basproj"] }] });
}

export function projectFileName(name: string): string {
  const base = name.trim().replace(/\.basproj$/i, "");
  if (!base || base === "." || base === ".." || /[\\/:*?"<>|\0]/.test(base) || /[. ]$/.test(base)) {
    throw new AppError("INVALID_PROJECT_FILE_NAME", { details: { fileName: name } });
  }
  return `${base}.basproj`;
}

export async function createDesktopProject(directory: string, project: BasProjectData): Promise<DesktopProjectSession> {
  const contents = JSON.stringify(serializeProjectData(project), null, 2);
  const fileName = projectFileName(project.name);
  const path = `${directory.replace(/[\\/]$/, "")}/${fileName}`;
  try {
    await invoke("reserve_project_support", { directory: path });
    await invoke("create_disk_project", { directory: path, contents });
  } catch (error) {
    throw toAppError(error, { path, fileName });
  }
  return { directory: path, contents, project };
}
export async function openDesktopProject(directory: string, expectedId?: string): Promise<DesktopProjectSession> {
  const path = /\.basproj$/i.test(directory) ? directory : `${directory.replace(/[\\/]$/, "")}/project.basproj`;
  let contents: string;
  try {
    contents = await invoke<string>("read_disk_project", { directory: path });
  } catch (error) {
    const appError = toAppError(error, { path, ...(expectedId ? { expectedId } : {}) });
    console.error("[DesktopProject] Failed to read disk project via Tauri", {
      inputDirectory: directory,
      resolvedPath: path,
      expectedId: expectedId ?? null,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const appError = new AppError("PROJECT_JSON_PARSE_FAILED", {
      message: reason,
      details: { path, reason },
      cause: error
    });
    console.error("[DesktopProject] Failed to parse project JSON", {
      path,
      charLength: contents.length,
      preview: contents.slice(0, 200),
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  let project: BasProjectData;
  try {
    project = normalizeProjectData(parsed);
  } catch (error) {
    const appError = toAppError(error, { path });
    const rawMeta =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? {
            id: (parsed as Record<string, unknown>).id,
            name: (parsed as Record<string, unknown>).name,
            version: (parsed as Record<string, unknown>).version
          }
        : { rawType: typeof parsed };
    console.error("[DesktopProject] Project schema validation or migration failed", {
      path,
      ...rawMeta,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  if (expectedId && project.id !== expectedId) {
    const appError = new AppError("PROJECT_ID_MISMATCH", {
      details: { path, expectedId, actualId: project.id }
    });
    console.error("[DesktopProject] Project ID mismatch", {
      path,
      expectedId,
      actualId: project.id,
      projectName: project.name,
      structured: appError.toJSON()
    });
    throw appError;
  }
  return { directory: path, contents, project };
}
export async function saveDesktopProject(session: DesktopProjectSession, project: BasProjectData): Promise<DesktopProjectSession> {
  if (project.id !== session.project.id) {
    throw new AppError("PROJECT_ID_MISMATCH", {
      details: { path: session.directory, expectedId: session.project.id, actualId: project.id }
    });
  }
  const contents = JSON.stringify(serializeProjectData(project), null, 2);
  try {
    await invoke("save_disk_project", { directory: session.directory, expected: session.contents, contents, forceBackup: false });
  } catch (error) {
    throw toAppError(error, { path: session.directory, projectId: project.id });
  }
  return { ...session, contents, project };
}

/** Returns a file backed by an explicitly selected path; the original is never modified. */
export async function pickDesktopAudio(): Promise<{ file: File; path: string } | null> {
  const path = await open({ multiple: false, filters: [{ name: "Audio", extensions: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"] }] });
  return path ? { file: await readDesktopAudio(path), path } : null;
}
export async function readDesktopAudio(path: string, mimeType = "audio/*"): Promise<File> {
  const name = path.split(/[\\/]/).pop() || "audio";
  try {
    const bytes = await invoke<number[]>("read_audio_reference", { path });
    return new File([new Uint8Array(bytes)], name, { type: mimeType });
  } catch (error) {
    throw toAppError(error, { path, assetName: name });
  }
}

export async function deleteDesktopProjectFile(directory: string, projectId: string): Promise<void> {
  try {
    await invoke("delete_disk_project_file", { directory, projectId });
  } catch (error) {
    throw toAppError(error, { path: directory, projectId });
  }
}

