<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  Plus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  Captions,
  Music2,
  Lock,
  Unlock,
  Camera,
  ListTree,
  GripVertical
} from "lucide-vue-next";
import type {
  KeyframeChannelId,
  PropertyKeyframeChannelId,
  TimelineSubTrack,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import { isPropertyKeyframeChannel } from "@/core/keyframeChannels";
import { getChannelDiamondClass, getChannelDotClass, getTrackChannelLabel } from "@/utils/keyframeChannelUi";
import { areSubTracksExpanded, hasSoloAudioTrack, isDanmuTrackEffectivelyVisible } from "@/core/timelineTracks";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import TimelineTrackResizeHandle, { type TrackResize } from "./TimelineTrackResizeHandle.vue";

const props = defineProps<{
  tracks: TimelineTrack[];
  selectedTrackId: string | null;
  selectedKeyframeChannel: KeyframeChannelId | null;
  effectMenuTrackId: string | null;
  getTrackType: (track: TimelineTrack) => TimelineTrackType | null;
  getTrackEffectCount: (track: TimelineTrack) => number;
  getTrackHeight: (trackId: string) => number;
  getTrackExpandedChannels: (trackId: string) => KeyframeChannelId[];
  isChannelKeyframeActiveAtPlayhead: (track: TimelineTrack, channel: PropertyKeyframeChannelId) => boolean;
  canSeekChannelKeyframe: (track: TimelineTrack, channel: PropertyKeyframeChannelId, direction: -1 | 1) => boolean;
  canEditTrackChannel: (track: TimelineTrack) => boolean;
  isTrackLocked: (trackId: string) => boolean;
}>();

const emit = defineEmits<{
  (e: "select-track", trackId: string): void;
  (e: "rename-track", trackId: string): void;
  (e: "toggle-track-effect-menu", event: MouseEvent, track: TimelineTrack): void;
  (e: "toggle-expand", trackId: string): void;
  (e: "toggle-visibility", trackId: string): void;
  (e: "toggle-mute", trackId: string): void;
  (e: "toggle-solo", trackId: string, exclusive: boolean): void;
  (e: "toggle-lock", trackId: string): void;
  (e: "move-track", trackId: string, targetIndex: number): void;
  (e: "remove-track", trackId: string): void;
  (e: "toggle-sub-tracks", trackId: string): void;
  (e: "add-track"): void;
  (e: "track-contextmenu", event: MouseEvent, trackId: string): void;
  (e: "resize-track", trackId: string, change: TrackResize): void;
  (e: "scroll-tracks", scrollTop: number): void;
  (e: "focus-channel", trackId: string, channel: KeyframeChannelId): void;
  (e: "toggle-channel-keyframe", trackId: string, channel: PropertyKeyframeChannelId): void;
  (e: "seek-channel-keyframe", trackId: string, channel: PropertyKeyframeChannelId, direction: -1 | 1): void;
}>();

const { t } = useI18n();
const trackListRef = ref<HTMLElement | null>(null);
let syncedScrollTop = 0;

const setScrollTop = (scrollTop: number) => {
  const list = trackListRef.value;
  if (!list) return;
  list.scrollTop = scrollTop;
  syncedScrollTop = list.scrollTop;
};

const handleScroll = () => {
  const list = trackListRef.value;
  // Ignore delayed scroll events for positions already copied from the timeline.
  if (list && list.scrollTop !== syncedScrollTop) emit("scroll-tracks", list.scrollTop);
};

defineExpose({ setScrollTop });

const SUB_TRACK_ICONS = { camera: Camera } as const;
const getSubTrackIcon = (subTrack: TimelineSubTrack) => SUB_TRACK_ICONS[subTrack.kind];

const getChannelLabel = (track: TimelineTrack, channel: KeyframeChannelId) =>
  getTrackChannelLabel(track, channel, t);

const getTrackTypeLabel = (track: TimelineTrack) => {
  const type = props.getTrackType(track);
  if (type === "audio") return t("timeline.track.type.audio");
  if (type === "danmu") return t("timeline.track.type.danmu");
  return t("timeline.track.type.empty");
};

const getTrackTypeIcon = (track: TimelineTrack) => {
  return props.getTrackType(track) === "audio" ? Music2 : Captions;
};

const getTrackPrimaryIcon = (track: TimelineTrack) => {
  if (props.getTrackType(track) === "audio") {
    return track.muted ? VolumeX : Volume2;
  }
  return track.visible ? Eye : EyeOff;
};

const getTrackPrimaryLabel = (track: TimelineTrack) => {
  if (props.getTrackType(track) === "audio") {
    return track.muted ? t("timeline.track.unmute") : t("timeline.track.mute");
  }
  return track.visible ? t("timeline.track.hide") : t("timeline.track.show");
};

const isTrackPrimaryActive = (track: TimelineTrack) => {
  return props.getTrackType(track) === "audio" ? Boolean(track.muted) : track.visible;
};

const toggleTrackPrimaryAction = (track: TimelineTrack) => {
  if (props.getTrackType(track) === "audio") {
    emit("toggle-mute", track.id);
    return;
  }
  emit("toggle-visibility", track.id);
};

const hasSoloAudio = computed(() => hasSoloAudioTrack(props.tracks));

const isTrackAudibleInList = (track: TimelineTrack): boolean => {
  if (track.muted) return false;
  if (track.type !== "audio") return track.visible;
  return hasSoloAudio.value ? Boolean(track.solo) : true;
};

const isTrackVisibleInList = (track: TimelineTrack): boolean => isDanmuTrackEffectivelyVisible(props.tracks, track);

const draggingTrackId = ref<string | null>(null);
const dropInsertSlot = ref<number | null>(null);
let suppressTrailingClick = false;
let suppressClickTimer: number | null = null;
let cleanupDragListeners: (() => void) | null = null;

const clearSuppressClickTimer = () => {
  if (suppressClickTimer !== null) {
    window.clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  }
  suppressTrailingClick = false;
};

const draggingTrackIndex = computed(() =>
  draggingTrackId.value ? props.tracks.findIndex((track) => track.id === draggingTrackId.value) : -1
);

const isEffectiveDropSlot = (slot: number): boolean => {
  const fromIndex = draggingTrackIndex.value;
  if (fromIndex === -1) return false;
  return slot !== fromIndex && slot !== fromIndex + 1;
};

const readTrackBlockMidYs = (): number[] | null => {
  const listEl = trackListRef.value;
  if (!listEl) return null;
  const blocks = listEl.querySelectorAll<HTMLElement>("[data-track-block-id]");
  if (!blocks.length) return null;
  const midYs: number[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const rect = blocks[index]!.getBoundingClientRect();
    midYs.push((rect.top + rect.bottom) / 2);
  }
  return midYs;
};

const resolveSlotFromMidYs = (midYs: readonly number[] | null, clientY: number): number | null => {
  if (!midYs || !midYs.length) return null;
  for (let index = 0; index < midYs.length; index++) {
    if (clientY < midYs[index]!) return index;
  }
  return midYs.length;
};

const cancelTrackDrag = () => {
  cleanupDragListeners?.();
  cleanupDragListeners = null;
  draggingTrackId.value = null;
  dropInsertSlot.value = null;
};

const startTrackDrag = (event: MouseEvent, trackId: string) => {
  if (event.button !== 0 || props.tracks.length < 2) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("[data-track-header-action], [data-track-resize-handle]")) return;

  cancelTrackDrag();
  const startY = event.clientY;
  let active = false;
  let rafId: number | null = null;
  let pendingClientY: number | null = null;
  let cachedMidYs: number[] | null = null;
  let cachedScrollTop = -1;

  const getCurrentMidYs = (): number[] | null => {
    const listEl = trackListRef.value;
    if (!listEl) return null;
    if (!cachedMidYs || cachedScrollTop !== listEl.scrollTop) {
      cachedMidYs = readTrackBlockMidYs();
      cachedScrollTop = listEl.scrollTop;
    }
    return cachedMidYs;
  };

  const cancelPendingRaf = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingClientY = null;
  };

  const onMouseMove = (moveEvent: MouseEvent) => {
    if (!active && Math.abs(moveEvent.clientY - startY) < 5) return;
    if (!active) {
      active = true;
      draggingTrackId.value = trackId;
      getCurrentMidYs();
    }
    pendingClientY = moveEvent.clientY;
    if (rafId === null) {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!active || pendingClientY === null) return;
        dropInsertSlot.value = resolveSlotFromMidYs(getCurrentMidYs(), pendingClientY);
      });
    }
  };

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key === "Escape") cancelTrackDrag();
  };

  const onMouseUp = (upEvent: MouseEvent) => {
    cancelPendingRaf();
    const wasActive = active;
    const finalSlot = wasActive
      ? (resolveSlotFromMidYs(getCurrentMidYs(), upEvent.clientY) ?? dropInsertSlot.value)
      : null;
    cancelTrackDrag();
    if (!wasActive) return;

    clearSuppressClickTimer();
    suppressTrailingClick = true;
    suppressClickTimer = window.setTimeout(() => {
      suppressClickTimer = null;
      suppressTrailingClick = false;
    }, 0);

    const fromIndex = props.tracks.findIndex((track) => track.id === trackId);
    if (fromIndex === -1 || finalSlot === null) return;
    const targetIndex = finalSlot > fromIndex ? finalSlot - 1 : finalSlot;
    if (targetIndex >= 0 && targetIndex < props.tracks.length && targetIndex !== fromIndex) {
      emit("move-track", trackId, targetIndex);
    }
  };

  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", cancelTrackDrag);
  cleanupDragListeners = () => {
    cancelPendingRaf();
    cachedMidYs = null;
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", cancelTrackDrag);
  };
};

const handleTrackHeaderClickCapture = (event: MouseEvent) => {
  if (!suppressTrailingClick) return;
  clearSuppressClickTimer();
  event.stopPropagation();
  event.preventDefault();
};

onBeforeUnmount(() => {
  cancelTrackDrag();
  clearSuppressClickTimer();
});
</script>

<template>
  <div
    class="w-56 border-r border-divider bg-track-header flex flex-col shrink-0 overflow-hidden [overflow-anchor:none]"
    ref="trackListRef"
    data-ui="track-headers"
    @scroll="handleScroll"
  >
    <!-- 轨道头列表：普通轨道 + 横向树形子轨道 -->
    <Collapsible
      v-for="(track, trackIndex) in props.tracks"
      :key="track.id"
      :open="areSubTracksExpanded(track)"
      class="relative flex flex-col shrink-0"
      :class="{ 'opacity-60': draggingTrackId === track.id }"
      :data-track-block-id="track.id"
      @update:open="(open: boolean) => open !== areSubTracksExpanded(track) && emit('toggle-sub-tracks', track.id)"
    >
      <div
        v-if="dropInsertSlot === trackIndex && isEffectiveDropSlot(trackIndex)"
        class="pointer-events-none absolute inset-x-0 top-0 z-50 h-0.5 bg-primary"
        data-ui="track-drop-indicator"
      ></div>
        <div
          class="relative grid grid-cols-[1rem_minmax(0,1fr)_1.25rem_1.25rem_1.25rem_1.25rem_1.25rem_1.25rem] items-center gap-0.5 px-2 text-xs group border-b border-divider hover:bg-accent/50 transition-colors shrink-0"
          :class="{
            'text-muted-foreground/55':
              !isTrackVisibleInList(track) || (props.getTrackType(track) === 'audio' && !isTrackAudibleInList(track)),
            'bg-caution/[0.06]': track.locked && props.selectedTrackId !== track.id,
            'bg-secondary': props.selectedTrackId === track.id
          }"
          :id="`timeline-track-header-${track.id}`"
          :data-track-header-id="track.id"
          :data-track-locked="track.locked ? 'true' : undefined"
          :data-track-label="track.labelColor"
          :style="{ height: `${getTrackHeight(track.id)}px`, boxShadow: track.labelColor && `inset 3px 0 var(--clip-label-${track.labelColor}-border)` }"
          @mousedown="startTrackDrag($event, track.id)"
          @click.capture="handleTrackHeaderClickCapture"
          @contextmenu="emit('track-contextmenu', $event, track.id)"
        >
          <button
            data-track-header-action
            @click="emit('toggle-expand', track.id)"
            class="size-5 hover:bg-accent rounded-sm transition-colors inline-flex items-center justify-center"
            :aria-label="t('timeline.track.expand')"
          >
            <component :is="track.expanded ? ChevronDown : ChevronRight" class="size-3 text-muted-foreground" />
          </button>

          <div class="min-w-0 flex items-center gap-1">
            <GripVertical
              class="size-3 shrink-0 text-muted-foreground/45 group-hover:text-muted-foreground cursor-grab active:cursor-grabbing"
              data-ui="track-drag-handle"
              aria-hidden="true"
            />
            <button
              type="button"
              class="min-w-0 truncate text-left font-medium text-muted-foreground hover:text-foreground"
              :aria-label="t('effects.selectTrack', { name: track.name })"
              :aria-pressed="props.selectedTrackId === track.id"
              :title="`${track.name} · ${t('timeline.track.renameHint')}`"
              @click="emit('select-track', track.id)"
              @dblclick.stop="emit('rename-track', track.id)"
            >
              {{ track.name }}
            </button>
            <CollapsibleTrigger
              v-if="track.subTracks?.length"
              data-track-header-action
              class="h-4 shrink-0 inline-flex items-center gap-0.5 rounded-sm border border-border/70 px-1 text-[10px] leading-none text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:text-primary"
              :aria-label="t('timeline.track.subTracks', { n: track.subTracks.length })"
              :title="t('timeline.track.subTracks', { n: track.subTracks.length })"
              data-ui="sub-tracks-toggle"
            >
              <ListTree class="size-2.5" />
              <span class="tabular-nums">{{ track.subTracks.length }}</span>
            </CollapsibleTrigger>
          </div>
          <button
            data-track-header-action
            class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            :class="{ 'text-primary bg-primary/10': isTrackPrimaryActive(track) }"
            :aria-label="getTrackPrimaryLabel(track)"
            :title="getTrackPrimaryLabel(track)"
            @click.stop="toggleTrackPrimaryAction(track)"
          >
            <component :is="getTrackPrimaryIcon(track)" class="size-3" />
          </button>
          <button
            type="button"
            data-track-header-action
            class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            :class="{ 'text-caution bg-caution/15': track.locked }"
            :aria-label="track.locked ? t('timeline.track.unlock') : t('timeline.track.lock')"
            :title="track.locked ? t('timeline.track.unlock') : t('timeline.track.lock')"
            :aria-pressed="Boolean(track.locked)"
            data-ui="track-lock-toggle"
            @click.stop="emit('toggle-lock', track.id)"
          >
            <component :is="track.locked ? Lock : Unlock" class="size-3" />
          </button>
          <button
            type="button"
            data-track-header-action
            data-ui="track-solo-toggle"
            class="size-5 inline-flex items-center justify-center rounded-sm border text-[10px] font-semibold tracking-tight transition-colors"
            :class="
              track.solo
                ? 'border-caution/60 bg-caution/15 text-caution'
                : 'border-border/60 bg-background/60 text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground'
            "
            :aria-label="track.solo ? t('timeline.track.unsolo') : t('timeline.track.solo')"
            :title="track.solo ? t('timeline.track.unsolo') : t('timeline.track.solo')"
            :aria-pressed="Boolean(track.solo)"
            @mousedown.stop
            @click.stop="emit('toggle-solo', track.id, $event.altKey)"
          >
            <span aria-hidden="true">S</span>
          </button>
          <button
            v-if="props.getTrackType(track) !== 'audio'"
            type="button"
            data-track-header-action
            class="size-5 inline-flex items-center justify-center gap-px rounded-sm border text-[9px] font-semibold tracking-tight transition-colors"
            :class="
              props.getTrackEffectCount(track) > 0
                ? 'border-border/80 bg-background/60 text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground'
                : 'border-border/40 bg-transparent text-muted-foreground/30'
            "
            :disabled="props.getTrackEffectCount(track) === 0"
            :title="t('effects.trackMenu', { n: props.getTrackEffectCount(track) })"
            :aria-label="t('effects.trackMenu', { n: props.getTrackEffectCount(track) })"
            :aria-expanded="props.effectMenuTrackId === track.id"
            data-effect-menu
            @mousedown.stop
            @click.stop="emit('toggle-track-effect-menu', $event, track)"
          >
            <span aria-hidden="true">FX</span>
            <span v-if="props.getTrackEffectCount(track)" class="tabular-nums">{{
              props.getTrackEffectCount(track)
            }}</span>
          </button>
          <span v-else class="size-5" aria-hidden="true"></span>
          <span
            class="size-5 inline-flex items-center justify-center rounded-sm border border-border/70 bg-background/80 text-muted-foreground"
            :aria-label="t('timeline.track.typeLockedAria', { type: getTrackTypeLabel(track) })"
            :title="t('timeline.track.typeLockedTitle', { type: getTrackTypeLabel(track) })"
          >
            <component :is="getTrackTypeIcon(track)" class="size-3" />
          </span>
          <button
            data-track-header-action
            class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 disabled:opacity-30 size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-opacity"
            :disabled="track.locked"
            :aria-label="t('timeline.track.remove')"
            :title="t('timeline.track.remove')"
            @click.stop="emit('remove-track', track.id)"
          >
            <Trash2 class="size-3" />
          </button>
          <TimelineTrackResizeHandle
            :height="getTrackHeight(track.id)"
            :track-name="track.name"
            :controls="`timeline-track-header-${track.id} timeline-track-row-${track.id}`"
            @resize="emit('resize-track', track.id, $event)"
          />
        </div>

        <!-- Expanded AE Property / Effects Channel Headers -->
        <div
          v-for="channel in props.getTrackExpandedChannels(track.id)"
          :key="`${track.id}-ch-${channel}`"
          class="h-8 bg-muted/25 border-b border-divider flex items-center justify-between gap-1.5 pl-6 pr-2 text-xs text-muted-foreground shrink-0 cursor-pointer hover:bg-accent/40 transition-colors"
          :class="{
            'opacity-55': !track.visible,
            'bg-primary/10 text-foreground':
              props.selectedTrackId === track.id && props.selectedKeyframeChannel === channel
          }"
          :data-channel-header="channel"
          :data-channel-track-id="track.id"
          :title="getChannelLabel(track, channel)"
          @click="emit('focus-channel', track.id, channel)"
        >
          <div class="min-w-0 flex items-center gap-1.5">
            <span class="size-1.5 rounded-full shrink-0" :class="getChannelDotClass(channel)" aria-hidden="true"></span>
            <span class="truncate text-[11px] font-medium">{{ getChannelLabel(track, channel) }}</span>
          </div>
          <div v-if="isPropertyKeyframeChannel(channel)" class="flex items-center gap-0.5 shrink-0" @click.stop>
            <button
              type="button"
              class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
              :disabled="!props.canSeekChannelKeyframe(track, channel, -1)"
              :title="t('timeline.channels.prevKeyframe')"
              :aria-label="t('timeline.channels.prevKeyframe')"
              :data-ui="`channel-kf-prev-${channel}`"
              @click="emit('seek-channel-keyframe', track.id, channel, -1)"
            >
              <ChevronLeft class="size-3" />
            </button>
            <button
              type="button"
              class="size-5 inline-flex items-center justify-center rounded-sm hover:bg-accent disabled:opacity-30"
              :disabled="!props.canEditTrackChannel(track)"
              :title="
                props.isChannelKeyframeActiveAtPlayhead(track, channel)
                  ? t('timeline.channels.removeKeyframe', { channel: getChannelLabel(track, channel) })
                  : t('timeline.channels.addKeyframe', { channel: getChannelLabel(track, channel) })
              "
              :aria-label="
                props.isChannelKeyframeActiveAtPlayhead(track, channel)
                  ? t('timeline.channels.removeKeyframe', { channel: getChannelLabel(track, channel) })
                  : t('timeline.channels.addKeyframe', { channel: getChannelLabel(track, channel) })
              "
              :aria-pressed="props.isChannelKeyframeActiveAtPlayhead(track, channel)"
              data-ui="channel-kf-toggle"
              :data-channel="channel"
              @click="emit('toggle-channel-keyframe', track.id, channel)"
            >
              <span
                class="size-2 rotate-45 rounded-[1px] border transition-colors"
                :class="
                  props.isChannelKeyframeActiveAtPlayhead(track, channel)
                    ? getChannelDiamondClass(channel)
                    : 'border-muted-foreground/70 bg-transparent'
                "
              ></span>
            </button>
            <button
              type="button"
              class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
              :disabled="!props.canSeekChannelKeyframe(track, channel, 1)"
              :title="t('timeline.channels.nextKeyframe')"
              :aria-label="t('timeline.channels.nextKeyframe')"
              :data-ui="`channel-kf-next-${channel}`"
              @click="emit('seek-channel-keyframe', track.id, channel, 1)"
            >
              <ChevronRight class="size-3" />
            </button>
          </div>
          <button
            v-else
            type="button"
            data-effect-menu
            class="rounded-sm border px-1.5 py-0.5 text-[10px] font-mono tabular-nums shrink-0 transition-colors"
            :class="
              props.getTrackEffectCount(track) > 0
                ? 'border-primary/40 bg-primary/10 text-primary hover:border-primary/70 hover:bg-primary/20'
                : 'border-border/40 bg-transparent text-muted-foreground/40'
            "
            :disabled="props.getTrackEffectCount(track) === 0"
            :title="t('effects.trackMenu', { n: props.getTrackEffectCount(track) })"
            :aria-label="t('effects.trackMenu', { n: props.getTrackEffectCount(track) })"
            :aria-expanded="props.effectMenuTrackId === track.id"
            @mousedown.stop
            @click.stop="emit('toggle-track-effect-menu', $event, track)"
          >
            FX {{ props.getTrackEffectCount(track) }}
          </button>
        </div>

      <CollapsibleContent v-if="track.subTracks?.length" class="contents">
        <template v-for="(subTrack, subIndex) in track.subTracks" :key="subTrack.id">
          <div
            class="relative grid grid-cols-[1rem_minmax(0,1fr)_1.25rem_1.25rem_1.25rem] items-center gap-0.5 pl-6 pr-2 text-xs group border-b border-divider bg-muted/15 hover:bg-accent/50 transition-colors shrink-0"
            :class="{
              'text-muted-foreground/55': !subTrack.visible || !track.visible,
              'bg-caution/[0.06]': props.isTrackLocked(subTrack.id) && props.selectedTrackId !== subTrack.id,
              'bg-secondary': props.selectedTrackId === subTrack.id
            }"
            :id="`timeline-track-header-${subTrack.id}`"
            :data-track-header-id="subTrack.id"
            :data-track-locked="props.isTrackLocked(subTrack.id) ? 'true' : undefined"
            :data-sub-track-kind="subTrack.kind"
            :data-track-label="subTrack.labelColor"
            :style="{ height: `${getTrackHeight(subTrack.id)}px`, boxShadow: subTrack.labelColor && `inset 3px 0 var(--clip-label-${subTrack.labelColor}-border)` }"
            @contextmenu="emit('track-contextmenu', $event, subTrack.id)"
          >
            <span
              class="pointer-events-none absolute left-3.5 top-0 w-px bg-border"
              :class="subIndex === track.subTracks.length - 1 ? 'h-1/2' : 'h-full'"
              aria-hidden="true"
            ></span>
            <span class="pointer-events-none absolute left-3.5 top-1/2 h-px w-2 bg-border" aria-hidden="true"></span>
            <button
              @click="emit('toggle-expand', subTrack.id)"
              class="size-5 hover:bg-accent rounded-sm transition-colors inline-flex items-center justify-center"
              :aria-label="t('timeline.track.expand')"
            >
              <component :is="subTrack.expanded ? ChevronDown : ChevronRight" class="size-3 text-muted-foreground" />
            </button>
            <button
              type="button"
              class="min-w-0 flex items-center gap-1 text-left text-muted-foreground hover:text-foreground"
              :aria-label="t('effects.selectTrack', { name: subTrack.name })"
              :aria-pressed="props.selectedTrackId === subTrack.id"
              :title="`${subTrack.name} · ${t('timeline.track.renameHint')}`"
              @click="emit('select-track', subTrack.id)"
              @dblclick.stop="emit('rename-track', subTrack.id)"
            >
              <component :is="getSubTrackIcon(subTrack)" class="size-3 shrink-0" />
              <span class="truncate">{{ subTrack.name }}</span>
            </button>
            <button
              class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              :class="{ 'text-primary bg-primary/10': subTrack.visible }"
              :aria-label="subTrack.visible ? t('timeline.track.hide') : t('timeline.track.show')"
              :title="subTrack.visible ? t('timeline.track.hide') : t('timeline.track.show')"
              @click.stop="emit('toggle-visibility', subTrack.id)"
            >
              <component :is="subTrack.visible ? Eye : EyeOff" class="size-3" />
            </button>
            <button
              type="button"
              class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              :class="
                subTrack.locked
                  ? 'text-caution bg-caution/15'
                  : track.locked
                    ? 'text-caution/70 bg-caution/10'
                    : ''
              "
              :aria-label="subTrack.locked ? t('timeline.track.unlock') : t('timeline.track.lock')"
              :title="
                subTrack.locked
                  ? t('timeline.track.unlock')
                  : track.locked
                    ? t('timeline.track.lockedByParent')
                    : t('timeline.track.lock')
              "
              :aria-pressed="Boolean(subTrack.locked)"
              data-ui="track-lock-toggle"
              @click.stop="emit('toggle-lock', subTrack.id)"
            >
              <component :is="subTrack.locked || track.locked ? Lock : Unlock" class="size-3" />
            </button>
            <button
              class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 disabled:opacity-30 size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-opacity"
              :disabled="props.isTrackLocked(subTrack.id)"
              :aria-label="t('menus.subTrackDelete')"
              :title="t('menus.subTrackDelete')"
              @click.stop="emit('remove-track', subTrack.id)"
            >
              <Trash2 class="size-3" />
            </button>
            <TimelineTrackResizeHandle
              :height="getTrackHeight(subTrack.id)"
              :track-name="subTrack.name"
              :controls="`timeline-track-header-${subTrack.id} timeline-track-row-${subTrack.id}`"
              @resize="emit('resize-track', subTrack.id, $event)"
            />
          </div>
          <div
            v-for="channel in props.getTrackExpandedChannels(subTrack.id)"
            :key="`${subTrack.id}-ch-${channel}`"
            class="h-8 bg-muted/25 border-b border-divider flex items-center justify-between gap-1.5 pl-9 pr-2 text-xs text-muted-foreground shrink-0 cursor-pointer hover:bg-accent/40 transition-colors"
            :class="{
              'opacity-55': !subTrack.visible || !track.visible,
              'bg-primary/10 text-foreground':
                props.selectedTrackId === subTrack.id && props.selectedKeyframeChannel === channel
            }"
            :data-channel-header="channel"
            :data-channel-track-id="subTrack.id"
            :title="getChannelLabel(subTrack, channel)"
            @click="emit('focus-channel', subTrack.id, channel)"
          >
            <div class="min-w-0 flex items-center gap-1.5">
              <span class="size-1.5 rounded-full shrink-0" :class="getChannelDotClass(channel)" aria-hidden="true"></span>
              <span class="truncate text-[11px] font-medium">{{ getChannelLabel(subTrack, channel) }}</span>
            </div>
            <div v-if="isPropertyKeyframeChannel(channel)" class="flex items-center gap-0.5 shrink-0" @click.stop>
              <button
                type="button"
                class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                :disabled="!props.canSeekChannelKeyframe(subTrack, channel, -1)"
                :title="t('timeline.channels.prevKeyframe')"
                :aria-label="t('timeline.channels.prevKeyframe')"
                :data-ui="`channel-kf-prev-${channel}`"
                @click="emit('seek-channel-keyframe', subTrack.id, channel, -1)"
              >
                <ChevronLeft class="size-3" />
              </button>
              <button
                type="button"
                class="size-5 inline-flex items-center justify-center rounded-sm hover:bg-accent disabled:opacity-30"
                :disabled="!props.canEditTrackChannel(subTrack)"
                :title="
                  props.isChannelKeyframeActiveAtPlayhead(subTrack, channel)
                    ? t('timeline.channels.removeKeyframe', { channel: getChannelLabel(subTrack, channel) })
                    : t('timeline.channels.addKeyframe', { channel: getChannelLabel(subTrack, channel) })
                "
                :aria-label="
                  props.isChannelKeyframeActiveAtPlayhead(subTrack, channel)
                    ? t('timeline.channels.removeKeyframe', { channel: getChannelLabel(subTrack, channel) })
                    : t('timeline.channels.addKeyframe', { channel: getChannelLabel(subTrack, channel) })
                "
                :aria-pressed="props.isChannelKeyframeActiveAtPlayhead(subTrack, channel)"
                data-ui="channel-kf-toggle"
                :data-channel="channel"
                @click="emit('toggle-channel-keyframe', subTrack.id, channel)"
              >
                <span
                  class="size-2 rotate-45 rounded-[1px] border transition-colors"
                  :class="
                    props.isChannelKeyframeActiveAtPlayhead(subTrack, channel)
                      ? getChannelDiamondClass(channel)
                      : 'border-muted-foreground/70 bg-transparent'
                  "
                ></span>
              </button>
              <button
                type="button"
                class="size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                :disabled="!props.canSeekChannelKeyframe(subTrack, channel, 1)"
                :title="t('timeline.channels.nextKeyframe')"
                :aria-label="t('timeline.channels.nextKeyframe')"
                :data-ui="`channel-kf-next-${channel}`"
                @click="emit('seek-channel-keyframe', subTrack.id, channel, 1)"
              >
                <ChevronRight class="size-3" />
              </button>
            </div>
          </div>
        </template>
      </CollapsibleContent>
      <div
        v-if="
          trackIndex === props.tracks.length - 1 &&
          dropInsertSlot === props.tracks.length &&
          isEffectiveDropSlot(props.tracks.length)
        "
        class="pointer-events-none absolute inset-x-0 bottom-0 z-50 h-0.5 bg-primary"
        data-ui="track-drop-indicator"
      ></div>
    </Collapsible>

    <button
      @click="emit('add-track')"
      class="w-full h-8 flex items-center justify-center gap-1 text-xs text-muted-foreground hover:text-primary hover:bg-accent transition-colors mt-1 shrink-0"
    >
      <Plus class="size-3" />
      {{ t("timeline.addTrack") }}
    </button>

    <!-- 底部占位，防止内容被遮挡 -->
    <div class="h-20 shrink-0"></div>
  </div>
</template>
