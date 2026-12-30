import { defineStore } from "pinia";
import { ref, computed } from "vue";
import type { AudioResource } from "@/types/resource";
import { getAudioEngine } from "@/utils/audio/audio-engine";
import { waveformCache } from "@/utils/audio/waveform-cache";

/** 释放运行时音频 URL 并同步清理播放与波形解码缓存。 */
export function releaseAudioResourceUrl(url: string): void {
  if (!url) return;
  getAudioEngine().invalidateBuffer(url);
  waveformCache.invalidate(url);
  URL.revokeObjectURL(url);
}

export const useAudioStore = defineStore("audio", () => {
  const audioResources = ref<AudioResource[]>([]);
  const scrubEnabled = ref(false);
  const preferenceKey = "danmakucut.audioScrub";
  try {
    scrubEnabled.value = localStorage.getItem(preferenceKey) === "true";
  } catch { /* 存储被禁用时保留默认静音。 */ }

  const toggleScrub = () => {
    scrubEnabled.value = !scrubEnabled.value;
    if (!scrubEnabled.value) getAudioEngine().stopScrub();
    try {
      localStorage.setItem(preferenceKey, String(scrubEnabled.value));
    } catch { /* 本次编辑仍可使用。 */ }
  };

  const resourceMap = computed(() => {
    const map = new Map<string, AudioResource>();
    for (const resource of audioResources.value) {
      map.set(resource.id, resource);
    }
    return map;
  });

  const add = (resource: AudioResource) => {
    audioResources.value.push(resource);
  };

  const updateName = (id: string, name: string) => {
    const idx = audioResources.value.findIndex((r) => r.id === id);
    if (idx === -1) return;
    const resource = audioResources.value[idx];
    if (!resource) return;
    resource.name = name || resource.file.name;
  };

  const remove = (id: string) => {
    const idx = audioResources.value.findIndex((r) => r.id === id);
    if (idx === -1) return;
    const resource = audioResources.value[idx];
    if (!resource) return;
    releaseAudioResourceUrl(resource.url);
    audioResources.value.splice(idx, 1);
  };

  const replaceAll = (nextResources: AudioResource[]) => {
    const keepUrls = new Set(nextResources.map((resource) => resource.url));
    for (const resource of audioResources.value) {
      if (!keepUrls.has(resource.url)) {
        releaseAudioResourceUrl(resource.url);
      }
    }
    audioResources.value = nextResources;
  };

  const clear = () => {
    for (const resource of audioResources.value) {
      releaseAudioResourceUrl(resource.url);
    }
    getAudioEngine().stopAll();
    getAudioEngine().clearBufferCache();
    waveformCache.clear();
    audioResources.value = [];
  };

  const getById = (id: string) => {
    return audioResources.value.find((r) => r.id === id) ?? null;
  };

  return {
    audioResources,
    scrubEnabled,
    toggleScrub,
    resourceMap,
    add,
    updateName,
    remove,
    replaceAll,
    clear,
    getById,
  };
});
