import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";
import { useTimelineStore } from "@/stores/timeline";
import { compileClipToBas, computeBasCodeStats } from "@/core/compiler";
import { DEFAULT_RASTER_OPTIONS, type RasterResult } from "@/core/rasterToPath";
import { decodeRaster, drawRaster, sampleRaster, type RasterSource } from "@/utils/rasterImage";
import RasterWorker from "@/utils/raster.worker?worker";

export const useRasterPreview = () => {
  const timeline = useTimelineStore();
  const original = ref<HTMLCanvasElement>();
  const source = shallowRef<RasterSource>();
  const fileName = ref("");
  const name = ref("");
  const options = reactive({ ...DEFAULT_RASTER_OPTIONS });
  const result = shallowRef<RasterResult>();
  const error = ref<"decode" | "empty" | "failed" | "">("");
  const pending = ref(false);
  let generation = 0;
  let startTime = 0;

  const release = (image?: RasterSource) => {
    if (image && "close" in image) image.close();
  };

  const load = async (file: File) => {
    const current = ++generation;
    release(source.value);
    source.value = undefined;
    result.value = undefined;
    fileName.value = file.name;
    name.value = file.name.replace(/\.[^.]*$/, "").trim();
    error.value = "";
    pending.value = true;
    let image: RasterSource | undefined;
    try {
      image = await decodeRaster(file);
      if (current !== generation || !original.value) {
        release(image);
        return;
      }
      const ratio = Math.min(1, 2048 / Math.max(image.width, image.height));
      const fit = (size: number) => Math.max(1, Math.round(size * ratio));
      drawRaster(image, original.value, fit(image.width), fit(image.height), true);
      source.value = image;
    } catch {
      release(image);
      if (current !== generation) return;
      error.value = "decode";
      pending.value = false;
    }
  };
  onScopeDispose(() => {
    generation++;
    release(source.value);
  });

  watch([source, options, () => timeline.projectCanvas], ([image], _, onCleanup) => {
    if (!image) return;
    pending.value = true;
    error.value = "";
    result.value = undefined;
    let worker: Worker | undefined;
    const fail = () => {
      pending.value = false;
      error.value = "failed";
      worker?.terminate();
    };
    const timer = window.setTimeout(() => {
      try {
        const pixels = sampleRaster(image, options);
        worker = new RasterWorker();
        worker.onerror = fail;
        worker.onmessage = ({ data }: MessageEvent<RasterResult>) => {
          worker?.terminate();
          startTime = timeline.currentTime + timeline.activeGroupOffsetMs;
          result.value = data;
          pending.value = false;
          if (!data.paths.length) error.value = "empty";
        };
        worker.postMessage([pixels, { ...options }, { ...timeline.projectCanvas }], [pixels.data.buffer]);
      } catch {
        fail();
      }
    }, 110);
    onCleanup(() => {
      window.clearTimeout(timer);
      worker?.terminate();
    });
  }, { flush: "sync" });

  // 用与正式片段等长的临时标识估算本次增量，不写历史，也不因播放头逐帧移动而重编译。
  const stats = computed(() => {
    return computeBasCodeStats(result.value?.paths.map(({ resource }, i) => {
      const id = `clip_${String(i).padStart(7, "0")}`;
      return compileClipToBas({
        kind: "resource", id, resourceId: id, trackId: "", startTime, duration: resource.durationMs!, keyframes: []
      }, { ...resource, id });
    }).join("\n") ?? "");
  });

  return { original, source, fileName, name, options, result, error, pending, load, stats };
};
