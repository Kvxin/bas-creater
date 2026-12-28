import { invoke } from "@tauri-apps/api/core";
import type { BasProjectData } from "@/types/storage";
import { AppError, toAppError } from "@/core/errors";
import { projectFileName } from "./desktopProjectFile";
import { createBrowserProject, ensureDirectoryPermission } from "./browserProjectFile";
import { serializeProjectData } from "@/core/projectSchema";
import {
  readBrowserWorkspaceAudio,
  writeBrowserWorkspaceAudio,
  deleteBrowserWorkspaceAudio,
  type BrowserWorkspaceLocation
} from "./browserWorkspaceDb";

export type ProjectAssetTarget = string | FileSystemDirectoryHandle | BrowserWorkspaceLocation;

export type BundleTarget = {
  directory: string | FileSystemDirectoryHandle;
  assetDirectory: string | FileSystemDirectoryHandle;
  fileName: string;
};

export async function createBundleTarget(directory: string | FileSystemDirectoryHandle, name: string, projectId: string): Promise<BundleTarget> {
  const fileName = projectFileName(name);
  if (!/^[A-Za-z0-9_-]+$/.test(projectId)) {
    throw new AppError("INVALID_PROJECT_ID", { details: { projectId } });
  }
  if (typeof directory === "string") {
    const path = `${directory.replace(/[\\/]$/, "")}/${fileName}`;
    try {
      await invoke("reserve_project_support", { directory: path });
    } catch (error) {
      throw toAppError(error, { path, fileName });
    }
    return { directory, assetDirectory: path, fileName };
  }
  if (!(await ensureDirectoryPermission(directory, true))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", { details: { directoryName: directory.name } });
  }
  try { await directory.getFileHandle(fileName); throw new AppError("PROJECT_ALREADY_EXISTS", { details: { directoryName: directory.name, fileName } }); }
  catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
  const supportName = `.${fileName}.danmakucut`;
  try { await directory.getDirectoryHandle(supportName); throw new AppError("PROJECT_ALREADY_EXISTS", { details: { directoryName: directory.name, fileName } }); }
  catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
  return { directory, assetDirectory: await directory.getDirectoryHandle(supportName, { create: true }), fileName };
}

export async function commitBundleTarget(target: BundleTarget, project: BasProjectData): Promise<void> {
  if (typeof target.directory === "string") {
    try {
      await invoke("create_disk_project", { directory: target.assetDirectory, contents: JSON.stringify(serializeProjectData(project), null, 2) });
    } catch (error) {
      throw toAppError(error, { path: String(target.assetDirectory), fileName: target.fileName });
    }
  } else {
    await createBrowserProject(target.directory, target.fileName, project);
  }
}

function validate(name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(name) || name.includes("..")) {
    throw new AppError("INVALID_ASSET_NAME", { details: { assetName: name } });
  }
}
async function webAudioDirectory(directory: FileSystemDirectoryHandle, create: boolean): Promise<FileSystemDirectoryHandle> {
  return (await directory.getDirectoryHandle("assets", { create })).getDirectoryHandle("audio", { create });
}
export async function writeProjectAudio(directory: ProjectAssetTarget, name: string, file: File): Promise<void> {
  validate(name);
  if (typeof directory === "object" && directory.kind === "browser-workspace") {
    await writeBrowserWorkspaceAudio(directory.projectId, name, file);
    return;
  }
  if (typeof directory === "string") {
    try {
      await invoke("write_project_audio", { directory, name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
    } catch (error) {
      throw toAppError(error, { path: directory, assetName: file.name || name });
    }
  } else {
    const audio = await webAudioDirectory(directory, true);
    // Assets use fresh UUID-based names. Never overwrite a pre-existing file.
    try { await audio.getFileHandle(name); throw new AppError("ASSET_ALREADY_EXISTS", { details: { assetName: name } }); }
    catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
    const handle = await audio.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    try { await writer.write(file); await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
  }
}
export async function readProjectAudio(directory: ProjectAssetTarget, name: string, type?: string): Promise<File> {
  validate(name);
  if (typeof directory === "object" && directory.kind === "browser-workspace") {
    return readBrowserWorkspaceAudio(directory.projectId, name, type);
  }
  if (typeof directory === "string") {
    try {
      const bytes = await invoke<number[]>("read_project_audio", { directory, name });
      return new File([new Uint8Array(bytes)], name, { type });
    } catch (error) {
      throw toAppError(error, { path: directory, assetName: name });
    }
  }
  const file = await (await (await webAudioDirectory(directory, false)).getFileHandle(name)).getFile();
  return type && !file.type ? new File([file], name, { type, lastModified: file.lastModified }) : file;
}

export async function deleteProjectAudio(directory: ProjectAssetTarget, name: string): Promise<void> {
  validate(name);
  if (typeof directory === "object" && directory.kind === "browser-workspace") {
    await deleteBrowserWorkspaceAudio(directory.projectId, name);
  }
}
