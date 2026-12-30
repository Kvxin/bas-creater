import { readProjectAudio, type ProjectAssetTarget } from "./projectAssets";
import { invoke } from "@tauri-apps/api/core";
import { listBrowserBackups, readBrowserBackup } from "./browserBackups";
import type { AudioResource } from "@/types/resource";
import type { BasProjectData, ProjectAsset } from "@/types/storage";
import { AppError, toAppError, toStructuredError } from "@/core/errors";
import { sanitizeCreationPreferences } from "@/core/editorPreferences";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { createDesktopProject, openDesktopProject, saveDesktopProject, readDesktopAudio, deleteDesktopProjectFile, projectFileName, type DesktopProjectSession } from "./desktopProjectFile";
import { normalizeProjectData, serializeProjectData, PROJECT_VERSION } from "@/core/projectSchema";
import { isDesktopApp, saveTextFile } from "@/utils/desktop";
import { browserProjectHasChanged, browserProjectSupportDirectory, createBrowserProject, deleteBrowserProjectFile, findBrowserProjectFile, ensureDirectoryPermission, openBrowserProject, pickProjectDirectory, restoreBrowserProjectFile, saveBrowserProject, type BrowserProjectFile, type BrowserProjectCandidate } from "./browserProjectFile";
import { deleteBrowserProjectHandle, loadBrowserProjectHandles, saveBrowserProjectHandle } from "./browserProjectHandles";
import {
  browserWorkspaceHasChanged,
  createBrowserWorkspaceProject as createWorkspaceProject,
  clearBrowserWorkspaceProject,
  importBrowserWorkspaceProject,
  listBrowserWorkspaceBackups,
  migrateBrowserWorkspaceToFolder,
  openBrowserWorkspaceProject,
  restoreBrowserWorkspaceBackup,
  saveBrowserWorkspaceProject,
  type BrowserWorkspaceSession,
} from "./browserWorkspaceDb";

export type RecentProject = { id: string; name: string; createdAt: number; updatedAt: number; directory?: string; fileName?: string; storage?: "folder" | "browser" };

const RECENT_PROJECTS_KEY = "danmakucut-recent-projects";
const browserSessions = new Map<string, BrowserProjectFile>();
const desktopSessions = new Map<string, DesktopProjectSession>();
const workspaceSessions = new Map<string, BrowserWorkspaceSession>();
const memorySessions = new Map<string, BasProjectData>();
const browserRecoveryDirectories = new Map<string, FileSystemDirectoryHandle>();
const browserDirectories = new Map<string, FileSystemDirectoryHandle>();
const sessionQueues = new Map<string, Promise<void>>();

async function withSessionLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const previous = sessionQueues.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const queued = previous.then(() => current);
  sessionQueues.set(id, queued);
  try {
    await previous;
    return await operation();
  } finally {
    release();
    if (sessionQueues.get(id) === queued) sessionQueues.delete(id);
  }
}

async function rememberBrowserDirectory(id: string, directory: FileSystemDirectoryHandle): Promise<void> {
  browserDirectories.set(id, directory);
  if (typeof indexedDB === "undefined") return;
  try { await saveBrowserProjectHandle(id, directory); }
  catch (error) { console.warn("[ProjectStorage] Failed to remember directory handle:", error); }
}

async function accessBrowserDirectory(id: string): Promise<FileSystemDirectoryHandle> {
  const sessionDirectory = browserSessions.get(id)?.directory;
  const cachedDirectory = browserDirectories.get(id);
  const saved = sessionDirectory ?? cachedDirectory;
  const source = sessionDirectory ? "session" : cachedDirectory ? "indexeddb" : "picker";
  const permission = saved
    ? (saved as FileSystemDirectoryHandle & { requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState> })
      .requestPermission?.({ mode: "readwrite" })
    : undefined;
  const directory = saved ?? await pickProjectDirectory();
  const permissionState = permission ? await permission : undefined;
  const granted = permission ? permissionState === "granted" : await ensureDirectoryPermission(directory, true);
  if (!granted) {
    const appError = new AppError("DIRECTORY_PERMISSION_REQUIRED", {
      details: { projectId: id, directoryName: directory.name }
    });
    console.error("[ProjectStorage] Browser directory permission denied", {
      projectId: id,
      handleSource: source,
      directoryName: directory.name,
      hasRequestPermission: Boolean(permission),
      permissionState: permissionState ?? "checked-via-ensureDirectoryPermission",
      structured: appError.toJSON()
    });
    throw appError;
  }
  return directory;
}

function parseRecentProjects(raw: string | null): RecentProject[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new AppError("INVALID_RECENT_PROJECTS", {
      details: { reason: error instanceof Error ? error.message : String(error) },
      cause: error
    });
  }
  if (!Array.isArray(value)) throw new AppError("INVALID_RECENT_PROJECTS");
  return value.filter((item): item is RecentProject =>
    item && typeof item.id === "string" && typeof item.name === "string" &&
    typeof item.createdAt === "number" && typeof item.updatedAt === "number" &&
    (item.directory === undefined || typeof item.directory === "string") &&
    (item.fileName === undefined || typeof item.fileName === "string") &&
    (item.storage === undefined || item.storage === "folder" || item.storage === "browser")
  ).map(({ id, name, createdAt, updatedAt, directory, fileName, storage }) => ({
    id, name, createdAt, updatedAt, ...(directory === undefined ? {} : { directory }), ...(fileName === undefined ? {} : { fileName }), ...(storage === undefined ? {} : { storage })
  }));
}

function browserRecentProjects(): RecentProject[] {
  return parseRecentProjects(localStorage.getItem(RECENT_PROJECTS_KEY));
}

// Serialize the entire read/modify/write operation, including migration.
let recentQueue: Promise<void> = Promise.resolve();
function withRecentProjects<T>(operation: () => Promise<T>): Promise<T> {
  const result = recentQueue.then(operation);
  recentQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function readDesktopRecentProjects(): Promise<RecentProject[]> {
  const projects = parseRecentProjects(await invoke<string>("read_recent_projects"));
  const legacy = localStorage.getItem(RECENT_PROJECTS_KEY);
  if (legacy === null) return projects;
  const legacyProjects = parseRecentProjects(legacy);
  const ids = new Set(projects.map((project) => project.id));
  const merged = [...projects];
  for (const project of legacyProjects) {
    if (!ids.has(project.id)) {
      merged.push(project);
      ids.add(project.id);
    }
  }
  await invoke("write_recent_projects", { contents: JSON.stringify(merged) });
  if (localStorage.getItem(RECENT_PROJECTS_KEY) === legacy) localStorage.removeItem(RECENT_PROJECTS_KEY);
  return merged;
}

function recentProjects(): Promise<RecentProject[]> {
  return isDesktopApp()
    ? withRecentProjects(readDesktopRecentProjects)
    : Promise.resolve(browserRecentProjects());
}

function updateRecentProjects(update: (projects: RecentProject[]) => RecentProject[]): Promise<void> {
  if (!isDesktopApp()) {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(update(browserRecentProjects())));
    return Promise.resolve();
  }
  return withRecentProjects(async () => {
    const projects = await readDesktopRecentProjects();
    await invoke("write_recent_projects", { contents: JSON.stringify(update(projects)) });
  });
}

function rememberProject(project: BasProjectData, directory?: string): Promise<void> {
  const workspace = workspaceSessions.get(project.id);
  const entry: RecentProject = {
    id: project.id, name: project.name, createdAt: project.createdAt, updatedAt: project.updatedAt,
    ...(directory === undefined ? {} : { directory }),
    ...(browserSessions.get(project.id)?.fileName ? { fileName: browserSessions.get(project.id)!.fileName } : {}),
    ...(workspace
      ? { storage: "browser" as const }
      : directory || desktopSessions.has(project.id) || browserSessions.has(project.id)
        ? { storage: "folder" as const }
        : {})
  };
  return updateRecentProjects((projects) => [entry, ...projects.filter((item) => item.id !== project.id)]);
}

async function recentProject(id: string): Promise<RecentProject | undefined> {
  return (await recentProjects()).find((item) => item.id === id);
}

export function projectSessionDirectory(id: string): ProjectAssetTarget | null {
  return desktopSessions.get(id)?.directory ?? browserSessions.get(id)?.assetDirectory ?? workspaceSessions.get(id)?.location ?? null;
}

export function hasDesktopProjectSession(id: string): boolean { return desktopSessions.has(id); }
export function hasBrowserProjectSession(id: string): boolean { return browserSessions.has(id); }
export function hasBrowserWorkspaceSession(id: string): boolean { return workspaceSessions.has(id); }
export function hasMemorySandboxSession(id: string): boolean { return memorySessions.has(id); }

/**
 * Clear every backend session for an ID before opening or switching storage.
 * This prevents a stale autosave caller from selecting a different backend by
 * map iteration order after a project has moved between storage locations.
 */
export async function clearProjectSessions(id: string): Promise<void> {
  await withSessionLock(id, async () => {
    desktopSessions.delete(id);
    browserSessions.delete(id);
    workspaceSessions.delete(id);
    memorySessions.delete(id);
    browserRecoveryDirectories.delete(id);
    browserDirectories.delete(id);
  });
}

export async function projectHasExternalChanges(id: string): Promise<boolean> {
  const workspace = workspaceSessions.get(id);
  if (workspace) return browserWorkspaceHasChanged(workspace);
  const browser = browserSessions.get(id);
  if (browser) {
    const changed = await browserProjectHasChanged(browser);
    return browserSessions.get(id) === browser && changed;
  }
  const desktop = desktopSessions.get(id);
  if (!desktop) return false;
  try {
    const contents = await invoke<string>("read_disk_project", { directory: desktop.directory });
    return desktopSessions.get(id) === desktop && contents !== desktop.contents;
  } catch (error) {
    if (toStructuredError(error).code === "PROJECT_FILE_NOT_FOUND") return desktopSessions.get(id) === desktop;
    throw toAppError(error, { path: desktop.directory, projectId: id });
  }
}

export async function listProjects(): Promise<RecentProject[]> {
  const projects = await recentProjects();
  if (!isDesktopApp() && typeof indexedDB !== "undefined") {
    try {
      const saved = await loadBrowserProjectHandles();
      for (const project of projects) {
        const directory = saved.get(project.id);
        if (directory && !browserDirectories.has(project.id)) browserDirectories.set(project.id, directory);
      }
    } catch (error) { console.warn("[ProjectStorage] Failed to restore directory handles:", error); }
  }
  return projects;
}

export type ProjectCreationOptions = { canvas?: CoordinateReferenceSize; fps?: number };

function newProject(name: string, trackName: string, options: ProjectCreationOptions = {}): BasProjectData {
  const now = Date.now();
  const { defaultCanvas: canvas, defaultFps: fps } = sanitizeCreationPreferences({
    defaultCanvas: options.canvas, defaultFps: options.fps
  });
  return {
    version: PROJECT_VERSION, id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
    canvas, timeline: { duration: 0, fps }, danmus: [], audioMeta: [], assets: [], bins: [],
    tracks: [{ id: "track_1", name: trackName, clips: [], visible: true, muted: false, locked: false }]
  };
}

export async function createFolderProject(
  name: string, trackName: string, directory: FileSystemDirectoryHandle, options?: ProjectCreationOptions
): Promise<BasProjectData> {
  const project = newProject(name, trackName, options);
  const opened = await createBrowserProject(directory, projectFileName(name), project);
  await clearProjectSessions(project.id);
  browserSessions.set(project.id, opened);
  await rememberBrowserDirectory(project.id, directory);
  await rememberProject(project);
  return project;
}

/** 创建不依赖文件夹权限的 IndexedDB 浏览器工作区工程。 */
export async function createBrowserWorkspaceProject(
  name: string, trackName: string, options?: ProjectCreationOptions
): Promise<BasProjectData> {
  const project = newProject(name, trackName, options);
  const session = await createWorkspaceProject(project);
  await clearProjectSessions(project.id);
  workspaceSessions.set(project.id, session);
  await rememberProject(project);
  return project;
}

/** 将 .basproj 导入浏览器工作区，默认拒绝同 ID 覆盖，可显式创建新副本。 */
export async function importBasprojToBrowserWorkspace(file: File, options?: { onIdConflict?: "reject" | "clone" }): Promise<BasProjectData> {
  const project = await parseProjectFile(file);
  // Folder projects (including legacy entries) share the recent list's ID namespace.
  const recent = await recentProject(project.id);
  if (recent && options?.onIdConflict !== "clone") {
    throw new AppError("PROJECT_ALREADY_EXISTS", { details: { projectId: project.id } });
  }
  const now = Date.now();
  const session = await importBrowserWorkspaceProject(
    recent ? { ...project, id: crypto.randomUUID(), createdAt: now, updatedAt: now } : project,
    options
  );
  await clearProjectSessions(session.projectId);
  workspaceSessions.set(session.projectId, session);
  await rememberProject(session.project);
  return session.project;
}

export async function migrateBrowserWorkspaceProject(id: string, directory: FileSystemDirectoryHandle): Promise<BasProjectData> {
  const session = workspaceSessions.get(id) ?? await openBrowserWorkspaceProject(id);
  const opened = await migrateBrowserWorkspaceToFolder(session, directory);
  await clearProjectSessions(id);
  browserSessions.set(id, opened);
  await rememberBrowserDirectory(id, directory);
  await rememberProject(opened.project);
  return opened.project;
}

export async function createDesktopFolderProject(
  name: string, trackName: string, directory: string, options?: ProjectCreationOptions
): Promise<BasProjectData> {
  const project = newProject(name, trackName, options);
  const session = await createDesktopProject(directory, project);
  await clearProjectSessions(project.id);
  desktopSessions.set(project.id, session);
  await rememberProject(project, session.directory);
  return project;
}

/** Import a .basproj into a desktop folder through the desktop project boundary. */
export async function importBasprojToDesktopFolder(file: File, directory: string): Promise<BasProjectData> {
  const project = await parseProjectFile(file);
  const session = await createDesktopProject(directory, project);
  await clearProjectSessions(project.id);
  desktopSessions.set(project.id, session);
  await rememberProject(project, session.directory);
  return project;
}

/** 仅用于开发与自动化测试的纯内存沙盒工程，不写入磁盘、IndexedDB 或最近项目列表。 */
export function createMemorySandboxProject(
  name: string, trackName: string, options?: ProjectCreationOptions
): BasProjectData {
  const project = newProject(name, trackName, options);
  memorySessions.set(project.id, structuredClone(project));
  return project;
}

export function discardMemorySandboxProject(id: string): void {
  memorySessions.delete(id);
}

export async function openSelectedProjectDirectory(
  directory: string | FileSystemDirectoryHandle,
  options?: { selectProjectFile?: (candidates: BrowserProjectCandidate[]) => Promise<string | null> }
): Promise<BasProjectData> {
  if (typeof directory === "string") {
    const session = await openDesktopProject(directory);
    if (!session.project.id) {
      const appError = new AppError("INVALID_PROJECT_ID", { details: { path: session.directory } });
      console.error("[ProjectStorage] Opened desktop project has empty ID", {
        directory,
        resolvedPath: session.directory,
        projectName: session.project.name,
        structured: appError.toJSON()
      });
      throw appError;
    }
    await clearProjectSessions(session.project.id);
    desktopSessions.set(session.project.id, session);
    try {
      await rememberProject(session.project, session.directory);
    } catch (error) {
      const appError = toAppError(error, { projectId: session.project.id, path: session.directory });
      console.error("[ProjectStorage] Failed to persist recent project entry for desktop project", {
        projectId: session.project.id,
        directory: session.directory,
        structured: appError.toJSON(),
        error
      });
      throw appError;
    }
    return session.project;
  }
  if (!(await ensureDirectoryPermission(directory, true))) {
    const appError = new AppError("DIRECTORY_PERMISSION_REQUIRED", { details: { directoryName: directory.name } });
    console.error("[ProjectStorage] Selected directory readwrite permission was not granted", {
      directoryName: directory.name,
      structured: appError.toJSON()
    });
    throw appError;
  }
  const fileName = await findBrowserProjectFile(directory, undefined, options);
  const session = await openBrowserProject(directory, fileName);
  if (!session.project.id) {
    const appError = new AppError("INVALID_PROJECT_ID", { details: { directoryName: directory.name, fileName } });
    console.error("[ProjectStorage] Opened browser project has empty ID", {
      directoryName: directory.name,
      fileName,
      projectName: session.project.name,
      structured: appError.toJSON()
    });
    throw appError;
  }
  if (workspaceSessions.has(session.project.id) || (await recentProject(session.project.id))?.storage === "browser") {
    throw new AppError("PROJECT_ALREADY_EXISTS", { details: { projectId: session.project.id, fileName } });
  }
  await clearProjectSessions(session.project.id);
  browserSessions.set(session.project.id, session);
  await rememberBrowserDirectory(session.project.id, directory);
  browserRecoveryDirectories.delete(session.project.id);
  try {
    await rememberProject(session.project);
  } catch (error) {
    const appError = toAppError(error, { projectId: session.project.id, directoryName: directory.name, fileName });
    console.error("[ProjectStorage] Failed to persist recent project entry for browser project", {
      projectId: session.project.id,
      directoryName: directory.name,
      fileName,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
  return session.project;
}

/** Picker invocation must precede the first await to preserve user activation. */
export async function prepareProjectOpen(id: string): Promise<void> {
  const isDesktop = isDesktopApp();
  const recent = isDesktop ? await recentProject(id) : browserRecentProjects().find((item) => item.id === id);
  if (!recent) {
    const appError = new AppError("PROJECT_NOT_FOUND", { details: { projectId: id } });
    console.error("[ProjectStorage] Project ID not found in recent projects list", {
      id,
      isDesktop,
      structured: appError.toJSON()
    });
    throw appError;
  }
  if (recent.storage === "browser") {
    await clearProjectSessions(id);
    const session = await openBrowserWorkspaceProject(id);
    workspaceSessions.set(id, session);
    await rememberProject(session.project);
    return;
  }
  if (recent.directory) {
    await clearProjectSessions(id);
    const session = await openDesktopProject(recent.directory, id);
    desktopSessions.set(id, session);
    try {
      await rememberProject(session.project, session.directory);
    } catch (error) {
      const appError = toAppError(error, { projectId: id, path: session.directory });
      console.error("[ProjectStorage] Failed to persist recent project entry after reopening desktop project", {
        projectId: id,
        directory: session.directory,
        structured: appError.toJSON(),
        error
      });
      throw appError;
    }
    return;
  }
  if (isDesktop) throw new AppError("PROJECT_FILE_NOT_FOUND", { details: { projectId: id, reason: "Desktop project has no path" } });
  const existing = browserSessions.get(id);
  const directory = await accessBrowserDirectory(id);
  const fileName = existing?.fileName ?? await findBrowserProjectFile(directory, id);
  const opened = await openBrowserProject(directory, fileName);
  if (opened.project.id !== id) {
    const appError = new AppError("PROJECT_ID_MISMATCH", {
      details: {
        expectedId: id,
        actualId: opened.project.id,
        directoryName: directory.name,
        fileName
      }
    });
    console.error("[ProjectStorage] Opened browser project ID mismatch", {
      expectedId: id,
      actualId: opened.project.id,
      directoryName: directory.name,
      fileName,
      structured: appError.toJSON()
    });
    throw appError;
  }
  await clearProjectSessions(id);
  browserSessions.set(id, opened);
  await rememberBrowserDirectory(id, directory);
  browserRecoveryDirectories.delete(id);
  try {
    await rememberProject(opened.project);
  } catch (error) {
    const appError = toAppError(error, { projectId: id, directoryName: directory.name, fileName });
    console.error("[ProjectStorage] Failed to persist recent project entry after reopening browser project", {
      projectId: id,
      directoryName: directory.name,
      fileName,
      structured: appError.toJSON(),
      error
    });
    throw appError;
  }
}

export async function getProjectLocationLabel(id: string): Promise<string | null> {
  if (workspaceSessions.has(id)) return null;
  const desktop = (await recentProject(id))?.directory;
  if (desktop) return /\.basproj$/i.test(desktop) ? desktop : desktop + "/project.basproj";
  const browser = browserSessions.get(id);
  return browser ? browser.directory.name + "/" + browser.fileName : null;
}

export async function deleteProject(id: string, deleteFile = false): Promise<void> {
  if (memorySessions.delete(id)) return;
  if (workspaceSessions.has(id) || (!isDesktopApp() && (await recentProject(id))?.storage === "browser")) {
    await clearBrowserWorkspaceProject(id);
    await updateRecentProjects((projects) => projects.filter((item) => item.id !== id));
    await clearProjectSessions(id);
    return;
  }
  if (deleteFile) {
    const desktop = (await recentProject(id))?.directory;
    const browser = browserSessions.get(id);
    if (desktop) await deleteDesktopProjectFile(desktop, id);
    else if (browser) await deleteBrowserProjectFile({ projectId: id, directory: browser.directory, fileName: browser.fileName });
    else throw new AppError("PROJECT_NOT_OPEN", { details: { projectId: id } });
  }
  await updateRecentProjects((projects) => projects.filter((item) => item.id !== id));
  await clearProjectSessions(id);
  if (!isDesktopApp() && typeof indexedDB !== "undefined") {
    try { await deleteBrowserProjectHandle(id); }
    catch (error) { console.warn("[ProjectStorage] Failed to remove directory handle:", error); }
  }
  browserRecoveryDirectories.delete(id);
}

export async function saveProjectDraft(projectData: Omit<BasProjectData, "version" | "updatedAt">): Promise<void> {
  const project: BasProjectData = { ...projectData, version: PROJECT_VERSION, updatedAt: Date.now() };
  await withSessionLock(project.id, async () => {
    const desktop = desktopSessions.get(project.id);
    const browser = browserSessions.get(project.id);
    const workspace = workspaceSessions.get(project.id);
    if (workspace) {
      workspaceSessions.set(project.id, await saveBrowserWorkspaceProject(workspace, project));
      await rememberProject(project);
    } else if (desktop) {
      desktopSessions.set(project.id, await saveDesktopProject(desktop, project));
      await rememberProject(project, desktop.directory);
    } else if (browser) {
      browserSessions.set(project.id, await saveBrowserProject(browser, project));
      await rememberProject(project);
    } else if (memorySessions.has(project.id)) {
      memorySessions.set(project.id, structuredClone(project));
    } else throw new AppError("PROJECT_NOT_OPEN", { details: { projectId: project.id } });
  });
}

export async function restoreProjectAudio(id: string, asset: Extract<ProjectAsset, { type: "audio-file" }>): Promise<AudioResource | null> {
  const desktop = desktopSessions.get(id);
  const browser = browserSessions.get(id);
  const workspace = workspaceSessions.get(id);
  const meta = asset.audio;
  const sourcePath = asset.location?.kind === "external" ? asset.location.path : meta.sourcePath;
  const relativePath = asset.location?.kind === "project" ? asset.location.path : meta.relativePath;
  try {
    const directory: ProjectAssetTarget | null = desktop?.directory ?? browser?.assetDirectory ?? workspace?.location ?? null;
    const file = sourcePath && desktop ? await readDesktopAudio(sourcePath, meta.type)
      : relativePath && directory ? await readProjectAudio(directory, relativePath, meta.type).catch(async (error) => {
        if (browser) return readProjectAudio(browser.directory, relativePath, meta.type);
        if (desktop && /[\\/]project\.basproj$/i.test(desktop.directory)) {
          return readProjectAudio(desktop.directory.replace(/[\\/][^\\/]+$/, ""), relativePath, meta.type);
        }
        throw error;
      }) : null;
    return file ? {
      id: asset.id, type: "audio-file", name: meta.name, duration: meta.duration,
      coverUrl: meta.coverUrl, file, sourcePath, relativePath, url: URL.createObjectURL(file)
    } : null;
  } catch (error) {
    console.warn(`[ProjectStorage] Failed to restore audio file ${meta.id}:`, error);
    return null;
  }
}

export async function loadProjectData(id: string): Promise<BasProjectData | null> {
  const desktop = desktopSessions.get(id);
  const browser = browserSessions.get(id);
  const workspace = workspaceSessions.get(id);
  const memory = memorySessions.get(id);
  const project = desktop?.project ?? browser?.project ?? workspace?.project ?? (memory ? structuredClone(memory) : undefined);
  if (!project && await recentProject(id)) throw new AppError("PROJECT_NOT_OPEN", { details: { projectId: id } });
  return project ?? null;
}

export async function loadProjectDraft(id: string): Promise<{
  project: BasProjectData;
  audioResources: AudioResource[];
} | null> {
  const project = await loadProjectData(id);
  if (!project) return null;
  const audioResources: AudioResource[] = [];
  for (const asset of project.assets) {
    if (asset.type !== "audio-file") continue;
    const resource = await restoreProjectAudio(id, asset);
    if (resource) audioResources.push(resource);
  }
  return { project, audioResources };
}

export async function clearProjectDraft(id: string): Promise<void> {
  await deleteProject(id);
}

/**
 * 导出工程配置文件为独立 .basproj (JSON) 文件供备份或分享
 */
export async function exportProjectFile(projectData: BasProjectData): Promise<boolean> {
  const fileName = `${projectData.name || "DanmakuProject"}_${new Date().toISOString().slice(0, 10)}.basproj`;
  return saveTextFile({
    fileName,
    content: JSON.stringify(serializeProjectData(projectData), null, 2),
    mimeType: "application/json;charset=utf-8",
    filters: [{ name: "BAS Project", extensions: ["basproj"] }]
  });
}

/**
 * 解析用户上传的 .basproj 工程配置文件
 */
export async function parseProjectFile(file: File): Promise<BasProjectData> {
  const text = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AppError("PROJECT_JSON_PARSE_FAILED", {
      message: reason,
      details: { fileName: file.name, reason },
      cause: error
    });
  }
  return normalizeProjectData(parsed, file.name.replace(/\.[^/.]+$/, ""));
}

/** List backups without changing the current project. */
export async function listProjectBackups(id: string): Promise<string[]> {
  const recent = isDesktopApp() ? await recentProject(id) : browserRecentProjects().find((item) => item.id === id);
  if (!recent) throw new AppError("PROJECT_NOT_FOUND", { details: { projectId: id } });
  if (recent.storage === "browser") {
    return (await listBrowserWorkspaceBackups(id)).map(backup => backup.name);
  }
  if (recent.directory) {
    let names: string[];
    try {
      names = await invoke<string[]>("list_disk_backups", { directory: recent.directory, projectId: id });
    } catch (error) {
      throw toAppError(error, { path: recent.directory, projectId: id });
    }
    if (!/\.basproj$/i.test(recent.directory)) {
      const matching: string[] = [];
      for (const name of names) {
        try {
          const contents = await invoke<string>("read_disk_backup", { directory: recent.directory, name });
          if (normalizeProjectData(JSON.parse(contents)).id === id) matching.push(name);
        } catch { /* Ignore unrelated or invalid legacy snapshots. */ }
      }
      return matching;
    }
    if (/[\\/]project\.basproj$/i.test(recent.directory)) {
      const legacyDirectory = recent.directory.replace(/[\\/][^\\/]+$/, "");
      for (const name of await invoke<string[]>("list_disk_backups", { directory: legacyDirectory })) {
        try {
          const contents = await invoke<string>("read_disk_backup", { directory: legacyDirectory, name });
          if (normalizeProjectData(JSON.parse(contents)).id === id && !names.includes(name)) names.push(name);
        } catch { /* Ignore unrelated or invalid legacy snapshots. */ }
      }
    }
    return names.sort().reverse();
  }
  const directory = await accessBrowserDirectory(id);
  let fileName = browserSessions.get(id)?.fileName ?? recent.fileName;
  if (!fileName) {
    try { fileName = await findBrowserProjectFile(directory, id); }
    catch (error) {
      if (toStructuredError(error).code !== "PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS") throw error;
      fileName = "project.basproj";
    }
  }
  const support = await browserProjectSupportDirectory(directory, fileName, id);
  const backups = await listBrowserBackups(support);
  for (const name of await listBrowserBackups(directory)) {
    try {
      const legacy = normalizeProjectData(JSON.parse(await readBrowserBackup(directory, name)));
      if (legacy.id === id && !backups.includes(name)) backups.push(name);
    } catch { /* Ignore unrelated or invalid legacy snapshots. */ }
  }
  backups.sort().reverse();
  browserRecoveryDirectories.set(id, directory);
  return backups;
}

/** Validate both project identity and current file before restoring a chosen snapshot. */
export async function restoreProjectBackup(id: string, name: string): Promise<void> {
  const recent = await recentProject(id);
  const desktop = recent?.directory;
  const browser = browserSessions.get(id);
  const workspace = workspaceSessions.get(id) ?? (recent?.storage === "browser" ? await openBrowserWorkspaceProject(id) : undefined);
  const recoveryDirectory = browserRecoveryDirectories.get(id);
  if (workspace) {
    workspaceSessions.set(id, workspace);
    workspaceSessions.set(id, await restoreBrowserWorkspaceBackup(workspace, name));
    await rememberProject(workspaceSessions.get(id)!.project);
    return;
  }
  if (desktop) {
    let backupContents: string;
    try { backupContents = await invoke<string>("read_disk_backup", { directory: desktop, name }); }
    catch (error) {
      if (!/[\\/]project\.basproj$/i.test(desktop)) throw toAppError(error, { path: desktop, projectId: id });
      try {
        backupContents = await invoke<string>("read_disk_backup", { directory: desktop.replace(/[\\/][^\\/]+$/, ""), name });
      } catch (fallbackError) {
        throw toAppError(fallbackError, { path: desktop, projectId: id });
      }
    }
    const backup = normalizeProjectData(JSON.parse(backupContents));
    if (backup.id !== id) {
      throw new AppError("PROJECT_ID_MISMATCH", { details: { path: desktop, expectedId: id, actualId: backup.id } });
    }
    let current: string | null;
    try { current = await invoke<string>("read_disk_project", { directory: desktop }); }
    catch (error) {
      if (toStructuredError(error).code === "PROJECT_FILE_NOT_FOUND") current = null;
      else throw toAppError(error, { path: desktop, projectId: id });
    }
    const contents = JSON.stringify(serializeProjectData(backup), null, 2);
    if (current === null) {
      try {
        await invoke("restore_missing_disk_project", { directory: desktop, contents });
      } catch (error) {
        throw toAppError(error, { path: desktop, projectId: id });
      }
    } else {
      try {
        const raw: unknown = JSON.parse(current);
        if (raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string" && raw.id !== id) {
          throw new AppError("PROJECT_ID_MISMATCH", { details: { path: desktop, expectedId: id, actualId: raw.id } });
        }
        if (raw && typeof raw === "object" && "version" in raw && typeof raw.version === "number" && raw.version > PROJECT_VERSION) {
          throw new AppError("UNSUPPORTED_PROJECT_VERSION", { details: { path: desktop, version: raw.version, maxVersion: PROJECT_VERSION } });
        }
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      try {
        await invoke("save_disk_project", { directory: desktop, expected: current, contents, forceBackup: true });
      } catch (error) {
        throw toAppError(error, { path: desktop, projectId: id });
      }
    }
    const saved: DesktopProjectSession = { directory: desktop, contents, project: backup };
    desktopSessions.set(id, saved);
    await rememberProject(saved.project, desktop);
  } else if (browser || recoveryDirectory) {
    const directory = browser?.directory ?? recoveryDirectory!;
    if (!(await ensureDirectoryPermission(directory, true))) {
      throw new AppError("DIRECTORY_PERMISSION_REQUIRED", { details: { projectId: id, directoryName: directory.name } });
    }
    let fileName = browser?.fileName ?? (await recentProject(id))?.fileName;
    if (!fileName) {
      try { fileName = await findBrowserProjectFile(directory, id); }
      catch (error) {
        if (toStructuredError(error).code !== "PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS") throw error;
        fileName = "project.basproj";
      }
    }
    const support = await browserProjectSupportDirectory(directory, fileName, id);
    let backupContents: string;
    try { backupContents = await readBrowserBackup(support, name); }
    catch (error) {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
      backupContents = await readBrowserBackup(directory, name);
    }
    const backup = normalizeProjectData(JSON.parse(backupContents));
    if (backup.id !== id) {
      throw new AppError("PROJECT_ID_MISMATCH", { details: { directoryName: directory.name, fileName, expectedId: id, actualId: backup.id } });
    }
    const saved = await restoreBrowserProjectFile({ projectId: id, directory, fileName }, backup);
    browserSessions.set(id, saved);
    browserRecoveryDirectories.delete(id);
    await rememberProject(saved.project);
  } else throw new AppError("BACKUPS_UNAVAILABLE", { details: { projectId: id } });
}
