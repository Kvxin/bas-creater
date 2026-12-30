<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useDevicePixelRatio, useMutationObserver } from "@vueuse/core";
import type { AnyDanmu } from "@/types/danmu";
import type { CameraSceneContext } from "@/core/camera";
import type { GroupPreviewOptions } from "@/core/groupPreview";
import {
  buildOnionSkinScene,
  collectOnionSkinKeyframes,
  computeOnionSkinSamples,
  sampleOnionSkinFrames,
  type OnionSkinConfig
} from "@/core/onionSkin";
import { useTimelineStore } from "@/stores/timeline";
import { renderOnionSkinCanvas } from "@/utils/onionSkinRenderer";

const props = defineProps<{
  config: OnionSkinConfig;
  revision: number;
  frozen: boolean;
  resources: ReadonlyMap<string, AnyDanmu>;
  cameraScene: CameraSceneContext;
  groupPreview?: GroupPreviewOptions;
}>();
const timeline = useTimelineStore();
const canvas = ref<HTMLCanvasElement>();
const scratch = document.createElement("canvas");
const { pixelRatio } = useDevicePixelRatio();
const selection = computed(() => props.config.scope === "all" ? null : JSON.stringify(timeline.selectedClipIds));
let scene: ReturnType<typeof buildOnionSkinScene> | undefined;
let keyframes: number[] | undefined;
let lastSignature = "";
let pending: number | undefined;

function draw() {
  pending = undefined;
  if (props.frozen || !canvas.value) return;
  const { config } = props;
  scene ??= buildOnionSkinScene(
    timeline.activeScopeDisabled ? [] : timeline.rootTracks,
    props.resources,
    props.cameraScene,
    config.scope === "all" ? null : new Set(timeline.selectedClipIds),
    props.groupPreview
  );
  if (config.mode === "keyframes") keyframes ??= collectOnionSkinKeyframes(scene);
  const samples = computeOnionSkinSamples(config, timeline.currentTime, timeline.duration, timeline.fps, keyframes);
  const size = timeline.projectCanvas;
  const signature = JSON.stringify([size.width, size.height, pixelRatio.value, samples]);
  if (signature === lastSignature) return;
  const frames = sampleOnionSkinFrames(scene, samples, size);
  renderOnionSkinCanvas(canvas.value, scratch, frames, size, pixelRatio.value);
  lastSignature = signature;
}

function schedule() {
  if (pending === undefined && !props.frozen) pending = requestAnimationFrame(draw);
}

// 复用预览面板的文档变更通知。手势只更新当前帧的本地草稿，直到提交才重建采样索引。
watch([
  () => props.revision, selection, () => timeline.activeScopeDisabled, () => props.cameraScene, () => props.groupPreview
], () => {
  scene = undefined;
  keyframes = undefined;
  lastSignature = "";
  schedule();
});
watch([
  () => props.config, () => props.frozen, () => timeline.currentTime, () => timeline.fps,
  () => timeline.projectCanvas.width, () => timeline.projectCanvas.height, pixelRatio
], schedule);
useMutationObserver(document.documentElement, () => {
  lastSignature = "";
  schedule();
}, { attributeFilter: ["class"] });
onMounted(schedule);
onBeforeUnmount(() => {
  if (pending !== undefined) cancelAnimationFrame(pending);
  if (canvas.value) canvas.value.width = canvas.value.height = 0;
  scratch.width = scratch.height = 0;
});
</script>

<template>
  <canvas
    ref="canvas"
    data-ui="preview-onion-skin"
    aria-hidden="true"
    class="pointer-events-none absolute inset-0 h-full w-full"
    :class="config.layerOrder === 'below' ? 'z-[5]' : 'z-[15]'"
  />
</template>
