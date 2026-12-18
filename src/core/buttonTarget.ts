import type { ButtonDanmu } from "@/types/danmu";

export type ButtonAvTarget = Extract<NonNullable<ButtonDanmu["target"]>, { av: unknown }>["av"];
export type ParsedVideoTargetId = { bvid: string } | { av: number };

export const BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/;

export const isValidBvid = (value: unknown): value is string =>
  typeof value === "string" && BVID_PATTERN.test(value);

/**
 * 仅允许真正的 `seek` 按钮在预览播放态触发 `player.seek`。
 * `public/bas.js` 在缺少 `page` / `av` 时会把 `bvid` 按钮误归一化为 `objType = "seek"`。
 */
export const isSafeSeekParsedTarget = (target: unknown): boolean => {
  if (!target || typeof target !== "object") return false;
  const record = target as Record<string, unknown>;
  return (
    record.objType === "seek" &&
    record.bvid === undefined &&
    record.av === undefined &&
    record.seasonId === undefined &&
    record.episodeId === undefined
  );
};

/** 展示视频跳转目标 ID：同时存在 BV 与 AV 时优先显示 BV，仅剩占位 `av = 0` 时返回空串。 */
export const formatVideoTargetId = (target: ButtonAvTarget | null | undefined): string => {
  if (!target) return "";
  if (isValidBvid(target.bvid)) return target.bvid;
  if (typeof target.av === "number" && Number.isFinite(target.av) && target.av > 0) return String(target.av);
  return "";
};

/** 解析单个视频 ID 输入（支持 `BV1...`、`av1714157` 或纯数字）。 */
export const parseVideoTargetId = (raw: string): ParsedVideoTargetId | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (BVID_PATTERN.test(trimmed)) return { bvid: trimmed };
  const avMatch = trimmed.match(/^(?:av)?(\d+)$/i);
  if (!avMatch) return null;
  const parsed = Number(avMatch[1]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? { av: parsed } : null;
};

/** 替换视频跳转目标 ID：清除旧的 `av` 与 `bvid`，仅保留新 ID 并沿用原有 `page` 与 `timeMs`。 */
export const replaceVideoTargetId = (
  current: ButtonAvTarget | null | undefined,
  nextId: ParsedVideoTargetId
): ButtonAvTarget => {
  const { av: _av, bvid: _bvid, ...rest } = current ?? {};
  return { ...rest, ...nextId };
};

export const isSameVideoTargetId = (
  parsed: ParsedVideoTargetId | null,
  target: ButtonAvTarget | null | undefined
): boolean => {
  if (!target) return parsed === null;
  const hasBvid = isValidBvid(target.bvid);
  const hasAv = typeof target.av === "number" && Number.isFinite(target.av) && target.av > 0;
  if (!parsed) return !hasBvid && !hasAv;
  if ("bvid" in parsed) return hasBvid && target.bvid === parsed.bvid;
  return !hasBvid && ((parsed.av === 0 && !hasAv) || (hasAv && target.av === parsed.av));
};
