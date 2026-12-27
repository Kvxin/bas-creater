import type { AppErrorCode, AppErrorDetails, StructuredError } from "@/types/error";

export const APP_ERROR_CODES = [
  "DIRECTORY_PICKER_UNSUPPORTED",
  "FILE_PICKER_UNSUPPORTED",
  "DIRECTORY_PERMISSION_REQUIRED",
  "MEDIA_PERMISSION_REQUIRED",
  "INVALID_PROJECT_DIRECTORY",
  "INVALID_PROJECT_FILE_NAME",
  "INVALID_PROJECT_ID",
  "INVALID_RECENT_PROJECTS",
  "INVALID_ASSET_NAME",
  "INVALID_BACKUP_NAME",
  "PROJECT_NOT_FOUND",
  "PROJECT_FILE_NOT_FOUND",
  "PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS",
  "PROJECT_ALREADY_EXISTS",
  "PROJECT_ID_MISMATCH",
  "PROJECT_MODIFIED_EXTERNALLY",
  "PROJECT_NOT_OPEN",
  "PROJECT_SYMLINK_NOT_ALLOWED",
  "BACKUP_SYMLINK_NOT_ALLOWED",
  "SUPPORT_DIRECTORY_CONFLICT",
  "BACKUPS_UNAVAILABLE",
  "ASSET_ALREADY_EXISTS",
  "ASSET_NOT_FOUND",
  "ASSET_SYMLINK_NOT_ALLOWED",
  "AUDIO_FILE_NOT_FOUND",
  "UNSUPPORTED_AUDIO_FILE",
  "AUDIO_FILE_TOO_LARGE",
  "AUDIO_SOURCE_UNAVAILABLE",
  "AUDIO_OFFLINE",
  "STORAGE_QUOTA_EXCEEDED",
  "STORAGE_DATABASE_BLOCKED",
  "PROJECT_JSON_PARSE_FAILED",
  "UNSUPPORTED_PROJECT_VERSION",
  "INVALID_PROJECT_SCHEMA",
  "UNKNOWN_ERROR"
] as const satisfies readonly AppErrorCode[];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(APP_ERROR_CODES);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const mergeDetails = (
  base?: AppErrorDetails,
  override?: AppErrorDetails
): AppErrorDetails | undefined => {
  if (!base && !override) return undefined;
  const merged: AppErrorDetails = { ...base, ...override };
  return Object.values(merged).some(value => value !== undefined) ? merged : undefined;
};

export const isAppErrorCode = (value: unknown): value is AppErrorCode =>
  typeof value === "string" && ERROR_CODE_SET.has(value);

export const isAbortError = (error: unknown): boolean =>
  isRecord(error) && error.name === "AbortError";

export class AppError extends Error implements StructuredError {
  readonly code: AppErrorCode;
  readonly details?: AppErrorDetails;
  readonly cause?: unknown;

  constructor(
    code: AppErrorCode,
    options?: {
      message?: string;
      details?: AppErrorDetails;
      cause?: unknown;
    }
  ) {
    super(options?.message ?? code);
    this.name = "AppError";
    this.code = code;
    const details = mergeDetails(undefined, options?.details);
    if (details) {
      this.details = details;
    }
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }

  toJSON(): StructuredError {
    return this.details ? { code: this.code, details: this.details } : { code: this.code };
  }
}

const inferCodeFromMessage = (raw: string): StructuredError | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isAppErrorCode(trimmed)) {
    return { code: trimmed };
  }
  if (trimmed.startsWith("AUDIO_OFFLINE:")) {
    const assetName = trimmed.slice("AUDIO_OFFLINE:".length).trim();
    return {
      code: "AUDIO_OFFLINE",
      ...(assetName ? { details: { assetName } } : {})
    };
  }
  for (const code of APP_ERROR_CODES) {
    if (code !== "UNKNOWN_ERROR" && trimmed.includes(code)) {
      return { code };
    }
  }
  const lower = trimmed.toLowerCase();
  if (lower === "unsupported project version") {
    return { code: "UNSUPPORTED_PROJECT_VERSION" };
  }
  if (
    lower.includes("permission denied") ||
    lower.includes("access is denied") ||
    lower.includes("notallowederror") ||
    lower.includes("securityerror") ||
    lower.includes("拒绝访问") ||
    /\b(eacces|eperm)\b/.test(lower) ||
    /\bos error 5\b/.test(lower)
  ) {
    return { code: "DIRECTORY_PERMISSION_REQUIRED", details: { reason: trimmed } };
  }
  if (
    lower.includes("quota") ||
    lower.includes("disk full") ||
    lower.includes("no space left") ||
    lower.includes("存储空间") ||
    /\benospc\b/.test(lower) ||
    /\bos error 112\b/.test(lower)
  ) {
    return { code: "STORAGE_QUOTA_EXCEEDED", details: { reason: trimmed } };
  }
  return null;
};

/**
 * 将任意未知异常归一为统一的 `{ code, details }` 结构。
 */
export const toStructuredError = (
  error: unknown,
  fallbackDetails?: AppErrorDetails
): StructuredError => {
  if (error instanceof AppError) {
    const details = mergeDetails(fallbackDetails, error.details);
    return details ? { code: error.code, details } : { code: error.code };
  }

  if (isRecord(error) && isAppErrorCode(error.code)) {
    const rawDetails = isRecord(error.details) ? (error.details as AppErrorDetails) : undefined;
    const details = mergeDetails(fallbackDetails, rawDetails);
    return details ? { code: error.code, details } : { code: error.code };
  }

  if (error instanceof SyntaxError) {
    const details = mergeDetails(fallbackDetails, { reason: error.message });
    return details
      ? { code: "PROJECT_JSON_PARSE_FAILED", details }
      : { code: "PROJECT_JSON_PARSE_FAILED" };
  }

  if (isRecord(error) && typeof error.name === "string") {
    const domMessage = typeof error.message === "string" ? error.message : undefined;
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      const details = mergeDetails(fallbackDetails, domMessage ? { reason: domMessage } : undefined);
      return details
        ? { code: "DIRECTORY_PERMISSION_REQUIRED", details }
        : { code: "DIRECTORY_PERMISSION_REQUIRED" };
    }
    if (error.name === "NotFoundError") {
      const details = mergeDetails(fallbackDetails, domMessage ? { reason: domMessage } : undefined);
      return details ? { code: "PROJECT_FILE_NOT_FOUND", details } : { code: "PROJECT_FILE_NOT_FOUND" };
    }
    if (error.name === "QuotaExceededError") {
      const details = mergeDetails(fallbackDetails, domMessage ? { reason: domMessage } : undefined);
      return details ? { code: "STORAGE_QUOTA_EXCEEDED", details } : { code: "STORAGE_QUOTA_EXCEEDED" };
    }
  }

  const rawMessage =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : isRecord(error) && typeof error.message === "string"
          ? error.message
          : String(error ?? "");

  const inferred = inferCodeFromMessage(rawMessage);
  if (inferred) {
    const details = mergeDetails(fallbackDetails, inferred.details);
    return details ? { code: inferred.code, details } : { code: inferred.code };
  }

  const details = mergeDetails(fallbackDetails, rawMessage ? { reason: rawMessage } : undefined);
  return details ? { code: "UNKNOWN_ERROR", details } : { code: "UNKNOWN_ERROR" };
};

/**
 * 将未知异常包装为带统一 `{ code, details }` 的 `AppError` 实例，保留原始 `cause` 与消息。
 */
export const toAppError = (error: unknown, fallbackDetails?: AppErrorDetails): AppError => {
  if (error instanceof AppError) {
    if (!fallbackDetails) return error;
    const details = mergeDetails(fallbackDetails, error.details);
    return new AppError(error.code, {
      message: error.message,
      ...(details ? { details } : {}),
      cause: error.cause ?? error
    });
  }
  const structured = toStructuredError(error, fallbackDetails);
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string" && error.trim()
        ? error
        : structured.code;
  return new AppError(structured.code, {
    message,
    ...(structured.details ? { details: structured.details } : {}),
    cause: error
  });
};
