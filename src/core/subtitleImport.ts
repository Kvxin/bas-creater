/**
 * .srt / .lrc / .ass / .ssa 字幕与歌词纯领域解析模块：
 * - 严格遵守 src/core 纯度边界（零 Vue / Pinia / i18n / DOM / Tauri 依赖）；
 * - 支持 BOM 自动识别、严格 UTF-8 探测及 GBK / Shift_JIS / UTF-16 手动切换；
 * - 剥离常见 HTML / 不受支持的 ASS 行内标签与 BAS 禁用的 C0/C1 控制字符；
 * - 保留原始时间戳（不自动顺延推歪双语卡点），.lrc 同时间戳双语行默认合并为多行文本，空时间戳行作为上一句结束点；
 * - .ass / .ssa 支持映射基础样式（字体、字号、主色/透明度、描边、粗体、阴影、旋转、对齐/定位）与 \fad 淡入淡出。
 */
import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate } from "@/core/coordinates";
import { BAS_TEXT_DEFAULTS } from "@/core/danmuDefaults";

export const MAX_SUBTITLE_IMPORT_CUES = 300;
export const LARGE_SUBTITLE_WARNING_THRESHOLD = 100;
export const DEFAULT_LRC_LAST_CUE_DURATION_MS = 3000;
export const DEFAULT_ASS_PLAY_RES = { width: 384, height: 288 } as const;

export type SubtitleFormat = "srt" | "lrc" | "ass";
export type SubtitleEncoding = "auto" | "utf-8" | "gbk" | "shift_jis" | "utf-16le" | "utf-16be";
export type ConcreteSubtitleEncoding = Exclude<SubtitleEncoding, "auto">;

export interface SubtitleCueStyle {
  fontFamily?: string;
  fontSize?: number;
  color?: number;
  opacity?: number;
  strokeWidth?: number;
  strokeColor?: number;
  bold?: number;
  textShadow?: number;
  x?: string;
  y?: string;
  anchorX?: number;
  anchorY?: number;
  rotateZ?: number;
}

export interface SubtitleCueFade {
  inMs: number;
  outMs: number;
}

export interface SubtitleCue {
  startTimeMs: number;
  durationMs: number;
  text: string;
  style?: SubtitleCueStyle;
  fade?: SubtitleCueFade;
}

export type SubtitleImportWarningCode =
  | "encodingFallback"
  | "htmlStripped"
  | "assTagsStripped"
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

const ASS_DEFAULT_EVENT_FORMAT = [
  "layer",
  "start",
  "end",
  "style",
  "name",
  "marginl",
  "marginr",
  "marginv",
  "effect",
  "text"
] as const;

const ASS_DEFAULT_V4PLUS_STYLE_FORMAT = [
  "name",
  "fontname",
  "fontsize",
  "primarycolour",
  "secondarycolour",
  "outlinecolour",
  "backcolour",
  "bold",
  "italic",
  "underline",
  "strikeout",
  "scalex",
  "scaley",
  "spacing",
  "angle",
  "borderstyle",
  "outline",
  "shadow",
  "alignment",
  "marginl",
  "marginr",
  "marginv",
  "encoding"
] as const;

const ASS_DEFAULT_V4_STYLE_FORMAT = [
  "name",
  "fontname",
  "fontsize",
  "primarycolour",
  "secondarycolour",
  "tertiarycolour",
  "backcolour",
  "bold",
  "italic",
  "borderstyle",
  "outline",
  "shadow",
  "alignment",
  "marginl",
  "marginr",
  "marginv",
  "alphalevel",
  "encoding"
] as const;

interface AssStyleRecord {
  fontFamily: string;
  fontSize: number;
  color: number;
  opacity: number;
  strokeWidth: number;
  strokeColor: number;
  bold: number;
  textShadow: number;
  borderStyle: number;
  alignment: number;
  marginL: number;
  marginR: number;
  marginV: number;
  rotateZ: number;
}

const normalizeNegZero = (value: number): number => (Object.is(value, -0) || value === 0 ? 0 : value);

const roundAssScale = (value: number): number => Number(value.toFixed(2));

const scaleAssMetric = (value: number, playResY: number): number =>
  roundAssScale((value * DEFAULT_COORDINATE_REFERENCE.height) / playResY);

const parseAssBoldFlag = (num: number): number => {
  if (!Number.isFinite(num) || num === 0) return 0;
  if (num < 0) return 1;
  if (num >= 100) return num >= 600 ? 1 : 0;
  return 1;
};

const parseAssTimeMs = (raw: string): number | null => {
  const match = raw.match(/^\s*(\d{1,2}):(\d{2}):(\d{2})(?:[.:,](\d{1,3}))?\s*$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3]);
  const frac = match[4];
  const ms = !frac ? 0 : frac.length === 3 ? Number(frac) : Number(frac.padEnd(2, "0").slice(0, 2)) * 10;
  if (![h, m, s, ms].every(Number.isFinite)) return null;
  return ((h * 60 + m) * 60 + s) * 1000 + ms;
};

const parseAssColor = (raw: string): { color: number; opacity?: number } | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^(?:&?h|#)/i.test(trimmed)) {
    const hex = trimmed.replace(/^(?:&?h|#)/i, "").replace(/&$/, "");
    if (!/^[\da-f]{1,8}$/i.test(hex)) return null;
    const padded = hex.padStart(8, "0");
    const hasAlpha = hex.length > 6;
    const aa = Number.parseInt(padded.slice(0, 2), 16);
    const bb = Number.parseInt(padded.slice(2, 4), 16);
    const gg = Number.parseInt(padded.slice(4, 6), 16);
    const rr = Number.parseInt(padded.slice(6, 8), 16);
    const color = (rr << 16) | (gg << 8) | bb;
    return hasAlpha
      ? { color, opacity: Number((1 - aa / 255).toFixed(3)) }
      : { color };
  }

  if (/^[+-]?\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    const u32 = num >>> 0;
    const hasAlpha = num < 0 || u32 > 0xffffff;
    const aa = (u32 >>> 24) & 0xff;
    const bb = (u32 >>> 16) & 0xff;
    const gg = (u32 >>> 8) & 0xff;
    const rr = u32 & 0xff;
    const color = (rr << 16) | (gg << 8) | bb;
    return hasAlpha
      ? { color, opacity: Number((1 - aa / 255).toFixed(3)) }
      : { color };
  }

  return null;
};

const parseAssAlpha = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:&?h|#)/i.test(trimmed)) {
    const hex = trimmed.replace(/^(?:&?h|#)/i, "").replace(/&$/, "");
    if (!/^[\da-f]{1,8}$/i.test(hex)) return null;
    const aa = Number.parseInt(hex, 16) & 0xff;
    return Number((1 - aa / 255).toFixed(3));
  }
  if (/^[+-]?\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    const aa = Math.max(0, Math.min(255, Math.round(num)));
    return Number((1 - aa / 255).toFixed(3));
  }
  const bareHex = trimmed.replace(/^&/, "").replace(/&$/, "");
  if (/^[\da-f]{1,2}$/i.test(bareHex)) {
    const aa = Number.parseInt(bareHex, 16) & 0xff;
    return Number((1 - aa / 255).toFixed(3));
  }
  return null;
};

const ssaAlignmentToNumpad = (value: number): number | null => {
  switch (value) {
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 5:
      return 7;
    case 6:
      return 8;
    case 7:
      return 9;
    case 9:
      return 4;
    case 10:
      return 5;
    case 11:
      return 6;
    default:
      return null;
  }
};

const alignmentToAnchorAndDefaultPosition = (
  alignment: number,
  playRes: { width: number; height: number },
  marginL: number,
  marginR: number,
  marginV: number
): { anchorX: number; anchorY: number; x: string; y: string } => {
  const clamped = alignment >= 1 && alignment <= 9 ? alignment : 2;
  const col = (clamped - 1) % 3;
  const row = Math.floor((clamped - 1) / 3);
  const anchorX = col === 0 ? 0 : col === 1 ? 0.5 : 1;
  const anchorY = row === 0 ? 1 : row === 1 ? 0.5 : 0;

  const rawX = col === 0 ? marginL : col === 1 ? playRes.width / 2 + (marginL - marginR) / 2 : playRes.width - marginR;
  const rawY = row === 2 ? marginV : row === 1 ? playRes.height / 2 : playRes.height - marginV;

  return {
    anchorX,
    anchorY,
    x: toPercentCoordinate(rawX, "x", playRes) ?? "50%",
    y: toPercentCoordinate(rawY, "y", playRes) ?? "88%"
  };
};

const splitAssCsvFields = (payload: string, columns: readonly string[], textIndex: number): string[] => {
  if (textIndex === columns.length - 1) {
    const fields: string[] = [];
    let cursor = 0;
    for (let i = 0; i < columns.length - 1; i += 1) {
      const comma = payload.indexOf(",", cursor);
      if (comma === -1) {
        fields.push(payload.slice(cursor));
        cursor = payload.length;
        break;
      }
      fields.push(payload.slice(cursor, comma));
      cursor = comma + 1;
    }
    if (fields.length < columns.length) {
      fields.push(payload.slice(cursor));
    }
    return fields;
  }
  return payload.split(",");
};

const tokenizeAssOverrideBlock = (blockBody: string): string[] => {
  if (!blockBody.includes("\\")) return [];
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  let collecting = false;

  for (let i = 0; i < blockBody.length; i += 1) {
    const ch = blockBody[i]!;
    if (ch === "(") {
      depth += 1;
      if (collecting) current += ch;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      if (collecting) current += ch;
      continue;
    }
    if (ch === "\\" && depth === 0) {
      if (collecting && current.trim()) tokens.push(current.trim());
      current = "";
      collecting = true;
      continue;
    }
    if (collecting) current += ch;
  }
  if (collecting && current.trim()) tokens.push(current.trim());
  return tokens;
};

const sanitizeAssText = (raw: string): string => {
  const expanded = raw
    .replace(/\\N/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\h/g, "\u00a0")
    .replace(/\r\n?/g, "\n")
    .replace(UNSUPPORTED_BAS_CONTROL_RE, "");

  const lines = expanded.split("\n").map(line => line.replace(/^[ \t]+|[ \t]+$/g, ""));
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  return lines.join("\n");
};

export const parseAss = (rawText: string): SubtitleParseResult => {
  const normalized = stripBom(rawText).replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  const scriptInfoLines: string[] = [];
  const styleSections: Array<{ isV4Legacy: boolean; lines: string[] }> = [];
  const eventLines: string[] = [];

  let currentSection = "";
  let activeStyleBucket: { isV4Legacy: boolean; lines: string[] } | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.trim().toLowerCase();
      if (currentSection === "v4+ styles" || currentSection === "v4 styles") {
        activeStyleBucket = { isV4Legacy: currentSection === "v4 styles", lines: [] };
        styleSections.push(activeStyleBucket);
      } else {
        activeStyleBucket = null;
      }
      continue;
    }

    if (currentSection === "script info") {
      if (!trimmed.startsWith(";") && !trimmed.startsWith("!:")) scriptInfoLines.push(trimmed);
    } else if (activeStyleBucket) {
      activeStyleBucket.lines.push(trimmed);
    } else if (currentSection === "events" || /^(?:Format|Dialogue|Comment)\s*:/i.test(trimmed)) {
      eventLines.push(trimmed);
    }
  }

  let rawPlayResX: number | null = null;
  let rawPlayResY: number | null = null;
  for (const line of scriptInfoLines) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = Number(line.slice(colon + 1).trim());
    if (!Number.isFinite(val) || val <= 0) continue;
    if (key === "playresx") rawPlayResX = val;
    else if (key === "playresy") rawPlayResY = val;
  }

  const playRes = {
    width: Math.max(
      1,
      rawPlayResX !== null
        ? rawPlayResX
        : rawPlayResY !== null
          ? Math.round((rawPlayResY * 4) / 3)
          : DEFAULT_ASS_PLAY_RES.width
    ),
    height: Math.max(
      1,
      rawPlayResY !== null
        ? rawPlayResY
        : rawPlayResX !== null
          ? Math.round((rawPlayResX * 3) / 4)
          : DEFAULT_ASS_PLAY_RES.height
    )
  };

  const styles = new Map<string, AssStyleRecord>();
  const stylesLower = new Map<string, AssStyleRecord>();

  for (const bucket of styleSections) {
    let formatCols: readonly string[] = bucket.isV4Legacy
      ? ASS_DEFAULT_V4_STYLE_FORMAT
      : ASS_DEFAULT_V4PLUS_STYLE_FORMAT;

    for (const line of bucket.lines) {
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      const prefix = line.slice(0, colon).trim().toLowerCase();
      const body = line.slice(colon + 1).trim();

      if (prefix === "format") {
        const cols = body.split(",").map(col => col.trim().toLowerCase()).filter(Boolean);
        if (cols.length > 0) formatCols = cols;
        continue;
      }
      if (prefix !== "style") continue;

      const fields = body.split(",");
      const getField = (colName: string): string => {
        const idx = formatCols.indexOf(colName);
        return idx >= 0 && idx < fields.length ? fields[idx]!.trim() : "";
      };

      const styleName = getField("name").replace(/^\*/, "");
      if (!styleName) continue;

      const fontFamily = getField("fontname") || BAS_TEXT_DEFAULTS.fontFamily;
      const rawFontSize = Number(getField("fontsize"));
      const fontSize =
        Number.isFinite(rawFontSize) && rawFontSize > 0
          ? Math.max(1, scaleAssMetric(rawFontSize, playRes.height))
          : BAS_TEXT_DEFAULTS.fontSize;

      const primary = parseAssColor(getField("primarycolour"));
      const ssaAlphaLevel = bucket.isV4Legacy ? parseAssAlpha(getField("alphalevel")) : null;
      const opacity = primary?.opacity ?? (ssaAlphaLevel ?? BAS_TEXT_DEFAULTS.opacity);
      const outlineColorRaw = getField("outlinecolour") || getField("tertiarycolour");
      const outlineParsed = parseAssColor(outlineColorRaw);

      const borderStyleRaw = getField("borderstyle");
      const borderStyleNum = borderStyleRaw ? Number(borderStyleRaw) : 1;
      const borderStyle = Number.isFinite(borderStyleNum) && borderStyleNum > 0 ? Math.round(borderStyleNum) : 1;
      const rawOutline = Number(getField("outline"));
      const strokeWidth =
        borderStyle !== 3 &&
        Number.isFinite(rawOutline) &&
        rawOutline > 0 &&
        outlineParsed?.opacity !== 0
          ? scaleAssMetric(rawOutline, playRes.height)
          : 0;

      const boldRaw = getField("bold");
      const bold = boldRaw === "" ? BAS_TEXT_DEFAULTS.bold : parseAssBoldFlag(Number(boldRaw));

      const shadowRaw = getField("shadow");
      const shadowNum = Number(shadowRaw);
      const textShadow =
        shadowRaw === "" ? BAS_TEXT_DEFAULTS.textShadow : Number.isFinite(shadowNum) && shadowNum > 0 ? 1 : 0;

      const alignNum = Number(getField("alignment"));
      const alignment = bucket.isV4Legacy
        ? (ssaAlignmentToNumpad(alignNum) ?? 2)
        : Number.isFinite(alignNum) && alignNum >= 1 && alignNum <= 9
          ? Math.round(alignNum)
          : 2;

      const marginL = Math.max(0, Number(getField("marginl")) || 0);
      const marginR = Math.max(0, Number(getField("marginr")) || 0);
      const marginV = Math.max(0, Number(getField("marginv")) || 0);
      const rawAngle = Number(getField("angle"));
      const rotateZ = Number.isFinite(rawAngle) ? normalizeNegZero(-rawAngle) : 0;

      const record: AssStyleRecord = {
        fontFamily,
        fontSize,
        color: primary?.color ?? BAS_TEXT_DEFAULTS.color,
        opacity,
        strokeWidth,
        strokeColor: outlineParsed?.color ?? BAS_TEXT_DEFAULTS.strokeColor,
        bold,
        textShadow,
        borderStyle,
        alignment,
        marginL,
        marginR,
        marginV,
        rotateZ
      };

      styles.set(styleName, record);
      stylesLower.set(styleName.toLowerCase(), record);
    }
  }

  const lookupStyle = (name: string): AssStyleRecord | undefined => {
    const clean = name.trim().replace(/^\*/, "");
    return styles.get(clean) ?? stylesLower.get(clean.toLowerCase());
  };

  let eventFormat: readonly string[] = ASS_DEFAULT_EVENT_FORMAT;
  const indexedCues: Array<{ cue: SubtitleCue; order: number }> = [];
  let assTagsStrippedCount = 0;
  let skippedCount = 0;

  for (const line of eventLines) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const kind = line.slice(0, colon).trim().toLowerCase();
    const payload = line.slice(colon + 1).trimStart();

    if (kind === "format") {
      const cols = payload.split(",").map(col => col.trim().toLowerCase()).filter(Boolean);
      if (cols.length > 0) eventFormat = cols;
      continue;
    }
    if (kind === "comment") continue;
    if (kind !== "dialogue") continue;

    const textColIdx = eventFormat.indexOf("text");
    const startColIdx = eventFormat.indexOf("start");
    const endColIdx = eventFormat.indexOf("end");
    if (textColIdx === -1 || startColIdx === -1 || endColIdx === -1) {
      skippedCount += 1;
      continue;
    }

    const fields = splitAssCsvFields(payload, eventFormat, textColIdx);
    const getEventField = (name: string): string => {
      const idx = eventFormat.indexOf(name);
      return idx >= 0 && idx < fields.length ? fields[idx]! : "";
    };

    const startMs = parseAssTimeMs(getEventField("start"));
    const endMs = parseAssTimeMs(getEventField("end"));
    if (startMs === null || endMs === null || endMs <= startMs) {
      skippedCount += 1;
      continue;
    }

    const styleName = getEventField("style").trim();
    const baseStyle: AssStyleRecord = lookupStyle(styleName) ?? {
      fontFamily: BAS_TEXT_DEFAULTS.fontFamily,
      fontSize: BAS_TEXT_DEFAULTS.fontSize,
      color: BAS_TEXT_DEFAULTS.color,
      opacity: BAS_TEXT_DEFAULTS.opacity,
      strokeWidth: BAS_TEXT_DEFAULTS.strokeWidth,
      strokeColor: BAS_TEXT_DEFAULTS.strokeColor,
      bold: BAS_TEXT_DEFAULTS.bold,
      textShadow: BAS_TEXT_DEFAULTS.textShadow,
      borderStyle: 1,
      alignment: 2,
      marginL: 0,
      marginR: 0,
      marginV: Math.round(playRes.height * 0.08),
      rotateZ: 0
    };

    const dlgMarginL = Number(getEventField("marginl").trim()) || 0;
    const dlgMarginR = Number(getEventField("marginr").trim()) || 0;
    const dlgMarginV = Number(getEventField("marginv").trim()) || 0;

    let currentStyle: AssStyleRecord = { ...baseStyle };
    let posOverride: { x: string; y: string } | undefined;
    let lockedAlignment: number | null = null;
    let fade: SubtitleCueFade | undefined;
    let hadUnsupportedTag = false;
    let drawingMode = false;
    let hasVisibleTextBefore = false;

    const rawTextField = fields[textColIdx] ?? "";
    const visibleChunks: string[] = [];
    const appendPlainChunk = (chunk: string) => {
      if (!chunk || drawingMode) return;
      visibleChunks.push(chunk);
      if (chunk.replace(/\\[Nn]/g, "").trim().length > 0) {
        hasVisibleTextBefore = true;
      }
    };

    let scanCursor = 0;
    for (const blockMatch of rawTextField.matchAll(/\{([^}]*)\}/g)) {
      const blockStart = blockMatch.index ?? 0;
      if (blockStart > scanCursor) {
        appendPlainChunk(rawTextField.slice(scanCursor, blockStart));
      }
      scanCursor = blockStart + blockMatch[0].length;

      const tokens = tokenizeAssOverrideBlock(blockMatch[1] ?? "");
      for (const token of tokens) {
        let match: RegExpMatchArray | null;
        if ((match = token.match(/^pos\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)$/))) {
          if (!posOverride) {
            const x = toPercentCoordinate(Number(match[1]), "x", playRes);
            const y = toPercentCoordinate(Number(match[2]), "y", playRes);
            if (x !== undefined && y !== undefined) posOverride = { x, y };
          }
          continue;
        }
        if ((match = token.match(/^fade?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)$/))) {
          if (!fade) {
            const inMs = Math.max(0, Math.round(Number(match[1])));
            const outMs = Math.max(0, Math.round(Number(match[2])));
            if (Number.isFinite(inMs) && Number.isFinite(outMs) && (inMs > 0 || outMs > 0)) {
              fade = { inMs, outMs };
            }
          }
          continue;
        }
        if ((match = token.match(/^an([1-9])$/))) {
          if (lockedAlignment === null) {
            lockedAlignment = Number(match[1]);
            currentStyle.alignment = lockedAlignment;
          }
          continue;
        }
        if ((match = token.match(/^a(\d{1,2})$/))) {
          const mapped = ssaAlignmentToNumpad(Number(match[1]));
          if (mapped !== null) {
            if (lockedAlignment === null) {
              lockedAlignment = mapped;
              currentStyle.alignment = mapped;
            }
            continue;
          }
        }
        if ((match = token.match(/^p([+-]?\d+)?$/))) {
          const scale = match[1] ? Number(match[1]) : 0;
          if (Number.isFinite(scale) && scale > 0) {
            drawingMode = true;
            hadUnsupportedTag = true;
          } else {
            drawingMode = false;
          }
          continue;
        }
        if ((match = token.match(/^fs([+-]?\d+(?:\.\d+)?)?$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else if (!match[1]) {
            currentStyle.fontSize = baseStyle.fontSize;
          } else {
            const rawArg = match[1];
            const val = Number(rawArg);
            if (Number.isFinite(val)) {
              if (rawArg.startsWith("+") || rawArg.startsWith("-")) {
                const factor = 1 + val / 10;
                if (factor > 0) currentStyle.fontSize = Math.max(1, roundAssScale(currentStyle.fontSize * factor));
              } else if (val > 0) {
                currentStyle.fontSize = Math.max(1, scaleAssMetric(val, playRes.height));
              }
            }
          }
          continue;
        }
        if ((match = token.match(/^fn(.*)$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else {
            const fontName = match[1]!.trim();
            currentStyle.fontFamily = fontName || baseStyle.fontFamily;
          }
          continue;
        }
        if ((match = token.match(/^b([+-]?\d*)$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else if (!match[1]) {
            currentStyle.bold = baseStyle.bold;
          } else {
            currentStyle.bold = parseAssBoldFlag(Number(match[1]));
          }
          continue;
        }
        if ((match = token.match(/^bord([+-]?\d+(?:\.\d+)?)?$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else if (!match[1]) {
            currentStyle.strokeWidth = baseStyle.strokeWidth;
          } else {
            const val = Number(match[1]);
            if (Number.isFinite(val) && val >= 0) {
              currentStyle.strokeWidth = currentStyle.borderStyle === 3 ? 0 : scaleAssMetric(val, playRes.height);
            }
          }
          continue;
        }
        if ((match = token.match(/^shad([+-]?\d+(?:\.\d+)?)?$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else if (!match[1]) {
            currentStyle.textShadow = baseStyle.textShadow;
          } else {
            const val = Number(match[1]);
            if (Number.isFinite(val)) currentStyle.textShadow = val > 0 ? 1 : 0;
          }
          continue;
        }
        if ((match = token.match(/^(?:1?c)\s*(.*)$/))) {
          const arg = match[1]!.trim();
          if (!arg) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.color = baseStyle.color;
            continue;
          }
          const parsedColor = parseAssColor(arg);
          if (parsedColor) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.color = parsedColor.color;
            continue;
          }
        }
        if ((match = token.match(/^3c\s*(.*)$/))) {
          const arg = match[1]!.trim();
          if (!arg) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.strokeColor = baseStyle.strokeColor;
            continue;
          }
          const parsedColor = parseAssColor(arg);
          if (parsedColor) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.strokeColor = parsedColor.color;
            continue;
          }
        }
        if ((match = token.match(/^(?:alpha|1a)\s*(.*)$/))) {
          const arg = match[1]!.trim();
          if (!arg) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.opacity = baseStyle.opacity;
            continue;
          }
          const parsedOpacity = parseAssAlpha(arg);
          if (parsedOpacity !== null) {
            if (hasVisibleTextBefore) hadUnsupportedTag = true;
            else currentStyle.opacity = parsedOpacity;
            continue;
          }
        }
        if ((match = token.match(/^frz?([+-]?\d+(?:\.\d+)?)?$/))) {
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else if (!match[1]) {
            currentStyle.rotateZ = baseStyle.rotateZ;
          } else {
            const deg = Number(match[1]);
            if (Number.isFinite(deg)) currentStyle.rotateZ = normalizeNegZero(-deg);
          }
          continue;
        }
        if ((match = token.match(/^r(.*)$/))) {
          drawingMode = false;
          if (hasVisibleTextBefore) {
            hadUnsupportedTag = true;
          } else {
            const resetTarget = match[1]!.trim();
            currentStyle = { ...(resetTarget ? lookupStyle(resetTarget) ?? baseStyle : baseStyle) };
            if (lockedAlignment !== null) {
              currentStyle.alignment = lockedAlignment;
            }
          }
          continue;
        }
        hadUnsupportedTag = true;
      }
    }
    if (scanCursor < rawTextField.length) {
      appendPlainChunk(rawTextField.slice(scanCursor));
    }

    if (hadUnsupportedTag) assTagsStrippedCount += 1;

    const cleanText = sanitizeAssText(visibleChunks.join(""));
    if (!cleanText.trim()) {
      skippedCount += 1;
      continue;
    }

    const pos = alignmentToAnchorAndDefaultPosition(
      currentStyle.alignment,
      playRes,
      dlgMarginL > 0 ? dlgMarginL : currentStyle.marginL,
      dlgMarginR > 0 ? dlgMarginR : currentStyle.marginR,
      dlgMarginV > 0 ? dlgMarginV : currentStyle.marginV
    );

    const style: SubtitleCueStyle = {
      fontFamily: currentStyle.fontFamily,
      fontSize: currentStyle.fontSize,
      color: currentStyle.color,
      opacity: currentStyle.opacity,
      strokeWidth: currentStyle.strokeWidth,
      strokeColor: currentStyle.strokeColor,
      bold: currentStyle.bold,
      textShadow: currentStyle.textShadow,
      x: posOverride?.x ?? pos.x,
      y: posOverride?.y ?? pos.y,
      anchorX: pos.anchorX,
      anchorY: pos.anchorY,
      rotateZ: currentStyle.rotateZ
    };

    indexedCues.push({
      cue: {
        startTimeMs: Math.max(0, startMs),
        durationMs: endMs - startMs,
        text: cleanText,
        style,
        ...(fade ? { fade } : {})
      },
      order: indexedCues.length
    });
  }

  indexedCues.sort((a, b) => a.cue.startTimeMs - b.cue.startTimeMs || a.order - b.order);

  const warnings: SubtitleImportWarning[] = [];
  if (assTagsStrippedCount > 0) {
    warnings.push({ code: "assTagsStripped", params: { count: assTagsStrippedCount } });
  }
  if (skippedCount > 0) {
    warnings.push({ code: "skippedCues", params: { count: skippedCount } });
  }

  return finalizeSubtitleResult(
    "ass",
    indexedCues.map(entry => entry.cue),
    warnings
  );
};

export const detectSubtitleFormat = (fileName: string, content: string): SubtitleFormat => {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".ass") || lower.endsWith(".ssa")) return "ass";
  if (lower.endsWith(".lrc")) return "lrc";
  if (lower.endsWith(".srt")) return "srt";
  if (
    /^\s*\[(?:Script Info|V4\+ Styles|V4 Styles|Events)\]/im.test(content) ||
    /^\s*Dialogue\s*:/im.test(content)
  ) {
    return "ass";
  }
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
    format === "ass"
      ? parseAss(decoded.text)
      : format === "lrc"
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
