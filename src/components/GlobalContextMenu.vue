<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuLabel,
} from "@/components/ui/context-menu";
import { useContextMenuStore } from "@/stores/contextMenu";
import { MENU_REGISTRY, resolveLabelMenu } from "@/config/menus";
import { TIMELINE_LABEL_COLORS } from "@/core/timelineLabels";
import type { TimelineLabelColor } from "@/types/timeline";
import { Button } from "@/components/ui/button";
import { Ban, Check } from "lucide-vue-next";

const { t } = useI18n();
const store = useContextMenuStore();
const labelMenu = computed(() => store.visible ? resolveLabelMenu(store.data) : undefined);
const setLabel = (color?: TimelineLabelColor) => {
  labelMenu.value?.set(color);
  store.hide();
};

// 根据当前菜单 ID 动态获取配置
const currentMenu = computed(() => {
  return MENU_REGISTRY[store.menuId] || null;
});

const visibleItems = computed(() => {
  const menu = currentMenu.value;
  if (!menu) return [];
  const filtered = menu.items.filter((item) => {
    if (item.separator) return true;
    const isHidden = typeof item.hidden === "function" ? item.hidden(store.data) : Boolean(item.hidden);
    return !isHidden;
  });
  // Collapse leading, trailing, and consecutive separators.
  return filtered.filter((item, index, list) => {
    if (!item.separator) return true;
    const hasPrevAction = list.slice(0, index).some((entry) => !entry.separator);
    const prevIsSeparator = index > 0 && Boolean(list[index - 1]?.separator);
    const hasNextAction = list.slice(index + 1).some((entry) => !entry.separator);
    return hasPrevAction && !prevIsSeparator && hasNextAction;
  });
});
</script>

<template>
  <ContextMenu
    :visible="store.visible"
    :x="store.position.x"
    :y="store.position.y"
    :class="currentMenu?.items.some(item => item.labelPalette) ? 'max-h-[100dvh] overflow-y-auto' : undefined"
    @close="store.hide()"
  >
    <template v-if="currentMenu">
      <!-- 可选的分组标签：仅当 labelKey 存在且不为空字符串时渲染（文案在渲染时翻译） -->
      <ContextMenuLabel v-if="currentMenu.labelKey && currentMenu.labelKey.trim() !== ''">
        {{ t(currentMenu.labelKey) }}
      </ContextMenuLabel>
      
      <!-- 循环渲染菜单项 -->
      <template v-for="item in visibleItems" :key="item.id">
        <!-- 分割线 -->
        <ContextMenuSeparator v-if="item.separator" />
        <div v-else-if="item.labelPalette" class="flex px-1 py-0.5" role="group" :aria-label="t('timeline.labels.title')">
          <Button
            v-for="color in TIMELINE_LABEL_COLORS" :key="color" variant="ghost" size="icon-xs"
            :data-label-color="color" :disabled="!labelMenu?.editable" :aria-pressed="labelMenu?.color === color"
            :title="t(`timeline.labels.${color}`)" :aria-label="t(`timeline.labels.${color}`)" @click="setLabel(color)"
          >
            <span class="grid size-4 place-items-center rounded-full border text-white"
              :style="{ background: `var(--clip-label-${color})`, borderColor: `var(--clip-label-${color}-border)` }">
              <Check v-if="labelMenu?.color === color" class="size-3" />
            </span>
          </Button>
          <Button variant="ghost" size="icon-xs" data-label-color="clear" :disabled="!labelMenu?.editable"
            :aria-label="t('timeline.labels.clear')" :title="t('timeline.labels.clear')" @click="setLabel()"><Ban /></Button>
        </div>
        
        <!-- 动作项 -->
        <ContextMenuItem
          v-else
          :class="item.class"
          :data-menu-action="item.action || undefined"
          :disabled="typeof item.disabled === 'function' ? item.disabled(store.data) : item.disabled"
          @click="item.action && store.execute(item.action)"
        >
          {{ t(typeof item.labelKey === 'function' ? item.labelKey(store.data) : item.labelKey) }}
        </ContextMenuItem>
      </template>
    </template>
    
    <template v-else>
      <ContextMenuLabel class="text-destructive">{{ t('menus.undefined', { menuId: store.menuId }) }}</ContextMenuLabel>
    </template>
  </ContextMenu>
</template>
