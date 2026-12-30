<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { Layers } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ONION_FRAME_STEPS, type OnionSkinConfig } from "@/core/onionSkin";
import { useCommandLabels } from "@/composables/useEditorCommands";

const { t } = useI18n();
const { combo } = useCommandLabels();
defineProps<{ emptySelection: boolean; portalTo?: HTMLElement }>();
const config = defineModel<OnionSkinConfig>({ required: true });
const update = (changes: Partial<OnionSkinConfig>) => {
  config.value = { ...config.value, ...changes };
};
const counts = ["prevCount", "nextCount"] as const;
const modes = ["frames", "keyframes"] as const;
const scopes = ["selection", "all"] as const;
const orders = ["below", "above"] as const;
</script>

<template>
  <Popover>
    <PopoverTrigger as-child>
      <Button
        type="button" size="icon" :variant="config.enabled ? 'secondary' : 'ghost'"
        data-ui="toggle-onion-skin" :aria-pressed="config.enabled" aria-keyshortcuts="Alt+O"
        :title="t('preview.onion.toggle', { shortcut: combo('onionSkin') })" :aria-label="t('preview.onion.title')"
      >
        <Layers />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      data-ui="preview-onion-skin-popover" :aria-label="t('preview.onion.title')" :portal-to="portalTo"
      class="max-h-[var(--reka-popover-content-available-height)] w-72 space-y-2.5 overflow-y-auto text-xs select-none"
      @wheel.stop @mousedown.stop
    >
      <div class="flex items-center justify-between">
        <label for="onion-enabled" class="font-medium">{{ t("preview.onion.title") }}</label>
        <Switch id="onion-enabled" :model-value="config.enabled" @update:model-value="value => update({ enabled: value })" />
      </div>
      <div class="grid grid-cols-2 gap-1 rounded-md bg-surface p-0.5">
        <Button v-for="mode in modes" :key="mode" type="button" size="sm"
          :variant="config.mode === mode ? 'secondary' : 'ghost'" :aria-pressed="config.mode === mode"
          @click="update({ mode })">{{ t(`preview.onion.${mode}`) }}</Button>
      </div>
      <div class="grid grid-cols-2 gap-1 rounded-md bg-surface p-0.5">
        <Button v-for="scope in scopes" :key="scope" type="button" size="sm"
          :variant="config.scope === scope ? 'secondary' : 'ghost'" :aria-pressed="config.scope === scope"
          @click="update({ scope })">{{ t(`preview.onion.${scope}`) }}</Button>
      </div>
      <p v-if="config.scope === 'selection' && emptySelection" role="status" class="text-muted-foreground">
        {{ t("preview.onion.empty") }}
      </p>
      <div v-for="key in counts" :key="key" role="group" :aria-label="t(`preview.onion.${key}`)"
        class="flex items-center gap-1">
        <span class="size-2 shrink-0 rounded-full"
          :class="key === 'prevCount' ? 'bg-[var(--onion-skin-prev)]' : 'bg-[var(--onion-skin-next)]'" />
        <span class="mr-auto">{{ t(`preview.onion.${key}`) }}</span>
        <Button v-for="count in [0, 1, 2, 3, 4, 5]" :key="count" type="button" size="icon-xs"
          class="font-mono tabular-nums" :variant="config[key] === count ? 'secondary' : 'ghost'"
          :aria-pressed="config[key] === count" @click="update({ [key]: count })">{{ count }}</Button>
      </div>
      <div v-if="config.mode === 'frames'" role="group" :aria-label="t('preview.onion.step')" class="flex items-center gap-1">
        <span class="mr-auto">{{ t("preview.onion.step") }}</span>
        <Button v-for="frameStep in ONION_FRAME_STEPS" :key="frameStep" type="button" size="sm"
          class="w-[38px] font-mono tabular-nums" :variant="config.frameStep === frameStep ? 'secondary' : 'ghost'"
          :aria-pressed="config.frameStep === frameStep" @click="update({ frameStep })">{{ frameStep }}</Button>
      </div>
      <div class="flex items-center gap-3 py-1">
        <span class="shrink-0">{{ t("preview.onion.opacity") }}</span>
        <Slider :model-value="[Math.round(config.maxOpacity * 100)]" :min="10" :max="70" :step="1"
          :aria-label="t('preview.onion.opacity')" @update:model-value="v => update({ maxOpacity: (v?.[0] ?? 38) / 100 })" />
        <span class="font-mono tabular-nums">{{ Math.round(config.maxOpacity * 100) }}%</span>
      </div>
      <div class="grid grid-cols-2 gap-1 rounded-md bg-surface p-0.5">
        <Button v-for="layerOrder in orders" :key="layerOrder" type="button" size="sm"
          :variant="config.layerOrder === layerOrder ? 'secondary' : 'ghost'" :aria-pressed="config.layerOrder === layerOrder"
          @click="update({ layerOrder })">{{ t(`preview.onion.${layerOrder}`) }}</Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
