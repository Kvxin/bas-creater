export interface LocalFontData {
  family: string;
  fullName?: string;
  postscriptName?: string;
  style?: string;
}

export type LocalFontLoadStatus = "loaded" | "unsupported" | "permission-denied" | "error";

export interface LocalFontLoadResult {
  fonts: LocalFontData[];
  status: LocalFontLoadStatus;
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

/** Request local fonts only after an explicit user action and preserve failure semantics for the UI. */
export const loadLocalFonts = async (): Promise<LocalFontLoadResult> => {
  if (localFontCache) return { fonts: localFontCache.map((font) => ({ ...font })), status: "loaded" };
  const queryLocalFonts = getLocalFontWindow()?.queryLocalFonts;
  if (typeof queryLocalFonts !== "function") return { fonts: [], status: "unsupported" };

  try {
    const result = await queryLocalFonts();
    const deduped = new Map<string, LocalFontData>();
    for (const font of result) {
      const family = typeof font.family === "string" ? font.family.trim() : "";
      if (!family || deduped.has(family)) continue;
      deduped.set(family, { ...font, family });
    }
    localFontCache = [...deduped.values()].sort((left, right) => left.family.localeCompare(right.family));
    return { fonts: localFontCache.map((font) => ({ ...font })), status: "loaded" };
  } catch (error) {
    const errorName =
      error && typeof error === "object" && "name" in error && typeof error.name === "string" ? error.name : "";
    return {
      fonts: [],
      status: errorName === "NotAllowedError" || errorName === "SecurityError" ? "permission-denied" : "error"
    };
  }
};

export const clearLocalFontCache = (): void => {
  localFontCache = null;
};
