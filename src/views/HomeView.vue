<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import VideoEditorLayout from "@/components/editor/EditorLayout.vue";
import ProjectsView from "@/views/ProjectsView.vue";
import { useEditorPreferencesStore } from "@/stores/editorPreferences";
import {
  createMemorySandboxProject,
  discardMemorySandboxProject,
  hasMemorySandboxSession
} from "@/services/storage/projectStorage";

const { t } = useI18n();
const activeProjectId = ref<string | null>(null);

const shouldAutoOpenSandbox = () => {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  const flag = new URLSearchParams(window.location.search).get("sandbox");
  return flag === "1" || flag === "true";
};

if (shouldAutoOpenSandbox()) {
  const project = createMemorySandboxProject(
    t("projects.sandboxProjectName"),
    t("timeline.defaultTrackName", { n: 1 }),
    useEditorPreferencesStore().projectDefaults
  );
  activeProjectId.value = project.id;
}

const handleCloseProject = () => {
  if (activeProjectId.value && hasMemorySandboxSession(activeProjectId.value)) {
    discardMemorySandboxProject(activeProjectId.value);
  }
  activeProjectId.value = null;
};
</script>

<template>
  <VideoEditorLayout
    v-if="activeProjectId"
    :key="activeProjectId"
    :project-id="activeProjectId"
    @close="handleCloseProject"
  />
  <ProjectsView v-else @open="activeProjectId = $event" />
</template>
