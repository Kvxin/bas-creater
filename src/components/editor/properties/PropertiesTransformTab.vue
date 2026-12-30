<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import ScrubNumberInput from "@/components/ui/scrub-number-input/ScrubNumberInput.vue";
import { useNumericPreview } from "@/composables/useInspectorPreview";
import { useTimelineStore } from "@/stores/timeline";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { CanvasAlignAction } from "@/core/canvasAlign";
import type { TextAnchor } from "@/core/canvasAnchor";
import TextAnchorControl from "./TextAnchorControl.vue";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip } from "@/types/timeline";
import type { ResolvedDanmu } from "@/core/danmuDefaults";
import { CANVAS_ALIGN_BUTTONS } from "./canvasAlignUi";
import {
  type AnchorAxis,
  type PercentageField
} from "./propertyInputHelpers";

const props = defineProps<{
  locked?: boolean;
  selected: AnyDanmu;
  resolvedSelected: ResolvedDanmu<AnyDanmu> | null;
  selectedClip: TimelineClip | null;
  canAlignToCanvas?: boolean;
  effectiveZ?: number;
  anchorPercentageMode: Record<AnchorAxis, boolean>;
  getPercentageInputValue: (field: PercentageField) => string | number | undefined;
  inert?: boolean;
}>();

const emit = defineEmits<{
  (e: "update-field", key: string, value: unknown, asNumber?: boolean): void;
  (e: "update-anchor", anchor: Partial<TextAnchor>, keepPosition: boolean): void;
  (e: "update-clip-3d", patch: { threeD?: boolean; billboard?: boolean; z?: number }): void;
  (e: "update-percentage-value", field: PercentageField, value: string | number): void;
  (e: "update-anchor-percentage-mode", axis: AnchorAxis, enabled: boolean): void;
  (e: "align-to-canvas", action: CanvasAlignAction): void;
}>();

const { t } = useI18n();

const getAnchorValue = (axis: AnchorAxis) => {
  const key = axis === "x" ? "anchorX" : "anchorY";
  const value = props.resolvedSelected?.[key] ?? 0;
  return props.anchorPercentageMode[axis] ? value * 100 : value;
};

const timeline = useTimelineStore();
let anchorGeometry: ReturnType<typeof timeline.resolveTextAnchorGeometry>;
const preview = useNumericPreview(() => [{ clip: props.selectedClip, resource: props.selected, anchorGeometry }]);
const anchorKey = (axis: AnchorAxis) => axis === "x" ? "anchorX" : "anchorY";
const anchorValue = (axis: AnchorAxis, value: number) => props.anchorPercentageMode[axis] ? value / 100 : value;

const previewAnchorValue = (axis: AnchorAxis, value: number | null, keepPosition: boolean) => {
  // 同一次拖动或连续步进从原片段投影，不能重复测量预览 DOM 或累加位移。
  if (value !== null && keepPosition && props.selectedClip?.kind === "resource" && props.selected.type === "text") {
    anchorGeometry ??= timeline.resolveTextAnchorGeometry(props.selectedClip, props.selected);
  } else {
    anchorGeometry = undefined;
  }
  preview(anchorKey(axis), value === null ? null : anchorValue(axis, value));
};
</script>

<template>
  <div :inert="props.inert" id="properties-tab-transform" role="tabpanel" class="space-y-4 pb-4">
    <div class="flex items-center justify-between select-none">
      <Label class="text-xs font-semibold text-muted-foreground flex items-center gap-2 cursor-pointer">
        <span class="w-1 h-3 bg-muted-foreground/50 rounded-full"></span>
        {{ t("properties.tabs.transform.title") }}
      </Label>
    </div>

    <div class="space-y-3 pt-1">
      <div class="grid grid-cols-2 gap-x-4 gap-y-3">
        <ScrubNumberInput
          field="x"
          :label="t('properties.transform.x')"
          :disabled="props.locked"
          :model-value="props.getPercentageInputValue('x')"
          @preview="v => preview('x', v, true)"
          @commit="v => emit('update-percentage-value', 'x', v)"
        />
        <ScrubNumberInput
          field="y"
          :label="t('properties.transform.y')"
          :disabled="props.locked"
          :model-value="props.getPercentageInputValue('y')"
          @preview="v => preview('y', v, true)"
          @commit="v => emit('update-percentage-value', 'y', v)"
        />
        <ScrubNumberInput
          field="scale"
          :label="t('properties.transform.scale')"
          :disabled="props.locked"
          :step="0.1"
          :model-value="props.resolvedSelected?.scale"
          @preview="v => preview('scale', v)"
          @commit="v => emit('update-field', 'scale', v, true)"
        />
        <ScrubNumberInput
          field="zIndex"
          :label="t('properties.transform.zIndex')"
          :disabled="props.locked"
          :precision="0"
          :min-step="1"
          :model-value="props.resolvedSelected?.zIndex"
          @preview="v => preview('zIndex', v)"
          @commit="v => emit('update-field', 'zIndex', v, true)"
        />
      </div>

      <TextAnchorControl v-if="props.selected.type === 'text'" :key="props.selectedClip?.id ?? props.selected.id"
        :anchor="props.resolvedSelected" :master="!props.selectedClip" :locked="props.locked"
        @change="(target, keep) => emit('update-anchor', target, keep)" v-slot="{ keepPosition }">
        <div class="min-w-0 flex-1 space-y-2">
          <ScrubNumberInput
            v-for="axis in (['x', 'y'] as const)" :key="axis"
            :field="anchorKey(axis)"
            :label="t(axis === 'x' ? 'properties.transform.anchorX' : 'properties.transform.anchorY')"
            :data-ui="`anchor-${axis}`"
            :aria-label="t(axis === 'x' ? 'properties.transform.anchorX' : 'properties.transform.anchorY')"
            :step="props.anchorPercentageMode[axis] ? 1 : 0.01" :disabled="props.locked"
            :min="0" :max="props.anchorPercentageMode[axis] ? 100 : 1"
            :model-value="getAnchorValue(axis)"
            @preview="v => previewAnchorValue(axis, v, keepPosition)"
            @commit="v => emit('update-anchor', { [anchorKey(axis)]: anchorValue(axis, v) }, keepPosition)"
          >
            <label class="flex items-center gap-1 text-xs text-muted-foreground" :title="t('properties.transform.anchorHint')">
              <Switch :model-value="props.anchorPercentageMode[axis]" :data-ui="`anchor-percent-${axis}`"
                :aria-label="t('properties.transform.anchorHint')" :disabled="props.locked"
                @update:model-value="emit('update-anchor-percentage-mode', axis, $event)" />%
            </label>
          </ScrubNumberInput>
        </div>
      </TextAnchorControl>

      <div v-if="props.selected.type === 'text'" class="grid grid-cols-3 gap-2 pt-1">
        <ScrubNumberInput
          field="rotateX"
          :label="t('properties.transform.rotateX')"
          :disabled="props.locked"
          :model-value="props.resolvedSelected?.rotateX"
          @preview="v => preview('rotateX', v)"
          @commit="v => emit('update-field', 'rotateX', v, true)"
        />
        <ScrubNumberInput
          field="rotateY"
          :label="t('properties.transform.rotateY')"
          :disabled="props.locked"
          :model-value="props.resolvedSelected?.rotateY"
          @preview="v => preview('rotateY', v)"
          @commit="v => emit('update-field', 'rotateY', v, true)"
        />
        <ScrubNumberInput
          field="rotateZ"
          :label="t('properties.transform.rotateZ')"
          :disabled="props.locked"
          :model-value="props.resolvedSelected?.rotateZ"
          @preview="v => preview('rotateZ', v)"
          @commit="v => emit('update-field', 'rotateZ', v, true)"
        />
      </div>

      <div
        v-if="props.selectedClip?.kind === 'resource'"
        class="space-y-2 border-t border-border/70 pt-3"
        data-ui="transform-align-controls"
      >
        <Label class="text-xs font-medium text-muted-foreground">{{ t("properties.align.toCanvasTitle") }}</Label>
        <div class="grid grid-cols-6 gap-1">
          <Button
            v-for="item in CANVAS_ALIGN_BUTTONS"
            :key="item.action"
            type="button"
            variant="outline"
            size="icon"
            class="h-7 w-full"
            :data-ui="`canvas-${item.action}`"
            :title="t(item.labelKey)"
            :aria-label="t(item.labelKey)"
            :disabled="!props.canAlignToCanvas"
            @click="emit('align-to-canvas', item.action)"
          >
            <component :is="item.icon" class="size-3.5" />
          </Button>
        </div>
      </div>

      <p
        v-if="props.selectedClip?.kind === 'resource' && props.selectedClip.parentClipId"
        class="border-t border-border/70 pt-3 text-[11px] text-muted-foreground/80"
        data-ui="danmu-3d-parented-hint"
      >
        {{ t("camera.danmu3d.parentedHint") }}
      </p>
      <div
        v-if="props.selectedClip?.kind === 'resource' && !props.selectedClip.parentClipId"
        class="space-y-2.5 border-t border-border/70 pt-3"
        data-ui="danmu-3d-section"
      >
        <div class="flex items-center justify-between">
          <div class="space-y-0.5">
            <span class="text-xs font-medium text-foreground">{{ t("camera.danmu3d.threeD") }}</span>
            <p class="text-[11px] text-muted-foreground/80">{{ t("camera.danmu3d.threeDHint") }}</p>
          </div>
          <Switch
            :model-value="Boolean(props.selectedClip.threeD)"
            data-ui="danmu-3d-toggle"
            @update:model-value="v => emit('update-clip-3d', { threeD: Boolean(v) })"
          />
        </div>

        <template v-if="props.selectedClip.threeD">
          <div class="space-y-1">
            <ScrubNumberInput
              field="z"
              :label="t('camera.danmu3d.z')"
              data-ui="danmu-3d-z"
              :disabled="props.locked"
              :model-value="props.effectiveZ ?? props.selectedClip.z ?? 0"
              @preview="v => preview('z', v)"
              @commit="v => emit('update-clip-3d', { z: Number(v) })"
            />
            <p class="text-[11px] text-muted-foreground/80">{{ t("camera.danmu3d.zHint") }}</p>
          </div>

          <div class="flex items-center justify-between">
            <div class="space-y-0.5">
              <span class="text-xs text-foreground">{{ t("camera.danmu3d.billboard") }}</span>
              <p class="text-[11px] text-muted-foreground/80">{{ t("camera.danmu3d.billboardHint") }}</p>
            </div>
            <Switch
              :model-value="Boolean(props.selectedClip.billboard)"
              data-ui="danmu-billboard-toggle"
              @update:model-value="v => emit('update-clip-3d', { billboard: Boolean(v) })"
            />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
