/**
 * .srt 字幕与 .lrc 歌词纯领域解析模块：
 * - 严格遵守 src/core 纯度边界（零 Vue / Pinia / i18n / DOM / Tauri 依赖）；
 * - 支持 BOM 自动识别、严格 UTF-8 探测及 GBK / Shift_JIS / UTF-16 手动切换；
 * - 剥离常见 HTML 行内标签与 BAS 禁用的 C0/C1 控制字符；
 * - 保留原始时间戳（不自动顺延推歪双语卡点），.lrc 同时间戳双语行默认合并为多行文本，空时间戳行作为上一句结束点。
 */

export const MAX_SUBTITLE_IMPORT_CUES = 300;
export const LARGE_SUBTITLE_WARNING_THRESHOLD = 100;
export const DEFAULT_LRC_LAST_CUE_DURATION_MS = 3000;

export type SubtitleFormat = "srt" | "lrc";
export type SubtitleEncoding = "auto" | "utf-8" | "gbk" | "shift_jis" | "utf-16le" | "utf-16be";
export type ConcreteSubtitleEncoding = Exclude<SubtitleEncoding, "auto">;

export interface SubtitleCue {
  startTimeMs: number;
  durationMs: number;
  text: string;
}

export type SubtitleImportWarningCode =
  | "encodingFallback"
  | "htmlStripped"
  | "skippedCues"
  | "overlaps"
  | "largeCueCount"
  | "truncatedCues";

export interface SubtitleImportWarning {
  code: SubtitleImportWarningCode;
  params?: Record<string, string | number>;
}

export interface DecodedSubtitleBytes {
  text: string;
  detectedEncoding: ConcreteSubtitleEncoding;
  usedFallback: boolean;
}

export interface SubtitleParseResult {
  format: SubtitleFormat;
  cues: SubtitleCue[];
  totalDurationMs: number;
  overlapCount: number;
  detectedEncoding?: ConcreteSubtitleEncoding;
  warnings: SubtitleImportWarning[];
}

const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

const decodeWithLabel = (bytes: Uint8Array, label: ConcreteSubtitleEncoding, fatal = false): string => {
  const decoder = new TextDecoder(label, { fatal });
  return stripBom(decoder.decode(bytes));
};

export const decodeSubtitleBytes = (
  bytes: Uint8Array,
  encoding: SubtitleEncoding = "auto"
): DecodedSubtitleBytes => {
  if (encoding !== "auto") {
    try {
      return {
        text: decodeWithLabel(bytes, encoding, false),
        detectedEncoding: encoding,
        usedFallback: false
      };
    } catch {
      return {
        text: decodeWithLabel(bytes, "utf-8", false),
        detectedEncoding: "utf-8",
        usedFallback: true
      };
    }
  }

  // 1. BOM 精确探测
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: decodeWithLabel(bytes.subarray(3), "utf-8", false),
      detectedEncoding: "utf-8",
      usedFallback: false
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: decodeWithLabel(bytes.subarray(2), "utf-16le", false),
      detectedEncoding: "utf-16le",
      usedFallback: false
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: decodeWithLabel(bytes.subarray(2), "utf-16be", false),
      detectedEncoding: "utf-16be",
      usedFallback: false
    };
  }

  // 2. 严格 UTF-8 探测
  try {
    return {
      text: decodeWithLabel(bytes, "utf-8", true),
      detectedEncoding: "utf-8",
      usedFallback: false
    };
  } catch {
    // 3. 非 UTF-8 字节回退 GBK（供中日文创作者预览并在界面切换 GBK / Shift_JIS）
    try {
      return {
        text: decodeWithLabel(bytes, "gbk", false),
        detectedEncoding: "gbk",
        usedFallback: true
      };
    } catch {
      return {
        text: decodeWithLabel(bytes, "utf-8", false),
        detectedEncoding: "utf-8",
        usedFallback: true
      };
    }
  }
};

const HTML_BR_RE = /<br\s*\/?>/gi;
const INLINE_HTML_TAG_RE = /<\/?(?:i|b|u|s|font|span|ruby|rt|rp)\b[^>]*>/gi;
const UNSUPPORTED_BAS_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export const sanitizeSubtitleText = (raw: string): { text: string; strippedHtml: boolean } => {
  let text = stripBom(raw).replace(/\r\n?/g, "\n");
  let strippedHtml = false;

  if (HTML_BR_RE.test(text)) {
    strippedHtml = true;
    text = text.replace(HTML_BR_RE, "\n");
  }
  HTML_BR_RE.lastIndex = 0;

  if (INLINE_HTML_TAG_RE.test(text)) {
    strippedHtml = true;
    text = text.replace(INLINE_HTML_TAG_RE, "");
  }
  INLINE_HTML_TAG_RE.lastIndex = 0;

  text = text.replace(UNSUPPORTED_BAS_CONTROL_RE, "");
  const cleanedLines = text.split("\n").map(line => line.trim());
  while (cleanedLines.length > 0 && cleanedLines[0] === "") cleanedLines.shift();
  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === "") cleanedLines.pop();
  return {
    text: cleanedLines.join("\n"),
    strippedHtml
  };
};

const finalizeSubtitleResult = (
  format: SubtitleFormat,
  rawCues: SubtitleCue[],
  baseWarnings: SubtitleImportWarning[],
  detectedEncoding?: ConcreteSubtitleEncoding
): SubtitleParseResult => {
  const warnings = [...baseWarnings];
  let cues = rawCues;

  if (cues.length > MAX_SUBTITLE_IMPORT_CUES) {
    warnings.push({
      code: "truncatedCues",
      params: { max: MAX_SUBTITLE_IMPORT_CUES, total: cues.length }
    });
    cues = cues.slice(0, MAX_SUBTITLE_IMPORT_CUES);
  }

  if (cues.length > LARGE_SUBTITLE_WARNING_THRESHOLD) {
    warnings.push({
      code: "largeCueCount",
      params: { count: cues.length }
    });
  }

  let overlapCount = 0;
  let maxEnd = 0;
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i]!;
    if (i > 0 && cue.startTimeMs < maxEnd) {
      overlapCount += 1;
    }
    maxEnd = Math.max(maxEnd, cue.startTimeMs + cue.durationMs);
  }
  if (overlapCount > 0) {
    warnings.push({
      code: "overlaps",
      params: { count: overlapCount }
    });
  }

  return {
    format,
    cues,
    totalDurationMs: maxEnd,
    overlapCount,
    ...(detectedEncoding ? { detectedEncoding } : {}),
    warnings
  };
};

const SRT_TIMECODE_RE =
  /^\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/;

const toMs = (hh: string, mm: string, ss: string, frac: string): number => {
  const h = Number(hh);
  const m = Number(mm);
  const s = Number(ss);
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  return ((h * 60 + m) * 60 + s) * 1000 + ms;
};

export const parseSrt = (rawText: string): SubtitleParseResult => {
  const normalized = stripBom(rawText).replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return { format: "srt", cues: [], totalDurationMs: 0, overlapCount: 0, warnings: [] };
  }

  const blocks = normalized.split(/\n\s*\n/);
  const indexedCues: Array<{ cue: SubtitleCue; order: number }> = [];
  let htmlStrippedCount = 0;
  let skippedCount = 0;

  for (let b = 0; b < blocks.length; b += 1) {
    const lines = blocks[b]!.split("\n");
    let timeLineIndex = -1;
    let match: RegExpMatchArray | null = null;
    for (let i = 0; i < Math.min(lines.length, 3); i += 1) {
      const m = lines[i]!.match(SRT_TIMECODE_RE);
      if (m) {
        timeLineIndex = i;
        match = m;
        break;
      }
    }
    if (!match || timeLineIndex === -1) {
      if (blocks[b]!.trim()) skippedCount += 1;
      continue;
    }

    const startMs = toMs(match[1]!, match[2]!, match[3]!, match[4]!);
    const endMs = toMs(match[5]!, match[6]!, match[7]!, match[8]!);
    const durationMs = endMs - startMs;
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
      skippedCount += 1;
      continue;
    }

    const payload = lines.slice(timeLineIndex + 1).join("\n");
    const { text, strippedHtml } = sanitizeSubtitleText(payload);
    if (strippedHtml) htmlStrippedCount += 1;
    if (!text) {
      skippedCount += 1;
      continue;
    }

    indexedCues.push({
      cue: {
        startTimeMs: Math.max(0, startMs),
        durationMs,
        text
      },
      order: indexedCues.length
    });
  }

  indexedCues.sort((a, b) => a.cue.startTimeMs - b.cue.startTimeMs || a.order - b.order);

  const warnings: SubtitleImportWarning[] = [];
  if (htmlStrippedCount > 0) {
    warnings.push({ code: "htmlStripped", params: { count: htmlStrippedCount } });
  }
  if (skippedCount > 0) {
    warnings.push({ code: "skippedCues", params: { count: skippedCount } });
  }

  return finalizeSubtitleResult(
    "srt",
    indexedCues.map(entry => entry.cue),
    warnings
  );
};

const LRC_OFFSET_RE = /^\s*\[offset\s*:\s*([+-]?\d+)\s*\]\s*$/i;
const LRC_META_RE = /^\s*\[(?:ti|ar|al|au|by|re|ve|id|length|tool| Kana)\s*:[^\]]*\]\s*$/i;
const LRC_TIME_TAG_GLOBAL_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export interface ParseLrcOptions {
  lastCueDurationMs?: number;
  mergeSameTimestamp?: boolean;
}

export const parseLrc = (rawText: string, options: ParseLrcOptions = {}): SubtitleParseResult => {
  const lastCueDurationMs = Math.max(200, Math.round(options.lastCueDurationMs ?? DEFAULT_LRC_LAST_CUE_DURATION_MS));
  const mergeSameTimestamp = options.mergeSameTimestamp ?? true;
  const normalized = stripBom(rawText).replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  let offsetMs = 0;
  let htmlStrippedCount = 0;
  let skippedCount = 0;
  const timedEntries: Array<{ timeMs: number; text: string; order: number }> = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(LRC_OFFSET_RE);
    if (offsetMatch) {
      const parsedOffset = Number(offsetMatch[1]);
      if (Number.isFinite(parsedOffset)) offsetMs = parsedOffset;
      continue;
    }

    const tags = Array.from(rawLine.matchAll(LRC_TIME_TAG_GLOBAL_RE));
    if (tags.length === 0) {
      if (!LRC_META_RE.test(trimmed) && !/^\s*\[[a-zA-Z0-9_-]+\s*:[^\]]*\]\s*$/.test(trimmed)) {
        skippedCount += 1;
      }
      continue;
    }

    const rawLyric = rawLine.replace(LRC_TIME_TAG_GLOBAL_RE, "");
    const { text, strippedHtml } = sanitizeSubtitleText(rawLyric);
    if (strippedHtml) htmlStrippedCount += 1;

    for (const tag of tags) {
      const min = Number(tag[1]);
      const sec = Number(tag[2]);
      const frac = tag[3] ? Number(tag[3].padEnd(3, "0").slice(0, 3)) : 0;
      const rawMs = (min * 60 + sec) * 1000 + frac;
      // 标准 LRC 规范：正 offset 表示歌词整体提前显现（timestamp - offset）
      const adjustedMs = Math.max(0, rawMs - offsetMs);
      timedEntries.push({
        timeMs: adjustedMs,
        text,
        order: timedEntries.length
      });
    }
  }

  timedEntries.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);

  // 聚合相同时间戳条目：双语同行合并为 \n 多行，纯空行保留为时长终止哨兵
  interface LrcPoint {
    timeMs: number;
    texts: string[];
  }
  const points: LrcPoint[] = [];
  for (const entry of timedEntries) {
    const last = points[points.length - 1];
    if (mergeSameTimestamp && last && last.timeMs === entry.timeMs) {
      if (entry.text) last.texts.push(entry.text);
    } else {
      points.push({
        timeMs: entry.timeMs,
        texts: entry.text ? [entry.text] : []
      });
    }
  }

  const cues: SubtitleCue[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i]!;
    if (point.texts.length === 0) {
      // 纯空时间戳仅用作上一句的结束边界，不生成空弹幕
      continue;
    }
    const nextPoint = points[i + 1];
    const durationMs = nextPoint ? Math.max(100, nextPoint.timeMs - point.timeMs) : lastCueDurationMs;
    cues.push({
      startTimeMs: point.timeMs,
      durationMs,
      text: point.texts.join("\n")
    });
  }

  const warnings: SubtitleImportWarning[] = [];
  if (htmlStrippedCount > 0) {
    warnings.push({ code: "htmlStripped", params: { count: htmlStrippedCount } });
  }
  if (skippedCount > 0) {
    warnings.push({ code: "skippedCues", params: { count: skippedCount } });
  }

  return finalizeSubtitleResult("lrc", cues, warnings);
};

export const detectSubtitleFormat = (fileName: string, content: string): SubtitleFormat => {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".lrc")) return "lrc";
  if (lower.endsWith(".srt")) return "srt";
  return /-->/.test(content) ? "srt" : "lrc";
};

export const parseSubtitleFile = (
  bytes: Uint8Array,
  fileName: string,
  options: { encoding?: SubtitleEncoding; lastCueDurationMs?: number } = {}
): SubtitleParseResult => {
  const decoded = decodeSubtitleBytes(bytes, options.encoding ?? "auto");
  const format = detectSubtitleFormat(fileName, decoded.text);
  const parsed =
    format === "lrc"
      ? parseLrc(decoded.text, { lastCueDurationMs: options.lastCueDurationMs })
      : parseSrt(decoded.text);

  const warnings: SubtitleImportWarning[] = decoded.usedFallback
    ? [{ code: "encodingFallback" }, ...parsed.warnings]
    : parsed.warnings;

  return {
    ...parsed,
    detectedEncoding: decoded.detectedEncoding,
    warnings
  };
};
