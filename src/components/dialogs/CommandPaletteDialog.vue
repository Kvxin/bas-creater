<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Search } from "lucide-vue-next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { isolateDialogHistory, useCommandActions, useCommandLabels } from "@/composables/useEditorCommands";
import { EDITOR_COMMANDS, filterAndRankCommands, type CommandId } from "@/core/shortcuts";
import ShortcutBadges from "./ShortcutBadges.vue";

const open = defineModel<boolean>("open", { required: true });
const { t } = useI18n();
const actions = useCommandActions();
const { describe } = useCommandLabels();
const recent = ref<CommandId[]>([]);
const query = ref("");
const active = ref(0);
const search = ref<InstanceType<typeof Input>>();
const list = ref<HTMLElement>();
const returnTo = ref<HTMLElement | null>(null);

const entries = computed(() => EDITOR_COMMANDS.map(entry => ({ ...entry, ...describe(entry) })));
const results = computed(() => filterAndRankCommands(entries.value, query.value, recent.value));
const current = computed(() => results.value[active.value]);
const rows = computed(() => results.value.map(row => ({
  ...row, reason: reason(row.id), checked: actions[row.id]?.checked?.()
})));

function reason(id: CommandId) {
  const action = actions[id];
  return action ? action.reason?.() ?? "" : t("commands.wait");
}

watch(open, visible => {
  if (!visible) return;
  returnTo.value = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  query.value = "";
  active.value = 0;
});
watch(results, () => {
  active.value = 0;
  if (list.value) list.value.scrollTop = 0;
});

function run(id: CommandId) {
  if (!open.value || reason(id)) return;
  recent.value = [id, ...recent.value.filter(item => item !== id)].slice(0, 5);
  returnTo.value = null;
  open.value = false;
  // Keep file selection inside the initiating keyboard or pointer event.
  actions[id]?.run();
}

function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    if (current.value && !event.repeat) run(current.value.id);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const count = results.value.length;
  if (!count) return;
  active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
  void nextTick(() => list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      data-ui="command-palette" class="gap-2 p-3 sm:max-w-xl text-foreground" :aria-describedby="undefined"
      @keydown="isolateDialogHistory"
      @open-auto-focus.prevent="search?.focus()" @close-auto-focus.prevent="returnTo?.focus()"
    >
      <DialogTitle class="sr-only">{{ t("commands.palette") }}</DialogTitle>
      <div class="relative mr-8">
        <Search class="absolute top-2 left-2.5 size-4 text-muted-foreground" />
        <Input ref="search" v-model="query" role="combobox" class="pl-9" autocomplete="off" aria-expanded="true"
          aria-controls="editor-commands" :aria-activedescendant="current && `command-${current.id}`"
          :aria-label="t('commands.search')" :placeholder="t('commands.search')" @keydown="onKey" />
      </div>
      <div id="editor-commands" ref="list" role="listbox" :aria-label="t('commands.palette')" class="max-h-[min(55vh,26rem)] overflow-y-auto">
        <template v-for="(row, index) in rows" :key="row.id">
          <div v-if="!query.trim() && (index === 0 || index === recent.length)" class="px-2 py-1.5 text-xs text-muted-foreground">
            {{ index < recent.length ? t("commands.recent") : t("commands.common") }}
          </div>
          <Button :id="`command-${row.id}`" type="button" variant="ghost" role="option" :data-command="row.id"
            :aria-selected="index === active" :aria-disabled="!!row.reason" tabindex="-1"
            class="h-auto min-h-9 w-full justify-start gap-3 px-2 text-left transition-none"
            :class="{ 'bg-accent text-accent-foreground ring-1 ring-inset ring-primary/60': index === active,
                      'text-muted-foreground cursor-not-allowed': row.reason }"
            @mousedown.prevent @pointermove="active = index" @click="run(row.id)">
            <span class="min-w-0 flex-1 whitespace-normal break-words">
              {{ row.title }}
              <span v-if="row.reason" class="block text-xs font-normal">{{ row.reason }}</span>
            </span>
            <span v-if="row.checked !== undefined" class="text-muted-foreground">
              {{ row.checked ? t("commands.enabled") : t("commands.disabled") }}
            </span>
            <ShortcutBadges v-if="row.badges.length" :badges="row.badges" />
            <span v-else class="hidden text-muted-foreground sm:inline">{{ row.category }}</span>
          </Button>
        </template>
        <p v-if="!results.length" class="py-6 text-center text-sm text-muted-foreground">{{ t("commands.empty") }}</p>
      </div>
    </DialogContent>
  </Dialog>
</template>
