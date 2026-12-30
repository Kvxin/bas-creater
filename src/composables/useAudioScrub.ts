import { computed, watch } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { computeAudioScrubGrains } from "@/core/audioScrub";
import { getFrameDurationMs } from "@/core/timeline";
import { useAudioStore } from "@/stores/audio";
import { useTimelineStore } from "@/stores/timeline";
import { getAudioEngine } from "@/utils/audio/audio-engine";

export const useAudioScrub = createSharedComposable(() => {
  const audio = useAudioStore();
  const timeline = useTimelineStore();
  const engine = getAudioEngine();
  const resources = computed(() => audio.audioResources.filter(item => item.url));
  let lastTime = -Infinity;
  let lastAt = -Infinity;

  function sourcesAt(targetTimeMs: number, grainDurationMs = 55) {
    const grains = computeAudioScrubGrains({
      rootTracks: timeline.rootTracks,
      targetTimeMs,
      bufferDurationSecByResourceId: new Map(resources.value.map(item =>
        [item.id, engine.cachedDurationSec(item.url) ?? (item.duration ?? Number.MAX_SAFE_INTEGER) / 1000]
      )),
      grainDurationMs,
      isClipMuted: timeline.isClipMuted,
      getEffectiveVolume: timeline.getEffectiveVolume
    });
    return grains.map(grain => ({ ...grain, url: audio.resourceMap.get(grain.resourceId)!.url }));
  }

  // 在用户打开开关时仅预热当前位置命中的资源；预热没有发声回调。
  watch(() => audio.scrubEnabled, enabled => {
    lastAt = lastTime = -Infinity;
    if (!enabled || timeline.isPlaying) return;
    for (const { url } of sourcesAt(timeline.activeGroupOffsetMs + timeline.currentTime)) {
      if (!engine.hasCachedBuffer(url)) void engine.loadAudioBuffer(url).catch(() => {});
    }
  });

  function triggerAudioScrub(mode: "drag" | "jump" | "frame") {
    if (!audio.scrubEnabled || timeline.isPlaying || !resources.value.length) return;
    const targetTimeMs = timeline.activeGroupOffsetMs + timeline.currentTime;
    if (mode !== "frame") {
      const now = performance.now();
      if (now - lastAt < 45 || Math.abs(targetTimeMs - lastTime) < 10) return;
      lastAt = now;
      lastTime = targetTimeMs;
    }
    const sources = sourcesAt(targetTimeMs, mode === "frame" ? Math.min(80, Math.max(35, getFrameDurationMs(timeline.fps))) : 55);
    void engine.playScrubGrains(sources, () => audio.scrubEnabled && !timeline.isPlaying &&
      timeline.activeGroupOffsetMs + timeline.currentTime === targetTimeMs
    ).catch(() => { /* 暂时无法解码或恢复音频时仍允许静音定位。 */ });
  }

  function stopScrub() {
    lastAt = lastTime = -Infinity;
    engine.stopScrub();
  }
  return { triggerAudioScrub, stopScrub };
});
