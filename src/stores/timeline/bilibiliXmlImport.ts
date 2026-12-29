import { MAX_XML_IMPORT_ITEMS, type XmlImportBatch } from "@/core/bilibiliXmlImport";
import { buildXmlTimeline, type XmlPlacement } from "@/core/bilibiliXmlTimeline";
import { i18n } from "@/i18n";
import { useAssetsStore } from "@/stores/assets";
import type { TimelineStoreContext } from "./context";

export const createTimelineXmlImport = (ctx: TimelineStoreContext) => {
  const importBilibiliXml = (batch: XmlImportBatch, options: XmlPlacement & { binId?: string | null }) => {
    const store = useAssetsStore();
    const binId = options.binId ?? null;
    if (ctx.isScopeLocked?.()) throw new Error(i18n.global.t("xmlImport.locked"));
    if (
      !batch.items.length ||
      batch.items.length > MAX_XML_IMPORT_ITEMS ||
      (binId !== null && !store.bins.some(bin => bin.id === binId))
    ) {
      throw new Error(i18n.global.t("xmlImport.failed"));
    }
    const { tracks, assets } = buildXmlTimeline(batch.items, options);
    const first = tracks[0]!.clips[0]!;
    // 全部可能失败的转换、编译和校验已在临时树中完成；只触发一次同步批量追加。
    store.assets.push(...assets.map(asset => ({ ...asset, binId })));
    ctx.tracks.value.push(...tracks);
    ctx.recalculateDuration();
    ctx.setSelectedClip(first.id);
  };
  return { importBilibiliXml };
};
