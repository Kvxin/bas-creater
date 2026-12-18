import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const BACKEND_PATH_PATTERN =
  /^(?:src-tauri\/|rust-toolchain\.toml$|\.github\/workflows\/ci\.yml$|scripts\/detect-ci-changes\.mjs$)/;
const ZERO_SHA_PATTERN = /^0+$/;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const readPackageVersion = (jsonText) => {
  if (typeof jsonText !== "string") return null;
  try {
    const parsed = JSON.parse(jsonText);
    if (typeof parsed?.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
    return null;
  } catch {
    return null;
  }
};

export const shouldRunBackendChecks = ({ changedFiles, basePackageVersion = null, headPackageVersion = null }) => {
  const normalized = changedFiles.map((file) => String(file).replace(/\\/g, "/"));
  const matched = normalized.find((file) => BACKEND_PATH_PATTERN.test(file));
  if (matched) {
    return { backend: true, reason: `matched backend path: ${matched}` };
  }

  // tauri.conf.json 通过 "version": "../package.json" 读取版本号；仅改 scripts/dependencies 无需触发 Rust 检查。
  if (normalized.includes("package.json")) {
    if (basePackageVersion === null || headPackageVersion === null || basePackageVersion !== headPackageVersion) {
      return {
        backend: true,
        reason: `package.json version changed or unreadable (${String(basePackageVersion)} -> ${String(headPackageVersion)})`
      };
    }
    return { backend: false, reason: "package.json changed without version change" };
  }

  return { backend: false, reason: "no backend-impacting files changed" };
};

const runGit = (args, cwd) => {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
};

export const detectBackendChanges = ({ eventName = "", prBaseSha = "", pushBeforeSha = "", cwd = process.cwd() } = {}) => {
  if (eventName === "workflow_dispatch") {
    return { backend: true, reason: "manual workflow_dispatch always runs backend checks" };
  }

  let baseSha = "";
  if (eventName === "pull_request") {
    // actions/checkout 默认检出 refs/pull/N/merge，HEAD^1 是合并瞬间目标分支尖端，
    // 直接对比 HEAD^1..HEAD 可避免 main 新增的无关 Rust 提交污染陈旧 PR 的变更集。
    if (runGit(["rev-parse", "--verify", "HEAD^2"], cwd).ok) {
      baseSha = runGit(["rev-parse", "HEAD^1"], cwd).stdout.trim();
    } else if (prBaseSha.trim() && runGit(["cat-file", "-e", `${prBaseSha.trim()}^{commit}`], cwd).ok) {
      baseSha = runGit(["merge-base", prBaseSha.trim(), "HEAD"], cwd).stdout.trim();
    }
  } else {
    baseSha = pushBeforeSha.trim();
  }

  if (!baseSha || ZERO_SHA_PATTERN.test(baseSha) || !runGit(["cat-file", "-e", `${baseSha}^{commit}`], cwd).ok) {
    return { backend: true, reason: "base commit unavailable; running backend checks as a safe fallback" };
  }

  const diff = runGit(["-c", "core.quotepath=false", "diff", "--name-only", "-z", baseSha, "HEAD"], cwd);
  if (!diff.ok) {
    return { backend: true, reason: "git diff failed; running backend checks as a safe fallback" };
  }

  const changedFiles = diff.stdout.split("\0").filter(Boolean);
  let basePackageVersion = null;
  let headPackageVersion = null;
  if (changedFiles.includes("package.json")) {
    const basePkg = runGit(["show", `${baseSha}:package.json`], cwd);
    const headPkg = runGit(["show", "HEAD:package.json"], cwd);
    basePackageVersion = basePkg.ok ? readPackageVersion(basePkg.stdout) : null;
    headPackageVersion = headPkg.ok ? readPackageVersion(headPkg.stdout) : null;
  }

  return {
    ...shouldRunBackendChecks({ changedFiles, basePackageVersion, headPackageVersion }),
    baseSha,
    changedFiles
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = detectBackendChanges({
    eventName: process.env.EVENT_NAME,
    prBaseSha: process.env.PR_BASE_SHA,
    pushBeforeSha: process.env.PUSH_BEFORE_SHA
  });
  console.log(`backend=${result.backend} (${result.reason})`);
  if (result.baseSha) {
    console.log(`Base commit: ${result.baseSha}`);
  }
  if (result.changedFiles) {
    console.log(`Changed files (${result.changedFiles.length}):`);
    for (const file of result.changedFiles) console.log(`  - ${file}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `backend=${result.backend}\n`, "utf8");
  }
}
