import { ref } from "vue";
import { defineStore } from "pinia";

export type AppDialogKind = "alert" | "confirm";

export interface AppDialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface PendingAppDialog {
  kind: AppDialogKind;
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive: boolean;
  resolve: (accepted: boolean) => void;
}

/**
 * 全局应用内提示/确认对话框队列，用于替代阻塞式 `window.alert` / `window.confirm`。
 */
export const useAppDialogStore = defineStore("appDialog", () => {
  const current = ref<PendingAppDialog | null>(null);
  const queue: PendingAppDialog[] = [];

  const shiftNext = () => {
    current.value = queue.shift() ?? null;
  };

  const enqueue = (
    kind: AppDialogKind,
    message: string,
    options: AppDialogOptions = {}
  ): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const entry: PendingAppDialog = {
        kind,
        message,
        title: options.title,
        confirmLabel: options.confirmLabel,
        cancelLabel: options.cancelLabel,
        destructive: Boolean(options.destructive),
        resolve
      };
      if (!current.value) {
        current.value = entry;
      } else {
        queue.push(entry);
      }
    });

  const alert = async (message: string, options?: AppDialogOptions): Promise<void> => {
    await enqueue("alert", message, options);
  };

  const confirm = (message: string, options?: AppDialogOptions): Promise<boolean> =>
    enqueue("confirm", message, options);

  const settle = (accepted: boolean) => {
    const active = current.value;
    if (!active) return;
    current.value = null;
    active.resolve(accepted);
    shiftNext();
  };

  return {
    current,
    alert,
    confirm,
    settle
  };
});
