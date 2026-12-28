<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSplitTextStore } from "@/stores/splitText";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { splitGraphemes } from "@/core/effects";
import type { TextSplitMode } from "@/core/textSplit";
import type { TextDanmu } from "@/types/danmu";

const { t } = useI18n();
const store = useSplitTextStore();
const timeline = useTimelineStore();
const danmu = useDanmuStore();
const mode = ref<TextSplitMode>("character");
const staggerMs = ref("0");
const inheritAnimation = ref(true);
const replaceSource = ref(true);
const error = ref("");

const sourceText = computed(() => {
  const id = store.clipId;
  if (!id) return "";
  const clip = timeline.trackLanes.flatMap((track) => track.clips).find((item) => item.id === id);
  if (!clip || clip.kind !== "resource") return "";
  const resource = danmu.danmus.find((item) => item.id === clip.resourceId);
  const overrideContent = clip.overrides && "content" in clip.overrides ? clip.overrides.content : undefined;
  return resource?.type === "text"
    ? String(overrideContent ?? (resource as TextDanmu).content ?? "")
    : "";
});
const unitCount = computed(() => mode.value === "line"
  ? sourceText.value.split("\n").map((line) => line || " ").length
  : splitGraphemes(sourceText.value).filter((unit) => unit.trim() !== "").length);

watch(() => store.visible, (visible) => {
  if (visible) {
    mode.value = "character";
    staggerMs.value = "0";
    inheritAnimation.value = true;
    replaceSource.value = true;
    error.value = "";
  }
});

const close = () => store.close();
const confirm = () => {
  const parsed = Number(staggerMs.value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    error.value = t("dialogs.splitText.invalidStagger");
    return;
  }
  if (!store.clipId || unitCount.value < 2) {
    error.value = t("dialogs.splitText.unavailable");
    return;
  }
  try {
    timeline.splitTextClipToGroup(store.clipId, {
      mode: mode.value,
      staggerMs: parsed,
      inheritAnimation: inheritAnimation.value,
      replaceSource: replaceSource.value
    });
    close();
  } catch (cause) {
    console.error("Text split failed", cause);
    error.value = t("dialogs.splitText.failed");
  }
};
</script>

<template>
  <Dialog :open="store.visible" @update:open="(open) => !open && close()">
    <DialogContent class="sm:max-w-[460px]">
      <DialogHeader>
        <DialogTitle>{{ t("dialogs.splitText.title") }}</DialogTitle>
        <DialogDescription>{{ t("dialogs.splitText.description") }}</DialogDescription>
      </DialogHeader>
      <div class="space-y-4 py-2">
        <div class="flex items-center justify-between gap-3">
          <span class="text-xs text-muted-foreground">{{ t("dialogs.splitText.mode") }}</span>
          <div class="flex gap-1" role="group" :aria-label="t('dialogs.splitText.mode')">
            <Button type="button" size="sm" :variant="mode === 'character' ? 'default' : 'outline'" @click="mode = 'character'">
              {{ t("dialogs.splitText.character") }}
            </Button>
            <Button type="button" size="sm" :variant="mode === 'line' ? 'default' : 'outline'" @click="mode = 'line'">
              {{ t("dialogs.splitText.line") }}
            </Button>
          </div>
        </div>
        <div class="grid grid-cols-[1fr_auto] items-center gap-3">
          <label for="split-text-stagger" class="text-xs text-muted-foreground">{{ t("dialogs.splitText.stagger") }}</label>
          <Input id="split-text-stagger" v-model="staggerMs" type="number" min="0" step="0.1" class="w-28 font-mono tabular-nums" />
        </div>
        <div class="flex items-center justify-between gap-3">
          <span class="text-xs text-muted-foreground">{{ t("dialogs.splitText.inheritAnimation") }}</span>
          <Switch v-model="inheritAnimation" :aria-label="t('dialogs.splitText.inheritAnimation')" />
        </div>
        <div class="flex items-center justify-between gap-3">
          <span class="text-xs text-muted-foreground">{{ t("dialogs.splitText.replaceSource") }}</span>
          <Switch v-model="replaceSource" :aria-label="t('dialogs.splitText.replaceSource')" />
        </div>
        <div class="rounded-sm border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          {{ t("dialogs.splitText.preview", { n: unitCount }) }}
        </div>
        <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" @click="close">{{ t("common.cancel") }}</Button>
        <Button type="button" :disabled="unitCount < 2" @click="confirm">{{ t("dialogs.splitText.confirm") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
