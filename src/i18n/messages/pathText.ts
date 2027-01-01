const zhCN = {
  title: "沿路径排版文字", fromText: "沿路径排版此文本…", fromPath: "在此路径上排版文字…",
  apply: "生成分组", text: "排版文字", sample: "沿着星光出发", preview: "路径与文字预览",
  stats: "{count} 个字符 · 约 {size} 个 BAS 字符", source: "路径来源", circle: "正圆环", arc: "圆弧",
  wave: "正弦波浪", arch: "贝塞尔拱形", clip: "片段 · {name}", asset: "素材 · {name}", subpath: "子路径",
  radius: "半径 (px)", start: "起始角 (°)", sweep: "扫角 (°)", width: "跨度 (px)", rise: "拱高 (px)",
  cycles: "周期数", amplitude: "振幅 (px)", align: "对齐方式", left: "起点", center: "居中", end: "终点", spread: "铺满",
  startOffsetPercent: "起始偏移 (%)", trackingPercent: "字距 (%)", normalOffsetPercent: "法向偏移 (%)",
  alignToTangent: "跟随切线", flipSide: "翻转内外侧", keepUprightOnBottom: "下弧正读", bold: "粗体",
  fontSize: "字号 (px)", strokeWidth: "描边 (px)", color: "文字颜色", strokeColor: "描边颜色",
  mode: "动画模式", static: "静态排版", stagger: "错帧显现", flow: "沿路径流转", duration: "总时长 (ms)",
  order: "显现顺序", forward: "顺序", reverse: "倒序", outward: "从中心向两侧", staggerMs: "间隔 (ms)",
  reveal: "显现效果", fade: "淡入", pop: "轻弹缩放", travelPercent: "行程 (%) · 负值反向", easing: "缓动",
  linear: "线性", ease: "平滑", "ease-in": "加速", "ease-out": "减速", "ease-in-out": "先加速后减速",
  empty: "请输入排版文字。", limit: "最多可排版 {max} 个字符（含空格）。", locked: "请先解锁轨道或所在分组。",
  invalid: "请检查路径、参数和错帧总时长。", budget: "关键帧过多，请缩短行程或简化路径。",
  parent: "请先让带父级的路径显示在预览画布上。", failed: "未能生成分组，请检查文字和路径。"
};

const en: typeof zhCN = {
  title: "Text on path", fromText: "Lay out this text on a path…", fromPath: "Add text along this path…",
  apply: "Create group", text: "Text", sample: "Follow the stars", preview: "Path and text preview",
  stats: "{count} glyphs · about {size} BAS characters", source: "Path source", circle: "Circle", arc: "Arc",
  wave: "Sine wave", arch: "Bézier arch", clip: "Clip · {name}", asset: "Asset · {name}", subpath: "Subpath",
  radius: "Radius (px)", start: "Start angle (°)", sweep: "Sweep (°)", width: "Span (px)", rise: "Rise (px)",
  cycles: "Cycles", amplitude: "Amplitude (px)", align: "Alignment", left: "Start", center: "Center", end: "End", spread: "Spread",
  startOffsetPercent: "Start offset (%)", trackingPercent: "Tracking (%)", normalOffsetPercent: "Normal offset (%)",
  alignToTangent: "Follow tangent", flipSide: "Flip side", keepUprightOnBottom: "Upright lower arc", bold: "Bold",
  fontSize: "Size (px)", strokeWidth: "Stroke (px)", color: "Text color", strokeColor: "Stroke color",
  mode: "Animation mode", static: "Static", stagger: "Stagger", flow: "Flow along path", duration: "Duration (ms)",
  order: "Reveal order", forward: "Forward", reverse: "Reverse", outward: "Center out", staggerMs: "Interval (ms)",
  reveal: "Reveal", fade: "Fade in", pop: "Pop in", travelPercent: "Travel (%) · negative reverses", easing: "Easing",
  linear: "Linear", ease: "Ease", "ease-in": "Ease in", "ease-out": "Ease out", "ease-in-out": "Ease in and out",
  empty: "Enter some text.", limit: "Use up to {max} characters, including spaces.", locked: "Unlock the track or group first.",
  invalid: "Check the path, values and stagger duration.", budget: "Too many keyframes. Shorten travel or simplify the path.",
  parent: "Show the parented path on the preview canvas first.", failed: "Could not create the group. Check the text and path."
};

const ja: typeof zhCN = {
  title: "パスに沿って文字を配置", fromText: "この文字をパスに沿って配置…", fromPath: "このパスに沿って文字を配置…",
  apply: "グループを作成", text: "テキスト", sample: "星明かりをたどって", preview: "パスと文字のプレビュー",
  stats: "{count} 文字 · BAS 約 {size} 文字", source: "パスの種類", circle: "正円", arc: "円弧",
  wave: "正弦波", arch: "ベジェアーチ", clip: "クリップ · {name}", asset: "素材 · {name}", subpath: "サブパス",
  radius: "半径 (px)", start: "開始角 (°)", sweep: "中心角 (°)", width: "幅 (px)", rise: "高さ (px)",
  cycles: "周期数", amplitude: "振幅 (px)", align: "配置", left: "始点", center: "中央", end: "終点", spread: "均等配置",
  startOffsetPercent: "開始位置 (%)", trackingPercent: "字間 (%)", normalOffsetPercent: "法線方向 (%)",
  alignToTangent: "接線に合わせる", flipSide: "内外を反転", keepUprightOnBottom: "下側を正立", bold: "太字",
  fontSize: "文字サイズ (px)", strokeWidth: "縁の幅 (px)", color: "文字色", strokeColor: "縁の色",
  mode: "アニメーション", static: "静止", stagger: "順次表示", flow: "パス上を移動", duration: "長さ (ms)",
  order: "表示順", forward: "順方向", reverse: "逆方向", outward: "中央から両端", staggerMs: "間隔 (ms)",
  reveal: "表示方法", fade: "フェードイン", pop: "ポップイン", travelPercent: "移動量 (%) · 負で逆方向", easing: "イージング",
  linear: "線形", ease: "滑らか", "ease-in": "加速", "ease-out": "減速", "ease-in-out": "加速して減速",
  empty: "文字を入力してください。", limit: "空白を含めて {max} 文字以内にしてください。", locked: "トラックまたはグループのロックを解除してください。",
  invalid: "パス、設定値と表示間隔を確認してください。", budget: "キーフレームが多すぎます。移動量を減らすかパスを簡略化してください。",
  parent: "親を持つパスをプレビューに表示してください。", failed: "グループを作成できません。文字とパスを確認してください。"
};

export default { "zh-CN": zhCN, en, ja };
