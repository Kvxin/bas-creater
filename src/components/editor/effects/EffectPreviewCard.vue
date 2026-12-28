<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Plus } from "lucide-vue-next";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  effectText,
  resolveEffectPreviewPatch,
  sampleEffectPreview,
  type EffectPlugin,
  type EffectPreviewSample
} from "@/core/effects";

const props = defineProps<{
  plugin: EffectPlugin;
  canAttach: boolean;
  attachTitle: string;
}>();

const emit = defineEmits<{
  (e: "attach", plugin: EffectPlugin): void;
  (e: "dragstart", event: DragEvent, plugin: EffectPlugin): void;
  (e: "dragend"): void;
}>();

const { t, locale } = useI18n();

const previewMeta = computed(() => {
  try {
    return resolveEffectPreviewPatch(props.plugin);
  } catch {
    return null;
  }
});

const isHovered = ref(false);
const playProgress = ref(0);
let rafId: number | null = null;
let startTimestamp = 0;

// 1.4s 完整动画 + 0.35s 停顿展示最终态，模仿 Concat motion_tiles 的节奏。
const ANIMATION_MS = 1400;
const REST_MS = 350;
const CYCLE_MS = ANIMATION_MS + REST_MS;

const stopLoop = () => {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
};

const stepLoop = (now: number) => {
  if (!isHovered.value) return;
  if (!startTimestamp) startTimestamp = now;
  const elapsed = (now - startTimestamp) % CYCLE_MS;
  playProgress.value = elapsed >= ANIMATION_MS ? 1 : elapsed / ANIMATION_MS;
  rafId = requestAnimationFrame(stepLoop);
};

const handleMouseEnter = () => {
  isHovered.value = true;
  if (!previewMeta.value?.animated) return;
  stopLoop();
  startTimestamp = 0;
  playProgress.value = 0;
  rafId = requestAnimationFrame(stepLoop);
};

const handleMouseLeave = () => {
  isHovered.value = false;
  stopLoop();
  playProgress.value = previewMeta.value?.sampleAt ?? 0.4;
};

onUnmounted(stopLoop);

const activeProgress = computed(() => {
  if (!previewMeta.value?.animated) return 1;
  return isHovered.value ? playProgress.value : previewMeta.value.sampleAt;
});

const sampleText = computed(() =>
  props.plugin.preview?.sampleText ? effectText(props.plugin.preview.sampleText, locale.value) : t("effects.previewSampleText")
);

const sampled = computed(() => {
  if (!previewMeta.value) return { opacity: 1 };
  return sampleEffectPreview(previewMeta.value.patch, activeProgress.value, sampleText.value);
});

const displayedSampleText = computed(() => sampled.value.text ?? sampleText.value);

const titleText = computed(() => effectText(props.plugin.title, locale.value));
const descriptionText = computed(() =>
  props.plugin.description ? effectText(props.plugin.description, locale.value) : ""
);

const previewTransformStyle = (s: EffectPreviewSample): Record<string, string> => {
  const parts: string[] = [];
  if (s.rotateX || s.rotateY) {
    parts.push("perspective(240px)");
  }
  if (s.dx || s.dy) {
    const tx = Math.max(-36, Math.min(36, (s.dx ?? 0) * 1.1));
    const ty = Math.max(-22, Math.min(22, (s.dy ?? 0) * 0.7));
    parts.push(`translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)`);
  }
  if (s.rotateX) parts.push(`rotateX(${s.rotateX.toFixed(2)}deg)`);
  if (s.rotateY) parts.push(`rotateY(${s.rotateY.toFixed(2)}deg)`);
  if (s.rotateZ) parts.push(`rotateZ(${s.rotateZ.toFixed(2)}deg)`);
  if (s.scaleFactor !== undefined && s.scaleFactor !== 1) {
    parts.push(`scale(${Math.max(0, Math.min(2, s.scaleFactor)).toFixed(3)})`);
  }
  return parts.length ? { transform: parts.join(" ") } : {};
};

const textPreviewStyle = computed(() => {
  const s = sampled.value;
  return {
    opacity: s.opacity,
    color: s.color ?? "#f8fafc",
    ...previewTransformStyle(s),
    ...(s.strokeWidth
      ? {
          WebkitTextStroke: `${s.strokeWidth}px ${s.strokeColor ?? "#334155"}`,
          paintOrder: "stroke fill"
        }
      : {})
  };
});

const buttonPreviewStyle = computed(() => {
  const s = sampled.value;
  return {
    opacity: s.opacity,
    backgroundColor: s.fillColor ?? "#2563eb",
    color: s.textColor ?? s.color ?? "#ffffff",
    ...previewTransformStyle(s)
  };
});

const pathPreviewStyle = computed(() => {
  const s = sampled.value;
  return {
    opacity: s.opacity,
    fill: s.fillColor ?? "#38bdf8",
    stroke: s.borderColor ?? "#f8fafc"
  };
});

const pathContainerStyle = computed(() => previewTransformStyle(sampled.value));
</script>

<template>
  <Card
    class="group relative overflow-hidden cursor-grab select-none border-border/70 bg-card/90 hover:border-primary/60 hover:shadow-sm active:cursor-grabbing"
    draggable="true"
    :data-effect-plugin="plugin.id"
    :title="descriptionText || titleText"
    @dragstart="emit('dragstart', $event, plugin)"
    @dragend="emit('dragend')"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
  >
    <!-- 16:10 实时渲染预览视窗 -->
    <div
      class="relative aspect-[16/10] w-full overflow-hidden border-b border-border/60 bg-black flex items-center justify-center px-2"
      data-ui="effect-preview-stage"
    >
      <!-- 示例弹幕渲染 -->
      <span
        v-if="!previewMeta || previewMeta.targetType === 'text'"
        class="pointer-events-none inline-block max-w-full truncate text-sm font-bold tracking-wide drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
        :style="textPreviewStyle"
      >
        {{ displayedSampleText }}
      </span>
      <span
        v-else-if="previewMeta.targetType === 'button'"
        class="pointer-events-none inline-flex items-center rounded-sm px-2.5 py-1 text-xs font-semibold shadow-xs"
        :style="buttonPreviewStyle"
      >
        {{ displayedSampleText }}
      </span>
      <svg
        v-else
        viewBox="0 0 64 36"
        class="pointer-events-none h-8 w-14"
        :style="pathContainerStyle"
        aria-hidden="true"
      >
        <path
          d="M10 26 Q32 4 54 26 Z"
          stroke-width="2.5"
          stroke-linejoin="round"
          :style="pathPreviewStyle"
        />
      </svg>

      <!-- 右上角快速应用按钮（悬停/聚焦时显示） -->
      <Button
        type="button"
        variant="secondary"
        size="icon-xs"
        class="absolute right-1.5 top-1.5 size-6 rounded-sm border border-white/15 bg-black/75 text-white shadow-xs backdrop-blur-[2px] opacity-0 transition-all hover:border-primary hover:bg-primary hover:text-primary-foreground group-hover:opacity-100 group-focus-within:opacity-100"
        :data-attach-effect="plugin.id"
        :disabled="!canAttach"
        :aria-label="canAttach ? attachTitle : t('effects.attach', { name: titleText })"
        :title="attachTitle"
        @click.stop="emit('attach', plugin)"
      >
        <Plus class="size-3.5" aria-hidden="true" />
      </Button>

      <!-- 动画播放进度细线 -->
      <div
        v-if="previewMeta?.animated"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-white/10"
        aria-hidden="true"
      >
        <div
          class="h-full bg-primary transition-[width] duration-75"
          :style="{ width: `${Math.round(activeProgress * 100)}%` }"
        ></div>
      </div>
    </div>

    <!-- 卡片底部名称 -->
    <div class="flex flex-col gap-0.5 px-2 py-1.5">
      <span class="truncate text-xs font-medium text-foreground leading-tight">{{ titleText }}</span>
      <span v-if="descriptionText" class="truncate text-[10px] text-muted-foreground leading-tight">
        {{ descriptionText }}
      </span>
    </div>
  </Card>
</template>
