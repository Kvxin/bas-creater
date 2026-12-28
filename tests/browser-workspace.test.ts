import test from "node:test";
import assert from "node:assert/strict";
import { basename, join } from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  clearBrowserWorkspaceDatabaseForTests,
  createBrowserWorkspaceProject,
  deleteBrowserWorkspaceProject,
  importBrowserWorkspaceProject,
  migrateBrowserWorkspaceToFolder,
  openBrowserWorkspaceProject,
  readBrowserWorkspaceAudio,
  saveBrowserWorkspaceProject,
  writeBrowserWorkspaceAudio
} from "../src/services/storage/browserWorkspaceDb";
import { toStructuredError } from "../src/core/errors";
import type { BasProjectData } from "../src/types/storage";
import {
  createBrowserWorkspaceProject as createStorageWorkspaceProject,
  clearProjectSessions,
  deleteProject,
  hasBrowserWorkspaceSession,
  listProjects,
  loadProjectDraft,
  projectSessionDirectory,
  saveProjectDraft
} from "../src/services/storage/projectStorage";

type FakeRequest<T> = IDBRequest<T> & { result: T; error: DOMException | null };
type FakeStore = { keyPath: string | string[]; records: Map<string, unknown>; indexes: Set<string> };

class FakeTransaction {
  error: DOMException | null = null;
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private scheduled = false;
  constructor(readonly database: FakeDatabase, readonly names: string[]) {}
  objectStore(name: string): FakeObjectStore {
    const store = this.database.stores.get(name);
    if (!store) throw new Error(`missing store ${name}`);
    return new FakeObjectStore(this, store);
  }
  scheduleComplete(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => this.oncomplete?.(), 0);
  }
  fail(error: DOMException): void {
    this.error = error;
    this.onerror?.();
    this.onabort?.();
  }
}

class FakeIndex {
  constructor(private readonly transaction: FakeTransaction, private readonly store: FakeStore) {}
  getAll(key: IDBValidKey): FakeRequest<unknown[]> { return this.query(key, false) as FakeRequest<unknown[]>; }
  getAllKeys(key: IDBValidKey): FakeRequest<IDBValidKey[]> { return this.query(key, true) as FakeRequest<IDBValidKey[]>; }
  private query(key: IDBValidKey, keys: boolean): FakeRequest<unknown[]> {
    const request = {} as FakeRequest<unknown[]>;
    const results: unknown[] = [];
    for (const value of this.store.records.values()) {
      if ((value as Record<string, unknown>).projectId === key) {
        results.push(keys ? [key, (value as Record<string, unknown>).name ?? (value as Record<string, unknown>).relativePath] : value);
      }
    }
    request.result = results;
    request.error = null;
    queueMicrotask(() => request.onsuccess?.(new Event("success")));
    this.transaction.scheduleComplete();
    return request;
  }
}

function recordKey(store: FakeStore, value: unknown, explicit?: IDBValidKey): string {
  if (explicit !== undefined) return JSON.stringify(explicit);
  const path = store.keyPath;
  const key = Array.isArray(path)
    ? path.map(item => (value as Record<string, unknown>)[item])
    : (value as Record<string, unknown>)[path];
  return JSON.stringify(key);
}

class FakeObjectStore {
  constructor(private readonly transaction: FakeTransaction, private readonly store: FakeStore) {}
  get(key: IDBValidKey): FakeRequest<unknown> { return this.request(this.store.records.get(JSON.stringify(key))); }
  put(value: unknown, key?: IDBValidKey): FakeRequest<IDBValidKey> {
    if (this.transaction.database.failQuota) {
      this.transaction.database.failQuota = false;
      const request = {} as FakeRequest<IDBValidKey>;
      request.result = key ?? "";
      request.error = new DOMException("Quota exceeded", "QuotaExceededError");
      queueMicrotask(() => { request.onerror?.(new Event("error")); this.transaction.fail(request.error!); });
      return request;
    }
    const derived = key ?? JSON.parse(recordKey(this.store, value));
    this.store.records.set(JSON.stringify(derived), value);
    return this.request(derived) as FakeRequest<IDBValidKey>;
  }
  delete(key: IDBValidKey): FakeRequest<undefined> {
    this.store.records.delete(JSON.stringify(key));
    return this.request(undefined) as FakeRequest<undefined>;
  }
  openCursor(): FakeRequest<IDBCursorWithValue | null> {
    const request = {} as FakeRequest<IDBCursorWithValue | null>;
    request.result = null;
    request.error = null;
    queueMicrotask(() => { request.onsuccess?.(new Event("success")); this.transaction.scheduleComplete(); });
    return request;
  }
  index(name: string): FakeIndex {
    if (!this.store.indexes.has(name)) throw new Error(`missing index ${name}`);
    return new FakeIndex(this.transaction, this.store);
  }
  createIndex(name: string): IDBIndex {
    this.store.indexes.add(name);
    return new FakeIndex(this.transaction, this.store) as unknown as IDBIndex;
  }
  private request<T>(result: T): FakeRequest<T> {
    const request = {} as FakeRequest<T>;
    request.result = result;
    request.error = null;
    queueMicrotask(() => { request.onsuccess?.(new Event("success")); this.transaction.scheduleComplete(); });
    return request;
  }
}

class FakeDatabase {
  readonly stores = new Map<string, FakeStore>();
  failQuota = false;
  objectStoreNames = { contains: (name: string) => this.stores.has(name) } as DOMStringList;
  createObjectStore(name: string, options?: { keyPath?: string | string[] }): IDBObjectStore {
    const store: FakeStore = { keyPath: options?.keyPath ?? "__key", records: new Map(), indexes: new Set() };
    this.stores.set(name, store);
    return new FakeObjectStore(new FakeTransaction(this, [name]), store) as unknown as IDBObjectStore;
  }
  transaction(names: string | string[], _mode: IDBTransactionMode): IDBTransaction {
    return new FakeTransaction(this, Array.isArray(names) ? names : [names]) as unknown as IDBTransaction;
  }
  close(): void {}
  onversionchange: (() => void) | null = null;
}

class FakeIndexedDb {
  database: FakeDatabase | null = null;
  private readonly databases = new Map<string, FakeDatabase>();
  blocked = false;
  open(name: string, _version: number): IDBOpenDBRequest {
    const request = {} as IDBOpenDBRequest;
    queueMicrotask(() => {
      if (this.blocked) {
        request.onblocked?.(new Event("blocked"));
        return;
      }
      let created = false;
      let database = this.databases.get(name);
      if (!database) {
        database = new FakeDatabase();
        this.databases.set(name, database);
        created = true;
      }
      this.database = database;
      if (created) {
        request.result = database as unknown as IDBDatabase;
        request.onupgradeneeded?.(new Event("upgradeneeded"));
      }
      request.result = database as unknown as IDBDatabase;
      request.onsuccess?.(new Event("success"));
    });
    return request;
  }
  deleteDatabase(name: string): IDBOpenDBRequest {
    const request = {} as IDBOpenDBRequest;
    queueMicrotask(() => { this.databases.delete(name); this.database = null; request.onsuccess?.(new Event("success")); });
    return request;
  }
}

function installIndexedDb(): { fake: FakeIndexedDb; restore: () => void } {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const fake = new FakeIndexedDb();
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fake });
  return { fake, restore: () => original ? Object.defineProperty(globalThis, "indexedDB", original) : Reflect.deleteProperty(globalThis, "indexedDB") };
}

function project(id = "workspace-project"): BasProjectData {
  return {
    version: 7, id, name: "Workspace", createdAt: 1, updatedAt: 1,
    canvas: { width: 800, height: 450 }, timeline: { duration: 1000 }, danmus: [], audioMeta: [], assets: [], bins: [],
    tracks: [{ id: "track-1", name: "Track", clips: [], visible: true, muted: false, locked: false }]
  };
}

function directoryHandle(path: string): FileSystemDirectoryHandle {
  return {
    kind: "directory", name: basename(path), queryPermission: async () => "granted" as PermissionState,
    requestPermission: async () => "granted" as PermissionState,
    async *values() {
      for (const name of await readdir(path)) {
        const child = join(path, name);
        yield (await stat(child)).isDirectory() ? directoryHandle(child) : { kind: "file", name };
      }
    },
    async getDirectoryHandle(name: string, options?: { create?: boolean }) {
      const child = join(path, name);
      if (options?.create) await mkdir(child, { recursive: true });
      else if (!(await stat(child).catch(() => null))) throw new DOMException("Missing", "NotFoundError");
      return directoryHandle(child);
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      const filePath = join(path, name);
      if (!(await stat(filePath).catch(() => null))) {
        if (!options?.create) throw new DOMException("Missing", "NotFoundError");
        await writeFile(filePath, "");
      }
      return {
        kind: "file", name,
        getFile: async () => new File([await readFile(filePath)], name),
        createWritable: async () => {
          let contents: string | Blob = "";
          return {
            write: async (value: string | Blob) => { contents = value; },
            close: async () => writeFile(filePath, typeof contents === "string" ? contents : Buffer.from(await contents.arrayBuffer())),
            abort: async () => {}
          };
        }
      };
    },
    removeEntry: async (name: string, options?: { recursive?: boolean }) => rm(join(path, name), { recursive: options?.recursive })
  } as unknown as FileSystemDirectoryHandle;
}

test("browser workspace keeps revision/fingerprint boundaries and rejects same-ID overwrite", async () => {
  const { restore } = installIndexedDb();
  try {
    const created = await createBrowserWorkspaceProject(project());
    assert.equal(created.kind, "browser-workspace");
    assert.equal(created.location.projectId, created.projectId);
    await assert.rejects(importBrowserWorkspaceProject(project()), /PROJECT_ALREADY_EXISTS/);
    const reopened = await openBrowserWorkspaceProject(created.projectId);
    assert.equal(reopened.fingerprint, created.fingerprint);
    const saved = await saveBrowserWorkspaceProject(reopened, { ...reopened.project, name: "Changed", updatedAt: 2 });
    assert.equal(saved.revision, reopened.revision + 1);
    await assert.rejects(saveBrowserWorkspaceProject(reopened, { ...reopened.project, name: "Stale" }), /PROJECT_MODIFIED_EXTERNALLY/);
    const clone = await importBrowserWorkspaceProject(project(), { onIdConflict: "clone" });
    assert.notEqual(clone.projectId, created.projectId);
  } finally {
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
  }
});

test("browser workspace rejects one of two concurrent saves when Web Locks are unavailable", async () => {
  const { restore } = installIndexedDb();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  try {
    const created = await createBrowserWorkspaceProject(project("concurrent-project"));
    const first = await openBrowserWorkspaceProject(created.projectId);
    const second = await openBrowserWorkspaceProject(created.projectId);

    const results = await Promise.all([
      saveBrowserWorkspaceProject(first, { ...first.project, name: "First writer" }),
      saveBrowserWorkspaceProject(second, { ...second.project, name: "Second writer" })
    ].map(async operation => {
      try {
        return { status: "fulfilled" as const, value: await operation };
      } catch (error) {
        return { status: "rejected" as const, reason: error };
      }
    }));

    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected");
    assert.equal(toStructuredError(rejected.reason).code, "PROJECT_MODIFIED_EXTERNALLY");
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
  }
});

test("audio blobs belong to a workspace project and are removed with it", async () => {
  const { restore } = installIndexedDb();
  try {
    const session = await createBrowserWorkspaceProject(project("audio-project"));
    await writeBrowserWorkspaceAudio(session.projectId, "audio-1.audio", new File(["audio"], "audio-1.audio", { type: "audio/wav" }));
    assert.equal(await (await readBrowserWorkspaceAudio(session.projectId, "audio-1.audio")).text(), "audio");
    await deleteBrowserWorkspaceProject(session.projectId);
    await assert.rejects(readBrowserWorkspaceAudio(session.projectId, "audio-1.audio"), /ASSET_NOT_FOUND/);
    await assert.rejects(openBrowserWorkspaceProject(session.projectId), /PROJECT_NOT_FOUND/);
  } finally {
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
  }
});

test("workspace projects migrate to an FSA folder and delete the completed IndexedDB source", async () => {
  const { restore } = installIndexedDb();
  const path = await mkdtemp(join(tmpdir(), "danmakucut-workspace-migration-"));
  try {
    const session = await createBrowserWorkspaceProject(project("migration-project"));
    await writeBrowserWorkspaceAudio(session.projectId, "audio-1.audio", new File(["audio"], "audio-1.audio", { type: "audio/wav" }));
    const opened = await migrateBrowserWorkspaceToFolder(session, directoryHandle(path));
    assert.equal(opened.project.id, session.projectId);
    await assert.rejects(readBrowserWorkspaceAudio(session.projectId, "audio-1.audio"), /ASSET_NOT_FOUND/);
    await assert.rejects(openBrowserWorkspaceProject(session.projectId), /PROJECT_NOT_FOUND/);
    const audioPath = join(path, `.${opened.fileName}.danmakucut`, "assets", "audio", "audio-1.audio");
    assert.equal(await readFile(audioPath, "utf8"), "audio");
    assert.ok((await readdir(path)).includes(opened.fileName));
  } finally {
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
    await rm(path, { recursive: true, force: true });
  }
});

test("IndexedDB quota and blocked failures map to structured storage errors", async () => {
  const { fake, restore } = installIndexedDb();
  try {
    await createBrowserWorkspaceProject(project("baseline-project"));
    fake.database!.failQuota = true;
    await assert.rejects(createBrowserWorkspaceProject(project("quota-project")), error => {
      assert.equal(toStructuredError(error).code, "STORAGE_QUOTA_EXCEEDED");
      return true;
    });
    fake.blocked = true;
    fake.database = null;
    await assert.rejects(openBrowserWorkspaceProject("blocked-project"), error => {
      assert.equal(toStructuredError(error).code, "STORAGE_DATABASE_BLOCKED");
      return true;
    });
  } finally {
    restore();
  }
});

test("projectStorage routes browser workspace autosave and refresh reopen to IndexedDB", async () => {
  const { restore } = installIndexedDb();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  } });
  try {
    const created = await createStorageWorkspaceProject("Auto-save workspace", "Track");
    const target = projectSessionDirectory(created.id);
    assert.deepEqual(target, { kind: "browser-workspace", projectId: created.id });
    const recent = (await listProjects())[0];
    assert.equal(recent?.storage, "browser");
    await saveProjectDraft({ ...created, name: "Auto-saved" });
    assert.equal((await loadProjectDraft(created.id))?.project.name, "Auto-saved");
    await deleteProject(created.id, false);
    assert.equal((await listProjects()).length, 0);
    await assert.rejects(openBrowserWorkspaceProject(created.id), /PROJECT_NOT_FOUND/);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
  }
});

test("clearProjectSessions removes the in-memory workspace session without deleting its source record", async () => {
  const { restore } = installIndexedDb();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  } });
  try {
    const created = await createStorageWorkspaceProject("Session cleanup", "Track");
    assert.equal(hasBrowserWorkspaceSession(created.id), true);
    await clearProjectSessions(created.id);
    assert.equal(hasBrowserWorkspaceSession(created.id), false);
    assert.equal((await openBrowserWorkspaceProject(created.id)).project.id, created.id);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    await clearBrowserWorkspaceDatabaseForTests();
    restore();
  }
});
