const zhCN = {
  title: "历史记录",
  undo: "撤销",
  redo: "重做",
  initial: "初始状态",
  earliest: "最早保留的状态",
  canvasResized: "调整画布至 {width} × {height}",
  fpsChanged: "帧率改为 {fps} FPS",
  markersAdded: "添加 {count} 个标记",
  markersRemoved: "删除 {count} 个标记",
  markersUpdated: "编辑 {count} 个标记",
  trackAdded: "添加轨道",
  trackRemoved: "删除轨道",
  trackReordered: "调整轨道顺序",
  trackUpdated: {
    lock: "锁定轨道", unlock: "解锁轨道", show: "显示轨道", hide: "隐藏轨道", mute: "轨道静音",
    unmute: "取消轨道静音", solo: "轨道独奏", unsolo: "取消轨道独奏", rename: "重命名轨道", edit: "编辑轨道"
  },
  clipsAdded: "添加片段",
  clipsRemoved: "删除片段",
  clipsMoved: "移动片段",
  clipsTrimmed: "调整片段时长",
  groupChanged: "调整片段分组",
  keyframesUpdated: { danmu: "编辑弹幕关键帧", camera: "编辑摄像机关键帧", mixed: "编辑弹幕和摄像机关键帧" },
  effectsUpdated: "编辑特效",
  clipPropertiesUpdated: "编辑片段属性",
  assetUpdated: "编辑素材",
  assetsChanged: "更改素材列表",
  binsChanged: "编辑素材箱",
  projectEdited: "编辑工程"
};

const en: typeof zhCN = {
  title: "History",
  undo: "Undo",
  redo: "Redo",
  initial: "Initial state",
  earliest: "Earliest available state",
  canvasResized: "Resize canvas to {width} × {height}",
  fpsChanged: "Set frame rate to {fps} FPS",
  markersAdded: "Markers added: {count}",
  markersRemoved: "Markers removed: {count}",
  markersUpdated: "Markers edited: {count}",
  trackAdded: "Add tracks",
  trackRemoved: "Delete tracks",
  trackReordered: "Reorder tracks",
  trackUpdated: {
    lock: "Lock track", unlock: "Unlock track", show: "Show track", hide: "Hide track", mute: "Mute track",
    unmute: "Unmute track", solo: "Solo track", unsolo: "Turn off solo", rename: "Rename track", edit: "Edit track"
  },
  clipsAdded: "Add clips",
  clipsRemoved: "Delete clips",
  clipsMoved: "Move clips",
  clipsTrimmed: "Change clip duration",
  groupChanged: "Change clip grouping",
  keyframesUpdated: { danmu: "Edit danmaku keyframes", camera: "Edit camera keyframes", mixed: "Edit danmaku and camera keyframes" },
  effectsUpdated: "Edit effects",
  clipPropertiesUpdated: "Edit clip properties",
  assetUpdated: "Edit assets",
  assetsChanged: "Change asset list",
  binsChanged: "Edit bins",
  projectEdited: "Edit project"
};

const ja: typeof zhCN = {
  title: "履歴",
  undo: "元に戻す",
  redo: "やり直す",
  initial: "初期状態",
  earliest: "利用できる最も古い状態",
  canvasResized: "キャンバスを {width} × {height} に変更",
  fpsChanged: "フレームレートを {fps} FPS に変更",
  markersAdded: "マーカーを {count} 個追加",
  markersRemoved: "マーカーを {count} 個削除",
  markersUpdated: "マーカーを {count} 個編集",
  trackAdded: "トラックを追加",
  trackRemoved: "トラックを削除",
  trackReordered: "トラックを並べ替え",
  trackUpdated: {
    lock: "トラックをロック", unlock: "トラックのロックを解除", show: "トラックを表示", hide: "トラックを非表示",
    mute: "トラックをミュート", unmute: "ミュートを解除", solo: "トラックをソロに設定", unsolo: "ソロを解除",
    rename: "トラック名を変更", edit: "トラックを編集"
  },
  clipsAdded: "クリップを追加",
  clipsRemoved: "クリップを削除",
  clipsMoved: "クリップを移動",
  clipsTrimmed: "クリップの長さを変更",
  groupChanged: "クリップのグループを変更",
  keyframesUpdated: { danmu: "弾幕のキーフレームを編集", camera: "カメラのキーフレームを編集", mixed: "弾幕とカメラのキーフレームを編集" },
  effectsUpdated: "エフェクトを編集",
  clipPropertiesUpdated: "クリップのプロパティを編集",
  assetUpdated: "素材を編集",
  assetsChanged: "素材リストを変更",
  binsChanged: "ビンを編集",
  projectEdited: "プロジェクトを編集"
};

export default { "zh-CN": zhCN, en, ja };
