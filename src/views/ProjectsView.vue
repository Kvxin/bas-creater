<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useDark } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { ArrowDown, Download, FolderSync, Grid2X2, List, MessageSquareText, Plus, Search, Settings, Upload } from "lucide-vue-next";
import WindowControls from "@/components/editor/WindowControls.vue";
import SettingsView from "@/views/SettingsView.vue";
import ProjectCreationFields from "@/components/ProjectCreationFields.vue";
import { useEditorPreferencesStore } from "@/stores/editorPreferences";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useAppDialogStore } from "@/stores/appDialog";
import { useTitleBarDrag } from "@/composables/useTitleBarDrag";
import {
  createFolderProject,
  createBrowserWorkspaceProject,
  createDesktopFolderProject,
  createMemorySandboxProject,
  deleteProject,
  getProjectLocationLabel,
  listProjectBackups,
  restoreProjectBackup,
  openSelectedProjectDirectory,
  importBasprojToBrowserWorkspace,
  importBasprojToDesktopFolder,
  loadProjectData,
  exportProjectFile,
  migrateBrowserWorkspaceProject,
  listProjects,
  prepareProjectOpen
} from "@/services/storage/projectStorage";
import { pickDesktopDirectory, pickDesktopProjectFile } from "@/services/storage/desktopProjectFile";
import { pickProjectDirectory, type BrowserProjectCandidate } from "@/services/storage/browserProjectFile";
import type { RecentProject } from "@/services/storage/projectStorage";
import { isAbortError, toStructuredError } from "@/core/errors";
import { isDesktopApp } from "@/utils/desktop";
import { formatErrorMessage } from "@/utils/errorMessage";
import { useWindowPreferencesStore } from "@/stores/windowPreferences";

const emit = defineEmits<{ open: [id: string] }>();
const { t, locale } = useI18n();
const isDark = useDark({ initialValue: "dark" });
const isDesktop = isDesktopApp();
const isDevSandbox = import.meta.env.DEV;
const windowPreferences = useWindowPreferencesStore();
const appDialog = useAppDialogStore();
const hasControls = computed(() => windowPreferences.hasCustomControls);
const titleBarListeners = useTitleBarDrag(() => windowPreferences.usesCustomTitleBar);
const projects = ref<RecentProject[]>([]);
const search = ref("");
const selected = ref<string[]>([]);
const view = ref<"grid" | "list">("grid");
const descending = ref(true);
const isLoading = ref(true);
const listError = ref<unknown>(null);
const error = computed(() =>
  listError.value ? formatErrorMessage(listError.value, { fallbackKey: "projects.listFailed" }) : ""
);
const isCreating = ref(false);
const isCreateOpen = ref(false);
const preferences = useEditorPreferencesStore();
const projectOptions = ref({ ...preferences.projectDefaults });
const isSettingsOpen = ref(false);
const isRemoveOpen = ref(false);
const backupProjectId = ref("");
const backupNames = ref<string[]>([]);
const isBackupOpen = ref(false);
const deleteDiskFiles = ref(false);
const removeLocations = ref<Record<string, string>>({});
const name = ref("");
const directory = ref<FileSystemDirectoryHandle | null>(null);
const desktopDirectory = ref<string | null>(null);
const storageMode = ref<"browser" | "folder">(isDesktop ? "folder" : "browser");
const supportsFolder = isDesktop || "showDirectoryPicker" in window;
const importInput = ref<HTMLInputElement | null>(null);
const fileCandidates = ref<BrowserProjectCandidate[]>([]);
const fileChooserOpen = ref(false);
let fileChooserResolve: ((fileName: string | null) => void) | null = null;
const chooseProjectFile = (candidates: BrowserProjectCandidate[]): Promise<string | null> => {
  fileCandidates.value = candidates;
  fileChooserOpen.value = true;
  return new Promise(resolve => { fileChooserResolve = resolve; });
};
const resolveProjectFile = (fileName: string | null) => {
  fileChooserOpen.value = false;
  fileChooserResolve?.(fileName);
  fileChooserResolve = null;
};
onBeforeUnmount(() => resolveProjectFile(null));
const openSandbox = () => {
  if (!isDevSandbox) return;
  const project = createMemorySandboxProject(
    t("projects.sandboxProjectName"),
    t("timeline.defaultTrackName", { n: 1 }),
    preferences.projectDefaults
  );
  emit("open", project.id);
};
const filtered = computed(() =>
  projects.value
    .filter(project => project.name.toLowerCase().includes(search.value.trim().toLowerCase()))
    .sort((a, b) => (descending.value ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt))
);
const allSelected = computed(
  () => filtered.value.length > 0 && filtered.value.every(p => selected.value.includes(p.id))
);
const formatDate = (timestamp: number) =>
  new Intl.DateTimeFormat(locale.value, { year: "numeric", month: "short", day: "numeric" }).format(timestamp);
const refresh = async () => {
  isLoading.value = true;
  listError.value = null;
  try {
    projects.value = await listProjects();
  } catch (cause) {
    console.error("[Projects] Failed to load", { structured: toStructuredError(cause), cause });
    listError.value = cause;
  } finally {
    isLoading.value = false;
  }
};
onMounted(refresh);
const showCreate = () => {
  projectOptions.value = { ...preferences.projectDefaults };
  name.value = "";
  directory.value = null;
  desktopDirectory.value = null;
  storageMode.value = isDesktop ? "folder" : "browser";
  isCreateOpen.value = true;
};
const selectDirectory = async () => {
  try {
    if (isDesktop) desktopDirectory.value = await pickDesktopDirectory();
    else directory.value = await pickProjectDirectory();
  } catch (cause) {
    if (!isAbortError(cause)) {
      console.error("[Projects] Failed to select directory", { structured: toStructuredError(cause), cause });
      await appDialog.alert(formatErrorMessage(cause, { fallbackKey: "projects.folderFailed" }));
    }
  }
};
const openExisting = async () => {
  let chosen: string | FileSystemDirectoryHandle | null = null;
  try {
    chosen = isDesktop ? await pickDesktopProjectFile() : await pickProjectDirectory();
    if (!chosen) return;
    const project = await openSelectedProjectDirectory(chosen, { selectProjectFile: chooseProjectFile });
    emit("open", project.id);
  } catch (cause) {
    if (!isAbortError(cause)) {
      const structured = toStructuredError(cause);
      console.error("[Projects] Failed to open existing project", {
        isDesktop,
        selected: typeof chosen === "string" ? chosen : chosen ? { kind: chosen.kind, name: chosen.name } : null,
        structured,
        errorName: cause instanceof Error ? cause.name : typeof cause,
        errorMessage: cause instanceof Error ? cause.message : String(cause),
        cause
      });
      await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.openFailed" }));
    }
  }
};
const openImport = () => importInput.value?.click();
const importProject = async (event: Event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = "";
  if (!file) return;
  try {
    const project = isDesktop
      ? await (async () => {
        const target = await pickDesktopDirectory();
        return target ? importBasprojToDesktopFolder(file, target) : null;
      })()
      : await importBasprojToBrowserWorkspace(file, { onIdConflict: "clone" });
    if (!project) return;
    await refresh();
    emit("open", project.id);
  } catch (cause) {
    await appDialog.alert(formatErrorMessage(cause, { fallbackKey: "projects.importFailed" }));
  }
};
const open = async (id: string) => {
  try {
    await prepareProjectOpen(id);
    emit("open", id);
  } catch (cause) {
    if (!isAbortError(cause)) {
      const recent = projects.value.find(item => item.id === id) ?? null;
      const structured = toStructuredError(cause);
      console.error("[Projects] Failed to open recent project", {
        id,
        isDesktop,
        recent,
        structured,
        errorName: cause instanceof Error ? cause.name : typeof cause,
        errorMessage: cause instanceof Error ? cause.message : String(cause),
        cause
      });
      await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.openFailed" }));
    }
  }
};
const create = async () => {
  const projectName = name.value.trim();
  if (!projectName || isCreating.value || (storageMode.value === "folder" && !(isDesktop ? desktopDirectory.value : directory.value)))
    return;
  isCreating.value = true;
  try {
    const trackName = t("timeline.defaultTrackName", { n: 1 });
    const project = storageMode.value === "browser"
      ? await createBrowserWorkspaceProject(projectName, trackName, projectOptions.value)
      : isDesktop
        ? await createDesktopFolderProject(projectName, trackName, desktopDirectory.value!, projectOptions.value)
        : await createFolderProject(projectName, trackName, directory.value!, projectOptions.value);
    isCreateOpen.value = false;
    emit("open", project.id);
  } catch (cause) {
    const structured = toStructuredError(cause);
    console.error("[Projects] Failed to create", { structured, cause });
    await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.createFailed" }));
  } finally {
    isCreating.value = false;
  }
};
const exportProject = async (id: string) => {
  try {
    await prepareProjectOpen(id);
    const project = await loadProjectData(id);
    if (project) await exportProjectFile(project);
  } catch (cause) {
    await appDialog.alert(formatErrorMessage(cause, { fallbackKey: "projects.exportFailed" }));
  }
};
const migrateProject = async (id: string) => {
  if (!supportsFolder) return;
  try {
    const target = isDesktop ? await pickDesktopDirectory() : await pickProjectDirectory();
    if (!target || typeof target === "string") return;
    await migrateBrowserWorkspaceProject(id, target);
    await refresh();
  } catch (cause) {
    if (!isAbortError(cause)) await appDialog.alert(formatErrorMessage(cause, { fallbackKey: "projects.migrateFailed" }));
  }
};
const showBackups = async (id: string) => {
  try {
    backupNames.value = await listProjectBackups(id);
    backupProjectId.value = id;
    isBackupOpen.value = true;
  } catch (cause) {
    const structured = toStructuredError(cause);
    console.error("[Projects] Failed to list backups", { id, structured, cause });
    await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.backupFailed" }));
  }
};
const restoreBackup = async (name: string) => {
  if (!(await appDialog.confirm(t("projects.confirmRestore"), { destructive: true }))) return;
  try {
    await restoreProjectBackup(backupProjectId.value, name);
    isBackupOpen.value = false;
    await refresh();
  } catch (cause) {
    const structured = toStructuredError(cause);
    console.error("[Projects] Failed to restore backup", { id: backupProjectId.value, name, structured, cause });
    await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.backupFailed" }));
  }
};
const toggleAll = () => {
  const ids = new Set(filtered.value.map(p => p.id));
  selected.value = allSelected.value
    ? selected.value.filter(id => !ids.has(id))
    : Array.from(new Set([...selected.value, ...ids]));
};
const toggleProjectSelected = (id: string, checked: boolean | "indeterminate") => {
  if (checked === true) {
    if (!selected.value.includes(id)) selected.value = [...selected.value, id];
  } else {
    selected.value = selected.value.filter(item => item !== id);
  }
};
const removeSelected = async () => {
  if (!selected.value.length) return;
  const locations = await Promise.all(selected.value.map(async id => [id, await getProjectLocationLabel(id)] as const));
  removeLocations.value = Object.fromEntries(
    locations.map(([id, path]) => [
      id,
      path || (projects.value.find(project => project.id === id)?.storage === "browser"
        ? t("projects.browserWorkspace")
        : t("projects.folderLocation"))
    ])
  );
  deleteDiskFiles.value = selected.value.some(
    id => projects.value.find(project => project.id === id)?.storage === "browser"
  );
  isRemoveOpen.value = true;
};
const confirmRemove = async () => {
  if (deleteDiskFiles.value && !(await appDialog.confirm(t("projects.confirmFileDelete"), { destructive: true }))) return;
  try {
    const ids = !isDesktop && deleteDiskFiles.value ? selected.value.slice(0, 1) : [...selected.value];
    for (const id of ids) {
      if (deleteDiskFiles.value) await prepareProjectOpen(id);
      await deleteProject(id, deleteDiskFiles.value);
      selected.value = selected.value.filter(item => item !== id);
    }
    if (!selected.value.length) isRemoveOpen.value = false;
    await refresh();
  } catch (cause) {
    const structured = toStructuredError(cause);
    console.error("[Projects] Failed to delete", { structured, cause });
    await appDialog.alert(formatErrorMessage(structured, { fallbackKey: "projects.deleteFailed" }));
    await refresh();
  }
};
</script>

<template>
  <div
    class="h-screen w-screen flex flex-col overflow-hidden bg-background text-foreground font-sans"
    data-ui="projects-shell"
  >
    <input ref="importInput" class="hidden" type="file" accept=".basproj,.json,application/json" @change="importProject" />
    <header
      v-if="isDesktop"
      class="h-12 shrink-0 flex items-center justify-between bg-workspace text-foreground pl-3 select-none"
      :class="{ 'pl-[5.5rem]': windowPreferences.hasTrafficLights, 'pr-3': !hasControls }"
      v-on="titleBarListeners"
      data-ui="title-bar"
    >
      <span class="text-sm font-medium">DanmakuCut</span>
      <div class="h-full flex items-center gap-2">
        <button
          class="ui-icon-button"
          :title="t('app.settings')"
          :aria-label="t('app.settings')"
          @click="isSettingsOpen = !isSettingsOpen"
        >
          <Settings class="size-4" />
        </button>
        <WindowControls v-if="hasControls" />
      </div>
    </header>
    <SettingsView v-if="isSettingsOpen" v-model:is-dark="isDark" @close="isSettingsOpen = false" />
    <main v-else class="flex-1 overflow-y-auto bg-workspace px-5 sm:px-8">
      <div class="min-h-[88px] flex flex-wrap items-center justify-between gap-3 py-3">
        <div class="flex items-center gap-5">
          <h1 class="text-base font-semibold">{{ t("projects.title") }}</h1>
          <div class="flex gap-0.5 rounded-sm border border-border bg-panel p-0.5" :aria-label="t('projects.title')">
            <button
              class="size-7 rounded-sm flex items-center justify-center"
              :class="view === 'grid' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent'"
              :aria-label="t('projects.grid')"
              :aria-pressed="view === 'grid'"
              @click="view = 'grid'"
            >
              <Grid2X2 class="size-4" />
            </button>
            <button
              class="size-7 rounded-sm flex items-center justify-center"
              :class="view === 'list' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent'"
              :aria-label="t('projects.list')"
              :aria-pressed="view === 'list'"
              @click="view = 'list'"
            >
              <List class="size-4" />
            </button>
          </div>
        </div>
        <div class="flex items-center gap-3 flex-wrap">
          <label
            class="h-8 flex items-center gap-2 rounded-sm border border-border bg-input px-2.5 text-muted-foreground focus-within:border-primary"
            ><Search class="size-4" /><input
              v-model="search"
              type="search"
              :aria-label="t('projects.search')"
              :placeholder="t('projects.search')"
              class="w-36 sm:w-48 bg-transparent text-foreground text-sm outline-none"
          /></label>
          <button
            v-if="isDevSandbox"
            type="button"
            class="ui-button"
            data-ui="open-sandbox"
            @click="openSandbox"
          >
            {{ t("projects.openSandbox") }}
          </button>
          <button v-if="supportsFolder" class="ui-button" @click="openExisting">
            {{ t("projects.openExisting") }}
          </button>
          <button class="ui-button" @click="openImport"><Upload class="size-4" />{{ t("projects.importProject") }}</button>
          <button class="ui-button ui-button-primary" @click="showCreate">
            <Plus class="size-4" />{{ t("projects.newProject") }}
          </button>
          <button
            v-if="!isDesktop"
            class="ui-icon-button"
            :title="t('app.settings')"
            :aria-label="t('app.settings')"
            @click="isSettingsOpen = true"
          >
            <Settings class="size-4" />
          </button>
        </div>
      </div>
      <div class="h-12 flex items-center justify-between border-b border-border text-muted-foreground text-xs">
        <div class="flex items-center gap-4">
          <label class="flex items-center gap-2 cursor-pointer"
            ><Checkbox :model-value="allSelected" :disabled="!filtered.length" @update:model-value="toggleAll" />{{
              t("projects.selectAll")
            }}</label
          ><span class="h-4 border-l border-border"></span
          ><button class="flex items-center gap-2 hover:text-foreground" @click="descending = !descending">
            {{ t("projects.modified") }} <ArrowDown class="size-3.5" :class="{ 'rotate-180': !descending }" /></button
          ><button v-if="selected.length" class="text-destructive" @click="removeSelected">
            {{ t("projects.remove") }}
          </button>
        </div>
        <span>{{ t("projects.count", { count: projects.length }) }}</span>
      </div>
      <p v-if="!supportsFolder" role="status" class="mt-4 text-muted-foreground">{{ t("projects.browserStorageNotice") }}</p>
      <p v-if="error" role="alert" class="mt-10 text-destructive">{{ error }}</p>
      <div
        v-else-if="!isLoading && !filtered.length"
        class="min-h-[430px] flex flex-col justify-center items-center text-center -translate-y-4"
      >
        <div
          class="size-12 rounded-md border border-border bg-panel flex items-center justify-center text-muted-foreground mb-6"
        >
          <MessageSquareText class="size-5" />
        </div>
        <h2 class="text-lg font-semibold">
          {{ search.trim() && projects.length ? t("projects.noResults") : t("projects.empty") }}
        </h2>
        <p class="mt-2 mb-6 text-sm text-muted-foreground">
          {{ search.trim() && projects.length ? t("projects.noResultsDescription") : t("projects.emptyDescription") }}
        </p>
        <button class="ui-button ui-button-primary" @click="showCreate">
          <Plus class="size-4" />{{ t("projects.createFirst") }}
        </button>
      </div>
      <div
        v-else
        class="py-6"
        :class="view === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4' : 'flex flex-col'"
      >
        <article
          v-for="project in filtered"
          :key="project.id"
          class="group cursor-pointer border border-border overflow-hidden bg-panel hover:border-tertiary transition-colors"
          :class="view === 'grid' ? 'rounded-lg' : 'flex border-x-0 border-t-0 items-center'"
          @click="open(project.id)"
        >
          <div
            class="relative bg-surface flex justify-center items-center text-muted-foreground"
            :class="view === 'grid' ? 'h-36' : 'w-24 h-16 my-2 rounded-md shrink-0'"
          >
            <Checkbox
              :model-value="selected.includes(project.id)"
              :aria-label="`${t('projects.selectAll')}: ${project.name}`"
              class="absolute top-3 left-3"
              @click.stop
              @update:model-value="checked => toggleProjectSelected(project.id, checked)"
            /><MessageSquareText class="size-6 opacity-60" />
          </div>
          <button
            class="m-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            @click.stop="showBackups(project.id)"
          >
            {{ t("projects.backups") }}
          </button>
          <span class="text-[11px] text-muted-foreground">{{ project.storage === "browser" ? t("projects.browserWorkspace") : t("projects.local") }}</span>
          <button v-if="project.storage === 'browser' && supportsFolder && !isDesktop" class="m-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" @click.stop="migrateProject(project.id)">
            <FolderSync class="inline size-3.5 mr-1" />{{ t("projects.migrateToFolder") }}
          </button>
          <button class="m-2 rounded-sm px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" @click.stop="exportProject(project.id)">
            <Download class="inline size-3.5 mr-1" />{{ t("projects.exportProject") }}
          </button>
          <button class="p-4 text-left min-w-0 flex-1 w-full" @click.stop="open(project.id)">
            <span class="block truncate font-medium">{{ project.name }}</span><span
              class="block mt-2 text-xs text-muted-foreground"
              >{{ t("projects.modified") }} · {{ formatDate(project.updatedAt) }}</span
            >
          </button>
        </article>
      </div>
    </main>
    <Dialog :open="isBackupOpen" @update:open="isBackupOpen = $event"
      ><DialogContent class="sm:max-w-[520px]"
        ><DialogHeader
          ><DialogTitle>{{ t("projects.backups") }}</DialogTitle
          ><DialogDescription>{{ t("projects.confirmRestore") }}</DialogDescription></DialogHeader
        >
        <p v-if="!backupNames.length" class="text-sm text-muted-foreground">{{ t("projects.noBackups") }}</p>
        <ul v-else class="max-h-64 overflow-auto space-y-2">
          <li v-for="name in backupNames" :key="name" class="flex items-center justify-between gap-3 text-sm">
            <span class="break-all">{{ name }}</span><button class="underline" @click="restoreBackup(name)">
              {{ t("projects.restoreBackup") }}
            </button>
          </li>
        </ul></DialogContent
      ></Dialog
    >
    <Dialog :open="fileChooserOpen" @update:open="open => { if (!open) resolveProjectFile(null); }">
      <DialogContent class="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{{ t("projects.chooseProjectFile") }}</DialogTitle>
          <DialogDescription>{{ t("projects.chooseProjectFileDescription") }}</DialogDescription>
        </DialogHeader>
        <div class="max-h-64 overflow-auto space-y-2">
          <button v-for="candidate in fileCandidates" :key="candidate.fileName" type="button" class="w-full rounded-sm border border-border p-3 text-left hover:bg-accent" @click="resolveProjectFile(candidate.fileName)">
            <span class="block font-medium truncate">{{ candidate.projectName }}</span>
            <span class="block text-xs text-muted-foreground">{{ candidate.fileName }}<span v-if="candidate.updatedAt"> · {{ formatDate(candidate.updatedAt) }}</span></span>
          </button>
        </div>
        <DialogFooter><Button type="button" variant="outline" @click="resolveProjectFile(null)">{{ t("app.cancel") }}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog :open="isRemoveOpen" @update:open="isRemoveOpen = $event">
      <DialogContent class="sm:max-w-[520px]">
        <DialogHeader
          ><DialogTitle>{{ t("projects.removeTitle") }}</DialogTitle
          ><DialogDescription>{{ t("projects.removeDescription") }}</DialogDescription></DialogHeader
        >
        <ul class="max-h-44 overflow-auto text-sm space-y-2">
          <li v-for="id in selected" :key="id" class="break-all">
            <strong>{{ projects.find(p => p.id === id)?.name }}</strong><br /><span class="text-muted-foreground">{{
              removeLocations[id]
            }}</span>
          </li>
        </ul>
        <RadioGroup
          :model-value="deleteDiskFiles ? 'files' : 'list'"
          @update:model-value="value => { deleteDiskFiles = value === 'files'; }"
        >
          <label for="remove-list-only" class="flex items-center gap-2 text-sm cursor-pointer">
            <RadioGroupItem id="remove-list-only" value="list" :disabled="selected.some(id => projects.find(project => project.id === id)?.storage === 'browser')" />
            <span>{{ t("projects.listOnly") }}</span>
          </label>
          <label for="remove-delete-files" class="flex items-center gap-2 text-sm cursor-pointer">
            <RadioGroupItem id="remove-delete-files" value="files" />
            <span>{{ t("projects.deleteFiles") }}</span>
          </label>
        </RadioGroup>
        <p v-if="!isDesktop && deleteDiskFiles && selected.length > 1" class="text-sm text-muted-foreground">
          {{ t("projects.deleteOneAtATime") }}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" @click="isRemoveOpen = false">{{ t("app.cancel") }}</Button>
          <Button type="button" variant="destructive" @click="confirmRemove">
            {{ t("projects.remove") }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog :open="isCreateOpen" @update:open="isCreateOpen = $event"
      ><DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[464px]"
        ><DialogHeader
          ><DialogTitle>{{ t("projects.createTitle") }}</DialogTitle
          ><DialogDescription>{{ t("projects.createDescription") }}</DialogDescription></DialogHeader
        >
        <form class="min-w-0" @submit.prevent="create">
          <Label for="project-name">{{ t("projects.name") }}</Label><Input
            id="project-name"
            v-model="name"
            class="mt-2"
            :placeholder="t('projects.placeholder')"
            maxlength="60"
            required
          />
          <ProjectCreationFields v-model:canvas="projectOptions.canvas" v-model:fps="projectOptions.fps" class="mt-4" />
          <RadioGroup v-if="!isDesktop" v-model="storageMode" class="mt-4">
            <label class="flex items-start gap-2 text-sm"><RadioGroupItem value="browser" /><span><strong>{{ t("projects.browserWorkspace") }}</strong><small class="block text-muted-foreground">{{ t("projects.browserWorkspaceDescription") }}</small></span></label>
            <label v-if="supportsFolder" class="mt-3 flex items-start gap-2 text-sm"><RadioGroupItem value="folder" /><span><strong>{{ t("projects.local") }}</strong><small class="block text-muted-foreground">{{ t("projects.localFolderDescription") }}</small></span></label>
          </RadioGroup>
          <p v-if="!isDesktop && supportsFolder && storageMode === 'folder'" class="mt-3 text-xs text-muted-foreground">
            {{ t("projects.browserCreateWarning") }}
          </p>
          <div v-if="isDesktop || storageMode === 'folder'" class="mt-4">
            <Button type="button" variant="outline" @click="selectDirectory">{{ t("projects.selectFolder") }}</Button>
            <span class="mt-2 block break-all text-xs text-muted-foreground">
              {{ desktopDirectory || directory?.name || t("projects.emptyFolder") }}
            </span>
          </div>
          <DialogFooter class="mt-6">
            <Button type="button" variant="outline" @click="isCreateOpen = false">{{ t("app.cancel") }}</Button>
            <Button
              type="submit"
              :disabled="isCreating || !name.trim() || (storageMode === 'folder' && !(isDesktop ? desktopDirectory : directory))"
            >
              {{ t("projects.create") }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
