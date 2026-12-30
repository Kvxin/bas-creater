const zhCN = {
  add: "新建摄像机",
  addHint: "在当前时间轴顶部新建摄像机轨道",
  addForClip: "添加专属摄像机",
  defaultTrackName: "摄像机 {n}",
  defaultClipName: "摄像机 {n}",
  clipCameraName: "{name} 镜头",
  badge: "镜头",
  title: "摄像机设置",
  name: "摄像机名称",
  tabs: {
    transform: "镜头",
    animation: "关键帧"
  },
  model: {
    label: "节点模式",
    oneNode: "单节点（自由旋转）",
    twoNode: "双节点（锁定目标点）"
  },
  scope: {
    label: "作用范围",
    composition: "当前层级全局",
    track: "仅父轨道",
    targets: "指定弹幕元素",
    targetsLabel: "目标弹幕片段",
    noTargets: "当前层级暂无可绑定的文本弹幕片段",
    badgeComposition: "全局",
    badgeTrack: "父轨道",
    badgeTargets: "{n} 个目标"
  },
  params: {
    camX: "位置 X (%)",
    camY: "位置 Y (%)",
    camZ: "推进深度 Z (%)",
    poiX: "目标点 X (%)",
    poiY: "目标点 Y (%)",
    poiZ: "目标点 Z (%)",
    rotateX: "俯仰 Rotate X (°)",
    rotateY: "偏航 Rotate Y (°)",
    rotateZ: "滚转 Rotate Z (°)",
    fov: "视场角 FOV (°)",
    fovHint: "默认 55° 对齐 BAS 原生透视；越小越长焦，越大越广角",
    fovApproxHint: "BAS 只有固定的 55° 透视。当前视角下位置和大小仍准确，但带倾斜的弹幕导出后的透视形变是近似值；开启自动朝向的弹幕不受影响"
  },
  reset: "重置机位",
  moves: {
    title: "运镜预设", orbit: "圆弧环绕", dollyIn: "推镜", dollyOut: "拉镜", truck: "横移", pedestal: "升降", drift: "手持微晃",
    range: "时间区间", whole: "整个片段", fromPlayhead: "从播放头开始", duration: "时长 (ms)",
    angle: "环绕角度 (°)", pitch: "俯仰角 (°)", current: "保持当前", step: "角度步长", auto: "自动细分",
    focus: "环绕中心", currentTarget: "当前目标点", focusLayer: "聚焦：{name}", model: "整个片段将切换到双节点模式。",
    distance: "幅度 (%)", fixedTarget: "保持目标点不动", easing: "缓动", error: "帧间半径误差上限：{n}% 画布宽",
    replace: "将替换区间内的 {n} 个关键帧。", invalid: "请检查区间、幅度与细分步长。", apply: "生成 {n} 个路点",
    origin: "机身路点 · {time} ms", poi: "目标路点 · {time} ms", warning: "红色虚线：图层进入近裁剪区"
  },
  danmu3d: {
    parentedHint: "已设置父级：此弹幕随父级一起受摄像机影响。如需摄像机效果，请在父级上开启 3D 图层",
    title: "3D 空间与摄像机",
    threeD: "3D 图层（受摄像机影响）",
    threeDHint: "开启后弹幕会随活动摄像机产生透视位移、缩放与旋转（按钮与路径导出时自动套一层隐藏文本父级）",
    z: "Z 深度 (%)",
    zHint: "0 为画布平面；正值向屏幕深处推远，负值向镜头拉近",
    billboard: "始终朝向摄像机",
    billboardHint: "类似 AE 自动朝向：保持正面朝向镜头，适合星空、粒子等不希望侧翻压扁的元素"
  },
  group: {
    passthrough: "受外部摄像机影响",
    passthroughHint: "开启后外层全局摄像机可穿透驱动组内 3D 弹幕"
  },
  scene: {
    title: "3D 场景",
    hint: "右键环绕 · 拖动空白平移 · 滚轮缩放",
    move: "拖动摄像机",
    aim: "拖动瞄准点",
    depth: "拖动调整 Z 深度",
    reset: "重置观察视角",
    side: "侧视图",
    top: "顶视图",
    front: "正视图",
    locked: "轨道已锁定",
    frame: "取景预览",
    noLayers: "在弹幕的「变换」中开启 3D 图层",
    noTargets: "当前镜头未控制可见的 3D 图层",
    add: "在当前时间添加摄像机"
  },
  preview: {
    activeCamera: "活动摄像机",
    orthographic2d: "2D 正交视图",
    toggleTitle: "切换预览视角：活动摄像机 / 2D 正交原位视图"
  }
};

const en: typeof zhCN = {
  moves: {
    title: "Camera moves", orbit: "Orbit arc", dollyIn: "Dolly in", dollyOut: "Dolly out", truck: "Truck", pedestal: "Pedestal", drift: "Handheld drift",
    range: "Time range", whole: "Entire clip", fromPlayhead: "From playhead", duration: "Duration (ms)",
    angle: "Arc (°)", pitch: "Elevation (°)", current: "Keep current", step: "Angular step", auto: "Automatic",
    focus: "Orbit center", currentTarget: "Current point of interest", focusLayer: "Focus: {name}", model: "The entire clip will use a two-node camera.",
    distance: "Amount (%)", fixedTarget: "Keep target fixed", easing: "Easing", error: "Max radius error: {n}% of canvas width",
    replace: "Replaces {n} keyframes in this range.", invalid: "Check the time range, amount and step size.", apply: "Generate {n} waypoints",
    origin: "Camera waypoint · {time} ms", poi: "Target waypoint · {time} ms", warning: "Red dashes: layers enter the near clipping zone"
  },
  add: "New Camera",
  addHint: "Create a camera track at the top of the current timeline",
  addForClip: "Add Dedicated Camera",
  defaultTrackName: "Camera {n}",
  defaultClipName: "Camera {n}",
  clipCameraName: "{name} Camera",
  badge: "CAM",
  title: "Camera Settings",
  name: "Camera Name",
  tabs: {
    transform: "Lens",
    animation: "Keyframes"
  },
  model: {
    label: "Node Mode",
    oneNode: "One-Node (Free Rotate)",
    twoNode: "Two-Node (Point of Interest)"
  },
  scope: {
    label: "Scope",
    composition: "Current Composition",
    track: "Parent Track Only",
    targets: "Target Clips",
    targetsLabel: "Target Text Clips",
    noTargets: "No text clips available in this scope",
    badgeComposition: "Global",
    badgeTrack: "Track",
    badgeTargets: "{n} targets"
  },
  params: {
    camX: "Position X (%)",
    camY: "Position Y (%)",
    camZ: "Dolly Z (%)",
    poiX: "Point of Interest X (%)",
    poiY: "Point of Interest Y (%)",
    poiZ: "Point of Interest Z (%)",
    rotateX: "Pitch X (°)",
    rotateY: "Yaw Y (°)",
    rotateZ: "Roll Z (°)",
    fov: "Field of View (°)",
    fovHint: "Default 55° matches native BAS perspective; smaller = telephoto, larger = wide",
    fovApproxHint: "BAS only has a fixed 55° perspective. Position and size stay exact at this FOV, but the perspective distortion of tilted danmaku is approximated on export; auto-oriented danmaku are unaffected"
  },
  reset: "Reset Pose",
  danmu3d: {
    parentedHint: "This danmaku has a parent and follows the parent's camera transform. Enable the 3D layer on the parent to apply a camera",
    title: "3D Space & Camera",
    threeD: "3D Layer (Camera-driven)",
    threeDHint: "Allows active cameras to drive perspective position, scale, and 3D rotation (buttons and paths are wrapped in a hidden text parent on export)",
    z: "Z Depth (%)",
    zHint: "0 is the canvas plane; positive pushes deeper, negative brings closer",
    billboard: "Auto-Orient (Billboard)",
    billboardHint: "Keeps the element facing the camera so star particles stay flat instead of edge-on"
  },
  group: {
    passthrough: "Accept Outer Camera",
    passthroughHint: "Allows outer composition cameras to affect 3D danmaku inside this group"
  },
  scene: {
    title: "3D Scene",
    hint: "Right-drag to orbit · Drag to pan · Scroll to zoom",
    move: "Drag camera",
    aim: "Drag aim point",
    depth: "Drag to adjust Z depth",
    reset: "Reset view",
    side: "Side view",
    top: "Top view",
    front: "Front view",
    locked: "Track locked",
    frame: "Framing preview",
    noLayers: "Enable 3D Layer in Transform",
    noTargets: "No visible 3D layers use this camera",
    add: "Add camera at the playhead"
  },
  preview: {
    activeCamera: "Active Camera",
    orthographic2d: "2D Front",
    toggleTitle: "Toggle preview view: Active Camera / 2D Front"
  }
};

const ja: typeof zhCN = {
  moves: {
    title: "カメラワーク", orbit: "円弧を描く", dollyIn: "ドリーイン", dollyOut: "ドリーアウト", truck: "横移動", pedestal: "上下移動", drift: "手持ちの揺れ",
    range: "時間範囲", whole: "クリップ全体", fromPlayhead: "再生ヘッドから", duration: "長さ (ms)",
    angle: "回転角 (°)", pitch: "仰角 (°)", current: "現在の角度", step: "角度の刻み", auto: "自動分割",
    focus: "回転の中心", currentTarget: "現在の注視点", focusLayer: "注視：{name}", model: "クリップ全体を 2 ノードに切り替えます。",
    distance: "移動量 (%)", fixedTarget: "注視点を固定", easing: "イージング", error: "半径の最大誤差：キャンバス幅の {n}%",
    replace: "範囲内の {n} 個のキーフレームを置き換えます。", invalid: "時間範囲、移動量と角度の刻みを確認してください。", apply: "経由点を {n} 個生成",
    origin: "カメラの経由点 · {time} ms", poi: "注視点の経由点 · {time} ms", warning: "赤い破線：レイヤーが近接クリップ領域に入ります"
  },
  add: "新規カメラ",
  addHint: "現在のタイムライン上部にカメラトラックを作成",
  addForClip: "専用カメラを追加",
  defaultTrackName: "カメラ {n}",
  defaultClipName: "カメラ {n}",
  clipCameraName: "{name} カメラ",
  badge: "CAM",
  title: "カメラ設定",
  name: "カメラ名",
  tabs: {
    transform: "レンズ",
    animation: "キーフレーム"
  },
  model: {
    label: "ノードモード",
    oneNode: "1ノード（自由回転）",
    twoNode: "2ノード（目標点ロック）"
  },
  scope: {
    label: "適用範囲",
    composition: "現在のコンポジション全体",
    track: "親トラックのみ",
    targets: "指定クリップ",
    targetsLabel: "対象テキストクリップ",
    noTargets: "この階層にバインド可能なテキストクリップがありません",
    badgeComposition: "全体",
    badgeTrack: "親",
    badgeTargets: "{n} 件"
  },
  params: {
    camX: "位置 X (%)",
    camY: "位置 Y (%)",
    camZ: "前後深度 Z (%)",
    poiX: "目標点 X (%)",
    poiY: "目標点 Y (%)",
    poiZ: "目標点 Z (%)",
    rotateX: "ピッチ X (°)",
    rotateY: "ヨー Y (°)",
    rotateZ: "ロール Z (°)",
    fov: "視野角 FOV (°)",
    fovHint: "既定値 55° は BAS 標準パースと一致します。小さいほど望遠、大きいほど広角になります",
    fovApproxHint: "BAS のパースは 55° 固定です。この画角でも位置とサイズは正確ですが、傾いた弾幕の書き出し時のパース変形は近似になります。自動向き調整の弾幕は影響を受けません"
  },
  reset: "位置をリセット",
  danmu3d: {
    parentedHint: "親が設定されているため、この弾幕は親と一緒にカメラの影響を受けます。カメラを適用するには親で 3D レイヤーを有効にしてください",
    title: "3D空間とカメラ",
    threeD: "3Dレイヤー（カメラ追従）",
    threeDHint: "有効にするとアクティブカメラによる透視移動・拡大縮小・3D回転が適用されます（ボタンとパスは書き出し時に非表示のテキスト親で包まれます）",
    z: "Z 深度 (%)",
    zHint: "0 がキャンバス平面、正の値で奥へ、負の値で手前へ配置します",
    billboard: "常にカメラを向く (Billboard)",
    billboardHint: "星やパーティクルが横向きで潰れないよう常に正面をカメラへ向けます"
  },
  group: {
    passthrough: "外部カメラの影響を受ける",
    passthroughHint: "上位タイムラインのカメラをグループ内の 3D 弾幕へ透過適用します"
  },
  scene: {
    title: "3D シーン",
    hint: "右ドラッグで回転 · ドラッグで移動 · ホイールでズーム",
    move: "カメラをドラッグ",
    aim: "注視点をドラッグ",
    depth: "ドラッグで Z 深度を調整",
    reset: "視点をリセット",
    side: "側面図",
    top: "上面図",
    front: "正面図",
    locked: "トラックはロック中です",
    frame: "構図プレビュー",
    noLayers: "弾幕の変形設定で 3D レイヤーを有効にしてください",
    noTargets: "このカメラが制御する 3D レイヤーはありません",
    add: "再生ヘッドの位置にカメラを追加"
  },
  preview: {
    activeCamera: "アクティブカメラ",
    orthographic2d: "2D フロント",
    toggleTitle: "プレビュー視点切替: アクティブカメラ / 2D フロント"
  }
};

export default { "zh-CN": zhCN, en, ja };
