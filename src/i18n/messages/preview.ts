/**
 * Namespace: preview
 * ---------------------------------------------------------------------------
 * Preview / stage panel (src/components/editor/PreviewPanel.vue): the zoom and
 * fullscreen overlay, the playback transport bar and the canvas resolution
 * menu. Also holds the screen-reader labels of the transform handles drawn on
 * top of the stage (src/components/editor/controls/TransformControls.vue).
 *
 * Deliberately NOT translated (they are data, not prose):
 *   - canvas preset labels / aspects: '800×450', '16:9', … (CANVAS_PRESETS)
 *   - zoom preset numbers: 25% … 200%
 *
 * Shared keys available: common.ts — reuse where the meaning matches exactly.
 * Dev-only console output does not need translation.
 */
const zhCN = {
  monitor: {
    metronome: '节拍器', settings: '监听设置', mute: '全部静音', unmute: '取消全部静音',
    volume: '主监听音量', clickVolume: '节拍器音量', signature: '拍号', noAccent: '无重音',
    source: '触发源', beat: '仅节拍', all: '全部标记', manual: '仅手动',
    noMarkers: '当前时间轴没有匹配的标记。',
  },
  pen: {
    title: '钢笔绘制',
    hint: '钢笔绘制：单击落点，拖出曲线，Alt 调整单侧手柄，Shift 约束角度。点击起点闭合，双击或 Enter 完成，退格删点，Esc 取消。',
    requires2d: '请切换到 2D 正交视图绘制路径',
  },
  pencil: {
    tool: '自由手绘（铅笔）', name: '手绘路径', stroke: '描边色', width: '线宽', smooth: '平滑度',
    fill: '填充色', opacity: '填充不透明度', close: '靠近起点时闭合', multi: '多笔连绘',
    undo: '撤回上一笔 (Backspace)', apply: '合并成片 (Enter)', cancel: '取消绘制 (Esc)',
    stats: '{anchors} 点 · {curves} 段 · 约 {chars} 字符'
  },
  zoom: {
    /** Tooltip of the "+" button in the stage overlay. */
    in: '放大',
    /** Tooltip of the "−" button in the stage overlay. */
    out: '缩小',
    /** Tooltip of the percentage button that rescales the canvas to the viewport. */
    fitToWindow: '点击适配窗口',
    /** Zoom level shown while the canvas is scaled to fit the whole viewport. */
    fit: '适应',
    /** Tooltip of the zoom dropdown in the bottom toolbar. */
    menu: '视图缩放',
  },
  fullscreen: {
    enter: '全屏',
    exit: '退出全屏',
  },
  groupContext: '工程上下文',
  guides: {
    toggle: '安全区与三分线参考线',
  },
  onion: {
    title: '洋葱皮', toggle: '洋葱皮 ({shortcut})', frames: '按帧', keyframes: '按关键帧',
    selection: '仅选区', all: '全部图层', empty: '请选择片段，或切换至全部图层。',
    prevCount: '前帧数', nextCount: '后帧数', step: '帧步长', opacity: '残影强度',
    below: '当前帧下方', above: '当前帧上方',
  },
  reference: {
    toggle: '画布背景与参考媒体',
    backdropBlack: '纯黑',
    backdropCheckerboard: '透明网格',
    chooseMedia: '选择图片 / 视频',
    clearMedia: '清除',
    opacity: '透明度',
    offsetMs: '时间偏移',
    muteVideo: '参考视频静音',
  },
  playback: {
    play: '播放',
    pause: '暂停',
    /** Restart playback from time 0. */
    fromStart: '从头播放',
    /** Seek back to time 0, keeping the paused state. */
    seekToStart: '回到开头',
    prevFrame: '上一帧 ({shortcut})，后退 10 帧 ({ten})',
    nextFrame: '下一帧 ({shortcut})，前进 10 帧 ({ten})',
    /** Jump forward by a fixed step. */
    skipForward: '快进',
    /** Toggle loop playback (L). */
    rate: '预览倍速：{rate}×（播放中 {slower} / {faster}）',
    loop: '循环播放 ({shortcut})',
  },
  timecode: {
    /** Tooltip on the preview timecode button. */
    triggerTitle: '点击切换时间码格式，双击输入时间跳转。Home / End 到首尾，加 Shift 到工作区起止点',
    /** Accessible label of the inline timecode jump input. */
    inputLabel: '跳转到指定时间',
  },
  resolution: {
    /** Tooltip of the canvas resolution dropdown. */
    menu: '画布分辨率',
    /** Label of the custom canvas width field. */
    width: '宽',
    /** Label of the custom canvas height field. */
    height: '高',
    canvasWidth: '画布宽度',
    canvasHeight: '画布高度',
    applyCustomSize: '应用自定义尺寸',
  },
  /** Screen-reader labels of the transform handles; `{corner}` is nw/ne/se/sw. */
  transform: {
    nudge: '方向键微调 1 像素，加 Shift 移动 10 像素，Esc 退出微调',
    scaleHandle: '缩放 {corner}',
    rotateHandle: '旋转',
    anchorHandle: '移动变换锚点',
    anchorHint: '拖动锚点，按住 Shift 暂停吸附，双击居中',
    pathNodeHandle: '拖拽路径节点 {index}',
    pathControlHandle: '拖拽贝塞尔控制柄',
    pathSegmentMidpoint: '在此线段插入节点',
    pathToggleCurve: '切换直线 / 曲线段',
    pathToggleClosed: '切换路径闭合 (Z)',
    pathDeleteNode: '删除选中节点 (Delete)',
    motionPathWaypoint: '运动路径关键帧路点 {index}',
    unsupportedTransformTitle: '当前变换或父级尺寸不支持画布操作，请使用属性面板编辑',
    childDragHintTitle: '支持单选或同一父级子对象多选拖动；其他多选、缩放、旋转和锚点请使用属性面板',
    mixedSelectionHintTitle: '根对象与子对象混合选择时不能拖动，请分别编辑',
  },
  errors: {
    notInitialized: 'BAS 预览尚未初始化',
    outOfDate: '预览未同步最新修改：',
    locateClip: '定位片段',
  },
}

const en: typeof zhCN = {
  monitor: {
    metronome: 'Metronome', settings: 'Monitor settings', mute: 'Mute all', unmute: 'Unmute all',
    volume: 'Monitor volume', clickVolume: 'Metronome volume', signature: 'Time signature', noAccent: 'No accent',
    source: 'Source', beat: 'Beats only', all: 'All markers', manual: 'Manual only',
    noMarkers: 'No matching markers in this timeline.',
  },
  pen: {
    title: 'Pen tool',
    hint: 'Pen tool: click to add a point, drag for curves, Alt to split handles, Shift to constrain angles. Click the first point to close, double-click or press Enter to finish, Backspace to remove a point, Esc to cancel.',
    requires2d: 'Switch to 2D Front to draw a path',
  },
  pencil: {
    tool: 'Freehand pencil', name: 'Freehand path', stroke: 'Stroke color', width: 'Width', smooth: 'Smoothing',
    fill: 'Fill color', opacity: 'Fill opacity', close: 'Close near start', multi: 'Multiple strokes',
    undo: 'Undo stroke (Backspace)', apply: 'Combine into one clip (Enter)', cancel: 'Cancel drawing (Esc)',
    stats: 'Points: {anchors} · Curves: {curves} · ~{chars} chars'
  },
  zoom: {
    in: 'Zoom in',
    out: 'Zoom out',
    fitToWindow: 'Click to fit the window',
    fit: 'Fit',
    menu: 'View zoom',
  },
  fullscreen: {
    enter: 'Fullscreen',
    exit: 'Exit fullscreen',
  },
  groupContext: 'Project context',
  guides: {
    toggle: 'Safe area & rule-of-thirds guides',
  },
  onion: {
    title: 'Onion skin', toggle: 'Onion skin ({shortcut})', frames: 'Frames', keyframes: 'Keyframes',
    selection: 'Selection', all: 'All layers', empty: 'Select clips or switch to all layers.',
    prevCount: 'Previous', nextCount: 'Next', step: 'Frame step', opacity: 'Opacity',
    below: 'Below current', above: 'Above current',
  },
  reference: {
    toggle: 'Canvas backdrop & reference media',
    backdropBlack: 'Black',
    backdropCheckerboard: 'Checkerboard',
    chooseMedia: 'Choose image / video',
    clearMedia: 'Clear',
    opacity: 'Opacity',
    offsetMs: 'Offset',
    muteVideo: 'Mute reference video',
  },
  playback: {
    play: 'Play',
    pause: 'Pause',
    fromStart: 'Play from start',
    seekToStart: 'Back to start',
    prevFrame: 'Previous frame ({shortcut}), back 10 frames ({ten})',
    nextFrame: 'Next frame ({shortcut}), forward 10 frames ({ten})',
    skipForward: 'Skip forward',
    rate: 'Preview speed: {rate}× ({slower} / {faster} during playback)',
    loop: 'Loop playback ({shortcut})',
  },
  timecode: {
    triggerTitle: 'Click to toggle timecode format, double-click to jump. Home / End: timeline bounds, with Shift: work area bounds',
    inputLabel: 'Jump to time',
  },
  resolution: {
    menu: 'Canvas resolution',
    width: 'Width',
    height: 'Height',
    canvasWidth: 'Canvas width',
    canvasHeight: 'Canvas height',
    applyCustomSize: 'Apply custom size',
  },
  transform: {
    nudge: 'Arrow keys: move 1 pixel, Shift: move 10 pixels, Esc: exit nudging',
    scaleHandle: 'Scale {corner}',
    rotateHandle: 'Rotate',
    anchorHandle: 'Move transform anchor',
    anchorHint: 'Drag the anchor, hold Shift to disable snapping, or double-click to center',
    pathNodeHandle: 'Drag path node {index}',
    pathControlHandle: 'Drag Bezier control handle',
    pathSegmentMidpoint: 'Insert node on segment',
    pathToggleCurve: 'Toggle line / curve segment',
    pathToggleClosed: 'Toggle closed path (Z)',
    pathDeleteNode: 'Delete selected node (Delete)',
    motionPathWaypoint: 'Motion path keyframe waypoint {index}',
    unsupportedTransformTitle: 'Current transform or parent size cannot be edited on stage; use the Properties panel',
    childDragHintTitle: 'Supports dragging single or sibling child items; use Properties for scale, rotation and anchor',
    mixedSelectionHintTitle: 'Root and child items cannot be dragged together; edit them separately',
  },
  errors: {
    notInitialized: 'BAS preview is not initialized',
    outOfDate: 'Preview may be out of date:',
    locateClip: 'Locate clip',
  },
}

const ja: typeof zhCN = {
  monitor: {
    metronome: 'メトロノーム', settings: 'モニター設定', mute: 'すべてミュート', unmute: 'すべてのミュートを解除',
    volume: 'モニター音量', clickVolume: 'メトロノーム音量', signature: '拍子', noAccent: '強拍なし',
    source: '対象', beat: 'ビートのみ', all: '全マーカー', manual: '手動のみ',
    noMarkers: '現在のタイムラインに該当するマーカーがありません。',
  },
  pen: {
    title: 'ペンツール',
    hint: 'ペンツール：クリックで点を追加、ドラッグで曲線、Alt で片側のハンドルを調整、Shift で角度を固定。始点で閉じ、ダブルクリックまたは Enter で確定、Backspace で点を削除、Esc で中止。',
    requires2d: 'パスを描くには 2D 正面ビューに切り替えてください',
  },
  pencil: {
    tool: 'フリーハンド（鉛筆）', name: '手描きパス', stroke: '線の色', width: '線幅', smooth: '滑らかさ',
    fill: '塗りの色', opacity: '塗りの不透明度', close: '始点の近くで閉じる', multi: '複数のストローク',
    undo: '最後の線を取り消す (Backspace)', apply: '一つのクリップにまとめる (Enter)', cancel: '描画を中止 (Esc)',
    stats: '{anchors} 点 · {curves} 曲線 · 約 {chars} 文字'
  },
  zoom: {
    in: '拡大',
    out: '縮小',
    fitToWindow: 'クリックでウィンドウに合わせる',
    fit: 'フィット',
    menu: '表示ズーム',
  },
  fullscreen: {
    enter: '全画面表示',
    exit: '全画面表示を終了',
  },
  groupContext: 'グループ外のレイヤーを表示',
  guides: {
    toggle: 'セーフエリアと三分割ガイド',
  },
  onion: {
    title: 'オニオンスキン', toggle: 'オニオンスキン ({shortcut})', frames: 'フレーム', keyframes: 'キーフレーム',
    selection: '選択範囲のみ', all: '全レイヤー', empty: 'クリップを選択するか、全レイヤーに切り替えてください。',
    prevCount: '前のコマ数', nextCount: '後のコマ数', step: 'フレーム間隔', opacity: '残像の濃さ',
    below: '現在のコマの下', above: '現在のコマの上',
  },
  reference: {
    toggle: 'キャンバス背景と参照メディア',
    backdropBlack: '黒',
    backdropCheckerboard: '透過グリッド',
    chooseMedia: '画像 / 動画を選択',
    clearMedia: 'クリア',
    opacity: '不透明度',
    offsetMs: '時間オフセット',
    muteVideo: '参照動画をミュート',
  },
  playback: {
    play: '再生',
    pause: '一時停止',
    fromStart: '最初から再生',
    seekToStart: '先頭に戻る',
    prevFrame: '前のフレーム ({shortcut})、10 フレーム戻る ({ten})',
    nextFrame: '次のフレーム ({shortcut})、10 フレーム進む ({ten})',
    skipForward: '早送り',
    rate: 'プレビュー速度：{rate}×（再生中 {slower} / {faster}）',
    loop: 'ループ再生 ({shortcut})',
  },
  timecode: {
    triggerTitle: 'クリックで表示切替、ダブルクリックで時刻指定。Home / End で先頭・末尾、Shift 併用で作業範囲の始点・終点へ',
    inputLabel: '指定時刻へ移動',
  },
  resolution: {
    menu: 'キャンバス解像度',
    width: '幅',
    height: '高さ',
    canvasWidth: 'キャンバス幅',
    canvasHeight: 'キャンバス高',
    applyCustomSize: 'カスタムサイズを適用',
  },
  transform: {
    nudge: '矢印キーで 1 ピクセル、Shift 併用で 10 ピクセル移動。Esc で微調整を終了',
    scaleHandle: '拡大縮小 {corner}',
    rotateHandle: '回転',
    anchorHandle: '変形の基準点を移動',
    anchorHint: 'アンカーをドラッグ、Shift でスナップを解除、ダブルクリックで中央に移動',
    pathNodeHandle: 'パスノード {index} をドラッグ',
    pathControlHandle: 'ベジェ制御ハンドルをドラッグ',
    pathSegmentMidpoint: 'このセグメントにノードを挿入',
    pathToggleCurve: '直線 / 曲線セグメントを切替',
    pathToggleClosed: 'パスの閉じる/開くを切替 (Z)',
    pathDeleteNode: '選択ノードを削除 (Delete)',
    motionPathWaypoint: 'モーションパスのキーフレーム制御点 {index}',
    unsupportedTransformTitle: '現在の変形または親サイズはキャンバス上で操作できません。プロパティパネルで編集してください',
    childDragHintTitle: '単一または同じ親の子要素のドラッグに対応しています。拡大縮小・回転・基準点はプロパティパネルを使用してください',
    mixedSelectionHintTitle: '親要素と子要素を混在選択した状態ではドラッグできません。個別に編集してください',
  },
  errors: {
    notInitialized: 'BAS プレビューが初期化されていません',
    outOfDate: 'プレビューは最新の変更を反映していません:',
    locateClip: 'クリップへ移動',
  },
}

export default { 'zh-CN': zhCN, en, ja }
