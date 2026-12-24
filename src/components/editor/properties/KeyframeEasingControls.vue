<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  formatCubicBezier,
  formatStepsEasing,
  resolveCubicBezierPoints,
  resolveEasingMode,
  resolveEasingModeUpdate,
  resolveQuickBezierId,
  resolveStepsEasingValue,
  type CubicBezierPoints,
  type EasingSelectValue,
  type StepsEasing
} from "@/core/easing";
import type { KeyframeInterpolation } from "@/types/timeline";
import CubicBezierEditor from "./CubicBezierEditor.vue";
import StepsEasingEditor from "./StepsEasingEditor.vue";

const props = withDefaults(
  defineProps<{
    interpolation?: KeyframeInterpolation;
    easing?: string;
    isMixed?: boolean;
    mixedPlaceholder?: string;
    cubicBezier?: CubicBezierPoints;
    steps?: StepsEasing;
    quickCurveId?: string | null;
    disabled?: boolean;
    selectId?: string;
  }>(),
  {
    isMixed: false,
    disabled: false,
    selectId: "keyframe-easing-select"
  }
);

const emit = defineEmits<{
  (e: "update", patch: { interpolation: KeyframeInterpolation; easing?: string }): void;
}>();

const { t } = useI18n();

const activeEasingMode = computed<EasingSelectValue | undefined>(() =>
  props.isMixed ? undefined : resolveEasingMode(props.interpolation, props.easing)
);

const activeCubicBezier = computed<CubicBezierPoints>(() =>
  props.cubicBezier ?? resolveCubicBezierPoints(props.interpolation, props.easing)
);

const activeStepsEasing = computed<StepsEasing>(() =>
  props.steps ?? resolveStepsEasingValue(props.interpolation, props.easing)
);

const activeQuickCurveId = computed<string | null>(() =>
  props.quickCurveId !== undefined
    ? props.quickCurveId
    : resolveQuickBezierId(props.interpolation, props.easing)
);

const onEasingModeChange = (value: unknown) => {
  if (props.disabled || typeof value !== "string") return;
  emit(
    "update",
    resolveEasingModeUpdate(
      value as EasingSelectValue,
      props.isMixed ? undefined : props.interpolation,
      props.isMixed ? undefined : props.easing
    )
  );
};

const commitCustomBezier = (points: CubicBezierPoints) => {
  if (props.disabled) return;
  emit("update", {
    interpolation: "linear",
    easing: formatCubicBezier(points)
  });
};

const commitStepsEasing = (steps: StepsEasing) => {
  if (props.disabled) return;
  emit("update", {
    interpolation: "linear",
    easing: formatStepsEasing(steps)
  });
};

const applyQuickEasing = (easing: string) => {
  if (props.disabled) return;
  emit("update", {
    interpolation: "linear",
    easing: easing === "linear" ? undefined : easing
  });
};
</script>

<template>
  <div class="space-y-2">
    <div class="space-y-1">
      <Label class="text-xs text-muted-foreground" :for="props.selectId">
        {{ t("properties.animation.easing") }}
      </Label>
      <Select :disabled="props.disabled" :model-value="activeEasingMode" @update:model-value="onEasingModeChange">
        <SelectTrigger :id="props.selectId" size="sm" data-ui="keyframe-easing-select">
          <SelectValue :placeholder="props.isMixed ? props.mixedPlaceholder : undefined" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="linear">{{ t("properties.animation.easingPresets.linear") }}</SelectItem>
          <SelectItem value="ease">{{ t("properties.animation.easingPresets.ease") }}</SelectItem>
          <SelectItem value="ease-in">{{ t("properties.animation.easingPresets.easeIn") }}</SelectItem>
          <SelectItem value="ease-out">{{ t("properties.animation.easingPresets.easeOut") }}</SelectItem>
          <SelectItem value="ease-in-out">{{ t("properties.animation.easingPresets.easeInOut") }}</SelectItem>
          <SelectItem value="step">{{ t("properties.animation.easingPresets.step") }}</SelectItem>
          <SelectItem value="steps">{{ t("properties.animation.easingPresets.steps") }}</SelectItem>
          <SelectItem value="custom">{{ t("properties.animation.easingPresets.custom") }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <StepsEasingEditor
      v-if="activeEasingMode === 'steps'"
      :steps="activeStepsEasing"
      :disabled="props.disabled"
      @commit="commitStepsEasing"
    />
    <CubicBezierEditor
      v-else-if="activeEasingMode !== 'step'"
      :points="activeCubicBezier"
      :active-preset-id="activeQuickCurveId"
      :disabled="props.disabled"
      @commit="commitCustomBezier"
      @select-preset="applyQuickEasing"
    />
  </div>
</template>
