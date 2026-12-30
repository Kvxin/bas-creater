<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { onClickOutside } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { useCommandLabels } from "@/composables/useEditorCommands";
import {
  Check,
  BetweenHorizontalStart,
  ChevronDown,
  Pencil,
  Play,
  Pause,
  Repeat,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  RotateCcw
} from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DEFAULT_PREVIEW_PLAYBACK_RATE, PREVIEW_PLAYBACK_RATES, parseTimelineJumpInput } from "@/core/timeline";
import AudioMonitorControls from "./AudioMonitorControls.vue";
import type { AudioMonitorPreferences, computePeakMeterState } from "@/core/metronomeSchedule";
import type { TimelineDisplayMode } from "@/types/timeline";
import {
  CANVAS_MAX_SIZE,
  CANVAS_MIN_SIZE,
  CANVAS_PRESETS,
  ZOOM_PRESETS,
  clampCanvasDimension,
  type CanvasPreset
} from "./previewConstants";

const props = defineProps<{
  monitorPrefs: AudioMonitorPreferences;
  meter: ReturnType<typeof computePeakMeterState>;
  hasMonitorMarkers: boolean;
  currentTimecode: string;
  durationTimecode: string;
  isPlaying: boolean;
  playbackRate: number;
  loopEnabled: boolean;
  zoomDisplayLabel: string;
  isAtFit: boolean;
  zoomPercent: number;
  canvasWidth: number;
  canvasHeight: number;
  fps: number;
  timeDisplayMode: TimelineDisplayMode;
  durationMs: number;
}>();

const emit = defineEmits<{
  (e: "update-monitor", patch: Partial<AudioMonitorPreferences>): void;
  (e: "play-from-start"): void;
  (e: "seek-to-start"): void;
  (e: "step-prev-frame"): void;
  (e: "toggle-play"): void;
  (e: "play-around"): void;
  (e: "step-next-frame"): void;
  (e: "skip-forward"): void;
  (e: "toggle-loop"): void;
  (e: "set-playback-rate", rate: number): void;
  (e: "cycle-time-mode"): void;
  (e: "seek-to-time", timeMs: number): void;
  (e: "fit-to-screen"): void;
  (e: "set-viewport-percent", percent: number): void;
  (e: "set-canvas-resolution", width: number, height: number): void;
}>();

const { t } = useI18n();
const { combo, shortcutText } = useCommandLabels();
const prevFrameTitle = computed(() => t("preview.playback.prevFrame", {
  shortcut: shortcutText("previousFrame"), ten: props.isPlaying ? combo("backTen") : shortcutText("backTen")
}));
const nextFrameTitle = computed(() => t("preview.playback.nextFrame", {
  shortcut: shortcutText("nextFrame"), ten: props.isPlaying ? combo("forwardTen") : shortcutText("forwardTen")
}));
const rateTitle = computed(() => t("preview.playback.rate", {
  rate: props.playbackRate, slower: combo("slower"), faster: combo("faster")
}));
const playAroundTitle = computed(() => t("audio.playAround", { shortcut: combo("playAround") }));
const loopTitle = computed(() => t("preview.playback.loop", { shortcut: combo("loop") }));

type PreviewMenu = "rate" | "zoom" | "resolution";
const activeMenu = ref<PreviewMenu | null>(null);
const settingsRef = ref<HTMLElement | null>(null);
const resolutionMenuRef = ref<HTMLElement | null>(null);
const toggleMenu = (menu: PreviewMenu) => {
  activeMenu.value = activeMenu.value === menu ? null : menu;
};

const isEditingTimecode = ref(false);
const timecodeDraft = ref(props.currentTimecode);
const timecodeInputRef = ref<InstanceType<typeof Input> | null>(null);
const TIME_MODE_CLICK_DELAY_MS = 220;
let timeModeClickTimer: ReturnType<typeof setTimeout> | null = null;

const clearTimeModeClickTimer = () => {
  if (timeModeClickTimer !== null) {
    clearTimeout(timeModeClickTimer);
    timeModeClickTimer = null;
  }
};

onUnmounted(() => {
  clearTimeModeClickTimer();
});

const handleTimecodeClick = (event: MouseEvent) => {
  // 键盘触发（detail === 0）立即切换；鼠标单击延后至双击窗口外再切换，防止双击编辑时意外翻转显示模式。
  if (event.detail === 0) {
    clearTimeModeClickTimer();
    emit("cycle-time-mode");
    return;
  }
  if (event.detail > 1) {
    clearTimeModeClickTimer();
    return;
  }
  clearTimeModeClickTimer();
  timeModeClickTimer = setTimeout(() => {
    timeModeClickTimer = null;
    emit("cycle-time-mode");
  }, TIME_MODE_CLICK_DELAY_MS);
};

const startTimecodeEdit = () => {
  clearTimeModeClickTimer();
  timecodeDraft.value = props.currentTimecode;
  isEditingTimecode.value = true;
  nextTick(() => {
    timecodeInputRef.value?.focus();
    timecodeInputRef.value?.select();
  });
};

const cancelTimecodeEdit = () => {
  isEditingTimecode.value = false;
  timecodeDraft.value = props.currentTimecode;
};

const commitTimecodeEdit = () => {
  if (!isEditingTimecode.value) return;
  const parsedMs = parseTimelineJumpInput(timecodeDraft.value, {
    mode: props.timeDisplayMode,
    fps: props.fps,
    durationMs: props.durationMs
  });
  isEditingTimecode.value = false;
  if (parsedMs !== null) {
    emit("seek-to-time", parsedMs);
  }
  timecodeDraft.value = props.currentTimecode;
};

const editWidth = ref<number | string>(props.canvasWidth);
const editHeight = ref<number | string>(props.canvasHeight);

watch(
  () => [props.canvasWidth, props.canvasHeight] as const,
  ([width, height]) => {
    editWidth.value = width;
    editHeight.value = height;
  }
);

onClickOutside(settingsRef, () => {
  activeMenu.value = null;
});

const currentPresetLabel = computed(() => {
  const match = CANVAS_PRESETS.find(p => p.width === props.canvasWidth && p.height === props.canvasHeight);
  return match?.label ?? null;
});

const canvasSizeLabel = computed(() => currentPresetLabel.value ?? `${props.canvasWidth}×${props.canvasHeight}`);

const isCanvasPresetSelected = (preset: CanvasPreset) =>
  props.canvasWidth === preset.width && props.canvasHeight === preset.height;

const isZoomPresetSelected = (preset: number) => !props.isAtFit && props.zoomPercent === preset;

const applyCustomResolution = () => {
  const w = clampCanvasDimension(editWidth.value);
  const h = clampCanvasDimension(editHeight.value);
  editWidth.value = w;
  editHeight.value = h;
  if (document.activeElement instanceof HTMLElement && resolutionMenuRef.value?.contains(document.activeElement)) {
    document.activeElement.blur();
  }
  emit("set-canvas-resolution", w, h);
  activeMenu.value = null;
};
</script>

<template>
  <div
    class="preview-playback z-20 grid shrink-0 items-center gap-x-3 border-t border-divider bg-panel px-3 text-foreground"
    data-ui="preview-playback"
  >
    <!-- Left: Timecode -->
    <div class="preview-timecode flex min-w-0 items-center gap-1 font-mono text-xs tabular-nums select-none">
      <Input
        v-if="isEditingTimecode"
        ref="timecodeInputRef"
        v-model="timecodeDraft"
        type="text"
        :aria-label="t('preview.timecode.inputLabel')"
        class="h-7 w-28 shrink-0 px-1.5 py-0.5 font-mono text-xs tabular-nums select-text"
        data-ui="preview-timecode-input"
        @keydown.enter.prevent.stop="commitTimecodeEdit"
        @keydown.esc.prevent.stop="cancelTimecodeEdit"
        @blur="commitTimecodeEdit"
      />
      <button
        v-else
        type="button"
        @click="handleTimecodeClick"
        @dblclick.prevent="startTimecodeEdit"
        class="shrink-0 rounded-sm border border-transparent bg-surface px-1.5 py-1 font-medium text-foreground transition-colors hover:border-border hover:bg-accent"
        :title="t('preview.timecode.triggerTitle')"
        data-ui="preview-timecode-mode"
      >
        {{ props.currentTimecode }}
      </button>
      <span class="text-muted-foreground/60">/</span>
      <span class="truncate text-muted-foreground" :title="props.durationTimecode">{{ props.durationTimecode }}</span>
      <button
        v-if="!isEditingTimecode"
        type="button"
        class="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :title="t('preview.timecode.inputLabel')"
        :aria-label="t('preview.timecode.inputLabel')"
        data-ui="preview-timecode-edit"
        @click="startTimecodeEdit"
      >
        <Pencil class="size-3" />
      </button>
    </div>

    <!-- Center: Transport -->
    <div class="preview-transport flex flex-wrap items-center justify-center gap-0.5">
      <button @click="emit('play-from-start')" class="transport-button" :title="t('preview.playback.fromStart')">
        <RotateCcw class="size-3.5" />
      </button>
      <button @click="emit('seek-to-start')" class="transport-button" :title="t('preview.playback.seekToStart')">
        <SkipBack class="size-3.5 fill-current" />
      </button>
      <button
        @click="emit('step-prev-frame')"
        class="transport-button"
        :title="prevFrameTitle"
        data-ui="preview-prev-frame"
      >
        <StepBack class="size-3.5" />
      </button>
      <button
        @click="emit('toggle-play')"
        class="preview-play-button mx-1 inline-flex h-7 w-9 items-center justify-center rounded-sm text-primary-foreground transition-colors"
        :title="props.isPlaying ? t('preview.playback.pause') : t('preview.playback.play')"
      >
        <Pause v-if="props.isPlaying" class="size-3.5 fill-current" />
        <Play v-else class="ml-0.5 size-3.5 fill-current" />
      </button>
      <button
        @click="emit('step-next-frame')"
        class="transport-button"
        :title="nextFrameTitle"
        data-ui="preview-next-frame"
      >
        <StepForward class="size-3.5" />
      </button>
      <button @click="emit('skip-forward')" class="transport-button" :title="t('preview.playback.skipForward')">
        <SkipForward class="size-3.5 fill-current" />
      </button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        class="transport-button"
        data-ui="play-around"
        :disabled="!props.durationMs"
        :title="playAroundTitle"
        :aria-label="playAroundTitle"
        @click="emit('play-around')"
      >
        <BetweenHorizontalStart class="size-3.5" />
      </Button>
      <button
        type="button"
        @click="emit('toggle-loop')"
        class="transport-button border"
        :class="
          props.loopEnabled
            ? 'border-secondary-border bg-secondary text-secondary-foreground hover:bg-secondary hover:text-secondary-foreground'
            : 'border-transparent'
        "
        :aria-pressed="props.loopEnabled"
        :aria-label="loopTitle"
        :title="loopTitle"
        data-ui="preview-loop-toggle"
      >
        <Repeat class="size-3.5" />
      </button>
      <AudioMonitorControls
        :preferences="props.monitorPrefs"
        :meter="props.meter"
        :has-markers="props.hasMonitorMarkers"
        @update="emit('update-monitor', $event)"
      />
    </div>

    <!-- Right: Playback speed, zoom and resolution -->
    <div ref="settingsRef" class="preview-settings flex items-center gap-1.5 justify-self-end" @keydown.esc="activeMenu = null">
      <div class="relative">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          class="preview-menu-trigger min-w-16 font-mono tabular-nums"
          :class="{ 'border-secondary-border bg-secondary text-secondary-foreground': playbackRate !== DEFAULT_PREVIEW_PLAYBACK_RATE }"
          :title="rateTitle"
          :aria-label="rateTitle"
          :aria-expanded="activeMenu === 'rate'"
          data-ui="preview-rate-trigger"
          @click.stop="toggleMenu('rate')"
        >
          <span>{{ playbackRate }}×</span>
          <ChevronDown class="size-3.5" />
        </Button>
        <div
          v-if="activeMenu === 'rate'"
          class="preview-menu absolute bottom-full left-0 z-50 mb-2 w-24 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground"
          data-ui="preview-rate-menu"
        >
          <Button
            v-for="rate in PREVIEW_PLAYBACK_RATES"
            :key="rate"
            type="button"
            variant="ghost"
            size="sm"
            class="w-full justify-between font-mono tabular-nums transition-colors"
            :class="{ 'bg-accent text-accent-foreground': rate === playbackRate }"
            :aria-pressed="rate === playbackRate"
            @click.stop="emit('set-playback-rate', rate); activeMenu = null"
          >
            {{ rate }}×
            <Check v-if="rate === playbackRate" class="size-3.5" />
          </Button>
        </div>
      </div>
      <!-- Zoom Select -->
      <div class="relative">
        <button
          @click.stop="toggleMenu('zoom')"
          class="preview-menu-trigger"
          :aria-expanded="activeMenu === 'zoom'"
          :title="t('preview.zoom.menu')"
        >
          <span>{{ props.zoomDisplayLabel }}</span>
          <ChevronDown class="size-3.5 text-muted-foreground" />
        </button>
        <div
          v-if="activeMenu === 'zoom'"
          class="preview-menu absolute right-0 bottom-full z-50 mb-2 w-44 overflow-hidden rounded-lg border border-border bg-popover p-1.5 text-popover-foreground"
        >
          <button
            @click.stop="
              emit('fit-to-screen');
              activeMenu = null;
            "
            :class="[
              'flex h-8 w-full items-center justify-between rounded-sm px-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground',
              props.isAtFit ? 'bg-accent text-accent-foreground' : ''
            ]"
          >
            <span>{{ t("preview.zoom.fit") }}</span>
            <Check v-if="props.isAtFit" class="size-4" />
          </button>
          <div class="my-1.5 h-px bg-border"></div>
          <button
            v-for="preset in ZOOM_PRESETS"
            :key="preset"
            @click.stop="
              emit('set-viewport-percent', preset);
              activeMenu = null;
            "
            :class="[
              'flex h-8 w-full items-center justify-between rounded-sm px-2.5 text-left font-mono text-sm tabular-nums transition-colors hover:bg-accent hover:text-accent-foreground',
              isZoomPresetSelected(preset) ? 'bg-accent text-accent-foreground' : ''
            ]"
          >
            <span>{{ preset }}%</span>
            <Check v-if="isZoomPresetSelected(preset)" class="size-4" />
          </button>
        </div>
      </div>

      <!-- Resolution -->
      <div class="relative" ref="resolutionMenuRef">
        <button
          @click.stop="toggleMenu('resolution')"
          class="preview-menu-trigger"
          :aria-expanded="activeMenu === 'resolution'"
          :title="t('preview.resolution.menu')"
          data-ui="preview-resolution-trigger"
        >
          <span>{{ canvasSizeLabel }}</span>
          <ChevronDown class="size-3.5 text-muted-foreground" />
        </button>
        <div
          v-if="activeMenu === 'resolution'"
          class="preview-menu absolute right-0 bottom-full z-50 mb-2 w-72 overflow-hidden rounded-lg border border-border bg-popover p-2 text-popover-foreground"
        >
          <!-- 快捷预设 -->
          <div class="flex flex-col gap-1">
            <button
              v-for="preset in CANVAS_PRESETS"
              :key="preset.label"
              @click.stop="
                emit('set-canvas-resolution', preset.width, preset.height);
                activeMenu = null;
              "
              :class="[
                'flex h-10 w-full items-center gap-3 rounded-sm px-2.5 text-left transition-colors hover:bg-accent hover:text-accent-foreground',
                isCanvasPresetSelected(preset) ? 'bg-accent text-accent-foreground' : ''
              ]"
            >
              <span :class="['shrink-0 rounded-[2px] border border-current opacity-70', preset.previewClass]"></span>
              <span class="min-w-0 flex-1">
                <span class="block font-mono text-sm tabular-nums">{{ preset.label }}</span>
                <span class="block text-xs text-muted-foreground">{{ preset.aspect }}</span>
              </span>
              <Check v-if="isCanvasPresetSelected(preset)" class="size-4 shrink-0" />
            </button>
          </div>
          <div class="my-2 h-px bg-border"></div>
          <!-- 自定义宽高 -->
          <div class="grid grid-cols-[1fr_auto_1fr_2.25rem] items-end gap-2">
            <label class="min-w-0">
              <span class="mb-1 block text-xs text-muted-foreground">{{ t("preview.resolution.width") }}</span>
              <input
                v-model.number="editWidth"
                type="number"
                :min="CANVAS_MIN_SIZE"
                :max="CANVAS_MAX_SIZE"
                inputmode="numeric"
                :aria-label="t('preview.resolution.canvasWidth')"
                data-ui="preview-resolution-width"
                class="h-8 w-full rounded-sm border border-border bg-input px-2 text-center font-mono text-xs tabular-nums text-foreground [appearance:textfield] focus:border-ring focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                @keydown.enter.stop="applyCustomResolution()"
              />
            </label>
            <span class="pb-2 text-xs text-muted-foreground">×</span>
            <label class="min-w-0">
              <span class="mb-1 block text-xs text-muted-foreground">{{ t("preview.resolution.height") }}</span>
              <input
                v-model.number="editHeight"
                type="number"
                :min="CANVAS_MIN_SIZE"
                :max="CANVAS_MAX_SIZE"
                inputmode="numeric"
                :aria-label="t('preview.resolution.canvasHeight')"
                data-ui="preview-resolution-height"
                class="h-8 w-full rounded-sm border border-border bg-input px-2 text-center font-mono text-xs tabular-nums text-foreground [appearance:textfield] focus:border-ring focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                @keydown.enter.stop="applyCustomResolution()"
              />
            </label>
            <button
              @click.stop="applyCustomResolution()"
              class="inline-flex size-8 items-center justify-center rounded-sm bg-primary text-primary-foreground transition-colors hover:brightness-110"
              :title="t('preview.resolution.applyCustomSize')"
              data-ui="preview-resolution-apply"
            >
              <Check class="size-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-playback {
  min-height: 3rem;
  grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr);
  grid-template-areas: "time transport settings";
}

.preview-timecode {
  grid-area: time;
}

.preview-transport {
  grid-area: transport;
  justify-self: center;
}

.preview-transport .transport-button {
  border-radius: var(--radius-sm);
}

.preview-settings {
  grid-area: settings;
}

.preview-play-button {
  background: var(--primary-button);
}

.preview-play-button:hover {
  background: var(--primary-button-hover);
}

.preview-play-button:active {
  background: color-mix(in oklab, var(--primary-button-hover) 84%, black);
}

.preview-menu-trigger {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;
  padding-inline: 0.375rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  transition: background-color var(--motion-fast) ease, border-color var(--motion-fast) ease;
}

.preview-menu-trigger:hover {
  background: var(--accent);
}

.preview-menu-trigger[aria-expanded="true"],
.preview-menu-trigger.bg-secondary {
  border-color: var(--secondary-border);
  background: var(--secondary);
}

.preview-menu {
  max-width: calc(100cqw - 1.5rem);
  max-height: calc(100cqh - 3.5rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.2);
}

.preview-playback button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

@container preview-panel (width < 52rem) {
  .preview-playback {
    grid-template-columns: minmax(0, 1fr) max-content;
    grid-template-areas:
      "transport transport"
      "time settings";
    gap: 0.25rem 0.5rem;
    padding-block: 0.25rem;
  }
}

@container preview-panel (width < 28rem) {
  .preview-playback {
    padding-inline: 0.25rem;
  }

  .preview-transport .transport-button {
    width: 1.5rem;
  }

  .preview-timecode input {
    width: 6rem;
  }

  .preview-timecode > span {
    display: none;
  }

  .preview-menu-trigger {
    gap: 0.125rem;
    padding-inline: 0.25rem;
  }
}

@container preview-panel (width < 22rem) {
  .preview-playback {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: "transport" "time" "settings";
  }
  .preview-settings, .preview-timecode {
    justify-self: center;
  }
}
</style>
