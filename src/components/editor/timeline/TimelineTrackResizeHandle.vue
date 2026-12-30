<script lang="ts">
export interface TrackResize {
  height: number;
  shiftKey: boolean;
  phase: "preview" | "commit" | "cancel";
}
const KEYBOARD_STEP = 8;
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { DEFAULT_TRACK_HEIGHT, MAX_TRACK_HEIGHT, MIN_TRACK_HEIGHT } from "@/services/storage/trackHeights";
import { useI18n } from "vue-i18n";

const props = defineProps<{
  height: number;
  trackName: string;
  controls?: string;
}>();
const emit = defineEmits<{ resize: [change: TrackResize] }>();
const { t } = useI18n();
const drag = ref<{ pointerId: number; startY: number; startHeight: number; handle: HTMLElement } | null>(null);
let frame = 0;
let nextHeight = 0;
let shift = false;

const resize = (height: number, shiftKey = false, phase: TrackResize["phase"] = "commit") => {
  emit("resize", { height: Math.min(MAX_TRACK_HEIGHT, Math.max(MIN_TRACK_HEIGHT, Math.round(height))), shiftKey, phase });
};

const startResize = (event: PointerEvent) => {
  if (event.button !== 0 || !event.isPrimary || drag.value) return;
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  drag.value = { pointerId: event.pointerId, startY: event.clientY, startHeight: props.height, handle };
};

const moveResize = (event: PointerEvent) => {
  const active = drag.value;
  if (active?.pointerId !== event.pointerId) return;
  nextHeight = active.startHeight + event.clientY - active.startY;
  shift = event.shiftKey;
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    resize(nextHeight, shift, "preview");
  });
};

const endResize = (event?: PointerEvent) => {
  const active = drag.value;
  if (!active || (event && active.pointerId !== event.pointerId)) return;
  cancelAnimationFrame(frame);
  frame = 0;
  drag.value = null;
  if (active.handle.hasPointerCapture(active.pointerId)) active.handle.releasePointerCapture(active.pointerId);
  if (event?.type === "pointerup") resize(active.startHeight + event.clientY - active.startY, event.shiftKey);
  else resize(active.startHeight, false, "cancel");
};
onBeforeUnmount(() => endResize());
</script>

<template>
  <div
    class="track-resize-handle absolute inset-x-0 -bottom-1 z-40 h-2 cursor-row-resize select-none touch-none"
    :class="{ 'is-resizing': drag }"
    data-track-resize-handle
    :role="controls ? 'separator' : undefined"
    :tabindex="controls ? 0 : undefined"
    :aria-hidden="controls ? undefined : true"
    :aria-orientation="controls ? 'horizontal' : undefined"
    :aria-controls="controls"
    :aria-label="controls ? t('timeline.track.resize', { name: trackName }) : undefined"
    :aria-valuenow="controls ? height : undefined"
    :aria-valuemin="controls ? MIN_TRACK_HEIGHT : undefined"
    :aria-valuemax="controls ? MAX_TRACK_HEIGHT : undefined"
    :title="t('timeline.track.resizeHint')"
    @pointerdown="startResize"
    @pointermove="moveResize"
    @pointerup="endResize"
    @pointercancel="endResize"
    @lostpointercapture="endResize"
    @mousedown.stop
    @click.stop
    @dblclick.stop="resize(DEFAULT_TRACK_HEIGHT)"
    @keydown.up.stop.prevent="resize(height - KEYBOARD_STEP)"
    @keydown.down.stop.prevent="resize(height + KEYBOARD_STEP)"
    @keydown.home.stop.prevent="resize(MIN_TRACK_HEIGHT)"
    @keydown.end.stop.prevent="resize(MAX_TRACK_HEIGHT)"
    @keydown.enter.stop.prevent="resize(DEFAULT_TRACK_HEIGHT)"
  ></div>
</template>

<style scoped>
.track-resize-handle::after {
  position: absolute;
  inset-inline: 0;
  top: 50%;
  height: 2px;
  background: var(--primary);
  content: "";
  opacity: 0;
  pointer-events: none;
}

.track-resize-handle:hover::after,
.track-resize-handle:focus-visible::after,
.track-resize-handle.is-resizing::after {
  opacity: 1;
}
</style>
