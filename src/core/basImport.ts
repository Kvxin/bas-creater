import { isValidBvid } from "@/core/buttonTarget";
import { DEFAULT_COORDINATE_REFERENCE, isCoordinateField, toPercentCoordinate } from "@/core/coordinates";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import type { AnyDanmu, ButtonDanmu } from "@/types/danmu";
import type { TimelineKeyframe, TimelineKeyframeProperties } from "@/types/timeline";
import { BAS_COMMON_DEFAULTS, BAS_TEXT_DEFAULTS, interpolateRgbColor } from "@/core/danmuDefaults";
import {
  ANIMATABLE_KEYS_BY_TYPE,
  COLOR_PROPERTY_KEYS,
  IMPORTABLE_FIELDS_BY_TYPE,
  INSTANT_PROPERTY_KEYS,
  PERCENTAGE_PROPERTY_KEYS,
  STRING_PROPERTY_KEYS,
  toEditorPropertyKey
} from "@/core/danmuProperties";
import {
  canonicalizeEasing,
  evaluateEasing,
  formatStepsEasing,
  getStepsJumpTimesMs,
  isDefaultLinearEasing,
  parseStepsEasing,
  sliceEasingRange
} from "@/core/easing";
import { createKeyframeId, roundKeyframeTime } from "@/core/keyframes";

/**
 * BAS 导入：把 `parseBasDSL` 的输出转换成时间轴可用的弹幕资源、片段时长与关键帧。
 *
 * 该模块只做纯数据转换，不依赖 Pinia store，也不读取播放头等运行时状态，
 * 因此可以直接用 `node --test` 覆盖；语法解析仍复用 public/bas.js 的解析器。
 *
 * 关键约定（与 docs/bas-import.md 一致）：
 * - 所有时间相对这条 BAS 弹幕的起点，单位毫秒；
 * - `def.duration` 缺省时，存在有效 set 则使用该对象最后有效段的结束时刻（包括 0ms），否则回退 4000ms；
 * - 关键帧时间相对片段起点，导入时不需要按 `startTimeMs` 平移。
 */

/** BAS 未声明 duration 时使用的默认时长。 */
const BAS_DEFAULT_DURATION_MS = 4000;
/** 非 linear 缓动的关键帧采样间隔（ms）。 */
const EASING_SAMPLE_INTERVAL_MS = 100;

/** 不参与关键帧合并、需要单独处理的 BAS 属性。 */
const RESERVED_ATTRIBUTES = new Set(["duration", "parent", "target"]);

/**
 * 资源里缺少某属性时，用于插值起点的兜底值（与 BAS 默认值一致）。
 * `content`/`text` 在导入插值兜底时使用空串，避免未声明文案的对象被补成占位提示语。
 */
const FALLBACK_INITIAL_VALUES: Record<string, number | string> = {
  x: BAS_COMMON_DEFAULTS.x,
  y: BAS_COMMON_DEFAULTS.y,
  zIndex: BAS_COMMON_DEFAULTS.zIndex,
  scale: BAS_COMMON_DEFAULTS.scale,
  opacity: BAS_TEXT_DEFAULTS.opacity,
  rotateX: BAS_TEXT_DEFAULTS.rotateX,
  rotateY: BAS_TEXT_DEFAULTS.rotateY,
  rotateZ: BAS_TEXT_DEFAULTS.rotateZ,
  anchorX: BAS_TEXT_DEFAULTS.anchorX,
  anchorY: BAS_TEXT_DEFAULTS.anchorY,
  fontSize: BAS_TEXT_DEFAULTS.fontSize,
  color: BAS_TEXT_DEFAULTS.color,
  content: "",
  text: ""
};

/** 弹幕资源载荷（去掉 id，交给 danmu store 生成）。 */
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** bas.js 解析器输出的原始结构。 */
export type BasParseResult = { defs: any[]; sets: any[] };

export type BasImportResource = DistributiveOmit<AnyDanmu, "id">;

export type BasImportOptions = {
  /** 时间轴上的起点（ms）。关键帧相对片段起点，因此不参与时间平移。 */
  startTimeMs: number;
  /** 把 BAS 中的数值坐标换算成百分比时使用的根画布尺寸。 */
  referenceSize?: CoordinateReferenceSize;
};

export type BasImportWarningCode =
  | "easingApproximated"
  | "unsupportedAnimation"
  | "unsupportedPropertyEasing"
  | "unsupportedNestedParallel"
  | "channelConflictDropped"
  | "unsupportedTarget"
  | "unknownObject"
  | "unknownNode"
  | "invalidParent"
  | "noObjects";

/** 结构化警告：由 UI 层按 `code` 翻译，避免把界面文案固化在纯函数里。 */
export type BasImportWarning = {
  code: BasImportWarningCode;
  params?: Record<string, string | number>;
};

export type BasImportObject = {
  /** BAS 对象名，用作资源名与子轨道名。 */
  name: string;
  resource: BasImportResource;
  durationMs: number;
  keyframes: TimelineKeyframe[];
  /** BAS 内置延时显隐偏移（ms），由 store 叠加到片段起止时刻。 */
  startTimeOffsetMs?: number;
  /** 父对象名，由 store 二次转换为 `parentClipId`。 */
  parentName?: string;
};

export type BasImportResult = {
  objects: BasImportObject[];
  durationMs: number;
  warnings: BasImportWarning[];
};

type BasNumericValue = {
  value: number;
  percent: boolean;
};

type RawBasDef = {
  type?: string;
  obj_type?: string;
  name?: string;
  attrs?: Record<string, unknown>;
};

export type RawBasSet = {
  type?: string;
  targetName?: string;
  target_name?: string;
  duration?: unknown;
  defaultEasing?: unknown;
  default_easing?: unknown;
  attrs?: Record<string, unknown>;
  items?: RawBasSet[];
};

export type BasSegment = {
  targetName: string;
  startMs: number;
  endMs: number;
  easing?: string;
  attrs: Record<string, unknown>;
  /** 顶层 set 语句组序号，用于复刻 bas.js 的并发通道冲突裁决。 */
  groupIndex?: number;
};

type ResolvedSegment = {
  key: string;
  /** BAS 属性名，仅用于警告文案。 */
  basKey: string;
  startMs: number;
  endMs: number;
  from: unknown;
  to: unknown;
  easing?: string;
  /** 段开始时突变（content / text / fontSize）。 */
  instant: boolean;
};

/** 读取 BAS 数值包装：`10`、`{numType,value}`、`{value:{numType,value},easing}`。 */
const readBasNumericValue = (raw: unknown): BasNumericValue | null => {
  let current: unknown = raw;

  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current === "number") {
      return Number.isFinite(current) ? { value: current, percent: false } : null;
    }

    if (typeof current === "string") {
      const trimmed = current.trim();
      const percent = trimmed.endsWith("%");
      const parsed = Number(percent ? trimmed.slice(0, -1) : trimmed);
      return Number.isFinite(parsed) ? { value: parsed, percent } : null;
    }

    if (!current || typeof current !== "object") return null;

    const record = current as Record<string, unknown>;
    if (record.numType === "number" || record.numType === "percent") {
      return typeof record.value === "number"
        ? { value: record.value, percent: record.numType === "percent" }
        : null;
    }

    if (!("value" in record)) return null;
    current = record.value;
  }

  return null;
};

/** 读取 BAS 字符串值，兼容数值包装。 */
const readBasStringValue = (raw: unknown): string | null => {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number") return String(raw);
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if ("value" in record) return readBasStringValue(record.value);
  }
  return null;
};

/**
 * 还原 BAS 解析器做过 HTML 实体编码的字符串。
 *
 * 编码顺序是 `&`→`&amp;`、空格→`&nbsp;`、换行→`<br>`，因此解码时先还原
 * 换行与空格，最后才处理 `&amp;`，避免 `&amp;lt;` 被二次解码。
 */
export const decodeBasText = (value: string): string =>
  value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&#x2f;/gi, "/")
    .replace(/&amp;/gi, "&");

/** 把单个 BAS 属性值转换成编辑器字段值；不支持的形状返回 null。 */
const convertAttributeValue = (key: string, raw: unknown): unknown => {
  if (STRING_PROPERTY_KEYS.has(key)) {
    const text = readBasStringValue(raw);
    return text === null ? null : decodeBasText(text);
  }

  const numeric = readBasNumericValue(raw);
  if (!numeric) return null;

  // 颜色在解析后已是 0xRRGGBB 整数，原样保留。
  if (COLOR_PROPERTY_KEYS.has(key)) return numeric.value;

  return numeric.percent && PERCENTAGE_PROPERTY_KEYS.has(key) ? `${numeric.value}%` : numeric.value;
};

const toObjectKey = toEditorPropertyKey;

/** BAS button 的 target 是平铺结构，编辑器需要 `{ seek }` / `{ av }` / `{ bangumi }` 包装。 */
const convertTargetValue = (
  raw: unknown,
  objectName: string,
  warnings: BasImportWarning[]
): ButtonDanmu["target"] | undefined => {
  if (!raw || typeof raw !== "object") return undefined;

  const target = raw as Record<string, unknown>;
  const readNumber = (value: unknown) => readBasNumericValue(value)?.value;
  const objType = typeof target.objType === "string" ? target.objType : null;
  const time = readNumber(target.time);
  const safeTime = time !== undefined && time >= 0 ? time : undefined;
  const av = readNumber(target.av);
  const hasBvid = target.bvid !== undefined && target.bvid !== null;
  const seasonId = readNumber(target.seasonId);
  const episodeId = readNumber(target.episodeId);

  // public/bas.js 在缺少 page / av 时会把 bvid 误判为 objType = "seek"，必须先于 seek 分支识别。
  if (objType === "av" || hasBvid) {
    const rawBvid = hasBvid ? readBasStringValue(target.bvid)?.trim() : undefined;
    const bvid = rawBvid !== undefined && isValidBvid(rawBvid) ? rawBvid : undefined;
    if (hasBvid && bvid === undefined) {
      warnings.push({ code: "unsupportedTarget", params: { object: objectName } });
      return undefined;
    }
    const safeAv = av !== undefined && av >= 0 ? av : undefined;
    if (bvid === undefined && safeAv === undefined) {
      warnings.push({ code: "unsupportedTarget", params: { object: objectName } });
      return undefined;
    }
    const page = readNumber(target.page);
    return {
      av: {
        ...(bvid !== undefined ? { bvid } : {}),
        ...(safeAv !== undefined ? { av: safeAv } : {}),
        ...(page !== undefined && page >= 1 ? { page } : {}),
        ...(safeTime !== undefined ? { timeMs: safeTime } : {})
      }
    };
  }

  if (objType === "bangumi") {
    if (seasonId === undefined || seasonId < 0) {
      warnings.push({ code: "unsupportedTarget", params: { object: objectName } });
      return undefined;
    }
    return {
      bangumi: {
        seasonId,
        ...(episodeId !== undefined && episodeId >= 0 ? { episodeId } : {}),
        ...(safeTime !== undefined ? { timeMs: safeTime } : {})
      }
    };
  }

  if (objType === "seek" && av === undefined && seasonId === undefined && episodeId === undefined) {
    // bas.js 解析 `seek { time = 0s }` 会因 0 为 falsy 丢弃 time 字段，安全还原为 0ms。
    return { seek: { timeMs: safeTime ?? 0 } };
  }

  warnings.push({ code: "unsupportedTarget", params: { object: objectName } });
  return undefined;
};

const readSegmentDuration = (raw: unknown): number => {
  const numeric = readBasNumericValue(raw);
  return numeric && numeric.value > 0 ? numeric.value : 0;
};

const readSegmentEasing = (node: RawBasSet): string | undefined => {
  const raw = node.defaultEasing ?? node.default_easing;
  const easing = readBasStringValue(raw)?.trim();
  return easing ? easing : undefined;
};

/**
 * 把动画树展开成绝对时间段的段列表。
 *
 * - 顶层数组与 `Parallel`：子项共享起点，整体结束时间取子项最大值；
 * - `Serial`：子项依次排列；
 * - `Unit`：产出一个动画段。
 */
const containsParallelNode = (node: RawBasSet): boolean => {
  if (node.type === "Parallel") return true;
  return (node.items ?? []).some(item => containsParallelNode(item));
};

const expandSetNode = (
  node: RawBasSet,
  startMs: number,
  segments: BasSegment[],
  warnings: BasImportWarning[],
  groupIndex?: number
): number => {
  if (!node || typeof node !== "object") {
    warnings.push({ code: "unknownNode" });
    return startMs;
  }

  if (node.type === "Parallel") {
    let endMs = startMs;
    for (const item of node.items ?? []) {
      endMs = Math.max(endMs, expandSetNode(item, startMs, segments, warnings, groupIndex));
    }
    return endMs;
  }

  if (node.type === "Serial") {
    if ((node.items ?? []).some(item => item.type === "Parallel" || containsParallelNode(item))) {
      warnings.push({ code: "unsupportedNestedParallel" });
    }
    let cursor = startMs;
    for (const item of node.items ?? []) {
      cursor = expandSetNode(item, cursor, segments, warnings, groupIndex);
    }
    return cursor;
  }

  if (node.type === "Unit") {
    const durationMs = readSegmentDuration(node.duration);
    const endMs = startMs + durationMs;
    const targetName = node.targetName ?? node.target_name;
    if (typeof targetName !== "string" || !targetName) {
      warnings.push({ code: "unknownNode" });
      return endMs;
    }
    // 只量化绝对边界，串联游标仍累加原始时长，避免每段舍入产生累计漂移。
    segments.push({
      targetName,
      startMs: roundKeyframeTime(startMs),
      endMs: roundKeyframeTime(endMs),
      easing: readSegmentEasing(node),
      attrs: node.attrs ?? {},
      ...(groupIndex === undefined ? {} : { groupIndex })
    });
    return endMs;
  }

  warnings.push({ code: "unknownNode" });
  return startMs;
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const roundNumber = (value: number) => Number(value.toFixed(3));

const isPercentValue = (value: unknown) =>
  typeof value === "string" && value.trim().endsWith("%");

const percentReferenceForKey = (key: string, reference: CoordinateReferenceSize) => {
  if (key === "height") return reference.height;
  if (key === "fontSize" || key === "width") return reference.width;
  return undefined;
};

/** 把数值统一成百分比表示（编辑器约定百分比用字符串）。 */
const toPercentValue = (value: unknown, key: string, reference: CoordinateReferenceSize) => {
  const numeric = readBasNumericValue(value);
  if (!numeric) return value;
  if (numeric.percent) return `${roundNumber(numeric.value)}%`;
  const referenceSize = percentReferenceForKey(key, reference);
  return referenceSize ? `${roundNumber((numeric.value / referenceSize) * 100)}%` : `${roundNumber(numeric.value)}%`;
};

const basChannelForKey = (basKey: string): string => {
  const key = toObjectKey(basKey);
  if (key === "x" || key === "y" || key === "scale" || key === "rotateX" || key === "rotateY" || key === "rotateZ") {
    return "transform";
  }
  if (key === "opacity") return "alpha";
  if (key === "color") return "color";
  return `other:${key}`;
};

/** 复刻 bas.js 的 setsIntervals 通道冲突，后出现的顶层 group 覆盖早出现的 group。 */
const dropConflictingSegmentGroups = (segments: BasSegment[], warnings: BasImportWarning[]) => {
  const droppedByTarget = new Map<string, Set<number>>();
  const warned = new Set<string>();
  const targets = new Set(segments.map(segment => segment.targetName));

  for (const targetName of targets) {
    const targetSegments = segments.filter(
      segment => segment.targetName === targetName && segment.groupIndex !== undefined
    );
    const groups = new Map<number, BasSegment[]>();
    for (const segment of targetSegments) {
      const groupIndex = segment.groupIndex!;
      const group = groups.get(groupIndex) ?? [];
      group.push(segment);
      groups.set(groupIndex, group);
    }
    const orderedGroups = [...groups.entries()].sort(([left], [right]) => left - right);
    for (let leftIndex = 0; leftIndex < orderedGroups.length; leftIndex += 1) {
      const [leftGroupIndex, leftGroup] = orderedGroups[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < orderedGroups.length; rightIndex += 1) {
        const [rightGroupIndex, rightGroup] = orderedGroups[rightIndex]!;
        const channels = new Set<string>();
        for (const leftSegment of leftGroup) {
          for (const rightSegment of rightGroup) {
            if (leftSegment.endMs <= leftSegment.startMs || rightSegment.endMs <= rightSegment.startMs) continue;
            if (leftSegment.endMs <= rightSegment.startMs || rightSegment.endMs <= leftSegment.startMs) continue;
            for (const leftKey of Object.keys(leftSegment.attrs)) {
              if (RESERVED_ATTRIBUTES.has(leftKey)) continue;
              for (const rightKey of Object.keys(rightSegment.attrs)) {
                if (RESERVED_ATTRIBUTES.has(rightKey)) continue;
                const channel = basChannelForKey(leftKey);
                if (channel === basChannelForKey(rightKey)) channels.add(channel);
              }
            }
          }
        }
        if (channels.size === 0) continue;
        const dropped = droppedByTarget.get(targetName) ?? new Set<number>();
        dropped.add(leftGroupIndex);
        droppedByTarget.set(targetName, dropped);
        for (const channel of channels) {
          const warningKey = `${targetName}:${channel}`;
          if (warned.has(warningKey)) continue;
          warned.add(warningKey);
          warnings.push({ code: "channelConflictDropped", params: { object: targetName, channel } });
        }
      }
    }
  }

  return segments.filter(segment => {
    if (segment.groupIndex === undefined) return true;
    return !(droppedByTarget.get(segment.targetName)?.has(segment.groupIndex) ?? false);
  });
};

const interpolatePropertyValue = (
  key: string,
  from: unknown,
  to: unknown,
  progress: number,
  rawProgress = progress
) => {
  if (rawProgress <= 0) return from;
  if (rawProgress >= 1) return to;

  const start = readBasNumericValue(from);
  const end = readBasNumericValue(to);
  if (!start || !end) return from;

  if (key === "color") return interpolateRgbColor(start.value, end.value, progress);

  const rawValue = start.value + (end.value - start.value) * progress;
  const value = key === "opacity" ? clamp01(rawValue) : rawValue;
  return end.percent ? `${roundNumber(value)}%` : roundNumber(value);
};

/** 单个属性在某个时刻的取值：段内插值、段结束后保持终值、初值取 def。 */
const resolvePropertyValue = (
  segments: ResolvedSegment[],
  key: string,
  timeMs: number,
  initialValue: unknown
): unknown => {
  let result: unknown = initialValue;

  for (const segment of segments) {
    if (segment.startMs > timeMs) continue;
    if (segment.instant || segment.endMs <= segment.startMs) {
      result = segment.to;
      continue;
    }
    if (timeMs >= segment.endMs) {
      result = segment.to;
      continue;
    }
    if (timeMs <= segment.startMs) {
      result = segment.from;
      continue;
    }
    const span = segment.endMs - segment.startMs;
    const rawProgress = clamp01((timeMs - segment.startMs) / span);
    const progress = evaluateEasing(segment.easing, rawProgress);
    result = interpolatePropertyValue(key, segment.from, segment.to, progress, rawProgress);
  }

  return result;
};

/**
 * 分析各原子时间区间内的并行缓动一致性：
 * - 若区间内所有连续动画共用同一合法缓动（含单链或同缓动多属性），无损保留原生 easing（不展开、不告警）；
 * - 仅当并行属性在同一区间混用不同缓动，或存在不支持的缓动字符串/退化过冲切分时，才回退 100ms 采样并告警。
 */
const planKeyframeSamplingAndEasings = (
  segments: ResolvedSegment[],
  untilMs: number | undefined,
  roundTime: (timeMs: number) => number
): {
  sampleTimes: number[];
  losslessEasingByEndTime: Map<number, string>;
  approximatedSegments: ResolvedSegment[];
} => {
  const baseTimesSet = new Set<number>();
  for (const segment of segments) {
    baseTimesSet.add(roundTime(segment.startMs));
    baseTimesSet.add(roundTime(segment.endMs));
  }
  const initialBaseTimes = [...baseTimesSet].sort((left, right) => left - right);

  // 被跨链边界切分或与其他缓动并行的 steps(...) 段：在每个阶梯跳变前后插入 0.1ms 保持/跳变点对，避免退化为 100ms 斜坡。
  const expandedStepsSegments = new Set<ResolvedSegment>();
  const continuousSegments = segments.filter(segment => !segment.instant && segment.endMs > segment.startMs);
  for (const segment of continuousSegments) {
    const stepsEasing = parseStepsEasing(segment.easing);
    if (!stepsEasing) continue;
    const canonicalSteps = formatStepsEasing(stepsEasing);
    const qStart = roundTime(segment.startMs);
    const qEnd = roundTime(segment.endMs);
    const splitByBoundary =
      (untilMs !== undefined && untilMs > qStart && untilMs < qEnd) ||
      initialBaseTimes.some(time => time > qStart && time < qEnd);
    const conflictsWithParallel = continuousSegments.some(other => {
      if (other === segment) return false;
      if (other.endMs <= segment.startMs || other.startMs >= segment.endMs) return false;
      if (roundTime(other.startMs) !== qStart || roundTime(other.endMs) !== qEnd) return true;
      return canonicalizeEasing(other.easing) !== canonicalSteps;
    });
    if (splitByBoundary || conflictsWithParallel) {
      expandedStepsSegments.add(segment);
      for (const jt of getStepsJumpTimesMs(stepsEasing, segment.startMs, segment.endMs)) {
        const preTime = roundTime(Math.max(segment.startMs, jt - 0.1));
        const jumpTime = roundTime(jt);
        if (preTime >= qStart && preTime <= qEnd) baseTimesSet.add(preTime);
        if (jumpTime >= qStart && jumpTime <= qEnd) baseTimesSet.add(jumpTime);
      }
    }
  }

  let baseTimes = [...baseTimesSet].sort((left, right) => left - right);
  if (untilMs !== undefined && baseTimes.some(time => time > untilMs)) {
    baseTimes = [...baseTimes.filter(time => time < untilMs), untilMs];
  }

  const allTimes = new Set<number>(baseTimes);
  const losslessEasingByEndTime = new Map<number, string>();
  const approximatedSegments: ResolvedSegment[] = [];

  for (let index = 0; index + 1 < baseTimes.length; index += 1) {
    const t0 = baseTimes[index]!;
    const t1 = baseTimes[index + 1]!;
    if (t1 <= t0) continue;

    const active = segments.filter(
      segment => !segment.instant && segment.endMs > segment.startMs && segment.startMs < t1 && segment.endMs > t0
    );
    if (active.length === 0) continue;

    const distinctEasings = new Set<string>();
    let hasUnsupportedOrFallback = false;

    for (const segment of active) {
      if (expandedStepsSegments.has(segment)) {
        // 阶梯平台区间内属性值恒定，不约束并行连续曲线；仅在 0.1ms 跳变缝隙内按线性过渡。
        if (t1 - t0 <= 0.15) {
          distinctEasings.add("linear");
        }
        continue;
      }
      const canonical = canonicalizeEasing(segment.easing);
      if (canonical === null) {
        hasUnsupportedOrFallback = true;
        continue;
      }
      if (canonical === "linear") {
        distinctEasings.add("linear");
        continue;
      }
      if (roundTime(segment.startMs) === t0 && roundTime(segment.endMs) === t1) {
        distinctEasings.add(canonical);
        continue;
      }
      const segSpan = segment.endMs - segment.startMs;
      const sliced = sliceEasingRange(
        canonical,
        (t0 - segment.startMs) / segSpan,
        (t1 - segment.startMs) / segSpan
      );
      if (sliced.fallbackLinear) {
        hasUnsupportedOrFallback = true;
      } else {
        distinctEasings.add(sliced.easing ?? "linear");
      }
    }

    if (!hasUnsupportedOrFallback && distinctEasings.size <= 1) {
      const [onlyEasing] = distinctEasings;
      if (onlyEasing && onlyEasing !== "linear") {
        losslessEasingByEndTime.set(t1, onlyEasing);
      }
      continue;
    }

    // 跨属性并行不同缓动冲突或非法缓动：按 100ms 步长线性采样近似。
    for (let time = t0 + EASING_SAMPLE_INTERVAL_MS; time < t1; time += EASING_SAMPLE_INTERVAL_MS) {
      allTimes.add(roundTime(time));
    }
    for (const segment of active) {
      if (!expandedStepsSegments.has(segment) && !isDefaultLinearEasing(segment.easing)) {
        approximatedSegments.push(segment);
      }
    }
  }

  return {
    sampleTimes: [...allTimes].sort((left, right) => left - right),
    losslessEasingByEndTime,
    approximatedSegments
  };
};

const isStepBoundary = (timeMs: number, segments: ResolvedSegment[]): boolean => {
  const instantChange = segments.some(
    segment => segment.startMs === timeMs && (segment.instant || segment.endMs <= segment.startMs)
  );
  if (!instantChange) return false;

  // 同一时刻还有连续动画进行中或收尾时保持 linear，否则该动画会被 step 冻结到这一帧再跳变。
  const continuousActive = segments.some(
    segment => !segment.instant && segment.startMs < timeMs && segment.endMs >= timeMs
  );
  return !continuousActive;
};

/** 把段内属性转成编辑器字段；返回 null 表示该属性不参与关键帧合并，value 为 null 表示值无法识别。 */
export type SegmentAttributeReader = (attribute: string, raw: unknown) => { key: string; value: unknown } | null;

const readBasAttribute: SegmentAttributeReader = (basKey, raw) => {
  if (RESERVED_ATTRIBUTES.has(basKey)) return null;
  const key = toObjectKey(basKey);
  return { key, value: convertAttributeValue(key, raw) };
};

export type BuildKeyframesParams = {
  name: string;
  resource: Record<string, unknown>;
  segments: BasSegment[];
  allowedKeys: ReadonlySet<string>;
  warnings: BasImportWarning[];
  readAttribute?: SegmentAttributeReader;
  /** 旧动画迁移沿用整毫秒采样，BAS 导入与导出的 0.1ms 对齐。 */
  roundSampleTime?: (timeMs: number) => number;
  /** 同一属性混用数值和百分比时，是否把整条时间线（含资源初值）统一成百分比。 */
  unifyPercentUnits?: boolean;
  /** 超出该时刻的关键帧会被截掉，并在该时刻补一帧采样值。 */
  untilMs?: number;
  /** 混合 px/% 尺寸属性归一化时使用的参考画布。 */
  referenceSize?: CoordinateReferenceSize;
};

/**
 * 把绝对时间段合并成关键帧：每个段的起止点各生成一帧，帧内存放所有被动画属性在该时刻的值。
 * 只出现一次且从 0 开始的不可动画属性会并入 `resource`（会修改传入对象）。
 */
export const buildKeyframesFromSegments = (params: BuildKeyframesParams) => {
  const { name, resource, segments, allowedKeys, warnings } = params;
  const readAttribute = params.readAttribute ?? readBasAttribute;
  const referenceSize = params.referenceSize ?? DEFAULT_COORDINATE_REFERENCE;
  const ordered = [...segments].sort((left, right) => left.startMs - right.startMs);
  const initialValue = (key: string) => resource[key] ?? FALLBACK_INITIAL_VALUES[key] ?? 0;
  const reportedUnsupportedPropertyEasing = new Set<string>();
  const readSupportedAttribute = (basKey: string, rawValue: unknown) => {
    if (Array.isArray(rawValue)) {
      if (!reportedUnsupportedPropertyEasing.has(basKey)) {
        reportedUnsupportedPropertyEasing.add(basKey);
        warnings.push({ code: "unsupportedPropertyEasing", params: { object: name, property: basKey } });
      }
      return null;
    }
    return readAttribute(basKey, rawValue);
  };

  // 每个属性出现次数与首次起点：仅出现一次且从 0 开始时，不可动画属性可并入初始值。
  const counts = new Map<string, number>();
  const firstStarts = new Map<string, number>();
  for (const segment of ordered) {
    for (const [basKey, rawValue] of Object.entries(segment.attrs)) {
      const attribute = readSupportedAttribute(basKey, rawValue);
      if (!attribute) continue;
      const { key } = attribute;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!firstStarts.has(key)) firstStarts.set(key, segment.startMs);
    }
  }

  const grouped = new Map<string, ResolvedSegment[]>();
  const flat: ResolvedSegment[] = [];
  const reportedUnsupported = new Set<string>();

  for (const segment of ordered) {
    for (const [basKey, rawValue] of Object.entries(segment.attrs)) {
      const attribute = readSupportedAttribute(basKey, rawValue);
      if (!attribute || attribute.value === null) continue;
      const { key, value } = attribute;

      if (!allowedKeys.has(key)) {
        // 仅出现一次、从 0 开始且为 0s 瞬时设置时，不可动画属性可无损并入初始值。
        const canMergeAsInitial =
          counts.get(key) === 1 && firstStarts.get(key) === 0 && segment.endMs <= segment.startMs;
        if (canMergeAsInitial) {
          resource[key] = value;
        } else {
          if (!reportedUnsupported.has(key)) {
            reportedUnsupported.add(key);
            warnings.push({ code: "unsupportedAnimation", params: { object: name, property: basKey } });
          }
        }
        continue;
      }

      const list = grouped.get(key) ?? [];
      const resolved: ResolvedSegment = {
        key,
        basKey,
        startMs: segment.startMs,
        endMs: Math.max(segment.endMs, segment.startMs),
        from: resolvePropertyValue(list, key, segment.startMs, initialValue(key)),
        to: value,
        easing: segment.easing,
        instant: INSTANT_PROPERTY_KEYS.has(key)
      };
      list.push(resolved);
      grouped.set(key, list);
      flat.push(resolved);
    }
  }

  // 单位归一：同一属性在关键帧间混用 number / percent 时，预览插值需要参考
  // 尺寸才能换算；只要出现过百分比，就把整条时间线（含资源初值）统一成百分比。
  const percentKeys = new Set<string>();
  for (const [key, list] of params.unifyPercentUnits === false ? new Map<string, ResolvedSegment[]>() : grouped) {
    if (
      isPercentValue(initialValue(key)) ||
      list.some(segment => isPercentValue(segment.from) || isPercentValue(segment.to))
    ) {
      percentKeys.add(key);
    }
  }
  for (const key of percentKeys) {
    const initial = readBasNumericValue(resource[key]);
    if (initial && !initial.percent) resource[key] = toPercentValue(initial, key, referenceSize);
  }

  const { sampleTimes, losslessEasingByEndTime, approximatedSegments } = planKeyframeSamplingAndEasings(
    flat,
    params.untilMs,
    params.roundSampleTime ?? Math.round
  );

  const reportedEasing = new Set<string>();
  for (const segment of approximatedSegments) {
    if (!segment.easing || isDefaultLinearEasing(segment.easing)) continue;
    if (reportedEasing.has(segment.basKey)) continue;
    reportedEasing.add(segment.basKey);
    warnings.push({
      code: "easingApproximated",
      params: { object: name, property: segment.basKey, easing: segment.easing }
    });
  }

  const keyframes: TimelineKeyframe[] = sampleTimes.map(timeMs => {
    const properties: TimelineKeyframeProperties = {};
    for (const [key, list] of grouped) {
      const value = resolvePropertyValue(list, key, timeMs, initialValue(key));
      (properties as Record<string, unknown>)[key] = percentKeys.has(key)
        ? toPercentValue(value, key, referenceSize)
        : value;
    }
    const step = isStepBoundary(timeMs, flat);
    const easing = step ? undefined : losslessEasingByEndTime.get(timeMs);

    return {
      id: createKeyframeId(),
      timeMs,
      properties,
      interpolation: step ? "step" : "linear",
      ...(easing ? { easing } : {})
    };
  });

  const animatedEndMs = flat.reduce((end, segment) => Math.max(end, segment.endMs), 0);
  return { keyframes, animatedEndMs };
};

const hasNonReservedAttributes = (attrs: Record<string, unknown>) =>
  Object.keys(attrs).some(basKey => !RESERVED_ATTRIBUTES.has(basKey));

type DelayedRevealResolution = {
  offsetMs: number;
  revealedOpacity?: number;
  segments: BasSegment[];
};

/**
 * 识别标准 BAS「延时显隐」模式，将前置空等待剥离为 `startTimeOffsetMs`：
 * - `def` 声明 `alpha = 0`；
 * - `[0, T)` 内对象及折叠支架没有任何非保留属性变更（仅空占位 `set {}`）；
 * - `T > 0`（且不超过对象总时长）处存在无冲突的 `0s` `set { alpha = V }` 瞬时显现（`V > 0`），
 *   或由单段淡入渐变从 `T` 开始提升 `alpha`（`V > 0`）。
 */
const resolveDelayedReveal = (
  objectName: string,
  attrs: Record<string, unknown>,
  objectSegments: BasSegment[],
  declaredDuration: number
): DelayedRevealResolution => {
  const identity: DelayedRevealResolution = { offsetMs: 0, segments: objectSegments };
  const initialAlpha = readBasNumericValue(attrs.alpha)?.value;
  if (initialAlpha !== 0) return identity;

  const activeSegments = objectSegments.filter(segment => hasNonReservedAttributes(segment.attrs));
  if (activeSegments.length === 0) return identity;

  const offsetMs = activeSegments.reduce(
    (earliest, segment) => Math.min(earliest, segment.startMs),
    Number.POSITIVE_INFINITY
  );
  if (!Number.isFinite(offsetMs) || offsetMs <= 0 || offsetMs > declaredDuration) {
    return identity;
  }

  const alphaSegmentsAtOffset = objectSegments.filter(
    segment => segment.targetName === objectName && segment.startMs === offsetMs && "alpha" in segment.attrs
  );
  if (alphaSegmentsAtOffset.length === 0) return identity;

  const instantReveals = alphaSegmentsAtOffset.filter(segment => segment.endMs <= segment.startMs);
  const gradientReveals = alphaSegmentsAtOffset.filter(segment => segment.endMs > segment.startMs);

  let revealedOpacity: number | undefined;
  if (instantReveals.length > 0) {
    if (gradientReveals.length > 1) return identity;
    const values = instantReveals
      .map(segment => readBasNumericValue(segment.attrs.alpha)?.value)
      .filter((value): value is number => value !== undefined && Number.isFinite(value));
    if (values.length !== instantReveals.length) return identity;
    const first = values[0]!;
    if (first <= 0 || values.some(value => value !== first)) return identity;
    revealedOpacity = first;
  } else {
    if (gradientReveals.length !== 1) return identity;
    const targetAlpha = readBasNumericValue(gradientReveals[0]!.attrs.alpha)?.value;
    if (targetAlpha === undefined || targetAlpha <= 0) return identity;
  }

  const shiftedSegments: BasSegment[] = [];
  for (const segment of objectSegments) {
    if (segment.startMs < offsetMs && !hasNonReservedAttributes(segment.attrs)) {
      continue;
    }
    let nextAttrs = segment.attrs;
    if (
      revealedOpacity !== undefined &&
      segment.targetName === objectName &&
      segment.startMs === offsetMs &&
      segment.endMs <= offsetMs &&
      "alpha" in segment.attrs
    ) {
      const { alpha: _strippedAlpha, ...rest } = segment.attrs;
      nextAttrs = rest;
    }
    shiftedSegments.push({
      ...segment,
      startMs: roundKeyframeTime(Math.max(0, segment.startMs - offsetMs)),
      endMs: roundKeyframeTime(Math.max(0, segment.endMs - offsetMs)),
      attrs: nextAttrs
    });
  }

  return {
    offsetMs,
    ...(revealedOpacity !== undefined ? { revealedOpacity } : {}),
    segments: shiftedSegments
  };
};

/**
 * 把解析结果转换成时间轴对象。
 *
 * 每个 `def` 生成一个资源 + 一组关键帧；`sets` 先展开成绝对时间段，再按对象
 * 合并为「每个时间点存放全部被动画属性」的关键帧。
 *
 * `options.startTimeMs` 不参与转换：关键帧时间相对片段起点，真正的平移由
 * `useTimelineStore().importBasObjects` 写入 `clip.startTime` / 分组起点完成。
 */
export const convertParsedBas = (
  parsed: BasParseResult,
  options: BasImportOptions = { startTimeMs: 0 }
): BasImportResult => {
  const reference = options.referenceSize ?? DEFAULT_COORDINATE_REFERENCE;
  // 编辑器的 x/y 只保存百分比，数值坐标在合并关键帧前先换算，避免混合单位插值。
  const readAttribute: SegmentAttributeReader = (basKey, raw) => {
    const attribute = readBasAttribute(basKey, raw);
    if (!attribute || attribute.value === null || !isCoordinateField(attribute.key)) return attribute;
    return { key: attribute.key, value: toPercentCoordinate(attribute.value, attribute.key, reference) ?? null };
  };
  const warnings: BasImportWarning[] = [];
  const objects: BasImportObject[] = [];
  const segments: BasSegment[] = [];

  for (const [groupIndex, node] of (parsed.sets ?? []).entries()) {
    expandSetNode(node as RawBasSet, 0, segments, warnings, groupIndex);
  }
  const resolvedSegments = dropConflictingSegmentGroups(segments, warnings);

  type ValidDefEntry = {
    type: "text" | "button" | "path";
    name: string;
    attrs: Record<string, unknown>;
    parentName: string | null;
  };
  const validDefs: ValidDefEntry[] = [];
  const parentRefCounts = new Map<string, number>();

  for (const rawDef of parsed.defs ?? []) {
    const def = rawDef as RawBasDef;
    const type = def.obj_type;
    if (type !== "text" && type !== "button" && type !== "path") {
      warnings.push({ code: "unknownObject", params: { object: String(def.name ?? "") } });
      continue;
    }
    const name = typeof def.name === "string" && def.name ? def.name : `${type}_${validDefs.length + 1}`;
    const attrs = def.attrs ?? {};
    const rawParent = readBasStringValue(attrs.parent);
    const parentName = rawParent ? decodeBasText(rawParent) : null;
    if (parentName) {
      parentRefCounts.set(parentName, (parentRefCounts.get(parentName) ?? 0) + 1);
    }
    validDefs.push({ type, name, attrs, parentName });
  }

  const defByName = new Map(validDefs.map(entry => [entry.name, entry]));
  const isZeroOrAbsent = (raw: unknown) => {
    if (raw === undefined || raw === null) return true;
    const numeric = readBasNumericValue(raw);
    return numeric !== null && numeric.value === 0;
  };
  const isOneOrAbsent = (raw: unknown) => {
    if (raw === undefined || raw === null) return true;
    const numeric = readBasNumericValue(raw);
    return numeric !== null && numeric.value === 1;
  };
  const segmentKeysForTarget = (targetName: string) => {
    const keys = new Set<string>();
    for (const segment of resolvedSegments) {
      if (segment.targetName !== targetName) continue;
      for (const basKey of Object.keys(segment.attrs)) {
        if (RESERVED_ATTRIBUTES.has(basKey)) continue;
        keys.add(toObjectKey(basKey));
      }
    }
    return keys;
  };

  // 识别并折叠编译器为保留按钮静态 scale 而生成的隐藏 `<name>_scale` def text 支架，
  // 避免导出再导入时凭空多出 `\u200b` 幽灵文本片段。
  const foldedRigNames = new Set<string>();
  const foldedRigByChildName = new Map<string, ValidDefEntry>();
  for (const rigEntry of validDefs) {
    if (rigEntry.type !== "text" || rigEntry.parentName !== null || !rigEntry.name.endsWith("_scale")) continue;
    if (parentRefCounts.get(rigEntry.name) !== 1) continue;
    const rigContent = readBasStringValue(rigEntry.attrs.content);
    if (rigContent === null || decodeBasText(rigContent) !== "\u200b") continue;
    if (readBasNumericValue(rigEntry.attrs.textShadow)?.value !== 0) continue;

    const childName = rigEntry.name.slice(0, -"_scale".length);
    if (!childName) continue;
    const childEntry = defByName.get(childName);
    if (!childEntry || childEntry.type !== "button" || childEntry.parentName !== rigEntry.name) continue;
    if (
      !isZeroOrAbsent(childEntry.attrs.x) ||
      !isZeroOrAbsent(childEntry.attrs.y) ||
      !isOneOrAbsent(childEntry.attrs.scale) ||
      !isZeroOrAbsent(childEntry.attrs.zIndex)
    ) {
      continue;
    }

    const rigKeys = segmentKeysForTarget(rigEntry.name);
    const childKeys = segmentKeysForTarget(childEntry.name);
    const rigOnlyMoves = [...rigKeys].every(key => key === "x" || key === "y");
    const childHasMove = childKeys.has("x") || childKeys.has("y");
    if (!rigOnlyMoves || childHasMove) continue;

    foldedRigNames.add(rigEntry.name);
    foldedRigByChildName.set(childEntry.name, rigEntry);
  }

  for (const entry of validDefs) {
    if (foldedRigNames.has(entry.name)) continue;

    const { type, name, attrs } = entry;
    const foldedRig = foldedRigByChildName.get(name);
    const fields: readonly string[] = IMPORTABLE_FIELDS_BY_TYPE[type];
    const resource: Record<string, unknown> = { type };

    for (const [basKey, rawValue] of Object.entries(attrs)) {
      const attribute = readAttribute(basKey, rawValue);
      if (!attribute || !fields.includes(attribute.key)) continue;
      if (attribute.value !== null) resource[attribute.key] = attribute.value;
    }

    if (foldedRig) {
      for (const rigKey of ["x", "y", "scale", "zIndex"] as const) {
        const rawValue = foldedRig.attrs[rigKey];
        if (rawValue === undefined) continue;
        const attribute = readAttribute(rigKey, rawValue);
        if (attribute && attribute.value !== null) resource[attribute.key] = attribute.value;
      }
    }

    if (type === "button") {
      const target = convertTargetValue(attrs.target, name, warnings);
      if (target) resource.target = target;
    }

    const rawDeclaredDuration = readSegmentDuration(attrs.duration);
    const rawRigDuration = foldedRig ? readSegmentDuration(foldedRig.attrs.duration) : 0;
    const hasExplicitDuration = rawDeclaredDuration > 0 || rawRigDuration > 0;
    const targetNames = foldedRig ? new Set([name, foldedRig.name]) : new Set([name]);
    const targetSegments = resolvedSegments.filter(segment => targetNames.has(segment.targetName));
    const animatedObjectEndMs = targetSegments.reduce((end, segment) => Math.max(end, segment.endMs), 0);
    const declaredDuration = hasExplicitDuration
      ? Math.max(
          rawDeclaredDuration > 0 ? roundKeyframeTime(rawDeclaredDuration) : 0,
          rawRigDuration > 0 ? roundKeyframeTime(rawRigDuration) : 0
        )
      : targetSegments.length > 0
        ? roundKeyframeTime(animatedObjectEndMs)
        : BAS_DEFAULT_DURATION_MS;
    const allowedKeys = new Set<string>(ANIMATABLE_KEYS_BY_TYPE[type]);
    const objectSegments = targetSegments;
    const delayedReveal = resolveDelayedReveal(name, attrs, objectSegments, declaredDuration);
    if (delayedReveal.revealedOpacity !== undefined) {
      resource.opacity = delayedReveal.revealedOpacity;
    }
    const effectiveDeclaredDuration =
      delayedReveal.offsetMs > 0
        ? roundKeyframeTime(Math.max(0, declaredDuration - delayedReveal.offsetMs))
        : declaredDuration;

    const { keyframes, animatedEndMs } = buildKeyframesFromSegments({
      name,
      resource,
      segments: delayedReveal.segments,
      allowedKeys,
      warnings,
      roundSampleTime: roundKeyframeTime,
      readAttribute,
      referenceSize: reference,
      ...(hasExplicitDuration || delayedReveal.offsetMs > 0 ? { untilMs: effectiveDeclaredDuration } : {})
    });

    const parentName = foldedRig ? null : entry.parentName;

    objects.push({
      name,
      resource: resource as BasImportResource,
      durationMs: hasExplicitDuration ? effectiveDeclaredDuration : Math.max(effectiveDeclaredDuration, animatedEndMs),
      keyframes,
      ...(delayedReveal.offsetMs > 0 ? { startTimeOffsetMs: delayedReveal.offsetMs } : {}),
      ...(parentName ? { parentName } : {})
    });
  }

  // 父对象必须是文本（编译器在导出时有同样的限制）。
  const byName = new Map(objects.map(object => [object.name, object]));
  for (const object of objects) {
    if (!object.parentName) continue;
    const parent = byName.get(object.parentName);
    if (!parent || parent.resource.type !== "text") {
      warnings.push({
        code: "invalidParent",
        params: { object: object.name, parent: object.parentName }
      });
      delete object.parentName;
    }
  }

  if (objects.length === 0) warnings.push({ code: "noObjects" });

  return {
    objects,
    durationMs: objects.reduce((end, object) => Math.max(end, (object.startTimeOffsetMs ?? 0) + object.durationMs), 0),
    warnings
  };
};

/**
 * 解析时间输入：`5`（秒）、`5.5s`、`500ms`、`1m30s`、`1h2m3s500ms`、`00:05.500`、`01:00:05.000`。
 *
 * @returns 毫秒；空串或无法解析时返回 null
 */
export const parseStartTimeInput = (input: string): number | null => {
  const text = input.trim();
  if (!text) return null;

  const clock = text.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (clock) {
    const [, hours, minutes, seconds, fraction] = clock;
    const hoursMs = Number(hours ?? 0) * 3600000;
    const minutesMs = Number(minutes) * 60000;
    const secondsMs = Number(seconds) * 1000;
    const fractionMs = fraction ? Number(fraction.padEnd(3, "0")) : 0;
    return hoursMs + minutesMs + secondsMs + fractionMs;
  }

  const plainSeconds = text.match(/^(\d+(?:\.\d+)?)$/);
  if (plainSeconds) {
    const value = Number(plainSeconds[1]);
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : null;
  }

  const compoundPattern = /^(?:\d+(?:\.\d+)?\s*(?:ms|s|m|h)\s*)+$/i;
  if (!compoundPattern.test(text)) return null;

  let totalMs = 0;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi)) {
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value < 0) return null;
    const unit = match[2]!.toLowerCase();
    if (unit === "h") totalMs += value * 3600000;
    else if (unit === "m") totalMs += value * 60000;
    else if (unit === "s") totalMs += value * 1000;
    else totalMs += value;
  }
  return Math.round(totalMs);
};

/** 把毫秒格式化成可回填到开始时间输入框的文本（`mm:ss.mmm` / `hh:mm:ss.mmm`）。 */
export const formatStartTimeInput = (timeMs: number): string => {
  const total = Math.max(0, Math.round(timeMs));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const milliseconds = total % 1000;
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${hours > 0 ? `${pad(hours)}:` : ""}${pad(minutes)}:${pad(seconds)}.${pad(milliseconds, 3)}`;
};
