import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");

const hooksDir = path.join(rootDir, ".githooks");

if (fs.existsSync(path.join(rootDir, ".git")) && fs.existsSync(hooksDir)) {
  for (const hookName of ["pre-commit", "commit-msg"]) {
    const hookFile = path.join(hooksDir, hookName);
    if (fs.existsSync(hookFile)) {
      try {
        fs.chmodSync(hookFile, 0o755);
      } catch {
        // Ignore chmod errors on filesystems without POSIX mode bits.
      }
    }
  }
  try {
    execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
      cwd: rootDir,
      stdio: "ignore"
    });
  } catch {
    // Skip quietly in archive/sandbox environments where git config cannot write.
  }
}
