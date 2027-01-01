# BAS 编译与导入（含弹幕属性注册表与关键帧）

## 职责与边界（Source of Truth）

本子系统负责 DanmakuCut 编辑器数据模型与 B 站 BAS 高级弹幕 DSL 之间的双向转换，全部核心纯逻辑位于 `src/core/`，严禁依赖 Vue、Pinia、i18n、浏览器全局或 Tauri（由 `tests/architecture.test.ts` 守卫）。

| 概念 | 唯一事实源（文件与符号） | 约束说明 |
| --- | --- | --- |
| **弹幕属性注册表** | `src/core/danmuProperties.ts`（`DANMU_PROPERTY_LIST`、`DANMU_PROPERTY_BY_KEY`、`DEFINITION_FIELDS_BY_TYPE`、`IMPORTABLE_FIELDS_BY_TYPE`、`ANIMATABLE_KEYS_BY_TYPE`、`INSTANT_PROPERTY_KEYS`、`NUMERIC_INTERPOLATION_KEYS`、`toBasPropertyKey`、`toEditorPropertyKey`） | 编译器、导入器、默认值与关键帧插值的统一真源；维护 `opacity ↔ alpha`（`text`/`button`/`path` 全类型可动画并归入 `opacity` 通道）、`parentId ↔ parent`、`durationMs ↔ duration` 别名映射；`button`/`path` 排除 `bas.js` 无效的 `rotateX`/`rotateY`/`rotateZ`；列表顺序固定了可动画属性遍历顺序以稳定 golden 快照 |
| **画布变换几何归一化** | `src/core/canvasTransform.ts`（`resolveBasAppliedPathScale`、`normalizeMeasuredDanmuRect`、`resolveCanvasDraftTransformFields`、`isDanmuCanvasTransformUnsupported`、`buildActualElementTransform`）、`src/components/editor/controls/TransformControls.vue`（`observeStageMutations`、`handleStageAnimationEnd`、`scheduleStageSync`） | 对齐 `public/bas.js` 真实 DOM 盒模型：带非空 `viewBox` 的 `DefPath` 按 `measured / appliedScale` 还原基态尺寸防 `scale²` 双重缩放，拖拽仅输出 `translate`、缩放输出 `draft.scale / appliedScale` 相对倍率，非文本弹幕统一归零旋转与锚点且不被残留 `rotateX/Y` 误锁；当独立 `button` 导出为 `<varName>_scale` 支架时，布局尺寸仍测量内层按钮容器，手势预览变换绑定外层支架节点并暂时屏蔽 `@keyframes` 动画以防双重变换或动画锁死；舞台同步同时监听 DOM `childList` 变更与 `.bas-danmaku-item` 的 `animationend`（覆盖 `bas.js` `transience` 仅改写 `style.fontSize` 而不触发 `childList` 变更的场景） |
| **画布位移动画轨迹（Motion Path）** | `src/core/motionPath.ts`（`buildClipMotionPath`、`constrainMotionPathDragPoint`、`ClipMotionPath`、`MotionPathWaypoint`） | 基于 `getKeyframeTimelinePoints`、`evaluateEasing` 与可选 `CameraSceneContext` 为单选非子级（`!parentClipId`）资源片段采样位置轨迹（含基态偏移与窗口外关键帧），区分连续曲线（含过冲与等时间隔速度点）及 `step`/`steps(...)` 跳跃断线与平台落点，纯计算零 Vue/Store 依赖 |
| **百分比坐标换算** | `src/core/coordinates.ts`（`COORDINATE_FIELDS`、`DEFAULT_COORDINATE_REFERENCE`、`toPercentCoordinate`、`normalizeCoordinates`） | 自 Schema v4 起，`x`/`y` 仅保存百分比字符串（`toFixed(4)` + `%`），禁止写入像素值；数值/`px` 统一按 `CoordinateReferenceSize`（默认 `800×450`）换算 |
| **BAS 运行时默认值** | `src/core/danmuDefaults.ts`（`BAS_DEFAULT_TEXT`、`BAS_COMMON_DEFAULTS`、`BAS_TEXT_DEFAULTS`、`BAS_BUTTON_DEFAULTS`、`BAS_PATH_DEFAULTS`、`getBasDanmuDefaults`、`isDanmuFieldBasDefault`、`normalizeColor`、`interpolateRgbColor`） | 严格对齐 `public/bas.js` 内部默认值；**禁止随界面语言本地化**，编译省略默认字段完全依赖它（`button`/`path` 在 `bas.js` 解析层未补齐 `alpha`，`isDanmuFieldBasDefault` 对 `opacity` 按 CSS 语义默认值 `1` 比对以避免冗余输出 `alpha = 1`） |
| **BAS 字体栈规范化** | `src/core/fontFamily.ts`（`normalizeBasFontFamily`、`normalizeFontFamilySearchQuery`、`matchesFontFamilySearchQuery`、`BAS_FONT_PRESETS`、`collectProjectFontFamilies`）与 `src/utils/localFonts.ts`（`isLocalFontAccessSupported`、`loadLocalFonts`） | 字体回退栈按逗号分段清洗首尾空白、引号及 `bas.js` 会删除的字符，输出无逗号后空格的规范串；搜索词沿用相同的逗号/空白规范化，并同时匹配规范字体栈和当前语言的预设显示名；空值省略 `fontFamily`，`SimHei` 等价于 BAS 默认值；按需本机探测只影响编辑器选择体验，不写入 Schema，`loadLocalFonts` 返回 `loaded`、`unsupported`、`permission-denied` 或 `error` 状态，界面分别提示可用性、权限和接口错误 |
| **弹幕工厂** | `src/core/danmuFactory.ts`（`createTextDanmu`、`createButtonDanmu`、`createPathDanmu`、`createDanmuByKey`） | 语言无关构造；`createPathDanmu` 默认补齐 `viewBox: "0 0 100 100"`；本地化默认文案由 `src/stores/danmu.ts`（`localizedIdentity`）在新建时传入 |
| **原生缓动曲线** | `src/core/easing.ts`（`EASING_PRESETS`、`STEPS_POSITIONS`、`BEZIER_QUICK_CURVES`、`parseCubicBezier`、`formatCubicBezier`、`parseStepsEasing`、`formatStepsEasing`、`normalizeStepsPosition`、`isStepsEasing`、`evaluateStepsEasing`、`getStepsJumpEvents`、`getStepsJumpTimesMs`、`canonicalizeEasing`、`isValidEasing`、`reverseCubicBezier`、`reverseEasing`、`evaluateEasing`、`sliceEasingRange`、`splitEasingAtTime`、`getCubicBezierViewport`、`bezierPointToCanvas`、`canvasPointToBezier`、`buildCubicBezierSvgPath`）、`src/components/editor/properties/CubicBezierEditor.vue`、`src/components/editor/properties/StepsEasingEditor.vue` | 统一支持标准预设、`cubic-bezier(x1, y1, x2, y2)` 与 `steps(<count>[, <pos>])` / `step-start` / `step-end`（含时间/数值双向反转对称对偶映射，三次贝塞尔对偶控制点与 `steps(n, start) <-> steps(n, end)`）；保留过冲曲线真实 `y`（属性级钳制在调用侧完成），严格按 CSS Easing Level 1 求值 `jump-start`/`jump-end`/`jump-none`/`jump-both`，提供 De Casteljau 任意区间细分与阶梯跳变时刻离散展开辅助；属性面板提供可视化三次贝塞尔画布与紧凑阶梯步数/跳变位置编辑器（含实时缓动预览轨） |
| **SVG 矢量路径核心与导入** | `src/core/svgPath.ts`（`SVG_PATH_PRESETS`、`rectToPathD`、`circleToPathD`、`ellipseToPathD`、`lineToPathD`、`polylineToPathD`、`polygonToPathD`、`computePathBoundingBox`、`computeAutoPathViewBox`、`transformSvgPathGeometry`、`normalizeViewBoxString`、`parseSvgColor`、`parseSvgTransform`、`parseSimpleSvgTransform`、`composeSvgTransforms`、`applyTransformToPathD`、`getSvgTransformScaleFactor`、`isSvgTransformMatrixInvertible`、`normalizeSvgImportElements`、`MAX_SVG_IMPORT_PATHS`、`parseEditableSvgPath`、`serializeEditableSvgPathSegments`、`updateSvgPathPoint`、`getSvgPathSegmentPreviews`、`getSvgPathSubpathStates`、`insertSvgPathNodeAtSegment`、`removeSvgPathNode`、`toggleSvgPathSegmentCurve`、`toggleSvgPathClosed`、`constrainPathDragPoint`、`projectPathPointToCanvas`、`unprojectCanvasPointToPath`）、`src/utils/svgImport.ts`（`parseSvgMarkup`） | 纯领域几何/包围盒/颜色/2D 仿射变换烘焙、可编辑路径节点/拓扑编辑模型与规范化留在 `src/core/`，DOM 解析在 `src/utils/svgImport.ts`；支持 `translate`/`scale`（含非均匀与负缩放镜像）/`rotate`/`skewX`/`skewY`/`matrix` 层叠组合，先将相对命令（含首指令 `m`）还原为绝对坐标再做矩阵映射（旋转/错切展开 `H`/`V` 为 `L`，椭圆弧 `A` 做 SVD 变换并在 `det < 0` 时翻转 `sweep`，描边宽按 `sqrt(\|det\|)` 缩放，奇异或非法语法触发 `unsupportedTransform` 告警）；`transformSvgPathGeometry` 围绕 `viewBox`（缺失或非法时回退路径包围盒）中心烘焙水平/垂直镜像与 ±90° 旋转至 `d` 并同步交换旋转后的 `viewBox` 宽高（若交换后 `viewBox` 宽度 `< 1` 则同步等比放大 `d` 与 `viewBox` 规避 `bas.js` `parseInt` 截断，属性面板经 `PropertiesPanel.vue` `updateResourceFields` 原子写入以保留单步撤销并同步 `TransformControls.vue` 节点草稿）；节点与拓扑模型将 `M/L/H/V/C/S/Q/T/A/Z` 展开为绝对坐标锚点、控制柄与线段中点预览，支持 De Casteljau（`C`/`S`/`Q`/`T`）与圆弧中心角细分插点（`Z` 在闭合边前补 `L`）、删除节点（按子路径保留至少 1 条有效绘制段并在移除 `M` 时升格下一节点、自动升格受影响 `H`/`V` 与显式化紧邻 `S`/`T`）、直线/三次贝塞尔曲线互转（`L/H/V/Z ↔ C`）与子路径闭合切换（`Z`），并提供 `Shift` 45° 约束与 `viewBox` `xMidYMid meet` 画布双向投影；单空格 `viewBox` 与 `width < 1` 自动放大规避 `bas.js` 截断，输出百分比坐标并限制单次导入路径上限 |
| **字幕与歌词解析（.srt / .lrc / .ass / .ssa）** | `src/core/subtitleImport.ts`（`MAX_SUBTITLE_IMPORT_CUES`、`LARGE_SUBTITLE_WARNING_THRESHOLD`、`DEFAULT_ASS_PLAY_RES`、`decodeSubtitleBytes`、`sanitizeSubtitleText`、`parseSrt`、`parseLrc`、`parseAss`、`detectSubtitleFormat`、`parseSubtitleFile`）、`src/core/assAnimation.ts`、`src/core/assDrawing.ts` | 字节编码探测（BOM + 严格 UTF-8 + `GBK`/`Shift_JIS`/`UTF-16` 切换）、HTML 与 BAS 禁用控制字符清洗、保留原始重叠时间戳、`.lrc` 同时间戳双语合并与空行终止推导；ASS/SSA 样式、位置、动画及绘图映射见下文。 |
| **关键帧求值与累积** | `src/core/keyframes.ts`（`BASE_KEYFRAME_ID`、`getBaseKeyframeProperties`、`normalizeKeyframes`、`getCumulativeKeyframes`、`getEffectiveKeyframePropertiesAtTime`、`getEffectiveDanmuAtTime`、`interpolateValue`、`validateKeyframesForCompile`） | 支持窗口外有符号 `timeMs`、`baseKeyframeTimeMs` 双侧稀疏累积与 `evaluateEasing` 缓动求值（仅对 `opacity` 与 `color` 做属性级钳制），`getBaseKeyframeProperties` 将未显式声明的 `opacity` 兜底为 `1`（确保 `button`/`path` 基态帧与 `T` 通道快照有明确数值），支撑非破坏性裁剪 |
| **编译器与结构化诊断** | `src/core/compiler.ts`（`compileTimelineToBas`、`compileClipToBas`、`compileDanmuDefinition`、`compileButtonScaleRig`、`danmuToDSL`、`basNameForClip`、`buttonScaleRigNameForClip`、`BUTTON_SCALE_RIG_SUFFIX`、`countScopedExportClips`、`resolveBasParseError`、`formatBasParseError`、`computeBasCodeStats`、`extractBasErrorLineExcerpt`、`createCompactNameAllocator`、`BasExportFormat`、`BasExportScope`、`BasExportScopeOptions`、`BasDiagnostic`、`BasDiagnosticSeverity`、`BasWarningCode`）、`src/core/buttonTarget.ts`（`BVID_PATTERN`、`isValidBvid`、`isSafeSeekParsedTarget`、`formatVideoTargetId`、`parseVideoTargetId`、`replaceVideoTargetId`）、`src/components/dialogs/BasExportDialog.vue` | 输出标准 BAS DSL（含 `, "<easing>"` 原生缓动、`seek`/`av`（含 `bvid`）/`bangumi` 按钮目标、单空格 `viewBox` 规范化、独立缩放位移按钮 `<varName>_scale` 支架补偿），支持按完整工程 / 当前分组 / 选中片段范围筛选与局部导出起始时间归零（不修改 Store 原始数据），通过 `onDiagnostic` 一次收集带 `clipId` 的错误与非阻塞兼容性警告（`severity: "warning"` 不阻塞预览与导出，支持一键定位片段），支持 readable/compact 双模式导出、稳定短名称与字符节省统计；支持导出代码预览、一键复制、`.txt`/`.bas` 保存 |
| **BAS 导入器** | `src/core/basImport.ts`（`convertParsedBas`、`buildKeyframesFromSegments`、`resolveDelayedReveal`、`expandSetNode`、`dropConflictingSegmentGroups`、`decodeBasText`、`parseStartTimeInput`、`formatStartTimeInput`）、`src/components/dialogs/BasImportDialog.vue` | 将 `public/bas.js` 解析树转为资源、关键帧与结构化警告；省略 `duration` 时按对象有效 set 的结束时刻确定生命周期，无 set 时回退 4000ms，显式时长严格截断超界动画；按运行时顶层 group 和 `transform`/`alpha`/`color`/属性通道裁决并发冲突，报告被丢弃的早期段落；识别标准延时显隐前置空等待并还原为 `startTimeOffsetMs`（含 `0s` 瞬时显现与无前导动画的延时淡入），无损还原 `text`/`button`/`path` 的 `alpha`（`opacity`）关键帧与单链/同缓动 `keyframe.easing`（含 `steps(...)` / `step-start` / `step-end`），对混合 `px`/`%` 的 `fontSize`/`width`/`height` 按参考画布换算并提示属性级缓动与嵌套 `Parallel`；导入弹窗默认使用 `timelineStore.projectCanvas`，也提供 `800×450`、`1280×720`、`1920×1080` 参考画布选择，切换后重新解析预览；支持 `seek`/`av`/`bangumi` 目标往返、`1m30s` 复合时间输入、本地 `.bas`/`.txt` 文件载入及语法报错行摘录与选区聚焦 |
| **旧动画迁移** | `src/core/legacyAnimations.ts`（`convertLegacyAnimations`） | 一次性将 v1–v3 工程中的 `clip.animations` 转为关键帧，复用 `buildKeyframesFromSegments` |
| **外部 BAS 引擎边界** | `public/bas.js`（**绝对只读**）、`src/utils/bas.ts`（`BasService`、`BasPlayerAdapter`、`VirtualClock`、`parseBasDSL`）、`tests/helpers/basParser.ts`（`parseBas`） | 浏览器预览与 Node 单测统一走真实 `public/bas.js` 解析器；预览通过可选 `player` 回调接入 `seek` 点击联调并在捕获阶段拦截 `av`/`bangumi` 防止外链弹窗 |

---

## 主运行路径

### 1. 编译链路（时间轴 → BAS DSL）
1. `compileTimelineToBas` 收集音频资源 ID，经 `buildCameraSceneContext` 构建摄像机上下文，按 `scope` 筛选待导出片段并保留根时间轴绝对时间。`"project"` 导出完整工程；`"currentGroup"` 导出当前组；`"selection"` 展开选中分组，过滤音频与摄像机片段；`"workArea"` 按当前层级的工作区裁剪片段副本。启用 `rebaseToZero` 时，分组与选区按最早片段起点归零，工作区按全局入点归零，完整工程始终保留原时刻。`rebaseOffsetMs` 只用于输出时间换算，原轨道与片段保持不变。
2. 过滤音频片段并校验片段 ID 唯一；校验 `parentClipId` 指向同批次可见的 `text` 片段且无环（局部导出仅选中子片段而未包含父文本时沿用该诊断报错并支持定位），将 `parentId` 映射为 `basNameForClip(parentClipId)`。
3. 对每个片段执行 `compileResolvedClip`：
   - **动画窗口投影**：`validateKeyframesForCompile` 通过 `isValidEasing` 校验缓动并拦截不支持属性；存在窗口外关键帧或 `baseKeyframeTimeMs !== 0` 时，无损投影到 `[0, clip.duration]`（在 `0` 处覆盖初值、在 `duration` 处按需插值生成 `__trim_end__`，对被裁断的三次贝塞尔缓动段执行 De Casteljau `sliceEasingRange` 细分，对被窗口裁断的 `steps(...)` 段按 `getStepsJumpTimesMs` 展开可见区间内的离散 `step` 跳变帧以避免退化为平滑线性插值）。
   - **3D 摄像机烘焙与按钮缩放支架**：若片段开启 `threeD` 且无 `parentClipId`，先按原始工程时刻经 `bakeClipWithCamera` 烘焙（保留原时间段内的透视/相机运动轨迹、`transformDelta` 相对变换与 `cameraPassthrough` 语义），再在启用 `rebaseToZero` 时将输出起点平移为 `clip.startTime - rebaseOffsetMs`。静态单位相机且零深度段保留原缓动，动态/非单位相机或非零深度下的 `steps(...)` 段将跳变时刻注册为硬切点防止被插值抹平，并按[摄像机采样与曲线压缩规则](camera-3d.md)生成串行变换。`button`/`path` 经 `compileCameraRig` 生成隐藏 `def text <varName>_cam` 支架挂载子元素。若未走 `_cam` 支架的独立 `button` 存在静态 `scale !== 1` 且编译后含 `x`/`y` 关键帧（含 `transformDelta` `dx`/`dy` 位移，`public/bas.js` 的 `DefButton` `keyframesTemplate` 仅输出 `translate` 会重置行内 `scale`），`compileButtonScaleRig` / `compileTransformRigFromUnits` 生成零宽字符 `def text <varName>_scale`（`textShadow = 0`）承载 `x`/`y`/`scale`/`zIndex`，原按钮以 `(0%, 0%, scale = 1)` 挂载；若该按钮已绑定用户 `parentClipId`，则保留原层级并发出非阻塞 `buttonScaleLostInMove` 警告。
   - **多通道合流与瞬时时序对齐**：合并特效 `defStyle` 与初始色；若存在非 3D 烘焙的 `transformDelta` 特效，经 `composeTransformChains` 将宿主 `x`/`y`/`scale`/`rotateX`/`rotateY`/`rotateZ` 关键帧与相对变换曲线合流为唯一 `"transform"` 串联链（非变换区间透传切片缓动，重叠非线性/并发缩放区间按 50ms 细采样）；若存在 `opacityLimit` 特效或摄像机近裁剪可见度 `< 1`，经 `composeOpacityChains` 将宿主 `opacity` 与特效/近裁剪曲线合流为唯一 `alpha` 链（与特效无重叠且区间内无切分顶点的缓动段直接透传原 `easing`，`steps(...)` 重叠区间按 `getStepsJumpEvents` 生成同时刻跳变点对，连续曲线重叠区间按细步长采样合流，非 `opacity` 通道完整保留原 `easing`）；若特效动态色或打字机特效（`effectTypewriterChain`）与宿主对应通道（`color` / `content` / `text`）关键帧冲突，直接报错拦截。当片段含瞬时属性（`content`/`text`/`fontSize`，含打字机特效生成的 `0s` 文本跳变链）且同时存在并发 `"transform"` / `alpha` / `color` / `other` 链时，经 `resolveTransienceSafeChains` / `mergeChainsIntoSerial` 优先合并为单条按结束时刻单调递增的串联 `set ... then set ...` 链（跨链冲突的 `steps(...)` 段展开为零时长 `0s` 跳变事件、跨界连续曲线按 50ms 细采样，无跨界冲突时允许重排链序保真缓动），并通过 `collectTransienceWarnings` 对 `bas.js` `transience` 硬限制（置空串 `""`、父文本动态改 `content`、`fontSize < 12` 与非零锚点/切回 `>= 12`、不可重排并发）发出非阻塞 `severity: "warning"` 诊断（`PreviewPanel.vue` 仅阻断非警告诊断，`BasExportDialog.vue` 以 `warningCount` 提示且不阻塞复制/保存）。
   - **DSL 序列化**：`compileDanmuDefinition` 省略等价于 BAS 默认值的属性；`fontFamily` 先经 `normalizeBasFontFamily` 清洗，逗号回退链统一输出为无空格规范串，清洗为空或等价 `SimHei` 时省略；当 `text` 合并特效 `defStyle` 后 `strokeWidth > 0` 且 `strokeColor` 经 `normalizeColor` 归一为 `0` 时，仅在编译期输出 `0x000001`（规避 `public/bas.js` `DefText.getStyleIn` 对 `0` 的 falsy 跳过，不修改编辑器与工程模型）；按钮 `target` 支持 `seek`/`av`（`bvid` 或正整数 `av`）/`bangumi`（`seek.timeMs <= 0` 编译为 `0.001s` 规避 `bas.js` `0s` falsy 丢字段怪癖；`av`/`bangumi` 先过滤 `<= 0` 的 `av`/`seasonId`/`episodeId` 防止 `bas.js` 泄漏 `{ numType, value: 0 }` 对象，仅含 `bvid` 且无正 `av` 时强制输出 `page = <page ?? 1>` 防止被误判为 `seek`，含正 `av` 时仍省略默认 `page = 1`；非法 `bvid` 由编译器抛错拦截；省略 `time <= 0`）；`viewBox` 经 `normalizeViewBoxString` 输出单空格格式；延时片段（`startTime > 0`）写 `alpha = 0` 且 `duration = startTime + duration`，再通过 `set {} <startTime> then set { alpha = <initial> } 0s` 在起点显现；零时长片段补 `set {} 0s` 避免 `bas.js` 默认拉长为 4s；非默认缓动连续段输出 `, "<easing>"`。
4. `onRange(clipId, startLine, endLine, item)` 的前三个参数仍供 `formatBasParseError` 按行定位片段与属性。第四个参数 `BasExportClip` 提供当前范围内的片段副本、合并实例覆盖后的资源、`rebaseOffsetMs` 和输出起止毫秒。延迟与 `def.duration` 各自按 BAS 秒数保留四位小数，先计算结束时刻再量化，避免用已舍入的起点累加时长。

### 导出体量、并发与预检（#138）

`src/components/dialogs/BasExportDialog.vue` 默认显示代码预览。打开、切换范围、调整工作区、归零、切换精简或模板去重时，只有最新一轮非空输出通过 `parseBasDSL` 校验后，才把代码、行区间和已解析的 `sets` 交给 `src/core/basProfiler.ts` 的 `profileBasExport`。体检不增加编译或解析次数；精简或模板去重模式沿用普通可读版对照统计。关闭弹窗会使未完成的校验失效并释放分析结果。

- `analyzeClipSizeBreakdown` 使用 `onRange` 传递的 `BasExportClip.objectNames` 统计片段的实际对象（独立 `def` 和 `let`，包括 `_cam` / `_scale` 支架），按对象名关联 `RawBasSet` 的 `Unit` 节点，包含等待、瞬时和 `then set`。`charCount` 使用与 `code.length` 相同的 UTF-16 计数，换行和可读版分隔空行计入前一个片段。每个模板的声明字符在本模板的实例间均摊，余数按输出顺序逐个补 1；共享声明不改变报错定位行区间。排行和重片段预检采用分摊后的字符数，按字符数稳定降序返回全表及前 8 项。
- `analyzeConcurrencyTimeline` 扫描 `[outputStartMs, outputEndMs)`，按 `defCount` 加权，同刻事件合并。零时长片段参与体量统计，不增加并发。自输出零点到最后一个结束时刻（含前导空白）计算时间加权平均值、首次峰值和对应片段 ID。60 个等宽桶各保留桶内最高值及首次达到它的时刻；空桶跳到桶起点。扫描复杂度为 `O(N log N)`。
- `collectBasPreflightWarnings` 用裁剪后的全局时间索引复用 `diagnoseParentClipLink`，区分子片段早开始、晚结束或两端超出。另检查按钮缺少有效目标、路径有宽高但缺 `viewBox`、单片段达到 10,000 字符、峰值达到 80 个节点。非常用字体经 `normalizeBasFontFamily` 清洗并逐个拆分，按名称忽略大小写，每个片段只计一次，定位导出顺序中的首个使用者。阈值和字体集合是编辑提示，不能预测具体设备的帧率或字体安装情况。
- `src/components/dialogs/BasExportProfilePanel.vue` 合并编译警告与预检项，徽标显示总数。排行、峰值活跃列表和片段提示共用 `locateAndSelectClip`。峰值按钮与 SVG 桶按输出时间加回归零偏移，暂停后跳转；完整工程或目标早于当前组起点时先回根时间轴，组内跳转扣除当前组偏移。方向键可移动桶焦点，回车或空格跳转。
- 编译或解析失败、范围为空时不显示体检，仍禁用复制与保存；只有分析失败时显示体检不可用，已校验的代码仍可导出。分析不修改工程、撤销历史或 `public/bas.js`。回归见 `tests/bas-profiler.test.ts`、`e2e/web/bas-profiler.spec.ts` 和 `e2e/tauri/editor.spec.ts`。

#### 可选的模板去重导出

- `compileTimelineToBas` 的 `dedupeTemplates` 默认关闭。实时预览、单片段编译和普通导出沿用现有格式。`collectCompiledDefinitionFields` 在上面的处理完成后收集已转义的 BAS 字面量，普通对象、`_scale` 与 `_cam` 支架共用 `src/core/basTemplates.ts` 的 `serializeBasDefinition`。动画链仍按原对象名和原时序输出。
- 开启时，`planBasTemplates` 只考虑本次范围内编译成功的对象，按类型、字段集合和路径的 `d`/`viewBox` 或文字、按钮样式分组。剩余的文本和按钮还会按兼容字段集合尝试共享模板。仅允许补齐运行时等效的 `x/y/zIndex = 0`、`scale = 1` 和 `alpha = 1`；无 `parent`、`target` 或尺寸的对象不能继承其他实例的这些字段。混合即时和延时的按钮、路径可能在回导时把隐式不透明度写成显式 `opacity: 1`，视觉值相同。
- 共同字段写为常量，差异字段使用 `p0`、`p1` 等参数，以组内最高频值为默认值（并列取首次出现的值）。每个实例比较省略尾部默认值的位置参数和稀疏具名参数，采用较短写法。`tpl_0` 起顺序分配的模板名避开所有实际对象及支架。每组至少两个实例，按当前排版计算，声明加全部 `let` 必须比原定义至少少 32 个字符，否则保留原定义。
- 声明集中在脚本顶部。每段的 `onRange` 从首个支架或对象的 `def` / `let` 开始，到最后一个实际代码行结束；共享模板头不归属某个片段。`resolveBasParseError` 对实例行保留片段及原文，不将变量名当作属性。`computeBasCodeStats` 逐行统计独立 `def` 和 `let`，有模板时另返回 `templateCount`，声明本身不计为对象。
- `BasExportDialog.vue` 每次打开重置开关。切换后调用真实 `parseBasDSL`；错误阻止导出，兼容性警告仍可定位。统计节省比例始终以相同范围、相同归零设置下的未去重可读代码为基准，叠加精简模式时显示合计节省，四舍五入为零时省略百分比。剪贴板和 `saveTextFile` 使用同一份校验过的预览代码。选项不写入工程，导入沿用解析器展开后的 `defs` 与 `sets`。

#### 分组预览的时间原点和范围（#134）

`compileTimelineToBas` 接收独立的预览选项 `groupPreview: { path, mode }`。`src/core/groupPreview.ts` 的 `resolveGroupTarget` 沿根轨道树累计分组起点，和局部导出共享路径与祖先可见性判定。`resolveGroupPreviewCompilation` 返回 `target` 供 3D 场景与洋葱皮读取同一分组根起点，路径失效或路径上有禁用分组时返回 `target: null` 与空舞台。窗口相交比较前统一将两端量化到 0.1ms，避免小数加法尾差把刚结束的片段带进上下文。原对象及其根起点不变：

- `isolated`：展开本组可见子轨。镜头烘焙完成后，输出时间减去分组根起点，保留首片段前的空白。依赖组外可见父容器的子链随容器一起隐藏；开启上下文后恢复。缺失、隐藏、类型错误或循环的父级引用仍由编译器诊断。
- `context`：按原顺序保留与组窗 `[offsetMs, offsetMs + duration)` 相交的可见片段，并沿 `parentClipId` 补齐可见祖先，使用集合终止循环引用。保留完整动画及根时间戳，避免截断跨边界的关键帧或特效。祖先轨隐藏或被视觉独奏排除时，按根轨道树中的原位置补回当前组的可见子轨，保持同一 `zIndex` 的图层顺序。
- 两种模式都排除音频。导出对话框不传 `groupPreview`，工程、分组、选区与工作区导出的范围、裁切和 `rebaseToZero` 含义保持不变。范围、诊断和真实解析见 `tests/compiler-scoped-export.test.ts`、`tests/camera.test.ts`。

### 2. 导入链路（BAS DSL → 编辑器模型）
1. `parseBasDSL`（浏览器）或 `parseBas`（测试 `node:vm`）执行 `public/bas.js` 输出 `BasParseResult = { defs, sets }`。
2. `BasImportDialog.vue` 以 `timelineStore.projectCanvas` 作为默认 `referenceSize`，并允许选择固定的 `800×450`、`1280×720`、`1920×1080` 参考画布。`source`、起始时间、参考画布或工程画布尺寸变化时，防抖重新调用 `parseBasDSL` 与 `convertParsedBas`，预览快照记录实际参考尺寸，尺寸切换期间禁止导入旧预览。
3. `convertParsedBas` 按 `referenceSize` 先将 `x`/`y` 数值统一经 `toPercentCoordinate` 转为百分比，再调用 `expandSetNode` 展开 `Parallel`/`Serial`/`Unit` 为绝对时间段并保留顶层 `groupIndex`。`dropConflictingSegmentGroups` 按 `public/bas.js` 的通道归类丢弃同一对象中被后组覆盖的早期重叠段，并发出 `channelConflictDropped`；`Serial` 内嵌 `Parallel` 与属性级数组缓动分别发出 `unsupportedNestedParallel` / `unsupportedPropertyEasing`。对字符串做 `decodeBasText`（最后解码 `&amp;` 防二次解码），并将按钮 `target` 包装为 `{ seek }` / `{ av }` / `{ bangumi }`（先于 `seek` 分支识别 `bvid` 兼容缺 `page` 与带/不带引号写法、校验 `BVID_PATTERN` 并丢弃非法 `bvid` 与 `< 1` 的 `page`，同时存在 `bvid` 与 `av` 时双字段保留并在 `PropertiesIdentityTab.vue` 优先显示 `bvid`、改填新 ID 时清除旧 ID 并沿用分 P 与时间；对 `bas.js` 因 `0s` 丢失 `time` 的 `seek` 目标安全还原为 `timeMs: 0`）。若检测到满足签名约束的编译器隐藏支架（`<name>_scale` 零宽字符 `def text` 且 `textShadow = 0`、仅含 `x`/`y` 动画、唯一子 `button` 原位 `0%/0%/scale=1` 且不含 `x`/`y` 动画），自动将其 `x`/`y`/`scale`/`zIndex` 与位移段折叠回子 `button` 对象，不产生多余文本片段。接着经 `resolveDelayedReveal` 检测 `attrs.alpha === 0` 且在 `[0, T)` 内对象及支架仅存在空等待 `set {}`、并在 `T > 0` 处由无冲突 `0s` `set { alpha = V }` 瞬时显现或单段淡入起播的模式，剥离前导等待记为 `startTimeOffsetMs = T`、扣减 `durationMs` 并平移剩余分段（`0s` 瞬时显现同时写入 `resource.opacity = V`）。
4. `buildKeyframesFromSegments` 合并片段动画：
   - BAS 导入按原始时长累加串联游标，`expandSetNode` 将每段的绝对起止时刻量化到 `0.1ms`，声明的 `def.duration` 在正值时同样经 `roundKeyframeTime` 对齐到 `0.1ms`（避免秒转毫秒的浮点尾差，也不把极小正值回退成默认 4s）；省略 `duration` 时使用对象最后有效 set 的结束时刻，仅在无有效 set 时回退默认 4s。显式时长通过 `untilMs` 封口并丢弃超界段。`roundSampleTime` 使用同一 `roundKeyframeTime` 精度，避免相邻短缓动段被误判为并行冲突。旧工程动画迁移保留原整毫秒采样。
   - 不可动画属性仅在 `0ms` 出现一次且段长为 `0s`（瞬时初值）时无告警并入初始资源，否则发出 `unsupportedAnimation` 警告；`text`/`button`/`path` 的 `alpha`（`opacity`）均支持无损导入为关键帧；
   - 通过 `planKeyframeSamplingAndEasings` 检测各原子时间区间内的并行缓动一致性：单链或同区间同缓动（预设、`cubic-bezier(...)` 与 `steps(...)` / `step-start` / `step-end`）直接无损写入 `keyframe.easing`；被跨链边界切分或与其他缓动并行的 `steps(...)` 段按 `0.1ms` 阶梯跳变前后点对精确保留平台保持语义（不触发 `easingApproximated`）；仅当并行连续曲线在同一区间混用不同非阶梯缓动、使用不支持的缓动或触发过冲细分退化时，回退 `EASING_SAMPLE_INTERVAL_MS`（`100ms`）采样并记录 `easingApproximated` 警告；
   - 瞬时属性（`INSTANT_PROPERTY_KEYS`：`content`/`text`/`fontSize`）与零时长段起点标记 `step`（若同时刻存在进行中的连续动画则保持 `linear` 防冻结）；混用 `px`/`%` 的 `fontSize`、`width`、`height` 以参考画布换算为百分比，未声明文本颜色以 `BAS_TEXT_DEFAULTS.color` 作为插值起点；
   - 校验 `parentName` 仅允许指向同批次 `text` 对象，否则警告 `invalidParent` 并剥离。
5. Store 层 `src/stores/timeline/basImport.ts` 的 `importBasObjects` 将单对象按 `startTimeMs + (object.startTimeOffsetMs ?? 0)` 插入轨道、多对象打组为 `TimelineGroupClip`（组内子片段起点设为 `object.startTimeOffsetMs ?? 0`，组时长由 `getTimelineDuration(childTracks)` 推导），建立 `parentClipId` 后调用 `compileTimelineToBas` 回编译校验，失败则整体回滚；SVG 矢量导入则走 `src/stores/timeline/svgImport.ts` 的 `importSvgPaths` 同步批量写入实现单次原子撤销。

### 3. SVG 路径简化、合并与拆分

- `src/core/svgPath.ts` 的 `simplifySvgPath` 接受 `d`、`viewBox`、局部容差和小数位数（0–3，默认 2）。严格解析完整输入并按 `M` 分段；在删点前展开相对坐标与 `S/T` 反射控制点。相邻同向贝塞尔按接缝切柄反推细分参数，比较重新细分后的控制多边形并累计误差。近直曲线与折线合并时，在容差中扣除曲线到弦的误差，再做迭代 RDP。量化单独发生在末尾，过低精度可能移动拐角。每段至少保留两个不同锚点，闭合段至少三个；必要时回退并细分曲线。无法保留拓扑或输入不完整时返回 `null`，成功时返回 `d` 及前后节点数、字符数。
- `mergePathDanmusToCompound` 和 `splitCompoundPathDanmu` 使用工程画布换算百分比尺寸，按只读 `public/bas.js` 的 `DefPath` 规则处理仅宽、仅高、无尺寸时截断视口宽度、`scale || 1` 和 `xMidYMid meet` 居中。无视口时只应用缩放和位移。文本子级的位置使用父文本测量尺寸，宽高仍按画布换算。`applyTransformToPathD` 在复合路径模式始终展开初始相对 `m`，并保留两次投影之间的精度。`computeAutoPathViewBox` 计算含描边的范围，输出零原点视口、百分比位置与宽度、单位缩放，窄视口同步放大路径与描边。
- 合并取首选样式；复合路径遵循 SVG 非零环绕，重叠轮廓可能改变填充。拆分仅计算有效绘制子路径，各部件独立填充，孔洞可能变为实心。超过 `MAX_SVG_IMPORT_PATHS` 返回 `limit` 和实际数量，不截断。`tests/svg-path.test.ts` 使用 `docs/document/guide.md` 的九段图标、混合尺寸和真实 BAS 解析器验证，运行 `pnpm test:compiler`。

`addArcBounds` 计算旋转椭圆在实际扫过角度内的横纵极值，避免重新裁边时漏掉弧顶。合并与拆分和钢笔一样按 SVG 默认斜接限制为尖角留边，描边粗细仍按原投影换算。`computeAutoPathViewBox` 为合并与拆分设置 `minHeight` 为 0.001，避免三位小数舍入让极薄图形失效。`compactProjectedContour` 在两次投影后按轮廓去掉换算产生的尾数；圆弧或会产生坐标重合的轮廓保留投影精度。简化后再清理一次因舍入而重合的零长段；若弧半径会变为零，提示提高精度。

---

### 3. ASS/SSA → 可编辑文本与矢量片段

1. `parseAss` 按 `[Script Info]` 的 `PlayResX/Y`、`[V4+ Styles]` / `[V4 Styles]` 与 `[Events]` 的列名解析。自定义 `Format` 从两端分离固定列，保留 `Text` 内的逗号。沿用 `AlphaLevel`、`BorderStyle = 3` 底框过滤、`&HAABBGGRR` 转色及文字字号/描边换算。每行保留首段文字样式和各绘图段自己的画笔。按时间稳定排序，文字与图形合计上限 300 条，截断后才计算动画。
2. `Alignment` / `\a` / `\an` 决定九点锚位。首个有效 `\pos` 或 `\move` 决定位置。四参或两时间均为零的移动覆盖全程；六参时先排序并钳制到片段，起动前保持原位。`\frx`、`\fry` 保留符号，`\fr`、`\frz` 取反。`ScaleX/Y` 默认 100，省略行内参数时恢复基础样式。同一时段、同一指数的 `\fscx`、`\fscy` 先合并，文字两轴差超过 `1e-3` 时以几何均值转为单一 `scale` 并提示。
3. `assFadeTransitions` 把 `\fad`（超长按比例压缩）与七参 `\fade`（`1 - alpha / 255`）转为包络，与静态或变化中的不透明度相乘。`\t` 的零到三个数值参数指定时间和正指数，可变更主色、透明度、三轴旋转和缩放。`buildAssAnimation` 在同一时间点合成各通道，输出 `SubtitleCue.animation.initial` 和局部 `keyframes`。指数 1 用线性插值，单一曲线在 `[0.25, 4]` 内拟合 `cubic-bezier`，同文件内按指数复用。超界指数、不同曲线并行或同一属性叠加时按时间和幂函数值域分段线性近似。
4. `parseAssDrawing` 把 `\p<n>` 的 `m/n/l/b/c` 转为 SVG `M/L/C/Z`，`m` 先闭合开放子路径，`n` 保持开放。坐标除以 `2^(n-1)` 后应用两轴静态缩放。`computeAutoPathViewBox` 包含描边；局部放大窄框时同步放大描边，换算画布尺寸时除回放大因子。按包围盒、锚点和 `\pbo` 偏移移动起止点，输出左上角及宽度百分比。填充与描边分别存颜色和透明度，外层只施加位移和淡化。
5. `\k`、文字分段样式、`\t` 内 `\fs`/`\bord`/`\blur`、绘图旋转与绘图 `\t` 等不支持项按原始行计一次 `assTagsStripped`。样条 `s/p` 跳过并警告，保留可用命令；无效图形不会变成字幕。整行没有可用文字或图形时才计 `skippedCues`。验证见 `tests/subtitle-import.test.ts`。

### 4. B 站弹幕 XML → 编辑器模型

1. `ResourcesHeader.vue` 的文件按钮、`ResourcesPanel.vue` 的 `.xml` 拖放共用 `BilibiliXmlImportDialog.vue`。拖放先于桌面音频路径检查。两端都只读取本地文件的字节，无新增 IPC 或网络请求。文件、编码、筛选或画布变化会使旧预览失效，关闭时丢弃异步读取结果。
2. `src/core/bilibiliXmlImport.ts` 的 `parseBilibiliXml` 复用 `decodeSubtitleBytes`（BOM、严格 UTF-8、GBK 回退及手动选择），扫描 `<d>` 的 `p` 属性和正文。忽略注释，保留 CDATA 原文，普通文本只解码一次 XML 预定义及数字实体，清理 BAS 禁止的控制字符。起始标签缺引号或右尖括号、缺少结束标签均计入 `malformedEntry`，从下一条恢复。不支持的模式单独计数，模式 8 不执行。
3. `prepareXmlImport` 按起播时间的闭区间和模式筛选，稳定排序后只处理前 `MAX_XML_IMPORT_ITEMS`（300）条，截断数量见 `truncatedItems`；达到 `LARGE_XML_IMPORT_THRESHOLD`（100）提示预览负担。默认选存在的模式 9、7；两者皆无时选存在的普通弹幕。四个类别的统计来自文件，预览条目和片段数来自实际转换结果。
4. 模式 9 每条独立执行 `parseBasDSL` → `convertParsedBas`，用工程尺寸换算坐标，保留 `stime` 的 0.1ms 精度和对象内部 `startTimeOffsetMs`。按条目隔离同名对象和父子关系，先校验临时轨道，语法错误、无对象或工程校验失败只跳过当前脚本，兼容性警告单独汇总。
5. 模式 7 解析 JSON 数组，兼容字符串内换行、`/n` 和缺省尾项。自动模式按每对坐标绝对值均不超过 1 判为比例，可强制比例或像素；像素参照可选 560×420（默认）、672×438 或工程画布。模式 7 与普通弹幕可按同一参照宽度转换百分比字号。左上锚点、颜色、字体、阴影、Z/Y 旋转及透明度写入标准文本模型。位移按延迟、时长和生命周期截取，折线按舞台像素弧长分配时间；无效折线退回起止坐标并告警。`ease-out` 通过 `sliceEasingRange` 截取，遇并行线性淡变时自适应细分，按段中点透明度误差 0.0005 控制近似精度。
6. 模式 1/6 在 `100%` 与估算负字宽间反向穿越，4/5 水平居中。共用按字号与行数估高的泳道，底部自下而上，其余自上而下，默认停留 4 秒。超出可用高度会提示可能重叠。轨道打包与事务边界见 [编辑器状态管理](editor-state-audio.md)。
### SVG 样式、实例与单路径回导

- `src/utils/svgImport.ts` 的 `parseSvgMarkup` 用独立 XML 文档建立 ID 索引并按文档顺序收集所有 `<style>`。只读取数据，不把样式表或源元素插入页面。`src/core/svgStyle.ts` 的 `parseSvgStyleSheets` 跳过注释、分号及配平块形式的 at-rule，支持逗号分组、通配、标签、类、多类、ID、复合、后代和直接子代选择器。`cascadeSvgStyle` 在源节点上匹配，表现属性作为初值，声明按 `!important`、行内优先级、ID/类/标签特指度、出现顺序决定胜者；不加载外部样式或执行脚本。
- `inheritSvgStyle` 按实例继承填充、描边、各自透明度、描边宽度、`color` 和 `visibility`，逐层相乘 `opacity`。`display:none` 停止遍历，`visibility:hidden` 允许后代重新声明可见。`parseSvgColor` 识别 148 个 CSS 命名色、十六进制、RGB 和 HSL（逗号或空格加斜线，角度可用 deg/rad/grad/turn）。`currentColor` 到绘制节点才按有效 `color` 解析，默认黑色。
- `defs`、未实例化的 `symbol` 不直接绘制。`use` 只展开本文档的 `href="#id"` 或 `xlink:href`。变换按父矩阵 × use 变换 × x/y 平移 × 符号视口映射合成；`symbol` 使用 `xMidYMid meet`，零尺寸跳过。实例继承自 `use`，引用目标的显式声明优先。未用的渐变定义不告警，实际使用 `url(...)` 画刷时发出 `unsupportedPaint`。
- `parseSvgMarkup` 用显式栈按文档顺序遍历，源节点的声明和几何可复用，实例的颜色、透明度和变换分别计算。外部、缺失、循环、超过 16 层的引用及超过 4096 个实例节点的展开触发 `unsupportedElement`。该节点预算也限制空子树的扇出。`pathLimitExceeded` 按已遍历到的有效路径计数，最多变换并保留前 64 条。`maxPaths` 可降低上限，非有限值回退到 64。
- SVG 和位图共用的 `importSvgPaths` 在创建素材前复查当前分组及所有祖先分组的轨道锁。任一轨道锁定时抛出本地化错误，不改变素材、时间轴或选区。
- `src/core/svgPath.ts` 的 `serializePathDanmuToSvg` 生成带命名空间、宽高和 `viewBox` 的单路径文件。保留本地路径坐标与可见填充、描边和独立透明度，关闭的画刷写 `none`，属性值做 XML 转义。缺失或无效的 `viewBox` 由 `computeAutoPathViewBox` 推导；极窄路径同步放大坐标和描边。重导入沿用原有的画布居中、百分比宽度及微小视框保护规则。文件不含时间轴位置、关键帧、特效或工程元数据。选区规则见[编辑器状态](editor-state-audio.md)，双端保存见[桌面壳与国际化](desktop-shell-i18n.md)。

### 离线图片转路径

`ResourcesHeader.vue` 打开 `RasterToPathDialog.vue`，`ResourcesPanel.vue` 也在桌面音频路径检查前接收图片拖放。弹窗支持选图、拖放和粘贴。`src/utils/rasterImage.ts` 校验位图文件头并解码 PNG、JPEG、WebP、GIF 静帧。`useRasterPreview` 仅在当前弹窗保留原图；调参防抖后通过 Canvas 2D 读取有上限的工作网格，转移像素缓冲到 `src/utils/raster.worker.ts`。重选或关闭会使旧解码失效、终止旧 Worker 并释放位图。原图预览最长边为 2048，转换从解码结果独立采样。

- `src/core/rasterToPath.ts` 的 `rasterToPath` 接收 RGBA 数据和画布尺寸。最长边限制不会放大小图。像素画用最近邻，网格上限可设 8–64，按 Alpha 阈值舍弃背景，保留 1–16 色，超出才做按采样频次加权的 Median-Cut。`src/core/rasterContours.ts` 的 `pixelContours` 跳过同色内边，对角接触优先右转，每色一条 `M/H/V/Z` 复合路径，内外环绕向相反。
- 描摹模式最长边上限 64–256。透明度或亮度差用于单色剪影，亮度反选仍排除透明背景；多色分层量化到 2–8 色，按面积降序叠印，下层覆盖后续色块以防露底。`removeSpeckles` 过滤小于阈值的四连通色块，`traceContours` 使用 Marching Squares 和中心均值裁决鞍点，`serializeContours` 在闭环上做 RDP 简化并可用二次贝塞尔拟合。整数输出同步扩大坐标和 `viewBox`，避免小轮廓取整退化。
- 各层使用同一个单空格 `viewBox`（宽高至少为 1）和百分比位置、宽度，按工程画布宽 40%、高 60% 的边界等比居中，受 `MAX_SVG_IMPORT_PATHS` 限制。宽度使用六位有效数字，避免极宽画布中的单列图片被舍入为零。预览给出调色板、节点数和 `compileClipToBas` + `computeBasCodeStats` 估算的新增可读 BAS 字符数；超过 12 / 20 Ki 字符分级提示，不截断路径。解码或计算失败、没有可见轮廓、分组锁定时不入轨。
- 确认时向当前素材箱和当前时间轴播放头一次提交 `importSvgPaths`，复用其单片段或分组创建、回编译与回滚。一次撤销还原素材和轨道；工程只保存普通路径，不保存图片或转换设置，Schema 不变。

验证：`node --import tsx --test tests/raster-to-path.test.ts`；双端交互见[端到端测试系统](e2e-testing.md)。

## 重要不变量、失败语义与边界条件

- **变速预览**：`src/utils/bas.ts` 的 `VirtualClock.setRate` 用同一次单调时间采样结算旧速度，再按新速度推进。运行中的 `timeSyncFunc` 同步外部引擎的 `cTime`、`time0` 和 `startTime`，保留 `updateTime` 维护的 `pTime`，避免墙钟与工程时间相差超过一秒时清屏。`BasService.setPlaybackRate` 仅更新 BAS 舞台子树的 Web Animations 播放速率，正负延迟、寿命与瞬时属性切换仍由原动画处理。变速时起播、跳转、调整尺寸、恢复可见后立即同步，`MutationObserver` 补齐后续插入的弹幕；恢复原速、`reset` 或 `dispose` 时断开观察器。原速下拖动播放头不扫描动画列表。
- **文本锚点与位置**：`src/core/canvasAnchor.ts` 的 `computeAnchorPositionDeltaPercent` 按 `DefText` 内层百分比平移、外层缩放与 Z 轴旋转的顺序计算位移。未投影的弹幕局部尺寸和变换用于计算，摄像机在之后统一投影。独立文本以实际画布为坐标系；子文本以父定义的静态 `defSize` 为坐标系，缺少有效参照时仅改锚点。`PreviewPanel.vue` 的画布轮廓不占布局尺寸，保证 `.bas-danmaku` 的百分比参照与工程宽高相同。`buildAnchorCompensationPatch` 通过 `toPercentCoordinate` 量化到四位小数。仅使用已有的 `anchorX`、`anchorY`、`x`、`y` 字段，不改变 BAS 语法或导入约定。

- **严禁修改 `public/bas.js`**：所有兼容工作（如 `VirtualClock` 解决暂停恢复弹幕消失、`noRefresh: true` 解决拖拽播放双绘制、通道合流规避 `setsIntervals` 冲突）必须在应用层或编译器完成。
- **对象名碰撞防护**：`basNameForClip` 对合法标识符且不以 `encoded_` 开头的 ID 输出 `obj_<id>`，其余编码为 `obj_encoded_<hex>`，防止不同 clip ID 碰撞。
- **导入生命周期与通道裁决**：`convertParsedBas` 对省略 `duration` 的对象仅在没有有效 set 时使用 4000ms 默认值；显式时长封口后不保留超界关键帧。不同顶层 group 的重叠属性按 `transform`（x/y/scale/rotateX/rotateY/rotateZ）、`alpha`、`color` 和独立属性通道检测，后组覆盖早组并产生 `channelConflictDropped` 结构化警告。
- **compact 名称与字面量约束**：compact 模式使用稳定短对象名、单行 `def` 与最短合法字面量，保留字符串转义、父子映射、支架命名与行定位；默认 readable 输出行为保持不变。\n- **瞬时属性独立段与 `transience` 时序对齐**：`content`/`text`/`fontSize` 在 `bas.js` 中为段首瞬间切换，编译器将其拆分为独立 `0s` `then set`；由于 `public/bas.js` `animationCallback` 共享单一 `endProgress[name]` 计数器并在任意 CSS `animationend` 时按 `def2set` 顺序读取 `transience`，含瞬时属性的并发链必须经 `resolveTransienceSafeChains` 合并或重排以保证 `isTransienceScheduleSafe` 成立，防止 `alpha`/`color` 短动画提前触发后续文本/字号切换。`encodeBasString` 除 `\n`/`\t` 外拒绝控制字符。
- **混合单位插值保护**：`interpolateValue` 遇到 `x`/`y` 混用百分比与像素值且未提供 `KeyframeReferenceSize` 时显式抛错，不静默猜测。
- **单片段编译限制**：`compileClipToBas` 显式拒绝 `group`、`camera` 及带 `parentClipId` 的片段，这类片段必须走 `compileTimelineToBas`。
- **Golden 快照双向闭环**：`tests/compiler-golden.test.ts` 不仅比对 `.bas` 快照，还会把编译产物喂给真实 `parseBas` → `convertParsedBas` → 比对 `.import.json` 快照，防止“编得出来但解析报错或往返漂移”。

---

## 参数化图形、镂空遮罩与路径反转

- `src/core/parametricShapes.ts` 的 `buildParametricShapePath` 接收 `ParametricShapeSpec` 与工程画布，输出居中的圆角矩形、多边形或星形、圆环或扇区、气泡、箭头、四角框或准星。相邻四角半径按最紧的边等比缩小；气泡的尖角计入 `viewBox`。整环的外圈与内圈各有两段方向相反的 `A`，弧段用径向边连接。生成的路径与单空格 `viewBox` 最多保留三位小数，逻辑宽至少为 1。显示宽度小于画布的 1% 时使用六位有效数字，防止窄图形被舍入为零。
- `buildScreenCutoutMaskPath` 用 `H = 100 × 画布高 / 画布宽`。固定画幅的外框是 `0 0 100 H`，位置为 `0%,0%`，宽为 `100%`；可平移遮罩的外框是 `-100 -H 300 3H`，位置为 `-100%,-100%`，宽为 `300%`。仅写宽度，由 SVG 等比推导高度。16:9 的聚光灯使用 `-100 -56.25 300 168.75`；保持单位缩放时，普通 `x`、`y` 关键帧各在 `[-200%, 0%]` 内移动，外框持续覆盖画布。固定画幅支持 2.35:1、2.39:1、4:3、1:1 或四边百分比与圆角，聚光灯可选圆、椭圆、圆角矩形或星形。默认黑色填充、不透明度 0.75、无描边。
- `src/core/svgPath.ts` 的 `sampleSvgSubpath` 对直线取端点，对贝塞尔和椭圆弧分 64 段采样；`computeSvgSubpathSignedArea` 按屏幕坐标计算有向面积，顺时针为正。`reverseSvgSubpathCommands` 对单条绝对命令序列反向，显式展开 `S/T` 的反射控制点，交换三次曲线控制点并翻转圆弧 `sweep`，保留开闭状态。采样只用于判向与包含测试，输出保留曲线。
- `invertPathDanmuToCutoutMask` 与 SVG 导出共用 `parseViewBox` 的严格模式，拒绝含多余字符的视口参数。反转以 `projectPathPointToCanvas` 的 `xMidYMid meet`、位置和缩放映射到画布后再量化。宽高保留原始精度；视口短边小于一个逻辑单位时，按相同整数倍放大内孔、外框与 `viewBox`，保持实际画面比例及百分比位置。无 `viewBox` 时按原坐标缩放；非法视口、无效命令及无面积的轮廓无法生成遮罩，返回 `null` 并在弹窗提示。有面积的开放轮廓按 SVG 填充语义自动闭合。对分离及嵌套的轮廓，按祖先环绕数保留填充变化的边界：逆时针孔抵消顺时针外框，顺时针岛恢复填充，同向嵌套不会额外开孔。相交或自交轮廓没有布尔裁剪步骤，需查看预览确认效果。
- `compileTimelineToBas` 直接编译标准单条 `def path`。参数草稿、遮罩种类及反转标记均不落盘，沿用现有工程版本、节点编辑、胶片条及运行时。`pnpm test:compiler` 含 `tests/parametric-shapes.test.ts`、`tests/svg-path.test.ts` 与 `tests/compiler-golden.test.ts`，用真实 `parseBas` 与 `convertParsedBas` 核对六类图形、固定画幅、带位移动画的聚光灯与反转遮罩。
## 钢笔路径与 BAS 几何

`src/core/svgPath.ts` 的 `penPathData` 按画布锚点先后顺序连接 `L` 或 `C`，有出柄或入柄时使用三次贝塞尔，另一侧缺柄时用端点本身。闭合时有柄的末段显式回到起点，再写 `Z`。`buildPenPath` 忽略无效坐标、无效画布尺寸及按路径精度取整后不足两个不同点的草稿。用 `computeAutoPathViewBox` 包含曲线极值和尖角描边，平移 `d` 至原点为零的局部空间，宽高向上取整，避免 `DefPath` 隐式宽度截断引起的缩放。移出的原点经 `toPercentCoordinate` 保存为 `x`/`y`。开放路径只描边，闭合路径另加半透明填充。输出沿用现有 `PathDanmu`、编译和节点编辑链路；回归验证见 `tests/svg-path.test.ts`。

## 手绘复合路径

`src/core/freehandPath.ts` 的 `fitFreehandStrokesToPath` 接收画布坐标与每笔抬笔时的缩放倍率。先剔除距离过近的点，在转向至少 60° 处保留折角，其余点用三点加权平均预滤波。`fitSpan` 按弦长参数化，在端点切向上解两个控制柄长度，用保留一位小数的三次贝塞尔对照未平滑的采样点；超过 1–12 画布像素的容差预算则从最大误差处拆分，递归过深时改为二分。无有效线段时返回 `null`。启用闭合时，每笔至少三个点、累计长度至少 24 屏幕像素且终点距起点小于 8 屏幕像素，才追加 `Z`。

多笔共用一条 `M/C/Z` 路径。`strokeBounds` 在曲线极值外预留 `ceil(borderWidth / 2 + 1)`，无描边时为零；锐角另计 SVG 默认斜接尖端。将边界向外取整，平移路径至局部原点，`viewBox` 宽高至少 1。`x`、`y`、`width` 按与 BAS 一致的舞台尺寸调用 `toPercentCoordinate`。按当前起点及标准短名调用 `compileClipToBas` 估算单对象可读代码字符数，结果同时返回锚点和三次曲线段数。仅标准 `PathDanmu` 进入工程，后续节点编辑、镜像、旋转、导出与回导复用普通路径链路。

## Work-area export contract

`compileTimelineToBas` with `scope: "workArea"` clips the `[In, Out)` window in a compile-only copy, shifts implicit base time across In, and leaves the source timeline unchanged. An empty work area is surfaced by `BasExportDialog.vue` as an explicit empty export state with disabled actions.

## 沿路径运动（#126）

`src/core/svgPath.ts` 的 `getSvgSubpathCurves` 复用节点编辑的绝对段、反射控制柄和弧心参数。`src/core/followPath.ts` 的 `vectorArcTables` 按 `DefPath` 的宽高、比例和单边尺寸回推规则，经 `projectPathPointToCanvas` 做 `xMidYMid meet` 映射，在画布像素空间累计弧长。零长度段跳过，闭合边参与，保留原始子路径编号。未给宽高时按整数 viewBox 宽度；无 viewBox 时按原点缩放。

`planFollowPath` 让曲线预设和工程路径共用弧长采样，先用 `evaluateEasing` 计算整体进度，再映射到正向或逆向的弧长区间。切线按像素计算并展开连续角度；只对 `ANIMATABLE_KEYS_BY_TYPE` 含 `rotateZ` 的目标写入朝向。固定 4–60 段，自适应同时控制同一时刻的像素偏差与转角偏差，保留变速直线上的必要点。最终输出标准的百分比坐标、线性微段和可选角度，BAS 编译、导入与 v7 格式沿用现有契约。`node --import tsx --test tests/follow-path.test.ts` 通过真实解析器校验圆周和贝塞尔的时间、位置与旋转往返。

## 阵列路径旋转

`src/core/svgPath.ts` 的 `rotateSvgPathGeometry` 以规范化 `viewBox` 中心旋转，无视口时以路径包围盒中心旋转。`applyTransformToPathD` 在高精度模式下对弧线端点、半径和轴角使用与起点一致的精度，避免直径两端舍入后产生弧心偏移。`computeAutoPathViewBox` 包含描边斜接留白；宽度不足 1 时同步放大几何、视口和描边，显示尺寸扣除放大倍率。无有效几何时拒绝整批旋转。

`DefPath` 仅给一个尺寸时按视口比例推导另一个，都未提供时取视口宽度的整数部分；无视口时忽略宽高。旋转后的宽高分别按新旧视口比换算，显式百分比保持百分比；中心补偿计入原有留白和 `xMidYMid meet` 的等比映射。`src/core/arrayCloner.ts` 将补偿乘实例缩放后换回工程百分比，同步加到基态及已有位置关键帧。各副本覆盖 `d`、`viewBox`、显示尺寸与必要的描边宽度，共享路径母版样式。输出仍是标准 `def path`，不引入旋转支架或路径动态缩放。对应测试为 `tests/array-cloner.test.ts` 和 `e2e/web/array-cloner.spec.ts`。

## Verification

```sh
pnpm test:compiler      # 属性注册表、编译器/导入 golden（含真实 public/bas.js）、旧动画迁移、3D 摄像机
node --import tsx --test tests/bas-templates.test.ts  # 模板、净收益、真实运行时预处理与回导
node --import tsx --test tests/bilibili-xml-import.test.ts  # XML 编码、转换、V7 往返和真实 BAS 解析
pnpm test:architecture  # src/core 与 src/types 纯度边界
pnpm test:guards        # BAS 默认值与 public/bas.js 一致性、属性与特效互斥等跨层守卫
pnpm type-check
node --import tsx --test tests/svg-path.test.ts  # 含样式、符号引用与单路径 SVG 往返
```

有意变更编译或导入输出时，仅在人工审阅全部 diff 后刷新快照：

```sh
UPDATE_GOLDEN=1 pnpm test:compiler
```
