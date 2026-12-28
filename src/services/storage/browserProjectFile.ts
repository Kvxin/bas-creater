import { backupBrowserProject } from "./browserBackups";
import type { BasProjectData } from "@/types/storage";
import { AppError, toAppError, toStructuredError } from "@/core/errors";
import { normalizeProjectData, serializeProjectData } from "@/core/projectSchema";

type DirectoryPermission = FileSystemDirectoryHandle & {
  queryPermission(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
};

type DirectoryPicker = Window & {
  showDirectoryPicker(options?: { mode?: "read" | "readwrite" }): Promise<FileSystemDirectoryHandle>;
};

export type BrowserProjectFile = {
  directory: FileSystemDirectoryHandle;
  fileName: string;
  assetDirectory: FileSystemDirectoryHandle;
  fingerprint: string;
  project: BasProjectData;
};

export type BrowserProjectLocation = {
  projectId: string;
  directory: FileSystemDirectoryHandle;
  fileName: string;
};

export type BrowserProjectCandidate = {
  fileName: string;
  projectName: string;
  updatedAt: number;
};


/** 文件夹权限可能在页面重启或浏览器重启后失效。申请权限必须由用户操作触发。 */
export async function ensureDirectoryPermission(directory: FileSystemDirectoryHandle, request = false): Promise<boolean> {
  const handle = directory as DirectoryPermission;
  if (typeof handle.queryPermission !== "function") {
    console.error("[BrowserProject] Directory handle does not support queryPermission", {
      directoryName: directory.name
    });
    return false;
  }
  const current = await handle.queryPermission({ mode: "readwrite" });
  if (current === "granted") return true;
  if (!request || typeof handle.requestPermission !== "function") {
    console.warn("[BrowserProject] Directory readwrite permission is not granted", {
      directoryName: directory.name,
      queryPermissionState: current,
      requested: request,
      hasRequestPermission: typeof handle.requestPermission === "function"
    });
    return false;
  }
  const next = await handle.requestPermission({ mode: "readwrite" });
  if (next !== "granted") {
    console.warn("[BrowserProject] User did not grant directory readwrite permission", {
      directoryName: directory.name,
      previousState: current,
      resultState: next
    });
    return false;
  }
  return true;
}

export async function pickProjectDirectory(): Promise<FileSystemDirectoryHandle> {
  if (!("showDirectoryPicker" in window)) {
    console.error("[BrowserProject] window.showDirectoryPicker is unsupported in current environment", {
      isSecureContext: typeof window !== "undefined" ? window.isSecureContext : undefined,
      origin: typeof window !== "undefined" ? window.location?.origin : undefined
    });
    throw new AppError("DIRECTORY_PICKER_UNSUPPORTED");
  }
  return (window as DirectoryPicker).showDirectoryPicker({ mode: "readwrite" });
}

/** 只能访问选定目录中的直接子文件，不能使用路径分隔符或相对路径穿越。 */
function validateFileName(fileName: string): void {
  if (!fileName || fileName === "." || fileName === ".." || /[\\/\0]/.test(fileName) || !fileName.endsWith(".basproj")) {
    console.error("[BrowserProject] Invalid project file name", { fileName });
    throw new AppError("INVALID_PROJECT_FILE_NAME", { details: { fileName } });
  }
}

async function digest(contents: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(contents));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readCurrentProject(opened: BrowserProjectFile): Promise<string> {
  try { return await (await (await opened.directory.getFileHandle(opened.fileName)).getFile()).text(); }
  catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") {
      throw new AppError("PROJECT_MODIFIED_EXTERNALLY", {
        details: { directoryName: opened.directory.name, fileName: opened.fileName },
        cause: error
      });
    }
    throw error;
  }
}

export async function browserProjectHasChanged(opened: BrowserProjectFile): Promise<boolean> {
  if (!(await ensureDirectoryPermission(opened.directory))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { directoryName: opened.directory.name, fileName: opened.fileName }
    });
  }
  try { return await digest(await readCurrentProject(opened)) !== opened.fingerprint; }
  catch (error) {
    if (toStructuredError(error).code === "PROJECT_MODIFIED_EXTERNALLY") return true;
    throw error;
  }
}

/** 迁移旧版浏览器目录时保留原文件，遇到冲突绝不覆盖。 */
async function copyLegacyDirectory(source: FileSystemDirectoryHandle, target: FileSystemDirectoryHandle): Promise<void> {
  for await (const entry of (source as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }).values()) {
    if (entry.kind === "directory") {
      await copyLegacyDirectory(
        await source.getDirectoryHandle(entry.name),
        await target.getDirectoryHandle(entry.name, { create: true })
      );
      continue;
    }
    const file = await (await source.getFileHandle(entry.name)).getFile();
    let existing: File | undefined;
    try { existing = await (await target.getFileHandle(entry.name)).getFile(); }
    catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
    if (existing) {
      if (file.size !== existing.size) {
        throw new AppError("SUPPORT_DIRECTORY_CONFLICT", {
          details: { directoryName: target.name, fileName: entry.name }
        });
      }
      const chunkSize = 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const left = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
        const right = new Uint8Array(await existing.slice(offset, offset + chunkSize).arrayBuffer());
        if (left.some((byte, index) => byte !== right[index])) {
          throw new AppError("SUPPORT_DIRECTORY_CONFLICT", {
            details: { directoryName: target.name, fileName: entry.name }
          });
        }
      }
      continue;
    }
    const writer = await (await target.getFileHandle(entry.name, { create: true })).createWritable();
    try { await writer.write(file); await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
  }
}

export async function browserProjectSupportDirectory(directory: FileSystemDirectoryHandle, fileName: string, id: string): Promise<FileSystemDirectoryHandle> {
  validateFileName(fileName);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new AppError("INVALID_PROJECT_ID", { details: { projectId: id } });
  }
  let legacy: FileSystemDirectoryHandle | undefined;
  try { legacy = await directory.getDirectoryHandle(`.danmakucut-${id}`); }
  catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
  const support = await directory.getDirectoryHandle(`.${fileName}.danmakucut`, { create: true });
  if (legacy) {
    const marker = `.legacy-${id}.migrated`;
    try { await support.getFileHandle(marker); return support; }
    catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
    await copyLegacyDirectory(legacy, support);
    const writer = await (await support.getFileHandle(marker, { create: true })).createWritable();
    try { await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
  }
  return support;
}

export async function openBrowserProject(directory: FileSystemDirectoryHandle, fileName: string): Promise<BrowserProjectFile> {
  validateFileName(fileName);
  if (!(await ensureDirectoryPermission(directory))) {
    const appError = new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { directoryName: directory.name, fileName }
    });
    console.error("[BrowserProject] Cannot open project without readwrite directory permission", {
      directoryName: directory.name,
      fileName,
      structured: appError.toJSON()
    });
    throw appError;
  }
  let contents: string;
  try {
    const file = await (await directory.getFileHandle(fileName)).getFile();
    contents = await file.text();
  } catch (error) {
    const appError = toAppError(error, { directoryName: directory.name, fileName });
    console.error("[BrowserProject] Failed to read project file from directory handle", {
      directoryName: directory.name,
      fileName,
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
      details: { directoryName: directory.name, fileName, reason },
      cause: error
    });
    console.error("[BrowserProject] Failed to parse project JSON", {
      directoryName: directory.name,
      fileName,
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
    const appError = toAppError(error, { directoryName: directory.name, fileName });
    const rawMeta =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? {
            id: (parsed as Record<string, unknown>).id,
            name: (parsed as Record<string, unknown>).name,
            version: (parsed as Record<string, unknown>).version
          }
        : { rawType: typeof parsed };
    console.error("[BrowserProject] Project schema validation or migration failed", {
      directoryName: directory.name,
      fileName,
      ...rawMeta,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  let assetDirectory: FileSystemDirectoryHandle;
  try {
    assetDirectory = await browserProjectSupportDirectory(directory, fileName, project.id);
  } catch (error) {
    const appError = toAppError(error, { directoryName: directory.name, fileName, projectId: project.id });
    console.error("[BrowserProject] Failed to prepare project support directory", {
      directoryName: directory.name,
      fileName,
      projectId: project.id,
      supportDirectoryName: `.${fileName}.danmakucut`,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  try {
    return { directory, fileName, project, assetDirectory, fingerprint: await digest(contents) };
  } catch (error) {
    const appError = toAppError(error, { directoryName: directory.name, fileName });
    console.error("[BrowserProject] Failed to compute project SHA-256 fingerprint", {
      directoryName: directory.name,
      fileName,
      isSecureContext: typeof window !== "undefined" ? window.isSecureContext : undefined,
      hasSubtleCrypto: Boolean(globalThis.crypto?.subtle),
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
}

/** Create a named project without replacing a file in the selected directory. */
export async function createBrowserProject(
  directory: FileSystemDirectoryHandle,
  fileName: string,
  project: BasProjectData
): Promise<BrowserProjectFile> {
  validateFileName(fileName);
  if (!(await ensureDirectoryPermission(directory))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", { details: { directoryName: directory.name, fileName } });
  }
  const create = async (): Promise<BrowserProjectFile> => {
  try { await directory.getFileHandle(fileName); throw new AppError("PROJECT_ALREADY_EXISTS", { details: { directoryName: directory.name, fileName } }); }
  catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
  try { await directory.getDirectoryHandle(fileName); throw new AppError("PROJECT_ALREADY_EXISTS", { details: { directoryName: directory.name, fileName } }); }
  catch (error) { if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error; }
  const normalized = normalizeProjectData(project);
  const contents = JSON.stringify(serializeProjectData(normalized), null, 2);
  const handle = await directory.getFileHandle(fileName, { create: true });
  if ((await (await handle.getFile()).size) !== 0) {
    throw new AppError("PROJECT_ALREADY_EXISTS", { details: { directoryName: directory.name, fileName } });
  }
  const writable = await handle.createWritable();
  try {
    await writable.write(contents);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return { directory, fileName, assetDirectory: await browserProjectSupportDirectory(directory, fileName, normalized.id), project: normalized, fingerprint: await digest(contents) };
  };
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(`danmakucut-create:${fileName}`, { mode: "exclusive" }, create);
  }
  return create();
}

/** 检测外部更改后才写入；浏览器文件系统 API 不提供跨进程原子比较并交换。 */
export async function saveBrowserProject(opened: BrowserProjectFile, project: BasProjectData, forceBackup = false): Promise<BrowserProjectFile> {
  validateFileName(opened.fileName);
  if (!(await ensureDirectoryPermission(opened.directory))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { directoryName: opened.directory.name, fileName: opened.fileName }
    });
  }
  const save = async (): Promise<BrowserProjectFile> => {
    const current = await readCurrentProject(opened);
    if ((await digest(current)) !== opened.fingerprint) {
      throw new AppError("PROJECT_MODIFIED_EXTERNALLY", {
        details: { directoryName: opened.directory.name, fileName: opened.fileName }
      });
    }
    const normalized = normalizeProjectData(project);
    if (normalized.id !== opened.project.id) {
      throw new AppError("PROJECT_ID_MISMATCH", {
        details: {
          directoryName: opened.directory.name,
          fileName: opened.fileName,
          expectedId: opened.project.id,
          actualId: normalized.id
        }
      });
    }
    const contents = JSON.stringify(serializeProjectData(normalized), null, 2);
    await backupBrowserProject(opened.assetDirectory, current, Date.now(), forceBackup);
    if ((await digest(await readCurrentProject(opened))) !== opened.fingerprint) {
      throw new AppError("PROJECT_MODIFIED_EXTERNALLY", {
        details: { directoryName: opened.directory.name, fileName: opened.fileName }
      });
    }
    const handle = await opened.directory.getFileHandle(opened.fileName);
    const writable = await handle.createWritable();
    try {
      await writable.write(contents);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    return { ...opened, project: normalized, fingerprint: await digest(contents) };
  };
  // 跨标签页串行化同一项目；外部程序仍可能在检查和写入之间更改文件。
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(`danmakucut-project:${opened.project.id}`, { mode: "exclusive" }, save);
  }
  return save();
}

/** Removes only the matching project file, never the selected directory or referenced assets. */
export async function deleteBrowserProjectFile(location: BrowserProjectLocation): Promise<void> {
  validateFileName(location.fileName);
  if (!(await ensureDirectoryPermission(location.directory, true))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { directoryName: location.directory.name, fileName: location.fileName }
    });
  }
  const contents = await (await (await location.directory.getFileHandle(location.fileName)).getFile()).text();
  const actualId = normalizeProjectData(JSON.parse(contents)).id;
  if (actualId !== location.projectId) {
    throw new AppError("PROJECT_ID_MISMATCH", {
      details: {
        directoryName: location.directory.name,
        fileName: location.fileName,
        expectedId: location.projectId,
        actualId
      }
    });
  }
  await location.directory.removeEntry(location.fileName);
}

/** Restore a validated backup even when the current project JSON is corrupt. */
export async function restoreBrowserProjectFile(location: BrowserProjectLocation, backup: BasProjectData): Promise<BrowserProjectFile> {
  validateFileName(location.fileName);
  if (!(await ensureDirectoryPermission(location.directory, true))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { directoryName: location.directory.name, fileName: location.fileName }
    });
  }
  if (backup.id !== location.projectId) {
    throw new AppError("PROJECT_ID_MISMATCH", {
      details: {
        directoryName: location.directory.name,
        fileName: location.fileName,
        expectedId: location.projectId,
        actualId: backup.id
      }
    });
  }
  let contents: string;
  try {
    contents = await (await (await location.directory.getFileHandle(location.fileName)).getFile()).text();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    // 使用新文件名避免覆盖并发重建的项目，同时保留原项目的附属数据。
    const recoveredName = `recovered-${crypto.randomUUID()}.basproj`;
    const currentSupport = await browserProjectSupportDirectory(location.directory, location.fileName, backup.id);
    const recoveredSupport = await location.directory.getDirectoryHandle(`.${recoveredName}.danmakucut`, { create: true });
    await copyLegacyDirectory(currentSupport, recoveredSupport);
    return createBrowserProject(location.directory, recoveredName, backup);
  }
  try {
    const raw = JSON.parse(contents) as { id?: unknown; version?: unknown };
    if (raw && typeof raw === "object" && typeof raw.id === "string" && raw.id !== location.projectId) {
      throw new AppError("PROJECT_ID_MISMATCH", {
        details: {
          directoryName: location.directory.name,
          fileName: location.fileName,
          expectedId: location.projectId,
          actualId: raw.id
        }
      });
    }
    if (typeof raw?.version === "number" && raw.version > backup.version) {
      throw new AppError("UNSUPPORTED_PROJECT_VERSION", {
        details: { version: raw.version, maxVersion: backup.version }
      });
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return saveBrowserProject({ directory: location.directory, fileName: location.fileName, assetDirectory: await browserProjectSupportDirectory(location.directory, location.fileName, backup.id), project: backup, fingerprint: await digest(contents) }, backup, true);
}

/** Find a project by identity after the user reselects its directory. */
export async function findBrowserProjectFile(
  directory: FileSystemDirectoryHandle,
  expectedId?: string,
  options?: { selectProjectFile?: (candidates: BrowserProjectCandidate[]) => Promise<string | null> }
): Promise<string> {
  const names: string[] = [];
  const candidates: BrowserProjectCandidate[] = [];
  const allEntries: string[] = [];
  const skippedCandidates: Array<{ fileName: string; reason: string; actualId?: unknown; error?: unknown }> = [];
  const iterable = directory as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
  try {
    for await (const entry of iterable.values()) {
      allEntries.push(`${entry.kind}:${entry.name}`);
      if (entry.kind !== "file" || !entry.name.toLowerCase().endsWith(".basproj")) continue;
      if (expectedId) {
        try {
          const raw = JSON.parse(await (await (await directory.getFileHandle(entry.name)).getFile()).text()) as { id?: unknown; name?: unknown; updatedAt?: unknown };
          if (raw?.id !== expectedId) {
            skippedCandidates.push({ fileName: entry.name, reason: "id_mismatch", actualId: raw?.id });
            continue;
          }
          candidates.push({ fileName: entry.name, projectName: typeof raw.name === "string" ? raw.name : entry.name.replace(/\.basproj$/i, ""), updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0 });
        } catch (error) {
          skippedCandidates.push({ fileName: entry.name, reason: "read_or_parse_failed", error });
          continue;
        }
      }
      names.push(entry.name);
      if (!expectedId) {
        try {
          const raw = JSON.parse(await (await (await directory.getFileHandle(entry.name)).getFile()).text()) as { name?: unknown; updatedAt?: unknown };
          candidates.push({ fileName: entry.name, projectName: typeof raw.name === "string" ? raw.name : entry.name.replace(/\.basproj$/i, ""), updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0 });
        } catch {
          candidates.push({ fileName: entry.name, projectName: entry.name.replace(/\.basproj$/i, ""), updatedAt: 0 });
        }
      }
    }
  } catch (error) {
    const appError = toAppError(error, {
      directoryName: directory.name,
      ...(expectedId ? { expectedId } : {})
    });
    console.error("[BrowserProject] Failed to iterate directory entries while searching for .basproj", {
      directoryName: directory.name,
      expectedId: expectedId ?? null,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  if (!expectedId && names.length > 1) {
    if (!options?.selectProjectFile) {
      throw new AppError("PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS", {
        details: { directoryName: directory.name, matchedCount: names.length }
      });
    }
    const selected = await options.selectProjectFile(candidates);
    if (selected === null) throw new DOMException("Cancelled", "AbortError");
    if (names.includes(selected)) return selected;
    console.error("[BrowserProject] Project file selector did not match any candidate .basproj file", {
      directoryName: directory.name,
      candidates: names,
      userInput: selected
    });
  }
  if (names.length !== 1) {
    const appError = new AppError("PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS", {
      details: {
        directoryName: directory.name,
        ...(expectedId ? { expectedId } : {}),
        matchedCount: names.length
      }
    });
    console.error("[BrowserProject] Could not uniquely resolve .basproj file in directory", {
      directoryName: directory.name,
      expectedId: expectedId ?? null,
      matchedFiles: names,
      skippedCandidates,
      directoryEntries: allEntries,
      structured: appError.toJSON()
    });
    throw appError;
  }
  return names[0]!;
}
