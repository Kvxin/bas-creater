import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";

import {
  DEFAULT_PREVIEW_PLAYBACK_RATE,
  isTimeWithinPlaybackLoop,
  MIN_WORK_AREA_DURATION_MS,
  normalizePlaybackRate,
  normalizeWorkArea,
  PREVIEW_PLAYBACK_RATES,
  resolvePlaybackLoopBounds,
  resolveWorkAreaRange,
  setWorkAreaInPoint,
  setWorkAreaOutPoint,
  stepPlaybackRate
} from "../src/core/timeline";
import { computeAudioClipSchedule } from "../src/core/audioSchedule";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { AudioEngine } from "../src/utils/audio/audio-engine";
import { scheduleAudioPlayback } from "../src/utils/audio/audio-playback";
import { i18n } from "../src/i18n";
import type { TimelineGroupClip, TimelineTrack } from "../src/types/timeline";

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

function installAudioContextEnv(bufferDurationsByUrl: Record<string, number>) {
  const prevFetch = globalThis.fetch;
  const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
  const scheduledStarts: Array<{
    url: string;
    when: number;
    offset: number;
    duration: number;
    gain: number;
  }> = [];
  const stoppedUrls: string[] = [];
  const sourceRates: number[] = [];

  class MockAudioContext {
    state: AudioContextState = "running";
    currentTime = 10;
    destination = {};
    private lastFetchedUrl = "";

    createAnalyser() {
      return { connect() {}, disconnect() {}, getFloatTimeDomainData() {} };
    }

    createGain() {
      const gainNode = {
        gain: { value: 1, linearRampToValueAtTime: () => {} },
        connect: () => {},
        disconnect: () => {}
      };
      (this as { _lastGainNode?: typeof gainNode })._lastGainNode = gainNode;
      return gainNode;
    }

    createBufferSource() {
      const gainNode = (this as { _lastGainNode?: { gain: { value: number } } })._lastGainNode;
      const node = {
        buffer: null as (AudioBuffer & { _url?: string }) | null,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: () => {},
        disconnect: () => {},
        start: (when = 0, offset = 0, duration = 0) => {
          sourceRates.push(node.playbackRate.value);
          scheduledStarts.push({
            url: node.buffer?._url ?? this.lastFetchedUrl,
            when,
            offset,
            duration,
            gain: gainNode?.gain.value ?? 1
          });
        },
        stop: () => {
          if (node.buffer?._url) stoppedUrls.push(node.buffer._url);
        }
      };
      return node;
    }

    async resume() {
      this.state = "running";
    }

    async decodeAudioData(): Promise<AudioBuffer> {
      const url = this.lastFetchedUrl;
      const duration = bufferDurationsByUrl[url] ?? 10;
      return {
        sampleRate: 44100,
        length: Math.round(duration * 44100),
        duration,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(128),
        copyFromChannel: () => {},
        copyToChannel: () => {},
        _url: url
      } as unknown as AudioBuffer;
    }

    async close() {
      this.state = "closed";
    }

    setLastFetchedUrl(url: string) {
      this.lastFetchedUrl = url;
    }
  }

  let activeCtx: MockAudioContext | null = null;
  class TrackedMockAudioContext extends MockAudioContext {
    constructor() {
      super();
      activeCtx = this;
    }
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    activeCtx?.setLastFetchedUrl(url);
    return {
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8)
    } as Response;
  }) as typeof fetch;
  (globalThis as { AudioContext?: unknown }).AudioContext = TrackedMockAudioContext;

  return {
    scheduledStarts,
    stoppedUrls,
    sourceRates,
    restore() {
      globalThis.fetch = prevFetch;
      if (prevAudioContext === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
      else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
    }
  };
}

test("preview rate presets clamp stepping at both ends and reject invalid rates", () => {
  assert.deepEqual(PREVIEW_PLAYBACK_RATES, [0.25, 0.5, 0.75, 1, 1.5, 2]);
  assert.equal(DEFAULT_PREVIEW_PLAYBACK_RATE, 1);
  for (const rate of PREVIEW_PLAYBACK_RATES) assert.equal(normalizePlaybackRate(rate), rate);
  for (const rate of [undefined, NaN, Infinity, -1, 0, 1.2, 3]) assert.equal(normalizePlaybackRate(rate), 1);
  assert.equal(stepPlaybackRate(0.25, -1), 0.25);
  assert.equal(stepPlaybackRate(2, 1), 2);
  assert.equal(stepPlaybackRate(1, -1), 0.75);
  assert.equal(stepPlaybackRate(NaN, 1), 1.5);
  assert.equal(stepPlaybackRate(0.5, 0), 0.5);
});

test("only the scheduled wall-clock delay scales; offsets and the loop cut remain in buffer seconds", () => {
  for (const playbackRate of [0.25, 0.5, 0.75, 1, 1.5, 2, NaN]) {
    const input = {
      clipStartMs: 3000, clipDurationMs: 5000, sourceInMs: 500, bufferDurationSec: 6,
      playbackTimeMs: 1000, audioContextTimeSec: 10, windowEndMs: 5000, playbackRate
    };
    assert.deepEqual(computeAudioClipSchedule(input), {
      whenSec: 10 + 2 / (playbackRate || 1), offsetSec: 0.5, durationSec: 2
    });
    assert.deepEqual(computeAudioClipSchedule({ ...input, playbackTimeMs: 4000 }), {
      whenSec: 10, offsetSec: 1.5, durationSec: 1
    });
    assert.deepEqual(computeAudioClipSchedule({ ...input, playbackTimeMs: 4000, bufferDurationSec: 2 }), {
      whenSec: 10, offsetSec: 1.5, durationSec: 0.5
    });
    assert.equal(computeAudioClipSchedule({ ...input, playbackTimeMs: 5000 }), null);
  }
});

test("silent previews stop old sources without initializing an AudioContext on the first frame", async t => {
  const env = installAudioContextEnv({});
  const audioEngine = new AudioEngine();
  const stop = t.mock.method(audioEngine, "stopAll");
  try {
    await scheduleAudioPlayback({
      audioEngine, tracks: [], audioResources: [], startTimeMs: 0, playbackRate: 0.5,
      getCurrentTimeMs: () => 0, isStillActive: () => true, isClipMuted: () => false, getEffectiveVolume: () => 0
    });
    assert.equal(stop.mock.callCount(), 1);
    assert.equal(audioEngine.getState(), "closed");
  } finally {
    audioEngine.dispose();
    env.restore();
  }
});

test("scheduleAudioPlayback replaces delayed Web Audio sources at the selected speed", async () => {
  const env = installAudioContextEnv({ "blob:clip": 8 });
  const audioEngine = new AudioEngine();
  try {
    for (const playbackRate of [0.5, 2, 0]) {
      await scheduleAudioPlayback({
        audioEngine, playbackRate, startTimeMs: 1000, windowEndMs: 5000,
        getCurrentTimeMs: () => 1000, isStillActive: () => true, isClipMuted: () => false, getEffectiveVolume: () => 0,
        audioResources: [{
          id: "a", name: "a.wav", type: "audio-file", url: "blob:clip", duration: 8000, file: new File([], "a.wav")
        }],
        tracks: [{
          id: "t", type: "audio", name: "t", visible: true, muted: false, locked: false,
          clips: [{ kind: "resource", id: "c", trackId: "t", resourceId: "a", startTime: 3000, duration: 4000, sourceInMs: 500 }]
        }]
      });
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(env.sourceRates, [0.5, 2, 1]);
    assert.deepEqual(env.scheduledStarts.map(s => [s.when, s.offset, s.duration]), [[14, 0.5, 2], [11, 0.5, 2], [12, 0.5, 2]]);
    assert.deepEqual(env.stoppedUrls, ["blob:clip", "blob:clip"]);
  } finally {
    audioEngine.dispose();
    env.restore();
  }
});

test("resolvePlaybackLoopBounds & normalizeWorkArea handle empty, reverse, zero-duration, and ultra-short bounds", () => {
  assert.equal(resolvePlaybackLoopBounds({ inMs: null, outMs: null, durationMs: 0, fps: 30 }), null);
  assert.deepEqual(normalizeWorkArea({ inMs: 1000, outMs: 3000 }, { durationMs: 0, fps: 30 }), {
    inMs: null,
    outMs: null
  });

  // Empty custom work area falls back to full [0, duration)
  assert.equal(resolveWorkAreaRange({ inMs: null, outMs: null, durationMs: 5000, fps: 30 }), null);
  assert.deepEqual(resolvePlaybackLoopBounds({ inMs: null, outMs: null, durationMs: 5000, fps: 30 }), {
    startMs: 0,
    endMs: 5000,
    isCustomWorkArea: false
  });

  // Reverse in > out swaps cleanly
  assert.deepEqual(normalizeWorkArea({ inMs: 5000, outMs: 2000 }, { durationMs: 10_000, fps: 30 }), {
    inMs: 2000,
    outMs: 5000
  });
  assert.deepEqual(resolvePlaybackLoopBounds({ inMs: 5000, outMs: 2000, durationMs: 10_000, fps: 30 }), {
    startMs: 2000,
    endMs: 5000,
    isCustomWorkArea: true
  });

  // Ultra-short range (< 100ms) clamps to at least MIN_WORK_AREA_DURATION_MS
  assert.deepEqual(normalizeWorkArea({ inMs: 1000, outMs: 1040 }, { durationMs: 10_000, fps: 30 }), {
    inMs: 1000,
    outMs: 1000 + MIN_WORK_AREA_DURATION_MS
  });
  assert.deepEqual(normalizeWorkArea({ inMs: 9980, outMs: 10_000 }, { durationMs: 10_000, fps: 30 }), {
    inMs: 10_000 - MIN_WORK_AREA_DURATION_MS,
    outMs: 10_000
  });

  // Low FPS (1fps -> frame duration 1000ms) enforces frame-aware minimum span
  assert.deepEqual(normalizeWorkArea({ inMs: 2000, outMs: 2200 }, { durationMs: 10_000, fps: 1 }), {
    inMs: 2000,
    outMs: 3000
  });

  // One-sided In / Out bounds
  assert.deepEqual(resolvePlaybackLoopBounds({ inMs: 1500, outMs: null, durationMs: 5000, fps: 30 }), {
    startMs: 1500,
    endMs: 5000,
    isCustomWorkArea: true
  });
  assert.deepEqual(resolvePlaybackLoopBounds({ inMs: null, outMs: 3000, durationMs: 5000, fps: 30 }), {
    startMs: 0,
    endMs: 3000,
    isCustomWorkArea: true
  });

  // Incremental I / O setters swap on cross and preserve opposite bound
  const step1 = setWorkAreaInPoint({ inMs: null, outMs: 3000 }, 5000, { durationMs: 10_000, fps: 30 });
  assert.deepEqual(step1, { inMs: 3000, outMs: 5000 });
  const step2 = setWorkAreaOutPoint({ inMs: 2000, outMs: null }, 500, { durationMs: 10_000, fps: 30 });
  assert.deepEqual(step2, { inMs: 500, outMs: 2000 });
  const step3 = setWorkAreaInPoint({ inMs: 1000, outMs: 3000 }, 2960, { durationMs: 10_000, fps: 30 });
  assert.deepEqual(step3, { inMs: 2900, outMs: 3000 });

  // Half-open [startMs, endMs) membership
  const bounds = { startMs: 1000, endMs: 3000, isCustomWorkArea: true };
  assert.equal(isTimeWithinPlaybackLoop(999.9, bounds), false);
  assert.equal(isTimeWithinPlaybackLoop(1000, bounds), true);
  assert.equal(isTimeWithinPlaybackLoop(2999.9, bounds), true);
  assert.equal(isTimeWithinPlaybackLoop(3000, bounds), false);
});

test("useTimelineStore loop & work area stay pure runtime (no history pollution) and reset across group navigation and project load", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  (globalThis as { window?: unknown }).window = {
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    }
  };
  (globalThis as { document?: unknown }).document = {
    activeElement: null
  };
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class MockHTMLElement {};

  try {
    setActivePinia(createPinia());
    const assets = useAssetsStore();
    const danmu = useDanmuStore();
    const timeline = useTimelineStore();

    assets.upsertAsset({
      id: "res_1",
      type: "text",
      binId: null,
      danmu: { id: "res_1", type: "text", content: "hi" }
    });

    const childTrack: TimelineTrack = {
      id: "gtrack_1",
      name: "Group Child",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [
        {
          kind: "resource",
          id: "clip_inner",
          resourceId: "res_1",
          trackId: "gtrack_1",
          startTime: 0,
          duration: 2000,
          keyframes: []
        }
      ]
    };
    const groupClip: TimelineGroupClip = {
      kind: "group",
      id: "group_1",
      trackId: "track_1",
      name: "G1",
      startTime: 2000,
      duration: 2000,
      tracks: [childTrack]
    };
    timeline.loadTimeline([
      {
        id: "track_1",
        name: "Track 1",
        type: "danmu",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "clip_root",
            resourceId: "res_1",
            trackId: "track_1",
            startTime: 0,
            duration: 6000,
            keyframes: []
          },
          groupClip
        ]
      }
    ]);
    danmu.select("res_1");

    const isHydrating = ref(true);
    const { unmount } = mountComposable(() => useProjectHistory(isHydrating, "proj_loop"));
    isHydrating.value = false;
    await nextTick();

    // First make one real undoable edit (duration 6000 -> 7000)
    timeline.updateClip("clip_root", { duration: 7000 });
    await nextTick();

    timeline.setCurrentTime(1000);
    timeline.setWorkAreaIn();
    timeline.setCurrentTime(3000);
    timeline.setWorkAreaOut();
    timeline.toggleLoop();
    assert.equal(timeline.playbackRate, 1);
    timeline.setPlaybackRate(2);
    assert.equal("playbackRate" in timeline.getTimelineSettings(), false);

    assert.equal(timeline.loopEnabled, true);
    assert.deepEqual(timeline.workArea, { startMs: 1000, endMs: 3000 });
    assert.deepEqual(timeline.playbackLoopBounds, {
      startMs: 1000,
      endMs: 3000,
      isCustomWorkArea: true
    });

    await nextTick();
    // A single Ctrl+Z must directly undo the clip duration edit (no loop/workArea entries on stack)
    for (const fn of [...(listeners.get("keydown") ?? [])]) {
      await fn({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: () => {}
      });
    }
    await nextTick();
    const rootClip = timeline.rootTracks[0]!.clips.find(clip => clip.id === "clip_root");
    assert.equal(rootClip?.duration, 6000, "Loop and work area changes must not push undo history entries");

    // Entering a group clears work area to avoid cross-level out-of-bounds, keeping loopEnabled
    timeline.enterGroup("group_1");
    assert.equal(timeline.playbackRate, 2, "undo and group navigation retain session speed");
    assert.equal(timeline.workArea, null);
    assert.equal(timeline.loopEnabled, true);
    assert.deepEqual(timeline.playbackLoopBounds, {
      startMs: 0,
      endMs: 2000,
      isCustomWorkArea: false
    });

    // Setting work area inside group and leaving group resets work area
    timeline.setWorkArea(200, 1200);
    assert.deepEqual(timeline.workArea, { startMs: 200, endMs: 1200 });
    timeline.leaveGroup();
    assert.equal(timeline.workArea, null);

    // Loading a new timeline resets both work area and loopEnabled
    timeline.setWorkArea(1000, 3000);
    timeline.loadTimeline([]);
    assert.equal(timeline.playbackRate, 1);
    assert.equal(timeline.workArea, null);
    assert.equal(timeline.loopEnabled, false);
    assert.equal(timeline.playbackLoopBounds, null);

    unmount();
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement;
  }
});

test("audio scheduling clips to half-open [in, out) on 1-3s loop and reschedules unclipped when loop is disabled mid-playback", async () => {
  const env = installAudioContextEnv({
    "blob:bgm": 20,
    "blob:sfx": 5
  });

  try {
    setActivePinia(createPinia());
    const audioStore = useAudioStore();
    const timeline = useTimelineStore();
    const engine = new AudioEngine();

    audioStore.add({
      id: "audio_bgm",
      type: "audio-file",
      name: "bgm.wav",
      url: "blob:bgm",
      duration: 20_000
    });
    audioStore.add({
      id: "audio_sfx",
      type: "audio-file",
      name: "sfx.wav",
      url: "blob:sfx",
      duration: 5_000
    });

    // Track 1: 0-10s with sourceInMs = 5000; Track 2: 3-4s SFX
    const tracks: TimelineTrack[] = [
      {
        id: "t_bgm",
        name: "BGM",
        type: "audio",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "clip_bgm",
            resourceId: "audio_bgm",
            trackId: "t_bgm",
            startTime: 0,
            duration: 10_000,
            sourceInMs: 5000,
            params: { volume: 0, muted: false }
          }
        ]
      },
      {
        id: "t_sfx",
        name: "SFX",
        type: "audio",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "clip_sfx",
            resourceId: "audio_sfx",
            trackId: "t_sfx",
            startTime: 3000,
            duration: 1000,
            sourceInMs: 0,
            params: { volume: 0, muted: false }
          }
        ]
      }
    ];
    timeline.loadTimeline(tracks);
    timeline.setWorkArea(1000, 3000);
    timeline.setLoopEnabled(true);

    // Pure calculation check at t=1000 for [1000, 3000)
    assert.deepEqual(
      computeAudioClipSchedule({
        clipStartMs: 0,
        clipDurationMs: 10_000,
        sourceInMs: 5000,
        bufferDurationSec: 20,
        playbackTimeMs: 1000,
        audioContextTimeSec: 10,
        windowEndMs: 3000
      }),
      { whenSec: 10, offsetSec: 6, durationSec: 2 }
    );
    assert.equal(
      computeAudioClipSchedule({
        clipStartMs: 3000,
        clipDurationMs: 1000,
        sourceInMs: 0,
        bufferDurationSec: 5,
        playbackTimeMs: 1000,
        audioContextTimeSec: 10,
        windowEndMs: 3000
      }),
      null
    );

    // Real AudioEngine check: loop 1-3s starting at 1000ms
    let active = true;
    let simulatedClockMs = 1000;
    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: timeline.tracks,
      audioResources: audioStore.audioResources,
      startTimeMs: 1000,
      windowEndMs: timeline.playbackLoopBounds?.endMs ?? null,
      isStillActive: () => active,
      isClipMuted: clip => timeline.isClipMuted(clip),
      getEffectiveVolume: clip => timeline.getEffectiveVolume(clip),
      getCurrentTimeMs: () => simulatedClockMs
    });
    // Wait a microtask turn for loadAudioBuffer promises to settle
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal(env.scheduledStarts.length, 1, "SFX starting exactly at 3s must not be scheduled in [1s, 3s)");
    assert.deepEqual(env.scheduledStarts[0], {
      url: "blob:bgm",
      when: 10,
      offset: 6,
      duration: 2,
      gain: 1
    });

    // Mid-playback at 2000ms: disable loop -> reschedule unclipped from 2000ms
    env.scheduledStarts.length = 0;
    simulatedClockMs = 2000;
    timeline.setLoopEnabled(false);

    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: timeline.tracks,
      audioResources: audioStore.audioResources,
      startTimeMs: 2000,
      windowEndMs: timeline.playbackLoopBounds?.endMs ?? null,
      isStillActive: () => active,
      isClipMuted: clip => timeline.isClipMuted(clip),
      getEffectiveVolume: clip => timeline.getEffectiveVolume(clip),
      getCurrentTimeMs: () => simulatedClockMs
    });
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.ok(env.stoppedUrls.includes("blob:bgm"), "Previous clipped BGM source must be stopped on reschedule");
    assert.equal(env.scheduledStarts.length, 2, "Both BGM continuation and 3s SFX must schedule once loop is disabled");
    const bgmResume = env.scheduledStarts.find(entry => entry.url === "blob:bgm");
    const sfxResume = env.scheduledStarts.find(entry => entry.url === "blob:sfx");
    assert.deepEqual(bgmResume, {
      url: "blob:bgm",
      when: 10,
      offset: 7,
      duration: 8,
      gain: 1
    });
    assert.deepEqual(sfxResume, {
      url: "blob:sfx",
      when: 11,
      offset: 0,
      duration: 1,
      gain: 1
    });

    // Disabling a clip must silence it without changing its stored volume or source offset.
    const bgmClip = timeline.tracks[0]!.clips[0]!;
    bgmClip.disabled = true;
    env.scheduledStarts.length = 0;
    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: timeline.tracks,
      audioResources: audioStore.audioResources,
      startTimeMs: 2000,
      windowEndMs: null,
      isStillActive: () => true,
      isClipMuted: clip => timeline.isClipMuted(clip),
      getEffectiveVolume: clip => timeline.getEffectiveVolume(clip),
      getCurrentTimeMs: () => 2000
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(env.scheduledStarts.length, 1, "Only the enabled SFX clip should be scheduled");
    assert.equal(env.scheduledStarts[0]?.url, "blob:sfx");
    assert.equal(bgmClip.sourceInMs, 5000);
    assert.equal(bgmClip.params?.volume, 0);

    active = false;
    engine.dispose();
  } finally {
    env.restore();
  }
});

test("scheduleAudioPlayback respects Audio Solo and Mute together with loop bounds", async () => {
  const env = installAudioContextEnv({ "blob:bgm": 10, "blob:vocal": 10 });
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const audioStore = useAudioStore();
  const engine = new AudioEngine();

  try {
    audioStore.add({
      id: "audio_bgm",
      type: "audio-file",
      name: "bgm.wav",
      url: "blob:bgm",
      duration: 10_000,
      size: 128
    });
    audioStore.add({
      id: "audio_vocal",
      type: "audio-file",
      name: "vocal.wav",
      url: "blob:vocal",
      duration: 10_000,
      size: 128
    });

    const tracks: TimelineTrack[] = [
      {
        id: "t_bgm",
        name: "BGM",
        type: "audio",
        visible: true,
        muted: false,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "clip_bgm",
            resourceId: "audio_bgm",
            trackId: "t_bgm",
            startTime: 0,
            duration: 5000,
            sourceInMs: 0,
            params: { volume: 0, muted: false }
          }
        ]
      },
      {
        id: "t_vocal",
        name: "Vocal",
        type: "audio",
        visible: true,
        muted: false,
        solo: true,
        locked: false,
        clips: [
          {
            kind: "resource",
            id: "clip_vocal",
            resourceId: "audio_vocal",
            trackId: "t_vocal",
            startTime: 0,
            duration: 5000,
            sourceInMs: 0,
            params: { volume: 0, muted: false }
          }
        ]
      }
    ];
    timeline.loadTimeline(tracks);
    timeline.setWorkArea(1000, 3000);
    timeline.setLoopEnabled(true);

    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: timeline.tracks,
      audioResources: audioStore.audioResources,
      startTimeMs: 1000,
      windowEndMs: timeline.playbackLoopBounds?.endMs ?? null,
      isStillActive: () => true,
      isClipMuted: (clip) => timeline.isClipMuted(clip),
      getEffectiveVolume: (clip) => timeline.getEffectiveVolume(clip),
      getCurrentTimeMs: () => 1000
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(env.scheduledStarts.length, 1, "Only soloed audio track should be scheduled");
    assert.equal(env.scheduledStarts[0]?.url, "blob:vocal");
    assert.equal(env.scheduledStarts[0]?.duration, 2);

    // Muting the soloed track silences everything (neither solo+muted nor non-solo should play)
    env.scheduledStarts.length = 0;
    timeline.toggleTrackMute("t_vocal");
    await scheduleAudioPlayback({
      audioEngine: engine,
      tracks: timeline.tracks,
      audioResources: audioStore.audioResources,
      startTimeMs: 1000,
      windowEndMs: timeline.playbackLoopBounds?.endMs ?? null,
      isStillActive: () => true,
      isClipMuted: (clip) => timeline.isClipMuted(clip),
      getEffectiveVolume: (clip) => timeline.getEffectiveVolume(clip),
      getCurrentTimeMs: () => 1000
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(env.scheduledStarts.length, 0, "Muted solo track must not schedule and must keep non-solo tracks muted");

    engine.dispose();
  } finally {
    env.restore();
  }
});
