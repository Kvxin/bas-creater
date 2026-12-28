import { i18n } from "@/i18n";
import { useAppDialogStore } from "@/stores/appDialog";

export const runSplitAction = (action: () => unknown) => {
  try {
    action();
  } catch (error) {
    console.error("[Timeline] Failed to split clip", error);
    void useAppDialogStore().alert(i18n.global.t("menus.splitFailed"));
  }
};
