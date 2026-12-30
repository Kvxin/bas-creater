import type { DanmuType } from "@/types/danmu";

export type BasExportFormat = "readable" | "compact";

/** Values are already escaped BAS literals. Never parse or substitute inside user strings. */
export interface BasDefinition {
  type: DanmuType;
  name: string;
  fields: Record<string, string>;
}

export const serializeBasDefinition = ({ type, name, fields }: BasDefinition, format: BasExportFormat) => {
  const entries = Object.entries(fields);
  if (format === "compact") {
    return `def ${type} ${name}{${entries.map(([key, value]) => `${key}=${value}`).join(" ")}}\n`;
  }
  return `def ${type} ${name} {\n${entries.map(([key, value]) => `    ${key} = ${value}\n`).join("")}}\n`;
};

// Only fill omissions with exact runtime defaults. In particular, a missing parent,
// target or viewport dimension cannot be represented by an empty argument.
const implicitValues = new Map([
  ["alpha", "1"],
  ["x", "0"],
  ["y", "0"],
  ["scale", "1"],
  ["zIndex", "0"]
]);
const instanceFields = new Set(["content", "text", "duration", "target", "parent"]);

const clusterKey = ({ type, fields }: BasDefinition, matchStyle: boolean) => {
  const keys = Object.keys(fields).filter(key => !implicitValues.has(key));
  const signature = keys.map(key => {
    const anchor = type === "path" ? key === "d" || key === "viewBox" : matchStyle && !instanceFields.has(key);
    return anchor ? [key, fields[key]] : [key];
  });
  return JSON.stringify([type, signature]);
};

interface Parameter {
  name: string;
  fallback: string;
  values: string[];
}

const argumentsFor = (params: Parameter[], index: number, equals: string) => {
  const positional: string[] = [];
  const named: string[] = [];
  let last = 0;
  for (const { name, fallback, values } of params) {
    const value = values[index]!;
    positional.push(value);
    if (value !== fallback) {
      last = positional.length;
      named.push(`${name}${equals}${value}`);
    }
  }
  const prefix = positional.slice(0, last).join(",");
  const sparse = named.join(",");
  return prefix.length <= sparse.length ? prefix : sparse;
};

const buildTemplate = (members: BasDefinition[], name: string, format: BasExportFormat) => {
  const equals = format === "compact" ? "=" : " = ";
  const params: Parameter[] = [];
  const fields: Record<string, string> = {};
  const keys = new Set(members.flatMap(member => Object.keys(member.fields)));
  for (const key of keys) {
    const counts = new Map<string, number>();
    const values = members.map(member => {
      const literal = member.fields[key] ?? implicitValues.get(key)!;
      // Only target has structural newlines. String literals retain their escapes.
      const value = key === "target" ? literal.replace(/\n +/g, " ") : literal;
      counts.set(value, (counts.get(value) ?? 0) + 1);
      return value;
    });
    if (counts.size === 1) {
      fields[key] = values[0]!;
      continue;
    }
    let fallback = values[0]!;
    for (const [value, count] of counts) {
      if (count > counts.get(fallback)!) fallback = value;
    }
    const param = `p${params.length}`;
    fields[key] = param;
    params.push({ name: param, fallback, values });
  }
  const defaults = params.map(param => `${param.name}${equals}${param.fallback}`).join(",");
  const declaration = serializeBasDefinition({ type: members[0]!.type, name: `${name}(${defaults})`, fields }, format);
  const calls = members.map((member, i) => `let ${member.name}${equals}${name}(${argumentsFor(params, i, equals)})\n`);
  return { declaration, calls };
};

/** Keep the instance order intact: bas.js uses registration order when drawing. */
export const planBasTemplates = (definitions: BasDefinition[], format: BasExportFormat) => {
  const reserved = new Set(definitions.map(definition => definition.name));
  const declarations: string[] = [];
  const calls = new Map<BasDefinition, string>();
  const declarationShares = new Map<BasDefinition, number>();
  let next = 0;
  // Prefer exact shared styles, then consider remaining compatible text/button styles.
  for (const matchStyle of [true, false]) {
    const clusters = new Map<string, BasDefinition[]>();
    for (const definition of definitions) {
      if (calls.has(definition) || (!matchStyle && definition.type === "path")) continue;
      const key = clusterKey(definition, matchStyle);
      const group = clusters.get(key);
      if (group) group.push(definition);
      else clusters.set(key, [definition]);
    }
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      while (reserved.has(`tpl_${next}`)) next++;
      const template = buildTemplate(members, `tpl_${next}`, format);
      const saved = members.reduce(
        (sum, member, i) => sum + serializeBasDefinition(member, format).length - template.calls[i]!.length,
        -template.declaration.length
      );
      if (saved < 32) continue;
      next++;
      declarations.push(template.declaration);
      // Keep diagnostics on the instance lines. Divide only this template's cost among its users.
      const share = Math.floor(template.declaration.length / members.length);
      const remainder = template.declaration.length % members.length;
      members.forEach((member, i) => {
        calls.set(member, template.calls[i]!);
        declarationShares.set(member, share + Number(i < remainder));
      });
    }
  }
  return { header: declarations.join(""), calls, declarationShares };
};
