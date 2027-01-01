<script setup lang="ts">
import { ref, computed, nextTick, shallowRef, watch } from "vue";
import { usePanelCommands } from "@/composables/useEditorCommands";
import { useBasImportStore } from "@/stores/basImport";
import { useI18n } from "vue-i18n";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import { useParametricShapesStore } from "@/stores/parametricShapes";
import { useAudioStore } from "@/stores/audio";
import { useAssetsStore } from "@/stores/assets";
import { useAppDialogStore } from "@/stores/appDialog";
import { useSubtitleImportStore } from "@/stores/subtitleImport";
import type { DanmuType, AnyDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";
import type { SerializedAudioMetadata } from "@/types/storage";
import { pickDesktopAudio } from "@/services/storage/desktopProjectFile";
import { pickBrowserAudio } from "@/services/storage/browserMediaFile";
import { getDefaultName, getItemName } from "@/utils/resourceUtils";
import { matchesResourceQuery } from "@/core/resourcePreview";
import { parseSvgMarkup } from "@/utils/svgImport";
import { useSvgExport } from "@/composables/useSvgExport";
import { resolveBoundResourceClip } from "@/core/batchClipProperties";
import { findClipLocation } from "@/core/timelineTracks";
import { isRasterImage } from "@/utils/rasterImage";
import RasterToPathDialog from "@/components/dialogs/RasterToPathDialog.vue";
import type { SvgImportWarning } from "@/core/svgPath";
import { isAbortError, toStructuredError } from "@/core/errors";
import { formatErrorMessage } from "@/utils/errorMessage";
import { extractAudioCover } from "@/utils/audio/audio-cover";
import { FolderInput, LayoutGrid, List } from "lucide-vue-next";
import {
  hasDesktopProjectSession,
  projectSessionDirectory
} from "@/services/storage/projectStorage";
import { deleteProjectAudio, writeProjectAudio, type ProjectAssetTarget } from "@/services/storage/projectAssets";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import EffectsLibrary from "./effects/EffectsLibrary.vue";
import ResourcesSidebar from "./resources/ResourcesSidebar.vue";
import ResourcesHeader from "./resources/ResourcesHeader.vue";
import BilibiliXmlImportDialog from "@/components/dialogs/BilibiliXmlImportDialog.vue";
import ResourcesList from "./resources/ResourcesList.vue";
import { useContextMenuStore } from "@/stores/contextMenu";

const props = defineProps<{ projectId: string; offlineAudio?: SerializedAudioMetadata[] }>();

const danmuStore = useDanmuStore();
const timelineStore = useTimelineStore();
const shapes = useParametricShapesStore();
const audioStore = useAudioStore();
const assetsStore = useAssetsStore();
const appDialog = useAppDialogStore();
const exportSvg = useSvgExport();
const list = ref<InstanceType<typeof ResourcesList>>();
const currentBin = ref<string | null>(null);
const dialogBinId = ref<string | null>(null);
const rasterImport = ref<{ file?: File } | null>(null);
const binDialogMode = ref<"create" | "rename" | "delete" | null>(null);
const binDialogName = ref("");
const renameTarget = ref<AnyDanmu | AudioResource | null>(null);
const binDialogError = ref("");
const binDialogOpen = computed({
  get: () => binDialogMode.value !== null,
  set: (open: boolean) => {
    if (!open) {
      binDialogMode.value = null;
      renameTarget.value = null;
      binDialogError.value = "";
    }
  }
});
const dialogBin = computed(() => assetsStore.bins.find(bin => bin.id === dialogBinId.value));
const binDialogTitle = computed(() => {
  if (binDialogMode.value === "delete") return t("resources.deleteBinTitle");
  if (binDialogMode.value === "rename") return t(renameTarget.value ? "resources.renameResourceTitle" : "resources.renameBinTitle");
  return t("resources.newBinTitle");
});
watch(() => assetsStore.bins.map(bin => bin.id), ids => {
  if (currentBin.value && !ids.includes(currentBin.value)) currentBin.value = null;
});
const openCreateBin = () => {
  binDialogName.value = "";
  binDialogError.value = "";
  renameTarget.value = null;
  binDialogMode.value = "create";
};
const openRenameBin = (id: string) => {
  dialogBinId.value = id;
  if (!dialogBin.value) return;
  renameTarget.value = null;
  binDialogError.value = "";
  binDialogName.value = dialogBin.value.name;
  binDialogMode.value = "rename";
};
const openRenameResource = (item: AnyDanmu | AudioResource) => {
  renameTarget.value = item;
  binDialogName.value = getItemName(item);
  binDialogError.value = "";
  binDialogMode.value = "rename";
};
const openDeleteBin = (id: string) => {
  dialogBinId.value = id;
  if (!dialogBin.value) return;
  renameTarget.value = null;
  binDialogError.value = "";
  binDialogMode.value = "delete";
};
const confirmBinDialog = () => {
  const name = binDialogName.value.trim();
  if (binDialogMode.value === "create" || binDialogMode.value === "rename") {
    if (!name) {
      binDialogError.value = t(renameTarget.value ? "resources.nameRequired" : "resources.binNameRequired");
      return;
    }
    if (binDialogMode.value === "create") assetsStore.createBin(name, currentBin.value);
    else if (renameTarget.value) handleUpdateName(renameTarget.value, name);
    else if (dialogBin.value) assetsStore.renameBin(dialogBin.value.id, name);
  } else if (binDialogMode.value === "delete" && dialogBin.value) {
    const { id, parentId } = dialogBin.value;
    assetsStore.removeBin(id);
    if (currentBin.value === id) currentBin.value = parentId;
  }
  binDialogOpen.value = false;
};
const deleteOffline = (audio: SerializedAudioMetadata) => {
  timelineStore.removeClipsByResourceId(audio.id);
  if (assetsStore.assets.some(asset => asset.id === audio.id)) assetsStore.removeAsset(audio.id);
};
const contextMenu = useContextMenuStore();
const { t } = useI18n();
const activeTab = ref("all");
const searchQuery = ref("");
const resourceLayout = ref<"list" | "grid">("list");
const audioDragDepth = ref(0);
const isAudioFileDrag = ref(false);

const handleContextMenu = (item: AnyDanmu | AudioResource, event: MouseEvent) => {
  contextMenu.show(event, "resource-item", item, {
    "resource.delete": data => handleDelete(data),
    "resource.rename": data => openRenameResource(data),
    "resource.duplicate": data => duplicateAsset(data),
    "resource.move": () => list.value?.moveAssets(item.id),
    "resource.exportSvg": () => {
      const resource = danmuStore.danmus.find(d => d.id === item.id);
      if (resource?.type !== "path") return;
      const { selectedClipId, selectedClipIds, tracks } = timelineStore;
      const selected = selectedClipId ? findClipLocation(tracks, selectedClipId)?.clip : null;
      const clip = resolveBoundResourceClip(selected, resource.id, selectedClipIds.length);
      void exportSvg({ ...resource, ...clip?.overrides, id: resource.id, type: "path" });
    }
  });
};

const query = computed(() => searchQuery.value.trim());
const binIds = computed(() => new Map(assetsStore.assets.map(asset => [asset.id, asset.binId])));
const filteredItems = computed(() => [...danmuStore.danmus, ...audioStore.audioResources].filter(item => {
  const tab = item.type === "audio-file" ? "audio" : item.type;
  if (activeTab.value !== "all" && activeTab.value !== tab) return false;
  return query.value ? matchesResourceQuery(item, query.value, getDefaultName(item))
    : (binIds.value.get(item.id) ?? null) === currentBin.value;
}));
const offlineItems = computed(() => (props.offlineAudio ?? []).filter(item =>
  (activeTab.value === "all" || activeTab.value === "audio") && (query.value
    ? matchesResourceQuery({ type: "audio-file", name: item.name }, query.value)
    : binIds.value.get(item.id) === currentBin.value)));

const localSelection = ref<string[]>([]);
const visibleIds = computed(() => new Set([...filteredItems.value, ...offlineItems.value].map(item => item.id)));
// A timeline selection can point into another bin. Never include hidden assets in a batch move.
const selectedResourceIds = computed(() => {
  const id = danmuStore.selectedId;
  if (id) return visibleIds.value.has(id) ? [id] : [];
  return localSelection.value.filter(key => visibleIds.value.has(key));
});
const selectionName = computed(() => {
  const id = selectedResourceIds.value[0];
  const item = filteredItems.value.find(row => row.id === id);
  return item ? getItemName(item) : offlineItems.value.find(row => row.id === id)?.name;
});
watch(() => danmuStore.selectedId, () => { localSelection.value = []; }, { flush: "sync" });
watch(visibleIds, visible => {
  localSelection.value = localSelection.value.filter(id => visible.has(id));
});
function handleSelect(ids: string[]) {
  const item = ids.length === 1 ? filteredItems.value.find(row => row.id === ids[0]) : null;
  if (item && item.type !== "audio-file") {
    timelineStore.setSelectedClip(null);
    danmuStore.select(item.id);
  } else {
    danmuStore.select(null);
    localSelection.value = ids;
  }
}
function navigate(id: string | null) {
  currentBin.value = id;
  searchQuery.value = "";
}

// 处理名称更新
const handleUpdateName = (item: AnyDanmu | AudioResource, newName: string) => {
  if (item.type === "audio-file") {
    audioStore.updateName(item.id, newName);
  } else {
    danmuStore.updateDanmu(item.id, { name: newName || undefined });
  }
  console.log(`[ResourcesPanel] 更新名称: ${item.id} -> ${newName || "(默认)"}`);
};
const duplicateAsset = (item: AnyDanmu | AudioResource) => {
  const existing = assetsStore.assets.find(asset => asset.id === item.id);
  if (item.type !== "audio-file") {
    const copy = danmuStore.duplicate(item.id);
    if (copy) assetsStore.upsertAsset({ id: copy.id, type: copy.type, binId: existing?.binId ?? null, danmu: copy });
    return;
  }
  const id = crypto.randomUUID();
  const name = t("common.duplicateName", { name: getItemName(item) });
  const copy: AudioResource = { ...item, id, name, url: URL.createObjectURL(item.file) };
  audioStore.add(copy);
  const audio = existing?.type === "audio-file"
    ? { ...existing.audio, id, name }
    : { id, name, duration: item.duration, size: item.file.size, type: item.file.type, sourcePath: item.sourcePath, relativePath: item.relativePath };
  const location = existing?.type === "audio-file" ? existing.location : undefined;
  assetsStore.upsertAsset({ id, type: "audio-file", binId: existing?.binId ?? null, audio, ...(location ? { location } : {}) });
};


// 处理删除（直接移除资产及其时间轴引用，支持 Ctrl+Z 撤销）
const handleDelete = (item: AnyDanmu | AudioResource) => {
  timelineStore.removeClipsByResourceId(item.id);
  if (assetsStore.assets.some(asset => asset.id === item.id)) assetsStore.removeAsset(item.id);
  if (item.type === "audio-file") audioStore.remove(item.id);
  else danmuStore.remove(item.id);
};

const getAudioDuration = (url: string): Promise<number> => {
  return new Promise(resolve => {
    const audio = document.createElement("audio");
    audio.src = url;
    audio.onloadedmetadata = () => resolve(audio.duration * 1000);
    audio.onerror = () => resolve(0);
  });
};

// 点击选择和拖放音频均从这里创建资源，保证行为一致。
const handleAudioUpload = async (file: File, sourcePath?: string) => {
  let relativePath: string | undefined;
  let assetTarget: ProjectAssetTarget | null = null;
  try {
    if (hasDesktopProjectSession(props.projectId)) {
      if (!sourcePath) throw new Error("Desktop audio requires an absolute source path");
    } else {
      assetTarget = projectSessionDirectory(props.projectId);
      if (!assetTarget || typeof assetTarget === "string") throw new Error("Project directory is unavailable");
      relativePath = `${crypto.randomUUID()}.audio`;
      await writeProjectAudio(assetTarget, relativePath, file);
    }
    const url = URL.createObjectURL(file);
    try {
      const [duration, coverUrl] = await Promise.all([getAudioDuration(url), extractAudioCover(file)]);
      audioStore.add({
        id: Math.random().toString(36).slice(2),
        type: "audio-file",
        name: file.name,
        url,
        coverUrl: coverUrl ?? undefined,
        file,
        sourcePath,
        relativePath,
        duration
      });
      const resource = audioStore.audioResources[audioStore.audioResources.length - 1]!;
      assetsStore.upsertAsset({
        id: resource.id, type: "audio-file", binId: currentBin.value,
        audio: { id: resource.id, name: resource.name, duration, size: file.size, type: file.type, sourcePath, relativePath },
        location: sourcePath ? { kind: "external", path: sourcePath } : relativePath ? { kind: "project", path: relativePath } : undefined
      });
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  } catch (error) {
    if (relativePath && assetTarget) {
      await deleteProjectAudio(assetTarget, relativePath).catch(cleanupError => {
        console.warn("[Resources] Failed to remove orphaned audio blob", { cleanupError, relativePath });
      });
    }
    const structured = toStructuredError(error);
    console.error("Failed to import audio", { structured, error });
    await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.copyAudioFailed" }));
  }
};

const relinkAudio = async (meta: SerializedAudioMetadata) => {
  try {
    let file: File;
    let sourcePath: string | undefined;
    let relativePath: string | undefined;
    if (hasDesktopProjectSession(props.projectId)) {
      const selection = await pickDesktopAudio();
      if (!selection) return;
      file = selection.file;
      sourcePath = selection.path;
    } else {
      const selection = await pickBrowserAudio();
      if (!selection) return;
      file = await selection.getFile();
    }
    if (!(await appDialog.confirm(t("projects.relinkConfirm", { name: file.name, size: file.size })))) return;
    if ((meta.size !== undefined && meta.size !== file.size) || (meta.type && file.type && meta.type !== file.type)) {
      if (!(await appDialog.confirm(t("resources.relinkMismatch", { name: meta.name, oldSize: meta.size ?? "?", newSize: file.size })))) return;
    }
    if (!sourcePath) {
      const directory = projectSessionDirectory(props.projectId);
      if (!directory || typeof directory === "string") throw new Error("Project directory is unavailable");
      relativePath = `${crypto.randomUUID()}.audio`;
      await writeProjectAudio(directory, relativePath, file);
    }
    const url = URL.createObjectURL(file);
    try {
      const duration = await getAudioDuration(url);
      audioStore.remove(meta.id);
      audioStore.add({
        id: meta.id,
        type: "audio-file",
        name: meta.name,
        duration,
        coverUrl: meta.coverUrl,
        file,
        url,
        sourcePath,
        relativePath
      });
      const existing = assetsStore.assets.find(asset => asset.id === meta.id);
      assetsStore.upsertAsset({
        id: meta.id, type: "audio-file", binId: existing?.binId ?? null,
        audio: { ...meta, duration, size: file.size, type: file.type, sourcePath, relativePath },
        location: sourcePath ? { kind: "external", path: sourcePath } : relativePath ? { kind: "project", path: relativePath } : undefined
      });
    } catch (error) {
      URL.revokeObjectURL(url);
      if (relativePath) {
        const target = projectSessionDirectory(props.projectId);
        if (target) await deleteProjectAudio(target, relativePath).catch(() => {});
      }
      throw error;
    }
  } catch (error) {
    if (!isAbortError(error)) {
      const structured = toStructuredError(error);
      console.error("Failed to relink audio", { structured, error });
      await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.relinkFailed" }));
    }
  }
};

const isAudioFile = (file: File) => file.type.startsWith("audio/");

const isSvgFile = (file: File) =>
  file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");

const isSubtitleFile = (file: File) => /\.(srt|lrc|ass|ssa)$/i.test(file.name);

const isBilibiliXmlFile = (file: File) => /\.xml$/i.test(file.name);
const xmlFile = shallowRef<File | null>(null);
watch(() => props.projectId, () => { xmlFile.value = null; });

const subtitleImportStore = useSubtitleImportStore();

const handleSubtitleImport = async (file: File) => {
  try {
    const buffer = await file.arrayBuffer();
    subtitleImportStore.open({
      fileName: file.name,
      bytes: new Uint8Array(buffer),
      binId: currentBin.value
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await appDialog.alert(t("dialogs.subtitleImport.importFailed", { message }));
  }
};

const formatSvgWarning = (warning: SvgImportWarning): string => {
  switch (warning.code) {
    case "invalidSvg":
      return t("resources.svgWarnings.invalidSvg");
    case "emptySvg":
      return t("resources.svgWarnings.emptySvg");
    case "unsupportedElement":
      return t("resources.svgWarnings.unsupportedElement", warning.params ?? {});
    case "unsupportedTransform":
      return t("resources.svgWarnings.unsupportedTransform");
    case "unsupportedPaint":
      return t("resources.svgWarnings.unsupportedPaint");
    case "pathLimitExceeded":
      return t("resources.svgWarnings.pathLimitExceeded", warning.params ?? {});
  }
};

const handleSvgImport = async (file: File) => {
  try {
    const svgText = await file.text();
    const baseName = file.name.replace(/\.svg$/i, "").trim() || "svg";
    const parsed = parseSvgMarkup(svgText, {
      baseName,
      referenceSize: timelineStore.canvasReferenceSize ?? undefined
    });
    if (parsed.paths.length === 0) {
      const detail = parsed.warnings.map(formatSvgWarning).join("\n") || t("resources.svgWarnings.emptySvg");
      await appDialog.alert(detail);
      return;
    }

    // 同步批量提交全部路径与分组，确保单次 Ctrl/Cmd+Z 完整回滚。
    timelineStore.importSvgPaths(parsed.paths, {
      name: baseName,
      binId: currentBin.value
    });

    if (parsed.warnings.length > 0) {
      const detail = parsed.warnings.map(formatSvgWarning).join("\n");
      await appDialog.alert(t("resources.svgImportPartialNotice", { details: detail }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Failed to import SVG", error);
    await appDialog.alert(t("resources.svgImportFailed", { message }));
  }
};

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

const handleDragEnter = (event: DragEvent) => {
  if (!hasFiles(event)) return;
  audioDragDepth.value += 1;
  isAudioFileDrag.value = true;
};

const handleDragOver = (event: DragEvent) => {
  if (hasFiles(event)) {
    isAudioFileDrag.value = true;
  }
};

const handleDragLeave = (event: DragEvent) => {
  if (!hasFiles(event)) return;
  audioDragDepth.value = Math.max(0, audioDragDepth.value - 1);
  if (audioDragDepth.value === 0) {
    isAudioFileDrag.value = false;
  }
};

const handleDrop = (event: DragEvent) => {
  audioDragDepth.value = 0;
  isAudioFileDrag.value = false;
  if (!hasFiles(event)) return;

  const files = Array.from(event.dataTransfer?.files ?? []);
  const svgFile = files.find(isSvgFile);
  if (svgFile) {
    void handleSvgImport(svgFile);
    return;
  }

  // 字幕/歌词文件识别必须置于桌面音频拦截之前，确保桌面工程模式同样支持拖放导入 .srt / .lrc / .ass / .ssa。
  const subtitleFile = files.find(isSubtitleFile);
  if (subtitleFile) {
    void handleSubtitleImport(subtitleFile);
    return;
  }

  const xml = files.find(isBilibiliXmlFile);
  if (xml) {
    xmlFile.value = xml;
    return;
  }

  const raster = files.find(isRasterImage);
  if (raster) {
    rasterImport.value = { file: raster };
    return;
  }

  if (hasDesktopProjectSession(props.projectId)) {
    void appDialog.alert(t("projects.selectAudioInstead"));
    return;
  }
  const audioFile = files.find(isAudioFile);
  if (audioFile) {
    void handleAudioUpload(audioFile);
  }
};

// 处理添加新弹幕
const handleAddDanmu = (type: DanmuType) => {
  const newDanmu = danmuStore.add(type);
  assetsStore.upsertAsset({ id: newDanmu.id, type: newDanmu.type, binId: currentBin.value, danmu: newDanmu });
  console.log(`[ResourcesPanel] 添加新弹幕:`, newDanmu);
};

const header = ref<InstanceType<typeof ResourcesHeader>>();
const basImport = useBasImportStore();
const showResources = () => {
  activeTab.value = "all";
  searchQuery.value = "";
};
const pickFile = async (method: "triggerAudioUpload" | "triggerSvgImport" | "triggerSubtitleImport") => {
  showResources();
  // The effects tab replaces the file inputs; let Vue mount the header first.
  await nextTick();
  await header.value?.[method]();
};
const addResource = (type: DanmuType) => {
  showResources();
  handleAddDanmu(type);
};
const importReason = () => timelineStore.effectScopeLocked ? t("commands.locked") : "";
usePanelCommands({
  newText: { run: () => addResource("text") },
  newButton: { run: () => addResource("button") },
  newPath: { run: () => addResource("path") },
  importBas: { run: () => basImport.open(), reason: importReason },
  importSvg: { run: () => pickFile("triggerSvgImport"), reason: importReason },
  importSubtitle: { run: () => pickFile("triggerSubtitleImport"), reason: importReason },
  importAudio: { run: () => pickFile("triggerAudioUpload") }
});

// 处理拖拽开始
const handleDragStart = (item: AnyDanmu | AudioResource, event: DragEvent) => {
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "copyMove";
    const transferData = {
      ...item,
      // File 对象无法序列化，手动处理
      file:
        item.type === "audio-file"
          ? {
              name: (item as AudioResource).file.name,
              type: (item as AudioResource).file.type
            }
          : undefined
    };
    event.dataTransfer.setData("application/json", JSON.stringify(transferData));
    console.log(`[ResourcesPanel] 开始拖拽: ${getItemName(item)}`);
  }
};

const toggleResourceLayout = () => {
  resourceLayout.value = resourceLayout.value === "list" ? "grid" : "list";
};
</script>

<template>
  <div
    class="panel workbench-panel h-full w-full overflow-hidden flex text-sm select-none"
    data-ui="resources-panel"
    @dragenter.prevent="handleDragEnter"
    @dragover.prevent="handleDragOver"
    @dragleave.prevent="handleDragLeave"
    @drop.prevent="handleDrop"
  >
    <!-- Vertical Tabs -->
    <ResourcesSidebar v-model="activeTab" />
    <RasterToPathDialog
      v-if="rasterImport"
      :initial-file="rasterImport.file"
      :bin-id="currentBin"
      @close="rasterImport = null"
    />
    <BilibiliXmlImportDialog v-if="xmlFile" :file="xmlFile" :bin-id="currentBin" @close="xmlFile = null" />

    <EffectsLibrary v-if="activeTab === 'effects'" />
    <!-- List Content -->
    <div v-else class="relative flex-1 flex flex-col min-w-0 bg-background overflow-hidden">
      <div
        v-if="isAudioFileDrag"
        class="absolute inset-1 z-10 flex items-center justify-center border border-dashed border-primary bg-primary/10 text-primary pointer-events-none"
      >
        <span class="text-sm font-medium">{{ t("resources.dropOverlay") }}</span>
      </div>
      <!-- Header -->
      <ResourcesHeader
        ref="header"
        :use-desktop-references="hasDesktopProjectSession(props.projectId)"
        v-model:searchQuery="searchQuery"
        @add-danmu="handleAddDanmu"
        :shape-locked="shapes.locked"
        @new-shape="shapes.open({ binId: currentBin })"
        @upload-audio="handleAudioUpload"
        @import-svg="handleSvgImport"
        @import-raster="rasterImport = {}"
        @import-subtitle="handleSubtitleImport"
        @import-xml="xmlFile = $event"
      />
      <ResourcesList
        ref="list"
        :items="filteredItems"
        :layout="resourceLayout"
        :selected-ids="selectedResourceIds"
        :current-bin="currentBin"
        :bin-ids="binIds"
        :searching="!!query"
        @navigate="navigate"
        @new-bin="openCreateBin"
        @rename-bin="openRenameBin"
        @delete-bin="openDeleteBin"
        @select="handleSelect"
        @update-name="handleUpdateName"
        @delete="handleDelete"
        @drag-start="handleDragStart"
        @contextmenu="handleContextMenu"
      >
        <template v-if="offlineItems.length" #default="{ pathFor }">
          <div class="max-h-28 overflow-auto px-3 py-2 border-b border-border text-xs space-y-2">
            <div class="text-destructive">{{ t("projects.offlineMedia") }}</div>
            <div v-for="audio in offlineItems" :key="audio.id" class="flex items-center gap-1">
              <div class="min-w-0 flex-1">
                <Button variant="ghost" class="h-6 max-w-full px-1 text-xs" :aria-pressed="selectedResourceIds.includes(audio.id)"
                  :class="{ 'bg-secondary': selectedResourceIds.includes(audio.id) }" @click="handleSelect([audio.id])">
                  <span class="truncate">{{ audio.name }}</span>
                </Button>
                <Button v-if="query" variant="ghost" class="block h-5 w-full truncate p-0 text-left text-xs"
                  @click="navigate(binIds.get(audio.id) ?? null)">{{ pathFor(audio.id) }}</Button>
              </div>
              <Button variant="ghost" class="size-6" :title="t('resources.moveToBin')" :aria-label="t('resources.moveToBin')"
                @click="list?.moveAssets(audio.id)"><FolderInput class="size-3.5" /></Button>
              <Button variant="ghost" class="h-6 px-1 text-xs underline" @click="relinkAudio(audio)">{{ t("projects.relink") }}</Button>
              <Button variant="ghost" class="h-6 px-1 text-xs underline" @click="deleteOffline(audio)">{{ t("common.delete") }}</Button>
            </div>
          </div>
        </template>
      </ResourcesList>

      <!-- Footer: 弹幕数量统计 -->
      <div
        class="h-8 border-t border-border flex items-center justify-between gap-3 px-3 text-xs text-muted-foreground bg-background shrink-0"
      >
        <div class="flex min-w-0 items-center gap-3">
          <span class="shrink-0 font-mono tabular-nums">{{
            t("resources.itemCount", {
              n: danmuStore.danmus.length + audioStore.audioResources.length
            })
          }}</span>
          <span v-if="selectedResourceIds.length > 1" class="truncate font-mono tabular-nums text-primary">
            {{ t("resources.selectionCount", { n: selectedResourceIds.length }) }}
          </span>
          <span v-else-if="selectionName" class="truncate text-primary" :title="selectionName">
            {{ t("resources.selected", { name: selectionName }) }}
          </span>
        </div>
        <button
          class="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="resourceLayout === 'list' ? t('resources.viewGrid') : t('resources.viewList')"
          :aria-label="resourceLayout === 'list' ? t('resources.viewGrid') : t('resources.viewList')"
          @click="toggleResourceLayout"
        >
          <LayoutGrid v-if="resourceLayout === 'list'" class="size-3.5" />
          <List v-else class="size-3.5" />
        </button>
      </div>
    </div>
    <Dialog v-model:open="binDialogOpen">
      <DialogContent class="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{{ binDialogTitle }}</DialogTitle>
          <DialogDescription v-if="binDialogMode === 'delete' && dialogBin">
            {{ t("resources.deleteBinConfirm", { name: dialogBin.name }) }}
          </DialogDescription>
          <DialogDescription v-else>{{ t(renameTarget ? "resources.renameResourceDescription" : "resources.binNameDescription") }}</DialogDescription>
        </DialogHeader>
        <div v-if="binDialogMode !== 'delete'" class="grid gap-2">
          <Label for="resource-bin-name">{{ renameTarget ? t("common.name") : t("resources.binName") }}</Label>
          <Input
            id="resource-bin-name"
            v-model="binDialogName"
            autofocus
            autocomplete="off"
            @keydown.enter.prevent="confirmBinDialog"
          />
          <p v-if="binDialogError" role="alert" class="text-sm text-destructive">{{ binDialogError }}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" @click="binDialogOpen = false">{{ t("app.cancel") }}</Button>
          <Button
            type="button"
            :variant="binDialogMode === 'delete' ? 'destructive' : 'default'"
            @click="confirmBinDialog"
          >
            {{ binDialogMode === "delete" ? t("common.delete") : t("app.save") }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
