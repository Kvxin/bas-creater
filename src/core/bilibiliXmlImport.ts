import { convertParsedBas, type BasParseResult } from "@/core/basImport";
import { buildXmlTimeline, type XmlImportItem } from "@/core/bilibiliXmlTimeline";
import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { BAS_TEXT_DEFAULTS } from "@/core/danmuDefaults";
import { normalizeBasFontFamily } from "@/core/fontFamily";
import { evaluateEasing, sliceEasingRange } from "@/core/easing";
import { roundKeyframeTime } from "@/core/keyframes";
import { decodeSubtitleBytes, type SubtitleEncoding } from "@/core/subtitleImport";
import { createTimelineId } from "@/core/timelineGroups";
import type { TextDanmu } from "@/types/danmu";
import type { TimelineKeyframe } from "@/types/timeline";

export const MAX_XML_IMPORT_ITEMS = 300;
export const LARGE_XML_IMPORT_THRESHOLD = 100;
export const XML_MODES = ["bas", "advanced", "scroll", "fixed"] as const;
export type XmlMode = (typeof XML_MODES)[number];
const modes = new Map<number, XmlMode>([
  [9, "bas"],
  [7, "advanced"],
  [1, "scroll"],
  [6, "scroll"],
  [4, "fixed"],
  [5, "fixed"]
]);
type Warnings = Partial<
  Record<
    | "malformedEntry"
    | "unsupportedMode"
    | "invalidBas"
    | "basWarnings"
    | "largeBatch"
    | "truncatedItems"
    | "crowded"
    | "invalidPath",
    number
  >
>;

interface Entry {
  mode: number;
  category: XmlMode;
  stimeMs: number;
  fontSize: number;
  color: number;
  text: string;
}

export interface XmlImportOptions {
  modes?: XmlMode[];
  startSec?: number;
  endSec?: number;
  durationMs?: number;
  stage?: "560" | "672" | "project";
  units?: "auto" | "pixels" | "ratio";
  canvas?: CoordinateReferenceSize;
  responsive?: boolean;
}

export interface XmlImportBatch {
  items: XmlImportItem[];
  warnings: Warnings;
}

const clean = (value: string) => value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"]
]);
// 单次替换，保留裸 & 和 &amp;lt; 的字面含义；不解析 DTD 或用户定义的实体。
const decode = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos|#\d+|#[xX][\da-fA-F]+);/g, (_, entity: string) => {
    if (entity[0] !== "#") return entities.get(entity)!;
    const code = Number(entity.slice(1).replace(/^x/i, "0x"));
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });

const numeric = (value: unknown, fallback = NaN): number => {
  if (value == null || value === "") return fallback;
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())))
    return NaN;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER / 10000 ? n : NaN;
};

/** 只扫描条目边界；缺失闭合标签时从下一条 d 恢复，CDATA 内的 </d> 不结束条目。 */
export function parseBilibiliXml(bytes: Uint8Array, encoding: SubtitleEncoding = "auto") {
  const { text, detectedEncoding, usedFallback } = decodeSubtitleBytes(bytes, encoding);
  const counts = { bas: 0, advanced: 0, scroll: 0, fixed: 0 };
  const modeCounts: Record<number, number> = {};
  const warnings: Warnings = {};
  const entries: Entry[] = [];
  const malformed = () => {
    warnings.malformedEntry = (warnings.malformedEntry ?? 0) + 1;
  };
  function append(p: string, body: string) {
    const [start, type, size, rgb] = p.split(",", 4).map(s => s.trim());
    const seconds = numeric(start);
    const mode = numeric(type);
    if (!(seconds >= 0) || !Number.isInteger(mode)) return malformed();
    const category = modes.get(mode);
    if (!category) {
      warnings.unsupportedMode = (warnings.unsupportedMode ?? 0) + 1;
      return;
    }
    const fontSize = numeric(size, BAS_TEXT_DEFAULTS.fontSize);
    const color = numeric(rgb, BAS_TEXT_DEFAULTS.color);
    const value = clean(body);
    if (
      !value.trim() ||
      (mode !== 9 && (!(fontSize > 0) || !Number.isInteger(color) || color < 0 || color > 0xffffff))
    ) {
      return malformed();
    }
    entries.push({ category, mode, fontSize, color, text: value, stimeMs: roundKeyframeTime(seconds * 1000) });
    counts[category]++;
    modeCounts[mode] = (modeCounts[mode] ?? 0) + 1;
  }

  // 起始标签引号或右尖括号缺失时只匹配 <d，避免跨过下一条正常弹幕。
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<d(?=[\s/>])(?:(?:[^<>"']|"[^"<]*"|'[^'<]*')*>)?|<\/d\s*>/gi;
  let current: { p: string; content: string; offset: number } | undefined;
  for (const match of text.matchAll(tokens)) {
    const tag = match[0];
    if (/^<d/i.test(tag)) {
      if (current) malformed();
      current = undefined;
      if (tag.length === 2 || tag.endsWith("/>")) {
        malformed();
        continue;
      }
      const attr = Array.from(tag.matchAll(/\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)).find(a => a[1] === "p");
      current = { p: decode(attr?.[2] ?? attr?.[3] ?? ""), content: "", offset: match.index + tag.length };
      continue;
    } else if (current) {
      current.content += decode(text.slice(current.offset, match.index));
      if (tag.startsWith("</")) {
        append(current.p, current.content);
        current = undefined;
      } else if (tag.startsWith("<![")) current.content += tag.slice(9, -3);
    }
    if (current) current.offset = match.index + tag.length;
  }
  if (current) malformed();
  const defaults = counts.bas || counts.advanced ? XML_MODES.slice(0, 2) : XML_MODES.slice(2);
  return {
    entries,
    warnings,
    counts,
    modeCounts,
    detectedEncoding,
    usedFallback,
    defaultModes: defaults.filter(key => counts[key])
  };
}

type Point = { x: number; y: number };
const percent = (point: Point, stage: CoordinateReferenceSize) => ({
  x: toPercentCoordinate(point.x, "x", stage)!,
  y: toPercentCoordinate(point.y, "y", stage)!
});
const flag = (value: unknown) => !/^(?:false|0)$/i.test(String(value).trim());
const frame = (timeMs: number, properties: TimelineKeyframe["properties"], easing?: string): TimelineKeyframe => ({
  id: createTimelineId("kf"),
  timeMs,
  properties,
  interpolation: "linear",
  ...(easing ? { easing } : {})
});

/** 部分早期写入器把文本换行直接放进 JSON 字符串，数组本身也可能分行。 */
function readArray(text: string): unknown[] {
  const repaired = text.replace(/"(?:\\[\s\S]|[^"\\])*"/g, token => token.replace(/\n/g, "\\n").replace(/\t/g, "\\t"));
  const data: unknown = JSON.parse(repaired.replace(/,\s*\]\s*$/, "]"));
  if (!Array.isArray(data)) throw new Error("Invalid M7 array");
  return data;
}

function parsePolyline(raw: string, point: (x: unknown, y: unknown) => Point) {
  if (!/^\s*M/i.test(raw)) return null;
  const points: Point[] = [];
  for (const part of raw.trim().slice(1).split(/L/i)) {
    const pair = part.trim().split(/[\s,]+/);
    if (pair.length !== 2 || pair.some(n => !Number.isFinite(numeric(n)))) return null;
    const next = point(pair[0], pair[1]);
    const prev = points[points.length - 1];
    if (!prev || prev.x !== next.x || prev.y !== next.y) points.push(next);
  }
  return points.length > 1 ? points : null;
}

function advanced(entry: Entry, stage: CoordinateReferenceSize, units: XmlImportOptions["units"], warnings: Warnings) {
  const a = readArray(entry.text);
  const point = (x: unknown, y: unknown): Point => {
    const px = numeric(x),
      py = numeric(y);
    if (!Number.isFinite(px + py)) throw new Error("Invalid M7 position");
    const ratio = units === "ratio" || (units !== "pixels" && Math.abs(px) <= 1 && Math.abs(py) <= 1);
    return ratio ? { x: px * stage.width, y: py * stage.height } : { x: px, y: py };
  };
  const alpha = String(a[2] ?? "1").split("-");
  const opacity = numeric(alpha[0]);
  const endAlpha = numeric(alpha[1], opacity);
  const durationMs = roundKeyframeTime(numeric(a[3]) * 1000);
  const move = numeric(a[9], durationMs),
    hold = numeric(a[10], 0);
  const rotateZ = numeric(a[5], 0),
    rotateY = numeric(a[6], 0);
  const content = typeof a[4] === "string" ? clean(a[4].replace(/\/n/g, "\n")) : "";
  if (
    durationMs <= 0 ||
    !content.trim() ||
    move < 0 ||
    hold < 0 ||
    alpha.length > 2 ||
    ![opacity, endAlpha].every(v => v >= 0 && v <= 1) ||
    !Number.isFinite(rotateZ + rotateY + hold + move)
  ) {
    throw new Error("Invalid M7 fields");
  }
  const delay = roundKeyframeTime(hold);
  const span = roundKeyframeTime(move);
  const path = typeof a[14] === "string" && a[14].trim() ? parsePolyline(a[14], point) : null;
  if (a[14] && !path) warnings.invalidPath = (warnings.invalidPath ?? 0) + 1;
  const points = path ?? [point(a[0], a[1])];
  if (!path && a[7] != null && a[8] != null && a[7] !== "" && a[8] !== "") points.push(point(a[7], a[8]));
  const positions = points.map((p, i) => (i ? Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y) : 0));
  const total = positions.reduce((sum, n) => sum + n, 0);
  const initial = points[0]!;
  const style: Partial<TextDanmu> = {
    ...percent(initial, stage),
    content,
    opacity,
    rotateZ,
    rotateY,
    anchorX: 0,
    anchorY: 0,
    textShadow: flag(a[11]) ? 1 : 0,
    fontFamily: normalizeBasFontFamily(typeof a[12] === "string" ? clean(a[12]) : "") || BAS_TEXT_DEFAULTS.fontFamily
  };
  const keyframes: TimelineKeyframe[] = [];
  const add = (time: number, p: Point, easing?: string) => {
    const timeMs = roundKeyframeTime(time);
    const props = percent(p, stage);
    if (!timeMs) {
      Object.assign(style, props);
      return;
    }
    if (keyframes[keyframes.length - 1]?.timeMs === timeMs) keyframes.pop();
    keyframes.push(frame(timeMs, props, easing));
  };
  if (total && delay < durationMs) {
    if (delay && span) add(delay, initial);
    if (!span && delay >= 0.2 && opacity !== endAlpha) add(delay - 0.1, initial);
    let distance = 0;
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1]!,
        to = points[i]!;
      const start = delay + (span * distance) / total;
      distance += positions[i]!;
      const end = delay + (span * distance) / total;
      if (start >= durationMs) break;
      const until = Math.min(end, durationMs);
      const position = (u: number) => ({ x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u });
      if (path || flag(a[13]) || !span) {
        add(until, position(end > durationMs ? (durationMs - start) / (end - start) : 1));
        if (!span && delay) keyframes[keyframes.length - 1]!.interpolation = "step";
        continue;
      }
      // 各通道共用段缓动。只在淡变与非线性位移并行时细分，按中点透明度误差控制密度，
      // 每小段仍截取原生 ease-out 曲线，含被生命周期截断的尾段。
      const easedMove = (left: number, right: number) => {
        const t0 = (left - start) / span,
          t1 = (right - start) / span;
        const easing = sliceEasingRange("ease-out", t0, t1).easing;
        const fade = ((endAlpha - opacity) * (right - left)) / durationMs;
        const middle = roundKeyframeTime((left + right) / 2);
        if (middle > left && middle < right && Math.abs((evaluateEasing(easing, 0.5) - 0.5) * fade) > 0.0005) {
          easedMove(left, middle);
          easedMove(middle, right);
        } else {
          add(right, position(evaluateEasing("ease-out", t1)), easing);
        }
      };
      easedMove(start, roundKeyframeTime(until));
    }
  }
  if (opacity !== endAlpha) {
    if (keyframes[keyframes.length - 1]?.timeMs !== durationMs) keyframes.push(frame(durationMs, {}));
    for (const k of keyframes) {
      k.properties.opacity =
        k.timeMs === durationMs
          ? endAlpha
          : Number((opacity + ((endAlpha - opacity) * k.timeMs) / durationMs).toFixed(6));
    }
  }
  return { style, durationMs, keyframes };
}

/** 顶部与滚动自上而下、底部自下而上共用占用表。按行高预留空间，时间不重叠的条目复用泳道。 */
function ordinaryLayout(canvas: CoordinateReferenceSize, durationMs: number, warnings: Warnings) {
  const lanes: { top: number; bottom: number; end: number }[] = [];
  return (entry: Entry, size: number) => {
    const lines = entry.text.split("\n");
    const height = Math.max(1, size * 1.25 * lines.length);
    const bottom = entry.mode === 4;
    const active = lanes.filter(l => l.end > entry.stimeMs).sort((a, b) => a.top - b.top);
    let top = bottom ? canvas.height - height : 0;
    for (const lane of bottom ? active.reverse() : active) {
      if (lane.bottom > top && lane.top < top + height) top = bottom ? lane.top - height : lane.bottom;
    }
    if (top < 0 || top + height > canvas.height) {
      warnings.crowded = (warnings.crowded ?? 0) + 1;
      const bounds = [0, ...active.map(l => l.top), canvas.height].sort((a, b) => a - b);
      let gap = 0;
      for (let i = 1; i < bounds.length; i++) {
        const width = bounds[i]! - bounds[i - 1]!;
        if (width > gap) {
          gap = width;
          top = bounds[i - 1]! + gap / 2;
        }
      }
    }
    lanes.push({ top, bottom: top + height, end: entry.stimeMs + durationMs });
    const y = toPercentCoordinate(top, "y", canvas)!;
    const style: Partial<TextDanmu> = { content: entry.text, anchorX: 0.5, anchorY: 0, x: "50%", y };
    const keyframes: TimelineKeyframe[] = [];
    if (entry.category === "scroll") {
      const width = lines.reduce((max, line) => Math.max(max, Array.from(line).length), 0) * size;
      const left = toPercentCoordinate(-width, "x", canvas)!;
      style.anchorX = 0;
      style.x = entry.mode === 1 ? "100%" : left;
      keyframes.push(frame(durationMs, { x: entry.mode === 1 ? left : "100%" }));
    }
    return { style, durationMs, keyframes };
  };
}

/** 解析器由 Web/Tauri 的 parseBasDSL 或 Node 的真实引擎测试桥注入。每条 BAS 独享对象命名空间。 */
export async function prepareXmlImport(
  archive: ReturnType<typeof parseBilibiliXml>,
  options: XmlImportOptions,
  parse: (source: string) => BasParseResult | Promise<BasParseResult>
): Promise<XmlImportBatch> {
  const {
    canvas = DEFAULT_COORDINATE_REFERENCE,
    modes = archive.defaultModes,
    startSec = 0,
    endSec = Infinity
  } = options;
  const stage =
    options.stage === "project"
      ? canvas
      : options.stage === "672"
        ? { width: 672, height: 438 }
        : { width: 560, height: 420 };
  const warnings = { ...archive.warnings };
  const items: XmlImportBatch["items"] = [];
  const start = roundKeyframeTime(startSec * 1000),
    end = endSec === Infinity ? Infinity : roundKeyframeTime(endSec * 1000);
  const rows = archive.entries
    .filter(e => modes.includes(e.category) && e.stimeMs >= start && e.stimeMs <= end)
    .sort((a, b) => a.stimeMs - b.stimeMs);
  if (rows.length > MAX_XML_IMPORT_ITEMS) warnings.truncatedItems = rows.length - MAX_XML_IMPORT_ITEMS;
  const ordinary = ordinaryLayout(canvas, roundKeyframeTime(options.durationMs ?? 4000), warnings);
  for (const entry of rows.slice(0, MAX_XML_IMPORT_ITEMS)) {
    const { mode, stimeMs, color, fontSize } = entry;
    try {
      if (mode === 9) {
        const result = convertParsedBas(await parse(entry.text), { startTimeMs: stimeMs, referenceSize: canvas });
        if (!result.objects.length) throw new Error("Empty BAS");
        const item = { mode, stimeMs, objects: result.objects };
        // BAS 语法合法仍可能有父级成环等工程错误，必须在形成用户可见的预览计数之前隔离。
        buildXmlTimeline([item], { name: result.objects[0]!.name, group: false });
        if (result.warnings.length) warnings.basWarnings = (warnings.basWarnings ?? 0) + 1;
        items.push(item);
        continue;
      }
      const { style, durationMs, keyframes } =
        mode === 7
          ? advanced(entry, stage, options.units, warnings)
          : ordinary(entry, options.responsive ? (fontSize * canvas.width) / stage.width : fontSize);
      const resource = {
        type: "text" as const,
        color,
        fontSize: options.responsive ? toPercentCoordinate(fontSize, "x", stage) : fontSize,
        ...style
      };
      const name = resource.content!.trim().split("\n", 1)[0]!.slice(0, 32);
      items.push({ mode, stimeMs, objects: [{ name, durationMs, resource, keyframes }] });
    } catch {
      const code = mode === 9 ? "invalidBas" : "malformedEntry";
      warnings[code] = (warnings[code] ?? 0) + 1;
    }
  }
  if (items.length >= LARGE_XML_IMPORT_THRESHOLD) warnings.largeBatch = items.length;
  return { items, warnings };
}
