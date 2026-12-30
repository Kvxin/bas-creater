<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ANCHOR_GRID_PRESETS, type TextAnchor } from "@/core/canvasAnchor";

defineProps<{ anchor?: Partial<TextAnchor> | null; master?: boolean; locked?: boolean }>();
const emit = defineEmits<{ change: [anchor: TextAnchor, keepPosition: boolean] }>();
const { t } = useI18n();
const keepPosition = ref(true);
const labels = ["topLeft", "top", "topRight", "left", "center", "right", "bottomLeft", "bottom", "bottomRight"];
</script>

<template>
  <div class="space-y-1.5">
    <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span class="truncate">{{ t("properties.transform.anchor.title") }}</span>
      <label v-if="!master" class="flex min-w-0 items-center gap-1.5">
        <span class="truncate">{{ t("properties.transform.anchor.keep") }}</span>
        <Switch v-model="keepPosition" :disabled="locked" data-ui="anchor-keep-position"
          :aria-label="t('properties.transform.anchor.keep')" />
      </label>
    </div>
    <div class="flex items-center gap-3">
      <div class="grid shrink-0 grid-cols-3 rounded-md border border-border bg-input p-0.5" role="group"
        data-ui="anchor-grid" :aria-label="t('properties.transform.anchor.title')">
        <Button v-for="(preset, index) in ANCHOR_GRID_PRESETS" :key="index" type="button" variant="ghost" size="icon"
          class="size-6 rounded-sm text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          :disabled="locked" :aria-pressed="anchor?.anchorX === preset.anchorX && anchor?.anchorY === preset.anchorY"
          :title="t(`properties.transform.anchor.${labels[index]}`)"
          :aria-label="t(`properties.transform.anchor.${labels[index]}`)"
          @click="emit('change', preset, keepPosition)">
          <span class="size-1.5 rounded-full bg-current" />
        </Button>
      </div>
      <slot :keep-position="keepPosition" />
    </div>
  </div>
</template>
