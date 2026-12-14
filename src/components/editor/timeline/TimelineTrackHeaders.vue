<script setup lang="ts">
import { ref } from "vue";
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
  Video,
  Camera,
  ListTree
} from "lucide-vue-next";
import type {
  KeyframeChannelId,
  PropertyKeyframeChannelId,
  TimelineSubTrack,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import { KEYFRAME_CHANNEL_SHORTCUTS, isPropertyKeyframeChannel } from "@/core/keyframeChannels";
import { areSubTracksExpanded } from "@/core/timelineTracks";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import TimelineTrackResizeHandle from "./TimelineTrackResizeHandle.vue";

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
}>();

const emit = defineEmits<{
  (e: "select-track", trackId: string): void;
  (e: "rename-track", trackId: string): void;
  (e: "toggle-track-effect-menu", event: MouseEvent, track: TimelineTrack): void;
  (e: "toggle-expand", trackId: string): void;
  (e: "toggle-visibility", trackId: string): void;
  (e: "toggle-mute", trackId: string): void;
  (e: "remove-track", trackId: string): void;
  (e: "toggle-sub-tracks", trackId: string): void;
  (e: "add-track"): void;
  (e: "track-contextmenu", event: MouseEvent, trackId: string): void;
  (e: "resize-track", trackId: string, height: number): void;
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

const CHANNEL_DOT_CLASS: Record<KeyframeChannelId, string> = {
  position: "bg-sky-400",
  scale: "bg-emerald-400",
  rotation: "bg-amber-400",
  opacity: "bg-violet-400",
  style: "bg-pink-400",
  effects: "bg-primary"
};

const CHANNEL_DIAMOND_ACTIVE_CLASS: Record<PropertyKeyframeChannelId, string> = {
  position: "border-sky-400 bg-sky-400",
  scale: "border-emerald-400 bg-emerald-400",
  rotation: "border-amber-400 bg-amber-400",
  opacity: "border-violet-400 bg-violet-400",
  style: "border-pink-400 bg-pink-400"
};

const getChannelLabel = (track: TimelineTrack, channel: KeyframeChannelId) => {
  if (track.kind === "camera" && channel === "scale") return t("timeline.channels.cameraFov");
  if (channel === "position") return t("timeline.channels.position");
  if (channel === "scale") return t("timeline.channels.scale");
  if (channel === "rotation") return t("timeline.channels.rotation");
  if (channel === "opacity") return t("timeline.channels.opacity");
  if (channel === "style") return t("timeline.channels.style");
  return t("timeline.channels.effects");
};

const getChannelTooltip = (track: TimelineTrack, channel: KeyframeChannelId) => {
  const label = getChannelLabel(track, channel);
  const shortcut = KEYFRAME_CHANNEL_SHORTCUTS[channel];
  return shortcut ? `${label} · ${t("timeline.channels.shortcutHint", { key: shortcut })}` : label;
};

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
      v-for="track in props.tracks"
      :key="track.id"
      :open="areSubTracksExpanded(track)"
      class="contents"
      @update:open="(open: boolean) => open !== areSubTracksExpanded(track) && emit('toggle-sub-tracks', track.id)"
    >
        <div
          class="relative grid grid-cols-[1rem_minmax(0,1fr)_1.25rem_1.25rem_1.25rem_1.25rem_1.25rem] items-center gap-0.5 px-2 text-xs group border-b border-divider hover:bg-accent/50 transition-colors shrink-0"
          :class="{
            'text-muted-foreground/55': !track.visible,
            'bg-secondary': props.selectedTrackId === track.id
          }"
          :id="`timeline-track-header-${track.id}`"
          :data-track-header-id="track.id"
          :style="{ height: `${getTrackHeight(track.id)}px` }"
          @contextmenu="emit('track-contextmenu', $event, track.id)"
        >
          <button
            @click="emit('toggle-expand', track.id)"
            class="size-5 hover:bg-accent rounded-sm transition-colors inline-flex items-center justify-center"
            :aria-label="t('timeline.track.expand')"
          >
            <component :is="track.expanded ? ChevronDown : ChevronRight" class="size-3 text-muted-foreground" />
          </button>

          <div class="min-w-0 flex items-center gap-1">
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
          <span
            class="size-5 inline-flex items-center justify-center rounded-sm border border-border/70 bg-background/80 text-muted-foreground"
            :aria-label="t('timeline.track.typeLockedAria', { type: getTrackTypeLabel(track) })"
            :title="t('timeline.track.typeLockedTitle', { type: getTrackTypeLabel(track) })"
          >
            <component :is="getTrackTypeIcon(track)" class="size-3" />
          </span>
          <span
            class="size-5 inline-flex items-center justify-center rounded-sm border border-border/50 bg-background/50 text-muted-foreground/45"
            :title="t('timeline.track.videoPlaceholder')"
            :aria-label="t('timeline.track.videoPlaceholder')"
          >
            <Video class="size-3" />
          </span>
          <button
            class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-opacity"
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
          :title="getChannelTooltip(track, channel)"
          @click="emit('focus-channel', track.id, channel)"
        >
          <div class="min-w-0 flex items-center gap-1.5">
            <span class="size-1.5 rounded-full shrink-0" :class="CHANNEL_DOT_CLASS[channel]" aria-hidden="true"></span>
            <span class="truncate text-[11px] font-medium">{{ getChannelLabel(track, channel) }}</span>
            <kbd
              v-if="KEYFRAME_CHANNEL_SHORTCUTS[channel]"
              class="rounded-[2px] border border-border/70 bg-background/70 px-1 py-0 text-[9px] font-mono leading-tight text-muted-foreground shrink-0"
            >
              {{ KEYFRAME_CHANNEL_SHORTCUTS[channel] }}
            </kbd>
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
                    ? CHANNEL_DIAMOND_ACTIVE_CLASS[channel]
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
          <span
            v-else
            class="rounded-sm border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-primary shrink-0"
          >
            FX {{ props.getTrackEffectCount(track) }}
          </span>
        </div>

      <CollapsibleContent v-if="track.subTracks?.length" class="contents">
        <template v-for="(subTrack, subIndex) in track.subTracks" :key="subTrack.id">
          <div
            class="relative grid grid-cols-[1rem_minmax(0,1fr)_1.25rem_1.25rem] items-center gap-0.5 pl-6 pr-2 text-xs group border-b border-divider bg-muted/15 hover:bg-accent/50 transition-colors shrink-0"
            :class="{
              'text-muted-foreground/55': !subTrack.visible || !track.visible,
              'bg-secondary': props.selectedTrackId === subTrack.id
            }"
            :id="`timeline-track-header-${subTrack.id}`"
            :data-track-header-id="subTrack.id"
            :data-sub-track-kind="subTrack.kind"
            :style="{ height: `${getTrackHeight(subTrack.id)}px` }"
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
              class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 size-5 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-opacity"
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
            :title="getChannelTooltip(subTrack, channel)"
            @click="emit('focus-channel', subTrack.id, channel)"
          >
            <div class="min-w-0 flex items-center gap-1.5">
              <span class="size-1.5 rounded-full shrink-0" :class="CHANNEL_DOT_CLASS[channel]" aria-hidden="true"></span>
              <span class="truncate text-[11px] font-medium">{{ getChannelLabel(subTrack, channel) }}</span>
              <kbd
                v-if="KEYFRAME_CHANNEL_SHORTCUTS[channel]"
                class="rounded-[2px] border border-border/70 bg-background/70 px-1 py-0 text-[9px] font-mono leading-tight text-muted-foreground shrink-0"
              >
                {{ KEYFRAME_CHANNEL_SHORTCUTS[channel] }}
              </kbd>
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
                      ? CHANNEL_DIAMOND_ACTIVE_CLASS[channel]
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
