import type { BasProjectData } from "@/types/storage";
import { normalizeProjectData, serializeProjectData } from "@/core/projectSchema";
import { AppError, toAppError } from "@/core/errors";
import { createBrowserProject, ensureDirectoryPermission, type BrowserProjectFile } from "./browserProjectFile";
import { projectFileName } from "./desktopProjectFile";

const DATABASE_NAME = "danmakucut-browser-workspace";
const DATABASE_VERSION = 1;
const PROJECTS_STORE = "projects";
const AUDIO_STORE = "audioBlobs";
const BACKUPS_STORE = "backups";
const BACKUP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BACKUPS = 10;

type ProjectRecord = {
  id: string;
  contents: string;
  fingerprint: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
};

type AudioRecord = {
  projectId: string;
  relativePath: string;
  blob: Blob;
  mimeType: string;
  size: number;
  updatedAt: number;
};

type BackupRecord = {
  projectId: string;
  name: string;
  contents: string;
  createdAt: number;
};

export type BrowserWorkspaceLocation = { kind: "browser-workspace"; projectId: string };

export type BrowserWorkspaceSession = {
  readonly kind: "browser-workspace";
  readonly projectId: string;
  readonly location: BrowserWorkspaceLocation;
  readonly project: BasProjectData;
  readonly revision: number;
  readonly fingerprint: string;
};

type WorkspaceStoreName = typeof PROJECTS_STORE | typeof AUDIO_STORE | typeof BACKUPS_STORE;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function workspaceError(error: unknown, details: Record<string, string | number | undefined> = {}): AppError {
  if (error instanceof AppError) return error;
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (name === "QuotaExceededError" || /quota|storage.?full|disk.?full/i.test(message)) {
    return new AppError("STORAGE_QUOTA_EXCEEDED", { details: { ...details, reason: message } });
  }
  if (name === "AbortError" && /block|version|database/i.test(message)) {
    return new AppError("STORAGE_DATABASE_BLOCKED", { details: { ...details, reason: message } });
  }
  if (/database.?blocked|blocked.?database/i.test(message) || name === "VersionError") {
    return new AppError("STORAGE_DATABASE_BLOCKED", { details: { ...details, reason: message } });
  }
  return toAppError(error, details);
}

function requireIndexedDb(): void {
  if (!hasIndexedDb()) throw new AppError("UNKNOWN_ERROR", { details: { reason: "IndexedDB is unavailable" } });
}

function openDatabase(): Promise<IDBDatabase> {
  requireIndexedDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(workspaceError(error, { reason: "Failed to open browser workspace database" }));
    };
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROJECTS_STORE)) database.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
      if (!database.objectStoreNames.contains(AUDIO_STORE)) {
        const store = database.createObjectStore(AUDIO_STORE, { keyPath: ["projectId", "relativePath"] });
        store.createIndex("byProject", "projectId", { unique: false });
      }
      if (!database.objectStoreNames.contains(BACKUPS_STORE)) {
        const store = database.createObjectStore(BACKUPS_STORE, { keyPath: ["projectId", "name"] });
        store.createIndex("byProject", "projectId", { unique: false });
      }
    };
    request.onblocked = () => fail(new AppError("STORAGE_DATABASE_BLOCKED", { details: { reason: "Browser workspace database upgrade is blocked" } }));
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readRecord<T>(storeName: WorkspaceStoreName, key: IDBValidKey | IDBKeyRange): Promise<T | undefined> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, "readonly");
    return await requestResult<T | undefined>(transaction.objectStore(storeName).get(key));
  } catch (error) {
    throw workspaceError(error, { reason: `Failed to read ${storeName}` });
  } finally {
    database.close();
  }
}

async function writeRecord(storeName: typeof PROJECTS_STORE | typeof AUDIO_STORE, record: ProjectRecord | AudioRecord): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      // New projects must never replace an existing record, even without Web Locks.
      const request = storeName === PROJECTS_STORE ? store.add(record) : store.put(record);
      let failure: unknown;
      request.onerror = () => {
        failure = request.error?.name === "ConstraintError" && "id" in record
          ? new AppError("PROJECT_ALREADY_EXISTS", { details: { projectId: record.id } })
          : request.error;
      };
      transaction.oncomplete = () => failure ? reject(workspaceError(failure, { reason: `Failed to write ${storeName}` })) : resolve();
      transaction.onerror = () => reject(workspaceError(failure ?? transaction.error, { reason: `Failed to write ${storeName}` }));
      transaction.onabort = () => reject(workspaceError(failure ?? transaction.error, { reason: `Failed to write ${storeName}` }));
    });
  } catch (error) {
    throw workspaceError(error, { reason: `Failed to write ${storeName}` });
  } finally {
    database.close();
  }
}

async function deleteRecord(storeName: WorkspaceStoreName, key: IDBValidKey | IDBKeyRange): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, "readwrite");
      transaction.objectStore(storeName).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(workspaceError(transaction.error, { reason: `Failed to delete ${storeName}` }));
      transaction.onabort = () => reject(workspaceError(transaction.error, { reason: `Failed to delete ${storeName}` }));
    });
  } catch (error) {
    throw workspaceError(error, { reason: `Failed to delete ${storeName}` });
  } finally {
    database.close();
  }
}

async function listRecords<T>(storeName: WorkspaceStoreName, indexName: string, key: IDBValidKey): Promise<T[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, "readonly");
    const index = transaction.objectStore(storeName).index(indexName);
    return await requestResult<T[]>(index.getAll(key));
  } catch (error) {
    throw workspaceError(error, { reason: `Failed to list ${storeName}` });
  } finally {
    database.close();
  }
}

async function digest(contents: string): Promise<string> {
  const bytes = new TextEncoder().encode(contents);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function serialize(project: BasProjectData): { project: BasProjectData; contents: string } {
  const normalized = normalizeProjectData(project);
  return { project: normalized, contents: JSON.stringify(serializeProjectData(normalized), null, 2) };
}

async function toSession(record: ProjectRecord): Promise<BrowserWorkspaceSession> {
  let parsed: BasProjectData;
  try {
    parsed = normalizeProjectData(JSON.parse(record.contents));
  } catch (error) {
    throw workspaceError(error, { projectId: record.id, reason: "Browser workspace project JSON is invalid" });
  }
  const actualFingerprint = await digest(record.contents);
  if (actualFingerprint !== record.fingerprint) {
    throw new AppError("PROJECT_MODIFIED_EXTERNALLY", { details: { projectId: record.id } });
  }
  return {
    kind: "browser-workspace",
    projectId: record.id,
    location: { kind: "browser-workspace", projectId: record.id },
    project: parsed,
    revision: record.revision,
    fingerprint: record.fingerprint
  };
}

async function withWorkspaceLock<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks) return locks.request(`danmakucut-workspace:${projectId}`, { mode: "exclusive" }, operation);
  return operation();
}

export async function createBrowserWorkspaceProject(project: BasProjectData): Promise<BrowserWorkspaceSession> {
  const { project: normalized, contents } = serialize(project);
  const fingerprint = await digest(contents);
  return withWorkspaceLock(normalized.id, async () => {
    const now = Date.now();
    const record: ProjectRecord = {
      id: normalized.id,
      contents,
      fingerprint,
      revision: 1,
      createdAt: normalized.createdAt || now,
      updatedAt: normalized.updatedAt || now
    };
    await writeRecord(PROJECTS_STORE, record);
    return toSession(record);
  });
}

export async function importBrowserWorkspaceProject(
  project: BasProjectData,
  options: { onIdConflict?: "reject" | "clone" } = {}
): Promise<BrowserWorkspaceSession> {
  const normalized = normalizeProjectData(project);
  const existing = await getBrowserWorkspaceRecord(normalized.id);
  if (existing) {
    if (options.onIdConflict !== "clone") throw new AppError("PROJECT_ALREADY_EXISTS", { details: { projectId: normalized.id } });
    const now = Date.now();
    return createBrowserWorkspaceProject({ ...normalized, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
  }
  return createBrowserWorkspaceProject(normalized);
}

async function getBrowserWorkspaceRecord(id: string): Promise<ProjectRecord | undefined> {
  return readRecord<ProjectRecord>(PROJECTS_STORE, id);
}

export async function openBrowserWorkspaceProject(id: string): Promise<BrowserWorkspaceSession> {
  const record = await getBrowserWorkspaceRecord(id);
  if (!record) throw new AppError("PROJECT_NOT_FOUND", { details: { projectId: id } });
  return toSession(record);
}

export async function browserWorkspaceHasChanged(session: BrowserWorkspaceSession): Promise<boolean> {
  const record = await getBrowserWorkspaceRecord(session.projectId);
  return !record || record.revision !== session.revision || record.fingerprint !== session.fingerprint;
}

export async function saveBrowserWorkspaceProject(
  session: BrowserWorkspaceSession,
  project: BasProjectData,
  forceBackup = false
): Promise<BrowserWorkspaceSession> {
  const { project: normalized, contents } = serialize(project);
  if (normalized.id !== session.projectId) throw new AppError("PROJECT_ID_MISMATCH", { details: { projectId: session.projectId, actualId: normalized.id } });
  const fingerprint = await digest(contents);
  return withWorkspaceLock(session.projectId, async () => {
    const next = await saveWorkspaceRecordAtomically(session, normalized, contents, fingerprint, forceBackup);
    return toSession(next);
  });
}

/**
 * Compare and update the project in one readwrite transaction. This keeps the
 * revision check safe in browsers where Web Locks is unavailable: concurrent
 * tabs cannot both validate the same revision and then overwrite each other.
 */
async function saveWorkspaceRecordAtomically(
  session: BrowserWorkspaceSession,
  normalized: BasProjectData,
  contents: string,
  fingerprint: string,
  forceBackup: boolean
): Promise<ProjectRecord> {
  const database = await openDatabase();
  try {
    return await new Promise<ProjectRecord>((resolve, reject) => {
      const transaction = database.transaction([PROJECTS_STORE, BACKUPS_STORE], "readwrite");
      const projects = transaction.objectStore(PROJECTS_STORE);
      const backupsStore = transaction.objectStore(BACKUPS_STORE);
      let result: ProjectRecord | undefined;
      let failure: unknown;
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        failure = error;
        settled = true;
        try { transaction.abort(); } catch { /* the transaction may already be complete */ }
        reject(error);
      };
      transaction.onerror = () => fail(workspaceError(failure ?? transaction.error, {
        projectId: session.projectId,
        reason: "Failed to save browser workspace project"
      }));
      transaction.onabort = () => {
        if (!settled) reject(workspaceError(failure ?? transaction.error, {
          projectId: session.projectId,
          reason: "Failed to save browser workspace project"
        }));
      };
      transaction.oncomplete = () => {
        if (!settled && result) {
          settled = true;
          resolve(result);
        }
      };

      const currentRequest = projects.get(session.projectId) as IDBRequest<ProjectRecord | undefined>;
      currentRequest.onerror = () => fail(currentRequest.error);
      currentRequest.onsuccess = () => {
        const current = currentRequest.result;
        if (!current || current.revision !== session.revision || current.fingerprint !== session.fingerprint) {
          fail(new AppError("PROJECT_MODIFIED_EXTERNALLY", { details: { projectId: session.projectId } }));
          return;
        }
        const now = Date.now();
        const next: ProjectRecord = {
          ...current,
          contents,
          fingerprint,
          revision: current.revision + 1,
          updatedAt: normalized.updatedAt || now
        };
        const backupsRequest = backupsStore.index("byProject").getAll(session.projectId) as IDBRequest<BackupRecord[]>;
        backupsRequest.onerror = () => fail(backupsRequest.error);
        backupsRequest.onsuccess = () => {
          const existingBackups = backupsRequest.result.slice().sort(
            (a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name)
          );
          if (forceBackup || !existingBackups[0] || now - existingBackups[0].createdAt >= BACKUP_INTERVAL_MS) {
            const name = `backup-${now}-${crypto.randomUUID()}.basproj`;
            backupsStore.put({
              projectId: session.projectId,
              name,
              contents: current.contents,
              createdAt: now
            } satisfies BackupRecord);
            for (const backup of existingBackups.slice(MAX_BACKUPS - 1)) {
              backupsStore.delete([backup.projectId, backup.name]);
            }
          }
          projects.put(next);
          result = next;
        };
      };
    });
  } catch (error) {
    throw workspaceError(error, { projectId: session.projectId, reason: "Failed to save browser workspace project" });
  } finally {
    database.close();
  }
}

export async function deleteBrowserWorkspaceProject(id: string, expected?: BrowserWorkspaceSession): Promise<void> {
  await withWorkspaceLock(id, async () => {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction([PROJECTS_STORE, AUDIO_STORE, BACKUPS_STORE], "readwrite");
        const projects = transaction.objectStore(PROJECTS_STORE);
        const audio = transaction.objectStore(AUDIO_STORE);
        const backups = transaction.objectStore(BACKUPS_STORE);
        // A different tab can save while the destination files are being written.
        // Compare and remove in the same transaction, even without Web Locks.
        const request = projects.get(id) as IDBRequest<ProjectRecord | undefined>;
        request.onsuccess = () => {
          const current = request.result;
          if (expected && (!current || current.id !== expected.projectId || current.revision !== expected.revision ||
            current.fingerprint !== expected.fingerprint)) {
            reject(new AppError("PROJECT_MODIFIED_EXTERNALLY", { details: { projectId: id } }));
            return;
          }
          const audioKeys = audio.index("byProject").getAllKeys(id);
          const backupKeys = backups.index("byProject").getAllKeys(id);
          projects.delete(id);
          audioKeys.onsuccess = () => audioKeys.result.forEach(key => audio.delete(key));
          backupKeys.onsuccess = () => backupKeys.result.forEach(key => backups.delete(key));
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(workspaceError(transaction.error, { projectId: id, reason: "Failed to delete browser workspace project" }));
        transaction.onabort = () => reject(workspaceError(transaction.error, { projectId: id, reason: "Failed to delete browser workspace project" }));
      });
    } catch (error) {
      throw workspaceError(error, { projectId: id, reason: "Failed to delete browser workspace project" });
    } finally {
      database.close();
    }
  });
}

/** Remove the workspace project and every IndexedDB-owned attachment atomically. */
export async function clearBrowserWorkspaceProject(id: string): Promise<void> {
  await deleteBrowserWorkspaceProject(id);
}

function validateAudioPath(relativePath: string): void {
  if (!relativePath || relativePath.startsWith("/") || relativePath.includes("..") || relativePath.includes("\\")) {
    throw new AppError("INVALID_ASSET_NAME", { details: { assetName: relativePath } });
  }
}

export async function writeBrowserWorkspaceAudio(projectId: string, relativePath: string, file: File): Promise<void> {
  validateAudioPath(relativePath);
  await withWorkspaceLock(projectId, async () => {
    const project = await getBrowserWorkspaceRecord(projectId);
    if (!project) throw new AppError("PROJECT_NOT_OPEN", { details: { projectId } });
    try {
      await writeRecord(AUDIO_STORE, {
        projectId,
        relativePath,
        blob: file,
        mimeType: file.type,
        size: file.size,
        updatedAt: Date.now()
      } satisfies AudioRecord);
    } catch (error) {
      throw workspaceError(error, { projectId, assetName: relativePath });
    }
  });
}

export async function readBrowserWorkspaceAudio(projectId: string, relativePath: string, type?: string): Promise<File> {
  validateAudioPath(relativePath);
  const record = await readRecord<AudioRecord>(AUDIO_STORE, [projectId, relativePath]);
  if (!record) throw new AppError("ASSET_NOT_FOUND", { details: { projectId, assetName: relativePath } });
  return new File([record.blob], relativePath, { type: type || record.mimeType, lastModified: record.updatedAt });
}

export async function deleteBrowserWorkspaceAudio(projectId: string, relativePath: string): Promise<void> {
  validateAudioPath(relativePath);
  await withWorkspaceLock(projectId, async () => deleteRecord(AUDIO_STORE, [projectId, relativePath]));
}

export async function listBrowserWorkspaceBackups(projectId: string): Promise<BackupRecord[]> {
  const records = await listRecords<BackupRecord>(BACKUPS_STORE, "byProject", projectId);
  return records.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
}

export async function readBrowserWorkspaceBackup(projectId: string, name: string): Promise<string> {
  if (!/^backup-\d+-[0-9a-f-]+\.basproj$/i.test(name)) throw new AppError("INVALID_BACKUP_NAME");
  const backup = await readRecord<BackupRecord>(BACKUPS_STORE, [projectId, name]);
  if (!backup) throw new AppError("ASSET_NOT_FOUND", { details: { projectId, fileName: name } });
  return backup.contents;
}

export async function restoreBrowserWorkspaceBackup(session: BrowserWorkspaceSession, name: string): Promise<BrowserWorkspaceSession> {
  const backup = normalizeProjectData(JSON.parse(await readBrowserWorkspaceBackup(session.projectId, name)));
  if (backup.id !== session.projectId) throw new AppError("PROJECT_ID_MISMATCH", { details: { projectId: session.projectId, actualId: backup.id } });
  return saveBrowserWorkspaceProject(session, backup, true);
}

export async function migrateBrowserWorkspaceToFolder(
  session: BrowserWorkspaceSession,
  directory: FileSystemDirectoryHandle
): Promise<BrowserProjectFile> {
  if (!(await ensureDirectoryPermission(directory, true))) {
    throw new AppError("DIRECTORY_PERMISSION_REQUIRED", { details: { directoryName: directory.name } });
  }
  if (await browserWorkspaceHasChanged(session)) {
    throw new AppError("PROJECT_MODIFIED_EXTERNALLY", { details: { projectId: session.projectId } });
  }
  const fileName = projectFileName(session.project.name);
  const supportName = `.${fileName}.danmakucut`;
  try {
    await directory.getDirectoryHandle(supportName);
    throw new AppError("SUPPORT_DIRECTORY_CONFLICT", { details: { directoryName: directory.name, fileName } });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
  const opened = await createBrowserProject(directory, fileName, session.project);
  try {
    const audioDirectory = await (await opened.assetDirectory.getDirectoryHandle("assets", { create: true })).getDirectoryHandle("audio", { create: true });
    for (const audio of await listRecords<AudioRecord>(AUDIO_STORE, "byProject", session.projectId)) {
      const handle = await audioDirectory.getFileHandle(audio.relativePath, { create: true });
      const writer = await handle.createWritable();
      try { await writer.write(audio.blob); await writer.close(); }
      catch (error) { await writer.abort().catch(() => {}); throw error; }
    }
    const backups = await listBrowserWorkspaceBackups(session.projectId);
    if (backups.length) {
      const backupDirectory = await opened.assetDirectory.getDirectoryHandle(".danmakucut-backups", { create: true });
      for (const backup of backups) {
        const handle = await backupDirectory.getFileHandle(backup.name, { create: true });
        const writer = await handle.createWritable();
        try { await writer.write(backup.contents); await writer.close(); }
        catch (error) { await writer.abort().catch(() => {}); throw error; }
      }
    }
    await deleteBrowserWorkspaceProject(session.projectId, session);
    return opened;
  } catch (error) {
    await directory.removeEntry(opened.fileName).catch(() => {});
    await directory.removeEntry(supportName, { recursive: true }).catch(() => {});
    throw workspaceError(error, { projectId: session.projectId, directoryName: directory.name });
  }
}

export async function clearBrowserWorkspaceDatabaseForTests(): Promise<void> {
  if (!hasIndexedDb()) return;
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new AppError("STORAGE_DATABASE_BLOCKED", { details: { reason: "Browser workspace database deletion is blocked" } }));
  });
}
