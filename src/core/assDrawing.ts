import { toPercentCoordinate, type CoordinateReferenceSize } from "@/core/coordinates";
import { computeAutoPathViewBox, parseViewBox } from "@/core/svgPath";

export interface AssDrawingStyle {
  color: number;
  opacity: number;
  strokeColor: number;
  strokeOpacity: number;
  outline: number;
  scaleX: number;
  scaleY: number;
}

export interface AssPath {
  d: string;
  viewBox: string;
  width: string;
  fillColor: number;
  fillAlpha: number;
  borderColor: number;
  borderAlpha: number;
  borderWidth: number;
}

/** 只重建已验证的坐标与指令，原始绘图文本永不拼入 SVG 或 BAS。 */
export const parseAssDrawing = (
  raw: string,
  level: number,
  style: AssDrawingStyle,
  reference: CoordinateReferenceSize
) => {
  const unit = 2 ** (1 - level);
  const commands: string[] = [];
  let open = false;
  let drawn = false;
  let stripped = false;
  if (!/^\s*[mn]/i.test(raw) || !unit) return null;
  for (const [, command, args] of raw.toLowerCase().matchAll(/([a-z])([^a-z]*)/g)) {
    const values = args!.trim() ? args!.trim().split(/\s+/) : [];
    if (command === "s" || command === "p") {
      stripped = true;
      continue;
    }
    if (command === "c") {
      if (values.length || !open) return null;
      commands.push("Z");
      open = false;
      continue;
    }
    const move = command === "m" || command === "n";
    if (!move && command !== "l" && command !== "b") return null;
    const size = command === "b" ? 6 : 2;
    if (!values.length || values.length % size || (move && values.length !== 2)) return null;
    if (command === "m" && open) commands.push("Z");
    const coords: number[] = [];
    for (const token of values) {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) return null;
      const scale = coords.length % 2 ? style.scaleY : style.scaleX;
      const value = Number(token) * unit * scale / 100;
      if (!Number.isFinite(value)) return null;
      coords.push(value);
      if (coords.length === size) {
        commands.push(`${move ? "M" : size === 6 ? "C" : "L"}${coords.join(" ")}`);
        coords.length = 0;
      }
    }
    drawn ||= !move;
    open = true;
  }
  if (!drawn) return null;
  const auto = computeAutoPathViewBox(commands.join(" "), style.outline);
  const bounds = auto && parseViewBox(auto.viewBox);
  if (!auto || !bounds) return null;
  // 窄路径仅放大局部坐标系和描边。画布尺寸、锚点和 pbo 始终使用 PlayRes 单位。
  const width = bounds[2] / auto.scaleFactor;
  const height = bounds[3] / auto.scaleFactor;
  const percent = toPercentCoordinate(width, "x", reference);
  if (!percent || percent === "0%") return null;
  const path: AssPath = {
    d: auto.d,
    viewBox: auto.viewBox,
    width: percent,
    fillColor: style.color,
    fillAlpha: style.opacity,
    borderColor: style.strokeColor,
    borderAlpha: style.strokeOpacity,
    borderWidth: style.outline * auto.scaleFactor
  };
  return { path, width, height, stripped };
};
