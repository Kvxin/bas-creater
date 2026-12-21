<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip, TimelineResourceClip } from "@/types/timeline";
import { computeFilmstripLayout, sampleClipDanmusAtTime } from "@/core/filmstrip";
import { buildCameraSceneContext } from "@/core/camera";
import { flattenTimelineClips } from "@/core/timelineGroups";
import { useAudioStore } from "@/stores/audio";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import { renderFilmstripCanvas } from "@/utils/danmuFilmstripRenderer";

const props = defineProps<{
  clip: TimelineClip;
  clipStartMs: number;
  clipDurationMs: number;
  timeOffsetMs?: number;
  pixelsPerSecond: number;
  scrollLeft: number;
  viewportWidth: number;
  canvasWidth: number;
  canvasHeight: number;
}>();

const danmuStore = useDanmuStore();
const audioStore = useAudioStore();
const timelineStore = useTimelineStore();

const containerRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const stripHeight = ref(0);

let resizeObserver: ResizeObserver | null = null;
let drawFrameId: number | null = null;
let contentDirty = true;
let lastRenderedLayoutKey = "";

const hasThreeDContent = computed(() => {
  if (props.clip.kind === "resource") return Boolean(props.clip.threeD);
  if (props.clip.kind === "group") {
    return flattenTimelineClips(props.clip.tracks, 0).some(child => Boolean(child.threeD));
  }
  return false;
});

const dependsOnTimelineOffset = computed(
  () =>
    Boolean(props.clip.kind === "resource" && props.clip.parentClipId) ||
    (timelineStore.cameraPreviewEnabled && hasThreeDContent.value)
);

const relevantCameraSignature = computed(() => {
  if (!timelineStore.cameraPreviewEnabled || !hasThreeDContent.value) return null;
  return timelineStore.tracks.map((track, trackIndex) => ({
    trackIndex,
    trackId: track.id,
    visible: track.visible,
    subTracks: (track.subTracks ?? [])
      .filter(sub => sub.kind === "camera")
      .map(sub => ({
        id: sub.id,
        visible: sub.visible,
        clips: sub.clips
      }))
  }));
});

// 只跟踪当前片段实际引用的弹幕资源，避免编辑其他弹幕时触发无关胶片条重绘。
const referencedResourceIds = computed(() => {
  const ids = new Set<string>();
  if (props.clip.kind === "resource") {
    ids.add(props.clip.resourceId);
    let parentId = props.clip.parentClipId;
    const seen = new Set<string>([props.clip.id]);
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parentClip = allClipsById.value.get(parentId);
      if (!parentClip) break;
      ids.add(parentClip.resourceId);
      parentId = parentClip.parentClipId;
    }
  } else if (props.clip.kind === "group") {
    for (const child of flattenTimelineClips(props.clip.tracks, 0)) {
      ids.add(child.resourceId);
    }
  }
  return ids;
});

const allClipsById = computed(() => {
  const map = new Map<string, TimelineResourceClip>();
  for (const track of timelineStore.trackLanes) {
    for (const item of track.clips) {
      if (item.kind === "resource") map.set(item.id, item);
    }
  }
  return map;
});

const referencedResources = computed<AnyDanmu[]>(() => {
  const ids = referencedResourceIds.value;
  return danmuStore.danmus.filter(item => ids.has(item.id));
});

const parentClips = computed<TimelineResourceClip[]>(() => {
  if (props.clip.kind !== "resource" || !props.clip.parentClipId) return [];
  const chain: TimelineResourceClip[] = [];
  const seen = new Set<string>([props.clip.id]);
  let parentId: string | undefined = props.clip.parentClipId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = allClipsById.value.get(parentId);
    if (!parent) break;
    chain.push(parent);
    parentId = parent.parentClipId;
  }
  return chain;
});

const drawNow = () => {
  const canvas = canvasRef.value;
  if (!canvas) return;

  const layout = computeFilmstripLayout({
    clipStartMs: props.clipStartMs,
    clipDurationMs: props.clipDurationMs,
    pixelsPerSecond: props.pixelsPerSecond,
    scrollLeft: props.scrollLeft,
    viewportWidth: props.viewportWidth,
    stripHeight: stripHeight.value,
    canvasWidth: props.canvasWidth,
    canvasHeight: props.canvasHeight,
    minClipWidthPx: props.clip.kind === "group" ? 28 : 2,
    timeOffsetMs: props.timeOffsetMs ?? 0,
    sourceDurationMs: props.clip.duration
  });

  const dpr = window.devicePixelRatio || 1;
  const firstTile = layout.tiles[0];
  const lastTile = layout.tiles[layout.tiles.length - 1];
  const layoutKey = `${layout.clipWidthPx}|${layout.visibleLeft}|${layout.visibleWidth}|${layout.frameWidth}|${layout.frameHeight}|${layout.tiles.length}|${firstTile?.index ?? -1}:${firstTile?.localTimeMs ?? 0}|${lastTile?.index ?? -1}:${lastTile?.localTimeMs ?? 0}|${props.canvasWidth}x${props.canvasHeight}@${dpr}`;

  if (!contentDirty && !dependsOnTimelineOffset.value && layoutKey === lastRenderedLayoutKey) {
    return;
  }
  contentDirty = false;
  lastRenderedLayoutKey = layoutKey;

  const resourcesById = new Map<string, AnyDanmu>(referencedResources.value.map(item => [item.id, item]));
  const audioResourceIds = new Set(audioStore.audioResources.map(item => item.id));
  const reference = { width: props.canvasWidth, height: props.canvasHeight };
  const cameraScene = buildCameraSceneContext(timelineStore.tracks, {
    disabled: !timelineStore.cameraPreviewEnabled || !hasThreeDContent.value
  });

  renderFilmstripCanvas({
    canvas,
    layout,
    canvasWidth: props.canvasWidth,
    canvasHeight: props.canvasHeight,
    dpr,
    sampleFrame: localTimeMs =>
      sampleClipDanmusAtTime({
        clip: props.clip,
        localTimeMs,
        resourcesById,
        allClipsById: allClipsById.value,
        reference,
        audioResourceIds,
        cameraScene
      })
  });
};

const scheduleDraw = (markContentDirty = false) => {
  if (markContentDirty) contentDirty = true;
  if (drawFrameId !== null) return;
  drawFrameId = requestAnimationFrame(() => {
    drawFrameId = null;
    drawNow();
  });
};

onMounted(() => {
  const container = containerRef.value;
  if (container) {
    stripHeight.value = container.clientHeight;
    resizeObserver = new ResizeObserver(entries => {
      const nextHeight = entries[0]?.contentRect.height ?? container.clientHeight;
      if (nextHeight !== stripHeight.value) {
        stripHeight.value = nextHeight;
      }
      scheduleDraw();
    });
    resizeObserver.observe(container);
  }
  scheduleDraw();
});

onUnmounted(() => {
  if (drawFrameId !== null) {
    cancelAnimationFrame(drawFrameId);
    drawFrameId = null;
  }
  resizeObserver?.disconnect();
  resizeObserver = null;
});

watch(
  () => [
    props.clipStartMs,
    props.clipDurationMs,
    props.timeOffsetMs,
    props.pixelsPerSecond,
    props.scrollLeft,
    props.viewportWidth,
    props.canvasWidth,
    props.canvasHeight,
    stripHeight.value
  ],
  () => scheduleDraw(false)
);

watch(
  [() => props.clip, referencedResources, parentClips, () => timelineStore.cameraPreviewEnabled, relevantCameraSignature],
  () => scheduleDraw(true),
  { deep: true }
);
</script>

<template>
  <div
    ref="containerRef"
    class="relative size-full overflow-hidden bg-[#0b0b0f] pointer-events-none select-none"
    data-clip-filmstrip
  >
    <canvas ref="canvasRef" class="absolute top-0 bottom-0 pointer-events-none" />
  </div>
</template>
