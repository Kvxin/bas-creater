import {
  applyOpacityLimits,
  effectColorSegments,
  effectTextSegments,
  hasTextContentEffect,
  getActiveEffects,
  hasTransformDelta,
  opacityAt,
  resolveEffectDefStyle,
  resolveTransformDeltaCurves,
  sliceEffects
} from "@/core/effects";
import {
  bakeClipWithCamera,
  buildCameraSceneContext,
  parsePercentOrPixels,
  type CameraSceneContext
} from "@/core/camera";
import { DEFAULT_COORDINATE_REFERENCE } from "@/core/coordinates";
import {
  canonicalizeEasing,
  evaluateEasing,
  formatStepsEasing,
  getStepsJumpEvents,
  getStepsJumpTimesMs,
  isDefaultLinearEasing,
  isValidEasing,
  parseStepsEasing,
  sliceEasingRange
} from "@/core/easing";
import type { EffectPoint } from "@/types/effects";
import type {
  TimelineClip,
  TimelineGroupClip,
  TimelineResourceClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineTrack,
  TimelineWorkAreaRange
} from "@/types/timeline";
import type { AnyDanmu } from "@/types/danmu";
import {
  applyKeyframeProperties,
  applyTransformDeltaToProperties,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
  getKeyframeTimelinePoints,
  interpolateValue,
  normalizeKeyframes,
  pickKeyframePropertiesForResource,
  roundKeyframeTime,
  type KeyframeReferenceSize
} from "@/core/keyframes";
import { isDanmuFieldBasDefault, normalizeColor, resolveDanmuDefaults } from "@/core/danmuDefaults";
import {
  COLOR_PROPERTY_KEYS,
  DEFINITION_FIELDS_BY_TYPE,
  IDENTITY_FIELD_BY_TYPE,
  INSTANT_PROPERTY_KEYS,
  NUMERIC_INTERPOLATION_KEYS,
  NUMERIC_PROPERTY_KEYS,
  PERCENTAGE_PROPERTY_KEYS,
  toBasPropertyKey,
  toEditorPropertyKey,
  type AnimatableKey
} from "@/core/danmuProperties";
import { flattenTimelineClips, visitTimelineClips } from "@/core/timelineGroups";
import { isDanmuTrackEffectivelyVisible } from "@/core/timelineTracks";
import { isValidBvid } from "@/core/buttonTarget";
import { normalizeViewBoxString } from "@/core/svgPath";
import { normalizeBasFontFamily } from "@/core/fontFamily";
import { planBasTemplates, serializeBasDefinition, type BasDefinition, type BasExportFormat } from "@/core/basTemplates";

export type { BasExportFormat };
type BasFormatOption = BasExportFormat | { format?: BasExportFormat };

const resolveBasExportFormat = (option?: BasFormatOption): BasExportFormat =>
  typeof option === "string" ? option : option?.format ?? "readable";

const formatCompactNumber = (value: number): string => {
  if (!Number.isFinite(value)) return String(value);
  const text = String(value);
  return text.replace(/^(-?)0\./, "$1.");
};

const formatCompactNumericLiteral = (value: string): string => {
  const match = value.match(/^([+-]?)(\d+)(\.\d+)?(%?)$/);
  if (!match) return value;
  const suffix = match[4] ?? "";
  const numericText = suffix ? value.slice(0, -suffix.length) : value;
  const numericValue = Number(numericText);
  return Number.isFinite(numericValue) ? `${formatCompactNumber(numericValue)}${suffix}` : value;
};

const quantizeBasSeconds = (milliseconds: number): number =>
  Number((Math.max(0, milliseconds) / 1000).toFixed(4));

const formatCompactTime = (milliseconds: number): string => {
  const seconds = quantizeBasSeconds(milliseconds);
  if (seconds === 0) return "0s";
  const candidates = [`${formatCompactNumber(seconds)}s`];
  if (Number.isInteger(seconds) && seconds >= 60 && seconds % 60 === 0) {
    candidates.push(`${seconds / 60}m`);
  }
  const wholeMs = Math.round(seconds * 1000);
  if (Math.abs(wholeMs / 1000 - seconds) < 1e-9 && wholeMs > 0) candidates.push(`${wholeMs}ms`);
  return candidates.sort((a, b) => a.length - b.length)[0]!;
};

const formatTargetValue = (value: unknown, format: BasExportFormat = "readable"): string => {
  if (!value || typeof value !== "object") return "";

  const target = value as Record<string, unknown>;
  const type = "seek" in target ? "seek" : "av" in target ? "av" : "bangumi" in target ? "bangumi" : null;
  if (!type) return "";

  const payload = target[type];
  if (!payload || typeof payload !== "object") return "";

  if (type === "seek") {
    const rawTimeMs = (payload as Record<string, unknown>).timeMs;
    if (typeof rawTimeMs !== "number" || !Number.isFinite(rawTimeMs)) return "";
    // public/bas.js 解析 target 时把 0s 当 falsy 丢弃导致点击触发 seek(NaN)，<=0 统一输出 0.001s (1ms) 规避。
    const roundedSec = Number((Math.max(0, rawTimeMs) / 1000).toFixed(4));
    const safeSec = roundedSec > 0 ? roundedSec : 0.001;
    if (format === "compact") return `seek{time=${safeSec === 0.001 ? "1ms" : formatCompactTime(rawTimeMs)}}`;
    return `seek {\n        time = ${safeSec}s\n    }`;
  }

  const raw = payload as Record<string, unknown>;
  const readPositiveNumber = (item: unknown): number | undefined =>
    typeof item === "number" && Number.isFinite(item) && item > 0 ? item : undefined;
  const formatTargetTime = (item: unknown): string | null => {
    const ms = readPositiveNumber(item);
    if (ms === undefined) return null;
    const sec = Number((ms / 1000).toFixed(4));
    return sec > 0 ? `        time = ${sec}s` : null;
  };

  if (type === "av") {
    if (raw.bvid !== undefined && !isValidBvid(raw.bvid)) {
      throw new Error(`Invalid button target bvid: ${String(raw.bvid)}`);
    }
    const bvid = raw.bvid !== undefined ? raw.bvid : undefined;
    // public/bas.js 解包 target 数值时把 0 当 falsy 泄漏为 { numType, value: 0 }，先过滤 0 值再判断是否需补 page。
    const av = readPositiveNumber(raw.av);
    if (bvid === undefined && av === undefined) return "";

    const compactLines: string[] = [];
    const readableLines: string[] = [];
    if (bvid !== undefined) {
      compactLines.push(`bvid=${bvid}`);
      readableLines.push(`        bvid = ${bvid}`);
    }
    if (av !== undefined) {
      compactLines.push(`av=${av}`);
      readableLines.push(`        av = ${av}`);
    }
    const page = typeof raw.page === "number" && Number.isFinite(raw.page) && raw.page >= 1 ? raw.page : undefined;
    if (av === undefined) {
      // 无有效 av 时必须显式输出 page，避免 public/bas.js 把仅含 bvid 的 target 误归一化为 objType = "seek"。
      compactLines.push(`page=${page ?? 1}`);
      readableLines.push(`        page = ${page ?? 1}`);
    } else if (page !== undefined && page !== 1) {
      compactLines.push(`page=${page}`);
      readableLines.push(`        page = ${page}`);
    }
    const timeLine = formatTargetTime(raw.timeMs);
    if (timeLine) {
      compactLines.push(`time=${formatCompactTime(raw.timeMs as number)}`);
      readableLines.push(timeLine);
    }
    if (format === "compact") return `av{${compactLines.join(" ")}}`;
    return `av {\n${readableLines.join("\n")}\n    }`;
  }

  const seasonId = readPositiveNumber(raw.seasonId);
  if (seasonId === undefined) return "";
  const compactLines = [`seasonId=${seasonId}`];
  const readableLines = [`        seasonId = ${seasonId}`];
  const episodeId = readPositiveNumber(raw.episodeId);
  if (episodeId !== undefined) {
    compactLines.push(`episodeId=${episodeId}`);
    readableLines.push(`        episodeId = ${episodeId}`);
  }
  const timeLine = formatTargetTime(raw.timeMs);
  if (timeLine) {
    compactLines.push(`time=${formatCompactTime(raw.timeMs as number)}`);
    readableLines.push(timeLine);
  }
  if (format === "compact") return `bangumi{${compactLines.join(" ")}}`;
  return `bangumi {\n${readableLines.join("\n")}\n    }`;
};

const encodeBasString = (key: string, value: string): string => {
  const normalized = value.replace(/\r\n?/g, "\n");
  const unsupported = normalized.match(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/);
  if (unsupported) {
    throw new Error(
      `Property ${key} contains unsupported control character U+${unsupported[0]!.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`
    );
  }
  return `"${normalized.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;
};

const formatValue = (key: string, value: unknown, format: BasExportFormat = "readable"): string => {
  if (value === undefined || value === null) return "";

  const normalizedKey = toEditorPropertyKey(key);
  if (normalizedKey === "target") return formatTargetValue(value, format);
  if (normalizedKey === "fontFamily") {
    const normalizedFontFamily = normalizeBasFontFamily(value);
    return normalizedFontFamily ? encodeBasString(key, normalizedFontFamily) : "";
  }
  if (normalizedKey === "viewBox" && typeof value === "string") {
    const normalizedVb = normalizeViewBoxString(value);
    return encodeBasString(key, normalizedVb ?? value);
  }

  if (COLOR_PROPERTY_KEYS.has(normalizedKey) && typeof value === "number") {
    const hex = value.toString(16).padStart(6, "0");
    return format === "compact" ? `0x${hex.replace(/^0+(?=\w)/, "")}` : `0x${hex}`;
  }

  if (typeof value === "boolean") return value ? "1" : "0";

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (COLOR_PROPERTY_KEYS.has(normalizedKey)) {
      const shortHex = trimmed.match(/^#([\da-f]{3})$/i)?.[1];
      if (shortHex) {
        const hex = shortHex
          .split("")
          .map((character) => character.repeat(2))
          .join("");
        return format === "compact" ? `0x${hex.replace(/^0+(?=\w)/, "")}` : `0x${hex}`;
      }
      if (/^#[\da-f]{6}$/i.test(trimmed)) {
        const hex = trimmed.slice(1);
        return format === "compact" ? `0x${hex.replace(/^0+(?=\w)/, "")}` : `0x${hex}`;
      }
      if (/^0x[\da-f]+$/i.test(trimmed)) {
        return format === "compact" ? `0x${trimmed.slice(2).replace(/^0+(?=\w)/, "")}` : trimmed;
      }
      if (/^\d+$/.test(trimmed)) return trimmed;
    }
    if (
      NUMERIC_PROPERTY_KEYS.has(normalizedKey) &&
      (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) ||
        (PERCENTAGE_PROPERTY_KEYS.has(normalizedKey) &&
          /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/i.test(trimmed)))
    ) {
      return format === "compact" ? formatCompactNumericLiteral(trimmed) : trimmed;
    }
    return encodeBasString(key, value);
  }

  if (typeof value === "number") return format === "compact" ? formatCompactNumber(value) : String(value);
  return String(value);
};

const formatSeconds = (milliseconds: number) => `${quantizeBasSeconds(milliseconds)}s`;

const toBasKey = toBasPropertyKey;

const formatInlineProperties = (
  properties: Partial<AnyDanmu> | TimelineKeyframeProperties,
  format: BasExportFormat = "readable"
) => {
  let propsStr = "";

  Object.entries(properties).forEach(([key, value]) => {
    const formatted = formatValue(key, value, format);
    if (!formatted) return;
    propsStr +=
      format === "compact"
        ? `${propsStr ? " " : ""}${toBasKey(key)}=${formatted}`
        : ` ${toBasKey(key)} = ${formatted}`;
  });

  return propsStr;
};

const formatSetStatement = (
  command: "set" | "then set",
  varName: string,
  properties: Partial<AnyDanmu> | TimelineKeyframeProperties,
  durationMs: number,
  easing?: string,
  format: BasExportFormat = "readable"
) => {
  const propsStr = formatInlineProperties(properties, format);
  if (format === "compact") {
    const body = propsStr ? `{${propsStr}}` : "{}";
    const canonical =
      propsStr && durationMs > 0 && !isDefaultLinearEasing(easing) ? canonicalizeEasing(easing) : null;
    const easingSuffix = canonical && canonical !== "linear" ? `,"${canonical.replace(/,\s+/g, ",")}"` : "";
    return `${command} ${varName}${body}${formatCompactTime(durationMs)}${easingSuffix}`;
  }
  const body = propsStr ? `{${propsStr} }` : "{}";
  const canonical =
    propsStr && durationMs > 0 && !isDefaultLinearEasing(easing) ? canonicalizeEasing(easing) : null;
  const easingSuffix = canonical && canonical !== "linear" ? `, "${canonical}"` : "";
  return `${command} ${varName} ${body} ${formatSeconds(durationMs)}${easingSuffix}\n`;
};

const collectCompiledDefinitionFields = (
  resource: AnyDanmu,
  varName: string,
  durationMs: number,
  startTimeMs: number,
  format: BasExportFormat
): BasDefinition => {
  const fields: Record<string, string> = {};
  const resolved = resolveDanmuDefaults(resource) as unknown as Record<string, unknown>;
  const raw = format === "compact" ? resolved : (resource as unknown as Record<string, unknown>);
  const identity = IDENTITY_FIELD_BY_TYPE[resource.type];
  if (resolved[identity] !== undefined) fields[identity] = formatValue(identity, resolved[identity], format);
  const rawStrokeWidth = resource.type === "text" ? raw.strokeWidth : undefined;
  const strokeWidth =
    typeof rawStrokeWidth === "number"
      ? rawStrokeWidth
      : typeof rawStrokeWidth === "string" && rawStrokeWidth.trim() !== ""
        ? Number(rawStrokeWidth.trim())
        : 0;
  const hasVisibleTextStroke = resource.type === "text" && Number.isFinite(strokeWidth) && strokeWidth > 0;

  DEFINITION_FIELDS_BY_TYPE[resource.type].forEach(key => {
    const rawValue = raw[key];
    if (rawValue === undefined || rawValue === null) return;
    if (startTimeMs > 0 && key === "opacity") return;
    // public/bas.js 的 DefText.getStyleIn 以 `e.strokeWidth && e.strokeColor` 判断是否输出 `-webkit-text-stroke`，
    // 纯黑 0x000000 会因 falsy 导致描边静默消失；仅在编译期钳制为 0x000001，保留编辑器与工程模型原值。
    const value =
      hasVisibleTextStroke && key === "strokeColor" && normalizeColor(rawValue) === 0 ? 0x000001 : rawValue;
    if (isDanmuFieldBasDefault(resource, key, value)) return;

    const formatted = formatValue(key, value, format);
    if (formatted) fields[toBasKey(key)] = formatted;
  });
  const lifetime = startTimeMs + durationMs;
  fields.duration = format === "compact" ? formatCompactTime(lifetime) : `${Number((lifetime / 1000).toFixed(4))}s`;
  if (startTimeMs > 0) fields.alpha = "0";
  return { type: resource.type, name: varName, fields };
};

export const compileDanmuDefinition = (
  resource: AnyDanmu,
  varName: string,
  durationMs: number,
  startTimeMs = 0,
  formatOption?: BasFormatOption
) => {
  const format = resolveBasExportFormat(formatOption);
  const definition = collectCompiledDefinitionFields(resource, varName, durationMs, startTimeMs, format);
  return serializeBasDefinition(definition, format);
};

interface CompiledObject extends BasDefinition {
  animation: string;
}

const serializeClip = (objects: CompiledObject[], format: BasExportFormat, calls?: Map<BasDefinition, string>) =>
  objects.map(object => (calls?.get(object) ?? serializeBasDefinition(object, format)) + object.animation).join("");

type SetProperties = Partial<AnyDanmu> | TimelineKeyframeProperties;
interface BasUnit {
  command: "set" | "then set";
  properties: SetProperties;
  duration: number;
  easing?: string;
}
type WriteSet = (command: BasUnit["command"], properties: SetProperties, duration: number, easing?: string) => void;

const diffKeyframeProperties = (
  previous: TimelineKeyframeProperties,
  next: TimelineKeyframeProperties
): TimelineKeyframeProperties => {
  const diff: TimelineKeyframeProperties = {};
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    if (!Object.is((previous as Record<string, unknown>)[key], value)) {
      (diff as Record<string, unknown>)[key] = value;
    }
  }
  return diff;
};

const validateKeyframesForCompile = (clip: TimelineResourceClip, resource: AnyDanmu) => {
  const keyframes = normalizeKeyframes(clip.keyframes);
  for (const keyframe of keyframes) {
    if (keyframe.easing !== undefined && !isValidEasing(keyframe.easing)) {
      throw new Error(`Unsupported keyframe easing: ${keyframe.easing}`);
    }
    const properties = pickKeyframePropertiesForResource(resource, keyframe.properties);
    const unsupported = Object.keys(keyframe.properties).filter(key => !(key in properties));
    if (unsupported.length) throw new Error(`Unsupported keyframe properties: ${unsupported.join(", ")}`);
  }
  return keyframes;
};

/**
 * 将包含窗口外关键帧（`< 0` 或 `> clip.duration`）或左裁偏移 `baseKeyframeTimeMs` 的片段，
 * 无损投影到 `[0, clip.duration]` 可见窗口上供 BAS 导出，不修改原始片段数据。
 */
const resolveCompiledAnimation = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  reference?: KeyframeReferenceSize
): { clip: TimelineResourceClip; resource: AnyDanmu } => {
  const keyframes = validateKeyframesForCompile(clip, resource);
  const baseTimeMs = getBaseKeyframeTimeMs(clip);
  const allWithinWindow =
    baseTimeMs === 0 && keyframes.every(keyframe => keyframe.timeMs >= 0 && keyframe.timeMs <= clip.duration);
  if (allWithinWindow) {
    return { clip, resource };
  }

  const startProps = getEffectiveKeyframePropertiesAtTime(resource, clip, 0, reference);
  const initialResource = applyKeyframeProperties(resource, startProps);
  const points = getKeyframeTimelinePoints(resource, clip);
  const compiledKeyframes: NonNullable<TimelineResourceClip["keyframes"]> = [];
  let previousProps = startProps;
  let handledTrimEnd = false;

  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!;
    if (point.timeMs <= 0) continue;
    const prevOriginal = index > 0 ? points[index - 1] : undefined;
    if (prevOriginal && prevOriginal.timeMs >= clip.duration) break;

    const crossesWindow = Boolean(prevOriginal && (prevOriginal.timeMs < 0 || point.timeMs > clip.duration));
    const trimmedSteps =
      crossesWindow && point.interpolation !== "step" ? parseStepsEasing(point.easing) : null;

    if (prevOriginal && trimmedSteps) {
      const visibleJumpTimes = getStepsJumpTimesMs(trimmedSteps, prevOriginal.timeMs, point.timeMs).filter(
        jt => jt > 0 && jt <= clip.duration
      );
      for (const jt of visibleJumpTimes) {
        const jtProps =
          jt === point.timeMs ? point.properties : getEffectiveKeyframePropertiesAtTime(resource, clip, jt, reference);
        const diff = diffKeyframeProperties(previousProps, jtProps);
        if (Object.keys(diff).length > 0 || jt === point.timeMs) {
          compiledKeyframes.push({
            id: jt === point.timeMs ? point.id : `${point.id}__step_${jt}`,
            timeMs: jt,
            properties: diff,
            interpolation: "step"
          });
          previousProps = jtProps;
        }
      }
      if (point.timeMs <= clip.duration && !compiledKeyframes.some(kf => kf.timeMs === point.timeMs)) {
        const diff = diffKeyframeProperties(previousProps, point.properties);
        compiledKeyframes.push({
          id: point.id,
          timeMs: point.timeMs,
          properties: diff,
          interpolation: "step"
        });
        previousProps = point.properties;
      }
      if (point.timeMs > clip.duration) {
        handledTrimEnd = true;
        break;
      }
      continue;
    }

    if (point.timeMs > clip.duration) continue;
    const diff = diffKeyframeProperties(previousProps, point.properties);
    let pointEasing = !isDefaultLinearEasing(point.easing) ? canonicalizeEasing(point.easing) ?? undefined : undefined;
    if (
      prevOriginal &&
      prevOriginal.timeMs < 0 &&
      point.interpolation !== "step" &&
      pointEasing
    ) {
      const span = point.timeMs - prevOriginal.timeMs;
      if (span > 0) {
        pointEasing = sliceEasingRange(pointEasing, (0 - prevOriginal.timeMs) / span, 1).easing;
      }
    }
    compiledKeyframes.push({
      id: point.id,
      timeMs: point.timeMs,
      properties: diff,
      interpolation: point.interpolation,
      ...(pointEasing ? { easing: pointEasing } : {})
    });
    previousProps = point.properties;
  }

  const nextAfterEndIndex = points.findIndex(point => point.timeMs > clip.duration);
  const nextAfterEnd = nextAfterEndIndex >= 0 ? points[nextAfterEndIndex] : undefined;
  const hasPointAtEnd = compiledKeyframes.some(keyframe => keyframe.timeMs === clip.duration);
  if (!handledTrimEnd && clip.duration > 0 && nextAfterEnd && nextAfterEnd.interpolation !== "step" && !hasPointAtEnd) {
    const endProps = getEffectiveKeyframePropertiesAtTime(resource, clip, clip.duration, reference);
    const diff = diffKeyframeProperties(previousProps, endProps);
    if (Object.keys(diff).length > 0) {
      const prevBeforeEnd = nextAfterEndIndex > 0 ? points[nextAfterEndIndex - 1] : undefined;
      const origStart = prevBeforeEnd ? prevBeforeEnd.timeMs : 0;
      const visibleStart = Math.max(0, origStart);
      const origSpan = nextAfterEnd.timeMs - origStart;
      const slicedEasing =
        origSpan > 0 && !isDefaultLinearEasing(nextAfterEnd.easing)
          ? sliceEasingRange(
              nextAfterEnd.easing,
              (visibleStart - origStart) / origSpan,
              (clip.duration - origStart) / origSpan
            ).easing
          : undefined;
      compiledKeyframes.push({
        id: "__trim_end__",
        timeMs: clip.duration,
        properties: diff,
        interpolation: "linear",
        ...(slicedEasing ? { easing: slicedEasing } : {})
      });
    }
  }

  // 去掉末尾不产生属性变化的纯占位保持点，避免生成多余的空 set 语句。
  while (
    compiledKeyframes.length > 0 &&
    Object.keys(compiledKeyframes[compiledKeyframes.length - 1]!.properties).length === 0
  ) {
    compiledKeyframes.pop();
  }

  return {
    clip: {
      ...clip,
      baseKeyframeTimeMs: undefined,
      keyframes: compiledKeyframes
    },
    resource: initialResource
  };
};

const appendKeyframeSets = (clip: TimelineClip, resource: AnyDanmu, write: WriteSet) => {
  const keyframes = normalizeKeyframes(clip.keyframes);
  const targetAlpha = resource.opacity ?? 1;
  const startDelayMs = Math.max(0, clip.startTime);

  let command: "set" | "then set" = "set";

  if (startDelayMs > 0) {
    write("set", {}, startDelayMs);
    write("then set", { opacity: targetAlpha }, 0);
    command = "then set";
  }

  let previousTimeMs = 0;
  keyframes.forEach(keyframe => {
    if (keyframe.easing !== undefined && !isValidEasing(keyframe.easing)) {
      throw new Error(`Unsupported keyframe easing: ${keyframe.easing}`);
    }
    const durationMs = Math.max(0, keyframe.timeMs - previousTimeMs);
    const properties = pickKeyframePropertiesForResource(resource, keyframe.properties);
    const unsupported = Object.keys(keyframe.properties).filter(key => !(key in properties));
    if (unsupported.length) throw new Error(`Unsupported keyframe properties: ${unsupported.join(", ")}`);
    const { z: _ignoredZ, ...basProperties } = properties;
    if (durationMs === 0 && Object.keys(basProperties).length === 0) return;
    // BAS 的文字和字号在 set 开始时切换，不能与前一段渐变共用时间。
    const { content, text, fontSize, ...continuous } = basProperties;
    const segmentEasing = !isDefaultLinearEasing(keyframe.easing)
      ? canonicalizeEasing(keyframe.easing) ?? undefined
      : undefined;
    if (keyframe.interpolation === "step") {
      if (durationMs > 0) {
        write(command, {}, durationMs);
        command = "then set";
      }
      write(command, basProperties, 0);
    } else {
      if (durationMs > 0 || Object.keys(continuous).length > 0) {
        write(
          command,
          continuous,
          durationMs,
          durationMs > 0 && Object.keys(continuous).length > 0 ? segmentEasing : undefined
        );
        command = "then set";
      }
      if (content !== undefined || text !== undefined || fontSize !== undefined) {
        write(command, { content, text, fontSize }, 0);
      }
    }
    command = "then set";
    previousTimeMs = keyframe.timeMs;
  });
};

const LEGACY_CLIP_UUID_RE = /^clip_([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/;

export const BUTTON_SCALE_RIG_SUFFIX = "_scale";

export const basNameForClip = (id: string) => {
  if (/^[A-Za-z0-9_]+$/.test(id) && !id.startsWith("encoded_") && !id.startsWith("u_")) {
    return `obj_${id}`;
  }
  const uuidMatch = id.match(LEGACY_CLIP_UUID_RE);
  if (uuidMatch) {
    return `obj_u_${uuidMatch[1]}${uuidMatch[2]}${uuidMatch[3]}${uuidMatch[4]}${uuidMatch[5]}`;
  }
  // 保留编码前缀，避免特殊字符 ID 与普通 ID 生成同名对象。
  return `obj_encoded_${Array.from(id, character => character.codePointAt(0)!.toString(16)).join("_") || "empty"}`;
};

const COMPACT_RESERVED_NAMES = new Set([
  "set",
  "def",
  "let",
  "then",
  "apply",
  "clone",
  "text",
  "button",
  "path",
  "av",
  "seek",
  "bangumi",
  "ms",
  "s",
  "m",
  "h"
]);

const compactNameAt = (index: number): string => {
  if (index < 26) return String.fromCharCode(97 + index);
  const shifted = index - 26;
  if (shifted < 260) return `${String.fromCharCode(97 + (shifted % 26))}${Math.floor(shifted / 26)}`;
  let value = shifted - 260;
  let suffix = "";
  do {
    suffix = String.fromCharCode(97 + (value % 26)) + suffix;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return `a${suffix}`;
};

export const createCompactNameAllocator = (ids: readonly string[]): Map<string, string> => {
  const names = new Map<string, string>();
  const used = new Set(COMPACT_RESERVED_NAMES);
  let index = 0;
  for (const id of ids) {
    if (names.has(id)) continue;
    let candidate = compactNameAt(index++);
    while (used.has(candidate) || used.has(`${candidate}_scale`) || used.has(`${candidate}_cam`)) {
      candidate = compactNameAt(index++);
    }
    names.set(id, candidate);
    used.add(candidate);
    used.add(`${candidate}_scale`);
    used.add(`${candidate}_cam`);
  }
  return names;
};

export const buttonScaleRigNameForClip = (id: string) => `${basNameForClip(id)}${BUTTON_SCALE_RIG_SUFFIX}`;

function hostSets(clip: TimelineResourceClip, resource: AnyDanmu): BasUnit[] {
  const units: BasUnit[] = [];
  const write: WriteSet = (command, properties, duration, easing) =>
    units.push({ command, properties, duration, ...(easing ? { easing } : {}) });
  if (clip.keyframes?.length) appendKeyframeSets(clip, resource, write);
  else if (clip.startTime > 0) {
    write("set", {}, clip.startTime);
    write("then set", { opacity: resource.opacity ?? 1 }, 0);
  } else if (clip.duration <= 0) write("set", {}, 0);
  return units;
}

const OPACITY_EASING_SAMPLE_STEP_MS = 50;

const isLimitUnattenuatedOn = (limitCurve: EffectPoint[], start: number, end: number): boolean => {
  if (opacityAt(limitCurve, start) < 1 - 1e-6 || opacityAt(limitCurve, end, true) < 1 - 1e-6) {
    return false;
  }
  return !limitCurve.some(point => point.at > start && point.at < end);
};

const TRANSFORM_KEYS = ["x", "y", "scale", "rotateX", "rotateY", "rotateZ"] as const;
type TransformKey = (typeof TRANSFORM_KEYS)[number];
const TRANSFORM_KEY_SET = new Set<string>(TRANSFORM_KEYS);
const TRANSFORM_EASING_SAMPLE_STEP_MS = 50;

interface HostTransformState {
  xPct: number;
  yPct: number;
  scale: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
}

interface HostTransformSegment {
  start: number;
  end: number;
  from: HostTransformState;
  to: HostTransformState;
  easing: string;
}

const formatPercentValue = (pct: number) => `${Number(pct.toFixed(4))}%`;
const roundTransformScalar = (val: number) => Number(val.toFixed(4));

const readHostTransformState = (resource: AnyDanmu, reference?: KeyframeReferenceSize): HostTransformState => {
  const ref =
    reference && reference.width > 0 && reference.height > 0 ? reference : DEFAULT_COORDINATE_REFERENCE;
  return {
    xPct: parsePercentOrPixels(resource.x ?? "0%", "x", ref),
    yPct: parsePercentOrPixels(resource.y ?? "0%", "y", ref),
    scale: typeof resource.scale === "number" && Number.isFinite(resource.scale) ? resource.scale : 1,
    rotateX: typeof resource.rotateX === "number" && Number.isFinite(resource.rotateX) ? resource.rotateX : 0,
    rotateY: typeof resource.rotateY === "number" && Number.isFinite(resource.rotateY) ? resource.rotateY : 0,
    rotateZ: typeof resource.rotateZ === "number" && Number.isFinite(resource.rotateZ) ? resource.rotateZ : 0
  };
};

const applyHostTransformPatch = (
  state: HostTransformState,
  props: SetProperties,
  reference?: KeyframeReferenceSize
): HostTransformState => {
  const ref =
    reference && reference.width > 0 && reference.height > 0 ? reference : DEFAULT_COORDINATE_REFERENCE;
  const next = { ...state };
  if (props.x !== undefined) next.xPct = parsePercentOrPixels(props.x, "x", ref);
  if (props.y !== undefined) next.yPct = parsePercentOrPixels(props.y, "y", ref);
  if (typeof props.scale === "number" && Number.isFinite(props.scale)) next.scale = props.scale;
  if (typeof props.rotateX === "number" && Number.isFinite(props.rotateX)) next.rotateX = props.rotateX;
  if (typeof props.rotateY === "number" && Number.isFinite(props.rotateY)) next.rotateY = props.rotateY;
  if (typeof props.rotateZ === "number" && Number.isFinite(props.rotateZ)) next.rotateZ = props.rotateZ;
  return next;
};

const quantizeCurveToTenths = (curve: EffectPoint[] | undefined): EffectPoint[] | undefined => {
  if (!curve?.length) return undefined;
  return curve.map(point => ({ at: roundKeyframeTime(point.at), value: point.value }));
};

/**
 * 将宿主 `x`/`y`/`scale`/`rotateX`/`rotateY`/`rotateZ` 关键帧与特效 `transformDelta` 曲线合流为
 * 单条 `"transform"` 串联 `set` 链，同时剥离其余属性保留为局部时间 `nonTransformUnits`。
 */
function composeTransformChains(
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  localUnits: BasUnit[],
  reference?: KeyframeReferenceSize
): {
  initialResource: AnyDanmu;
  nonTransformUnits: BasUnit[];
  transformUnits: BasUnit[];
} {
  const baseState = readHostTransformState(resource, reference);
  const hostSegments: HostTransformSegment[] = [];
  const hostZeroJumps = new Map<number, HostTransformState>();
  const nonTransformRaw: BasUnit[] = [];

  let cursor = 0;
  let running = { ...baseState };
  for (const unit of localUnits) {
    const start = roundKeyframeTime(cursor);
    const end = roundKeyframeTime(cursor + unit.duration);
    const transformProps: SetProperties = {};
    const restProps: SetProperties = {};
    for (const [key, val] of Object.entries(unit.properties)) {
      if (TRANSFORM_KEY_SET.has(key)) (transformProps as Record<string, unknown>)[key] = val;
      else (restProps as Record<string, unknown>)[key] = val;
    }
    nonTransformRaw.push({ ...unit, properties: restProps });

    const nextRunning = applyHostTransformPatch(running, transformProps, reference);
    if (unit.duration <= 0) {
      if (Object.keys(transformProps).length > 0) {
        hostZeroJumps.set(start, nextRunning);
      }
    } else {
      hostSegments.push({
        start,
        end,
        from: running,
        to: nextRunning,
        easing: canonicalizeEasing(unit.easing) ?? "linear"
      });
    }
    running = nextRunning;
    cursor = end;
  }

  while (nonTransformRaw.length > 0 && Object.keys(nonTransformRaw[nonTransformRaw.length - 1]!.properties).length === 0) {
    nonTransformRaw.pop();
  }

  const rawCurves = resolveTransformDeltaCurves(clip.effects, clip.duration);
  const dxCurve = quantizeCurveToTenths(rawCurves.dx);
  const dyCurve = quantizeCurveToTenths(rawCurves.dy);
  const scaleCurve = quantizeCurveToTenths(rawCurves.scaleFactor);
  const rotateXCurve = quantizeCurveToTenths(rawCurves.rotateX);
  const rotateYCurve = quantizeCurveToTenths(rawCurves.rotateY);
  const rotateZCurve = quantizeCurveToTenths(rawCurves.rotateZ);

  const evalHostAt = (timeMs: number, before: boolean): HostTransformState => {
    if (hostSegments.length === 0 && hostZeroJumps.size === 0) return baseState;
    let state = baseState;
    let lastSegEnd = -Infinity;
    for (const seg of hostSegments) {
      const zeroAtStart = hostZeroJumps.get(seg.start);
      if (zeroAtStart && (seg.start < timeMs || (!before && seg.start === timeMs))) {
        state = zeroAtStart;
      }
      if (timeMs < seg.start || (before && timeMs === seg.start)) return state;
      if (timeMs < seg.end || (before && timeMs === seg.end)) {
        const span = seg.end - seg.start;
        if (span <= 0) return seg.to;
        const stepsEasing = parseStepsEasing(seg.easing);
        let eased: number;
        if (stepsEasing) {
          eased = 0;
          for (const jump of getStepsJumpEvents(stepsEasing, seg.start, seg.end)) {
            const jt = roundKeyframeTime(jump.timeMs);
            if (jt < timeMs || (!before && jt === timeMs)) {
              eased = jump.progress;
            }
          }
        } else {
          const progress = Math.min(1, Math.max(0, (timeMs - seg.start) / span));
          eased = evaluateEasing(seg.easing, progress);
        }
        return {
          xPct: seg.from.xPct + (seg.to.xPct - seg.from.xPct) * eased,
          yPct: seg.from.yPct + (seg.to.yPct - seg.from.yPct) * eased,
          scale: seg.from.scale + (seg.to.scale - seg.from.scale) * eased,
          rotateX: seg.from.rotateX + (seg.to.rotateX - seg.from.rotateX) * eased,
          rotateY: seg.from.rotateY + (seg.to.rotateY - seg.from.rotateY) * eased,
          rotateZ: seg.from.rotateZ + (seg.to.rotateZ - seg.from.rotateZ) * eased
        };
      }
      state = seg.to;
      lastSegEnd = seg.end;
    }
    for (const [jumpTime, jumpState] of hostZeroJumps) {
      if (jumpTime >= lastSegEnd && (jumpTime < timeMs || (!before && jumpTime === timeMs))) {
        state = jumpState;
      }
    }
    return state;
  };

  const evalComposedAt = (timeMs: number, before: boolean): HostTransformState => {
    const host = evalHostAt(timeMs, before);
    const dx = dxCurve ? opacityAt(dxCurve, timeMs, before) : 0;
    const dy = dyCurve ? opacityAt(dyCurve, timeMs, before) : 0;
    const sf = scaleCurve ? opacityAt(scaleCurve, timeMs, before) : 1;
    const drx = rotateXCurve ? opacityAt(rotateXCurve, timeMs, before) : 0;
    const dry = rotateYCurve ? opacityAt(rotateYCurve, timeMs, before) : 0;
    const drz = rotateZCurve ? opacityAt(rotateZCurve, timeMs, before) : 0;
    return {
      xPct: host.xPct + dx,
      yPct: host.yPct + dy,
      scale: resource.type === "text" ? Math.max(0, host.scale * sf) : host.scale,
      rotateX: resource.type === "text" ? host.rotateX + drx : host.rotateX,
      rotateY: resource.type === "text" ? host.rotateY + dry : host.rotateY,
      rotateZ: resource.type === "text" ? host.rotateZ + drz : host.rotateZ
    };
  };

  const allowedKeys: readonly TransformKey[] =
    resource.type === "text" ? TRANSFORM_KEYS : (["x", "y"] as const);

  const formatState = (state: HostTransformState): HostTransformState => ({
    xPct: Number(state.xPct.toFixed(4)),
    yPct: Number(state.yPct.toFixed(4)),
    scale: roundTransformScalar(state.scale),
    rotateX: roundTransformScalar(state.rotateX),
    rotateY: roundTransformScalar(state.rotateY),
    rotateZ: roundTransformScalar(state.rotateZ)
  });

  const diffStates = (prev: HostTransformState, next: HostTransformState): SetProperties => {
    const a = formatState(prev);
    const b = formatState(next);
    const diff: SetProperties = {};
    for (const key of allowedKeys) {
      if (key === "x" && a.xPct !== b.xPct) diff.x = formatPercentValue(b.xPct);
      else if (key === "y" && a.yPct !== b.yPct) diff.y = formatPercentValue(b.yPct);
      else if (key === "scale" && a.scale !== b.scale) diff.scale = b.scale;
      else if (key === "rotateX" && a.rotateX !== b.rotateX) diff.rotateX = b.rotateX;
      else if (key === "rotateY" && a.rotateY !== b.rotateY) diff.rotateY = b.rotateY;
      else if (key === "rotateZ" && a.rotateZ !== b.rotateZ) diff.rotateZ = b.rotateZ;
    }
    return diff;
  };

  const clipEnd = roundKeyframeTime(clip.duration);
  const breakpointSet = new Set<number>([0, clipEnd]);
  for (const seg of hostSegments) {
    breakpointSet.add(seg.start);
    breakpointSet.add(seg.end);
    const stepsEasing = parseStepsEasing(seg.easing);
    if (stepsEasing) {
      for (const jump of getStepsJumpEvents(stepsEasing, seg.start, seg.end)) {
        const jt = roundKeyframeTime(jump.timeMs);
        if (jt >= 0 && jt <= clipEnd) breakpointSet.add(jt);
      }
    }
  }
  for (const jt of hostZeroJumps.keys()) {
    if (jt >= 0 && jt <= clipEnd) breakpointSet.add(jt);
  }
  for (const curve of [dxCurve, dyCurve, scaleCurve, rotateXCurve, rotateYCurve, rotateZCurve]) {
    if (!curve) continue;
    for (const point of curve) {
      if (point.at >= 0 && point.at <= clipEnd) breakpointSet.add(point.at);
    }
  }
  const breakpoints = [...breakpointSet].filter(t => t >= 0 && t <= clipEnd).sort((a, b) => a - b);

  const initialComposed = evalComposedAt(0, true);
  const initialFormatted = formatState(initialComposed);
  const baseFormatted = formatState(baseState);
  const initialResource: AnyDanmu = { ...resource };
  if (initialFormatted.xPct !== baseFormatted.xPct) initialResource.x = formatPercentValue(initialFormatted.xPct);
  if (initialFormatted.yPct !== baseFormatted.yPct) initialResource.y = formatPercentValue(initialFormatted.yPct);
  if (resource.type === "text") {
    if (initialFormatted.scale !== baseFormatted.scale) initialResource.scale = initialFormatted.scale;
    if (initialFormatted.rotateX !== baseFormatted.rotateX) initialResource.rotateX = initialFormatted.rotateX;
    if (initialFormatted.rotateY !== baseFormatted.rotateY) initialResource.rotateY = initialFormatted.rotateY;
    if (initialFormatted.rotateZ !== baseFormatted.rotateZ) initialResource.rotateZ = initialFormatted.rotateZ;
  }

  const transformUnits: BasUnit[] = [];
  let currentState = initialComposed;
  let writtenTime = 0;

  const writeTransform = (fromTime: number, toTime: number, nextState: HostTransformState, easing?: string) => {
    const props = diffStates(currentState, nextState);
    if (Object.keys(props).length === 0) return;
    const waitMs = roundKeyframeTime(fromTime - writtenTime);
    if (transformUnits.length === 0 && clip.startTime > 0) {
      transformUnits.push({
        command: "set",
        properties: {},
        duration: roundKeyframeTime(clip.startTime + fromTime)
      });
    } else if (waitMs > 0) {
      transformUnits.push({
        command: transformUnits.length ? "then set" : "set",
        properties: {},
        duration: waitMs
      });
    }
    transformUnits.push({
      command: transformUnits.length ? "then set" : "set",
      properties: props,
      duration: roundKeyframeTime(toTime - fromTime),
      ...(easing && !isDefaultLinearEasing(easing) ? { easing } : {})
    });
    writtenTime = toTime;
    currentState = nextState;
  };

  const zeroAtStart = evalComposedAt(0, false);
  writeTransform(0, 0, zeroAtStart);

  const curveVaries = (curve: EffectPoint[] | undefined, t0: number, t1: number) =>
    Boolean(curve && Math.abs(opacityAt(curve, t1, true) - opacityAt(curve, t0, false)) > 1e-6);

  for (let i = 0; i < breakpoints.length - 1; i += 1) {
    const t0 = breakpoints[i]!;
    const t1 = breakpoints[i + 1]!;
    if (t1 <= t0) continue;

    const hostSeg = hostSegments.find(seg => seg.start <= t0 + 1e-6 && seg.end >= t1 - 1e-6);
    const hasNonlinearHostEasing = Boolean(
      hostSeg && !isDefaultLinearEasing(hostSeg.easing) && !parseStepsEasing(hostSeg.easing)
    );
    const scaleDeltaVaries = curveVaries(scaleCurve, t0, t1);
    const anyDeltaVaries =
      curveVaries(dxCurve, t0, t1) ||
      curveVaries(dyCurve, t0, t1) ||
      scaleDeltaVaries ||
      curveVaries(rotateXCurve, t0, t1) ||
      curveVaries(rotateYCurve, t0, t1) ||
      curveVaries(rotateZCurve, t0, t1);
    const hostScaleVaries = Boolean(hostSeg && Math.abs(hostSeg.to.scale - hostSeg.from.scale) > 1e-6);

    const endBeforeState = evalComposedAt(t1, true);
    if (!anyDeltaVaries) {
      let preservedEasing: string | undefined;
      if (hostSeg && hasNonlinearHostEasing) {
        const span = hostSeg.end - hostSeg.start;
        preservedEasing =
          span > 0
            ? sliceEasingRange(hostSeg.easing, (t0 - hostSeg.start) / span, (t1 - hostSeg.start) / span).easing
            : hostSeg.easing;
      }
      writeTransform(t0, t1, endBeforeState, preservedEasing);
    } else if (
      hasNonlinearHostEasing ||
      (scaleDeltaVaries && (hostScaleVaries || rawCurves.hasConcurrentScaleFactors))
    ) {
      const steps = Math.max(2, Math.ceil((t1 - t0) / TRANSFORM_EASING_SAMPLE_STEP_MS));
      let prevT = t0;
      for (let step = 1; step <= steps; step += 1) {
        const nextT = step === steps ? t1 : roundKeyframeTime(t0 + ((t1 - t0) * step) / steps);
        if (nextT <= prevT) continue;
        const nextState = step === steps ? endBeforeState : evalComposedAt(nextT, true);
        writeTransform(prevT, nextT, nextState);
        prevT = nextT;
      }
    } else {
      writeTransform(t0, t1, endBeforeState);
    }

    const endAfterState = evalComposedAt(t1, false);
    writeTransform(t1, t1, endAfterState);
  }

  return {
    initialResource,
    nonTransformUnits: nonTransformRaw,
    transformUnits
  };
}

const collectTransformDeltaBreakpoints = (
  clip: TimelineResourceClip
): { boundaries: number[]; hardBreaks: number[] } => {
  const curves = resolveTransformDeltaCurves(clip.effects, clip.duration);
  const boundaries = new Set<number>();
  const hardBreaks = new Set<number>();
  for (const curve of [curves.dx, curves.dy, curves.scaleFactor, curves.rotateX, curves.rotateY, curves.rotateZ]) {
    if (!curve) continue;
    for (let i = 0; i < curve.length; i += 1) {
      const pt = curve[i]!;
      boundaries.add(pt.at);
      if (i > 0 && Math.abs(pt.at - curve[i - 1]!.at) <= 1e-6 && Math.abs(pt.value - curve[i - 1]!.value) > 1e-6) {
        hardBreaks.add(pt.at);
      }
    }
  }
  return {
    boundaries: [...boundaries].sort((a, b) => a - b),
    hardBreaks: [...hardBreaks].sort((a, b) => a - b)
  };
};

// 将宿主已有的透明度与其他属性分开输出，让播放器只收到一条 alpha 链。
function composeOpacityChains(
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  units: BasUnit[],
  extraOpacityLimits?: EffectPoint[]
): { initial: number; otherUnits: BasUnit[]; alphaUnits: BasUnit[] } {
  const base = resource.opacity ?? 1;
  const otherUnits: BasUnit[] = [];
  const alphaUnits: BasUnit[] = [];
  const unitCurve = applyOpacityLimits(
    [{ at: 0, value: 1 }, ...(clip.duration > 0 ? [{ at: clip.duration, value: 1 }] : [])],
    clip.effects ?? [],
    clip.duration
  );
  const combinedLimitCurve = extraOpacityLimits?.length
    ? clip.duration === 0
      ? [{ at: 0, value: opacityAt(unitCurve, 0) * opacityAt(extraOpacityLimits, 0) }]
      : multiplyCurve(unitCurve, extraOpacityLimits)
    : unitCurve;

  let alpha: EffectPoint[] = [{ at: 0, value: base }];
  let time = 0;
  let previous: number | undefined;
  const curve: EffectPoint[] = [];
  const preservedAlphaEasings = new Map<string, string>();
  const other = units.map(unit => {
    const { opacity, ...properties } = unit.properties;
    if (opacity !== undefined) {
      const startTime = time;
      const endTime = time + unit.duration;
      const fromVal = previous ?? opacityAt(alpha, startTime);
      const hasEasing = unit.duration > 0 && !isDefaultLinearEasing(unit.easing);
      if (hasEasing && isLimitUnattenuatedOn(combinedLimitCurve, startTime, endTime)) {
        // 与特效/近裁剪区间无重叠，直接透传原缓动。
        curve.push({ at: startTime, value: fromVal }, { at: endTime, value: opacity });
        preservedAlphaEasings.set(`${startTime}:${endTime}`, unit.easing!);
      } else if (hasEasing) {
        const stepsEasing = parseStepsEasing(unit.easing);
        if (stepsEasing) {
          // steps(...) 与 opacityLimit 重叠时按阶梯跳变时刻生成同时刻前后点对，避免 50ms 线性渐变抹平阶梯。
          let currentVal = fromVal;
          curve.push({ at: startTime, value: currentVal });
          for (const jump of getStepsJumpEvents(stepsEasing, startTime, endTime)) {
            const nextVal = Math.min(1, Math.max(0, fromVal + (opacity - fromVal) * jump.progress));
            if (jump.timeMs > startTime) {
              curve.push({ at: jump.timeMs, value: currentVal });
            }
            if (nextVal !== currentVal) {
              curve.push({ at: jump.timeMs, value: nextVal });
              currentVal = nextVal;
            }
          }
          if (curve[curve.length - 1]!.at < endTime) {
            curve.push({ at: endTime, value: currentVal });
          }
        } else {
          // 连续曲线与 opacityLimit 存在重叠，按细步长采样宿主缓动曲线后再与特效合流。
          curve.push({ at: startTime, value: fromVal });
          const steps = Math.max(2, Math.ceil(unit.duration / OPACITY_EASING_SAMPLE_STEP_MS));
          for (let step = 1; step < steps; step += 1) {
            const sampleAt = Number((startTime + (unit.duration * step) / steps).toFixed(4));
            const eased = evaluateEasing(unit.easing, step / steps);
            const sampledValue = Math.min(1, Math.max(0, fromVal + (opacity - fromVal) * eased));
            curve.push({ at: sampleAt, value: sampledValue });
          }
          curve.push({ at: endTime, value: opacity });
        }
      } else {
        curve.push({ at: startTime, value: fromVal }, { at: endTime, value: opacity });
      }
      previous = opacity;
    }
    time += unit.duration;
    return { ...unit, properties };
  });
  if (curve.length) {
    const start = curve[0]!.at;
    const before = opacityAt(alpha, start, true);
    alpha = [...alpha.filter(point => point.at < start), { at: start, value: before }, ...curve];
  }
  if (other.some(unit => Object.keys(unit.properties).length)) {
    if (clip.startTime > 0) {
      otherUnits.push({ command: "set", properties: {}, duration: clip.startTime });
      other[0]!.command = "then set";
    }
    otherUnits.push(...other);
  }
  const end = opacityAt(alpha, clip.duration);
  alpha = [...alpha.filter(point => point.at <= clip.duration), { at: clip.duration, value: end }];
  let limited = applyOpacityLimits(alpha, clip.effects ?? [], clip.duration);
  if (extraOpacityLimits?.length) {
    limited =
      clip.duration === 0
        ? [{ at: 0, value: opacityAt(limited, 0) * opacityAt(extraOpacityLimits, 0) }]
        : multiplyCurve(limited, extraOpacityLimits);
  }
  const initial = opacityAt(limited, 0);
  let command: BasUnit["command"] = "set";
  const writeAlpha = (properties: SetProperties, duration: number, easing?: string) => {
    alphaUnits.push({ command, properties, duration, ...(easing ? { easing } : {}) });
    command = "then set";
  };
  if (clip.startTime > 0) {
    writeAlpha({}, clip.startTime);
    if (initial !== 0) writeAlpha({ opacity: initial }, 0);
  }
  let previousPoint = { at: 0, value: initial };
  let writtenTime = 0;
  for (const point of limited) {
    if (point.at === 0) continue;
    if (point.value !== previousPoint.value) {
      if (writtenTime < previousPoint.at) writeAlpha({}, previousPoint.at - writtenTime);
      const preserved = preservedAlphaEasings.get(`${previousPoint.at}:${point.at}`);
      writeAlpha({ opacity: Number(point.value.toFixed(6)) }, point.at - previousPoint.at, preserved);
      writtenTime = point.at;
    }
    previousPoint = point;
  }
  // def 的时长维持末值；零时长对象需要显式 set 才不会被播放器扩成 4 秒。
  if (clip.duration === 0 && !otherUnits.length && !alphaUnits.length) writeAlpha({}, 0);
  return { initial, otherUnits, alphaUnits };
}

// BAS 支持在 set 中通过 CSS @keyframes 动态切换或平滑渐变 text/button 的 color；只覆盖部分区间的颜色特效用独立 set 链在边界切换。
function effectColorChain(clip: TimelineResourceClip, resource: AnyDanmu) {
  const segments = effectColorSegments(clip.effects ?? [], clip.duration);
  const hasColorEffect = segments.some(seg => seg.fromColor !== undefined || seg.toColor !== undefined);
  if (!hasColorEffect) {
    return { initialColor: undefined, units: [] as BasUnit[], hasAnimatedColor: false };
  }

  const isText = resource.type === "text";
  const defaults = resolveDanmuDefaults(resource) as unknown as Record<string, unknown>;
  const baseColor = normalizeColor(isText ? defaults.color : defaults.textColor) ?? (isText ? 0xffffff : 0x000000);
  const initialColor = isText ? segments[0]?.fromColor : undefined;

  const units: BasUnit[] = [];
  let hasAnimatedColor = false;
  let currentColor = isText ? (initialColor ?? baseColor) : baseColor;
  let hasColorInChain = isText;
  let timeMs = 0;

  const advanceHoldTo = (targetAbsoluteMs: number) => {
    const gap = roundKeyframeTime(targetAbsoluteMs - timeMs);
    if (gap > 0) {
      units.push({ command: units.length ? "then set" : "set", properties: {}, duration: gap });
      timeMs = roundKeyframeTime(timeMs + gap);
    }
  };

  for (const seg of segments) {
    const segStartAbs = clip.startTime + seg.startMs;
    const segDuration = roundKeyframeTime(seg.endMs - seg.startMs);
    const fromColor = seg.fromColor ?? baseColor;
    const toColor = seg.toColor ?? baseColor;

    if (segDuration <= 0 || fromColor === toColor) {
      if (!hasColorInChain ? fromColor !== baseColor : currentColor !== fromColor) {
        advanceHoldTo(segStartAbs);
        units.push({ command: units.length ? "then set" : "set", properties: { color: fromColor }, duration: 0 });
        currentColor = fromColor;
        hasColorInChain = true;
        hasAnimatedColor = true;
      }
      continue;
    }

    advanceHoldTo(segStartAbs);
    if (!hasColorInChain || currentColor !== fromColor) {
      units.push({ command: units.length ? "then set" : "set", properties: { color: fromColor }, duration: 0 });
      currentColor = fromColor;
      hasColorInChain = true;
    }
    units.push({
      command: units.length ? "then set" : "set",
      properties: { color: toColor },
      duration: segDuration
    });
    currentColor = toColor;
    timeMs = roundKeyframeTime(timeMs + segDuration);
    hasAnimatedColor = true;
  }

  return {
    initialColor,
    units,
    hasAnimatedColor
  };
}

// BAS 支持在 set 中通过 0s 瞬时切换 text.content / button.text；打字机特效在独立链输出字符跳变，并经 resolveTransienceSafeChains 保序合流。
function effectTypewriterChain(clip: TimelineResourceClip, resource: AnyDanmu) {
  const field = resource.type === "button" ? ("text" as const) : resource.type === "text" ? ("content" as const) : null;
  const hasTypewriter = Boolean(field && hasTextContentEffect(clip.effects));
  if (!field || !hasTypewriter) {
    return {
      field,
      baseText: "",
      hasTypewriter: false,
      initialText: undefined as string | undefined,
      units: [] as BasUnit[],
      hasAnimatedText: false
    };
  }

  const baseText = (resolveDanmuDefaults(resource) as { content?: string; text?: string })[field] ?? "";
  const segments = effectTextSegments(clip.effects ?? [], baseText, clip.duration);
  const [first, ...changes] = segments;
  const units: BasUnit[] = [];
  let hasAnimatedText = false;
  let previousText = first?.text ?? baseText;
  let time = 0;

  for (const { at, text } of changes) {
    const nextValue = text ?? baseText;
    if (!nextValue || nextValue === previousText) continue;
    previousText = nextValue;
    const absolute = clip.startTime + at;
    units.push({ command: units.length ? "then set" : "set", properties: {}, duration: absolute - time });
    units.push({ command: "then set", properties: { [field]: nextValue }, duration: 0 });
    hasAnimatedText = true;
    time = absolute;
  }

  return {
    field,
    baseText,
    hasTypewriter: true,
    initialText: first?.text,
    units,
    hasAnimatedText
  };
}

// bas.js 跨链争用同一属性时会整组覆盖，宿主关键帧动画已写入 color / content / text 时不能再由特效驱动同通道。
const hasHostAnimatedColor = (units: BasUnit[]) =>
  units.some(unit => "color" in unit.properties && unit.properties.color !== undefined);

// splitClipAnimation 会在切分点回填未变更的基础属性快照，仅当宿主关键帧实际改变了文案时才视为冲突。
const hasHostAnimatedText = (units: BasUnit[], field: "content" | "text", baseText: string) =>
  units.some(unit => {
    const value = (unit.properties as Record<string, unknown>)[field];
    return value !== undefined && value !== baseText;
  });

const stripRedundantHostText = (units: BasUnit[], field: "content" | "text"): BasUnit[] => {
  const result: BasUnit[] = [];
  for (const unit of units) {
    if (!(field in unit.properties)) {
      result.push(unit);
      continue;
    }
    const { [field]: _ignored, ...rest } = unit.properties as Record<string, unknown>;
    if (unit.duration === 0 && Object.keys(rest).length === 0) continue;
    result.push({
      ...unit,
      command: result.length ? "then set" : "set",
      properties: rest as SetProperties
    });
  }
  return result;
};

/** 返回特效区间与宿主关键帧争用的属性名；没有冲突时返回 null。resource 需已合并片段 overrides。 */
export const findEffectTimingConflict = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  reference?: KeyframeReferenceSize
) => {
  const styledResource = { ...resource, ...resolveEffectDefStyle(clip.effects) } as AnyDanmu;
  const colorChain = effectColorChain(clip, styledResource);
  const typewriterChain = effectTypewriterChain(clip, styledResource);
  if (!colorChain.hasAnimatedColor && !typewriterChain.hasTypewriter) return null;
  const compiled = resolveCompiledAnimation(clip, styledResource, reference);
  const initialResource =
    colorChain.initialColor !== undefined && compiled.resource.type === "text"
      ? { ...compiled.resource, color: colorChain.initialColor }
      : compiled.resource;
  const host = hostSets(compiled.clip, initialResource);
  if (colorChain.hasAnimatedColor && hasHostAnimatedColor(host)) return "color";
  if (
    typewriterChain.hasTypewriter &&
    typewriterChain.field &&
    hasHostAnimatedText(host, typewriterChain.field, typewriterChain.baseText)
  ) {
    return typewriterChain.field;
  }
  return null;
};

const CAMERA_RIG_KEYS = ["x", "y", "scale", "rotateX", "rotateY", "rotateZ"] as const;
const BUTTON_SCALE_RIG_KEYS = ["x", "y"] as const;
const SCALE_UNIT_EPSILON = 1e-4;

const hasAnimatedPosition = (clip: TimelineResourceClip) =>
  (clip.keyframes ?? []).some(
    keyframe => keyframe.properties.x !== undefined || keyframe.properties.y !== undefined
  );

const hasNonUnitScale = (resource: AnyDanmu) => Math.abs((resource.scale ?? 1) - 1) > SCALE_UNIT_EPSILON;

// 拆分属性时保留空关键帧作为保持点，只裁掉末尾无变化的部分。
const filterKeyframeKeys = (keyframes: TimelineKeyframe[] | undefined, keep: (key: string) => boolean) => {
  const result = (keyframes ?? []).map(keyframe => ({
    ...keyframe,
    properties: Object.fromEntries(
      Object.entries(keyframe.properties).filter(([key]) => keep(key))
    ) as TimelineKeyframeProperties
  }));
  while (result.length && !Object.keys(result[result.length - 1]!.properties).length) result.pop();
  return result;
};

// 近裁剪可见率与宿主透明度相乘，与预览的逐帧求值保持一致。
const multiplyCurve = (host: EffectPoint[], factor: EffectPoint[]) =>
  [...new Set([...host, ...factor].map(point => point.at))]
    .sort((a, b) => a - b)
    .flatMap(at => {
      const before = opacityAt(host, at, true) * opacityAt(factor, at, true);
      const after = opacityAt(host, at) * opacityAt(factor, at);
      return before === after ? [{ at, value: after }] : [{ at, value: before }, { at, value: after }];
    });

/**
 * 为无法直接承担完整 CSS 变换链的 button/path 生成不可见 text 支架：
 * - 3D 摄像机支架：button/path 自身的 rotateX/Y/Z 不进入变换链，由父 text 承载位置、缩放与三轴旋转；
 * - 按钮缩放支架：public/bas.js 的 DefButton keyframesTemplate 仅输出 translate 而省略 scale，
 *   当按钮存在静态 scale !== 1 且含 x/y 位移动画时，由父 text 承载 x/y 动画与 scale（设 textShadow = 0 避免阴影继承）。
 * 支架从 0 秒存在到片段结束：父级动画结束时 BAS 会连同子元素一起移除。
 */
const compileTransformRig = (
  clip: TimelineResourceClip,
  baked: AnyDanmu,
  rigName: string,
  keys: readonly string[],
  options: { textShadow?: number; format?: BasExportFormat } = {}
): CompiledObject => {
  const format = options.format ?? "readable";
  const rig: AnyDanmu = {
    id: `${baked.id}__rig`,
    type: "text",
    content: "\u200b",
    x: baked.x,
    y: baked.y,
    scale: baked.scale,
    rotateX: baked.rotateX,
    rotateY: baked.rotateY,
    rotateZ: baked.rotateZ,
    anchorX: 0,
    anchorY: 0,
    ...(options.textShadow !== undefined ? { textShadow: options.textShadow } : {}),
    ...(baked.zIndex !== undefined ? { zIndex: baked.zIndex } : {})
  };
  const keyframes = filterKeyframeKeys(clip.keyframes, key => keys.includes(key));
  const units = hostSets({ ...clip, startTime: 0, keyframes, effects: undefined }, rig);
  const lead: BasUnit[] = clip.startTime > 0 ? [{ command: "set", properties: {}, duration: clip.startTime }] : [];
  const chain = [...lead, ...units].map((unit, index) => ({ ...unit, command: index ? "then set" : "set" }) as BasUnit);
  const lifetime = clip.startTime + clip.duration;
  const used = chain.reduce((sum, unit) => sum + unit.duration, 0);
  if (lifetime - used > 0.5) {
    chain.push({ command: chain.length ? "then set" : "set", properties: {}, duration: lifetime - used });
  }
  const serialized = chain
    .map(unit => formatSetStatement(unit.command, rigName, unit.properties, unit.duration, unit.easing, format))
    .join(format === "compact" ? " " : "");
  return {
    ...collectCompiledDefinitionFields(rig, rigName, lifetime, 0, format),
    animation: serialized + (format === "compact" ? "\n" : "")
  };
};

const compileTransformRigFromUnits = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  rigName: string,
  localUnits: BasUnit[],
  options: { textShadow?: number; format?: BasExportFormat } = {}
): CompiledObject => {
  const format = options.format ?? "readable";
  const rig: AnyDanmu = {
    id: `${resource.id}__rig`,
    type: "text",
    content: "\u200b",
    x: resource.x,
    y: resource.y,
    scale: resource.scale,
    rotateX: resource.rotateX,
    rotateY: resource.rotateY,
    rotateZ: resource.rotateZ,
    anchorX: 0,
    anchorY: 0,
    ...(options.textShadow !== undefined ? { textShadow: options.textShadow } : {}),
    ...(resource.zIndex !== undefined ? { zIndex: resource.zIndex } : {})
  };
  const chain = [...localUnits];
  const lifetime = clip.startTime + clip.duration;
  const used = chain.reduce((sum, unit) => sum + unit.duration, 0);
  if (lifetime - used > 0.5) {
    chain.push({ command: chain.length ? "then set" : "set", properties: {}, duration: lifetime - used });
  }
  const serialized = chain
    .map(unit => formatSetStatement(unit.command, rigName, unit.properties, unit.duration, unit.easing, format))
    .join(format === "compact" ? " " : "");
  return {
    ...collectCompiledDefinitionFields(rig, rigName, lifetime, 0, format),
    animation: serialized + (format === "compact" ? "\n" : "")
  };
};

const compileCameraRig = (
  clip: TimelineResourceClip,
  baked: AnyDanmu,
  rigName: string,
  format: BasExportFormat = "readable"
): CompiledObject => compileTransformRig(clip, baked, rigName, CAMERA_RIG_KEYS, { format });

const compileButtonScaleRig = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  rigName: string,
  format: BasExportFormat = "readable"
): CompiledObject => compileTransformRig(clip, resource, rigName, BUTTON_SCALE_RIG_KEYS, { textShadow: 0, format });

const isInstantUnit = (unit: BasUnit): boolean =>
  Object.entries(unit.properties).some(
    ([key, value]) => INSTANT_PROPERTY_KEYS.has(key) && value !== undefined
  );

const isTransienceScheduleSafe = (chains: BasUnit[][]): boolean => {
  const schedule: Array<{ endSec: number; isInstant: boolean }> = [];
  for (const chain of chains) {
    let cursorSec = 0;
    for (const unit of chain) {
      const endSec = Number((cursorSec + quantizeBasSeconds(unit.duration)).toFixed(6));
      schedule.push({ endSec, isInstant: isInstantUnit(unit) });
      cursorSec = endSec;
    }
  }
  for (let idx = 0; idx < schedule.length; idx += 1) {
    const item = schedule[idx]!;
    if (!item.isInstant) continue;
    const targetSec = item.endSec;
    const nBefore = schedule.filter(entry => entry.endSec < targetSec - 1e-9).length;
    const kAt = schedule.filter(entry => Math.abs(entry.endSec - targetSec) <= 1e-9).length;
    if (targetSec <= 1e-9) {
      if (idx > kAt) return false;
    } else if (idx < nBefore + 1 || idx > nBefore + kAt) {
      return false;
    }
  }
  return true;
};

const doesContinuousSpanCrossBoundaries = (primaryChain: BasUnit[], otherChains: BasUnit[][]): boolean => {
  const otherBoundaries = new Set<number>();
  for (const chain of otherChains) {
    let cursor = 0;
    for (const unit of chain) {
      otherBoundaries.add(roundKeyframeTime(cursor));
      cursor = roundKeyframeTime(cursor + unit.duration);
      otherBoundaries.add(cursor);
    }
  }
  let cursor = 0;
  for (const unit of primaryChain) {
    const start = roundKeyframeTime(cursor);
    const end = roundKeyframeTime(cursor + unit.duration);
    const hasContinuousProps =
      unit.duration > 0 &&
      Object.entries(unit.properties).some(
        ([key, value]) => !INSTANT_PROPERTY_KEYS.has(key) && value !== undefined
      );
    if (hasContinuousProps) {
      for (const boundary of otherBoundaries) {
        if (boundary > start + 1e-6 && boundary < end - 1e-6) return true;
      }
    }
    cursor = end;
  }
  return false;
};

const canInterpolateSegmentProperty = (
  key: string,
  from: unknown,
  to: unknown,
  reference?: KeyframeReferenceSize
): boolean => {
  if (key === "color") return true;
  if (!NUMERIC_INTERPOLATION_KEYS.has(key as AnimatableKey)) return false;
  if (key === "x" || key === "y") {
    const fromPercent = typeof from === "string" && from.trim().endsWith("%");
    const toPercent = typeof to === "string" && to.trim().endsWith("%");
    if (fromPercent !== toPercent) {
      const size = key === "x" ? reference?.width : reference?.height;
      return Boolean(size && Number.isFinite(size) && size > 0);
    }
  }
  return true;
};

interface TimedChainSpan {
  start: number;
  end: number;
  fromProps: Record<string, unknown>;
  toProps: SetProperties;
  easing: string;
}

const mergeChainsIntoSerial = (
  chains: BasUnit[][],
  resource: AnyDanmu,
  startTimeMs: number,
  reference?: KeyframeReferenceSize
): BasUnit[] | null => {
  const defaults = resolveDanmuDefaults(resource) as unknown as Record<string, unknown>;
  const initialOpacity = startTimeMs > 0 ? 0 : ((resource.opacity as number | undefined) ?? 1);
  const zeroEventsByTime = new Map<number, SetProperties>();
  const chainSpans: TimedChainSpan[][] = [];
  const boundaries = new Set<number>([0]);

  const rawChainMeta = chains.map(chain => {
    const times = new Set<number>([0]);
    const activeSpans: Array<{ start: number; end: number; easing: string }> = [];
    let cursor = 0;
    for (const unit of chain) {
      const start = roundKeyframeTime(cursor);
      const end = roundKeyframeTime(cursor + unit.duration);
      times.add(start);
      times.add(end);
      if (unit.duration > 0 && Object.keys(unit.properties).length > 0) {
        activeSpans.push({ start, end, easing: canonicalizeEasing(unit.easing) ?? "linear" });
      }
      cursor = end;
    }
    return { times, activeSpans };
  });

  for (let chainIndex = 0; chainIndex < chains.length; chainIndex += 1) {
    const chain = chains[chainIndex]!;
    const currentProps: Record<string, unknown> = { ...defaults, opacity: initialOpacity };
    const spans: TimedChainSpan[] = [];
    let cursor = 0;
    for (const unit of chain) {
      const start = roundKeyframeTime(cursor);
      const end = roundKeyframeTime(cursor + unit.duration);
      boundaries.add(start);
      boundaries.add(end);
      if (unit.duration <= 0) {
        const existing = zeroEventsByTime.get(start) ?? {};
        zeroEventsByTime.set(start, { ...existing, ...unit.properties });
        Object.assign(currentProps, unit.properties);
      } else {
        const stepsEasing = Object.keys(unit.properties).length > 0 ? parseStepsEasing(unit.easing) : null;
        const canonicalSteps = stepsEasing ? formatStepsEasing(stepsEasing) : null;
        const conflictsWithOtherChain =
          Boolean(stepsEasing) &&
          rawChainMeta.some((meta, otherIndex) => {
            if (otherIndex === chainIndex) return false;
            for (const boundary of meta.times) {
              if (boundary > start + 1e-6 && boundary < end - 1e-6) return true;
            }
            return meta.activeSpans.some(
              other => other.end > start + 1e-6 && other.start < end - 1e-6 && other.easing !== canonicalSteps
            );
          });

        if (stepsEasing && conflictsWithOtherChain) {
          for (const [key, toVal] of Object.entries(unit.properties)) {
            if (toVal !== undefined && !canInterpolateSegmentProperty(key, currentProps[key], toVal, reference)) {
              return null;
            }
          }
          for (const jump of getStepsJumpEvents(stepsEasing, start, end)) {
            const jumpTime = roundKeyframeTime(jump.timeMs);
            boundaries.add(jumpTime);
            const jumpProps: Record<string, unknown> = { ...(zeroEventsByTime.get(jumpTime) ?? {}) };
            for (const [key, toVal] of Object.entries(unit.properties)) {
              if (toVal === undefined) continue;
              jumpProps[key] =
                jump.progress >= 1 - 1e-9
                  ? toVal
                  : interpolateValue(
                      key as AnimatableKey,
                      currentProps[key],
                      toVal,
                      jump.progress,
                      reference,
                      jump.progress
                    );
            }
            zeroEventsByTime.set(jumpTime, jumpProps as SetProperties);
          }
          Object.assign(currentProps, unit.properties);
        } else {
          const fromProps: Record<string, unknown> = {};
          for (const key of Object.keys(unit.properties)) {
            fromProps[key] = currentProps[key];
          }
          spans.push({
            start,
            end,
            fromProps,
            toProps: unit.properties,
            easing: canonicalizeEasing(unit.easing) ?? "linear"
          });
          Object.assign(currentProps, unit.properties);
        }
      }
      cursor = end;
    }
    chainSpans.push(spans);
  }

  const sortedTimes = [...boundaries].sort((a, b) => a - b);
  const result: BasUnit[] = [];
  const pushUnit = (properties: SetProperties, duration: number, easing?: string) => {
    result.push({
      command: result.length ? "then set" : "set",
      properties,
      duration,
      ...(easing && easing !== "linear" ? { easing } : {})
    });
  };

  for (let i = 0; i < sortedTimes.length; i += 1) {
    const t = sortedTimes[i]!;
    const zeroProps = zeroEventsByTime.get(t);
    if (zeroProps && Object.keys(zeroProps).length > 0) {
      pushUnit(zeroProps, 0);
    }
    const tNext = sortedTimes[i + 1];
    if (tNext === undefined) break;
    const dt = roundKeyframeTime(tNext - t);
    if (dt <= 0) continue;

    const active: Array<{ span: TimedChainSpan; subEasing: string; subProps: SetProperties }> = [];
    for (const spans of chainSpans) {
      const span = spans.find(candidate => candidate.start <= t + 1e-6 && candidate.end >= tNext - 1e-6);
      if (!span || Object.keys(span.toProps).length === 0) continue;
      if (Math.abs(t - span.start) <= 1e-6 && Math.abs(tNext - span.end) <= 1e-6) {
        active.push({ span, subEasing: span.easing, subProps: span.toProps });
        continue;
      }
      const totalSpan = span.end - span.start;
      const ratioStart = (t - span.start) / totalSpan;
      const ratioEnd = (tNext - span.start) / totalSpan;
      const easedEnd = evaluateEasing(span.easing, ratioEnd);
      const subProps: Record<string, unknown> = {};
      for (const [key, toVal] of Object.entries(span.toProps)) {
        if (toVal === undefined) continue;
        if (Math.abs(tNext - span.end) <= 1e-6) {
          subProps[key] = toVal;
        } else {
          const fromVal = span.fromProps[key];
          if (!canInterpolateSegmentProperty(key, fromVal, toVal, reference)) return null;
          subProps[key] = interpolateValue(key as AnimatableKey, fromVal, toVal, easedEnd, reference, easedEnd);
        }
      }
      const sliced = sliceEasingRange(span.easing, ratioStart, ratioEnd);
      active.push({
        span,
        subEasing: sliced.easing ?? "linear",
        subProps: subProps as SetProperties
      });
    }

    if (active.length === 0) {
      pushUnit({}, dt);
      continue;
    }

    const firstEasing = active[0]!.subEasing;
    if (active.every(entry => entry.subEasing === firstEasing)) {
      const mergedProps: SetProperties = {};
      for (const entry of active) {
        Object.assign(mergedProps, entry.subProps);
      }
      pushUnit(mergedProps, dt, firstEasing);
      continue;
    }

    // 同区间多属性缓动曲线不一致，按细分步长合并为线性分段以保序并避免跨链时序错位。
    for (const entry of active) {
      for (const [key, toVal] of Object.entries(entry.span.toProps)) {
        if (toVal !== undefined && !canInterpolateSegmentProperty(key, entry.span.fromProps[key], toVal, reference)) {
          return null;
        }
      }
    }
    const steps = Math.max(2, Math.ceil(dt / OPACITY_EASING_SAMPLE_STEP_MS));
    let prevStepTime = t;
    for (let step = 1; step <= steps; step += 1) {
      const stepTime = step === steps ? tNext : roundKeyframeTime(t + (dt * step) / steps);
      const stepDt = roundKeyframeTime(stepTime - prevStepTime);
      if (stepDt <= 0) continue;
      const stepProps: Record<string, unknown> = {};
      for (const entry of active) {
        const span = entry.span;
        const ratio = (stepTime - span.start) / (span.end - span.start);
        const eased = evaluateEasing(span.easing, ratio);
        for (const [key, toVal] of Object.entries(span.toProps)) {
          if (toVal === undefined) continue;
          stepProps[key] =
            Math.abs(stepTime - span.end) <= 1e-6
              ? toVal
              : interpolateValue(key as AnimatableKey, span.fromProps[key], toVal, eased, reference, eased);
        }
      }
      pushUnit(stepProps as SetProperties, stepDt);
      prevStepTime = stepTime;
    }
  }

  return result;
};

const permuteChains = (chains: BasUnit[][]): BasUnit[][][] => {
  if (chains.length <= 1) return [chains];
  const result: BasUnit[][][] = [];
  for (let i = 0; i < chains.length; i += 1) {
    const head = chains[i]!;
    const rest = chains.filter((_, idx) => idx !== i);
    for (const tail of permuteChains(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
};

const resolveTransienceSafeChains = (
  otherUnits: BasUnit[],
  alphaUnits: BasUnit[],
  colorUnits: BasUnit[],
  transformUnits: BasUnit[],
  typewriterUnits: BasUnit[],
  resource: AnyDanmu,
  startTimeMs: number,
  reference?: KeyframeReferenceSize
): BasUnit[][] => {
  const chains = [otherUnits, alphaUnits, colorUnits, transformUnits, typewriterUnits].filter(
    chain => chain.length > 0
  );
  if (chains.length <= 1 || !chains.some(chain => chain.some(isInstantUnit))) {
    return chains;
  }

  const extraChains = [alphaUnits, colorUnits, transformUnits, typewriterUnits].filter(chain => chain.length > 0);
  if (!doesContinuousSpanCrossBoundaries(otherUnits, extraChains)) {
    const merged = mergeChainsIntoSerial(chains, resource, startTimeMs, reference);
    if (merged && isTransienceScheduleSafe([merged])) {
      return [merged];
    }
  }

  const rawOrders: BasUnit[][][] = [
    [alphaUnits, colorUnits, transformUnits, otherUnits, typewriterUnits],
    [transformUnits, alphaUnits, colorUnits, otherUnits, typewriterUnits],
    [alphaUnits, transformUnits, colorUnits, otherUnits, typewriterUnits],
    [colorUnits, alphaUnits, transformUnits, otherUnits, typewriterUnits],
    [alphaUnits, colorUnits, otherUnits, transformUnits, typewriterUnits],
    [otherUnits, alphaUnits, colorUnits, transformUnits, typewriterUnits],
    [typewriterUnits, transformUnits, otherUnits, alphaUnits, colorUnits],
    [alphaUnits, typewriterUnits, transformUnits, otherUnits, colorUnits],
    [colorUnits, typewriterUnits, transformUnits, otherUnits, alphaUnits]
  ];
  const preferredOrders: BasUnit[][][] = rawOrders.map(order => order.filter(chain => chain.length > 0));

  for (const candidate of [...preferredOrders, ...permuteChains(chains)]) {
    if (isTransienceScheduleSafe(candidate)) {
      return candidate;
    }
  }

  const merged = mergeChainsIntoSerial(chains, resource, startTimeMs, reference);
  if (merged && isTransienceScheduleSafe([merged])) {
    return [merged];
  }

  return preferredOrders[0]!;
};

const resolveFontSizePx = (value: unknown, reference?: KeyframeReferenceSize): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.endsWith("%")) {
      if (!reference?.width || !Number.isFinite(reference.width) || reference.width <= 0) return null;
      const pct = Number.parseFloat(trimmed.slice(0, -1));
      return Number.isFinite(pct) ? (pct * reference.width) / 100 : null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

interface TransienceWarningContext {
  clipId: string;
  clipLabel: string;
  hasChildren?: boolean;
  onWarning?: (diagnostic: BasDiagnostic) => void;
}

const collectTransienceWarnings = (
  chains: BasUnit[][],
  resource: AnyDanmu,
  reference: KeyframeReferenceSize | undefined,
  context: TransienceWarningContext
) => {
  const { clipId, clipLabel, hasChildren, onWarning } = context;
  if (!onWarning) return;

  const emitted = new Set<BasWarningCode>();
  const warn = (code: BasWarningCode, property: string | undefined, detail: string) => {
    if (emitted.has(code)) return;
    emitted.add(code);
    onWarning({
      message: `Clip ${clipLabel}: ${detail}`,
      severity: "warning",
      code,
      clipId,
      ...(property ? { property } : {})
    });
  };

  if (chains.length >= 2 && chains.some(chain => chain.some(isInstantUnit)) && !isTransienceScheduleSafe(chains)) {
    warn(
      "concurrentTransienceOrder",
      undefined,
      "Concurrent animations cannot be deterministically ordered for BAS instant property transitions"
    );
  }

  const defaults = resolveDanmuDefaults(resource) as {
    anchorX?: number;
    anchorY?: number;
    fontSize?: number | string;
  };
  const hasNonZeroAnchor = (defaults.anchorX ?? 0) !== 0 || (defaults.anchorY ?? 0) !== 0;
  let seenSmallFont = false;
  const initialFontPx = resolveFontSizePx(defaults.fontSize, reference);
  if (initialFontPx !== null && initialFontPx < 12) {
    seenSmallFont = true;
  }

  for (const chain of chains) {
    for (const unit of chain) {
      const props = unit.properties as Record<string, unknown>;
      if (props.content === "") {
        warn("emptyInstantText", "content", 'BAS transience skips empty content ("") in keyframes');
      }
      if (props.text === "") {
        warn("emptyInstantText", "text", 'BAS transience skips empty text ("") in keyframes');
      }
      if (hasChildren && props.content !== undefined) {
        warn(
          "parentContentChange",
          "content",
          "Animating content on a parent text clip overwrites innerHTML and clears child danmaku in bas.js"
        );
      }
      if (props.fontSize !== undefined) {
        const px = resolveFontSizePx(props.fontSize, reference);
        if (px !== null && px < 12) {
          seenSmallFont = true;
          if (hasNonZeroAnchor) {
            warn(
              "smallFontSizeWithAnchor",
              "fontSize",
              "Keyframe fontSize < 12px overwrites anchorX/anchorY transform in bas.js"
            );
          }
        } else if (px !== null && px >= 12 && seenSmallFont) {
          warn(
            "smallFontSizeScaleResidue",
            "fontSize",
            "Switching fontSize from < 12px back to >= 12px leaves scale() residue in bas.js"
          );
        }
      }
    }
  }
};

const compileResolvedClip = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  varName: string,
  reference?: KeyframeReferenceSize,
  cameraScene?: CameraSceneContext,
  warningContext?: TransienceWarningContext,
  outputStartTimeMs?: number,
  format: BasExportFormat = "readable"
): CompiledObject[] => {
  const originalClip = clip;
  const originalResource = resource;
  const compiled = resolveCompiledAnimation(clip, resource, reference);
  clip = compiled.clip;
  resource = compiled.resource;

  let cameraVisibilityPoints: EffectPoint[] = [];
  let rig: CompiledObject | undefined;
  let usedCameraRig = false;
  let bakedTransformDelta = false;
  if (cameraScene && !cameraScene.disabled && originalClip.threeD && !originalClip.parentClipId) {
    const stepTimes = new Set(
      (clip.keyframes ?? []).filter(keyframe => keyframe.interpolation === "step").map(keyframe => keyframe.timeMs)
    );
    const clipHasDelta = hasTransformDelta(originalClip.effects);
    const deltaBreaks = clipHasDelta
      ? collectTransformDeltaBreakpoints(originalClip)
      : { boundaries: [], hardBreaks: [] };
    const baked = bakeClipWithCamera({
      clip,
      resource,
      scene: cameraScene,
      reference,
      getEffectivePropsAtTime: localTimeMs => {
        const hostProps = getEffectiveKeyframePropertiesAtTime(originalResource, originalClip, localTimeMs, reference);
        return clipHasDelta
          ? applyTransformDeltaToProperties(
              hostProps,
              originalResource.type,
              originalClip.effects,
              localTimeMs,
              originalClip.duration,
              reference
            )
          : hostProps;
      },
      evaluateZAtTime: localTimeMs => evaluateClipZAtTime(originalClip, localTimeMs),
      localKeyframeTimes: (clip.keyframes ?? []).map(keyframe => keyframe.timeMs),
      stepKeyframeTimes: stepTimes,
      extraBoundaries: deltaBreaks.boundaries,
      extraHardBreaks: deltaBreaks.hardBreaks,
      forceDenseSampling: clipHasDelta,
      includeRotation: true
    });
    bakedTransformDelta = clipHasDelta;
    cameraVisibilityPoints = baked.cameraVisibilityPoints;
    if (resource.type === "text") {
      clip = baked.clip;
      resource = baked.resource;
    } else {
      const rigName = `${varName}_cam`;
      const bakedRigClip =
        outputStartTimeMs !== undefined ? { ...baked.clip, startTime: outputStartTimeMs } : baked.clip;
      rig = compileCameraRig(bakedRigClip, baked.resource, rigName, format);
      usedCameraRig = true;
      const rigKeys: readonly string[] = CAMERA_RIG_KEYS;
      clip = { ...baked.clip, keyframes: filterKeyframeKeys(baked.clip.keyframes, key => !rigKeys.includes(key)) };
      const { zIndex: _zIndex, rotateX: _rx, rotateY: _ry, rotateZ: _rz, ...child } = baked.resource;
      resource = { ...child, x: "0%", y: "0%", scale: 1, parentId: rigName } as AnyDanmu;
    }
  }

  // 局部导出归零在完成原工程时刻的摄像机烘焙之后平移输出起点，保留原时间段内的透视运动轨迹。
  if (outputStartTimeMs !== undefined) {
    clip = { ...clip, startTime: outputStartTimeMs };
  }

  const usesTransform = !bakedTransformDelta && hasTransformDelta(clip.effects);

  if (
    !usesTransform &&
    resource.type === "button" &&
    !usedCameraRig &&
    hasNonUnitScale(resource) &&
    hasAnimatedPosition(clip)
  ) {
    if (originalClip.parentClipId) {
      warningContext?.onWarning?.({
        severity: "warning",
        code: "buttonScaleLostInMove",
        params: { clip: warningContext.clipLabel },
        message: `Clip ${warningContext.clipLabel}: button static scale is ignored by bas.js during x/y animation when bound to a parent clip`,
        clipId: originalClip.id,
        property: "scale"
      });
    } else {
      const rigName = `${varName}${BUTTON_SCALE_RIG_SUFFIX}`;
      rig = compileButtonScaleRig(clip, resource, rigName, format);
      const rigKeys: readonly string[] = BUTTON_SCALE_RIG_KEYS;
      clip = { ...clip, keyframes: filterKeyframeKeys(clip.keyframes, key => !rigKeys.includes(key)) };
      const { zIndex: _zIndex, ...child } = resource;
      resource = { ...child, x: "0%", y: "0%", scale: 1, parentId: rigName } as AnyDanmu;
    }
  }

  // 1. BAS 仅在 def 中读取的静态样式（如 strokeWidth / strokeColor / fillColor / borderColor / textColor）直接并入定义。
  // 须先合入 defStyle 再计算 colorChain，确保 button 存在 textColor 静态特效时渐变结束后还原到生效后的 textColor。
  const defStyle = resolveEffectDefStyle(clip.effects);
  resource = { ...resource, ...defStyle } as AnyDanmu;
  const colorChain = effectColorChain(clip, resource);
  const typewriterChain = effectTypewriterChain(clip, resource);
  if (colorChain.initialColor !== undefined && resource.type === "text") {
    resource = { ...resource, color: colorChain.initialColor } as AnyDanmu;
  }
  const hasCameraVisibility = cameraVisibilityPoints.some(point => point.value < 1);
  const usesOpacity = Boolean(getActiveEffects(clip.effects).some(effect => effect.patch.opacityLimit) || hasCameraVisibility);
  const rawHost = hostSets(usesOpacity || usesTransform ? { ...clip, startTime: 0 } : clip, resource);
  if (colorChain.hasAnimatedColor && hasHostAnimatedColor(rawHost)) {
    throw new Error(`Effect timing conflicts with animated color on clip ${clip.id}`);
  }
  if (
    typewriterChain.hasTypewriter &&
    typewriterChain.field &&
    hasHostAnimatedText(rawHost, typewriterChain.field, typewriterChain.baseText)
  ) {
    throw new Error(`Effect timing conflicts with animated ${typewriterChain.field} on clip ${clip.id}`);
  }
  const host =
    typewriterChain.hasTypewriter && typewriterChain.field
      ? stripRedundantHostText(rawHost, typewriterChain.field)
      : rawHost;
  if (typewriterChain.initialText !== undefined && typewriterChain.field) {
    resource = {
      ...resource,
      [typewriterChain.field]: typewriterChain.initialText
    } as AnyDanmu;
  }
  let otherUnits = host;
  let transformUnits: BasUnit[] = [];
  if (usesTransform) {
    const composedTransform = composeTransformChains(clip, resource, host, reference);
    resource = composedTransform.initialResource;
    otherUnits = composedTransform.nonTransformUnits;
    transformUnits = composedTransform.transformUnits;
    if (resource.type === "button" && !usedCameraRig && hasNonUnitScale(resource) && transformUnits.length > 0) {
      if (originalClip.parentClipId) {
        warningContext?.onWarning?.({
          severity: "warning",
          code: "buttonScaleLostInMove",
          params: { clip: warningContext.clipLabel },
          message: `Clip ${warningContext.clipLabel}: button static scale is ignored by bas.js during x/y animation when bound to a parent clip`,
          clipId: originalClip.id,
          property: "scale"
        });
      } else {
        const rigName = `${varName}${BUTTON_SCALE_RIG_SUFFIX}`;
        rig = compileTransformRigFromUnits(clip, resource, rigName, transformUnits, {
          textShadow: 0,
          format
        });
        transformUnits = [];
        const { zIndex: _zIndex, ...child } = resource;
        resource = { ...child, x: "0%", y: "0%", scale: 1, parentId: rigName } as AnyDanmu;
      }
    }
  }
  let alphaUnits: BasUnit[] = [];
  if (usesOpacity) {
    const composed = composeOpacityChains(
      clip,
      resource,
      otherUnits,
      hasCameraVisibility ? cameraVisibilityPoints : undefined
    );
    otherUnits = composed.otherUnits;
    alphaUnits = composed.alphaUnits;
    resource = { ...resource, opacity: composed.initial };
  } else if (usesTransform && clip.startTime > 0) {
    const reveal: BasUnit[] = [
      { command: "set", properties: {}, duration: clip.startTime },
      { command: "then set", properties: { opacity: resource.opacity ?? 1 }, duration: 0 }
    ];
    if (otherUnits.some(unit => Object.keys(unit.properties).length > 0)) {
      otherUnits = [...reveal, ...otherUnits.map(unit => ({ ...unit, command: "then set" as const }))];
    } else {
      otherUnits = reveal;
    }
  } else if (usesTransform && otherUnits.some(unit => Object.keys(unit.properties).length > 0)) {
    otherUnits[0] = { ...otherUnits[0]!, command: "set" };
  } else if (usesTransform) {
    otherUnits = [];
  }
  const finalChains = resolveTransienceSafeChains(
    otherUnits,
    alphaUnits,
    colorChain.units,
    transformUnits,
    typewriterChain.units,
    resource,
    clip.startTime,
    reference
  );
  if (clip.duration === 0 && finalChains.every(chain => chain.length === 0)) {
    finalChains.push([{ command: "set", properties: {}, duration: 0 }]);
  }
  if (warningContext) {
    collectTransienceWarnings(finalChains, resource, reference, warningContext);
  }
  const definition = collectCompiledDefinitionFields(resource, varName, clip.duration, clip.startTime, format);
  const serializedChains = finalChains
    .map(chain =>
      chain
        .map(unit => formatSetStatement(unit.command, varName, unit.properties, unit.duration, unit.easing, format))
        .join(format === "compact" ? " " : "")
    )
    .filter(Boolean)
    .join(format === "compact" ? "\n" : "");
  const animation = serializedChains + (format === "compact" && serializedChains ? "\n" : "");
  const object = { ...definition, animation };
  return rig ? [rig, object] : [object];
};

export const compileClipToBas = (
  clip: TimelineClip,
  resource: AnyDanmu,
  reference?: KeyframeReferenceSize,
  cameraScene?: CameraSceneContext,
  formatOption?: BasFormatOption
): string => {
  const format = resolveBasExportFormat(formatOption);
  if (clip.kind === "group") throw new Error("Cannot compile a group as a single clip");
  if (clip.kind === "camera") throw new Error("Cannot compile a camera as a single clip");
  if (clip.parentClipId || resource.parentId || clip.overrides?.parentId) {
    throw new Error("A parented clip must be compiled in its timeline");
  }
  const objects = compileResolvedClip(
    clip,
    { ...resource, ...clip.overrides, id: resource.id, type: resource.type } as AnyDanmu,
    format === "compact" ? createCompactNameAllocator([clip.id]).get(clip.id)! : basNameForClip(clip.id),
    reference,
    cameraScene,
    undefined,
    undefined,
    format
  );
  return serializeClip(objects, format);
};

const diagnosticClipLabel = (clip: TimelineClip) => clip.name ? `${clip.id} / ${clip.name}` : clip.id;

function describeClip(tracks: TimelineTrack[], id: string) {
  let label = id;
  visitTimelineClips(tracks, clip => {
    if (clip.id === id && clip.name) label = diagnosticClipLabel(clip);
  });
  return label;
}

export type BasDiagnosticSeverity = "error" | "warning";

export type BasWarningCode =
  | "buttonScaleLostInMove"
  | "emptyInstantText"
  | "parentContentChange"
  | "smallFontSizeWithAnchor"
  | "smallFontSizeScaleResidue"
  | "concurrentTransienceOrder";

export interface BasDiagnostic {
  message: string;
  params?: Record<string, string | number>;
  severity?: BasDiagnosticSeverity;
  code?: BasWarningCode;
  clipId?: string;
  property?: string;
  line?: number;
  sourceLine?: string;
}

export type BasExportScope = "project" | "currentGroup" | "selection" | "workArea";

/** Export-only snapshot: scoped clip in root time, resolved instance and the shift applied to the DSL. */
export interface BasExportClip {
  clip: TimelineResourceClip;
  resource: AnyDanmu;
  objectNames: readonly string[];
  /** Actual output, including the trailing separator and this clip's share of template declarations. */
  charCount: number;
  rebaseOffsetMs: number;
  outputStartMs: number;
  outputEndMs: number;
}

export interface BasExportScopeOptions {
  scope?: BasExportScope;
  activeGroupPath?: readonly string[];
  selectedClipIds?: readonly string[];
  workArea?: TimelineWorkAreaRange | null;
  rebaseToZero?: boolean;
}

interface ResolvedGroupTarget {
  group: TimelineGroupClip;
  offsetMs: number;
  ancestorsVisible: boolean;
}

const collectAudioClipIds = (tracks: TimelineTrack[]): Set<string> => {
  const audioIds = new Set<string>();
  const walk = (scope: TimelineTrack[]) => {
    for (const track of scope) {
      for (const clip of track.clips) {
        if (clip.kind === "group") walk(clip.tracks);
        else if (clip.kind === "resource" && track.type === "audio") audioIds.add(clip.id);
      }
    }
  };
  walk(tracks);
  return audioIds;
};

const resolveGroupTarget = (
  rootTracks: TimelineTrack[],
  activeGroupPath: readonly string[]
): ResolvedGroupTarget | null => {
  if (activeGroupPath.length === 0) return null;
  let scopeTracks = rootTracks;
  let offsetMs = 0;
  let ancestorsVisible = true;
  let currentGroup: TimelineGroupClip | null = null;
  for (const groupId of activeGroupPath) {
    let matchedTrack: TimelineTrack | null = null;
    let matchedGroup: TimelineGroupClip | null = null;
    for (const track of scopeTracks) {
      const found = track.clips.find(
        (clip): clip is TimelineGroupClip => clip.kind === "group" && clip.id === groupId
      );
      if (found) {
        matchedTrack = track;
        matchedGroup = found;
        break;
      }
    }
    if (!matchedTrack || !matchedGroup) return null;
    if (!isDanmuTrackEffectivelyVisible(scopeTracks, matchedTrack)) ancestorsVisible = false;
    offsetMs += matchedGroup.startTime;
    currentGroup = matchedGroup;
    scopeTracks = matchedGroup.tracks;
  }
  return currentGroup ? { group: currentGroup, offsetMs, ancestorsVisible } : null;
};

const collectSelectedExportClips = (
  scopeTracks: TimelineTrack[],
  offsetMs: number,
  selectedIds: ReadonlySet<string>,
  audioClipIds: ReadonlySet<string>,
  audioResourceIds: ReadonlySet<string>,
  parentSelected = false
): TimelineResourceClip[] => {
  const collected: TimelineResourceClip[] = [];
  for (const track of scopeTracks) {
    if (!isDanmuTrackEffectivelyVisible(scopeTracks, track)) continue;
    for (const clip of track.clips) {
      if (clip.disabled) continue;
      const startTime = offsetMs + clip.startTime;
      const isSelected = parentSelected || selectedIds.has(clip.id);
      if (clip.kind === "group") {
        collected.push(
          ...collectSelectedExportClips(
            clip.tracks,
            startTime,
            selectedIds,
            audioClipIds,
            audioResourceIds,
            isSelected
          )
        );
      } else if (clip.kind === "resource" && isSelected) {
        if (!audioClipIds.has(clip.id) && !audioResourceIds.has(clip.resourceId)) {
          collected.push({ ...clip, startTime });
        }
      }
    }
  }
  return collected;
};

const clipResourceClipToWindow = (
  clip: TimelineResourceClip,
  globalInMs: number,
  globalOutMs: number
): TimelineResourceClip | null => {
  const clipStart = roundKeyframeTime(clip.startTime);
  const clipDuration = Math.max(0, roundKeyframeTime(clip.duration));
  if (clipDuration === 0) {
    return clipStart >= globalInMs && clipStart < globalOutMs ? { ...clip, startTime: clipStart, duration: 0 } : null;
  }
  const clipEnd = roundKeyframeTime(clipStart + clipDuration);
  if (clipStart >= globalOutMs || clipEnd <= globalInMs) return null;

  const windowStart = Math.max(clipStart, globalInMs);
  const windowEnd = Math.min(clipEnd, globalOutMs);
  const deltaStart = roundKeyframeTime(windowStart - clipStart);
  const duration = roundKeyframeTime(windowEnd - windowStart);
  if (duration < 0) return null;

  return {
    ...clip,
    startTime: windowStart,
    duration,
    // A missing base time means the resource pose is the base at local 0ms.
    // After a left crop that pose is before the exported window, so preserve it
    // as a signed base time instead of silently resetting the animation at In.
    ...(deltaStart > 0
      ? { baseKeyframeTimeMs: roundKeyframeTime((clip.baseKeyframeTimeMs ?? 0) - deltaStart) }
      : {}),
    ...(deltaStart > 0 && clip.keyframes
      ? {
          keyframes: clip.keyframes.map(keyframe => ({
            ...keyframe,
            timeMs: roundKeyframeTime(keyframe.timeMs - deltaStart)
          }))
        }
      : {}),
    ...(clip.effects ? { effects: sliceEffects(clip.effects, deltaStart, duration, true) } : {})
  };
};

const resolveScopedExportClips = (
  tracks: TimelineTrack[],
  options: BasExportScopeOptions & { audioResourceIds?: Iterable<string> } = {}
): {
  clips: TimelineResourceClip[];
  rebaseOffsetMs: number;
  fallbackGroupTarget: ResolvedGroupTarget | null;
} => {
  const audioClipIds = collectAudioClipIds(tracks);
  const audioResourceIds = new Set(options.audioResourceIds);
  const scope = options.scope ?? "project";
  const activeGroupPath = options.activeGroupPath ?? [];
  let clips: TimelineResourceClip[] = [];
  let fallbackGroupTarget: ResolvedGroupTarget | null = null;

  if (scope === "project") {
    clips = flattenTimelineClips(tracks).filter(
      clip => !audioClipIds.has(clip.id) && !audioResourceIds.has(clip.resourceId)
    );
  } else if (scope === "currentGroup") {
    const target = resolveGroupTarget(tracks, activeGroupPath);
    if (target) {
      if (!target.ancestorsVisible) fallbackGroupTarget = target;
      clips = flattenTimelineClips(target.group.tracks, target.offsetMs).filter(
        clip => !audioClipIds.has(clip.id) && !audioResourceIds.has(clip.resourceId)
      );
    }
  } else if (scope === "selection") {
    const selectedSet = new Set(options.selectedClipIds ?? []);
    if (selectedSet.size > 0) {
      if (activeGroupPath.length > 0) {
        const target = resolveGroupTarget(tracks, activeGroupPath);
        if (target) {
          if (!target.ancestorsVisible) fallbackGroupTarget = target;
          clips = collectSelectedExportClips(
            target.group.tracks,
            target.offsetMs,
            selectedSet,
            audioClipIds,
            audioResourceIds
          );
        }
      } else {
        clips = collectSelectedExportClips(tracks, 0, selectedSet, audioClipIds, audioResourceIds);
      }
    }
  } else {
    const requestedRange = options.workArea;
    if (requestedRange && requestedRange.endMs > requestedRange.startMs) {
      let scopedTracks = tracks;
      let scopeOffsetMs = 0;
      if (activeGroupPath.length > 0) {
        const target = resolveGroupTarget(tracks, activeGroupPath);
        if (target) {
          if (!target.ancestorsVisible) fallbackGroupTarget = target;
          scopedTracks = target.group.tracks;
          scopeOffsetMs = target.offsetMs;
        }
      }
      const globalInMs = roundKeyframeTime(scopeOffsetMs + Math.max(0, requestedRange.startMs));
      const globalOutMs = roundKeyframeTime(scopeOffsetMs + Math.max(requestedRange.startMs, requestedRange.endMs));
      clips = flattenTimelineClips(scopedTracks, scopeOffsetMs)
        .filter(clip => !audioClipIds.has(clip.id) && !audioResourceIds.has(clip.resourceId))
        .map(clip => clipResourceClipToWindow(clip, globalInMs, globalOutMs))
        .filter((clip): clip is TimelineResourceClip => clip !== null);
    }
  }

  const rebaseToZero = scope !== "project" && Boolean(options.rebaseToZero);
  const workAreaGroupOffsetMs =
    activeGroupPath.length > 0 ? resolveGroupTarget(tracks, activeGroupPath)?.offsetMs ?? 0 : 0;
  const workAreaOffsetMs =
    scope === "workArea" && options.workArea
      ? Math.max(0, roundKeyframeTime(workAreaGroupOffsetMs + options.workArea.startMs))
      : 0;
  const rebaseOffsetMs =
    rebaseToZero
      ? scope === "workArea"
        ? workAreaOffsetMs
        : clips.length > 0
          ? Math.min(...clips.map(clip => Math.max(0, clip.startTime)))
          : 0
      : 0;

  return { clips, rebaseOffsetMs, fallbackGroupTarget };
};

export const countScopedExportClips = (
  tracks: TimelineTrack[],
  options: BasExportScopeOptions & { audioResourceIds?: Iterable<string> } = {}
): number => resolveScopedExportClips(tracks, options).clips.length;

export const compileTimelineToBas = (
  tracks: TimelineTrack[],
  resources: AnyDanmu[],
  options: {
    audioResourceIds?: Iterable<string>;
    reference?: KeyframeReferenceSize;
    disableCamera?: boolean;
    scope?: BasExportScope;
    activeGroupPath?: readonly string[];
    selectedClipIds?: readonly string[];
    workArea?: TimelineWorkAreaRange | null;
    rebaseToZero?: boolean;
    format?: BasExportFormat;
    dedupeTemplates?: boolean;
    onError?: (message: string, clipId?: string) => void;
    onDiagnostic?: (diagnostic: BasDiagnostic) => void;
    onRange?: (clipId: string, startLine: number, endLine: number, item: BasExportClip) => void;
  } = {}
): string => {
  const format = options.format ?? "readable";
  const reportError = (message: string, clipId?: string) => {
    if (!options.onError && !options.onDiagnostic) throw new Error(message);
    options.onError?.(message, clipId);
    options.onDiagnostic?.({ message, ...(clipId ? { clipId } : {}) });
  };
  const { clips, rebaseOffsetMs, fallbackGroupTarget } = resolveScopedExportClips(tracks, options);
  const cameraTracks: TimelineTrack[] = fallbackGroupTarget
    ? [
        {
          id: "__scoped_export_root__",
          name: "",
          type: "danmu",
          visible: true,
          muted: false,
          locked: false,
          clips: [
            {
              ...fallbackGroupTarget.group,
              startTime: fallbackGroupTarget.offsetMs,
              cameraPassthrough: false
            }
          ]
        }
      ]
    : tracks;
  const cameraScene = buildCameraSceneContext(cameraTracks, { disabled: options.disableCamera });
  const byId = new Map(clips.map(clip => [clip.id, clip]));
  if (byId.size !== clips.length) {
    reportError("Duplicate timeline clip ID");
    return "";
  }
  const names =
    format === "compact"
      ? createCompactNameAllocator(clips.map(clip => clip.id))
      : new Map(clips.map(clip => [clip.id, basNameForClip(clip.id)]));
  const parentClipIds = new Set(
    clips.map(clip => clip.parentClipId).filter((id): id is string => Boolean(id))
  );
  const resourceById = new Map<string, AnyDanmu>();
  for (const resource of resources) {
    if (!resourceById.has(resource.id)) resourceById.set(resource.id, resource);
  }
  const compiled = clips
    .map(clip => {
      try {
        const resource = resourceById.get(clip.resourceId);
        if (!resource) throw new Error(`Missing resource for clip ${clip.id}`);
        const resolved = { ...resource, ...clip.overrides, id: resource.id, type: resource.type } as AnyDanmu;
        if (resolved.parentId && !clip.parentClipId) throw new Error(`Unresolved parent for clip ${clip.id}`);
        let parentId = clip.parentClipId;
        const seen = new Set([clip.id]);
        while (parentId) {
          if (seen.has(parentId)) throw new Error(`Cyclic parent for clip ${clip.id}`);
          seen.add(parentId);
          const parent = byId.get(parentId);
          if (!parent) throw new Error(`Missing or hidden parent clip ${parentId}`);
          const parentResource = resourceById.get(parent.resourceId);
          if (!parentResource) throw new Error(`Missing resource for parent clip ${parent.id}`);
          if (parentResource.type !== "text") throw new Error(`Parent clip ${parent.id} must be text`);
          parentId = parent.parentClipId;
        }
        resolved.parentId = clip.parentClipId ? names.get(clip.parentClipId) : undefined;
        const outputStartTimeMs =
          rebaseOffsetMs > 0 ? roundKeyframeTime(Math.max(0, clip.startTime - rebaseOffsetMs)) : undefined;
        const objects = compileResolvedClip(
          clip,
          resolved,
          names.get(clip.id)!,
          options.reference,
          cameraScene,
          options.onDiagnostic
            ? {
                clipId: clip.id,
                clipLabel: diagnosticClipLabel(clip),
                hasChildren: parentClipIds.has(clip.id),
                onWarning: options.onDiagnostic
              }
            : undefined,
          outputStartTimeMs,
          format
        );
        return { clip, resource: resolved, start: outputStartTimeMs ?? clip.startTime, objects };
      } catch (error) {
        const message = `Clip ${describeClip(tracks, clip.id)}: ${error instanceof Error ? error.message : String(error)}`;
        reportError(message, clip.id);
        return null;
      }
    })
    .filter(item => item !== null);
  const plan = options.dedupeTemplates === true
    ? planBasTemplates(compiled.flatMap(item => item.objects), format)
    : undefined;
  const header = plan?.header ?? "";
  const separator = format === "compact" ? "" : "\n";
  let line = header.split("\n").length;
  const blocks = compiled.map(({ clip, resource, start, objects }, index) => {
    const code = serializeClip(objects, format, plan?.calls);
    if (options.onRange) {
      // 普通可读输出沿用原有范围（含空行）；模板模式只覆盖实例、支架及动画。
      const last = line + code.split("\n").length - 2;
      const shared = plan ? objects.reduce((sum, obj) => sum + (plan.declarationShares.get(obj) ?? 0), 0) : 0;
      // Delay and lifetime are independently rounded to four decimal places in seconds.
      options.onRange(clip.id, line, plan ? last : last + separator.length, {
        clip, resource, rebaseOffsetMs,
        objectNames: objects.map(obj => obj.name),
        charCount: code.length + shared + (index < compiled.length - 1 ? separator.length : 0),
        outputStartMs: roundKeyframeTime(quantizeBasSeconds(start) * 1000),
        outputEndMs: roundKeyframeTime(quantizeBasSeconds(start + clip.duration) * 1000)
      });
      line = last + 1 + separator.length;
    }
    return code;
  });
  return header + blocks.join(separator);
};

export const resolveBasParseError = (
  error: unknown,
  code: string,
  ranges: Array<{ clipId: string; startLine: number; endLine: number }>,
  tracks: TimelineTrack[] = []
): BasDiagnostic => {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const parsedLine = Number(rawMessage.match(/line\s*[:：]\s*(\d+)/i)?.[1]);
  const line = Number.isInteger(parsedLine) && parsedLine > 0 ? parsedLine : undefined;
  const sourceLine = line !== undefined ? code.split("\n")[line - 1] : undefined;
  const range = line !== undefined ? ranges.find(item => line >= item.startLine && line <= item.endLine) : undefined;
  if (!range) {
    return {
      message: rawMessage,
      ...(line !== undefined ? { line } : {}),
      ...(sourceLine !== undefined ? { sourceLine } : {})
    };
  }
  const property = sourceLine?.startsWith("let ") ? undefined : sourceLine?.match(/\b([A-Za-z_]\w*)\s*=/)?.[1];
  return {
    message: `Clip ${describeClip(tracks, range.clipId)}${property ? `, property ${property}` : ""}: ${rawMessage}`,
    clipId: range.clipId,
    ...(property ? { property } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(sourceLine !== undefined ? { sourceLine } : {})
  };
};

export const formatBasParseError = (
  error: unknown,
  code: string,
  ranges: Array<{ clipId: string; startLine: number; endLine: number }>,
  tracks: TimelineTrack[] = []
) => resolveBasParseError(error, code, ranges, tracks).message;

export interface BasCodeStats {
  objectCount: number;
  templateCount?: number;
  lineCount: number;
  charCount: number;
}

export const computeBasCodeStats = (code: string): BasCodeStats => {
  if (!code.trim()) {
    return { objectCount: 0, lineCount: 0, charCount: 0 };
  }
  const lines = code.split(/\r?\n/);
  let objectCount = 0;
  let templateCount = 0;
  for (const line of lines) {
    const delimiter = line.match(/^\s*def\s+(?:text|button|path)\s+[A-Za-z_]\w*\s*([({])/)?.[1];
    if (delimiter === "(") templateCount++;
    else if (delimiter === "{" || /^\s*let\s+[A-Za-z_]\w*\s*=/.test(line)) objectCount++;
  }
  return {
    objectCount,
    ...(templateCount ? { templateCount } : {}),
    lineCount: lines.length,
    charCount: code.length
  };
};

export interface BasErrorLineExcerpt {
  line: number;
  excerpt: string;
  selectionStart: number;
  selectionEnd: number;
}

export const extractBasErrorLineExcerpt = (errorMessage: string, source: string): BasErrorLineExcerpt | null => {
  if (!source) return null;
  const lineMatch = errorMessage.match(/line\s*[:：]\s*(\d+)/i) ?? errorMessage.match(/第\s*(\d+)\s*行/);
  const targetLine = Number(lineMatch?.[1]);
  if (!Number.isInteger(targetLine) || targetLine < 1) return null;

  let currentLine = 1;
  let lineStart = 0;
  for (let i = 0; i <= source.length; i += 1) {
    const isEnd = i === source.length;
    const ch = isEnd ? "" : source[i];
    if (isEnd || ch === "\n") {
      if (currentLine === targetLine) {
        const lineEnd = i > lineStart && source[i - 1] === "\r" ? i - 1 : i;
        return {
          line: targetLine,
          excerpt: source.slice(lineStart, lineEnd).trim(),
          selectionStart: lineStart,
          selectionEnd: lineEnd
        };
      }
      currentLine += 1;
      lineStart = i + 1;
    }
  }
  return null;
};
