<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { PenTool } from "lucide-vue-next";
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
import { formatStartTimeInput, parseStartTimeInput } from "@/core/basImport";
import {
  parseSubtitleFile,
  type SubtitleEncoding,
  type SubtitleImportWarning
} from "@/core/subtitleImport";
import { formatTime } from "@/core/timeline";
import { useSubtitleImportStore } from "@/stores/subtitleImport";
import { useTimelineStore } from "@/stores/timeline";

const ENCODING_OPTIONS: ReadonlyArray<{ value: Exclude<SubtitleEncoding, "auto">; label: string }> = [
  { value: "utf-8", label: "UTF-8" },
  { value: "gbk", label: "GBK" },
  { value: "shift_jis", label: "Shift_JIS" },
  { value: "utf-16le", label: "UTF-16LE" },
  { value: "utf-16be", label: "UTF-16BE" }
];

const { t } = useI18n();
const store = useSubtitleImportStore();
const timelineStore = useTimelineStore();

const encoding = ref<SubtitleEncoding>("auto");
const startTimeText = ref("00:00.000");
const importError = ref("");

watch(
  () => store.visible,
  visible => {
    if (visible) {
      encoding.value = "auto";
      startTimeText.value = formatStartTimeInput(0);
      importError.value = "";
    }
  }
);

const parsed = computed(() => {
  if (!store.visible || !store.bytes) return null;
  return parseSubtitleFile(store.bytes, store.fileName, {
    encoding: encoding.value
  });
});

const detectedEncodingLabel = computed(() => {
  const code = parsed.value?.detectedEncoding ?? "utf-8";
  return ENCODING_OPTIONS.find(opt => opt.value === code)?.label ?? code.toUpperCase();
});

const startTimeMs = computed(() => parseStartTimeInput(startTimeText.value));
const startTimeInvalid = computed(() => startTimeMs.value === null);
const previewCues = computed(() => parsed.value?.cues.slice(0, 5) ?? []);
const pathCount = computed(() => parsed.value?.cues.filter(cue => cue.path).length ?? 0);
const animatedCount = computed(() => parsed.value?.cues.filter(cue => cue.animation?.keyframes.length).length ?? 0);
const canImport = computed(() => !startTimeInvalid.value && (parsed.value?.cues.length ?? 0) > 0);

const onEncodingChange = (val: unknown) => {
  if (typeof val === "string") {
    encoding.value = val as SubtitleEncoding;
  }
};

const handleOpenChange = (open: boolean) => {
  if (!open) store.close();
};

const formatCueWindow = (startMs: number, durationMs: number): string => {
  const offset = startTimeMs.value ?? 0;
  const s = formatStartTimeInput(offset + startMs);
  const e = formatStartTimeInput(offset + startMs + durationMs);
  return `${s} → ${e}`;
};

const warningText = (warning: SubtitleImportWarning): string => {
  const params = warning.params ?? {};
  switch (warning.code) {
    case "encodingFallback":
      return t("dialogs.subtitleImport.warnings.encodingFallback");
    case "htmlStripped":
      return t("dialogs.subtitleImport.warnings.htmlStripped", params);
    case "assTagsStripped":
      return t("dialogs.subtitleImport.warnings.assTagsStripped", params);
    case "skippedCues":
      return t("dialogs.subtitleImport.warnings.skippedCues", params);
    case "overlaps":
      return t("dialogs.subtitleImport.warnings.overlaps", params);
    case "largeCueCount":
      return t("dialogs.subtitleImport.warnings.largeCueCount", params);
    case "truncatedCues":
      return t("dialogs.subtitleImport.warnings.truncatedCues", params);
  }
};

const handleImport = () => {
  if (!canImport.value || !parsed.value) return;
  importError.value = "";
  try {
    const baseName = store.fileName.replace(/\.(srt|lrc|ass|ssa)$/i, "").trim();
    timelineStore.importSubtitleCues(parsed.value.cues, {
      name: baseName,
      binId: store.binId,
      startTimeMs: startTimeMs.value ?? 0
    });
    store.close();
  } catch (error) {
    importError.value = error instanceof Error ? error.message : String(error);
  }
};
</script>

<template>
  <Dialog :open="store.visible" @update:open="handleOpenChange">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-[600px]" data-ui="subtitle-import-dialog">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <span>{{ t("dialogs.subtitleImport.title") }}</span>
          <span
            v-if="store.fileName"
            class="max-w-64 truncate rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground"
          >
            {{ store.fileName }}
          </span>
        </DialogTitle>
        <DialogDescription>{{ t("dialogs.subtitleImport.description") }}</DialogDescription>
      </DialogHeader>

      <div class="space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1">
            <Label for="subtitle-encoding-select">{{ t("dialogs.subtitleImport.encoding") }}</Label>
            <Select :model-value="encoding" @update:model-value="onEncodingChange">
              <SelectTrigger id="subtitle-encoding-select" data-ui="subtitle-encoding-select" class="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">
                  {{ t("dialogs.subtitleImport.encodingAuto", { detected: detectedEncodingLabel }) }}
                </SelectItem>
                <SelectItem v-for="opt in ENCODING_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="space-y-1">
            <Label for="subtitle-start-offset">{{ t("dialogs.subtitleImport.startTime") }}</Label>
            <Input
              id="subtitle-start-offset"
              v-model="startTimeText"
              data-ui="subtitle-start-offset"
              class="font-mono text-xs tabular-nums"
              autocomplete="off"
              spellcheck="false"
            />
            <p class="text-[11px]" :class="startTimeInvalid ? 'text-destructive' : 'text-muted-foreground'">
              {{
                startTimeInvalid
                  ? t("dialogs.subtitleImport.startTimeInvalid")
                  : t("dialogs.subtitleImport.startTimeHint")
              }}
            </p>
          </div>
        </div>

        <div class="space-y-2 rounded-sm border border-border bg-input/40 p-3 text-xs">
          <template v-if="parsed && parsed.cues.length > 0">
            <div class="flex flex-wrap items-center gap-2 font-mono tabular-nums text-muted-foreground">
              <span data-ui="subtitle-import-stats">
                {{
                  t("dialogs.subtitleImport.stats", {
                    count: parsed.cues.length,
                    duration: formatTime(parsed.totalDurationMs).str
                  })
                }}
              </span>
              <span v-if="pathCount" data-ui="subtitle-path-count" class="rounded-sm bg-surface px-1.5 py-0.5">
                {{ t("dialogs.subtitleImport.paths", { count: pathCount }) }}
              </span>
              <span v-if="animatedCount" data-ui="subtitle-animation-count" class="rounded-sm bg-surface px-1.5 py-0.5">
                {{ t("dialogs.subtitleImport.animated", { count: animatedCount }) }}
              </span>
              <span class="ml-auto uppercase">{{ parsed.format }}</span>
            </div>

            <ol data-ui="subtitle-preview-list" class="space-y-1 border-t border-divider pt-2">
              <li
                v-for="(cue, idx) in previewCues"
                :key="idx"
                class="grid grid-cols-[9.5rem_1fr] items-baseline gap-2 rounded-sm bg-panel/60 px-2 py-1"
              >
                <span class="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {{ formatCueWindow(cue.startTimeMs, cue.durationMs) }}
                </span>
                <span v-if="cue.path" class="flex min-w-0 items-center gap-1.5 text-foreground">
                  <PenTool class="size-3 shrink-0 text-primary" aria-hidden="true" />
                  <span class="truncate">{{ t("dialogs.subtitleImport.pathLabel", { name: cue.text || store.fileName }) }}</span>
                </span>
                <span v-else class="min-w-0 whitespace-pre-line break-words text-foreground">{{ cue.text }}</span>
              </li>
            </ol>

            <ul v-if="parsed.warnings.length > 0" class="list-disc space-y-0.5 pl-4 pt-1 text-caution">
              <li v-for="(warning, idx) in parsed.warnings" :key="`${warning.code}-${idx}`">
                {{ warningText(warning) }}
              </li>
            </ul>
          </template>
          <p v-else data-ui="subtitle-preview-empty" class="text-muted-foreground">
            {{ t("dialogs.subtitleImport.previewEmpty") }}
          </p>
        </div>

        <p v-if="importError" role="alert" class="break-words text-xs text-destructive">
          {{ t("dialogs.subtitleImport.importFailed", { message: importError }) }}
        </p>
      </div>

      <DialogFooter>
        <button type="button" class="ui-button" @click="store.close()">{{ t("app.cancel") }}</button>
        <button
          type="button"
          data-ui="subtitle-import-confirm"
          class="ui-button ui-button-primary"
          :disabled="!canImport"
          @click="handleImport"
        >
          {{ t("dialogs.subtitleImport.import") }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
