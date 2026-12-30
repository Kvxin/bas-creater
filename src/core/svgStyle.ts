import { parseSvgAlpha, parseSvgColor } from "./svgPath";

/** Only read the source tree for selector matching. Inheritance can come from a different <use> instance. */
interface StyleNode {
  localName: string;
  getAttribute(name: string): string | null;
  parentElement: StyleNode | null;
}

const properties = [
  "color", "fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "visibility", "display", "opacity"
] as const;
type Property = typeof properties[number];
type Declaration = { key: Property; value: string; important: boolean };
type Specificity = readonly [inline: number, ids: number, classes: number, tags: number];
type Compound = { tag?: string; ids: string[]; classes: string[]; direct: boolean };
type Rule = { selector: Compound[]; specificity: Specificity; declarations: Declaration[] };

// A quoted font name or URL can contain a literal /* followed by more rules.
const stripComments = (css: string) => css.replace(
  /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?(?:\*\/|$)/g,
  token => token.startsWith("/*") ? "" : token
);

// Skip quoted delimiters, functions and whole nested blocks, including unsupported at-rules.
function* sections(text: string) {
  let start = 0;
  let open = -1;
  let depth = 0;
  let parentheses = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") { i++; continue; }
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") parentheses++;
    else if (c === ")" && parentheses) parentheses--;
    else if (parentheses) continue;
    else if (c === "{") {
      if (depth++ === 0) open = i;
    } else if (c === "}" && depth) {
      if (--depth === 0) {
        yield { head: text.slice(start, open).trim(), body: text.slice(open + 1, i) };
        start = i + 1;
      }
    } else if (c === ";" && !depth) {
      yield { head: text.slice(start, i).trim() };
      start = i + 1;
    }
  }
  if (!depth && !quote && !parentheses && start < text.length) yield { head: text.slice(start).trim() };
}

const declarations = (css: string): Declaration[] => {
  const result: Declaration[] = [];
  for (const { head, body } of sections(css)) {
    const colon = head.indexOf(":");
    if (body !== undefined || colon < 1) continue;
    const key = head.slice(0, colon).trim().toLowerCase();
    const property = properties.find(p => p === key);
    if (!property) continue;
    const raw = head.slice(colon + 1).trim();
    const value = raw.replace(/!\s*important$/i, "").trim();
    if (value) result.push({ key: property, value, important: value !== raw });
  }
  return result;
};

const parseSelector = (text: string) => {
  const selector: Compound[] = [];
  let direct = false;
  let ids = 0, classes = 0, tags = 0;
  for (const part of text.replace(/>/g, " > ").trim().split(/\s+/)) {
    if (part === ">") {
      if (!selector.length || direct) return null;
      direct = true;
      continue;
    }
    if (!part || !/^(?:\*|[\w-]+)?(?:[.#][\w\u0080-\uffff-]+)*$/.test(part)) return null;
    const tag = part.match(/^[\w-]+/)?.[0];
    const compound: Compound = { tag, ids: [], classes: [], direct };
    for (const [, prefix, name] of part.matchAll(/([.#])([^.#]+)/g)) {
      (prefix === "#" ? compound.ids : compound.classes).push(name!);
    }
    ids += compound.ids.length;
    classes += compound.classes.length;
    if (tag) tags++;
    selector.push(compound);
    direct = false;
  }
  return direct ? null : { selector, specificity: [0, ids, classes, tags] as const };
};

export const parseSvgStyleSheets = (sheets: readonly string[]): Rule[] => {
  const rules: Rule[] = [];
  for (const text of sheets) {
    for (const { head, body } of sections(stripComments(text))) {
      if (!body || head.startsWith("@")) continue;
      const values = declarations(body);
      if (!values.length) continue;
      for (const part of head.split(",")) {
        const parsed = parseSelector(part);
        if (parsed) rules.push({ ...parsed, declarations: values });
      }
    }
  }
  return rules;
};

const matches = (node: StyleNode, part: Compound) => {
  if (part.tag && part.tag !== node.localName) return false;
  if (part.ids.some(id => id !== node.getAttribute("id"))) return false;
  if (!part.classes.length) return true;
  const classes = node.getAttribute("class")?.split(/\s+/);
  return part.classes.every(name => classes?.includes(name));
};

// Match contiguous child chains as units. A nearer ancestor can fail a '>' constraint
// while an earlier one still matches (e.g. .outer > g path in several nested groups).
const matchesSelector = (node: StyleNode, parts: Compound[]) => {
  let candidate: StyleNode | null = node;
  let end = parts.length - 1;
  search: while (candidate) {
    let current: StyleNode | null = candidate;
    let i = end;
    while (current && matches(current, parts[i]!)) {
      if (i === 0) return true;
      current = current.parentElement;
      if (!parts[i]!.direct) {
        end = i - 1;
        candidate = current;
        continue search;
      }
      i--;
    }
    if (end === parts.length - 1) return false;
    candidate = candidate.parentElement;
  }
  return false;
};

type Values = Partial<Record<Property, string>>;
const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];

export const cascadeSvgStyle = (node: StyleNode, rules: readonly Rule[]): Values => {
  const values: Values = {};
  const winners = new Map<Property, { important: boolean; specificity: Specificity }>();
  for (const key of properties) {
    const attr = node.getAttribute(key)?.trim();
    if (attr) values[key] = attr;
  }
  const apply = (entries: Declaration[], specificity: Specificity) => {
    for (const { key, value, important } of entries) {
      const old = winners.get(key);
      if (old && (old.important !== important ? old.important : compare(old.specificity, specificity) > 0)) continue;
      winners.set(key, { important, specificity });
      values[key] = value;
    }
  };
  for (const rule of rules) {
    if (matchesSelector(node, rule.selector)) apply(rule.declarations, rule.specificity);
  }
  const inline = node.getAttribute("style");
  if (inline) apply(declarations(stripComments(inline)), [1, 0, 0, 0]);
  return values;
};

export interface SvgStyle {
  fill?: string;
  stroke?: string;
  fillOpacity?: string;
  strokeOpacity?: string;
  strokeWidth?: string;
  color?: string;
  visibility?: string;
  ownOpacity?: number;
  opacity?: string;
}

/** Inherited paints retain currentColor until the final shape is known. */
export const inheritSvgStyle = (parent: SvgStyle, values: Values): SvgStyle | null => {
  if (values.display?.toLowerCase() === "none") return null;
  const inherited = (key: Property, fallback?: string) => {
    const value = values[key];
    if (value?.toLowerCase() === "initial") return undefined;
    return !value || /^(inherit|unset)$/i.test(value) ? fallback : value;
  };
  const ownOpacity = values.opacity?.toLowerCase() === "inherit" ? parent.ownOpacity ?? 1 : parseSvgAlpha(values.opacity);
  const color = inherited("color", parent.color);
  return {
    color: color?.toLowerCase() === "currentcolor" ? parent.color : color,
    visibility: inherited("visibility", parent.visibility)?.toLowerCase(),
    fill: inherited("fill", parent.fill),
    stroke: inherited("stroke", parent.stroke),
    fillOpacity: inherited("fill-opacity", parent.fillOpacity),
    strokeOpacity: inherited("stroke-opacity", parent.strokeOpacity),
    strokeWidth: inherited("stroke-width", parent.strokeWidth),
    ownOpacity,
    opacity: String(ownOpacity * parseSvgAlpha(parent.opacity))
  };
};

export const resolveSvgPaint = (paint: string | undefined, color: string | undefined) =>
  parseSvgColor(paint)?.kind === "currentColor" ? color ?? "black" : paint;
