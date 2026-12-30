<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { BASE_KEYFRAME_ID } from "@/core/keyframes";
import type { BatchEditableClipTarget, BatchClipFieldsSummary, BatchEditableFieldKey } from "@/core/batchClipProperties";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import type { ProjectFontFamily } from "@/core/fontFamily";
import ScrubNumberInput from "@/components/ui/scrub-number-input/ScrubNumberInput.vue";
import { useNumericPreview } from "@/composables/useInspectorPreview";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import {
  convertPercentagePropertyValue,
  formatColorHexInput,
  handleColorInputChange,
  handleNumericInputFocus,
  handleNumericInputKeydown,
  toHtmlColor
} from "./propertyInputHelpers";
import FontFamilyPicker from "./FontFamilyPicker.vue";
import TextAnchorControl from "./TextAnchorControl.vue";
import type { TextAnchor } from "@/core/canvasAnchor";

const props = defineProps<{
  targets: readonly BatchEditableClipTarget[];
  editableCount: number;
  lockedCount: number;
  totalCount: number;
  summary: BatchClipFieldsSummary;
  anchor: TextAnchor | null;
  hasCanvasReferenceSize: boolean;
  canvasReferenceSize: CoordinateReferenceSize | null;
  usedFontFamilies: readonly ProjectFontFamily[];
}>();

const emit = defineEmits<{
  (e: "update-anchor", anchor: TextAnchor, keepPosition: boolean): void;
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

const commitFontSize = (numericValue: number, explicitPercent: boolean) => {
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

const opacity = computed(() => Number(field("opacity")?.value ?? 1));

const preview = useNumericPreview(() => props.targets.map(({ clip, resource }) => ({ clip, resource, keyframeId: BASE_KEYFRAME_ID })));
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
      <TextAnchorControl v-if="props.summary.commonType === 'text'" :anchor="props.anchor"
        @change="(target, keep) => emit('update-anchor', target, keep)" />
      <!-- 通用变换、不透明度与时长 -->
      <div class="grid grid-cols-2 gap-2">
        <ScrubNumberInput
          field="x"
          :label="t('properties.transform.x')"
          data-ui="batch-field-x"
          :placeholder="fieldPlaceholder('x')"
          :mixed="field('x')?.mixed"
          :model-value="displayInputValue('x')"
          @preview="v => preview('x', v, true)"
          @commit="v => emit('update-override', 'x', `${v}%`)"
        />
        <ScrubNumberInput
          field="y"
          :label="t('properties.transform.y')"
          data-ui="batch-field-y"
          :placeholder="fieldPlaceholder('y')"
          :mixed="field('y')?.mixed"
          :model-value="displayInputValue('y')"
          @preview="v => preview('y', v, true)"
          @commit="v => emit('update-override', 'y', `${v}%`)"
        />
        <ScrubNumberInput
          field="scale"
          :label="t('properties.transform.scale')"
          data-ui="batch-field-scale"
          :placeholder="fieldPlaceholder('scale')"
          :mixed="field('scale')?.mixed"
          :step="0.1"
          :model-value="displayInputValue('scale')"
          @preview="v => preview('scale', v)"
          @commit="v => emit('update-override', 'scale', v)"
        />
        <ScrubNumberInput
          field="zIndex"
          :label="t('properties.transform.zIndex')"
          data-ui="batch-field-zIndex"
          :placeholder="fieldPlaceholder('zIndex')"
          :mixed="field('zIndex')?.mixed"
          :precision="0"
          :min-step="1"
          :model-value="displayInputValue('zIndex')"
          @preview="v => preview('zIndex', v)"
          @commit="v => emit('update-override', 'zIndex', v)"
        />
        <div class="col-span-2 space-y-1">
          <ScrubNumberInput
            field="duration"
            :label="t('properties.style.durationMs')"
            data-ui="batch-field-duration"
            :placeholder="fieldPlaceholder('duration')"
            :mixed="field('duration')?.mixed"
            :step="100"
            :precision="0"
            :min-step="1"
            :min="0"
            :model-value="displayInputValue('duration')"
            @preview="v => preview('duration', v)"
            @commit="v => emit('update-duration', v)"
          />
        </div>
        <div class="col-span-2 space-y-1">
          <ScrubNumberInput
            field="opacity"
            :label="t('properties.style.opacity')"
            :mixed="field('opacity')?.mixed"
            :placeholder="fieldPlaceholder('opacity')"
            :model-value="`${Number((opacity * 100).toFixed(4))}%`"
            :min="0"
            :max="100"
            class="w-20 flex-none"
            @preview="v => preview('opacity', v === null ? null : v / 100)"
            @commit="v => emit('update-override', 'opacity', v / 100)"
          >
            <Slider
              data-ui="batch-field-opacity"
              :model-value="[field('opacity')?.mixed ? 1 : opacity]"
              :max="1"
              :step="0.01"
              :aria-label="t('properties.style.opacity')"
              @update:model-value="v => v && emit('update-override', 'opacity', v[0])"
              class="min-w-0 flex-1 h-7"
            />
          </ScrubNumberInput>
        </div>
      </div>

      <!-- 文本同类型批量样式 -->
      <div v-if="props.summary.commonType === 'text'" class="space-y-2.5 border-t border-border/70 pt-3">
        <div class="grid grid-cols-2 gap-2">
          <div class="space-y-1">
            <ScrubNumberInput
              field="fontSize"
              :label="t('properties.style.fontSize')"
              data-ui="batch-field-fontSize"
              :placeholder="fieldPlaceholder('fontSize', t('properties.style.fontSizePlaceholder'))"
              :mixed="field('fontSize')?.mixed"
              :model-value="displayInputValue('fontSize')"
              @preview="v => preview('fontSize', v, isFontSizePercent)"
              @commit="commitFontSize"
            >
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
            </ScrubNumberInput>
          </div>

          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fontFamily") }}</span>
            <FontFamilyPicker
              data-ui="batch-field-fontFamily"
              :model-value="String(displayInputValue('fontFamily'))"
              :used-families="props.usedFontFamilies"
              :mixed="Boolean(field('fontFamily')?.mixed)"
              @update:model-value="value => emit('update-override', 'fontFamily', value)"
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

          <ScrubNumberInput
            field="strokeWidth"
            :label="t('properties.style.strokeWidth')"
            data-ui="batch-field-strokeWidth"
            :placeholder="fieldPlaceholder('strokeWidth')"
            :mixed="field('strokeWidth')?.mixed"
            :step="0.5"
            :min="0"
            :model-value="displayInputValue('strokeWidth')"
            @preview="v => preview('strokeWidth', v)"
            @commit="v => emit('update-override', 'strokeWidth', v)"
          />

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
            <ScrubNumberInput
              field="fontSize"
              :label="t('properties.style.fontSize')"
              data-ui="batch-field-fontSize"
              :placeholder="fieldPlaceholder('fontSize', t('properties.style.fontSizePlaceholder'))"
              :mixed="field('fontSize')?.mixed"
              :model-value="displayInputValue('fontSize')"
              @preview="v => preview('fontSize', v, isFontSizePercent)"
              @commit="commitFontSize"
            >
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
            </ScrubNumberInput>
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

          <ScrubNumberInput
            field="textAlpha"
            :label="t('properties.style.buttonTextAlpha')"
            data-ui="batch-field-textAlpha"
            :placeholder="fieldPlaceholder('textAlpha')"
            :mixed="field('textAlpha')?.mixed"
            :step="0.1"
            :min="0"
            :max="1"
            :model-value="displayInputValue('textAlpha')"
            @preview="v => preview('textAlpha', v)"
            @commit="v => emit('update-override', 'textAlpha', v)"
          />

          <ScrubNumberInput
            field="fillAlpha"
            :label="t('properties.style.buttonFillAlpha')"
            data-ui="batch-field-fillAlpha"
            :placeholder="fieldPlaceholder('fillAlpha')"
            :mixed="field('fillAlpha')?.mixed"
            :step="0.1"
            :min="0"
            :max="1"
            :model-value="displayInputValue('fillAlpha')"
            @preview="v => preview('fillAlpha', v)"
            @commit="v => emit('update-override', 'fillAlpha', v)"
          />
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

          <ScrubNumberInput
            field="fillAlpha"
            :label="t('properties.style.pathFillAlpha')"
            data-ui="batch-field-fillAlpha"
            :placeholder="fieldPlaceholder('fillAlpha')"
            :mixed="field('fillAlpha')?.mixed"
            :step="0.1"
            :min="0"
            :max="1"
            :model-value="displayInputValue('fillAlpha')"
            @preview="v => preview('fillAlpha', v)"
            @commit="v => emit('update-override', 'fillAlpha', v)"
          />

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

          <ScrubNumberInput
            field="borderWidth"
            :label="t('properties.style.borderWidth')"
            data-ui="batch-field-borderWidth"
            :placeholder="fieldPlaceholder('borderWidth')"
            :mixed="field('borderWidth')?.mixed"
            :step="0.5"
            :min="0"
            :model-value="displayInputValue('borderWidth')"
            @preview="v => preview('borderWidth', v)"
            @commit="v => emit('update-override', 'borderWidth', v)"
          />

          <ScrubNumberInput
            field="borderAlpha"
            :label="t('properties.style.borderAlpha')"
            data-ui="batch-field-borderAlpha"
            :placeholder="fieldPlaceholder('borderAlpha')"
            :mixed="field('borderAlpha')?.mixed"
            :step="0.1"
            :min="0"
            :max="1"
            :model-value="displayInputValue('borderAlpha')"
            @preview="v => preview('borderAlpha', v)"
            @commit="v => emit('update-override', 'borderAlpha', v)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
