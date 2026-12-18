import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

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

      const previewPatch = resolveEffectPreviewPatch(plugin, targetType);
      for (const progress of [0, plugin.preview?.sampleAt ?? 0.5, 1]) {
        const sample = sampleEffectPreview(previewPatch, progress);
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
      /`((?:src|src-tauri|tests|e2e|docs|scripts|public|rule|\.github)\/[A-Za-z0-9._/-]+\.[a-z0-9]+)`/g
    )) {
      const candidate = match[1]!;
      if (/[*<>\{\}]/.test(candidate)) continue;
      if (!fs.existsSync(path.join(rootDir, candidate))) {
        brokenCodePaths.push(`${relDoc} -> ${candidate}`);
      }
    }
  }

  assert.deepEqual(brokenLinks, [], "Broken relative markdown links in control-plane docs");
  assert.deepEqual(brokenCodePaths, [], "Non-existent backticked file paths in control-plane docs");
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
    if (/<input\b[^>]*\btype\s*=\s*["'](?:checkbox|radio|range|color)["']/.test(clean)) {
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
