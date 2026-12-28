import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

import { APP_ERROR_CODES, AppError } from "../src/core/errors";
import {
  CAMERA_BASE_KEYFRAME_ID,
  CAMERA_PROPERTY_CHANNEL_MAP,
  CAMERA_TRANSFORM_KEYS,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_TRANSFORM
} from "../src/core/camera";
import { compileClipToBas } from "../src/core/compiler";
import { getBasDanmuDefaults } from "../src/core/danmuDefaults";
import { createDanmuByKey } from "../src/core/danmuFactory";
import {
  ANIMATABLE_KEYS,
  ANIMATABLE_KEYS_BY_TYPE,
  DANMU_PROPERTY_CHANNEL_MAP,
  DEFINITION_FIELDS_BY_TYPE,
  toBasPropertyKey
} from "../src/core/danmuProperties";
import {
  buildInstance,
  defaultEffectParams,
  resolveEffectPreviewPatch,
  sampleEffectPreview
} from "../src/core/effects";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import {
  KEYFRAME_CHANNEL_IDS,
  KEYFRAME_CHANNEL_SPECS,
  PROPERTY_KEYFRAME_CHANNEL_IDS
} from "../src/core/keyframeChannels";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { discoverEffects } from "../src/effects/registry";
import { SUPPORTED_LOCALES, type Locale } from "../src/i18n";
import { messages } from "../src/i18n/messages";
import type { DanmuType } from "../src/types/danmu";
import type { EffectText } from "../src/types/effects";
import type { TimelineResourceClip } from "../src/types/timeline";
import { parseBas } from "./helpers/basParser";

const rootDir = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(rootDir, "src");
const testsDir = path.join(rootDir, "tests");
const tauriSrcDir = path.join(rootDir, "src-tauri", "src");
const docsSubsystemsDir = path.join(rootDir, "docs", "subsystems");

const readText = (relPath: string) => fs.readFileSync(path.join(rootDir, relPath), "utf8");

const walkFiles = (dir: string, predicate: (entryName: string, fullPath: string) => boolean): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkFiles(full, predicate);
    return predicate(entry.name, full) ? [full] : [];
  });

const toPosix = (p: string) => p.split(path.sep).join("/");

// ============================================================================
// 1. Test wiring, CI coverage & version parity
// ============================================================================

test("every test file under tests/ is wired into package.json scripts and CI", () => {
  const pkg = JSON.parse(readText("package.json")) as { scripts: Record<string, string> };
  const ci = readText(".github/workflows/ci.yml");
  const tauriE2eCi = readText(".github/workflows/e2e-tauri.yml");

  const browserOrDesktopE2eScripts = new Set(["test:e2e:web", "test:e2e:tauri"]);
  const testScripts = Object.entries(pkg.scripts).filter(([name]) => name.startsWith("test:"));
  assert.ok(testScripts.length > 0, "expected test:* scripts in package.json");
  assert.ok(pkg.scripts.test, "expected unified `test` script in package.json");

  const referencedTests = new Set<string>();
  for (const [name, cmd] of testScripts) {
    if (name === "test:e2e:web") {
      assert.ok(ci.includes("pnpm test:e2e:web"), `.github/workflows/ci.yml must run "pnpm test:e2e:web"`);
      continue;
    }
    if (name === "test:e2e:tauri") {
      assert.ok(
        tauriE2eCi.includes("pnpm test:e2e:tauri"),
        `.github/workflows/e2e-tauri.yml must run "pnpm test:e2e:tauri"`
      );
      continue;
    }
    assert.ok(!browserOrDesktopE2eScripts.has(name));
    assert.ok(
      pkg.scripts.test.includes(name),
      `package.json script "test" must include "${name}"`
    );
    assert.ok(
      ci.includes(`pnpm ${name}`) || ci.includes("pnpm test\n") || ci.includes("pnpm test "),
      `.github/workflows/ci.yml must run "pnpm ${name}" (or unified "pnpm test")`
    );
    for (const match of cmd.matchAll(/tests\/[A-Za-z0-9._/-]+\.test\.(?:ts|mjs)/g)) {
      referencedTests.add(match[0]);
    }
  }

  const diskTests = walkFiles(testsDir, (name) => /\.test\.(ts|mjs)$/.test(name))
    .map((full) => toPosix(path.relative(rootDir, full)))
    .sort();
  const missing = diskTests.filter((file) => !referencedTests.has(file));
  assert.deepEqual(missing, [], `Unwired test files not referenced in package.json test:* scripts`);
});

test("CI workflow gates backend checks via detect-ci-changes and avoids starved macos-latest pool", () => {
  const ci = readText(".github/workflows/ci.yml");
  assert.match(ci, /^\s{2}changes:\s*$/m, "ci.yml must define a `changes` job");
  assert.match(ci, /node scripts\/detect-ci-changes\.mjs/, "ci.yml changes job must invoke scripts/detect-ci-changes.mjs");
  assert.match(ci, /needs:\s*changes\b/, "ci.yml backend job must depend on `changes`");
  assert.match(
    ci,
    /if:\s*\$\{\{\s*needs\.changes\.outputs\.backend\s*==\s*'true'\s*\}\}/,
    "ci.yml backend job must run only when changes.outputs.backend == 'true'"
  );
  assert.match(
    ci,
    /os:\s*\[ubuntu-22\.04,\s*windows-latest,\s*macos-15-intel\]/,
    "ci.yml backend matrix must run Linux, Windows, and macos-15-intel"
  );
});

test("detect-ci-changes matches backend-impacting files, package version bumps, fail-safes, and PR merge commits", async () => {
  const modPath = path.join(rootDir, "scripts", "detect-ci-changes.mjs");
  assert.equal(fs.existsSync(modPath), true, "scripts/detect-ci-changes.mjs must exist");
  const { detectBackendChanges, readPackageVersion, shouldRunBackendChecks } = (await import(
    pathToFileURL(modPath).href
  )) as {
    readPackageVersion: (jsonText: string | null | undefined) => string | null;
    shouldRunBackendChecks: (input: {
      changedFiles: string[];
      basePackageVersion?: string | null;
      headPackageVersion?: string | null;
    }) => { backend: boolean; reason: string };
    detectBackendChanges: (input: {
      eventName?: string;
      prBaseSha?: string;
      pushBeforeSha?: string;
      cwd?: string;
    }) => { backend: boolean; reason: string; changedFiles?: string[] };
  };

  assert.equal(readPackageVersion('{"version":"0.1.5"}'), "0.1.5");
  assert.equal(readPackageVersion('{"version":"  "}'), null);
  assert.equal(readPackageVersion("{invalid"), null);

  assert.equal(shouldRunBackendChecks({ changedFiles: ["src/core/timeline.ts", "docs/README.md"] }).backend, false);
  assert.equal(shouldRunBackendChecks({ changedFiles: ["e2e/web/editor.spec.ts", "LESSONS.md"] }).backend, false);
  assert.equal(shouldRunBackendChecks({ changedFiles: ["src-tauri/src/lib.rs"] }).backend, true);
  assert.equal(shouldRunBackendChecks({ changedFiles: ["src-tauri/中文.rs"] }).backend, true);
  assert.equal(shouldRunBackendChecks({ changedFiles: ["rust-toolchain.toml"] }).backend, true);
  assert.equal(shouldRunBackendChecks({ changedFiles: [".github/workflows/ci.yml"] }).backend, true);
  assert.equal(shouldRunBackendChecks({ changedFiles: ["scripts/detect-ci-changes.mjs"] }).backend, true);
  assert.equal(
    shouldRunBackendChecks({ changedFiles: ["package.json"], basePackageVersion: "0.1.5", headPackageVersion: "0.1.5" })
      .backend,
    false
  );
  assert.equal(
    shouldRunBackendChecks({ changedFiles: ["package.json"], basePackageVersion: "0.1.5", headPackageVersion: "0.1.6" })
      .backend,
    true
  );
  assert.equal(
    shouldRunBackendChecks({ changedFiles: ["package.json"], basePackageVersion: "0.1.5", headPackageVersion: null })
      .backend,
    true
  );

  // Real git repository checks in an isolated temp directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "danmakucut-ci-changes-"));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: tmpDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const writeAndCommit = (rel: string, content: string, message: string) => {
    const full = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
    git(["add", rel]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  try {
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);

    const base = writeAndCommit("package.json", '{"name":"demo","version":"0.1.5","scripts":{"a":"1"}}\n', "init");
    git(["checkout", "-b", "pr-branch", base]);
    writeAndCommit("src/app.ts", "export const x = 1;\n", "frontend change");
    const prHead = writeAndCommit(
      "package.json",
      '{"name":"demo","version":"0.1.5","scripts":{"a":"2"}}\n',
      "script-only package.json change"
    );

    // Advance main with an unrelated Rust change to simulate a stale PR base
    git(["checkout", "main"]);
    const newMain = writeAndCommit("src-tauri/src/lib.rs", "fn main() {}\n", "rust change on main");
    assert.equal(
      detectBackendChanges({ eventName: "push", pushBeforeSha: base, cwd: tmpDir }).backend,
      true
    );

    // Simulate GitHub's refs/pull/N/merge commit (HEAD^1 = newMain, HEAD^2 = prHead)
    git(["checkout", "--detach", newMain]);
    git(["merge", "--no-ff", "--no-edit", prHead]);
    const prMergeResult = detectBackendChanges({ eventName: "pull_request", prBaseSha: base, cwd: tmpDir });
    assert.equal(prMergeResult.backend, false);
    assert.deepEqual(prMergeResult.changedFiles?.sort(), ["package.json", "src/app.ts"]);

    // Non-ASCII file inside src-tauri/ must still trigger backend checks
    const beforeUnicode = git(["rev-parse", "HEAD"]);
    writeAndCommit("src-tauri/测试.txt", "ok\n", "unicode path in src-tauri");
    assert.equal(
      detectBackendChanges({ eventName: "push", pushBeforeSha: beforeUnicode, cwd: tmpDir }).backend,
      true
    );

    // package.json version bump triggers backend checks
    const beforeBump = git(["rev-parse", "HEAD"]);
    writeAndCommit("package.json", '{"name":"demo","version":"0.1.6","scripts":{"a":"2"}}\n', "bump version");
    assert.equal(
      detectBackendChanges({ eventName: "push", pushBeforeSha: beforeBump, cwd: tmpDir }).backend,
      true
    );

    // Manual dispatch & unavailable base fail safe to true
    assert.equal(detectBackendChanges({ eventName: "workflow_dispatch", cwd: tmpDir }).backend, true);
    assert.equal(
      detectBackendChanges({ eventName: "push", pushBeforeSha: "0".repeat(40), cwd: tmpDir }).backend,
      true
    );
    assert.equal(
      detectBackendChanges({ eventName: "push", pushBeforeSha: "deadbeef", cwd: tmpDir }).backend,
      true
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("package.json, src-tauri/Cargo.toml, and tauri.conf.json versions stay in sync", () => {
  const pkg = JSON.parse(readText("package.json")) as { version: string };
  const cargo = readText("src-tauri/Cargo.toml");
  const tauriConf = JSON.parse(readText("src-tauri/tauri.conf.json")) as { version: string };

  const cargoVersionMatch = cargo.match(/^version\s*=\s*"([^"]+)"/m);
  assert.ok(cargoVersionMatch, "could not read version from src-tauri/Cargo.toml");
  assert.equal(cargoVersionMatch[1], pkg.version, "Cargo.toml version must match package.json version");
  assert.equal(tauriConf.version, "../package.json", "tauri.conf.json should delegate version to ../package.json");
});

// ============================================================================
// 2. Tauri IPC, events, Vite/Tauri config & capability parity
// ============================================================================

test("Tauri registered commands and frontend invoke() calls match 1-to-1", () => {
  const libRs = readText("src-tauri/src/lib.rs");
  const handlerMatch = libRs.match(/tauri::generate_handler!\[([\s\S]*?)\]/);
  assert.ok(handlerMatch, "tauri::generate_handler![...] not found in src-tauri/src/lib.rs");

  const registered = new Set(
    [...handlerMatch[1]!.matchAll(/[a-z0-9_]+::([a-z0-9_]+)/g)].map((m) => m[1]!)
  );
  assert.ok(registered.size > 0, "expected at least one registered Tauri command");

  const invoked = new Set<string>();
  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const content = fs.readFileSync(file, "utf8");
    for (const match of content.matchAll(/\binvoke(?:<[^>]*>)?\(\s*["']([a-z0-9_]+)["']/g)) {
      invoked.add(match[1]!);
    }
  }

  const missingInRust = [...invoked].filter((cmd) => !registered.has(cmd)).sort();
  const unusedInFrontend = [...registered].filter((cmd) => !invoked.has(cmd)).sort();
  assert.deepEqual(missingInRust, [], "Frontend invokes Tauri commands not registered in src-tauri/src/lib.rs");
  assert.deepEqual(unusedInFrontend, [], "Rust registers Tauri commands never invoked by src/");
});

test("Tauri emitted events, Vite dev port, and window capabilities match frontend usage", () => {
  // Event parity
  const appUpdateRs = readText("src-tauri/src/app_update.rs");
  const desktopTs = readText("src/utils/desktop.ts");
  const emittedEvents = new Set([...appUpdateRs.matchAll(/\.emit\(\s*"([^"]+)"/g)].map((m) => m[1]!));
  const listenedEvents = new Set([...desktopTs.matchAll(/\blisten(?:<[^>]*>)?\(\s*["']([^"']+)["']/g)].map((m) => m[1]!));
  assert.deepEqual([...listenedEvents].sort(), [...emittedEvents].sort());

  // Vite <-> tauri.conf.json devUrl & base path contract
  const viteConfig = readText("vite.config.ts");
  const tauriConf = JSON.parse(readText("src-tauri/tauri.conf.json")) as {
    build: { devUrl: string; frontendDist: string };
  };
  const portMatch = viteConfig.match(/\bport:\s*(\d+)/);
  assert.ok(portMatch, "vite.config.ts must declare server.port");
  assert.match(viteConfig, /\bstrictPort:\s*true\b/, "vite.config.ts must keep strictPort: true for Tauri dev");
  assert.equal(tauriConf.build.devUrl, `http://localhost:${portMatch[1]}`);
  assert.match(viteConfig, /TAURI_ENV_PLATFORM/, "vite.config.ts must switch base via TAURI_ENV_PLATFORM");
  assert.match(viteConfig, /\/bas-creater\//, "vite.config.ts must preserve GitHub Pages /bas-creater/ base");

  // Window capabilities cover every getCurrentWindow().<method>() call used in src/
  const cap = JSON.parse(readText("src-tauri/capabilities/default.json")) as { permissions: string[] };
  const perms = new Set(cap.permissions);
  const methodToPermission: Record<string, string> = {
    startDragging: "core:window:allow-start-dragging",
    minimize: "core:window:allow-minimize",
    toggleMaximize: "core:window:allow-toggle-maximize",
    isMaximized: "core:window:allow-is-maximized",
    close: "core:window:allow-close",
    destroy: "core:window:allow-destroy"
  };

  const missingPerms: string[] = [];
  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const content = fs.readFileSync(file, "utf8");
    if (!content.includes("getCurrentWindow")) continue;
    for (const [method, perm] of Object.entries(methodToPermission)) {
      if (new RegExp(`\\.${method}\\s*\\(`).test(content) && !perms.has(perm)) {
        missingPerms.push(`${toPosix(path.relative(rootDir, file))}: ${method} requires ${perm}`);
      }
    }
  }
  assert.deepEqual(missingPerms, []);
});

test("Rust project_files error codes stay mapped in APP_ERROR_CODES (ratchet)", () => {
  // Known legacy gaps recorded in LESSONS.md; shrink to empty as they are wired into APP_ERROR_CODES + i18n.
  const KNOWN_UNMAPPED_RUST_ERROR_CODES = new Set([
    "BACKUP_TIMESTAMP_OVERFLOW",
    "INVALID_ASSET_DIRECTORY"
  ]);

  const projectFilesRs = readText("src-tauri/src/project_files.rs");
  const codeWithoutTests = projectFilesRs.split("#[cfg(test)]")[0] ?? projectFilesRs;
  const rustCodes = new Set(
    [...codeWithoutTests.matchAll(/(?:Err|ok_or)\(\s*"([A-Z][A-Z0-9_]{3,})"/g)].map((m) => m[1]!)
  );
  const tsCodes = new Set<string>(APP_ERROR_CODES);

  const unexpectedUnmapped = [...rustCodes]
    .filter((code) => !tsCodes.has(code) && !KNOWN_UNMAPPED_RUST_ERROR_CODES.has(code))
    .sort();
  assert.deepEqual(
    unexpectedUnmapped,
    [],
    "New Rust error codes in project_files.rs must be registered in src/core/errors.ts (APP_ERROR_CODES)"
  );

  const resolvedRatchet = [...KNOWN_UNMAPPED_RUST_ERROR_CODES].filter((code) => tsCodes.has(code));
  assert.deepEqual(
    resolvedRatchet,
    [],
    "Remove already-mapped codes from KNOWN_UNMAPPED_RUST_ERROR_CODES"
  );
});

// ============================================================================
// 3. i18n full parity, placeholder equality & static key existence (ratchet)
// ============================================================================

const flattenMessages = (obj: Record<string, unknown>, prefix = ""): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      out.set(key, v);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [childKey, childVal] of flattenMessages(v as Record<string, unknown>, key)) {
        out.set(childKey, childVal);
      }
    }
  }
  return out;
};

const extractPlaceholders = (text: string): string[] => {
  // Strip vue-i18n literal interpolation escapes such as {'{'} and {'}'}.
  const stripped = text.replace(/\{'[^']*'\}/g, "");
  return [...new Set([...stripped.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!))].sort();
};

test("all i18n namespace files are registered and all locales share identical keys and placeholders", () => {
  const locales = SUPPORTED_LOCALES.map((o) => o.value);
  const msgDir = path.join(srcDir, "i18n", "messages");
  const diskNamespaces = fs
    .readdirSync(msgDir)
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .map((name) => name.slice(0, -3))
    .sort();

  for (const locale of locales) {
    const registered = Object.keys(messages[locale]).sort();
    assert.deepEqual(registered, diskNamespaces, `Locale ${locale} namespaces must match src/i18n/messages/*.ts`);
  }

  const base = flattenMessages(messages["zh-CN"] as unknown as Record<string, unknown>);
  assert.ok(base.size > 0);

  for (const locale of locales) {
    const flat = flattenMessages(messages[locale] as unknown as Record<string, unknown>);
    assert.deepEqual([...flat.keys()].sort(), [...base.keys()].sort(), `Locale ${locale} keys diverge from zh-CN`);

    const emptyKeys: string[] = [];
    const placeholderMismatches: string[] = [];
    for (const [key, baseVal] of base) {
      const val = flat.get(key) ?? "";
      if (val.trim().length === 0) emptyKeys.push(`${locale}:${key}`);
      const basePh = extractPlaceholders(baseVal);
      const valPh = extractPlaceholders(val);
      if (JSON.stringify(basePh) !== JSON.stringify(valPh)) {
        placeholderMismatches.push(`${locale}:${key} expected ${JSON.stringify(basePh)}, got ${JSON.stringify(valPh)}`);
      }
    }
    assert.deepEqual(emptyKeys, [], `Empty i18n messages found for ${locale}`);
    assert.deepEqual(placeholderMismatches, [], `Placeholder mismatch found for ${locale}`);
  }
});

test("static t() calls and menu labelKeys resolve to valid i18n keys (ratchet)", () => {
  const KNOWN_MISSING_I18N_CALLS = new Set<string>([]);

  const validKeys = new Set(flattenMessages(messages["zh-CN"] as unknown as Record<string, unknown>).keys());
  const namespaces = new Set(Object.keys(messages["zh-CN"]));

  const stripComments = (source: string): string =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:\\])\/\/[^\n]*/gm, "$1 ");

  const missingFound = new Set<string>();
  const keyPatterns = [
    /(?:^|[^\w.$])t\(\s*["']([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)["']\s*[,)]/gm,
    /i18n\.global\.t\(\s*["']([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)["']\s*[,)]/gm,
    /\blabelKey:\s*["']([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)["']\s*[,}\n]/gm
  ];

  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const rel = toPosix(path.relative(rootDir, file));
    if (rel.startsWith("src/i18n/")) continue;
    const content = stripComments(fs.readFileSync(file, "utf8"));
    for (const re of keyPatterns) {
      for (const match of content.matchAll(re)) {
        const key = match[1]!;
        if (key.endsWith(".")) continue;
        const top = key.split(".")[0]!;
        if (!namespaces.has(top)) continue;
        if (!validKeys.has(key)) {
          missingFound.add(`${rel} -> ${key}`);
        }
      }
    }
  }

  const unexpected = [...missingFound].filter((entry) => !KNOWN_MISSING_I18N_CALLS.has(entry)).sort();
  assert.deepEqual(unexpected, [], "Static i18n key references missing from src/i18n/messages/");

  const stale = [...KNOWN_MISSING_I18N_CALLS].filter((entry) => !missingFound.has(entry));
  assert.deepEqual(stale, [], "Remove fixed entries from KNOWN_MISSING_I18N_CALLS");
});

// ============================================================================
// 4. Built-in effect plugins, BAS defaults, camera constants & schema ratchet
// ============================================================================

const assertCompleteEffectText = (text: EffectText | undefined, label: string, locales: Locale[]) => {
  if (!text || typeof text === "string") return;
  for (const locale of locales) {
    assert.equal(typeof text[locale], "string", `${label} missing locale "${locale}"`);
    assert.ok(text[locale]!.trim().length > 0, `${label} has empty text for locale "${locale}"`);
  }
};

test("all built-in effect plugins on disk pass discovery, 3-locale labels, compile, parseBas, and preview", async () => {
  const pluginsDir = path.join(srcDir, "effects", "plugins");
  const entryFiles = fs
    .readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(pluginsDir, d.name, "index.ts"))
    .filter((f) => fs.existsSync(f))
    .sort();
  assert.ok(entryFiles.length > 0, "expected built-in effect plugins under src/effects/plugins/");

  const entries: Record<string, () => Promise<unknown>> = {};
  for (const file of entryFiles) {
    entries[toPosix(path.relative(path.join(srcDir, "effects"), file))] = async () => {
      const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
      return mod.default;
    };
  }

  const catalog = await discoverEffects(entries);
  assert.deepEqual(catalog.errors, [], "All built-in plugins must load without errors");
  assert.equal(catalog.plugins.length, entryFiles.length);

  const locales = SUPPORTED_LOCALES.map((o) => o.value);
  for (const plugin of catalog.plugins) {
    assertCompleteEffectText(plugin.title, `${plugin.id}.title`, locales);
    assertCompleteEffectText(plugin.description, `${plugin.id}.description`, locales);
    assertCompleteEffectText(plugin.preview?.sampleText, `${plugin.id}.preview.sampleText`, locales);
    for (const [paramKey, paramDef] of Object.entries(plugin.params)) {
      assertCompleteEffectText(paramDef.label, `${plugin.id}.params.${paramKey}.label`, locales);
      if (paramDef.type === "string") {
        assertCompleteEffectText(paramDef.placeholder, `${plugin.id}.params.${paramKey}.placeholder`, locales);
      }
      if (paramDef.type === "select") {
        for (const option of paramDef.options) {
          assertCompleteEffectText(
            option.label,
            `${plugin.id}.params.${paramKey}.options.${option.value}.label`,
            locales
          );
        }
      }
    }

    for (const targetType of plugin.targets) {
      const resource = createDanmuByKey(targetType, `res_${plugin.id}_${targetType}`);
      const instance = buildInstance(
        plugin,
        targetType,
        defaultEffectParams(plugin),
        { id: `fx_${plugin.id}`, span: [0, 3000] },
        3000
      );
      const clip: TimelineResourceClip = {
        kind: "resource",
        id: `clip_${plugin.id}_${targetType}`,
        resourceId: resource.id,
        trackId: "track_guard",
        startTime: 500,
        duration: 3000,
        keyframes: [],
        effects: [instance]
      };
      const compiled = compileClipToBas(clip, resource);
      const parsed = parseBas(compiled);
      assert.equal(parsed.defs.length, 1, `Compiled BAS for ${plugin.id} (${targetType}) must parse cleanly`);

      const defFields = new Set<string>(DEFINITION_FIELDS_BY_TYPE[targetType]);
      const animFields = new Set<string>(ANIMATABLE_KEYS_BY_TYPE[targetType]);
      for (const styleKey of Object.keys(instance.patch.defStyle ?? {})) {
        assert.ok(defFields.has(styleKey), `${plugin.id}.defStyle.${styleKey} must be a valid def field of ${targetType}`);
        assert.ok(!animFields.has(styleKey), `${plugin.id}.defStyle.${styleKey} must stay static (non-animatable)`);
      }

      const preview = resolveEffectPreviewPatch(plugin);
      for (const progress of [0, plugin.preview?.sampleAt ?? 0.5, 1]) {
        const sample = sampleEffectPreview(preview.patch, progress, "Sample");
        assert.ok(Number.isFinite(sample.opacity) && sample.opacity >= 0 && sample.opacity <= 1);
      }
    }
  }
});

test("danmuDefaults.ts stays aligned with real public/bas.js defaults", () => {
  const unwrapBasValue = (val: unknown): unknown =>
    val && typeof val === "object" && "value" in val ? (val as { value: unknown }).value : val;

  for (const kind of ["text", "button", "path"] as const satisfies readonly DanmuType[]) {
    const parsed = parseBas(`def ${kind} probe {}`);
    assert.equal(parsed.defs.length, 1);
    const basAttrs = parsed.defs[0]!.attrs;
    const defaults = getBasDanmuDefaults(kind) as Record<string, unknown>;

    for (const [editorKey, defaultValue] of Object.entries(defaults)) {
      const basKey = toBasPropertyKey(editorKey);
      assert.ok(basKey in basAttrs, `public/bas.js def ${kind} missing expected default field "${basKey}"`);
      const actual = unwrapBasValue(basAttrs[basKey]);
      if (editorKey === "x" || editorKey === "y") {
        assert.equal(defaultValue, "0%");
        assert.equal(actual, 0);
      } else {
        assert.equal(defaultValue, actual, `Default mismatch for ${kind}.${editorKey} (bas.${basKey})`);
      }
    }
  }
});

test("camera constants, base keyframe id, FOV, and i18n parameter keys stay aligned", () => {
  assert.equal(CAMERA_BASE_KEYFRAME_ID, BASE_KEYFRAME_ID);
  assert.deepEqual([...CAMERA_TRANSFORM_KEYS].sort(), Object.keys(DEFAULT_CAMERA_TRANSFORM).sort());

  const basJs = readText("public/bas.js");
  assert.ok(
    basJs.includes(String(DEFAULT_CAMERA_FOV / 2)),
    `public/bas.js perspective half-angle should match DEFAULT_CAMERA_FOV / 2 (${DEFAULT_CAMERA_FOV / 2})`
  );

  const cameraParamKeys = Object.keys(messages["zh-CN"].camera.params);
  for (const key of CAMERA_TRANSFORM_KEYS) {
    assert.ok(cameraParamKeys.includes(key), `messages.camera.params missing label for "${key}"`);
  }
});

test("projectSchema supports every historical version 1..PROJECT_VERSION and rejects PROJECT_VERSION + 1", () => {
  for (let version = 1; version <= PROJECT_VERSION; version++) {
    const minimal: Record<string, unknown> =
      version < 3
        ? {
            version,
            id: `proj_v${version}`,
            name: `v${version}`,
            danmus: [],
            audioMeta: [],
            tracks: []
          }
        : {
            version,
            id: `proj_v${version}`,
            name: `v${version}`,
            assets: [],
            bins: [],
            tracks: []
          };
    const normalized = normalizeProjectData(minimal);
    assert.equal(normalized.version, PROJECT_VERSION);
    const serialized = serializeProjectData(normalized);
    assert.equal("danmus" in serialized, false, "serializeProjectData must strip runtime danmus projection");
    assert.equal("audioMeta" in serialized, false, "serializeProjectData must strip runtime audioMeta projection");
    const roundTripped = normalizeProjectData(serialized);
    assert.equal(roundTripped.version, PROJECT_VERSION);
  }

  assert.throws(
    () =>
      normalizeProjectData({
        version: PROJECT_VERSION + 1,
        id: "proj_future",
        name: "future",
        assets: [],
        bins: [],
        tracks: []
      }),
    (err: unknown) => err instanceof AppError && err.code === "UNSUPPORTED_PROJECT_VERSION"
  );
});

// ============================================================================
// 5. Agent control-plane & subsystem docs integrity
// ============================================================================

test("agent control-plane docs, subsystem index, links, and code references stay valid", () => {
  // CLAUDE.md routes to AGENTS.md and LESSONS.md
  const claudeMd = readText("CLAUDE.md");
  assert.match(claudeMd, /@AGENTS\.md/);
  assert.match(claudeMd, /@LESSONS\.md/);

  // rule/vue3.md must not regress to unrelated Nuxt guidelines
  const vueRule = readText("rule/vue3.md");
  assert.doesNotMatch(vueRule, /\bNuxtJS\b|\bNuxt 3\b|\buseFetch\b|\buseAsyncData\b|\buseHead\b|\buseSeoMeta\b/);

  // docs/subsystems/README.md indexes every subsystem doc bidirectionally
  const subsystemFiles = fs
    .readdirSync(docsSubsystemsDir)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort();
  assert.ok(subsystemFiles.length > 0);
  const indexContent = readText("docs/subsystems/README.md");
  const linkedSubsystems = [...new Set([...indexContent.matchAll(/\]\(([a-z0-9-]+\.md)\)/g)].map((m) => m[1]!))].sort();
  assert.deepEqual(
    linkedSubsystems,
    subsystemFiles,
    "docs/subsystems/README.md must link every subsystem doc in docs/subsystems/"
  );

  // Every relative markdown link and exact backticked repo file path in control-plane docs must resolve on disk
  const controlDocs = [
    "AGENTS.md",
    "LESSONS.md",
    "rule/vue3.md",
    "docs/code-standards.md",
    "docs/ui-design-standards.md",
    "docs/subsystems/README.md",
    ...subsystemFiles.map((name) => `docs/subsystems/${name}`)
  ];

  const brokenLinks: string[] = [];
  const brokenCodePaths: string[] = [];

  for (const relDoc of controlDocs) {
    const fullDoc = path.join(rootDir, relDoc);
    const content = fs.readFileSync(fullDoc, "utf8");

    // 1. Markdown relative links [label](target)
    for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const rawTarget = match[1]!.trim();
      if (/^(?:https?:|mailto:|#)/.test(rawTarget)) continue;
      const targetWithoutHash = rawTarget.split("#")[0]!;
      if (!targetWithoutHash) continue;
      const resolved = path.resolve(path.dirname(fullDoc), targetWithoutHash);
      if (!fs.existsSync(resolved)) {
        brokenLinks.push(`${relDoc} -> ${rawTarget}`);
      }
    }

    // 2. Backticked explicit repo file paths (skip globs/placeholders/brace expansions)
    for (const match of content.matchAll(
      /`((?:src|src-tauri|tests|e2e|docs|scripts|public|rule|\.github|\.githooks)\/[A-Za-z0-9._/-]+(?:\.[a-z0-9]+)?|(?:\.githooks)\/(?:pre-commit|commit-msg))`/g
    )) {
      const candidate = match[1]!;
      if (/[*<>\{\}]/.test(candidate)) continue;
      if (candidate.endsWith("/")) continue;
      if (!fs.existsSync(path.join(rootDir, candidate))) {
        brokenCodePaths.push(`${relDoc} -> ${candidate}`);
      }
    }
  }

  // 3. Control-plane and subsystem docs must cite named symbols, never brittle line numbers
  const lineNumberRefs: string[] = [];
  for (const relDoc of controlDocs) {
    const content = readText(relDoc);
    for (const match of content.matchAll(/(?:#L\d+(?:-L?\d+)?|\b[A-Za-z0-9._/-]+\.(?:ts|vue|rs|mjs|js|css|json):L?\d+\b)/g)) {
      lineNumberRefs.push(`${relDoc} -> ${match[0]}`);
    }
  }

  assert.deepEqual(brokenLinks, [], "Broken relative markdown links in control-plane docs");
  assert.deepEqual(brokenCodePaths, [], "Non-existent backticked file paths in control-plane docs");
  assert.deepEqual(
    lineNumberRefs,
    [],
    "Control-plane and subsystem docs must reference file paths and symbol names, never line numbers"
  );
});

test("E2E system config stays aligned with Vite dev server and removes obsolete draft", () => {
  assert.equal(
    fs.existsSync(path.join(rootDir, "e2e", "video-editor.spec.ts")),
    false,
    "Obsolete e2e/video-editor.spec.ts draft must stay removed"
  );

  const viteConfig = readText("vite.config.ts");
  const pwConfig = readText("playwright.config.ts");
  const vitePortMatch = viteConfig.match(/\bport:\s*(\d+)/);
  assert.ok(vitePortMatch, "vite.config.ts must declare server.port");
  assert.ok(
    pwConfig.includes(vitePortMatch[1]!),
    `playwright.config.ts default port must match vite.config.ts (${vitePortMatch[1]})`
  );
  assert.match(pwConfig, /\/bas-creater\//, "playwright.config.ts baseURL must target /bas-creater/");
  assert.match(pwConfig, /mode:\s*["']on["']/, "playwright.config.ts must enable full-run video recording");

  for (const requiredFile of [
    "e2e/web/editor.spec.ts",
    "e2e/web/keyframe-channels.spec.ts",
    "e2e/web/helpers/fsaBridge.ts",
    "e2e/tauri/wdio.conf.ts",
    "e2e/tauri/editor.spec.ts",
    "e2e/tauri/helpers/desktopEnv.ts",
    "e2e/shared/fixtures.ts",
    "e2e/shared/recorder.ts",
    "e2e/shared/tauriRunner.ts"
  ]) {
    assert.ok(fs.existsSync(path.join(rootDir, requiredFile)), `Missing required E2E file: ${requiredFile}`);
  }
});

test("every animatable danmu/camera property maps to a valid abstract keyframe channel with i18n labels", () => {
  const validPropertyChannels = new Set<string>(PROPERTY_KEYFRAME_CHANNEL_IDS);

  // Every animatable property on text/button/path danmaku must declare a keyframeChannel in DANMU_PROPERTY_LIST
  for (const key of ANIMATABLE_KEYS) {
    const channel = DANMU_PROPERTY_CHANNEL_MAP[key];
    assert.ok(
      channel && validPropertyChannels.has(channel),
      `Animatable danmu property "${key}" must declare a valid keyframeChannel in DANMU_PROPERTY_LIST`
    );
  }

  // Every camera transform key must map to a valid abstract property channel
  for (const key of CAMERA_TRANSFORM_KEYS) {
    const channel = CAMERA_PROPERTY_CHANNEL_MAP[key];
    assert.ok(
      channel && validPropertyChannels.has(channel),
      `Camera property "${key}" must map to a valid keyframeChannel in CAMERA_PROPERTY_CHANNEL_MAP`
    );
  }

  // Every abstract channel spec must resolve to a valid i18n key across all locales
  assert.deepEqual(
    KEYFRAME_CHANNEL_SPECS.map((spec) => spec.id),
    [...KEYFRAME_CHANNEL_IDS]
  );
  for (const spec of KEYFRAME_CHANNEL_SPECS) {
    for (const { value: locale } of SUPPORTED_LOCALES) {
      const value = spec.labelKey
        .split(".")
        .reduce<unknown>(
          (acc, part) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[part] : undefined),
          messages[locale]
        );
      assert.equal(
        typeof value,
        "string",
        `Missing i18n label "${spec.labelKey}" in locale "${locale}" for channel "${spec.id}"`
      );
    }
  }
});

// ============================================================================
// 6. UI design standards guards (ratchet: shadcn-vue / Reka UI convergence)
// ============================================================================

const listUiVueFiles = (): Array<{ rel: string; content: string }> => {
  const dirs = [path.join(srcDir, "components"), path.join(srcDir, "views")];
  return dirs
    .flatMap((dir) => walkFiles(dir, (name) => name.endsWith(".vue")))
    .sort()
    .map((full) => ({
      rel: toPosix(path.relative(rootDir, full)),
      content: fs.readFileSync(full, "utf8")
    }));
};

const listWindowDialogSourceFiles = (): Array<{ rel: string; content: string }> => {
  const dirs = [path.join(srcDir, "services"), path.join(srcDir, "utils")];
  return dirs
    .flatMap((dir) => walkFiles(dir, (name) => name.endsWith(".ts")))
    .sort()
    .map((full) => ({
      rel: toPosix(path.relative(rootDir, full)),
      content: fs.readFileSync(full, "utf8")
    }));
};

const stripHtmlComments = (text: string): string => text.replace(/<!--[\s\S]*?-->/g, " ");

const assertRatchetSet = (found: Set<string>, known: Set<string>, unexpectedMsg: string, staleMsg: string) => {
  const unexpected = [...found].filter((entry) => !known.has(entry)).sort();
  assert.deepEqual(unexpected, [], unexpectedMsg);
  const stale = [...known].filter((entry) => !found.has(entry)).sort();
  assert.deepEqual(stale, [], staleMsg);
};

test("UI components avoid non-essential native controls and raw modal overlays (ratchet)", () => {
  // All legacy native controls & raw overlays have been migrated to src/components/ui/ (shadcn-vue + Reka UI).
  const KNOWN_LEGACY_NATIVE_SELECT_FILES = new Set<string>([]);
  const KNOWN_LEGACY_NATIVE_INPUT_FILES = new Set<string>([]);
  const KNOWN_LEGACY_NATIVE_OVERLAY_FILES = new Set<string>([]);
  const KNOWN_LEGACY_WINDOW_DIALOG_FILES = new Set<string>([]);

  const nativeSelectFound = new Set<string>();
  const nativeInputFound = new Set<string>();
  const nativeOverlayFound = new Set<string>();
  const windowDialogFound = new Set<string>();

  for (const { rel, content } of listUiVueFiles()) {
    const clean = stripHtmlComments(content);

    if (/<select\b/.test(clean)) {
      nativeSelectFound.add(rel);
    }
    if (
      /<input\b[^>]*\btype\s*=\s*["'](?:checkbox|radio|range|color)["']/.test(clean) ||
      /<(?:input|Input)\b[^>]*:type\s*=\s*["'][^"']*\b(?:checkbox|radio|range|color)\b/.test(clean)
    ) {
      nativeInputFound.add(rel);
    }
    const hasNativeDisclosureOrDialog = /<(?:dialog|details)\b/.test(clean);
    const hasRawFixedOverlay = !rel.startsWith("src/components/ui/dialog/") && /\bfixed\s+inset-0\b/.test(clean);
    if (hasNativeDisclosureOrDialog || hasRawFixedOverlay) {
      nativeOverlayFound.add(rel);
    }
    if (/\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(clean)) {
      windowDialogFound.add(rel);
    }
  }
  for (const { rel, content } of listWindowDialogSourceFiles()) {
    if (/\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(content)) {
      windowDialogFound.add(rel);
    }
  }

  assertRatchetSet(
    nativeSelectFound,
    KNOWN_LEGACY_NATIVE_SELECT_FILES,
    "New native <select> elements are forbidden; use/add a Reka UI Select in src/components/ui/",
    "Remove migrated entries from KNOWN_LEGACY_NATIVE_SELECT_FILES"
  );
  assertRatchetSet(
    nativeInputFound,
    KNOWN_LEGACY_NATIVE_INPUT_FILES,
    "New visible native checkbox/radio/range/color <input> elements are forbidden; use src/components/ui/",
    "Remove migrated entries from KNOWN_LEGACY_NATIVE_INPUT_FILES"
  );
  assertRatchetSet(
    nativeOverlayFound,
    KNOWN_LEGACY_NATIVE_OVERLAY_FILES,
    "New <dialog>/<details> or raw `fixed inset-0` overlays are forbidden; use src/components/ui/dialog/ or collapsible/",
    "Remove migrated entries from KNOWN_LEGACY_NATIVE_OVERLAY_FILES"
  );
  assertRatchetSet(
    windowDialogFound,
    KNOWN_LEGACY_WINDOW_DIALOG_FILES,
    "New window.alert/confirm/prompt calls are forbidden; use src/components/ui/dialog/",
    "Remove migrated entries from KNOWN_LEGACY_WINDOW_DIALOG_FILES"
  );
});

test("UI Vue components use semantic CSS tokens instead of hardcoded Tailwind palette colors (ratchet)", () => {
  // All legacy hardcoded Tailwind palette colors have been migrated to semantic tokens from src/assets/main.css.
  const KNOWN_LEGACY_PALETTE_COLORS = new Set<string>([]);

  const paletteColorPattern =
    /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g;

  const found = new Set<string>();
  for (const { rel, content } of listUiVueFiles()) {
    const clean = stripHtmlComments(content);
    for (const match of clean.matchAll(paletteColorPattern)) {
      found.add(`${rel} -> ${match[0]}`);
    }
  }

  assertRatchetSet(
    found,
    KNOWN_LEGACY_PALETTE_COLORS,
    "Hardcoded Tailwind palette colors are forbidden in Vue components; use semantic tokens from src/assets/main.css",
    "Remove cleaned entries from KNOWN_LEGACY_PALETTE_COLORS"
  );
});

// ============================================================================
// 7. Hardened red-line guards: BAS immutability, repo hygiene, Vue/TS/i18n/hooks
// ============================================================================

const PUBLIC_BAS_JS_SHA256 = "782c422f7db1fafdfbfccf42d2425204587814c4abb706da03e85f82a7dbde7b";

test("public/bas.js remains byte-for-byte immutable (SHA-256 guard)", () => {
  const actualHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(rootDir, "public", "bas.js")))
    .digest("hex");
  assert.equal(actualHash, PUBLIC_BAS_JS_SHA256, "public/bas.js is strictly read-only and must never be modified");
});

test("repository tracks no .changeset directory, build outputs, user media, or .env secret files", () => {
  assert.equal(
    fs.existsSync(path.join(rootDir, ".changeset")),
    false,
    "This repository does not use Changesets; .changeset/ must not exist"
  );

  const tracked = execFileSync("git", ["-c", "core.quotepath=false", "ls-files", "-z"], {
    cwd: rootDir,
    encoding: "utf8"
  })
    .split("\0")
    .filter(Boolean);

  const forbiddenTracked = tracked.filter(
    (rel) =>
      /^(?:dist|src-tauri\/target|node_modules|\.changeset)\//.test(rel) ||
      /(?:^|\/)\.env(?:\.(?!example$).+)?$/.test(rel) ||
      (!rel.startsWith("tests/fixtures/") &&
        /\.(?:mp3|wav|flac|ogg|aac|m4a|opus|mp4|mkv|mov|webm|avi)$/i.test(rel))
  );
  assert.deepEqual(forbiddenTracked, [], "Forbidden generated artifacts, user media, or .env files tracked in git");
});

test("Vue SFCs use <script setup lang=\"ts\">, avoid Options API / defineComponent / PropType, and ratchet explicit any", () => {
  // Legacy files containing explicit `: any` / `as any` / `<any>`; shrink only, never expand.
  const KNOWN_LEGACY_EXPLICIT_ANY_FILES = new Set<string>([
    "src/components/dialogs/ClipDetailsDialog.vue",
    "src/components/editor/TimelinePanel.vue",
    "src/components/editor/controls/TransformControls.vue",
    "src/components/editor/properties/PropertiesIdentityTab.vue",
    "src/components/editor/properties/PropertiesStyleTab.vue",
    "src/components/editor/resources/ResourcesList.vue",
    "src/config/menus.ts",
    "src/core/basImport.ts",
    "src/core/keyframeChannels.ts",
    "src/stores/contextMenu.ts",
    "src/utils/bas.ts"
  ]);

  const badVueScripts: string[] = [];
  const optionsOrDefineCompVue: string[] = [];
  for (const file of walkFiles(srcDir, (name) => name.endsWith(".vue"))) {
    const rel = toPosix(path.relative(rootDir, file));
    const clean = stripHtmlComments(fs.readFileSync(file, "utf8"));
    const scripts = [...clean.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]!);
    if (scripts.length > 0) {
      const hasSetupTs = scripts.some((attrs) => /\bsetup\b/.test(attrs) && /\blang\s*=\s*["']ts["']/.test(attrs));
      const allLangTs = scripts.every((attrs) => /\blang\s*=\s*["']ts["']/.test(attrs));
      if (!hasSetupTs || !allLangTs) {
        badVueScripts.push(rel);
      }
    }
    if (/\bdefineComponent\s*\(|\bPropType\b/.test(clean)) {
      optionsOrDefineCompVue.push(rel);
    }
  }
  assert.deepEqual(badVueScripts, [], "All Vue SFC <script> blocks must use <script setup lang=\"ts\"> (and lang=\"ts\" on companion blocks)");
  assert.deepEqual(optionsOrDefineCompVue, [], "Vue SFCs must not use defineComponent() or PropType");

  const hasExplicitAnyInSource = (file: string, rawContent: string): boolean => {
    const scriptBlocks = file.endsWith(".vue")
      ? [...rawContent.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? "")
      : [rawContent];

    for (const block of scriptBlocks) {
      const sf = ts.createSourceFile(
        file.endsWith(".vue") ? `${file}.ts` : file,
        block,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS
      );
      let found = false;
      const visit = (node: ts.Node) => {
        if (found) return;
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          found = true;
          return;
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      if (found) return true;
    }

    if (file.endsWith(".vue")) {
      const templateOnly = stripHtmlComments(rawContent.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " "));
      if (/\bas\s+any\b/.test(templateOnly)) return true;
    }
    return false;
  };

  assert.equal(hasExplicitAnyInSource("msg.ts", `// Note: any negative value is clamped\nexport const s = "Tip: any clip";\n`), false);
  assert.equal(hasExplicitAnyInSource("bad.ts", `export const fn = (x: any) => x;\n`), true);
  assert.equal(hasExplicitAnyInSource("Bad.vue", `<template><div>{{ (item as any).id }}</div></template>`), true);

  const explicitAnyFound = new Set<string>();
  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const rel = toPosix(path.relative(rootDir, file));
    if (hasExplicitAnyInSource(file, fs.readFileSync(file, "utf8"))) {
      explicitAnyFound.add(rel);
    }
  }
  assertRatchetSet(
    explicitAnyFound,
    KNOWN_LEGACY_EXPLICIT_ANY_FILES,
    "Do not introduce new explicit `any` types in src/; use precise types or unknown + boundary narrowing",
    "Remove cleaned entries from KNOWN_LEGACY_EXPLICIT_ANY_FILES"
  );
});

test("i18n usage imports useI18n from vue-i18n and ratchets inline locale branches in Vue components", () => {
  // Known legacy inline locale branches recorded in LESSONS.md; shrink only, never expand.
  const KNOWN_LEGACY_LOCALE_BRANCH_FILES = new Set<string>([
    "src/components/editor/AssetBundleDialog.vue",
    "src/components/editor/EditorLayout.vue"
  ]);

  const badUseI18nImports: string[] = [];
  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const rel = toPosix(path.relative(rootDir, file));
    const content = fs.readFileSync(file, "utf8");
    if (/import\s*\{[^}]*\buseI18n\b[^}]*\}\s*from\s*["']@\/i18n["']/.test(content)) {
      badUseI18nImports.push(rel);
    }
  }
  assert.deepEqual(badUseI18nImports, [], "Import useI18n from \"vue-i18n\" in components (or i18n.global.t outside components)");

  const inlineLocaleBranches = new Set<string>();
  for (const { rel, content } of listUiVueFiles()) {
    if (/\blocale(?:\.value)?\s*[!=]==\s*["'](?:zh-CN|en|ja)["']/.test(stripHtmlComments(content))) {
      inlineLocaleBranches.add(rel);
    }
  }
  assertRatchetSet(
    inlineLocaleBranches,
    KNOWN_LEGACY_LOCALE_BRANCH_FILES,
    "Do not write inline locale === \"en\"/\"ja\"/\"zh-CN\" branches in Vue components; put messages in src/i18n/messages/",
    "Remove migrated entries from KNOWN_LEGACY_LOCALE_BRANCH_FILES"
  );
});

test("frontend avoids hardcoded root-slash asset URLs and raw <a download> / window.open outside desktop.ts", () => {
  const rootAssetViolations: string[] = [];
  const rawDownloadOrOpenViolations: string[] = [];

  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const rel = toPosix(path.relative(rootDir, file));
    const clean = stripHtmlComments(fs.readFileSync(file, "utf8"));

    if (/(?:src|href)\s*=\s*["']\/(?!\/)/.test(clean) || /\bfetch\(\s*["']\/(?!\/)/.test(clean)) {
      rootAssetViolations.push(rel);
    }
    if (rel !== "src/utils/desktop.ts") {
      if (/<a\b[^>]*\bdownload\b/i.test(clean) || /\.download\s*=/.test(clean) || /\bwindow\.open\s*\(/.test(clean)) {
        rawDownloadOrOpenViolations.push(rel);
      }
    }
  }

  assert.deepEqual(
    rootAssetViolations,
    [],
    "Hardcoded root-slash asset paths break GitHub Pages (/bas-creater/); resolve via import.meta.env.BASE_URL"
  );
  assert.deepEqual(
    rawDownloadOrOpenViolations,
    [],
    "Use saveTextFile / openExternalUrl from src/utils/desktop.ts instead of raw <a download> or window.open()"
  );
});

test("timeline IDs avoid crypto.randomUUID() and KeyboardEvent handlers avoid bare HTMLElement target casts", () => {
  const timelineUuidViolations: string[] = [];
  const unsafeKeyTargetViolations: string[] = [];

  for (const file of walkFiles(srcDir, (name) => /\.(ts|vue)$/.test(name))) {
    const rel = toPosix(path.relative(rootDir, file));
    const content = fs.readFileSync(file, "utf8");

    const isTimelineIdModule =
      /^src\/(?:core\/timeline|stores\/timeline|core\/basImport\.ts|core\/subtitleImport\.ts|utils\/svgImport\.ts)/.test(
        rel
      );
    if (
      (isTimelineIdModule && /\brandomUUID\s*\(/.test(content)) ||
      /["'`](?:clip|track|subtrack)_["'`]?\s*\+?\s*(?:\$\{)?\s*crypto\.randomUUID/.test(content) ||
      /`(?:clip|track|subtrack)_\$\{[^}]*randomUUID/.test(content)
    ) {
      timelineUuidViolations.push(rel);
    }

    // Window-dispatched KeyboardEvent has target === window (no .matches/.closest); guard via isEditableEventTarget or instanceof.
    for (const fnMatch of content.matchAll(/\(\s*(\w+)\s*:\s*KeyboardEvent\b[\s\S]{0,400}/g)) {
      const eventVar = fnMatch[1]!;
      const snippet = fnMatch[0];
      const bareCastRe = new RegExp(`\\(\\s*${eventVar}\\.target\\s+as\\s+HTMLElement\\s*\\)\\s*\\.\\s*(?:matches|closest)\\b`);
      if (bareCastRe.test(snippet)) {
        unsafeKeyTargetViolations.push(rel);
      }
    }
  }

  assert.deepEqual(
    timelineUuidViolations,
    [],
    "Timeline clip/track IDs must use createTimelineId() (compact [a-z0-9]+), never crypto.randomUUID()"
  );
  assert.deepEqual(
    unsafeKeyTargetViolations,
    [],
    "KeyboardEvent handlers must use isEditableEventTarget() instead of bare (event.target as HTMLElement).matches/.closest"
  );
});

test("BAS stage CSS exempts #danmaku from prefers-reduced-motion and Tauri window-state excludes DECORATIONS | VISIBLE", () => {
  const mainCss = readText("src/assets/main.css");
  const reducedMotionBlock = mainCss.match(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{[\s\S]*?\n\}/);
  assert.ok(reducedMotionBlock, "expected @media (prefers-reduced-motion: reduce) block in src/assets/main.css");
  assert.match(reducedMotionBlock[0], /:not\([^)]*#danmaku[^)]*\.bas-danmaku[^)]*\)/);

  const libRs = readText("src-tauri/src/lib.rs");
  assert.match(libRs, /StateFlags::DECORATIONS/, "src-tauri/src/lib.rs must exclude StateFlags::DECORATIONS");
  assert.match(libRs, /StateFlags::VISIBLE/, "src-tauri/src/lib.rs must exclude StateFlags::VISIBLE");
});

test("Git hooks and ratchet ceilings enforce commit-msg, pre-commit, and KNOWN_* anti-expansion rules", async () => {
  const gitHooksScriptPath = path.join(rootDir, "scripts", "git-hooks.mjs");
  const installGitHooksPath = path.join(rootDir, "scripts", "install-git-hooks.mjs");
  const preCommitPath = path.join(rootDir, ".githooks", "pre-commit");
  const commitMsgPath = path.join(rootDir, ".githooks", "commit-msg");

  assert.equal(fs.existsSync(path.join(rootDir, ".claude")), false, "Editor-specific .claude/ directory must not exist");
  assert.equal(fs.existsSync(gitHooksScriptPath), true, "scripts/git-hooks.mjs must exist");
  assert.equal(fs.existsSync(installGitHooksPath), true, "scripts/install-git-hooks.mjs must exist");
  assert.equal(fs.existsSync(preCommitPath), true, ".githooks/pre-commit must exist");
  assert.equal(fs.existsSync(commitMsgPath), true, ".githooks/commit-msg must exist");

  const { extractRatchetSets, findRatchetExpansion, validateCommitMessage, validateStagedChanges } = (await import(
    pathToFileURL(gitHooksScriptPath).href
  )) as {
    extractRatchetSets: (text: string) => Map<string, Set<string>>;
    findRatchetExpansion: (beforeText: string, afterText: string) => { setName: string; addedItems: string[] } | null;
    validateCommitMessage: (msg: string) => { ok: boolean; reason: string };
    validateStagedChanges: (input: {
      stagedFiles: string[];
      deletedFiles?: string[];
      stagedPackageJson?: string | null;
      headPackageJson?: string | null;
      stagedGuardsContent?: string | null;
      headGuardsContent?: string | null;
      whitespaceCheckOk?: boolean;
    }) => { ok: boolean; errors: string[]; warnings: string[] };
  };

  // Verify every KNOWN_* ratchet set in this file is sanctioned and within its frozen ceiling
  const sanctionedCeilings: Record<string, number> = {
    KNOWN_UNMAPPED_RUST_ERROR_CODES: 2,
    KNOWN_MISSING_I18N_CALLS: 0,
    KNOWN_LEGACY_NATIVE_SELECT_FILES: 0,
    KNOWN_LEGACY_NATIVE_INPUT_FILES: 0,
    KNOWN_LEGACY_NATIVE_OVERLAY_FILES: 0,
    KNOWN_LEGACY_WINDOW_DIALOG_FILES: 0,
    KNOWN_LEGACY_PALETTE_COLORS: 0,
    KNOWN_LEGACY_EXPLICIT_ANY_FILES: 11,
    KNOWN_LEGACY_LOCALE_BRANCH_FILES: 2
  };
  const thisFileText = readText("tests/agent-guards.test.ts");
  const parsedRatchets = extractRatchetSets(thisFileText);
  assert.deepEqual([...parsedRatchets.keys()].sort(), Object.keys(sanctionedCeilings).sort());
  for (const [name, items] of parsedRatchets) {
    assert.ok(
      items.size <= sanctionedCeilings[name]!,
      `${name} size (${items.size}) exceeded frozen ceiling (${sanctionedCeilings[name]})`
    );
  }
  assert.deepEqual(
    findRatchetExpansion(`const KNOWN_FOO = new Set(["a"]);`, `const KNOWN_FOO = new Set(["a", "b"]);`),
    { setName: "KNOWN_FOO", addedItems: ["b"] }
  );
  assert.equal(
    findRatchetExpansion(`const KNOWN_FOO = new Set(["a", "b"]);`, `const KNOWN_FOO = new Set(["a"]);`),
    null
  );

  // Unit-test Git commit-msg validator
  assert.equal(validateCommitMessage("chore(agents): enforce hard rules via git hooks and guards\n").ok, true);
  assert.equal(validateCommitMessage("feat(timeline,properties): support batch edit\n").ok, true);
  assert.equal(validateCommitMessage("feat(timeline, properties): support spaced multi-scope (#110)\n").ok, true);
  assert.equal(validateCommitMessage("feat(schema)!: bump project schema version\n").ok, true);
  assert.equal(validateCommitMessage("Merge branch 'main' into chore/harden-agent-rules\n").ok, true);
  assert.equal(validateCommitMessage('Revert "feat(core): demo"\n').ok, true);
  assert.equal(validateCommitMessage('Reapply "feat(core): demo"\n').ok, true);
  assert.equal(validateCommitMessage("feat(,,,): malformed empty scope\n").ok, false);
  assert.equal(
    validateCommitMessage(
      "\n# Please enter message\n# ------------------------ >8 ------------------------\ndiff --git a/a.ts b/a.ts\n"
    ).reason,
    "Commit message subject cannot be empty."
  );
  assert.equal(validateCommitMessage("update stuff\n").ok, false);
  assert.equal(validateCommitMessage("wip: hack\n").ok, false);

  // Unit-test Git pre-commit validator (including deleted pnpm-lock.yaml & deleted artifact untracking)
  assert.equal(validateStagedChanges({ stagedFiles: ["public/bas.js"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: ["public/bas.js"], deletedFiles: ["public/bas.js"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: ["pnpm-lock.yaml"], deletedFiles: ["pnpm-lock.yaml"] }).ok, false);
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["package.json", "pnpm-lock.yaml"],
      deletedFiles: ["pnpm-lock.yaml"],
      headPackageJson: '{"dependencies":{"vue":"3.5.25"}}',
      stagedPackageJson: '{"dependencies":{"vue":"3.5.26"}}'
    }).ok,
    false
  );
  assert.equal(validateStagedChanges({ stagedFiles: ["dist/index.js"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: ["dist/index.js"], deletedFiles: ["dist/index.js"] }).ok, true);
  assert.equal(validateStagedChanges({ stagedFiles: [".changeset/foo.md"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: [".env.production"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: ["demo.mp3"] }).ok, false);
  assert.equal(validateStagedChanges({ stagedFiles: ["tests/fixtures/sample.mp3"] }).ok, true);
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["package.json"],
      headPackageJson: '{"dependencies":{"vue":"3.5.25"}}',
      stagedPackageJson: '{"dependencies":{"vue":"3.5.26"}}'
    }).ok,
    false
  );
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["package.json"],
      headPackageJson: null,
      stagedPackageJson: '{"name":"demo","dependencies":{"vue":"3.5.26"}}'
    }).ok,
    false
  );
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["package.json"],
      headPackageJson: null,
      stagedPackageJson: '{"name":"demo","scripts":{"test":"echo ok"}}'
    }).ok,
    true
  );
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["package.json"],
      headPackageJson: '{"scripts":{"a":"1"},"dependencies":{"vue":"3.5.25"}}',
      stagedPackageJson: '{"scripts":{"a":"2"},"dependencies":{"vue":"3.5.25"}}'
    }).ok,
    true
  );
  assert.equal(
    validateStagedChanges({
      stagedFiles: ["tests/agent-guards.test.ts"],
      headGuardsContent: 'const KNOWN_LEGACY_NATIVE_SELECT_FILES = new Set<string>([]);',
      stagedGuardsContent: 'const KNOWN_LEGACY_NATIVE_SELECT_FILES = new Set<string>(["src/views/Bad.vue"]);'
    }).ok,
    false
  );
  const hintCheck = validateStagedChanges({ stagedFiles: ["src/core/compiler.ts"] });
  assert.equal(hintCheck.ok, true);
  assert.ok(hintCheck.warnings.length > 0, "expected non-blocking subsystem docs reminder warning");

  // Real git repository + git worktree integration test (including unborn HEAD script-only package.json)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "danmakucut-git-hooks-"));
  try {
    const mainRepo = path.join(tmpDir, "main");
    const wtRepo = path.join(tmpDir, "wt");
    fs.mkdirSync(path.join(mainRepo, ".githooks"), { recursive: true });
    fs.mkdirSync(path.join(mainRepo, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(mainRepo, "src"), { recursive: true });
    fs.copyFileSync(preCommitPath, path.join(mainRepo, ".githooks", "pre-commit"));
    fs.copyFileSync(commitMsgPath, path.join(mainRepo, ".githooks", "commit-msg"));
    fs.copyFileSync(gitHooksScriptPath, path.join(mainRepo, "scripts", "git-hooks.mjs"));
    fs.copyFileSync(installGitHooksPath, path.join(mainRepo, "scripts", "install-git-hooks.mjs"));
    fs.writeFileSync(path.join(mainRepo, "package.json"), '{"name":"demo","scripts":{"test":"echo ok"}}\n', "utf8");
    fs.writeFileSync(path.join(mainRepo, "src", "index.ts"), "export const ok = 1;\n", "utf8");

    execFileSync("git", ["init", "-b", "main"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync(process.execPath, ["scripts/install-git-hooks.mjs"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: mainRepo, stdio: "ignore" });
    // Unborn HEAD commit of script-only package.json must succeed without false lockfile failure
    execFileSync("git", ["commit", "-m", "chore(init): bootstrap temp repo"], {
      cwd: path.join(mainRepo, "src"),
      stdio: "ignore"
    });

    // Git worktree checkout (.git is a file pointing to gitdir) must enforce both pre-commit and commit-msg
    execFileSync("git", ["worktree", "add", "-b", "feat/wt", wtRepo], { cwd: mainRepo, stdio: "ignore" });
    execFileSync(process.execPath, ["scripts/install-git-hooks.mjs"], { cwd: wtRepo, stdio: "ignore" });
    fs.writeFileSync(path.join(wtRepo, "src", "index.ts"), "export const ok = 2;\n", "utf8");
    execFileSync("git", ["add", "src/index.ts"], { cwd: wtRepo, stdio: "ignore" });
    assert.throws(() =>
      execFileSync("git", ["commit", "-m", "non-conventional title"], { cwd: wtRepo, stdio: "pipe" })
    );
    execFileSync("git", ["commit", "-m", "feat(core): commit cleanly inside git worktree"], {
      cwd: path.join(wtRepo, "src"),
      stdio: "ignore"
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
