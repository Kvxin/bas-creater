# 编辑器状态管理、撤销重做、自动保存与音频引擎

## 职责与边界（Source of Truth）

本子系统定义 Pinia Stores 的单一真源边界、撤销重做/自动保存的协同机制，以及 Web Audio 播放与波形缓存边界。

| 模块 | 文件与符号 | 权威职责与边界 |
| --- | --- | --- |
| **工程资产与素材箱** | `src/stores/assets.ts`（`useAssetsStore`） | **全部持久化资产（弹幕 + 音频元数据与位置）及素材箱树 `bins` 的唯一真相源**；删除资产前校验 `useTimelineStore().rootTracks` 无引用 |
| **弹幕投影门面与选中态** | `src/stores/danmu.ts`（`useDanmuStore`） | `danmus` 是代理读写 `useAssetsStore` 的可写 `computed`，**不再持有独立弹幕数组**；负责 `selectedId`/`selected` 与本地化新建文案注入（`localizedIdentity`） |
| **运行时音频句柄** | `src/stores/audio.ts`（`useAudioStore`、`releaseAudioResourceUrl`） | 仅持有不可序列化的 `File` 与会话级 `blob:` URL；持久化元数据归 `useAssetsStore`，由 `useProjectAutoSave` 双向同步；`remove`/`replaceAll`/`clear` 同步释放解码与波形缓存 |
| **时间轴主 Store 与 8 个子模块** | `src/stores/timeline.ts`（`useTimelineStore`）、`src/stores/timeline/context.ts`、`clipboard.ts`、`preview.ts`、`groups.ts`、`basImport.ts`、`svgImport.ts`、`subtitleImport.ts`、`keyframes.ts` | 持有持久化树与工程级配置（`rootTracks`/`rootMarkers`/`fps`/`timeDisplayMode`/`snapEnabled`/`zoomScale`/`projectCanvas`，后者经 `setProjectCanvas` 统一受 `clampCanvasDimension` 约束并由 `loadTimeline` 同步恢复或重置）与运行时编辑态（选区、分组栈、`previewOverlay`、`canvasReferenceSize` 引擎实际测量盒、`cameraPreviewEnabled`、`loopEnabled`/`workAreaInMs`/`workAreaOutMs`/`workArea`/`playbackLoopBounds`、画布对齐桥接 `canvasAlignTargetIds`/`alignCanvasSelection`（支持 `CanvasAlignTarget`：`selection` 与 `canvas`）、画布路径节点编辑态 `pathNodeEditClipId`/`setPathNodeEditClip`、AE 通道展开态 `expandedTrackChannels`、单轨激活特效单选态 `activeTrackEffects`/`selectClipEffect`/`getActiveTrackEffect`/`isActiveTrackEffect`/`isClipEffectActive`/`getVisibleClipEffects`（默认优先最后添加特效）、焦点通道 `selectedKeyframeChannel` 与多选通道关键帧 `selectedKeyframeKeys`，加载工程/切换选中/锁定轨道/清态自动重置且不写入 `.basproj`）；`markers` 先按组根时间边界过滤再映射局部偏移，提供 `generateBeatMarkers` / `clearBeatMarkers` 作用域批量生成与仅清除节拍（无效区间不误删既有节拍，单次写入 `rootMarkers` 支持单步撤销）、`moveTrack`/`moveTrackBy`/`canMoveTrack` 轨道重排、`toggleTrackSolo`/`isTrackAudible`/`hasSoloAudio` 音频独奏、`toggleTrackLock`（支持主轨与子轨及继承锁定门控）、`getEffectTargets`/`attachEffectToClips`（多选片段独立实例批量挂载特效并保留选区）、`alignClipsStartToPlayhead`/`setClipsEqualDuration`/`staggerClips`（跳过锁定轨与 `effectScopeLocked`，按单步撤销执行对齐播放头、等长裁剪与错帧顺排并保留选区）、`trimClip`/`canTrimClipStartToPlayhead`/`canTrimClipEndToPlayhead`/`trimSelectedClipsStartToPlayhead`/`trimSelectedClipsEndToPlayhead`（统一推进音频 `sourceInMs` 并支持单/多选片段起点/终点非破坏性裁齐播放头）、`canRippleRemoveSelectedClips`/`rippleRemoveSelectedClips`（同轨闭合空隙并级联清理 `parentClipId` 与摄像机目标、单步撤销）、`batchUpdateResourceClips`（按 `isTrackLocked` 与 `effectScopeLocked` 仅写未锁定兼容弹幕片段 `overrides` 与时长并保选区单步撤销）、`syncClipStyleToUnlockedInstances` / `clearUnlockedStyleOverrides`（分离实例覆盖同步与母版编辑，保留按钮交互 `target`）、`jumpToTimecode` 直达跳转、`setWorkAreaIn`/`setWorkAreaOut`/`clearWorkArea`/`toggleLoop`（切组自动重置工作区）、`timelineToolMode` / `collectRazorSplitClipIds` 为剃刀工具提供运行时模式与普通/Alt 拆分命中规则；删除片段/轨道时的 `parentClipId` 与摄像机目标级联清理及跨分组定位 `locateAndSelectClip`；`TimeRuler.vue` 仅在本地拖拽态预览工作区边界或整体平移，松手通过 `update-work-area` 一次性调用 `setWorkArea`，支持吸附、Shift 免吸附与 Escape 回滚；`BasExportDialog.vue` 将工作区作为 `scope: "workArea"` 传入编译器，编译副本裁剪跨边界片段且不污染 Store；`clipboard.ts` 支持多选片段复制/剪切/粘贴/复刻与单/多选通道关键帧剪贴板（`pasteKeyframesFromClipboard` 保留相对时间偏移、`interpolation`/`easing` 并按目标类型过滤属性，同时采样保护未选线性通道中间值、遇缓动冲突整批原子中止），`keyframes.ts` 提供受 `isTrackLocked` 与 `isScopeLocked` 门控的单通道拆分/删除、单片段多选（`selectChannelKeyframe`/`toggleKeyframeSelection`）、单事务批量平移/时间拉伸/删除（`applyBatchKeyframeTargets`/`moveSelectedKeyframes`/`stretchSelectedKeyframes`/`removeSelectedKeyframes`）、关键帧时间反转（`canReverseKeyframes`/`reverseKeyframesWithDetail`/`reverseSelectedKeyframes`）、周期循环与往返重复（`inspectRepeatKeyframes`/`canRepeatKeyframes`/`repeatKeyframesWithDetail`/`repeatSelectedKeyframes`）、多选关键帧批量修改缓动/插值（`batchUpdateKeyframesEasing`，按 `(clipId, keyframeId)` 去重并跳过基态与锁定轨道，资源与摄像机片段统一支持完整缓动曲线与 `steps(...)`，在 `PropertiesPanel.vue`、`PropertiesAnimationTab.vue` / `CameraClipProperties.vue` 复用 `KeyframeEasingControls.vue` 与 `timeline-keyframe` 右键菜单提供混合态检测与批量编辑）及带缓动 upsert，`preview.ts` 对锁定音频轨屏蔽音量线预览与静音改写，`svgImport.ts`（`importSvgPaths`）与 `subtitleImport.ts`（`importSubtitleCues`）提供同步原子批量导入 |
| **时间轴查找与替换** | `src/core/timelineSearch.ts`、`src/stores/timeline.ts`（`searchTimelineMatches`、`replaceTimelineMatch`、`replaceAllTimelineMatches`） | 查找与替换状态属于时间轴编辑态；查找穿透嵌套分组，替换只写片段覆盖或关键帧并跳过锁定命中，全部替换作为一次历史事务提交。 |
| **资源与属性上下文隔离** | `src/components/editor/ResourcesPanel.vue`、`src/components/editor/PropertiesPanel.vue`、`src/components/editor/properties/BatchClipProperties.vue` | 在资源栏切换选中项时清空时间轴片段选区，且 `PropertiesPanel` 经 `resolveBoundResourceClip` 仅在资源 ID 匹配时绑定时间轴片段（隔离无关 `duration`/`parentClipId`/`threeD`/特效）；通过 `countResourceReferences`（`visitTimelineClips`）统计含隐藏轨在内的母版引用数，在多实例共享时明确区分「编辑母版」与「同步样式到未锁定实例」 |
| **弹窗与右键菜单状态** | `src/stores/basImport.ts`、`src/stores/subtitleImport.ts`、`src/stores/clipDetails.ts`、`src/stores/contextMenu.ts`、`src/config/menus.ts` | 局部交互状态；菜单项仅存 `labelKey` 由 `src/components/GlobalContextMenu.vue` 实时翻译 |
| **撤销重做** | `src/composables/useProjectHistory.ts`（`useProjectHistory`）、`src/core/projectHistory.ts`（`summarizeProjectHistoryChange`）、`src/components/editor/HistoryPopover.vue` | 会话内快照、语义摘要、拖拽/输入合并、快捷键、顶栏多步跳转与音频恢复校验 |
| **自动保存与生命周期门禁** | `src/composables/useProjectAutoSave.ts`（`useProjectAutoSave`） | 防抖串行落盘、外部变更探测、退出前刷盘与更新前保存注册 |
| **交互 Composables** | `src/composables/useTimelineInteractions.ts`、`useTimelinePlayhead.ts`、`usePreviewViewport.ts`、`useTitleBarDrag.ts` | 拖拽/缩放/吸附/舞台视口/标题栏交互（游标拖动经 `onDragStart` 自动暂停活动播放，游标与片段/裁剪/关键帧的高频 `mousemove` 均按 `requestAnimationFrame` 每帧合并并在 `mouseup` 同步刷盘；多选片段拖动走本地 `batchDragDeltaMs` 同轨水平平移，跳过 `isTrackLocked` 片段，松手调用 `useTimelineStore.shiftClipsStartTime` 单次同步提交并按单步撤销，实际移动后通过 `consumeSuppressedClipClick` 忽略紧随 `click` 以便连续拖动；多选关键帧平移与 `Alt` 等比时间拉伸在拖拽期仅更新本地 `tempKeyframeTimes` 瞬态映射，松手经 `applyBatchKeyframeTargets` 单事务提交并生成单条历史快照），均在 `onScopeDispose` 释放全局监听、定时器与挂起帧 |
| **音频播放与波形** | `src/core/audioSchedule.ts`（`computeAudioClipSchedule`）、`src/utils/audio/audio-playback.ts`（`scheduleAudioPlayback`）、`src/utils/audio/audio-engine.ts`（`AudioEngine`、`getAudioEngine`）、`waveform-cache.ts`（`WaveformCache`、`waveformCache`）、`audio-math.ts`、`audio-cover.ts` | 浏览器 Web Audio 按左闭右开 `[startTimeMs, windowEndMs)` 窗口调度与多声道峰值桶缓存（见下述独立缓存约束） |

---

## 核心运行路径与协同契约

### 命令面板与快捷键速查

- 两个对话框在输入框和按钮上隔离工程撤销、重做，保留搜索输入框自身的编辑历史。新建轨道命令会选中新轨，方便继续添加轨道摄像机。当前作用域时长为零时禁用工作区入、出点。
- `src/core/shortcuts.ts` 的 `SHORTCUT_REGISTRY` 按操作上下文登记键盘及指针手势，通道键从 `KEYFRAME_CHANNEL_SPECS` 派生。`editorShortcut` 解析物理键，问号按键盘布局产出的字符匹配；`projectShortcut` 保留历史操作按输入字符、保存同时接受物理键的规则。布局与物理键冲突时工程保存、撤销和重做优先，避免一次按键同时复刻或剪切片段。`Shift+E` 切换片段启用状态，叠加通道为 `Shift+P/S/R/T`。`formatShortcutCombo` 把 `Mod` 转为平台键帽，macOS 不展示 `Ctrl+Y`。顶栏历史、时间轴、播放提示、命令结果和速查共用同一组组合键。
- 画布焦点使用 `editorShortcut(event, "canvas")` 优先匹配方向键微调，其余按键继续匹配编辑器目录，包括逗号、句号步帧和 `Alt` 组合的时间轴微调。弹窗内的方向键、Home/End 和 Esc 留给弹窗；向 `window` 直接派发的撤销重做事件也检查焦点是否在输入框或弹窗内。
- `EditorLayout.vue` 就绪后，顶栏搜索按钮或 `Ctrl/Cmd+K` 打开 `CommandPaletteDialog.vue`，再次按组合键关闭。输入法合成、离开工程、设置页和其他模态窗口阻止打开。`?` 仅在非编辑控件打开 `ShortcutsDialog.vue`，也可从命令面板或两处设置页进入。全屏画布先退出全屏以显示对话框。上下键循环定位，禁用项显示原因，回车执行前再次校验，取消时归还焦点。
- `EDITOR_COMMANDS` 定义命令顺序、分类和检索词；`useCommandLabels` 从 `src/i18n/messages/commands.ts` 取得当前语言、英文名称与分类。`filterAndRankCommands` 要求所有词命中，按前缀、词首、子串、顺序模糊匹配计分，同分优先最近使用，再沿用登记顺序。最近 5 条按执行去重，仅保留到退出编辑器。
- `src/composables/useEditorCommands.ts` 通过 `provideEditorCommands` 与 `usePanelCommands` 将布局和子面板动作限定在当前编辑器实例，卸载时移除。命令直接调用原有保存、退出、导入、预览与剪辑动作；素材面板从特效页返回全部素材后再调用 `ResourcesHeader` 的文件选择入口，桌面音频仍使用原生选择器。选区、轨道锁、分组和工作区变化会刷新禁用原因；工作区循环复用 `loopEnabled`，仅在有工作区时可切换。时间轴自动跟随和画布智能参考线默认开启，独立开关仅保存在面板内，横向滚动临时让位与 Shift 临时取消吸附继续有效。命令和速查本身不写入历史、工程、快捷键偏好或 BAS。

### 1. 水合、撤销重做与自动保存协同（`isHydrating` 护栏）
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

### 2. 3D 场景手势和关键帧

`src/components/editor/preview/CameraScene.vue` 在组件内保存观察视角、缩放、指针捕获与拖动草稿，切换观察视角不会触发自动保存或撤销。镜头面板和场景松手通过 `useTimelineStore.editCameraAtPlayhead` 或 `editDepthAtPlayhead` 提交。两者均检查当前层级的片段及父子轨锁定。开启自动关键帧且播放头在片段内并偏离基帧时，由 `upsertClipKeyframeAtTime` 合并变化轴，其余情况调用 `updateClip`。镜头关键帧页显式编辑选中帧的行为保持不变。详见 [3D 场景编辑](camera-3d.md#3d-场景编辑)。

### 3. 画布 Smart Guides、安全区/三分线、zIndex 命中/右键层序与会话级参考底图
- **元素间智能对齐（`src/core/canvasSnap.ts` + `src/components/editor/controls/TransformControls.vue`）**：`startDragGesture` 在 `pointerdown` 阶段通过 `filterCanvasSnapReferenceItems` 预先收集当前播放头活动、非子级（`!parentClipId`）、排除整个拖拽选区的同画面元素包围盒（保留锁定轨道 `trackLocked` 元素作为静止对齐参照；同时 `TransformControls.vue` 对 `trackLocked` 元素仅保留只读选中，统一拦截拖拽、缩放、旋转、锚点手势与双击文案编辑，防止污染 BAS 节点内联样式），在 `pointermove` 阶段零 DOM 读取、零 Store 写入地调用 `computeCanvasSnap`（按 X/Y 独立吸附至画布边缘/中心或兄弟元素 `left`/`centerX`/`right`、`top`/`centerY`/`bottom` 并提供确定性同距 tie-break；按住 `Shift` 临时关闭）。
- **画布活动候选、`zIndex` 命中顺位与右键层序编排（`src/core/canvasZOrder.ts` + `src/components/editor/PreviewPanel.vue` + `src/components/editor/controls/TransformControls.vue` + `src/config/menus.ts`）**：`PreviewPanel.previewTransformItems` 按半开区间 `[startTime, startTime + duration)`（`isClipActiveAtPlayhead`）判定 `activeAtPlayhead` 以对齐 `public/bas.js` DOM 生命周期；`TransformControls` 通过 `filterActiveCanvasItems` 与 `sortCanvasOverlayItems` 在独立隔离层 `.transform-targets-layer` 内按生效 `zIndex`（同值按轨道/DOM 顺序、父子遵循父级层叠上下文）渲染 `.transform-target` 并在 `updateMarqueeSelection` 仅命中活动元素，同时保留未活动时间轴选区（`props.selectedClipIds`）不被擦除、且 `.transform-target--selected` 不抬高 `z-index` 遮挡更高层级兄弟元素；右键 `.transform-target` 弹出 `MENU_REGISTRY["canvas-item"]`（经 `GlobalContextMenu.vue` 与 `src/i18n/messages/menus.ts` 渲染），支持基于同作用域整数 `zIndex` 分布的置顶/上移一层/下移一层/置底（`computeLayerZIndexChanges`，尊重 `trackLocked` 并经 `PreviewPanel.handleTransformCommit` 写入 `clip.overrides.zIndex` 单步撤销）、同点穿透选择下层元素（`findHitItemsAtCanvasPoint` / `resolveNextLayerBelowClipId`）、`clip.locate`（`useTimelineStore.locateAndSelectClip`）以及复制/剪切/删除。
- **安全区与三分线参考层（`src/components/editor/PreviewPanel.vue` + `src/components/editor/preview/previewConstants.ts`）**：`preview-view-tools` 提供纯组件态开关（`compositionGuidesEnabled`，不写入 `.basproj` Schema），开启后在缩放容器 `#danmaku` 内部挂载 `pointer-events-none` 叠加层，按画布百分比绘制 B 站播放器参考安全区（`PREVIEW_SAFE_AREA_INSETS`：上 `8%`、下 `14%`、左右 `5%`）与九宫格三分线（`PREVIEW_RULE_OF_THIRDS_PERCENTS`）。暂停全屏下保持可见以便构图检查，播放态（`isPlaying`）与 3D 场景视图（`sceneMode`）自动隐藏。
- **画布底图切换与本地参考媒体（`src/core/previewReference.ts` + `src/composables/usePreviewReference.ts` + `src/components/editor/PreviewPanel.vue`）**：`preview-view-tools` 提供纯会话级背景/参考浮层（不写入 `.basproj`、不影响 BAS 编译输出），支持切换 `#danmaku` 纯黑 / 透明棋盘格底图，并通过隐藏 `<input type="file">` 经 `URL.createObjectURL` 挂载 `pointer-events-none`、`object-contain` 的本地参考图或参考视频（位于 `.bas-danmaku` 下方，支持 `0–100%` 透明度、`offsetMs` 时间偏移与默认静音开关，替换/清除及组件卸载时 `URL.revokeObjectURL` 释放）。参考视频按根时刻 `activeGroupOffsetMs + currentTime + offsetMs` 与 `resolvePreviewReferenceVideoSync` 同步：暂停态与组内局部时间未变但跨组跳转（如 `locateAndSelectClip`）时即时重对时，播放态沿用 `publishingClock` 跳过逐帧重写并在主动跳转或循环回跳时重新对时，短于时间轴时定格末帧，进入 `sceneMode` 自动暂停并隐藏。
- **画布矢量路径节点、拓扑与贝塞尔控制柄编辑（`src/core/svgPath.ts` + `src/components/editor/controls/TransformControls.vue` + `src/components/editor/properties/PropertiesIdentityTab.vue` + `src/components/editor/PreviewPanel.vue`）**：仅对当前播放头半开区间 `[startTime, startTime + duration)` 内可见、未锁定（含父轨锁定检查）、非子级（`!parentClipId`）、非 `cameraRig` 的单选 `path` 片段开放双击或属性面板切换进入节点编辑态。编辑期间保持 `viewBox` 冻结不变；拖拽节点或控制柄时仅在本地更新 `pathEditor` 与预览 DOM `<path d>`，支持 `Shift` 水平/垂直/45° 约束，松手经 `PreviewPanel.handleTransformCommit` 仅写入当前片段 `clip.overrides.d`（不改动共享素材及兄弟片段，生成单步撤销快照）；支持线段中点点击插点、节点/线段选中、双击线段/节点或极简工具栏切换直线/曲线段与闭合 `Z`、以及选中节点按 `Delete`/`Backspace` 优先消费并删点（保护至少 1 条绘制段且不误删时间轴片段，未选中节点时保留片段删除），拖拽中按 `Escape` 或轨道被锁定时取消当前草稿，闲置按 `Escape`/点击画布空白/切换选中退出编辑态并恢复常规变换选框。
- **画布位移动画轨迹（Motion Path）与路点操控（`src/core/motionPath.ts` + `src/components/editor/controls/TransformControls.vue` + `src/components/editor/PreviewPanel.vue`）**：在暂停态、非 3D 场景、非文本/路径节点编辑且单选非子级（`!parentClipId`）资源片段时，于常规变换选框下层渲染 SVG 运动轨迹（连续折线、等时间隔速度点、`step`/`steps(...)` 跳跃断线与关键帧菱形路点）。单击路点调用 `selectChannelKeyframe(..., "position")` 与 `setCurrentTime` 跳转并高亮该帧；未锁定轨道支持直接拖拽路点（`Shift` 正交约束、`Escape` 取消、开启 `threeD` 摄像机预览时经 `unprojectScreenDanmuChanges` 反投影至弹幕世界平面），拖拽过程仅更新组件本地 `motionPathDragOverride`（播放头命中该帧时同步预览元素草稿），松手经 `handleCommitMotionPathWaypoint` 写入基态 `clip.overrides` 或 `updateClipKeyframe` 生成单步撤销；锁定轨道仅保留只读展示与单击跳转。

### 4. 音频播放与波形渲染边界
- `AudioEngine`（`src/components/editor/PreviewPanel.vue` 经 `scheduleAudioPlayback` 与 `computeAudioClipSchedule` 消费）以 `basService.getCurrentTime()` 为同步时钟，经 `isAudioTrackAudible` 统一跳过静音轨道、被其他音轨 Solo 屏蔽的轨道、隐藏非音频轨道与静音片段，按 `clip.sourceInMs` 与 `timelineStore.getEffectiveVolume`（含实时 `previewOverlay`）调度播放；开启循环播放时将调度窗口裁剪到左闭右开 `[当前位置, loopEndMs)`，防止回跳晚一帧时听到出点外声音，且播放中开关循环、切换轨道 Solo/静音或变更工作区时即时从当前播放位置重排音频；`TimelinePanel.vue` 的 `buildGainSamples` 与 `AudioClipProperties.vue` 同步复用 `isAudioTrackAudible`，确保被 Solo 屏蔽的音轨既不发声且波形高度归零；`loadAudioBuffer` 对同 URL 并发去重并记录失效代次。
- `WaveformCache`（`src/components/editor/audio/AudioWaveform.vue` 消费）按 `audioUrl` 缓存桶宽 `128` 的 `SourceWaveformSummary` 并合并同 URL 并发解码，解码时新建临时 `AudioContext` 并在 `finally` 关闭，**与 `AudioEngine.bufferCache` 独立不共享**；仅在挂起 Promise 未被 `invalidate`/`clear` 取代时写回缓存，避免并发失效复活幽灵条目。
- **音频节拍检测桥**：`src/utils/audio/audio-beats.ts` 复用 `AudioEngine.loadAudioBuffer` 的并发缓存并在检测期间只读 `AudioBuffer` 通道；`src/core/audioBeats.ts` 在纯函数层完成 RMS 包络、能量通量和自适应峰值拾取，检测范围严格按音频片段 `sourceInMs` 与时长映射到时间轴，不能加载音频时不写入标记。检测结果仍由时间轴 Store 单次合并，撤销/重做和持久化沿用 `rootMarkers` 现有链路。
- **音频缓存与 `blob:` URL 生命周期闭环**：删除音频（`useAudioStore.remove`）、撤销/重做替换（`useProjectHistory.apply` → `useAudioStore.replaceAll`）、工程恢复/重置/导入（`useProjectAutoSave` `restoreProject`/`resetProject`/`importBackup`）以及退出编辑器（`EditorLayout` `onBeforeUnmount`）统一通过 `releaseAudioResourceUrl` 或 `useAudioStore.clear` 停播、释放 `URL.revokeObjectURL` 并失效/清空 `AudioEngine.bufferCache` 与 `waveformCache`；`useProjectAutoSave` 与 `useProjectHistory` 在组件 `disposed` 后阻断残余定时器与脏标记。
- 音量线交互采用非线性 dB 映射（`[-60, 20] dB`，`src/utils/audio/audio-math.ts`），拖拽过程写 `previewOverlay`，松手经 `commitPreview` 写回真实片段参数；当所属音轨锁定时，`AudioVolumeLine.vue` 与 `preview.ts` 统一屏蔽音量/静音改写。

---

### 5. 禁用片段与音频调度

- `src/utils/audio/audio-playback.ts`（`scheduleAudioPlayback`）在递归调度音频片段时跳过 `disabled === true`，因此禁用片段不会创建或恢复 `AudioBufferSourceNode`。
- `src/stores/timeline/preview.ts`（`isClipMuted`）将禁用片段视为静音，`src/components/editor/TimelinePanel.vue`（`buildGainSamples`）同步把禁用片段的波形增益降为零。启用片段时原有音量、静音和 `sourceInMs` 数据保持不变。
- 禁用态属于时间轴片段持久化字段，工程自动保存与历史快照继续沿用时间轴树监听，不新增音频资源或会话级 URL。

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

## Verification

```sh
node --import tsx --test tests/project-history.test.ts
pnpm test:e2e:web project-history.spec.ts
npm run verify  # 类型检查与完整单测（含架构及守卫）
node --import tsx --test tests/shortcuts.test.ts
pnpm test:e2e:web editor-commands.spec.ts
node --import tsx --test tests/canvas-nudge.test.ts tests/project-history-coalesce.test.ts
pnpm test:e2e:web keyboard-nudge.spec.ts preview-loop-work-area.spec.ts preview-reference-media.spec.ts
node --import tsx --test tests/danmu-store.test.ts tests/asset-bins.test.ts tests/audio-clip.test.ts tests/timeline-store.test.ts
pnpm test:storage
pnpm test:architecture
pnpm type-check
```
