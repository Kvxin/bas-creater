<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { isolateDialogHistory, useCommandLabels } from "@/composables/useEditorCommands";
import { SHORTCUT_CATEGORIES, SHORTCUT_REGISTRY, filterAndRankCommands } from "@/core/shortcuts";
import ShortcutBadges from "./ShortcutBadges.vue";

const open = defineModel<boolean>("open", { required: true });
const { t } = useI18n();
const { describe } = useCommandLabels();
const query = ref("");
const category = ref("all");
const search = ref<InstanceType<typeof Input>>();
const list = ref<HTMLElement>();
const returnTo = ref<HTMLElement | null>(null);
const entries = computed(() => SHORTCUT_REGISTRY.map(entry => ({ id: entry.id, group: entry.category, ...describe(entry) })));
const results = computed(() => filterAndRankCommands(
  entries.value.filter(entry => category.value === "all" || entry.group === category.value), query.value
));
watch(open, visible => {
  if (!visible) return;
  returnTo.value = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  query.value = "";
  category.value = "all";
});
watch(results, () => { if (list.value) list.value.scrollTop = 0; });
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent data-ui="shortcuts-dialog" class="sm:max-w-5xl text-foreground max-h-[90vh] grid-rows-[auto_auto_auto_minmax(0,1fr)]"
      :aria-describedby="undefined" @keydown="isolateDialogHistory"
      @open-auto-focus.prevent="search?.focus()" @close-auto-focus.prevent="returnTo?.focus()">
      <DialogTitle>{{ t("commands.shortcuts") }}</DialogTitle>
      <Input ref="search" v-model="query" :aria-label="t('commands.search')" :placeholder="t('commands.search')" />
      <div class="flex flex-wrap gap-1">
        <Button v-for="group in ['all', ...SHORTCUT_CATEGORIES]" :key="group" type="button" size="sm"
          :variant="category === group ? 'secondary' : 'ghost'" :data-category="group" :aria-pressed="category === group"
          @click="category = group">{{ t(`commands.${group}`) }}</Button>
      </div>
      <div ref="list" class="max-h-[56vh] overflow-y-auto">
        <section v-for="group in SHORTCUT_CATEGORIES" :key="group">
          <template v-if="results.some(row => row.group === group)">
            <h3 class="py-2 text-xs font-semibold text-muted-foreground">{{ t(`commands.${group}`) }}</h3>
            <dl class="grid gap-x-6 lg:grid-cols-2">
              <div v-for="row in results.filter(item => item.group === group)" :key="row.id" :data-shortcut="row.id"
                class="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border py-2 text-xs">
                <dt>{{ row.title }}</dt><dd><ShortcutBadges :badges="row.badges" /></dd>
              </div>
            </dl>
          </template>
        </section>
        <p v-if="!results.length" class="py-6 text-center text-sm text-muted-foreground">{{ t("commands.empty") }}</p>
      </div>
    </DialogContent>
  </Dialog>
</template>
