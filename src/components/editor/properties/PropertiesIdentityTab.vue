<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  CornerUpRight,
  Crosshair,
  Download,
  Square,
  Circle,
  Triangle,
  Star,
  ArrowRight,
  Scan,
  Spline,
  Shapes,
  Blend,
  FlipHorizontal2,
  FlipVertical2,
  RotateCw,
  RotateCcw
} from "lucide-vue-next";
import { Input } from "@/components/ui/input";
import { useParametricShapesStore } from "@/stores/parametricShapes";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useSvgExport } from "@/composables/useSvgExport";
import PathEditingTools from "./PathEditingTools.vue";
import { formatStartTimeInput, parseStartTimeInput } from "@/core/basImport";
import {
  formatVideoTargetId,
  isSameVideoTargetId,
  parseVideoTargetId,
  replaceVideoTargetId,
  type ButtonAvTarget
} from "@/core/buttonTarget";
import {
  computeAutoPathViewBox,
  normalizeViewBoxString,
  parseSvgPathCommands,
  SVG_PATH_PRESETS,
  transformSvgPathGeometry,
  type SvgPathGeometryOp,
  type SvgPathPresetId
} from "@/core/svgPath";
import type { AnyDanmu, ButtonDanmu, PathDanmu } from "@/types/danmu";
import { resolveDanmuDefaults, type ResolvedDanmu } from "@/core/danmuDefaults";
import { hasTextContentEffect } from "@/core/effects";
import type { ParentClipCandidate, ParentClipLinkDiagnosis } from "@/core/timelineTracks";
import type { TimelineClip } from "@/types/timeline";

type ButtonTargetMode = "none" | "seek" | "av" | "bangumi";

const props = defineProps<{
  selected: AnyDanmu;
  resolvedSelected: ResolvedDanmu<AnyDanmu> | null;
  selectedClip: TimelineClip | null;
  parentCandidates: ParentClipCandidate[];
  parentDiagnosis: ParentClipLinkDiagnosis | null;
  currentTimeMs: number;
  pathNodeEditing?: boolean;
  canEditPathNodes?: boolean;
  locked?: boolean;
  inert?: boolean;
}>();

const emit = defineEmits<{
  (e: "update-field", key: string, value: unknown): void;
  (e: "update-resource-field", key: string, value: unknown): void;
  (e: "update-resource-fields", fields: Record<string, unknown>): void;
  (e: "update-parent-clip", parentClipId: string | undefined): void;
  (e: "locate-parent"): void;
  (e: "toggle-path-node-edit"): void;
  (e: "open-split-text"): void;
}>();

const { t } = useI18n();
const exportSvg = useSvgExport();
const shapes = useParametricShapesStore();
const openShapes = (invert = false) => {
  if (props.locked || props.inert) return;
  shapes.open(props.selectedClip ? { clipId: props.selectedClip.id, invert } : { assetId: props.selected.id, invert });
};

const NO_PARENT_VALUE = "__none__";

const onParentChange = (value: unknown) => {
  const next = typeof value === "string" && value !== NO_PARENT_VALUE ? value : undefined;
  emit("update-parent-clip", next);
};

const parentWarningMessage = computed<string | null>(() => {
  const diag = props.parentDiagnosis;
  if (!diag || diag.issues.length === 0) return null;
  if (diag.issues.includes("missingParent")) return t("properties.parentWarnings.missingParent");
  if (diag.issues.includes("invalidParentType")) return t("properties.parentWarnings.invalidParentType");
  if (diag.issues.includes("parentDisabled")) return t("properties.parentWarnings.parentDisabled");
  if (diag.issues.includes("parentHidden")) return t("properties.parentWarnings.parentHidden");
  const early = diag.issues.includes("startsBeforeParent");
  const late = diag.issues.includes("endsAfterParent");
  if (early && late) return t("properties.parentWarnings.outsideParent");
  if (early) return t("properties.parentWarnings.startsBeforeParent");
  if (late) return t("properties.parentWarnings.endsAfterParent");
  return null;
});

const currentButtonTarget = computed<ButtonDanmu["target"]>(() =>
  props.selected.type === "button" ? props.selected.target : undefined
);

const buttonTargetMode = computed<ButtonTargetMode>(() => {
  const target = currentButtonTarget.value;
  if (!target) return "none";
  if ("seek" in target) return "seek";
  if ("av" in target) return "av";
  if ("bangumi" in target) return "bangumi";
  return "none";
});

const seekTimeText = ref("00:00.000");
const videoIdText = ref("");
const targetOptionalTimeText = ref("");

watch(
  [() => props.selected.id, currentButtonTarget],
  ([selectedId, target], previous) => {
    const selectionChanged = !previous || selectedId !== previous[0];
    if (target && "seek" in target) {
      seekTimeText.value = formatStartTimeInput(target.seek.timeMs);
    } else {
      seekTimeText.value = "00:00.000";
    }
    if (target && "av" in target) {
      const nextVideoId = formatVideoTargetId(target.av);
      if (selectionChanged || !isSameVideoTargetId(parseVideoTargetId(videoIdText.value), target.av)) {
        videoIdText.value = nextVideoId;
      }
      targetOptionalTimeText.value =
        target.av.timeMs && target.av.timeMs > 0 ? formatStartTimeInput(target.av.timeMs) : "";
    } else if (target && "bangumi" in target) {
      videoIdText.value = "";
      targetOptionalTimeText.value =
        target.bangumi.timeMs && target.bangumi.timeMs > 0 ? formatStartTimeInput(target.bangumi.timeMs) : "";
    } else {
      videoIdText.value = "";
      targetOptionalTimeText.value = "";
    }
  },
  { immediate: true, deep: true }
);

const onButtonTargetModeChange = (value: unknown) => {
  if (typeof value !== "string") return;
  const mode = value as ButtonTargetMode;
  if (mode === buttonTargetMode.value) return;
  if (mode === "none") {
    emit("update-resource-field", "target", undefined);
    return;
  }
  if (mode === "seek") {
    emit("update-resource-field", "target", { seek: { timeMs: Math.max(0, Math.round(props.currentTimeMs)) } });
    return;
  }
  if (mode === "av") {
    emit("update-resource-field", "target", { av: { av: 0 } });
    return;
  }
  if (mode === "bangumi") {
    emit("update-resource-field", "target", { bangumi: { seasonId: 0 } });
  }
};

const commitSeekTime = (raw: string) => {
  const parsed = parseStartTimeInput(raw);
  if (parsed === null) {
    const current = currentButtonTarget.value;
    seekTimeText.value = current && "seek" in current ? formatStartTimeInput(current.seek.timeMs) : "00:00.000";
    return;
  }
  seekTimeText.value = formatStartTimeInput(parsed);
  emit("update-resource-field", "target", { seek: { timeMs: parsed } });
};

const pickCurrentPlayheadForSeek = () => {
  const timeMs = Math.max(0, Math.round(props.currentTimeMs));
  seekTimeText.value = formatStartTimeInput(timeMs);
  emit("update-resource-field", "target", { seek: { timeMs } });
};

const getAvTarget = (): ButtonAvTarget | null => {
  const target = currentButtonTarget.value;
  return target && "av" in target ? target.av : null;
};

const emitVideoTargetIfChanged = (current: ButtonAvTarget, next: ButtonAvTarget) => {
  if (next.av !== current.av || next.bvid !== current.bvid) {
    emit("update-resource-field", "target", { av: next });
  }
};

const onVideoIdInput = (val: string | number) => {
  videoIdText.value = String(val);
  const parsed = parseVideoTargetId(videoIdText.value);
  if (!parsed) return;
  const current = getAvTarget() ?? { av: 0 };
  emitVideoTargetIfChanged(current, replaceVideoTargetId(current, parsed));
};

const commitVideoId = (raw: string) => {
  const current = getAvTarget() ?? { av: 0 };
  const trimmed = raw.trim();
  if (!trimmed) {
    videoIdText.value = "";
    emitVideoTargetIfChanged(current, replaceVideoTargetId(current, { av: 0 }));
    return;
  }
  const parsed = parseVideoTargetId(trimmed);
  if (!parsed) {
    videoIdText.value = formatVideoTargetId(current);
    return;
  }
  const next = replaceVideoTargetId(current, parsed);
  videoIdText.value = formatVideoTargetId(next);
  emitVideoTargetIfChanged(current, next);
};

const updateAvPage = (val: string | number) => {
  const current = getAvTarget() ?? { av: 0 };
  const text = String(val).trim();
  if (!text) {
    const { page: _page, ...rest } = current;
    emit("update-resource-field", "target", { av: rest });
    return;
  }
  const parsed = Number.parseInt(text, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return;
  emit("update-resource-field", "target", { av: { ...current, page: parsed } });
};

const commitAvTime = (raw: string) => {
  const current = getAvTarget();
  if (!current) return;
  const trimmed = raw.trim();
  if (!trimmed) {
    const { timeMs: _timeMs, ...rest } = current;
    targetOptionalTimeText.value = "";
    emit("update-resource-field", "target", { av: rest });
    return;
  }
  const parsed = parseStartTimeInput(trimmed);
  if (parsed === null) {
    targetOptionalTimeText.value = current.timeMs && current.timeMs > 0 ? formatStartTimeInput(current.timeMs) : "";
    return;
  }
  if (parsed <= 0) {
    const { timeMs: _timeMs, ...rest } = current;
    targetOptionalTimeText.value = "";
    emit("update-resource-field", "target", { av: rest });
    return;
  }
  targetOptionalTimeText.value = formatStartTimeInput(parsed);
  emit("update-resource-field", "target", { av: { ...current, timeMs: parsed } });
};

const getBangumiTarget = () => {
  const target = currentButtonTarget.value;
  return target && "bangumi" in target ? target.bangumi : null;
};

const updateBangumiField = (field: "seasonId" | "episodeId", val: string | number) => {
  const current = getBangumiTarget() ?? { seasonId: 0 };
  const text = String(val).trim();
  if (field === "episodeId" && !text) {
    const { episodeId: _episodeId, ...rest } = current;
    emit("update-resource-field", "target", { bangumi: rest });
    return;
  }
  const parsed = Number.parseInt(text, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return;
  emit("update-resource-field", "target", { bangumi: { ...current, [field]: parsed } });
};

const commitBangumiTime = (raw: string) => {
  const current = getBangumiTarget();
  if (!current) return;
  const trimmed = raw.trim();
  if (!trimmed) {
    const { timeMs: _timeMs, ...rest } = current;
    targetOptionalTimeText.value = "";
    emit("update-resource-field", "target", { bangumi: rest });
    return;
  }
  const parsed = parseStartTimeInput(trimmed);
  if (parsed === null) {
    targetOptionalTimeText.value = current.timeMs && current.timeMs > 0 ? formatStartTimeInput(current.timeMs) : "";
    return;
  }
  if (parsed <= 0) {
    const { timeMs: _timeMs, ...rest } = current;
    targetOptionalTimeText.value = "";
    emit("update-resource-field", "target", { bangumi: rest });
    return;
  }
  targetOptionalTimeText.value = formatStartTimeInput(parsed);
  emit("update-resource-field", "target", { bangumi: { ...current, timeMs: parsed } });
};

const PATH_PRESET_ICONS: Record<SvgPathPresetId, typeof Square> = {
  rect: Square,
  circle: Circle,
  triangle: Triangle,
  star: Star,
  arrow: ArrowRight
};

const PATH_PRESET_LABEL_KEYS: Record<SvgPathPresetId, string> = {
  rect: "properties.identity.pathPresets.rect",
  circle: "properties.identity.pathPresets.circle",
  triangle: "properties.identity.pathPresets.triangle",
  star: "properties.identity.pathPresets.star",
  arrow: "properties.identity.pathPresets.arrow"
};

const PATH_GEOMETRY_ACTIONS: ReadonlyArray<{
  op: SvgPathGeometryOp;
  dataUi: string;
  icon: typeof FlipHorizontal2;
  labelKey: string;
}> = [
  { op: "flip-x", dataUi: "path-flip-horizontal", icon: FlipHorizontal2, labelKey: "properties.identity.flipHorizontal" },
  { op: "flip-y", dataUi: "path-flip-vertical", icon: FlipVertical2, labelKey: "properties.identity.flipVertical" },
  { op: "rotate-90", dataUi: "path-rotate-cw", icon: RotateCw, labelKey: "properties.identity.rotateCw90" },
  { op: "rotate-270", dataUi: "path-rotate-ccw", icon: RotateCcw, labelKey: "properties.identity.rotateCcw90" }
];

const resolvedPathD = computed(() => {
  if (props.selected.type !== "path") return "";
  const resolved = props.resolvedSelected as PathDanmu | null;
  return resolved?.d ?? props.selected.d ?? "";
});

const resolvedPathViewBox = computed(() => {
  if (props.selected.type !== "path") return undefined;
  const resolved = props.resolvedSelected as PathDanmu | null;
  return resolved?.viewBox ?? props.selected.viewBox;
});

const canTransformPathGeometry = computed(
  () => !props.locked && props.selected.type === "path" && parseSvgPathCommands(resolvedPathD.value).length > 0
);

const applyPathPreset = (id: SvgPathPresetId) => {
  if (props.locked) return;
  const preset = SVG_PATH_PRESETS.find(item => item.id === id);
  if (!preset) return;
  emit("update-resource-fields", { d: preset.d, viewBox: preset.viewBox });
};

const autoFitPathViewBox = () => {
  if (props.locked || props.selected.type !== "path") return;
  const resolved = props.resolvedSelected as PathDanmu | null;
  const d = resolved?.d ?? props.selected.d ?? "";
  const strokeWidth = resolved?.borderWidth ?? props.selected.borderWidth ?? 0;
  const result = computeAutoPathViewBox(d, strokeWidth);
  if (!result) return;
  const patch: Record<string, unknown> = { viewBox: result.viewBox };
  if (result.scaled) {
    patch.d = result.d;
  }
  emit("update-resource-fields", patch);
};

const applyPathGeometryTransform = (op: SvgPathGeometryOp) => {
  if (!canTransformPathGeometry.value) return;
  const result = transformSvgPathGeometry(resolvedPathD.value, resolvedPathViewBox.value, op);
  if (!result) return;
  const patch: Record<string, unknown> = { d: result.d };
  if (result.viewBox !== undefined) {
    patch.viewBox = result.viewBox;
  }
  if (result.scaled && result.scaleFactor && result.scaleFactor !== 1 && props.selected.type === "path") {
    const resolved = props.resolvedSelected as PathDanmu | null;
    const strokeWidth = resolved?.borderWidth ?? props.selected.borderWidth ?? 0;
    if (strokeWidth > 0) {
      patch.borderWidth = Number((strokeWidth * result.scaleFactor).toFixed(4));
    }
  }
  emit("update-resource-fields", patch);
};

const normalizeManualViewBox = (raw: string | number | undefined) => {
  const text = String(raw ?? "").trim();
  if (!text) return;
  const normalized = normalizeViewBoxString(text);
  if (normalized && normalized !== text) {
    emit("update-resource-field", "viewBox", normalized);
  }
};
const hasTypewriterEffect = computed(
  () =>
    props.selectedClip?.kind === "resource" &&
    hasTextContentEffect(props.selectedClip.effects)
);

const editableTextContent = computed(() => {
  if (props.selected.type !== "text") return "";
  if (hasTypewriterEffect.value) {
    return (resolveDanmuDefaults(props.selected) as { content?: string }).content ?? "";
  }
  return (props.resolvedSelected as { content?: string } | null)?.content ?? "";
});

const editableButtonText = computed(() => {
  if (props.selected.type !== "button") return "";
  if (hasTypewriterEffect.value) {
    return (resolveDanmuDefaults(props.selected) as { text?: string }).text ?? "";
  }
  return (props.resolvedSelected as { text?: string } | null)?.text ?? "";
});

const updateTextField = (key: "content" | "text", value: unknown) => {
  if (hasTypewriterEffect.value) {
    emit("update-resource-field", key, value);
    return;
  }
  emit("update-field", key, value);
};
</script>

<template>
  <div :inert="props.inert" id="properties-tab-identity" role="tabpanel" class="space-y-4 pb-4">
    <div class="flex items-center justify-between select-none">
      <Label class="text-xs font-semibold text-primary flex items-center gap-2 cursor-pointer">
        <span class="w-1 h-3 bg-primary rounded-full"></span>
        {{ t("properties.tabs.identity.title") }}
      </Label>
    </div>

    <div class="space-y-3 pt-1">
      <!-- 公共：自定义名称 -->
      <div class="space-y-1">
        <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.name") }}</span>
        <Input
          :model-value="props.selected.name"
          @update:model-value="v => emit('update-field', 'name', v)"
          :placeholder="t('properties.identity.namePlaceholder')"
          class="h-7 text-xs"
        />
      </div>
      <div v-if="props.selectedClip?.kind === 'resource'" class="space-y-1">
        <label class="text-xs text-muted-foreground font-medium" for="parent-clip">{{ t("properties.parentClip") }}</label>
        <div class="flex items-center gap-1.5">
          <Select
            :model-value="props.selectedClip.parentClipId ?? NO_PARENT_VALUE"
            @update:model-value="onParentChange"
          >
            <SelectTrigger id="parent-clip" size="sm" class="min-w-0 flex-1" data-ui="parent-clip-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="NO_PARENT_VALUE">{{ t("properties.noParent") }}</SelectItem>
              <SelectItem v-for="candidate in props.parentCandidates" :key="candidate.id" :value="candidate.id">
                {{ candidate.hidden ? t("properties.parentHiddenOption", { label: candidate.label }) : candidate.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <button
            v-if="props.selectedClip.parentClipId"
            type="button"
            data-ui="locate-parent-clip"
            class="size-7 shrink-0 rounded-sm border border-border bg-surface inline-flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            :title="t('properties.locateParent')"
            :aria-label="t('properties.locateParent')"
            @click="emit('locate-parent')"
          >
            <CornerUpRight class="size-3.5" />
          </button>
        </div>
        <p
          v-if="parentWarningMessage"
          data-ui="parent-lifecycle-warning"
          class="text-xs leading-snug"
          :class="props.parentDiagnosis?.status === 'error' ? 'text-destructive' : 'text-caution'"
        >
          {{ parentWarningMessage }}
        </p>
      </div>

      <!-- 文本特有：内容 -->
      <div v-if="props.selected.type === 'text'" class="space-y-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.content") }}</span>
          <Button
            v-if="props.selectedClip?.kind === 'resource' && !props.selectedClip.parentClipId"
            type="button"
            variant="outline"
            size="sm"
            class="h-6 px-2 text-[11px]"
            :disabled="props.locked || props.selectedClip.disabled"
            :title="t('properties.identity.splitText')"
            @click="emit('open-split-text')"
          >
            {{ t("properties.identity.splitText") }}
          </Button>
        </div>
        <Textarea
          :model-value="editableTextContent"
          @update:model-value="v => updateTextField('content', v)"
          class="min-h-20 text-xs resize-y leading-extended"
          :placeholder="t('properties.identity.contentPlaceholder')"
        />
      </div>

      <!-- 按钮特有：文本与跳转 -->
      <template v-if="props.selected.type === 'button'">
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.buttonText") }}</span>
          <Input
            :model-value="editableButtonText"
            @update:model-value="v => updateTextField('text', v)"
            class="h-7 text-xs"
            :placeholder="t('properties.identity.buttonTextPlaceholder')"
          />
        </div>
        <div class="space-y-1">
          <label class="text-xs text-muted-foreground font-medium" for="button-target-type">
            {{ t("properties.identity.targetType") }}
          </label>
          <Select :model-value="buttonTargetMode" @update:model-value="onButtonTargetModeChange">
            <SelectTrigger id="button-target-type" size="sm" data-ui="button-target-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{{ t("properties.identity.targetNone") }}</SelectItem>
              <SelectItem value="seek">{{ t("properties.identity.targetSeek") }}</SelectItem>
              <SelectItem value="av">{{ t("properties.identity.targetAvOption") }}</SelectItem>
              <SelectItem value="bangumi">{{ t("properties.identity.targetBangumiOption") }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <!-- seek 目标 -->
        <div v-if="buttonTargetMode === 'seek'" class="space-y-1">
          <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetTime") }}</span>
          <div class="flex items-center gap-1.5">
            <Input
              v-model="seekTimeText"
              data-ui="button-target-seek-time"
              class="h-7 min-w-0 flex-1 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetTimePlaceholder')"
              @blur="commitSeekTime(seekTimeText)"
              @keydown.enter.prevent="commitSeekTime(seekTimeText)"
            />
            <button
              type="button"
              data-ui="button-target-pick-playhead"
              class="size-7 shrink-0 rounded-sm border border-border bg-surface inline-flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              :title="t('properties.identity.targetPickPlayhead')"
              :aria-label="t('properties.identity.targetPickPlayhead')"
              @click="pickCurrentPlayheadForSeek"
            >
              <Crosshair class="size-3.5" />
            </button>
          </div>
        </div>

        <!-- av 目标 -->
        <div v-else-if="buttonTargetMode === 'av'" class="grid grid-cols-2 gap-2">
          <div class="col-span-2 space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetAv") }}</span>
            <Input
              data-ui="button-target-av-id"
              :model-value="videoIdText"
              @update:model-value="onVideoIdInput"
              @blur="commitVideoId(videoIdText)"
              @keydown.enter.prevent="commitVideoId(videoIdText)"
              class="h-7 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetAvPlaceholder')"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetPage") }}</span>
            <Input
              type="number"
              min="1"
              data-ui="button-target-av-page"
              :model-value="getAvTarget()?.page"
              @update:model-value="updateAvPage"
              class="h-7 text-xs font-mono tabular-nums"
              placeholder="1"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetTime") }}</span>
            <Input
              v-model="targetOptionalTimeText"
              data-ui="button-target-av-time"
              class="h-7 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetTimePlaceholder')"
              @blur="commitAvTime(targetOptionalTimeText)"
              @keydown.enter.prevent="commitAvTime(targetOptionalTimeText)"
            />
          </div>
        </div>

        <!-- bangumi 目标 -->
        <div v-else-if="buttonTargetMode === 'bangumi'" class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetSeasonId") }}</span>
            <Input
              type="number"
              min="0"
              data-ui="button-target-bangumi-season"
              :model-value="getBangumiTarget()?.seasonId"
              @update:model-value="v => updateBangumiField('seasonId', v)"
              class="h-7 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetSeasonIdPlaceholder')"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetEpisodeId") }}</span>
            <Input
              type="number"
              min="0"
              data-ui="button-target-bangumi-episode"
              :model-value="getBangumiTarget()?.episodeId"
              @update:model-value="v => updateBangumiField('episodeId', v)"
              class="h-7 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetEpisodeIdPlaceholder')"
            />
          </div>
          <div class="col-span-2 space-y-1">
            <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.targetTime") }}</span>
            <Input
              v-model="targetOptionalTimeText"
              data-ui="button-target-bangumi-time"
              class="h-7 text-xs font-mono tabular-nums"
              :placeholder="t('properties.identity.targetTimePlaceholder')"
              @blur="commitBangumiTime(targetOptionalTimeText)"
              @keydown.enter.prevent="commitBangumiTime(targetOptionalTimeText)"
            />
          </div>
        </div>
      </template>

      <!-- 路径特有：预设、路径与画布 -->
      <template v-if="props.selected.type === 'path'">
        <div class="flex flex-wrap items-center gap-0.5 [&>button]:size-6" data-ui="path-presets">
          <button
            v-for="preset in SVG_PATH_PRESETS"
            :key="preset.id"
            type="button"
            :data-path-preset="preset.id"
            class="size-7 rounded-sm border border-border bg-surface inline-flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            :title="t(PATH_PRESET_LABEL_KEYS[preset.id])"
            :aria-label="t(PATH_PRESET_LABEL_KEYS[preset.id])"
            @click="applyPathPreset(preset.id)"
          >
            <component :is="PATH_PRESET_ICONS[preset.id]" class="size-3.5" />
          </button>
          <Button data-ui="edit-shape" size="icon" variant="outline" :title="t('shapes.title')"
            :aria-label="t('shapes.title')" :disabled="props.locked || props.inert || shapes.locked" @click="openShapes()">
            <Shapes />
          </Button>
          <button
            type="button"
            data-ui="toggle-path-node-edit"
            class="ml-auto size-7 rounded-sm border border-border inline-flex items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none"
            :class="props.pathNodeEditing ? 'bg-secondary text-secondary-foreground border-primary' : 'bg-surface text-muted-foreground hover:bg-accent hover:text-foreground'"
            :disabled="!props.canEditPathNodes"
            :aria-pressed="Boolean(props.pathNodeEditing)"
            :title="t('properties.identity.editPathNodes')"
            :aria-label="t('properties.identity.editPathNodes')"
            @click="emit('toggle-path-node-edit')"
          >
            <Spline class="size-3.5" />
          </button>
        </div>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.pathData") }}</span>
          <Textarea
            data-ui="path-d-input"
            :model-value="(props.resolvedSelected as any)?.d"
            @update:model-value="v => emit('update-field', 'd', v)"
            class="min-h-20 text-xs font-mono resize-y"
            placeholder="M0 0 L10 10..."
          />
        </div>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground font-medium">{{ t("properties.identity.viewBox") }}</span>
          <div class="flex items-center gap-1.5">
            <Input
              data-ui="path-viewbox-input"
              :model-value="(props.resolvedSelected as any)?.viewBox"
              @update:model-value="v => emit('update-field', 'viewBox', v)"
              @blur="normalizeManualViewBox((props.resolvedSelected as any)?.viewBox)"
              @keydown.enter="normalizeManualViewBox((props.resolvedSelected as any)?.viewBox)"
              class="h-7 min-w-0 flex-1 text-xs font-mono tabular-nums"
              placeholder="0 0 100 100"
            />
            <button
              type="button"
              data-ui="path-auto-viewbox"
              class="size-7 shrink-0 rounded-sm border border-border bg-surface inline-flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              :title="t('properties.identity.autoViewBox')"
              :aria-label="t('properties.identity.autoViewBox')"
              @click="autoFitPathViewBox"
            >
              <Scan class="size-3.5" />
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1 pt-0.5 [&>button]:size-6" data-ui="path-geometry-actions">
            <button
              v-for="action in PATH_GEOMETRY_ACTIONS"
              :key="action.op"
              type="button"
              :data-ui="action.dataUi"
              :disabled="!canTransformPathGeometry"
              class="size-7 shrink-0 rounded-sm border border-border bg-surface inline-flex items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-40 disabled:pointer-events-none"
              :title="t(action.labelKey)"
              :aria-label="t(action.labelKey)"
              @click="applyPathGeometryTransform(action.op)"
            >
              <component :is="action.icon" class="size-3.5" />
            </button>
            <Button data-ui="invert-shape" variant="outline" size="icon" :title="t('shapes.invert')"
              :aria-label="t('shapes.invert')" :disabled="props.locked || props.inert || shapes.locked" @click="openShapes(true)">
              <Blend />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              data-ui="path-export-svg"
              class="size-7 shrink-0 rounded-sm bg-surface text-muted-foreground"
              :title="t('resources.exportSvg')"
              :aria-label="t('resources.exportSvg')"
              @click="props.selected.type === 'path' && exportSvg(props.selected)"
            >
              <Download class="size-3.5" />
            </Button>
            <PathEditingTools
              :resource-id="props.selected.id"
              :clip-id="props.selectedClip?.id ?? null"
              :d="resolvedPathD"
              :view-box="resolvedPathViewBox"
              :locked="props.locked"
            />
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
