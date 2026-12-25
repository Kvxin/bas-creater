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

const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:\\])\/\/[^\n]*/gm, "$1 ");

export const extractRatchetSets = (sourceText) => {
  const out = new Map();
  if (typeof sourceText !== "string") return out;

  const setDeclPattern = /(?:^|\n)[ \t]*const\s+(KNOWN_[A-Z0-9_]+)\s*=\s*new\s+Set(?:<[^>]*>)?\(\s*\[([\s\S]*?)\]\s*\)/g;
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

const toPosixRel = (rawPath, projectDir) => {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) return "";
  const resolved = path.resolve(projectDir, rawPath.trim());
  return path.relative(projectDir, resolved).split(path.sep).join("/");
};

const simulateEditedText = (currentText, toolName, toolInput) => {
  if (toolName === "Write" && typeof toolInput?.content === "string") {
    return toolInput.content;
  }
  if (
    toolName === "Edit" &&
    typeof toolInput?.old_string === "string" &&
    typeof toolInput?.new_string === "string" &&
    currentText.includes(toolInput.old_string)
  ) {
    return currentText.replace(toolInput.old_string, toolInput.new_string);
  }
  if (toolName === "MultiEdit" && Array.isArray(toolInput?.edits)) {
    let next = currentText;
    for (const edit of toolInput.edits) {
      if (typeof edit?.old_string === "string" && typeof edit?.new_string === "string" && next.includes(edit.old_string)) {
        next = next.replace(edit.old_string, edit.new_string);
      }
    }
    return next;
  }
  return null;
};

const evaluateBashCommand = (rawCommand) => {
  const command = String(rawCommand ?? "").trim();
  if (!command) return { decision: "allow", reason: "" };

  // 1. Protect read-only public/bas.js against shell redirection, in-place edits, copy/move/delete, or script writes
  const mentionsBasJs = /(?:^|[\s"'=/])(?:public\/)?bas\.js(?:$|[\s"';&|)])/.test(command);
  if (mentionsBasJs) {
    const mutatesBasJs =
      />{1,2}\s*["']?(?:[^"'\s;|]*\/)?public\/bas\.js\b/.test(command) ||
      /\b(?:tee|cp|mv|rm|unlink|truncate|chmod|chown)\b[^\n;|&]*\bpublic\/bas\.js\b/.test(command) ||
      /\bdd\b[^\n;|&]*\bof=["']?(?:[^"'\s;|]*\/)?public\/bas\.js\b/.test(command) ||
      /\b(?:sed|perl)\b[^\n;|&]*\s-[A-Za-z]*i[A-Za-z]*\b[^\n;|&]*\bpublic\/bas\.js\b/.test(command) ||
      /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|unlinkSync|rmSync|copyFileSync|renameSync)\b[\s\S]*public\/bas\.js/.test(
        command
      ) ||
      /open\([^)]*public\/bas\.js[^)]*,\s*["'][wa+]/.test(command);
    if (mutatesBasJs) {
      return {
        decision: "deny",
        reason: "`public/bas.js` is a read-only external BAS runtime boundary and must never be modified."
      };
    }
  }

  // 2. Block indiscriminate working-tree discard commands
  if (
    /\bgit\s+reset\b[^\n;|&]*\s--hard\b/.test(command) ||
    /\bgit\s+clean\b[^\n;|&]*\s(?:-[A-Za-z]*f|--force)\b/.test(command) ||
    /\bgit\s+stash\s+clear\b/.test(command) ||
    /\bgit\s+checkout\s+(?:--\s+)?\.(?:\s|$|[;|&])/.test(command) ||
    /\bgit\s+restore\b(?![^\n;|&]*\s(?:--staged|-S)\b(?![^\n;|&]*\s(?:--worktree|-W)\b))[^\n;|&]*\s\.(?:\s|$|[;|&])/.test(
      command
    )
  ) {
    return {
      decision: "deny",
      reason: "Bulk discarding uncommitted workspace changes is forbidden; preserve existing user modifications."
    };
  }

  // 3. Protect pnpm-lock.yaml and frozen-lockfile integrity
  if (
    /\b(?:rm|unlink)\b[^\n;|&]*\bpnpm-lock\.yaml\b/.test(command) ||
    /\bgit\s+rm\b[^\n;|&]*\bpnpm-lock\.yaml\b/.test(command) ||
    /\bpnpm\b[^\n;|&]*\s--no-lockfile\b/.test(command)
  ) {
    return {
      decision: "deny",
      reason: "`pnpm-lock.yaml` must be preserved and kept in sync with `package.json`."
    };
  }

  // 4. Forbid Changesets creation and force-staging generated/secret artifacts
  if (
    /(?:^|[;&|\n])\s*(?:mkdir\b[^\n;|&]*\.changeset\b|(?:pnpm|npx|yarn|npm\s+exec)\s+changeset\b)/.test(command) ||
    /\bgit\s+add\b[^\n;|&]*\s(?:-f|--force)\b[^\n;|&]*\b(?:dist|src-tauri\/target|node_modules|\.changeset|\.env)\b/.test(
      command
    )
  ) {
    return {
      decision: "deny",
      reason: "Creating `.changeset/` or force-staging build/dependency/secret artifacts is forbidden."
    };
  }

  // 5. Conditional operations -> ask for explicit user approval instead of unconditional deny
  if (/\bUPDATE_GOLDEN\s*=\s*1\b/.test(command)) {
    return {
      decision: "ask",
      reason:
        "Refreshing golden snapshots (`UPDATE_GOLDEN=1`) updates compiler/BAS-import contracts. Confirm intentional behavior change and review `tests/fixtures/` diff line by line."
    };
  }

  const singleFileCheckoutDiscard = /\bgit\s+checkout\s+--\s+(?!\.(?:\s|$|[;|&]))\S+/.test(command);
  const singleFileRestoreDiscard =
    /\bgit\s+restore\b/.test(command) &&
    (!/\s(?:--staged|-S)\b/.test(command) || /\s(?:--worktree|-W)\b/.test(command));
  if (singleFileCheckoutDiscard || singleFileRestoreDiscard) {
    return {
      decision: "ask",
      reason: "Confirm before discarding uncommitted working-tree changes on target file(s)."
    };
  }

  return { decision: "allow", reason: "" };
};

export const evaluatePreToolUse = (payload, options = {}) => {
  const toolName = String(payload?.tool_name ?? "");
  const toolInput = payload?.tool_input ?? {};
  const projectDir = path.resolve(options.projectDir || process.env.CLAUDE_PROJECT_DIR || process.cwd());

  if (toolName === "Bash") {
    return evaluateBashCommand(toolInput.command);
  }

  if (toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit") {
    const rawTarget = toolInput.file_path ?? toolInput.path ?? "";
    const rel = toPosixRel(String(rawTarget), projectDir);

    if (rel === "public/bas.js") {
      return {
        decision: "deny",
        reason: "`public/bas.js` is a read-only external BAS runtime boundary and must never be modified."
      };
    }

    if (rel === ".changeset" || rel.startsWith(".changeset/")) {
      return {
        decision: "deny",
        reason: "This repository does not use Changesets; do not create `.changeset/` files."
      };
    }

    if (/^(?:.*\/)?\.env(?:\.(?!example$).+)?$/.test(rel)) {
      return {
        decision: "deny",
        reason: "Secret `.env` files must never be modified or committed."
      };
    }

    if (rel === "tests/agent-guards.test.ts") {
      const guardsDiskPath = path.join(projectDir, "tests", "agent-guards.test.ts");
      const beforeText =
        typeof options.currentGuardsText === "string"
          ? options.currentGuardsText
          : fs.existsSync(guardsDiskPath)
            ? fs.readFileSync(guardsDiskPath, "utf8")
            : "";
      if (beforeText) {
        const afterText = simulateEditedText(beforeText, toolName, toolInput);
        if (afterText) {
          const expansion = findRatchetExpansion(beforeText, afterText);
          if (expansion) {
            return {
              decision: "deny",
              reason: `Ratchet allowlist \`${expansion.setName}\` in \`tests/agent-guards.test.ts\` may only shrink, never expand (attempted to add: ${expansion.addedItems.join(", ")}).`
            };
          }
        }
      }
    }
  }

  return { decision: "allow", reason: "" };
};

export const runCli = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return;

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }

  const result = evaluatePreToolUse(payload, {
    projectDir: process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd()
  });
  if (result.decision === "deny" || result.decision === "ask") {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: result.decision,
          permissionDecisionReason: result.reason
        }
      }) + "\n"
    );
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runCli();
}
