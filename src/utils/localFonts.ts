export interface LocalFontData {
  family: string;
  fullName?: string;
  postscriptName?: string;
  style?: string;
}

interface LocalFontAccessWindow extends Window {
  queryLocalFonts?: () => Promise<readonly LocalFontData[]>;
}

let localFontCache: LocalFontData[] | null = null;

const getLocalFontWindow = (): LocalFontAccessWindow | null => {
  if (typeof window === "undefined") return null;
  return window as LocalFontAccessWindow;
};

export const isLocalFontAccessSupported = (): boolean => {
  const localFontWindow = getLocalFontWindow();
  return typeof localFontWindow?.queryLocalFonts === "function";
};

/** Request local fonts only after an explicit user action. */
export const loadLocalFonts = async (): Promise<LocalFontData[]> => {
  if (localFontCache) return localFontCache.map((font) => ({ ...font }));
  const queryLocalFonts = getLocalFontWindow()?.queryLocalFonts;
  if (typeof queryLocalFonts !== "function") return [];

  try {
    const result = await queryLocalFonts();
    const deduped = new Map<string, LocalFontData>();
    for (const font of result) {
      const family = typeof font.family === "string" ? font.family.trim() : "";
      if (!family || deduped.has(family)) continue;
      deduped.set(family, { ...font, family });
    }
    localFontCache = [...deduped.values()].sort((left, right) => left.family.localeCompare(right.family));
  } catch {
    localFontCache = [];
  }
  return localFontCache.map((font) => ({ ...font }));
};

export const clearLocalFontCache = (): void => {
  localFontCache = null;
};
