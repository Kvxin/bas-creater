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
  pathImportLocked: '请先解锁当前分组或其上级分组所在的轨道。',
  raster: {
    title: "图片转路径", hint: "选择、拖入或粘贴 PNG、WebP、JPEG 或 GIF 图片。动图只取首帧。",
    choose: "选择图片", name: "素材基础名", mode: "转换模式", pixel: "像素画", alpha: "透明剪影",
    luma: "亮度阈值", poster: "多色分层", original: "原图", vector: "矢量", compare: "对比",
    zoomIn: "放大", zoomOut: "缩小", gridSize: "网格最长边", resolution: "工作分辨率（最长边）",
    maxColors: "颜色上限", posterColors: "分层色数", alphaThreshold: "不透明度阈值", lumaThreshold: "亮度分界",
    invert: "反选前景", fill: "填充色", speckleMinArea: "最小色块面积（像素）", simplifyTolerance: "简化容差",
    smooth: "平滑曲线", precision: "保留一位小数", area: "{color} · {area} 像素",
    paths: "路径 {n} / {max}", nodes: "节点 {n}", chars: "预估 BAS 字符数", submit: "导入到时间轴",
    busy: "正在处理图片…", warning: "BAS 代码较长。可降低分辨率、减少颜色或增大简化容差。",
    decode: "图片解码失败，请选择有效的 PNG、WebP、JPEG 或 GIF 文件。",
    empty: "没有可见轮廓，请检查透明区域、阈值或最小色块面积。",
    failed: "路径转换或导入失败，请调整参数或更换图片。"
  },
  importSubtitle: '导入字幕 / 歌词 (.srt / .lrc / .ass / .ssa)',
  uploadAudio: '上传音频文件',
  search: '搜索...',
  /** Sidebar tabs (danmaku kinds reuse danmu.type.*). */
  tabAll: '全部',
  tabAudio: '音频资源',
  /** Empty list placeholder. */
  empty: '暂无资源',
  emptyHint: '拖放图片、音频、SVG、XML 弹幕或字幕文件 (.srt / .lrc / .ass / .ssa) 到这里，或点击上方按钮导入',
  /** Overlay shown while a file is dragged over the panel. */
  dropOverlay: '释放以导入图片、音频、SVG、字幕或 XML 弹幕',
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
  pathImportLocked: 'Unlock the track containing this group or its parent group first.',
  raster: {
    title: "Image to paths", hint: "Choose, drop or paste a PNG, WebP, JPEG or GIF. Only the first frame is used.",
    choose: "Choose image", name: "Asset base name", mode: "Conversion mode", pixel: "Pixel art", alpha: "Alpha silhouette",
    luma: "Luma threshold", poster: "Posterize", original: "Original", vector: "Vector", compare: "Compare",
    zoomIn: "Zoom in", zoomOut: "Zoom out", gridSize: "Longest grid edge", resolution: "Resolution (longest edge)",
    maxColors: "Color limit", posterColors: "Layer colors", alphaThreshold: "Alpha threshold", lumaThreshold: "Luma cutoff",
    invert: "Invert foreground", fill: "Fill color", speckleMinArea: "Minimum area (pixels)", simplifyTolerance: "Simplification tolerance",
    smooth: "Smooth curves", precision: "Keep one decimal place", area: "{color} · {area} pixels",
    paths: "Paths {n} / {max}", nodes: "Nodes {n}", chars: "Estimated BAS characters", submit: "Import to timeline",
    busy: "Processing image…", warning: "Large BAS output. Reduce resolution or colors, or increase simplification tolerance.",
    decode: "Cannot decode this image. Choose a valid PNG, WebP, JPEG or GIF file.",
    empty: "No visible contours. Check transparency, thresholds and minimum area.",
    failed: "Could not convert or import paths. Adjust the settings or try another image."
  },
  importSubtitle: 'Import subtitles / lyrics (.srt / .lrc / .ass / .ssa)',
  uploadAudio: 'Upload audio file',
  search: 'Search...',
  tabAll: 'All',
  tabAudio: 'Audio',
  empty: 'No resources yet',
  emptyHint: 'Drop images, audio, SVG, danmaku XML or subtitle (.srt / .lrc / .ass / .ssa) files here, or use the buttons above',
  dropOverlay: 'Drop images, audio, SVG, subtitles or danmaku XML to import',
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
  pathImportLocked: '現在のグループまたは親グループがあるトラックのロックを解除してください。',
  raster: {
    title: "画像をパスに変換", hint: "PNG、WebP、JPEG、GIF を選択、ドロップまたは貼り付け。アニメーションは最初のフレームのみ使用します。",
    choose: "画像を選択", name: "素材の基本名", mode: "変換モード", pixel: "ドット絵", alpha: "透明度でシルエット化",
    luma: "輝度で二値化", poster: "色別にレイヤー化", original: "元画像", vector: "ベクター", compare: "比較",
    zoomIn: "拡大", zoomOut: "縮小", gridSize: "グリッドの長辺", resolution: "作業解像度（長辺）",
    maxColors: "最大色数", posterColors: "レイヤー色数", alphaThreshold: "不透明度のしきい値", lumaThreshold: "輝度のしきい値",
    invert: "前景を反転", fill: "塗りの色", speckleMinArea: "最小面積（ピクセル）", simplifyTolerance: "単純化の許容誤差",
    smooth: "滑らかな曲線", precision: "小数第 1 位まで保持", area: "{color} · {area} ピクセル",
    paths: "パス {n} / {max}", nodes: "ノード {n}", chars: "推定 BAS 文字数", submit: "タイムラインに追加",
    busy: "画像を処理中…", warning: "BAS コードが長くなります。解像度や色数を下げるか、許容誤差を大きくしてください。",
    decode: "画像を読み取れません。有効な PNG、WebP、JPEG、GIF を選択してください。",
    empty: "輪郭が見つかりません。透明部分、しきい値、最小面積を確認してください。",
    failed: "パスの変換または追加に失敗しました。設定や画像を変えてください。"
  },
  importSubtitle: '字幕 / 歌詞をインポート (.srt / .lrc / .ass / .ssa)',
  uploadAudio: '音声ファイルをアップロード',
  search: '検索...',
  tabAll: 'すべて',
  tabAudio: '音声',
  empty: 'リソースがありません',
  emptyHint: 'ここに画像、音声、SVG、弾幕 XML、字幕 (.srt / .lrc / .ass / .ssa) ファイルをドロップするか、上のボタンから追加してください',
  dropOverlay: '画像、音声、SVG、字幕、弾幕 XML をドロップしてインポート',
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
