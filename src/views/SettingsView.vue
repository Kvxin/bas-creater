<script setup lang="ts">
import { ref } from "vue";
import { ArrowLeft, ExternalLink, Github, Keyboard, Languages, Monitor, Moon, PanelsTopLeft, RotateCcw, Sun } from "lucide-vue-next";
import ShortcutsDialog from "@/components/dialogs/ShortcutsDialog.vue";
import { useI18n } from "vue-i18n";
import { SUPPORTED_LOCALES } from "@/i18n";
import { openExternalUrl } from "@/utils/desktop";
import AppUpdatePanel from "@/components/AppUpdatePanel.vue";
import PreferenceNumber from "@/components/PreferenceNumber.vue";
import ProjectCreationFields from "@/components/ProjectCreationFields.vue";
import { Button } from "@/components/ui/button";
import { MIN_CLIP_PREFERENCE_MS, MAX_CLIP_PREFERENCE_MS } from "@/core/editorPreferences";
import { useEditorPreferencesStore } from "@/stores/editorPreferences";
import { useWindowPreferencesStore } from "@/stores/windowPreferences";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const isDark = defineModel<boolean>("isDark", { required: true });
defineEmits<{ close: [] }>();
const { t, locale } = useI18n();
const repositoryUrl = "https://github.com/Kvxin/bas-creater";
const windowPreferences = useWindowPreferencesStore();
const preferences = useEditorPreferencesStore();
const shortcutsOpen = ref(false);
</script>

<template>
  <main class="flex-1 min-h-0 overflow-y-auto bg-workspace" data-ui="settings-page">
    <div class="mx-auto max-w-3xl px-6 py-8 sm:px-10 sm:py-12">
      <button
        type="button"
        class="mb-8 flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors"
        @click="$emit('close')"
      >
        <ArrowLeft class="size-4" /> {{ t("app.backToEditor") }}
      </button>
      <div class="mb-8">
        <p class="mb-2 text-xs font-medium text-muted-foreground">DanmakuCut</p>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-2xl font-semibold tracking-tight">{{ t("app.settings") }}</h2>
          <Button type="button" variant="outline" data-ui="open-shortcuts" @click="shortcutsOpen = true">
            <Keyboard />{{ t("commands.shortcuts") }}
          </Button>
        </div>
        <ShortcutsDialog v-model:open="shortcutsOpen" />
        <p class="mt-2 text-sm text-muted-foreground">{{ t("app.settingsDescription") }}</p>
      </div>

      <section class="panel workbench-panel p-5 sm:p-6">
        <div class="mb-5 flex items-center gap-3">
          <div class="flex size-8 items-center justify-center rounded-sm bg-surface text-muted-foreground">
            <Monitor class="size-4" />
          </div>
          <div>
            <h3 class="font-medium">{{ t("app.appearance") }}</h3>
            <p class="text-xs text-muted-foreground">{{ t("app.appearanceDescription") }}</p>
          </div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-4 border-t border-border py-4">
          <div>
            <p class="font-medium">{{ t("app.theme") }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ t("app.themeDescription") }}</p>
          </div>
          <div class="flex rounded-md border border-border bg-input p-1" role="group" :aria-label="t('app.theme')">
            <button
              type="button"
              class="flex items-center gap-2 h-7 rounded-sm px-3 text-xs transition-colors"
              :class="!isDark ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'"
              :aria-pressed="!isDark"
              @click="isDark = false"
            >
              <Sun class="size-4" />{{ t("app.lightTheme") }}
            </button>
            <button
              type="button"
              class="flex items-center gap-2 h-7 rounded-sm px-3 text-xs transition-colors"
              :class="isDark ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'"
              :aria-pressed="isDark"
              @click="isDark = true"
            >
              <Moon class="size-4" />{{ t("app.darkTheme") }}
            </button>
          </div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
          <div class="flex items-start gap-3">
            <Languages class="mt-0.5 size-4 text-muted-foreground" />
            <div>
              <label for="settings-language" class="font-medium">{{ t("app.language") }}</label>
              <p class="mt-1 text-xs text-muted-foreground">{{ t("app.languageDescription") }}</p>
            </div>
          </div>
          <Select
            :model-value="String(locale)"
            @update:model-value="value => { if (typeof value === 'string') locale = value; }"
          >
            <SelectTrigger id="settings-language" class="w-auto min-w-36" :aria-label="t('app.language')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="item in SUPPORTED_LOCALES" :key="item.value" :value="item.value">
                {{ item.label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div
          v-if="windowPreferences.isLinux"
          class="mt-4 flex items-center justify-between gap-4 border-t border-border pt-4"
        >
          <div>
            <label for="app-window-controls" class="font-medium">{{ t("app.useAppWindowControls") }}</label>
            <p class="mt-1 text-xs text-muted-foreground">{{ t("app.windowControlsDescription") }}</p>
            <p v-if="windowPreferences.hasError" role="alert" class="mt-1 text-xs text-destructive">
              {{ t("app.windowControlsFailed") }}
            </p>
          </div>
          <Switch
            id="app-window-controls"
            :model-value="windowPreferences.hasCustomControls"
            :disabled="windowPreferences.isSaving"
            @update:model-value="windowPreferences.setCustomControls"
          />
        </div>
      </section>

      <section class="panel workbench-panel mt-4 p-5 sm:p-6" data-ui="editor-preferences">
        <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="flex size-8 items-center justify-center rounded-sm bg-surface text-muted-foreground">
              <PanelsTopLeft class="size-4" />
            </div>
            <h3 class="font-medium">{{ t("app.editorPreferences") }}</h3>
          </div>
          <Button variant="outline" data-ui="reset-layout" @click="preferences.resetLayout">
            <RotateCcw /> {{ t("app.resetLayout") }}
          </Button>
        </div>
        <ProjectCreationFields
          class="border-t border-border py-4"
          :canvas="preferences.creation.defaultCanvas" :fps="preferences.creation.defaultFps"
          @update:canvas="preferences.updateCreation({ defaultCanvas: $event })"
          @update:fps="preferences.updateCreation({ defaultFps: $event })"
        />
        <div class="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
          <div class="min-w-0 space-y-2">
            <label class="block text-sm font-medium" for="default-duration">{{ t("app.defaultDuration") }}</label>
            <PreferenceNumber
              id="default-duration" :min="MIN_CLIP_PREFERENCE_MS" :max="MAX_CLIP_PREFERENCE_MS"
              :model-value="preferences.creation.defaultClipDurationMs"
              @update:model-value="preferences.updateCreation({ defaultClipDurationMs: $event })"
            />
          </div>
          <div class="min-w-0 space-y-2">
            <label class="block text-sm font-medium" for="font-size-unit">{{ t("app.fontSizeUnit") }}</label>
            <Select
              :model-value="preferences.creation.defaultFontSizeUnit"
              @update:model-value="unit => {
                if (unit === 'px' || unit === 'percent') preferences.updateCreation({ defaultFontSizeUnit: unit });
              }"
            >
              <SelectTrigger id="font-size-unit" data-ui="font-size-unit"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="px">{{ t("app.fixedSize") }}</SelectItem>
                <SelectItem value="percent">{{ t("app.relativeSize") }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <p v-if="preferences.hasStorageError" role="status" class="mt-3 text-xs text-caution">
          {{ t("app.preferencesStorageError") }}
        </p>
      </section>

      <AppUpdatePanel class="panel workbench-panel mt-4 p-5 sm:p-6" />

      <section class="panel workbench-panel mt-4 p-5 sm:p-6">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="flex items-center gap-3">
            <div class="flex size-8 items-center justify-center rounded-sm bg-surface"><Github class="size-4" /></div>
            <div>
              <h3 class="font-medium">{{ t("app.about") }}</h3>
              <p class="text-xs text-muted-foreground">{{ t("app.aboutDescription") }}</p>
            </div>
          </div>
          <a
            :href="repositoryUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="ui-button"
            @click.prevent="openExternalUrl(repositoryUrl)"
            >GitHub <ExternalLink class="size-3.5"
          /></a>
        </div>
      </section>
    </div>
  </main>
</template>
