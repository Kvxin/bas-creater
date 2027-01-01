import { onBeforeUnmount, ref, watch } from "vue";
import { useAudioStore } from "@/stores/audio";
import { useTimelineStore } from "@/stores/timeline";
import type { AudioResource } from "@/types/resource";

export function useResourceAudition() {
  const audio = useAudioStore();
  const timeline = useTimelineStore();
  const player = ref<HTMLAudioElement>();
  const sourceId = ref<string>();
  const playing = ref(false);
  const progress = ref(0);
  const failed = ref(false);
  let request = 0;

  function pause() {
    request++;
    player.value?.pause();
    playing.value = false;
  }
  function release() {
    pause();
    sourceId.value = undefined;
    progress.value = 0;
    // The audio store owns the blob URL, including when two clips share it.
    if (player.value?.hasAttribute("src")) {
      player.value.removeAttribute("src");
      player.value.load();
    }
  }
  function fail() {
    release();
    failed.value = true;
  }
  async function toggle(item: AudioResource) {
    const el = player.value;
    if (!el || timeline.isPlaying || audio.resourceMap.get(item.id)?.url !== item.url) return;
    if (sourceId.value === item.id && playing.value) return pause();
    if (sourceId.value !== item.id) {
      release();
      sourceId.value = item.id;
      el.src = item.url;
    }
    const current = ++request;
    failed.value = false;
    playing.value = true;
    try {
      await el.play();
    } catch {
      if (current === request) fail();
    }
  }
  function updateProgress() {
    const el = player.value;
    progress.value = el?.duration ? el.currentTime / el.duration : 0;
  }
  function seek(fraction: number) {
    const el = player.value;
    if (!el || !Number.isFinite(el.duration)) return;
    el.currentTime = Math.min(1, Math.max(0, fraction)) * el.duration;
    updateProgress();
  }
  watch(() => timeline.isPlaying, active => { if (active) pause(); }, { flush: "sync" });
  watch(() => sourceId.value && audio.resourceMap.get(sourceId.value)?.url, url => {
    if (sourceId.value && url !== player.value?.getAttribute("src")) release();
  });
  onBeforeUnmount(release);
  return { player, sourceId, playing, progress, failed, toggle, seek, release, updateProgress, fail };
}
