import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");

if (fs.existsSync(path.join(rootDir, ".git")) && fs.existsSync(path.join(rootDir, ".githooks"))) {
  try {
    execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
      cwd: rootDir,
      stdio: "ignore"
    });
  } catch {
    // Skip quietly in archive/sandbox environments where git config cannot write.
  }
}
