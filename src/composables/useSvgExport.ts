import { parseSvgPathCommands, serializePathDanmuToSvg } from "@/core/svgPath";
import { i18n } from "@/i18n";
import { useAppDialogStore } from "@/stores/appDialog";
import type { PathDanmu } from "@/types/danmu";
import { saveTextFile } from "@/utils/desktop";
import { getDefaultName, getItemName } from "@/utils/resourceUtils";

const svgFileName = (path: PathDanmu) => {
  const name = getItemName(path).trim().replace(/\.svg$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
  const stem = Array.from(name).slice(0, 60).join("").replace(/[. ]+$/, "") || getDefaultName(path);
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem);
  return `${reserved ? "_" : ""}${stem}.svg`;
};

export const useSvgExport = () => {
  const dialog = useAppDialogStore();
  return async (path: PathDanmu) => {
    if (!parseSvgPathCommands(path.d ?? "").length) {
      await dialog.alert(i18n.global.t("resources.svgExportEmpty"));
      return;
    }
    try {
      await saveTextFile({
        fileName: svgFileName(path),
        content: serializePathDanmuToSvg(path),
        mimeType: "image/svg+xml;charset=utf-8",
        filters: [{ name: i18n.global.t("resources.svgFile"), extensions: ["svg"] }]
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await dialog.alert(i18n.global.t("resources.svgExportFailed", { message }));
    }
  };
};
