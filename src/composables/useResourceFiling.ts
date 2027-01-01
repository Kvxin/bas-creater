import { computed, ref, shallowRef } from "vue";
import { useAssetsStore } from "@/stores/assets";
import {
  buildBinBreadcrumbs, countBinItemsRecursive, formatAssetBinPath, indexBinContents
} from "@/core/resourcePreview";

type Move = { bin: string } | { ids: string[] };
const assetMime = "application/x-danmakucut-asset-ids";
const binMime = "application/x-danmakucut-bin";

export function useResourceFiling(props: {
  currentBin: string | null;
  binIds: Map<string, string | null>;
  selectedIds: string[];
  searching: boolean;
}) {
  const store = useAssetsStore();
  const index = computed(() => new Map(store.bins.map(bin => [bin.id, bin])));
  const breadcrumbs = computed(() => buildBinBreadcrumbs(index.value, props.currentBin));
  const folders = computed(() => {
    if (props.searching) return [];
    const contents = indexBinContents(store.bins, store.assets);
    return store.bins.filter(bin => bin.parentId === props.currentBin).map(bin => ({
      ...bin, count: countBinItemsRecursive(bin.id, store.bins, store.assets, contents)
    }));
  });
  const paths = computed(() => new Map(store.bins.map(bin => [bin.id, formatAssetBinPath(bin.id, index.value)])));
  const moveRequest = shallowRef<Move>();
  const idsFor = (id: string) => props.selectedIds.includes(id) ? [...props.selectedIds] : [id];
  const moveAssets = (id: string) => { moveRequest.value = { ids: idsFor(id) }; };

  function allowed(source: Move, target: string | null) {
    if (target !== null && !index.value.has(target)) return false;
    if ("bin" in source) {
      const bin = index.value.get(source.bin);
      return !!bin && bin.parentId !== target && !buildBinBreadcrumbs(index.value, target).some(b => b.id === bin.id);
    }
    return source.ids.every(id => props.binIds.has(id)) && source.ids.some(id => props.binIds.get(id) !== target);
  }

  function move(source: Move, target: string | null) {
    if (!allowed(source, target)) return;
    if ("bin" in source) store.moveBin(source.bin, target);
    else {
      // Decide before the first splice; all changes then go into one history entry.
      const ids = source.ids.filter(id => props.binIds.get(id) !== target);
      for (const id of ids) store.moveAsset(id, target);
    }
    moveRequest.value = undefined;
  }

  const destinations = computed(() => {
    const source = moveRequest.value;
    return source ? [null, ...index.value.keys()].filter(id => allowed(source, id)) : [];
  });

  // Drag data is protected until drop. Only accept an in-progress drag from this panel.
  let dragging: Move | undefined;
  const over = ref<string | null>();
  function finishDrag() {
    dragging = undefined;
    over.value = undefined;
  }
  function startDrag(event: DragEvent, id: string, folder = false) {
    const transfer = event.dataTransfer;
    if (!transfer) return;
    dragging = folder ? { bin: id } : { ids: idsFor(id) };
    if ("bin" in dragging) {
      transfer.effectAllowed = "move";
      transfer.setData(binMime, id);
    } else transfer.setData(assetMime, JSON.stringify(dragging.ids));
  }
  function dragOver(event: DragEvent, target: string | null) {
    if (!dragging || !event.dataTransfer) return;
    event.preventDefault();
    const ok = allowed(dragging, target);
    over.value = ok ? target : undefined;
    event.dataTransfer.dropEffect = ok ? "move" : "none";
  }
  function drop(event: DragEvent, target: string | null) {
    const source = dragging;
    finishDrag();
    if (!source || !event.dataTransfer) return;
    const [type, data] = "bin" in source ? [binMime, source.bin] : [assetMime, JSON.stringify(source.ids)];
    if (event.dataTransfer.getData(type) !== data) return;
    event.preventDefault();
    event.stopPropagation();
    move(source, target);
  }

  return { breadcrumbs, folders, paths, moveRequest, moveAssets, destinations, move, startDrag, dragOver, drop, finishDrag, over };
}
