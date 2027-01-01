# 编辑器状态管理、撤销重做、自动保存与音频引擎

## 职责与边界（Source of Truth）

本子系统定义 Pinia Stores 的单一真源边界、撤销重做/自动保存的协同机制，以及 Web Audio 播放与波形缓存边界。

| 模块 | 文件与符号 | 权威职责与边界 |
| --- | --- | --- |
| **工程资产与素材箱** | `src/stores/assets.ts`（`useAssetsStore`） | **全部持久化资产（弹幕 + 音频元数据与位置）及素材箱树 `bins` 的唯一真相源**；删除资产前校验 `useTimelineStore().rootTracks` 无引用 |
| **弹幕投影门面与选中态** | `src/stores/danmu.ts`（`useDanmuStore`） | `danmus` 是代理读写 `useAssetsStore` 的可写 `computed`，**不再持有独立弹幕数组**；负责 `selectedId`/`selected` 与本地化新建文案注入（`localizedIdentity`） |
| **运行时音频句柄** | `src/stores/audio.ts`（`useAudioStore`、`releaseAudioResourceUrl`） | 仅持有不可序列化的 `File` 与会话级 `blob:` URL；持久化元数据归 `useAssetsStore`，由 `useProjectAutoSave` 双向同步；`remove`/`replaceAll`/`clear` 同步释放解码与波形缓存 |
| **时间轴主 Store 与子模块** | `src/stores/timeline.ts`（`useTimelineStore`）、`src/stores/timeline/context.ts`、`clipboard.ts`、`preview.ts`、`groups.ts`、`basImport.ts`、`svgImport.ts`、`subtitleImport.ts`、`bilibiliXmlImport.ts`、`keyframes.ts` | 持有持久化树与工程级配置（`rootTracks`/`rootMarkers`/`fps`/`timeDisplayMode`/`snapEnabled`/`zoomScale`/`projectCanvas`，后者经 `setProjectCanvas` 统一受 `clampCanvasDimension` 约束并由 `loadTimeline` 同步恢复或重置）与运行时编辑态（选区、分组栈、`previewOverlay`、`canvasReferenceSize` 引擎实际测量盒、`cameraPreviewEnabled`、`loopEnabled`/`workAreaInMs`/`workAreaOutMs`/`workArea`/`playbackLoopBounds`、画布对齐桥接 `canvasAlignTargetIds`/`alignCanvasSelection`（支持 `CanvasAlignTarget`：`selection` 与 `canvas`）、画布路径节点编辑态 `pathNodeEditClipId`/`setPathNodeEditClip`、AE 通道展开态 `expandedTrackChannels`、单轨激活特效单选态 `activeTrackEffects`/`selectClipEffect`/`getActiveTrackEffect`/`isActiveTrackEffect`/`isClipEffectActive`/`getVisibleClipEffects`（默认优先最后添加特效）、焦点通道 `selectedKeyframeChannel` 与多选通道关键帧 `selectedKeyframeKeys`，加载工程/切换选中/锁定轨道/清态自动重置且不写入 `.basproj`）；`markers` 先按组根时间边界过滤再映射局部偏移，提供 `generateBeatMarkers` / `clearBeatMarkers` 作用域批量生成与仅清除节拍（无效区间不误删既有节拍，单次写入 `rootMarkers` 支持单步撤销）、`moveTrack`/`moveTrackBy`/`canMoveTrack` 轨道重排、`toggleTrackSolo`/`isTrackAudible`/`hasSoloAudio` 音频独奏、`toggleTrackLock`（支持主轨与子轨及继承锁定门控）、`getEffectTargets`/`attachEffectToClips`（多选片段独立实例批量挂载特效并保留选区）、`alignClipsStartToPlayhead`/`setClipsEqualDuration`/`staggerClips`（跳过锁定轨与 `effectScopeLocked`，按单步撤销执行对齐播放头、等长裁剪与错帧顺排并保留选区）、`trimClip`/`canTrimClipStartToPlayhead`/`canTrimClipEndToPlayhead`/`trimSelectedClipsStartToPlayhead`/`trimSelectedClipsEndToPlayhead`（统一推进音频 `sourceInMs` 并支持单/多选片段起点/终点非破坏性裁齐播放头）、`canRippleRemoveSelectedClips`/`rippleRemoveSelectedClips`（同轨闭合空隙并级联清理 `parentClipId` 与摄像机目标、单步撤销）、`batchUpdateResourceClips`（按 `isTrackLocked` 与 `effectScopeLocked` 仅写未锁定兼容弹幕片段 `overrides` 与时长并保选区单步撤销）、`syncClipStyleToUnlockedInstances` / `clearUnlockedStyleOverrides`（分离实例覆盖同步与母版编辑，保留按钮交互 `target`）、`jumpToTimecode` 直达跳转、`setWorkAreaIn`/`setWorkAreaOut`/`clearWorkArea`/`toggleLoop`（切组自动重置工作区）、`timelineToolMode` / `collectRazorSplitClipIds` 为剃刀工具提供运行时模式与普通/Alt 拆分命中规则；删除片段/轨道时的 `parentClipId` 与摄像机目标级联清理及跨分组定位 `locateAndSelectClip`；`TimeRuler.vue` 仅在本地拖拽态预览工作区边界或整体平移，松手通过 `update-work-area` 一次性调用 `setWorkArea`，支持吸附、Shift 免吸附与 Escape 回滚；`BasExportDialog.vue` 将工作区作为 `scope: "workArea"` 传入编译器，编译副本裁剪跨边界片段且不污染 Store；`clipboard.ts` 支持多选片段复制/剪切/粘贴/复刻与单/多选通道关键帧剪贴板（`pasteKeyframesFromClipboard` 保留相对时间偏移、`interpolation`/`easing` 并按目标类型过滤属性，同时采样保护未选线性通道中间值、遇缓动冲突整批原子中止），`keyframes.ts` 提供受 `isTrackLocked` 与 `isScopeLocked` 门控的单通道拆分/删除、单片段多选（`selectChannelKeyframe`/`toggleKeyframeSelection`）、单事务批量平移/时间拉伸/删除（`applyBatchKeyframeTargets`/`moveSelectedKeyframes`/`stretchSelectedKeyframes`/`removeSelectedKeyframes`）、关键帧时间反转（`canReverseKeyframes`/`reverseKeyframesWithDetail`/`reverseSelectedKeyframes`）、周期循环与往返重复（`inspectRepeatKeyframes`/`canRepeatKeyframes`/`repeatKeyframesWithDetail`/`repeatSelectedKeyframes`）、多选关键帧批量修改缓动/插值（`batchUpdateKeyframesEasing`，按 `(clipId, keyframeId)` 去重并跳过基态与锁定轨道，资源与摄像机片段统一支持完整缓动曲线与 `steps(...)`，在 `PropertiesPanel.vue`、`PropertiesAnimationTab.vue` / `CameraClipProperties.vue` 复用 `KeyframeEasingControls.vue` 与 `timeline-keyframe` 右键菜单提供混合态检测与批量编辑）及带缓动 upsert，`preview.ts` 对锁定音频轨屏蔽音量线预览与静音改写，`svgImport.ts`（`importSvgPaths`）、`subtitleImport.ts`（`importSubtitleCues`）与 `bilibiliXmlImport.ts`（`importBilibiliXml`）提供同步原子批量导入 |
| **时间轴查找与替换** | `src/core/timelineSearch.ts`、`src/stores/timeline.ts`（`searchTimelineMatches`、`replaceTimelineMatch`、`replaceAllTimelineMatches`） | 查找与替换状态属于时间轴编辑态；查找穿透嵌套分组，替换只写片段覆盖或关键帧并跳过锁定命中，全部替换作为一次历史事务提交。 |
| **资源与属性上下文隔离** | `src/components/editor/ResourcesPanel.vue`、`src/components/editor/PropertiesPanel.vue`、`src/components/editor/properties/BatchClipProperties.vue` | 在资源栏切换选中项时清空时间轴片段选区，且 `PropertiesPanel` 经 `resolveBoundResourceClip` 仅在资源 ID 匹配时绑定时间轴片段（隔离无关 `duration`/`parentClipId`/`threeD`/特效）；通过 `countResourceReferences`（`visitTimelineClips`）统计含隐藏轨在内的母版引用数，在多实例共享时明确区分「编辑母版」与「同步样式到未锁定实例」 |
| **弹窗与右键菜单状态** | `src/stores/basImport.ts`、`src/stores/subtitleImport.ts`、`src/stores/clipDetails.ts`、`src/stores/contextMenu.ts`、`src/config/menus.ts` | 局部交互状态；菜单项仅存 `labelKey` 由 `src/components/GlobalContextMenu.vue` 实时翻译 |
| **检查器数值编辑** | `src/core/numericExpression.ts`、`src/components/ui/scrub-number-input/ScrubNumberInput.vue`、`src/composables/useNumericScrub.ts`、`src/composables/useInspectorPreview.ts`、`src/core/inspectorPreview.ts` | 安全算式、标签拖动、按键步进与编辑器实例内的临时画布预览 |
| **撤销重做** | `src/composables/useProjectHistory.ts`（`useProjectHistory`）、`src/core/projectHistory.ts`（`summarizeProjectHistoryChange`）、`src/components/editor/HistoryPopover.vue` | 会话内快照、语义摘要、拖拽/输入合并、快捷键、顶栏多步跳转与音频恢复校验 |
| **自动保存与生命周期门禁** | `src/composables/useProjectAutoSave.ts`（`useProjectAutoSave`） | 防抖串行落盘、外部变更探测、退出前刷盘与更新前保存注册 |
| **交互 Composables** | `src/composables/useTimelineInteractions.ts`、`useTimelinePlayhead.ts`、`usePreviewViewport.ts`、`useTitleBarDrag.ts` | 拖拽/缩放/吸附/舞台视口/标题栏交互（游标拖动经 `onDragStart` 自动暂停活动播放，游标与片段/裁剪/关键帧的高频 `mousemove` 均按 `requestAnimationFrame` 每帧合并并在 `mouseup` 同步刷盘；多选片段拖动走本地 `batchDragDeltaMs` 同轨水平平移，跳过 `isTrackLocked` 片段，松手调用 `useTimelineStore.shiftClipsStartTime` 单次同步提交并按单步撤销，实际移动后通过 `consumeSuppressedClipClick` 忽略紧随 `click` 以便连续拖动；多选关键帧平移与 `Alt` 等比时间拉伸在拖拽期仅更新本地 `tempKeyframeTimes` 瞬态映射，松手经 `applyBatchKeyframeTargets` 单事务提交并生成单条历史快照），均在 `onScopeDispose` 释放全局监听、定时器与挂起帧 |
| **音频播放与波形** | `src/core/audioSchedule.ts`（`computeAudioClipSchedule`）、`src/utils/audio/audio-playback.ts`（`scheduleAudioPlayback`）、`src/utils/audio/audio-engine.ts`（`AudioEngine`、`getAudioEngine`）、`src/core/audioSpectrum.ts`、`src/utils/audio/waveform-cache.ts`、`src/utils/audio/waveform-renderer.ts` | Web Audio 按左闭右开 `[startTimeMs, windowEndMs)` 窗口调度；播放、节拍检测、波形与可视区频谱图共享解码 |

---

## 核心运行路径与协同契约

### 素材库浏览、归档与试听

- `ResourcesPanel.vue` 在空搜索时按当前素材箱和类型页签筛选。非空搜索在同一类型下跨箱检索自定义名称、本地化默认名称、文本正文和按钮文案。点击路径清空搜索并定位。`src/core/resourcePreview.ts` 沿父链构建面包屑，按子箱索引迭代统计素材数，两种方向均跳过重复节点。根目录由界面翻译，存储仍用 `null`。
- `ResourcesList.vue` 两种布局共用 TanStack 的 `sortedItems`，子箱固定在素材前。列表可用宽度小于 224px 时隐藏类型列，仍可从排序按钮调整三列顺序。Shift 范围按当前排序计算，Ctrl/Cmd 切换成员。单选弹幕联动 `useDanmuStore` 和检查器，多选、音频选区及目录位置留在面板。跨箱定位、过滤或历史恢复后，只有可见素材能参与下一次批量移动。
- `useResourceFiling` 仅接受当前面板发起且载荷匹配的拖放。素材保留时间轴使用的单项 `application/json`，另附 `application/x-danmakucut-asset-ids`；文件夹只带 `application/x-danmakucut-bin`。外部文件仍交给面板导入。文件夹、面包屑和移动对话框共用目标检查：阻止自引用、移入后代及失效目标。松手后同步调用 `moveAsset` 或 `moveBin`，一次撤销。删除箱时子箱和素材移到上级。工程仍只存 V7 的 `assets`、`bins` 等原有字段。
- `ResourceThumbnail.vue` 用 `resolveDanmuDefaults` 的样式显示两行文本、按钮和内联 SVG，不实例化 BAS 播放器。路径优先使用合法 `viewBox`，否则使用 `computeAutoPathViewBox` 同时返回的路径和视口，空路径回退到 `0 0 100 100`。描边宽度仅在缩略图中按可读范围限制。
- `useResourceAudition` 只复用一个媒体元素。点击进度条定位，键盘激活进度条回到开头；暂停保留位置。`useAudioMonitorPreferences` 在素材库和主预览间共享主音量与静音。时间轴起播即暂停试听，播放期间禁用试听。换曲、自然结束、删除、换源、过滤掉当前项或卸载均清除旧 `src`，只有音频 Store 释放对象 URL。过期的播放请求不能中断新曲；当前请求失败时清理并提示，可再试。
- 验证：`node --import tsx --test tests/resource-preview.test.ts tests/asset-bins.test.ts`，双端交互见 [端到端测试](e2e-testing.md)。

### 本地 XML 弹幕批量导入

`BilibiliXmlImportDialog.vue` 在组件内完成异步文件读取和 [XML 预处理](bas-compiler-import.md)，取消或切换项目即丢弃。确认后，`src/stores/timeline/bilibiliXmlImport.ts` 的 `importBilibiliXml` 校验当前作用域锁、目标素材箱、批次非空且未超限；`buildXmlTimeline` 在独立树上完成 V7 校验和回编译。失败时工程、选区和历史保持原状。成功时同一同步调用追加 `useAssetsStore().assets` 和当前层轨道，重算祖先时长并选中首个片段或分组。`useProjectHistory` 将素材与轨道合并为一步撤销，自动保存沿用现有 V7 数据，XML 字节和筛选选项不落盘。
### 工作区布局与创作偏好

- `src/stores/editorPreferences.ts`（`useEditorPreferencesStore`）在首次访问时分别读取 `localStorage` 的 `danmakucut-workspace-layout-v1` 和 `danmakucut-creation-preferences-v1`。`src/core/editorPreferences.ts` 逐字段清洗，丢弃旧字段；缺失、不可读或 JSON 损坏时采用默认值。写入失败仍可在当前会话使用设置，设置页提示未保存，失败的键写入成功后清除相应错误。偏好不进入工程历史与自动保存。
- `computeVisibleWorkspaceLayout` 根据窗口尺寸计算可见值。默认左、右、底为 300、280、280 像素，缩窗时优先保留预览面板的 360×180 空间。宽度不足时仅显示用户选择的一侧；连单栏也容不下时该栏浮在预览上，可再次切换隐藏。常规时间轴上限为窗口高度的 50%，扩展上限为 72%，并受预览最小高度约束。扩展时默认取可用上限，手调后单独记住 `expandedHeight`，还原时读取 `bottomHeight`。若换屏后记忆的扩展高度不再高于常规高度，扩展时重新取可用上限。缩窗不会改写首选尺寸。
- `src/composables/useWorkspaceLayout.ts` 在拖拽期间设置 `body.resizing` 和方向光标，每帧只更新本地草稿；松手、失焦、离窗或卸载时取消挂起帧、同步提交最后位置并清理样式。分隔条方向键每次调整 16 像素，双击复位对应轴（底部分隔条同时退出扩展）；设置页的 `resetLayout` 清除全部布局调整，保留创作偏好。预览继续由 `usePreviewViewport` 的 `ResizeObserver` 适配或保持手动缩放。
- 窗宽不足 460 像素时，标题栏右侧操作分两行，保留工程名和历史按钮。预览面板较矮时，工具条独占视口上方一行，参考和播放菜单按容器高度滚动；较窄时播放控制分两行或三行。素材栏按实际可用宽度为创建和导入按钮换行。两侧面板在高度不足时可纵向滚动，确保素材行和属性控件仍可操作。`PreviewPanel.vue` 通过 `sceneChange` 通知布局切换 3D 场景，临时将预览保留高度提高到 322 像素，退出时恢复时间轴可用高度。
- 顶栏图标与 `Ctrl/Cmd+B`、`Ctrl/Cmd+Alt+B`、`Ctrl/Cmd+J` 分别切换素材栏、属性栏、时间轴；`Ctrl/Cmd+Shift+B` 收起或恢复双侧栏。编辑输入、组合输入、滑块与选择控件、对话框、设置页和工程切换期间忽略这些快捷键。
- 新建工程预填逻辑见[工程存储](project-storage.md)。用户主动调用 `useDanmuStore.add` 新建文本、按钮或路径时，默认时长为 5000 毫秒（可设 500–60000），上轨时 `addClip` 读取资源时长。固定像素模式沿用 BAS 的隐式字号；百分比模式仅将文本与按钮的 BAS 初始字号按当前 `projectCanvas.width` 换算，显式字段优先。BAS、SVG 和字幕导入传入 `imported: true`，与选中策略 `select` 独立；复制、恢复和已存在的素材不重新套用偏好。
### 命令面板与快捷键速查

- 两个对话框在输入框和按钮上隔离工程撤销、重做，保留搜索输入框自身的编辑历史。新建轨道命令会选中新轨，方便继续添加轨道摄像机。当前作用域时长为零时禁用工作区入、出点。
- `src/core/shortcuts.ts` 的 `SHORTCUT_REGISTRY` 按操作上下文登记键盘及指针手势，通道键从 `KEYFRAME_CHANNEL_SPECS` 派生。`editorShortcut` 解析物理键，问号按键盘布局产出的字符匹配；`projectShortcut` 保留历史操作按输入字符、保存同时接受物理键的规则。布局与物理键冲突时工程保存、撤销和重做优先，避免一次按键同时复刻或剪切片段。`Shift+E` 切换片段启用状态，叠加通道为 `Shift+P/S/R/T`。`formatShortcutCombo` 把 `Mod` 转为平台键帽，macOS 不展示 `Ctrl+Y`。顶栏历史、时间轴、播放提示、命令结果和速查共用同一组组合键。
- 画布焦点使用 `editorShortcut(event, "canvas")` 优先匹配方向键微调，其余按键继续匹配编辑器目录，包括逗号、句号步帧和 `Alt` 组合的时间轴微调。弹窗内的方向键、Home/End 和 Esc 留给弹窗；向 `window` 直接派发的撤销重做事件也检查焦点是否在输入框或弹窗内。
- `EditorLayout.vue` 就绪后，顶栏搜索按钮或 `Ctrl/Cmd+K` 打开 `CommandPaletteDialog.vue`，再次按组合键关闭。输入法合成、离开工程、设置页和其他模态窗口阻止打开。`?` 仅在非编辑控件打开 `ShortcutsDialog.vue`，也可从命令面板或两处设置页进入。全屏画布先退出全屏以显示对话框。上下键循环定位，禁用项显示原因，回车执行前再次校验，取消时归还焦点。
- `EDITOR_COMMANDS` 定义命令顺序、分类和检索词；`useCommandLabels` 从 `src/i18n/messages/commands.ts` 取得当前语言、英文名称与分类。`filterAndRankCommands` 要求所有词命中，按前缀、词首、子串、顺序模糊匹配计分，同分优先最近使用，再沿用登记顺序。最近 5 条按执行去重，仅保留到退出编辑器。
- `src/composables/useEditorCommands.ts` 通过 `provideEditorCommands` 与 `usePanelCommands` 将布局和子面板动作限定在当前编辑器实例，卸载时移除。命令直接调用原有保存、退出、导入、预览与剪辑动作；素材面板从特效页返回全部素材后再调用 `ResourcesHeader` 的文件选择入口，桌面音频仍使用原生选择器。选区、轨道锁、分组和工作区变化会刷新禁用原因；工作区循环复用 `loopEnabled`，仅在有工作区时可切换。时间轴自动跟随和画布智能参考线默认开启，独立开关仅保存在面板内，横向滚动临时让位与 Shift 临时取消吸附继续有效。命令和速查本身不写入历史、工程、快捷键偏好或 BAS。

### 1. 水合、撤销重做与自动保存协同（`isHydrating` 护栏）
- `src/stores/timeline/basImport.ts` 的 `importBasObjects` 将多对象 BAS（包括模板展开结果）作为分组插入。向已有轨道导入时，分组和返回值使用该轨道的 ID；仅在新建轨道时分配新的外层轨道 ID。组内每个对象仍有独立轨道，确保历史快照和自动保存能通过 `validateTracks` 校验。

- 时间轴 `setTrackLabelColor`、`setClipsLabelColor` 经过分组作用域和父子轨道锁检查，修改 `rootTracks`，沿用自动保存与历史快照。多选同一次操作的变更在同一步撤销，清除用删除字段表示。选择同色片段只改变选区。
- 缩略导览拖动期间 `TimelinePanel.vue` 只更新视图草稿和滚动位置，松手由 `setMinimapZoom` 写入当前层级临时倍率。`zoomScale` 反映生效倍率；`getTimelineSettings` 仍返回上一次普通缩放的 `projectZoom`。进入、退出、跨组定位、失效路径回退及历史恢复均经 `switchGroupView` 按分组路径保留两种倍率与滚动位置，切换层级时递增 `navigationRevision` 使导览条与滚动容器同步。历史仅记录路径，同层撤销保留当前视口。工具栏、滚轮和 `Shift+Z` 使用普通缩放，清除临时倍率。导览与调高不改工程树、不排队保存或重编译，也不进入历史。
- `useProjectAutoSave` 每次挂载只创建一个 `useProjectHistory(isHydrating, projectId)` 实例，通过 `history` 返回给 `EditorLayout.vue`。历史只存在于当前会话内存，工程文件、自动备份与 BAS 均不含历史数据。
- **水合期隔离**：加载、导入或重置工程时 `isHydrating = true`，屏蔽自动保存，清空记录并取消待恢复请求；水合结束采样 `baseline` 并建立索引 0 的初始状态。卸载同样使请求失效。历史跳转仅用 `applying` 防止回写产生新历史，自动保存仍会保存还原后的工程。
- **历史快照边界（`useProjectHistory`）**：
  - 仅持久化字段（`tracks`、`markers`、`fps`、`canvas`、`assets`、`bins`、`loadedAudioIds`）变化才入栈，纯选区/分组导航切换不产生新条目；快照通过 JSON replacer 剥离 `blob:` 前缀 `coverUrl`，并同步记录/恢复 `selectedKeyframeKeys`。
  - 同步深监听（`flush: "sync"`）标记脏并推迟到 `nextTick` 提交，但**在 `pointerdown..pointerup` 拖拽或文本框 `focusin..focusout` 期间挂起合并为单条快照**。从编辑输入框直接切换到命令搜索时先提交上一个输入框的编辑，随后执行的命令单独入栈。
  - `commit` 仅在工程数据改变时调用一次 `summarizeProjectHistoryChange`，记录递增 `id`、毫秒时间戳和语义键/参数。依次比较画布、帧率、标记、轨道树、素材箱和素材；按 ID 追踪嵌套分组和摄像机子轨。分组变化优先于随之生成的轨道；新增片段优先于新轨；裁剪优先于同步的位移与关键帧偏移。无法细分的编辑使用 `projectEdited`。显示时由 `src/i18n/messages/history.ts` 翻译。
  - `journal` 按时间排列，`currentIndex` 前缀对应 `undoCount`，后缀对应 `redoCount`；只读 `entries` 公开元数据和 `index`、`isCurrent`、`isFuture`，不暴露快照。新编辑截断后缀。保持 `MAX_ENTRIES = 100` 和 `MAX_BYTES = 10 MiB`（前后快照字符串长度之和乘 2），超限从头淘汰，索引 0 改为最早可达状态并沿用相应时间戳。
  - 顶栏、`Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z` 和非 macOS 的 `Ctrl+Y` 共用 `undo()`、`redo()`、`jumpTo(index)`。调用时收口待提交编辑，索引直达按原记录 ID 避免淘汰错位；向后读取下一次编辑前的快照，向前读取目标编辑后的快照。每次只应用一次，成功返回 `true`。越界、同一节点、恢复中、已失效或校验失败返回 `false`。
  - `isRestoring` 期间禁用 `canUndo`、`canRedo` 和跳转按钮。只校验最终目标的所需音频与当前即将移出的音频，不加载中间步骤。同路径在线资源与新读取的音频都要核对 `size`/`type`。读取工程内文件、桌面外部引用与反向探测都走 `restoreProjectAudio`。失败通过 `useAppDialogStore().alert` 提示，保留原工程、指针和在线资源；新编辑、水合或卸载使异步结果失效。探测 URL 与未应用的临时 URL 都会释放。
  - `src/stores/audio.ts` 的 `describeLoadedAudio`、`resolveAudioLocation` 统一历史与自动保存的音频投影。在线资源按运行时路径处理，离线资源优先保留已存位置，缺失时从元数据解析。旧工程缺少可选的 `size`/`type` 或位置字段时，跳转后的资源同步不会截断重做分支。
  - 历史浮层打开时聚焦并滚动至当前项，方向键、Home/End 移动焦点，Enter 或点击直接跳转，Escape 关闭。时间戳按本地 `HH:mm:ss` 显示。控件组隔离标题栏鼠标按下与双击事件。
  - 跳转后 `ResourcesPanel.vue` 保留仍然有效的素材箱；若该素材箱在目标状态不存在则回到根目录。已不存在的素材不再作为移动操作的目标，避免下一次编辑沿用失效的 ID。
- **自动保存防线（`useProjectAutoSave`）**：
  - 监听持久化状态（含 `timelineStore.projectCanvas`）与音频元数据投影（不监听 `zoomScale`、`currentTime`、`isPlaying`、选区及 `previewOverlay`），以 `DEBOUNCE_DELAY_MS = 800` 防抖并经 `saveChain` 严格串行写盘；`PreviewPanel.vue` 双向绑定 `projectCanvas`，在工程恢复、导入、重置或撤销/重做变更分辨率时自动联动 `fitToScreen()` 与 `syncCanvasReferenceSize()` 重编译。
  - **加载失败阻断落盘**：`restoreProject` 失败时置 `saveBlocked = true`，阻断后续 `saveNow`，防止空状态覆盖原始磁盘工程。
  - 窗口获得焦点或切回前台时，在 `saveChain` 完成后调用 `projectHasExternalChanges` 探测外部编辑，命中时转为 `PROJECT_MODIFIED_EXTERNALLY` 错误态。
  - 退出工程、关闭桌面窗口或安装应用更新前，通过 `flushBeforeLeaving` / `registerUpdatePreparation` 强制停播并刷盘。

- **字幕导入**：`src/components/dialogs/SubtitleImportDialog.vue` 根据当前编码解析的实际片段数显示统计，仅在非零时展示图形与动画计数。矢量预览显示图标与事件名，缺失时回退到样式名或文件名。确认后将素材箱和起始偏移传给 `src/stores/timeline/subtitleImport.ts` 的 `importSubtitleCues`。导入在同一同步操作中写入素材和轨道，成功后选中首个文本片段（纯图形时选首个图形）并关闭弹窗，单步撤销整个批次。失败保留弹窗和已有工程，显示错误。Web 和桌面使用相同入口与现有工程字段。
#### 检查器数值从输入到提交

- 变换、样式、关键帧、镜头和批量属性共用 `ScrubNumberInput`。点击标签聚焦全选，水平移动超过 3 个 CSS 像素后按位移步进；方向键 ↑ / ↓ 使用相同步长，Shift 放大 10 倍，Alt 缩小至十分之一。`stepNumericValue` 统一最小步长、精度与上下限。锁轨禁改，混合值只能从明确输入的值起步。路径尺寸未设置时按 `viewBox`、另一轴和画布参照推导起点，取消仍保留空值。
- `evaluateNumericExpression` 仅接受十进制数（含科学计数法）、正负号、四则和括号，最多 4096 字符、32 层。`%`、`px` 标注数值，不参与换算，提交时沿用字段单位及批量字号的显式百分号规则。非法算式、非有限中间结果或除零还原原值。等长与错帧用回车或操作按钮执行；分组起点沿用时间轴写入；参考视频偏移只更新当前会话。
- `EditorLayout.vue` 通过 `provideInspectorPreview` 隔离每个编辑器的草稿。指针捕获期间 `useNumericScrub` 每帧最多发一次预览。`previewNumericClip` 在片段副本上处理基态、显式关键帧、通道时间或播放头处的自动帧；批量编辑只投影未锁定目标，母版编辑只替换预览中的对应素材。`PreviewPanel.vue` 浅监听草稿，通过 `schedulePreview` 合帧，BAS、选框和 `CameraScene.vue` 共用投影。阶梯步数在缓动预览条上反馈。
- 分组内，`projectInspectorTracks` 沿 `activeGroupPath` 将草稿投影到根轨道树，保留外层摄像机与分组偏移。局部选框只读取当前组，预览不会写入工程。
- 松手同步采样末次位移；键盘连按在回车或失焦时一次提交。变更沿用原有 Store 操作及 `useProjectHistory`，自动关键帧只在提交时按同一局部时间和帧率容差调用一次 `upsertClipKeyframeAtTime`。按 Esc、指针取消、失去捕获、拖动时窗口失焦、切换目标、锁定或卸载会丢弃草稿并释放事件和待绘帧。草稿不进入历史、自动保存或 BAS 导出，工程仍为版本 7。

### 2. 3D 场景手势和关键帧

`src/components/editor/preview/CameraScene.vue` 在组件内保存观察视角、缩放、指针捕获与拖动草稿，切换观察视角不会触发自动保存或撤销。镜头面板和场景松手通过 `useTimelineStore.editCameraAtPlayhead` 或 `editDepthAtPlayhead` 提交。两者均检查当前层级的片段、父子轨锁定和祖先分组的 `effectScopeLocked`。开启自动关键帧且播放头在片段内并偏离基帧时，由 `upsertClipKeyframeAtTime` 合并变化轴，其余情况调用 `updateClip`。镜头关键帧页显式编辑选中帧的行为保持不变。详见 [3D 场景编辑](camera-3d.md#3d-场景编辑)。

`CameraScene.vue` 的轨迹路点直接编辑指定帧，不依赖自动关键帧开关。单击经 `selectChannelKeyframe` 选中 `position`，再经 `setCurrentTime` 定位。仅含旋转或视场角的路点也可能继承位置，面板在位置通道中保留当前选中的这行，数值编辑写回该路点。指针移动由 `requestAnimationFrame` 合帧，`waypointDraft` 仅供轨迹、视锥和小窗预演，松手同步处理最终位置。提交时基态经 `updateClip`，普通帧经 `updateClipKeyframe` 合并变化轴，保留插值和未修改属性。Escape、失焦、捕获丢失、切换镜头或时间、锁定和卸载会取消草稿与待执行帧。

`useTimelineStore.applyCameraMove` 确认时重新查找当前层级摄像机，校验 `isTrackLocked`（含父轨）和 `effectScopeLocked`（含外层分组），再按[运镜预设](camera-3d.md#运镜预设)计算。失败返回 `false`，不写数据。成功分配实际帧 ID，以一次 `updateClip` 更新基态、节点模式与关键帧并清理失效帧选区，进入同一历史快照和自动保存。草稿、轨迹和预设参数不落盘。

### 3. 画布 Smart Guides、安全区/三分线、zIndex 命中/右键层序与会话级参考底图

- **图形与镂空遮罩**：`ResourcesHeader.vue`、`PropertiesIdentityTab.vue` 及 `src/config/menus.ts` 的 `clip.invertPath` 通过 `useParametricShapesStore.open` 指定素材箱、路径素材或片段。`EditorLayout.vue` 按请求挂载 `ParametricShapeDialog.vue`。参数、颜色和指针拖动只影响本地棋盘格预览；紧凑字符数按新建两秒片段的定义估算。关闭或退出编辑器丢弃草稿。几何规则见 [BAS 编译与导入](bas-compiler-import.md#参数化图形镂空遮罩与路径反转)。
- `useParametricShapesStore.apply` 重新检查路径、父子轨锁与祖先分组锁。资源入口在当前素材箱创建路径，在当前普通弹幕轨的播放头插入；无合适轨道、选择音频或摄像机子轨，或从已有路径另建时新开弹幕轨。替换只写当前片段覆盖或无引用素材；常规图形保留原位置和尺度，遮罩同时更新画幅、位置与样式，并按基点差平移位置关键帧。原素材显式指定高度时复制独立素材并清除高度，避免 JSON 重开继承旧高度。无效位置帧在写入前中断。资产和片段同步写入一次历史快照。
- `PreviewPanel.vue` 画布边缘使用外轮廓，保持 BAS 内容尺寸与 `projectCanvas` 一致。`TransformControls.vue` 对两轴同时超过画布的路径裁切舞台外拾取与辅助层，过滤不可见角点，拖动沿用真实基点。常规路径继续通过四角手柄缩放。
- **钢笔绘制**：`PreviewPanel.vue` 在暂停、无活动摄像机取景、非 3D 场景和非节点编辑的可编辑作用域内，用 `PenOverlay.vue` 临时替换普通变换控件。相机预览开关默认开启；当前帧有镜头时可切至 2D 正交视图绘制。叠加层和 BAS 舞台共用画布内框，按当前缩放与左上角还原指针坐标；控制柄、辅助线和闭合吸附半径保持屏幕像素尺寸。单击落点、拖动生成对称柄，Alt 固定入柄，Shift 约束为 45° 的倍数。移动按帧合并，松手同步结算；Backspace/Delete 退点，点击高亮起点闭合，双击或 Enter 完成开放路径。只有收笔才调用 `useTimelineStore.addPenPath`。Esc、再次点击工具、进入播放或 3D、切组、重载或改分辨率时丢弃本地草稿，卸载释放捕获、监听及挂起帧。草稿不写入资产、历史或工程。
- **文本锚点**：`TextAnchorControl.vue` 为单个文本和同类型多选提供九个预设。片段默认保持位置；单选 X/Y 数值与百分比共用此开关。纯素材编辑隐藏开关，直接改母版。画布双击锚点居中，拖动时 `snapAnchorToGrid` 按屏幕距离吸附最近的点（8px，Shift 暂停）。`TransformControls.vue` 按帧只更新本地选框和参考点，松手提交，取消、失焦或卸载时丢弃草稿。`PreviewPanel.handleTransformCommit` 在反投影与自动打帧前转交 `updateTextClipsAnchor`，画布操作始终保持位置。
- 单选锚点标签拖动或方向键步进时，开启保持位置会通过 `resolveTextAnchorGeometry` 读取一次局部尺寸和变换。`previewNumericClip` 从原片段副本调用与提交相同的 `buildAnchorCompensationPatch`，同步平移基态和所有显式位置帧（包括沿路径生成的路点），不插入自动帧。取消或提交后清除测量结果，关闭保持位置时只预览锚点。
- `registerTextSizeHandler` 仅在 `TransformControls` 挂载期间注册。拖动开始及操作提交时读取活动文本内层未投影的布局尺寸；无活动节点时 `src/utils/textMeasure.ts` 的 `estimateTextAnchorSize` 按当前文本、字号、字重和字体栈用 Canvas 估算最长行宽及多行总高。两条路径都经 `resolveTextAnchorSize` 换算百分比平移参照盒：首次使用或设备像素比变化时，用临时隐藏元素检测浏览器是否按设备像素取整，读取后立即移除。Chromium 保留小数，采用像素对齐的 WebKit 先按设备像素取整；小于 12px 的文本均按 12px 布局后再乘内层缩放。字体未加载或发生自动折行时估算可能与渲染结果有差异。测量回调、开关及手势状态不写入工程或历史。
- **元素间智能对齐（`src/core/canvasSnap.ts` + `src/components/editor/controls/TransformControls.vue`）**：`startDragGesture` 在 `pointerdown` 阶段通过 `filterCanvasSnapReferenceItems` 预先收集当前播放头活动、非子级（`!parentClipId`）、排除整个拖拽选区的同画面元素包围盒（保留锁定轨道 `trackLocked` 元素作为静止对齐参照；同时 `TransformControls.vue` 对 `trackLocked` 元素仅保留只读选中，统一拦截拖拽、缩放、旋转、锚点手势与双击文案编辑，防止污染 BAS 节点内联样式），在 `pointermove` 阶段零 DOM 读取、零 Store 写入地调用 `computeCanvasSnap`（按 X/Y 独立吸附至画布边缘/中心或兄弟元素 `left`/`centerX`/`right`、`top`/`centerY`/`bottom` 并提供确定性同距 tie-break；按住 `Shift` 临时关闭）。
- **画布活动候选、`zIndex` 命中顺位与右键层序编排（`src/core/canvasZOrder.ts` + `src/components/editor/PreviewPanel.vue` + `src/components/editor/controls/TransformControls.vue` + `src/config/menus.ts`）**：`PreviewPanel.previewTransformItems` 按半开区间 `[startTime, startTime + duration)`（`isClipActiveAtPlayhead`）判定 `activeAtPlayhead` 以对齐 `public/bas.js` DOM 生命周期；`TransformControls` 通过 `filterActiveCanvasItems` 与 `sortCanvasOverlayItems` 在独立隔离层 `.transform-targets-layer` 内按生效 `zIndex`（同值按轨道/DOM 顺序、父子遵循父级层叠上下文）渲染 `.transform-target` 并在 `updateMarqueeSelection` 仅命中活动元素，同时保留未活动时间轴选区（`props.selectedClipIds`）不被擦除、且 `.transform-target--selected` 不抬高 `z-index` 遮挡更高层级兄弟元素；右键 `.transform-target` 弹出 `MENU_REGISTRY["canvas-item"]`（经 `GlobalContextMenu.vue` 与 `src/i18n/messages/menus.ts` 渲染），支持基于同作用域整数 `zIndex` 分布的置顶/上移一层/下移一层/置底（`computeLayerZIndexChanges`，尊重 `trackLocked` 并经 `PreviewPanel.handleTransformCommit` 写入 `clip.overrides.zIndex` 单步撤销）、同点穿透选择下层元素（`findHitItemsAtCanvasPoint` / `resolveNextLayerBelowClipId`）、`clip.locate`（`useTimelineStore.locateAndSelectClip`）以及复制/剪切/删除。
- **安全区与三分线参考层（`src/components/editor/PreviewPanel.vue` + `src/components/editor/preview/previewConstants.ts`）**：`preview-view-tools` 提供纯组件态开关（`compositionGuidesEnabled`，不写入 `.basproj` Schema），开启后在缩放容器 `#danmaku` 内部挂载 `pointer-events-none` 叠加层，按画布百分比绘制 B 站播放器参考安全区（`PREVIEW_SAFE_AREA_INSETS`：上 `8%`、下 `14%`、左右 `5%`）与九宫格三分线（`PREVIEW_RULE_OF_THIRDS_PERCENTS`）。暂停全屏下保持可见以便构图检查，播放态（`isPlaying`）与 3D 场景视图（`sceneMode`）自动隐藏。
- **画布底图切换与本地参考媒体（`src/core/previewReference.ts` + `src/composables/usePreviewReference.ts` + `src/components/editor/PreviewPanel.vue`）**：`preview-view-tools` 提供纯会话级背景/参考浮层（不写入 `.basproj`、不影响 BAS 编译输出），支持切换 `#danmaku` 纯黑 / 透明棋盘格底图，并通过隐藏 `<input type="file">` 经 `URL.createObjectURL` 挂载 `pointer-events-none`、`object-contain` 的本地参考图或参考视频（位于 `.bas-danmaku` 下方，支持 `0–100%` 透明度、`offsetMs` 时间偏移与默认静音开关，替换/清除及组件卸载时 `URL.revokeObjectURL` 释放）。参考视频按根时刻 `activeGroupOffsetMs + currentTime + offsetMs` 与 `resolvePreviewReferenceVideoSync` 同步：暂停态与组内局部时间未变但跨组跳转（如 `locateAndSelectClip`）时即时重对时，播放态沿用 `publishingClock` 跳过逐帧重写并在主动跳转或循环回跳时重新对时，短于时间轴时定格末帧，进入 `sceneMode` 自动暂停并隐藏。
- **画布矢量路径节点、拓扑与贝塞尔控制柄编辑（`src/core/svgPath.ts` + `src/components/editor/controls/TransformControls.vue` + `src/components/editor/properties/PropertiesIdentityTab.vue` + `src/components/editor/PreviewPanel.vue`）**：仅对当前播放头半开区间 `[startTime, startTime + duration)` 内可见、未锁定（含父轨锁定检查）、非子级（`!parentClipId`）、非 `cameraRig` 的单选 `path` 片段开放双击或属性面板切换进入节点编辑态。编辑期间保持 `viewBox` 冻结不变；拖拽节点或控制柄时仅在本地更新 `pathEditor` 与预览 DOM `<path d>`，支持 `Shift` 水平/垂直/45° 约束，松手经 `PreviewPanel.handleTransformCommit` 仅写入当前片段 `clip.overrides.d`（不改动共享素材及兄弟片段，生成单步撤销快照）；支持线段中点点击插点、节点/线段选中、双击线段/节点或极简工具栏切换直线/曲线段与闭合 `Z`、以及选中节点按 `Delete`/`Backspace` 优先消费并删点（保护至少 1 条绘制段且不误删时间轴片段，未选中节点时保留片段删除），拖拽中按 `Escape` 或轨道被锁定时取消当前草稿，闲置按 `Escape`/点击画布空白/切换选中退出编辑态并恢复常规变换选框。
- **画布位移动画轨迹（Motion Path）与路点操控（`src/core/motionPath.ts` + `src/components/editor/controls/TransformControls.vue` + `src/components/editor/PreviewPanel.vue`）**：在暂停态、非 3D 场景、非文本/路径节点编辑且单选非子级（`!parentClipId`）资源片段时，于常规变换选框下层渲染 SVG 运动轨迹（连续折线、等时间隔速度点、`step`/`steps(...)` 跳跃断线与关键帧菱形路点）。单击路点调用 `selectChannelKeyframe(..., "position")` 与 `setCurrentTime` 跳转并高亮该帧；未锁定轨道支持直接拖拽路点（`Shift` 正交约束、`Escape` 取消、开启 `threeD` 摄像机预览时经 `unprojectScreenDanmuChanges` 反投影至弹幕世界平面），拖拽过程仅更新组件本地 `motionPathDragOverride`（播放头命中该帧时同步预览元素草稿），松手经 `handleCommitMotionPathWaypoint` 写入基态 `clip.overrides` 或 `updateClipKeyframe` 生成单步撤销；锁定轨道仅保留只读展示与单击跳转。

#### 分组内的工程上下文与播放时钟（#134）

- `PreviewPanel.vue` 的「工程上下文」仅在分组内出现，默认关闭，切换层级时重置。开关只存于组件，不写入工程或撤销历史。切换时使旧编译请求失效，播放中先停止旧音源，编译成功后从同一组内位置继续。预览错误由视口底部可滚动的 `preview-error-banner` 提示，顶部的上下文切换按钮仍可操作；同范围编译失败保留上次成功帧，切换分组或模式后失败则清空旧舞台与父级测量，避免误显示外部对象。
- 时间轴、时间码与工作区始终使用组内毫秒。隔离模式下 BAS 时钟也从分组起点计时；上下文模式下 `stageSeconds` 加上 `activeGroupOffsetMs` 后换算为秒，`localClockMs` 和 BAS 按钮跳转扣回偏移。循环、进度回写和到尾停播均按组内时间判定，参考视频仍单独按根时刻同步。播放期祖先起点改变时，`refreshGroupPreview` 使用组内播放头重编译并重排根音源，避免用新偏移反算旧时钟。
- 每帧和切速时均将 `localClockMs()` 传给 `publishPlaybackTime`；重排根轨音频只在 `scheduleAudioPlayback` 加一次分组偏移。
- 选框、框选、拖拽和轨迹候选来自当前 `trackLanes`。上下文只增加原生 BAS 舞台中的参照对象。`refreshParentReferenceSizes` 用编译区间对应的片段 ID 测量文本定义，包含组外父级；`TransformControls.childDragGeometry` 在 `.bas-danmaku` 内部累乘父级局部矩阵。外部容器随隔离模式隐藏时，依赖它的子链也退出画布命中范围。

#### 洋葱皮：暂停时对照前后帧

组内的 `OnionSkinCanvas.vue` 传入 `rootTracks` 和 `groupPreview`，切换隔离和工程上下文时丢弃旧索引。`buildOnionSkinScene` 与 BAS 编译共用可见范围。全部图层模式包含上下文里可见的外层弹幕，仅选区模式保留跨组父链的变换。按帧步进仍走组内帧网格；关键帧规划先按根时刻核对生命周期和镜头，再减去分组根起点。绘制各槽位时加回偏移，使内外镜头与当前舞台对齐。

- `PreviewPanel.vue` 在构图辅助线旁提供 `OnionSkinSettings.vue` 浮层。`Alt+O` 快速开关；不接管输入、组合输入、滑块或对话框。全屏时通过 `PopoverContent.portalTo` 将浮层放到全屏视口内。窄面板下收起相机和场景按钮的文字，保留图标、提示和无障碍名称。设置只在当前编辑器实例中生效，切换辅助层不改工程、历史、BAS 编译或导出。
- `src/core/onionSkin.ts` 的 `DEFAULT_ONION_SKIN` 默认关闭，按帧、仅选区、前后各两帧、步长一帧、强度 38%、当前帧下方。空选区时浮层提示切换全部图层。`computeOnionSkinSamples` 使用 `stepFrameTimeMs`，步长可取 1、2、3、5；按关键帧时在排序去重的时刻表中二分查找左右邻点。两种模式都跳过当前时刻和越界点，各方向 0–5 帧，最近一帧强度可调 10%–70%，第 n 帧乘以 `1 - (n - 1) / (该方向设置帧数 + 0.6)`。
- `buildOnionSkinScene` 在文档、编辑层级或作用范围改变时重建索引。展开选中分组，按当前时间轴累加组内起点，过滤音轨、隐藏、非独奏、禁用、缺失素材和无效父链。保留未选中祖先参与 `sortCanvasOverlayItems` 层叠排序；`collectOnionSkinKeyframes` 包括可见期间的基态、多通道、父链和生效镜头。`sampleOnionSkinFrames` 对目标和整条父链校验半开生命周期后经 `sampleClipDanmusAtTime` 复用胶片条的关键帧、特效及父链求值。详见 [摄像机](camera-3d.md) 与 [胶片条](timeline-model.md)。
- `OnionSkinCanvas.vue` 仅在启用、暂停且处于二维视图时挂载。`#danmaku` 内单张穿透画布与工程画布同尺寸，随视口缩放平移，像素缓冲跟随设备像素比；舞台轮廓不占用布局像素。层级为参考媒体 0、下方残影 5、BAS 10、上方残影 15、变换控件 100。`renderOnionSkinCanvas` 复用一张离屏画布，由远到近逐帧绘制，以 `source-atop` 覆盖 `--onion-skin-prev` / `--onion-skin-next` 后按整帧透明度合成。沿用 Canvas 2D 字体测量及倾斜近似；实际播放以 BAS 为准。
- 播放头移动经 `requestAnimationFrame` 合帧，相同时刻、尺寸和权重跳过重绘，主题变化更新颜色。`TransformControls.vue` 的 `gesture-change` 通知变换、路径节点和路点手势起止，期间保留静止参照，提交后合并刷新。播放、进入场景、关闭或卸载时取消待绘帧、移除观察并将两张画布宽高归零，不修改 `.bas-danmaku` 子树。
#### 自由手绘铅笔

`PreviewPanel.vue` 用一个 `drawingTool` 在钢笔、铅笔和常规变换之间切换。两种绘图工具都要求 `canDrawPath`、非 3D 场景且无活动摄像机取景。切到铅笔时丢弃钢笔草稿；切到钢笔时保留铅笔已完成笔画，切组、重载工程或改变画布尺寸则全部丢弃。`FreehandPencil.vue` 的 SVG 位于参考媒体与弹幕之上，选项条挂到未缩放的视口。按下主指针时锁定舞台内框和倍率，`getCoalescedEvents` 不可用或为空时使用当前事件；局部队列经 `requestAnimationFrame` 追加墨迹，体量估计间隔至少 150ms。抬笔同步收尾；失焦、取消、失去捕获和退出均释放指针与挂起帧，卸载一并清理监听。平滑度、描边、闭合和填充作用于整份草稿。

单笔抬起或多笔按 Enter 调用 `insertFreehandPath` 后退出。多笔 Backspace 撤回一笔，Esc 丢弃草稿。输入、弹窗及原播放与通道快捷键保留各自行为。切到播放、场景或关闭工具时暂停手绘，保留已抬笔的本地草稿供再次打开；切组、改变画布尺寸或卸载丢弃。草稿与工具参数均不写入历史及工程。`TransformControls.startDragGesture` 对普通路径在命中元素本身捕获指针，使原生双击传递给 `onTargetDoubleClick` 进入节点编辑。

#### 路径编辑

`PreviewPanel.vue` 的 `#danmaku` 用 `outline` 画装饰线。BAS 容器、绘图层和 `projectCanvas` 因此共用完整的逻辑尺寸；按百分比合并、拆分手绘路径时不会因边框缩小内部绘图区。

- **路径简化及复合路径**：`PropertiesIdentityTab.vue` 的 `PathEditingTools.vue` 将有视口时的容差百分比换算为视口对角线的局部距离。滑块与精度调节通过动画帧合并，只改浮层统计与舞台 `path` 的 `d`；浮层打开期间用 `MutationObserver` 处理舞台节点替换，关闭、切换选择、锁定或卸载时恢复原值并释放观察器和待处理帧。应用时 `simplifyPath` 复核锁定和目标，绑定片段只改 `overrides.d`，素材模式改母版，保留其他实例的覆盖。两处右键菜单与属性拆分按钮共用 `src/utils/pathActions.ts` 的 `confirmPathEdit`，确认后重新校验，超限及无效输入通过应用内弹窗提示。见[路径片段替换](timeline-model.md)和[几何算法](bas-compiler-import.md)。

### 4. 音频播放与波形渲染边界
- `startAudioPlayback` 始终传入 `rootTracks`。`scheduleAudioPlayback` 收到 `group` 时，将起播位置与解码完成时的组内时钟分别加上累计偏移，调度上界为偏移加上组尾和循环出点中的较早者。根时间轴仍只在循环时限制出点。播放中监听根轨、分组偏移、音频素材与循环边界，跳转、暂停、重排时取消旧请求，避免迟到的解码结果重新发声。组内循环播放跳到窗外时先回到入点，再调度音源。

- **预览变速同步**：`PreviewPanel.vue` 监听 [会话倍速](timeline-model.md)，通过 `BasService.setPlaybackRate` 连续切速。`publishPlaybackTime` 在每帧和切速瞬间共用出点回跳与片尾停播逻辑。播放中从新时钟位置重排音频，使用 `audioPlaybackRequestId` 拦截过期解码结果。`computeAudioClipSchedule` 仅将入场等待时间除以倍速，`sourceInMs`、已播放偏移、源文件时长与工作区裁剪均按内容时间计算；`scheduleAudioPlayback` 将相同的倍速传给 `AudioEngine.scheduleClip`，Web Audio 变速会改变音高。`usePreviewReference` 在元数据就绪、起播、切速和回跳时同步视频速率及含分组与偏移的根时间，正常帧不重复定位或改速。

- `AudioEngine`（`src/components/editor/PreviewPanel.vue` 经 `scheduleAudioPlayback` 与 `computeAudioClipSchedule` 消费）以 `basService.getCurrentTime()` 为同步时钟，经 `isAudioTrackAudible` 统一跳过静音轨道、被其他音轨 Solo 屏蔽的轨道、隐藏非音频轨道与静音片段，按 `clip.sourceInMs` 与 `timelineStore.getEffectiveVolume`（含实时 `previewOverlay`）调度播放；开启循环播放时将调度窗口裁剪到左闭右开 `[当前位置, loopEndMs)`，防止回跳晚一帧时听到出点外声音，且播放中开关循环、切换轨道 Solo/静音或变更工作区时即时从当前播放位置重排音频。
- `TimelinePanel.vue` 的 `waveformGain` 与 `AudioClipProperties.vue` 复用 `isAudioTrackAudible`。静音轨、被 Solo 屏蔽的音轨、静音或禁用片段的 `gainLinear` 为零，三种视图都清空；其余使用当前线性增益，兼容 `gainSamples` 插值。`AudioWaveform.vue` 只因视口、裁剪、增益、视图、摘要或主题变化按帧调度；单纯的播放头推进不会触发波形布局测量。轨高超过 56px 时，双声道波形上左下右，峰值、RMS 和频段着色均按声道独立取样，过载在顶部标色。双声道每桶额外保留左右三频段共 6 字节；调低轨道时复用混合摘要，切换预设、重开恢复轨高都按同一阈值选择声道布局。频谱图始终合并声道功率。
- `WaveformCache.getSourceSummary` 复用 `AudioEngine.loadAudioBuffer` 同一 URL 的挂起 Promise 和已解码缓冲。先分片计算峰值并通过 `onPeaks` 提前展示，再分片补齐 `spectrum`。每桶 128 采样，`createSpectrumAnalyzer` 跨块保留各声道独立的二阶滤波状态，低通 250 Hz、高通 250 Hz 串低通 4 kHz、高通 4 kHz 三路按功率归一化；`sampleWaveformBar` 聚合可见桶，`resolveFrequencyBandColor` 混合主题色。解码失败清空画布并移除失败条目，可重新加载。
- `drawSpectrogram` 按片段裁剪偏移和可见范围取 PCM，`computeSpectrogramColumns` 用 512 点 Hann 窗和基 2 FFT 合并声道功率，输出 40 Hz–16 kHz 的 128 行对数频率矩阵（−70 至 0 dB，超出奈奎斯特频率的行留空）。以 URL、首尾样本和列数为键，按片段像素对齐复用最多 256 个 64 列切片；换色、调音量复用分析结果，冷绘制在切片间让出主线程。`src/assets/main.css` 两套主题的波形及热力色阶使用六位十六进制 sRGB。
- `AudioEngine.bufferSignal` 随 URL 代次失效：`invalidateBuffer`、`clearBufferCache` 或销毁时同步通知波形、频谱切片和画布，取消后续分片，旧解码不能回填或清掉新结果。反向调用 `WaveformCache.invalidate` / `clear` 也会失效相应共享缓冲并停止对应片段。`scheduleAudioPlayback` 和 `detectAudioBeatsFromUrl` 在解码完成后核对原代次，失效的结果不会启动播放或生成节拍。组件换源和卸载只取消自己的显示订阅，不释放其他片段共用的缓冲。
- **音频节拍检测桥**：`src/utils/audio/audio-beats.ts` 复用 `AudioEngine.loadAudioBuffer` 的并发缓存并在检测期间只读 `AudioBuffer` 通道；`src/core/audioBeats.ts` 在纯函数层完成 RMS 包络、能量通量和自适应峰值拾取，检测范围严格按音频片段 `sourceInMs` 与时长映射到时间轴，不能加载音频时不写入标记。检测结果仍由时间轴 Store 单次合并，撤销/重做和持久化沿用 `rootMarkers` 现有链路。
- **音频缓存与 `blob:` URL 生命周期闭环**：删除音频（`useAudioStore.remove`）、撤销/重做替换（`useProjectHistory.apply` → `useAudioStore.replaceAll`）、工程恢复/重置/导入（`useProjectAutoSave` `restoreProject`/`resetProject`/`importBackup`）以及退出编辑器（`EditorLayout` `onBeforeUnmount`）统一通过 `releaseAudioResourceUrl` 或 `useAudioStore.clear` 停播、释放 `URL.revokeObjectURL` 并失效/清空 `AudioEngine.bufferCache` 与 `waveformCache`；`useProjectAutoSave` 与 `useProjectHistory` 在组件 `disposed` 后阻断残余定时器与脏标记。
- 音量线交互采用非线性 dB 映射（`[-60, 20] dB`，`src/utils/audio/audio-math.ts`），拖拽过程写 `previewOverlay`，松手经 `commitPreview` 写回真实片段参数；当所属音轨锁定时，`AudioVolumeLine.vue` 与 `preview.ts` 统一屏蔽音量/静音改写。

---

### 5. 预览监听与节拍器

- 倍速只缩放节拍入场的墙钟等待时间，分片、重音与出点都使用当前作用域的工程时间。切速与回跳同步重建参考音轨及节拍器的时钟映射。没有音频资源时，仅当节拍器开启且有匹配标记才按需恢复音频上下文；停播、切速或修改标记后丢弃旧恢复请求。
- `src/composables/useAudioMonitor.ts` 在预览组件建立时读取 `localStorage` 的 `danmakucut.audioMonitor`。`src/core/metronomeSchedule.ts` 的 `normalizeAudioMonitorPreferences` 独立校验六个字段：主音量与节拍器音量使用 `0..1` 线性增益（默认 `1`、`0.6`），默认不静音、节拍器关闭、`4/4`、仅节拍。损坏或不可读时使用默认值，写入被拒绝时本次会话仍可操作。这些偏好和电平都不进 Pinia 工程状态、自动保存、撤销栈或 BAS。
- `src/components/editor/preview/AudioMonitorControls.vue` 在播放栏提供节拍器、全部静音、监听设置与电平条。开启节拍器时若当前作用域缺少匹配标记，设置浮层显示提示。音量显示为 dB，零增益表示完全静音。`src/components/ui/slider/Slider.vue` 的可选 `thumbLabel` 标注实际可操作的滑块。
- `AudioEngine` 在上下文建立前保留目标增益。参考音轨经片段增益 → `masterGain` → `outputAnalyser` → `masterMuteGain` → 输出；节拍器经振荡器 → 短音包络 → `metronomeGain` → 同一 `masterMuteGain`。调低主音量仍能听清节拍。全部静音同时由 `usePreviewReference` 合成 `videoMuted`，覆盖视频初次加载、每帧对时及主动跳转；解除时保留视频自己的静音选择。没有 Web Audio 时跳过音频调度，画面和视频静音仍可用。
- `PreviewPanel.startAudioPlayback` 在恢复上下文后检查请求代次与播放状态。`computeMetronomeEvents` 读取当前 `timelineStore.markers` 的局部时间，按 `beat` / `manual` / `all` 筛选，同刻节拍优先，按 `0.5ms` 去重。强拍按作用域内从零开始的节拍序号确定，`4/4`、`3/4`、`6/8`、`2/4` 分别每 4、3、6、2 拍强调一次，`none` 无重音；手动标记独立发声。强拍、普通拍、手动标记分别为 `1000 Hz / 25ms`、`720 Hz / 20ms`、`1320 Hz / 18ms`，均有 `1.5ms` 起音和指数衰减。
- 每次规划左闭右开、最长 15 秒的窗口，截止循环出点或当前作用域末尾。`startSyncLoop` 在剩余不足 3 秒时续排，后续窗口沿用起播时建立的时间轴与音频时钟映射，避免帧时钟与音频渲染步长的差异造成拍点抖动。跳转、循环回跳会取消旧调度并重新对时；更换拍号、来源、开关或编辑标记只重排节拍器，调音量与静音不重排。短音自然结束或 `stopMetronome` / `stopAll` / `dispose` 时断开并移除节点，停播和切组清空前瞻位置。
- `readOutputPeak` 在播放帧复用 256 点时域缓冲，测量主音量之后、总静音之前的参考音轨，节拍器和独立视频不参与测量。无活动片段返回零。`computePeakMeterState` 将 `-60..0 dBFS` 映射为条形高度，峰值 `>= 0.995` 标红。电平在组件内平滑衰减，停播立即清零。

### 6. 禁用片段与音频调度

- `src/utils/audio/audio-playback.ts`（`scheduleAudioPlayback`）在递归调度音频片段时跳过 `disabled === true`，因此禁用片段不会创建或恢复 `AudioBufferSourceNode`。
- `src/stores/timeline/preview.ts`（`isClipMuted`）将禁用片段视为静音，`src/components/editor/TimelinePanel.vue`（`waveformGain`）同步把禁用片段的波形增益降为零。启用片段时原有音量、静音和 `sourceInMs` 数据保持不变。
- 禁用态属于时间轴片段持久化字段，工程自动保存与历史快照继续沿用时间轴树监听，不新增音频资源或会话级 URL。

### 7. 擦洗与周边试播

- 暂停时的擦洗颗粒保持原速和原音高，沿用主监听音量与全部静音。周边试播按选定倍速同步推进 BAS、参考音视频及节拍器；切速不改变试播锚点，节拍器在局部出点截止，根音轨出点只加一次分组偏移。`scheduleAudioPlayback` 在解码返回时同时校验播放请求和缓存中的缓冲对象，避免与擦洗共用的旧解码在资源失效后发声。
- 时间轴工具栏或 `Alt+S` 切换 `useAudioStore.scrubEnabled`，默认关。仅在本机保存 `danmakucut.audioScrub`；禁用存储时保留会话值。快捷键跳过输入框、滑块和模态弹窗。
- `src/composables/useAudioScrub.ts` 在暂停时将 `activeGroupOffsetMs + currentTime` 交给 `src/core/audioScrub.ts` 的 `computeAudioScrubGrains`。游标沿用 rAF 合并，标尺及拖动至少间隔 45 ms、位移至少 10 ms，试听 55 ms；方向键、Shift 加方向键及逐帧按钮每次落帧试听一帧（35–80 ms）。按根轨道树递归，沿用每层可听性、禁用、静音及有效音量，取片尾、祖先边界和源文件余量的最小值。试听不写工程和历史，也不请求 BAS 重编译。
- `AudioEngine.playScrubGrains` 与普通播放共用解码缓存及主增益。短音节点单独管理，起止渐变各取 6 ms 与颗粒时长三分之一的较小值。冷缓存复用在途解码，超过试听窗口或落点改变时仅预热。松手、失焦、关闭擦洗、切换工程、卸载以及缓存失效均通过 `stopScrub` 推进 `scrubEpoch`，阻止过期请求出声；停止试听不会停止同名普通播放片段。
- `PreviewPanel.vue` 的 `playAroundPlayhead` 响应 `Shift+K` 与播放栏按钮。`computePlayAroundRange` 将前后各 1 秒限制在当前时间轴范围，空区间不播放。BAS 使用当前编辑层时钟，音频用根轨道及加上分组偏移的结束边界，参考视频由 `usePreviewReference` 同步。自然结束回到原时刻，空格暂停或拖动游标取消回位。本次忽略循环边界，保留入点、出点及循环开关；后续常规播放恢复原逻辑。
### 单路径 SVG 导出与素材隔离

`PropertiesIdentityTab.vue` 的 `path-export-svg` 按钮读取 `PropertiesPanel.vue` 已合并 `overrides` 的 `selected`。`ResourcesPanel.vue` 的 `resource.exportSvg` 仅对路径素材显示；执行时重新读取素材，并由 `findClipLocation` 和 `resolveBoundResourceClip` 核对当前层级的选区。单选引用同一素材的片段时，两处均导出该片段的静态覆盖（包括已提交的节点与配色）；选中其他素材、多选、分组或无片段时，右键导出目标母版。导出不写素材、片段或历史，不采集拖动中的瞬态草稿。导入保持 `importSvgPaths` 同步批量提交，多个图元和分组可一次撤销。详见 [SVG 解析与序列化](bas-compiler-import.md)。
### 沿路径运动的预览与提交

`PropertiesAnimationTab.vue` 中的 `FollowPathPopover.vue` 仅绑定单选弹幕。`collectFollowSources` 遍历工程根轨道树（含隐藏、子轨与嵌套分组），先列出合并实例覆盖的路径，再列母版。引用的是静态几何快照，不建立持续跟随关系。预设支持以窗口起点的片段位置对齐首个采样点或以参照框中心布局。子片段只用预设，按父级定义尺寸生成局部百分比，缺少父级尺寸时禁止应用并提示。纯 2D 父级的预览和参照框共用 `childDragGeometry` 从子级到 `.bas-danmaku` 内部的变换矩阵，排除舞台自身的居中定位；不能得到可靠矩阵时不画错位的轨迹。

`timeline.followPreview` 只传递临时轨迹，`TransformControls.vue` 在暂停态渲染虚线、起止箭头及朝向标记，不触发编译、历史或自动保存。关闭浮层、取消、卸载或切换作用域时清除。`applyFollowPath` 复查单选、资源和祖先锁，空路径、跨父级引用、无效时间与进度、精度不足时拒绝写入；成功后单次应用[路径关键帧](timeline-model.md)，退出路径节点编辑，交回 Motion Path 选点及拖动。`PreviewPanel.vue` 的轮廓线不占用逻辑画布尺寸，确保百分比和像素投影一致。密集短段按整段等时距显示速度点。
### 6. 画布微调、播放导航与撤销

- `src/components/editor/controls/TransformControls.vue` 仅在暂停的普通预览中处理画布按键。点中元素、SVG 锚点或运动路点后，焦点移至 `transform-stage-focus`，选框外显示 `--ring`。按 Esc 或在外围按下指针退出。输入框、可编辑文本、滑块、弹窗和输入法组字期间保留控件按键。
- 方向键按工程画布移动 1 像素，Shift 加速到 10 像素。`src/core/canvasNudge.ts` 依次支持锚点的 viewBox 换算、路点坐标和元素位置。跳过锁定、非活动目标和已由选中祖先带动的子元素；单独移动子元素需要可逆的 2D 父矩阵。`PreviewPanel.vue` 的 `handleCanvasNudge` 读取最新工程求值，`handleTransformCommit` 依照自动打帧、当前选中帧或基态写入实例；连续按键无需等待预览重绘。摄像机换算见 [3D 摄像机](camera-3d.md)。
- `PreviewPanel.vue` 的 `handleGlobalPlaybackKeyDown` 在画布失焦时保留左右步帧，逗号、句号在画布聚焦时也能步帧，Shift 将步长切换为 10 帧。Home / End 跳到当前时间轴首尾，Shift 优先使用工作区起止点。跳转走 `seekTimeline`，按根时间同步参考视频并在播放中重排音频，播放到时间轴末尾时停止。
- 按住路点尚未拖动时，方向键先完成选中再微调。发生实际拖动后保留拖动手势。位置通道从多属性帧拆分后，路点跟随新选区；连续微调子元素时，仅在相同 BAS 父节点上复用重编译间隙的尺寸测量。
- `src/composables/useProjectHistory.ts` 提供 `useHistoryNudge` 给画布与时间轴。相同目标的同步编辑在最后一次按键后 450ms 归为一条撤销记录。微调自身重映射关键帧选区时维持合批；外部选区变化、切换目标、另一笔工程写入、指针按下、撤销、重做或 `jumpTo` 时提交上次微调终态。微调和普通编辑共用 `journal`、摘要、游标与历史预算。异步恢复音频期间阻止微调；重新载入工程或卸载时清除定时器。焦点与待提交历史只存在于会话内。

## 重要约束与已知演进点

- **持久化字段三方同步**：凡新增需持久化的时间轴/资产字段，必须同时检查 `src/core/projectSchema.ts`、`src/composables/useProjectAutoSave.ts`（watch 与快照构建）和 `src/composables/useProjectHistory.ts`（`Snapshot` 与 `projectData`），避免出现“修改后不能撤销”或“修改后不触发自动保存”。
- **历史遗留备注**（登记于 `LESSONS.md`，后续专项清理）：
  - `src/stores/counter.ts` 为早期脚手架遗留无引用文件；`src/stores/danmu.ts` 中的 `viewport` 辅助方法已被 `usePreviewViewport.ts` 取代。

---

## 本地参考视频切镜检测

1. `PreviewPanel.vue` 的视频菜单与 `TimelineToolbar.vue` 的标记菜单共用 `shotCutDialogOpen` 和 `ShotCutDetectDialog.vue`。未加载视频时显示载入提示，已有切点仍可清理。有工作区时默认扫描工作区，也可选完整参考视频；进入分组后只取与分组相交的部分。视频时刻为局部时刻加 `activeGroupOffsetMs` 和 `referenceOffsetMs`，检测结果减去两者，负偏移先换算再裁剪。
2. `src/utils/videoShotDetector.ts` 借用 `usePreviewReference` 所持的本地 Blob URL，创建独立静音视频和离屏 Canvas。按工程帧号取样，粗扫步长约 `200ms` 或 `100ms`，仅候选区间二分定位并检查闪帧，淡变区间查找亮度谷底或峰顶。工作区边界可以借用相邻帧判别闪帧。仅为确认点留存两张 `96×54` 的 JPEG。两次粗采样之间开始又结束的镜头可能漏检，短镜头可选精细模式。
3. `src/core/shotCutDetection.ts` 的 `extractShotFrameDescriptor` 对 `32×18` RGBA 计算 16 桶软分箱亮度与色差直方图、`8×6` 零均值归一化亮度块。`computeShotFrameDistance` 取直方图半 L1 与结构差的较大值，平坦帧忽略低方差噪声。`findShotFadeProbes` 为疑似落在两次采样之间的极值选择补采区间。`buildShotFrameMetrics` 扣除邻近运动中位数，`detectShotCutsFromMetrics` 识别短闪与可选黑白淡变。扫描按最高灵敏度精定位；`filterShotCuts` 仅按缓存分数和最小间隔重筛，高分优先。分数反映画面差异强度。虚拟列表按时刻保留剔除选择，点击缩略图时才暂停并定位主预览。
4. 支持 `VideoFrame` 时固定解码帧并核对时间戳，每次取样后立即 `close()`；时间戳沿用上一帧或浏览器缺少 `VideoFrame` 时，`waitForPresentation` 等待一次刷新，后台窗口使用限时兜底。取消、关闭、换源、偏移或作用域变化、卸载会终止当前 `AbortController`。异步回调核对任务身份；完成、异常和取消都清理事件与定时器、卸下视频源、释放画布。解码失败提示错误，取消和失败均不写工程。确认写入和清除见[时间轴领域模型](timeline-model.md)。

## Verification

```sh
node --import tsx --test tests/project-history.test.ts
pnpm test:e2e:web project-history.spec.ts
npm run verify  # 类型检查与完整单测（含架构及守卫）
node --import tsx --test tests/shortcuts.test.ts
pnpm test:e2e:web editor-commands.spec.ts
node --import tsx --test tests/canvas-nudge.test.ts tests/project-history-coalesce.test.ts
pnpm test:e2e:web keyboard-nudge.spec.ts preview-loop-work-area.spec.ts preview-reference-media.spec.ts
node --import tsx --test tests/numeric-expression.test.ts
pnpm test:e2e:web inspector-numeric preview-reference-media batch-clip-properties camera-easing canvas-transform-align-shortcuts
node --import tsx --test tests/onion-skin.test.ts
pnpm test:e2e:web onion-skin.spec.ts
node --import tsx --test tests/danmu-store.test.ts tests/asset-bins.test.ts tests/audio-clip.test.ts tests/audio-scrub.test.ts tests/timeline-store.test.ts
node --import tsx --test tests/metronome-schedule.test.ts tests/audio-clip.test.ts tests/preview-loop.test.ts tests/preview-reference.test.ts
pnpm test:e2e:web audio-monitor.spec.ts audio-scrub.spec.ts preview-reference-media.spec.ts
pnpm test:storage
node --import tsx --test tests/preview-loop.test.ts tests/preview-timeline-regression.test.ts tests/preview-reference.test.ts
pnpm test:architecture
pnpm type-check
```
