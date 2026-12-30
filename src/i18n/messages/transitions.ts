const zhCN = {
  title: "插入矢量转场", insert: "插入", family: "转场类型",
  "ribbon-wipe": "斜切扫屏", "split-doors": "双开合幕", "venetian-blinds": "交错百叶窗",
  "glitch-bars": "故障横条", "stagger-sweep": "阶梯格幕",
  direction: "运动方向", right: "从左向右", left: "从右向左", down: "从上向下", up: "从下向上",
  order: "波浪顺序", forward: "顺序", backward: "倒序", outward: "中间向两侧", inward: "两侧向中间",
  return: "原路退回", alternating: "两侧交替入场", count: "层数 / 条数", angle: "斜切角 (°)", seed: "随机种子",
  travelMs: "单程 (ms)", staggerMs: "错帧 (ms)", holdMs: "全屏驻留 (ms)", zIndex: "起始层级",
  easing: "缓动", fast: "快速进出", linear: "线性", steps: "三阶跳切", anchor: "时间定位",
  "center-cut": "切镜点对齐播放头", "from-playhead": "从播放头开始", separate: "展开到独立轨道",
  bilibili: "蓝粉撞色", neon: "暗黑霓虹", mono: "黑白极简", cinema: "暖橙电影", cyber: "赛博紫青",
  color: "颜色 {n}", add: "添加颜色", remove: "移除末尾颜色",
  play: "循环预演", pause: "暂停预演", cut: "定位切镜点", scrub: "预演进度", preview: "转场预演",
  clamped: "已从 0 ms 开始，实际切镜点为 {time} ms。", invalid: "请检查参数范围和目标轨道锁定状态。"
};

const en: typeof zhCN = {
  title: "Insert vector transition", insert: "Insert", family: "Transition",
  "ribbon-wipe": "Ribbon wipe", "split-doors": "Split doors", "venetian-blinds": "Venetian blinds",
  "glitch-bars": "Glitch bars", "stagger-sweep": "Stagger sweep",
  direction: "Direction", right: "Left to right", left: "Right to left", down: "Top to bottom", up: "Bottom to top",
  order: "Wave order", forward: "Forward", backward: "Reverse", outward: "Center out", inward: "Edges in",
  return: "Return to start", alternating: "Alternate sides", count: "Layers / strips", angle: "Slant (°)", seed: "Seed",
  travelMs: "Travel (ms)", staggerMs: "Stagger (ms)", holdMs: "Full hold (ms)", zIndex: "Base z-index",
  easing: "Easing", fast: "Fast in and out", linear: "Linear", steps: "Three steps", anchor: "Timing",
  "center-cut": "Cut at playhead", "from-playhead": "Start at playhead", separate: "Use separate tracks",
  bilibili: "Blue and pink", neon: "Dark neon", mono: "Black and white", cinema: "Warm cinema", cyber: "Violet and cyan",
  color: "Color {n}", add: "Add color", remove: "Remove last color",
  play: "Loop preview", pause: "Pause preview", cut: "Go to cut", scrub: "Preview position", preview: "Transition preview",
  clamped: "Starts at 0 ms. The cut is at {time} ms.", invalid: "Check the parameters and the target track lock."
};

const ja: typeof zhCN = {
  title: "ベクタートランジションを挿入", insert: "挿入", family: "種類",
  "ribbon-wipe": "斜めワイプ", "split-doors": "両開き", "venetian-blinds": "ブラインド",
  "glitch-bars": "グリッチバー", "stagger-sweep": "階段ワイプ",
  direction: "方向", right: "左から右", left: "右から左", down: "上から下", up: "下から上",
  order: "順番", forward: "順方向", backward: "逆方向", outward: "中央から両端", inward: "両端から中央",
  return: "元の位置に戻す", alternating: "左右・上下交互", count: "レイヤー数・本数", angle: "傾き (°)", seed: "シード",
  travelMs: "片道 (ms)", staggerMs: "時間差 (ms)", holdMs: "全面保持 (ms)", zIndex: "開始レイヤー順",
  easing: "イージング", fast: "高速切替", linear: "線形", steps: "3 ステップ", anchor: "タイミング",
  "center-cut": "再生ヘッドで切替", "from-playhead": "再生ヘッドから開始", separate: "個別トラックに展開",
  bilibili: "青とピンク", neon: "ダークネオン", mono: "モノクロ", cinema: "夕焼け", cyber: "紫とシアン",
  color: "色 {n}", add: "色を追加", remove: "最後の色を削除",
  play: "ループ再生", pause: "一時停止", cut: "切替点へ移動", scrub: "再生位置", preview: "切替プレビュー",
  clamped: "0 ms から開始し、{time} ms で切り替えます。", invalid: "設定範囲とトラックのロックを確認してください。"
};

export default { "zh-CN": zhCN, en, ja };
