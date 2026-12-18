import {
  applyOpacityLimits,
  effectColorSegments,
  opacityAt,
  resolveEffectDefStyle
} from "@/core/effects";
import {
  bakeClipWithCamera,
  buildCameraSceneContext,
  type CameraSceneContext
} from "@/core/camera";
import {
  canonicalizeEasing,
  evaluateEasing,
  isDefaultLinearEasing,
  isValidEasing,
  sliceEasingRange
} from "@/core/easing";
import type { EffectPoint } from "@/types/effects";
import type {
  TimelineClip,
  TimelineResourceClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineTrack
} from "@/types/timeline";
import type { AnyDanmu } from "@/types/danmu";
import {
  applyKeyframeProperties,
  evaluateClipZAtTime,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
  getKeyframeTimelinePoints,
  normalizeKeyframes,
  pickKeyframePropertiesForResource,
  type KeyframeReferenceSize
} from "@/core/keyframes";
import { isDanmuFieldBasDefault, resolveDanmuDefaults } from "@/core/danmuDefaults";
import {
  COLOR_PROPERTY_KEYS,
  DEFINITION_FIELDS_BY_TYPE,
  NUMERIC_PROPERTY_KEYS,
  PERCENTAGE_PROPERTY_KEYS,
  toBasPropertyKey,
  toEditorPropertyKey
} from "@/core/danmuProperties";
import { flattenTimelineClips, visitTimelineClips } from "@/core/timelineGroups";
import { normalizeViewBoxString } from "@/core/svgPath";

const formatTargetValue = (value: unknown): string => {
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
    return `seek {\n        time = ${safeSec}s\n    }`;
  }

  const lines = Object.entries(payload as Record<string, unknown>)
    .filter(([key, item]) => {
      if (item === undefined || item === null) return false;
      if (key === "timeMs" && typeof item === "number" && item <= 0) return false;
      if (type === "av" && key === "page" && item === 1) return false;
      return true;
    })
    .map(([key, item]) => {
      if (key === "timeMs" && typeof item === "number") {
        return `        time = ${Number((item / 1000).toFixed(4))}s`;
      }
      return `        ${key} = ${String(item)}`;
    });

  if (lines.length === 0) return "";
  return `${type} {\n${lines.join("\n")}\n    }`;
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

const formatValue = (key: string, value: unknown): string => {
  if (value === undefined || value === null) return "";

  const normalizedKey = toEditorPropertyKey(key);
  if (normalizedKey === "target") return formatTargetValue(value);
  if (normalizedKey === "viewBox" && typeof value === "string") {
    const normalizedVb = normalizeViewBoxString(value);
    return encodeBasString(key, normalizedVb ?? value);
  }

  if (COLOR_PROPERTY_KEYS.has(normalizedKey) && typeof value === "number") {
    return "0x" + value.toString(16).padStart(6, "0");
  }

  if (typeof value === "boolean") return value ? "1" : "0";

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (COLOR_PROPERTY_KEYS.has(normalizedKey)) {
      const shortHex = trimmed.match(/^#([\da-f]{3})$/i)?.[1];
      if (shortHex) {
        return `0x${shortHex
          .split("")
          .map((character) => character.repeat(2))
          .join("")}`;
      }
      if (/^#[\da-f]{6}$/i.test(trimmed)) return `0x${trimmed.slice(1)}`;
      if (/^0x[\da-f]+$/i.test(trimmed)) return trimmed;
      if (/^\d+$/.test(trimmed)) return trimmed;
    }
    if (
      NUMERIC_PROPERTY_KEYS.has(normalizedKey) &&
      (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) ||
        (PERCENTAGE_PROPERTY_KEYS.has(normalizedKey) &&
          /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/i.test(trimmed)))
    ) {
      return trimmed;
    }
    return encodeBasString(key, value);
  }

  return String(value);
};

const formatSeconds = (milliseconds: number) =>
  `${Number((Math.max(0, milliseconds) / 1000).toFixed(4))}s`;

const toBasKey = toBasPropertyKey;

const formatInlineProperties = (
  properties: Partial<AnyDanmu> | TimelineKeyframeProperties
) => {
  let propsStr = "";

  Object.entries(properties).forEach(([key, value]) => {
    const formatted = formatValue(key, value);
    if (!formatted) return;
    propsStr += ` ${toBasKey(key)} = ${formatted}`;
  });

  return propsStr;
};

const formatSetStatement = (
  command: "set" | "then set",
  varName: string,
  properties: Partial<AnyDanmu> | TimelineKeyframeProperties,
  durationMs: number,
  easing?: string
) => {
  const propsStr = formatInlineProperties(properties);
  const body = propsStr ? `{${propsStr} }` : "{}";
  const canonical =
    propsStr && durationMs > 0 && !isDefaultLinearEasing(easing) ? canonicalizeEasing(easing) : null;
  const easingSuffix = canonical && canonical !== "linear" ? `, "${canonical}"` : "";
  return `${command} ${varName} ${body} ${formatSeconds(durationMs)}${easingSuffix}\n`;
};

const getDefType = (resource: AnyDanmu) => {
  if (resource.type === "button") return "button";
  if (resource.type === "path") return "path";
  return "text";
};

const appendResourceIdentity = (resource: AnyDanmu) => {
  if (resource.type === "text" && resource.content !== undefined) {
    return `    content = ${formatValue("content", resource.content)}\n`;
  }

  if (resource.type === "button" && resource.text !== undefined) {
    return `    text = ${formatValue("text", resource.text)}\n`;
  }

  if (resource.type === "path" && resource.d !== undefined) {
    return `    d = ${formatValue("d", resource.d)}\n`;
  }

  return "";
};

export const compileDanmuDefinition = (
  resource: AnyDanmu,
  varName: string,
  durationMs: number,
  startTimeMs = 0
) => {
  const startSec = startTimeMs / 1000;
  const totalDurationSec = (startTimeMs + durationMs) / 1000;
  const rawResource = resource as unknown as Record<string, unknown>;

  let basCode = `def ${getDefType(resource)} ${varName} {\n`;
  basCode += appendResourceIdentity(resolveDanmuDefaults(resource));

  DEFINITION_FIELDS_BY_TYPE[resource.type].forEach((key) => {
    const value = rawResource[key];
    if (value === undefined || value === null) return;
    if (startSec > 0 && key === "opacity") return;
    if (isDanmuFieldBasDefault(resource, key, value)) return;

    const formatted = formatValue(key, value);
    if (formatted) {
      basCode += `    ${toBasKey(key)} = ${formatted}\n`;
    }
  });

  basCode += `    duration = ${Number(totalDurationSec.toFixed(4))}s\n`;

  if (startSec > 0) {
    basCode += "    alpha = 0\n";
  }

  basCode += "}\n";
  return basCode;
};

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

  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!;
    if (point.timeMs <= 0 || point.timeMs > clip.duration) continue;
    const diff = diffKeyframeProperties(previousProps, point.properties);
    const prevOriginal = index > 0 ? points[index - 1] : undefined;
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
  if (clip.duration > 0 && nextAfterEnd && nextAfterEnd.interpolation !== "step" && !hasPointAtEnd) {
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
  return !limitCurve.some(point => point.at > start && point.at < end && point.value < 1 - 1e-6);
};

// 将宿主已有的透明度与其他属性分开输出，让播放器只收到一条 alpha 链。
function composeOpacity(
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  units: BasUnit[],
  extraOpacityLimits?: EffectPoint[]
) {
  const base = resource.opacity ?? 1;
  const output: BasUnit[] = [];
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
        // 与 opacityLimit 存在重叠，按细步长采样宿主缓动曲线后再与特效合流。
        curve.push({ at: startTime, value: fromVal });
        const steps = Math.max(2, Math.ceil(unit.duration / OPACITY_EASING_SAMPLE_STEP_MS));
        for (let step = 1; step < steps; step += 1) {
          const sampleAt = Number((startTime + (unit.duration * step) / steps).toFixed(4));
          const eased = evaluateEasing(unit.easing, step / steps);
          const sampledValue = Math.min(1, Math.max(0, fromVal + (opacity - fromVal) * eased));
          curve.push({ at: sampleAt, value: sampledValue });
        }
        curve.push({ at: endTime, value: opacity });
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
      output.push({ command: "set", properties: {}, duration: clip.startTime });
      other[0]!.command = "then set";
    }
    output.push(...other);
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
    output.push({ command, properties, duration, ...(easing ? { easing } : {}) });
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
  if (clip.duration === 0 && !output.length) writeAlpha({}, 0);
  return { initial, units: output };
}

// BAS 支持在 set 中通过 CSS @keyframes 动态切换 text 的 color；只覆盖部分区间的颜色特效用独立 set 链在边界切换。
function effectColorChain(clip: TimelineResourceClip, resource: AnyDanmu) {
  const [first, ...changes] = effectColorSegments(clip.effects ?? [], clip.duration);
  const baseColor = (resolveDanmuDefaults(resource) as { color?: number }).color;
  const units: BasUnit[] = [];
  let hasAnimatedColor = false;
  let previousColor = first?.color;
  let time = 0;
  for (const { at, color } of changes) {
    const nextValue = color ?? baseColor;
    const prevValue = previousColor ?? baseColor;
    previousColor = color;
    if (prevValue === nextValue || nextValue === undefined) continue;
    const absolute = clip.startTime + at;
    units.push({ command: units.length ? "then set" : "set", properties: {}, duration: absolute - time });
    units.push({ command: "then set", properties: { color: nextValue }, duration: 0 });
    hasAnimatedColor = true;
    time = absolute;
  }
  return {
    initialColor: first?.color,
    units,
    hasAnimatedColor
  };
}

// bas.js 跨链争用同一属性时会整组覆盖，宿主关键帧动画已写入 color 时不能再由特效按局部区间切换 color。
const hasHostAnimatedColor = (units: BasUnit[]) =>
  units.some(unit => "color" in unit.properties && unit.properties.color !== undefined);

/** 返回特效区间与宿主关键帧争用的属性名；没有冲突时返回 null。resource 需已合并片段 overrides。 */
export const findEffectTimingConflict = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  reference?: KeyframeReferenceSize
) => {
  const colorChain = effectColorChain(clip, resource);
  if (!colorChain.hasAnimatedColor) return null;
  const compiled = resolveCompiledAnimation(clip, resource, reference);
  const initialResource =
    colorChain.initialColor !== undefined && compiled.resource.type === "text"
      ? { ...compiled.resource, color: colorChain.initialColor }
      : compiled.resource;
  return hasHostAnimatedColor(hostSets(compiled.clip, initialResource)) ? "color" : null;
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
  options: { textShadow?: number } = {}
): string => {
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
  if (lifetime - used > 0.5) chain.push({ command: chain.length ? "then set" : "set", properties: {}, duration: lifetime - used });
  return (
    compileDanmuDefinition(rig, rigName, lifetime, 0) +
    chain.map(unit => formatSetStatement(unit.command, rigName, unit.properties, unit.duration, unit.easing)).join("")
  );
};

const compileCameraRig = (clip: TimelineResourceClip, baked: AnyDanmu, rigName: string): string =>
  compileTransformRig(clip, baked, rigName, CAMERA_RIG_KEYS);

const compileButtonScaleRig = (clip: TimelineResourceClip, resource: AnyDanmu, rigName: string): string =>
  compileTransformRig(clip, resource, rigName, BUTTON_SCALE_RIG_KEYS, { textShadow: 0 });

const compileResolvedClip = (
  clip: TimelineResourceClip,
  resource: AnyDanmu,
  varName: string,
  reference?: KeyframeReferenceSize,
  cameraScene?: CameraSceneContext,
  onWarning?: (warning: Omit<BasDiagnostic, "clipId"> & { clipId?: string }) => void
): string => {
  const originalClip = clip;
  const originalResource = resource;
  const compiled = resolveCompiledAnimation(clip, resource, reference);
  clip = compiled.clip;
  resource = compiled.resource;

  let cameraVisibilityPoints: EffectPoint[] = [];
  let rigCode = "";
  let usedCameraRig = false;
  if (cameraScene && !cameraScene.disabled && originalClip.threeD && !originalClip.parentClipId) {
    const stepTimes = new Set(
      (clip.keyframes ?? []).filter(keyframe => keyframe.interpolation === "step").map(keyframe => keyframe.timeMs)
    );
    const baked = bakeClipWithCamera({
      clip,
      resource,
      scene: cameraScene,
      reference,
      getEffectivePropsAtTime: localTimeMs =>
        getEffectiveKeyframePropertiesAtTime(originalResource, originalClip, localTimeMs, reference),
      evaluateZAtTime: localTimeMs => evaluateClipZAtTime(originalClip, localTimeMs),
      localKeyframeTimes: (clip.keyframes ?? []).map(keyframe => keyframe.timeMs),
      stepKeyframeTimes: stepTimes,
      includeRotation: true
    });
    cameraVisibilityPoints = baked.cameraVisibilityPoints;
    if (resource.type === "text") {
      clip = baked.clip;
      resource = baked.resource;
    } else {
      const rigName = `${varName}_cam`;
      rigCode = compileCameraRig(baked.clip, baked.resource, rigName);
      usedCameraRig = true;
      const rigKeys: readonly string[] = CAMERA_RIG_KEYS;
      clip = { ...baked.clip, keyframes: filterKeyframeKeys(baked.clip.keyframes, key => !rigKeys.includes(key)) };
      const { zIndex: _zIndex, rotateX: _rx, rotateY: _ry, rotateZ: _rz, ...child } = baked.resource;
      resource = { ...child, x: "0%", y: "0%", scale: 1, parentId: rigName } as AnyDanmu;
    }
  }

  if (resource.type === "button" && !usedCameraRig && hasNonUnitScale(resource) && hasAnimatedPosition(clip)) {
    if (originalClip.parentClipId) {
      onWarning?.({
        severity: "warning",
        code: "buttonScaleLostInMove",
        message: "button static scale is ignored by bas.js during x/y animation when bound to a parent clip",
        clipId: originalClip.id,
        property: "scale"
      });
    } else {
      const rigName = `${varName}${BUTTON_SCALE_RIG_SUFFIX}`;
      rigCode = compileButtonScaleRig(clip, resource, rigName);
      const rigKeys: readonly string[] = BUTTON_SCALE_RIG_KEYS;
      clip = { ...clip, keyframes: filterKeyframeKeys(clip.keyframes, key => !rigKeys.includes(key)) };
      const { zIndex: _zIndex, ...child } = resource;
      resource = { ...child, x: "0%", y: "0%", scale: 1, parentId: rigName } as AnyDanmu;
    }
  }

  // 1. BAS 仅在 def 中读取的静态样式（如 strokeWidth / strokeColor / fillColor / borderColor / textColor）直接并入定义。
  const defStyle = resolveEffectDefStyle(clip.effects);
  const colorChain = effectColorChain(clip, resource);
  resource = {
    ...resource,
    ...defStyle,
    ...(colorChain.initialColor !== undefined && resource.type === "text" ? { color: colorChain.initialColor } : {})
  } as AnyDanmu;
  const hasCameraVisibility = cameraVisibilityPoints.some(point => point.value < 1);
  const usesOpacity = Boolean(clip.effects?.some(effect => effect.patch.opacityLimit) || hasCameraVisibility);
  let units = hostSets(usesOpacity ? { ...clip, startTime: 0 } : clip, resource);
  if (colorChain.hasAnimatedColor && hasHostAnimatedColor(units)) {
    throw new Error(`Effect timing conflicts with animated color on clip ${clip.id}`);
  }
  if (usesOpacity) {
    const composed = composeOpacity(
      clip,
      resource,
      units,
      hasCameraVisibility ? cameraVisibilityPoints : undefined
    );
    units = composed.units;
    resource = { ...resource, opacity: composed.initial };
  }
  const definition = compileDanmuDefinition(resource, varName, clip.duration, clip.startTime);
  return (
    rigCode +
    definition +
    [...units, ...colorChain.units]
      .map(unit => formatSetStatement(unit.command, varName, unit.properties, unit.duration, unit.easing))
      .join("")
  );
};

export const compileClipToBas = (
  clip: TimelineClip,
  resource: AnyDanmu,
  reference?: KeyframeReferenceSize,
  cameraScene?: CameraSceneContext
): string => {
  if (clip.kind === "group") throw new Error("Cannot compile a group as a single clip");
  if (clip.kind === "camera") throw new Error("Cannot compile a camera as a single clip");
  if (clip.parentClipId || resource.parentId || clip.overrides?.parentId) {
    throw new Error("A parented clip must be compiled in its timeline");
  }
  return compileResolvedClip(
    clip,
    { ...resource, ...clip.overrides, id: resource.id, type: resource.type } as AnyDanmu,
    basNameForClip(clip.id),
    reference,
    cameraScene
  );
};

function describeClip(tracks: TimelineTrack[], id: string) {
  let label = id;
  visitTimelineClips(tracks, clip => {
    if (clip.id === id && clip.name) label = [id, clip.name].join(" / ");
  });
  return label;
}

export type BasDiagnosticSeverity = "error" | "warning";

export type BasWarningCode = "buttonScaleLostInMove";

export interface BasDiagnostic {
  severity?: BasDiagnosticSeverity;
  code?: BasWarningCode;
  params?: Record<string, string | number>;
  message: string;
  clipId?: string;
  property?: string;
  line?: number;
  sourceLine?: string;
}

export const compileTimelineToBas = (
  tracks: TimelineTrack[],
  resources: AnyDanmu[],
  options: {
    audioResourceIds?: Iterable<string>;
    reference?: KeyframeReferenceSize;
    disableCamera?: boolean;
    onError?: (message: string, clipId?: string) => void;
    onDiagnostic?: (diagnostic: BasDiagnostic) => void;
    onRange?: (clipId: string, startLine: number, endLine: number) => void;
  } = {}
): string => {
  const reportError = (message: string, clipId?: string) => {
    if (!options.onError && !options.onDiagnostic) throw new Error(message);
    options.onError?.(message, clipId);
    options.onDiagnostic?.({ message, ...(clipId ? { clipId } : {}) });
  };
  const audioResourceIds = new Set(options.audioResourceIds);
  const audioIds = new Set<string>();
  const collectAudio = (scope: TimelineTrack[]) => {
    for (const track of scope)
      for (const clip of track.clips) {
        if (clip.kind === "group") collectAudio(clip.tracks);
        else if (clip.kind === "resource" && track.type === "audio") audioIds.add(clip.id);
      }
  };
  collectAudio(tracks);
  const cameraScene = buildCameraSceneContext(tracks, { disabled: options.disableCamera });
  const clips = flattenTimelineClips(tracks).filter(
    clip => !audioIds.has(clip.id) && !audioResourceIds.has(clip.resourceId)
  );
  const byId = new Map(clips.map(clip => [clip.id, clip]));
  if (byId.size !== clips.length) {
    reportError("Duplicate timeline clip ID");
    return "";
  }
  const names = new Map(clips.map(clip => [clip.id, basNameForClip(clip.id)]));
  const resourceById = new Map<string, AnyDanmu>();
  for (const resource of resources) {
    if (!resourceById.has(resource.id)) resourceById.set(resource.id, resource);
  }
  let line = 1;
  return clips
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
        const clipLabel = describeClip(tracks, clip.id);
        const code = compileResolvedClip(
          clip,
          resolved,
          names.get(clip.id)!,
          options.reference,
          cameraScene,
          warning => {
            options.onDiagnostic?.({
              ...warning,
              severity: "warning",
              params: { clip: clipLabel, ...(warning.params ?? {}) },
              message: `Clip ${clipLabel}: ${warning.message}`
            });
          }
        );
        const lineCount = code.split("\n").length;
        options.onRange?.(clip.id, line, line + lineCount - 1);
        line += lineCount;
        return code;
      } catch (error) {
        const message = `Clip ${describeClip(tracks, clip.id)}: ${error instanceof Error ? error.message : String(error)}`;
        reportError(message, clip.id);
        return "";
      }
    })
    .filter(Boolean)
    .join("\n");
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
  const property = (sourceLine ?? "").match(/\b([A-Za-z_]\w*)\s*=/)?.[1];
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
  lineCount: number;
  charCount: number;
}

export const computeBasCodeStats = (code: string): BasCodeStats => {
  if (!code.trim()) {
    return { objectCount: 0, lineCount: 0, charCount: 0 };
  }
  const lines = code.split(/\r?\n/);
  let objectCount = 0;
  for (const line of lines) {
    if (/^\s*def\s+(?:text|button|path)\b/.test(line)) {
      objectCount += 1;
    }
  }
  return {
    objectCount,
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
