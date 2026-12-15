<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useAppDialogStore } from "@/stores/appDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";

const appDialog = useAppDialogStore();
const { t } = useI18n();

const open = computed({
  get: () => appDialog.current !== null,
  set: (value: boolean) => {
    if (!value) appDialog.settle(false);
  }
});

const titleText = computed(() => {
  if (!appDialog.current) return "";
  if (appDialog.current.title) return appDialog.current.title;
  return appDialog.current.kind === "confirm" ? t("app.confirmTitle") : t("app.noticeTitle");
});

const confirmText = computed(() => {
  if (!appDialog.current) return "";
  if (appDialog.current.confirmLabel) return appDialog.current.confirmLabel;
  return appDialog.current.kind === "confirm" ? t("app.confirm") : t("common.close");
});

const cancelText = computed(() => appDialog.current?.cancelLabel ?? t("app.cancel"));
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent v-if="appDialog.current" class="sm:max-w-[440px]" data-ui="app-dialog">
      <DialogHeader>
        <DialogTitle>{{ titleText }}</DialogTitle>
        <DialogDescription class="whitespace-pre-line break-words text-foreground/90">
          {{ appDialog.current.message }}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button
          v-if="appDialog.current.kind === 'confirm'"
          type="button"
          variant="outline"
          data-ui="app-dialog-cancel"
          @click="appDialog.settle(false)"
        >
          {{ cancelText }}
        </Button>
        <Button
          type="button"
          :variant="appDialog.current.destructive ? 'destructive' : 'default'"
          data-ui="app-dialog-confirm"
          @click="appDialog.settle(true)"
        >
          {{ confirmText }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
