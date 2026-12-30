import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  DEFAULT_WORKSPACE_LAYOUT,
  sanitizeCreationPreferences,
  sanitizeWorkspaceLayout,
  type EditorCreationPreferences,
  type EditorWorkspaceLayout
} from "@/core/editorPreferences";

const LAYOUT_KEY = "danmakucut-workspace-layout-v1";
const CREATION_KEY = "danmakucut-creation-preferences-v1";

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

export const useEditorPreferencesStore = defineStore("editorPreferences", () => {
  const layout = ref(sanitizeWorkspaceLayout(read(LAYOUT_KEY)));
  const creation = ref(sanitizeCreationPreferences(read(CREATION_KEY)));
  const unsaved = ref(new Set<string>());
  const hasStorageError = computed(() => unsaved.value.size > 0);
  const projectDefaults = computed(() => ({ canvas: { ...creation.value.defaultCanvas }, fps: creation.value.defaultFps }));

  function persist(key: string, value: EditorCreationPreferences | EditorWorkspaceLayout) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      unsaved.value.delete(key);
    } catch {
      // Retain the current session even when storage is blocked or full.
      unsaved.value.add(key);
    }
  }

  function updateLayout(patch: Partial<EditorWorkspaceLayout>) {
    layout.value = sanitizeWorkspaceLayout({ ...layout.value, ...patch });
    persist(LAYOUT_KEY, layout.value);
  }

  function resetLayout() {
    updateLayout({ ...DEFAULT_WORKSPACE_LAYOUT, expandedHeight: undefined });
  }

  function updateCreation(patch: Partial<EditorCreationPreferences>) {
    creation.value = sanitizeCreationPreferences({ ...creation.value, ...patch });
    persist(CREATION_KEY, creation.value);
  }

  return { layout, creation, projectDefaults, hasStorageError, updateLayout, resetLayout, updateCreation };
});
