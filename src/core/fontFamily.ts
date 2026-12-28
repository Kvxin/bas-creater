import type { AnyDanmu, TextDanmu } from "@/types/danmu";
import type { TimelineTrack } from "@/types/timeline";
import { visitTimelineClips } from "@/core/timelineGroups";

/** A BAS-safe, cross-platform font family preset. */
export interface BasFontPreset {
  value: string;
  category: "sans" | "serif" | "mono" | "display";
  labelKey:
    | "properties.style.fontPicker.preset.simHei"
    | "properties.style.fontPicker.preset.microsoftYaHei"
    | "properties.style.fontPicker.preset.pingFang"
    | "properties.style.fontPicker.preset.notoSans"
    | "properties.style.fontPicker.preset.songti"
    | "properties.style.fontPicker.preset.kaiti"
    | "properties.style.fontPicker.preset.fangsong"
    | "properties.style.fontPicker.preset.youYuan"
    | "properties.style.fontPicker.preset.monospace"
    | "properties.style.fontPicker.preset.impact";
}

/** A normalized family and the number of project resources or overrides using it. */
export interface ProjectFontFamily {
  value: string;
  count: number;
}

/**
 * Common font stacks that are safe to store in BAS.
 * Values intentionally omit whitespace after commas because bas.js splits the list
 * without trimming each fallback family before it builds CSS.
 */
export const BAS_FONT_PRESETS: readonly BasFontPreset[] = [
  { value: "SimHei", category: "sans", labelKey: "properties.style.fontPicker.preset.simHei" },
  {
    value: "Microsoft YaHei",
    category: "sans",
    labelKey: "properties.style.fontPicker.preset.microsoftYaHei"
  },
  {
    value: "PingFang SC,Microsoft YaHei",
    category: "sans",
    labelKey: "properties.style.fontPicker.preset.pingFang"
  },
  {
    value: "Noto Sans SC,Microsoft YaHei",
    category: "sans",
    labelKey: "properties.style.fontPicker.preset.notoSans"
  },
  { value: "Songti SC,SimSun", category: "serif", labelKey: "properties.style.fontPicker.preset.songti" },
  { value: "STKaiti,KaiTi", category: "serif", labelKey: "properties.style.fontPicker.preset.kaiti" },
  { value: "STFangsong,FangSong", category: "serif", labelKey: "properties.style.fontPicker.preset.fangsong" },
  {
    value: "YouYuan,Hiragino Maru Gothic ProN",
    category: "sans",
    labelKey: "properties.style.fontPicker.preset.youYuan"
  },
  {
    value: "Consolas,Menlo,monospace",
    category: "mono",
    labelKey: "properties.style.fontPicker.preset.monospace"
  },
  { value: "Impact,Arial Black", category: "display", labelKey: "properties.style.fontPicker.preset.impact" }
] as const;

const BAS_REMOVED_FONT_CHARACTERS = /[&<>"'\\/:;]/g;

/**
 * Normalize a user-entered CSS font stack to the string accepted by BAS.
 * Empty segments and characters removed by bas.js htmlEncode are discarded.
 */
export const normalizeBasFontFamily = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;

  const families = raw
    .split(",")
    .map((family) =>
      family
        .replace(BAS_REMOVED_FONT_CHARACTERS, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);

  return families.length > 0 ? families.join(",") : undefined;
};

/** Normalize a font-family search term with the same comma/whitespace rules as stored BAS stacks. */
export const normalizeFontFamilySearchQuery = (raw: unknown): string => {
  if (typeof raw !== "string") return "";
  return (normalizeBasFontFamily(raw) ?? raw.replace(/\s+/g, " ").trim()).toLocaleLowerCase();
};

/** Match a search term against a stored stack and an already-localized display label. */
export const matchesFontFamilySearchQuery = (
  value: string,
  query: string,
  displayLabel?: string
): boolean => {
  const normalizedQuery = normalizeFontFamilySearchQuery(query);
  if (!normalizedQuery) return true;
  const normalizedValue = normalizeFontFamilySearchQuery(value);
  const normalizedLabel = normalizeFontFamilySearchQuery(displayLabel ?? "");
  return normalizedValue.includes(normalizedQuery) || normalizedLabel.includes(normalizedQuery);
};

const addFontFamily = (counts: Map<string, number>, raw: unknown) => {
  const normalized = normalizeBasFontFamily(raw);
  if (!normalized) return;
  counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
};

/** Collect normalized text font stacks from resource masters and clip overrides. */
export const collectProjectFontFamilies = (
  resources: readonly AnyDanmu[],
  tracks: readonly TimelineTrack[]
): ProjectFontFamily[] => {
  const counts = new Map<string, number>();
  for (const resource of resources) {
    if (resource.type === "text") addFontFamily(counts, resource.fontFamily);
  }

  visitTimelineClips([...tracks], (clip) => {
    if (clip.kind !== "resource") return;
    const overrides = clip.overrides as Partial<TextDanmu> | undefined;
    if (overrides?.fontFamily !== undefined) addFontFamily(counts, overrides.fontFamily);
  });

  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));
};
