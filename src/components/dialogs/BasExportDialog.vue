<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy, CornerUpRight, Download } from "lucide-vue-next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import BasExportProfilePanel from "./BasExportProfilePanel.vue";
import { profileBasExport, type BasExportProfile, type BasExportRange } from "@/core/basProfiler";
import {
  compileTimelineToBas,
  computeBasCodeStats,
  countScopedExportClips,
  resolveBasParseError,
  type BasDiagnostic,
  type BasExportClip,
  type BasCodeStats,
  type BasExportScope,
  type BasWarningCode
} from "@/core/compiler";
import { formatTimelineTime } from "@/core/timeline";
import { parseBasDSL, type BasParseResult } from "@/utils/bas";
import { saveTextFile } from "@/utils/desktop";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";

type ExportExtension = "txt" | "bas";

const props = defineProps<{
  open: boolean;
  audioResourceIds: string[];
}>();

const emit = defineEmits<{
  (e: "update:open", open: boolean): void;
}>();

const { t } = useI18n();
const timelineStore = useTimelineStore();
const danmuStore = useDanmuStore();

const exportFileName = ref("bas-creater-timeline");
const exportExt = ref<ExportExtension>("txt");
const exportScope = ref<BasExportScope>("project");
const rebaseToZero = ref(true);
const compact = ref(false);
const dedupeTemplates = ref(false);
const compiledCode = ref("");
const readableStats = ref<BasCodeStats | null>(null);
const diagnostics = ref<BasDiagnostic[]>([]);
const validating = ref(false);
const actionError = ref("");
const copied = ref(false);
const view = ref("code");
const profile = shallowRef<BasExportProfile | null>(null);

let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
let compileRevision = 0;

const clearCopyTimer = () => {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
};

onBeforeUnmount(clearCopyTimer);

const hasActiveGroup = computed(() => timelineStore.activeGroupPath.length > 0);
const hasWorkArea = computed(() => timelineStore.workArea !== null);
const workAreaClipCount = computed(() =>
  countScopedExportClips(timelineStore.rootTracks, {
    scope: "workArea",
    activeGroupPath: timelineStore.activeGroupPath,
    workArea: timelineStore.workArea,
    audioResourceIds: props.audioResourceIds
  })
);
const workAreaScopeLabel = computed(() => {
  const range = timelineStore.workArea;
  if (!range) return t("dialogs.basExport.scopes.workArea", { start: "—", end: "—", n: 0 });
  const format = (timeMs: number) =>
    formatTimelineTime(timeMs, { mode: timelineStore.timeDisplayMode, fps: timelineStore.fps });
  return t("dialogs.basExport.scopes.workArea", {
    start: format(range.startMs),
    end: format(range.endMs),
    n: workAreaClipCount.value
  });
});
const selectedExportableCount = computed(() =>
  countScopedExportClips(timelineStore.rootTracks, {
    scope: "selection",
    activeGroupPath: timelineStore.activeGroupPath,
    selectedClipIds: timelineStore.selectedClipIds,
    audioResourceIds: props.audioResourceIds
  })
);
const stats = computed(() => computeBasCodeStats(compiledCode.value));
const savingsPercent = computed(() => {
  if (!readableStats.value || readableStats.value.charCount <= stats.value.charCount) return 0;
  return Math.round((1 - stats.value.charCount / readableStats.value.charCount) * 100);
});
const errorDiagnostics = computed(() => diagnostics.value.filter(diag => diag.severity !== "warning"));
const warningDiagnostics = computed(() => diagnostics.value.filter(diag => diag.severity === "warning"));
const noticeCount = computed(() => (profile.value?.warnings.length ?? 0) + warningDiagnostics.value.length);
const isEmptyTimeline = computed(
  () =>
    !validating.value &&
    errorDiagnostics.value.length === 0 &&
    (!compiledCode.value.trim() || (exportScope.value === "workArea" && workAreaClipCount.value === 0))
);
const canExport = computed(
  () =>
    !validating.value &&
    errorDiagnostics.value.length === 0 &&
    Boolean(compiledCode.value.trim()) &&
    !(exportScope.value === "workArea" && workAreaClipCount.value === 0)
);

const runCompileAndValidate = async () => {
  const rev = ++compileRevision;
  validating.value = true;
  actionError.value = "";
  copied.value = false;
  clearCopyTimer();

  const effectiveScope: BasExportScope =
    exportScope.value === "currentGroup" && !hasActiveGroup.value
      ? "project"
      : exportScope.value === "workArea" && !hasWorkArea.value
        ? "project"
      : exportScope.value === "selection" && selectedExportableCount.value === 0
        ? "project"
        : exportScope.value;
  if (effectiveScope !== exportScope.value) {
    exportScope.value = effectiveScope;
  }

  const nextDiagnostics: BasDiagnostic[] = [];
  const ranges: BasExportRange[] = [];
  const compileOptions = {
    audioResourceIds: props.audioResourceIds,
    reference: timelineStore.canvasReferenceSize ?? undefined,
    scope: effectiveScope,
    activeGroupPath: timelineStore.activeGroupPath,
    selectedClipIds: timelineStore.selectedClipIds,
    workArea: timelineStore.workArea,
    rebaseToZero: effectiveScope !== "project" && rebaseToZero.value,
    dedupeTemplates: dedupeTemplates.value,
    onDiagnostic: (diag: BasDiagnostic) => nextDiagnostics.push(diag),
    onRange: (clipId: string, startLine: number, endLine: number, item: BasExportClip) =>
      ranges.push({ clipId, startLine, endLine, ...item }),
    format: compact.value ? ("compact" as const) : ("readable" as const)
  };
  const code = compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus, compileOptions);
  if ((compact.value || dedupeTemplates.value) && !nextDiagnostics.some(diag => diag.severity !== "warning")) {
    try {
      const readableCode = compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus, {
        ...compileOptions,
        format: "readable",
        dedupeTemplates: false,
        onDiagnostic: undefined,
        onRange: undefined
      });
      readableStats.value = computeBasCodeStats(readableCode);
    } catch {
      readableStats.value = null;
    }
  } else {
    readableStats.value = null;
  }

  let parsed: BasParseResult | undefined;
  if (!nextDiagnostics.some(diag => diag.severity !== "warning") && code.trim()) {
    try {
      parsed = await parseBasDSL(code);
    } catch (error) {
      nextDiagnostics.push(resolveBasParseError(error, code, ranges, timelineStore.rootTracks));
    }
  }

  if (rev !== compileRevision) return;
  try {
    profile.value = parsed ? profileBasExport(code, ranges, parsed.sets) : null;
  } catch (error) {
    // Analysis must never turn a successful BAS validation into an export error.
    console.warn("BAS export analysis failed", error);
    profile.value = null;
  }
  compiledCode.value = code;
  diagnostics.value = nextDiagnostics;
  validating.value = false;
};

watch(
  () => props.open,
  open => {
    if (open) {
      view.value = "code";
      exportScope.value = "project";
      rebaseToZero.value = true;
      compact.value = false;
      dedupeTemplates.value = false;
      readableStats.value = null;
      void runCompileAndValidate();
    } else {
      compileRevision += 1;
      profile.value = null;
      clearCopyTimer();
    }
  }
);

watch(
  () => [timelineStore.workArea?.startMs ?? null, timelineStore.workArea?.endMs ?? null],
  () => {
    if (props.open && exportScope.value === "workArea") void runCompileAndValidate();
  }
);

const onExtChange = (val: unknown) => {
  if (val === "txt" || val === "bas") {
    exportExt.value = val;
  }
};

const onScopeChange = (val: unknown) => {
  if (val !== "project" && val !== "currentGroup" && val !== "selection" && val !== "workArea") return;
  if (val === "currentGroup" && !hasActiveGroup.value) return;
  if (val === "workArea" && !hasWorkArea.value) return;
  if (val === "selection" && selectedExportableCount.value === 0) return;
  if (exportScope.value === val) return;
  exportScope.value = val;
  void runCompileAndValidate();
};

const onRebaseToZeroChange = (val: boolean) => {
  const next = Boolean(val);
  if (rebaseToZero.value === next) return;
  rebaseToZero.value = next;
  void runCompileAndValidate();
};

const onCompactChange = (val: boolean) => {
  const next = Boolean(val);
  if (compact.value === next) return;
  compact.value = next;
  void runCompileAndValidate();
};

const onTemplateChange = (value: boolean) => {
  if (dedupeTemplates.value === value) return;
  dedupeTemplates.value = value;
  void runCompileAndValidate();
};

const handleCopyCode = async () => {
  if (!canExport.value) return;
  actionError.value = "";
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("Clipboard unavailable");
    }
    await navigator.clipboard.writeText(compiledCode.value);
    copied.value = true;
    clearCopyTimer();
    copyResetTimer = setTimeout(() => {
      copied.value = false;
      copyResetTimer = null;
    }, 2000);
  } catch {
    actionError.value = t("dialogs.basExport.copyFailed");
  }
};

const handleSaveFile = async () => {
  if (!canExport.value) return;
  actionError.value = "";
  try {
    const rawName = exportFileName.value.trim().replace(/\.(txt|bas)$/i, "");
    const safeName = rawName.replace(/[\\/:*?"<>|]/g, "_") || "bas-creater-timeline";
    const ext = exportExt.value;
    const saved = await saveTextFile({
      fileName: `${safeName}.${ext}`,
      content: compiledCode.value,
      filters:
        ext === "bas"
          ? [{ name: "BAS Script", extensions: ["bas", "txt"] }]
          : [{ name: "Text", extensions: ["txt", "bas"] }]
    });
    if (saved) emit("update:open", false);
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error);
  }
};

const formatWarningMessage = (diag: BasDiagnostic): string => {
  const clip = diag.params?.clip ?? diag.clipId ?? "clip";
  const byCode: Record<BasWarningCode, () => string> = {
    buttonScaleLostInMove: () => t("dialogs.basExport.warnings.buttonScaleLostInMove", { clip }),
    emptyInstantText: () => t("dialogs.basExport.warnings.emptyInstantText", { clip }),
    parentContentChange: () => t("dialogs.basExport.warnings.parentContentChange", { clip }),
    smallFontSizeWithAnchor: () => t("dialogs.basExport.warnings.smallFontSizeWithAnchor", { clip }),
    smallFontSizeScaleResidue: () => t("dialogs.basExport.warnings.smallFontSizeScaleResidue", { clip }),
    concurrentTransienceOrder: () => t("dialogs.basExport.warnings.concurrentTransienceOrder", { clip })
  };
  return diag.code ? byCode[diag.code]() : diag.message;
};

const handleLocateDiagnostic = (clipId: string | undefined) => {
  if (!clipId) return;
  emit("update:open", false);
  timelineStore.locateAndSelectClip(clipId);
};

const handleProfileJump = (outputTimeMs: number) => {
  if (!profile.value || !canExport.value) return;
  const rootTimeMs = outputTimeMs + profile.value.rebaseOffsetMs;
  emit("update:open", false);
  timelineStore.isPlaying = false;
  if (exportScope.value === "project" || rootTimeMs < timelineStore.activeGroupOffsetMs) {
    timelineStore.navigateToGroup(0);
  }
  timelineStore.setCurrentTime(rootTimeMs - timelineStore.activeGroupOffsetMs);
};

const compilerNotices = computed(() =>
  warningDiagnostics.value.map(diag => ({ message: formatWarningMessage(diag), clipId: diag.clipId }))
);
</script>

<template>
  <Dialog :open="props.open" @update:open="emit('update:open', $event)">
    <DialogContent class="max-h-[94vh] grid-cols-1 overflow-y-auto sm:max-w-[700px]" data-ui="bas-export-dialog">
      <DialogHeader>
        <DialogTitle>{{ t("dialogs.basExport.title") }}</DialogTitle>
        <DialogDescription>{{ t("dialogs.basExport.description") }}</DialogDescription>
      </DialogHeader>

      <div class="space-y-3">
        <div class="grid grid-cols-[1fr_6.25rem] gap-2">
          <div class="space-y-1">
            <Label for="export-file-name">{{ t("dialogs.basExport.fileName") }}</Label>
            <Input
              id="export-file-name"
              v-model="exportFileName"
              class="font-mono text-xs"
              :placeholder="t('dialogs.basExport.fileNamePlaceholder')"
              autocomplete="off"
              @keydown.enter.prevent="handleSaveFile"
            />
          </div>
          <div class="space-y-1">
            <Label for="export-file-ext">{{ t("dialogs.basExport.extension") }}</Label>
            <Select :model-value="exportExt" @update:model-value="onExtChange">
              <SelectTrigger id="export-file-ext" data-ui="bas-export-ext" class="font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="txt">.txt</SelectItem>
                <SelectItem value="bas">.bas</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div class="grid min-w-0 gap-2">
          <div class="space-y-1 min-w-0">
            <Label for="export-scope">{{ t("dialogs.basExport.scope") }}</Label>
            <Select :model-value="exportScope" @update:model-value="onScopeChange">
              <SelectTrigger id="export-scope" data-ui="bas-export-scope" class="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="project">{{ t("dialogs.basExport.scopes.project") }}</SelectItem>
                <SelectItem value="currentGroup" :disabled="!hasActiveGroup">
                  {{ t("dialogs.basExport.scopes.currentGroup") }}
                </SelectItem>
                <SelectItem value="selection" :disabled="selectedExportableCount === 0">
                  {{ t("dialogs.basExport.scopes.selection", { n: selectedExportableCount }) }}
                </SelectItem>
                <SelectItem value="workArea" :disabled="!hasWorkArea">
                  {{ workAreaScopeLabel }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <label
              for="export-compact"
              class="flex h-8 cursor-pointer items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-xs text-foreground select-none"
            >
              <Switch
                id="export-compact"
                data-ui="bas-export-compact"
                :model-value="compact"
                @update:model-value="onCompactChange"
              />
              <span class="truncate">{{ t("dialogs.basExport.compact") }}</span>
            </label>
            <label
              for="export-dedupe-templates"
              class="flex h-8 cursor-pointer items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-xs text-foreground select-none"
            >
              <Switch
                id="export-dedupe-templates"
                data-ui="bas-export-dedupe-templates"
                :model-value="dedupeTemplates"
                @update:model-value="onTemplateChange"
              />
              <span class="truncate">{{ t("dialogs.basExport.dedupeTemplates") }}</span>
            </label>
            <label
              v-if="exportScope !== 'project'"
              for="export-rebase-zero"
              class="flex h-8 cursor-pointer items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-xs text-foreground select-none"
            >
              <Switch
                id="export-rebase-zero"
                data-ui="bas-export-rebase-zero"
                :model-value="rebaseToZero"
                @update:model-value="onRebaseToZeroChange"
              />
              <span class="truncate">{{ t("dialogs.basExport.rebaseToZero") }}</span>
            </label>
          </div>
        </div>

        <div v-if="validating" class="rounded-sm border border-border bg-surface p-3 text-xs text-muted-foreground">
          {{ t("dialogs.basExport.validating") }}
        </div>

        <div
          v-else-if="errorDiagnostics.length > 0"
          role="alert"
          data-ui="bas-export-errors"
          class="space-y-2 rounded-sm border border-destructive/40 bg-destructive/10 p-3 text-xs"
        >
          <p class="font-medium text-destructive">
            {{ t("dialogs.basExport.errorCount", { n: errorDiagnostics.length }) }}
          </p>
          <ul class="max-h-40 space-y-1.5 overflow-y-auto">
            <li
              v-for="(diag, index) in errorDiagnostics"
              :key="`${diag.clipId ?? 'err'}-${index}`"
              class="flex items-start justify-between gap-2 rounded-sm bg-panel/70 px-2 py-1.5"
            >
              <span class="min-w-0 break-words font-mono text-destructive">{{ diag.message }}</span>
              <button
                v-if="diag.clipId"
                type="button"
                data-ui="locate-diagnostic-clip"
                class="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent transition-colors"
                @click="handleLocateDiagnostic(diag.clipId)"
              >
                <CornerUpRight class="size-3" />
                {{ t("dialogs.basExport.locateClip") }}
              </button>
            </li>
          </ul>
        </div>

        <div
          v-else-if="isEmptyTimeline"
          data-ui="bas-export-empty"
          class="rounded-sm border border-border bg-surface p-4 text-center text-xs text-muted-foreground"
        >
          {{ exportScope === "project" ? t("dialogs.basExport.empty") : t("dialogs.basExport.emptyScope") }}
        </div>

        <Tabs v-else v-model="view" class="min-w-0 gap-2">
          <TabsList class="grid h-8 grid-cols-2">
            <TabsTrigger value="code" class="h-full text-xs">{{ t("dialogs.basExport.code") }}</TabsTrigger>
            <TabsTrigger value="profile" data-ui="bas-export-profile" class="h-full gap-1.5 text-xs">
              {{ t("dialogs.basExport.profile.title") }}
              <span v-if="noticeCount" class="rounded-sm bg-caution/15 px-1 font-mono text-caution tabular-nums">
                {{ noticeCount }}
              </span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="profile">
            <BasExportProfilePanel
              v-if="profile"
              :profile="profile"
              :compiler-notices="compilerNotices"
              @locate="handleLocateDiagnostic"
              @jump="handleProfileJump"
            />
            <p v-else role="status" class="p-3 text-xs text-caution">{{ t("dialogs.basExport.profile.failed") }}</p>
          </TabsContent>
          <TabsContent value="code" class="space-y-2">
            <div
              v-if="compilerNotices.length"
              role="status"
              data-ui="bas-export-warnings"
              class="space-y-1.5 rounded-sm border border-caution/40 bg-caution/10 p-2.5 text-xs"
            >
              <p class="font-medium text-caution">
                {{ t("dialogs.basExport.warningCount", { n: compilerNotices.length }) }}
              </p>
              <ul class="max-h-28 space-y-1 overflow-y-auto">
                <li
                  v-for="(diag, index) in compilerNotices"
                  :key="`${diag.clipId ?? 'warn'}-${index}`"
                  class="flex items-start justify-between gap-2 rounded-sm bg-panel/70 px-2 py-1"
                >
                  <span class="min-w-0 break-words text-foreground">{{ diag.message }}</span>
                  <button
                    v-if="diag.clipId"
                    type="button"
                    data-ui="locate-diagnostic-clip"
                    class="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent transition-colors"
                    @click="handleLocateDiagnostic(diag.clipId)"
                  >
                    <CornerUpRight class="size-3" />
                    {{ t("dialogs.basExport.locateClip") }}
                  </button>
                </li>
              </ul>
            </div>
            <div class="space-y-1.5">
              <p data-ui="bas-export-stats" class="text-right font-mono text-xs tabular-nums text-muted-foreground">
                {{
                  t("dialogs.basExport.stats", {
                    objects: stats.objectCount,
                    lines: stats.lineCount,
                    chars: stats.charCount
                  })
                }}
                <template v-if="stats.templateCount">
                  · {{ t("dialogs.basExport.templateCount", { n: stats.templateCount }) }}
                </template>
                <template v-if="savingsPercent > 0">
                  · {{ t("dialogs.basExport.compactSavings", { percent: savingsPercent }) }}
                </template>
              </p>
              <Textarea
                data-ui="bas-export-preview"
                :aria-label="t('dialogs.codePreview')"
                :model-value="compiledCode"
                readonly
                spellcheck="false"
                class="h-56 resize-y font-mono text-xs leading-relaxed bg-input/60"
              />
            </div>
          </TabsContent>
        </Tabs>

        <p v-if="actionError" role="alert" class="break-words text-xs text-destructive">
          {{ actionError }}
        </p>
      </div>

      <DialogFooter>
        <button type="button" class="ui-button" @click="emit('update:open', false)">
          {{ t("app.cancel") }}
        </button>
        <button
          type="button"
          data-ui="bas-export-save"
          class="ui-button inline-flex items-center gap-1.5"
          :disabled="!canExport"
          @click="handleSaveFile"
        >
          <Download class="size-3.5" />
          {{ t("dialogs.basExport.saveFile") }}
        </button>
        <button
          type="button"
          data-ui="bas-export-copy"
          class="ui-button ui-button-primary inline-flex items-center gap-1.5"
          :disabled="!canExport"
          @click="handleCopyCode"
        >
          <Check v-if="copied" class="size-3.5" />
          <Copy v-else class="size-3.5" />
          {{ copied ? t("dialogs.basExport.copied") : t("dialogs.basExport.copy") }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
