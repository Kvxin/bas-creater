import { i18n } from "@/i18n";
import type { MessageSchema } from "@/i18n/messages";
import { PROJECT_VERSION } from "@/core/projectSchema";
import { toStructuredError } from "@/core/errors";
import type { AppErrorDetails, StructuredError } from "@/types/error";

export type FallbackMessageKey = `projects.${keyof MessageSchema["projects"]}` | `errors.${keyof MessageSchema["errors"]}`;

/**
 * 将统一的 `{ code, details }` 错误结构转换为当前语言的用户可读提示。
 */
export const resolveStructuredErrorMessage = (
  structured: StructuredError,
  fallbackKey?: FallbackMessageKey
): string => {
  const { t } = i18n.global;
  const { code, details } = structured;
  const target = details?.path || details?.fileName || details?.directoryName;

  switch (code) {
    case "DIRECTORY_PICKER_UNSUPPORTED":
    case "FILE_PICKER_UNSUPPORTED":
      return t("errors.directoryPickerUnsupported");

    case "DIRECTORY_PERMISSION_REQUIRED":
      return details?.directoryName || details?.path
        ? t("errors.directoryPermissionRequiredWithTarget", { target: details.directoryName ?? details.path })
        : t("errors.directoryPermissionRequired");

    case "MEDIA_PERMISSION_REQUIRED":
      return details?.assetName
        ? t("errors.mediaPermissionRequiredWithName", { name: details.assetName })
        : t("errors.mediaPermissionRequired");

    case "INVALID_PROJECT_DIRECTORY":
      return target
        ? t("errors.invalidProjectDirectoryWithTarget", { target })
        : t("errors.invalidProjectDirectory");

    case "INVALID_PROJECT_FILE_NAME":
      return details?.fileName
        ? t("errors.invalidProjectFileNameWithName", { name: details.fileName })
        : t("errors.invalidProjectFileName");

    case "INVALID_PROJECT_ID":
      return t("errors.invalidProjectId");

    case "INVALID_RECENT_PROJECTS":
      return t("errors.invalidRecentProjects");

    case "INVALID_ASSET_NAME":
      return t("errors.invalidAssetName");

    case "INVALID_BACKUP_NAME":
      return t("errors.invalidBackupName");

    case "PROJECT_NOT_FOUND":
      return t("errors.projectNotFound");

    case "PROJECT_FILE_NOT_FOUND":
      return target
        ? t("errors.projectFileNotFoundWithTarget", { target })
        : t("errors.projectFileNotFound");

    case "PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS":
      if (details?.matchedCount !== undefined && details.matchedCount > 1) {
        return t("errors.projectFileAmbiguous", { count: details.matchedCount });
      }
      return details?.directoryName
        ? t("errors.projectFileMissingInNamedFolder", { folder: details.directoryName })
        : t("errors.projectFileMissingInFolder");

    case "PROJECT_ALREADY_EXISTS":
      if (details?.projectId) return t("errors.projectIdAlreadyExists");
      return details?.fileName
        ? t("errors.projectAlreadyExistsWithName", { name: details.fileName })
        : t("errors.projectAlreadyExists");

    case "PROJECT_ID_MISMATCH":
      return t("errors.projectIdMismatch");

    case "PROJECT_MODIFIED_EXTERNALLY":
      return t("errors.projectModifiedExternally");

    case "PROJECT_NOT_OPEN":
      return t("errors.projectNotOpen");

    case "PROJECT_SYMLINK_NOT_ALLOWED":
    case "BACKUP_SYMLINK_NOT_ALLOWED":
    case "ASSET_SYMLINK_NOT_ALLOWED":
      return t("errors.symlinkNotAllowed");

    case "SUPPORT_DIRECTORY_CONFLICT":
      return t("errors.supportDirectoryConflict");

    case "BACKUPS_UNAVAILABLE":
      return t("errors.backupsUnavailable");

    case "ASSET_ALREADY_EXISTS":
      return t("errors.assetAlreadyExists");

    case "ASSET_NOT_FOUND":
      return t("errors.assetNotFound");

    case "AUDIO_FILE_NOT_FOUND":
    case "AUDIO_SOURCE_UNAVAILABLE":
    case "AUDIO_OFFLINE":
      return details?.assetName
        ? t("errors.audioOfflineWithName", { name: details.assetName })
        : t("errors.audioOffline");

    case "UNSUPPORTED_AUDIO_FILE":
      return t("errors.unsupportedAudioFile");

    case "AUDIO_FILE_TOO_LARGE":
      return t("errors.audioFileTooLarge");

    case "STORAGE_QUOTA_EXCEEDED":
      return t("errors.storageQuotaExceeded");

    case "STORAGE_DATABASE_BLOCKED":
      return t("errors.storageDatabaseBlocked");

    case "PROJECT_JSON_PARSE_FAILED":
      return t("errors.projectJsonParseFailed");

    case "UNSUPPORTED_PROJECT_VERSION": {
      const maxVersion = details?.maxVersion ?? PROJECT_VERSION;
      return details?.version !== undefined
        ? t("errors.unsupportedProjectVersionWithFile", { version: details.version, maxVersion })
        : t("errors.unsupportedProjectVersion", { maxVersion });
    }

    case "INVALID_PROJECT_SCHEMA":
      return details?.reason
        ? t("errors.invalidProjectSchemaWithReason", { reason: details.reason })
        : t("errors.invalidProjectSchema");

    case "UNKNOWN_ERROR":
      if (fallbackKey) return t(fallbackKey);
      return details?.reason
        ? t("errors.unknownErrorWithReason", { reason: details.reason })
        : t("errors.unknownError");

    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
};

/**
 * 将任意异常归一为 `{ code, details }` 并转换为当前语言的用户提示。
 */
export const formatErrorMessage = (
  error: unknown,
  options?: {
    fallbackKey?: FallbackMessageKey;
    details?: AppErrorDetails;
  }
): string => resolveStructuredErrorMessage(toStructuredError(error, options?.details), options?.fallbackKey);
