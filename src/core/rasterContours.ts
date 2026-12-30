import type { SvgPathPoint } from "./svgPath";

type Point = SvgPathPoint;

/** 四连通区域按原采样格计数；迭代遍历，避免整张实色图递归溢出。 */
export const removeSpeckles = (colors: Int32Array, width: number, minArea: number) => {
  if (minArea <= 1) return;
  const visited = new Uint8Array(colors.length);
  const queue = new Int32Array(colors.length);
  for (let i = 0; i < colors.length; i++) {
    const color = colors[i]!;
    if (color < 0 || visited[i]) continue;
    let size = 0;
    const add = (j: number) => {
      if (visited[j] || colors[j] !== color) return;
      visited[j] = 1;
      queue[size++] = j;
    };
    add(i);
    for (let j = 0; j < size; j++) {
      const pos = queue[j]!;
      if (pos % width) add(pos - 1);
      if ((pos + 1) % width) add(pos + 1);
      add(pos - width);
      add(pos + width);
    }
    if (size < minArea) {
      for (let j = 0; j < size; j++) colors[queue[j]!] = -1;
    }
  }
};

/** 只保留相邻像素异色的边，沿顺时针方向走，前景始终在右侧。 */
export const pixelContours = (mask: Uint8Array, width: number, height: number) => {
  const stride = width + 1;
  const edges = new Uint8Array(stride * (height + 1));
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width;
    const v = i + Math.floor(i / width);
    if (!mask[i - width]) edges[v]! |= 1;
    if (x === width - 1 || !mask[i + 1]) edges[v + 1]! |= 2;
    if (!mask[i + width]) edges[v + stride + 1]! |= 4;
    if (!x || !mask[i - 1]) edges[v + stride]! |= 8;
  }
  const steps = [1, stride, -1, -stride];
  let d = "";
  let nodes = 0;
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      let v = start;
      let dir = steps.findIndex((_, i) => edges[v]! & (1 << i));
      d += `M${v % stride} ${Math.floor(v / stride)}`;
      nodes++;
      do {
        edges[v]! &= ~(1 << dir);
        v += steps[dir]!;
        if (v === start) break;
        // 对角接触时优先右转，各自闭合；直行的中间节点不输出。
        const right = (dir + 1) % 4;
        if (!(edges[v]! & (1 << right)) && edges[v]! & (1 << dir)) continue;
        d += dir % 2 ? `V${Math.floor(v / stride)}` : `H${v % stride}`;
        nodes++;
        dir = edges[v]! & (1 << right) ? right : (dir + 3) % 4;
      } while (v !== start);
      d += "Z";
    }
  }
  return { d, nodes };
};

/** Marching Squares：像素中心位于半格，四周补一圈背景。交点用二倍坐标作为唯一索引。 */
export const traceContours = (values: Float32Array, width: number, height: number) => {
  const stride = width * 2 + 1;
  const next = new Int32Array(stride * (2 * height + 1)).fill(-1);
  const at = (x: number, y: number) => x < 0 || x >= width ? -1 : values[y * width + x] ?? -1;
  for (let y = 0; y <= height; y++) {
    for (let x = 0; x <= width; x++) {
      const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x, y), d = at(x - 1, y);
      const code = Number(a > 0) + 2 * Number(b > 0) + 4 * Number(c > 0) + 8 * Number(d > 0);
      if (code === 0 || code === 15) continue;
      const center = 2 * (y * stride + x);
      const top = center - stride, right = center + 1, bottom = center + stride, left = center - 1;
      switch (code) {
        case 1: next[top] = left; break;
        case 2: next[right] = top; break;
        case 3: next[right] = left; break;
        case 4: next[bottom] = right; break;
        case 6: next[bottom] = top; break;
        case 7: next[bottom] = left; break;
        case 8: next[left] = bottom; break;
        case 9: next[top] = bottom; break;
        case 11: next[right] = bottom; break;
        case 12: next[left] = right; break;
        case 13: next[top] = right; break;
        case 14: next[left] = top; break;
        // 鞍点以中心均值判定连通，恰好相等时保留独立前景。
        case 5:
          if (a + b + c + d > 0) { next[top] = right; next[bottom] = left; }
          else { next[top] = left; next[bottom] = right; }
          break;
        case 10:
          if (a + b + c + d > 0) { next[left] = top; next[right] = bottom; }
          else { next[left] = bottom; next[right] = top; }
          break;
      }
    }
  }
  const rings: Point[][] = [];
  for (let start = 0; start < next.length; start++) {
    if (next[start]! < 0) continue;
    const ring: Point[] = [];
    let i = start;
    do {
      ring.push({ x: (i % stride) / 2, y: Math.floor(i / stride) / 2 });
      const to = next[i]!;
      next[i] = -1;
      i = to;
    } while (i !== start);
    rings.push(ring);
  }
  return rings;
};

const distanceSquared = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
};

/** 闭环 RDP：固定起点、最远点和离该弦最远的点，保证大容差下仍有面积，容差增大只会删点。 */
const simplify = (ring: Point[], tolerance: number) => {
  const n = ring.length;
  const farthest = (from: number, to: number, threshold: number) => {
    let index = -1;
    for (let i = from + 1; i < to; i++) {
      const distance = distanceSquared(ring[i]!, ring[from]!, ring[to % n]!);
      if (distance > threshold) {
        threshold = distance;
        index = i;
      }
    }
    return index;
  };
  const opposite = farthest(0, n, 0);
  const a = farthest(0, opposite, 0), b = farthest(opposite, n, 0);
  const dist = (i: number) => i < 0 ? -1 : distanceSquared(ring[i]!, ring[0]!, ring[opposite]!);
  const third = dist(a) >= dist(b) ? a : b;
  const low = Math.min(opposite, third), high = Math.max(opposite, third);
  const stack: [number, number][] = [[high, n], [low, high], [0, low]];
  const points: Point[] = [];
  while (stack.length) {
    const [from, to] = stack.pop()!;
    const mid = farthest(from, to, tolerance ** 2);
    if (mid < 0) points.push(ring[from]!);
    else stack.push([mid, to], [from, mid]);
  }
  return points;
};

export const serializeContours = (rings: Point[][], tolerance: number, smooth: boolean, precision: 0 | 1) => {
  // 整数模式同步扩大 viewBox，避免半格交点或四分之一格中点取整后吞掉单像素细节。
  const scale = precision === 1 ? 1 : smooth ? 4 : 2;
  const format = (v: number) => Math.round(v * scale * 10) / 10;
  const point = (p: Point) => `${format(p.x)} ${format(p.y)}`;
  const midpoint = (a: Point, b: Point) => point({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let d = "";
  let nodes = 0;
  for (const ring of rings) {
    const points = simplify(ring, tolerance);
    nodes += points.length;
    if (smooth) {
      d += `M${midpoint(points[points.length - 1]!, points[0]!)}`;
      points.forEach((p, i) => { d += `Q${point(p)} ${midpoint(p, points[(i + 1) % points.length]!)}`; });
    } else {
      d += `M${points.map(point).join("L")}`;
    }
    d += "Z";
  }
  return { d, nodes, scale };
};
