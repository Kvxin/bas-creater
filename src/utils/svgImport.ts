import type { CoordinateReferenceSize } from "@/core/coordinates";
import { cascadeSvgStyle, inheritSvgStyle, parseSvgStyleSheets, resolveSvgPaint, type SvgStyle } from "@/core/svgStyle";
import {
  composeSvgTransforms,
  IDENTITY_SVG_TRANSFORM,
  isSvgTransformMatrixInvertible,
  MAX_SVG_IMPORT_PATHS,
  normalizeSvgImportElements,
  parseViewBox,
  parseSvgTransform,
  type RawSvgShapeDescriptor,
  type SvgImportResult,
  type SvgImportWarning,
  type SvgTransformMatrix
} from "@/core/svgPath";

const SHAPE_TAGS = new Set<RawSvgShapeDescriptor["tag"]>([
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon"
]);

const CONTAINER_TAGS = new Set(["svg", "g", "a"]);

const IGNORED_META_TAGS = new Set(["defs", "metadata", "title", "desc", "style", "namedview"]);

const UNSUPPORTED_VISUAL_TAGS = new Set([
  "filter",
  "lineargradient",
  "radialgradient",
  "pattern",
  "image",
  "text",
  "tspan",
  "mask",
  "clippath",
  "foreignobject"
]);

const MAX_REFERENCE_DEPTH = 16;
// Empty and hidden subtrees can also fan out exponentially without reaching the path limit.
const MAX_INSTANCE_NODES = MAX_SVG_IMPORT_PATHS * 64;

const parseLengthNumber = (raw: string | null): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return undefined;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : undefined;
};

const lengthInUnits = (raw: string | null, extent: number, fallback: number) => {
  const value = Number.parseFloat(raw ?? "");
  if (!Number.isFinite(value)) return fallback;
  return raw?.trim().endsWith("%") ? extent * value / 100 : value;
};

const usePlacement = (use: Element, target: Element, viewport: CoordinateReferenceSize) => {
  const x = lengthInUnits(use.getAttribute("x"), viewport.width, 0);
  const y = lengthInUnits(use.getAttribute("y"), viewport.height, 0);
  const translate = { ...IDENTITY_SVG_TRANSFORM, e: x, f: y };
  if (target.localName.toLowerCase() !== "symbol") return { transform: translate, viewport };
  const vb = parseViewBox(target.getAttribute("viewBox") ?? undefined);
  const width = lengthInUnits(use.getAttribute("width") ?? target.getAttribute("width"), viewport.width, viewport.width);
  const height = lengthInUnits(use.getAttribute("height") ?? target.getAttribute("height"), viewport.height, viewport.height);
  if (width <= 0 || height <= 0) return null;
  if (!vb) return { transform: translate, viewport: { width, height } };
  const [left, top, w, h] = vb;
  const scale = Math.min(width / w, height / h);
  return {
    transform: { a: scale, b: 0, c: 0, d: scale, e: x + (width - w * scale) / 2 - left * scale,
      f: y + (height - h * scale) / 2 - top * scale },
    viewport: { width: w, height: h }
  };
};

/**
 * 使用浏览器原生 DOMParser 解析 `.svg` 源码并转换为规范化的 `PathDanmu` 列表与结构化警告。
 */
export const parseSvgMarkup = (
  svgText: string,
  options: {
    baseName?: string;
    referenceSize?: CoordinateReferenceSize;
    maxPaths?: number;
  } = {}
): SvgImportResult => {
  const warnings: SvgImportWarning[] = [];
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length) {
    return { paths: [], warnings: [{ code: "invalidSvg" }] };
  }

  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    return { paths: [], warnings: [{ code: "invalidSvg" }] };
  }

  const shapes: RawSvgShapeDescriptor[] = [];
  const reportedUnsupportedElements = new Set<string>();
  let reportedUnsupportedTransform = false;

  const warnUnsupportedElement = (tag: string) => {
    if (reportedUnsupportedElements.has(tag)) return;
    reportedUnsupportedElements.add(tag);
    warnings.push({ code: "unsupportedElement", params: { element: `<${tag}>` } });
  };

  const ids = new Map<string, Element>();
  const sheets: string[] = [];
  for (const node of Array.from(doc.getElementsByTagName("*"))) {
    const id = node.getAttribute("id");
    if (id && !ids.has(id)) ids.set(id, node);
    if (node.localName.toLowerCase() === "style") sheets.push(node.textContent ?? "");
  }
  const rules = parseSvgStyleSheets(sheets);
  const declarations = new WeakMap<Element, ReturnType<typeof cascadeSvgStyle>>();
  const attributes = new WeakMap<Element, RawSvgShapeDescriptor["attrs"]>();
  const activeRefIds = new Set<string>();
  let instanceNodes = 0;

  const rootViewBox = root.getAttribute("viewBox") ?? undefined;
  const vb = parseViewBox(rootViewBox);
  const rootWidth = parseLengthNumber(root.getAttribute("width"));
  const rootHeight = parseLengthNumber(root.getAttribute("height"));

  // A short chain of references may still contain thousands of nested groups.
  // Each frame owns a sibling cursor; only reference frames enter/leave activeRefIds.
  type Frame = {
    elements: ArrayLike<Element>;
    index: number;
    style: SvgStyle;
    transform: SvgTransformMatrix;
    viewport: CoordinateReferenceSize;
    refId?: string;
  };
  const stack: Frame[] = [{
    elements: [root], index: 0, style: {}, transform: IDENTITY_SVG_TRANSFORM,
    viewport: { width: vb?.[2] ?? rootWidth ?? 300, height: vb?.[3] ?? rootHeight ?? 150 }
  }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index >= frame.elements.length) {
      if (frame.refId) activeRefIds.delete(frame.refId);
      stack.pop();
      continue;
    }
    if (activeRefIds.size && ++instanceNodes > MAX_INSTANCE_NODES) {
      warnUnsupportedElement("use");
      frame.index = frame.elements.length;
      continue;
    }
    const el = frame.elements[frame.index++]!;
    const tag = el.localName.toLowerCase();
    if (IGNORED_META_TAGS.has(tag) || (tag === "symbol" && !frame.refId)) continue;
    const own = declarations.get(el) ?? cascadeSvgStyle(el, rules);
    declarations.set(el, own);
    const nextStyle = inheritSvgStyle(frame.style, own);
    if (!nextStyle) continue;
    const hidden = nextStyle.visibility === "hidden" || nextStyle.visibility === "collapse";

    if (UNSUPPORTED_VISUAL_TAGS.has(tag)) {
      if (!hidden) warnUnsupportedElement(tag);
      continue;
    }

    const parsedTransform = parseSvgTransform(el.getAttribute("transform") ?? undefined);
    const nextTransform = parsedTransform.supported ? composeSvgTransforms(frame.transform, parsedTransform.transform) : null;
    if (!nextTransform || !isSvgTransformMatrixInvertible(nextTransform)) {
      if (!reportedUnsupportedTransform) {
        reportedUnsupportedTransform = true;
        warnings.push({ code: "unsupportedTransform" });
      }
      continue;
    }
    if (tag === "use") {
      const href = (el.getAttribute("href") ?? el.getAttributeNS("http://www.w3.org/1999/xlink", "href"))?.trim();
      const id = href?.startsWith("#") ? href.slice(1) : "";
      const target = ids.get(id);
      if (!target || activeRefIds.has(id) || activeRefIds.size >= MAX_REFERENCE_DEPTH) {
        warnUnsupportedElement("use");
        continue;
      }
      const placement = usePlacement(el, target, frame.viewport);
      if (!placement) continue;
      activeRefIds.add(id);
      stack.push({
        elements: [target], index: 0, refId: id, style: nextStyle,
        transform: composeSvgTransforms(nextTransform, placement.transform), viewport: placement.viewport
      });
      continue;
    }

    if (SHAPE_TAGS.has(tag as RawSvgShapeDescriptor["tag"])) {
      if (hidden) continue;
      let attrs = attributes.get(el);
      if (!attrs) {
        attrs = Object.fromEntries(Array.from(el.attributes, attr => [attr.name, attr.value]));
        attributes.set(el, attrs);
      }
      shapes.push({
        tag: tag as RawSvgShapeDescriptor["tag"],
        name: attrs.id?.trim() || attrs["data-name"]?.trim() || undefined,
        attrs,
        fill: resolveSvgPaint(nextStyle.fill, nextStyle.color),
        fillOpacity: nextStyle.fillOpacity,
        stroke: resolveSvgPaint(nextStyle.stroke, nextStyle.color),
        strokeOpacity: nextStyle.strokeOpacity,
        strokeWidth: nextStyle.strokeWidth,
        opacity: nextStyle.opacity,
        transform: nextTransform
      });
    } else if (CONTAINER_TAGS.has(tag) || tag === "symbol") {
      stack.push({ elements: el.children, index: 0, style: nextStyle, transform: nextTransform, viewport: frame.viewport });
    }
  }

  return normalizeSvgImportElements({
    shapes,
    rootViewBox,
    rootWidth,
    rootHeight,
    baseName: options.baseName,
    referenceSize: options.referenceSize,
    maxPaths: options.maxPaths,
    initialWarnings: warnings
  });
};
