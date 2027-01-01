import { DEFAULT_COORDINATE_REFERENCE, toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { BAS_PATH_DEFAULTS, normalizeColor } from "@/core/danmuDefaults";
import type { PathDanmu } from "@/types/danmu";

/** 单次 SVG 导入允许生成的最大 Path 数量，避免上百路径卡死时间轴与 BAS 预览。 */
export const MAX_SVG_IMPORT_PATHS = 64;

export type SvgPathPresetId = "rect" | "circle" | "triangle" | "star" | "arrow";

export interface SvgPathPreset {
  readonly id: SvgPathPresetId;
  readonly d: string;
  readonly viewBox: string;
}

export const SVG_PATH_PRESETS: readonly SvgPathPreset[] = [
  {
    id: "rect",
    d: "M0 0 H100 V100 H0 Z",
    viewBox: "0 0 100 100"
  },
  {
    id: "circle",
    d: "M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z",
    viewBox: "0 0 100 100"
  },
  {
    id: "triangle",
    d: "M50 5 L95 95 H5 Z",
    viewBox: "0 0 100 100"
  },
  {
    id: "star",
    d: "M50 4 L63.5 34.4 L96.6 38 L71.8 60.4 L78.8 93 L50 76.5 L21.2 93 L28.2 60.4 L3.4 38 L36.5 34.4 Z",
    viewBox: "0 0 100 100"
  },
  {
    id: "arrow",
    d: "M5 35 H58 V15 L95 50 L58 85 V65 H5 Z",
    viewBox: "0 0 100 100"
  }
];

export const getSvgPathPreset = (id: SvgPathPresetId): SvgPathPreset | undefined =>
  SVG_PATH_PRESETS.find((preset) => preset.id === id);

const formatNum = (value: number): string => {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(3));
  return String(Object.is(rounded, -0) ? 0 : rounded);
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export interface PathBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface SimpleSvgTransform {
  scale: number;
  tx: number;
  ty: number;
}

/**
 * 2D 仿射变换矩阵，对应 SVG `matrix(a, b, c, d, e, f)`：
 * x' = a * x + c * y + e
 * y' = b * x + d * y + f
 */
export interface SvgTransformMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export type SvgTransformInput = SvgTransformMatrix | SimpleSvgTransform;

export const IDENTITY_SIMPLE_TRANSFORM: SimpleSvgTransform = { scale: 1, tx: 0, ty: 0 };

export const IDENTITY_SVG_TRANSFORM: SvgTransformMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export const toSvgTransformMatrix = (transform: SvgTransformInput): SvgTransformMatrix =>
  "a" in transform
    ? transform
    : { a: transform.scale, b: 0, c: 0, d: transform.scale, e: transform.tx, f: transform.ty };

export const isSvgTransformMatrixInvertible = (matrix: SvgTransformMatrix): boolean => {
  const entries = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
  if (entries.some((value) => !Number.isFinite(value))) return false;
  const det = matrix.a * matrix.d - matrix.b * matrix.c;
  return Number.isFinite(det) && Math.abs(det) > 1e-9;
};

export const getSvgTransformScaleFactor = (transform: SvgTransformInput): number => {
  const m = toSvgTransformMatrix(transform);
  const det = Math.abs(m.a * m.d - m.b * m.c);
  return Number.isFinite(det) ? Math.sqrt(det) : 1;
};

export const composeSimpleTransforms = (
  outer: SimpleSvgTransform,
  inner: SimpleSvgTransform
): SimpleSvgTransform => ({
  scale: outer.scale * inner.scale,
  tx: outer.scale * inner.tx + outer.tx,
  ty: outer.scale * inner.ty + outer.ty
});

export const composeSvgTransforms = (
  outer: SvgTransformMatrix,
  inner: SvgTransformMatrix
): SvgTransformMatrix => ({
  a: outer.a * inner.a + outer.c * inner.b,
  b: outer.b * inner.a + outer.d * inner.b,
  c: outer.a * inner.c + outer.c * inner.d,
  d: outer.b * inner.c + outer.d * inner.d,
  e: outer.a * inner.e + outer.c * inner.f + outer.e,
  f: outer.b * inner.e + outer.d * inner.f + outer.f
});

// ============================================================================
// 基础 SVG 几何图元 -> d 路径转换
// ============================================================================

export const rectToPathD = (params: {
  x?: number;
  y?: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
}): string | null => {
  const x = Number.isFinite(params.x) ? params.x! : 0;
  const y = Number.isFinite(params.y) ? params.y! : 0;
  const { width, height } = params;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;

  let rx = params.rx !== undefined && Number.isFinite(params.rx) && params.rx > 0 ? params.rx : undefined;
  let ry = params.ry !== undefined && Number.isFinite(params.ry) && params.ry > 0 ? params.ry : undefined;
  if (rx !== undefined && ry === undefined) ry = rx;
  if (ry !== undefined && rx === undefined) rx = ry;

  if (!rx || !ry) {
    return `M${formatNum(x)} ${formatNum(y)} H${formatNum(x + width)} V${formatNum(y + height)} H${formatNum(x)} Z`;
  }

  const crx = Math.min(rx, width / 2);
  const cry = Math.min(ry, height / 2);
  const x1 = x + width;
  const y1 = y + height;
  return [
    `M${formatNum(x + crx)} ${formatNum(y)}`,
    `H${formatNum(x1 - crx)}`,
    `A${formatNum(crx)} ${formatNum(cry)} 0 0 1 ${formatNum(x1)} ${formatNum(y + cry)}`,
    `V${formatNum(y1 - cry)}`,
    `A${formatNum(crx)} ${formatNum(cry)} 0 0 1 ${formatNum(x1 - crx)} ${formatNum(y1)}`,
    `H${formatNum(x + crx)}`,
    `A${formatNum(crx)} ${formatNum(cry)} 0 0 1 ${formatNum(x)} ${formatNum(y1 - cry)}`,
    `V${formatNum(y + cry)}`,
    `A${formatNum(crx)} ${formatNum(cry)} 0 0 1 ${formatNum(x + crx)} ${formatNum(y)}`,
    "Z"
  ].join(" ");
};

export const circleToPathD = (params: { cx?: number; cy?: number; r: number }): string | null => {
  const cx = Number.isFinite(params.cx) ? params.cx! : 0;
  const cy = Number.isFinite(params.cy) ? params.cy! : 0;
  const { r } = params;
  if (!Number.isFinite(r) || r <= 0) return null;
  const rs = formatNum(r);
  const cyStr = formatNum(cy);
  return `M${formatNum(cx - r)} ${cyStr} A${rs} ${rs} 0 1 0 ${formatNum(cx + r)} ${cyStr} A${rs} ${rs} 0 1 0 ${formatNum(cx - r)} ${cyStr} Z`;
};

export const ellipseToPathD = (params: { cx?: number; cy?: number; rx: number; ry: number }): string | null => {
  const cx = Number.isFinite(params.cx) ? params.cx! : 0;
  const cy = Number.isFinite(params.cy) ? params.cy! : 0;
  const { rx, ry } = params;
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) return null;
  const rxs = formatNum(rx);
  const rys = formatNum(ry);
  const cyStr = formatNum(cy);
  return `M${formatNum(cx - rx)} ${cyStr} A${rxs} ${rys} 0 1 0 ${formatNum(cx + rx)} ${cyStr} A${rxs} ${rys} 0 1 0 ${formatNum(cx - rx)} ${cyStr} Z`;
};

export const lineToPathD = (params: { x1?: number; y1?: number; x2?: number; y2?: number }): string | null => {
  const x1 = Number.isFinite(params.x1) ? params.x1! : 0;
  const y1 = Number.isFinite(params.y1) ? params.y1! : 0;
  const x2 = Number.isFinite(params.x2) ? params.x2! : 0;
  const y2 = Number.isFinite(params.y2) ? params.y2! : 0;
  return `M${formatNum(x1)} ${formatNum(y1)} L${formatNum(x2)} ${formatNum(y2)}`;
};

const parsePointNumbers = (pointsStr: string): number[] => {
  const nums: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
  for (const match of pointsStr.matchAll(re)) {
    const val = Number(match[0]);
    if (Number.isFinite(val)) nums.push(val);
  }
  return nums;
};

export const polylineToPathD = (pointsStr: string): string | null => {
  const nums = parsePointNumbers(pointsStr);
  const pairCount = Math.floor(nums.length / 2);
  if (pairCount < 2) return null;
  const parts: string[] = [`M${formatNum(nums[0]!)} ${formatNum(nums[1]!)}`];
  for (let i = 1; i < pairCount; i += 1) {
    parts.push(`L${formatNum(nums[i * 2]!)} ${formatNum(nums[i * 2 + 1]!)}`);
  }
  return parts.join(" ");
};

export const polygonToPathD = (pointsStr: string): string | null => {
  const poly = polylineToPathD(pointsStr);
  return poly ? `${poly} Z` : null;
};

// ============================================================================
// SVG Path d 解析、简单变换与包围盒计算
// ============================================================================

export interface ParsedSvgPathCommand {
  code: string;
  args: number[];
}

const COMMAND_ARG_COUNT: Record<string, number> = {
  M: 2,
  m: 2,
  L: 2,
  l: 2,
  H: 1,
  h: 1,
  V: 1,
  v: 1,
  C: 6,
  c: 6,
  S: 4,
  s: 4,
  Q: 4,
  q: 4,
  T: 2,
  t: 2,
  A: 7,
  a: 7,
  Z: 0,
  z: 0
};

export const parseSvgPathCommands = (d: string, strict = false): ParsedSvgPathCommand[] => {
  const result: ParsedSvgPathCommand[] = [];
  const len = d.length;
  let pos = 0;

  const skipSeparators = () => {
    while (pos < len) {
      const ch = d.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44) pos += 1;
      else break;
    }
  };

  const readNumber = (): number | null => {
    skipSeparators();
    if (pos >= len) return null;
    const slice = d.slice(pos);
    const match = slice.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i);
    if (!match) return null;
    pos += match[0].length;
    const val = Number(match[0]);
    return Number.isFinite(val) ? val : null;
  };

  const readFlag = (): number | null => {
    skipSeparators();
    if (pos >= len) return null;
    const ch = d[pos];
    if (ch === "0" || ch === "1") {
      pos += 1;
      return ch === "1" ? 1 : 0;
    }
    return null;
  };

  let currentCmd = "";
  while (pos < len) {
    skipSeparators();
    if (pos >= len) break;

    const ch = d[pos]!;
    if (ch in COMMAND_ARG_COUNT) {
      currentCmd = ch;
      pos += 1;
    } else if (!currentCmd) {
      if (strict) return [];
      break;
    }

    const expected = COMMAND_ARG_COUNT[currentCmd];
    if (expected === undefined) break;

    if (expected === 0) {
      result.push({ code: currentCmd, args: [] });
      currentCmd = "";
      continue;
    }

    const args: number[] = [];
    let valid = true;
    for (let i = 0; i < expected; i += 1) {
      const isArcFlag = (currentCmd === "A" || currentCmd === "a") && (i === 3 || i === 4);
      const val = isArcFlag ? readFlag() : readNumber();
      if (val === null) {
        valid = false;
        break;
      }
      args.push(val);
    }
    if (!valid) {
      if (strict) return [];
      break;
    }
    result.push({ code: currentCmd, args });

    // SVG 规范：M/m 后续隐式坐标对按 L/l 处理。
    if (currentCmd === "M") currentCmd = "L";
    else if (currentCmd === "m") currentCmd = "l";
  }

  return result;
};

const parseTransformNumberList = (rawArgs: string): number[] | null => {
  const s = rawArgs.trim();
  if (!s) return null;
  const nums: number[] = [];
  let pos = 0;

  const skipSpaces = () => {
    while (pos < s.length && /\s/.test(s[pos]!)) pos += 1;
  };

  while (pos < s.length) {
    if (nums.length > 0) {
      const beforeSep = pos;
      skipSpaces();
      if (s[pos] === ",") {
        pos += 1;
        skipSpaces();
        if (pos >= s.length) return null;
      } else if (pos === beforeSep && s[pos] !== "+" && s[pos] !== "-") {
        return null;
      }
    }
    const match = s.slice(pos).match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i);
    if (!match) return null;
    const val = Number(match[0]);
    if (!Number.isFinite(val)) return null;
    nums.push(val);
    pos += match[0].length;
  }

  return nums.length > 0 ? nums : null;
};

/**
 * 解析完整 SVG 2D 仿射变换（translate / scale / rotate / skewX / skewY / matrix）。
 * 遇到非法语法、不支持的函数或奇异不可逆矩阵时返回 supported: false。
 */
export const parseSvgTransform = (
  raw: string | undefined
): { supported: true; transform: SvgTransformMatrix } | { supported: false } => {
  if (!raw || !raw.trim()) return { supported: true, transform: IDENTITY_SVG_TRANSFORM };

  let current: SvgTransformMatrix = IDENTITY_SVG_TRANSFORM;
  const trimmed = raw.trim();
  const fnRe = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let consumedLength = 0;

  for (const match of trimmed.matchAll(fnRe)) {
    const gap = trimmed.slice(consumedLength, match.index).trim();
    if (gap && gap !== ",") return { supported: false };
    consumedLength = (match.index ?? 0) + match[0].length;

    const fnName = match[1]!.toLowerCase();
    const nums = parseTransformNumberList(match[2]!);
    if (!nums) return { supported: false };

    let step: SvgTransformMatrix | null = null;
    if (fnName === "translate") {
      if (nums.length >= 1 && nums.length <= 2) {
        step = { a: 1, b: 0, c: 0, d: 1, e: nums[0]!, f: nums[1] ?? 0 };
      }
    } else if (fnName === "scale") {
      if (nums.length >= 1 && nums.length <= 2) {
        const sx = nums[0]!;
        const sy = nums[1] ?? sx;
        step = { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
      }
    } else if (fnName === "rotate") {
      if (nums.length === 1 || nums.length === 3) {
        const rad = (nums[0]! * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const cx = nums.length === 3 ? nums[1]! : 0;
        const cy = nums.length === 3 ? nums[2]! : 0;
        step = {
          a: cos,
          b: sin,
          c: -sin,
          d: cos,
          e: cx * (1 - cos) + cy * sin,
          f: cy * (1 - cos) - cx * sin
        };
      }
    } else if (fnName === "skewx") {
      if (nums.length === 1) {
        const rad = (nums[0]! * Math.PI) / 180;
        if (Math.abs(Math.cos(rad)) < 1e-6) return { supported: false };
        step = { a: 1, b: 0, c: Math.tan(rad), d: 1, e: 0, f: 0 };
      }
    } else if (fnName === "skewy") {
      if (nums.length === 1) {
        const rad = (nums[0]! * Math.PI) / 180;
        if (Math.abs(Math.cos(rad)) < 1e-6) return { supported: false };
        step = { a: 1, b: Math.tan(rad), c: 0, d: 1, e: 0, f: 0 };
      }
    } else if (fnName === "matrix") {
      if (nums.length === 6) {
        const [a, b, c, dVal, e, f] = nums;
        step = { a: a!, b: b!, c: c!, d: dVal!, e: e!, f: f! };
      }
    }

    if (!step) return { supported: false };
    current = composeSvgTransforms(current, step);
  }

  if (trimmed.slice(consumedLength).trim().length > 0) return { supported: false };
  if (!isSvgTransformMatrixInvertible(current)) return { supported: false };
  return { supported: true, transform: current };
};

/** 仅支持平移与正均匀缩放（含等价 matrix）；遇到旋转、错切、非均匀或负缩放返回 supported: false。 */
export const parseSimpleSvgTransform = (
  raw: string | undefined
): { supported: true; transform: SimpleSvgTransform } | { supported: false } => {
  const parsed = parseSvgTransform(raw);
  if (!parsed.supported) return { supported: false };
  const { a, b, c, d, e, f } = parsed.transform;
  if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6 || a <= 0 || Math.abs(a - d) > 1e-6) {
    return { supported: false };
  }
  return { supported: true, transform: { scale: a, tx: e, ty: f } };
};

const transformArcByMatrix = (
  x0: number,
  y0: number,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: number,
  sweep: number,
  x1: number,
  y1: number,
  m: SvgTransformMatrix,
  det: number,
  tx: (x: number, y: number) => number,
  ty: (x: number, y: number) => number,
  print: (value: number) => string
): string => {
  const x1pStr = print(tx(x1, y1));
  const y1pStr = print(ty(x1, y1));
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    return `L${x1pStr} ${y1pStr}`;
  }

  const phi0 = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const dx2 = (x0 - x1) / 2;
  const dy2 = (y0 - y1) / 2;
  const x1Local = cosPhi0 * dx2 + sinPhi0 * dy2;
  const y1Local = -sinPhi0 * dx2 + cosPhi0 * dy2;
  const lambda = (x1Local * x1Local) / (rx * rx) + (y1Local * y1Local) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  // 对局部旋转并缩放后的椭圆轴矩阵 J = A * R(phi0) * diag(rx, ry) 做 SVD（求 J * J^T 特征分解）
  const j00 = (m.a * cosPhi0 + m.c * sinPhi0) * rx;
  const j01 = (-m.a * sinPhi0 + m.c * cosPhi0) * ry;
  const j10 = (m.b * cosPhi0 + m.d * sinPhi0) * rx;
  const j11 = (-m.b * sinPhi0 + m.d * cosPhi0) * ry;

  const p = j00 * j00 + j01 * j01;
  const q = j00 * j10 + j01 * j11;
  const r = j10 * j10 + j11 * j11;

  const trace = p + r;
  const diff = p - r;
  const disc = Math.hypot(diff, 2 * q);
  const newRx = Math.sqrt(Math.max(0, (trace + disc) / 2));
  const newRy = Math.sqrt(Math.max(0, (trace - disc) / 2));

  if (newRx < 1e-9 || newRy < 1e-9) {
    return `L${x1pStr} ${y1pStr}`;
  }

  const newRotDeg =
    Math.abs(q) < 1e-12 && Math.abs(diff) < 1e-12 ? 0 : (Math.atan2(2 * q, diff) * 180) / (2 * Math.PI);
  const newSweep = det < 0 ? (sweep ? 0 : 1) : sweep;

  return `A${print(newRx)} ${print(newRy)} ${print(newRotDeg)} ${largeArc} ${newSweep} ${x1pStr} ${y1pStr}`;
};

/**
 * 将任意 2D 仿射变换矩阵应用于 SVG `d` 路径：
 * 先逐指令还原为绝对坐标（保证首指令 `m` 等相对命令先对齐原点后再映射），再应用矩阵并输出绝对指令。
 */
export const applyTransformToPathD = (d: string, transform: SvgTransformInput, forCompound = false): string => {
  const m = toSvgTransformMatrix(transform);
  // 复合路径需要两次投影。保留中间精度，特别是半圆直径的取整会明显改变弧心。
  const print = forCompound ? (n: number) => String(Number(n.toFixed(9))) : formatNum;
  if (
    !forCompound &&
    Math.abs(m.a - 1) < 1e-9 &&
    Math.abs(m.b) < 1e-9 &&
    Math.abs(m.c) < 1e-9 &&
    Math.abs(m.d - 1) < 1e-9 &&
    Math.abs(m.e) < 1e-9 &&
    Math.abs(m.f) < 1e-9
  ) {
    return d.trim();
  }

  const commands = parseSvgPathCommands(d, forCompound);
  if (forCompound && commands[0]?.code.toUpperCase() !== "M") return "";
  if (commands.length === 0) return d.trim();

  const isAxisAligned = Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9;
  const det = m.a * m.d - m.b * m.c;
  const tx = (x: number, y: number) => m.a * x + m.c * y + m.e;
  const ty = (x: number, y: number) => m.b * x + m.d * y + m.f;

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const out: string[] = [];

  for (const { code, args } of commands) {
    const isRel = code === code.toLowerCase();
    const upper = code.toUpperCase();
    switch (upper) {
      case "M": {
        cx = isRel ? cx + args[0]! : args[0]!;
        cy = isRel ? cy + args[1]! : args[1]!;
        sx = cx;
        sy = cy;
        out.push(`M${print(tx(cx, cy))} ${print(ty(cx, cy))}`);
        break;
      }
      case "L": {
        cx = isRel ? cx + args[0]! : args[0]!;
        cy = isRel ? cy + args[1]! : args[1]!;
        out.push(`L${print(tx(cx, cy))} ${print(ty(cx, cy))}`);
        break;
      }
      case "T": {
        cx = isRel ? cx + args[0]! : args[0]!;
        cy = isRel ? cy + args[1]! : args[1]!;
        out.push(`T${print(tx(cx, cy))} ${print(ty(cx, cy))}`);
        break;
      }
      case "H": {
        cx = isRel ? cx + args[0]! : args[0]!;
        if (isAxisAligned) {
          out.push(`H${print(tx(cx, cy))}`);
        } else {
          out.push(`L${print(tx(cx, cy))} ${print(ty(cx, cy))}`);
        }
        break;
      }
      case "V": {
        cy = isRel ? cy + args[0]! : args[0]!;
        if (isAxisAligned) {
          out.push(`V${print(ty(cx, cy))}`);
        } else {
          out.push(`L${print(tx(cx, cy))} ${print(ty(cx, cy))}`);
        }
        break;
      }
      case "Q":
      case "S": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const nx = isRel ? cx + args[2]! : args[2]!;
        const ny = isRel ? cy + args[3]! : args[3]!;
        cx = nx;
        cy = ny;
        out.push(
          `${upper}${print(tx(x1, y1))} ${print(ty(x1, y1))} ${print(tx(nx, ny))} ${print(ty(nx, ny))}`
        );
        break;
      }
      case "C": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const x2 = isRel ? cx + args[2]! : args[2]!;
        const y2 = isRel ? cy + args[3]! : args[3]!;
        const nx = isRel ? cx + args[4]! : args[4]!;
        const ny = isRel ? cy + args[5]! : args[5]!;
        cx = nx;
        cy = ny;
        out.push(
          `C${print(tx(x1, y1))} ${print(ty(x1, y1))} ${print(tx(x2, y2))} ${print(ty(x2, y2))} ${print(tx(nx, ny))} ${print(ty(nx, ny))}`
        );
        break;
      }
      case "A": {
        const nx = isRel ? cx + args[5]! : args[5]!;
        const ny = isRel ? cy + args[6]! : args[6]!;
        if (forCompound && isAxisAligned && m.a > 0 && m.a === m.d) {
          out.push(
            `A${print(args[0]! * m.a)} ${print(args[1]! * m.a)} ${args.slice(2, 5).join(" ")} ${print(tx(nx, ny))} ${print(ty(nx, ny))}`
          );
          cx = nx;
          cy = ny;
          break;
        }
        out.push(
          transformArcByMatrix(
            cx,
            cy,
            args[0]!,
            args[1]!,
            args[2]!,
            args[3]!,
            args[4]!,
            nx,
            ny,
            m,
            det,
            tx,
            ty,
            print
          )
        );
        cx = nx;
        cy = ny;
        break;
      }
      case "Z": {
        cx = sx;
        cy = sy;
        out.push("Z");
        break;
      }
    }
  }

  return out.join(" ");
};

export const applySimpleTransformToPathD = (d: string, transform: SimpleSvgTransform): string =>
  applyTransformToPathD(d, transform);

const addQuadraticExtrema = (
  p0: number,
  p1: number,
  p2: number,
  include: (val: number) => void
) => {
  include(p0);
  include(p2);
  const denom = p0 - 2 * p1 + p2;
  if (Math.abs(denom) > 1e-12) {
    const t = (p0 - p1) / denom;
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      include(mt * mt * p0 + 2 * mt * t * p1 + t * t * p2);
    }
  }
};

const addCubicExtrema = (
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  include: (val: number) => void
) => {
  include(p0);
  include(p3);
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;

  const evalAt = (t: number) => {
    if (t <= 0 || t >= 1) return;
    const mt = 1 - t;
    include(mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3);
  };

  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) evalAt(-c / b);
    return;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return;
  const root = Math.sqrt(disc);
  evalAt((-b + root) / (2 * a));
  evalAt((-b - root) / (2 * a));
};

interface ArcCenterParams {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  cosPhi: number;
  sinPhi: number;
  theta1: number;
  deltaTheta: number;
}

const resolveArcCenterParams = (
  x0: number,
  y0: number,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: number,
  sweep: number,
  x1: number,
  y1: number
): ArcCenterParams | null => {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9 || (Math.abs(x0 - x1) < 1e-9 && Math.abs(y0 - y1) < 1e-9)) return null;

  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x0 - x1) / 2;
  const dy2 = (y0 - y1) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const num = Math.max(0, rxSq * rySq - rxSq * y1pSq - rySq * x1pSq);
  const den = rxSq * y1pSq + rySq * x1pSq;
  const coef = (largeArc === sweep ? -1 : 1) * (den > 1e-12 ? Math.sqrt(num / den) : 0);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (x0 + x1) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y0 + y1) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = mag > 1e-12 ? Math.min(1, Math.max(-1, dot / mag)) : 1;
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(ratio);
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vecAngle(1, 0, ux, uy);
  let deltaTheta = vecAngle(ux, uy, vx, vy);
  if (!sweep && deltaTheta > 0) deltaTheta -= 2 * Math.PI;
  if (sweep && deltaTheta < 0) deltaTheta += 2 * Math.PI;

  return { cx, cy, rx, ry, cosPhi, sinPhi, theta1, deltaTheta };
};

const evaluateArcCenterPoint = (params: ArcCenterParams, t: number): SvgPathPoint => {
  const angle = params.theta1 + params.deltaTheta * t;
  const ex = params.rx * Math.cos(angle);
  const ey = params.ry * Math.sin(angle);
  return {
    x: params.cx + params.cosPhi * ex - params.sinPhi * ey,
    y: params.cy + params.sinPhi * ex + params.cosPhi * ey
  };
};

const addArcBounds = (
  x0: number,
  y0: number,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: number,
  sweep: number,
  x1: number,
  y1: number,
  includePoint: (x: number, y: number) => void
) => {
  includePoint(x0, y0);
  includePoint(x1, y1);
  const params = resolveArcCenterParams(x0, y0, rxIn, ryIn, xAxisRotDeg, largeArc, sweep, x1, y1);
  if (!params) return;

  // 旋转椭圆的 x/y 极值分别位于导数为零的两个对径点。只取实际扫过的弧段，避免等距采样漏掉边缘。
  const { rx, ry, sinPhi, cosPhi, theta1, deltaTheta } = params;
  const turn = 2 * Math.PI;
  const xAngle = Math.atan2(-ry * sinPhi, rx * cosPhi);
  const yAngle = Math.atan2(ry * cosPhi, rx * sinPhi);
  for (const angle of [xAngle, xAngle + Math.PI, yAngle, yAngle + Math.PI]) {
    const offset = (angle - theta1) * Math.sign(deltaTheta);
    const sweepAngle = ((offset % turn) + turn) % turn;
    if (sweepAngle > 0 && sweepAngle < Math.abs(deltaTheta)) {
      const pt = evaluateArcCenterPoint(params, sweepAngle / Math.abs(deltaTheta));
      includePoint(pt.x, pt.y);
    }
  }
};

export const computePathBoundingBox = (d: string): PathBoundingBox | null => {
  const commands = parseSvgPathCommands(d);
  if (commands.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includeX = (x: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  };
  const includeY = (y: number) => {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  const includePoint = (x: number, y: number) => {
    includeX(x);
    includeY(y);
  };

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastControlX = 0;
  let lastControlY = 0;
  let prevCmd = "";

  for (const { code, args } of commands) {
    const isRel = code === code.toLowerCase();
    const upper = code.toUpperCase();
    switch (upper) {
      case "M": {
        cx = isRel ? cx + args[0]! : args[0]!;
        cy = isRel ? cy + args[1]! : args[1]!;
        sx = cx;
        sy = cy;
        includePoint(cx, cy);
        break;
      }
      case "L": {
        const nx = isRel ? cx + args[0]! : args[0]!;
        const ny = isRel ? cy + args[1]! : args[1]!;
        includePoint(cx, cy);
        includePoint(nx, ny);
        cx = nx;
        cy = ny;
        break;
      }
      case "H": {
        const nx = isRel ? cx + args[0]! : args[0]!;
        includePoint(cx, cy);
        includePoint(nx, cy);
        cx = nx;
        break;
      }
      case "V": {
        const ny = isRel ? cy + args[0]! : args[0]!;
        includePoint(cx, cy);
        includePoint(cx, ny);
        cy = ny;
        break;
      }
      case "C": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const x2 = isRel ? cx + args[2]! : args[2]!;
        const y2 = isRel ? cy + args[3]! : args[3]!;
        const nx = isRel ? cx + args[4]! : args[4]!;
        const ny = isRel ? cy + args[5]! : args[5]!;
        addCubicExtrema(cx, x1, x2, nx, includeX);
        addCubicExtrema(cy, y1, y2, ny, includeY);
        lastControlX = x2;
        lastControlY = y2;
        cx = nx;
        cy = ny;
        break;
      }
      case "S": {
        const x1 = prevCmd === "C" || prevCmd === "S" ? 2 * cx - lastControlX : cx;
        const y1 = prevCmd === "C" || prevCmd === "S" ? 2 * cy - lastControlY : cy;
        const x2 = isRel ? cx + args[0]! : args[0]!;
        const y2 = isRel ? cy + args[1]! : args[1]!;
        const nx = isRel ? cx + args[2]! : args[2]!;
        const ny = isRel ? cy + args[3]! : args[3]!;
        addCubicExtrema(cx, x1, x2, nx, includeX);
        addCubicExtrema(cy, y1, y2, ny, includeY);
        lastControlX = x2;
        lastControlY = y2;
        cx = nx;
        cy = ny;
        break;
      }
      case "Q": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const nx = isRel ? cx + args[2]! : args[2]!;
        const ny = isRel ? cy + args[3]! : args[3]!;
        addQuadraticExtrema(cx, x1, nx, includeX);
        addQuadraticExtrema(cy, y1, ny, includeY);
        lastControlX = x1;
        lastControlY = y1;
        cx = nx;
        cy = ny;
        break;
      }
      case "T": {
        const x1 = prevCmd === "Q" || prevCmd === "T" ? 2 * cx - lastControlX : cx;
        const y1 = prevCmd === "Q" || prevCmd === "T" ? 2 * cy - lastControlY : cy;
        const nx = isRel ? cx + args[0]! : args[0]!;
        const ny = isRel ? cy + args[1]! : args[1]!;
        addQuadraticExtrema(cx, x1, nx, includeX);
        addQuadraticExtrema(cy, y1, ny, includeY);
        lastControlX = x1;
        lastControlY = y1;
        cx = nx;
        cy = ny;
        break;
      }
      case "A": {
        const nx = isRel ? cx + args[5]! : args[5]!;
        const ny = isRel ? cy + args[6]! : args[6]!;
        addArcBounds(cx, cy, args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, nx, ny, includePoint);
        cx = nx;
        cy = ny;
        break;
      }
      case "Z": {
        cx = sx;
        cy = sy;
        break;
      }
    }
    prevCmd = upper;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY)
  };
};

// ============================================================================
// viewBox 规范化与 public/bas.js width < 1 截断防护
// ============================================================================

export type ViewBoxTuple = readonly [number, number, number, number];

export const parseViewBox = (raw: string | undefined, strict = false): ViewBoxTuple | null => {
  if (!raw) return null;
  const nums = strict ? parseTransformNumberList(raw) : parsePointNumbers(raw);
  if (nums?.length !== 4) return null;
  const [minX, minY, width, height] = nums;
  if (width! <= 0 || height! <= 0) return null;
  return [minX!, minY!, width!, height!];
};

export const formatViewBox = (minX: number, minY: number, width: number, height: number): string =>
  `${formatNum(minX)} ${formatNum(minY)} ${formatNum(width)} ${formatNum(height)}`;

/** 将含逗号或多余空白的 viewBox 规范化为单空格 4 数值，规避 bas.js `viewBox.split(" ")[2]` 错位成 NaN。 */
export const normalizeViewBoxString = (raw: string | undefined): string | null => {
  const parsed = parseViewBox(raw);
  if (!parsed) return null;
  return formatViewBox(parsed[0], parsed[1], parsed[2], parsed[3]);
};

export interface AutoViewBoxResult {
  viewBox: string;
  d: string;
  scaled: boolean;
  scaleFactor: number;
}

/**
 * 计算路径的紧凑单空格 viewBox。
 * 若计算出的宽度 < 1，同步等比放大路径与 viewBox 使宽度 >= 100，规避 public/bas.js `parseInt(w, 10)` 截断为 0 导致图形消失。
 */
export const computeAutoPathViewBox = (d: string, strokeWidth = 0, minHeight = 0): AutoViewBoxResult | null => {
  const box = computePathBoundingBox(d);
  if (!box) return null;
  const pad = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth / 2 : 0;
  let minX = box.minX - pad;
  let minY = box.minY - pad;
  let width = box.width + pad * 2;
  let height = box.height + pad * 2;

  // 水平/垂直线段单维为 0 时补最小可见厚度
  if (width <= 1e-6 && height <= 1e-6) {
    width = 1;
    height = 1;
  } else if (width <= 1e-6) {
    const thickness = Math.max(1, height * 0.02);
    minX -= thickness / 2;
    width = thickness;
  } else if (height <= 1e-6) {
    const thickness = Math.max(1, width * 0.02);
    minY -= thickness / 2;
    height = thickness;
  }

  let scaleFactor = 1;
  let nextD = d.trim();
  if (width < 1) {
    scaleFactor = Math.ceil(100 / width);
    minX *= scaleFactor;
    minY *= scaleFactor;
    width *= scaleFactor;
    height *= scaleFactor;
    nextD = applySimpleTransformToPathD(nextD, { scale: scaleFactor, tx: 0, ty: 0 });
  }

  return {
    viewBox: formatViewBox(minX, minY, width, Math.max(height, minHeight)),
    d: nextD,
    scaled: scaleFactor !== 1,
    scaleFactor
  };
};

export type SvgPathGeometryOp = "flip-x" | "flip-y" | "rotate-90" | "rotate-270";

export interface SvgPathGeometryTransformResult {
  d: string;
  viewBox?: string;
  scaled?: boolean;
  scaleFactor?: number;
}

/**
 * 围绕 viewBox（缺失或非法时回退路径包围盒）中心执行离散正交变换并烘焙回路径 `d` 与 `viewBox`。
 * - `flip-x` / `flip-y`：水平/垂直镜像，保持 `viewBox` 尺寸不变（规范化输出）；
 * - `rotate-90` / `rotate-270`：顺/逆时针旋转 90°，围绕中心同步交换 `viewBox` 宽高；
 * - 若变换后 `viewBox` 宽度 `< 1`，同步等比放大 `d` 与 `viewBox` 使宽度 `>= 100`，规避 `public/bas.js` `parseInt(..., 10)` 截断为 `0`。
 */
export const transformSvgPathGeometry = (
  d: string,
  viewBox: string | undefined,
  op: SvgPathGeometryOp
): SvgPathGeometryTransformResult | null => {
  if (parseSvgPathCommands(d).length === 0) return null;

  const parsedViewBox = parseViewBox(viewBox);
  let cx: number;
  let cy: number;
  if (parsedViewBox) {
    const [vx, vy, vw, vh] = parsedViewBox;
    cx = vx + vw / 2;
    cy = vy + vh / 2;
  } else {
    const box = computePathBoundingBox(d);
    if (!box) return null;
    cx = box.minX + box.width / 2;
    cy = box.minY + box.height / 2;
  }

  let matrix: SvgTransformMatrix;
  switch (op) {
    case "flip-x":
      matrix = { a: -1, b: 0, c: 0, d: 1, e: 2 * cx, f: 0 };
      break;
    case "flip-y":
      matrix = { a: 1, b: 0, c: 0, d: -1, e: 0, f: 2 * cy };
      break;
    case "rotate-90":
      matrix = { a: 0, b: 1, c: -1, d: 0, e: cx + cy, f: cy - cx };
      break;
    case "rotate-270":
      matrix = { a: 0, b: -1, c: 1, d: 0, e: cx - cy, f: cy + cx };
      break;
  }

  if (!parsedViewBox) {
    return { d: applyTransformToPathD(d, matrix) };
  }

  const [vx, vy, vw, vh] = parsedViewBox;
  let [nextVx, nextVy, nextVw, nextVh] =
    op === "flip-x" || op === "flip-y"
      ? [vx, vy, vw, vh]
      : [cx - vh / 2, cy - vw / 2, vh, vw];

  if (nextVw < 1) {
    const scaleFactor = Math.ceil(100 / nextVw);
    nextVx *= scaleFactor;
    nextVy *= scaleFactor;
    nextVw *= scaleFactor;
    nextVh *= scaleFactor;
    const scaledMatrix = composeSvgTransforms(
      { a: scaleFactor, b: 0, c: 0, d: scaleFactor, e: 0, f: 0 },
      matrix
    );
    return {
      d: applyTransformToPathD(d, scaledMatrix),
      viewBox: formatViewBox(nextVx, nextVy, nextVw, nextVh),
      scaled: true,
      scaleFactor
    };
  }

  return {
    d: applyTransformToPathD(d, matrix),
    viewBox: formatViewBox(nextVx, nextVy, nextVw, nextVh)
  };
};

// ============================================================================
// CSS 颜色与透明度提取
// ============================================================================

const CSS_NAMED_COLORS: Readonly<Record<string, number>> = {
  aliceblue: 0xf0f8ff,
  antiquewhite: 0xfaebd7,
  aquamarine: 0x7fffd4,
  azure: 0xf0ffff,
  bisque: 0xffe4c4,
  blanchedalmond: 0xffebcd,
  blueviolet: 0x8a2be2,
  burlywood: 0xdeb887,
  cadetblue: 0x5f9ea0,
  chartreuse: 0x7fff00,
  cornflowerblue: 0x6495ed,
  cornsilk: 0xfff8dc,
  darkblue: 0x00008b,
  darkcyan: 0x008b8b,
  darkgoldenrod: 0xb8860b,
  darkgreen: 0x006400,
  darkkhaki: 0xbdb76b,
  darkmagenta: 0x8b008b,
  darkolivegreen: 0x556b2f,
  darkorange: 0xff8c00,
  darkorchid: 0x9932cc,
  darkred: 0x8b0000,
  darksalmon: 0xe9967a,
  darkseagreen: 0x8fbc8f,
  darkslateblue: 0x483d8b,
  darkslategray: 0x2f4f4f,
  darkslategrey: 0x2f4f4f,
  darkturquoise: 0x00ced1,
  darkviolet: 0x9400d3,
  deeppink: 0xff1493,
  deepskyblue: 0x00bfff,
  dimgray: 0x696969,
  dimgrey: 0x696969,
  dodgerblue: 0x1e90ff,
  firebrick: 0xb22222,
  floralwhite: 0xfffaf0,
  forestgreen: 0x228b22,
  gainsboro: 0xdcdcdc,
  ghostwhite: 0xf8f8ff,
  goldenrod: 0xdaa520,
  greenyellow: 0xadff2f,
  honeydew: 0xf0fff0,
  hotpink: 0xff69b4,
  indianred: 0xcd5c5c,
  lavender: 0xe6e6fa,
  lavenderblush: 0xfff0f5,
  lawngreen: 0x7cfc00,
  lemonchiffon: 0xfffacd,
  lightblue: 0xadd8e6,
  lightcoral: 0xf08080,
  lightcyan: 0xe0ffff,
  lightgoldenrodyellow: 0xfafad2,
  lightgreen: 0x90ee90,
  lightpink: 0xffb6c1,
  lightsalmon: 0xffa07a,
  lightseagreen: 0x20b2aa,
  lightskyblue: 0x87cefa,
  lightslategray: 0x778899,
  lightslategrey: 0x778899,
  lightsteelblue: 0xb0c4de,
  lightyellow: 0xffffe0,
  limegreen: 0x32cd32,
  linen: 0xfaf0e6,
  mediumaquamarine: 0x66cdaa,
  mediumblue: 0x0000cd,
  mediumorchid: 0xba55d3,
  mediumpurple: 0x9370db,
  mediumseagreen: 0x3cb371,
  mediumslateblue: 0x7b68ee,
  mediumspringgreen: 0x00fa9a,
  mediumturquoise: 0x48d1cc,
  mediumvioletred: 0xc71585,
  midnightblue: 0x191970,
  mintcream: 0xf5fffa,
  mistyrose: 0xffe4e1,
  moccasin: 0xffe4b5,
  navajowhite: 0xffdead,
  oldlace: 0xfdf5e6,
  olivedrab: 0x6b8e23,
  orangered: 0xff4500,
  orchid: 0xda70d6,
  palegoldenrod: 0xeee8aa,
  palegreen: 0x98fb98,
  paleturquoise: 0xafeeee,
  palevioletred: 0xdb7093,
  papayawhip: 0xffefd5,
  peachpuff: 0xffdab9,
  peru: 0xcd853f,
  plum: 0xdda0dd,
  powderblue: 0xb0e0e6,
  rebeccapurple: 0x663399,
  rosybrown: 0xbc8f8f,
  royalblue: 0x4169e1,
  saddlebrown: 0x8b4513,
  sandybrown: 0xf4a460,
  seagreen: 0x2e8b57,
  seashell: 0xfff5ee,
  sienna: 0xa0522d,
  slateblue: 0x6a5acd,
  slategray: 0x708090,
  slategrey: 0x708090,
  snow: 0xfffafa,
  springgreen: 0x00ff7f,
  tan: 0xd2b48c,
  thistle: 0xd8bfd8,
  wheat: 0xf5deb3,
  whitesmoke: 0xf5f5f5,
  yellowgreen: 0x9acd32,
  black: 0x000000,
  white: 0xffffff,
  red: 0xff0000,
  green: 0x008000,
  lime: 0x00ff00,
  blue: 0x0000ff,
  yellow: 0xffff00,
  cyan: 0x00ffff,
  aqua: 0x00ffff,
  magenta: 0xff00ff,
  fuchsia: 0xff00ff,
  gray: 0x808080,
  grey: 0x808080,
  silver: 0xc0c0c0,
  maroon: 0x800000,
  olive: 0x808000,
  purple: 0x800080,
  teal: 0x008080,
  navy: 0x000080,
  orange: 0xffa500,
  pink: 0xffc0cb,
  gold: 0xffd700,
  coral: 0xff7f50,
  tomato: 0xff6347,
  skyblue: 0x87ceeb,
  steelblue: 0x4682b4,
  indigo: 0x4b0082,
  violet: 0xee82ee,
  brown: 0xa52a2a,
  beige: 0xf5f5dc,
  ivory: 0xfffff0,
  khaki: 0xf0e68c,
  salmon: 0xfa8072,
  turquoise: 0x40e0d0,
  crimson: 0xdc143c,
  chocolate: 0xd2691e,
  darkgray: 0xa9a9a9,
  darkgrey: 0xa9a9a9,
  lightgray: 0xd3d3d3,
  lightgrey: 0xd3d3d3
};

export type ParsedSvgPaint =
  | { kind: "color"; color: number; alpha: number }
  | { kind: "currentColor" }
  | { kind: "none" }
  | { kind: "url" };

const parseRgbChannel = (token: string): number | null => {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    return Math.round(clamp01(pct / 100) * 255);
  }
  const num = Number.parseFloat(trimmed);
  if (!Number.isFinite(num)) return null;
  return Math.min(255, Math.max(0, Math.round(num)));
};

export const parseSvgAlpha = (raw: string | undefined, fallback = 1): number => {
  if (raw === undefined || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? clamp01(pct / 100) : fallback;
  }
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) ? clamp01(num) : fallback;
};

const parseHsl = (inner: string): ParsedSvgPaint | null => {
  const [channels, alpha, extra] = inner.split("/");
  const legacy = inner.includes(",");
  if (extra !== undefined || (legacy && alpha !== undefined)) return null;
  const parts = legacy ? inner.split(",").map(s => s.trim()) : channels!.trim().split(/\s+/);
  if (parts.length !== 3 && !(legacy && parts.length === 4)) return null;
  const angle = parts[0]!.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/);
  if (!angle) return null;
  const unit = angle[2];
  const degrees = Number(angle[1]) * (unit === "rad" ? 180 / Math.PI : unit === "turn" ? 360 : unit === "grad" ? 0.9 : 1);
  const opacity = (alpha ?? parts[3] ?? "1").trim();
  const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/;
  if (![parts[1]!, parts[2]!, opacity].every(v => numeric.test(v) && Number.isFinite(parseFloat(v)))) return null;
  if (!Number.isFinite(degrees) || (legacy && !(parts[1]!.endsWith("%") && parts[2]!.endsWith("%")))) return null;
  // CSS Color 4 HSL to sRGB, hue normalized to twelve 30-degree sectors.
  const hue = ((degrees % 360 + 360) % 360) / 30;
  const s = clamp01(parseFloat(parts[1]!) / 100);
  const l = clamp01(parseFloat(parts[2]!) / 100);
  const a = s * Math.min(l, 1 - l);
  const channel = (offset: number) => {
    const k = (offset + hue) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return { kind: "color", color: (channel(0) << 16) | (channel(8) << 8) | channel(4), alpha: parseSvgAlpha(opacity) };
};

export const parseSvgColor = (raw: string | undefined): ParsedSvgPaint | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (lower === "none" || lower === "transparent") return { kind: "none" };
  if (lower.startsWith("url(")) return { kind: "url" };
  if (lower === "currentcolor") return { kind: "currentColor" };
  if (Object.prototype.hasOwnProperty.call(CSS_NAMED_COLORS, lower)) {
    return { kind: "color", color: CSS_NAMED_COLORS[lower]!, alpha: 1 };
  }
  const hsl = lower.match(/^hsla?\(([^)]+)\)$/);
  if (hsl) return parseHsl(hsl[1]!);

  const hex = lower.match(/^#([\da-f]+)$/)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { kind: "color", color: (r << 16) + (g << 8) + b, alpha: Number(a.toFixed(4)) };
    }
    if (hex.length === 6 || hex.length === 8) {
      const color = Number.parseInt(hex.slice(0, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { kind: "color", color, alpha: Number(a.toFixed(4)) };
    }
    return null;
  }

  const rgbMatch = lower.match(/^rgba?\(\s*([^)]+)\s*\)$/);
  if (rgbMatch) {
    const inner = rgbMatch[1]!.trim().replace(/\s*\/\s*/g, " ");
    const parts = inner.includes(",") ? inner.split(",") : inner.split(/\s+/);
    if (parts.length < 3 || parts.length > 4) return null;
    const r = parseRgbChannel(parts[0]!);
    const g = parseRgbChannel(parts[1]!);
    const b = parseRgbChannel(parts[2]!);
    if (r === null || g === null || b === null) return null;
    const alpha = parts.length === 4 ? parseSvgAlpha(parts[3], 1) : 1;
    return { kind: "color", color: (r << 16) + (g << 8) + b, alpha };
  }

  return null;
};

const escapeXmlAttribute = (text: string) => text
  .replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")
  .replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Standalone geometry in local SVG units. Project placement and animation stay in the editor. */
export const serializePathDanmuToSvg = (path: PathDanmu): string => {
  const d = path.d?.trim() ?? "";
  const width = Number.isFinite(path.borderWidth) ? Math.max(0, path.borderWidth!) : BAS_PATH_DEFAULTS.borderWidth;
  const alpha = (value: number | undefined) => Number.isFinite(value) ? clamp01(value!) : 1;
  const fill = alpha(path.fillAlpha);
  const stroke = width > 0 ? alpha(path.borderAlpha) : 0;
  const hex = (value: unknown, fallback: number) =>
    `#${((normalizeColor(value) ?? fallback) & 0xffffff).toString(16).padStart(6, "0")}`;
  const explicit = parseViewBox(path.viewBox, true);
  const auto = explicit ? null : computeAutoPathViewBox(d, width);
  const viewBox = explicit ?? parseViewBox(auto?.viewBox) ?? [0, 0, 100, 100];
  const attrs = [
    `d="${escapeXmlAttribute(auto?.d ?? d)}"`,
    `fill="${fill ? hex(path.fillColor, BAS_PATH_DEFAULTS.fillColor) : "none"}"`,
    `stroke="${stroke ? hex(path.borderColor, BAS_PATH_DEFAULTS.borderColor) : "none"}"`
  ];
  if (stroke) attrs.push(`stroke-width="${width * (auto?.scaleFactor ?? 1)}"`);
  if (fill && fill < 1) attrs.push(`fill-opacity="${fill}"`);
  if (stroke && stroke < 1) attrs.push(`stroke-opacity="${stroke}"`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(" ")}" width="${viewBox[2]}" height="${viewBox[3]}">\n` +
    `  <path ${attrs.join(" ")}/>\n</svg>\n`;
};

// ============================================================================
// 多图元规范化与 SVG 导入数据结构
// ============================================================================

export type SvgImportWarningCode =
  | "invalidSvg"
  | "emptySvg"
  | "unsupportedElement"
  | "unsupportedTransform"
  | "unsupportedPaint"
  | "pathLimitExceeded";

export interface SvgImportWarning {
  code: SvgImportWarningCode;
  params?: Record<string, string | number>;
}

export interface RawSvgShapeDescriptor {
  tag: "path" | "rect" | "circle" | "ellipse" | "line" | "polyline" | "polygon";
  name?: string;
  attrs: Record<string, string>;
  fill?: string;
  fillOpacity?: string;
  stroke?: string;
  strokeOpacity?: string;
  strokeWidth?: string;
  opacity?: string;
  transform?: SvgTransformInput;
}

export interface SvgImportedPathItem {
  name: string;
  resource: Omit<PathDanmu, "id">;
}

export interface SvgImportResult {
  paths: SvgImportedPathItem[];
  warnings: SvgImportWarning[];
}

const parseOptionalNumber = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !raw.trim()) return undefined;
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? num : undefined;
};

const convertRawShapeToD = (shape: RawSvgShapeDescriptor): string | null => {
  const { tag, attrs } = shape;
  switch (tag) {
    case "path": {
      const d = attrs.d?.trim();
      return d && parseSvgPathCommands(d).length > 0 ? d : null;
    }
    case "rect":
      return rectToPathD({
        x: parseOptionalNumber(attrs.x),
        y: parseOptionalNumber(attrs.y),
        width: parseOptionalNumber(attrs.width) ?? 0,
        height: parseOptionalNumber(attrs.height) ?? 0,
        rx: parseOptionalNumber(attrs.rx),
        ry: parseOptionalNumber(attrs.ry)
      });
    case "circle":
      return circleToPathD({
        cx: parseOptionalNumber(attrs.cx),
        cy: parseOptionalNumber(attrs.cy),
        r: parseOptionalNumber(attrs.r) ?? 0
      });
    case "ellipse":
      return ellipseToPathD({
        cx: parseOptionalNumber(attrs.cx),
        cy: parseOptionalNumber(attrs.cy),
        rx: parseOptionalNumber(attrs.rx) ?? 0,
        ry: parseOptionalNumber(attrs.ry) ?? 0
      });
    case "line":
      return lineToPathD({
        x1: parseOptionalNumber(attrs.x1),
        y1: parseOptionalNumber(attrs.y1),
        x2: parseOptionalNumber(attrs.x2),
        y2: parseOptionalNumber(attrs.y2)
      });
    case "polyline":
      return attrs.points ? polylineToPathD(attrs.points) : null;
    case "polygon":
      return attrs.points ? polygonToPathD(attrs.points) : null;
  }
};

export const normalizeSvgImportElements = (input: {
  shapes: RawSvgShapeDescriptor[];
  rootViewBox?: string;
  rootWidth?: number;
  rootHeight?: number;
  baseName?: string;
  referenceSize?: CoordinateReferenceSize;
  maxPaths?: number;
  initialWarnings?: SvgImportWarning[];
}): SvgImportResult => {
  const reference = input.referenceSize ?? DEFAULT_COORDINATE_REFERENCE;
  const maxPaths = input.maxPaths !== undefined && Number.isFinite(input.maxPaths)
    ? Math.max(0, Math.min(MAX_SVG_IMPORT_PATHS, Math.trunc(input.maxPaths)))
    : MAX_SVG_IMPORT_PATHS;
  const baseName = input.baseName?.trim() || "svg";
  const warnings: SvgImportWarning[] = [...(input.initialWarnings ?? [])];

  type PreparedShape = {
    name: string;
    d: string;
    fillColor: number;
    fillAlpha: number;
    borderColor: number;
    borderAlpha: number;
    borderWidth: number;
  };

  const prepared: PreparedShape[] = [];
  // Instances of the same source shape share attributes but have independent styles and matrices.
  const geometry = new WeakMap<RawSvgShapeDescriptor["attrs"], { tag: RawSvgShapeDescriptor["tag"]; d: string | null }>();
  let totalCount = 0;
  let reportedUrlPaint = false;

  for (let i = 0; i < input.shapes.length; i += 1) {
    const shape = input.shapes[i]!;
    const cached = geometry.get(shape.attrs);
    const rawD = cached?.tag === shape.tag ? cached.d : convertRawShapeToD(shape);
    if (cached?.tag !== shape.tag) geometry.set(shape.attrs, { tag: shape.tag, d: rawD });
    if (!rawD) continue;
    // Count valid instances for the warning, but never transform discarded geometry.
    if (++totalCount > maxPaths) continue;

    const transform = shape.transform ?? IDENTITY_SVG_TRANSFORM;
    const transformedD = applyTransformToPathD(rawD, transform);
    const strokeScale = getSvgTransformScaleFactor(transform);
    const baseOpacity = parseSvgAlpha(shape.opacity, 1);

    // SVG 规范：未显式声明 fill 时默认为黑色 #000000；line 默认无填充。
    const defaultFill = shape.tag === "line" ? "none" : "#000000";
    const fillParsed = parseSvgColor(shape.fill ?? defaultFill);
    let fillColor = 0x000000;
    let fillAlpha = 0;
    if (fillParsed?.kind === "url") {
      if (!reportedUrlPaint) {
        reportedUrlPaint = true;
        warnings.push({ code: "unsupportedPaint" });
      }
      fillColor = 0x000000;
      fillAlpha = Number(clamp01(baseOpacity * parseSvgAlpha(shape.fillOpacity, 1)).toFixed(4));
    } else if (fillParsed?.kind === "color") {
      fillColor = fillParsed.color;
      fillAlpha = clamp01(fillParsed.alpha * baseOpacity * parseSvgAlpha(shape.fillOpacity, 1));
    } else {
      fillAlpha = 0;
    }

    const strokeParsed = parseSvgColor(shape.stroke);
    let borderColor = 0x000000;
    let borderAlpha = 1;
    let borderWidth = 0;
    if (strokeParsed?.kind === "url") {
      if (!reportedUrlPaint) {
        reportedUrlPaint = true;
        warnings.push({ code: "unsupportedPaint" });
      }
      borderWidth = Number(((parseOptionalNumber(shape.strokeWidth) ?? 1) * strokeScale).toFixed(4));
      borderAlpha = Number(clamp01(baseOpacity * parseSvgAlpha(shape.strokeOpacity, 1)).toFixed(4));
    } else if (strokeParsed?.kind === "color") {
      borderColor = strokeParsed.color;
      const rawStrokeW = parseOptionalNumber(shape.strokeWidth) ?? 1;
      borderWidth = rawStrokeW > 0 ? (strokeScale === 1 ? rawStrokeW : Number((rawStrokeW * strokeScale).toFixed(4))) : 0;
      borderAlpha = clamp01(strokeParsed.alpha * baseOpacity * parseSvgAlpha(shape.strokeOpacity, 1));
    }

    prepared.push({
      name: shape.name?.trim() || `${baseName}_${prepared.length + 1}`,
      d: transformedD,
      fillColor,
      fillAlpha,
      borderColor,
      borderAlpha,
      borderWidth
    });
  }

  if (totalCount === 0) {
    warnings.push({ code: "emptySvg" });
    return { paths: [], warnings };
  }

  if (totalCount > maxPaths) {
    warnings.push({ code: "pathLimitExceeded", params: { max: maxPaths, total: totalCount } });
  }

  // 解析或自动推导共享 viewBox，保证多路径严格对齐且满足 bas.js 约束。
  const explicitViewBox = parseViewBox(input.rootViewBox);
  let vb = explicitViewBox;
  if (!vb && input.rootWidth && input.rootHeight && input.rootWidth > 0 && input.rootHeight > 0) {
    vb = [0, 0, input.rootWidth, input.rootHeight];
  }
  if (!vb) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const item of prepared) {
      const box = computePathBoundingBox(item.d);
      if (!box) continue;
      const pad = item.borderWidth / 2;
      minX = Math.min(minX, box.minX - pad);
      minY = Math.min(minY, box.minY - pad);
      maxX = Math.max(maxX, box.maxX + pad);
      maxY = Math.max(maxY, box.maxY + pad);
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      const w = Math.max(1e-3, maxX - minX);
      const h = Math.max(1e-3, maxY - minY);
      vb = [minX, minY, w, h];
    } else {
      vb = [0, 0, 100, 100];
    }
  }

  let [vbMinX, vbMinY, vbWidth, vbHeight] = vb;
  let scaleFactor = 1;
  if (vbWidth < 1) {
    scaleFactor = Math.ceil(100 / vbWidth);
    vbMinX *= scaleFactor;
    vbMinY *= scaleFactor;
    vbWidth *= scaleFactor;
    vbHeight *= scaleFactor;
  }

  const normalizedViewBox = explicitViewBox && scaleFactor === 1
    ? vb.join(" ")
    : formatViewBox(vbMinX, vbMinY, vbWidth, vbHeight);

  // 按画布尺寸合理缩放并居中换算为百分比坐标（遵循全局 x/y 仅存 % 红线）。
  const maxFitW = reference.width * 0.4;
  const maxFitH = reference.height * 0.6;
  const fitRatio = Math.min(maxFitW / vbWidth, maxFitH / vbHeight, 1);
  const displayWidthPx = Math.max(24, vbWidth * fitRatio);
  const displayHeightPx = displayWidthPx * (vbHeight / vbWidth);
  const widthPct = `${Number(((displayWidthPx / reference.width) * 100).toFixed(4))}%`;
  const xPct = toPercentCoordinate((reference.width - displayWidthPx) / 2, "x", reference) ?? "0%";
  const yPct = toPercentCoordinate((reference.height - displayHeightPx) / 2, "y", reference) ?? "0%";

  const paths: SvgImportedPathItem[] = prepared.map((item) => {
    const finalD =
      scaleFactor !== 1
        ? applySimpleTransformToPathD(item.d, { scale: scaleFactor, tx: 0, ty: 0 })
        : item.d;
    const finalBorderWidth =
      scaleFactor !== 1 && item.borderWidth > 0
        ? Number((item.borderWidth * scaleFactor).toFixed(4))
        : item.borderWidth;

    return {
      name: item.name,
      resource: {
        type: "path",
        name: item.name,
        d: finalD,
        viewBox: normalizedViewBox,
        x: xPct,
        y: yPct,
        width: widthPct,
        durationMs: 3000,
        fillColor: item.fillColor,
        fillAlpha: item.fillAlpha,
        borderColor: item.borderColor,
        borderAlpha: item.borderAlpha,
        borderWidth: finalBorderWidth
      }
    };
  });

  return { paths, warnings };
};

// ============================================================================
// 画布级路径节点与贝塞尔控制柄编辑模型（纯领域逻辑，无 DOM/Vue 依赖）
// ============================================================================

export interface SvgPathPoint {
  x: number;
  y: number;
}

export type SvgPathPointRole = "anchor" | "cp1" | "cp2";

export type SvgPathSegment =
  | { kind: "M"; x: number; y: number }
  | { kind: "L"; x: number; y: number }
  | { kind: "H"; x: number; y: number }
  | { kind: "V"; x: number; y: number }
  | { kind: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { kind: "S"; x2: number; y2: number; x: number; y: number }
  | { kind: "Q"; x1: number; y1: number; x: number; y: number }
  | { kind: "T"; x: number; y: number }
  | { kind: "A"; rx: number; ry: number; rot: number; largeArc: number; sweep: number; x: number; y: number }
  | { kind: "Z" };

export interface SvgPathEditableControlHandle {
  id: string;
  segmentIndex: number;
  role: "cp1" | "cp2";
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  secondaryAnchorX?: number;
  secondaryAnchorY?: number;
}

export interface SvgPathEditableNode {
  id: string;
  segmentIndex: number;
  command: Exclude<SvgPathSegment["kind"], "Z">;
  subpathIndex: number;
  x: number;
  y: number;
  editable: boolean;
}

export interface SvgPathEditableModel {
  segments: SvgPathSegment[];
  nodes: SvgPathEditableNode[];
  handles: SvgPathEditableControlHandle[];
  hasUnsupportedArcOrReflection: boolean;
}

export interface SvgPathPointTarget {
  segmentIndex: number;
  role: SvgPathPointRole;
}

export interface PathCanvasViewport {
  left: number;
  top: number;
  width: number;
  height: number;
  viewBox: ViewBoxTuple | null;
  fallbackScale?: number;
}

/**
 * 将 `d` 解析为展开绝对坐标的可编辑路径模型，保留 `A` / `S` / `T` 数学语义并在节点序列中映射锚点与控制柄。
 */
export const parseEditableSvgPath = (d: string, strict = false): SvgPathEditableModel => {
  const commands = parseSvgPathCommands(d, strict);
  const segments: SvgPathSegment[] = [];
  const nodes: SvgPathEditableNode[] = [];
  const handles: SvgPathEditableControlHandle[] = [];
  let hasUnsupportedArcOrReflection = false;

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let subpathIndex = -1;

  for (const { code, args } of commands) {
    const isRel = code === code.toLowerCase();
    const upper = code.toUpperCase();
    const segmentIndex = segments.length;

    switch (upper) {
      case "M": {
        subpathIndex += 1;
        cx = isRel ? cx + args[0]! : args[0]!;
        cy = isRel ? cy + args[1]! : args[1]!;
        sx = cx;
        sy = cy;
        segments.push({ kind: "M", x: cx, y: cy });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "M",
          subpathIndex,
          x: cx,
          y: cy,
          editable: true
        });
        break;
      }
      case "L": {
        const nx = isRel ? cx + args[0]! : args[0]!;
        const ny = isRel ? cy + args[1]! : args[1]!;
        cx = nx;
        cy = ny;
        segments.push({ kind: "L", x: nx, y: ny });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "L",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        break;
      }
      case "H": {
        const nx = isRel ? cx + args[0]! : args[0]!;
        cx = nx;
        segments.push({ kind: "H", x: nx, y: cy });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "H",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: cy,
          editable: true
        });
        break;
      }
      case "V": {
        const ny = isRel ? cy + args[0]! : args[0]!;
        cy = ny;
        segments.push({ kind: "V", x: cx, y: ny });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "V",
          subpathIndex: Math.max(0, subpathIndex),
          x: cx,
          y: ny,
          editable: true
        });
        break;
      }
      case "C": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const x2 = isRel ? cx + args[2]! : args[2]!;
        const y2 = isRel ? cy + args[3]! : args[3]!;
        const nx = isRel ? cx + args[4]! : args[4]!;
        const ny = isRel ? cy + args[5]! : args[5]!;
        segments.push({ kind: "C", x1, y1, x2, y2, x: nx, y: ny });
        handles.push(
          {
            id: `handle-${segmentIndex}-cp1`,
            segmentIndex,
            role: "cp1",
            x: x1,
            y: y1,
            anchorX: cx,
            anchorY: cy
          },
          {
            id: `handle-${segmentIndex}-cp2`,
            segmentIndex,
            role: "cp2",
            x: x2,
            y: y2,
            anchorX: nx,
            anchorY: ny
          }
        );
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "C",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        cx = nx;
        cy = ny;
        break;
      }
      case "S": {
        hasUnsupportedArcOrReflection = true;
        const x2 = isRel ? cx + args[0]! : args[0]!;
        const y2 = isRel ? cy + args[1]! : args[1]!;
        const nx = isRel ? cx + args[2]! : args[2]!;
        const ny = isRel ? cy + args[3]! : args[3]!;
        segments.push({ kind: "S", x2, y2, x: nx, y: ny });
        handles.push({
          id: `handle-${segmentIndex}-cp2`,
          segmentIndex,
          role: "cp2",
          x: x2,
          y: y2,
          anchorX: nx,
          anchorY: ny
        });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "S",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        cx = nx;
        cy = ny;
        break;
      }
      case "Q": {
        const x1 = isRel ? cx + args[0]! : args[0]!;
        const y1 = isRel ? cy + args[1]! : args[1]!;
        const nx = isRel ? cx + args[2]! : args[2]!;
        const ny = isRel ? cy + args[3]! : args[3]!;
        segments.push({ kind: "Q", x1, y1, x: nx, y: ny });
        handles.push({
          id: `handle-${segmentIndex}-cp1`,
          segmentIndex,
          role: "cp1",
          x: x1,
          y: y1,
          anchorX: cx,
          anchorY: cy,
          secondaryAnchorX: nx,
          secondaryAnchorY: ny
        });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "Q",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        cx = nx;
        cy = ny;
        break;
      }
      case "T": {
        hasUnsupportedArcOrReflection = true;
        const nx = isRel ? cx + args[0]! : args[0]!;
        const ny = isRel ? cy + args[1]! : args[1]!;
        segments.push({ kind: "T", x: nx, y: ny });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "T",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        cx = nx;
        cy = ny;
        break;
      }
      case "A": {
        hasUnsupportedArcOrReflection = true;
        const nx = isRel ? cx + args[5]! : args[5]!;
        const ny = isRel ? cy + args[6]! : args[6]!;
        segments.push({
          kind: "A",
          rx: args[0]!,
          ry: args[1]!,
          rot: args[2]!,
          largeArc: args[3]!,
          sweep: args[4]!,
          x: nx,
          y: ny
        });
        nodes.push({
          id: `node-${segmentIndex}`,
          segmentIndex,
          command: "A",
          subpathIndex: Math.max(0, subpathIndex),
          x: nx,
          y: ny,
          editable: true
        });
        cx = nx;
        cy = ny;
        break;
      }
      case "Z": {
        cx = sx;
        cy = sy;
        segments.push({ kind: "Z" });
        break;
      }
    }
  }

  return { segments, nodes, handles, hasUnsupportedArcOrReflection };
};

/**
 * 将编辑后的路径段序列序列化为标准 SVG `d` 字符串；
 * 若前置节点位移导致后续 `H`/`V` 隐式坐标不再与前置点对齐，自动升格为 `L` 保持未动顶点坐标不变。
 */
export const serializeEditableSvgPathSegments = (segments: readonly SvgPathSegment[], precision = 3): string => {
  const print = (n: number) => precision === 3 ? formatNum(n) : String(Number(n.toFixed(precision)));
  const out: string[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  for (const seg of segments) {
    switch (seg.kind) {
      case "M":
        cx = seg.x;
        cy = seg.y;
        sx = cx;
        sy = cy;
        out.push(`M${print(cx)} ${print(cy)}`);
        break;
      case "L":
        cx = seg.x;
        cy = seg.y;
        out.push(`L${print(cx)} ${print(cy)}`);
        break;
      case "H":
        if (Math.abs(seg.y - cy) > 1e-6) {
          out.push(`L${print(seg.x)} ${print(seg.y)}`);
        } else {
          out.push(`H${print(seg.x)}`);
        }
        cx = seg.x;
        cy = seg.y;
        break;
      case "V":
        if (Math.abs(seg.x - cx) > 1e-6) {
          out.push(`L${print(seg.x)} ${print(seg.y)}`);
        } else {
          out.push(`V${print(seg.y)}`);
        }
        cx = seg.x;
        cy = seg.y;
        break;
      case "C":
        cx = seg.x;
        cy = seg.y;
        out.push(
          `C${print(seg.x1)} ${print(seg.y1)} ${print(seg.x2)} ${print(seg.y2)} ${print(cx)} ${print(cy)}`
        );
        break;
      case "S":
        cx = seg.x;
        cy = seg.y;
        out.push(`S${print(seg.x2)} ${print(seg.y2)} ${print(cx)} ${print(cy)}`);
        break;
      case "Q":
        cx = seg.x;
        cy = seg.y;
        out.push(`Q${print(seg.x1)} ${print(seg.y1)} ${print(cx)} ${print(cy)}`);
        break;
      case "T":
        cx = seg.x;
        cy = seg.y;
        out.push(`T${print(cx)} ${print(cy)}`);
        break;
      case "A":
        cx = seg.x;
        cy = seg.y;
        out.push(
          `A${print(seg.rx)} ${print(seg.ry)} ${print(seg.rot)} ${seg.largeArc} ${seg.sweep} ${print(cx)} ${print(cy)}`
        );
        break;
      case "Z":
        cx = sx;
        cy = sy;
        out.push("Z");
        break;
    }
  }

  return out.join(" ");
};

/** 更新指定路径段的锚点或控制柄坐标并返回序列化后的新 `d` 字符串。 */
export const updateSvgPathPoint = (
  d: string,
  target: SvgPathPointTarget,
  nextPoint: SvgPathPoint
): string => {
  if (!Number.isFinite(nextPoint.x) || !Number.isFinite(nextPoint.y)) return d;
  const model = parseEditableSvgPath(d);
  const seg = model.segments[target.segmentIndex];
  if (!seg) return d;

  const nextSegments = [...model.segments];
  if (target.role === "anchor") {
    if (seg.kind === "Z") return d;
    if (seg.kind === "H" || seg.kind === "V") {
      nextSegments[target.segmentIndex] = { kind: "L", x: nextPoint.x, y: nextPoint.y };
    } else {
      nextSegments[target.segmentIndex] = { ...seg, x: nextPoint.x, y: nextPoint.y };
    }
  } else if (target.role === "cp1") {
    if (seg.kind === "C" || seg.kind === "Q") {
      nextSegments[target.segmentIndex] = { ...seg, x1: nextPoint.x, y1: nextPoint.y };
    } else {
      return d;
    }
  } else if (target.role === "cp2") {
    if (seg.kind === "C" || seg.kind === "S") {
      nextSegments[target.segmentIndex] = { ...seg, x2: nextPoint.x, y2: nextPoint.y };
    } else {
      return d;
    }
  }

  return serializeEditableSvgPathSegments(nextSegments);
};

/** 按 Shift 约束拖拽点为水平 / 垂直 / 45° 对角线方向。 */
export const constrainPathDragPoint = (
  start: SvgPathPoint,
  current: SvgPathPoint,
  constrain45Deg: boolean
): SvgPathPoint => {
  if (!constrain45Deg) return current;
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  if (dx === 0 && dy === 0) return start;

  const step = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  const normalizedStep = ((step % 8) + 8) % 8;
  if (normalizedStep === 0 || normalizedStep === 4) {
    return { x: current.x, y: start.y };
  }
  if (normalizedStep === 2 || normalizedStep === 6) {
    return { x: start.x, y: current.y };
  }

  const angle = normalizedStep * (Math.PI / 4);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const proj = dx * cos + dy * sin;
  return {
    x: start.x + proj * cos,
    y: start.y + proj * sin
  };
};

/** 钢笔锚点及其入、出控制柄都使用画布逻辑像素。无控制柄的端点为尖角。 */
export interface PenAnchor extends SvgPathPoint {
  incoming?: SvgPathPoint;
  outgoing?: SvgPathPoint;
}

/** 草稿、下一段预览和最终路径共用同一套曲线端点规则。 */
export const penPathData = (anchors: readonly PenAnchor[], closed: boolean): string => {
  const first = anchors[0];
  if (!first) return "";
  const segments: SvgPathSegment[] = [{ kind: "M", x: first.x, y: first.y }];
  // 闭合直边交给 Z；有柄时需要显式的三次曲线回到起点。
  const curvedClose = closed && anchors.length > 1 && (first.incoming || anchors[anchors.length - 1]!.outgoing);
  const edgeCount = anchors.length - 1 + (curvedClose ? 1 : 0);
  for (let i = 1; i <= edgeCount; i++) {
    const from = anchors[i - 1]!;
    const to = anchors[i] ?? first;
    if (from.outgoing || to.incoming) {
      const a = from.outgoing ?? from;
      const b = to.incoming ?? to;
      segments.push({ kind: "C", x1: a.x, y1: a.y, x2: b.x, y2: b.y, x: to.x, y: to.y });
    } else {
      segments.push({ kind: "L", x: to.x, y: to.y });
    }
  }
  if (closed && anchors.length > 1) segments.push({ kind: "Z" });
  return serializeEditableSvgPathSegments(segments);
};

const SVG_DEFAULT_MITER_LIMIT = 4;

export const buildPenPath = (anchors: readonly PenAnchor[], closed: boolean, reference: CoordinateReferenceSize) => {
  const finite = (point: SvgPathPoint) => Number.isFinite(point.x) && Number.isFinite(point.y);
  if (![reference.width, reference.height].every(size => Number.isFinite(size) && size > 0)) return null;
  if (anchors.length < 2 || anchors.some(p => !finite(p) || (p.incoming && !finite(p.incoming)) || (p.outgoing && !finite(p.outgoing)))) return null;
  const first = anchors[0]!;
  if (!anchors.some(p => formatNum(p.x) !== formatNum(first.x) || formatNum(p.y) !== formatNum(first.y))) return null;

  const borderWidth = 2;
  // 为 SVG 默认 miterlimit=4 的尖角留边。整数宽高同时避开 bas.js 对隐式宽度的 parseInt 截断。
  const auto = computeAutoPathViewBox(penPathData(anchors, closed), borderWidth * SVG_DEFAULT_MITER_LIMIT);
  const box = auto && parseViewBox(auto.viewBox);
  if (!auto || !box) return null;
  const [left, top, width, height] = box;
  return {
    d: applySimpleTransformToPathD(auto.d, { scale: 1, tx: -left, ty: -top }),
    viewBox: formatViewBox(0, 0, Math.ceil(width), Math.ceil(height)),
    x: toPercentCoordinate(left, "x", reference)!,
    y: toPercentCoordinate(top, "y", reference)!,
    fillColor: 0xffffff,
    fillAlpha: closed ? 0.7 : 0,
    borderColor: 0x007faf,
    borderWidth,
    borderAlpha: 1
  } satisfies Partial<PathDanmu>;
};

export const resolveViewportMapping = (viewport: PathCanvasViewport) => {
  if (viewport.viewBox) {
    const [vbMinX, vbMinY, vbWidth, vbHeight] = viewport.viewBox;
    if (vbWidth > 0 && vbHeight > 0 && viewport.width > 0 && viewport.height > 0) {
      const uniformScale = Math.min(viewport.width / vbWidth, viewport.height / vbHeight);
      const offsetX = (viewport.width - vbWidth * uniformScale) / 2;
      const offsetY = (viewport.height - vbHeight * uniformScale) / 2;
      return { vbMinX, vbMinY, uniformScale, offsetX, offsetY };
    }
  }
  const fallbackScale = viewport.fallbackScale && viewport.fallbackScale > 0 ? viewport.fallbackScale : 1;
  return { vbMinX: 0, vbMinY: 0, uniformScale: fallbackScale, offsetX: 0, offsetY: 0 };
};

/** 将 `viewBox` 局部坐标映射到画布逻辑像素坐标（对齐 SVG `preserveAspectRatio="xMidYMid meet"`）。 */
export const projectPathPointToCanvas = (
  point: SvgPathPoint,
  viewport: PathCanvasViewport
): SvgPathPoint => {
  const { vbMinX, vbMinY, uniformScale, offsetX, offsetY } = resolveViewportMapping(viewport);
  return {
    x: viewport.left + offsetX + (point.x - vbMinX) * uniformScale,
    y: viewport.top + offsetY + (point.y - vbMinY) * uniformScale
  };
};

/** 将画布逻辑像素坐标反向映射回 `viewBox` 局部坐标。 */
export const unprojectCanvasPointToPath = (
  point: SvgPathPoint,
  viewport: PathCanvasViewport
): SvgPathPoint => {
  const { vbMinX, vbMinY, uniformScale, offsetX, offsetY } = resolveViewportMapping(viewport);
  if (uniformScale <= 1e-9) return { x: vbMinX, y: vbMinY };
  return {
    x: vbMinX + (point.x - viewport.left - offsetX) / uniformScale,
    y: vbMinY + (point.y - viewport.top - offsetY) / uniformScale
  };
};

export interface SvgPathSegmentPreview {
  segmentIndex: number;
  subpathIndex: number;
  kind: Exclude<SvgPathSegment["kind"], "M">;
  start: SvgPathPoint;
  end: SvgPathPoint;
  midpoint: SvgPathPoint;
  segmentD: string;
  canToggleCurve: boolean;
  isCurve: boolean;
  isClosing: boolean;
}

export interface SvgPathSubpathState {
  subpathIndex: number;
  closed: boolean;
  nodeCount: number;
}

export const getSvgPathSubpathStates = (d: string): SvgPathSubpathState[] => {
  const { segments } = parseEditableSvgPath(d);
  const ranges = collectSubpathRanges(segments);
  return ranges.map((range) => {
    let nodeCount = 0;
    for (let i = range.startIndex; i < range.endIndex; i += 1) {
      if (segments[i]!.kind !== "Z") nodeCount += 1;
    }
    const closed = segments[range.endIndex - 1]?.kind === "Z";
    return {
      subpathIndex: range.subpathIndex,
      closed,
      nodeCount
    };
  });
};

export const getSvgPathSegmentPreviews = (d: string): SvgPathSegmentPreview[] => {
  const { segments } = parseEditableSvgPath(d);
  const contexts = resolveSegmentContexts(segments);
  const previews: SvgPathSegmentPreview[] = [];

  for (const ctx of contexts) {
    const seg = ctx.segment;
    if (seg.kind === "M") continue;

    if (seg.kind === "Z") {
      if (Math.hypot(ctx.end.x - ctx.start.x, ctx.end.y - ctx.start.y) <= 1e-6) continue;
      previews.push({
        segmentIndex: ctx.segmentIndex,
        subpathIndex: ctx.subpathIndex,
        kind: "Z",
        start: ctx.start,
        end: ctx.end,
        midpoint: lerpPoint(ctx.start, ctx.end, 0.5),
        segmentD: `M${formatNum(ctx.start.x)} ${formatNum(ctx.start.y)} L${formatNum(ctx.end.x)} ${formatNum(ctx.end.y)}`,
        canToggleCurve: true,
        isCurve: false,
        isClosing: true
      });
      continue;
    }

    if (seg.kind === "L" || seg.kind === "H" || seg.kind === "V") {
      previews.push({
        segmentIndex: ctx.segmentIndex,
        subpathIndex: ctx.subpathIndex,
        kind: seg.kind,
        start: ctx.start,
        end: ctx.end,
        midpoint: lerpPoint(ctx.start, ctx.end, 0.5),
        segmentD: `M${formatNum(ctx.start.x)} ${formatNum(ctx.start.y)} L${formatNum(ctx.end.x)} ${formatNum(ctx.end.y)}`,
        canToggleCurve: true,
        isCurve: false,
        isClosing: false
      });
      continue;
    }

    if (seg.kind === "C" || seg.kind === "S") {
      const cp1 = ctx.resolvedCubicCp1 ?? ctx.start;
      const cp2 = { x: seg.x2, y: seg.y2 };
      const midpoint = evaluateCubicPoint(ctx.start, cp1, cp2, ctx.end, 0.5);
      previews.push({
        segmentIndex: ctx.segmentIndex,
        subpathIndex: ctx.subpathIndex,
        kind: seg.kind,
        start: ctx.start,
        end: ctx.end,
        midpoint,
        segmentD: `M${formatNum(ctx.start.x)} ${formatNum(ctx.start.y)} C${formatNum(cp1.x)} ${formatNum(cp1.y)} ${formatNum(cp2.x)} ${formatNum(cp2.y)} ${formatNum(ctx.end.x)} ${formatNum(ctx.end.y)}`,
        canToggleCurve: true,
        isCurve: true,
        isClosing: false
      });
      continue;
    }

    if (seg.kind === "Q" || seg.kind === "T") {
      const cp1 = ctx.resolvedQuadCp1 ?? ctx.start;
      const midpoint = evaluateQuadPoint(ctx.start, cp1, ctx.end, 0.5);
      previews.push({
        segmentIndex: ctx.segmentIndex,
        subpathIndex: ctx.subpathIndex,
        kind: seg.kind,
        start: ctx.start,
        end: ctx.end,
        midpoint,
        segmentD: `M${formatNum(ctx.start.x)} ${formatNum(ctx.start.y)} Q${formatNum(cp1.x)} ${formatNum(cp1.y)} ${formatNum(ctx.end.x)} ${formatNum(ctx.end.y)}`,
        canToggleCurve: true,
        isCurve: true,
        isClosing: false
      });
      continue;
    }

    if (seg.kind === "A") {
      const arcParams = resolveArcCenterParams(
        ctx.start.x,
        ctx.start.y,
        seg.rx,
        seg.ry,
        seg.rot,
        seg.largeArc,
        seg.sweep,
        ctx.end.x,
        ctx.end.y
      );
      const midpoint = arcParams ? evaluateArcCenterPoint(arcParams, 0.5) : lerpPoint(ctx.start, ctx.end, 0.5);
      previews.push({
        segmentIndex: ctx.segmentIndex,
        subpathIndex: ctx.subpathIndex,
        kind: "A",
        start: ctx.start,
        end: ctx.end,
        midpoint,
        segmentD: `M${formatNum(ctx.start.x)} ${formatNum(ctx.start.y)} A${formatNum(seg.rx)} ${formatNum(seg.ry)} ${formatNum(seg.rot)} ${seg.largeArc} ${seg.sweep} ${formatNum(ctx.end.x)} ${formatNum(ctx.end.y)}`,
        canToggleCurve: false,
        isCurve: true,
        isClosing: false
      });
    }
  }

  return previews;
};

const lerpPoint = (a: SvgPathPoint, b: SvgPathPoint, t: number): SvgPathPoint => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t
});

const evaluateCubicPoint = (
  p0: SvgPathPoint,
  p1: SvgPathPoint,
  p2: SvgPathPoint,
  p3: SvgPathPoint,
  t: number
): SvgPathPoint => {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
  };
};

const evaluateQuadPoint = (p0: SvgPathPoint, p1: SvgPathPoint, p2: SvgPathPoint, t: number): SvgPathPoint => {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y
  };
};

interface SubpathRange {
  subpathIndex: number;
  startIndex: number;
  endIndex: number;
}

const collectSubpathRanges = (segments: readonly SvgPathSegment[]): SubpathRange[] => {
  const ranges: SubpathRange[] = [];
  let currentStart = -1;
  let subpathIndex = -1;

  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i]!.kind === "M") {
      if (currentStart !== -1) {
        ranges.push({ subpathIndex, startIndex: currentStart, endIndex: i });
      }
      subpathIndex += 1;
      currentStart = i;
    }
  }
  if (currentStart !== -1) {
    ranges.push({ subpathIndex, startIndex: currentStart, endIndex: segments.length });
  }
  return ranges;
};

interface ResolvedSegmentContext {
  segmentIndex: number;
  subpathIndex: number;
  segment: SvgPathSegment;
  start: SvgPathPoint;
  end: SvgPathPoint;
  subpathStart: SvgPathPoint;
  resolvedCubicCp1?: SvgPathPoint;
  resolvedQuadCp1?: SvgPathPoint;
}

const resolveSegmentContexts = (segments: readonly SvgPathSegment[]): ResolvedSegmentContext[] => {
  const contexts: ResolvedSegmentContext[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let subpathIndex = -1;
  let prevCubicCp2: SvgPathPoint | null = null;
  let prevQuadCp1: SvgPathPoint | null = null;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const start = { x: cx, y: cy };
    let end = start;
    let resolvedCubicCp1: SvgPathPoint | undefined;
    let resolvedQuadCp1: SvgPathPoint | undefined;

    switch (seg.kind) {
      case "M":
        subpathIndex += 1;
        end = { x: seg.x, y: seg.y };
        sx = end.x;
        sy = end.y;
        prevCubicCp2 = null;
        prevQuadCp1 = null;
        break;
      case "L":
      case "H":
      case "V":
      case "A":
        end = { x: seg.x, y: seg.y };
        prevCubicCp2 = null;
        prevQuadCp1 = null;
        break;
      case "C":
        resolvedCubicCp1 = { x: seg.x1, y: seg.y1 };
        end = { x: seg.x, y: seg.y };
        prevCubicCp2 = { x: seg.x2, y: seg.y2 };
        prevQuadCp1 = null;
        break;
      case "S":
        resolvedCubicCp1 = prevCubicCp2
          ? { x: 2 * start.x - prevCubicCp2.x, y: 2 * start.y - prevCubicCp2.y }
          : { x: start.x, y: start.y };
        end = { x: seg.x, y: seg.y };
        prevCubicCp2 = { x: seg.x2, y: seg.y2 };
        prevQuadCp1 = null;
        break;
      case "Q":
        resolvedQuadCp1 = { x: seg.x1, y: seg.y1 };
        end = { x: seg.x, y: seg.y };
        prevQuadCp1 = resolvedQuadCp1;
        prevCubicCp2 = null;
        break;
      case "T":
        resolvedQuadCp1 = prevQuadCp1
          ? { x: 2 * start.x - prevQuadCp1.x, y: 2 * start.y - prevQuadCp1.y }
          : { x: start.x, y: start.y };
        end = { x: seg.x, y: seg.y };
        prevQuadCp1 = resolvedQuadCp1;
        prevCubicCp2 = null;
        break;
      case "Z":
        end = { x: sx, y: sy };
        prevCubicCp2 = null;
        prevQuadCp1 = null;
        break;
    }

    contexts.push({
      segmentIndex: i,
      subpathIndex: Math.max(0, subpathIndex),
      segment: seg,
      start,
      end,
      subpathStart: { x: sx, y: sy },
      resolvedCubicCp1,
      resolvedQuadCp1
    });
    cx = end.x;
    cy = end.y;
  }

  return contexts;
};

/** 只采样显式绘制段。面积与包含关系按 SVG 填充规则隐式连接首尾。 */
export const sampleSvgSubpath = (commands: readonly SvgPathSegment[]): SvgPathPoint[] => {
  const points: SvgPathPoint[] = [];
  for (const { segment: s, start, end, resolvedCubicCp1, resolvedQuadCp1 } of resolveSegmentContexts(commands)) {
    if (s.kind === "Z") continue;
    const arc = s.kind === "A"
      ? resolveArcCenterParams(start.x, start.y, s.rx, s.ry, s.rot, s.largeArc, s.sweep, end.x, end.y)
      : null;
    if (resolvedCubicCp1 || resolvedQuadCp1 || arc) {
      for (let i = 1; i < 64; i++) {
        const t = i / 64;
        if (arc) points.push(evaluateArcCenterPoint(arc, t));
        else if (resolvedQuadCp1) points.push(evaluateQuadPoint(start, resolvedQuadCp1, end, t));
        else if (resolvedCubicCp1 && (s.kind === "C" || s.kind === "S")) {
          points.push(evaluateCubicPoint(start, resolvedCubicCp1, { x: s.x2, y: s.y2 }, end, t));
        }
      }
    }
    points.push(end);
  }
  return points;
};

/** 屏幕坐标 Y 向下，顺时针为正。 */
export const computeSvgSubpathSignedArea = (commands: readonly SvgPathSegment[]): number => {
  const points = sampleSvgSubpath(commands);
  return points.reduce((area, p, i) => {
    const next = points[(i + 1) % points.length]!;
    return area + p.x * next.y - p.y * next.x;
  }, 0) / 2;
};

/** 在颠倒顺序前显式化 S/T 的反射控制点；Z 对应的直线仍交给 Z 闭合。 */
export const reverseSvgSubpathCommands = (commands: readonly SvgPathSegment[]): SvgPathSegment[] => {
  const contexts = resolveSegmentContexts(commands);
  const closed = contexts[contexts.length - 1]?.segment.kind === "Z";
  if (closed) contexts.pop();
  const last = contexts[contexts.length - 1];
  if (!last) return [];
  const result: SvgPathSegment[] = [{ kind: "M", ...last.end }];
  for (const { segment: s, start, resolvedCubicCp1: c, resolvedQuadCp1: q } of contexts.reverse()) {
    if (s.kind === "M") break;
    if ((s.kind === "C" || s.kind === "S") && c) {
      result.push({ kind: "C", x1: s.x2, y1: s.y2, x2: c.x, y2: c.y, ...start });
    } else if (q) result.push({ kind: "Q", x1: q.x, y1: q.y, ...start });
    else if (s.kind === "A") result.push({ ...s, sweep: 1 - s.sweep, ...start });
    else result.push({ kind: s.kind === "V" || s.kind === "H" ? s.kind : "L", ...start });
  }
  if (closed) result.push({ kind: "Z" });
  return result;
};

/** 按子路径返回绝对坐标曲线，反射控制柄和闭合边与节点编辑共用同一解析。 */
export const getSvgSubpathCurves = (d: string) => {
  const paths: Array<Array<(t: number) => SvgPathPoint>> = [];
  for (const ctx of resolveSegmentContexts(parseEditableSvgPath(d).segments)) {
    const { segment: seg, start, end } = ctx;
    if (seg.kind === "M") {
      paths.push([]);
      continue;
    }
    const curves = paths[ctx.subpathIndex];
    if (!curves) return [];
    if (seg.kind === "C" || seg.kind === "S") {
      const cp2 = { x: seg.x2, y: seg.y2 };
      curves.push(t => evaluateCubicPoint(start, ctx.resolvedCubicCp1!, cp2, end, t));
    } else if (seg.kind === "Q" || seg.kind === "T") {
      curves.push(t => evaluateQuadPoint(start, ctx.resolvedQuadCp1!, end, t));
    } else {
      const arc = seg.kind === "A"
        ? resolveArcCenterParams(start.x, start.y, seg.rx, seg.ry, seg.rot, seg.largeArc, seg.sweep, end.x, end.y)
        : null;
      curves.push(arc ? t => evaluateArcCenterPoint(arc, t) : t => lerpPoint(start, end, t));
    }
  }
  return paths;
};

const materializeFollowingReflectionIfNeeded = (
  nextSegments: SvgPathSegment[],
  contexts: readonly ResolvedSegmentContext[],
  index: number,
  kinds: readonly ("S" | "T")[]
) => {
  const currCtx = contexts[index];
  const nextCtx = contexts[index + 1];
  if (!currCtx || !nextCtx || nextCtx.subpathIndex !== currCtx.subpathIndex) return;
  const nextSeg = nextSegments[index + 1];
  if (!nextSeg) return;

  if (nextSeg.kind === "S" && kinds.includes("S")) {
    const cp1 = nextCtx.resolvedCubicCp1 ?? nextCtx.start;
    nextSegments[index + 1] = {
      kind: "C",
      x1: cp1.x,
      y1: cp1.y,
      x2: nextSeg.x2,
      y2: nextSeg.y2,
      x: nextSeg.x,
      y: nextSeg.y
    };
  } else if (nextSeg.kind === "T" && kinds.includes("T")) {
    const cp1 = nextCtx.resolvedQuadCp1 ?? nextCtx.start;
    nextSegments[index + 1] = {
      kind: "Q",
      x1: cp1.x,
      y1: cp1.y,
      x: nextSeg.x,
      y: nextSeg.y
    };
  }
};

/** 在指定路径段的参数 `t` 处插入新锚点（支持 `L`/`H`/`V`/`Z`/`C`/`S`/`Q`/`T`/`A`）。 */
export const insertSvgPathNodeAtSegment = (d: string, segmentIndex: number, t = 0.5): string => {
  if (!Number.isFinite(t) || t <= 0 || t >= 1) return d;
  const { segments } = parseEditableSvgPath(d);
  const contexts = resolveSegmentContexts(segments);
  const ctx = contexts[segmentIndex];
  if (!ctx) return d;

  const seg = ctx.segment;
  if (seg.kind === "M") return d;

  const nextSegments = [...segments];

  if (seg.kind === "Z") {
    if (Math.hypot(ctx.end.x - ctx.start.x, ctx.end.y - ctx.start.y) <= 1e-6) return d;
    const mid = lerpPoint(ctx.start, ctx.end, t);
    nextSegments.splice(segmentIndex, 1, { kind: "L", x: mid.x, y: mid.y }, { kind: "Z" });
    return serializeEditableSvgPathSegments(nextSegments);
  }

  if (seg.kind === "L" || seg.kind === "H" || seg.kind === "V") {
    const mid = lerpPoint(ctx.start, ctx.end, t);
    nextSegments.splice(
      segmentIndex,
      1,
      { kind: "L", x: mid.x, y: mid.y },
      { kind: "L", x: ctx.end.x, y: ctx.end.y }
    );
    return serializeEditableSvgPathSegments(nextSegments);
  }

  if (seg.kind === "C" || seg.kind === "S") {
    materializeFollowingReflectionIfNeeded(nextSegments, contexts, segmentIndex, ["S"]);
    const p0 = ctx.start;
    const p1 = ctx.resolvedCubicCp1 ?? ctx.start;
    const p2 = { x: seg.x2, y: seg.y2 };
    const p3 = ctx.end;
    const q0 = lerpPoint(p0, p1, t);
    const q1 = lerpPoint(p1, p2, t);
    const q2 = lerpPoint(p2, p3, t);
    const r0 = lerpPoint(q0, q1, t);
    const r1 = lerpPoint(q1, q2, t);
    const mid = lerpPoint(r0, r1, t);
    nextSegments.splice(
      segmentIndex,
      1,
      { kind: "C", x1: q0.x, y1: q0.y, x2: r0.x, y2: r0.y, x: mid.x, y: mid.y },
      { kind: "C", x1: r1.x, y1: r1.y, x2: q2.x, y2: q2.y, x: p3.x, y: p3.y }
    );
    return serializeEditableSvgPathSegments(nextSegments);
  }

  if (seg.kind === "Q" || seg.kind === "T") {
    materializeFollowingReflectionIfNeeded(nextSegments, contexts, segmentIndex, ["T"]);
    const p0 = ctx.start;
    const p1 = ctx.resolvedQuadCp1 ?? ctx.start;
    const p2 = ctx.end;
    const q0 = lerpPoint(p0, p1, t);
    const q1 = lerpPoint(p1, p2, t);
    const mid = lerpPoint(q0, q1, t);
    nextSegments.splice(
      segmentIndex,
      1,
      { kind: "Q", x1: q0.x, y1: q0.y, x: mid.x, y: mid.y },
      { kind: "Q", x1: q1.x, y1: q1.y, x: p2.x, y: p2.y }
    );
    return serializeEditableSvgPathSegments(nextSegments);
  }

  if (seg.kind === "A") {
    const arcParams = resolveArcCenterParams(
      ctx.start.x,
      ctx.start.y,
      seg.rx,
      seg.ry,
      seg.rot,
      seg.largeArc,
      seg.sweep,
      ctx.end.x,
      ctx.end.y
    );
    if (!arcParams) {
      const mid = lerpPoint(ctx.start, ctx.end, t);
      nextSegments.splice(
        segmentIndex,
        1,
        { kind: "L", x: mid.x, y: mid.y },
        { kind: "L", x: ctx.end.x, y: ctx.end.y }
      );
      return serializeEditableSvgPathSegments(nextSegments);
    }
    const mid = evaluateArcCenterPoint(arcParams, t);
    const dTheta1 = arcParams.deltaTheta * t;
    const dTheta2 = arcParams.deltaTheta * (1 - t);
    const largeArc1 = Math.abs(dTheta1) > Math.PI ? 1 : 0;
    const largeArc2 = Math.abs(dTheta2) > Math.PI ? 1 : 0;
    nextSegments.splice(
      segmentIndex,
      1,
      {
        kind: "A",
        rx: arcParams.rx,
        ry: arcParams.ry,
        rot: seg.rot,
        largeArc: largeArc1,
        sweep: seg.sweep,
        x: mid.x,
        y: mid.y
      },
      {
        kind: "A",
        rx: arcParams.rx,
        ry: arcParams.ry,
        rot: seg.rot,
        largeArc: largeArc2,
        sweep: seg.sweep,
        x: ctx.end.x,
        y: ctx.end.y
      }
    );
    return serializeEditableSvgPathSegments(nextSegments);
  }

  return d;
};

/** 删除指定索引的锚点，拒绝把子路径删至不足 1 条有效绘制段（< 2 节点）。 */
export const removeSvgPathNode = (d: string, segmentIndex: number): string => {
  const { segments } = parseEditableSvgPath(d);
  const contexts = resolveSegmentContexts(segments);
  const ctx = contexts[segmentIndex];
  if (!ctx || ctx.segment.kind === "Z") return d;

  const ranges = collectSubpathRanges(segments);
  const range = ranges.find((item) => item.subpathIndex === ctx.subpathIndex);
  if (!range) return d;

  let nodeCount = 0;
  for (let i = range.startIndex; i < range.endIndex; i += 1) {
    if (segments[i]!.kind !== "Z") nodeCount += 1;
  }
  // 至少保留 M + 1 个端点（2 个节点 / 1 条有效绘制段），避免生成退化空轮廓。
  if (nodeCount <= 2) return d;

  const nextSegments = [...segments];
  if (ctx.segment.kind === "M") {
    const promotedIndex = segmentIndex + 1;
    const promotedCtx = contexts[promotedIndex];
    if (!promotedCtx || promotedCtx.subpathIndex !== ctx.subpathIndex || promotedCtx.segment.kind === "Z") {
      return d;
    }
    materializeFollowingReflectionIfNeeded(nextSegments, contexts, promotedIndex, ["S", "T"]);
    nextSegments[promotedIndex] = { kind: "M", x: promotedCtx.end.x, y: promotedCtx.end.y };
    nextSegments.splice(segmentIndex, 1);
    return serializeEditableSvgPathSegments(nextSegments);
  }

  materializeFollowingReflectionIfNeeded(nextSegments, contexts, segmentIndex, ["S", "T"]);
  nextSegments.splice(segmentIndex, 1);
  return serializeEditableSvgPathSegments(nextSegments);
};

/** 在直线段（`L`/`H`/`V`/`Z`）与三次贝塞尔曲线段（`C`/`S`/`Q`/`T`）之间切换。 */
export const toggleSvgPathSegmentCurve = (d: string, segmentIndex: number): string => {
  const { segments } = parseEditableSvgPath(d);
  const contexts = resolveSegmentContexts(segments);
  const ctx = contexts[segmentIndex];
  if (!ctx) return d;

  const seg = ctx.segment;
  if (seg.kind === "M" || seg.kind === "A") return d;

  const nextSegments = [...segments];
  if (seg.kind === "L" || seg.kind === "H" || seg.kind === "V" || seg.kind === "Z") {
    if (seg.kind === "Z" && Math.hypot(ctx.end.x - ctx.start.x, ctx.end.y - ctx.start.y) <= 1e-6) {
      return d;
    }
    materializeFollowingReflectionIfNeeded(nextSegments, contexts, segmentIndex, ["S", "T"]);
    const p1 = lerpPoint(ctx.start, ctx.end, 1 / 3);
    const p2 = lerpPoint(ctx.start, ctx.end, 2 / 3);
    const cubicSeg: SvgPathSegment = {
      kind: "C",
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      x: ctx.end.x,
      y: ctx.end.y
    };
    if (seg.kind === "Z") {
      nextSegments.splice(segmentIndex, 1, cubicSeg, { kind: "Z" });
    } else {
      nextSegments[segmentIndex] = cubicSeg;
    }
    return serializeEditableSvgPathSegments(nextSegments);
  }

  if (seg.kind === "C" || seg.kind === "S" || seg.kind === "Q" || seg.kind === "T") {
    materializeFollowingReflectionIfNeeded(nextSegments, contexts, segmentIndex, ["S", "T"]);
    nextSegments[segmentIndex] = { kind: "L", x: ctx.end.x, y: ctx.end.y };
    return serializeEditableSvgPathSegments(nextSegments);
  }

  return d;
};

/** 切换指定子路径末尾的 `Z` 闭合状态。 */
export const toggleSvgPathClosed = (d: string, subpathIndex = 0): string => {
  const { segments } = parseEditableSvgPath(d);
  const ranges = collectSubpathRanges(segments);
  const range = ranges.find((item) => item.subpathIndex === subpathIndex);
  if (!range || range.endIndex - range.startIndex < 2) return d;

  const nextSegments = [...segments];
  const lastIndex = range.endIndex - 1;
  if (nextSegments[lastIndex]?.kind === "Z") {
    nextSegments.splice(lastIndex, 1);
  } else {
    nextSegments.splice(range.endIndex, 0, { kind: "Z" });
  }
  return serializeEditableSvgPathSegments(nextSegments);
};

// 路径简化：在原始用户坐标系中判定误差，最后一步才量化。
const distance = (a: SvgPathPoint, b: SvgPathPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const chordDistance = (p: SvgPathPoint, a: SvgPathPoint, b: SvgPathPoint) => {
  const x = b.x - a.x,
    y = b.y - a.y;
  const t = clamp01(((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1));
  return Math.hypot(p.x - a.x - t * x, p.y - a.y - t * y);
};

/** 迭代 RDP，避免长折线递归溢出。每个直线段串两端（含曲线接点）固定。 */
const reducePolyline = (points: SvgPathPoint[], tolerance: number) => {
  const last = points.length - 1;
  const keep = new Set([0, last]);
  const stack: [number, number][] = [[0, last]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let farthest = tolerance,
      pivot = -1;
    for (let i = a + 1; i < b; i++) {
      const error = chordDistance(points[i]!, points[a]!, points[b]!);
      if (error > farthest) {
        farthest = error;
        pivot = i;
      }
    }
    if (pivot >= 0) {
      keep.add(pivot);
      stack.push([a, pivot], [pivot, b]);
    }
  }
  return points.filter((_, i) => keep.has(i));
};

type Cubic = {
  start: SvgPathPoint;
  a: SvgPathPoint;
  b: SvgPathPoint;
  end: SvgPathPoint;
  error: number;
  quad?: SvgPathPoint;
};

const asCubic = ({ start, end, segment, resolvedCubicCp1, resolvedQuadCp1 }: ResolvedSegmentContext): Cubic | null => {
  if (resolvedQuadCp1) {
    return {
      start,
      a: lerpPoint(start, resolvedQuadCp1, 2 / 3),
      b: lerpPoint(end, resolvedQuadCp1, 2 / 3),
      end,
      error: 0,
      quad: resolvedQuadCp1
    };
  }
  if (resolvedCubicCp1 && (segment.kind === "C" || segment.kind === "S")) {
    return { start, a: resolvedCubicCp1, b: { x: segment.x2, y: segment.y2 }, end, error: 0 };
  }
  return null;
};

/** 以接缝两侧切柄长度反推分割参数，重新细分候选曲线。控制多边形差的凸包界包含整段误差。 */
const joinCubics = (left: Cubic, right: Cubic, tolerance: number): Cubic | null => {
  const mid = left.end;
  const u = distance(left.b, mid),
    v = distance(right.a, mid);
  if (!u || !v || (mid.x - left.b.x) * (right.a.x - mid.x) + (mid.y - left.b.y) * (right.a.y - mid.y) <= 0) return null;
  const t = u / (u + v);
  const start = left.start,
    end = right.end;
  const a = lerpPoint(start, left.a, 1 / t),
    b = lerpPoint(end, right.b, 1 / (1 - t));
  const center = lerpPoint(a, b, t);
  const l = lerpPoint(left.a, center, t),
    r = lerpPoint(center, right.b, t);
  const error =
    Math.max(left.error, right.error) +
    Math.max(distance(l, left.b), distance(r, right.a), distance(lerpPoint(l, r, t), mid));
  return error <= tolerance ? { start, a, b, end, error } : null;
};

const simplifyContour = (contexts: ResolvedSegmentContext[], tolerance: number): SvgPathSegment[] => {
  const output: SvgPathSegment[] = [];
  let lines: SvgPathPoint[] = [];
  let lineError = 0;
  let curve: Cubic | null = null;
  const flushLines = () => {
    if (!lines.length) return;
    const reduced = reducePolyline(lines, tolerance - lineError);
    for (let i = 1; i < reduced.length; i++) {
      const { x, y } = reduced[i]!;
      const prev = reduced[i - 1]!;
      output.push({ kind: prev.x === x ? "V" : prev.y === y ? "H" : "L", x, y });
    }
    lines = [];
    lineError = 0;
  };
  const addLine = (start: SvgPathPoint, end: SvgPathPoint, error: number) => {
    if (!lines.length) lines.push(start);
    lines.push(end);
    lineError = Math.max(error, lineError);
  };
  const flushCurve = () => {
    if (!curve) return;
    const { start, a, b, end, quad } = curve;
    const error =
      curve.error +
      (quad ? chordDistance(quad, start, end) : Math.max(chordDistance(a, start, end), chordDistance(b, start, end)));
    if (error <= tolerance && distance(start, end)) {
      addLine(start, end, error);
    } else {
      flushLines();
      output.push(
        quad
          ? { kind: "Q", x1: quad.x, y1: quad.y, x: end.x, y: end.y }
          : { kind: "C", x1: a.x, y1: a.y, x2: b.x, y2: b.y, x: end.x, y: end.y }
      );
    }
    curve = null;
  };
  for (const ctx of contexts) {
    const { segment, start, end } = ctx;
    if (segment.kind === "M" || segment.kind === "Z" || (segment.kind === "A" && segment.rx && segment.ry)) {
      if (segment.kind === "A" && !distance(start, end)) continue;
      flushCurve();
      flushLines();
      output.push(segment);
      continue;
    }
    const next = asCubic(ctx);
    if (!distance(start, end) && (!next || (!distance(next.a, start) && !distance(next.b, start)))) continue;
    if (next) {
      const joined: Cubic | null = curve && joinCubics(curve, next, tolerance);
      if (!joined) flushCurve();
      curve = joined ?? next;
    } else {
      flushCurve();
      addLine(start, end, 0);
    }
  }
  flushCurve();
  flushLines();
  return output;
};

const vertexCount = (segments: readonly SvgPathSegment[]) =>
  new Set(segments.flatMap(s => (s.kind === "Z" ? [] : [`${s.x},${s.y}`]))).size;

/** tolerance 为 viewBox 局部单位。精度不足以保留拓扑时拒绝写入。 */
export const simplifySvgPath = (d: string, viewBox: string | undefined, tolerance: number, precision = 2) => {
  if (
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    !Number.isFinite(precision) ||
    (viewBox && !parseViewBox(viewBox, true))
  )
    return null;
  const { segments, nodes } = parseEditableSvgPath(d, true);
  if (segments[0]?.kind !== "M" || nodes.length < 2) return null;
  const contexts = resolveSegmentContexts(segments);
  const digits = Math.min(3, Math.max(0, Math.round(precision)));
  const compact = (items: SvgPathSegment[]) =>
    serializeEditableSvgPathSegments(items, digits).replace(/ (?=[MLHVQCTSAZ-])/g, "");
  let result = "",
    afterNodes = 0;
  for (const { startIndex, endIndex } of collectSubpathRanges(segments)) {
    const minimum = segments[endIndex - 1]?.kind === "Z" ? 3 : 2;
    const contour = contexts.slice(startIndex, endIndex);
    const reduced = simplifyContour(contour, tolerance);
    if (reduced.every(s => s.kind === "M" || s.kind === "Z")) continue;
    let data = compact(reduced);
    let model = parseEditableSvgPath(data, true);
    if (vertexCount(model.segments) < minimum) {
      data = compact(simplifyContour(contour, 0));
      model = parseEditableSvgPath(data, true);
      // 两段半圆或首尾重合的环形曲线可能只有一两个不同锚点。用原曲线细分补点。
      for (let i = 0; i < 2 && vertexCount(model.segments) < minimum; i++) {
        const index = model.segments.findIndex(s => s.kind === "C" || s.kind === "Q" || s.kind === "A");
        if (index < 0) return null;
        const split = insertSvgPathNodeAtSegment(data, index, 0.4);
        data = compact(parseEditableSvgPath(split).segments);
        model = parseEditableSvgPath(data, true);
      }
    }
    if (vertexCount(model.segments) < minimum) return null;
    // 末次量化也可能把相邻锚点压到同一点。保留有切柄的回环，拒绝半径被舍成零的弧。
    const rounded = model.segments;
    if (rounded.some(s => s.kind === "A" && (!s.rx || !s.ry))) return null;
    const kept = rounded.filter((s, index) => {
      if (s.kind === "M" || s.kind === "Z") return true;
      const prev = rounded[index - 1];
      if (!prev || prev.kind === "Z" || prev.x !== s.x || prev.y !== s.y) return true;
      if (s.kind === "C" && (s.x2 !== s.x || s.y2 !== s.y)) return true;
      return (s.kind === "C" || s.kind === "Q") && (s.x1 !== s.x || s.y1 !== s.y);
    });
    result += kept.length === rounded.length ? data : compact(kept);
    afterNodes += model.nodes.length - (rounded.length - kept.length);
  }
  return result
    ? { d: result, beforeNodes: nodes.length, afterNodes, beforeChars: d.length, afterChars: result.length }
    : null;
};

const hasDrawing = (d: string) => {
  const bounds = computePathBoundingBox(d);
  return !!bounds && (bounds.width > 0 || bounds.height > 0);
};

export const hasMultiplePathContours = (d: string) => {
  const parts = getSvgPathSubpathStates(d).filter(part => part.nodeCount > 1);
  if (parts.length < 2) return false;
  return applyTransformToPathD(d, IDENTITY_SVG_TRANSFORM, true).split(/(?=M)/).filter(hasDrawing).length >= 2;
};

const dimension = (value: number | string | undefined, size: number) =>
  typeof value === "string" && value.endsWith("%") ? (Number(value.slice(0, -1)) * size) / 100 : Number(value ?? 0);

/** Bake a rotation around the source viewport. Offsets are in canvas pixels before the clip's scale. */
export function rotateSvgPathGeometry(path: PathDanmu, angleDeg: number, reference = DEFAULT_COORDINATE_REFERENCE) {
  const d = path.d ?? "";
  if (!Number.isFinite(angleDeg) || !parseSvgPathCommands(d, true).length) return null;
  const vb = parseViewBox(normalizeViewBoxString(path.viewBox) ?? undefined);
  const bounds = computePathBoundingBox(d);
  if (!bounds) return null;
  const [left, top, w, h] = vb ?? [bounds.minX, bounds.minY, bounds.width || 1, bounds.height || 1];
  const cx = vb ? left + w / 2 : bounds.minX + bounds.width / 2;
  const cy = vb ? top + h / 2 : bounds.minY + bounds.height / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const a = Math.cos(rad), b = Math.sin(rad);
  const rotated = applyTransformToPathD(d, { a, b, c: -b, d: a, e: cx - a * cx + b * cy, f: cy - b * cx - a * cy }, true);
  const stroke = path.borderWidth ?? 0;
  const tight = computeAutoPathViewBox(rotated, stroke * SVG_DEFAULT_MITER_LIMIT, 0.001);
  const box = parseViewBox(tight?.viewBox);
  if (!tight || !box) return null;
  const [x, y, width, height] = box;
  const factor = tight.scaleFactor;
  const widthScale = width / (factor * w);
  const heightScale = height / (factor * h);

  // DefPath ignores dimensions without a viewBox. With one dimension the SVG derives the other;
  // with both, preserveAspectRatio can leave gutters on either axis.
  let oldW = vb ? dimension(path.width, reference.width) : w;
  let oldH = vb ? dimension(path.height, reference.height) : h;
  if (!oldW && !oldH) oldW = Math.trunc(w) || w;
  if (!oldW) oldW = oldH * w / h;
  if (!oldH) oldH = oldW * h / w;
  if (![oldW, oldH].every(n => Number.isFinite(n) && n > 0)) return null;
  const unit = Math.min(oldW / w, oldH / h);
  const resize = (raw: PathDanmu["width"], size: number, ratio: number) =>
    vb && typeof raw === "string" && raw.endsWith("%") ? `${Number(raw.slice(0, -1)) * ratio}%` : size * ratio;
  const overrides: Partial<PathDanmu> = {
    d: tight.d,
    viewBox: tight.viewBox,
    width: resize(path.width, oldW, widthScale),
    height: resize(path.height, oldH, heightScale)
  };
  if (tight.scaled && stroke) overrides.borderWidth = stroke * factor;
  return {
    overrides, widthScale, heightScale,
    offsetX: (vb ? oldW / 2 : cx) - oldW * widthScale / 2 + ((x + width / 2) / factor - cx) * unit,
    offsetY: (vb ? oldH / 2 : cy) - oldH * heightScale / 2 + ((y + height / 2) / factor - cy) * unit
  };
}

/** 对齐 DefPath.itemsTemplateOne，只有一个尺寸时 SVG 通过 viewBox 推导另一个尺寸。 */
const projectPath = (path: PathDanmu, reference: CoordinateReferenceSize, positionReference = reference) => {
  const d = path.d ?? "";
  if (path.viewBox && !parseViewBox(path.viewBox, true)) return null;
  const viewBox = parseViewBox(normalizeViewBoxString(path.viewBox) ?? undefined);
  if (path.viewBox && !viewBox) return null;
  const left = dimension(path.x, positionReference.width),
    top = dimension(path.y, positionReference.height);
  const scale = path.scale || 1;
  let width = dimension(path.width, reference.width),
    height = dimension(path.height, reference.height);
  if (
    ![left, top, width, height, scale, reference.width, reference.height].every(Number.isFinite) ||
    width < 0 ||
    height < 0 ||
    scale < 0 ||
    reference.width <= 0 ||
    reference.height <= 0
  )
    return null;
  if (viewBox) {
    if (!width && !height) width = Math.trunc(viewBox[2]);
    if (!width && !height) return null;
    if (!width) width = (height * viewBox[2]) / viewBox[3];
    if (!height) height = (width * viewBox[3]) / viewBox[2];
  }
  const viewport = { left, top, width: width * scale, height: height * scale, viewBox, fallbackScale: scale };
  const { uniformScale } = resolveViewportMapping(viewport);
  const origin = projectPathPointToCanvas({ x: 0, y: 0 }, viewport);
  const projected = applyTransformToPathD(d, { scale: uniformScale, tx: origin.x, ty: origin.y }, true);
  const contours = projected.split(/(?=M)/).filter(hasDrawing);
  if (!contours.length || !Number.isFinite(uniformScale) || !parseSvgPathCommands(projected, true).length) return null;
  return { contours, stroke: (path.borderWidth ?? 0) * uniformScale };
};

// 只在最终局部坐标中消除百分比换算的尾数。弧心对直径取整很敏感，
// 若舍入会把不同坐标压成同一数值，也保留该轮廓的投影精度。
const compactProjectedContour = (d: string) => {
  if (d.includes("A")) return d;
  const originals = new Map<string, string>();
  let collision = false;
  const compact = d.replace(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi, value => {
    const rounded = formatNum(Number(value));
    if (originals.has(rounded) && originals.get(rounded) !== value) collision = true;
    originals.set(rounded, value);
    return rounded;
  });
  return collision ? d : compact;
};

const rebasePath = (
  path: PathDanmu,
  d: string,
  stroke: number,
  reference: CoordinateReferenceSize,
  positionReference = reference
): PathDanmu | null => {
  // 重新裁边后也要容纳钢笔折角和铅笔拟合曲线的斜接尖端。只扩大视口，实际描边宽度不变。
  const auto = computeAutoPathViewBox(d, stroke * SVG_DEFAULT_MITER_LIMIT, 0.001);
  const box = parseViewBox(auto?.viewBox);
  if (!auto || !box || !Number.isFinite(stroke)) return null;
  const [left, top, width, height] = box;
  const factor = auto.scaleFactor;
  const data = applyTransformToPathD(d, { scale: factor, tx: -left, ty: -top }, true)
    .split(/(?=M)/)
    .map(compactProjectedContour)
    .join("")
    .replace(/ (?=[MLHVQCTSAZ-])/g, "");
  if (!parseSvgPathCommands(data, true).length) return null;
  const result: PathDanmu = {
    ...path,
    d: data,
    viewBox: formatViewBox(0, 0, width, height),
    scale: 1,
    x: toPercentCoordinate(left / factor, "x", positionReference),
    y: toPercentCoordinate(top / factor, "y", positionReference),
    width: `${Number(((width / factor / reference.width) * 100).toFixed(9))}%`,
    borderWidth: Number((stroke * factor).toFixed(9))
  };
  delete result.height;
  return result;
};

export const mergePathDanmusToCompound = (paths: readonly PathDanmu[], reference: CoordinateReferenceSize) => {
  if (paths.length < 2) return null;
  const projected = paths.map(path => projectPath(path, reference));
  if (projected.some(p => !p)) return null;
  return rebasePath(paths[0]!, projected.flatMap(p => p!.contours).join(""), projected[0]!.stroke, reference);
};

export const splitCompoundPathDanmu = (
  path: PathDanmu,
  reference: CoordinateReferenceSize,
  positionReference = reference
) => {
  const projected = projectPath(path, reference, positionReference);
  const count = projected?.contours.length ?? 0;
  if (!projected || count < 2) return { ok: false, reason: "invalid" } as const;
  if (count > MAX_SVG_IMPORT_PATHS) return { ok: false, reason: "limit", count } as const;
  const paths: PathDanmu[] = [];
  for (const contour of projected.contours) {
    const part = rebasePath(path, contour, projected.stroke, reference, positionReference);
    if (!part) return { ok: false, reason: "invalid" } as const;
    paths.push(part);
  }
  return { ok: true, paths } as const;
};
