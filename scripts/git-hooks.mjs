import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SANCTIONED_RATCHET_NAMES = new Set([
  "KNOWN_UNMAPPED_RUST_ERROR_CODES",
  "KNOWN_MISSING_I18N_CALLS",
  "KNOWN_LEGACY_NATIVE_SELECT_FILES",
  "KNOWN_LEGACY_NATIVE_INPUT_FILES",
  "KNOWN_LEGACY_NATIVE_OVERLAY_FILES",
  "KNOWN_LEGACY_WINDOW_DIALOG_FILES",
  "KNOWN_LEGACY_PALETTE_COLORS",
  "KNOWN_LEGACY_EXPLICIT_ANY_FILES",
  "KNOWN_LEGACY_LOCALE_BRANCH_FILES"
]);

const COMMIT_SUBJECT_PATTERN =
  /^(?:feat|fix|docs|chore|refactor|test)\([a-z0-9][a-z0-9._/-]*(?:,\s*[a-z0-9][a-z0-9._/-]*)*\)!?:\s+\S/;
const GIT_SCISSORS_LINE_PATTERN = /^# -+ >8 -+\r?$/m;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "packageManager",
  "pnpm"
];

const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:\\])\/\/[^\n]*/gm, "$1 ");

export const extractRatchetSets = (sourceText) => {
  const out = new Map();
  if (typeof sourceText !== "string") return out;

  const setDeclPattern =
    /(?:^|\n)[ \t]*const\s+(KNOWN_[A-Z0-9_]+)\s*=\s*new\s+Set(?:<[^>]*>)?\(\s*\[([\s\S]*?)\]\s*\)/g;
  for (const match of sourceText.matchAll(setDeclPattern)) {
    const name = match[1];
    const body = stripComments(match[2] ?? "");
    const items = new Set();
    for (const strMatch of body.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g)) {
      const val = strMatch[1] ?? strMatch[2] ?? "";
      items.add(val);
    }
    out.set(name, items);
  }
  return out;
};

export const findRatchetExpansion = (beforeText, afterText) => {
  const beforeMap = extractRatchetSets(beforeText);
  const afterMap = extractRatchetSets(afterText);

  for (const [name, afterItems] of afterMap) {
    if (beforeMap.has(name)) {
      const beforeItems = beforeMap.get(name);
      const addedItems = [...afterItems].filter((item) => !beforeItems.has(item));
      if (addedItems.length > 0) {
        return { setName: name, addedItems };
      }
    } else if (afterItems.size > 0 && !SANCTIONED_RATCHET_NAMES.has(name)) {
      return { setName: name, addedItems: [...afterItems] };
    }
  }
  return null;
};

export const validateCommitMessage = (rawMessage) => {
  const raw = String(rawMessage ?? "");
  const scissorsMatch = GIT_SCISSORS_LINE_PATTERN.exec(raw);
  const messageAboveScissors = scissorsMatch ? raw.slice(0, scissorsMatch.index) : raw;
  const lines = messageAboveScissors
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  const subject = lines[0] ?? "";
  if (!subject) {
    return { ok: false, reason: "Commit message subject cannot be empty." };
  }
  if (/^(?:Merge\b|Revert\s+"|Reapply\s+")/.test(subject)) {
    return { ok: true, reason: "" };
  }
  if (!COMMIT_SUBJECT_PATTERN.test(subject)) {
    return {
      ok: false,
      reason:
        'Commit subject must match "type(scope): summary" with type in feat|fix|docs|chore|refactor|test (e.g. "fix(compiler): clamp 0s button seek target").'
    };
  }
  return { ok: true, reason: "" };
};

const hasDependencyFieldDiff = (beforeJsonText, afterJsonText) => {
  try {
    const beforePkg = JSON.parse(beforeJsonText);
    const afterPkg = JSON.parse(afterJsonText);
    return DEPENDENCY_FIELDS.some(
      (field) => JSON.stringify(beforePkg?.[field] ?? null) !== JSON.stringify(afterPkg?.[field] ?? null)
    );
  } catch {
    return true;
  }
};

export const validateStagedChanges = ({
  stagedFiles,
  deletedFiles = [],
  stagedPackageJson = null,
  headPackageJson = null,
  stagedGuardsContent = null,
  headGuardsContent = null,
  whitespaceCheckOk = true,
  whitespaceOutput = ""
}) => {
  const errors = [];
  const warnings = [];
  const normalized = (stagedFiles ?? []).map((file) => String(file).replace(/\\/g, "/"));
  const deletedSet = new Set((deletedFiles ?? []).map((file) => String(file).replace(/\\/g, "/")));

  if (normalized.includes("public/bas.js")) {
    errors.push("`public/bas.js` is strictly read-only and must never be modified or staged.");
  }

  if (deletedSet.has("pnpm-lock.yaml")) {
    errors.push("`pnpm-lock.yaml` must never be deleted.");
  }

  const forbiddenArtifacts = normalized.filter(
    (rel) =>
      !deletedSet.has(rel) &&
      (/^(?:dist|src-tauri\/target|node_modules|\.changeset)\//.test(rel) ||
        rel === ".changeset" ||
        /(?:^|\/)\.env(?:\.(?!example$).+)?$/.test(rel) ||
        (!rel.startsWith("tests/fixtures/") &&
          /\.(?:mp3|wav|flac|ogg|aac|m4a|opus|mp4|mkv|mov|webm|avi)$/i.test(rel)))
  );
  if (forbiddenArtifacts.length > 0) {
    errors.push(`Forbidden generated artifacts, user media, or secret files staged: ${forbiddenArtifacts.join(", ")}`);
  }

  const hasUpdatedLockfile = normalized.includes("pnpm-lock.yaml") && !deletedSet.has("pnpm-lock.yaml");
  if (
    normalized.includes("package.json") &&
    !deletedSet.has("package.json") &&
    !hasUpdatedLockfile &&
    typeof stagedPackageJson === "string" &&
    hasDependencyFieldDiff(typeof headPackageJson === "string" ? headPackageJson : "{}", stagedPackageJson)
  ) {
    errors.push("`package.json` dependency fields changed without staging an updated `pnpm-lock.yaml`.");
  }

  if (
    normalized.includes("tests/agent-guards.test.ts") &&
    typeof headGuardsContent === "string" &&
    typeof stagedGuardsContent === "string"
  ) {
    const expansion = findRatchetExpansion(headGuardsContent, stagedGuardsContent);
    if (expansion) {
      errors.push(
        `Ratchet allowlist \`${expansion.setName}\` in \`tests/agent-guards.test.ts\` expanded (${expansion.addedItems.join(", ")}); KNOWN_* allowlists may only shrink.`
      );
    }
  }

  if (!whitespaceCheckOk) {
    errors.push(`\`git diff --cached --check\` reported whitespace or conflict marker errors:\n${whitespaceOutput}`.trim());
  }

  const touchesSubsystemCode = normalized.some((rel) =>
    /^(?:src\/(?:core|stores|services\/storage|effects)\/|src-tauri\/src\/)/.test(rel)
  );
  const touchesSubsystemDocs = normalized.some((rel) => /^docs\/subsystems\/[^/]+\.md$/.test(rel));
  if (touchesSubsystemCode && !touchesSubsystemDocs) {
    warnings.push(
      "[hint] Core/store/storage/effects/Tauri files are staged without `docs/subsystems/*.md` updates; confirm no external contracts, schemas, state transitions, or error semantics changed."
    );
  }

  return { ok: errors.length === 0, errors, warnings };
};

const runGitText = (args, cwd) => {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      })
    };
  } catch (error) {
    const stdout = typeof error?.stdout === "string" ? error.stdout : "";
    const stderr = typeof error?.stderr === "string" ? error.stderr : "";
    return { ok: false, stdout: `${stdout}\n${stderr}`.trim() };
  }
};

const readGitObject = (spec, cwd) => {
  const res = runGitText(["show", spec], cwd);
  return res.ok ? res.stdout : null;
};

const resolveHookRepoRoot = () => {
  const top = runGitText(["rev-parse", "--show-toplevel"], process.cwd());
  return top.ok && top.stdout.trim() ? top.stdout.trim() : path.resolve(import.meta.dirname, "..");
};

const runPreCommitCli = (cwd) => {
  const staged = runGitText(["-c", "core.quotepath=false", "diff", "--cached", "--name-only", "-z"], cwd);
  if (!staged.ok) return 0;
  const stagedFiles = staged.stdout.split("\0").filter(Boolean);
  if (stagedFiles.length === 0) return 0;

  const deletedRes = runGitText(
    ["-c", "core.quotepath=false", "diff", "--cached", "--name-only", "--diff-filter=D", "-z"],
    cwd
  );
  const deletedFiles = deletedRes.ok ? deletedRes.stdout.split("\0").filter(Boolean) : [];

  const stagedPackageJson = stagedFiles.includes("package.json") ? readGitObject(":package.json", cwd) : null;
  const headPackageJson = stagedFiles.includes("package.json") ? readGitObject("HEAD:package.json", cwd) : null;

  const stagedGuardsContent = stagedFiles.includes("tests/agent-guards.test.ts")
    ? readGitObject(":tests/agent-guards.test.ts", cwd)
    : null;
  const headGuardsContent = stagedFiles.includes("tests/agent-guards.test.ts")
    ? readGitObject("HEAD:tests/agent-guards.test.ts", cwd)
    : null;

  const whitespace = runGitText(["diff", "--cached", "--check"], cwd);

  const result = validateStagedChanges({
    stagedFiles,
    deletedFiles,
    stagedPackageJson,
    headPackageJson,
    stagedGuardsContent,
    headGuardsContent,
    whitespaceCheckOk: whitespace.ok,
    whitespaceOutput: whitespace.stdout
  });

  for (const warning of result.warnings) {
    process.stderr.write(`${warning}\n`);
  }
  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`[pre-commit] ${err}\n`);
    }
    return 1;
  }
  return 0;
};

const runCommitMsgCli = (msgFilePath) => {
  if (!msgFilePath || !fs.existsSync(msgFilePath)) return 0;
  const raw = fs.readFileSync(msgFilePath, "utf8");
  const result = validateCommitMessage(raw);
  if (!result.ok) {
    process.stderr.write(`[commit-msg] ${result.reason}\n`);
    return 1;
  }
  return 0;
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const hookName = process.argv[2];
  if (hookName === "pre-commit") {
    process.exit(runPreCommitCli(resolveHookRepoRoot()));
  } else if (hookName === "commit-msg") {
    process.exit(runCommitMsgCli(process.argv[3]));
  }
}
