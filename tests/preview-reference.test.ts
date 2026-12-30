import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import {
  classifyPreviewReferenceFile,
  clampPreviewReferenceOpacity,
  computePreviewReferenceVideoTimeSec,
  normalizePreviewReferenceOffsetMs,
  PREVIEW_REFERENCE_DEFAULT_OPACITY,
  resolvePreviewReferenceVideoSync
} from "../src/core/previewReference";
import { usePreviewReference, type PreviewReferenceVideoElement } from "../src/composables/usePreviewReference";

const setupStore = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "hello" } });
  return { timeline: useTimelineStore() };
};

const track = (id: string, clips: TimelineClip[] = []): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips
});

const textClip = (id: string, trackId: string, startTime: number, duration = 2000): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "text",
  trackId,
  startTime,
  duration,
  keyframes: []
});

const groupClip = (id: string, trackId: string, startTime: number, tracks: TimelineTrack[]): TimelineGroupClip => ({
  kind: "group",
  id,
  trackId,
  startTime,
  duration: 2000,
  tracks
});

function createMockVideoElement(durationSec = 20): PreviewReferenceVideoElement & {
  currentTimeWrites: number[];
  playCalls: number;
  pauseCalls: number;
} {
  let time = 0;
  const currentTimeWrites: number[] = [];
  const video = {
    readyState: 1,
    duration: durationSec,
    playbackRate: 1,
    paused: true,
    muted: false,
    currentTimeWrites,
    playCalls: 0,
    pauseCalls: 0,
    get currentTime() {
      return time;
    },
    set currentTime(value: number) {
      time = value;
      currentTimeWrites.push(value);
    },
    play() {
      video.playCalls += 1;
      video.paused = false;
      return Promise.resolve();
    },
    pause() {
      video.pauseCalls += 1;
      video.paused = true;
    }
  };
  return video;
}

test("classifyPreviewReferenceFile detects images, videos, and rejects unsupported types", () => {
  assert.equal(classifyPreviewReferenceFile({ type: "video/mp4", name: "ref.mp4" }), "video");
  assert.equal(classifyPreviewReferenceFile({ type: "image/png", name: "ref.png" }), "image");
  assert.equal(classifyPreviewReferenceFile({ type: "", name: "clip.WEBM" }), "video");
  assert.equal(classifyPreviewReferenceFile({ type: "", name: "frame.webp" }), "image");
  assert.equal(classifyPreviewReferenceFile({ type: "audio/mpeg", name: "bgm.mp3" }), null);
  assert.equal(classifyPreviewReferenceFile({ type: "text/plain", name: "notes.txt" }), null);
});

test("opacity clamping, offset normalization, and video time computation handle boundaries", () => {
  assert.equal(PREVIEW_REFERENCE_DEFAULT_OPACITY, 100);
  assert.equal(clampPreviewReferenceOpacity(-10), 0);
  assert.equal(clampPreviewReferenceOpacity(42.6), 43);
  assert.equal(clampPreviewReferenceOpacity(150), 100);
  assert.equal(clampPreviewReferenceOpacity(Number.NaN), 100);

  assert.equal(normalizePreviewReferenceOffsetMs(Number.NaN), 0);
  assert.equal(normalizePreviewReferenceOffsetMs(-125.4), -125);

  assert.equal(computePreviewReferenceVideoTimeSec({ rootTimeMs: 1000, offsetMs: -2500, durationSec: 10 }), 0);
  assert.equal(computePreviewReferenceVideoTimeSec({ rootTimeMs: 15000, offsetMs: 0, durationSec: 8.5 }), 8.5);
  assert.equal(computePreviewReferenceVideoTimeSec({ rootTimeMs: 7033.3, offsetMs: 0, durationSec: 20 }), 7.0333);
});

test("resolvePreviewReferenceVideoSync skips per-frame seeks during publishingClock and resyncs on jumps", () => {
  // Normal playback frame tick under publishingClock must not rewrite currentTime
  assert.deepEqual(
    resolvePreviewReferenceVideoSync({
      rootTimeMs: 1016.7,
      offsetMs: 0,
      durationSec: 20,
      isPlaying: true,
      sceneMode: false,
      publishingClock: true,
      previousSyncedRootWithOffsetMs: 1000,
      videoPaused: false
    }),
    { shouldSeek: false, targetTimeSec: 1.0167, playback: "keep" }
  );

  // Backward jump (e.g. loop-back) even if publishingClock were true must resync and play
  assert.deepEqual(
    resolvePreviewReferenceVideoSync({
      rootTimeMs: 1000,
      offsetMs: 0,
      durationSec: 20,
      isPlaying: true,
      sceneMode: false,
      publishingClock: true,
      previousSyncedRootWithOffsetMs: 5000,
      videoPaused: false
    }),
    { shouldSeek: true, targetTimeSec: 1, playback: "play" }
  );

  // Active seek during playback (publishingClock === false) resyncs and plays
  assert.deepEqual(
    resolvePreviewReferenceVideoSync({
      rootTimeMs: 3000,
      offsetMs: 500,
      durationSec: 20,
      isPlaying: true,
      sceneMode: false,
      publishingClock: false,
      previousSyncedRootWithOffsetMs: 1000,
      videoPaused: false
    }),
    { shouldSeek: true, targetTimeSec: 3.5, playback: "play" }
  );

  // Shorter reference video freezes on last frame without looping
  assert.deepEqual(
    resolvePreviewReferenceVideoSync({
      rootTimeMs: 12000,
      offsetMs: 0,
      durationSec: 8,
      isPlaying: true,
      sceneMode: false,
      publishingClock: false,
      previousSyncedRootWithOffsetMs: 7000,
      videoPaused: false
    }),
    { shouldSeek: true, targetTimeSec: 8, playback: "pause" }
  );

  // 3D scene mode always pauses reference playback
  assert.deepEqual(
    resolvePreviewReferenceVideoSync({
      rootTimeMs: 2000,
      offsetMs: 0,
      durationSec: 20,
      isPlaying: true,
      sceneMode: true,
      publishingClock: false
    }),
    { shouldSeek: false, targetTimeSec: 2, playback: "pause" }
  );
});

test("paused group switch with unchanged local currentTime=0 jumps reference video and steps 1 frame accurately", () => {
  const { timeline } = setupStore();
  timeline.loadTimeline([
    track("t1", [
      groupClip("gA", "t1", 2000, [track("gA_t1", [textClip("cA", "gA_t1", 0)])]),
      groupClip("gB", "t1", 7000, [track("gB_t1", [textClip("cB", "gB_t1", 0)])])
    ])
  ]);
  timeline.setFps(30);

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let publishingClock = false;
  const sceneMode = ref(false);
  const mockVideo = createMockVideoElement(30);

  const scope = effectScope();
  const refCtrl = scope.run(() =>
    usePreviewReference({
      timelineStore: timeline,
      sceneMode,
      isPublishingClock: () => publishingClock,
      createObjectUrl: () => {
        const url = `blob:ref-${createdUrls.length + 1}`;
        createdUrls.push(url);
        return url;
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url);
      }
    })
  )!;

  assert.equal(refCtrl.backdropMode.value, "black");
  assert.equal(refCtrl.referenceMuted.value, true);

  assert.equal(refCtrl.setReferenceFile({ type: "video/mp4", name: "demo.mp4" } as File), true);
  refCtrl.referenceVideoRef.value = mockVideo;
  refCtrl.handleReferenceVideoLoadedMetadata();
  assert.equal(mockVideo.muted, true);
  assert.equal(mockVideo.currentTime, 0);

  // Enter Group A (startTime = 2000ms), local currentTime remains 0
  timeline.enterGroup("gA");
  assert.equal(timeline.currentTime, 0);
  assert.equal(timeline.activeGroupOffsetMs, 2000);
  assert.equal(mockVideo.currentTime, 2);

  // Locate clip inside Group B (startTime = 7000ms): local currentTime is STILL 0!
  assert.equal(timeline.locateAndSelectClip("cB"), true);
  assert.equal(timeline.currentTime, 0);
  assert.equal(timeline.activeGroupOffsetMs, 7000);
  assert.equal(mockVideo.currentTime, 7);

  // Step 1 frame at 30 fps -> 7.0333s
  timeline.stepFrames(1);
  assert.equal(mockVideo.currentTime, 7.0333);

  scope.stop();
  assert.deepEqual(revokedUrls, ["blob:ref-1"]);
});

test("master mute survives metadata, seeking and clock updates without changing the video's own mute", t => {
  const { timeline } = setupStore();
  timeline.loadTimeline([track("t", [textClip("c", "t", 0, 5000)])]);
  const scope = effectScope();
  t.after(() => scope.stop());
  const masterMuted = ref(true);
  const ctrl = scope.run(() => usePreviewReference({
    timelineStore: timeline, sceneMode: ref(false), masterMuted,
    isPublishingClock: () => true, createObjectUrl: () => "blob:video", revokeObjectUrl: () => {}
  }))!;
  ctrl.setReferenceFile({ type: "video/webm", name: "v.webm" } as File);
  const video = createMockVideoElement(10);
  ctrl.referenceVideoRef.value = video;
  ctrl.setReferenceMuted(false);
  ctrl.handleReferenceVideoLoadedMetadata();
  assert.equal(video.muted, true);
  timeline.isPlaying = true;
  timeline.setCurrentTime(500);
  ctrl.syncReferenceVideoNow(true);
  assert.equal(video.muted, true);
  masterMuted.value = false;
  assert.equal(video.muted, false);
  ctrl.setReferenceMuted(true);
  masterMuted.value = true;
  masterMuted.value = false;
  assert.equal(video.muted, true);
});

test("playback uses publishingClock without per-frame currentTime writes, resyncs on loop-back, and revokes URLs", () => {
  const { timeline } = setupStore();
  timeline.loadTimeline([track("t1", [textClip("c1", "t1", 0, 10000)])]);

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let publishingClock = false;
  const sceneMode = ref(false);
  const mockVideo = createMockVideoElement(5);

  const scope = effectScope();
  const refCtrl = scope.run(() =>
    usePreviewReference({
      timelineStore: timeline,
      sceneMode,
      isPublishingClock: () => publishingClock,
      createObjectUrl: () => {
        const url = `blob:ref-${createdUrls.length + 1}`;
        createdUrls.push(url);
        return url;
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url);
      }
    })
  )!;

  refCtrl.setReferenceFile({ type: "video/webm", name: "a.webm" } as File);
  timeline.playbackRate = 0.5;
  refCtrl.referenceVideoRef.value = mockVideo;
  refCtrl.handleReferenceVideoLoadedMetadata();
  assert.equal(mockVideo.playbackRate, 0.5);

  // Start playback at t=1000ms
  timeline.setCurrentTime(1000);
  const writesBeforePlay = mockVideo.currentTimeWrites.length;
  timeline.isPlaying = true;
  assert.equal(mockVideo.playbackRate, 0.5);
  assert.equal(mockVideo.paused, false);
  assert.equal(mockVideo.currentTime, 1);
  assert.equal(mockVideo.currentTimeWrites.length, writesBeforePlay + 1);

  // Simulate normal 60fps clock ticks under publishingClock: must NOT rewrite video.currentTime
  const writesAfterPlayStart = mockVideo.currentTimeWrites.length;
  publishingClock = true;
  timeline.setCurrentTime(1016.7);
  timeline.setCurrentTime(1033.3);
  timeline.setCurrentTime(1050);
  publishingClock = false;
  assert.equal(mockVideo.currentTimeWrites.length, writesAfterPlayStart);

  timeline.playbackRate = 2;
  assert.equal(mockVideo.playbackRate, 2);
  assert.equal(mockVideo.currentTime, 1.05);
  assert.equal(mockVideo.currentTimeWrites.length, writesAfterPlayStart + 1);
  assert.equal(mockVideo.playCalls, 1);

  // Simulate active seek / loop-back (outside publishingClock): MUST resync video.currentTime
  timeline.setCurrentTime(500);
  assert.equal(mockVideo.currentTime, 0.5);
  assert.equal(mockVideo.playbackRate, 2);
  assert.equal(mockVideo.paused, false);

  // Shorter video freezes at end without looping when timeline advances past 5000ms
  publishingClock = true;
  timeline.setCurrentTime(6500);
  publishingClock = false;
  assert.equal(mockVideo.paused, true);

  // Loop back from 6500ms -> 1000ms via seekTimeline-style jump resumes playback at 1s
  timeline.setCurrentTime(1000);
  assert.equal(mockVideo.currentTime, 1);
  assert.equal(mockVideo.paused, false);

  // Entering 3D scene mode pauses video; exiting resyncs
  sceneMode.value = true;
  assert.equal(mockVideo.paused, true);
  timeline.isPlaying = false;
  timeline.setCurrentTime(2500);
  sceneMode.value = false;
  assert.equal(mockVideo.currentTime, 2.5);
  assert.equal(mockVideo.paused, true);

  // Replacing with image revokes previous video URL
  assert.equal(refCtrl.setReferenceFile({ type: "image/png", name: "bg.png" } as File), true);
  assert.deepEqual(revokedUrls, ["blob:ref-1"]);

  // Clear revokes image URL and resets offset
  refCtrl.setReferenceOffsetMs(450);
  assert.equal(refCtrl.referenceOffsetMs.value, 450);
  refCtrl.clearReferenceMedia();
  assert.deepEqual(revokedUrls, ["blob:ref-1", "blob:ref-2"]);
  assert.equal(refCtrl.referenceMedia.value, null);
  assert.equal(refCtrl.referenceOffsetMs.value, 0);

  // Backdrop mode switches cleanly
  refCtrl.setBackdropMode("checkerboard");
  assert.equal(refCtrl.backdropMode.value, "checkerboard");

  scope.stop();
});
