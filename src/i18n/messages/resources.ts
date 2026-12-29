/**
 * Namespace: resources
 * ---------------------------------------------------------------------------
 * Resource library panel. Owner files:
 *   src/components/editor/ResourcesPanel.vue
 *   src/components/editor/resources/ResourcesHeader.vue
 *   src/components/editor/resources/ResourcesList.vue
 *   src/components/editor/resources/ResourcesSidebar.vue
 *   src/utils/resourceUtils.ts
 *
 * Covered strings (from the pre-migration audit):
 *   ResourcesHeader.vue  : '弹幕资源', '添加文本弹幕', '添加按钮弹幕',
 *                          '添加路径弹幕', '上传音频文件', '搜索...'
 *   ResourcesSidebar.vue : '全部', '音频资源'; the three danmaku kinds reuse
 *                          danmu.type.*
 *   ResourcesList.vue    : '暂无资源', '拖放音频文件到这里，或点击上方按钮上传',
 *                          `${name} 封面` (cover alt), `${name} (双击编辑)`,
 *                          '添加到新轨道'; the name/type/duration table headers
 *                          reuse common.name / common.type / common.duration and
 *                          the row actions reuse common.delete
 *   ResourcesPanel.vue   : '释放以上传音频文件', '共 N 个项目', '已选中: X',
 *                          '切换为网格布局' / '切换为列表布局'
 *   utils/resourceUtils.ts: '未命名音频' / '未知项目' fallbacks; the type names
 *                          reuse danmu.type.* and the short badges danmu.short.*
 *
 * Shared keys available: see common.ts and danmu.ts.
 */
const zhCN = {
  /** Panel header title. */
  title: '弹幕资源',
  /** Quick-add buttons of the header, one per danmaku kind. */
  addText: '添加文本弹幕',
  addButton: '添加按钮弹幕',
  addPath: '添加路径弹幕',
  importSvg: '导入 SVG 文件',
  exportSvg: '导出 SVG',
  svgFile: 'SVG 文件',
  svgExportEmpty: '没有可导出的路径，请先填写路径数据。',
  svgExportFailed: '导出 SVG 失败：{message}',
  importSubtitle: '导入字幕 / 歌词 (.srt / .lrc / .ass / .ssa)',
  uploadAudio: '上传音频文件',
  search: '搜索...',
  /** Sidebar tabs (danmaku kinds reuse danmu.type.*). */
  tabAll: '全部',
  tabAudio: '音频资源',
  /** Empty list placeholder. */
  empty: '暂无资源',
  emptyHint: '拖放音频、SVG 或字幕文件 (.srt / .lrc / .ass / .ssa) 到这里，或点击上方按钮导入',
  /** Overlay shown while a file is dragged over the panel. */
  dropOverlay: '释放以导入音频、SVG 或字幕文件',
  /** Footer counters. */
  itemCount: '共 {n} 个项目',
  selected: '已选中: {name}',
  /** Layout toggle button (title + aria-label). */
  viewGrid: '切换为网格布局',
  viewList: '切换为列表布局',
  /** Row action: drop the resource onto a freshly created track. */
  addToNewTrack: '添加到新轨道',
  /** Alt text of the generated audio cover in grid layout. */
  coverAlt: '{name} 封面',
  /** Tooltip of a resource name: hint that a double click renames it. */
  itemTooltip: '{name}（双击编辑）',
  /** Fallback names built by utils/resourceUtils.ts. */
  unnamedAudio: '未命名音频',
  unknownItem: '未知项目',
  bins: '素材箱',
  rootBin: '根目录',
  newBin: '新建素材箱',
  binName: '素材箱名称',
  deleteBinConfirm: '删除素材箱“{name}”？其中的素材和子素材箱将移至上一级。',
  renameResourceDescription: '输入新的素材名称。',
  nameRequired: '请输入名称。',
  newBinTitle: '新建素材箱',
  renameBinTitle: '重命名素材箱',
  renameResourceTitle: '重命名素材',
  deleteBinTitle: '删除素材箱',
  binNameDescription: '输入素材箱名称。',
  binNameRequired: '请输入素材箱名称。',
  moveBin: '移动素材箱',
  moveAsset: '移动所选素材',
  relinkMismatch: '所选文件与“{name}”不匹配（原大小 {oldSize} 字节，现为 {newSize} 字节，或文件类型不同）。仍要重链接吗？',
  historyAudioUnavailable: '无法读取或恢复音频“{name}”，撤销或重做已取消。请检查源文件及访问权限后重试。',
  svgImportFailed: '导入 SVG 失败：{message}',
  svgImportPartialNotice: 'SVG 已导入，但部分特性不受 BAS 支持已跳过：\n{details}',
  svgWarnings: {
    invalidSvg: '无法解析 SVG 文件，请检查 XML 语法是否正确。',
    emptySvg: 'SVG 中未找到可导入的矢量图形。',
    unsupportedElement: '已跳过不受支持的 SVG 元素 {element}。',
    unsupportedTransform: '已跳过包含旋转、错切或非均匀缩放的复杂 transform，请先在矢量软件中展平变换。',
    unsupportedPaint: 'BAS 不支持渐变或图案填充（url(...)），已回退为纯色。',
    pathLimitExceeded: 'SVG 包含 {total} 条路径，已截断保留前 {max} 条。',
  },
}

const en: typeof zhCN = {
  title: 'Danmaku resources',
  addText: 'Add text danmaku',
  addButton: 'Add button danmaku',
  addPath: 'Add path danmaku',
  importSvg: 'Import SVG file',
  exportSvg: 'Export SVG',
  svgFile: 'SVG file',
  svgExportEmpty: 'Enter path data before exporting the SVG.',
  svgExportFailed: 'Failed to export SVG: {message}',
  importSubtitle: 'Import subtitles / lyrics (.srt / .lrc / .ass / .ssa)',
  uploadAudio: 'Upload audio file',
  search: 'Search...',
  tabAll: 'All',
  tabAudio: 'Audio',
  empty: 'No resources yet',
  emptyHint: 'Drop audio, SVG, or subtitle (.srt / .lrc / .ass / .ssa) files here, or use the buttons above',
  dropOverlay: 'Drop to import audio, SVG, or subtitle file',
  itemCount: '{n} items',
  selected: 'Selected: {name}',
  viewGrid: 'Switch to grid layout',
  viewList: 'Switch to list layout',
  addToNewTrack: 'Add to new track',
  coverAlt: '{name} cover',
  itemTooltip: '{name} (double-click to edit)',
  unnamedAudio: 'Untitled audio',
  unknownItem: 'Unknown item',
  bins: 'Bins',
  rootBin: 'Root',
  newBin: 'New bin',
  binName: 'Bin name',
  deleteBinConfirm: 'Delete bin “{name}”? Its assets and child bins will move to its parent.',
  renameResourceDescription: 'Enter a new resource name.',
  nameRequired: 'Enter a name.',
  newBinTitle: 'Create bin',
  renameBinTitle: 'Rename bin',
  renameResourceTitle: 'Rename resource',
  deleteBinTitle: 'Delete bin',
  binNameDescription: 'Enter a name for this bin.',
  binNameRequired: 'Enter a bin name.',
  moveBin: 'Move bin',
  moveAsset: 'Move selected asset',
  relinkMismatch: 'The selected file differs from “{name}” (original size {oldSize} bytes, new size {newSize} bytes, or a different file type). Relink anyway?',
  historyAudioUnavailable: 'Audio “{name}” cannot be read or restored. Undo or redo was cancelled. Check the source file and permissions, then retry.',
  svgImportFailed: 'Failed to import SVG: {message}',
  svgImportPartialNotice: 'SVG imported with unsupported features skipped:\n{details}',
  svgWarnings: {
    invalidSvg: 'Could not parse the SVG file. Check that the XML syntax is valid.',
    emptySvg: 'No importable vector shapes were found in the SVG.',
    unsupportedElement: 'Skipped unsupported SVG element {element}.',
    unsupportedTransform: 'Skipped complex transform (rotate, skew, or non-uniform scale). Flatten transforms in your vector editor first.',
    unsupportedPaint: 'BAS does not support gradients or patterns (url(...)); fell back to solid color.',
    pathLimitExceeded: 'The SVG contains {total} paths; imported the first {max}.',
  },
}

const ja: typeof zhCN = {
  title: '弾幕リソース',
  addText: 'テキスト弾幕を追加',
  addButton: 'ボタン弾幕を追加',
  addPath: 'パス弾幕を追加',
  importSvg: 'SVG ファイルをインポート',
  exportSvg: 'SVG をエクスポート',
  svgFile: 'SVG ファイル',
  svgExportEmpty: 'エクスポートするパスデータを入力してください。',
  svgExportFailed: 'SVG のエクスポートに失敗しました: {message}',
  importSubtitle: '字幕 / 歌詞をインポート (.srt / .lrc / .ass / .ssa)',
  uploadAudio: '音声ファイルをアップロード',
  search: '検索...',
  tabAll: 'すべて',
  tabAudio: '音声',
  empty: 'リソースがありません',
  emptyHint: 'ここに音声、SVG、字幕 (.srt / .lrc / .ass / .ssa) ファイルをドロップするか、上のボタンから追加してください',
  dropOverlay: 'ドロップして音声、SVG、字幕ファイルをインポート',
  itemCount: '全 {n} 件',
  selected: '選択中: {name}',
  viewGrid: 'グリッド表示に切り替え',
  viewList: 'リスト表示に切り替え',
  addToNewTrack: '新しいトラックに追加',
  coverAlt: '{name} のカバー',
  itemTooltip: '{name}（ダブルクリックで編集）',
  unnamedAudio: '無題の音声',
  unknownItem: '不明な項目',
  bins: '素材箱',
  rootBin: 'ルート',
  newBin: '素材箱を作成',
  binName: '素材箱の名前',
  renameResourceDescription: '新しい素材名を入力してください。',
  nameRequired: '名前を入力してください。',
  deleteBinConfirm: '素材箱「{name}」を削除しますか？素材と子の素材箱は親に移動します。',
  moveBin: '素材箱を移動',
  moveAsset: '選択した素材を移動',
  newBinTitle: '素材箱を作成',
  renameBinTitle: '素材箱の名前を変更',
  renameResourceTitle: '素材名を変更',
  deleteBinTitle: '素材箱を削除',
  binNameDescription: '素材箱の名前を入力してください。',
  binNameRequired: '素材箱の名前を入力してください。',
  relinkMismatch: '選択したファイルは「{name}」と異なります（元のサイズ {oldSize} バイト、新しいサイズ {newSize} バイト、または種類が異なります）。再リンクしますか？',
  historyAudioUnavailable: '音声「{name}」を読み込むか復元できないため、元に戻す・やり直しを中止しました。元のファイルとアクセス権を確認して再試行してください。',
  svgImportFailed: 'SVG のインポートに失敗しました: {message}',
  svgImportPartialNotice: 'SVG をインポートしましたが、BAS 非対応の一部機能はスキップされました:\n{details}',
  svgWarnings: {
    invalidSvg: 'SVG ファイルを解析できませんでした。XML 構文を確認してください。',
    emptySvg: 'インポート可能なベクター図形が SVG 内に見つかりませんでした。',
    unsupportedElement: '未対応の SVG 要素 {element} をスキップしました。',
    unsupportedTransform: '回転・傾斜・非均一拡大縮小などの複雑な transform をスキップしました。ベクター編集ソフトで変換をフラット化してください。',
    unsupportedPaint: 'BAS はグラデーションやパターン（url(...)）に非対応のため単色にフォールバックしました。',
    pathLimitExceeded: 'SVG に {total} 個のパスが含まれていたため、先頭 {max} 個のみインポートしました。',
  },
}
export default { 'zh-CN': zhCN, en, ja }
