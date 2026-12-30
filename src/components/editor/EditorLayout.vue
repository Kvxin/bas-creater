<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEventListener, useDark } from "@vueuse/core";
import { Archive, ArrowLeft, Check, Cloud, Download, FileDown, Loader2, MessageSquareText, Search, Settings } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import CommandPaletteDialog from "@/components/dialogs/CommandPaletteDialog.vue";
import ShortcutsDialog from "@/components/dialogs/ShortcutsDialog.vue";
import { provideEditorCommands, useCommandLabels } from "@/composables/useEditorCommands";
import ResourcesPanel from "./ResourcesPanel.vue";
import PreviewPanel from "./PreviewPanel.vue";
import PropertiesPanel from "./PropertiesPanel.vue";
import TimelinePanel from "./TimelinePanel.vue";
import WindowControls from "./WindowControls.vue";
import HistoryPopover from "./HistoryPopover.vue";
import AssetBundleDialog from "./AssetBundleDialog.vue";
import BasExportDialog from "@/components/dialogs/BasExportDialog.vue";
import { bundleProject } from "@/services/storage/projectBundle";
import { useTitleBarDrag } from "@/composables/useTitleBarDrag";
import { useI18n } from "vue-i18n";
import SettingsView from "@/views/SettingsView.vue";
import { registerUpdatePreparation } from "@/services/updatePreparation";
import { useProjectAutoSave } from "@/composables/useProjectAutoSave";
import { useTimelineStore } from "@/stores/timeline";
import { useAudioStore } from "@/stores/audio";
import { useAppDialogStore } from "@/stores/appDialog";
import { isDesktopApp } from "@/utils/desktop";
import { formatErrorMessage, resolveStructuredErrorMessage } from "@/utils/errorMessage";
import { useWindowPreferencesStore } from "@/stores/windowPreferences";

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const autoSave = useProjectAutoSave(props.projectId);
const saveErrorMessage = computed(() =>
  autoSave.lastError.value
    ? resolveStructuredErrorMessage(autoSave.lastError.value, "projects.saveFailed")
    : formatErrorMessage(autoSave.lastSaveError.value, { fallbackKey: "projects.saveFailed" })
);
const loadErrorMessage = computed(() =>
  autoSave.lastError.value
    ? resolveStructuredErrorMessage(autoSave.lastError.value, "projects.loadFailed")
    : t("projects.loadFailed")
);
const isReady = ref(false);
const loadFailed = ref(false);
const isLeaving = ref(false);
const timelineStore = useTimelineStore();
const audioStore = useAudioStore();
const appDialog = useAppDialogStore();
const isExportDialogOpen = ref(false);
const isBundleDialogOpen = ref(false);
const collectProject = () => bundleProject(props.projectId, autoSave.getProjectSnapshot);
const exportAudioResourceIds = computed(() => autoSave.getProjectSnapshot().audioMeta.map(audio => audio.id));
const isSettingsOpen = ref(false);
// 原生 Linux 标题栏由桌面环境处理拖动；其余模式使用应用页头。
const isDesktop = isDesktopApp();
const windowPreferences = useWindowPreferencesStore();
const hasCustomWindowControls = computed(() => windowPreferences.hasCustomControls);
const hasTrafficLights = computed(() => windowPreferences.hasTrafficLights);
const titleBarListeners = useTitleBarDrag(() => windowPreferences.usesCustomTitleBar);

const openExportDialog = () => {
  isExportDialogOpen.value = true;
};
const exportProjectBackup = async () => {
  if (!(await autoSave.saveNow())) {
    await appDialog.alert(saveErrorMessage.value);
    return;
  }
  try {
    await autoSave.exportBackup();
  } catch (error) {
    await appDialog.alert(formatErrorMessage(error, { fallbackKey: "projects.exportFailed" }));
  }
};

let unlistenClose: (() => void) | undefined;
let unmounted = false;
let allowWindowClose = false;

const flushBeforeLeaving = async (): Promise<boolean> => {
  if (!isReady.value && !loadFailed.value) return false;
  if (!loadFailed.value) {
    while (autoSave.isDirty.value || autoSave.saveStatus.value === "saving") {
      if (!(await autoSave.saveNow())) {
        return await appDialog.confirm(`${saveErrorMessage.value}\n\n${t("projects.discardAfterSaveFailed")}`, {
          destructive: true
        });
      }
    }
  }
  return true;
};

const unregisterUpdatePreparation = registerUpdatePreparation(async () => {
  timelineStore.isPlaying = false;
  if (!isReady.value || loadFailed.value) return false;
  if (!(await autoSave.saveNow())) return false;
  return !autoSave.isDirty.value;
});

onMounted(async () => {
  if (isDesktop) {
    const appWindow = getCurrentWindow();
    try {
      const unlisten = await appWindow.onCloseRequested(async event => {
        if (allowWindowClose) return;
        event.preventDefault();
        if (isLeaving.value) return;
        isLeaving.value = true;
        try {
          if (await flushBeforeLeaving()) {
            allowWindowClose = true;
            await appWindow.close();
          }
        } catch (error) {
          allowWindowClose = false;
          console.error("[Editor] Failed to close window", error);
        } finally {
          isLeaving.value = false;
        }
      });
      if (unmounted) unlisten();
      else unlistenClose = unlisten;
    } catch (error) {
      console.error("[Editor] Failed to register close handler", error);
    }
  }
  isReady.value = await autoSave.restoreProject();
  loadFailed.value = !isReady.value;
});
onBeforeUnmount(() => {
  unregisterUpdatePreparation();
  unmounted = true;
  unlistenClose?.();
  stopResize();
  timelineStore.isPlaying = false;
  audioStore.clear();
});

const closeProject = async () => {
  if (isLeaving.value) return;
  isLeaving.value = true;
  try {
    if (await flushBeforeLeaving()) emit("close");
  } finally {
    isLeaving.value = false;
  }
};

// Theme
const isDark = useDark({ initialValue: "dark" });
const { paletteTitle } = useCommandLabels();
const commandsAvailable = computed(() => isReady.value && !isLeaving.value && !isSettingsOpen.value);
const { paletteOpen, shortcutsOpen, openPalette } = provideEditorCommands(() => commandsAvailable.value, {
  save: { run: async () => {
    if (!(await autoSave.saveNow()) && !unmounted) await appDialog.alert(saveErrorMessage.value);
  } },
  exportBas: { run: openExportDialog },
  bundle: { run: () => { isBundleDialogOpen.value = true; } },
  settings: { run: () => { isSettingsOpen.value = true; } },
  projects: { run: closeProject },
  theme: { run: () => { isDark.value = !isDark.value; } }
});

// Layout State
const leftWidth = ref(300);
const rightWidth = ref(280);
const bottomHeight = ref(280);
const viewportWidth = ref(window.innerWidth);
const viewportHeight = ref(window.innerHeight);
// 缩小窗口时优先保留预览可用宽度，面板的拖动尺寸仍然独立保存。
const visibleLeftWidth = computed(() => Math.min(leftWidth.value, Math.max(180, viewportWidth.value - 594)));
const visibleRightWidth = computed(() =>
  Math.min(rightWidth.value, Math.max(210, viewportWidth.value - visibleLeftWidth.value - 384))
);
const visibleBottomHeight = computed(() => Math.min(bottomHeight.value, viewportHeight.value * 0.45));
useEventListener("resize", () => {
  viewportWidth.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
});

// Drag State
const isDraggingLeft = ref(false);
const isDraggingRight = ref(false);
const isDraggingBottom = ref(false);

// Resizing Logic
const startResizeLeft = () => {
  isDraggingLeft.value = true;
  document.body.style.cursor = "col-resize";
};
const startResizeRight = () => {
  isDraggingRight.value = true;
  document.body.style.cursor = "col-resize";
};
const startResizeBottom = () => {
  isDraggingBottom.value = true;
  document.body.style.cursor = "row-resize";
};

const stopResize = () => {
  isDraggingLeft.value = false;
  isDraggingRight.value = false;
  isDraggingBottom.value = false;
  document.body.style.cursor = "";
};

useEventListener("mousemove", (e: MouseEvent) => {
  if (isDraggingLeft.value) {
    e.preventDefault();
    const newWidth = e.clientX;
    if (newWidth >= 180 && newWidth <= 600) {
      leftWidth.value = newWidth;
    }
  }
  if (isDraggingRight.value) {
    e.preventDefault();
    const newWidth = window.innerWidth - e.clientX;
    if (newWidth >= 210 && newWidth <= 600) {
      rightWidth.value = newWidth;
    }
  }
  if (isDraggingBottom.value) {
    e.preventDefault();
    const newHeight = window.innerHeight - e.clientY;
    if (newHeight > 100 && newHeight < 600) {
      bottomHeight.value = newHeight;
    }
  }
});

useEventListener("mouseup", stopResize);
useEventListener("mouseleave", stopResize);
</script>

<template>
  <div
    class="h-screen w-screen flex flex-col bg-background text-foreground overflow-hidden font-sans"
    data-ui="editor-shell"
  >
    <!-- Header -->
    <header
      class="h-12 bg-workspace text-foreground flex items-center justify-between shrink-0 z-20 select-none border-b border-border"
      :class="{
        'border-b border-border': isDesktop,
        'pl-[5.5rem]': hasTrafficLights,
        'pl-1 md:pl-3': !hasTrafficLights,
        'pr-1 md:pr-3': !hasCustomWindowControls
      }"
      v-on="titleBarListeners"
      data-ui="title-bar"
    >
      <div class="flex items-center gap-1 lg:gap-2 min-w-0 pr-1">
        <button
          type="button"
          class="size-8 shrink-0 flex items-center justify-center rounded-sm hover:bg-accent"
          :title="t('projects.back')"
          :aria-label="t('projects.back')"
          :disabled="isLeaving || (!isReady && !loadFailed)"
          @click="closeProject"
        >
          <ArrowLeft class="size-4" />
        </button>
        <div class="hidden lg:flex size-8 shrink-0 rounded-sm hover:bg-accent items-center justify-center text-foreground">
          <MessageSquareText class="size-5" />
        </div>
        <h1
          class="min-w-0 px-1 lg:px-2 rounded-sm text-sm leading-8 font-semibold tracking-normal truncate hover:bg-accent"
          :title="autoSave.projectName.value"
        >
          {{ autoSave.projectName.value }}
        </h1>

        <!-- 自动保存状态指示徽章 -->
        <div
          class="flex shrink-0 max-w-[18vw] items-center gap-1.5 lg:px-2 py-1 rounded text-xs text-muted-foreground select-none"
          :title="
            autoSave.saveStatus.value === 'error'
              ? saveErrorMessage
              : autoSave.lastSavedTime.value
                ? t('app.lastSavedAt', { time: autoSave.lastSavedTime.value.toLocaleTimeString() })
                : ''
          "
        >
          <Loader2 v-if="autoSave.saveStatus.value === 'saving'" class="size-3.5 animate-spin text-primary" />
          <Check
            v-else-if="autoSave.saveStatus.value === 'saved' && !autoSave.isDirty.value"
            class="size-3.5 text-constructive"
          />
          <Cloud v-else class="size-3.5 text-muted-foreground/60" />
          <span class="max-lg:sr-only truncate text-[11px]">
            {{
              autoSave.saveStatus.value === "saving"
                ? t("app.saving")
                : autoSave.saveStatus.value === "error"
                  ? saveErrorMessage
                  : autoSave.isDirty.value
                    ? t("app.unsaved")
                    : t("app.saved")
            }}
          </span>
        </div>
        <HistoryPopover v-if="isReady && !isLeaving" :history="autoSave.history" />
      </div>

      <div class="flex h-full shrink-0 items-center gap-0.5 sm:gap-1 md:gap-2">
        <Button type="button" variant="outline" class="max-md:size-7 max-md:px-0" :disabled="!isReady"
          :title="t('projects.collectProject')" :aria-label="t('projects.collectProject')" @click="isBundleDialogOpen = true">
          <Archive class="md:hidden" />
          <span class="max-md:hidden">{{ t("projects.collectProject") }}</span>
        </Button>
        <Button type="button" class="max-md:size-7 max-md:px-0" :title="t('app.export')" :aria-label="t('app.export')"
          @click="openExportDialog">
          <Download class="md:hidden" />
          <span class="max-md:hidden">{{ t("app.export") }}</span>
        </Button>
        <Button type="button" variant="outline" class="max-md:size-7 max-md:px-0" :title="t('projects.exportProject')"
          :aria-label="t('projects.exportProject')" @click="exportProjectBackup">
          <FileDown class="md:hidden" />
          <span class="max-md:hidden">{{ t("projects.exportProject") }}</span>
        </Button>
        <Button v-if="!isSettingsOpen" type="button" variant="ghost" size="icon" class="md:size-8"
          data-ui="open-command-palette" :title="paletteTitle" :aria-label="t('commands.palette')"
          :disabled="!commandsAvailable" @click="openPalette">
          <Search class="size-4" />
        </Button>
        <button
          type="button"
          @click="isSettingsOpen = !isSettingsOpen"
          class="size-8 rounded-sm hover:bg-accent hover:text-accent-foreground transition-colors focus:outline-none focus:ring-1 focus:ring-ring flex items-center justify-center"
          :aria-label="isSettingsOpen ? t('app.backToEditor') : t('app.settings')"
          :title="isSettingsOpen ? t('app.backToEditor') : t('app.settings')"
          :aria-pressed="isSettingsOpen"
        >
          <ArrowLeft v-if="isSettingsOpen" class="size-4" />
          <Settings v-else class="size-4" />
        </button>
        <WindowControls v-if="hasCustomWindowControls" class="ml-1" />
      </div>
    </header>

    <BasExportDialog v-model:open="isExportDialogOpen" :audio-resource-ids="exportAudioResourceIds" />
    <AssetBundleDialog v-model:open="isBundleDialogOpen" :bundle="collectProject" />
    <CommandPaletteDialog v-model:open="paletteOpen" />
    <ShortcutsDialog v-model:open="shortcutsOpen" />

    <!-- Main Content -->
    <div v-if="loadFailed" class="flex-1 flex items-center justify-center px-6 text-center text-destructive">
      {{ loadErrorMessage }}
    </div>
    <SettingsView v-else-if="isSettingsOpen && isReady" v-model:is-dark="isDark" @close="isSettingsOpen = false" />
    <div v-show="!isSettingsOpen && isReady" class="flex-1 flex flex-col min-h-0 relative bg-workspace pb-1.5 pt-1.5">
      <!-- Top Section -->
      <div class="flex-1 flex min-h-0 px-1.5">
        <!-- Left Panel: Resources -->
        <div class="shrink-0 flex min-w-0" :style="{ width: `${visibleLeftWidth}px` }">
          <ResourcesPanel :project-id="props.projectId" :offline-audio="autoSave.importedAudioMeta.value" />
        </div>

        <!-- Resizer -->
        <div
          class="panel-resizer w-1.5 cursor-col-resize z-10 flex items-center justify-center group"
          @mousedown="startResizeLeft"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-valuenow="visibleLeftWidth"
          :aria-valuemin="180"
          :aria-valuemax="Math.min(600, Math.max(180, viewportWidth - 594))"
          @keydown.left.prevent="leftWidth = Math.max(180, visibleLeftWidth - 16)"
          @keydown.right.prevent="leftWidth = Math.min(600, visibleLeftWidth + 16)"
          :aria-label="t('app.resizeResources')"
        >
          <div class="h-8 w-px bg-border group-hover:bg-primary rounded-full"></div>
        </div>

        <!-- Middle Panel: Preview -->
        <div class="flex-1 min-w-0 relative">
          <PreviewPanel />
        </div>

        <!-- Resizer -->
        <div
          class="panel-resizer w-1.5 cursor-col-resize z-10 flex items-center justify-center group"
          @mousedown="startResizeRight"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-valuenow="visibleRightWidth"
          :aria-valuemin="210"
          :aria-valuemax="Math.min(600, Math.max(210, viewportWidth - visibleLeftWidth - 384))"
          @keydown.left.prevent="rightWidth = Math.min(600, visibleRightWidth + 16)"
          @keydown.right.prevent="rightWidth = Math.max(210, visibleRightWidth - 16)"
          :aria-label="t('app.resizeProperties')"
        >
          <div class="h-8 w-px bg-border group-hover:bg-primary rounded-full"></div>
        </div>

        <!-- Right Panel: Properties -->
        <div class="shrink-0 flex min-w-0" :style="{ width: `${visibleRightWidth}px` }">
          <PropertiesPanel />
        </div>
      </div>

      <!-- Bottom Resizer -->
      <div
        class="panel-resizer mx-1.5 h-1.5 cursor-row-resize z-10 flex justify-center items-center group"
        @mousedown="startResizeBottom"
        role="separator"
        tabindex="0"
        aria-orientation="horizontal"
        :aria-valuenow="visibleBottomHeight"
        :aria-valuemin="100"
        :aria-valuemax="Math.min(600, viewportHeight * 0.45)"
        @keydown.up.prevent="bottomHeight = Math.min(600, visibleBottomHeight + 16)"
        @keydown.down.prevent="bottomHeight = Math.max(100, visibleBottomHeight - 16)"
        :aria-label="t('app.resizeTimeline')"
      >
        <div class="w-12 h-px bg-border group-hover:bg-primary rounded-full"></div>
      </div>

      <!-- Bottom Panel: Timeline -->
      <div class="shrink-0 relative px-1.5" :style="{ height: `${visibleBottomHeight}px` }">
        <TimelinePanel />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Prevent text selection while resizing */
:global(body.resizing) {
  user-select: none;
  cursor: col-resize;
}
</style>
