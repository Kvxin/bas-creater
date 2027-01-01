<script setup lang="ts">
import { computed, ref, nextTick, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Folder, FolderPlus, ListFilter, Plus, Trash2 } from "lucide-vue-next";
import { getCoreRowModel, getSortedRowModel, useVueTable, type ColumnDef, type SortingState } from "@tanstack/vue-table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useResourceAudition } from "@/composables/useResourceAudition";
import { useAudioMonitorPreferences } from "@/composables/useAudioMonitor";
import { useResourceFiling } from "@/composables/useResourceFiling";
import { useContextMenuStore } from "@/stores/contextMenu";
import { useTimelineStore } from "@/stores/timeline";
import type { AnyDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";
import { getDefaultName, getItemName, getItemTypeLabel, formatDuration } from "@/utils/resourceUtils";
import ResourceThumbnail from "./ResourceThumbnail.vue";

type Item = AnyDanmu | AudioResource;
const props = defineProps<{
  items: Item[];
  layout: "list" | "grid";
  selectedIds: string[];
  currentBin: string | null;
  binIds: Map<string, string | null>;
  searching: boolean;
}>();
const emit = defineEmits<{
  select: [ids: string[]];
  delete: [item: Item];
  "update-name": [item: Item, name: string];
  "drag-start": [item: Item, event: DragEvent];
  contextmenu: [item: Item, event: MouseEvent];
  navigate: [id: string | null];
  "new-bin": [];
  "rename-bin": [id: string];
  "delete-bin": [id: string];
}>();

const { t, locale } = useI18n();
const timelineStore = useTimelineStore();
const context = useContextMenuStore();
const grid = computed(() => props.layout === "grid");
const monitor = useAudioMonitorPreferences();
const { player, sourceId, playing, progress, failed, toggle, seek, release, updateProgress, fail } = useResourceAudition();
const { breadcrumbs, folders, paths, moveRequest, destinations, moveAssets, move, startDrag, dragOver, drop, finishDrag, over } =
  useResourceFiling(props);
defineExpose({ moveAssets });

const sortKeys = ["name", "type", "duration"] as const;
type SortColumn = typeof sortKeys[number];
const sortOpen = ref(false);
const getItemDuration = (item: Item) => item.type === "audio-file" ? item.duration : item.durationMs;
const collator = computed(() => new Intl.Collator(locale.value, { numeric: true, sensitivity: "base" }));
const tableData = computed(() => props.items.map(item => {
  const duration = getItemDuration(item);
  return {
    item,
    name: getItemName(item),
    type: getItemTypeLabel(item.type),
    duration: duration && Number.isFinite(duration) && duration > 0 ? duration : undefined
  };
}));
const columns: ColumnDef<typeof tableData.value[number]>[] = [
  { accessorKey: "name", sortingFn: (a, b) => collator.value.compare(a.original.name, b.original.name) },
  { accessorKey: "type", sortingFn: (a, b) => collator.value.compare(a.original.type, b.original.type) },
  { accessorKey: "duration", sortUndefined: "last" }
];
const sorting = ref<SortingState>([]);
const table = useVueTable({
  get data() { return tableData.value; },
  columns,
  getCoreRowModel: getCoreRowModel(),
  getSortedRowModel: getSortedRowModel(),
  getRowId: row => row.item.id,
  enableSortingRemoval: false,
  state: { get sorting() { return sorting.value; } },
  onSortingChange: updater => {
    sorting.value = typeof updater === "function" ? updater(sorting.value) : updater;
  }
});
const sortedItems = computed(() => table.getRowModel().rows.map(row => row.original.item));
function toggleSort(id: SortColumn) {
  const column = table.getColumn(id);
  column?.toggleSorting(column.getIsSorted() === "asc");
  sortOpen.value = false;
}
function sortState(id: SortColumn) {
  const value = table.getColumn(id)?.getIsSorted();
  return value === "asc" ? "ascending" : value === "desc" ? "descending" : undefined;
}
function sortIcon(id: SortColumn) {
  const value = table.getColumn(id)?.getIsSorted();
  return value === "asc" ? ArrowUp : value === "desc" ? ArrowDown : ArrowUpDown;
}

const nav = ref<HTMLElement>();
const selected = computed(() => new Set(props.selectedIds));
const selectedBin = ref<string>();
const trail = computed(() => [{ id: null, name: t("resources.rootBin") }, ...breadcrumbs.value]);
const pathFor = (id: string) => paths.value.get(props.binIds.get(id) ?? "") ?? t("resources.rootBin");
const dropClass = "ring-1 ring-inset ring-primary bg-primary/10 hover:bg-primary/10";
let anchor: string | undefined;
watch(() => props.currentBin, () => {
  selectedBin.value = undefined;
  anchor = undefined;
  if (nav.value) nav.value.scrollLeft = nav.value.scrollWidth;
}, { flush: "post" });
watch(selected, ids => { if (ids.size) selectedBin.value = undefined; });
watch(() => props.items, items => {
  if (sourceId.value && !items.some(item => item.id === sourceId.value)) release();
  if (anchor && !items.some(item => item.id === anchor)) anchor = undefined;
});
function select(id: string, event: MouseEvent | KeyboardEvent) {
  selectedBin.value = undefined;
  const items = sortedItems.value;
  const start = items.findIndex(item => item.id === anchor);
  if (event.shiftKey && start >= 0) {
    const end = items.findIndex(item => item.id === id);
    emit("select", items.slice(Math.min(start, end), Math.max(start, end) + 1).map(item => item.id));
  } else {
    anchor = id;
    const add = event.ctrlKey || event.metaKey;
    if (!add) emit("select", [id]);
    else if (selected.value.has(id)) emit("select", props.selectedIds.filter(key => key !== id));
    else emit("select", [...props.selectedIds, id]);
  }
}
function selectFolder(id: string) {
  selectedBin.value = id;
  anchor = undefined;
  emit("select", []);
}
function showBinMenu(event: MouseEvent, id: string) {
  context.show(event, "resource-bin", id, {
    "bin.rename": () => emit("rename-bin", id),
    "bin.delete": () => emit("delete-bin", id),
    "bin.move": () => { moveRequest.value = { bin: id }; }
  });
}
function leave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))) {
    over.value = undefined;
  }
}
function dragItem(item: Item, event: DragEvent) {
  emit("drag-start", item, event);
  startDrag(event, item.id);
}
function seekFromClick(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  seek(event.detail ? (event.clientX - rect.left) / rect.width : 0);
}

const editingId = ref<string>();
const editingName = ref("");
const inputs = ref<InstanceType<typeof Input>[]>([]);
async function startEdit(item: Item) {
  editingId.value = item.id;
  editingName.value = item.name ?? "";
  await nextTick();
  inputs.value[0]?.focus();
  inputs.value[0]?.select();
}
function saveEdit(item: Item) {
  if (editingId.value !== item.id) return;
  editingId.value = undefined;
  emit("update-name", item, editingName.value.trim());
}
function addToNewTrack(item: Item) {
  if (item.type === "audio-file" && timelineStore.activeGroupPath.length) return;
  const trackId = timelineStore.addTrack();
  if (trackId) timelineStore.addClip(item, trackId, 0);
}
</script>

<template>
  <div class="@container flex min-w-0 flex-1 flex-col overflow-hidden text-xs" data-ui="resources-list" @dragend="finishDrag">
    <audio ref="player" preload="none" :muted="monitor.masterMuted" :volume="monitor.masterVolume"
      @ended="release" @error="player?.error && fail()" @timeupdate="updateProgress" />
    <div class="flex shrink-0 items-center gap-0.5 border-b border-border px-2 pb-1">
      <Button v-if="currentBin" variant="ghost" size="icon-xs" :title="t('resources.up')" :aria-label="t('resources.up')"
        @click="emit('navigate', breadcrumbs[breadcrumbs.length - 1]?.parentId ?? null)"><ArrowUp /></Button>
      <nav ref="nav" class="scrollbar-hidden flex flex-1 items-center overflow-x-auto" :aria-label="t('resources.bins')">
        <template v-for="(bin, i) in trail" :key="bin.id ?? -1">
          <ChevronRight v-if="i" class="size-3 shrink-0 text-muted-foreground" />
          <Button variant="ghost" class="h-6 max-w-28 px-1 transition-colors" :title="bin.name"
            :aria-current="currentBin === bin.id ? 'page' : undefined"
            :class="[currentBin !== bin.id && 'text-muted-foreground', over === bin.id && dropClass]"
            @click="emit('navigate', bin.id)" @contextmenu="bin.id && showBinMenu($event, bin.id)"
            @dragover="dragOver($event, bin.id)" @dragleave="leave" @drop="drop($event, bin.id)">
            <span class="truncate">{{ bin.name }}</span>
          </Button>
        </template>
      </nav>
      <Button variant="ghost" size="icon-xs" :title="t('resources.newBin')" :aria-label="t('resources.newBin')"
        @click="emit('new-bin')"><FolderPlus /></Button>
      <Popover v-model:open="sortOpen">
        <PopoverTrigger as-child>
          <Button variant="ghost" size="icon-xs" :title="t('resources.sort')" :aria-label="t('resources.sort')">
            <ListFilter />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" class="w-36 p-1">
          <Button v-for="key in sortKeys" :key="key" variant="ghost" size="sm" class="w-full justify-between"
            :class="{ 'bg-secondary': sortState(key) }" @click="toggleSort(key)">
            {{ t(`common.${key}`) }} <component :is="sortIcon(key)" aria-hidden="true" />
          </Button>
        </PopoverContent>
      </Popover>
    </div>
    <slot :path-for="pathFor" />
    <p v-if="failed" role="alert" class="p-2 text-destructive">{{ t("resources.listenError") }}</p>

    <div class="scrollbar-hidden flex-1 overflow-y-auto">
      <component :is="grid ? 'div' : Table" class="table-fixed text-xs">
        <template v-if="!grid">
          <!-- Keep all three columns for the full-width folder cells, including in narrow panels. -->
          <colgroup><col /><col class="w-14 @max-[224px]:w-0" /><col class="w-20 @max-[224px]:w-14" /></colgroup>
          <TableHeader class="sticky top-0 z-10 bg-background">
            <TableRow class="border-border/70 hover:bg-transparent">
              <TableHead v-for="key in sortKeys" :key="key" scope="col" class="h-9 px-1 text-xs"
                :class="key === 'type' && '@max-[224px]:px-0 @max-[224px]:[&>button]:hidden'" :aria-sort="sortState(key)">
                <Button variant="ghost" size="sm" class="w-full gap-0.5 px-0" :title="t(`common.${key}`)" :class="{
                  'justify-start pl-2': key === 'name', 'justify-end pr-1': key === 'duration'
                }" @click="toggleSort(key)">
                  <span class="truncate">{{ t(`common.${key}`) }}</span>
                  <component :is="sortIcon(key)" class="size-3 shrink-0" aria-hidden="true" />
                </Button>
              </TableHead>
            </TableRow>
          </TableHeader>
        </template>
        <component :is="grid ? 'div' : TableBody" :class="grid && 'grid grid-cols-[repeat(auto-fill,minmax(min(7rem,100%),1fr))] gap-2 p-2'">
          <component :is="grid ? 'div' : TableRow" v-for="bin in folders" :key="`bin:${bin.id}`" class="border-0">
            <component :is="grid ? 'div' : TableCell" :colspan="grid ? undefined : 3" class="p-0">
              <Button variant="ghost" draggable="true" :data-bin-id="bin.id" :title="bin.name" :aria-pressed="selectedBin === bin.id"
                class="w-full justify-start gap-2 transition-colors" :class="[grid ? 'h-full min-h-14 border border-divider' : 'h-9',
                  selectedBin === bin.id && 'bg-secondary', over === bin.id && dropClass]"
                @click="selectFolder(bin.id)" @dblclick="emit('navigate', bin.id)" @keydown.enter.prevent="emit('navigate', bin.id)"
                @contextmenu="showBinMenu($event, bin.id)" @dragstart="startDrag($event, bin.id, true)"
                @dragover="dragOver($event, bin.id)" @dragleave="leave" @drop="drop($event, bin.id)">
                <Folder class="size-4 shrink-0 text-primary" /><span class="flex-1 truncate text-left">{{ bin.name }}</span>
                <span class="font-mono tabular-nums text-muted-foreground">{{ bin.count }}</span>
              </Button>
            </component>
          </component>
          <component :is="grid ? 'div' : TableRow" v-for="item in sortedItems" :key="item.id" draggable="true" tabindex="0"
            :role="grid ? 'button' : undefined" :aria-selected="grid ? undefined : selected.has(item.id)"
            :aria-pressed="grid ? selected.has(item.id) : undefined"
            class="resource-item group relative cursor-pointer hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
            :class="[grid ? 'flex min-w-0 flex-col rounded-sm border border-divider p-2' : 'border-0',
              selected.has(item.id) && 'bg-secondary text-secondary-foreground ring-1 ring-inset ring-primary/60']"
            @dragstart="dragItem(item, $event)" @click="select(item.id, $event)" @contextmenu.prevent="emit('contextmenu', item, $event)"
            @keydown.enter.self.prevent="select(item.id, $event)" @keydown.space.self.prevent="select(item.id, $event)">
            <component :is="grid ? 'div' : TableCell" :class="grid ? 'min-w-0' : 'h-9 py-1 pl-3 pr-1 @max-[224px]:pl-1'">
              <div :class="grid ? 'min-w-0' : 'flex min-w-0 items-center gap-2 @max-[224px]:gap-1'">
                <ResourceThumbnail :item="item" :compact="!grid" :playing="sourceId === item.id && playing"
                  :disabled="timelineStore.isPlaying" @listen="toggle" />
                <div class="min-w-0 flex-1">
                  <Input v-if="editingId === item.id" ref="inputs" v-model="editingName" :placeholder="getDefaultName(item)"
                    class="h-6 px-1.5 text-xs" @click.stop @keydown.enter.prevent="saveEdit(item)"
                    @keydown.esc.prevent="editingId = undefined" @blur="saveEdit(item)" />
                  <div v-else class="truncate font-medium" :class="{ 'text-muted-foreground': !item.name }"
                    :title="t('resources.itemTooltip', { name: getItemName(item) })" @dblclick.stop="startEdit(item)">
                    {{ getItemName(item) }}
                  </div>
                  <Button v-if="searching" variant="secondary" :title="pathFor(item.id)"
                    class="block h-4 max-w-full truncate px-1 py-0 text-[10px] text-muted-foreground"
                    @click.stop="emit('navigate', binIds.get(item.id) ?? null)">{{ pathFor(item.id) }}</Button>
                </div>
              </div>
              <Button v-if="sourceId === item.id" variant="ghost" class="absolute inset-x-0 bottom-0 z-10 h-2 p-0"
                :aria-label="t('resources.listenProgress')" :title="t('resources.listenProgress')" @click.stop="seekFromClick">
                <span class="absolute inset-x-0 bottom-0 h-0.5 bg-muted"><span class="block h-full origin-left bg-primary"
                  :style="{ transform: `scaleX(${progress})` }" /></span>
              </Button>
            </component>
            <component :is="grid ? 'div' : TableCell" :class="grid ? 'mt-1' : 'px-0 text-center @max-[224px]:[&>span]:hidden'">
              <span class="rounded-sm bg-surface px-1.5 py-0.5 text-[11px] text-muted-foreground">{{ getItemTypeLabel(item.type) }}</span>
            </component>
            <component :is="grid ? 'div' : TableCell" :class="!grid && 'relative pr-3 text-right @max-[224px]:px-1'">
              <span class="font-mono tabular-nums text-muted-foreground" :class="grid ? 'absolute bottom-2 right-2 text-[11px]' : 'group-hover:opacity-0 group-focus-within:opacity-0'">
                {{ formatDuration(getItemDuration(item)) }}
              </span>
              <div class="absolute flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                :class="grid ? 'top-2 right-2 rounded-sm bg-surface' : 'right-1 top-1/2 -translate-y-1/2'">
                <Button variant="ghost" size="icon-xs" :title="t('resources.addToNewTrack')" :aria-label="t('resources.addToNewTrack')"
                  @click.stop="addToNewTrack(item)"><Plus class="size-3" /></Button>
                <Button variant="ghost" size="icon-xs" class="text-destructive hover:bg-destructive/15" :title="t('common.delete')"
                  :aria-label="t('common.delete')" @click.stop="emit('delete', item)"><Trash2 /></Button>
              </div>
            </component>
          </component>
        </component>
      </component>
      <div v-if="!items.length && !folders.length" class="flex h-36 flex-col items-center justify-center px-3 text-muted-foreground">
        <Folder class="mb-3 size-6 text-tertiary" />
        <span>{{ t("resources.empty") }}</span>
        <span class="mt-1">{{ t("resources.emptyHint") }}</span>
      </div>
    </div>
    <Dialog :open="!!moveRequest" @update:open="open => { if (!open) moveRequest = undefined; }">
      <DialogContent class="sm:max-w-[380px]">
        <DialogHeader>
          <DialogTitle>{{ t(moveRequest && 'bin' in moveRequest ? 'resources.moveBin' : 'resources.moveAsset') }}</DialogTitle>
          <DialogDescription>{{ t('resources.destination') }}</DialogDescription>
        </DialogHeader>
        <div class="min-w-0 max-h-[50vh] overflow-y-auto">
          <Button v-for="id in destinations" :key="id ?? -1" variant="ghost" class="w-full justify-start"
            @click="moveRequest && move(moveRequest, id)">
            <Folder class="shrink-0" /><span class="truncate">{{ id === null ? t('resources.rootBin') : paths.get(id) }}</span>
          </Button>
          <span v-if="!destinations.length" class="text-xs text-muted-foreground">{{ t('resources.noDestination') }}</span>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
