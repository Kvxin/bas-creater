import { toPercentCoordinate, type CoordinateReferenceSize } from "./coordinates";
import {
  applyTransformToPathD,
  computeSvgSubpathSignedArea,
  ellipseToPathD,
  formatViewBox,
  parseEditableSvgPath,
  parseSvgPathCommands,
  parseViewBox,
  projectPathPointToCanvas,
  rectToPathD,
  reverseSvgSubpathCommands,
  sampleSvgSubpath,
  serializeEditableSvgPathSegments,
  type SvgPathPoint,
  type SvgPathSegment
} from "./svgPath";
import type { PathDanmu } from "@/types/danmu";

type Size = { width: number; height: number };
type Corners = [number, number, number, number];
type Bubble = Size & {
  kind: "speechBubble";
  cornerRadius: number;
  tailSide: "bottom" | "top" | "left" | "right";
  tailOffset: number;
  tailWidth: number;
  tailLength: number;
};
export type ParametricShapeSpec =
  | (Size & { kind: "roundedRect"; rx: number | Corners })
  | { kind: "polygonStar"; sides: number; innerRatio: number; rotationDeg: number }
  | { kind: "ringSector"; innerRatio: number; startAngleDeg: number; sweepAngleDeg: number }
  | Bubble
  | (Size & { kind: "parametricArrow"; shaftRatio: number; headLengthRatio: number; bidirectional: boolean })
  | (Size & { kind: "cornerFrame"; armRatio: number; thickness: number; crosshair: boolean });

export type MaskOptions = { pannable: boolean } & (
  | { kind: "letterbox"; ratio: number; cornerRadius?: number }
  | { kind: "margins"; top: number; right: number; bottom: number; left: number; cornerRadius: number }
  | {
      kind: "circle" | "ellipse" | "roundedRect" | "star";
      cxPct: number;
      cyPct: number;
      widthPct: number;
      heightPct: number;
      cornerRadius: number;
      sides: number;
      innerRatio: number;
    }
);
export type ShapePath = Required<Pick<PathDanmu, "d" | "viewBox" | "width" | "x" | "y">> & Partial<PathDanmu>;

const num = (n: number) => Number(n.toFixed(3));
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const xy = (x: number, y: number) => `${num(x)} ${num(y)}`;
const polar = (cx: number, cy: number, rx: number, ry: number, degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return xy(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle));
};

const polygon = (cx: number, cy: number, rx: number, ry: number, sides: number, ratio: number, angle: number) => {
  const n = clamp(Math.round(sides), 3, 24) * (ratio >= 1 ? 1 : 2);
  const points = Array.from({ length: n }, (_, i) => {
    const scale = i % 2 && ratio < 1 ? clamp(ratio, 0.15, 0.95) : 1;
    return polar(cx, cy, rx * scale, ry * scale, angle + (i * 360) / n);
  });
  return `M${points.join(" L")} Z`;
};

const ring = (start: number, sweep: number, ratio: number) => {
  const end = start + clamp(sweep, 5, 360);
  const r = ratio > 0 ? num(50 * clamp(ratio, 0.05, 0.95)) : 0;
  const point = (radius: number, angle: number) => polar(50, 50, radius, radius, angle);
  const arc = (radius: number, angle: number, direction: number) =>
    `A${radius} ${radius} 0 ${sweep > 180 && sweep < 360 ? 1 : 0} ${direction} ${point(radius, angle)}`;
  if (sweep >= 360) {
    const loop = (radius: number, dir: number) =>
      `M${point(radius, start)} ${arc(radius, start + 180, dir)} ${arc(radius, start, dir)} Z`;
    return r ? `${loop(50, 1)} ${loop(r, 0)}` : loop(50, 1);
  }
  return `M${point(50, start)} ${arc(50, end, 1)} L${r ? `${point(r, end)} ${arc(r, start, 0)}` : "50 50"} Z`;
};

const roundedRect = (w: number, h: number, radii: number | Corners) => {
  if (typeof radii === "number") {
    const radius = clamp(radii, 0, Math.min(w, h) / 2);
    return rectToPathD({ width: w, height: h, rx: radius, ry: radius })!;
  }
  // 相邻圆角之和超出边长时按同一比例缩小，保留四角相对大小。
  const [a, b, c, d] = radii.map(r => Math.max(0, r)) as Corners;
  const factor = Math.min(1, w / (a + b), h / (b + c), w / (c + d), h / (d + a));
  const [tl, tr, br, bl] = [a, b, c, d].map(r => num(r * factor)) as Corners;
  const arc = (r: number, x: number, y: number) => (r ? ` A${r} ${r} 0 0 1 ${xy(x, y)}` : "");
  return (
    `M${tl} 0 H${num(w - tr)}${arc(tr, w, tr)} V${num(h - br)}${arc(br, w - br, h)}` +
    ` H${bl}${arc(bl, 0, h - bl)} V${tl}${arc(tl, tl, 0)} Z`
  );
};

const bubble = (spec: Bubble, w: number, h: number) => {
  const side = spec.tailSide;
  const vertical = side === "left" || side === "right";
  const edge = vertical ? h : w;
  const length = Math.max(0, spec.tailLength);
  const half = clamp(spec.tailWidth, 0, edge * 0.95) / 2;
  const r = num(clamp(spec.cornerRadius, 0, Math.min(w / 2, h / 2, edge / 2 - half)));
  const center = clamp(edge * clamp(spec.tailOffset, 0.15, 0.85), r + half, edge - r - half);
  const tail = (target: Bubble["tailSide"], base: number, tip: number, sign: number) => {
    if (target !== side) return "";
    const pair = (a: number, b: number) => (vertical ? xy(b, a) : xy(a, b));
    return `L${pair(center - sign * half, base)} L${pair(center, tip)} L${pair(center + sign * half, base)} `;
  };
  const arc = (x: number, y: number) => (r ? `A${r} ${r} 0 0 1 ${xy(x, y)} ` : "");
  const d =
    `M${r} 0 ${tail("top", 0, -length, 1)}H${num(w - r)} ${arc(w, r)}` +
    `${tail("right", w, w + length, 1)}V${num(h - r)} ${arc(w - r, h)}` +
    `${tail("bottom", h, h + length, -1)}H${r} ${arc(0, h - r)}` +
    `${tail("left", 0, -length, -1)}V${r} ${arc(r, 0)}Z`;
  return {
    d,
    x: side === "left" ? -length : 0,
    y: side === "top" ? -length : 0,
    width: w + (vertical ? length : 0),
    height: h + (vertical ? 0 : length)
  };
};

const outline = (points: [number, number][]) => `M${points.map(([x, y]) => xy(x, y)).join(" L")} Z`;

export const buildParametricShapePath = (spec: ParametricShapeSpec, reference: CoordinateReferenceSize): ShapePath => {
  const w = "width" in spec ? Math.max(1, spec.width) : 100;
  const h = "height" in spec ? Math.max(1, spec.height) : 100;
  let box = { x: 0, y: 0, width: w, height: h };
  let d: string;
  switch (spec.kind) {
    case "roundedRect":
      d = roundedRect(w, h, spec.rx);
      break;
    case "polygonStar":
      d = polygon(50, 50, 50, 50, spec.sides, spec.innerRatio, spec.rotationDeg);
      break;
    case "ringSector":
      d = ring(spec.startAngleDeg, spec.sweepAngleDeg, spec.innerRatio);
      break;
    case "speechBubble": {
      const result = bubble(spec, w, h);
      d = result.d;
      box = result;
      break;
    }
    case "parametricArrow": {
      const head = w * clamp(spec.headLengthRatio, 0.01, spec.bidirectional ? 0.49 : 0.99);
      const left = spec.bidirectional ? head : 0;
      const y = (h * (1 - clamp(spec.shaftRatio, 0.01, 1))) / 2;
      const points: [number, number][] = [
        [left, y],
        [w - head, y],
        [w - head, 0],
        [w, h / 2],
        [w - head, h],
        [w - head, h - y],
        [left, h - y]
      ];
      if (spec.bidirectional) points.push([head, h], [0, h / 2], [head, 0]);
      d = outline(points);
      break;
    }
    case "cornerFrame": {
      const ratio = clamp(spec.armRatio, 0.01, 1);
      const a = (w * ratio) / 2,
        b = (h * ratio) / 2;
      const t = clamp(spec.thickness, 0.001, Math.min(a, b));
      if (spec.crosshair) {
        const x = w / 2,
          y = h / 2,
          s = t / 2;
        d = outline([
          [x - s, y - b],
          [x + s, y - b],
          [x + s, y - s],
          [x + a, y - s],
          [x + a, y + s],
          [x + s, y + s],
          [x + s, y + b],
          [x - s, y + b],
          [x - s, y + s],
          [x - a, y + s],
          [x - a, y - s],
          [x - s, y - s]
        ]);
      } else {
        const corner = outline([
          [0, 0],
          [a, 0],
          [a, t],
          [t, t],
          [t, b],
          [0, b]
        ]);
        d = [
          corner,
          ...[
            [-1, 1],
            [-1, -1],
            [1, -1]
          ].map(([sx, sy]) => {
            const mirrored = applyTransformToPathD(corner, {
              a: sx!,
              d: sy!,
              b: 0,
              c: 0,
              e: sx === 1 ? 0 : w,
              f: sy === 1 ? 0 : h
            });
            return sx === sy ? mirrored : reverseD(mirrored);
          })
        ].join(" ");
      }
      break;
    }
  }
  const fitWidth = Math.min(35, (40 * reference.height * box.width) / (reference.width * box.height));
  const width = fitWidth < 1 ? Number(fitWidth.toPrecision(6)) : num(fitWidth);
  const height = (width * box.height * reference.width) / (box.width * reference.height);
  return {
    d,
    viewBox: formatViewBox(box.x, box.y, box.width, box.height),
    width: `${width}%`,
    x: `${num((100 - width) / 2)}%`,
    y: `${num((100 - height) / 2)}%`
  };
};

const reverseD = (d: string) =>
  serializeEditableSvgPathSegments(reverseSvgSubpathCommands(parseEditableSvgPath(d).segments));

const mask = (hole: string, reference: CoordinateReferenceSize, pannable: boolean, units = 1): ShapePath => {
  const h = (100 * units * reference.height) / reference.width;
  const x = pannable ? -100 : 0,
    y = pannable ? -h : 0;
  const w = pannable ? 300 : 100;
  const outer = `M${xy(x * units, y)} H${(x + w) * units} V${num(h - y)} H${x * units} Z`;
  return {
    d: `${outer} ${hole}`,
    viewBox: formatViewBox(x * units, y, w * units, h - 2 * y),
    width: `${w}%`,
    x: `${x}%`,
    y: `${x}%`,
    fillColor: 0,
    fillAlpha: 0.75,
    borderWidth: 0,
    scale: 1
  };
};

export const buildScreenCutoutMaskPath = (spec: MaskOptions, reference: CoordinateReferenceSize): ShapePath => {
  const h = (100 * reference.height) / reference.width;
  let hole: string;
  if (spec.kind === "letterbox" || spec.kind === "margins") {
    const w = spec.kind === "letterbox" ? Math.min(100, h * spec.ratio) : 100 - spec.left - spec.right;
    const height = spec.kind === "letterbox" ? w / spec.ratio : (h * (100 - spec.top - spec.bottom)) / 100;
    const x = spec.kind === "letterbox" ? (100 - w) / 2 : spec.left;
    const y = spec.kind === "letterbox" ? (h - height) / 2 : (h * spec.top) / 100;
    const rx = clamp(spec.cornerRadius ?? 0, 0, Math.min(w, height) / 2);
    hole = reverseD(rectToPathD({ x, y, width: w, height, rx })!);
  } else {
    const cx = spec.cxPct,
      cy = (h * spec.cyPct) / 100;
    const rx = spec.widthPct / 2,
      ry = spec.kind === "circle" ? rx : (h * spec.heightPct) / 200;
    if (spec.kind === "roundedRect") {
      hole = reverseD(
        rectToPathD({ x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2, rx: Math.min(spec.cornerRadius, rx, ry) })!
      );
    } else if (spec.kind === "star") {
      hole = reverseD(polygon(cx, cy, rx, ry, spec.sides, spec.innerRatio, -90));
    } else hole = ellipseToPathD({ cx, cy, rx, ry })!;
  }
  return mask(hole, reference, spec.pannable);
};

const contains = (points: SvgPathPoint[], point: SvgPathPoint) => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!,
      b = points[j]!;
    if (a.y > point.y !== b.y > point.y && point.x < a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y))
      inside = !inside;
  }
  return inside;
};

// 尺寸不走位置坐标的四位小数舍入，否则极窄位图的显式宽度会退化为未指定。
const sizeInPixels = (value: number | string | undefined, extent: number) => {
  if (value === undefined) return 0;
  if (typeof value === "number") return value;
  if (typeof value !== "string") return NaN;
  const match = value.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|px)?$/i);
  if (!match) return NaN;
  return Number(match[1]) * (match[2] === "%" ? extent / 100 : 1);
};

/** 与 DefPath 一致：缺少 viewBox 时不使用 width/height，只有一个尺寸时由纵横比推导另一个。 */
export const invertPathDanmuToCutoutMask = (
  path: PathDanmu,
  reference: CoordinateReferenceSize,
  options: { pannable: boolean }
): ShapePath | null => {
  const viewBox = parseViewBox(path.viewBox, true);
  if (path.viewBox && !viewBox) return null;
  const scale = path.scale || 1;
  const pixels = (value: number | string | undefined, axis: "x" | "y") => {
    try {
      return (
        (parseFloat(toPercentCoordinate(value, axis, reference) ?? "0") *
          reference[axis === "x" ? "width" : "height"]) /
        100
      );
    } catch {
      return NaN;
    }
  };
  const explicitWidth = sizeInPixels(path.width, reference.width);
  const explicitHeight = sizeInPixels(path.height, reference.height);
  if (!Number.isFinite(explicitWidth + explicitHeight + scale) || explicitWidth < 0 || explicitHeight < 0 || scale <= 0)
    return null;
  const width = viewBox
    ? explicitWidth || (explicitHeight ? (explicitHeight * viewBox[2]) / viewBox[3] : Math.trunc(viewBox[2]))
    : 0;
  const height = viewBox ? explicitHeight || (width * viewBox[3]) / viewBox[2] : 0;
  if (viewBox && !(width > 0 && height > 0)) return null;
  const viewport = {
    viewBox,
    left: pixels(path.x, "x"),
    top: pixels(path.y, "y"),
    width: width * scale,
    height: height * scale,
    fallbackScale: scale
  };
  const origin = projectPathPointToCanvas({ x: 0, y: 0 }, viewport);
  const unit = projectPathPointToCanvas({ x: 1, y: 0 }, viewport);
  // 窄图层的短边可能小于路径三位小数的量化步长。同步放大外框、视口及内孔，保持屏幕尺寸。
  const shortEdge = (Math.min(viewport.width, viewport.height) * 100) / reference.width;
  const units = viewBox ? Math.max(1, Math.ceil(1 / shortEdge)) : 1;
  const factor = (100 * units) / reference.width;
  if (
    !Number.isSafeInteger(units * 300) ||
    !Number.isFinite(origin.x + origin.y + unit.x) ||
    !path.d ||
    parseSvgPathCommands(path.d, true)[0]?.code.toUpperCase() !== "M"
  )
    return null;
  // 先投影再量化，避免把小坐标系中的字形细节提前舍入成零。
  const mapped = applyTransformToPathD(path.d, {
    scale: (unit.x - origin.x) * factor,
    tx: origin.x * factor,
    ty: origin.y * factor
  });
  const segments = parseEditableSvgPath(mapped).segments;
  const paths: SvgPathSegment[][] = [];
  for (const segment of segments) {
    if (segment.kind === "M") paths.push([]);
    const current = paths[paths.length - 1];
    if (!current || current[current.length - 1]?.kind === "Z") return null;
    current.push(segment);
  }
  const contours = paths
    .map(commands => {
      if (commands[commands.length - 1]?.kind !== "Z") commands.push({ kind: "Z" });
      return { commands, area: computeSvgSubpathSignedArea(commands), points: sampleSvgSubpath(commands) };
    })
    .filter(({ area }) => Math.abs(area) > 1e-10);
  if (!contours.length) return null;

  // 非零环绕：同向嵌套并不产生孔。只保留边界两侧填充状态发生变化的轮廓。
  const holes: SvgPathSegment[] = [];
  for (const { commands, area, points } of contours) {
    let winding = 0;
    for (const outer of contours) {
      if (Math.abs(outer.area) > Math.abs(area) && contains(outer.points, points[0]!)) {
        winding += Math.sign(outer.area);
      }
    }
    if (winding && winding + Math.sign(area)) continue;
    const reverse = area > 0 !== Boolean(winding);
    for (const segment of reverse ? reverseSvgSubpathCommands(commands) : commands) holes.push(segment);
  }
  return mask(serializeEditableSvgPathSegments(holes), reference, options.pannable, units);
};
