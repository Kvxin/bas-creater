# BAS 编译与导入（含弹幕属性注册表与关键帧）

## 职责与边界（Source of Truth）

本子系统负责 DanmakuCut 编辑器数据模型与 B 站 BAS 高级弹幕 DSL 之间的双向转换，全部核心纯逻辑位于 `src/core/`，严禁依赖 Vue、Pinia、i18n、浏览器全局或 Tauri（由 `tests/architecture.test.ts` 守卫）。

| 概念 | 唯一事实源（文件与符号） | 约束说明 |
| --- | --- | --- |
| **弹幕属性注册表** | `src/core/danmuProperties.ts`（`DANMU_PROPERTY_LIST`、`DANMU_PROPERTY_BY_KEY`、`DEFINITION_FIELDS_BY_TYPE`、`IMPORTABLE_FIELDS_BY_TYPE`、`ANIMATABLE_KEYS_BY_TYPE`、`INSTANT_PROPERTY_KEYS`、`NUMERIC_INTERPOLATION_KEYS`、`toBasPropertyKey`、`toEditorPropertyKey`） | 编译器、导入器、默认值与关键帧插值的统一真源；维护 `opacity ↔ alpha`、`parentId ↔ parent`、`durationMs ↔ duration` 别名映射；`button`/`path` 排除 `bas.js` 无效的 `rotateX`/`rotateY`/`rotateZ`；列表顺序固定了可动画属性遍历顺序以稳定 golden 快照 |
| **画布变换几何归一化** | `src/core/canvasTransform.ts`（`resolveBasAppliedPathScale`、`normalizeMeasuredDanmuRect`、`resolveCanvasDraftTransformFields`、`isDanmuCanvasTransformUnsupported`、`buildActualElementTransform`）、`src/components/editor/controls/TransformControls.vue`（`observeStageMutations`、`handleStageAnimationEnd`、`scheduleStageSync`） | 对齐 `public/bas.js` 真实 DOM 盒模型：带非空 `viewBox` 的 `DefPath` 按 `measured / appliedScale` 还原基态尺寸防 `scale²` 双重缩放，拖拽仅输出 `translate`、缩放输出 `draft.scale / appliedScale` 相对倍率，非文本弹幕统一归零旋转与锚点且不被残留 `rotateX/Y` 误锁；当独立 `button` 导出为 `<varName>_scale` 支架时，布局尺寸仍测量内层按钮容器，手势预览变换绑定外层支架节点并暂时屏蔽 `@keyframes` 动画以防双重变换或动画锁死；舞台同步同时监听 DOM `childList` 变更与 `.bas-danmaku-item` 的 `animationend`（覆盖 `bas.js` `transience` 仅改写 `style.fontSize` 而不触发 `childList` 变更的场景） |
| **百分比坐标换算** | `src/core/coordinates.ts`（`COORDINATE_FIELDS`、`DEFAULT_COORDINATE_REFERENCE`、`toPercentCoordinate`、`normalizeCoordinates`） | 自 Schema v4 起，`x`/`y` 仅保存百分比字符串（`toFixed(4)` + `%`），禁止写入像素值；数值/`px` 统一按 `CoordinateReferenceSize`（默认 `800×450`）换算 |
| **BAS 运行时默认值** | `src/core/danmuDefaults.ts`（`BAS_DEFAULT_TEXT`、`BAS_COMMON_DEFAULTS`、`BAS_TEXT_DEFAULTS`、`BAS_BUTTON_DEFAULTS`、`BAS_PATH_DEFAULTS`、`getBasDanmuDefaults`、`isDanmuFieldBasDefault`、`normalizeColor`） | 严格对齐 `public/bas.js` 内部默认值；**禁止随界面语言本地化**，编译省略默认字段完全依赖它 |
| **弹幕工厂** | `src/core/danmuFactory.ts`（`createTextDanmu`、`createButtonDanmu`、`createPathDanmu`、`createDanmuByKey`） | 语言无关构造；`createPathDanmu` 默认补齐 `viewBox: "0 0 100 100"`；本地化默认文案由 `src/stores/danmu.ts`（`localizedIdentity`）在新建时传入 |
| **原生缓动曲线** | `src/core/easing.ts`（`EASING_PRESETS`、`STEPS_POSITIONS`、`BEZIER_QUICK_CURVES`、`parseCubicBezier`、`formatCubicBezier`、`parseStepsEasing`、`formatStepsEasing`、`normalizeStepsPosition`、`isStepsEasing`、`evaluateStepsEasing`、`getStepsJumpEvents`、`getStepsJumpTimesMs`、`canonicalizeEasing`、`isValidEasing`、`reverseCubicBezier`、`reverseEasing`、`evaluateEasing`、`sliceEasingRange`、`splitEasingAtTime`、`getCubicBezierViewport`、`bezierPointToCanvas`、`canvasPointToBezier`、`buildCubicBezierSvgPath`）、`src/components/editor/properties/CubicBezierEditor.vue`、`src/components/editor/properties/StepsEasingEditor.vue` | 统一支持标准预设、`cubic-bezier(x1, y1, x2, y2)` 与 `steps(<count>[, <pos>])` / `step-start` / `step-end`（含时间/数值双向反转对称对偶映射，三次贝塞尔对偶控制点与 `steps(n, start) <-> steps(n, end)`）；保留过冲曲线真实 `y`（属性级钳制在调用侧完成），严格按 CSS Easing Level 1 求值 `jump-start`/`jump-end`/`jump-none`/`jump-both`，提供 De Casteljau 任意区间细分与阶梯跳变时刻离散展开辅助；属性面板提供可视化三次贝塞尔画布与紧凑阶梯步数/跳变位置编辑器（含实时缓动预览轨） |
| **SVG 矢量路径核心与导入** | `src/core/svgPath.ts`（`SVG_PATH_PRESETS`、`rectToPathD`、`circleToPathD`、`ellipseToPathD`、`lineToPathD`、`polylineToPathD`、`polygonToPathD`、`computePathBoundingBox`、`computeAutoPathViewBox`、`normalizeViewBoxString`、`parseSvgColor`、`parseSvgTransform`、`parseSimpleSvgTransform`、`composeSvgTransforms`、`applyTransformToPathD`、`getSvgTransformScaleFactor`、`isSvgTransformMatrixInvertible`、`normalizeSvgImportElements`、`MAX_SVG_IMPORT_PATHS`、`parseEditableSvgPath`、`serializeEditableSvgPathSegments`、`updateSvgPathPoint`、`constrainPathDragPoint`、`projectPathPointToCanvas`、`unprojectCanvasPointToPath`）、`src/utils/svgImport.ts`（`parseSvgMarkup`） | 纯领域几何/包围盒/颜色/2D 仿射变换烘焙、可编辑路径节点模型与规范化留在 `src/core/`，DOM 解析在 `src/utils/svgImport.ts`；支持 `translate`/`scale`（含非均匀与负缩放镜像）/`rotate`/`skewX`/`skewY`/`matrix` 层叠组合，先将相对命令（含首指令 `m`）还原为绝对坐标再做矩阵映射（旋转/错切展开 `H`/`V` 为 `L`，椭圆弧 `A` 做 SVD 变换并在 `det < 0` 时翻转 `sweep`，描边宽按 `sqrt(\|det\|)` 缩放，奇异或非法语法触发 `unsupportedTransform` 告警）；节点模型将 `M/L/H/V/C/S/Q/T/A/Z` 展开为绝对坐标锚点与贝塞尔控制柄（拖动或受前置位移影响时将 `H/V` 升格为 `L`，保留 `A/S/T` 语义并提供 `Shift` 45° 约束与 `viewBox` `xMidYMid meet` 画布双向投影）；单空格 `viewBox` 与 `width < 1` 自动放大规避 `bas.js` 截断，输出百分比坐标并限制单次导入路径上限 |
| **字幕与歌词解析（.srt / .lrc / .ass / .ssa）** | `src/core/subtitleImport.ts`（`MAX_SUBTITLE_IMPORT_CUES`、`LARGE_SUBTITLE_WARNING_THRESHOLD`、`DEFAULT_ASS_PLAY_RES`、`decodeSubtitleBytes`、`sanitizeSubtitleText`、`parseSrt`、`parseLrc`、`parseAss`、`detectSubtitleFormat`、`parseSubtitleFile`）、`src/stores/timeline/subtitleImport.ts`（`createTimelineSubtitleImport`）、`src/components/dialogs/SubtitleImportDialog.vue` | 纯领域字节编码探测（BOM + 严格 UTF-8 + `GBK`/`Shift_JIS`/`UTF-16` 切换）、HTML 行内标签与 BAS 禁用控制字符清洗、保留原始重叠时间戳、`.lrc` 同时间戳双语合并与空行终止推导；`.ass` / `.ssa` 支持 `[Script Info]`（`PlayResX`/`PlayResY`）、`[V4+ Styles]` / `[V4 Styles]`（含 `AlphaLevel` 与 `BorderStyle = 3` 底框过滤）与 `[Events]` 列名映射、`&HAABBGGRR` 颜色反转与透明度、字号/描边按参考画布缩放、`Alignment`/`\an`/`\a` 锚点与 `\pos(x,y)` 百分比定位、`\frz`（取反适配 CSS 顺时针旋转）与 `\fad` 透明度关键帧夹取映射，并在剥离 `\k`/`\t`/`\move`/`\blur`/`\p1` 矢量绘图文本段及行中局部样式标签时发出 `assTagsStripped` 警告，由 `importSubtitleCues` 自动提取共享 `TextDanmu` 主样式与片段级 `overrides` 单步原子入轨 |
| **关键帧求值与累积** | `src/core/keyframes.ts`（`BASE_KEYFRAME_ID`、`normalizeKeyframes`、`getCumulativeKeyframes`、`getEffectiveKeyframePropertiesAtTime`、`getEffectiveDanmuAtTime`、`interpolateValue`、`validateKeyframesForCompile`） | 支持窗口外有符号 `timeMs`、`baseKeyframeTimeMs` 双侧稀疏累积与 `evaluateEasing` 缓动求值（仅对 `opacity` 与 `color` 做属性级钳制），支撑非破坏性裁剪 |
| **编译器与结构化诊断** | `src/core/compiler.ts`（`compileTimelineToBas`、`compileClipToBas`、`compileDanmuDefinition`、`compileButtonScaleRig`、`danmuToDSL`、`basNameForClip`、`buttonScaleRigNameForClip`、`BUTTON_SCALE_RIG_SUFFIX`、`countScopedExportClips`、`resolveBasParseError`、`formatBasParseError`、`computeBasCodeStats`、`extractBasErrorLineExcerpt`、`BasExportScope`、`BasExportScopeOptions`、`BasDiagnostic`、`BasDiagnosticSeverity`、`BasWarningCode`）、`src/core/buttonTarget.ts`（`BVID_PATTERN`、`isValidBvid`、`isSafeSeekParsedTarget`、`formatVideoTargetId`、`parseVideoTargetId`、`replaceVideoTargetId`）、`src/components/dialogs/BasExportDialog.vue` | 输出标准 BAS DSL（含 `, "<easing>"` 原生缓动、`seek`/`av`（含 `bvid`）/`bangumi` 按钮目标、单空格 `viewBox` 规范化、独立缩放位移按钮 `<varName>_scale` 支架补偿），支持按完整工程 / 当前分组 / 选中片段范围筛选与局部导出起始时间归零（不修改 Store 原始数据），通过 `onDiagnostic` 一次收集带 `clipId` 的错误与非阻塞兼容性警告（`severity: "warning"` 不阻塞预览与导出，支持一键定位片段），支持导出代码预览、一键复制、`.txt`/`.bas` 保存 |
| **BAS 导入器** | `src/core/basImport.ts`（`convertParsedBas`、`buildKeyframesFromSegments`、`resolveDelayedReveal`、`expandSetNode`、`decodeBasText`、`parseStartTimeInput`、`formatStartTimeInput`）、`src/components/dialogs/BasImportDialog.vue` | 将 `public/bas.js` 解析树转为资源、关键帧与警告；识别标准延时显隐前置空等待并还原为 `startTimeOffsetMs`（含 `0s` 瞬时显现与无前导动画的延时淡入），保留单链/同缓动无损 `keyframe.easing`（含 `steps(...)` / `step-start` / `step-end`），兜底恢复被拒绝 `alpha` 动画的 `button`/`path` 初始 `opacity`，支持 `seek`/`av`/`bangumi` 目标往返、`1m30s` 复合时间输入、本地 `.bas`/`.txt` 文件载入及语法报错行摘录与选区聚焦 |
| **旧动画迁移** | `src/core/legacyAnimations.ts`（`convertLegacyAnimations`） | 一次性将 v1–v3 工程中的 `clip.animations` 转为关键帧，复用 `buildKeyframesFromSegments` |
| **外部 BAS 引擎边界** | `public/bas.js`（**绝对只读**）、`src/utils/bas.ts`（`BasService`、`BasPlayerAdapter`、`VirtualClock`、`parseBasDSL`）、`tests/helpers/basParser.ts`（`parseBas`） | 浏览器预览与 Node 单测统一走真实 `public/bas.js` 解析器；预览通过可选 `player` 回调接入 `seek` 点击联调并在捕获阶段拦截 `av`/`bangumi` 防止外链弹窗 |

---

## 主运行路径

### 1. 编译链路（时间轴 → BAS DSL）
1. `compileTimelineToBas` 收集音频资源 ID，经 `buildCameraSceneContext` 基于完整工程轨道构建摄像机上下文，并按 `scope`（`"project"` / `"currentGroup"` / `"selection"`，其中 `"selection"` 自动展开选中的分组并过滤音频与摄像机片段）筛选出待导出片段（保持各片段在根时间轴中的原始绝对 `startTime`）。若启用 `rebaseToZero`（仅对非 `"project"` 局部范围生效），记录范围内最早片段起点 `rebaseOffsetMs`，同时绝不修改原始轨道与片段数据。
2. 过滤音频片段并校验片段 ID 唯一；校验 `parentClipId` 指向同批次可见的 `text` 片段且无环（局部导出仅选中子片段而未包含父文本时沿用该诊断报错并支持定位），将 `parentId` 映射为 `basNameForClip(parentClipId)`。
3. 对每个片段执行 `compileResolvedClip`：
   - **动画窗口投影**：`validateKeyframesForCompile` 通过 `isValidEasing` 校验缓动并拦截不支持属性；存在窗口外关键帧或 `baseKeyframeTimeMs !== 0` 时，无损投影到 `[0, clip.duration]`（在 `0` 处覆盖初值、在 `duration` 处按需插值生成 `__trim_end__`，对被裁断的三次贝塞尔缓动段执行 De Casteljau `sliceEasingRange` 细分，对被窗口裁断的 `steps(...)` 段按 `getStepsJumpTimesMs` 展开可见区间内的离散 `step` 跳变帧以避免退化为平滑线性插值）。
   - **3D 摄像机烘焙与按钮缩放支架**：若片段开启 `threeD` 且无 `parentClipId`，先按原始工程时刻经 `bakeClipWithCamera` 烘焙（保留原时间段内的透视/相机运动轨迹与 `cameraPassthrough` 语义），再在启用 `rebaseToZero` 时将输出起点平移为 `clip.startTime - rebaseOffsetMs`。静态单位相机且零深度段保留原缓动，动态/非单位相机或非零深度下的 `steps(...)` 段将跳变时刻注册为硬切点防止被插值抹平，并按[摄像机采样与曲线压缩规则](camera-3d.md)生成串行变换。`button`/`path` 经 `compileCameraRig` 生成隐藏 `def text <varName>_cam` 支架挂载子元素。若未走 `_cam` 支架的独立 `button` 存在静态 `scale !== 1` 且编译后含 `x`/`y` 关键帧（`public/bas.js` 的 `DefButton` `keyframesTemplate` 仅输出 `translate` 会重置行内 `scale`），`compileButtonScaleRig` 生成零宽字符 `def text <varName>_scale`（`textShadow = 0`）承载 `x`/`y`/`scale`/`zIndex`，原按钮以 `(0%, 0%, scale = 1)` 挂载；若该按钮已绑定用户 `parentClipId`，则保留原层级并发出非阻塞 `buttonScaleLostInMove` 警告。
   - **多通道合流与瞬时时序对齐**：合并特效 `defStyle` 与初始色；若存在 `opacityLimit` 特效或摄像机近裁剪可见度 `< 1`，经 `composeOpacityChains` 将宿主 `opacity` 与特效/近裁剪曲线合流为唯一 `alpha` 链（与特效无重叠且区间内无切分顶点的缓动段直接透传原 `easing`，`steps(...)` 重叠区间按 `getStepsJumpEvents` 生成同时刻跳变点对，连续曲线重叠区间按细步长采样合流，非 `opacity` 通道完整保留原 `easing`）；若特效动态色与宿主 `color` 关键帧冲突，直接报错拦截。当片段含瞬时属性（`content`/`text`/`fontSize`）且同时存在并发 `alpha` / `color` 链时，经 `resolveTransienceSafeChains` / `mergeChainsIntoSerial` 优先合并为单条按结束时刻单调递增的串联 `set ... then set ...` 链（跨链冲突的 `steps(...)` 段展开为零时长 `0s` 跳变事件、跨界连续曲线按 50ms 细采样，无跨界冲突时允许重排链序保真缓动），并通过 `collectTransienceWarnings` 对 `bas.js` `transience` 硬限制（置空串 `""`、父文本动态改 `content`、`fontSize < 12` 与非零锚点/切回 `>= 12`、不可重排并发）发出非阻塞 `severity: "warning"` 诊断（`PreviewPanel.vue` 仅阻断非警告诊断，`BasExportDialog.vue` 以 `warningCount` 提示且不阻塞复制/保存）。
   - **DSL 序列化**：`compileDanmuDefinition` 省略等价于 BAS 默认值的属性；当 `text` 合并特效 `defStyle` 后 `strokeWidth > 0` 且 `strokeColor` 经 `normalizeColor` 归一为 `0` 时，仅在编译期输出 `0x000001`（规避 `public/bas.js` `DefText.getStyleIn` 对 `0` 的 falsy 跳过，不修改编辑器与工程模型）；按钮 `target` 支持 `seek`/`av`（`bvid` 或正整数 `av`）/`bangumi`（`seek.timeMs <= 0` 编译为 `0.001s` 规避 `bas.js` `0s` falsy 丢字段怪癖；`av`/`bangumi` 先过滤 `<= 0` 的 `av`/`seasonId`/`episodeId` 防止 `bas.js` 泄漏 `{ numType, value: 0 }` 对象，仅含 `bvid` 且无正 `av` 时强制输出 `page = <page ?? 1>` 防止被误判为 `seek`，含正 `av` 时仍省略默认 `page = 1`；非法 `bvid` 由编译器抛错拦截；省略 `time <= 0`）；`viewBox` 经 `normalizeViewBoxString` 输出单空格格式；延时片段（`startTime > 0`）写 `alpha = 0` 且 `duration = startTime + duration`，再通过 `set {} <startTime> then set { alpha = <initial> } 0s` 在起点显现；零时长片段补 `set {} 0s` 避免 `bas.js` 默认拉长为 4s；非默认缓动连续段输出 `, "<easing>"`。
4. 通过 `onRange` 记录每个片段的行号区间，供 `formatBasParseError` 将 `bas.js` 语法/通道错误反查回具体 `clipId` 与属性名。

### 2. 导入链路（BAS DSL → 编辑器模型）
1. `parseBasDSL`（浏览器）或 `parseBas`（测试 `node:vm`）执行 `public/bas.js` 输出 `BasParseResult = { defs, sets }`。
2. `convertParsedBas` 按 `referenceSize` 先将 `x`/`y` 数值统一经 `toPercentCoordinate` 转为百分比，再调用 `expandSetNode` 展开 `Parallel`/`Serial`/`Unit` 为绝对时间段，对字符串做 `decodeBasText`（最后解码 `&amp;` 防二次解码），并将按钮 `target` 包装为 `{ seek }` / `{ av }` / `{ bangumi }`（先于 `seek` 分支识别 `bvid` 兼容缺 `page` 与带/不带引号写法、校验 `BVID_PATTERN` 并丢弃非法 `bvid` 与 `< 1` 的 `page`，同时存在 `bvid` 与 `av` 时双字段保留并在 `PropertiesIdentityTab.vue` 优先显示 `bvid`、改填新 ID 时清除旧 ID 并沿用分 P 与时间；对 `bas.js` 因 `0s` 丢失 `time` 的 `seek` 目标安全还原为 `timeMs: 0`）。若检测到满足签名约束的编译器隐藏支架（`<name>_scale` 零宽字符 `def text` 且 `textShadow = 0`、仅含 `x`/`y` 动画、唯一子 `button` 原位 `0%/0%/scale=1` 且不含 `x`/`y` 动画），自动将其 `x`/`y`/`scale`/`zIndex` 与位移段折叠回子 `button` 对象，不产生多余文本片段。接着经 `resolveDelayedReveal` 检测 `attrs.alpha === 0` 且在 `[0, T)` 内对象及支架仅存在空等待 `set {}`、并在 `T > 0` 处由无冲突 `0s` `set { alpha = V }` 瞬时显现或单段淡入起播的模式，剥离前导等待记为 `startTimeOffsetMs = T`、扣减 `durationMs` 并平移剩余分段（`0s` 瞬时显现同时写入 `resource.opacity = V`）。
3. `buildKeyframesFromSegments` 合并片段动画：
   - BAS 导入按原始时长累加串联游标，`expandSetNode` 将每段的绝对起止时刻量化到 `0.1ms`，声明的 `def.duration` 在正值时同样经 `roundKeyframeTime` 对齐到 `0.1ms`（避免秒转毫秒的浮点尾差，也不把极小正值回退成默认 4s）。`roundSampleTime` 使用同一 `roundKeyframeTime` 精度，避免相邻短缓动段被误判为并行冲突。旧工程动画迁移保留原整毫秒采样。
   - 不可动画属性仅在 `0ms` 出现一次且段长为 `0s`（瞬时初值）时无告警并入初始资源，否则发出 `unsupportedAnimation` 警告；当 `button`/`path` 的 `resource.opacity === 0` 且后续提升 `alpha` 的动画被拒绝时，将 `resource.opacity` 兜底恢复为首个正目标值，避免导入元素静默隐形；
   - 通过 `planKeyframeSamplingAndEasings` 检测各原子时间区间内的并行缓动一致性：单链或同区间同缓动（预设、`cubic-bezier(...)` 与 `steps(...)` / `step-start` / `step-end`）直接无损写入 `keyframe.easing`；被跨链边界切分或与其他缓动并行的 `steps(...)` 段按 `0.1ms` 阶梯跳变前后点对精确保留平台保持语义（不触发 `easingApproximated`）；仅当并行连续曲线在同一区间混用不同非阶梯缓动、使用不支持的缓动或触发过冲细分退化时，回退 `EASING_SAMPLE_INTERVAL_MS`（`100ms`）采样并记录 `easingApproximated` 警告；
   - 瞬时属性（`INSTANT_PROPERTY_KEYS`：`content`/`text`/`fontSize`）与零时长段起点标记 `step`（若同时刻存在进行中的连续动画则保持 `linear` 防冻结）；
   - 校验 `parentName` 仅允许指向同批次 `text` 对象，否则警告 `invalidParent` 并剥离。
4. Store 层 `src/stores/timeline/basImport.ts` 的 `importBasObjects` 将单对象按 `startTimeMs + (object.startTimeOffsetMs ?? 0)` 插入轨道、多对象打组为 `TimelineGroupClip`（组内子片段起点设为 `object.startTimeOffsetMs ?? 0`，组时长由 `getTimelineDuration(childTracks)` 推导），建立 `parentClipId` 后调用 `compileTimelineToBas` 回编译校验，失败则整体回滚；SVG 矢量导入则走 `src/stores/timeline/svgImport.ts` 的 `importSvgPaths` 同步批量写入实现单次原子撤销。

---

## 重要不变量、失败语义与边界条件

- **严禁修改 `public/bas.js`**：所有兼容工作（如 `VirtualClock` 解决暂停恢复弹幕消失、`noRefresh: true` 解决拖拽播放双绘制、通道合流规避 `setsIntervals` 冲突）必须在应用层或编译器完成。
- **对象名碰撞防护**：`basNameForClip` 对合法标识符且不以 `encoded_` 开头的 ID 输出 `obj_<id>`，其余编码为 `obj_encoded_<hex>`，防止不同 clip ID 碰撞。
- **瞬时属性独立段与 `transience` 时序对齐**：`content`/`text`/`fontSize` 在 `bas.js` 中为段首瞬间切换，编译器将其拆分为独立 `0s` `then set`；由于 `public/bas.js` `animationCallback` 共享单一 `endProgress[name]` 计数器并在任意 CSS `animationend` 时按 `def2set` 顺序读取 `transience`，含瞬时属性的并发链必须经 `resolveTransienceSafeChains` 合并或重排以保证 `isTransienceScheduleSafe` 成立，防止 `alpha`/`color` 短动画提前触发后续文本/字号切换。`encodeBasString` 除 `\n`/`\t` 外拒绝控制字符。
- **混合单位插值保护**：`interpolateValue` 遇到 `x`/`y` 混用百分比与像素值且未提供 `KeyframeReferenceSize` 时显式抛错，不静默猜测。
- **单片段编译限制**：`compileClipToBas` 显式拒绝 `group`、`camera` 及带 `parentClipId` 的片段，这类片段必须走 `compileTimelineToBas`。
- **Golden 快照双向闭环**：`tests/compiler-golden.test.ts` 不仅比对 `.bas` 快照，还会把编译产物喂给真实 `parseBas` → `convertParsedBas` → 比对 `.import.json` 快照，防止“编得出来但解析报错或往返漂移”。

---

## Verification

```sh
pnpm test:compiler      # 属性注册表、编译器/导入 golden（含真实 public/bas.js）、旧动画迁移、3D 摄像机
pnpm test:architecture  # src/core 与 src/types 纯度边界
pnpm test:guards        # BAS 默认值与 public/bas.js 一致性、属性与特效互斥等跨层守卫
pnpm type-check
```

有意变更编译或导入输出时，仅在人工审阅全部 diff 后刷新快照：

```sh
UPDATE_GOLDEN=1 pnpm test:compiler
```
