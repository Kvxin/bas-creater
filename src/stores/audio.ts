import { defineStore } from "pinia";
import { ref, computed } from "vue";
import type { AudioResource } from "@/types/resource";
import type { AssetLocation, SerializedAudioMetadata } from "@/types/storage";
import { getAudioEngine } from "@/utils/audio/audio-engine";
import { waveformCache } from "@/utils/audio/waveform-cache";

/** 历史与自动保存对在线音频使用相同的元数据，避免旧工程补齐字段后产生额外编辑。 */
export function describeLoadedAudio(resource: AudioResource, existing?: SerializedAudioMetadata): SerializedAudioMetadata {
  return {
    ...existing,
    id: resource.id,
    name: resource.name,
    duration: resource.duration ?? existing?.duration,
    coverUrl: resource.coverUrl ?? existing?.coverUrl,
    size: resource.file?.size,
    type: resource.file?.type,
    sourcePath: resource.sourcePath,
    relativePath: resource.relativePath
  };
}

/** 已加载资源以运行时路径为准；离线素材优先保留工程中的显式位置。 */
export function resolveAudioLocation(meta: SerializedAudioMetadata, location?: AssetLocation, loaded?: AudioResource): AssetLocation | undefined {
  if (!loaded && location) return location;
  const source = loaded ?? meta;
  if (source.sourcePath) return { kind: "external", path: source.sourcePath };
  if (source.relativePath) return { kind: "project", path: source.relativePath };
  return location;
}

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
