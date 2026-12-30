<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useDark } from "@vueuse/core";
import {
  MessageSquareText, Check, Cloud, Loader2, Settings, ArrowLeft, PanelLeft, PanelBottom, PanelRight,
  Package, FileOutput, Download, Search
} from "lucide-vue-next";
import CommandPaletteDialog from "@/components/dialogs/CommandPaletteDialog.vue";
import ShortcutsDialog from "@/components/dialogs/ShortcutsDialog.vue";
import { provideEditorCommands, useCommandLabels } from "@/composables/useEditorCommands";
import { Button } from "@/components/ui/button";
import { useWorkspaceLayout } from "@/composables/useWorkspaceLayout";
import { useEditorPreferencesStore } from "@/stores/editorPreferences";
import ResourcesPanel from "./ResourcesPanel.vue";
import PreviewPanel from "./PreviewPanel.vue";
import PropertiesPanel from "./PropertiesPanel.vue";
import TimelinePanel from "./TimelinePanel.vue";
import WindowControls from "./WindowControls.vue";
import HistoryPopover from "./HistoryPopover.vue";
import AssetBundleDialog from "./AssetBundleDialog.vue";
import BasExportDialog from "@/components/dialogs/BasExportDialog.vue";
import ParametricShapeDialog from "@/components/dialogs/ParametricShapeDialog.vue";
import { useParametricShapesStore } from "@/stores/parametricShapes";
import { bundleProject } from "@/services/storage/projectBundle";
import { useTitleBarDrag } from "@/composables/useTitleBarDrag";
import { provideInspectorPreview } from "@/composables/useInspectorPreview";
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
const shapes = useParametricShapesStore();
provideInspectorPreview();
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
  shapes.close();
  unregisterUpdatePreparation();
  unmounted = true;
  unlistenClose?.();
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
const { paletteTitle, combo } = useCommandLabels();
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

const preferences = useEditorPreferencesStore();
const sceneMode = ref(false);
const { visible, floating, shown, toggle, startResize, resizeBy, resetPanel } = useWorkspaceLayout(
  () => isReady.value && !isSettingsOpen.value && !isLeaving.value,
  () => sceneMode.value
);
const controls = computed(() => [
  { panel: "left", icon: PanelLeft, label: t("app.toggleResources"), pressed: shown("left"), key: "B", shortcut: combo("panelLeft") },
  { panel: "bottom", icon: PanelBottom, label: t("app.toggleTimeline"), pressed: preferences.layout.timelineExpanded, key: "J", shortcut: combo("panelBottom") },
  { panel: "right", icon: PanelRight, label: t("app.toggleProperties"), pressed: shown("right"), key: "Alt+B", shortcut: combo("panelRight") }
] as const);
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
          <span class="truncate">{{ autoSave.projectName.value }}</span>
        </h1>

        <!-- 自动保存状态指示徽章 -->
        <div
          class="flex shrink-0 max-w-[18vw] items-center gap-1.5 lg:px-2 py-1 rounded text-xs text-muted-foreground select-none"
          :title="
            autoSave.saveStatus.value === 'error'
              ? saveErrorMessage
              : autoSave.lastSavedTime.value
                ? t('app.lastSaved', { time: autoSave.lastSavedTime.value.toLocaleTimeString() })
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

      <div class="title-actions flex h-full shrink-0 items-center gap-2 max-md:gap-0.5">
        <Button type="button" :disabled="!isReady" @click="isBundleDialogOpen = true" variant="outline"
          class="max-lg:size-7 max-lg:p-0" :title="t('projects.collectProject')" :aria-label="t('projects.collectProject')">
          <Package class="lg:hidden" /><span class="max-lg:hidden">{{ t("projects.collectProject") }}</span>
        </Button>
        <div v-if="isReady && !isSettingsOpen" class="flex items-center rounded-md border border-border bg-panel p-0.5"
          role="group" :aria-label="t('app.workspaceLayout')">
          <Button
            v-for="control in controls" :key="control.panel" type="button" variant="ghost" size="icon"
            :data-ui="`panel-${control.panel}`" :aria-label="control.label" :aria-pressed="control.pressed"
            :title="`${control.label} (${control.shortcut})`"
            :aria-keyshortcuts="`Control+${control.key} Meta+${control.key}`"
            :class="control.pressed ? 'bg-accent text-foreground' : 'text-muted-foreground'"
            @click="toggle(control.panel)"
          ><component :is="control.icon" class="size-4" /></Button>
        </div>
        <Button type="button" data-ui="export-bas" @click="openExportDialog" :title="t('app.export')" :aria-label="t('app.export')"
          class="max-lg:size-7 max-lg:p-0">
          <FileOutput class="lg:hidden" /><span class="max-lg:hidden">{{ t("app.export") }}</span>
        </Button>
        <Button type="button" @click="exportProjectBackup" variant="outline" class="max-lg:size-7 max-lg:p-0"
          :title="t('projects.exportProject')" :aria-label="t('projects.exportProject')">
          <Download class="lg:hidden" /><span class="max-lg:hidden">{{ t("projects.exportProject") }}</span>
        </Button>
        <Button v-if="!isSettingsOpen" type="button" variant="ghost" size="icon" class="md:size-8"
          data-ui="open-command-palette" :title="paletteTitle" :aria-label="t('commands.palette')"
          :disabled="!commandsAvailable" @click="openPalette">
          <Search class="size-4" />
        </Button>
        <button
          type="button"
          data-ui="editor-settings"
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
    <ParametricShapeDialog v-if="shapes.request" />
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
      <div class="relative flex-1 flex min-h-0 px-1.5">
        <!-- Left Panel: Resources -->
        <div v-show="shown('left')" class="shrink-0 flex min-w-0 overflow-y-auto"
          :class="{ 'absolute inset-y-0 left-1.5 z-30 max-w-[calc(100%-12px)]': floating === 'left' }"
          :style="{ width: `${visible.leftWidth || preferences.layout.leftWidth}px` }">
          <ResourcesPanel class="min-h-72" :project-id="props.projectId" :offline-audio="autoSave.importedAudioMeta.value" />
        </div>

        <!-- Resizer -->
        <div
          class="panel-resizer w-1.5 cursor-col-resize z-10 flex items-center justify-center group"
          v-show="visible.leftWidth"
          @mousedown="startResize('left', $event)"
          @dblclick="resetPanel('left')"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-valuenow="visible.leftWidth"
          :aria-valuemin="visible.leftMin"
          :aria-valuemax="visible.leftMax"
          @keydown.left.prevent.stop="resizeBy('left', -16)"
          @keydown.right.prevent.stop="resizeBy('left', 16)"
          :aria-label="t('app.resizeResources')"
        >
          <div class="h-8 w-px bg-border group-hover:bg-primary rounded-full"></div>
        </div>

        <!-- Middle Panel: Preview -->
        <div class="flex-1 min-w-0 relative">
          <PreviewPanel @scene-change="sceneMode = $event" />
        </div>

        <!-- Resizer -->
        <div
          class="panel-resizer w-1.5 cursor-col-resize z-10 flex items-center justify-center group"
          v-show="visible.rightWidth"
          @mousedown="startResize('right', $event)"
          @dblclick="resetPanel('right')"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-valuenow="visible.rightWidth"
          :aria-valuemin="visible.rightMin"
          :aria-valuemax="visible.rightMax"
          @keydown.left.prevent.stop="resizeBy('right', 16)"
          @keydown.right.prevent.stop="resizeBy('right', -16)"
          :aria-label="t('app.resizeProperties')"
        >
          <div class="h-8 w-px bg-border group-hover:bg-primary rounded-full"></div>
        </div>

        <!-- Right Panel: Properties -->
        <div v-show="shown('right')" class="shrink-0 flex min-w-0 overflow-y-auto"
          :class="{ 'absolute inset-y-0 right-1.5 z-30 max-w-[calc(100%-12px)]': floating === 'right' }"
          :style="{ width: `${visible.rightWidth || preferences.layout.rightWidth}px` }">
          <PropertiesPanel class="min-h-72" />
        </div>
      </div>

      <!-- Bottom Resizer -->
      <div
        class="panel-resizer mx-1.5 h-1.5 cursor-row-resize z-10 flex justify-center items-center group"
        @mousedown="startResize('bottom', $event)"
        @dblclick="resetPanel('bottom')"
        role="separator"
        tabindex="0"
        aria-orientation="horizontal"
        :aria-valuenow="visible.bottomHeight"
        :aria-valuemin="visible.bottomMin"
        :aria-valuemax="visible.bottomMax"
        @keydown.up.prevent.stop="resizeBy('bottom', 16)"
        @keydown.down.prevent.stop="resizeBy('bottom', -16)"
        :aria-label="t('app.resizeTimeline')"
      >
        <div class="w-12 h-px bg-border group-hover:bg-primary rounded-full"></div>
      </div>

      <!-- Bottom Panel: Timeline -->
      <div v-show="visible.bottomHeight" class="shrink-0 relative px-1.5" :style="{ height: `${visible.bottomHeight}px` }">
        <TimelinePanel :project-id="props.projectId" />
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (width < 460px) {
  .title-actions {
    display: grid;
    grid-template-columns: repeat(4, 2rem);
    grid-auto-rows: 1.5rem;
    gap: 0;
    justify-items: center;
  }
  .title-actions > [role="group"] {
    grid-column: span 3;
    padding: 0;
    border: 0;
  }
  .title-actions :deep(button) {
    width: 2rem;
    height: 1.5rem;
  }
}

:global(body.resizing-column) {
  --resize-cursor: col-resize;
}
:global(body.resizing-row) {
  --resize-cursor: row-resize;
}
:global(body.resizing),
:global(body.resizing *) {
  -webkit-user-select: none !important;
  user-select: none !important;
  cursor: var(--resize-cursor) !important;
}
</style>
