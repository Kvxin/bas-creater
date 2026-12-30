import { computed, getCurrentScope, onScopeDispose, ref, watch, type Ref } from "vue";
import { normalizePlaybackRate } from "@/core/timeline";
import {
  PREVIEW_REFERENCE_DEFAULT_OPACITY,
  clampPreviewReferenceOpacity,
  classifyPreviewReferenceFile,
  normalizePreviewReferenceOffsetMs,
  resolvePreviewReferenceVideoSync,
  type PreviewBackdropMode,
  type PreviewReferenceMedia
} from "@/core/previewReference";

export interface PreviewReferenceVideoElement {
  readyState: number;
  duration: number;
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  muted: boolean;
  play(): Promise<void> | void;
  pause(): void;
}

export interface PreviewReferenceTimelineLike {
  readonly currentTime: number;
  readonly activeGroupOffsetMs: number;
  readonly isPlaying: boolean;
  readonly playbackRate: number;
}

export interface UsePreviewReferenceOptions {
  timelineStore: PreviewReferenceTimelineLike;
  sceneMode: Ref<boolean>;
  masterMuted?: Readonly<Ref<boolean>>;
  isPublishingClock: () => boolean;
  createObjectUrl?: (file: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

const HAVE_METADATA = 1;

export function usePreviewReference(options: UsePreviewReferenceOptions) {
  const createObjectUrl = options.createObjectUrl ?? ((file: Blob) => URL.createObjectURL(file));
  const revokeObjectUrl = options.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

  const backdropMode = ref<PreviewBackdropMode>("black");
  const referenceMedia = ref<PreviewReferenceMedia | null>(null);
  const referenceOpacity = ref(PREVIEW_REFERENCE_DEFAULT_OPACITY);
  const referenceOffsetMs = ref(0);
  const referenceMuted = ref(true);
  const videoMuted = computed(() => referenceMuted.value || Boolean(options.masterMuted?.value));
  const referenceVideoRef = ref<PreviewReferenceVideoElement | null>(null);

  let lastObservedRootWithOffsetMs: number | null = null;
  let disposed = false;

  const rootReferenceTimeMs = computed(
    () => options.timelineStore.activeGroupOffsetMs + options.timelineStore.currentTime + referenceOffsetMs.value
  );

  const applyVideoSync = (syncOptions: {
    forceSeek?: boolean;
    publishingClock?: boolean;
    previousObservedMs?: number | null;
  } = {}) => {
    const media = referenceMedia.value;
    const video = referenceVideoRef.value;
    if (!media || media.kind !== "video" || !video) return;

    if (video.muted !== videoMuted.value) video.muted = videoMuted.value;
    const rate = normalizePlaybackRate(options.timelineStore.playbackRate);
    if (video.playbackRate !== rate) video.playbackRate = rate;
    const rootTimeMs = options.timelineStore.activeGroupOffsetMs + options.timelineStore.currentTime;
    const isPlaying = options.timelineStore.isPlaying;
    const inSceneMode = options.sceneMode.value;

    const action = resolvePreviewReferenceVideoSync({
      rootTimeMs,
      offsetMs: referenceOffsetMs.value,
      durationSec: video.duration,
      isPlaying,
      sceneMode: inSceneMode,
      publishingClock: Boolean(syncOptions.publishingClock),
      previousSyncedRootWithOffsetMs: syncOptions.previousObservedMs,
      videoPaused: video.paused
    });

    const shouldSeek = (action.shouldSeek || Boolean(syncOptions.forceSeek)) && !inSceneMode;
    if (shouldSeek && video.readyState >= HAVE_METADATA) {
      video.currentTime = action.targetTimeSec;
    }

    if (action.playback === "pause") {
      if (!video.paused) video.pause();
      return;
    }
    if (action.playback === "play") {
      if (video.paused && video.readyState >= HAVE_METADATA) {
        void Promise.resolve(video.play()).catch(() => {});
      }
    }
  };

  const setBackdropMode = (mode: PreviewBackdropMode) => {
    backdropMode.value = mode;
  };

  const setReferenceOpacity = (value: number) => {
    referenceOpacity.value = clampPreviewReferenceOpacity(value);
  };

  const setReferenceOffsetMs = (value: number) => {
    referenceOffsetMs.value = normalizePreviewReferenceOffsetMs(value);
  };

  const setReferenceMuted = (muted: boolean) => {
    referenceMuted.value = Boolean(muted);
  };

  const revokeCurrentMediaUrl = () => {
    const current = referenceMedia.value;
    if (referenceVideoRef.value && !referenceVideoRef.value.paused) {
      referenceVideoRef.value.pause();
    }
    referenceMedia.value = null;
    lastObservedRootWithOffsetMs = null;
    if (current) {
      revokeObjectUrl(current.url);
    }
  };

  const setReferenceFile = (file: File): boolean => {
    if (disposed) return false;
    const kind = classifyPreviewReferenceFile(file);
    if (!kind) return false;
    const nextUrl = createObjectUrl(file);
    revokeCurrentMediaUrl();
    referenceOffsetMs.value = 0;
    referenceMedia.value = {
      kind,
      url: nextUrl,
      name: file.name || kind
    };
    return true;
  };

  const clearReferenceMedia = () => {
    revokeCurrentMediaUrl();
    referenceOffsetMs.value = 0;
  };

  const handleReferenceVideoLoadedMetadata = () => {
    const video = referenceVideoRef.value;
    if (!video) return;
    lastObservedRootWithOffsetMs = rootReferenceTimeMs.value;
    applyVideoSync({ forceSeek: true, publishingClock: false });
  };

  const syncReferenceVideoNow = (forceSeek = false) => {
    lastObservedRootWithOffsetMs = rootReferenceTimeMs.value;
    applyVideoSync({ forceSeek, publishingClock: false });
  };

  watch(
    rootReferenceTimeMs,
    (nextMs, prevMs) => {
      const previousObservedMs = lastObservedRootWithOffsetMs ?? prevMs ?? null;
      lastObservedRootWithOffsetMs = nextMs;
      applyVideoSync({
        publishingClock: options.isPublishingClock(),
        previousObservedMs
      });
    },
    { flush: "sync" }
  );

  watch(
    [() => options.timelineStore.isPlaying, () => options.timelineStore.playbackRate],
    () => syncReferenceVideoNow(true),
    { flush: "sync" }
  );

  watch(
    options.sceneMode,
    (inScene) => {
      if (inScene) {
        applyVideoSync({ forceSeek: false, publishingClock: false });
      } else {
        lastObservedRootWithOffsetMs = rootReferenceTimeMs.value;
        applyVideoSync({ forceSeek: true, publishingClock: false });
      }
    },
    { flush: "sync" }
  );

  watch(
    videoMuted,
    (muted) => {
      if (referenceVideoRef.value) {
        referenceVideoRef.value.muted = muted;
      }
    },
    { flush: "sync" }
  );

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearReferenceMedia();
  };

  if (getCurrentScope()) {
    onScopeDispose(dispose);
  }

  return {
    backdropMode,
    referenceMedia,
    referenceOpacity,
    referenceOffsetMs,
    referenceMuted,
    videoMuted,
    referenceVideoRef,
    rootReferenceTimeMs,
    setBackdropMode,
    setReferenceFile,
    setReferenceOpacity,
    setReferenceOffsetMs,
    setReferenceMuted,
    clearReferenceMedia,
    handleReferenceVideoLoadedMetadata,
    syncReferenceVideoNow,
    dispose
  };
}
