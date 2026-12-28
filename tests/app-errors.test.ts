import test from "node:test";
import assert from "node:assert/strict";
import { APP_ERROR_CODES, AppError, toAppError, toStructuredError } from "../src/core/errors";
import { normalizeProjectData, PROJECT_VERSION } from "../src/core/projectSchema";
import { findBrowserProjectFile, openBrowserProject } from "../src/services/storage/browserProjectFile";
import { setLocale } from "../src/i18n";
import { formatErrorMessage, resolveStructuredErrorMessage } from "../src/utils/errorMessage";

const minimalProject = () => ({
  version: PROJECT_VERSION,
  id: "project-1",
  name: "Demo",
  createdAt: 1,
  updatedAt: 1,
  canvas: { width: 800, height: 450 },
  timeline: { duration: 0 },
  assets: [],
  bins: [],
  tracks: []
});

test("unsupported project version produces structured AppError and localized version prompts", () => {
  let caught: unknown;
  try {
    normalizeProjectData({ ...minimalProject(), version: PROJECT_VERSION + 1 });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof AppError);
  assert.deepEqual(caught.toJSON(), {
    code: "UNSUPPORTED_PROJECT_VERSION",
    details: { version: PROJECT_VERSION + 1, maxVersion: PROJECT_VERSION }
  });

  setLocale("zh-CN");
  assert.match(formatErrorMessage(caught, { fallbackKey: "projects.openFailed" }), new RegExp(`v${PROJECT_VERSION + 1}.*v${PROJECT_VERSION}`));

  setLocale("en");
  assert.match(formatErrorMessage(caught, { fallbackKey: "projects.openFailed" }), new RegExp(`v${PROJECT_VERSION + 1}.*v${PROJECT_VERSION}`));

  setLocale("ja");
  assert.match(formatErrorMessage(caught, { fallbackKey: "projects.openFailed" }), new RegExp(`v${PROJECT_VERSION + 1}.*v${PROJECT_VERSION}`));

  setLocale("zh-CN");
});

test("schema validation failure wraps reason in INVALID_PROJECT_SCHEMA and translates across locales", () => {
  let caught: unknown;
  try {
    normalizeProjectData({ ...minimalProject(), timeline: { duration: 0, fps: 0 } });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof AppError);
  assert.equal(caught.code, "INVALID_PROJECT_SCHEMA");
  assert.equal(caught.details?.reason, "Invalid timeline FPS");

  setLocale("zh-CN");
  assert.match(formatErrorMessage(caught), /项目数据结构校验失败.*Invalid timeline FPS/);

  setLocale("en");
  assert.match(formatErrorMessage(caught), /Project data validation failed.*Invalid timeline FPS/);
  setLocale("zh-CN");
});

test("normalizes Tauri IPC strings, DOMExceptions, SyntaxErrors, and preserves caller fallback for unknown errors", () => {
  setLocale("zh-CN");

  const missingDisk = toAppError("PROJECT_FILE_NOT_FOUND", { path: "D:/basp/1/1.basproj" });
  assert.deepEqual(missingDisk.toJSON(), {
    code: "PROJECT_FILE_NOT_FOUND",
    details: { path: "D:/basp/1/1.basproj" }
  });
  assert.match(formatErrorMessage(missingDisk), /D:\/basp\/1\/1\.basproj/);

  const offlineAudio = toStructuredError("AUDIO_OFFLINE: bgm.mp3");
  assert.deepEqual(offlineAudio, { code: "AUDIO_OFFLINE", details: { assetName: "bgm.mp3" } });
  assert.match(resolveStructuredErrorMessage(offlineAudio), /bgm\.mp3/);

  const deniedDom = new DOMException("User denied access", "NotAllowedError");
  assert.equal(toStructuredError(deniedDom).code, "DIRECTORY_PERMISSION_REQUIRED");

  const quotaDom = new DOMException("No space", "QuotaExceededError");
  assert.equal(toStructuredError(quotaDom).code, "STORAGE_QUOTA_EXCEEDED");

  let jsonError: unknown;
  try {
    JSON.parse("{broken");
  } catch (error) {
    jsonError = error;
  }
  assert.equal(toStructuredError(jsonError).code, "PROJECT_JSON_PARSE_FAILED");

  const unexpected = new Error("something completely custom");
  assert.equal(toStructuredError(unexpected).code, "UNKNOWN_ERROR");
  assert.equal(
    formatErrorMessage(unexpected, { fallbackKey: "projects.openFailed" }),
    "无法打开项目，请检查文件夹权限和项目文件。"
  );
  assert.match(formatErrorMessage(unexpected), /something completely custom/);
});

test("project ID collisions explain how to import a copy instead of renaming the folder", () => {
  const conflict = new AppError("PROJECT_ALREADY_EXISTS", { details: { projectId: "same-id", fileName: "copy.basproj" } });
  for (const [locale, pattern] of [["zh-CN", /副本/], ["en", /copy/i], ["ja", /コピー/]] as const) {
    setLocale(locale);
    assert.match(formatErrorMessage(conflict), pattern);
  }
  setLocale("zh-CN");
});

test("every AppErrorCode resolves to a non-empty localized message in zh-CN, en, and ja", () => {
  for (const targetLocale of ["zh-CN", "en", "ja"] as const) {
    setLocale(targetLocale);
    for (const code of APP_ERROR_CODES) {
      const message = resolveStructuredErrorMessage({
        code,
        details: {
          path: "/tmp/demo.basproj",
          fileName: "demo.basproj",
          directoryName: "demo",
          assetName: "track.wav",
          version: 9,
          maxVersion: PROJECT_VERSION,
          matchedCount: 2,
          reason: "bad field"
        }
      });
      assert.equal(typeof message, "string");
      assert.ok(message.trim().length > 0, `Empty message for ${code} in ${targetLocale}`);
    }
  }
  setLocale("zh-CN");
});

test("browser project file lookup and open attach structured details to AppError", async () => {
  const emptyDir = {
    kind: "directory",
    name: "empty-folder",
    queryPermission: async () => "granted" as PermissionState,
    values: async function* () {}
  } as unknown as FileSystemDirectoryHandle;

  await assert.rejects(
    findBrowserProjectFile(emptyDir),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, "PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS");
      assert.deepEqual(error.details, { directoryName: "empty-folder", matchedCount: 0 });
      assert.match(formatErrorMessage(error), /empty-folder/);
      return true;
    }
  );

  const corruptDir = {
    kind: "directory",
    name: "broken-folder",
    queryPermission: async () => "granted" as PermissionState,
    getFileHandle: async () => ({
      getFile: async () => new File(["{not-json"], "broken.basproj")
    })
  } as unknown as FileSystemDirectoryHandle;

  await assert.rejects(
    openBrowserProject(corruptDir, "broken.basproj"),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, "PROJECT_JSON_PARSE_FAILED");
      assert.equal(error.details?.directoryName, "broken-folder");
      assert.equal(error.details?.fileName, "broken.basproj");
      return true;
    }
  );
});
