const zhCN = {
  point: "副本 {n} · Z {z} · 延迟 {ms} ms",
  menu: "阵列复制…", title: "阵列复制", linear: "线性 / 3D", radial: "环形", grid: "网格",
  count: "副本数", dxPercent: "水平步长 %", dyPercent: "垂直步长 %", dz: "深度步长 Z",
  scaleStep: "缩放增量 ×", rotateZStep: "旋转步长 °", opacityStep: "不透明度增量", staggerMs: "错帧间隔 ms",
  centerXPercent: "圆心 X %", centerYPercent: "圆心 Y %", radiusPercent: "半径 %", correctAspect: "正圆补偿",
  startAngleDeg: "起始角 °", sweepAngleDeg: "扫掠角 °", orientation: "朝向", rotationOffsetDeg: "角度偏移 °",
  none: "保持原角度", outward: "径向朝外", tangent: "沿切线", rows: "行", cols: "列", centered: "以原位置为中心",
  spacingXPercent: "水平间距 %", spacingYPercent: "垂直间距 %", order: "错帧顺序", row: "逐行", col: "逐列",
  diagonal: "对角波纹", centerOut: "从中心向外", wrapInGroup: "打包为嵌套分组", keepSource: "保留源片段",
  preview: "副本位置与朝向", total: "将生成 {n} 个副本", apply: "生成阵列", invalid: "请检查参数，副本总数须为 2 至 64。",
  failed: "无法生成。请检查路径形状、片段选择和关联轨道的锁定状态。"
};
const en: typeof zhCN = {
  point: "Copy {n} · Z {z} · Delay {ms} ms",
  menu: "Clone as array…", title: "Array cloner", linear: "Linear / 3D", radial: "Radial", grid: "Grid",
  count: "Copies", dxPercent: "X step %", dyPercent: "Y step %", dz: "Depth step Z",
  scaleStep: "Scale increment ×", rotateZStep: "Rotation step °", opacityStep: "Opacity increment", staggerMs: "Stagger ms",
  centerXPercent: "Center X %", centerYPercent: "Center Y %", radiusPercent: "Radius %", correctAspect: "Keep circular",
  startAngleDeg: "Start angle °", sweepAngleDeg: "Sweep °", orientation: "Orientation", rotationOffsetDeg: "Angle offset °",
  none: "Keep angle", outward: "Face out", tangent: "Tangent", rows: "Rows", cols: "Columns", centered: "Center on source",
  spacingXPercent: "X gap %", spacingYPercent: "Y gap %", order: "Stagger order", row: "By row", col: "By column",
  diagonal: "Diagonal wave", centerOut: "From center", wrapInGroup: "Nest in group", keepSource: "Keep source",
  preview: "Copy positions and headings", total: "Copies to create: {n}", apply: "Create array", invalid: "Check the values. Use 2 to 64 copies.",
  failed: "Cannot create the array. Check path geometry, selection and linked track locks."
};
const ja: typeof zhCN = {
  point: "複製 {n} · Z {z} · 遅延 {ms} ms",
  menu: "配列複製…", title: "配列複製", linear: "直線 / 3D", radial: "円形", grid: "グリッド",
  count: "複製数", dxPercent: "横方向の増分 %", dyPercent: "縦方向の増分 %", dz: "奥行きの増分 Z",
  scaleStep: "倍率の増分 ×", rotateZStep: "回転の増分 °", opacityStep: "不透明度の増分", staggerMs: "時間差 ms",
  centerXPercent: "中心 X %", centerYPercent: "中心 Y %", radiusPercent: "半径 %", correctAspect: "真円に補正",
  startAngleDeg: "開始角 °", sweepAngleDeg: "回転範囲 °", orientation: "向き", rotationOffsetDeg: "角度補正 °",
  none: "元の角度を維持", outward: "外向き", tangent: "接線方向", rows: "行", cols: "列", centered: "元の位置を中心にする",
  spacingXPercent: "横の間隔 %", spacingYPercent: "縦の間隔 %", order: "時間差の順序", row: "行順", col: "列順",
  diagonal: "対角線状", centerOut: "中心から外へ", wrapInGroup: "グループ化", keepSource: "元のクリップを残す",
  preview: "複製の位置と向き", total: "{n} 個を生成", apply: "配列を生成", invalid: "設定を確認し、複製数を 2～64 にしてください。",
  failed: "生成できません。パスの形状、選択範囲、関連トラックのロックを確認してください。"
};

export default { "zh-CN": zhCN, en, ja };
