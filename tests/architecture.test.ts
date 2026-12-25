import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const srcDir = path.join(import.meta.dirname, "../src");
const coreDir = path.join(srcDir, "core");
const typesDir = path.join(srcDir, "types");
const effectsDir = path.join(srcDir, "effects");
const effectsRegistryFile = path.join(effectsDir, "registry.ts");
const storesDir = path.join(srcDir, "stores");
const componentsDir = path.join(srcDir, "components");
const viewsDir = path.join(srcDir, "views");

const listFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : /\.(ts|vue)$/.test(entry.name) ? [full] : [];
  });

/** 提取 .vue 单文件组件中的所有 <script> 块，非 .vue 文件原样返回。 */
const scriptBlocksOf = (file: string, sourceText: string): string[] => {
  if (!file.endsWith(".vue")) return [sourceText];
  const blocks: string[] = [];
  for (const match of sourceText.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    blocks.push(match[1] ?? "");
  }
  return blocks;
};

/** 使用 TypeScript AST 提取源码中的所有静态导入（含副作用导入）、重新导出、动态 import() 与 import 类型。 */
const importsOfSource = (sourceText: string, fileName = "module.ts"): string[] => {
  const specifiers: string[] = [];
  for (const block of scriptBlocksOf(fileName, sourceText)) {
    const sourceFile = ts.createSourceFile(
      fileName.endsWith(".vue") ? `${fileName}.ts` : fileName,
      block,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );

    const visit = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (ts.isStringLiteralLike(node.moduleSpecifier)) {
          specifiers.push(node.moduleSpecifier.text);
        }
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const firstArg = node.arguments[0];
        if (firstArg && ts.isStringLiteralLike(firstArg)) {
          specifiers.push(firstArg.text);
        }
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        specifiers.push(node.argument.literal.text);
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }
  return specifiers;
};

const relative = (file: string) => path.relative(srcDir, file).split(path.sep).join("/");

const isWithinDir = (target: string, dir: string): boolean => {
  const rel = path.relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const resolveImportTarget = (fromFile: string, specifier: string): string | null => {
  if (specifier.startsWith("@/")) return path.resolve(srcDir, specifier.slice(2));
  if (specifier.startsWith(".")) return path.resolve(path.dirname(fromFile), specifier);
  return null;
};

const isAllowedImport = (
  fromFile: string,
  specifier: string,
  allowedDirs: readonly string[],
  forbiddenTargets: readonly string[] = []
): boolean => {
  const resolved = resolveImportTarget(fromFile, specifier);
  if (!resolved) return false;
  const normalized = resolved.replace(/\.ts$/, "");
  if (forbiddenTargets.some((target) => target.replace(/\.ts$/, "") === normalized)) return false;
  return allowedDirs.some((dir) => isWithinDir(resolved, dir));
};

const scanSourceViolations = (
  fromFile: string,
  sourceText: string,
  allowedDirs: readonly string[],
  forbiddenTargets: readonly string[] = []
): string[] =>
  importsOfSource(sourceText, fromFile)
    .filter((specifier) => !isAllowedImport(fromFile, specifier, allowedDirs, forbiddenTargets))
    .map((specifier) => `${relative(fromFile)} -> ${specifier}`);

// core 是纯 TypeScript 领域层：严格只依赖 src/core 与 src/types，不得碰 Vue/Pinia/i18n/store/src/effects/浏览器或 Tauri。
test("src/core only depends on src/core and src/types", () => {
  const violations = listFiles(coreDir).flatMap((file) =>
    scanSourceViolations(file, fs.readFileSync(file, "utf8"), [coreDir, typesDir])
  );
  assert.deepEqual(violations, []);
});

test("pure src/effects modules only depend on src/core, src/types, and pure src/effects", () => {
  const pureEffectFiles = listFiles(effectsDir).filter((file) => file !== effectsRegistryFile);
  const violations = pureEffectFiles.flatMap((file) =>
    scanSourceViolations(file, fs.readFileSync(file, "utf8"), [coreDir, typesDir, effectsDir], [effectsRegistryFile])
  );
  assert.deepEqual(violations, []);
});

test("src/core and pure src/effects do not touch browser globals", () => {
  const pureEffectFiles = listFiles(effectsDir).filter((file) => file !== effectsRegistryFile);
  const violations = [...listFiles(coreDir), ...pureEffectFiles].filter((file) =>
    /\b(window|document|localStorage|navigator)\./.test(fs.readFileSync(file, "utf8"))
  );
  assert.deepEqual(violations.map(relative), []);
});

const findRuntimeDeclarationsInTypeModule = (sourceText: string, fileName = "types.ts"): string[] => {
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: string[] = [];
  for (const stmt of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) continue;
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (!clause) {
        violations.push("side-effect import");
        continue;
      }
      if (clause.isTypeOnly) continue;
      const bindings = clause.namedBindings;
      const allNamedTypeOnly =
        !clause.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((el) => el.isTypeOnly);
      if (!allNamedTypeOnly) {
        violations.push("non-type import");
      }
      continue;
    }
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      const clause = stmt.exportClause;
      const allNamedTypeOnly =
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((el) => el.isTypeOnly);
      if (!allNamedTypeOnly) {
        violations.push("non-type export");
      }
      continue;
    }
    violations.push(
      ts.isVariableStatement(stmt)
        ? "VariableStatement"
        : ts.isFunctionDeclaration(stmt)
          ? "FunctionDeclaration"
          : ts.isClassDeclaration(stmt)
            ? "ClassDeclaration"
            : ts.isEnumDeclaration(stmt)
              ? "EnumDeclaration"
              : ts.SyntaxKind[stmt.kind]
    );
  }
  return violations;
};

const findEnumDeclarations = (sourceText: string, fileName = "module.ts"): string[] => {
  const found: string[] = [];
  for (const block of scriptBlocksOf(fileName, sourceText)) {
    const sourceFile = ts.createSourceFile(
      fileName.endsWith(".vue") ? `${fileName}.ts` : fileName,
      block,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    const visit = (node: ts.Node) => {
      if (ts.isEnumDeclaration(node)) {
        found.push(node.name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return found;
};

const findNonSetupDefineStoreCalls = (sourceText: string, fileName = "store.ts"): string[] => {
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "defineStore"
    ) {
      const setupArg = node.arguments[1];
      const isSetupFn =
        Boolean(setupArg) && (ts.isArrowFunction(setupArg!) || ts.isFunctionExpression(setupArg!));
      if (!isSetupFn) {
        const idArg = node.arguments[0];
        const storeName = idArg && ts.isStringLiteralLike(idArg) ? idArg.text : "<anonymous>";
        violations.push(storeName);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
};

test("src/types stays type-only without runtime declarations or value imports", () => {
  const importViolations = listFiles(typesDir).flatMap((file) =>
    scanSourceViolations(file, fs.readFileSync(file, "utf8"), [typesDir])
  );
  assert.deepEqual(importViolations, []);

  const runtimeViolations = listFiles(typesDir).flatMap((file) =>
    findRuntimeDeclarationsInTypeModule(fs.readFileSync(file, "utf8"), file).map(
      (kind) => `${relative(file)} -> ${kind}`
    )
  );
  assert.deepEqual(runtimeViolations, []);
});

test("src/effects/registry.ts only depends on vue, src/core, src/types, and pure src/effects", () => {
  const specifiers = importsOfSource(fs.readFileSync(effectsRegistryFile, "utf8"), effectsRegistryFile);
  const violations = specifiers
    .filter(
      (specifier) =>
        specifier !== "vue" &&
        !isAllowedImport(effectsRegistryFile, specifier, [coreDir, typesDir, effectsDir], [effectsRegistryFile])
    )
    .map((specifier) => `${relative(effectsRegistryFile)} -> ${specifier}`);
  assert.deepEqual(violations, []);
});

test("only explicit desktop boundary files import @tauri-apps/*", () => {
  const allowedDesktopImporters = new Set([
    "components/editor/EditorLayout.vue",
    "components/editor/WindowControls.vue",
    "composables/useTitleBarDrag.ts",
    "services/storage/desktopProjectFile.ts",
    "services/storage/projectAssets.ts",
    "services/storage/projectStorage.ts",
    "utils/desktop.ts"
  ]);
  const actualImporters = new Set<string>();
  const violations: string[] = [];

  for (const file of listFiles(srcDir)) {
    const rel = relative(file);
    const tauriImports = importsOfSource(fs.readFileSync(file, "utf8"), file).filter((specifier) =>
      specifier.startsWith("@tauri-apps/")
    );
    if (tauriImports.length === 0) continue;
    actualImporters.add(rel);
    if (!allowedDesktopImporters.has(rel)) {
      violations.push(...tauriImports.map((specifier) => `${rel} -> ${specifier}`));
    }
  }

  assert.deepEqual(violations, []);
  const staleAllowlist = [...allowedDesktopImporters].filter((rel) => !actualImporters.has(rel));
  assert.deepEqual(
    staleAllowlist,
    [],
    "Remove files that no longer import @tauri-apps/* from allowedDesktopImporters"
  );
});

test("src/ avoids TypeScript enum declarations in favor of union literals or as const", () => {
  const violations = listFiles(srcDir).flatMap((file) =>
    findEnumDeclarations(fs.readFileSync(file, "utf8"), file).map(
      (enumName) => `${relative(file)} -> enum ${enumName}`
    )
  );
  assert.deepEqual(violations, []);
});

test("Pinia stores under src/stores/ use setup-store syntax instead of Options Store objects", () => {
  const violations = listFiles(storesDir).flatMap((file) =>
    findNonSetupDefineStoreCalls(fs.readFileSync(file, "utf8"), file).map(
      (storeId) => `${relative(file)} -> defineStore("${storeId}", { ... })`
    )
  );
  assert.deepEqual(violations, []);
});

const stripSourceComments = (text: string): string =>
  text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/gm, "$1 ");

test("UI components and views do not directly access browser persistence or file-picker storage APIs", () => {
  const directStoragePattern =
    /\b(?:localStorage|indexedDB)\s*\.|(?:window\.)?\b(?:showSaveFilePicker|showDirectoryPicker|showOpenFilePicker)\s*\(/;
  const uiFiles = [...listFiles(componentsDir), ...listFiles(viewsDir)];
  const violations = uiFiles
    .filter((file) => directStoragePattern.test(stripSourceComments(fs.readFileSync(file, "utf8"))))
    .map(relative);
  assert.deepEqual(
    violations,
    [],
    "UI components/views must route project persistence through src/services/storage/ (and locale via src/i18n/)"
  );
});

test("scanner catches side-effect imports, dynamic imports, relative escapes, enums, runtime types, and options stores", () => {
  const sampleCoreFile = path.join(coreDir, "compiler.ts");
  const sampleTypesFile = path.join(typesDir, "danmu.ts");

  const coreSource = [
    `import "./keyframes";`,
    `import type { AnyDanmu } from "../types/danmu";`,
    `import { applyOpacityLimits } from "@/core/effects";`,
    `import "@/effects/registry";`,
    `import "../stores/danmu";`,
    `import "@/i18n";`,
    `export * from "../utils/bas";`,
    `const lazy = () => import("../stores/timeline");`,
    `type External = import("vue").Ref<number>;`
  ].join("\n");

  assert.deepEqual(
    scanSourceViolations(sampleCoreFile, coreSource, [coreDir, typesDir]),
    [
      "core/compiler.ts -> @/effects/registry",
      "core/compiler.ts -> ../stores/danmu",
      "core/compiler.ts -> @/i18n",
      "core/compiler.ts -> ../utils/bas",
      "core/compiler.ts -> ../stores/timeline",
      "core/compiler.ts -> vue"
    ]
  );

  const typesSource = [`import type { TimelineTrack } from "./timeline";`, `import "../core/compiler";`].join("\n");
  assert.deepEqual(scanSourceViolations(sampleTypesFile, typesSource, [typesDir]), [
    "types/danmu.ts -> ../core/compiler"
  ]);

  assert.deepEqual(
    findRuntimeDeclarationsInTypeModule(
      `import { foo } from "./danmu";\nexport const X = 1;\nexport enum Kind { A }\nexport type Ok = string;\n`
    ),
    ["non-type import", "VariableStatement", "EnumDeclaration"]
  );
  assert.deepEqual(findEnumDeclarations(`<script setup lang="ts">\nenum Mode { Fast }\n</script>`, "Demo.vue"), [
    "Mode"
  ]);
  assert.deepEqual(
    findNonSetupDefineStoreCalls(
      `export const useBad = defineStore("bad", { state: () => ({}) });\nexport const useGood = defineStore("good", () => ({}));`
    ),
    ["bad"]
  );
});
