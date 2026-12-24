import type { AnyDanmu, DanmuType } from "@/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { normalizeColor, resolveDanmuDefaults } from "@/core/danmuDefaults";
import {
  COLOR_PROPERTY_KEYS,
  DEFINITION_FIELDS_BY_TYPE,
  IMPORTABLE_FIELDS_BY_TYPE
} from "@/core/danmuProperties";
import { findClipLocation } from "@/core/timelineTracks";

export const COMMON_BATCH_TRANSFORM_FIELDS = ["x", "y", "scale", "zIndex"] as const;
export const COMMON_BATCH_STYLE_FIELDS = ["opacity"] as const;

export const BATCH_STYLE_FIELDS_BY_TYPE = {
  text: ["fontSize", "fontFamily", "color", "bold", "textShadow", "strokeWidth", "strokeColor"],
  button: ["fontSize", "textColor", "textAlpha", "fillColor", "fillAlpha"],
  path: ["fillColor", "fillAlpha", "borderColor", "borderWidth", "borderAlpha"]
} as const satisfies Record<DanmuType, readonly string[]>;

export type BatchEditableFieldKey =
  | (typeof COMMON_BATCH_TRANSFORM_FIELDS)[number]
  | (typeof COMMON_BATCH_STYLE_FIELDS)[number]
  | "duration"
  | (typeof BATCH_STYLE_FIELDS_BY_TYPE)[DanmuType][number];

const BOOLEAN_INT_FIELDS = new Set<string>(["bold", "textShadow"]);

const IMPORTABLE_KEY_SETS: Record<DanmuType, ReadonlySet<string>> = {
  text: new Set<string>(IMPORTABLE_FIELDS_BY_TYPE.text),
  button: new Set<string>(IMPORTABLE_FIELDS_BY_TYPE.button),
  path: new Set<string>(IMPORTABLE_FIELDS_BY_TYPE.path)
};

export const SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE: Record<DanmuType, readonly string[]> = {
  text: DEFINITION_FIELDS_BY_TYPE.text.filter((key) => key !== "parentId"),
  button: DEFINITION_FIELDS_BY_TYPE.button.filter((key) => key !== "parentId" && key !== "target"),
  path: DEFINITION_FIELDS_BY_TYPE.path.filter((key) => key !== "parentId" && key !== "viewBox")
};

export interface BatchEditableClipTarget {
  clip: TimelineResourceClip;
  resource: AnyDanmu;
  track: TimelineTrack;
  parentTrack?: TimelineTrack;
}

export interface BatchSelectionTargets {
  editable: BatchEditableClipTarget[];
  lockedCount: number;
  skippedCount: number;
  commonType: DanmuType | null;
}

export interface BatchFieldSummary {
  mixed: boolean;
  value: unknown;
}

export interface BatchClipFieldsSummary {
  commonType: DanmuType | null;
  fields: Partial<Record<BatchEditableFieldKey, BatchFieldSummary>>;
}

/**
 * 仅当选中时间轴片段为资源片段且与当前选中的弹幕资源一致（且非多选）时返回绑定片段，
 * 避免切换左侧资源面板资产时把无关片段的时长、父级或 3D 参数带入属性页。
 */
export const resolveBoundResourceClip = (
  selectedClip: TimelineClip | null | undefined,
  selectedResourceId: string | null | undefined,
  selectedClipCount = 1
): TimelineResourceClip | null => {
  if (selectedClipCount > 1 || !selectedClip || selectedClip.kind !== "resource" || !selectedResourceId) {
    return null;
  }
  return selectedClip.resourceId === selectedResourceId ? selectedClip : null;
};

/** 从当前层级的选中片段中分离可批量编辑的未锁定弹幕片段、锁定片段与其他不可编辑片段。 */
export const resolveBatchEditableTargets = (
  tracks: TimelineTrack[],
  danmus: readonly AnyDanmu[],
  selectedClipIds: readonly string[],
  options: { scopeLocked?: boolean } = {}
): BatchSelectionTargets => {
  const danmuById = new Map(danmus.map((item) => [item.id, item]));
  const editable: BatchEditableClipTarget[] = [];
  let lockedCount = 0;
  let skippedCount = 0;

  for (const clipId of new Set(selectedClipIds)) {
    const location = findClipLocation(tracks, clipId);
    if (!location || location.clip.kind !== "resource") {
      skippedCount += 1;
      continue;
    }
    const resource = danmuById.get(location.clip.resourceId);
    if (!resource) {
      skippedCount += 1;
      continue;
    }
    if (options.scopeLocked || location.track.locked || location.parentTrack?.locked) {
      lockedCount += 1;
      continue;
    }
    editable.push({
      clip: location.clip,
      resource,
      track: location.track,
      ...(location.parentTrack ? { parentTrack: location.parentTrack } : {})
    });
  }

  let commonType: DanmuType | null = null;
  if (editable.length > 0) {
    const firstType = editable[0]!.resource.type;
    commonType = editable.every((entry) => entry.resource.type === firstType) ? firstType : null;
  }

  return { editable, lockedCount, skippedCount, commonType };
};

const getClipEffectiveBaseMap = (clip: TimelineResourceClip, resource: AnyDanmu): Record<string, unknown> => {
  const definedOverrides = clip.overrides
    ? Object.fromEntries(Object.entries(clip.overrides).filter(([, value]) => value !== undefined))
    : {};
  const merged = { ...resource, ...definedOverrides } as AnyDanmu;
  return resolveDanmuDefaults(merged) as unknown as Record<string, unknown>;
};

const normalizeFieldForComparison = (key: string, value: unknown): unknown => {
  if (COLOR_PROPERTY_KEYS.has(key)) {
    const normalized = normalizeColor(value);
    if (normalized !== null) return normalized;
  }
  if (BOOLEAN_INT_FIELDS.has(key)) {
    return value ? 1 : 0;
  }
  if (typeof value === "string") {
    return value.trim();
  }
  return value;
};

const readBatchFieldValue = (
  target: BatchEditableClipTarget,
  resolved: Record<string, unknown>,
  key: BatchEditableFieldKey
): unknown => {
  if (key === "duration") return target.clip.duration;
  const raw = resolved[key];
  if (key === "opacity") return typeof raw === "number" && Number.isFinite(raw) ? raw : 1;
  if (BOOLEAN_INT_FIELDS.has(key)) return raw ? 1 : 0;
  return raw;
};

/** 汇总多选可编辑弹幕片段的共同字段及各字段的一致/混合状态。 */
export const summarizeBatchClipFields = (
  targets: readonly BatchEditableClipTarget[]
): BatchClipFieldsSummary => {
  if (targets.length === 0) {
    return { commonType: null, fields: {} };
  }

  const firstType = targets[0]!.resource.type;
  const commonType = targets.every((entry) => entry.resource.type === firstType) ? firstType : null;
  const fieldKeys: BatchEditableFieldKey[] = [
    ...COMMON_BATCH_TRANSFORM_FIELDS,
    ...COMMON_BATCH_STYLE_FIELDS,
    "duration",
    ...(commonType ? BATCH_STYLE_FIELDS_BY_TYPE[commonType] : [])
  ];
  const resolvedMaps = targets.map((target) => getClipEffectiveBaseMap(target.clip, target.resource));

  const fields: Partial<Record<BatchEditableFieldKey, BatchFieldSummary>> = {};
  for (const key of fieldKeys) {
    const firstValue = readBatchFieldValue(targets[0]!, resolvedMaps[0]!, key);
    const firstNorm = normalizeFieldForComparison(key, firstValue);
    let mixed = false;
    for (let index = 1; index < targets.length; index += 1) {
      const nextNorm = normalizeFieldForComparison(key, readBatchFieldValue(targets[index]!, resolvedMaps[index]!, key));
      if (!Object.is(firstNorm, nextNorm)) {
        mixed = true;
        break;
      }
    }
    fields[key] = mixed ? { mixed: true, value: undefined } : { mixed: false, value: firstValue };
  }

  return { commonType, fields };
};

/** 按目标弹幕类型过滤批量覆盖字段，防止不兼容属性写入片段 overrides。 */
export const filterCompatibleBatchOverrides = (
  resourceType: DanmuType,
  overrides: Record<string, unknown>
): Record<string, unknown> => {
  const allowed = IMPORTABLE_KEY_SETS[resourceType];
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (allowed.has(key)) {
      filtered[key] = value;
    }
  }
  return filtered;
};
