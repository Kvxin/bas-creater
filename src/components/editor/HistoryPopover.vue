<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { History, Redo2, Undo2 } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ProjectHistory } from "@/composables/useProjectHistory";
import { useCommandLabels } from "@/composables/useEditorCommands";

const props = defineProps<{ history: ProjectHistory }>();
const { t } = useI18n();
const { combo, keys } = useCommandLabels();
const redoKeys = keys("redo").map(chord => chord.join("+")).join(" / ");
const list = ref<HTMLElement | null>(null);
const { canUndo, canRedo, currentIndex, redoCount, entries, isRestoring } = props.history;

const rows = computed(() => entries.value.map(entry => {
  const { summary } = entry;
  const key = `history.${summary.code}`;
  const label = summary.code === "keyframesUpdated" ? t(`${key}.${summary.params.kind}`)
    : summary.code === "trackUpdated" ? t(`${key}.${summary.params.action}`)
    : t(key, "params" in summary ? summary.params : {});
  return { ...entry, label, time: new Date(entry.timestamp).toTimeString().slice(0, 8) };
}));

const focusRow = (index: number) => {
  const row = list.value?.querySelector<HTMLElement>(`[data-history-index="${index}"]`);
  if (!row || isRestoring.value) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
};
watch([currentIndex, isRestoring], () => focusRow(currentIndex.value), { flush: "post" });
</script>

<template>
  <div class="flex shrink-0 items-center gap-0.5" role="group" :aria-label="t('history.title')"
    @mousedown.stop @dblclick.stop>
    <Button type="button" variant="ghost" size="icon" data-ui="history-undo" :disabled="!canUndo"
      :title="`${t('history.undo')} (${combo('undo')})`" :aria-label="t('history.undo')"
      @click="history.undo()">
      <Undo2 class="size-4" />
    </Button>
    <Button type="button" variant="ghost" size="icon" data-ui="history-redo" :disabled="!canRedo"
      :title="`${t('history.redo')} (${redoKeys})`" :aria-label="t('history.redo')"
      @click="history.redo()">
      <Redo2 class="size-4" />
    </Button>
    <Popover>
      <PopoverTrigger as-child>
        <Button type="button" variant="ghost" size="icon" data-ui="history-trigger"
          :title="t('history.title')" :aria-label="t('history.title')" :disabled="!entries.length"
          class="data-[state=open]:bg-accent">
          <History class="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent data-ui="history-panel" class="w-80 max-w-[calc(100vw-1rem)] p-1" align="start"
        :aria-label="t('history.title')" :aria-busy="isRestoring" @open-auto-focus.prevent="focusRow(currentIndex)">
        <div class="flex items-center justify-between border-b border-divider px-2 py-1.5 text-xs">
          <span class="font-medium">{{ t('history.title') }}</span>
          <span class="font-mono tabular-nums text-muted-foreground">{{ currentIndex }} / {{ currentIndex + redoCount }}</span>
        </div>
        <div ref="list" class="mt-1 max-h-[min(20rem,60vh)] overflow-y-auto overscroll-contain">
          <Button v-for="row in rows" :key="row.id" type="button" variant="ghost" size="sm"
            class="w-full justify-between border-l-2 transition-colors focus-visible:ring-inset"
            :class="[
              row.isCurrent ? 'border-primary bg-accent text-foreground' : 'border-transparent',
              row.isFuture && 'text-muted-foreground/70'
            ]"
            :data-history-index="row.index" :data-future="row.isFuture" :disabled="isRestoring"
            :aria-current="row.isCurrent ? 'step' : undefined" :aria-label="`${row.label} ${row.time}`"
            :title="row.label" :tabindex="row.isCurrent ? 0 : -1"
            @keydown.up.stop.prevent="focusRow(row.index - 1)" @keydown.down.stop.prevent="focusRow(row.index + 1)"
            @keydown.home.stop.prevent="focusRow(0)" @keydown.end.stop.prevent="focusRow(rows.length - 1)"
            @keydown.enter.stop @keydown.space.stop @click="history.jumpTo(row.index)">
            <span class="min-w-0 truncate">{{ row.label }}</span>
            <time class="shrink-0 font-mono text-[11px] tabular-nums">{{ row.time }}</time>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  </div>
</template>
