<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import EffectPreviewCard from "./EffectPreviewCard.vue";
import { draggedEffect, EFFECT_DRAG_TYPE, effectCatalog, loadEffects } from "@/effects/registry";
import { effectText, type EffectCategory, type EffectPlugin } from "@/core/effects";
import { useTimelineStore } from "@/stores/timeline";

const { t, locale } = useI18n();
const timeline = useTimelineStore();
const errorMessage = ref("");
const activeCategory = ref<"all" | EffectCategory>("all");

const categories = computed(() => [
  { id: "all" as const, label: t("effects.categoryAll") },
  { id: "animation" as const, label: t("effects.categoryAnimation") },
  { id: "style" as const, label: t("effects.categoryStyle") }
]);

const filteredPlugins = computed(() => {
  const list = effectCatalog.value?.plugins ?? [];
  if (activeCategory.value === "all") return list;
  return list.filter(plugin => (plugin.category ?? "animation") === activeCategory.value);
});

const singleTarget = computed(() =>
  timeline.selectedClipIds.length === 1 ? timeline.getEffectTarget(timeline.selectedClipId) : null
);
const batchTargets = computed(() =>
  timeline.selectedClipIds.length > 1 ? timeline.getEffectTargets(timeline.selectedClipIds) : []
);
const statusText = computed(() => {
  if (singleTarget.value) {
    return t("effects.target", {
      name:
        singleTarget.value.clip.name ||
        singleTarget.value.resource.name ||
        t("danmu.type." + singleTarget.value.resource.type)
    });
  }
  if (batchTargets.value.length) {
    return t("effects.batchTarget", { count: batchTargets.value.length });
  }
  return t("effects.hint");
});

onMounted(loadEffects);
onUnmounted(() => {
  draggedEffect.value = null;
});
watch(
  () => timeline.selectedClipIds,
  () => {
    errorMessage.value = "";
  }
);

function compatibleTargetsFor(plugin: EffectPlugin) {
  if (singleTarget.value) {
    return plugin.targets.includes(singleTarget.value.resource.type) ? [singleTarget.value] : [];
  }
  return batchTargets.value.filter(item => plugin.targets.includes(item.resource.type));
}

function canAttachPlugin(plugin: EffectPlugin) {
  return compatibleTargetsFor(plugin).length > 0;
}

function getAttachTitle(plugin: EffectPlugin) {
  const name = effectText(plugin.title, locale.value);
  const compatible = compatibleTargetsFor(plugin);
  if (singleTarget.value || batchTargets.value.length) {
    if (!compatible.length) {
      return t("effects.supports", { types: plugin.targets.map(type => t("danmu.type." + type)).join(" / ") });
    }
    if (batchTargets.value.length) {
      return t("effects.attachBatch", { name, count: compatible.length });
    }
  }
  return t("effects.attach", { name });
}

function attach(plugin: EffectPlugin) {
  if (timeline.selectedClipIds.length > 1) {
    if (!batchTargets.value.length) return;
    try {
      errorMessage.value = "";
      timeline.attachEffectToClips(timeline.selectedClipIds, plugin);
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : String(error);
    }
    return;
  }
  if (!singleTarget.value) return;
  try {
    errorMessage.value = "";
    timeline.attachEffect(singleTarget.value.clip.id, plugin);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  }
}

function drag(event: DragEvent, plugin: EffectPlugin) {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(EFFECT_DRAG_TYPE, plugin.id);
  event.dataTransfer.effectAllowed = "copy";
  draggedEffect.value = plugin;
}
</script>

<template>
  <section class="min-w-0 flex-1 flex flex-col bg-background" data-ui="effects-library">
    <header class="panel-heading flex items-center justify-between gap-2 px-3 font-semibold">
      <span>{{ t("effects.title") }}</span>
      <Tabs v-model="activeCategory">
        <TabsList>
          <TabsTrigger
            v-for="cat in categories"
            :key="cat.id"
            :value="cat.id"
            :data-effect-category="cat.id"
          >
            {{ cat.label }}
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <p role="status" class="border-b border-divider px-3 py-2 text-xs text-muted-foreground">
        {{ statusText }}
      </p>
      <p v-if="!effectCatalog" role="status" class="px-3 py-2 text-xs text-muted-foreground">
        {{ t("effects.loading") }}
      </p>
      <template v-else>
        <div
          v-if="filteredPlugins.length"
          class="grid grid-cols-[repeat(auto-fill,minmax(100px,1fr))] gap-2 p-2.5"
          data-ui="effects-grid"
        >
          <EffectPreviewCard
            v-for="plugin in filteredPlugins"
            :key="plugin.id"
            :plugin="plugin"
            :can-attach="canAttachPlugin(plugin)"
            :attach-title="getAttachTitle(plugin)"
            @attach="attach"
            @dragstart="drag"
            @dragend="draggedEffect = null"
          />
        </div>
        <p v-else class="p-3 text-xs text-muted-foreground">{{ t("effects.empty") }}</p>
        <p
          v-for="error in effectCatalog.errors"
          :key="error.entry"
          role="alert"
          class="px-3 py-1 break-words text-xs text-destructive"
        >
          {{ error.entry }} · {{ error.message }}
        </p>
      </template>
      <p v-if="errorMessage" role="alert" class="px-3 py-2 text-xs text-destructive">{{ errorMessage }}</p>
    </div>
  </section>
</template>
