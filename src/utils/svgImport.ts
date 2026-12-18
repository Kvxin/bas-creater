import type { CoordinateReferenceSize } from "@/core/coordinates";
import {
  composeSvgTransforms,
  IDENTITY_SVG_TRANSFORM,
  isSvgTransformMatrixInvertible,
  normalizeSvgImportElements,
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
  "use",
  "mask",
  "clippath",
  "foreignobject"
]);

interface InheritedSvgStyle {
  fill?: string;
  fillOpacity?: string;
  stroke?: string;
  strokeOpacity?: string;
  strokeWidth?: string;
  opacity?: string;
}

const parseInlineStyle = (raw: string | null): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!raw) return result;
  for (const part of raw.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (key && value) result[key] = value;
  }
  return result;
};

const readPresentationValue = (
  el: Element,
  inlineStyle: Record<string, string>,
  attrName: string
): string | undefined => {
  const styled = inlineStyle[attrName];
  if (styled !== undefined) return styled;
  const attr = el.getAttribute(attrName);
  return attr !== null && attr.trim() !== "" ? attr.trim() : undefined;
};

const parseLengthNumber = (raw: string | null): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return undefined;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : undefined;
};

const mergeInheritedStyle = (parent: InheritedSvgStyle, el: Element): InheritedSvgStyle => {
  const inline = parseInlineStyle(el.getAttribute("style"));
  const ownOpacity = readPresentationValue(el, inline, "opacity");
  let combinedOpacity = parent.opacity;
  if (ownOpacity !== undefined) {
    const parentVal = parent.opacity !== undefined ? Number.parseFloat(parent.opacity) : 1;
    const ownVal = Number.parseFloat(ownOpacity);
    if (Number.isFinite(parentVal) && Number.isFinite(ownVal)) {
      combinedOpacity = String(Math.min(1, Math.max(0, parentVal * ownVal)));
    } else {
      combinedOpacity = ownOpacity;
    }
  }
  return {
    fill: readPresentationValue(el, inline, "fill") ?? parent.fill,
    fillOpacity: readPresentationValue(el, inline, "fill-opacity") ?? parent.fillOpacity,
    stroke: readPresentationValue(el, inline, "stroke") ?? parent.stroke,
    strokeOpacity: readPresentationValue(el, inline, "stroke-opacity") ?? parent.strokeOpacity,
    strokeWidth: readPresentationValue(el, inline, "stroke-width") ?? parent.strokeWidth,
    opacity: combinedOpacity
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
  if (doc.querySelector("parsererror")) {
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

  const scanDefsForUnsupported = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const tag = child.localName.toLowerCase();
      if (UNSUPPORTED_VISUAL_TAGS.has(tag)) {
        warnUnsupportedElement(tag);
      } else {
        scanDefsForUnsupported(child);
      }
    }
  };

  const walk = (el: Element, inherited: InheritedSvgStyle, parentTransform: SvgTransformMatrix) => {
    const tag = el.localName.toLowerCase();
    const inline = parseInlineStyle(el.getAttribute("style"));
    if (inline.display === "none" || el.getAttribute("display") === "none") return;
    if (inline.visibility === "hidden" || el.getAttribute("visibility") === "hidden") return;

    if (IGNORED_META_TAGS.has(tag)) {
      if (tag === "defs") scanDefsForUnsupported(el);
      return;
    }

    if (UNSUPPORTED_VISUAL_TAGS.has(tag)) {
      warnUnsupportedElement(tag);
      return;
    }

    const parsedTransform = parseSvgTransform(el.getAttribute("transform") ?? undefined);
    if (!parsedTransform.supported) {
      if (!reportedUnsupportedTransform) {
        reportedUnsupportedTransform = true;
        warnings.push({ code: "unsupportedTransform" });
      }
      return;
    }

    const nextTransform = composeSvgTransforms(parentTransform, parsedTransform.transform);
    if (!isSvgTransformMatrixInvertible(nextTransform)) {
      if (!reportedUnsupportedTransform) {
        reportedUnsupportedTransform = true;
        warnings.push({ code: "unsupportedTransform" });
      }
      return;
    }
    const nextStyle = mergeInheritedStyle(inherited, el);

    if (SHAPE_TAGS.has(tag as RawSvgShapeDescriptor["tag"])) {
      const attrs: Record<string, string> = {};
      for (const attr of Array.from(el.attributes)) {
        attrs[attr.name] = attr.value;
      }
      const idOrLabel = el.getAttribute("id")?.trim() || el.getAttribute("data-name")?.trim() || undefined;
      shapes.push({
        tag: tag as RawSvgShapeDescriptor["tag"],
        name: idOrLabel,
        attrs,
        fill: nextStyle.fill,
        fillOpacity: nextStyle.fillOpacity,
        stroke: nextStyle.stroke,
        strokeOpacity: nextStyle.strokeOpacity,
        strokeWidth: nextStyle.strokeWidth,
        opacity: nextStyle.opacity,
        transform: nextTransform
      });
      return;
    }

    if (CONTAINER_TAGS.has(tag)) {
      for (const child of Array.from(el.children)) {
        walk(child, nextStyle, nextTransform);
      }
    }
  };

  walk(root, {}, IDENTITY_SVG_TRANSFORM);

  return normalizeSvgImportElements({
    shapes,
    rootViewBox: root.getAttribute("viewBox") ?? undefined,
    rootWidth: parseLengthNumber(root.getAttribute("width")),
    rootHeight: parseLengthNumber(root.getAttribute("height")),
    baseName: options.baseName,
    referenceSize: options.referenceSize,
    maxPaths: options.maxPaths,
    initialWarnings: warnings
  });
};
