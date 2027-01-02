# 时间轴领域模型（轨道树、分组、帧率与胶片条）

## 职责与边界（Source of Truth）

时间轴的纯数据结构运算全部下沉在 `src/core/`，Store 与交互 Composables 负责状态编排与 UI 瞬态反馈。

| 能力 | 唯一事实源（文件与符号） | 说明 |
| --- | --- | --- |
| **类型与判别联合** | `src/types/timeline.ts`（`TimelineTrack`、`TimelineSubTrack`、`TimelineClip`、`TimelineResourceClip`、`TimelineGroupClip`、`TimelineCameraClip`、`TimelineMarker`、`TimelineTimeDisplayMode`、`PropertyKeyframeChannelId`、`KeyframeChannelId`、`KeyframeSelectionKey`） | 三种片段通过 `kind` 与 `never` 字段在编译期互斥，运行时由 `src/core/projectSchema.ts` 镜像校验 |
| **帧率、时间码跳转、标尺、缩放适配、播放跟随、工作区、节拍标记与磁吸** | `src/core/timeline.ts`（`roundTimelineMs`、`roundTimelineZoom`、`clampTimelineFps`、`getFrameDurationMs`、`getMinClipDurationMs`、`getKeyframeToleranceMs`、`formatFrameTimecode`、`parseTimelineJumpInput`、`stepFrameTimeMs`、`getRulerTicks`、`computeFitTimelineZoom`、`resolvePlayheadFollowScrollLeft`、`isHorizontalTimelineWheelGesture`、`collectTimelineSnapCandidates`、`resolveTimelineSnap`、`resolveBatchClipDragDelta`、`normalizeMarqueeRect`、`findMarqueeHitClipIds`、`findMarqueeHitKeyframes`、`normalizeWorkArea`、`setWorkAreaInPoint`、`setWorkAreaOutPoint`、`resolveWorkAreaRange`、`computeWorkAreaResize`、`computeWorkAreaShift`、`resolvePlaybackLoopBounds`、`isTimeWithinPlaybackLoop`、`getPlaybackLoopEpsilonMs`、`clampBeatBpm`、`computeTapTempo`、`generateBeatMarkerTimes`、`mergeBeatMarkers`、`removeBeatMarkers`、`isBeatMarker`） | 全链路时间量化精度 `0.1ms`，对齐 BAS 编译器 `toFixed(4)` 秒；支持 `MIN_TIMELINE_ZOOM = 0.1` 小数倍率与长工程粗粒度标尺；工作区采用左闭右开 `[入点, 出点)` 语义并自动交换反序及钳制最小跨度；`computeWorkAreaResize` 拖拽单侧边界时保持入/出点身份并钳制最小跨度，`computeWorkAreaShift` 整体平移时严格保持区间跨度并限制在工程边界；含节拍标记批量生成（安全上限 `MAX_GENERATED_BEAT_MARKERS = 512`）、Tap Tempo 测速、片段框选与属性关键帧框选命中判定 |
| **抽象关键帧通道与片段适配器** | `src/core/keyframeChannels.ts`（`KEYFRAME_CHANNEL_SPECS`、`MAX_REPEAT_KEYFRAME_CYCLES`、`ClipKeyframeAdapter`、`CLIP_KEYFRAME_ADAPTERS`、`getClipKeyframeAdapter`、`isClipKeyframeable`、`getSupportedChannelsForClip`、`getSupportedChannelsForTrack`、`getChannelLabelKeyForTrack`、`moveChannelKeyframeWithAdapter`、`removeChannelKeyframeWithAdapter`、`moveClipChannelKeyframe`、`removeClipChannelKeyframe`、`computeKeyframeBatchMovePlan`、`computeKeyframeStretchPlan`、`computeCrossClipKeyframeBatchMovePlan`、`computeCrossClipKeyframeStretchPlan`、`applyBatchChannelKeyframesWithAdapter`、`batchRemoveChannelKeyframesWithAdapter`、`computeClipKeyframeBatchMovePlan`、`computeClipKeyframeStretchPlan`、`applyBatchClipChannelKeyframes`、`batchRemoveClipChannelKeyframes`、`extractClipKeyframeClipboardEntries`、`pasteClipKeyframeClipboardEntries`、`canReverseClipKeyframes`、`reverseClipKeyframes`、`resolveBatchEasingTargets`、`summarizeBatchKeyframeEasing`、`applyBatchKeyframesEasing`、`inspectRepeatClipKeyframes`、`canRepeatClipKeyframes`、`repeatClipKeyframes`、`snapshotChannelPropertiesAtTime`、`findAdjacentChannelKeyframe`、`formatChannelKeyframeSummary`）、`src/utils/keyframeChannelUi.ts`、`src/components/editor/properties/KeyframeChannelFilterBar.vue`、`src/components/editor/properties/KeyframeRepeatPopover.vue` | 面向所有可入轨对象的抽象关键帧能力层：资源属性归属由 `src/core/danmuProperties.ts`（`DANMU_PROPERTY_CHANNEL_MAP`）自动派生，摄像机由 `src/core/camera.ts`（`CAMERA_PROPERTY_CHANNEL_MAP`）声明，支持全套 AE 通道与单通道拆分/删除/多选平移/时间拉伸、跨片段框选与同步移动/拉伸、跨时刻/跨类型批量复制粘贴（自动采样保持未选线性通道中间值、缓动冲突整批原子中止）、一键时间反转（`Reverse Keyframes`）、多选关键帧去重批量缓动/插值修改（自动过滤只读基态与锁定轨道，资源与摄像机片段统一支持完整缓动预设、`cubic-bezier(...)` 与 `steps(...)`）以及正向循环与往返重复生成器（`Loop / Ping-Pong Repeat`）能力 |
| **轨道树、子轨道、裁剪、父子诊断与克隆** | `src/core/timelineTracks.ts`（`areSubTracksExpanded`、`getVisibleTrackLanes`、`isTrackEmpty`、`clearTrackTypeIfEmpty`、`insertTrackRelativeInList`、`duplicateTrackInList`、`canMoveTrackInList`、`moveTrackInList`、`canTrackHoldClip`、`applyClipUpdates`、`collectResourceClipIdsFromClip`、`collectResourceClipIdsFromTrack`、`diagnoseParentClipLink`、`collectParentClipCandidates`、`buildParentClipLabelMap`、`cloneClipsWithRemap`、`cloneClip`、`computeAlignClipsToPlayhead`、`computeStaggerClipStarts`、`computeTrimClipToPlayhead`、`computeRateStretchClipPlan`、`computeSameTrackRippleDeletePlan`、`getTrackEffectClips`、`resolveActiveTrackEffect`、`resolveVisibleClipEffects`）与 `src/core/timelineVisibility.ts`（`hasSoloDanmuTrack`、`isDanmuTrackEffectivelyVisible`、`hasSoloAudioTrack`、`isAudioTrackAudible`） | 负责主/子轨道展开、类型隔离、弹幕视觉独奏与音频独奏可听性、同层轨道插入/复制/重排、非破坏性裁剪（含播放头裁剪计划）与 Alt 变速伸缩方案、同轨涟漪删除方案、批量时序编排（对齐播放头/错帧顺排）、单轨激活特效单选解析（默认优先最后添加特效）、级联引用收集、跨嵌套分组的父子全局生命周期/可见性诊断与单/多片段深拷贝 ID/引用重映射 |
| **画布对齐与等距分布** | `src/core/canvasAlign.ts`（`CanvasAlignAction`、`CanvasAlignTarget`、`CanvasAlignBounds`、`ComputeCanvasAlignmentOptions`、`CanvasBoundsItem`、`CanvasPositionDelta`、`CanvasAlignedPercentUpdate`、`isCanvasDistributeAction`、`getMinCanvasAlignItems`、`computeCanvasAlignment`、`resolveCanvasAlignmentPercentUpdates`）、`src/components/editor/properties/PropertiesTransformTab.vue`、`src/components/editor/PropertiesPanel.vue` | 纯函数支持选区（`selection`，`>= 2` 项对齐整体外接框）与画布（`canvas`，`>= 1` 项对齐 `canvasBounds`）双目标 6 项视觉包围盒对齐，以及始终 `>= 3` 项的 2 项首尾固定等间隙分布（不受目标切换影响）；单选面板于变换页签提供「对齐到画布」，多选面板提供「选区 / 画布」目标切换；经 `TransformControls` 与 `PreviewPanel.handleTransformCommit` 同步批量写入实现单步撤销（含四位小数百分比量化幂等判定），兼容 `anchorX/Y`、`scale`、`rotateZ`、`autoKeyframe` 与 3D 摄像机 |
| **多选批量属性与上下文绑定** | `src/core/batchClipProperties.ts`（`COMMON_BATCH_TRANSFORM_FIELDS`、`COMMON_BATCH_STYLE_FIELDS`、`BATCH_STYLE_FIELDS_BY_TYPE`、`SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE`、`resolveBoundResourceClip`、`resolveBatchEditableTargets`、`summarizeBatchClipFields`、`filterCompatibleBatchOverrides`）、`src/components/editor/properties/BatchClipProperties.vue` | 分离未锁定可编辑弹幕片段与锁定/音频/分组/摄像机片段，按同类型或混选汇总一致/混合值（通用变换、时长与整体不透明度 `opacity` 跨 `text`/`button`/`path` 及混选均可用），并隔离属性面板与无关时间轴片段的上下文绑定 |
| **分组遍历与展平** | `src/core/timelineGroups.ts`（`createTimelineId`、`getTimelineDuration`、`updateGroupDurations`、`visitTimelineClips`、`visitTimelineClipEntries`、`countResourceReferences`、`flattenTimelineClips`、`findClipGroupPath`、`getTrackLanes`） | 后序重算嵌套分组时长；`visitTimelineClips` / `visitTimelineClipEntries` / `countResourceReferences` 遍历含隐藏轨在内的全部实例与嵌套锁态；`flattenTimelineClips` 按 `isDanmuTrackEffectivelyVisible` 展平当前作用域可见轨道并跳过 `camera`；`findClipGroupPath` 支撑跨嵌套分组定位片段 |
| **属性剪贴板** | `src/stores/timeline/clipboard.ts`（`ClipboardAttributeData`、`copyClipAttributes`、`pasteClipAttributes`、`requestAttributePaste`）与 `src/components/editor/TimelinePanel.vue` | `Ctrl/Cmd+Shift+C` 复制资源或摄像机片段的变换、样式、关键帧与特效；`Ctrl/Cmd+Shift+V` 或右键菜单打开属性选择对话框，按目标片段类型过滤兼容字段，保留内容、文字、路径定义与目标等身份字段，跳过锁定轨道并将同一批目标作为一次历史变更；音频、分组和跨片段类型不兼容目标不写入 |
| **时间轴查找与替换** | `src/core/timelineSearch.ts`（`searchTimelineMatches`、`computeTimelineTextReplace`、`replaceTimelineTextValue`）与 `src/stores/timeline.ts`（`searchTimelineMatches`、`replaceTimelineMatch`、`replaceAllTimelineMatches`） | 查找穿透嵌套分组，按全局时间和轨道顺序排序正文、按钮文案、关键帧文案与片段/资源名称，支持大小写、多行文本和中英文全词边界；替换只写片段 `overrides` 或关键帧，不修改共享资源母版；锁定轨道和锁定作用域可查找但替换时跳过，单次和全部替换的 `skippedLockedCount` 按可替换字段的 `occurrenceCount` 累计，排除仅供定位的名称；命中关键帧时同步选中 `style` 通道并跳转到局部时间；`TimelinePanel.vue` 对当前锁定命中禁用替换并显示状态，Escape 关闭查找栏后恢复时间轴容器焦点；从输入框点击轨道或片段时，`focusTimelineOnMouseDown` 在拖拽处理前将焦点交给时间轴，确保撤销和微调作用于工程；全部替换由一次 Store 同步事务提交，交给项目历史形成单步撤销 |
| **片段拆分** | `src/core/splitClip.ts`（`splitClipAnimation`、`splitTimelineClipParts`）、`src/stores/timeline.ts`（`splitClips`、`splitClipsLeft`、`splitClipsRight`、`timelineToolMode`）、`src/utils/splitAction.ts` | 先预计算全部可拆片段再一次性写入，支持批量切分、父子片段与摄像机引用重映射、`C` 剃刀工具和锁定片段跳过，不污染共享资源 |
| **自适应胶片条** | `src/core/filmstrip.ts`（`CLIP_FILMSTRIP_HEIGHT_THRESHOLD`、`isClipFilmstripExpanded`、`computeFilmstripLayout`、`sampleClipDanmusAtTime`）、`src/utils/danmuFilmstripRenderer.ts`（`renderFilmstripCanvas`） | 仅渲染视口交集瓦片；采样异常安全降级为默认值 |

---

## 核心不变量与状态流转

`src/utils/danmuFilmstripRenderer.ts` 的 `drawDanmuItem` 同时供胶片条、摄像机取景小窗和[洋葱皮](editor-state-audio.md)使用。`drawPathDanmu` 对带 `viewBox` 的路径按目标视口裁切，再与节点编辑器共享 `src/core/svgPath.ts` 的 `resolveViewportMapping`，按 SVG 默认 `xMidYMid meet` 等比居中，保留非零原点和单边定尺寸的比例。回归测试见 `tests/onion-skin.test.ts` 和 `e2e/web/onion-skin.spec.ts`。

`src/core/canvasZOrder.ts` 中 `isClipActiveAtPlayhead` 按 0.1ms 单位相加再比较结束时间，防止有小数尾差的切点同时命中相邻两个片段。开始时刻仍包含在活动区间内。
### XML 批次的时间与引用

`src/core/bilibiliXmlTimeline.ts` 的 `buildXmlTimeline` 按起点顺序将片段放入首条已有片段均结束的新建轨道，保留原轨道。默认分组时用真实外轨 ID，组内起点为相对首条有效 `stime` 的差值加 BAS 对象内部延迟；关闭分组时加回批次起点。批次起点默认是首条有效 `stime`，可改为当前层游标。模式 9 每条独立生成 `parentClipId` 映射，其余模式按字体、字号、颜色和阴影共享文本资产，文案、锚点、位姿和透明度存入实例 `overrides`。入轨 ID 统一使用 `createTimelineId`。

### 1. 轨道树、子轨道与分组约束

- `useTimelineStore.addPenPath` 在当前层级播放头插入一条普通路径，复用路径工厂的时长与 `addClip` 的选中、基帧和分组时长更新。优先使用目标主轨，其次按顺序找有完整空档的可见弹幕轨或空轨；跳过锁定、隐藏、未参与当前独奏、音频、摄像机和重叠轨。没有空档时新建轨道，若正在独奏则新轨同步加入独奏。播放、路径节点编辑、锁定祖先、禁用分组和无效几何均不落地。素材、必要的新轨道与片段同步写入，可一步撤销；见 `tests/timeline-store.test.ts`。
- **普通轨道与子轨道**：普通轨道 `type` 为 `undefined | "danmu" | "audio"`；只有非音频普通轨道可挂 `subTracks`（目前仅 `kind: "camera"`），子轨道不可再嵌套子轨道。
- **轨道重排（`moveTrack` / `moveTrackBy`）**：支持在当前层级（根时间轴或已进入的分组内部）通过 `track-header` 右键「上移轨道 / 下移轨道」或 `TimelineTrackHeaders.vue` 本地 `requestAnimationFrame` 合帧拖拽重排普通轨道顺序；重排时普通轨道连同其 `subTracks` 一并移动（不允许将子轨道拖离父轨道），保持 `selectedTrackId`、`expandedTrackChannels` 与选区不变并单步入历史栈；由于 `buildCameraSceneContext` 按轨道索引升序作最后 tie-break，重排后自动触发预览重编译对齐摄像机优先级。
- **音频轨道独奏（Solo）**：`TimelineTrack.solo?: boolean` 作为可选布尔字段写入 `.basproj`（兼容既有 `PROJECT_VERSION = 7` 工程，子轨道禁止设置 `solo`），通过 `toggleTrackSolo` 切换；同一层级存在任意 `solo === true` 的音频轨道时，由 `isAudioTrackAudible` 统一判定仅 `solo && !muted` 的音频轨出声，同时驱动 `scheduleAudioPlayback` 播放调度、`TimelinePanel.vue` 波形增益归零以及 `AudioClipProperties.vue` 静音状态提示。当音轨被清空恢复为空轨道时自动清除 `solo`。
- **弹幕轨道视觉独奏（Solo）**：`hasSoloDanmuTrack` 与 `isDanmuTrackEffectivelyVisible` 仅在当前作用域的 `type: "danmu"` 普通轨道之间生效，摄像机子轨道与音频轨道不加入独奏集合；存在弹幕独奏时，时间轴行、`PreviewPanel.vue`、`flattenTimelineClips`、编译器导出与分组目标解析统一只保留 `solo` 轨道，普通隐藏状态仍优先生效。轨道头的 `S` 按钮支持 `Alt` 独占切换，音频独奏和弹幕视觉独奏相互独立。
- **轨道锁定与继承语义**：`TimelineTrack.locked` 与 `TimelineSubTrack.locked` 均写入 `.basproj`（`PROJECT_VERSION = 7`），可经 `useTimelineStore.toggleTrackLock`、轨道头锁定按钮及 `track-header`/`subtrack-header` 右键菜单切换。`isTrackLocked(trackId)` 对子轨道同时继承父轨道锁定态；锁定后允许时间轴与画布只读选中及 `seekAdjacentChannelKeyframe` 定位关键帧，禁止时间轴与预览画布（`TransformControls.vue`）上的片段拖拽/缩放/旋转/锚点/双击文案编辑/裁剪/拆分/删改、音频音量线/静音变更、特效增删改以及全部关键帧/单通道关键帧写入（`addClipKeyframe`、`upsertClipKeyframeAtTime`、`updateClipKeyframe`、`removeClipKeyframe`、`moveChannelKeyframe`、`removeChannelKeyframe`、`applyBatchKeyframeTargets`、`moveSelectedKeyframes`、`stretchSelectedKeyframes`、`removeSelectedKeyframes`、`reverseSelectedKeyframes`、`repeatSelectedKeyframes`、`batchUpdateKeyframesEasing`、`toggleChannelKeyframeAtTime`）。
- **空轨道判定**：`isTrackEmpty` 要求 `clips.length === 0 && !subTracks?.length`。挂有子轨道的普通轨道即使无主片段仍保持弹幕轨道身份，不可转为音频轨道；`clearTrackTypeIfEmpty` 仅在彻底为空时重置 `type`。
- **类型隔离**：`canTrackHoldClip` 强制 `camera` 片段仅进 `kind === "camera"` 子轨道，`resource`/`group` 仅进普通轨道；**嵌套分组内部严禁音频轨道与音频片段**（`src/core/projectSchema.ts` 与 `src/stores/timeline/groups.ts` 双重拦截）。
- **克隆重映射**：`cloneClipsWithRemap` / `cloneClip` 重生成全部 `clip`/`track`/`kf`/`ckf`/`fx` ID，并跨同批次全部片段二次遍历按共享映射表修正 `parentClipId`、`targetClipIds` 和 `inheritedTargets`。
- **轨道编排**：`selectTrackClips` 选择当前普通轨道全部片段；`duplicateTrack` 复制整条普通轨道及摄像机子轨道，重映射轨道、片段、关键帧、特效与摄像机引用并将副本插入源轨道下方；`insertTrackRelative` 在源轨道上方或下方插入空普通轨道，子轨道不允许独立插入或复制。
- **剪贴板、框选与快捷键**：`TimelinePanel.vue` 在严格避开可编辑控件与弹窗的前提下提供空白区矩形框选（`> 4px` 拖拽激活 `requestAnimationFrame` 合帧命中判定，按住 `Shift`/`Ctrl`/`Cmd` 叠加选区并抑制松手紧随 `click`，普通单击仍定位播放头并清空选区）；属性通道空白行使用同一框选手势命中所有已展开属性通道的非基态关键帧，跨片段保留 `KeyframeSelectionKey` 选区并过滤锁定轨道。`C` 切换剃刀工具，普通单击只拆分命中的单个片段，`Alt+单击` 才贯穿当前作用域拆分全部跨越该时刻的未锁定非分组片段，空白区不产生拆分，`V` 返回选择工具。`Ctrl/Cmd+A`（全选当前作用域 `trackLanes` 全部片段）、`Ctrl/Cmd+C`（优先复制单选/多选非基态通道关键帧，否则多选片段）、`Ctrl/Cmd+X`（剪切非锁定轨道片段或按通道剥离非基态关键帧）、`Ctrl/Cmd+V`（按最近剪贴板类型将单/多选关键帧批量贴入目标片段播放头或按相对时间/轨道偏移批量粘贴片段）与 `Ctrl/Cmd+D`（同轨紧邻选区末尾复刻，拦截浏览器书签弹窗且不覆盖剪贴板）；关键帧菱形与属性通道行支持 `timeline-keyframe` 右键菜单，且 `PropertiesAnimationTab.vue` / `CameraClipProperties.vue` 提供一键时间反转（`Reverse Keyframes`）；`TimelineToolbar.vue` 为既有快捷键动作在 `title` 附带平台自适应快捷键标识。
- **成组与解组**：`createGroup` 保留摄像机子轨道在原父轨道并将移出片段写入 `inheritedTargets`；`ungroupClip` 将组内 `composition` 摄像机收敛为 `targets` 并继承 `scopePriority`/`scopeDepth`，保持视觉不变。

#### 字幕批量入轨

- `src/stores/timeline/subtitleImport.ts` 的 `importSubtitleCues` 在当前分组内按需追加图形轨、文字轨，先绘制背景。拒绝锁定分组。文字按静态样式众数共享母版；相同路径、视盒、宽度与填充描边配置在本批内共用一个素材。纯绘图不创建空文字轨或母版。返回按时间排序的 `clipIds`、主片段的 `trackId` 与 `templateResourceId`，存在图形时附 `pathTrackId`。
- 起始值写入片段 `overrides`，后续帧经 `normalizeKeyframes` 排序，时间相对片段起点。入轨偏移、`\fad`、`\fade`、`\move` 和 `\t` 都按 0.1 ms 量化，同刻变化共用一帧。旧调用方只传 `fade` 时仍可生成两参淡化。导入临时数据 `path` 和 `animation` 不写入工程。
- 先独立编译本批片段，防止隐藏分组掩盖错误；同步追加素材和轨道、重算组时长后再编译根轨道，按回调的片段 ID 识别本批错误。写入或校验失败撤回本批追加内容并重算时长，校验成功才切换选区。

### 2. 参考帧率、标尺、缩放适配与播放跟随

- **预览倍速**：`src/core/timeline.ts` 的 `PREVIEW_PLAYBACK_RATES` 定义 `0.25× / 0.5× / 0.75× / 1× / 1.5× / 2×`。`normalizePlaybackRate` 将非预设输入回退到 `1×`，`stepPlaybackRate` 在首尾停止。播放中 `Shift+,` / `Shift+.` 与预览栏共用 `useTimelineStore.setPlaybackRate`；暂停时这两个键后退或前进 10 帧。`Shift+←` / `Shift+→` 在两种状态下均步进 10 帧。`editorShortcut` 按播放状态分派，避开输入控件、滑块与弹窗。`playbackRate` 随 `loadTimeline` 重置，组间导航和撤销重做保留；不改变帧率、片段时长、工程文件或 BAS 导出时间。时间码、逐帧步进和循环边界始终使用工程时间。
- `getSteppedFrameIndex` 返回非零步进后未钳制的帧序号。播放头仍由 `stepFrameTimeMs` 钳制到时间轴范围；洋葱皮可据负序号排除越过片头的采样，避免重复显示首帧。
- 默认 `DEFAULT_TIMELINE_FPS = 30`，预设 `TIMELINE_FPS_PRESETS = [24, 25, 30, 60]`，钳制区间 `[1, 240]`。
- 缩放倍率区间 `[MIN_TIMELINE_ZOOM, MAX_TIMELINE_ZOOM] = [0.1, 1200]`（默认 `DEFAULT_TIMELINE_ZOOM = 50`），保留 `0.01%` 小数精度（`roundTimelineZoom`）并随 `.basproj` `timeline.zoomScale` 持久化恢复；`getRulerTicks` 在低 `pps` 下自动切换 `1s`–`60s` 粗粒度刻度，保证主刻度标签间距不重叠。
- **适配全长缩放（`computeFitTimelineZoom` / `TimelineToolbar.vue` / `Shift+Z`）**：按视口宽度与全长及片段最小渲染宽度（普通 `2px`、分组 `28px`）向下保留两位小数计算倍率并将 `scrollLeft` 归零，空工程回退 `DEFAULT_TIMELINE_ZOOM`（`50%`）。
- **播放态自动跟随（`resolvePlayheadFollowScrollLeft` / `TimelinePanel.vue`）**：仅在 `isPlaying` 为 `true` 且播放头越出可视安全区时执行翻页式横向滚动（不扰动 `scrollTop`）；播放中主动横向滚动或拖动导览条后，本轮播放让位。重新起播、工具栏适配、`Shift+Z` 或双击导览条适配全长均恢复跟随。双击只更新当前层级的临时倍率。
- 关键帧合并容差 `getKeyframeToleranceMs` 动态随帧率收缩（`min(15, max(1, floor(450 / fps)))`），防止 60fps 相邻单帧（`16.7ms`）被误合并。
- `formatFrameTimecode` 含 `+1e-2` 帧补偿消除 `0.1ms` 量化截断漂移；`parseTimelineJumpInput` 统一解析 `HH:MM:SS:FF`、`MM:SS:FF`（`frames` 模式）、`f<N>`/`frames` 纯整数帧号以及 `parseStartTimeInput` 复合时长文本，并量化钳制到 `[0, durationMs]`；`stepFrameTimeMs` 在偏离帧边界 `> 0.02` 帧时先落到紧邻帧边界。
- **工作区入/出点与循环区间**：`normalizeWorkArea` / `resolvePlaybackLoopBounds` 将工作区定为左闭右开 `[inMs, outMs)`（未设工作区时循环回退至 `[0, durationMs)`），自动交换反序 `in > out` 并钳制最小跨度 `>= max(100ms, getMinClipDurationMs(fps))`；工作区与循环开关均为纯运行时状态，切换嵌套分组或加载工程时自动清空工作区，不写入 `.basproj` 亦不污染撤销栈。
- **工作区标尺拖拽**：`TimeRuler.vue` 在 `.ruler-work-area` 上提供入点/出点热区和整体平移手势，使用 `resolveTimelineSnap` 对齐标记点、播放头、片段边界、关键帧与帧网格，按住 Shift 暂停吸附；拖动期间仅维护本地预览并以 `requestAnimationFrame` 合帧，显示范围/跨度/吸附浮层，松手才通过 `update-work-area` 一次性调用 `setWorkArea`，Escape 恢复原范围，普通点击与双击清除工作区保持原语义。
- **磁吸（`resolveTimelineSnap`）**以屏幕像素阈值 `DEFAULT_SNAP_SCREEN_PX = 6` 计算，**语义候选（marker / playhead / clipStart / clipEnd / keyframe）优先于帧网格**；按住 Shift（`disableSnap`）或关闭 `snapEnabled` 直接跳过吸附。`collectTimelineSnapCandidates` 额外支持 `excludeClipIds`，`resolveBatchClipDragDelta` 用于多选同轨水平平移：按实际可移动片段的 `minStartMs` 钳制 `deltaMs >= -minStartMs`（保留锁定轨道片段作为吸附参考），若吸附越界则回退至 `-minStartMs` 保持相对间距不变。
- **BPM 节拍标记与分组作用域**：`TimelineToolbar.vue` 节拍浮层通过 `computeTapTempo` 与 `generateBeatMarkerTimes` 生成标准 `TimelineMarker`（`label: "beat"`，`bpm` 钳制 `[20, 300]`，单次上限 `MAX_GENERATED_BEAT_MARKERS = 512`），经 `mergeBeatMarkers` 按 `0.5ms` 容差去重并优先保留手动标记；`TimelinePanel.vue`（`visibleMarkerGuides`）与 `TimeRuler.vue`（`visibleMarkers`）均按视口裁剪渲染。`useTimelineStore().markers` 在进入嵌套分组时先按根时间 `[activeGroupOffsetMs, activeGroupOffsetMs + duration]` 筛选后再减偏移量化（避免组前标记被 `roundTimelineMs` 钳成 `0ms` 误显或误删），`generateBeatMarkers` / `clearBeatMarkers` 在组内仅操作组时间窗口内的节拍标记（当 `endMs < startOffsetMs` 等无有效生成点时不覆写既有标记）并单次写入 `rootMarkers` 以支持单步撤销。`updateMarker` 仅允许编辑当前作用域可见标记，按当前分组偏移将局部时间映射回根时间，量化并保持排序，空白标签会被移除且节拍标记保留 `beat` 身份；`clearMarkers("manual" | "beat" | "all")` 在根时间轴清理全部对应标记，在嵌套分组只清理当前可见时间窗口；`seekToAdjacentMarker` 支持 `manualOnly` 过滤，`TimelinePanel.vue` 的 `Shift+[` / `Shift+]` 使用该模式跨过节拍标记。
- **标记编辑交互与历史边界**：`TimeRuler.vue` 只允许手动标记拖拽，拖动输入通过 `requestAnimationFrame` 合帧，在预览态调用 `resolveTimelineSnap` 对齐播放头、标记、片段边界、关键帧或帧网格，按住 Shift 或关闭吸附时保留自由时间；拖动浮层展示时间码与吸附目标，松手只发出一次 `update-marker`。双击或 `timeline-marker` 全局右键菜单可打开 `TimelinePanel.vue` 的命名/时间编辑对话框，节拍标记保持 `beat` 身份并只允许改时间。`TimelineToolbar.vue` 的标记列表按当前作用域时间排序，支持全部/仅手动筛选、点击跳转、行内编辑、删除、按筛选步进及手动/节拍/全部选择性清空。所有标记数组变化由 `useProjectHistory` 与 `useProjectAutoSave` 的深度监听记录为单步历史并自动保存。
- **节拍与标记驱动编排**：`src/core/markerChoreography.ts` 以当前作用域 `TimelineMarker` 为输入，提供 `filterChoreographyMarkers`、`computeArrangeClipsToMarkers`、`computeQuantizeClipsToMarkers`、`computeQuantizeKeyframesToMarkers` 与 `buildMarkerBeatKeyframes`。编排按 `(startTime, trackIndex, clipIndex, clipId)` 确定性排序，支持 `all`/`beat`/`manual` 标记过滤、步幅、播放头/首片段锚点、下一标记定长、音频源时长上限与容差量化；音频片段的定长结果严格不超过 `sourceDuration - sourceInMs`，即使剩余源时长小于时间轴最小时长也保持该上限。关键帧量化只移动非基态帧并接入标记类型筛选，节拍脉冲/交替摇摆/步进生成器限制在片段窗口内并受 `MAX_BEAT_IMPULSE_MARKERS = 256` 保护；脉冲在相邻标记过近时按间距确定性压缩 attack/release，避免脉冲区间重叠。`opacity`、`scale`、`fov` 生成值始终经过边界钳制。`MarkerBeatPopover.vue` 提供属性、phase、pattern、attack/release、easing 与命中数预览；`TimelineToolbar.vue` 捕获音频解码失败并显示非阻塞状态。Store 层经 `arrangeClipsToMarkers`、`quantizeClipsToMarkers`、`quantizeKeyframesToMarkers` 与 `generateMarkerBeatKeyframes` 复用锁轨门控、单次同步变更和现有历史/自动保存链路。

### 3. 音频瞬态节拍检测

当前层级有音频轨道时，`TimelineToolbar.vue` 显示波形视图选择器。`TimelinePanel.vue` 用 `useStorage` 在 `localStorage` 的 `danmakucut:waveform-view` 记忆 `frequency`（默认）、`classic` 或 `spectrogram`，非法值回退到 `frequency`。偏好不进入工程、选区、撤销或自动保存；三种视图的采样和失效见[编辑器状态与音频](editor-state-audio.md)。

`src/core/audioBeats.ts` 的 `computeRmsEnvelope` 与 `detectAudioBeatsFromEnvelope` 使用对数能量通量、局部均值/标准差阈值和最小间隔峰值拾取，在 `[sourceInMs, sourceInMs + clipDurationMs)` 音源窗口内检测并映射到根时间轴，结果量化到 `0.1ms` 且受 `MAX_AUDIO_BEAT_MARKERS = 512` 限制；`src/utils/audio/audio-beats.ts` 仅负责从 `AudioBuffer` 提取多声道 PCM，`useTimelineStore.detectBeatMarkersFromClip` 通过 `mergeBeatMarkers` 追加检测结果并保留手动标记，工具栏与音频片段右键菜单共用该入口。

### 4. 非破坏性裁剪、同轨涟漪删除与拆分

- **音频对轨**：`src/stores/timeline.ts` 的 `updateAudioClipTiming`、`slipAudioClipSource`、`resetAudioClipTrim` 经 `resolveAudioTrimMeta` 取得源时长，拒绝缺失时长、非法数值、锁定轨道或锁定祖先。`src/core/audioScrub.ts` 以 0.1 ms 量化：起点非负，单独修改时长保留源入点，最短一帧（源尾余量不足一帧时以余量为限），源入点和时长合计不超过全长。滑移只改源入点，保留切换帧率前已有的短窗口；对齐只移起点，重置保留起点、恢复完整音源。移动后按起点排序，每次有效提交重算时长并支持一次撤销/重做。
- **滑移预览**：`AudioClipProperties.vue` 的输入框和滑条共享草稿，rAF 写入 `src/stores/timeline/preview.ts` 的 `slipPreview`，仅供 `TimelinePanel.vue` 传递波形源偏移。确认输入或滑条提交时写入 `sourceInMs`，取消、切换片段和卸载清除草稿。锁定时同时禁用音量、静音和对轨控件。临时值不进入 `clip.params`、历史与自动保存，工程仍使用原有三个时间字段。
- **右边缘裁剪**：`applyClipUpdates` 更新 `duration` 时保留窗口外关键帧不删除（拉回即可无损恢复），仅 `clip.effects` 经 `sliceEffects(effects, 0, duration)` 裁掉超界区间。
- **左边缘裁剪**：`trimClip` 将 `baseKeyframeTimeMs` 与全部 `keyframes[].timeMs` 平移 `-deltaStart` 使关键帧锚定绝对时间原位（`baseKeyframeTimeMs === 0` 时自动删键）；音频片段则统一同步推进 `sourceInMs` 并受音频源文件时长与 `0` 起点约束（`useTimelineInteractions` 拖拽裁剪与播放头裁剪共用）。
- **Alt 变速伸缩**：`useTimelineInteractions.startResizeClip` 在非音频片段边缘拖拽按住 `Alt` 时只更新本地预览，`computeRateStretchClipPlan` 以拖拽边为锚点按比例映射片段起点、时长、`baseKeyframeTimeMs`、全部关键帧与特效区间，松手由 `rateStretchClip` 一次性提交；音频、分组、非法边界和锁定轨道继续走原裁剪或拒绝写入。
- **播放头快捷裁剪（`Alt+[` / `Alt+]`）**：`computeTrimClipToPlayhead` 校验播放头严格落在 `(startTime, startTime + duration)` 内且裁剪后时长 `>= getMinClipDurationMs(fps)`；首期限定于非 `group` 片段，Store 层经 `trimSelectedClipsStartToPlayhead` / `trimSelectedClipsEndToPlayhead` 与右键菜单（`timeline-clip`、`timeline-camera-clip`、`timeline-audio-clip`）对单/多选未锁定片段按单步撤销执行，边界外或锁定轨/锁定组作用域静默忽略不生成空历史记录。
- **同轨涟漪删除（`Shift+Delete` / `Shift+Backspace`）**：`computeSameTrackRippleDeletePlan` 按各自轨道（含 `group` 与未锁定摄像机子轨，跳过锁定轨及父轨锁定的子轨）移除选中片段，并将同轨后序片段按非负无重叠边界左移闭合空隙（保留未删区间相对间距、不跨轨联动）；Store 层 `rippleRemoveSelectedClips` 同步复用 `cleanupRemovedClipReferences` 级联清理悬空 `parentClipId` 与摄像机目标并在无剩余子片段时清理空子轨，整次操作单步撤销可完整还原。
- **片段拆分**：`splitClipAnimation` 通常在切点求值写入右段 `overrides`（不修改共享 `resource`）。若 `baseKeyframeTimeMs` 仍落在右段，文本、按钮和路径保留原基态与深度，切点及之前有动画帧时用局部零帧承接切点值；单纯向左延长的保持段不新增零帧。前后端点由含隐式基帧的 `getKeyframeTimelinePoints` 决定，不借用基帧之后的缓动。
- 切点补帧、右段稀疏帧补全和 `steps(...)` 展开仅在原关键帧显式写过 `color` 时保留宿主颜色通道。静态基色留在资源或 `overrides`，避免拆分后与[渐变特效](effects-engine.md)争用；显式颜色动画与动态颜色特效的编译冲突仍会被拦截。
- 按需在左段末尾补关键帧保斜率，遇到切点落在三次贝塞尔缓动段中间时经 `splitEasingAtTime`（De Casteljau 细分）拆分为左右两段 `cubic-bezier(...)`，遇到切点落在 `steps(...)` 阶梯缓动段中间时按 `getStepsJumpTimesMs` 将左右两半精确展开为离散 `interpolation: "step"` 关键帧，并平移右段关键帧与 `baseKeyframeTimeMs`。`splitTimelineClipParts` 先在内存中生成左右段，`useTimelineStore.splitClips` 只有在所有计划成功后才替换轨道数组，批量操作一次重算时长并将 `parentClipId`、`targetClipIds`、`inheritedTargets` 对同批右段做 ID 映射，锁定或无效片段只跳过。Store 层同步更新音频 `sourceInMs`、摄像机引用与特效切片，失败经 `useAppDialogStore` 呈现应用内提示；拆分、变速伸缩和跨片段关键帧事务都由 `useProjectHistory` 作为单步可撤销/重做快照。

#### 跨轨波纹与播放头前后全选

- `src/core/timelineTimeRipple.ts` 的 `planInsertBlankTime`、`planExtractWorkArea` 接收根轨道树和可选的 `groupPath`，仅在目标层级按局部时刻编辑片段，包含折叠的摄像机子轨。预计算复用未变的轨道和片段，跨组引用和祖先时长随计划一起更新。`useTimelineStore.insertBlankTimeAtPlayhead(deltaMs, options)` 和 `extractWorkArea()` 一次替换 `rootTracks`。父锁传递到子轨；`effectScopeLocked` 阻止整个操作。返回 `applied`、`reason`、`skippedLockedTracks` 与 `protectedGroups`，由 `TimelinePanel.vue` 给出非阻塞反馈。仅删除本次清空的摄像机子轨，空主轨沿用 `clearTrackTypeIfEmpty`。
- 工具栏「编辑」与时间标尺、工作区右键共用 `timelineTimeItems`。`InsertBlankDialog.vue` 经 `parseStartTimeInput` 解析正时长。默认 `keep` 仅移动起点不早于播放头的片段；`split` 将跨越播放头的非分组片段拆开并右移后半段。工作区已设置且不早于播放头的端点随之移动，按新时长归一化；没有片段、标记或有效端点变化时返回 `empty`，不创建历史。`shiftMarkers` 默认开启，可单独关闭标记顺移。标记先按编辑前的 `activeMarkerScope`（含组首尾）过滤，再转换为局部时刻判断，写回 `rootMarkers` 并排序。
- 提取使用解析后的 `[startMs, endMs)`，整段删除区间内片段、分组与标记，出点起整体左移。零时长空组按起点归属，在入点删除、在出点移动。仅跨入点时 `applyClipUpdates` 非破坏裁右端；仅跨出点时保留右段与原 ID；横跨两端时从原动画分别取左段和右段。插空拆分和提取都复用 `splitTimelineClipParts`，保持贝塞尔、阶梯、摄像机、特效与音频源入点语义。跨界组不截断，整组移动不改内部时间。所有切点按 0.1 ms 量化。
- 右段 ID 确定后，`resolveRippleReferences` 按编辑后的根时间遍历全树，累加整组移动后的偏移。同拆左右段分别引用同侧；子片段起点落入右父段时更新 `parentClipId`。未同拆的摄像机按半开区间判断，覆盖两侧则为 `targetClipIds` 和 `inheritedTargets.clipIds` 追加右目标，只覆盖右侧则替换，未触及右侧不变。未拆的子片段只有一个父级，横跨两段时保留原绑定，不切开受保护的组。
- 提取删除的组递归收集资源片段 ID，在上述遍历中按 `cleanupRemovedClipReferences` 的语义清除悬空引用，不在响应式树上逐项写入。若实际需要改写锁定引用（含祖先锁），`LockedRippleReferenceError` 映射为 `references`，整笔拒绝；不相关的锁轨仍仅跳过。切片失败、缺少拆分所需母版或音频源窗口无效时也不提交。提取完成后清空工作区并定位至入点。波纹操作的单步历史边界见[编辑器状态与音频](editor-state-audio.md)。不新增工程字段。
- `selectClipsRelativeToPlayhead` 仅访问当前层未锁定主轨与已展开且未锁定的子轨。向右取结束严格晚于播放头（`startsOnly` 改取起点不早于播放头），向左取起点严格早于播放头。`selectClipsFromPlayhead` 重新设置选区并清除旧关键帧与特效编辑态，不生成历史。`A` / `Shift+A` 经快捷键注册表和 `isNavigationKeyReserved`，避开输入、合成、弹窗、预览栏倍速/缩放/分辨率菜单和修饰键；`Ctrl/Cmd+A` 保持原语义。回归：`pnpm test:storage` 中的 `tests/timeline-trim-ripple.test.ts` 与 `pnpm test:e2e:web timeline-ripple.spec.ts`。

### 路径片段替换

进入分组后，`isTrackLocked` 和 `TimelinePanel.vue` 的 `trackLockMap` 同时检查 `effectScopeLocked`，使嵌套分组的主轨与摄像机子轨继承祖先锁。路径片段替换后，属性栏、画布节点编辑和 `updateClip` 继续遵守同一锁定状态，不能绕过简化、合并或拆分入口直接改写路径。

`src/stores/timeline/pathEditing.ts` 的 `createTimelinePathEditing` 仅操作当前作用域的弹幕主轨，受本轨和祖先分组锁保护。`mergeSelectedPathClips` 要求至少两个独立的 2D 路径片段，按选择顺序取首项作为样式、轨道、时段、层级、动画与特效来源。`splitPathClipSubpaths` 在原轨放第一段，其余段插入紧邻新轨，保留轨道可见性、独奏状态与片段启用态；父文本测量不可用时返回 `parent`。两者均保留原素材，在首项素材箱新建独立资产，使用 `cloneClip` 重建片段、关键帧、特效 ID，按基点差只平移关键帧中显式存在的 `x`、`y`。失败不写入，成功同步替换并选中新片段。

合并清理被移除片段的父级和摄像机引用。拆分时将显式目标和继承目标扩展到全部部件，原轨摄像机对相邻新轨的部件通过 `inheritedTargets` 继续生效。`cleanupRemovedClipReferences` 在根轨道树递归清理旧 ID。撤销重做仍走工程快照，使用 V7 既有字段。验证：`node --import tsx --test tests/svg-path.test.ts`。

### 5. 文本拆分与片段启用态

- **文本锚点事务**：`useTimelineStore.updateTextClipsAnchor` 仅处理当前层级未锁定的文本实例，检查 `effectScopeLocked` 与 `isTrackLocked`，跳过重复 ID、非文本与未选中的共享实例。保持位置时先按当前时刻（片段外取临近端点）的尺寸、缩放和旋转计算每个实例的补偿，再同步写入 `overrides` 与所有显式位置关键帧，包括裁剪窗口外的帧。只平移已有的关键帧轴，保留时间、缓动、其他属性、选区与基态时间；无论是否自动打帧均不插帧。固定尺寸和变换下整条轨迹原位，尺寸或变换随时间变化时以当前帧为准，其余位置帧应用同一位移。关闭保持位置时仅修改锚点。批量操作共用一次历史快照，工程版本仍为 7。

- **文本拆分**：`src/core/textSplit.ts`（`planTextSplitLayout`）只负责按字或按行拆分文本、测量单位宽度、应用锚点与旋转并返回百分比坐标。`src/utils/textMeasure.ts`（`createTextMeasure`）在浏览器 Canvas 可用时测量字体，测试与无 DOM 环境使用确定性回退值。
- **拆分编排**：`src/stores/timeline.ts`（`splitTextClipToGroup`）读取资源与片段覆盖值，按 `staggerMs` 创建独立文本资源、子轨道和分组。默认替换源片段，关闭替换时在同层新建轨道。动画关键帧、特效和三维标记按 `inheritAnimation` 控制深拷贝，任何中途失败都会删除已创建资源并恢复原片段。
- **片段启用态**：`src/types/timeline.ts`（`TimelineClipBase.disabled`）以可选布尔字段保存非破坏性禁用状态，缺省和 `false` 都表示启用。`src/stores/timeline.ts`（`setClipsDisabled`、`toggleClipsDisabled`）批量更新时跳过锁定轨道和锁定作用域，`Shift+E` 与 `src/config/menus.ts`（`clip.toggleDisabled`）共用同一入口。
- **渲染与编译隔离**：`src/core/timelineGroups.ts`（`flattenTimelineClips`）、`src/core/compiler.ts`（`collectSelectedExportClips`）、`src/core/camera.ts`（`buildCameraSceneContext`）、`src/utils/audio/audio-playback.ts`（`scheduleAudioPlayback`）、`src/components/editor/PreviewPanel.vue` 和 `src/components/editor/preview/CameraScene.vue` 均跳过 `disabled === true` 的片段。禁用只影响预览、摄像机、音频与 BAS 编译，不删除片段、资源、关键帧或工程结构。
- **父片段诊断**：`src/core/timelineTracks.ts`（`diagnoseParentClipLink`）将隐藏或禁用的父片段分别报告为 `parentHidden` / `parentDisabled` 错误，避免子片段看似时间范围正确却无法在预览或导出中呈现；`src/components/editor/properties/PropertiesIdentityTab.vue` 使用三语 `properties.parentWarnings` 文案展示具体原因。
  - 属性面板继续传入根轨道树。BAS 导出体检可传入当前导出范围内可见资源片段的只读索引，复用已累加分组偏移、裁剪至工作区的全局时间。批量诊断只建一次索引，仍使用相同的 `0.05ms` 生命周期容差。缺失、隐藏或非文本父片段等编译错误仍由编译器拦截。
- **持久化校验**：`src/core/projectSchema.ts` 只接受布尔 `disabled`，读取旧工程时缺省字段保持启用。测试覆盖禁用片段的编译展平、锁定轨道批量切换和 Schema 拒绝非法值。

### 6. AE 风格抽象关键帧通道、特效通道与交互性能边界
- **抽象能力注册与可扩展边界**：所有可动画属性在各自数据源声明抽象通道归属（`src/core/danmuProperties.ts` 的 `DANMU_PROPERTY_LIST[].keyframeChannel` 与 `src/core/camera.ts` 的 `CAMERA_PROPERTY_CHANNEL_MAP`，由 `tests/agent-guards.test.ts` 守卫 100% 覆盖）；时间轴与属性面板（`PropertiesAnimationTab.vue`、`CameraClipProperties.vue` 共用 `KeyframeChannelFilterBar.vue`）均经 `ClipKeyframeAdapter` 消费抽象通道，支持文本/按钮/路径弹幕、摄像机，以及未来任何新增的可关键帧片段。
- **独立通道与快捷键**：选中可关键帧轨道/片段后，单按 `P`（位置）、`S`（缩放 / 摄像机 FOV）、`R`（旋转）、`T`（不透明度）、`E`（特效）单选展开对应通道，按住 `Shift` 可叠加展开多条通道，按 `U` 一键展开全部已设关键帧或特效的通道（再按收起）；原片段拆分快捷键调整为 AE 习惯的 `Ctrl/Cmd+Shift+D`。
- **零 Schema 变更的单通道拆分、多选平移、`Alt` 时间拉伸、跨片段批量复制粘贴、时间反转与周期重复**：`moveChannelKeyframeWithAdapter` / `moveClipChannelKeyframe` 在某时间戳同时存有多通道字段（如 `{ scale, rotateZ }` 或 `{ camX, fov }`）时，仅将拖拽通道的字段拆分到目标时刻（容差内自动并入目标帧），其余通道保持原时间戳与数值不变；关键帧多选以 `KeyframeSelectionKey`（`clipId` + `keyframeId` + `channel`）精确区分同帧不同通道，支持 `Shift/Ctrl/Cmd+Click` 和属性行矩形框选跨片段选区，`computeCrossClipKeyframeBatchMovePlan` 使用同一绝对时间增量同步平移，`computeCrossClipKeyframeStretchPlan` 使用绝对边界锚点同步拉伸，`Delete/Backspace` 与属性面板按钮跨片段批量剥离，缓动/插值批量更新复用 `applyBatchKeyframesEasing`；切换片段自动重置，基态帧不参与改写。单片段经 `computeKeyframeBatchMovePlan` 整体平移，按住 `Alt` 拖拽边界帧经 `computeKeyframeStretchPlan` 以对端边界为锚点等比缩放（保留窗口外关键帧与 `baseKeyframeTimeMs`，不隐式裁到 `[0, duration]`），`extractClipKeyframeClipboardEntries` + `pasteClipKeyframeClipboardEntries` 单目标跨时刻/跨片段批量粘贴（自动过滤不兼容属性；针对共享分段时间线，若未选连续通道与贴入段均为线性则采样粘贴前中间值确保求值不变，若存在非 `linear` / `step` 缓动冲突则整批原子中止并告警）、`reverseClipKeyframes` 按 `[tMin, tMax]` 镜像时间与属性快照并经 `reverseEasing`（`[1 - x2, 1 - y2, 1 - x1, 1 - y1]` 与 `steps(n, start) <-> steps(n, end)`）对称反转过渡段缓动，以及 `repeatClipKeyframes`（覆盖弹幕与 3D 摄像机，在未显式多选子区间时自动纳入 `BASE_KEYFRAME_ID` 作为周期锚点，支持指定次数或按整数 `0.1ms` 精度 `floor((clipDuration - tEnd) / cycleDuration)` 填满片段末尾，上限 `MAX_REPEAT_KEYFRAME_CYCLES = 256`；`ping-pong` 奇偶周期经 `reverseEasing` 对称反转序列与缓动，`loop` 在端点不一致时于 `roundKeyframeTime(cycleStart + 0.1)` 插入 `interpolation: "step"` 复位帧，自动覆写目标重复区间内已选通道旧帧并以 `toleranceMs: 0` 复用 `pasteClipKeyframeClipboardEntries` 保护未选通道与区间外关键帧）。
- **左右行高严格对齐与游标层级**：`src/components/editor/timeline/TimelineTrackHeaders.vue` 与 `src/components/editor/TimelinePanel.vue` 均消费同一组 `getTrackExpandedChannels(track.id)`，按每通道固定 `32px`（`h-8`）渲染左侧 `< ◆ >` 关键帧控制条与右侧关键帧/特效行；关键帧菱形与特效条置于内容游标线之上，确保与游标重合时仍可直接点击拖拽。
- **自适应胶片条与双入口单选特效时间条**：轨道高度超过 `CLIP_FILMSTRIP_HEIGHT_THRESHOLD`（`56px`）时展开胶片条与 `[data-effect-rail]`（`TimelineClipFilmstrip.vue` 按可见瓦片 `layoutKey` 去重水平平移重绘，并仅在片段含 3D 内容时订阅摄像机子轨道变更）；同时按 `E` 或通过轨道头 / 特效子轨头 `FX` 菜单可在任意轨高（含默认紧凑轨高）下展开 `[data-timeline-channel="effects"]`。两处统一经 `useTimelineStore.getVisibleClipEffects`（`resolveVisibleClipEffects`）在每条轨道内**严格单选渲染单个激活特效区间（绝不重叠多个特效条）**：新挂载特效或加载多特效工程时默认优先展示最后添加的特效（`effects[effects.length - 1]`），在轨道 `FX`「片段特效」菜单或右侧属性面板 `EffectProperties.vue` 中点击/聚焦任意动态或静态特效即同步切换为当前显示项，删除激活项后自动回退至剩余最后添加项；工程含特效时在 `TimelinePanel.vue` 自动调用 `loadEffects()` 显示正式插件名。
- 60fps 拖拽与音量线编辑必须经 `src/composables/useTimelineInteractions.ts`（含 `draggedKeyframeChannel` 单通道拖拽隔离、跨片段关键帧本地 `tempKeyframeTimes` 平移与 `Alt` 等比时间拉伸预览、多选未锁定片段同轨水平平移与松手后 `consumeSuppressedClipClick` 选区保留）与 `src/stores/timeline/preview.ts` 的 `previewOverlay` / 本地瞬态状态，松手后一次性提交 Store；销毁作用域时取消进行中拖拽并清理点击抑制定时器，防止 `mouseup` 漏提交。

### 7. 全屏矢量转场

- `TimelineToolbar.vue` 和 `src/config/menus.ts` 的 `timeline-bg` 打开 `ScreenTransitionDialog.vue`。右键指定目标轨道，时间锚点始终取当前层播放头。打开时暂停工程，`ScreenTransitionPreview.vue` 在弹窗内独立循环或拖动定位，按工程比例用 `sampleClipDanmusAtTime`、`drawDanmuItem` 绘制，切镜时交换两块背景色。参数改变后用 `compileTimelineToBas` 和 `computeBasCodeStats` 统计本次新增对象的可读 BAS，计入祖先分组时间偏移；预演逐帧刷新不编译、不写工程。
- `src/core/screenTransitions.ts` 的 `planScreenTransition` 计算斜切扫屏、双开合幕、交错百叶窗、故障横条与阶梯格幕。水平运动对应横条，垂直运动对应竖条；故障条高度和错峰次序由 Mulberry32 种子复现。按运动轴抵消斜边位移，外沿出血 2%，相邻条带与门缝重叠分别为 0.5% 和 0.6%。路径内部以画布宽度的百分之一为单位，`viewBox` 宽至少为 1，只设百分比宽度；超宽画布保留路径纵向精度、外框高度向外取整。
- 双门方向决定第一种颜色从哪侧进入，以及同向退场的方向。百叶窗支持单色或交替双色，其余家族可逐层配色，颜色不足时循环。故障条的最小权重保证首尾条带不会全部落入出血区域。
- 最后一层入场至第一层退场为全屏驻留区间。默认 `center-cut` 将中点对齐播放头；起点早于零时整体平移至零，返回 `startClamped` 和实际切镜时间。`from-playhead` 从播放头开始。`resolveSuggestedTransitionZIndex` 按当前作用域可见片段（含嵌套、独奏和覆盖值）最高层加 10，至少为 100；可修改起始层级。
- `buildTransitionTracks` 复用本次同几何同色的 `PathDanmu`，位移、层级和原生缓动保存在各实例。`src/stores/timeline/screenTransitions.ts` 的 `insertScreenTransition` 在确认时重新检查目标及祖先锁，目标失效、锁定或参数非法时不写入。优先把组放入可见、区间空闲的普通弹幕轨或空轨，其余情况新建弹幕轨；也可将各层展开到独立轨道。当前已有弹幕独奏时新轨加入独奏。预编译通过后同步写入 `useAssetsStore` 和当前层轨道，重算祖先时长并选中新组或全部展开片段。一次撤销同时恢复轨道和素材；工程仍为 v7，生成后修改画布宽高比需重新生成才能保证覆盖。
- `node --import tsx --test tests/screen-transitions.test.ts` 验证峰值几何覆盖、时序、锁定、母版和真实 BAS 往返，也由 `pnpm test:compiler` 执行。选中百叶窗分组并归零、去重导出时，可读版和精简版均按实际条带数量统计并发，模板声明分摊规则见[导出体检](bas-compiler-import.md)。

---

## 参考视频切点标记

- `isTimeInMarkerScope` 统一标记显示、编辑、删除、`M` 键切换和批量操作的范围检查。组首尾均可操作，空组仅含局部零点；命中容差不会让手动操作修改组外标记。`matchesMarkerTime` 与 `filterShotCuts` 容许浮点运算尾差，前者在恰好相距 0.5 ms 时去重，后者在恰好达到最小镜头间隔时保留两点。
- `src/core/timeline.ts` 用精确的小写标签 `cut`（`CUT_MARKER_LABEL`）标识镜头切点，已有同名标签也会按切点处理。`isManualMarker` 排除切点与节拍，包括手动清理、Shift 加方括号导航、标记编排过滤和属性面板计数。`mergeCutMarkers` 和 `mergeBeatMarkers` 仅替换各自作用域内的同类标记，距既有手动标记、另一类标记或已接收时刻不超过 `0.5ms` 的新点不重复写入。`removeCutMarkers` 保留其他类型及范围外的标记。
- `src/stores/timeline.ts` 的 `writeCutMarkers` 接收组内时刻，默认界面选择追加。替换与 `clearCutMarkers` 按当前组（含尾点）或工作区 `[startMs, endMs)` 操作，加组偏移转为根时刻并按 `0.1ms` 量化。空结果或全越界写入不清除旧切点。每次操作只替换一次 `rootMarkers`，沿用 V7 的 `TimelineMarker`、历史与自动保存。参考视频、帧特征与缩略图不落盘。
- `TimeRuler.vue`、`TimelinePanel.vue` 和 `TimelineToolbar.vue` 以 `primary` 区分切点，保留磁吸、方括号导航、点击跳转、Alt 点击删除和右键编辑时间。自动标记的类型不可改名或拖动。参考视频比工程长时，`rulerEndMs` 将可滚动宽度扩展至最后一个切点，`seekToMarker` 允许在根时间轴暂停时复核，`parseMarkerTime` 与 `updateMarker` 允许编辑这些切点。工程时长、播放终点、其他跳转的钳制规则不变。
- 算法和解码生命周期见[编辑器状态与音频](editor-state-audio.md)。专项检查：`node --import tsx --test tests/shot-cut-detection.test.ts tests/marker-editing.test.ts tests/beat-markers.test.ts tests/marker-choreography.test.ts`。
### 手绘路径落轨

`useTimelineStore.canDrawPath` 供钢笔、铅笔的工具栏与落轨入口共同检查。播放期间、路径节点编辑中、祖先轨锁定或所在分组被禁用时，收笔不创建任何资产或轨道。

`useTimelineStore.insertFreehandPath` 拒绝空路径和外层轨锁定的分组。优先复用当前层选中的可见、未锁定普通弹幕轨或未定类型空轨。选中音频轨、摄像机子轨、锁定或不可见轨以及无选中轨道时，新建普通弹幕轨；存在弹幕独奏时新轨加入独奏集合，以便立即看到笔迹。通过 `useDanmuStore.add` 和 `addClip` 在当前局部播放头创建一个路径素材和一个 3 秒片段，保留子帧精度并选中，失败时清理本次新增项。同步写入由工程历史合并为一步，沿用 V7 格式和嵌套分组时长重算。
### 路径关键帧的写入边界

`src/core/followPath.ts` 的 `mergeFollowPath` 按 0.1ms 时间网格合并。只有窗口内的位置及启用的朝向参与替换；命中 `baseKeyframeTimeMs` 的值写入实例 `overrides`，保留窗口外帧、其他通道原始端点、特效及共享素材。同刻多帧按原 ID 顺序给首帧加位置，保留紧随的瞬变。窗口首帧入段保留原插值方式，若在贝塞尔段内切入，则用 `sliceEasingRange` 截取前段。

若片段左侧扩展后首个显式帧位于基态之前，新增的更早路点继承该首帧保持的非路径属性。向基态过渡时，深度以 `clip.z`（缺省为 0）为终值，与 `evaluateClipZAtTime` 一致。

BAS 同一微段共用插值进度，插入位置帧会切断其他通道的动画，因此在相交处同步补采原有连续通道，非线性段分段线性逼近，阶梯按跳变前后补点；文字、字号等瞬时字段仍只在原时刻出现。固定段数指生成的路径段数，保留既有通道时最终时间点数可增加。超过 20 圈、1024 段自适应采样、窗口内相交阶梯缓动累计超过 1024 阶或精度不足时阻止应用。覆盖测试：`tests/follow-path.test.ts`。
### 7. 缩略导览、颜色标签与轨道密度

- `src/core/timelineMinimap.ts` 负责视口几何。`TimelinePanel.vue` 与 `TimelineMinimap.vue` 共用当前层级时长加右侧 10 秒操作余量，空工程为零。滑窗宽度最低 20 个 CSS 像素（槽宽不足时占满），平移以剩余行程比例换算；点击用真实时间居中。缩放始终从按下时的实际可视时间跨度、对侧时间和累计位移求解，受内容边界与倍率上下限约束。拖动不累加取整误差，最终滚动精度由浏览器决定。
- `collectMinimapOverviewItems` 按当前层级遍历可见主轨和摄像机子轨，折叠的子轨仍参与，分组仅画自身。按资源类型或标签着色，禁用片段降低不透明度。手动标记、节拍、工作区 `[startMs, endMs)` 和播放头均使用当前层级时间。单个 Canvas 按设备像素比绘制，布局、主题或数据改变才更新矩形缓存。播放头刷新和拖动各用 `requestAnimationFrame` 合帧，松手同步取末次指针，取消恢复原视口。双击与 `Shift+Z` 复用 `zoomToFit` 的适配计算。
- `src/core/timelineLabels.ts` 提供 `TIMELINE_LABEL_COLORS` 和可见轨道判定。片段显式 `labelColor` 优先，未设置时继承所在轨道，两者都未设置时沿用类型色。轨道头 3px 色条标识轨色，片段 2px 左边框标识覆盖。清除片段色恢复继承。主轨、摄像机子轨、弹幕、分组、摄像机、音频的右键色带共用 `resolveLabelMenu`；多选只写可编辑片段。`selectClipsByLabelColor` 匹配当前层级同一生效标签，跳过隐藏及被视觉独奏排除的轨道和其子轨，允许只读选中锁定片段。无标签时禁止按类型色批选。拆分和克隆保留显式色，换轨后无显式色的片段继承新轨道。
- 头部列下方提供 36、40、76px 轨高和收起全部属性通道；后者复用 `setTrackExpandedChannels`。`TimelineTrackResizeHandle.vue` 在左右两列共用指针捕获，拖动时按住 Shift 统一当前层级主轨和子轨的高度，预览只写本地草稿。松手提交，取消或丢失捕获丢弃草稿。36–160px 的高度由两列共用，胶片条阈值仍为 56px。偏好与标签的存储边界见 [工程存储](project-storage.md)。
## 键盘按帧推移

`src/components/editor/TimelinePanel.vue` 在有选区时将 Alt + 左右方向键交给 `useTimelineStore.nudgeSelectionByFrames`，Shift 将步长从 1 帧切换为 10 帧。`src/core/timelineTracks.ts` 的 `computeFrameNudgeDelta` 按工程 fps 把步长绝对值量化到 0.1ms 后恢复符号，不受缩放和磁吸影响。

- 非基态关键帧优先。`src/core/keyframeChannels.ts` 的 `computeKeyframeNudgePlan` 复用单片段或跨片段批量移动计划，整批受绝对时间左界约束；恰好撞上基态时整体向原位回退至最近可用的 0.1ms 刻度。仅在时间完全相同处合并，不吸附邻帧。单帧未指定通道时移动其全部通道，指定通道时其他属性留在原时刻。沿用拖动的关键帧选区重映射。
- 否则按未锁定片段的最早起点经 `resolveBatchClipDragDelta` 统一钳制到 0ms，再用 `shiftClipsStartTime` 移动资源、音频、摄像机或分组。轨道锁、摄像机父轨锁和分组作用域锁均生效。锁定关键帧不会触发片段移动。合批规则见 [编辑器状态与音频](editor-state-audio.md)。

## 场景大纲与当前帧图层栈

`src/components/editor/outliner/SceneOutlinerPanel.vue` 挂在资源栏。大纲、关系、图层共享 `src/core/sceneOutliner.ts` 的 `buildSceneHierarchyTree` 索引。筛选、折叠、插入线和播放采样时刻只属于当前面板，不进入工程、自动保存或历史。

- **大纲**从 `rootTracks` 递归收集所有主轨、摄像机子轨、分组和片段。时间范围使用根时刻，锁定态包含父轨和祖先组。单击片段调用 `locateAndSelectClip`，在目标组换算局部时间；当前根时刻不在目标区间时跳到起点。同组支持 Ctrl/Cmd 多选。双击分组进入该组，右键待导航收起旧菜单后再打开对应的时间轴菜单。`toggleTrackVisibility` 可传入分组路径，省略时仍操作当前分组。
- **关系**按 `parentClipId` 连树。`diagnoseParentClipLink` 复用预建的片段与素材索引，保留孤儿、父级类型错误、隐藏、禁用及两端越界的诊断。`buildSceneRelationsView` 对每个有效 3D 根片段，在片段起点和区间内的各候选镜头边界调用 `resolveActiveCameraEntry`，以半开区间计算实际命中并按镜头去重。分组穿透、继承目标和优先级由 `buildCameraSceneContext` 决定；完全被覆盖的镜头保留空列表。
- **图层**使用 `activeGroupOffsetMs + currentTime`，即使进入分组仍展示根工程。`buildActiveLayerStack` 过滤隐藏、未独奏、禁用和 `[start, end)` 以外的弹幕，按原始 DOM 顺序输入 `sortCanvasOverlayItems`，反转后顶层在上。透明度按关键帧、特效、镜头和父链求值；有效值不超过 1% 或父级离场时仍可定位。`PreviewPanel.vue` 发布连续播放时钟使用 `setCurrentTime(time, "clock")`；播放中只在显式定位时递增 `playbackSeekRevision`，面板停止订阅每帧时间，暂停、步进和跳转会更新投影。
- **拖拽**由 `useSceneLayerDrag` 按动画帧更新插入线和边缘滚动。`planSceneLayerDrop` 根据锚点换算完整活动同级中的目标位置，过滤搜索结果不改变排序依据。`computeLayerZIndexMoveChanges` 的下标从底部的 0 起算，表示移动后的最终位置。优先只改目标；拥挤时比较上推、下压及保留原值的方案，禁止改锁定项。跨父级或无解时拒绝放置。松手后 `moveSceneLayer` 重新核验当前文档、时刻与锁，一次同步写入所有相关 `clip.overrides.zIndex`，单步撤销。播放时禁用拖拽；Esc、失焦或取消手势会丢弃插入线。

## Verification

```sh
node --import tsx --test tests/canvas-nudge.test.ts
node --import tsx --test tests/canvas-zorder.test.ts
pnpm test:e2e:web scene-outliner.spec.ts
node --import tsx --test tests/timeline-store.test.ts tests/timeline-trim-ripple.test.ts tests/keyframe-channels.test.ts tests/filmstrip.test.ts tests/clip-instances.test.ts tests/timeline-zoom-follow.test.ts tests/batch-clip-properties.test.ts
node --import tsx --test tests/timeline-minimap.test.ts tests/project-schema.test.ts
pnpm test:e2e:web timeline-minimap.spec.ts timeline-zoom-fit-follow.spec.ts
pnpm test:storage
pnpm test:architecture
pnpm type-check
```
