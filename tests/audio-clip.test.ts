import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, ref } from "vue";
import { releaseAudioResourceUrl, useAudioStore } from "../src/stores/audio";
import { useTimelineStore } from "../src/stores/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useProjectAutoSave } from "../src/composables/useProjectAutoSave";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { writeProjectAudio } from "../src/services/storage/projectAssets";
import {
  createFolderProject,
  createMemorySandboxProject,
  discardMemorySandboxProject,
  projectSessionDirectory
} from "../src/services/storage/projectStorage";
import { AudioEngine, getAudioEngine } from "../src/utils/audio/audio-engine";
import { detectAudioBeatsFromUrl } from "../src/utils/audio/audio-beats";
import { scheduleAudioPlayback } from "../src/utils/audio/audio-playback";
import { WaveformCache, waveformCache } from "../src/utils/audio/waveform-cache";
import { i18n } from "../src/i18n";

function createInMemoryDirectoryHandle(name = "project"): FileSystemDirectoryHandle {
  const dirs = new Map<string, FileSystemDirectoryHandle>();
  const files = new Map<string, Uint8Array>();
  return {
    kind: "directory",
    name,
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    async *values() {
      for (const [dirName, handle] of dirs) yield { ...handle, name: dirName };
      for (const fileName of files.keys()) yield { kind: "file", name: fileName };
    },
    async getDirectoryHandle(childName: string, options?: { create?: boolean }) {
      const existing = dirs.get(childName);
      if (existing) return existing;
      if (!options?.create) throw new DOMException("Missing", "NotFoundError");
      const created = createInMemoryDirectoryHandle(childName);
      dirs.set(childName, created);
      return created;
    },
    async getFileHandle(fileName: string, options?: { create?: boolean }) {
      if (!files.has(fileName)) {
        if (!options?.create) throw new DOMException("Missing", "NotFoundError");
        files.set(fileName, new Uint8Array());
      }
      return {
        kind: "file",
        name: fileName,
        getFile: async () => new File([new Uint8Array(files.get(fileName) ?? [])], fileName),
        createWritable: async () => {
          let bytes: Uint8Array = new Uint8Array();
          return {
            write: async (value: string | Blob | ArrayBuffer | ArrayBufferView) => {
              if (typeof value === "string") {
                bytes = new TextEncoder().encode(value);
              } else if (value instanceof Blob) {
                bytes = new Uint8Array(await value.arrayBuffer());
              } else if (ArrayBuffer.isView(value)) {
                bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
              } else {
                bytes = new Uint8Array(value);
              }
            },
            close: async () => {
              files.set(fileName, bytes);
            },
            abort: async () => {}
          };
        }
      };
    },
    async removeEntry(entryName: string) {
      files.delete(entryName);
      dirs.delete(entryName);
    }
  } as unknown as FileSystemDirectoryHandle;
}

function installAudioTestGlobals() {
  const prevFetch = globalThis.fetch;
  const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

  const fetchedUrls: string[] = [];
  let decodes = 0;
  const revokedUrls: string[] = [];
  const stoppedClips: string[] = [];
  let createdContexts = 0;
  let closedContexts = 0;
  let objectUrlSeq = 0;
  let pendingDecodes: Array<{
    url: string;
    resolve: (buffer: AudioBuffer) => void;
    reject: (error: unknown) => void;
  }> = [];
  let deferDecode = false;

  const createMockAudioBuffer = (label: string): AudioBuffer =>
    ({
      sampleRate: 44100,
      length: 256,
      duration: 2,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(256).fill(0.5),
      copyFromChannel: () => {},
      copyToChannel: () => {},
      _label: label
    }) as unknown as AudioBuffer;

  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const docListeners = new Map<string, Set<(event: unknown) => void>>();

  class MockAudioContext {
    state: AudioContextState = "running";
    currentTime = 0;
    destination = {};
    constructor() {
      createdContexts += 1;
    }
    createGain() {
      return {
        gain: { value: 1, linearRampToValueAtTime: () => {} },
        connect: () => {},
        disconnect: () => {}
      };
    }
    createBufferSource() {
      const node = {
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {
          stoppedClips.push((node.buffer as unknown as { _label?: string })?._label ?? "unknown");
        }
      };
      return node;
    }
    async resume() {
      this.state = "running";
    }
    async decodeAudioData(_arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
      decodes++;
      const url = fetchedUrls[fetchedUrls.length - 1] ?? "unknown";
      if (!deferDecode) {
        return createMockAudioBuffer(url);
      }
      return await new Promise<AudioBuffer>((resolve, reject) => {
        pendingDecodes.push({ url, resolve, reject });
      });
    }
    async close() {
      if (this.state !== "closed") {
        this.state = "closed";
        closedContexts += 1;
      }
    }
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchedUrls.push(url);
    return {
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8)
    } as Response;
  }) as typeof fetch;

  (globalThis as { AudioContext?: unknown }).AudioContext = MockAudioContext;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };
  URL.createObjectURL = () => `blob:mock-${++objectUrlSeq}`;

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
      alert: () => {}
    }
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        docListeners.get(type)?.delete(fn);
      }
    }
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { platform: "Win32" }
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    configurable: true,
    value: class MockHTMLElement {}
  });
  const storageMap = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => storageMap.set(key, String(value)),
      removeItem: (key: string) => storageMap.delete(key)
    }
  });

  return {
    fetchedUrls,
    get decodes() { return decodes; },
    revokedUrls,
    stoppedClips,
    get createdContexts() {
      return createdContexts;
    },
    get closedContexts() {
      return closedContexts;
    },
    setDeferDecode(value: boolean) {
      deferDecode = value;
    },
    resolveNextDecode(label?: string, pcm?: Float32Array<ArrayBuffer>) {
      const next = pendingDecodes.shift();
      assert.ok(next, "expected a pending decode");
      const buffer = createMockAudioBuffer(label ?? next.url);
      if (pcm) buffer.getChannelData = () => pcm;
      next.resolve(buffer);
    },
    rejectNextDecode(error: Error) {
      const next = pendingDecodes.shift();
      assert.ok(next, "expected a pending decode");
      next.reject(error);
    },
    dispatchWindowKeyDown(event: Record<string, unknown>) {
      for (const fn of [...(listeners.get("keydown") ?? [])]) fn(event);
    },
    restore() {
      globalThis.fetch = prevFetch;
      if (prevAudioContext === undefined) {
        delete (globalThis as { AudioContext?: unknown }).AudioContext;
      } else {
        (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
      }
      URL.revokeObjectURL = prevRevokeObjectURL;
      URL.createObjectURL = prevCreateObjectURL;
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else Object.defineProperty(globalThis, "document", { configurable: true, value: prevDocument });
      if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
      else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
      if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
      else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
      if (prevLocalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevLocalStorage });
    }
  };
}

function mountComposable<T>(setupFn: () => T) {
  let result!: T;
  const noop = () => {};
  const { createApp } = createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp: noop,
    insert: noop,
    remove: noop,
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText: noop,
    setElementText: noop,
    parentNode: () => null,
    nextSibling: () => null
  });
  const Root = defineComponent({
    setup() {
      result = setupFn();
      return () => h("root");
    }
  });
  const app = createApp(Root);
  app.use(i18n);
  app.mount({});
  return {
    result,
    unmount: () => app.unmount()
  };
}

test("splitting a trimmed audio clip preserves the source file and advances the right source offset", () => {
  setActivePinia(createPinia());
  const audio = useAudioStore();
  const timeline = useTimelineStore();
  audio.add({ id: "audio", type: "audio-file", name: "music.wav", url: "blob:music", file: new File(["audio"], "music.wav"), duration: 30000, sourcePath: "C:/music.wav" });
  timeline.loadTimeline([{ id: "track", name: "Audio", type: "audio", visible: true, locked: false, clips: [{
    id: "clip", kind: "resource", resourceId: "audio", trackId: "track", startTime: 1000, duration: 10000, sourceInMs: 5000
  }] }]);
  const right = timeline.splitClip("clip", 4000);
  assert.equal(right?.kind, "resource");
  assert.equal(right?.resourceId, "audio");
  assert.equal(right?.sourceInMs, 8000);
  assert.equal(right?.duration, 7000);
  const left = timeline.rootTracks[0]!.clips.find(clip => clip.id === "clip");
  assert.equal(left?.duration, 3000);
  assert.equal(left?.sourceInMs, 5000);
  assert.equal(audio.audioResources[0]?.sourcePath, "C:/music.wav");
});

test("waveform and playback share one pending and resolved decode in either order", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  try {
    const url = "blob:shared";
    const [summary] = await Promise.all([waveformCache.getSourceSummary(url), engine.loadAudioBuffer(url)]);
    assert.deepEqual(env.fetchedUrls, [url]);
    assert.equal(env.decodes, 1);
    assert.equal(await waveformCache.getSourceSummary(url), summary);
    waveformCache.invalidate(url);
    assert.equal(engine.hasCachedBuffer(url), false);
    await engine.loadAudioBuffer(url);
    await waveformCache.getSourceSummary(url);
    assert.equal(env.decodes, 2);
    assert.equal(env.createdContexts, 1);
    waveformCache.clear();
    assert.equal(engine.hasCachedBuffer(url), false);
  } finally {
    waveformCache.clear();
    engine.dispose();
    env.restore();
  }
});

test("peak preview precedes details; release cancels pending enrichment, FFT and playback together", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  const url = "blob:peaks";
  try {
    const pending = engine.loadAudioBuffer(url);
    assert.equal(engine.loadAudioBuffer(url), pending);
    let firstTile: Float32Array | undefined;
    const stale = waveformCache.getSourceSummary(url, preview => {
      assert.equal(preview.spectrum, undefined);
      assert.equal(preview.amplitudes[0], 0.5);
      firstTile = waveformCache.getSpectrogram(url, 0, 256, 2);
      assert.ok(firstTile?.length);
      assert.equal(waveformCache.getSpectrogram(url, 0, 256, 2), firstTile);
      releaseAudioResourceUrl(url);
      assert.equal(waveformCache.size, 0);
      assert.equal(engine.hasCachedBuffer(url), false);
      assert.equal(waveformCache.getSpectrogram(url, 0, 256, 2), undefined);
    });
    assert.equal((await stale).spectrum, undefined);
    assert.deepEqual(env.revokedUrls, [url]);
    const fresh = await waveformCache.getSourceSummary(url);
    assert.equal(fresh.spectrum?.rms[0], 0.5);
    const tile = waveformCache.getSpectrogram(url, 0, 256, 2);
    assert.ok(tile && tile !== firstTile);
    for (let i = 0; i < 256; i++) waveformCache.getSpectrogram(url, i, i + 1, 1);
    assert.notEqual(waveformCache.getSpectrogram(url, 0, 256, 2), tile, "LRU evicts the oldest view");
    assert.equal(env.decodes, 2);
    engine.clearBufferCache();
    assert.equal(waveformCache.size, 0);
    assert.equal(waveformCache.getSpectrogram(url, 0, 256, 2), undefined);
  } finally {
    engine.dispose();
    env.restore();
  }
});

test("invalidating a shared pending waveform decode prevents late playback even if the transport is active", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  const url = "blob:pending-playback";
  try {
    env.setDeferDecode(true);
    const summary = waveformCache.getSourceSummary(url);
    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: [{ id: "track", name: "Audio", type: "audio", visible: true, locked: false, clips: [
        { id: "clip", kind: "resource", resourceId: "music", trackId: "track", startTime: 0, duration: 1000 }
      ] }],
      audioResources: [{ id: "music", type: "audio-file", name: "tone.wav", url, duration: 2000, file: new File([], "tone.wav") }],
      startTimeMs: 0, isStillActive: () => true, isClipMuted: () => false, getEffectiveVolume: () => 0,
      getCurrentTimeMs: () => 0
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    waveformCache.invalidate(url);
    env.resolveNextDecode("stale");
    await summary;
    engine.stopAll();
    assert.deepEqual(env.stoppedClips, [], "the invalidated clip must never have started");
    assert.equal(engine.hasCachedBuffer(url), false);
  } finally {
    engine.dispose();
    env.restore();
  }
});

test("shared decode invalidation drops stale beat detection while a fresh detection still succeeds", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  const url = "blob:pending-beats";
  const pcm = new Float32Array(256);
  pcm.fill(1, 88, 132);
  const detect = () => detectAudioBeatsFromUrl(url, { frameIntervalMs: 1, clipStartMs: 10, clipDurationMs: 5 });
  try {
    env.setDeferDecode(true);
    const summary = waveformCache.getSourceSummary(url);
    const stale = detect();
    await new Promise(resolve => setTimeout(resolve, 0));
    waveformCache.clear();
    const fresh = detect();
    await new Promise(resolve => setTimeout(resolve, 0));
    env.resolveNextDecode("stale", pcm);
    env.resolveNextDecode("fresh", pcm);
    await summary;
    assert.deepEqual(await fresh, [12]);
    assert.deepEqual(await stale, []);
  } finally {
    engine.dispose();
    env.restore();
  }
});

test("WaveformCache invalidates, clears, and prevents stale in-flight decodes from repopulating cache", async () => {
  const env = installAudioTestGlobals();
  const cache = new WaveformCache();
  try {
    const first = await cache.getSourceSummary("blob:wave-1");
    assert.equal(first.sourceKey, "blob:wave-1");
    assert.equal(cache.has("blob:wave-1"), true);
    assert.equal(env.fetchedUrls.length, 1);

    await cache.getSourceSummary("blob:wave-1");
    assert.equal(env.fetchedUrls.length, 1, "cached waveform should not re-fetch");

    cache.invalidate("blob:wave-1");
    assert.equal(cache.has("blob:wave-1"), false);
    await cache.getSourceSummary("blob:wave-1");
    assert.equal(env.fetchedUrls.length, 2, "invalidated waveform must re-fetch on reload");

    // In-flight invalidate race: stale decode resolving after invalidate must not repopulate cache.
    cache.clear();
    env.setDeferDecode(true);
    const stalePromise = cache.getSourceSummary("blob:wave-race");
    await new Promise(resolve => setTimeout(resolve, 0));
    cache.invalidate("blob:wave-race");

    // Immediately start a fresh load for the same URL while stalePromise is still pending.
    const freshPromise = cache.getSourceSummary("blob:wave-race");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(env.fetchedUrls.filter(url => url === "blob:wave-race").length, 2);

    // Rejecting stale promise must not delete the fresh entry; resolving stale must not overwrite it.
    env.rejectNextDecode(new Error("aborted"));
    await assert.rejects(stalePromise, /aborted/);
    env.resolveNextDecode("fresh");
    const freshSummary = await freshPromise;
    assert.equal(freshSummary.sourceKey, "blob:wave-race");
    assert.equal(cache.has("blob:wave-race"), true);

    // In-flight clear race: resolving after clear must leave cache empty.
    cache.clear();
    const afterClearStale = cache.getSourceSummary("blob:wave-cleared");
    await new Promise(resolve => setTimeout(resolve, 0));
    cache.clear();
    env.resolveNextDecode("stale-after-clear");
    await afterClearStale;
    assert.equal(cache.has("blob:wave-cleared"), false);
    assert.equal(getAudioEngine().hasCachedBuffer("blob:wave-cleared"), false);
    assert.equal(cache.size, 0);
  } finally {
    cache.clear();
    getAudioEngine().dispose();
    env.restore();
  }
});

test("AudioEngine stops active buffer playback on invalidateBuffer and prevents stale in-flight cache writes", async () => {
  const env = installAudioTestGlobals();
  const engine = new AudioEngine();
  try {
    const buf1 = await engine.loadAudioBuffer("blob:audio-1");
    assert.equal(engine.hasCachedBuffer("blob:audio-1"), true);
    engine.scheduleClip("clip-1", buf1, 0, 0, 2);

    // Invalidating URL stops active playback of that buffer and clears its cache entry.
    engine.invalidateBuffer("blob:audio-1");
    assert.deepEqual(env.stoppedClips, ["blob:audio-1"]);
    assert.equal(engine.hasCachedBuffer("blob:audio-1"), false);

    await engine.loadAudioBuffer("blob:audio-1");
    assert.equal(env.fetchedUrls.filter(u => u === "blob:audio-1").length, 2);

    // Concurrent load deduplicates and guards against mid-flight invalidateBuffer / clearBufferCache.
    engine.clearBufferCache();
    env.setDeferDecode(true);
    const p1 = engine.loadAudioBuffer("blob:audio-race");
    const p1Dup = engine.loadAudioBuffer("blob:audio-race");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(env.fetchedUrls.filter(u => u === "blob:audio-race").length, 1, "concurrent loadAudioBuffer should share in-flight decode");

    engine.invalidateBuffer("blob:audio-race");
    const p2 = engine.loadAudioBuffer("blob:audio-race");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(env.fetchedUrls.filter(u => u === "blob:audio-race").length, 2);

    env.resolveNextDecode("stale");
    await Promise.all([p1, p1Dup]);
    assert.equal(engine.hasCachedBuffer("blob:audio-race"), false, "stale decode must not populate cache");

    env.resolveNextDecode("fresh");
    const freshBuf = await p2;
    assert.equal(engine.hasCachedBuffer("blob:audio-race"), true);
    assert.equal((freshBuf as unknown as { _label: string })._label, "fresh");

    engine.clearBufferCache();
    assert.equal(engine.cachedBufferCount, 0);
  } finally {
    engine.dispose();
    env.restore();
  }
});

test("useAudioStore remove, replaceAll, and clear release blob URLs, AudioEngine buffers, and waveformCache", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  try {
    setActivePinia(createPinia());
    const audio = useAudioStore();

    const buf1 = await engine.loadAudioBuffer("blob:track-1");
    await waveformCache.getSourceSummary("blob:track-1");
    await engine.loadAudioBuffer("blob:track-2");
    await waveformCache.getSourceSummary("blob:track-2");
    engine.scheduleClip("clip-1", buf1, 0, 0, 2);

    audio.add({
      id: "a1",
      type: "audio-file",
      name: "track1.wav",
      url: "blob:track-1",
      file: new File(["1"], "track1.wav"),
      duration: 2000
    });
    audio.add({
      id: "a2",
      type: "audio-file",
      name: "track2.wav",
      url: "blob:track-2",
      file: new File(["2"], "track2.wav"),
      duration: 2000
    });

    audio.remove("a1");
    assert.deepEqual(env.revokedUrls, ["blob:track-1"]);
    assert.deepEqual(env.stoppedClips, ["blob:track-1"]);
    assert.equal(engine.hasCachedBuffer("blob:track-1"), false);
    assert.equal(waveformCache.has("blob:track-1"), false);
    assert.equal(engine.hasCachedBuffer("blob:track-2"), true);
    assert.equal(waveformCache.has("blob:track-2"), true);

    await engine.loadAudioBuffer("blob:track-3");
    await waveformCache.getSourceSummary("blob:track-3");
    audio.replaceAll([
      audio.getById("a2")!,
      {
        id: "a3",
        type: "audio-file",
        name: "track3.wav",
        url: "blob:track-3",
        file: new File(["3"], "track3.wav"),
        duration: 2000
      }
    ]);
    assert.equal(engine.hasCachedBuffer("blob:track-2"), true);
    assert.equal(waveformCache.has("blob:track-2"), true);
    assert.equal(engine.hasCachedBuffer("blob:track-3"), true);

    audio.replaceAll([audio.getById("a3")!]);
    assert.equal(env.revokedUrls.includes("blob:track-2"), true);
    assert.equal(engine.hasCachedBuffer("blob:track-2"), false);
    assert.equal(waveformCache.has("blob:track-2"), false);
    assert.equal(engine.hasCachedBuffer("blob:track-3"), true);
    assert.equal(waveformCache.has("blob:track-3"), true);

    audio.clear();
    assert.equal(audio.audioResources.length, 0);
    assert.equal(env.revokedUrls.includes("blob:track-3"), true);
    assert.equal(engine.cachedBufferCount, 0);
    assert.equal(waveformCache.size, 0);
  } finally {
    engine.dispose();
    waveformCache.clear();
    env.restore();
  }
});

test("useProjectHistory undo/redo invalidates removed audio caches and keeps redo working", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  const rootDir = createInMemoryDirectoryHandle("history-proj");
  const project = await createFolderProject("History Proj", "Track 1", rootDir);
  try {
    setActivePinia(createPinia());
    const audio = useAudioStore();
    const assets = useAssetsStore();
    const timeline = useTimelineStore();
    const isHydrating = ref(true);

    const mountedHistory = mountComposable(() => useProjectHistory(isHydrating, project.id));
    try {
      timeline.loadTimeline([{ id: "t1", name: "Audio", type: "audio", visible: true, locked: false, clips: [] }]);
      isHydrating.value = false;
      await new Promise(resolve => setTimeout(resolve, 0));

      const file = new File(["bgm"], "bgm.wav");
      const dir = projectSessionDirectory(project.id);
      assert.ok(dir && typeof dir !== "string");
      await writeProjectAudio(dir, "bgm.audio", file);

      const url = "blob:history-audio";
      await engine.loadAudioBuffer(url);
      await waveformCache.getSourceSummary(url);
      audio.add({
        id: "aud_1",
        type: "audio-file",
        name: "bgm.wav",
        url,
        file,
        relativePath: "bgm.audio",
        duration: 5000
      });
      assets.upsertAsset({
        id: "aud_1",
        type: "audio-file",
        binId: null,
        audio: { id: "aud_1", name: "bgm.wav", duration: 5000, size: file.size, type: file.type, relativePath: "bgm.audio" },
        location: { kind: "project", path: "bgm.audio" }
      });

      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(engine.hasCachedBuffer(url), true);
      assert.equal(waveformCache.has(url), true);

      // Undo back to initial empty project: audio resource is unloaded, URL & caches must be released.
      env.dispatchWindowKeyDown({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      });
      await new Promise(resolve => setTimeout(resolve, 20));

      assert.equal(audio.audioResources.length, 0);
      assert.equal(env.revokedUrls.includes(url), true);
      assert.equal(engine.hasCachedBuffer(url), false);
      assert.equal(waveformCache.has(url), false);

      // Redo restores the audio with a fresh blob URL.
      env.dispatchWindowKeyDown({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        altKey: false,
        isComposing: false,
        keyCode: 90,
        target: null,
        preventDefault: () => {}
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(audio.audioResources.length, 1);
      assert.notEqual(audio.audioResources[0]?.url, url);
    } finally {
      mountedHistory.unmount();
    }
  } finally {
    engine.dispose();
    waveformCache.clear();
    env.restore();
  }
});

test("useProjectAutoSave restoreProject, resetProject, importBackup, and unmount cleanup clear audio caches", async () => {
  const env = installAudioTestGlobals();
  const engine = getAudioEngine();
  const sandbox = createMemorySandboxProject("Audio AutoSave Test", "Track 1");
  try {
    setActivePinia(createPinia());
    const audio = useAudioStore();
    const mountedAutoSave = mountComposable(() => useProjectAutoSave(sandbox.id));
    try {
      await mountedAutoSave.result.restoreProject();

      // Seed stale audio cache before restoreProject / importBackup / resetProject.
      await engine.loadAudioBuffer("blob:stale-before-restore");
      await waveformCache.getSourceSummary("blob:stale-before-restore");
      audio.add({
        id: "aud_stale",
        type: "audio-file",
        name: "stale.wav",
        url: "blob:stale-before-restore",
        file: new File(["stale"], "stale.wav"),
        duration: 1000
      });

      await mountedAutoSave.result.restoreProject();
      assert.equal(env.revokedUrls.includes("blob:stale-before-restore"), true);
      assert.equal(engine.cachedBufferCount, 0);
      assert.equal(waveformCache.size, 0);

      await engine.loadAudioBuffer("blob:reset-audio");
      await waveformCache.getSourceSummary("blob:reset-audio");
      audio.add({
        id: "aud_2",
        type: "audio-file",
        name: "bgm2.wav",
        url: "blob:reset-audio",
        file: new File(["bgm2"], "bgm2.wav"),
        duration: 5000
      });
      await mountedAutoSave.result.resetProject();
      assert.equal(audio.audioResources.length, 0);
      assert.equal(env.revokedUrls.includes("blob:reset-audio"), true);
      assert.equal(engine.cachedBufferCount, 0);
      assert.equal(waveformCache.size, 0);

      // Verify importBackup clears existing audio buffers & URLs.
      await engine.loadAudioBuffer("blob:before-import");
      await waveformCache.getSourceSummary("blob:before-import");
      audio.add({
        id: "aud_3",
        type: "audio-file",
        name: "bgm3.wav",
        url: "blob:before-import",
        file: new File(["bgm3"], "bgm3.wav"),
        duration: 5000
      });
      const snapshot = JSON.stringify(mountedAutoSave.result.getProjectSnapshot());
      await mountedAutoSave.result.importBackup(new File([snapshot], "backup.basproj", { type: "application/json" }));
      assert.equal(audio.audioResources.length, 0);
      assert.equal(env.revokedUrls.includes("blob:before-import"), true);
      assert.equal(engine.cachedBufferCount, 0);
      assert.equal(waveformCache.size, 0);

      // Simulate EditorLayout unmount: clear audio session and ensure disposed autoSave does not re-dirty.
      await engine.loadAudioBuffer("blob:on-unmount");
      await waveformCache.getSourceSummary("blob:on-unmount");
      audio.add({
        id: "aud_4",
        type: "audio-file",
        name: "bgm4.wav",
        url: "blob:on-unmount",
        file: new File(["bgm4"], "bgm4.wav"),
        duration: 5000
      });
      mountedAutoSave.unmount();
      audio.clear();
      assert.equal(env.revokedUrls.includes("blob:on-unmount"), true);
      assert.equal(engine.cachedBufferCount, 0);
      assert.equal(waveformCache.size, 0);
    } finally {
      mountedAutoSave.unmount();
    }
  } finally {
    discardMemorySandboxProject(sandbox.id);
    engine.dispose();
    waveformCache.clear();
    env.restore();
  }
});
