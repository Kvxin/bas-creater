import type { AnyDanmu, ButtonDanmu, PathDanmu, TextDanmu } from "@/types/danmu";
import type { ProjectAsset, ProjectBin } from "@/types/storage";
import { BAS_DEFAULT_TEXT, normalizeColor, resolveDanmuDefaults } from "@/core/danmuDefaults";
import { normalizeBasFontFamily } from "@/core/fontFamily";
import { computeAutoPathViewBox, parseViewBox } from "@/core/svgPath";

type Bins = readonly ProjectBin[] | ReadonlyMap<string, ProjectBin>;

// Root is virtual. Only the UI knows its translated name.
export function buildBinBreadcrumbs(bins: Bins, currentBinId: string | null): ProjectBin[] {
  const index = "get" in bins ? bins : new Map(bins.map(bin => [bin.id, bin]));
  const path: ProjectBin[] = [];
  const seen = new Set<string>();
  let id = currentBinId;
  while (id !== null && !seen.has(id)) {
    const bin = index.get(id);
    if (!bin) break;
    seen.add(id);
    path.push(bin);
    id = bin.parentId;
  }
  return path.reverse();
}

export function formatAssetBinPath(binId: string | null, bins: Bins) {
  return buildBinBreadcrumbs(bins, binId).map(bin => bin.name).join(" / ");
}

export function indexBinContents(bins: readonly ProjectBin[], assets: readonly Pick<ProjectAsset, "binId">[]) {
  const children = new Map<string | null, string[]>();
  const counts = new Map<string | null, number>();
  for (const bin of bins) {
    const siblings = children.get(bin.parentId) ?? [];
    siblings.push(bin.id);
    children.set(bin.parentId, siblings);
  }
  for (const { binId } of assets) counts.set(binId, (counts.get(binId) ?? 0) + 1);
  return { children, counts };
}

export function countBinItemsRecursive(
  binId: string | null, bins: readonly ProjectBin[], assets: readonly Pick<ProjectAsset, "binId">[],
  { children, counts } = indexBinContents(bins, assets)
) {
  const pending = [binId];
  const seen = new Set<string | null>();
  let total = 0;
  while (pending.length) {
    const id = pending.pop() ?? null;
    if (seen.has(id)) continue;
    seen.add(id);
    total += counts.get(id) ?? 0;
    for (const child of children.get(id) ?? []) pending.push(child);
  }
  return total;
}

export function matchesResourceQuery(
  item: AnyDanmu | { type: "audio-file"; name: string }, query: string, defaultName = ""
) {
  const needle = query.trim().toLowerCase();
  const body = item.type === "text" ? item.content : item.type === "button" ? item.text : "";
  return !needle || [item.name, defaultName, body ?? BAS_DEFAULT_TEXT].some(value => value?.toLowerCase().includes(needle));
}

const alpha = (value?: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value!)) : 1;
const hex = (value: unknown) => `#${((normalizeColor(value) ?? 0) & 0xffffff).toString(16).padStart(6, "0")}`;
const rgba = (value: unknown, opacity?: number) => {
  const rgb = normalizeColor(value) ?? 0;
  return `rgba(${(rgb >> 16) & 255}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${alpha(opacity)})`;
};

export function resolvePathThumbnailProps(path: PathDanmu, size = 80) {
  const p = resolveDanmuDefaults(path);
  const d = p.d ?? "";
  const border = Math.max(0, p.borderWidth ?? 0);
  const explicit = parseViewBox(p.viewBox, true);
  const fitted = !explicit && d.trim() ? computeAutoPathViewBox(d, border) : null;
  const box = explicit ?? parseViewBox(fitted?.viewBox) ?? [0, 0, 100, 100];
  const pixel = Math.max(box[2], box[3]) / size;
  return {
    viewBox: box.join(" "),
    // Auto-fit rescales both coordinates and the viewBox for sub-unit paths.
    d: fitted?.d ?? d,
    fill: hex(p.fillColor), fillOpacity: alpha(p.fillAlpha), opacity: alpha(p.opacity),
    stroke: hex(p.borderColor), strokeOpacity: alpha(p.borderAlpha),
    strokeWidth: border > 0 ? Math.max(pixel, Math.min(border * (fitted?.scaleFactor ?? 1), pixel * size / 8)) : 0
  };
}

const summary = (text?: string) => (text ?? BAS_DEFAULT_TEXT).split(/\r\n?|\n/, 2).join("\n");

export function resolveTextThumbnailStyle(text: TextDanmu) {
  const p = resolveDanmuDefaults(text);
  return {
    label: summary(p.content),
    style: {
      color: hex(p.color), opacity: alpha(p.opacity), fontFamily: normalizeBasFontFamily(p.fontFamily),
      fontWeight: p.bold ? 700 : 400,
      WebkitTextStroke: `${Math.min(2, Math.max(0, p.strokeWidth ?? 0))}px ${hex(p.strokeColor)}`,
      textShadow: p.textShadow ? "0 1px 2px var(--thumbnail-shadow)" : "none"
    }
  };
}

export function resolveButtonThumbnailStyle(button: ButtonDanmu) {
  const p = resolveDanmuDefaults(button);
  return {
    label: summary(p.text),
    style: {
      color: rgba(p.textColor, p.textAlpha), backgroundColor: rgba(p.fillColor, p.fillAlpha), opacity: alpha(p.opacity)
    }
  };
}
