/**
 * Namespace: menus
 * ---------------------------------------------------------------------------
 * Context menu registry (src/config/menus.ts) rendered by
 * src/components/GlobalContextMenu.vue.
 *
 * IMPORTANT: MENU_REGISTRY is a module level config evaluated once at import
 * time, so it stores wording as message KEYS (`MenuItem.labelKey` /
 * `MenuConfig.labelKey`) instead of literals; GlobalContextMenu.vue resolves
 * them with `t()` while rendering, which keeps the labels reactive.
 *
 * Only context-menu specific wording lives here. The generic verbs are reused
 * from `common.*` (details / copy / cut / paste / delete / rename) and are NOT
 * duplicated in this namespace.
 *
 * Wording covered (from the pre-migration audit):
 *   '删除轨道', '导入 BAS 弹幕', '片段操作', '音频片段操作', '时间轴', '添加轨道',
 *   '资源操作', '添加到轨道', '未定义的菜单: {menuId}'
 */
const zhCN = {
  trackLock: '锁定轨道',
  trackUnlock: '解锁轨道',
  trackSolo: '独奏音轨',
  trackUnsolo: '取消独奏',
  trackMoveUp: '上移轨道',
  trackMoveDown: '下移轨道',
  trackDelete: '删除轨道',
  /** Track context menu: opens the BAS import dialog for that track. */
  trackImportBas: '导入 BAS 弹幕',
  /** Group labels of the registry entries (rendered as the menu header). */
  clipActions: '片段操作',
  splitElement: '拆分元素',
  splitLeft: '拆分并删除左侧',
  splitRight: '拆分并删除右侧',
  splitFailed: '无法拆分此片段：当前动画包含不支持安全拆分的属性或缓动。',
  trimStartToPlayhead: '裁剪起点至播放头 (Alt+[)',
  trimEndToPlayhead: '裁剪终点至播放头 (Alt+])',
  rippleDelete: '涟漪删除 (Shift+Delete)',
  audioClipActions: '音频片段操作',
  timelineActions: '时间轴',
  workAreaActions: '工作区与循环',
  workAreaSetIn: '在此处设入点 (I)',
  workAreaSetOut: '在此处设出点 (O)',
  workAreaClear: '清除工作区 (Alt+X)',
  loopEnable: '开启循环播放 (L)',
  loopDisable: '关闭循环播放 (L)',
  addTrack: '添加轨道',
  addCamera: '新建摄像机',
  addCameraForClip: '添加专属摄像机',
  addCameraSubTrack: '添加摄像机子轨道',
  subTrackDelete: '删除子轨道',
  cameraClipActions: '摄像机操作',
  canvasItemActions: '画布元素',
  bringToFront: '置于顶层',
  bringForward: '上移一层',
  sendBackward: '下移一层',
  sendToBack: '置于底层',
  selectLayerBelow: '选择下层元素',
  locateInTimeline: '在时间轴中定位',
  resourceActions: '资源操作',
  addToTrack: '添加到轨道',
  keyframeActions: '关键帧操作',
  reverseKeyframes: '时间反转关键帧',
  /** Fallback for a menu id that has no entry in MENU_REGISTRY. */
  undefined: '未定义的菜单: {menuId}',
}

const en: typeof zhCN = {
  trackLock: 'Lock track',
  trackUnlock: 'Unlock track',
  trackSolo: 'Solo audio track',
  trackUnsolo: 'Unsolo audio track',
  trackMoveUp: 'Move track up',
  trackMoveDown: 'Move track down',
  trackDelete: 'Delete track',
  trackImportBas: 'Import BAS danmaku',
  clipActions: 'Clip actions',
  splitElement: 'Split element',
  splitLeft: 'Split left',
  splitRight: 'Split right',
  splitFailed: 'Cannot split this clip because its animation contains properties or easing that cannot be split safely.',
  trimStartToPlayhead: 'Trim start to playhead (Alt+[)',
  trimEndToPlayhead: 'Trim end to playhead (Alt+])',
  rippleDelete: 'Ripple delete (Shift+Delete)',
  audioClipActions: 'Audio clip actions',
  timelineActions: 'Timeline',
  workAreaActions: 'Work area & loop',
  workAreaSetIn: 'Set In point here (I)',
  workAreaSetOut: 'Set Out point here (O)',
  workAreaClear: 'Clear work area (Alt+X)',
  loopEnable: 'Enable loop playback (L)',
  loopDisable: 'Disable loop playback (L)',
  addTrack: 'Add track',
  addCamera: 'New camera',
  addCameraForClip: 'Add dedicated camera',
  addCameraSubTrack: 'Add camera sub-track',
  subTrackDelete: 'Delete sub-track',
  cameraClipActions: 'Camera actions',
  canvasItemActions: 'Canvas element',
  bringToFront: 'Bring to front',
  bringForward: 'Bring forward',
  sendBackward: 'Send backward',
  sendToBack: 'Send to back',
  selectLayerBelow: 'Select layer below',
  locateInTimeline: 'Locate in timeline',
  resourceActions: 'Resource actions',
  addToTrack: 'Add to track',
  keyframeActions: 'Keyframe actions',
  reverseKeyframes: 'Reverse keyframes',
  undefined: 'Undefined menu: {menuId}',
}

const ja: typeof zhCN = {
  trackLock: 'トラックをロック',
  trackUnlock: 'トラックのロックを解除',
  trackSolo: '音声トラックをソロ',
  trackUnsolo: 'ソロを解除',
  trackMoveUp: 'トラックを上に移動',
  trackMoveDown: 'トラックを下に移動',
  trackDelete: 'トラックを削除',
  trackImportBas: 'BAS 弾幕をインポート',
  clipActions: 'クリップの操作',
  splitElement: '要素を分割',
  splitLeft: '分割して左側を削除',
  splitRight: '分割して右側を削除',
  splitFailed: 'このクリップのアニメーションには安全に分割できない属性またはイージングが含まれています。',
  trimStartToPlayhead: '開始位置を再生ヘッドまでトリム (Alt+[)',
  trimEndToPlayhead: '終了位置を再生ヘッドまでトリム (Alt+])',
  rippleDelete: 'リップル削除 (Shift+Delete)',
  audioClipActions: '音声クリップの操作',
  timelineActions: 'タイムライン',
  workAreaActions: 'ワークエリアとループ',
  workAreaSetIn: 'ここにイン点を設定 (I)',
  workAreaSetOut: 'ここにアウト点を設定 (O)',
  workAreaClear: 'ワークエリアを消去 (Alt+X)',
  loopEnable: 'ループ再生を有効化 (L)',
  loopDisable: 'ループ再生を無効化 (L)',
  addTrack: 'トラックを追加',
  addCamera: '新規カメラ',
  addCameraForClip: '専用カメラを追加',
  addCameraSubTrack: 'カメラサブトラックを追加',
  subTrackDelete: 'サブトラックを削除',
  cameraClipActions: 'カメラの操作',
  canvasItemActions: 'キャンバス要素',
  bringToFront: '最前面へ移動',
  bringForward: '前面へ移動',
  sendBackward: '背面へ移動',
  sendToBack: '最背面へ移動',
  selectLayerBelow: '下の要素を選択',
  locateInTimeline: 'タイムラインで選択',
  resourceActions: 'リソースの操作',
  addToTrack: 'トラックに追加',
  keyframeActions: 'キーフレームの操作',
  reverseKeyframes: 'キーフレームを時間反転',
  undefined: '未定義のメニュー: {menuId}',
}

export default { 'zh-CN': zhCN, en, ja }
