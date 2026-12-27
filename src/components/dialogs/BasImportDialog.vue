<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CornerUpRight, FolderOpen } from "lucide-vue-next";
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
import { Textarea } from "@/components/ui/textarea";
import { useBasImportStore } from "@/stores/basImport";
import { useTimelineStore } from "@/stores/timeline";
import { parseBasDSL } from "@/utils/bas";
import {
  convertParsedBas,
  formatStartTimeInput,
  parseStartTimeInput,
  type BasImportResult,
  type BasImportWarning
} from "@/core/basImport";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { formatTime } from "@/core/timeline";
import { extractBasErrorLineExcerpt } from "@/core/compiler";

const { t } = useI18n();
const store = useBasImportStore();
const timelineStore = useTimelineStore();

/** 输入防抖：避免每次按键都创建 BAS 解析器实例。 */
const PARSE_DEBOUNCE_MS = 300;

const REFERENCE_CANVAS_PRESETS = [
  { value: "800x450", width: 800, height: 450 },
  { value: "1280x720", width: 1280, height: 720 },
  { value: "1920x1080", width: 1920, height: 1080 }
] as const;

type ReferenceCanvasKey = "project" | (typeof REFERENCE_CANVAS_PRESETS)[number]["value"];

const source = ref("");
const startTimeText = ref("00:00.000");
const referenceCanvasKey = ref<ReferenceCanvasKey>("project");
const createTrack = ref(false);
const parsing = ref(false);
const parseError = ref("");
const importError = ref("");
const preview = ref<BasImportResult | null>(null);
/** 预览对应的输入快照，防止防抖未完成时用旧结果导入。 */
const previewSource = ref("");
const previewStartTime = ref("");
const previewReferenceSize = ref<CoordinateReferenceSize | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const isFileDragging = ref(false);

const errorLineExcerpt = computed(() =>
  parseError.value ? extractBasErrorLineExcerpt(parseError.value, source.value) : null
);

const loadBasFile = async (file: File) => {
  try {
    const text = await file.text();
    source.value = text;
  } catch (error) {
    importError.value = error instanceof Error ? error.message : String(error);
  }
};

const triggerOpenFile = () => {
  fileInputRef.value?.click();
};

const handleFileInputChange = (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    void loadBasFile(file);
    input.value = "";
  }
};

const handleDialogDrop = (event: DragEvent) => {
  isFileDragging.value = false;
  const file = Array.from(event.dataTransfer?.files ?? []).find(item =>
    /\.(bas|txt)$/i.test(item.name) || item.type === "text/plain"
  );
  if (file) {
    void loadBasFile(file);
  }
};

const focusErrorLine = () => {
  const hit = errorLineExcerpt.value;
  if (!hit) return;
  const textarea = document.getElementById("bas-import-source") as HTMLTextAreaElement | null;
  if (!textarea) return;
  textarea.focus();
  textarea.setSelectionRange(hit.selectionStart, hit.selectionEnd);
};

const currentTrack = computed(
  () => timelineStore.tracks.find(track => track.id === store.trackId) ?? null
);
const currentTrackUsable = computed(
  () => !!currentTrack.value && !currentTrack.value.locked && currentTrack.value.type !== "audio"
);
const effectiveCreateTrack = computed(() => createTrack.value || !currentTrackUsable.value);

const startTimeMs = computed(() => parseStartTimeInput(startTimeText.value));
const startTimeInvalid = computed(() => startTimeMs.value === null);
const selectedReferenceSize = computed<CoordinateReferenceSize>(() => {
  if (referenceCanvasKey.value === "project") {
    return timelineStore.projectCanvas;
  }
  const preset = REFERENCE_CANVAS_PRESETS.find(item => item.value === referenceCanvasKey.value);
  return preset ?? timelineStore.projectCanvas;
});
const referenceCanvasOptions = computed(() => [
  {
    value: "project" as const,
    label: t("dialogs.basImport.referenceCanvasProject", {
      width: timelineStore.projectCanvas.width,
      height: timelineStore.projectCanvas.height
    })
  },
  ...REFERENCE_CANVAS_PRESETS.map(preset => ({
    value: preset.value,
    label: t("dialogs.basImport.referenceCanvasPreset", {
      width: preset.width,
      height: preset.height
    })
  }))
]);
const sameReferenceSize = (left: CoordinateReferenceSize | null, right: CoordinateReferenceSize) =>
  left?.width === right.width && left?.height === right.height;
const previewStale = computed(
  () =>
    preview.value !== null &&
    (previewSource.value !== source.value ||
      previewStartTime.value !== startTimeText.value ||
      !sameReferenceSize(previewReferenceSize.value, selectedReferenceSize.value))
);
const canImport = computed(
  () =>
    !parsing.value &&
    !startTimeInvalid.value &&
    !parseError.value &&
    !previewStale.value &&
    (preview.value?.objects.length ?? 0) > 0
);
const objectNames = computed(
  () => preview.value?.objects.map(object => object.name).join(", ") ?? ""
);
/** 导入区间与目标轨道已有片段的重叠数量（时间轴允许重叠，仅作提示）。 */
const overlapCount = computed(() => {
  const result = preview.value;
  const track = currentTrack.value;
  if (!result || effectiveCreateTrack.value || !track) return 0;
  const start = startTimeMs.value ?? 0;
  const clipStart =
    result.objects.length === 1 ? start + (result.objects[0]!.startTimeOffsetMs ?? 0) : start;
  const clipEnd =
    result.objects.length === 1
      ? clipStart + result.objects[0]!.durationMs
      : start + result.durationMs;
  return track.clips.filter(clip => clip.startTime < clipEnd && clipStart < clip.startTime + clip.duration).length;
});

let timer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;

const resetState = () => {
  revision += 1;
  if (timer) clearTimeout(timer);
  source.value = "";
  startTimeText.value = formatStartTimeInput(timelineStore.currentTime);
  referenceCanvasKey.value = "project";
  createTrack.value = !currentTrackUsable.value;
  parsing.value = false;
  parseError.value = "";
  importError.value = "";
  preview.value = null;
  previewSource.value = "";
  previewStartTime.value = "";
  previewReferenceSize.value = null;
  isFileDragging.value = false;
};

const runParse = async () => {
  const text = source.value;
  const revisionAtStart = ++revision;
  parseError.value = "";

  if (!text.trim()) {
    parsing.value = false;
    preview.value = null;
    previewReferenceSize.value = null;
    return;
  }

  parsing.value = true;
  try {
    const parsed = await parseBasDSL(text);
    if (revisionAtStart !== revision) return;
    const referenceSize = { ...selectedReferenceSize.value };
    preview.value = convertParsedBas(parsed, {
      startTimeMs: startTimeMs.value ?? 0,
      referenceSize
    });
    previewSource.value = text;
    previewStartTime.value = startTimeText.value;
    previewReferenceSize.value = referenceSize;
  } catch (error) {
    if (revisionAtStart !== revision) return;
    preview.value = null;
    parseError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (revisionAtStart === revision) parsing.value = false;
  }
};

const onReferenceCanvasChange = (value: unknown) => {
  if (typeof value !== "string") return;
  if (value === "project" || REFERENCE_CANVAS_PRESETS.some(item => item.value === value)) {
    referenceCanvasKey.value = value as ReferenceCanvasKey;
  }
};

watch(
  () => store.visible,
  visible => {
    if (visible) resetState();
  }
);

watch(
  [
    source,
    startTimeText,
    referenceCanvasKey,
    () => timelineStore.projectCanvas.width,
    () => timelineStore.projectCanvas.height
  ],
  () => {
    if (!store.visible) return;
    if (timer) clearTimeout(timer);
    parseError.value = "";
    timer = setTimeout(() => void runParse(), PARSE_DEBOUNCE_MS);
  }
);

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});

const handleOpenChange = (open: boolean) => {
  if (!open) store.close();
};

const handleImport = () => {
  if (!canImport.value || !preview.value) return;
  importError.value = "";
  try {
    timelineStore.importBasObjects(preview.value.objects, {
      trackId: store.trackId,
      createTrack: effectiveCreateTrack.value,
      startTimeMs: startTimeMs.value ?? 0
    });
    store.close();
  } catch (error) {
    importError.value = error instanceof Error ? error.message : String(error);
  }
};

/** 警告文案按 code 映射到 i18n，纯函数侧只返回结构化数据。 */
const warningText = (warning: BasImportWarning) => {
  const params = warning.params ?? {};
  switch (warning.code) {
    case "easingApproximated":
      return t("dialogs.basImport.warnings.easingApproximated", params);
    case "unsupportedAnimation":
      return t("dialogs.basImport.warnings.unsupportedAnimation", params);
    case "unsupportedPropertyEasing":
      return t("dialogs.basImport.warnings.unsupportedPropertyEasing", params);
    case "unsupportedNestedParallel":
      return t("dialogs.basImport.warnings.unsupportedNestedParallel");
    case "channelConflictDropped":
      return t("dialogs.basImport.warnings.channelConflictDropped", params);
    case "unsupportedTarget":
      return t("dialogs.basImport.warnings.unsupportedTarget", params);
    case "unknownObject":
      return t("dialogs.basImport.warnings.unknownObject", params);
    case "unknownNode":
      return t("dialogs.basImport.warnings.unknownNode");
    case "invalidParent":
      return t("dialogs.basImport.warnings.invalidParent", params);
    case "noObjects":
      return t("dialogs.basImport.warnings.noObjects");
    default:
      return warning.code;
  }
};
</script>

<template>
  <Dialog :open="store.visible" @update:open="handleOpenChange">
    <DialogContent
      class="sm:max-w-[680px]"
      data-ui="bas-import-dialog"
      @dragenter.prevent="isFileDragging = true"
      @dragover.prevent="isFileDragging = true"
      @dragleave.prevent="isFileDragging = false"
      @drop.prevent="handleDialogDrop"
    >
      <DialogHeader>
        <DialogTitle>{{ t("dialogs.basImport.title") }}</DialogTitle>
        <DialogDescription>{{ t("dialogs.basImport.description") }}</DialogDescription>
      </DialogHeader>

      <div class="space-y-4">
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 space-y-1">
            <Label>{{ t("dialogs.basImport.targetTrack") }}</Label>
            <p class="truncate text-sm text-muted-foreground">
              {{
                effectiveCreateTrack
                  ? t("dialogs.basImport.targetNew")
                  : currentTrack?.name ?? t("dialogs.basImport.targetNew")
              }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2 pt-5">
            <Label for="bas-import-new-track" class="text-xs font-normal text-muted-foreground">
              {{ t("dialogs.basImport.targetNew") }}
            </Label>
            <Switch
              id="bas-import-new-track"
              :model-value="effectiveCreateTrack"
              :disabled="!currentTrackUsable"
              @update:model-value="value => (createTrack = value === true)"
            />
          </div>
        </div>
        <p v-if="!currentTrackUsable" class="text-xs text-caution">
          {{ t("dialogs.basImport.targetUnavailable") }}
        </p>

        <div class="space-y-1">
          <Label for="bas-import-start-time">{{ t("dialogs.basImport.startTime") }}</Label>
          <Input
            id="bas-import-start-time"
            v-model="startTimeText"
            class="font-mono"
            autocomplete="off"
            spellcheck="false"
          />
          <p class="text-xs" :class="startTimeInvalid ? 'text-destructive' : 'text-muted-foreground'">
            {{ startTimeInvalid ? t("dialogs.basImport.startTimeInvalid") : t("dialogs.basImport.startTimeHint") }}
          </p>
        </div>

        <div class="space-y-1">
          <Label for="bas-import-reference-canvas">{{ t("dialogs.basImport.referenceCanvas") }}</Label>
          <Select :model-value="referenceCanvasKey" @update:model-value="onReferenceCanvasChange">
            <SelectTrigger id="bas-import-reference-canvas" data-ui="bas-import-reference-canvas" class="text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="option in referenceCanvasOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <p class="text-xs text-muted-foreground">{{ t("dialogs.basImport.referenceCanvasHint") }}</p>
        </div>

        <div class="space-y-1">
          <div class="flex items-center justify-between gap-2">
            <Label for="bas-import-source">{{ t("dialogs.basImport.source") }}</Label>
            <button
              type="button"
              data-ui="bas-import-file-btn"
              class="inline-flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              @click="triggerOpenFile"
            >
              <FolderOpen class="size-3" />
              {{ t("dialogs.basImport.openFile") }}
            </button>
            <input
              ref="fileInputRef"
              type="file"
              accept=".bas,.txt,text/plain"
              data-ui="bas-import-file-input"
              class="hidden"
              @change="handleFileInputChange"
            />
          </div>
          <Textarea
            id="bas-import-source"
            v-model="source"
            class="h-52 resize-y font-mono text-xs leading-relaxed"
            :class="isFileDragging ? 'border-primary ring-1 ring-primary' : ''"
            :placeholder="isFileDragging ? t('dialogs.basImport.dropHint') : t('dialogs.basImport.sourcePlaceholder')"
            spellcheck="false"
          />
        </div>

        <div class="space-y-1 rounded-sm border border-border bg-input/40 p-3 text-xs">
          <p v-if="parsing" class="text-muted-foreground">{{ t("dialogs.basImport.parsing") }}</p>
          <div v-else-if="parseError" role="alert" class="space-y-1.5 text-destructive">
            <p class="whitespace-pre-wrap break-words">{{ parseError }}</p>
            <div
              v-if="errorLineExcerpt"
              data-ui="bas-import-error-line"
              class="flex items-center justify-between gap-2 rounded-sm bg-panel/80 px-2 py-1 font-mono"
            >
              <span class="min-w-0 truncate">
                {{
                  t("dialogs.basImport.errorLineExcerpt", {
                    line: errorLineExcerpt.line,
                    excerpt: errorLineExcerpt.excerpt
                  })
                }}
              </span>
              <button
                type="button"
                data-ui="bas-import-locate-line"
                class="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-surface px-1.5 py-0.5 text-[11px] font-sans font-medium text-foreground hover:bg-accent transition-colors"
                @click="focusErrorLine"
              >
                <CornerUpRight class="size-3" />
                {{ t("dialogs.basImport.locateErrorLine") }}
              </button>
            </div>
          </div>
          <template v-else-if="preview">
            <p class="text-foreground">
              {{ t("dialogs.basImport.objectCount", { n: preview.objects.length }) }} ·
              {{ t("dialogs.basImport.durationText", { duration: formatTime(preview.durationMs).str }) }}
            </p>
            <p v-if="objectNames" class="break-words text-muted-foreground">{{ objectNames }}</p>
            <p v-if="overlapCount > 0" class="text-caution">
              {{ t("dialogs.basImport.overlapHint", { n: overlapCount }) }}
            </p>
            <div v-if="preview.warnings.length" class="space-y-1 pt-1">
              <p class="text-caution">{{ t("dialogs.basImport.warningTitle", { n: preview.warnings.length }) }}</p>
              <ul class="list-disc space-y-0.5 pl-4 text-caution">
                <li v-for="(warning, index) in preview.warnings" :key="`${warning.code}-${index}`">
                  {{ warningText(warning) }}
                </li>
              </ul>
            </div>
          </template>
          <p v-else class="text-muted-foreground">—</p>
        </div>

        <p v-if="importError" role="alert" class="break-words text-sm text-destructive">
          {{ t("dialogs.basImport.importFailed", { message: importError }) }}
        </p>
      </div>

      <DialogFooter>
        <button type="button" class="ui-button" @click="store.close()">{{ t("app.cancel") }}</button>
        <button type="button" class="ui-button ui-button-primary" :disabled="!canImport" @click="handleImport">
          {{ t("dialogs.basImport.import") }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
