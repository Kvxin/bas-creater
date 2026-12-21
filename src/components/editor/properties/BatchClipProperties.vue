<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { BatchClipFieldsSummary, BatchEditableFieldKey } from "@/core/batchClipProperties";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import {
  convertPercentagePropertyValue,
  formatColorHexInput,
  handleColorInputChange,
  handleNumericInputChange,
  handleNumericInputFocus,
  handleNumericInputKeydown,
  toHtmlColor
} from "./propertyInputHelpers";

const props = defineProps<{
  editableCount: number;
  lockedCount: number;
  totalCount: number;
  summary: BatchClipFieldsSummary;
  hasCanvasReferenceSize: boolean;
  canvasReferenceSize: CoordinateReferenceSize | null;
}>();

const emit = defineEmits<{
  (e: "update-override", key: string, value: unknown): void;
  (e: "update-duration", durationMs: number): void;
}>();

const { t } = useI18n();

const fontSizePercentOverride = ref<boolean | null>(null);

watch(
  () => [props.editableCount, props.summary.commonType] as const,
  () => {
    fontSizePercentOverride.value = null;
  }
);

const field = (key: BatchEditableFieldKey) => props.summary.fields[key];

const displayInputValue = (key: BatchEditableFieldKey): string | number => {
  const entry = field(key);
  if (!entry || entry.mixed || entry.value === undefined || entry.value === null) return "";
  return typeof entry.value === "string" || typeof entry.value === "number" ? entry.value : "";
};

const fieldPlaceholder = (key: BatchEditableFieldKey, fallback = ""): string =>
  field(key)?.mixed ? t("properties.batch.mixed") : fallback;

const isFontSizePercent = computed(() => {
  if (fontSizePercentOverride.value !== null) return fontSizePercentOverride.value;
  const entry = field("fontSize");
  if (!entry || entry.mixed) return false;
  return typeof entry.value === "string" && entry.value.trim().endsWith("%");
});

const commitCoordinate = (key: "x" | "y", raw: string) => {
  const numericValue = Number.parseFloat(raw);
  if (!Number.isFinite(numericValue)) return;
  emit("update-override", key, `${numericValue}%`);
};

const commitNumber = (key: string, raw: string) => {
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return;
  emit("update-override", key, parsed);
};

const commitDuration = (raw: string) => {
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return;
  emit("update-duration", Math.max(0, parsed));
};

const commitFontSize = (raw: string) => {
  const trimmed = raw.trim();
  const numericValue = Number.parseFloat(trimmed);
  if (!Number.isFinite(numericValue)) return;
  const explicitPercent = trimmed.endsWith("%");
  const wantsPercent = explicitPercent || isFontSizePercent.value;
  if (explicitPercent) {
    fontSizePercentOverride.value = true;
  }
  emit("update-override", "fontSize", wantsPercent ? `${numericValue}%` : numericValue);
};

const toggleFontSizePercentMode = (enabled: boolean) => {
  fontSizePercentOverride.value = enabled;
  const entry = field("fontSize");
  if (!entry || entry.mixed || entry.value === undefined) return;
  const converted = convertPercentagePropertyValue(
    "fontSize",
    entry.value as string | number,
    enabled,
    props.canvasReferenceSize
  );
  if (converted !== null) {
    emit("update-override", "fontSize", converted);
  }
};

const commitColorPicker = (key: string, htmlHex: string, asNumber: boolean) => {
  const cleanHex = htmlHex.replace("#", "");
  emit("update-override", key, asNumber ? Number.parseInt(cleanHex, 16) : `0x${cleanHex}`);
};

const onTextFocus = (event: FocusEvent) => {
  const input = event.target as HTMLInputElement;
  input.dataset.originalValue = input.value;
};

const onTextCommit = (key: string, event: Event, allowEmptyWhenUnmixed = false) => {
  const input = event.target as HTMLInputElement;
  const prev = input.dataset.originalValue ?? "";
  if (input.value === prev) return;
  const trimmed = input.value.trim();
  if (!trimmed && (field(key as BatchEditableFieldKey)?.mixed || !allowEmptyWhenUnmixed)) return;
  emit("update-override", key, input.value);
};

const colorPickerValue = (key: BatchEditableFieldKey) => {
  const entry = field(key);
  if (!entry || entry.mixed) return "#000000";
  return toHtmlColor(entry.value as string | number | undefined);
};

const displayColorInputValue = (key: BatchEditableFieldKey): string => {
  const entry = field(key);
  if (!entry || entry.mixed || entry.value === undefined || entry.value === null) return "";
  return formatColorHexInput(entry.value as string | number);
};

const opacityPercentLabel = computed(() => {
  const entry = field("opacity");
  if (!entry || entry.mixed) return t("properties.batch.mixed");
  const numeric = typeof entry.value === "number" ? entry.value : 1;
  return `${(numeric * 100).toFixed(0)}%`;
});
</script>

<template>
  <div class="space-y-3 border-t border-border/70 pt-3" data-ui="batch-clip-properties">
    <div class="flex items-center justify-between gap-2">
      <Label class="text-xs font-semibold text-foreground">{{ t("properties.batch.title") }}</Label>
      <span
        v-if="props.lockedCount > 0 || props.editableCount < props.totalCount"
        class="text-[11px] text-muted-foreground font-mono tabular-nums"
        data-ui="batch-editable-count"
      >
        {{ t("properties.batch.editableCount", { editable: props.editableCount, total: props.totalCount }) }}
      </span>
    </div>

    <p
      v-if="props.editableCount === 0"
      class="text-xs text-muted-foreground"
      data-ui="batch-no-editable"
    >
      {{ t("properties.batch.noEditableClips") }}
    </p>

    <div v-else class="space-y-3">
      <!-- 通用变换与时长 -->
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("properties.transform.x") }}</span>
          <Input
            data-ui="batch-field-x"
            :model-value="displayInputValue('x')"
            :placeholder="fieldPlaceholder('x')"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, v => commitCoordinate('x', v))"
            class="h-7 text-xs font-mono tabular-nums"
          />
        </div>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("properties.transform.y") }}</span>
          <Input
            data-ui="batch-field-y"
            :model-value="displayInputValue('y')"
            :placeholder="fieldPlaceholder('y')"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, v => commitCoordinate('y', v))"
            class="h-7 text-xs font-mono tabular-nums"
          />
        </div>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("properties.transform.scale") }}</span>
          <Input
            data-ui="batch-field-scale"
            type="number"
            step="0.1"
            :model-value="displayInputValue('scale')"
            :placeholder="fieldPlaceholder('scale')"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('scale', v))"
            class="h-7 text-xs font-mono tabular-nums"
          />
        </div>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("properties.transform.zIndex") }}</span>
          <Input
            data-ui="batch-field-zIndex"
            type="number"
            step="1"
            :model-value="displayInputValue('zIndex')"
            :placeholder="fieldPlaceholder('zIndex')"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('zIndex', v))"
            class="h-7 text-xs font-mono tabular-nums"
          />
        </div>
        <div class="col-span-2 space-y-1">
          <span class="text-xs text-muted-foreground">{{ t("properties.style.durationMs") }}</span>
          <Input
            data-ui="batch-field-duration"
            type="number"
            min="0"
            step="100"
            :model-value="displayInputValue('duration')"
            :placeholder="fieldPlaceholder('duration')"
            @focus="handleNumericInputFocus"
            @keydown="handleNumericInputKeydown"
            @change="(e: Event) => handleNumericInputChange(e, commitDuration)"
            class="h-7 text-xs font-mono tabular-nums"
          />
        </div>
      </div>

      <!-- 文本同类型批量样式 -->
      <div v-if="props.summary.commonType === 'text'" class="space-y-2.5 border-t border-border/70 pt-3">
        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fontSize") }}</span>
            <div class="flex gap-1.5">
              <Input
                data-ui="batch-field-fontSize"
                :model-value="displayInputValue('fontSize')"
                :placeholder="fieldPlaceholder('fontSize', t('properties.style.fontSizePlaceholder'))"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, commitFontSize)"
                class="h-7 min-w-0 flex-1 text-xs font-mono tabular-nums"
              />
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground shrink-0"
                :title="t('properties.style.fontSizePercentHint')"
              >
                <Switch
                  data-ui="batch-field-fontSize-percent"
                  :model-value="isFontSizePercent"
                  :disabled="!props.hasCanvasReferenceSize"
                  @update:model-value="toggleFontSizePercentMode"
                />%
              </label>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fontFamily") }}</span>
            <Input
              data-ui="batch-field-fontFamily"
              :model-value="displayInputValue('fontFamily')"
              :placeholder="fieldPlaceholder('fontFamily')"
              @focus="onTextFocus"
              @change="(e: Event) => onTextCommit('fontFamily', e)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              class="h-7 text-xs"
            />
          </div>

          <div class="col-span-2 space-y-1">
            <div class="flex items-center justify-between">
              <span class="text-xs text-muted-foreground">{{ t("properties.style.opacity") }}</span>
              <span class="text-xs text-muted-foreground font-mono tabular-nums">{{ opacityPercentLabel }}</span>
            </div>
            <Slider
              data-ui="batch-field-opacity"
              :model-value="[field('opacity')?.mixed ? 1 : Number(field('opacity')?.value ?? 1)]"
              :max="1"
              :step="0.01"
              @update:model-value="v => v && emit('update-override', 'opacity', v[0])"
              class="w-full h-7"
            />
          </div>

          <div class="col-span-2 space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.textColor") }}</span>
            <div class="flex gap-2">
              <ColorPicker
                data-ui="batch-field-color-picker"
                :model-value="colorPickerValue('color')"
                :mixed="Boolean(field('color')?.mixed)"
                :aria-label="t('properties.style.textColor')"
                @update:model-value="value => commitColorPicker('color', value, true)"
              />
              <Input
                data-ui="batch-field-color"
                :model-value="displayColorInputValue('color')"
                :placeholder="fieldPlaceholder('color')"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleColorInputChange(e, v => emit('update-override', 'color', v))"
                class="h-7 text-xs font-mono flex-1"
              />
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.bold") }}</span>
            <div class="h-7 flex items-center gap-2">
              <Switch
                data-ui="batch-field-bold"
                :model-value="Boolean(!field('bold')?.mixed && field('bold')?.value)"
                @update:model-value="v => emit('update-override', 'bold', v ? 1 : 0)"
              />
              <span v-if="field('bold')?.mixed" class="text-[11px] text-muted-foreground">
                {{ t("properties.batch.mixed") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.textShadow") }}</span>
            <div class="h-7 flex items-center gap-2">
              <Switch
                data-ui="batch-field-textShadow"
                :model-value="Boolean(!field('textShadow')?.mixed && field('textShadow')?.value)"
                @update:model-value="v => emit('update-override', 'textShadow', v ? 1 : 0)"
              />
              <span v-if="field('textShadow')?.mixed" class="text-[11px] text-muted-foreground">
                {{ t("properties.batch.mixed") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.strokeWidth") }}</span>
            <Input
              data-ui="batch-field-strokeWidth"
              type="number"
              min="0"
              step="0.5"
              :model-value="displayInputValue('strokeWidth')"
              :placeholder="fieldPlaceholder('strokeWidth')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('strokeWidth', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.strokeColor") }}</span>
            <div class="flex gap-1.5">
              <ColorPicker
                data-ui="batch-field-strokeColor-picker"
                :model-value="colorPickerValue('strokeColor')"
                :mixed="Boolean(field('strokeColor')?.mixed)"
                :aria-label="t('properties.style.strokeColor')"
                @update:model-value="value => commitColorPicker('strokeColor', value, true)"
              />
              <Input
                data-ui="batch-field-strokeColor"
                :model-value="displayColorInputValue('strokeColor')"
                :placeholder="fieldPlaceholder('strokeColor')"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleColorInputChange(e, v => emit('update-override', 'strokeColor', v))"
                class="h-7 min-w-0 text-xs font-mono flex-1"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- 按钮同类型批量样式 -->
      <div v-else-if="props.summary.commonType === 'button'" class="space-y-2.5 border-t border-border/70 pt-3">
        <div class="grid grid-cols-2 gap-2">
          <div class="col-span-2 space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fontSize") }}</span>
            <div class="flex gap-1.5">
              <Input
                data-ui="batch-field-fontSize"
                :model-value="displayInputValue('fontSize')"
                :placeholder="fieldPlaceholder('fontSize', t('properties.style.fontSizePlaceholder'))"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleNumericInputChange(e, commitFontSize)"
                class="h-7 min-w-0 flex-1 text-xs font-mono tabular-nums"
              />
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground shrink-0"
                :title="t('properties.style.fontSizePercentHint')"
              >
                <Switch
                  data-ui="batch-field-fontSize-percent"
                  :model-value="isFontSizePercent"
                  :disabled="!props.hasCanvasReferenceSize"
                  @update:model-value="toggleFontSizePercentMode"
                />%
              </label>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.textColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                data-ui="batch-field-textColor-picker"
                :model-value="colorPickerValue('textColor')"
                :mixed="Boolean(field('textColor')?.mixed)"
                :aria-label="t('properties.style.textColor')"
                @update:model-value="value => commitColorPicker('textColor', value, true)"
              />
              <span class="text-xs font-mono uppercase text-muted-foreground">
                {{ field("textColor")?.mixed ? t("properties.batch.mixed") : colorPickerValue("textColor") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fillColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                data-ui="batch-field-fillColor-picker"
                :model-value="colorPickerValue('fillColor')"
                :mixed="Boolean(field('fillColor')?.mixed)"
                :aria-label="t('properties.style.fillColor')"
                @update:model-value="value => commitColorPicker('fillColor', value, true)"
              />
              <span class="text-xs font-mono uppercase text-muted-foreground">
                {{ field("fillColor")?.mixed ? t("properties.batch.mixed") : colorPickerValue("fillColor") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.buttonTextAlpha") }}</span>
            <Input
              data-ui="batch-field-textAlpha"
              type="number"
              step="0.1"
              min="0"
              max="1"
              :model-value="displayInputValue('textAlpha')"
              :placeholder="fieldPlaceholder('textAlpha')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('textAlpha', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.buttonFillAlpha") }}</span>
            <Input
              data-ui="batch-field-fillAlpha"
              type="number"
              step="0.1"
              min="0"
              max="1"
              :model-value="displayInputValue('fillAlpha')"
              :placeholder="fieldPlaceholder('fillAlpha')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('fillAlpha', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>
        </div>
      </div>

      <!-- 路径同类型批量样式 -->
      <div v-else-if="props.summary.commonType === 'path'" class="space-y-2.5 border-t border-border/70 pt-3">
        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fillColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                data-ui="batch-field-fillColor-picker"
                :model-value="colorPickerValue('fillColor')"
                :mixed="Boolean(field('fillColor')?.mixed)"
                :aria-label="t('properties.style.fillColor')"
                @update:model-value="value => commitColorPicker('fillColor', value, true)"
              />
              <span class="text-xs font-mono uppercase text-muted-foreground">
                {{ field("fillColor")?.mixed ? t("properties.batch.mixed") : colorPickerValue("fillColor") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.pathFillAlpha") }}</span>
            <Input
              data-ui="batch-field-fillAlpha"
              type="number"
              step="0.1"
              min="0"
              max="1"
              :model-value="displayInputValue('fillAlpha')"
              :placeholder="fieldPlaceholder('fillAlpha')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('fillAlpha', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.strokeColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                data-ui="batch-field-borderColor-picker"
                :model-value="colorPickerValue('borderColor')"
                :mixed="Boolean(field('borderColor')?.mixed)"
                :aria-label="t('properties.style.strokeColor')"
                @update:model-value="value => commitColorPicker('borderColor', value, true)"
              />
              <span class="text-xs font-mono uppercase text-muted-foreground">
                {{ field("borderColor")?.mixed ? t("properties.batch.mixed") : colorPickerValue("borderColor") }}
              </span>
            </div>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.borderWidth") }}</span>
            <Input
              data-ui="batch-field-borderWidth"
              type="number"
              min="0"
              step="0.5"
              :model-value="displayInputValue('borderWidth')"
              :placeholder="fieldPlaceholder('borderWidth')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('borderWidth', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.borderAlpha") }}</span>
            <Input
              data-ui="batch-field-borderAlpha"
              type="number"
              step="0.1"
              min="0"
              max="1"
              :model-value="displayInputValue('borderAlpha')"
              :placeholder="fieldPlaceholder('borderAlpha')"
              @focus="handleNumericInputFocus"
              @keydown="handleNumericInputKeydown"
              @change="(e: Event) => handleNumericInputChange(e, v => commitNumber('borderAlpha', v))"
              class="h-7 text-xs font-mono tabular-nums"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
