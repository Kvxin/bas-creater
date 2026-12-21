# 时间轴领域模型（轨道树、分组、帧率与胶片条）

## 职责与边界（Source of Truth）

时间轴的纯数据结构运算全部下沉在 `src/core/`，Store 与交互 Composables 负责状态编排与 UI 瞬态反馈。

| 能力 | 唯一事实源（文件与符号） | 说明 |
| --- | --- | --- |
| **类型与判别联合** | `src/types/timeline.ts`（`TimelineTrack`、`TimelineSubTrack`、`TimelineClip`、`TimelineResourceClip`、`TimelineGroupClip`、`TimelineCameraClip`、`TimelineMarker`、`TimelineTimeDisplayMode`、`PropertyKeyframeChannelId`、`KeyframeChannelId`、`KeyframeSelectionKey`） | 三种片段通过 `kind` 与 `never` 字段在编译期互斥，运行时由 `src/core/projectSchema.ts` 镜像校验 |
| **帧率、时间码跳转、标尺、缩放适配、播放跟随、工作区、节拍标记与磁吸** | `src/core/timeline.ts`（`roundTimelineMs`、`roundTimelineZoom`、`clampTimelineFps`、`getFrameDurationMs`、`getMinClipDurationMs`、`getKeyframeToleranceMs`、`formatFrameTimecode`、`parseTimelineJumpInput`、`stepFrameTimeMs`、`getRulerTicks`、`computeFitTimelineZoom`、`resolvePlayheadFollowScrollLeft`、`isHorizontalTimelineWheelGesture`、`collectTimelineSnapCandidates`、`resolveTimelineSnap`、`resolveBatchClipDragDelta`、`normalizeMarqueeRect`、`findMarqueeHitClipIds`、`normalizeWorkArea`、`setWorkAreaInPoint`、`setWorkAreaOutPoint`、`resolveWorkAreaRange`、`resolvePlaybackLoopBounds`、`isTimeWithinPlaybackLoop`、`getPlaybackLoopEpsilonMs`、`clampBeatBpm`、`computeTapTempo`、`generateBeatMarkerTimes`、`mergeBeatMarkers`、`removeBeatMarkers`、`isBeatMarker`） | 全链路时间量化精度 `0.1ms`，对齐 BAS 编译器 `toFixed(4)` 秒；支持 `MIN_TIMELINE_ZOOM = 0.1` 小数倍率与长工程粗粒度标尺；工作区采用左闭右开 `[入点, 出点)` 语义并自动交换反序及钳制最小跨度；含节拍标记批量生成（安全上限 `MAX_GENERATED_BEAT_MARKERS = 512`）、Tap Tempo 测速与空白区矩形框选命中判定 |
| **抽象关键帧通道与片段适配器** | `src/core/keyframeChannels.ts`（`KEYFRAME_CHANNEL_SPECS`、`ClipKeyframeAdapter`、`CLIP_KEYFRAME_ADAPTERS`、`getClipKeyframeAdapter`、`isClipKeyframeable`、`getSupportedChannelsForClip`、`getSupportedChannelsForTrack`、`getChannelLabelKeyForTrack`、`moveChannelKeyframeWithAdapter`、`removeChannelKeyframeWithAdapter`、`moveClipChannelKeyframe`、`removeClipChannelKeyframe`、`computeKeyframeBatchMovePlan`、`computeKeyframeStretchPlan`、`applyBatchChannelKeyframesWithAdapter`、`batchRemoveChannelKeyframesWithAdapter`、`computeClipKeyframeBatchMovePlan`、`computeClipKeyframeStretchPlan`、`applyBatchClipChannelKeyframes`、`batchRemoveClipChannelKeyframes`、`extractClipKeyframeClipboardEntries`、`pasteClipKeyframeClipboardEntries`、`canReverseClipKeyframes`、`reverseClipKeyframes`、`snapshotChannelPropertiesAtTime`、`findAdjacentChannelKeyframe`、`formatChannelKeyframeSummary`）、`src/utils/keyframeChannelUi.ts`、`src/components/editor/properties/KeyframeChannelFilterBar.vue` | 面向所有可入轨对象的抽象关键帧能力层：资源属性归属由 `src/core/danmuProperties.ts`（`DANMU_PROPERTY_CHANNEL_MAP`）自动派生，摄像机由 `src/core/camera.ts`（`CAMERA_PROPERTY_CHANNEL_MAP`）声明，支持全套 AE 通道与单通道拆分/删除/多选平移/时间拉伸、跨时刻/跨类型批量复制粘贴（自动采样保持未选线性通道中间值、缓动冲突整批原子中止）与一键时间反转（`Reverse Keyframes`）能力 |
| **轨道树、子轨道、裁剪、父子诊断与克隆** | `src/core/timelineTracks.ts`（`areSubTracksExpanded`、`getVisibleTrackLanes`、`isTrackEmpty`、`clearTrackTypeIfEmpty`、`hasSoloAudioTrack`、`isAudioTrackAudible`、`canMoveTrackInList`、`moveTrackInList`、`canTrackHoldClip`、`applyClipUpdates`、`collectResourceClipIdsFromClip`、`collectResourceClipIdsFromTrack`、`diagnoseParentClipLink`、`collectParentClipCandidates`、`buildParentClipLabelMap`、`cloneClipsWithRemap`、`cloneClip`、`computeAlignClipsToPlayhead`、`computeStaggerClipStarts`） | 负责主/子轨道展开、类型隔离、音频独奏可听性、同层轨道重排、非破坏性裁剪、批量时序编排（对齐播放头/错帧顺排）、级联引用收集、跨嵌套分组的父子全局生命周期/可见性诊断与单/多片段深拷贝 ID/引用重映射 |
| **画布多选对齐与等距分布** | `src/core/canvasAlign.ts`（`CanvasAlignAction`、`CanvasBoundsItem`、`CanvasPositionDelta`、`isCanvasDistributeAction`、`getMinCanvasAlignItems`、`computeCanvasAlignment`）、`src/components/editor/PropertiesPanel.vue` | 纯函数计算 6 项视觉包围盒对齐（`>= 2` 项）与 2 项首尾固定等间隙分布（`>= 3` 项），经 `TransformControls` 与 `PreviewPanel.handleTransformCommit` 同步批量写入实现单步撤销，兼容 `anchorX/Y`、`scale`、`rotateZ`、`autoKeyframe` 与 3D 摄像机 |
| **多选批量属性与上下文绑定** | `src/core/batchClipProperties.ts`（`COMMON_BATCH_TRANSFORM_FIELDS`、`BATCH_STYLE_FIELDS_BY_TYPE`、`SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE`、`resolveBoundResourceClip`、`resolveBatchEditableTargets`、`summarizeBatchClipFields`、`filterCompatibleBatchOverrides`）、`src/components/editor/properties/BatchClipProperties.vue` | 分离未锁定可编辑弹幕片段与锁定/音频/分组/摄像机片段，按同类型或混选汇总一致/混合值，并隔离属性面板与无关时间轴片段的上下文绑定 |
| **分组遍历与展平** | `src/core/timelineGroups.ts`（`createTimelineId`、`getTimelineDuration`、`updateGroupDurations`、`visitTimelineClips`、`visitTimelineClipEntries`、`countResourceReferences`、`flattenTimelineClips`、`findClipGroupPath`、`getTrackLanes`） | 后序重算嵌套分组时长；`visitTimelineClips` / `visitTimelineClipEntries` / `countResourceReferences` 遍历含隐藏轨在内的全部实例与嵌套锁态；`flattenTimelineClips` 仅展平 `visible` 轨道并跳过 `camera`；`findClipGroupPath` 支撑跨嵌套分组定位片段 |
| **片段拆分** | `src/core/splitClip.ts`（`splitClipAnimation`）、`src/utils/splitAction.ts` | 无损切分资源片段关键帧与偏移，不污染共享资源 |
| **自适应胶片条** | `src/core/filmstrip.ts`（`CLIP_FILMSTRIP_HEIGHT_THRESHOLD`、`isClipFilmstripExpanded`、`computeFilmstripLayout`、`sampleClipDanmusAtTime`）、`src/utils/danmuFilmstripRenderer.ts`（`renderFilmstripCanvas`） | 仅渲染视口交集瓦片；采样异常安全降级为默认值 |

---

## 核心不变量与状态流转

### 1. 轨道树、子轨道与分组约束
- **普通轨道与子轨道**：普通轨道 `type` 为 `undefined | "danmu" | "audio"`；只有非音频普通轨道可挂 `subTracks`（目前仅 `kind: "camera"`），子轨道不可再嵌套子轨道。
- **轨道重排（`moveTrack` / `moveTrackBy`）**：支持在当前层级（根时间轴或已进入的分组内部）通过 `track-header` 右键「上移轨道 / 下移轨道」或 `TimelineTrackHeaders.vue` 本地 `requestAnimationFrame` 合帧拖拽重排普通轨道顺序；重排时普通轨道连同其 `subTracks` 一并移动（不允许将子轨道拖离父轨道），保持 `selectedTrackId`、`expandedTrackChannels` 与选区不变并单步入历史栈；由于 `buildCameraSceneContext` 按轨道索引升序作最后 tie-break，重排后自动触发预览重编译对齐摄像机优先级。
- **音频轨道独奏（Solo）**：`TimelineTrack.solo?: boolean` 作为可选布尔字段写入 `.basproj`（兼容既有 `PROJECT_VERSION = 7` 工程，子轨道禁止设置 `solo`），通过 `toggleTrackSolo` 切换；同一层级存在任意 `solo === true` 的音频轨道时，由 `isAudioTrackAudible` 统一判定仅 `solo && !muted` 的音频轨出声，同时驱动 `scheduleAudioPlayback` 播放调度、`TimelinePanel.vue` 波形增益归零以及 `AudioClipProperties.vue` 静音状态提示。当音轨被清空恢复为空轨道时自动清除 `solo`。
- **轨道锁定与继承语义**：`TimelineTrack.locked` 与 `TimelineSubTrack.locked` 均写入 `.basproj`（`PROJECT_VERSION = 7`），可经 `useTimelineStore.toggleTrackLock`、轨道头锁定按钮及 `track-header`/`subtrack-header` 右键菜单切换。`isTrackLocked(trackId)` 对子轨道同时继承父轨道锁定态；锁定后允许时间轴与画布只读选中及 `seekAdjacentChannelKeyframe` 定位关键帧，禁止时间轴与预览画布（`TransformControls.vue`）上的片段拖拽/缩放/旋转/锚点/双击文案编辑/裁剪/拆分/删改、音频音量线/静音变更、特效增删改以及全部关键帧/单通道关键帧写入（`addClipKeyframe`、`upsertClipKeyframeAtTime`、`updateClipKeyframe`、`removeClipKeyframe`、`moveChannelKeyframe`、`removeChannelKeyframe`、`applyBatchKeyframeTargets`、`moveSelectedKeyframes`、`stretchSelectedKeyframes`、`removeSelectedKeyframes`、`reverseSelectedKeyframes`、`toggleChannelKeyframeAtTime`）。
- **空轨道判定**：`isTrackEmpty` 要求 `clips.length === 0 && !subTracks?.length`。挂有子轨道的普通轨道即使无主片段仍保持弹幕轨道身份，不可转为音频轨道；`clearTrackTypeIfEmpty` 仅在彻底为空时重置 `type`。
- **类型隔离**：`canTrackHoldClip` 强制 `camera` 片段仅进 `kind === "camera"` 子轨道，`resource`/`group` 仅进普通轨道；**嵌套分组内部严禁音频轨道与音频片段**（`src/core/projectSchema.ts` 与 `src/stores/timeline/groups.ts` 双重拦截）。
- **克隆重映射**：`cloneClipsWithRemap` / `cloneClip` 重生成全部 `clip`/`track`/`kf`/`ckf`/`fx` ID，并跨同批次全部片段二次遍历按共享映射表修正 `parentClipId`、`targetClipIds` 和 `inheritedTargets`。
- **剪贴板、框选与快捷键**：`TimelinePanel.vue` 在严格避开可编辑控件与弹窗的前提下提供空白区矩形框选（`> 4px` 拖拽激活 `requestAnimationFrame` 合帧命中判定，按住 `Shift`/`Ctrl`/`Cmd` 叠加选区并抑制松手紧随 `click`，普通单击仍定位播放头并清空选区）、`Ctrl/Cmd+A`（全选当前作用域 `trackLanes` 全部片段）、`Ctrl/Cmd+C`（优先复制单选/多选非基态通道关键帧，否则多选片段）、`Ctrl/Cmd+X`（剪切非锁定轨道片段或按通道剥离非基态关键帧）、`Ctrl/Cmd+V`（按最近剪贴板类型将单/多选关键帧批量贴入目标片段播放头或按相对时间/轨道偏移批量粘贴片段）与 `Ctrl/Cmd+D`（同轨紧邻选区末尾复刻，拦截浏览器书签弹窗且不覆盖剪贴板）；关键帧菱形与属性通道行支持 `timeline-keyframe` 右键菜单，且 `PropertiesAnimationTab.vue` / `CameraClipProperties.vue` 提供一键时间反转（`Reverse Keyframes`）；`TimelineToolbar.vue` 为既有快捷键动作在 `title` 附带平台自适应快捷键标识。
- **成组与解组**：`createGroup` 保留摄像机子轨道在原父轨道并将移出片段写入 `inheritedTargets`；`ungroupClip` 将组内 `composition` 摄像机收敛为 `targets` 并继承 `scopePriority`/`scopeDepth`，保持视觉不变。

### 2. 参考帧率、标尺、缩放适配与播放跟随
- 默认 `DEFAULT_TIMELINE_FPS = 30`，预设 `TIMELINE_FPS_PRESETS = [24, 25, 30, 60]`，钳制区间 `[1, 240]`。
- 缩放倍率区间 `[MIN_TIMELINE_ZOOM, MAX_TIMELINE_ZOOM] = [0.1, 1200]`（默认 `DEFAULT_TIMELINE_ZOOM = 50`），保留 `0.01%` 小数精度（`roundTimelineZoom`）并随 `.basproj` `timeline.zoomScale` 持久化恢复；`getRulerTicks` 在低 `pps` 下自动切换 `1s`–`60s` 粗粒度刻度，保证主刻度标签间距不重叠。
- **适配全长缩放（`computeFitTimelineZoom` / `TimelineToolbar.vue` / `Shift+Z`）**：按视口宽度与全长及片段最小渲染宽度（普通 `2px`、分组 `28px`）向下保留两位小数计算倍率并将 `scrollLeft` 归零，空工程回退 `DEFAULT_TIMELINE_ZOOM`（`50%`）。
- **播放态自动跟随（`resolvePlayheadFollowScrollLeft` / `TimelinePanel.vue`）**：仅在 `isPlaying` 为 `true` 且播放头越出可视安全区时执行翻页式横向滚动（不扰动 `scrollTop`）；用户播放中主动横向滚动后本轮播放让位，直到重新起播或触发适配全长后恢复。
- 关键帧合并容差 `getKeyframeToleranceMs` 动态随帧率收缩（`min(15, max(1, floor(450 / fps)))`），防止 60fps 相邻单帧（`16.7ms`）被误合并。
- `formatFrameTimecode` 含 `+1e-2` 帧补偿消除 `0.1ms` 量化截断漂移；`parseTimelineJumpInput` 统一解析 `HH:MM:SS:FF`、`MM:SS:FF`（`frames` 模式）、`f<N>`/`frames` 纯整数帧号以及 `parseStartTimeInput` 复合时长文本，并量化钳制到 `[0, durationMs]`；`stepFrameTimeMs` 在偏离帧边界 `> 0.02` 帧时先落到紧邻帧边界。
- **工作区入/出点与循环区间**：`normalizeWorkArea` / `resolvePlaybackLoopBounds` 将工作区定为左闭右开 `[inMs, outMs)`（未设工作区时循环回退至 `[0, durationMs)`），自动交换反序 `in > out` 并钳制最小跨度 `>= max(100ms, getMinClipDurationMs(fps))`；工作区与循环开关均为纯运行时状态，切换嵌套分组或加载工程时自动清空工作区，不写入 `.basproj` 亦不污染撤销栈。
- **磁吸（`resolveTimelineSnap`）**以屏幕像素阈值 `DEFAULT_SNAP_SCREEN_PX = 6` 计算，**语义候选（marker / playhead / clipStart / clipEnd / keyframe）优先于帧网格**；按住 Shift（`disableSnap`）或关闭 `snapEnabled` 直接跳过吸附。`collectTimelineSnapCandidates` 额外支持 `excludeClipIds`，`resolveBatchClipDragDelta` 用于多选同轨水平平移：按实际可移动片段的 `minStartMs` 钳制 `deltaMs >= -minStartMs`（保留锁定轨道片段作为吸附参考），若吸附越界则回退至 `-minStartMs` 保持相对间距不变。
- **BPM 节拍标记与分组作用域**：`TimelineToolbar.vue` 节拍浮层通过 `computeTapTempo` 与 `generateBeatMarkerTimes` 生成标准 `TimelineMarker`（`label: "beat"`，`bpm` 钳制 `[20, 300]`，单次上限 `MAX_GENERATED_BEAT_MARKERS = 512`），经 `mergeBeatMarkers` 按 `0.5ms` 容差去重并优先保留手动标记；`TimelinePanel.vue`（`visibleMarkerGuides`）与 `TimeRuler.vue`（`visibleMarkers`）均按视口裁剪渲染。`useTimelineStore().markers` 在进入嵌套分组时先按根时间 `[activeGroupOffsetMs, activeGroupOffsetMs + duration]` 筛选后再减偏移量化（避免组前标记被 `roundTimelineMs` 钳成 `0ms` 误显或误删），`generateBeatMarkers` / `clearBeatMarkers` 在组内仅操作组时间窗口内的节拍标记（当 `endMs < startOffsetMs` 等无有效生成点时不覆写既有标记）并单次写入 `rootMarkers` 以支持单步撤销。

### 3. 非破坏性裁剪与拆分
- **右边缘裁剪**：`applyClipUpdates` 更新 `duration` 时保留窗口外关键帧不删除（拉回即可无损恢复），仅 `clip.effects` 经 `sliceEffects(effects, 0, duration)` 裁掉超界区间。
- **左边缘裁剪**：`trimClip` 将 `baseKeyframeTimeMs` 与全部 `keyframes[].timeMs` 平移 `-deltaStart` 使关键帧锚定绝对时间原位（`baseKeyframeTimeMs === 0` 时自动删键）；音频片段则同步推进 `sourceInMs` 并受音频源文件时长约束。
- **片段拆分**：`splitClipAnimation` 在切点求值写入右段 `overrides`（不修改共享 `resource`），按需在左段末尾补关键帧保斜率，遇到切点落在三次贝塞尔缓动段中间时经 `splitEasingAtTime`（De Casteljau 细分）拆分为左右两段 `cubic-bezier(...)`，遇到切点落在 `steps(...)` 阶梯缓动段中间时按 `getStepsJumpTimesMs` 将左右两半精确展开为离散 `interpolation: "step"` 关键帧（绝不退化为平滑线性插值），并平移右段关键帧与 `baseKeyframeTimeMs`；Store 层同步更新音频 `sourceInMs`、摄像机 `targetClipIds`/`inheritedTargets` 与特效切片。

### 4. AE 风格抽象关键帧通道、特效通道与交互性能边界
- **抽象能力注册与可扩展边界**：所有可动画属性在各自数据源声明抽象通道归属（`src/core/danmuProperties.ts` 的 `DANMU_PROPERTY_LIST[].keyframeChannel` 与 `src/core/camera.ts` 的 `CAMERA_PROPERTY_CHANNEL_MAP`，由 `tests/agent-guards.test.ts` 守卫 100% 覆盖）；时间轴与属性面板（`PropertiesAnimationTab.vue`、`CameraClipProperties.vue` 共用 `KeyframeChannelFilterBar.vue`）均经 `ClipKeyframeAdapter` 消费抽象通道，支持文本/按钮/路径弹幕、摄像机，以及未来任何新增的可关键帧片段。
- **独立通道与快捷键**：选中可关键帧轨道/片段后，单按 `P`（位置）、`S`（缩放 / 摄像机 FOV）、`R`（旋转）、`T`（不透明度）、`E`（特效）单选展开对应通道，按住 `Shift` 可叠加展开多条通道，按 `U` 一键展开全部已设关键帧或特效的通道（再按收起）；原片段拆分快捷键调整为 AE 习惯的 `Ctrl/Cmd+Shift+D`。
- **零 Schema 变更的单通道拆分、多选平移、`Alt` 时间拉伸、跨片段批量复制粘贴与时间反转**：`moveChannelKeyframeWithAdapter` / `moveClipChannelKeyframe` 在某时间戳同时存有多通道字段（如 `{ scale, rotateZ }` 或 `{ camX, fov }`）时，仅将拖拽通道的字段拆分到目标时刻（容差内自动并入目标帧），其余通道保持原时间戳与数值不变；单片段关键帧多选以 `KeyframeSelectionKey`（`clipId` + `keyframeId` + `channel`）精确区分同帧不同通道，支持 `Shift/Ctrl/Cmd+Click` 多选反选（切换片段自动重置，基态帧不参与改写）、`Delete/Backspace` 与 `Ctrl/Cmd+X` 按通道批量剥离、`computeKeyframeBatchMovePlan` 整体平移、按住 `Alt` 拖拽边界帧经 `computeKeyframeStretchPlan` 以对端边界为锚点等比缩放（保留窗口外关键帧与 `baseKeyframeTimeMs`，不隐式裁到 `[0, duration]`）、`extractClipKeyframeClipboardEntries` + `pasteClipKeyframeClipboardEntries` 单目标跨时刻/跨片段批量粘贴（自动过滤不兼容属性；针对共享分段时间线，若未选连续通道与贴入段均为线性则采样粘贴前中间值确保求值不变，若存在非 `linear` / `step` 缓动冲突则整批原子中止并告警），以及 `reverseClipKeyframes` 按 `[tMin, tMax]` 镜像时间与属性快照并经 `reverseEasing`（`[1 - x2, 1 - y2, 1 - x1, 1 - y1]` 与 `steps(n, start) <-> steps(n, end)`）对称反转过渡段缓动。
- **左右行高严格对齐与游标层级**：`src/components/editor/timeline/TimelineTrackHeaders.vue` 与 `src/components/editor/TimelinePanel.vue` 均消费同一组 `getTrackExpandedChannels(track.id)`，按每通道固定 `32px`（`h-8`）渲染左侧 `< ◆ >` 关键帧控制条与右侧关键帧/特效行；关键帧菱形与特效条置于内容游标线之上，确保与游标重合时仍可直接点击拖拽。
- **自适应胶片条与双入口特效时间条**：轨道高度超过 `CLIP_FILMSTRIP_HEIGHT_THRESHOLD`（`56px`）时展开胶片条与 `[data-effect-rail]`（`TimelineClipFilmstrip.vue` 按可见瓦片 `layoutKey` 去重水平平移重绘，并仅在片段含 3D 内容时订阅摄像机子轨道变更）；同时按 `E` 或通过轨道 `FX` 菜单可在任意轨高（含默认紧凑轨高）下展开 `[data-timeline-channel="effects"]` 直接拖拽/缩放全部附加特效区间；工程含特效时在 `TimelinePanel.vue` 自动调用 `loadEffects()` 显示正式插件名。
- 60fps 拖拽与音量线编辑必须经 `src/composables/useTimelineInteractions.ts`（含 `draggedKeyframeChannel` 单通道拖拽隔离、多选关键帧本地 `tempKeyframeTimes` 平移与 `Alt` 等比时间拉伸预览及松手 `click` 抑制、多选未锁定片段同轨水平平移与松手后 `consumeSuppressedClipClick` 选区保留）与 `src/stores/timeline/preview.ts` 的 `previewOverlay` / 本地瞬态状态，松手后一次性提交 Store；销毁作用域时取消进行中拖拽并清理点击抑制定时器，防止 `mouseup` 漏提交。

---

## Verification

```sh
node --import tsx --test tests/timeline-store.test.ts tests/keyframe-channels.test.ts tests/filmstrip.test.ts tests/clip-instances.test.ts tests/timeline-zoom-follow.test.ts tests/batch-clip-properties.test.ts
pnpm test:storage
pnpm test:architecture
pnpm type-check
```
