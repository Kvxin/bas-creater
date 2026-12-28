import type { DanmuType } from "@/types/danmu";
import type {
  EffectCategory,
  EffectColorStop,
  EffectInstance,
  EffectParam,
  EffectParams,
  EffectPatch,
  EffectPlugin,
  EffectPoint,
  EffectPreviewConfig,
  EffectPreviewSample,
  EffectSchema,
  EffectSelectOption,
  EffectText,
  EffectTypewriterPatch,
  TypewriterMode,
  EffectTransformDelta,
  EffectTransformDeltaKey,
  EffectTextFrame,
  EffectTextScramblePatch,
  EffectTextScrambleCharset,
  EffectTextScrambleMode
} from "@/types/effects";
import { interpolateRgbColor } from "@/core/danmuDefaults";
import { createTimelineId } from "@/core/timelineGroups";

export type {
  EffectCategory,
  EffectColorStop,
  EffectInstance,
  EffectParam,
  EffectParams,
  EffectPatch,
  EffectPlugin,
  EffectPoint,
  EffectPreviewConfig,
  EffectPreviewSample,
  EffectSchema,
  EffectSelectOption,
  EffectText,
  EffectTypewriterPatch,
  TypewriterMode,
  EffectTransformDelta,
  EffectTransformDeltaKey,
  EffectTextFrame,
  EffectTextScramblePatch,
  EffectTextScrambleCharset,
  EffectTextScrambleMode
};

export type EffectDefStyle = NonNullable<EffectPatch["defStyle"]>;

export const MAX_CLIP_EFFECTS = 64;
const MAX_CURVE_POINTS = 64;
const MAX_TYPEWRITER_CURSOR_LENGTH = 16;
const TYPEWRITER_CURSOR_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/;

export const EFFECT_CATEGORIES: readonly EffectCategory[] = ["animation", "style"];

export const defineEffect = <S extends EffectSchema>(plugin: EffectPlugin<S>) => plugin;

export const matchesEffect = (plugin: EffectPlugin, instance: EffectInstance) =>
  plugin.id === instance.pluginId &&
  plugin.version === instance.pluginVersion &&
  plugin.apiVersion === instance.apiVersion;

export const effectText = (text: EffectText, locale: string) =>
  typeof text === "string" ? text : ((locale === "en" || locale === "ja") && text[locale]) || text["zh-CN"];

export const defaultEffectParams = (plugin: EffectPlugin): EffectParams =>
  Object.fromEntries(Object.entries(plugin.params).map(([key, field]) => [key, field.default]));

/** 判断该特效是否包含 BAS `set` 支持按时间区间作用的动态属性（`opacityLimit`、`color`、`colorStops`、`typewriter` 或 `transformDelta`）。 */
export const isDynamicEffect = (effect: Pick<EffectInstance, "patch">): boolean =>
  effect.patch.opacityLimit !== undefined ||
  effect.patch.color !== undefined ||
  effect.patch.colorStops !== undefined ||
  effect.patch.typewriter !== undefined ||
  effect.patch.textFrames !== undefined ||
  effect.patch.textScramble !== undefined ||
  effect.patch.transformDelta !== undefined;

/** 缺省值保持向后兼容，只有显式 false 才会旁路特效。 */
export const isEffectEnabled = (effect: Pick<EffectInstance, "enabled">): boolean => effect.enabled !== false;

export const getActiveEffects = <T extends Pick<EffectInstance, "enabled">>(effects: readonly T[] | undefined): T[] =>
  effects?.filter(isEffectEnabled) ?? [];

/** 判断激活特效是否会驱动 text/content 文案通道。 */
export const hasTextContentEffect = (effects: readonly EffectInstance[] | undefined): boolean =>
  Boolean(
    getActiveEffects(effects).some(
      effect =>
        effect.patch.typewriter !== undefined ||
        effect.patch.textFrames !== undefined ||
        effect.patch.textScramble !== undefined
    )
  );

export const hasTransformDelta = (effects: readonly EffectInstance[] | undefined): boolean =>
  Boolean(getActiveEffects(effects).some(effect => effect.patch.transformDelta !== undefined));

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isEffectKey = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-zA-Z][\w.-]*$/.test(value) &&
  !Object.prototype.hasOwnProperty.call(Object.prototype, value);

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isColor = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const isHexInt = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value) && value >= 0 && value <= 0xffffff;
const isUnit = (value: unknown): value is number => isFiniteNumber(value) && value >= 0 && value <= 1;

const isLabel = (value: unknown): value is EffectText =>
  (typeof value === "string" && !!value.trim()) ||
  (isRecord(value) &&
    typeof value["zh-CN"] === "string" &&
    !!value["zh-CN"].trim() &&
    Object.values(value).every(label => typeof label === "string"));

function isSelectOption(option: unknown): option is EffectSelectOption {
  return (
    isRecord(option) &&
    typeof option.value === "string" &&
    option.value.trim().length > 0 &&
    isLabel(option.label)
  );
}

function isParam(field: unknown): field is EffectParam {
  if (!isRecord(field) || !isLabel(field.label)) return false;
  if (field.type === "color") return isColor(field.default);
  if (field.type === "string") {
    return typeof field.default === "string" && (field.placeholder === undefined || isLabel(field.placeholder));
  }
  if (field.type === "select") {
    if (!Array.isArray(field.options) || !field.options.length || !field.options.every(isSelectOption)) return false;
    const values = field.options.map(option => option.value);
    if (new Set(values).size !== values.length) return false;
    return typeof field.default === "string" && values.includes(field.default);
  }
  return (
    field.type === "number" &&
    isFiniteNumber(field.min) &&
    isFiniteNumber(field.max) &&
    field.min <= field.max &&
    isFiniteNumber(field.step) &&
    field.step > 0 &&
    isFiniteNumber(field.default)
  );
}

export function validateEffectParams(plugin: EffectPlugin, values: EffectParams) {
  for (const [key, field] of Object.entries(plugin.params)) {
    const value = values[key];
    if (field.type === "color" && isColor(value)) continue;
    if (field.type === "string" && typeof value === "string") continue;
    const compatibleValue =
      plugin.id === "core.slide-out" && key === "direction" && value === "top"
        ? "up"
        : plugin.id === "core.slide-out" && key === "direction" && value === "bottom"
          ? "down"
          : value;
    if (
      field.type === "select" &&
      typeof compatibleValue === "string" &&
      field.options.some(option => option.value === compatibleValue)
    ) {
      continue;
    }
    if (field.type === "number" && isFiniteNumber(value) && value >= field.min && value <= field.max) {
      const steps = (value - field.min) / field.step;
      if (Math.abs(steps - Math.round(steps)) < 1e-7) continue;
    }
    throw new Error(`${plugin.id} · ${key}: invalid parameter`);
  }
  for (const key of Object.keys(values)) {
    if (!Object.prototype.hasOwnProperty.call(plugin.params, key))
      throw new Error(`${plugin.id} · ${key}: unknown parameter`);
  }
}

export function assertPlugin(value: unknown): asserts value is EffectPlugin {
  if (!isRecord(value) || !isEffectKey(value.id)) throw new Error("Invalid plugin ID");
  if (value.apiVersion !== 2) throw new Error(`${value.id}: unsupported API ${value.apiVersion}`);
  if (
    typeof value.version !== "string" ||
    !value.version.trim() ||
    (value.category !== undefined && !EFFECT_CATEGORIES.includes(value.category as EffectCategory)) ||
    !isLabel(value.title) ||
    (value.description !== undefined && !isLabel(value.description)) ||
    !Array.isArray(value.targets) ||
    !value.targets.length ||
    !value.targets.every(type => ["text", "button", "path"].includes(type)) ||
    typeof value.build !== "function" ||
    !isRecord(value.params)
  )
    throw new Error(`${value.id}: invalid definition`);
  for (const [key, field] of Object.entries(value.params)) {
    if (!isEffectKey(key) || !isParam(field)) throw new Error(`${value.id} · ${key}: invalid parameter definition`);
  }
  if (value.preview !== undefined) {
    if (
      !isRecord(value.preview) ||
      Object.keys(value.preview).some(key => key !== "params" && key !== "sampleAt" && key !== "sampleText")
    ) {
      throw new Error(`${value.id}: invalid preview definition`);
    }
    if (value.preview.sampleAt !== undefined && !isUnit(value.preview.sampleAt)) {
      throw new Error(`${value.id}: invalid preview sampleAt`);
    }
    if (value.preview.sampleText !== undefined && !isLabel(value.preview.sampleText)) {
      throw new Error(`${value.id}: invalid preview sampleText`);
    }
    if (value.preview.params !== undefined) {
      if (!isRecord(value.preview.params)) throw new Error(`${value.id}: invalid preview params`);
      const plugin = value as unknown as EffectPlugin;
      validateEffectParams(plugin, { ...defaultEffectParams(plugin), ...(value.preview.params as EffectParams) });
    }
  }
}

/**
 * BAS `def` 静态样式属性表（这些属性在 bas.js 中仅在 `def` 初始化 DOM 时读取，不支持 `set` 动画）。
 * `color` 在 BAS `text` 中支持通过 `set` 生成 `@keyframes` 颜色动画，单独作为 `EffectPatch.color` 处理。
 */
const defStyleKeys: Record<DanmuType, readonly string[]> = {
  text: ["strokeWidth", "strokeColor"],
  button: ["textColor", "fillColor"],
  path: ["borderColor", "fillColor"]
};

/** 兼容旧版工程快照与插件中的 `patch.style`：将静态属性迁入 `defStyle`，`color` 迁入动态 `patch.color`。 */
export function normalizeEffectPatch(rawPatch: unknown): unknown {
  if (!isRecord(rawPatch) || !("style" in rawPatch)) return rawPatch;
  const { style, ...rest } = rawPatch;
  if (!isRecord(style)) return rawPatch;
  const next: Record<string, unknown> = { ...rest };
  const defStyle: Record<string, unknown> = isRecord(next.defStyle) ? { ...next.defStyle } : {};
  for (const [key, value] of Object.entries(style)) {
    if (key === "color") {
      if (next.color === undefined) next.color = value;
    } else {
      defStyle[key] = value;
    }
  }
  if (Object.keys(defStyle).length) next.defStyle = defStyle;
  return next;
}

const TRANSFORM_DELTA_KEYS: readonly EffectTransformDeltaKey[] = [
  "dx",
  "dy",
  "scaleFactor",
  "rotateX",
  "rotateY",
  "rotateZ"
];
const TEXT_ONLY_TRANSFORM_DELTA_KEYS = new Set<EffectTransformDeltaKey>(["scaleFactor", "rotateX", "rotateY", "rotateZ"]);

function validateCurve(
  points: unknown,
  isValidValue: (value: unknown) => boolean,
  curveError: string,
  pointError: string
): asserts points is EffectPoint[] {
  if (
    !Array.isArray(points) ||
    points.length < 2 ||
    points.length > MAX_CURVE_POINTS ||
    points[0]?.at !== 0 ||
    points[points.length - 1]?.at !== 1
  )
    throw new Error(curveError);
  let last = -1;
  for (const point of points) {
    if (!isRecord(point) || !isUnit(point.at) || point.at <= last || !isValidValue(point.value))
      throw new Error(pointError);
    last = point.at;
  }
}

export function validatePatch(patch: unknown, type: DanmuType): asserts patch is EffectPatch {
  if (
    !isRecord(patch) ||
    Object.keys(patch).some(
      key =>
        key !== "defStyle" &&
        key !== "color" &&
        key !== "colorStops" &&
        key !== "opacityLimit" &&
        key !== "typewriter" &&
        key !== "textFrames" &&
        key !== "textScramble" &&
        key !== "transformDelta"
    )
  )
    throw new Error("Invalid host effect patch");
  if (patch.defStyle !== undefined) {
    if (!isRecord(patch.defStyle)) throw new Error("Invalid host style");
    for (const [key, value] of Object.entries(patch.defStyle)) {
      const valid =
        isFiniteNumber(value) && (key === "strokeWidth" ? value >= 0 && value <= 64 : isHexInt(value));
      if (!valid || !defStyleKeys[type].includes(key)) throw new Error(`Invalid ${type} effect style: ${key}`);
    }
  }
  if (patch.color !== undefined) {
    if (type !== "text" || !isHexInt(patch.color)) throw new Error(`Invalid ${type} effect style: color`);
  }
  const colorStops = patch.colorStops;
  if (colorStops !== undefined) {
    if (type !== "text" && type !== "button") {
      throw new Error(`Invalid ${type} effect style: colorStops`);
    }
    if (patch.color !== undefined) {
      throw new Error("Effect patch cannot specify both color and colorStops");
    }
    if (
      !Array.isArray(colorStops) ||
      colorStops.length < 2 ||
      colorStops.length > MAX_CURVE_POINTS ||
      colorStops[0]?.at !== 0 ||
      colorStops[colorStops.length - 1]?.at !== 1
    ) {
      throw new Error("Invalid color stops");
    }
    let last = -1;
    for (const stop of colorStops) {
      if (
        !isRecord(stop) ||
        Object.keys(stop).some(key => key !== "at" && key !== "color") ||
        !isUnit(stop.at) ||
        stop.at <= last ||
        !isHexInt(stop.color)
      ) {
        throw new Error("Invalid color stop");
      }
      last = stop.at;
    }
  }
  const points = patch.opacityLimit;
  if (points !== undefined) {
    validateCurve(points, isUnit, "Invalid opacity curve", "Invalid opacity point");
  }
  let hasTransformDeltaCurves = false;
  if (patch.transformDelta !== undefined) {
    if (!isRecord(patch.transformDelta)) throw new Error("Invalid transformDelta");
    for (const [key, curve] of Object.entries(patch.transformDelta)) {
      if (!TRANSFORM_DELTA_KEYS.includes(key as EffectTransformDeltaKey)) {
        throw new Error(`Invalid transformDelta channel: ${key}`);
      }
      if (curve === undefined) continue;
      if (type !== "text" && TEXT_ONLY_TRANSFORM_DELTA_KEYS.has(key as EffectTransformDeltaKey)) {
        throw new Error(`Invalid ${type} effect transformDelta: ${key}`);
      }
      const valueGuard =
        key === "scaleFactor" ? (v: unknown) => isFiniteNumber(v) && v >= 0 : isFiniteNumber;
      validateCurve(curve, valueGuard, `Invalid transformDelta ${key} curve`, `Invalid transformDelta ${key} point`);
      hasTransformDeltaCurves = true;
    }
    if (!hasTransformDeltaCurves) throw new Error("Empty transformDelta");
  }
  if (patch.typewriter !== undefined) {
    if (type !== "text" && type !== "button") {
      throw new Error(`Invalid ${type} effect patch: typewriter`);
    }
    const tw = patch.typewriter;
    if (
      !isRecord(tw) ||
      Object.keys(tw).some(key => key !== "mode" && key !== "start" && key !== "end" && key !== "cursor") ||
      (tw.mode !== "reveal" && tw.mode !== "erase") ||
      !isUnit(tw.start) ||
      !isUnit(tw.end) ||
      tw.start >= tw.end ||
      (tw.cursor !== undefined &&
        (typeof tw.cursor !== "string" ||
          tw.cursor.length > MAX_TYPEWRITER_CURSOR_LENGTH ||
          TYPEWRITER_CURSOR_CONTROL_RE.test(tw.cursor)))
    ) {
      throw new Error("Invalid typewriter effect patch");
    }
  }
  if (patch.textFrames !== undefined) {
    if (type !== "text" && type !== "button") throw new Error(`Invalid ${type} effect patch: textFrames`);
    if (
      !Array.isArray(patch.textFrames) ||
      patch.textFrames.length < 2 ||
      patch.textFrames.length > MAX_CURVE_POINTS ||
      patch.textFrames[0]?.at !== 0 ||
      patch.textFrames[patch.textFrames.length - 1]?.at !== 1
    ) {
      throw new Error("Invalid text frame sequence");
    }
    let last = -1;
    for (const frame of patch.textFrames) {
      if (
        !isRecord(frame) ||
        Object.keys(frame).some(key => key !== "at" && key !== "text") ||
        !isUnit(frame.at) ||
        frame.at <= last ||
        typeof frame.text !== "string" ||
        frame.text.length === 0 ||
        TYPEWRITER_CURSOR_CONTROL_RE.test(frame.text)
      ) {
        throw new Error("Invalid text frame");
      }
      last = frame.at;
    }
  }
  if (patch.textScramble !== undefined) {
    if (type !== "text" && type !== "button") throw new Error(`Invalid ${type} effect patch: textScramble`);
    const scramble = patch.textScramble;
    const charsets: readonly EffectTextScrambleCharset[] = ["ascii", "digits", "binary", "katakana", "blocks"];
    if (
      !isRecord(scramble) ||
      Object.keys(scramble).some(key => !["mode", "charset", "steps", "seed", "start", "end"].includes(key)) ||
      !["reveal", "erase", "glitch"].includes(scramble.mode as string) ||
      !charsets.includes(scramble.charset as EffectTextScrambleCharset) ||
      !isPositiveInteger(scramble.steps) ||
      scramble.steps < 2 ||
      scramble.steps > MAX_CURVE_POINTS ||
      !Number.isSafeInteger(scramble.seed) ||
      !isUnit(scramble.start) ||
      !isUnit(scramble.end) ||
      scramble.start >= scramble.end
    ) {
      throw new Error("Invalid text scramble patch");
    }
  }
  const hasDefStyle = Object.keys(patch.defStyle ?? {}).length > 0;
  if (
    !points &&
    !colorStops &&
    !hasDefStyle &&
    patch.color === undefined &&
    patch.typewriter === undefined &&
    patch.textFrames === undefined &&
    patch.textScramble === undefined &&
    !hasTransformDeltaCurves
  )
    throw new Error("Empty host effect patch");
}

export function validateInstance(
  effect: unknown,
  type: DanmuType,
  clipDuration: number
): asserts effect is EffectInstance {
  if (
    !isRecord(effect) ||
    typeof effect.id !== "string" ||
    !effect.id ||
    !isEffectKey(effect.pluginId) ||
    typeof effect.pluginVersion !== "string" ||
    !effect.pluginVersion.trim() ||
    !isPositiveInteger(effect.apiVersion) ||
    !isRecord(effect.params) ||
    !Object.entries(effect.params).every(
      ([key, value]) => isEffectKey(key) && (typeof value === "string" || isFiniteNumber(value))
    ) ||
    !Array.isArray(effect.range) ||
    effect.range.length !== 2 ||
    !isUnit(effect.range[0]) ||
    !isUnit(effect.range[1]) ||
    effect.range[0] > effect.range[1] ||
    !Array.isArray(effect.span) ||
    effect.span.length !== 2 ||
    !isFiniteNumber(effect.span[0]) ||
    !isFiniteNumber(effect.span[1]) ||
    effect.span[0] < 0 ||
    effect.span[0] > effect.span[1] ||
    effect.span[1] > clipDuration ||
    (effect.enabled !== undefined && typeof effect.enabled !== "boolean")
  )
    throw new Error("Invalid attached effect");
  effect.patch = normalizeEffectPatch(effect.patch) as EffectPatch;
  validatePatch(effect.patch, type);
  // 纯 def 静态样式特效在 BAS 中不支持按时间区间切换，其 span 必须覆盖整个片段。
  if (!isDynamicEffect(effect as unknown as EffectInstance)) {
    if (effect.span[0] !== 0 || effect.span[1] !== clipDuration) {
      throw new Error("Static defStyle effect must cover the entire clip duration");
    }
  }
}

export function buildInstance(
  plugin: EffectPlugin,
  targetType: DanmuType,
  params: EffectParams,
  previous: Pick<EffectInstance, "span"> & Partial<Pick<EffectInstance, "id" | "range" | "enabled">>,
  clipDuration?: number
): EffectInstance {
  validateEffectParams(plugin, params);
  const rawPatch = normalizeEffectPatch(plugin.build({ targetType, params: Object.freeze({ ...params }) }));
  validatePatch(rawPatch, targetType);
  const span: [number, number] =
    !isDynamicEffect({ patch: rawPatch }) && clipDuration !== undefined ? [0, clipDuration] : [...previous.span];
  return {
    id: previous.id ?? createTimelineId("fx"),
    pluginId: plugin.id,
    pluginVersion: plugin.version,
    apiVersion: plugin.apiVersion,
    params: { ...params },
    patch: JSON.parse(JSON.stringify(rawPatch)),
    enabled: previous.enabled,
    range: previous.range ?? [0, 1],
    span
  };
}

/**
 * 截取片段内 [offset, offset + duration] 的特效，结果以截取起点为新的零点。
 * - 动态特效（`opacityLimit` / `color`）：与该区间没有交集的被丢弃；被截断的同步收窄曲线采样区间，保留原有的播放进度。
 * - 静态 `defStyle` 特效：始终跟随所属片段覆盖 `[0, duration]`。
 */
export function sliceEffects(effects: EffectInstance[], offset: number, duration: number, copy = false) {
  const end = offset + duration;
  return effects.flatMap(effect => {
    if (!isDynamicEffect(effect)) {
      return [
        {
          ...effect,
          id: copy ? createTimelineId("fx") : effect.id,
          range: [0, 1] as [number, number],
          span: [0, duration] as [number, number]
        }
      ];
    }
    const [spanStart, spanEnd] = effect.span;
    const from = Math.max(spanStart, offset);
    const to = Math.min(spanEnd, end);
    const length = spanEnd - spanStart;
    if (to < from || (to === from && length > 0)) return [];
    const [rangeStart, rangeEnd] = effect.range;
    const sample = (time: number) =>
      length > 0
        ? Math.max(0, Math.min(1, rangeStart + (rangeEnd - rangeStart) * ((time - spanStart) / length)))
        : rangeStart;
    const sliced: EffectInstance = {
      ...effect,
      id: copy ? createTimelineId("fx") : effect.id,
      range: [sample(from), sample(to)],
      // 单独夹到 duration，避免浮点误差让区间越过片段终点。
      span: [Math.min(from - offset, duration), Math.min(to - offset, duration)]
    };
    return [sliced];
  });
}

// 相同时刻的两个点分别表示跳变前后，保留宿主的 step 关键帧。
export function opacityAt(points: EffectPoint[], at: number, before = false): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid]!.at < at || (!before && points[mid]!.at === at)) low = mid + 1;
    else high = mid;
  }
  const right = points[low];
  const left = points[low - 1];
  if (!left) return points[0]!.value;
  if (!right) return left.value;
  return left.value + (right.value - left.value) * ((at - left.at) / (right.at - left.at));
}

export function limitCurve(host: EffectPoint[], limit: EffectPoint[]) {
  const times = [...new Set([...host, ...limit].map(point => point.at))].sort((a, b) => a - b);
  const result: EffectPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    const at = times[i]!;
    const before = Math.min(opacityAt(host, at, true), opacityAt(limit, at, true));
    const alpha = opacityAt(host, at);
    const cap = opacityAt(limit, at);
    result.push({ at, value: before });
    if (Math.min(alpha, cap) !== before) result.push({ at, value: Math.min(alpha, cap) });
    const end = times[i + 1];
    if (end === undefined) break;
    const nextAlpha = opacityAt(host, end, true);
    const nextCap = opacityAt(limit, end, true);
    const gap = alpha - cap;
    const nextGap = nextAlpha - nextCap;
    // 两条直线中途相交时补上折点，避免修改宿主较低的透明度。
    if (gap * nextGap < 0) {
      const fraction = gap / (gap - nextGap);
      result.push({ at: at + fraction * (end - at), value: alpha + fraction * (nextAlpha - alpha) });
    }
  }
  return result;
}

export function applyOpacityLimits(host: EffectPoint[], effects: EffectInstance[], duration: number) {
  for (const {
    patch,
    range: [from, to],
    span: [start, end]
  } of getActiveEffects(effects)) {
    if (!patch.opacityLimit) continue;
    const curve = patch.opacityLimit;
    if (duration === 0) {
      host = [{ at: 0, value: Math.min(opacityAt(host, 0), opacityAt(curve, from)) }];
      continue;
    }
    if (end <= start) continue;
    // 特效区间外不限制透明度；区间两端各用一对同时刻的点表示跳变。
    const limit = [
      ...(start > 0 ? [{ at: 0, value: 1 }, { at: start, value: 1 }] : []),
      { at: start, value: opacityAt(curve, from) },
      ...curve
        .filter(point => point.at > from && point.at < to)
        .map(point => ({
          at: start + ((point.at - from) / (to - from)) * (end - start),
          value: point.value
        })),
      { at: end, value: opacityAt(curve, to) },
      ...(end < duration ? [{ at: end, value: 1 }, { at: duration, value: 1 }] : [])
    ];
    host = limitCurve(host, limit);
  }
  return host;
}

export interface ResolvedTransformDelta {
  dx: number;
  dy: number;
  scaleFactor: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
}

export interface TransformDeltaCurves {
  dx?: EffectPoint[];
  dy?: EffectPoint[];
  scaleFactor?: EffectPoint[];
  rotateX?: EffectPoint[];
  rotateY?: EffectPoint[];
  rotateZ?: EffectPoint[];
  hasConcurrentScaleFactors: boolean;
}

const TRANSFORM_DELTA_IDENTITY: Record<EffectTransformDeltaKey, number> = {
  dx: 0,
  dy: 0,
  scaleFactor: 1,
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0
};

const SCALE_CURVE_SAMPLE_STEP_MS = 50;

function mapEffectCurveToSpan(
  curve: EffectPoint[],
  range: [number, number],
  span: [number, number],
  duration: number,
  identity: number
): EffectPoint[] | null {
  const [from, to] = range;
  const [start, end] = span;
  if (duration === 0) {
    return [{ at: 0, value: opacityAt(curve, from) }];
  }
  if (end <= start) return null;
  return [
    ...(start > 0 ? [{ at: 0, value: identity }, { at: start, value: identity }] : []),
    { at: start, value: opacityAt(curve, from) },
    ...curve
      .filter(point => point.at > from && point.at < to)
      .map(point => ({
        at: start + ((point.at - from) / (to - from)) * (end - start),
        value: point.value
      })),
    { at: end, value: opacityAt(curve, to) },
    ...(end < duration ? [{ at: end, value: identity }, { at: duration, value: identity }] : [])
  ];
}

function combineLinearCurves(
  a: EffectPoint[],
  b: EffectPoint[],
  op: (va: number, vb: number) => number,
  subdivideNonConstantProduct = false
): EffectPoint[] {
  const times = [...new Set([...a, ...b].map(point => point.at))].sort((t1, t2) => t1 - t2);
  const result: EffectPoint[] = [];
  for (let i = 0; i < times.length; i += 1) {
    const at = times[i]!;
    const before = op(opacityAt(a, at, true), opacityAt(b, at, true));
    const after = op(opacityAt(a, at), opacityAt(b, at));
    result.push({ at, value: before });
    if (after !== before) result.push({ at, value: after });

    const next = times[i + 1];
    if (next === undefined || !subdivideNonConstantProduct || next <= at) continue;
    const a0 = opacityAt(a, at);
    const a1 = opacityAt(a, next, true);
    const b0 = opacityAt(b, at);
    const b1 = opacityAt(b, next, true);
    if (Math.abs(a1 - a0) > 1e-6 && Math.abs(b1 - b0) > 1e-6) {
      const steps = Math.max(2, Math.ceil((next - at) / SCALE_CURVE_SAMPLE_STEP_MS));
      for (let step = 1; step < steps; step += 1) {
        const sampleAt = at + ((next - at) * step) / steps;
        result.push({ at: sampleAt, value: op(opacityAt(a, sampleAt), opacityAt(b, sampleAt)) });
      }
    }
  }
  return result;
}

/** 将片段全部特效的 `transformDelta` 合流为局部时间 `[0, duration]` 上的分段曲线。 */
export function resolveTransformDeltaCurves(
  effects: readonly EffectInstance[] | undefined,
  duration: number
): TransformDeltaCurves {
  const result: TransformDeltaCurves = { hasConcurrentScaleFactors: false };
  if (!effects?.length) return result;

  for (const key of TRANSFORM_DELTA_KEYS) {
    const identity = TRANSFORM_DELTA_IDENTITY[key];
    let combined: EffectPoint[] | null = null;
    for (const effect of getActiveEffects(effects)) {
      const curve = effect.patch.transformDelta?.[key];
      if (!curve) continue;
      const mapped = mapEffectCurveToSpan(curve, effect.range, effect.span, duration, identity);
      if (!mapped) continue;
      if (!combined) {
        combined = mapped;
      } else {
        if (key === "scaleFactor") result.hasConcurrentScaleFactors = true;
        combined = combineLinearCurves(
          combined,
          mapped,
          key === "scaleFactor" ? (va, vb) => va * vb : (va, vb) => va + vb,
          key === "scaleFactor"
        );
      }
    }
    if (combined) result[key] = combined;
  }

  return result;
}

/** 计算给定局部时刻（`0..clipDuration`）在特效叠加后的相对变换增量。 */
export function evaluateTransformDeltaAtTime(
  effects: readonly EffectInstance[] | undefined,
  localTimeMs: number,
  clipDuration: number
): ResolvedTransformDelta {
  let dx = 0;
  let dy = 0;
  let scaleFactor = 1;
  let rotateX = 0;
  let rotateY = 0;
  let rotateZ = 0;
  if (!effects?.length) return { dx, dy, scaleFactor, rotateX, rotateY, rotateZ };

  for (const effect of getActiveEffects(effects)) {
    const td = effect.patch.transformDelta;
    if (!td) continue;
    const [start, end] = effect.span;
    const [from, to] = effect.range;
    let u: number;
    if (clipDuration === 0) {
      u = from;
    } else {
      if (end <= start) continue;
      if (localTimeMs < start) continue;
      if (localTimeMs >= end && end < clipDuration) continue;
      const progress = Math.max(0, Math.min(1, (localTimeMs - start) / (end - start)));
      u = from + (to - from) * progress;
    }
    if (td.dx) dx += opacityAt(td.dx, u);
    if (td.dy) dy += opacityAt(td.dy, u);
    if (td.scaleFactor) scaleFactor *= opacityAt(td.scaleFactor, u);
    if (td.rotateX) rotateX += opacityAt(td.rotateX, u);
    if (td.rotateY) rotateY += opacityAt(td.rotateY, u);
    if (td.rotateZ) rotateZ += opacityAt(td.rotateZ, u);
  }

  return { dx, dy, scaleFactor, rotateX, rotateY, rotateZ };
}

/** 合并片段上所有特效的 `def` 静态样式，按 `effects[]` 栈顺序后者覆盖前者。 */
export function resolveEffectDefStyle(effects: EffectInstance[] | undefined): EffectDefStyle {
  if (!effects?.length) return {};
  return Object.assign({}, ...getActiveEffects(effects).map(effect => effect.patch.defStyle));
}

export interface EffectColorSegment {
  startMs: number;
  endMs: number;
  fromColor?: number;
  toColor?: number;
}

/** 在归一化时刻 `at`（`0..1`）对多色标渐变序列执行 RGB 线性插值采样。 */
export function colorAt(stops: EffectColorStop[], at: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(at) ? at : 0));
  if (stops.length === 0) return 0xffffff;
  if (clamped <= stops[0]!.at) return stops[0]!.color;
  const last = stops[stops.length - 1]!;
  if (clamped >= last.at) return last.color;
  let low = 0;
  let high = stops.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (stops[mid]!.at <= clamped) low = mid + 1;
    else high = mid;
  }
  const right = stops[low];
  const left = stops[low - 1];
  if (!left) return stops[0]!.color;
  if (!right) return left.color;
  const span = right.at - left.at;
  if (span <= 0) return left.color;
  return interpolateRgbColor(left.color, right.color, (clamped - left.at) / span);
}

/** 按归一化区间 `[from, to]` 对 `colorStops` 进行分段裁剪与 RGB 线性插值重采样。 */
export function sliceColorStops(stops: EffectColorStop[], from: number, to: number): EffectColorStop[] {
  const startAt = Math.max(0, Math.min(1, from));
  const endAt = Math.max(startAt, Math.min(1, to));
  const span = endAt - startAt;
  if (span <= 1e-9) {
    const color = colorAt(stops, startAt);
    return [
      { at: 0, color },
      { at: 1, color }
    ];
  }
  const result: EffectColorStop[] = [{ at: 0, color: colorAt(stops, startAt) }];
  for (const stop of stops) {
    if (stop.at > startAt && stop.at < endAt) {
      const normalizedAt = Number(((stop.at - startAt) / span).toFixed(6));
      if (normalizedAt > result[result.length - 1]!.at && normalizedAt < 1) {
        result.push({ at: normalizedAt, color: stop.color });
      }
    }
  }
  result.push({ at: 1, color: colorAt(stops, endAt) });
  return result;
}

const isEffectActiveOnInterval = (
  effect: Pick<EffectInstance, "span">,
  startMs: number,
  endMs: number,
  clipDuration: number
) => {
  if (clipDuration === 0) return true;
  const [spanStart, spanEnd] = effect.span;
  return spanEnd > spanStart && spanStart <= startMs + 1e-6 && spanEnd >= endMs - 1e-6;
};

/**
 * 按动态颜色特效（`patch.color` 与 `patch.colorStops`）的区间及内部色标边界切分片段，
 * 返回每段起止时间与起止颜色；同一时刻按 `effects[]` 顺序后者覆盖前者。
 */
export function effectColorSegments(effects: EffectInstance[], duration: number): EffectColorSegment[] {
  const colored = getActiveEffects(effects).filter(
    effect => effect.patch.color !== undefined || effect.patch.colorStops !== undefined
  );
  if (!colored.length) return [];

  if (duration === 0) {
    const last = colored[colored.length - 1]!;
    const color = last.patch.colorStops
      ? colorAt(last.patch.colorStops, last.range[0])
      : last.patch.color;
    return [{ startMs: 0, endMs: 0, ...(color !== undefined ? { fromColor: color, toColor: color } : {}) }];
  }

  const rawTimes = new Set<number>([0, duration]);
  for (const effect of colored) {
    const [spanStart, spanEnd] = effect.span;
    if (spanEnd <= spanStart) continue;
    const clampedStart = Math.max(0, Math.min(duration, spanStart));
    const clampedEnd = Math.max(0, Math.min(duration, spanEnd));
    rawTimes.add(clampedStart);
    rawTimes.add(clampedEnd);
    if (effect.patch.colorStops) {
      const [rangeStart, rangeEnd] = effect.range;
      const rangeSpan = rangeEnd - rangeStart;
      if (rangeSpan > 1e-9) {
        for (const stop of effect.patch.colorStops) {
          if (stop.at > rangeStart && stop.at < rangeEnd) {
            const t = Number((spanStart + ((stop.at - rangeStart) / rangeSpan) * (spanEnd - spanStart)).toFixed(4));
            if (t > 0 && t < duration) rawTimes.add(t);
          }
        }
      }
    }
  }

  const sorted = [...rawTimes].sort((a, b) => a - b);
  const times: number[] = [];
  for (const time of sorted) {
    const prev = times[times.length - 1];
    if (prev === undefined || time - prev > 1e-4) {
      times.push(time);
    } else if (time === duration) {
      times[times.length - 1] = duration;
    }
  }

  const rawSegments: EffectColorSegment[] = [];
  for (let i = 0; i + 1 < times.length; i += 1) {
    const startMs = times[i]!;
    const endMs = times[i + 1]!;
    let winner: EffectInstance | undefined;
    for (let j = colored.length - 1; j >= 0; j -= 1) {
      if (isEffectActiveOnInterval(colored[j]!, startMs, endMs, duration)) {
        winner = colored[j]!;
        break;
      }
    }
    if (!winner) {
      rawSegments.push({ startMs, endMs });
      continue;
    }
    if (winner.patch.color !== undefined) {
      rawSegments.push({
        startMs,
        endMs,
        fromColor: winner.patch.color,
        toColor: winner.patch.color
      });
      continue;
    }
    const [spanStart, spanEnd] = winner.span;
    const [rangeStart, rangeEnd] = winner.range;
    const spanLen = spanEnd - spanStart;
    const u0 = rangeStart + (rangeEnd - rangeStart) * ((startMs - spanStart) / spanLen);
    const u1 = rangeStart + (rangeEnd - rangeStart) * ((endMs - spanStart) / spanLen);
    rawSegments.push({
      startMs,
      endMs,
      fromColor: colorAt(winner.patch.colorStops!, u0),
      toColor: colorAt(winner.patch.colorStops!, u1)
    });
  }

  const coalesced: EffectColorSegment[] = [];
  for (const segment of rawSegments) {
    const previous = coalesced[coalesced.length - 1];
    if (
      previous &&
      previous.fromColor === previous.toColor &&
      segment.fromColor === segment.toColor &&
      previous.toColor === segment.fromColor
    ) {
      previous.endMs = segment.endMs;
    } else {
      coalesced.push(segment);
    }
  }
  return coalesced;
}

/** 计算给定局部时刻（相对于片段起点 `0..clipDuration`）在特效叠加后的颜色覆盖。 */
export function resolveEffectColorAtTime(
  effects: EffectInstance[] | undefined,
  localTimeMs: number,
  clipDuration: number
): number | undefined {
  if (!effects?.length) return undefined;
  let result: number | undefined;
  for (const effect of getActiveEffects(effects)) {
    if (effect.patch.color === undefined && !effect.patch.colorStops) continue;
    const [start, end] = effect.span;
    const inSpan =
      clipDuration === 0
        ? localTimeMs === 0
        : end > start && localTimeMs >= start && (end === clipDuration ? localTimeMs <= end : localTimeMs < end);
    if (!inSpan) continue;
    if (effect.patch.color !== undefined) {
      result = effect.patch.color;
    } else if (effect.patch.colorStops) {
      const [rangeStart, rangeEnd] = effect.range;
      const progress = clipDuration === 0 || end <= start ? 0 : Math.max(0, Math.min(1, (localTimeMs - start) / (end - start)));
      const at = rangeStart + (rangeEnd - rangeStart) * progress;
      result = colorAt(effect.patch.colorStops, at);
    }
  }
  return result;
}

const roundEffectTime = (value: number) => Math.round(value * 10) / 10;

/** 字素级安全切分文本：优先使用 `Intl.Segmenter`，不支持环境回退 `Array.from`，避免劈裂 Emoji/复合字符。 */
export const splitGraphemes = (text: string): string[] => {
  if (!text) return [];
  const SegmenterCtor = (
    Intl as typeof Intl & {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity?: "grapheme" | "word" | "sentence" }
      ) => { segment(input: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (typeof SegmenterCtor === "function") {
    const segmenter = new SegmenterCtor(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), part => part.segment);
  }
  return Array.from(text);
};

/** 构造永不含空串 `""` 的打字机离散文本步骤，规避 `public/bas.js` `transience` 忽略空串的怪癖。 */
export const buildTypewriterSteps = (text: string, mode: TypewriterMode, cursor = ""): string[] => {
  const graphemes = splitGraphemes(text);
  const count = graphemes.length;
  if (count === 0) return [];
  const hasCursor = cursor.length > 0;

  if (mode === "erase") {
    const steps: string[] = [text];
    for (let i = count - 1; i >= 1; i -= 1) {
      steps.push(graphemes.slice(0, i).join("") + (hasCursor ? cursor : ""));
    }
    if (hasCursor) {
      steps.push(cursor);
    }
    return steps;
  }

  const steps: string[] = [];
  if (hasCursor) {
    steps.push(cursor);
    for (let i = 1; i < count; i += 1) {
      steps.push(graphemes.slice(0, i).join("") + cursor);
    }
    steps.push(text);
    return steps;
  }

  for (let i = 1; i < count; i += 1) {
    steps.push(graphemes.slice(0, i).join(""));
  }
  steps.push(text);
  return steps;
};

/** 按归一化进度（`0..1`）求值单个打字机补丁的输出文案。 */
export const evaluateTypewriterAtProgress = (
  baseText: string,
  patch: EffectTypewriterPatch,
  progress: number
): string => {
  const steps = buildTypewriterSteps(baseText, patch.mode, patch.cursor ?? "");
  if (!steps.length) return baseText;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  if (clamped <= patch.start) return steps[0]!;
  if (clamped >= patch.end) return steps[steps.length - 1]!;
  const span = patch.end - patch.start;
  if (span <= 0) return steps[steps.length - 1]!;
  const local = (clamped - patch.start) / span;
  const index = Math.min(steps.length - 1, Math.floor(local * steps.length));
  return steps[index]!;
};

const TEXT_SCRAMBLE_CHARSETS: Record<EffectTextScrambleCharset, string> = {
  ascii: "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!?+-=_",
  digits: "0123456789",
  binary: "01",
  katakana: "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ",
  blocks: "░▒▓█"
};

const seededScrambleIndex = (seed: number, graphemeIndex: number, step: number, length: number) => {
  let value = (seed ^ Math.imul(graphemeIndex + 1, 0x45d9f3b) ^ Math.imul(step + 1, 0x27d4eb2d)) >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d) >>> 0;
  value ^= value >>> 15;
  return length ? value % length : 0;
};

const scrambleText = (graphemes: string[], charset: string, seed: number, step: number) =>
  graphemes
    .map((grapheme, index) =>
      /\s/u.test(grapheme)
        ? grapheme
        : charset[seededScrambleIndex(seed, index, step, charset.length)] ?? grapheme
    )
    .join("");

export const evaluateTextFramesAtProgress = (frames: EffectTextFrame[], progress: number): string => {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  let current = frames[0]!.text;
  for (const frame of frames) {
    if (frame.at <= clamped) current = frame.text;
    else break;
  }
  return current;
};

export const evaluateTextScrambleAtProgress = (
  baseText: string,
  patch: EffectTextScramblePatch,
  progress: number
): string => {
  if (!baseText) return baseText;
  const graphemes = splitGraphemes(baseText);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const charset = TEXT_SCRAMBLE_CHARSETS[patch.charset];
  if (clamped <= patch.start && patch.mode === "erase") return baseText;
  const local = Math.max(0, Math.min(1, (clamped - patch.start) / (patch.end - patch.start)));
  const step = Math.min(patch.steps - 1, Math.floor(local * patch.steps));
  if (patch.mode === "glitch") return scrambleText(graphemes, charset, patch.seed, step);
  if (patch.mode === "erase") {
    const remaining = Math.max(0, Math.min(graphemes.length, Math.ceil((1 - local) * graphemes.length)));
    return graphemes
      .map((grapheme, index) => (index < remaining ? grapheme : /\s/u.test(grapheme) ? grapheme : ""))
      .join("") || " ";
  }
  const revealed = Math.max(0, Math.min(graphemes.length, Math.floor(local * (graphemes.length + 1))));
  return graphemes
    .map((grapheme, index) =>
      index < revealed || /\s/u.test(grapheme) ? grapheme : charset[seededScrambleIndex(patch.seed, index, step, charset.length)]
    )
    .join("");
};

export const hasTextContentEffect = (effects: readonly EffectInstance[] | undefined) =>
  Boolean(effects?.some(effect => effect.patch.typewriter || effect.patch.textFrames || effect.patch.textScramble));

/** 将打字机、离散文本帧和乱码解密特效合流为同一条文案序列。 */
export function effectTextSegments(
  effects: readonly EffectInstance[],
  baseText: string,
  duration: number
): Array<{ at: number; text?: string }> {
  const typed = effects.filter(
    effect =>
      effect.patch.textFrames !== undefined ||
      (Boolean(baseText) && (effect.patch.typewriter !== undefined || effect.patch.textScramble !== undefined))
  );
  if (!typed.length) return [];
  if (duration <= 0) {
    const winner = typed[typed.length - 1]!;
    const patch = winner.patch;
    const u = winner.range[0];
    const text = patch.typewriter
      ? evaluateTypewriterAtProgress(baseText, patch.typewriter, u)
      : patch.textFrames
        ? evaluateTextFramesAtProgress(patch.textFrames, u)
        : evaluateTextScrambleAtProgress(baseText, patch.textScramble!, u);
    return [{ at: 0, text }];
  }

  const timeSet = new Set<number>([0]);
  for (const effect of typed) {
    const [spanStart, spanEnd] = effect.span;
    const [from, to] = effect.range;
    timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, spanStart))));
    timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, spanEnd))));
    const thresholds = effect.patch.typewriter
      ? buildTypewriterSteps(baseText, effect.patch.typewriter.mode, effect.patch.typewriter.cursor ?? "").map(
          (_, index, steps) => effect.patch.typewriter!.start + (index / steps.length) * (effect.patch.typewriter!.end - effect.patch.typewriter!.start)
        )
      : effect.patch.textFrames
        ? effect.patch.textFrames.map(frame => frame.at)
        : Array.from({ length: effect.patch.textScramble!.steps }, (_, index) =>
            effect.patch.textScramble!.start + (index / effect.patch.textScramble!.steps) * (effect.patch.textScramble!.end - effect.patch.textScramble!.start)
          );
    const rangeLen = to - from;
    if (rangeLen > 0) {
      for (const threshold of thresholds) {
        if (threshold > from && threshold < to) {
          timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, spanStart + (spanEnd - spanStart) * ((threshold - from) / rangeLen)))));
        }
      }
    }
  }
  const times = [...timeSet].filter(time => time <= duration).sort((a, b) => a - b);
  if (!times.length) times.push(0);
  const segments: Array<{ at: number; text?: string }> = [];
  for (let index = 0; index < times.length; index += 1) {
    const at = times[index]!;
    const end = times[index + 1] ?? duration;
    const mid = at === duration ? duration : (at + end) / 2;
    let winner: EffectInstance | undefined;
    for (const effect of typed) {
      if (mid >= effect.span[0] && mid <= effect.span[1]) winner = effect;
    }
    let text: string | undefined;
    if (winner) {
      const [spanStart, spanEnd] = winner.span;
      const [from, to] = winner.range;
      const progress = spanEnd > spanStart ? from + (to - from) * ((mid - spanStart) / (spanEnd - spanStart)) : from;
      text = winner.patch.typewriter
        ? evaluateTypewriterAtProgress(baseText, winner.patch.typewriter, progress)
        : winner.patch.textFrames
          ? evaluateTextFramesAtProgress(winner.patch.textFrames, progress)
          : evaluateTextScrambleAtProgress(baseText, winner.patch.textScramble!, progress);
    }
    const previous = segments[segments.length - 1];
    const previousEffective = previous ? previous.text ?? baseText : undefined;
    const nextEffective = text ?? baseText;
    if (!previous || previousEffective !== nextEffective) segments.push({ at, ...(text !== undefined ? { text } : {}) });
  }
  if (segments.length && segments[segments.length - 1]!.at < duration) {
    const at = duration;
    let winner: EffectInstance | undefined;
    for (const effect of typed) {
      if (at >= effect.span[0] && at <= effect.span[1]) winner = effect;
    }
    const text = winner
      ? winner.patch.typewriter
        ? evaluateTypewriterAtProgress(baseText, winner.patch.typewriter, winner.range[1])
        : winner.patch.textFrames
          ? evaluateTextFramesAtProgress(winner.patch.textFrames, winner.range[1])
          : evaluateTextScrambleAtProgress(baseText, winner.patch.textScramble!, winner.range[1])
      : undefined;
    if (winner && text !== undefined) segments.push({ at, text });
  }
  return segments;
}

/**
 * 按打字机特效的区间、切片 `range` 与字符切换时刻把片段切成时间段，供预览求值与 BAS 编译器同源消费。
 * 同一时刻按 `effects[]` 顺序后者生效；区间外恢复宿主原文本（`text: undefined`）。
 */
export function effectTypewriterSegments(
  effects: readonly EffectInstance[],
  baseText: string,
  duration: number
): Array<{ at: number; text?: string }> {
  if (!baseText) return [];
  const typed = getActiveEffects(effects).filter(effect => effect.patch.typewriter !== undefined);
  if (!typed.length) return [];

  if (duration <= 0) {
    const winner = typed[typed.length - 1]!;
    return [
      {
        at: 0,
        text: evaluateTypewriterAtProgress(baseText, winner.patch.typewriter!, winner.range[0])
      }
    ];
  }

  const activeEffects = typed.filter(({ span: [start, end] }) => end > start);
  if (!activeEffects.length) return [];

  const timeSet = new Set<number>([0]);
  for (const effect of activeEffects) {
    const [spanStart, spanEnd] = effect.span;
    const [from, to] = effect.range;
    const patch = effect.patch.typewriter!;
    timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, spanStart))));
    timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, spanEnd))));
    const steps = buildTypewriterSteps(baseText, patch.mode, patch.cursor ?? "");
    const rangeLen = to - from;
    if (rangeLen > 0 && steps.length > 1) {
      const patchSpan = patch.end - patch.start;
      for (let i = 1; i < steps.length; i += 1) {
        const threshold = patch.start + (i / steps.length) * patchSpan;
        if (threshold > from && threshold < to) {
          const atMs = spanStart + (spanEnd - spanStart) * ((threshold - from) / rangeLen);
          timeSet.add(roundEffectTime(Math.max(0, Math.min(duration, atMs))));
        }
      }
    }
  }

  const times = [...timeSet].filter(time => time < duration).sort((a, b) => a - b);
  if (!times.length) times.push(0);

  const segments: Array<{ at: number; text?: string }> = [];
  for (let index = 0; index < times.length; index += 1) {
    const at = times[index]!;
    const end = times[index + 1] ?? duration;
    const mid = (at + end) / 2;
    let winner: EffectInstance | undefined;
    for (const effect of activeEffects) {
      const start = roundEffectTime(effect.span[0]);
      const stop = roundEffectTime(effect.span[1]);
      if (mid >= start && mid <= stop) {
        winner = effect;
      }
    }
    let text: string | undefined;
    if (winner) {
      const [spanStart, spanEnd] = winner.span;
      const [from, to] = winner.range;
      const length = spanEnd - spanStart;
      const progress = length > 0 ? from + (to - from) * ((mid - spanStart) / length) : from;
      text = evaluateTypewriterAtProgress(baseText, winner.patch.typewriter!, progress);
    }
    const previous = segments[segments.length - 1];
    const prevEffective = previous ? (previous.text ?? baseText) : undefined;
    const nextEffective = text ?? baseText;
    if (!previous || prevEffective !== nextEffective) {
      segments.push({ at, ...(text !== undefined ? { text } : {}) });
    }
  }
  return segments;
}

/** 计算给定局部时刻（`0..clipDuration`）在打字机特效叠加后的文本覆盖；未生效或恢复原文时返回 `undefined`。 */
export function resolveEffectTypewriterAtTime(
  effects: readonly EffectInstance[] | undefined,
  baseText: string,
  localTimeMs: number,
  clipDuration: number
): string | undefined {
  if (!effects?.length || !baseText) return undefined;
  const segments = effectTypewriterSegments(effects, baseText, clipDuration);
  if (!segments.length) return undefined;
  const targetTime = roundEffectTime(Math.max(0, Math.min(Math.max(0, clipDuration), localTimeMs)));
  let current: { at: number; text?: string } | undefined;
  for (const segment of segments) {
    if (segment.at <= targetTime) current = segment;
    else break;
  }
  return current?.text;
}

export function resolveEffectTextAtTime(
  effects: readonly EffectInstance[] | undefined,
  baseText: string,
  localTimeMs: number,
  clipDuration: number
): string | undefined {
  if (!effects?.length || !hasTextContentEffect(effects)) return undefined;
  const segments = effectTextSegments(effects, baseText, clipDuration);
  if (!segments.length) return undefined;
  const targetTime = roundEffectTime(Math.max(0, Math.min(Math.max(0, clipDuration), localTimeMs)));
  let current: { at: number; text?: string } | undefined;
  for (const segment of segments) {
    if (segment.at <= targetTime) current = segment;
    else break;
  }
  return current?.text;
}

const hexIntToCss = (value: number) => `#${(value & 0xffffff).toString(16).padStart(6, "0")}`;

/** 使用插件真实 `build()` 生成预览中间表示，保证特效卡片与实际渲染同源。 */
export function resolveEffectPreviewPatch(plugin: EffectPlugin): {
  targetType: DanmuType;
  patch: EffectPatch;
  animated: boolean;
  sampleAt: number;
} {
  const targetType: DanmuType = plugin.targets.includes("text") ? "text" : plugin.targets[0]!;
  const params: EffectParams = {
    ...defaultEffectParams(plugin),
    ...((plugin.preview?.params ?? {}) as EffectParams)
  };
  validateEffectParams(plugin, params);
  const rawPatch = normalizeEffectPatch(plugin.build({ targetType, params: Object.freeze(params) }));
  validatePatch(rawPatch, targetType);
  return {
    targetType,
    patch: rawPatch,
    animated: Boolean(
      rawPatch.opacityLimit ||
        rawPatch.colorStops ||
        rawPatch.typewriter ||
        rawPatch.textFrames ||
        rawPatch.textScramble ||
        rawPatch.transformDelta
    ),
    sampleAt: plugin.preview?.sampleAt ?? 0.4
  };
}

/** 在给定归一化进度（0..1）下采样特效预览的视觉属性。 */
export function sampleEffectPreview(patch: EffectPatch, progress: number, baseText?: string): EffectPreviewSample {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const defStyle = patch.defStyle;
  const dynamicColor = patch.colorStops ? colorAt(patch.colorStops, clamped) : patch.color;
  const td = patch.transformDelta;
  return {
    opacity: patch.opacityLimit ? opacityAt(patch.opacityLimit, clamped) : 1,
    ...(dynamicColor !== undefined ? { color: hexIntToCss(dynamicColor) } : {}),
    ...(patch.typewriter && baseText !== undefined
      ? { text: evaluateTypewriterAtProgress(baseText, patch.typewriter, clamped) }
      : patch.textFrames
        ? { text: evaluateTextFramesAtProgress(patch.textFrames, clamped) }
        : patch.textScramble && baseText !== undefined
          ? { text: evaluateTextScrambleAtProgress(baseText, patch.textScramble, clamped) }
          : {}),
    ...(td?.dx !== undefined ? { dx: opacityAt(td.dx, clamped) } : {}),
    ...(td?.dy !== undefined ? { dy: opacityAt(td.dy, clamped) } : {}),
    ...(td?.scaleFactor !== undefined ? { scaleFactor: opacityAt(td.scaleFactor, clamped) } : {}),
    ...(td?.rotateX !== undefined ? { rotateX: opacityAt(td.rotateX, clamped) } : {}),
    ...(td?.rotateY !== undefined ? { rotateY: opacityAt(td.rotateY, clamped) } : {}),
    ...(td?.rotateZ !== undefined ? { rotateZ: opacityAt(td.rotateZ, clamped) } : {}),
    ...(defStyle?.strokeWidth !== undefined ? { strokeWidth: defStyle.strokeWidth } : {}),
    ...(defStyle?.strokeColor !== undefined ? { strokeColor: hexIntToCss(defStyle.strokeColor) } : {}),
    ...(defStyle?.fillColor !== undefined ? { fillColor: hexIntToCss(defStyle.fillColor) } : {}),
    ...(defStyle?.textColor !== undefined ? { textColor: hexIntToCss(defStyle.textColor) } : {}),
    ...(defStyle?.borderColor !== undefined ? { borderColor: hexIntToCss(defStyle.borderColor) } : {})
  };
}
