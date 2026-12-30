<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useEventListener, useMutationObserver, useResizeObserver } from "@vueuse/core";
import { getAudioEngine } from "@/utils/audio/audio-engine";
import type { WaveformView } from "@/utils/audio/constants";
import { waveformCache, type SourceWaveformSummary } from "@/utils/audio/waveform-cache";
import { drawSpectrogram, drawWaveform, type WaveformViewport } from "@/utils/audio/waveform-renderer";

const props = defineProps<{
  audioUrl: string;
  clipDurationMs: number;
  clipStartMs: number;
  sourceStartSec?: number;
  gainLinear?: number;
  gainSamples?: number[];
  view: WaveformView;
  splitStereo: boolean;
  pixelsPerSecond: number;
  scrollLeft: number;
  trackWidth: number;
  color?: string;
  burnColor?: string;
}>();

const container = ref<HTMLDivElement>();
const canvas = ref<HTMLCanvasElement>();
let summary: SourceWaveformSummary | undefined;
let lastSignature = "";
let frame = 0;
let tileFrame = 0;

function clearCanvas() {
  cancelAnimationFrame(tileFrame);
  if (canvas.value?.width) canvas.value.width = 0;
  lastSignature = "";
}

function drawVisible() {
  frame = 0;
  const el = container.value;
  const surface = canvas.value;
  if (!el || !surface || !summary) return;
  const rect = el.getBoundingClientRect();
  const parent = el.closest('[data-ui="timeline-tracks"]')?.getBoundingClientRect();
  const left = Math.max(0, Math.floor((parent?.left ?? 0) - rect.left));
  const right = Math.min(rect.width, (parent?.right ?? window.innerWidth) - rect.left);
  if (right <= left || rect.height <= 0) return clearCanvas();

  const dpr = window.devicePixelRatio || 1;
  const width = Math.ceil((right - left) * dpr);
  const height = Math.max(1, Math.round(rect.height * dpr));
  const duration = props.clipDurationMs / 1000;
  const sourceStart = props.sourceStartSec ?? 0;
  const gain = Math.max(0, props.gainLinear ?? 1);
  const { view, pixelsPerSecond, gainSamples, splitStereo, color, burnColor } = props;
  const signature = `${left}:${right}:${height}:${dpr}:${duration}:${sourceStart}:${pixelsPerSecond}:${gain}:${view}:${splitStereo}`;
  if (lastSignature === signature) return;
  cancelAnimationFrame(tileFrame);
  lastSignature = signature;
  surface.width = width;
  surface.height = height;
  surface.style.width = `${right - left}px`;
  surface.style.left = `${left}px`;
  const ctx = surface.getContext("2d");
  if (!ctx || !gain || duration <= 0) return;

  const viewport: WaveformViewport = {
    summary, view, left, right, dpr, pixelsPerSecond, duration, sourceStart, gain, gainSamples, splitStereo, color, burnColor
  };
  if (view !== "spectrogram") return drawWaveform(ctx, viewport);
  const tiles = drawSpectrogram(ctx, viewport);
  const paint = () => {
    const deadline = performance.now() + 5;
    do {
      if (tiles.next().done) return;
    } while (performance.now() < deadline);
    tileFrame = requestAnimationFrame(paint);
  };
  paint();
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(drawVisible);
}

function redraw() {
  lastSignature = "";
  schedule();
}

watch(() => props.audioUrl, (url, _, onCleanup) => {
  if (!url) return;
  const signal = getAudioEngine().bufferSignal(url);
  let active = true;
  const release = () => {
    if (!active) return;
    active = false;
    summary = undefined;
    clearCanvas();
  };
  signal.addEventListener("abort", release, { once: true });
  onCleanup(() => {
    signal.removeEventListener("abort", release);
    release();
  });
  const show = (result: SourceWaveformSummary) => {
    if (!active) return;
    const alreadyVisible = summary && props.view === "spectrogram";
    summary = result;
    if (!alreadyVisible) redraw();
  };
  void waveformCache.getSourceSummary(url, show).then(show, release);
}, { immediate: true });

watch(() => [props.clipDurationMs, props.clipStartMs, props.sourceStartSec, props.gainLinear, props.view,
  props.splitStereo, props.pixelsPerSecond, props.scrollLeft, props.trackWidth], schedule, { flush: "post" });
watch(() => [props.gainSamples, props.color, props.burnColor], redraw, { deep: true });
useResizeObserver(container, schedule);
useMutationObserver(document.documentElement, redraw, { attributes: true, attributeFilter: ["class"] });
useEventListener(window, "resize", schedule);
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  cancelAnimationFrame(tileFrame);
});
defineExpose({ redraw });
</script>

<template>
  <div ref="container" class="pointer-events-none overflow-hidden" data-ui="audio-waveform">
    <canvas ref="canvas" class="absolute bottom-0 h-full pointer-events-none" />
  </div>
</template>
