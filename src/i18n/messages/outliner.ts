const labels = {
  title: ["场景大纲与图层", "Scene outliner and layers", "シーンの構成とレイヤー"],
  layers: ["图层", "Layers", "レイヤー"],
  outline: ["大纲", "Outline", "構成"],
  relations: ["关系", "Relations", "関連"],
  search: ["搜索场景", "Search scene", "シーンを検索"],
  threeD: ["3D", "3D", "3D"],
  linked: ["父子", "Parent links", "親子"],
  warnings: ["仅警告", "Warnings only", "警告のみ"],
  issues: ["{count} 个父子关系异常", "{count} parent link issues", "親子関係の問題 {count} 件"],
  cameras: ["摄像机", "Cameras", "カメラ"],
  isolated: ["隔离外层镜头", "Outer cameras blocked", "外側のカメラを遮断"],
  inherited: ["继承目标", "Inherited target", "継承した対象"],
  active: ["当前帧活跃", "Active at playhead", "現在のフレームで有効"],
  locked: ["轨道已锁定", "Track locked", "トラックはロック中です"],
  hidden: ["隐藏或已禁用", "Hidden or disabled", "非表示または無効"],
  solo: ["独奏", "Solo", "ソロ"],
  opacity: ["有效不透明度 {value}%", "Effective opacity {value}%", "実効不透明度 {value}%"],
  collapse: ["折叠", "Collapse", "折りたたむ"],
  expand: ["展开", "Expand", "展開"],
  move: ["拖动调整同级图层顺序", "Drag to reorder sibling layers", "ドラッグして同階層を並べ替え"],
  blocked: ["只能在同一父级内调整，且不能改动锁定图层。", "Stay within one parent and leave locked layers unchanged.", "同じ親の中で、ロックされたレイヤーを変更せずに移動してください。"],
  empty: ["没有匹配项", "No matches", "該当なし"],
  noLayers: ["当前帧没有图层", "No layers at the playhead", "現在のフレームにレイヤーはありません"],
  frozen: ["播放期间保留最近一次定位的图层", "Layers held at the last seek during playback", "再生中は最後に移動した位置のレイヤーを表示します"]
} satisfies Record<string, [string, string, string]>;

function column(index: 0 | 1 | 2) {
  return Object.fromEntries(Object.entries(labels).map(([key, row]) => [key, row[index]])) as Record<keyof typeof labels, string>;
}

export default { "zh-CN": column(0), en: column(1), ja: column(2) };
