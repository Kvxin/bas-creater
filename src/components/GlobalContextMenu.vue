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
import { MENU_REGISTRY } from "@/config/menus";

const { t } = useI18n();
const store = useContextMenuStore();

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
