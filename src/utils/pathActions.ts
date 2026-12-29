import { MAX_SVG_IMPORT_PATHS } from "@/core/svgPath";
import { i18n } from "@/i18n";
import { useAppDialogStore } from "@/stores/appDialog";
import { useTimelineStore } from "@/stores/timeline";

export async function confirmPathEdit(ids: readonly string[]) {
  const store = useTimelineStore();
  const dialog = useAppDialogStore();
  const { t } = i18n.global;
  const targets = [...ids];
  const split = targets.length === 1;
  if (!targets.length || !(split ? store.canSplitPathClip(targets[0]!) : store.canMergePathClips(targets))) return;
  const accepted = await dialog.confirm(t(split ? "menus.splitPathsHint" : "menus.mergePathsHint"), {
    confirmLabel: t(split ? "menus.splitPaths" : "menus.mergePaths")
  });
  if (!accepted) return;
  const result = split ? store.splitPathClipSubpaths(targets[0]!) : store.mergeSelectedPathClips(targets);
  if (result.ok) return;
  if (result.reason === "limit") {
    await dialog.alert(t("menus.pathLimit", { count: result.count, max: MAX_SVG_IMPORT_PATHS }));
  } else {
    await dialog.alert(t(result.reason === "parent" ? "menus.pathParentMissing" : "menus.pathOperationFailed"));
  }
}
