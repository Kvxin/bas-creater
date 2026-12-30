<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import ScrubNumberInput from "@/components/ui/scrub-number-input/ScrubNumberInput.vue";
import { useNumericPreview } from "@/composables/useInspectorPreview";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import type { AnyDanmu, PathDanmu } from "@/types/danmu";
import type { ResolvedDanmu } from "@/core/danmuDefaults";
import type { ProjectFontFamily } from "@/core/fontFamily";
import type { TimelineClip } from "@/types/timeline";
import {
  formatColorHexInput,
  handleColorInputChange,
  handleNumericInputFocus,
  handleNumericInputKeydown,
  toHtmlColor,
  type PercentageField
} from "./propertyInputHelpers";
import FontFamilyPicker from "./FontFamilyPicker.vue";

const props = defineProps<{
  selected: AnyDanmu;
  resolvedSelected: ResolvedDanmu<AnyDanmu> | null;
  selectedClip: TimelineClip | null;
  hasCanvasReferenceSize: boolean;
  usedFontFamilies: readonly ProjectFontFamily[];
  locked?: boolean;
  getPercentageInputValue: (field: PercentageField) => string | number | undefined;
  pathDimension: (field: "width" | "height") => string | number | undefined;
  isPercentageValue: (field: PercentageField) => boolean;
  inert?: boolean;
}>();

const emit = defineEmits<{
  (e: "update-field", key: string, value: unknown, asNumber?: boolean): void;
  (e: "update-resource-field", key: string, value: unknown): void;
  (e: "update-duration", value: string | number): void;
  (e: "update-percentage-value", field: PercentageField, value: string | number): void;
  (e: "set-percentage-mode", field: PercentageField, enabled: boolean): void;
}>();

const { t } = useI18n();

const updateColor = (key: string, htmlHex: string, asNumber: boolean) => {
  const cleanHex = htmlHex.replace("#", "");
  emit("update-field", key, asNumber ? Number.parseInt(cleanHex, 16) : "0x" + cleanHex);
};

const updateBoolean = (key: string, value: boolean) => {
  emit("update-resource-field", key, value ? 1 : 0);
};

// public/bas.js 仅在 viewBox 非空时读取 Path 的 width / height，无 viewBox 时直接禁用控件反馈约束。
const hasPathViewBox = computed(() => {
  if (props.selected.type !== "path") return false;
  const resolved = props.resolvedSelected as PathDanmu | null;
  return Boolean((resolved?.viewBox ?? props.selected.viewBox ?? "").trim());
});

const selectedFontFamily = computed(() => {
  if (props.resolvedSelected?.type !== "text") return "";
  return props.resolvedSelected.fontFamily ?? "";
});

const preview = useNumericPreview(() => [{ clip: props.selectedClip, resource: props.selected }]);
</script>

<template>
  <div :inert="props.inert" id="properties-tab-style" role="tabpanel" class="space-y-4 pb-4">
    <div class="flex items-center justify-between select-none">
      <Label class="text-xs font-semibold text-muted-foreground flex items-center gap-2 cursor-pointer">
        <span class="w-1 h-3 bg-muted-foreground/50 rounded-full"></span>
        {{ t("properties.tabs.style.title") }}
      </Label>
    </div>

    <div class="space-y-4 pt-1">
      <!-- 整体不透明度与通用时长 -->
      <div class="grid grid-cols-2 gap-4">
        <div class="space-y-1">
          <div class="flex justify-between items-center mb-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.opacity") }}</span>
            <span class="text-xs text-muted-foreground font-mono tabular-nums"
              >{{ ((props.resolvedSelected?.opacity ?? 1) * 100).toFixed(0) }}%</span
            >
          </div>
          <Slider
            data-ui="style-opacity-slider"
            :disabled="props.locked"
            :model-value="[props.resolvedSelected?.opacity ?? 1]"
            :max="1"
            :step="0.01"
            @update:model-value="v => v && emit('update-field', 'opacity', v[0], true)"
            class="w-full h-7"
          />
        </div>
        <ScrubNumberInput
          field="durationMs"
          :label="t('properties.style.durationMs')"
          :disabled="props.locked"
          native-number
          :step="100"
          :precision="0"
          :min-step="1"
          :min="0"
          :model-value="props.selectedClip?.kind === 'resource' ? props.selectedClip.duration : props.selected.durationMs"
          @preview="v => preview('durationMs', v)"
          @commit="v => emit('update-duration', v)"
        />
      </div>

      <!-- 文本样式 -->
      <div v-if="props.selected.type === 'text'" class="space-y-4 pt-2">
        <div class="grid grid-cols-2 gap-4">
          <div class="space-y-1">
            <ScrubNumberInput
              field="fontSize"
              :label="t('properties.style.fontSize')"
              :placeholder="t('properties.style.fontSizePlaceholder')"
              :disabled="props.locked"
              :model-value="props.getPercentageInputValue('fontSize')"
              @preview="v => preview('fontSize', v, props.isPercentageValue('fontSize'))"
              @commit="v => emit('update-percentage-value', 'fontSize', v)"
            >
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground"
                :title="t('properties.style.fontSizePercentHint')"
                ><Switch
                  :model-value="props.isPercentageValue('fontSize')"
                  :disabled="props.locked || !props.hasCanvasReferenceSize"
                  @update:model-value="emit('set-percentage-mode', 'fontSize', $event)"
                />%</label
              >
            </ScrubNumberInput>
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fontFamily") }}</span>
            <FontFamilyPicker
              data-ui="style-field-fontFamily"
              :model-value="selectedFontFamily"
              :used-families="props.usedFontFamilies"
              :disabled="Boolean(props.locked || props.inert)"
              @update:model-value="v => emit('update-field', 'fontFamily', v)"
            />
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.textColor") }}</span>
            <div class="flex gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.color)"
                aria-label="Text color"
                @update:model-value="value => updateColor('color', value, true)"
              />
              <Input
                :model-value="formatColorHexInput((props.resolvedSelected as any)?.color)"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleColorInputChange(e, v => emit('update-field', 'color', v))"
                class="h-7 text-xs font-mono flex-1"
              />
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="space-y-1">
              <span class="text-xs text-muted-foreground">{{ t("properties.style.bold") }}</span>
              <div class="h-7 flex items-center">
                <button
                  type="button"
                  role="switch"
                  :aria-checked="!!(props.resolvedSelected as any)?.bold"
                  @click="updateBoolean('bold', !(props.resolvedSelected as any)?.bold)"
                  class="peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
                  :class="!!(props.resolvedSelected as any)?.bold ? 'bg-primary' : 'bg-input'"
                >
                  <span
                    class="pointer-events-none block h-4 w-4 rounded-full bg-background shadow-none ring-0 transition-transform"
                    :class="!!(props.resolvedSelected as any)?.bold ? 'translate-x-4' : 'translate-x-0'"
                  />
                </button>
              </div>
            </div>
            <div class="space-y-1">
              <span class="text-xs text-muted-foreground">{{ t("properties.style.textShadow") }}</span>
              <div class="h-7 flex items-center">
                <button
                  type="button"
                  role="switch"
                  :aria-checked="!!(props.resolvedSelected as any)?.textShadow"
                  @click="updateBoolean('textShadow', !(props.resolvedSelected as any)?.textShadow)"
                  class="peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
                  :class="!!(props.resolvedSelected as any)?.textShadow ? 'bg-primary' : 'bg-input'"
                >
                  <span
                    class="pointer-events-none block h-4 w-4 rounded-full bg-background shadow-none ring-0 transition-transform"
                    :class="!!(props.resolvedSelected as any)?.textShadow ? 'translate-x-4' : 'translate-x-0'"
                  />
                </button>
              </div>
            </div>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-4">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.strokeColor") }}</span>
            <div class="flex gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.strokeColor)"
                aria-label="Stroke color"
                @update:model-value="value => updateColor('strokeColor', value, true)"
              />
              <Input
                :model-value="formatColorHexInput((props.resolvedSelected as any)?.strokeColor)"
                @focus="handleNumericInputFocus"
                @keydown="handleNumericInputKeydown"
                @change="(e: Event) => handleColorInputChange(e, v => emit('update-field', 'strokeColor', v))"
                class="h-7 text-xs font-mono flex-1"
              />
            </div>
          </div>
          <ScrubNumberInput
            field="strokeWidth"
            :label="t('properties.style.strokeWidth')"
            :disabled="props.locked"
            native-number
            :step="0.5"
            :min="0"
            :model-value="props.resolvedSelected?.type === 'text' ? props.resolvedSelected.strokeWidth : undefined"
            @preview="v => preview('strokeWidth', v)"
            @commit="v => emit('update-field', 'strokeWidth', v, true)"
          />
        </div>
      </div>

      <!-- 按钮样式 -->
      <div v-if="props.selected.type === 'button'" class="space-y-4 pt-2">
        <div class="grid grid-cols-2 gap-4">
          <div class="space-y-1">
            <ScrubNumberInput
              field="fontSize"
              :label="t('properties.style.fontSize')"
              :placeholder="t('properties.style.fontSizePlaceholder')"
              :disabled="props.locked"
              :model-value="props.getPercentageInputValue('fontSize')"
              @preview="v => preview('fontSize', v, props.isPercentageValue('fontSize'))"
              @commit="v => emit('update-percentage-value', 'fontSize', v)"
            >
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground"
                :title="t('properties.style.fontSizePercentHint')"
                ><Switch
                  :model-value="props.isPercentageValue('fontSize')"
                  :disabled="props.locked || !props.hasCanvasReferenceSize"
                  @update:model-value="emit('set-percentage-mode', 'fontSize', $event)"
                />%</label
              >
            </ScrubNumberInput>
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.textColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.textColor)"
                aria-label="Button text color"
                @update:model-value="value => updateColor('textColor', value, true)"
              />
              <span class="text-xs font-mono uppercase">{{
                toHtmlColor((props.resolvedSelected as any)?.textColor)
              }}</span>
            </div>
          </div>
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fillColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.fillColor)"
                aria-label="Fill color"
                @update:model-value="value => updateColor('fillColor', value, true)"
              />
              <span class="text-xs font-mono uppercase">{{
                toHtmlColor((props.resolvedSelected as any)?.fillColor)
              }}</span>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <ScrubNumberInput
              field="textAlpha"
              :label="t('properties.style.buttonTextAlpha')"
              :disabled="props.locked"
              :step="0.1"
              :min="0"
              :max="1"
              :model-value="props.resolvedSelected?.type === 'button' ? props.resolvedSelected.textAlpha : undefined"
              @preview="v => preview('textAlpha', v)"
              @commit="v => emit('update-field', 'textAlpha', v, true)"
            />
            <ScrubNumberInput
              field="fillAlpha"
              :label="t('properties.style.buttonFillAlpha')"
              :disabled="props.locked"
              :step="0.1"
              :min="0"
              :max="1"
              :model-value="props.resolvedSelected?.type === 'button' ? props.resolvedSelected.fillAlpha : undefined"
              @preview="v => preview('fillAlpha', v)"
              @commit="v => emit('update-field', 'fillAlpha', v, true)"
            />
          </div>
        </div>
      </div>

      <!-- 路径样式 -->
      <div v-if="props.selected.type === 'path'" class="space-y-4 pt-2">
        <div class="grid grid-cols-2 gap-4">
          <div class="space-y-1">
            <ScrubNumberInput
              field="width"
              :label="t('properties.style.width')"
              data-ui="path-width-input"
              :fallback="props.pathDimension('width')"
              :disabled="props.locked || !hasPathViewBox"
              :min="0"
              :model-value="props.getPercentageInputValue('width')"
              @preview="v => preview('width', v, props.isPercentageValue('width'))"
              @commit="v => emit('update-percentage-value', 'width', v)"
            >
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground"
                :class="!hasPathViewBox ? 'opacity-50' : ''"
                :title="t('properties.style.widthPercentHint')"
                ><Switch
                  :model-value="props.isPercentageValue('width')"
                  :disabled="props.locked || !hasPathViewBox || !props.hasCanvasReferenceSize"
                  @update:model-value="emit('set-percentage-mode', 'width', $event)"
                />%</label
              >
            </ScrubNumberInput>
          </div>
          <div class="space-y-1">
            <ScrubNumberInput
              field="height"
              :label="t('properties.style.height')"
              data-ui="path-height-input"
              :fallback="props.pathDimension('height')"
              :disabled="props.locked || !hasPathViewBox"
              :min="0"
              :model-value="props.getPercentageInputValue('height')"
              @preview="v => preview('height', v, props.isPercentageValue('height'))"
              @commit="v => emit('update-percentage-value', 'height', v)"
            >
              <label
                class="flex items-center gap-1 text-xs text-muted-foreground"
                :class="!hasPathViewBox ? 'opacity-50' : ''"
                :title="t('properties.style.heightPercentHint')"
                ><Switch
                  :model-value="props.isPercentageValue('height')"
                  :disabled="props.locked || !hasPathViewBox || !props.hasCanvasReferenceSize"
                  @update:model-value="emit('set-percentage-mode', 'height', $event)"
                />%</label
              >
            </ScrubNumberInput>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-4">
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.fillColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.fillColor)"
                aria-label="Fill color"
                @update:model-value="value => updateColor('fillColor', value, true)"
              />
              <span class="text-xs font-mono uppercase">{{
                toHtmlColor((props.resolvedSelected as any)?.fillColor)
              }}</span>
            </div>
          </div>
          <ScrubNumberInput
            field="fillAlpha"
            :label="t('properties.style.pathFillAlpha')"
            :disabled="props.locked"
            :step="0.1"
            :min="0"
            :max="1"
            :model-value="props.resolvedSelected?.type === 'path' ? props.resolvedSelected.fillAlpha : undefined"
            @preview="v => preview('fillAlpha', v)"
            @commit="v => emit('update-field', 'fillAlpha', v, true)"
          />
          <div class="space-y-1">
            <span class="text-xs text-muted-foreground">{{ t("properties.style.strokeColor") }}</span>
            <div class="flex items-center gap-2">
              <ColorPicker
                :model-value="toHtmlColor((props.resolvedSelected as any)?.borderColor)"
                aria-label="Border color"
                @update:model-value="value => updateColor('borderColor', value, true)"
              />
              <span class="text-xs font-mono uppercase">{{
                toHtmlColor((props.resolvedSelected as any)?.borderColor)
              }}</span>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <ScrubNumberInput
              field="borderWidth"
              :label="t('properties.style.borderWidth')"
              :disabled="props.locked"
              :step="0.5"
              :min="0"
              :model-value="props.resolvedSelected?.type === 'path' ? props.resolvedSelected.borderWidth : undefined"
              @preview="v => preview('borderWidth', v)"
              @commit="v => emit('update-field', 'borderWidth', v, true)"
            />
            <ScrubNumberInput
              field="borderAlpha"
              :label="t('properties.style.borderAlpha')"
              :disabled="props.locked"
              :step="0.1"
              :min="0"
              :max="1"
              :model-value="props.resolvedSelected?.type === 'path' ? props.resolvedSelected.borderAlpha : undefined"
              @preview="v => preview('borderAlpha', v)"
              @commit="v => emit('update-field', 'borderAlpha', v, true)"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
