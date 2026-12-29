import type { AnyDanmu, ButtonDanmu } from "@/types/danmu";
import type { RawBasSet } from "./basImport";
import { isValidBvid } from "./buttonTarget";
import type { BasExportClip } from "./compiler";
import { BAS_FONT_PRESETS, normalizeBasFontFamily } from "./fontFamily";
import { roundKeyframeTime } from "./keyframes";
import { diagnoseParentClipLink, formatClipDisplayLabel } from "./timelineTracks";

export interface BasExportRange extends BasExportClip {
  clipId: string;
  startLine: number;
  endLine: number;
}

export interface BasClipSize {
  clipId: string;
  clipLabel: string;
  type: AnyDanmu["type"];
  charCount: number;
  sharePercent: number;
  defCount: number;
  setCount: number;
  outputStartMs: number;
  outputEndMs: number;
}

/** Use the validated units, including waits and instantaneous sets. Quoted user text can contain DSL keywords. */
export const analyzeClipSizeBreakdown = (code: string, ranges: readonly BasExportRange[], sets: readonly RawBasSet[]) => {
  const units = new Map<string, number>();
  const count = (node: RawBasSet) => {
    const name = node.targetName ?? node.target_name;
    if (node.type === "Unit" && name) units.set(name, (units.get(name) ?? 0) + 1);
    else node.items?.forEach(count);
  };
  sets.forEach(count);

  const lines = code.split("\n");
  const clips = ranges.map((range): BasClipSize => {
    const { clipId, startLine, endLine, clip, resource, outputStartMs, outputEndMs } = range;
    let charCount = 0;
    let defCount = 0;
    let setCount = 0;
    // onRange is inclusive and 1-based. Charge each newline (including readable separators) to its left.
    for (let i = startLine - 1; i < endLine; i++) {
      const line = lines[i]!;
      charCount += line.length + Number(i < lines.length - 1);
      const name = /^def (?:text|button|path) (\w+)/.exec(line)?.[1];
      if (name) {
        defCount++;
        setCount += units.get(name) ?? 0;
      }
    }
    return {
      clipId, clipLabel: formatClipDisplayLabel(clip, resource), type: resource.type,
      charCount, sharePercent: code.length ? charCount * 100 / code.length : 0, defCount, setCount,
      outputStartMs, outputEndMs
    };
  });
  clips.sort((a, b) => b.charCount - a.charCount);
  return { clips, top: clips.slice(0, 8) };
};

const BUCKET_COUNT = 60;

/** Half-open spans. Group simultaneous deltas before measuring, then recover peak IDs in one pass. */
export const analyzeConcurrencyTimeline = (clips: readonly BasClipSize[], rebaseOffsetMs = 0) => {
  const deltas = new Map<number, number>();
  let totalDefs = 0;
  let totalSets = 0;
  let durationMs = 0;
  for (const { defCount, setCount, outputStartMs: start, outputEndMs: end } of clips) {
    totalDefs += defCount;
    totalSets += setCount;
    durationMs = Math.max(durationMs, end);
    if (start >= end) continue;
    deltas.set(start, (deltas.get(start) ?? 0) + defCount);
    deltas.set(end, (deltas.get(end) ?? 0) - defCount);
  }
  // Compute bucket boundaries from integer tenths, without accumulating fractional step errors.
  const boundary = (index: number) => Math.round(durationMs * 10) * index / (BUCKET_COUNT * 10);
  const buckets = Array.from({ length: BUCKET_COUNT }, (_, i) => ({
    startMs: boundary(i), endMs: boundary(i + 1), peakNodes: 0, peakTimeMs: boundary(i)
  }));
  let peakActiveNodes = 0;
  let peakTimeMs = 0;
  let active = 0;
  let nodeMs = 0;
  let cursor = 0;
  let bucketIndex = 0;
  for (const [time, delta] of [...deltas].sort(([a], [b]) => a - b)) {
    nodeMs += active * (time - cursor);
    if (active > peakActiveNodes) {
      peakActiveNodes = active;
      peakTimeMs = cursor;
    }
    while (bucketIndex < buckets.length) {
      const bucket = buckets[bucketIndex]!;
      if (bucket.startMs >= time) break;
      if (active > bucket.peakNodes) {
        bucket.peakNodes = active;
        bucket.peakTimeMs = Math.max(cursor, bucket.startMs);
      }
      if (bucket.endMs > time) break;
      bucketIndex++;
    }
    cursor = time;
    active += delta;
  }
  const peakClipIds = clips
    .filter(item => item.outputStartMs <= peakTimeMs && peakTimeMs < item.outputEndMs)
    .map(item => item.clipId);
  return {
    totalDefs, totalSets, rigCount: totalDefs - clips.length, durationMs, peakActiveNodes, peakTimeMs,
    peakRootTimeMs: roundKeyframeTime(peakTimeMs + rebaseOffsetMs), peakClipIds,
    averageActiveNodes: durationMs ? nodeMs / durationMs : 0, buckets
  };
};

export const HEAVY_CLIP_CHARS = 10_000;
const HIGH_PEAK_NODES = 80;
const commonFonts = new Set([
  ...BAS_FONT_PRESETS.flatMap(preset => preset.value.split(",")),
  "黑体", "微软雅黑", "宋体", "楷体", "仿宋", "Arial", "Helvetica", "Times New Roman", "Courier New",
  "sans-serif", "serif", "monospace", "system-ui"
].map(name => name.toLowerCase()));

const validId = (id: number | undefined) => id !== undefined && Number.isSafeInteger(id) && id > 0;
const hasTarget = (target: ButtonDanmu["target"]) => {
  if (!target || typeof target !== "object") return false;
  if ("seek" in target) return Number.isFinite(target.seek?.timeMs) && target.seek.timeMs >= 0;
  if ("av" in target) return isValidBvid(target.av?.bvid) || validId(target.av?.av);
  return validId(target.bangumi?.seasonId);
};

export interface BasPreflightWarning {
  code: "parentLifecycleOutOfRange" | "buttonMissingTarget" | "pathSizeWithoutViewBox" | "heavySingleClip"
    | "highPeakConcurrency" | "nonStandardFontFamily";
  severity: "warning" | "info";
  clipId?: string;
  timeMs?: number;
  params: Record<string, number | string>;
}

export const collectBasPreflightWarnings = (
  ranges: readonly BasExportRange[],
  clips: readonly BasClipSize[],
  concurrency: ReturnType<typeof analyzeConcurrencyTimeline>
): BasPreflightWarning[] => {
  const warnings: BasPreflightWarning[] = [];
  const fonts = new Map<string, { name: string; count: number; clipId: string }>();
  const sizes = new Map(clips.map(size => [size.clipId, size]));
  const indexed = new Map(ranges.map(({ clip }) => [clip.id, {
    clip, visible: true, globalStart: clip.startTime, globalEnd: clip.startTime + clip.duration
  }]));

  for (const { resource, clipId, clip } of ranges) {
    const { clipLabel, charCount } = sizes.get(clipId)!;
    const params = { clip: clipLabel };
    if (clip.parentClipId) {
      const { issues } = diagnoseParentClipLink(indexed, clipId);
      const early = issues.includes("startsBeforeParent");
      const late = issues.includes("endsAfterParent");
      if (early || late) {
        warnings.push({
          code: "parentLifecycleOutOfRange", severity: "warning", clipId,
          params: { ...params, reason: early && late ? "both" : early ? "early" : "late" }
        });
      }
    }
    if (resource.type === "button" && !hasTarget(resource.target)) {
      warnings.push({ code: "buttonMissingTarget", severity: "warning", clipId, params });
    }
    if (resource.type === "path" && !resource.viewBox?.trim() && (resource.width != null || resource.height != null)) {
      warnings.push({ code: "pathSizeWithoutViewBox", severity: "warning", clipId, params });
    }
    if (charCount >= HEAVY_CLIP_CHARS) {
      warnings.push({ code: "heavySingleClip", severity: "warning", clipId, params: { ...params, charCount } });
    }
    if (resource.type === "text") {
      const seen = new Set<string>();
      for (const name of normalizeBasFontFamily(resource.fontFamily)?.split(",") ?? []) {
        const key = name.toLowerCase();
        if (commonFonts.has(key) || seen.has(key)) continue;
        seen.add(key);
        const entry = fonts.get(key);
        if (entry) entry.count++;
        else fonts.set(key, { name, count: 1, clipId });
      }
    }
  }
  if (concurrency.peakActiveNodes >= HIGH_PEAK_NODES) {
    warnings.push({
      code: "highPeakConcurrency", severity: "warning", timeMs: concurrency.peakTimeMs,
      params: { count: concurrency.peakActiveNodes }
    });
  }
  for (const { name, count, clipId } of fonts.values()) {
    warnings.push({ code: "nonStandardFontFamily", severity: "info", clipId, params: { name, count } });
  }
  return warnings;
};

export const profileBasExport = (code: string, ranges: readonly BasExportRange[], sets: readonly RawBasSet[]) => {
  const sizes = analyzeClipSizeBreakdown(code, ranges, sets);
  const rebaseOffsetMs = ranges[0]?.rebaseOffsetMs ?? 0;
  const concurrency = analyzeConcurrencyTimeline(sizes.clips, rebaseOffsetMs);
  const warnings = collectBasPreflightWarnings(ranges, sizes.clips, concurrency);
  return { ...sizes, concurrency, warnings, rebaseOffsetMs };
};

export type BasExportProfile = ReturnType<typeof profileBasExport>;
