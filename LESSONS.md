<!-- reviewed-through: d0d4b05 (2026-12-19 +0800) -->
# Lessons Learned（AI 错题本与架构审计记忆）

本文件记录 DanmakuCut（`bas-creater`）在真实研发、排障与架构审计中发现的返工模式、外部引擎陷阱与存量隐患。所有 Coding Agent 动手改代码前必须先读本文件。

## 使用与晋升规则

- 每条教训固定包含：**一句话规则 → 原因与证据（具体文件/符号/提交/文档）→ 防护方式 → `Seen` 计数**。
- **三级硬化飞轮**：
  1. 首次踩坑 → 记入本文件（`Seen: 1×`）；
  2. 在 **3 个不同日期** 再次出现（`Seen ≥ 3×`）→ 晋升为 [docs/code-standards.md](docs/code-standards.md) 中的强制规范；
  3. 写入规范后仍被频繁漏掉的规则 → 下沉为 `tests/architecture.test.ts` 或 `tests/agent-guards.test.ts` 中的**自动化守卫测试**，让违规改动当场红灯。
- **定期审计指令模板**（可每周或阶段性开新会话让 Agent 执行）：
  > 检查最近 N 个 git commit、近期报错与 `tests/agent-guards.test.ts` 白名单：1) 哪些提交在修复此前提交引入的回归；2) 哪些变更漏改了兄弟路径、i18n、Tauri 契约或子系统文档；3) 将可复用教训补充到 `LESSONS.md`，已达 `Seen ≥ 3×` 的条目提议晋升到 `docs/code-standards.md` 或固化为自动化 Guard Test。

---

## 本地参考视频的离屏取帧

**不要只看 `seeked` 或 `currentTime` 判断像素已更新。**
- **原因与证据**：在 Chromium 反复扫描同一个含摇镜、闪帧和硬切的 600 帧本地 WebM，`seeked` 后立即 `drawImage(video)` 偶尔读到上一个采样位置的画面，导致摇镜多出切点、硬切晚一帧。
- **防护方式**：`src/utils/videoShotDetector.ts` 的 `detectVideoShots` 用 `VideoFrame` 固定读取的画面，发现时间戳沿用上次结果时等待一次刷新；没有该能力时等刷新再用 Canvas 取帧。必须释放帧、回调与超时，并用 `e2e/web/shot-cut-detection.spec.ts` 覆盖迟到画面和兼容路径。
- **Seen**: 1×（2026-12-29，参考视频切点检测）

## `public/bas.js` 运行时边界

**旋转 SVG 半椭圆时，弧线终点与起点必须使用相同的中间精度。**
- **原因与证据**：将两个半弧构成的 80×40 椭圆旋转 45°，起点保留九位小数而 `A` 终点仅保留三位，直径变短后两半弧心错开，宽度从 63.24555 变为 63.13969。只对比新视口和已变形路径的包围盒会漏检。
- **防护方式**：`src/core/svgPath.ts` 的 `applyTransformToPathD` 将当前数值格式传入 `transformArcByMatrix`。`tests/array-cloner.test.ts` 独立用椭圆半轴及旋转角求理论宽高，覆盖四个角度。
- **Seen**: 1×（2027-01-01，#137）

**父级坐标的参照尺寸取决于 BAS 的 `defSize`。**
- **原因与证据**：`public/bas.js` 的 `defSize` 以指定字族在 Canvas 上测量，`getStyleIn` 另为 DOM 追加 `sans-serif`。缺少 SimHei 的 Linux 环境中，父文本的字形宽度和子坐标的 100% 相差约 10 屏幕像素。指定不存在的字体后，在 Windows 也复现了约 14 像素的差异。
- **防护方式**：保留 `PreviewPanel.refreshParentReferenceSizes` 与 `defSize` 一致的字体串。`e2e/web/group-preview.spec.ts` 同时验证字体一致时的文字宽度与字体缺失时的 BAS 子片段实际落点，避免调整坐标算法去适配特定平台的字体。
- **Seen**: 1×（2026-12-30，分组上下文与文本锚点联测）

**画布选框和 BAS 必须共用内容尺寸与原点，父级矩阵只在舞台内部累乘。**
- **原因与证据**：`PreviewPanel.vue` 的布局边框会缩小百分比坐标使用的内容区；`TransformControls.childDragGeometry` 若只累乘 `.bas-danmaku` 的居中平移而遗漏与其抵消的 `left/top`，父级参照框会偏移半幅画布。#134 的 Web 用例分别测出约 1 和 460 屏幕像素的偏差。
- **防护方式**：画布边线使用不占布局的 `outline`，从子元素向上累计到 `.bas-danmaku` 为止。`e2e/web/group-preview.spec.ts` 对比真实 BAS 元素、选框、轨迹路点和跨组父框的屏幕坐标。
- **Seen**: 1×（2026-12-29）
**预览舞台的装饰不能占用 BAS 内容区的逻辑像素。**
- **原因与证据**：`src/components/editor/PreviewPanel.vue` 的 `#danmaku` 使用边框时，800×450 的工程内容区只有 798×448；`public/bas.js` 计算出的 `300%` 路径宽度变成了 2394，预览尺寸与工程坐标系产生偏差。
- **防护方式**：舞台边缘用 `outline` 绘制。`e2e/web/parametric-shapes.spec.ts` 和 `e2e/tauri/editor.spec.ts` 比较实际 SVG 和舞台的尺寸比，Web 另测播放期间四角是否持续被遮罩覆盖。
- **Seen**: 1×（2026-12-30）
**重新计算路径视口时，文本子级的百分比位置与 SVG 的百分比尺寸要分别换算。**
- **原因与证据**：`public/bas.js` 的 `percentObj2Num` 用画布尺寸计算 `width`、`height`，而 `itemsTemplateOne` 递归渲染子级时传入父文本测量宽高。按 1920×1080 画布拆分挂在 120×40 文本上的路径，偏移 12×8 像素会把目标 `20%, 40%` 错算成 `10.625%, 20.7407%`。
- **防护方式**：`splitCompoundPathDanmu` 分开接收画布和位置参考尺寸，Store 从 `parentReferenceSizes` 读取父级测量值，缺失时阻止写入。`tests/svg-path.test.ts` 同时校验基点与稀疏位置关键帧。
- **Seen**: 1×（2026-12-30，#131）

**不要靠 `basService.reset()` 期望重置内部播放时钟，也不要在重编译加载或暂停刷新与播放之间触发多次绘制与 `0s` 时钟归零。**
- **原因与证据**：`public/bas.js` 的 `reset()`/`clear()` 不重置 `pTime`/`cTime` 且无 DOM 去重；`add()` 默认立刻调用 `refresh()`，若 `BasService.reset()` 先清空舞台并将 `VirtualClock` 归零（`clock.seek(0)`），随后 `addParsed()` 未传 `noRefresh: true` 又在回调中执行 `refreshPausedFrame()`，最后外部再 `seek(currentTime, true)`，会导致单次重编译连续 4 次清空 `#danmaku` 并在 `currentTime > 0` 时肉眼可见闪回一帧 `0s` 画面。此外，预览态中的负 `animation-delay = delay - startTime` 是 BAS 快进到中段状态的刻意特性，绝不可强制归零。（见 `src/utils/bas.ts` 的 `BasService.replaceParsed`、`src/components/editor/PreviewPanel.vue` 的 `compileAndLoad`）
- **防护方式**：编辑器重编译加载统一走 `BasService.replaceParsed(dm, targetTimeSec)`，内部通过 `addParsedAsync(dm, { noRefresh: true })` 仅在内存中完成 `pretreatDanmaku` 预处理，再以单次 `seek(targetTimeSec, true)` 原子替换舞台 DOM，由 `tests/preview-timeline-regression.test.ts` 与 `e2e/web/preview-playback-scrub-regression.spec.ts` 锁死。
- **Seen**: 2×（历史排障沉淀；2026-12-19 修复重编译 4 次清屏与 `t=0` 闪回回归）

**全局样式（尤其是 `@media (prefers-reduced-motion: reduce)`）严禁对 `#danmaku` 与 `.bas-danmaku` 子树覆写 `animation-duration` 或 `animation-iteration-count`。**
- **原因与证据**：`public/bas.js` 的 `animationCallback` 依赖内联 CSS `@keyframes`（含无 `!important` 的 `bas-<dmid>-<name>-duration`）同时驱动弹幕运动与存活周期，一旦收到 `animationend` 即调用 `removeChild` 移除弹幕节点。`src/assets/main.css` 此前对通配符 `*` 设置 `animation-duration: 0.01ms !important`：暂停态因 `.bas-danmaku-pause` 冻结在 `animation-play-state: paused` 看似正常，点击播放解除暂停后所有弹幕会在 `0.01ms` 内触发 `animationend` 被 `bas.js` 全部清空，造成“暂停可见、点击播放瞬间无弹幕”且拖动游标跨关键帧时瞬切闪烁。
- **防护方式**：`src/assets/main.css` 的 `prefers-reduced-motion` 选择器必须通过 `:not(#danmaku, #danmaku *, .bas-danmaku, .bas-danmaku *)` 豁免 BAS 渲染舞台，并由 `tests/preview-timeline-regression.test.ts` 与 `e2e/web/preview-playback-scrub-regression.spec.ts` 双重锁死。
- **Seen**: 1×（2026-12-19）

**不要将系统实时时钟直接作为 `timeSyncFunc` 传给 `BasDanmaku`。**
- **原因与证据**：`public/bas.js` 的 `updateTime()` 在暂停期间若读到持续前进的外部 `timeSyncFunc`，恢复播放时 `cTime` 会瞬间跳至真实时刻，默认 4s 弹幕立刻超时消失。（见 `src/utils/bas.ts` 中 `VirtualClock`）
- **防护方式**：统一由 `BasService` 内部可冻结的 `VirtualClock` 驱动 `timeSyncFunc`，`play`/`pause`/`seek` 同步维护虚拟时钟，并在 `seek`/`play` 保留 `seekEpsilonSec = 1e-6` 避免临界帧遗漏。
- **Seen**: 1×（历史排障沉淀）

**绝不生成跨并行 `set` 链修改同一 CSS 通道的 BAS 代码，也不要用 `parent = "cam"` 虚拟父节点实现 3D 摄像机；含瞬时属性（`content`/`text`/`fontSize`）的并发链必须按结束时刻单调保序。**
- **原因与证据**：① `public/bas.js` 的 `setsIntervals` 将 `x/y/scale/rotateX/rotateY/rotateZ` 全部归入 `"transform"` 通道，`alpha` 与 `color` 各自独占通道；并联 `set` 链区间重叠会导致 `bas.js` 直接丢弃整组动画。② `bas.js` 弹幕容器没有 `transform-style: preserve-3d`，且空文案父节点 `measureText` 宽高坍缩为 0、`alpha = 0` 会被子元素继承。③ `public/bas.js` `animationCallback` 在任意一条 CSS 动画触发 `animationend` 时直接递增共享计数 `endProgress[t]++` 并调用 `transience(t)` 读取 `def2set[t][endProgress[t]]`，若 `other` 链含 `0s` 瞬时属性而紧跟其后的 `alpha`/`color` 链存在更早结束的段，短动画结束就会提前触发 `content`/`text`/`fontSize` 切换；此外 `transience` 还会跳过空串 `""`、用 `.innerHTML` 清空父文本子节点，并在 `fontSize < 12` 时覆盖/残留 `scale()`。（见 `docs/subsystems/camera-3d.md`、`docs/subsystems/bas-compiler-import.md`、`src/core/compiler.ts` 的 `composeOpacityChains` / `resolveTransienceSafeChains` / `mergeChainsIntoSerial` / `collectTransienceWarnings` / `findEffectTimingConflict` / `compileCameraRig`）
- **防护方式**：同一通道的宿主关键帧、特效曲线与摄像机烘焙必须在编译期合流为唯一串联 `set ... then set ...` 链；含瞬时属性的并发链必须经 `resolveTransienceSafeChains` 合并或重排并满足 `isTransienceScheduleSafe`，对 `transience` 硬限制通过 `BasDiagnostic`（`severity: "warning"`）发出非阻塞警告；且所有新增编译器输出必须经 `tests/helpers/basParser.ts` 与 `tests/compiler-transience.test.ts` 的真实 `public/bas.js` 校验。
- **Seen**: 2×（3D 摄像机合流沉淀；2026-12-18 Issue #41 瞬时属性与淡入/颜色并发触发缺陷）

**编译 `def button` 的 `seek` 目标不要输出 `time = 0s`，仅含 `bvid` 时必须输出 `page`，并省略 `av`/`seasonId`/`episodeId` 的 `0` 值；编译 `def path` 的 `viewBox` 必须输出单空格 4 数且宽度 `>= 1`。**
- **原因与证据**：① `public/bas.js` 解析 `target` 时以 `m[1].value && m[1].value.value` 解包数值并默认 `objType = "seek"`：`seek { time = 0s }` 会丢失 `time` 导致 `player.seek(NaN)`；`av = 0`、`seasonId = 0`、`episodeId = 0`、`page = 0` 会泄漏原始 `{ numType: "number", value: 0 }` 对象，点击拼出 `av[object Object]` / `#[object Object]`；仅含 `bvid` 且缺少 `av`/`page` 时会被误判为 `objType = "seek"`；同时点击 `av`/`bangumi` 按钮会直接调用 `window.open`。② `public/bas.js` 的 `DefPath` 用 `viewBox.split(" ")[2]` 经 `parseInt(..., 10)` 计算未显式设宽时的基础尺寸，逗号/多空格会产生 `NaN`，`width < 1` 会被截断为 `0` 导致路径不可见；且 `viewBox` 为空时 `width`/`height` 不生效。（见 `src/core/compiler.ts`、`src/core/buttonTarget.ts`、`src/core/basImport.ts`、`src/core/svgPath.ts`、`src/components/editor/PreviewPanel.vue`、`docs/subsystems/bas-compiler-import.md`）
- **防护方式**：`seek` 零秒目标在编译期下限钳制为 `0.001s`（编辑器模型保持 `0`）；`av`/`bangumi` 在 `formatTargetValue` 中先过滤 `<= 0` 的数值 ID，再在仅含 `bvid` 无正 `av` 时强制输出 `page = <page ?? 1>`，并用 `BVID_PATTERN` 在 Schema 与编译器双重校验；`convertTargetValue` 先于 `seek` 分支识别 `bvid`；预览容器经 `isSafeSeekParsedTarget` 排除误归类的 `bvid`/`av`/`bangumi` 按钮并拦截非 `seek` 与暂停态点击；`viewBox` 统一经 `normalizeViewBoxString` / `computeAutoPathViewBox` 规范化并在 `width < 1` 时等比放大 `d` 与 `viewBox`。
- **Seen**: 2×（2026-12-15 Issue #24 / #26；2026-12-18 Issue #37 补充 `bvid` 缺 `page` 与 `0` 值对象泄漏）

**编译 `def text` 且有效 `strokeWidth > 0` 时不要输出 `strokeColor = 0x000000`。**
- **原因与证据**：`public/bas.js` 的 `DefText.getStyleIn` 以 `e.strokeWidth && e.strokeColor` 判断是否拼接 `-webkit-text-stroke`，纯黑 `0x000000` 为数值 `0`（falsy），会导致整条描边样式静默消失。（见 `src/core/compiler.ts` 的 `compileDanmuDefinition`、`src/core/danmuDefaults.ts` 的 `normalizeColor`、`docs/subsystems/bas-compiler-import.md`）
- **防护方式**：在合并特效 `defStyle` 后的 `compileDanmuDefinition` 中，仅当 `resource.type === "text"`、最终 `strokeWidth > 0` 且 `normalizeColor(strokeColor) === 0` 时输出 `0x000001`；编辑器与 `.basproj` 持久化模型继续保留原值（如 `0` / `"0x000000"`），`path.borderColor` 与 `button` 颜色不受影响。
- **Seen**: 1×（2026-12-18，Issue #38）

**`def button` 含 `x`/`y` 关键帧动画时不要直接依赖自身静态 `scale`，画布手势预览改写内联 `transform` 时须屏蔽 CSS `@keyframes` 并区分支架与内容测量节点。**
- **原因与证据**：`public/bas.js` 的 `DefButton.prototype.keyframesTemplate` 在生成位移动画时仅输出 `translate(...)` 而丢弃静态 `scale`，导致静态 `scale !== 1` 且含 `x`/`y` 关键帧的按钮在播放期缩放失效；同时节点挂有 CSS `@keyframes` 动画时，`TransformControls.vue` 直接写 `element.style.transform` 会被动画关键帧覆盖（见 `d0d4b05`、`src/core/compiler.ts` 的 `compileButtonScaleRig` / `compileTransformRig`、`src/core/basImport.ts` 的 `convertParsedBas`、`src/components/editor/controls/TransformControls.vue` 的 `findButtonScaleRigElement` / `applyDraftToActualElement` / `restoreGestureInlineTransforms`）。
- **防护方式**：非相机支架且未绑定 `parentClipId` 的静态缩放按钮在 `compileResolvedClip` 中自动生成 `<varName>_scale` 不可见 `def text` 支架（设 `textShadow = 0` 防阴影继承，已有 `parentClipId` 时发出非阻塞 `buttonScaleLostInMove` 警告），并在 `convertParsedBas` 反向折叠避免往返导入泄漏 `\u200b` 幽灵片段；`TransformControls.vue` 对 `scaleRigElement` 施加手势变换时临时写入 `animation-name: none !important` 与 `transform: ... !important`，取消或卸载时通过 `restoreGestureInlineTransforms` 还原，测量按钮盒模型仍取 `danmakuElement`。
- **Seen**: 1×（2026-12-18，`d0d4b05` / Issue #56）

**对 SVG `d` 路径施加 2D 仿射变换前，必须先将初始小写 `m` 及 `Z` 后的相对 `m` 归一化为绝对坐标。**
- **原因与证据**：`src/core/svgPath.ts` 的 `applyTransformToPathD` / `applySimpleTransformToPathD` 此前未先展开相对 `m` 与其后继相对指令，导致 `m1 2 l2 2 h-2 z` 在仿射平移/缩放后与等价绝对路径 `M1 2 L3 4 H1 Z` 产生坐标偏移；同时旋转或错切下的 `H`/`V` 须展开为 `L`，椭圆弧 `A`/`a` 须经 2×2 SVD 分解并在 `det < 0` 时翻转 `sweep`（见 `5333649`、`src/utils/svgImport.ts` 的 `parseSvgMarkup`、`tests/svg-path.test.ts`）。
- **防护方式**：统一先将路径命令归一化为绝对坐标再做矩阵变换，对非法 `transform` 语法或奇异矩阵直接发出 `unsupportedTransform` 警告，`borderWidth` 按 `sqrt(|det|)` 缩放。
- **Seen**: 1×（2026-12-18，`5333649` / Issue #48）

**画布选框测量与手势预览必须区分 `public/bas.js` 对带 `viewBox` `DefPath` 的直接属性缩放，禁止对 `.bas-danmaku-item-path` 再叠加绝对 `scale()`，也不要把 `rotateX/Y/Z` 泄漏给非文本弹幕。**
- **原因与证据**：`public/bas.js` 的 `DefPath` 在 `viewBox` 非空时直接把 `<svg width/height>` 乘以 `o.scale || 1`（因此 `.bas-danmaku-item-inner` 的 `offsetWidth`/`offsetHeight` 已包含一次 `scale`），无 `viewBox` 时则由 `<svg style="transform:scale(...)">` 承载基础缩放，且外层 `.bas-danmaku-item-path` 仅输出 `translate(x, y)` 不支持旋转；`TransformControls.vue` 此前直接把已缩放布局尺寸当基态尺寸、在拖拽手势中再次往外层写入 `scale(draft.scale)`，导致 `scale != 1` 时选框出现 `scale²` 错位与拖拽瞬时跳变；`d28103d` 亦暴露 `src/core/camera.ts` 的 `layerDirections` 仍在向非文本层应用残留 `rotateX/Y/Z`（同提交还修复 `bakeClipWithCamera` 仅检查 `opacityLimit` 而漏掉 `color` 动态特效的问题）。（见 `src/core/canvasTransform.ts`、`src/core/danmuProperties.ts`、`src/core/camera.ts`、`src/components/editor/controls/TransformControls.vue`）
- **防护方式**：统一经 `src/core/canvasTransform.ts` 的 `normalizeMeasuredDanmuRect` / `buildActualElementTransform` / `resolveCanvasDraftTransformFields` / `isDanmuCanvasTransformUnsupported` 归一化基态尺寸与手势相对缩放；`layerDirections` 仅对 `danmu.type === "text"` 读取 `rotateX/Y/Z`、非文本统一用 `IDENTITY_MAT3`，`bakeClipWithCamera` 使用 `isDynamicEffect` 统一识别动态特效，并由 `tests/canvas-transform.test.ts`、`tests/danmu-properties.test.ts` 与 `tests/camera.test.ts` 锁死。
- **Seen**: 2×（2026-12-16 Issue #31；2026-12-18 `d28103d` 场景视图 `layerDirections` 泄漏非文本旋转）

**时间轴片段与轨道 ID 必须统一使用无连字符短字母数字 `createTimelineId`（`[a-z0-9]+`），严禁拼接 `crypto.randomUUID()`。**
- **原因与证据**：`src/core/compiler.ts` 的 `basNameForClip` 仅对纯 `[A-Za-z0-9_]+` 输出短名 `obj_<id>`；此前 `createTimelineId`（克隆、BAS/SVG/字幕导入）及 `splitClip` 直接拼接含 `-` 的 `crypto.randomUUID()`，导致编译出的 BAS 对象名退化为 143 字符的十六进制转义串 `obj_encoded_63_6c_69_70_5f_...`，在每条 `def` 与 `set` 语句中重复膨胀代码体积。
- **防护方式**：`src/core/timelineGroups.ts` 的 `createTimelineId` 统一基于 `crypto.getRandomValues` 生成 7 位 `[0-9a-z]` 短后缀（如 `clip_972utgp` → `obj_clip_972utgp`），全仓所有新建/克隆/拆分/导入片段一律调用 `createTimelineId("clip")`；同时 `basNameForClip` 对历史已落盘的 `clip_<uuid>` 做无碰撞短名压缩，并在 `tests/clip-instances.test.ts` 中由回归单测锁死所有创建路径。
- **Seen**: 2×（历史曾发生，2026-12-16 再次由 `createTimelineId` / `splitClip` 暴露并根治）

**分析 BAS 重叠区间时，分别量化起始延迟和绝对结束时刻。**
- **原因与证据**：`src/core/compiler.ts` 的 `compileDanmuDefinition` 把起点与时长相加后才按秒保留四位小数。起点、时长均为 `1000.04ms` 时，输出延迟 `1s`、结束 `2.0001s`。用已舍入的起点再加时长会漏掉与下一片段的 `0.1ms` 重叠。
- **防护方式**：`compileTimelineToBas` 通过 `onRange` 提供输出起止时刻。`src/core/basProfiler.ts` 使用这两个时刻扫描半开区间，`tests/bas-profiler.test.ts` 同时验证可读版、精简版及仅在端点相接的片段。
- **Seen**: 1×（2026-12-29 Issue #138）

---

**把瞬时跳变与连续运动合并在同一片段时，须为连续通道保留跳变前的值。**
- **原因与证据**：`src/core/keyframes.ts` 的 `getEffectiveKeyframePropertiesAtTime` 按整帧应用 `step`。ASS 字幕在匀速移动中瞬时改变透明度，若直接把透明度跳变点设为 `step`，位置也会从上一帧起停住。
- **防护方式**：`src/core/assAnimation.ts` 的 `buildAssAnimation` 在存在并发连续变化时额外采样前一个 0.1 ms 刻度，时间去重后再写跳变。`tests/subtitle-import.test.ts` 同时核对跳变两侧的位置、不透明度与真实 BAS 往返。
- **Seen**: 1×（2026-12-29，Issue #130）

## 编辑器交互与渲染性能

**对照 Canvas 与 BAS 画面时，同时核对舞台的实际绘图区和 SVG 视口。**
- **原因与证据**：800×450 的舞台使用 1px 内边框时，绝对定位的叠加层只有 798×448；`drawPathDanmu` 分别缩放宽高还会把居中的 `viewBox` 拉伸到整个视口。单看画布属性或只测试相同比例无法发现偏差。
- **防护方式**：`PreviewPanel.vue` 用 `outline` 绘制轮廓，`src/utils/danmuFilmstripRenderer.ts` 与节点编辑器共享 `resolveViewportMapping`。`e2e/web/onion-skin.spec.ts` 同时检查布局尺寸、设备像素缓冲和真实 SVG 路径边界。
- **Seen**: 1×（2026-12-29，Issue #175）
**向已有轨道批量导入时，分组的 `trackId` 必须取自实际落点，只有新建轨道才分配 ID。**
- **原因与证据**：`src/stores/timeline/basImport.ts` 的 `importBasObjects` 曾无条件分配外层轨道 ID。多对象在 BAS 预览可正确解析，插入已有轨道后却在工程快照校验时报 `Invalid timeline clip`。
- **防护方式**：保持 `clip.trackId === track.id`，分别验证新轨与已有轨道。`tests/timeline-store.test.ts` 检查分组、子片段和返回值，`src/core/projectSchema.ts` 的 `validateTracks` 继续严格校验归属。
- **Seen**: 1×（2026-12-30，#203）
**批量清理和快捷键命中标记时，先按分组可见范围过滤，再应用时间容差。**
- **原因与证据**：`src/stores/timeline.ts` 的 `clearMarkers` 曾把组边界向外放宽 0.1 ms，`toggleMarkerAtCurrentTime` 则直接查找根标记，导致组内操作误删紧邻的组外切点。空组若将零时长视为无限，也会显示和删除后续镜头的标记。
- **防护方式**：使用 `activeMarkerScope` 和 `isTimeInMarkerScope` 统一可见范围；仅在去重或命中时调用 `matchesMarkerTime`。`tests/marker-editing.test.ts` 覆盖组首尾外一个刻度、空组与过期删除操作。
- **Seen**: 1×（2026-12-30，Issue #210）

**文件读取完成后才确定的选项文案，应在 `SelectValue` 插槽显式绑定。**
- **原因与证据**：`BilibiliXmlImportDialog.vue` 打开时先挂载选择器，再异步读取文件。只更新 `SelectItem` 时，Reka UI 在值仍为 `auto` 的情况下会保留挂载时的选项文本。实测 UTF-8、GBK 两种文件均可正确预览，触发器却一直显示“自动探测 (…)”。
- **防护方式**：把当前编码提示绑定到 `SelectValue`，在 `e2e/web/bilibili-xml-import.spec.ts` 中验证初次打开与重新选择文件后的编码名称和实际预览。
- **Seen**: 1×（2026-12-30）
**SVG 引用深度、展开的节点总数和遍历所需的调用栈要分别控制。**
- **原因与证据**：`src/utils/svgImport.ts` 的 `parseSvgMarkup` 在 16 层引用之间各夹数百层普通分组时，递归遍历会在节点限额以内耗尽调用栈；重复引用空分组时又可能始终达不到路径数量上限。
- **防护方式**：用显式栈按文档顺序遍历，引用 ID 只在当前分支活跃，空节点也计入展开预算。`tests/svg-path.test.ts` 同时验证深分组、空分支扇出、循环、同一图形多次引用和正常兄弟图元。
- **Seen**: 1×（2026-12-29，Issue #129）
**画布绘制的坐标原点和百分比参照要与实际 BAS 容器一致，原生双击测试还需覆盖指针捕获。**
- **原因与证据**：`#danmaku` 的 `offsetWidth` 含边框，`.bas-danmaku` 填满内框。800×450 工程中实测运行时为 798×448，按外框反算会使 200% 视图中央的笔迹偏移约 2 个屏幕像素。路径拖拽在覆盖层根节点捕获指针还会让浏览器把 `dblclick` 派发给根节点，直接向路径派发合成双击无法复现。
- **防护方式**：`PreviewPanel.vue` 用不参与布局的 `outline` 绘制边线，防止按工程尺寸合并、拆分时缩小笔迹。`FreehandPencil.vue` 和 `PenOverlay.vue` 使用填满内框的 SVG 读取 `clientWidth` / `clientHeight` 和 `getBoundingClientRect`。`TransformControls.vue` 在路径命中节点捕获拖拽。`e2e/web/freehand-pencil.spec.ts` 以 `getScreenCTM` 核验实际落点，通过浏览器原生双击后拖动控制柄。
- **Seen**: 1×（2026-12-30，Issue #208）
**工程画布的外观描边不能占用 BAS 舞台的内容尺寸。**
- **原因与证据**：`PreviewPanel.vue` 按 `#danmaku.offsetWidth/offsetHeight` 记录基准，`public/bas.js` 的 `drawDanmaku` 则把内部 `.bas-danmaku` 传给 `percentObj2Num`。外层 `border-box` 加 1px 边框时，800×450 的工程实际按 798×448 换算；百分比路点、像素路径和切线朝向会出现位置偏差。
- **防护方式**：用不占布局的内偏 `outline` 表示边缘。`childDragGeometry` 在 `.bas-danmaku` 处停止累乘：该层的 `left/top: 50%` 与 `translate(-50%, -50%)` 相消，单独计入变换会将父级参照框和子级轨迹移走半个画布。`e2e/web/motion-path.spec.ts` 对比引擎与预览层尺寸、SVG 屏幕矩阵、子片段真实起点及播放中的实际变换。
- **Seen**: 1×（2026-12-29，#126）

**补偿文本锚点时，使用 BAS 画布内尺寸，并核对浏览器实际用于百分比平移的未投影参照盒。**
- **原因与证据**：`public/bas.js` 以内部 `.bas-danmaku` 的 `offsetWidth` / `offsetHeight` 换算坐标。`PreviewPanel.vue` 的 800×450 画布带 1px 内边框时只剩 798×448，`e2e/web/canvas-anchor.spec.ts` 实测旋转 45°、缩放 1.5 倍后居中锚点仍漂移约 0.28px。文本 `offsetWidth` 也会舍去小数。
- **跨端证据**：Ubuntu 桌面用例在居中后超时。复现 392.875px 宽的文本时，WebKit 的计算样式仍给出半宽 196.4375px，实际 `translate(-50%)` 却平移 196.5px（设备像素比 1）；Chromium 保留小数。仅检查计算样式会漏掉偏移。
- **防护方式**：保持边线不参与布局。`src/utils/textMeasure.ts` 的 `resolveTextAnchorSize` 检测实际平移规则，按需对齐设备像素，再乘内层缩放。`e2e/web/canvas-anchor.spec.ts` 固定两轴小数并检查重绘后的真实中心，`e2e/tauri/editor.spec.ts` 同时核对渲染和磁盘坐标。
- **Seen**: 2×（2026-12-29，Issue #147 画布内尺寸、PR #240 WebKit 百分比平移）

**支持算式的字段须保留原始输入，直到整串求值完成。**
- **原因与证据**：Vue 在创建 `v-model` 监听时会记录 `type="number"` 的转换规则。聚焦后即使切到文本，输入 `1500*2` 仍可能被提前转成 `1500`；原生数字输入也会吞掉运算符。
- **防护方式**：`ScrubNumberInput.vue` 复用 `inputClasses`，编辑时用文本模式和 `:value` / `@input` 读取完整字符串，交给 `evaluateNumericExpression` 校验。`e2e/web/inspector-numeric.spec.ts` 对时长、阶梯步数和非法算式断言最终值。
- **Seen**: 1×（2026-12-29，#148）

**Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.（避免不必要的辅助标签与说明。让布局本身发挥解释作用。）**
- **原因与证据**：在实现时间轴关键帧通道（`src/components/editor/timeline/TimelineTrackHeaders.vue`、`src/components/editor/properties/KeyframeChannelFilterBar.vue`、`src/components/editor/properties/PropertiesAnimationTab.vue`）时，曾在通道名和筛选胶囊旁额外渲染 `<kbd>` 快捷键徽标（如 `缩放 S`）、次级标题「属性通道」及提示说明段落，反而让高频编辑界面显得嘈杂冗余。
- **防护方式**：已将该原则同步写入 `AGENTS.md` 与 `rule/vue3.md`（`always_apply`）；后续新增面板、通道或工具条控件时，只保留必要主标签，靠布局分组与对齐本身传达语义，不在常态界面展示多余按键角标或解释文案。
- **Seen**: 1×（2026-12-15）

**时间轴 60fps 拖拽、游标擦除、缩放与音量线编辑必须按 `requestAnimationFrame` 合并高频 `mousemove`（`mouseup` 同步刷盘），禁止每帧直写全局 Store、全量深度监听或模板内 `O(N)` 重复扫描。**
- **原因与证据**：① 原始 `mousemove`（125–1000Hz）无 `requestAnimationFrame` 节流时，`useTimelinePlayhead` 配合 `PreviewPanel.vue` 的 `flush: "sync"` 会在单帧内多次同步触发 `public/bas.js` 的 `$.extend(true, {}, dm)` 全量深拷贝与 `#danmaku` `innerHTML = ""` 重建（在多路径 SVG、50ms 瞬时属性合流链、`_scale` 支架与 3D 摄像机烘焙叠加后耗时飙升并引发画面闪烁）；且播放中直接拖动游标若不先停播，会与 `startSyncLoop` 及 `bas.js` `render()` 争抢时钟并反复重启 Web Audio。② `TimelinePanel.vue` 在片段/通道循环内重复调用 `timelineStore.isTrackLocked` 树遍历及 `danmuStore.danmus.find` / `audioStore.audioResources.some`、`PreviewPanel.vue` 在播放态仍求值 `previewTransformItems`、`TransformControls.vue` 对 `props.items` 开启 `{ deep: true }`，以及 `TimelineClipFilmstrip.vue` 深度监听整棵 `timelineStore.tracks`，共同放大了拖拽卡顿。
- **防护方式**：拖拽过程中只写本地瞬态状态或 `timelineStore.previewOverlay`，高频 `mousemove` 经 `requestAnimationFrame` 每帧合并一次并在 `mouseup` 同步 `flush`（`onScopeDispose` 取消挂起帧）；`useTimelinePlayhead` 在 `onDragStart` 自动暂停活动播放；`TimelinePanel.vue` 与 `PreviewPanel.vue` 预计算 `Map` 索引与静态片段基态缓存并在隐藏容器（`0×0`）就绪后同步 `syncCanvasReferenceSize`；`TransformControls.vue` 浅监听 `props.items` 并单次批量索引 `.bas-danmaku-item`；`TimelineClipFilmstrip.vue` 仅对含 3D 内容片段监听 `relevantCameraSignature` 并按 `layoutKey` 去重重绘。
- **Seen**: 2×（历史排障沉淀；2026-12-19 多 PR 合流后游标/片段拖拽卡顿与闪烁集中治理）

**面板高度可调时，预览内部菜单需按所在容器的可用高度限制并允许滚动。**
- **原因与证据**：扩展时间轴后，在 1100×680 窗口中，预览面板只剩 180 像素高。画布虽已适配，向上展开的分辨率菜单仍被面板的 `overflow-hidden` 裁去首项，参考素材菜单也只能显示一部分。`e2e/web/editor-preferences.spec.ts` 通过可见面积复现了两处裁剪。
- **防护方式**：`PreviewPanel.vue` 对有明确尺寸的面板和视口启用双轴容器查询。`PreviewPlaybackBar.vue` 和参考素材菜单分别依据各自的 `100cqh` 扣除触发器占位，并允许纵向滚动；窄窗同时检查时间码与传输控件是否重叠。
- **Seen**: 1×（2026-12-29）

**全局 `window` 键盘监听器检查 `event.target` 是否为可编辑控件时，绝不可裸断言 `as HTMLElement` 后直接调 `.matches()` / `.closest()`。**
- **原因与证据**：在 Tauri 桌面 E2E（`e2e/tauri/editor.spec.ts`）或脚本中通过 `window.dispatchEvent(new KeyboardEvent(...))` 直接向 `window` 派发事件时，`event.target` 是 `Window` 对象而非 `HTMLElement`，没有 `.matches()` / `.closest()` 方法；`TimelinePanel.vue` 在 `3c92ed6` 对 `e.target` 裸调 `.matches()` 直接抛出 `TypeError`，导致 Linux/Windows 双平台 Tauri E2E 在 `KeyP` 通道快捷键处超时失败（同类隐患亦存在于 `PreviewPanel.vue` 的 `handleGlobalPlaybackKeyDown`）。
- **防护方式**：统一经 `src/utils/keyboard.ts` 的 `isEditableEventTarget` 做特征/类型守卫，并在 `tests/timeline-clipboard.test.ts` 与 `e2e/web/canvas-transform-align-shortcuts.spec.ts` 中覆盖 `window.dispatchEvent` 派发回归。
- **Seen**: 1×（2026-12-16，PR #27 Tauri Desktop E2E 实测）

**涉及片段删除或 `parentClipId` 父子关系时，必须跨嵌套分组按全局时间与全部祖先轨道可见性求值，并在所有删片段/删资源/删轨路径同步级联清理引用。**
- **原因与证据**：`8db8026`（Issue #28）暴露出早期删除逻辑仅清理摄像机目标（`cleanupCameraTargets`），遗漏了子片段对已删父片段/轨道/资源的 `parentClipId` 悬空引用；同时父子可跨嵌套分组存在且父轨道可能被隐藏，若只看直接轨道可见性或局部时间会导致生命周期诊断失准、候选下拉框丢失已绑定的隐藏父级，以及 `src/components/editor/controls/TransformControls.vue` 对含 3D 旋转（`!is2D`）父级套用 2D `DOMMatrix` 局部参照框时失真。
- **防护方式**：`src/stores/timeline.ts` 的 `removeClip`、`removeClipsByResourceId`、`removeTrack` 统一通过 `src/core/timelineTracks.ts` 的 `collectResourceClipIdsFromClip` / `collectResourceClipIdsFromTrack` 递归收集并调用 `cleanupRemovedClipReferences`；诊断与候选收集走 `diagnoseParentClipLink` 与 `collectParentClipCandidates`（保留已绑定的隐藏父级），画布参照框经 `childDragGeometry` 仅在纯 2D 父级时渲染。
- **Seen**: 1×（2026-12-16，`8db8026` / Issue #28）

**轨道锁定与写保护校验必须经由祖先感知守卫（`isTrackLocked`）覆盖子轨道、`keyframes.ts`、`preview.ts` 与画布 `TransformControls.vue`，禁止仅检查局部 `track.locked` 或遗漏画布直改手势。**
- **原因与证据**：`42b6a8e` 修复前，`src/stores/timeline/keyframes.ts` 与 `src/stores/timeline.ts` 仅读取 `location.track.locked`（父轨道锁定时仍可修改其下摄像机子轨道或关键帧），而 `src/stores/timeline/preview.ts`（`previewClipParams`、`commitPreview`、`updateClipVolume`、`toggleClipMuted`）完全缺少锁定拦截；随后与 `d0d4b05`（`_scale` 按钮支架手势写入 `animation-name: none !important`）合流时，又暴露出 `src/components/editor/controls/TransformControls.vue` 未校验 `item.trackLocked`，在锁定轨道上拖拽画布元素后 Store 静默拒绝提交、不触发重编译，导致 BAS 节点残留内联 `animation-name: none !important` 且双击仍能弹出文案编辑框。
- **防护方式**：所有编辑/关键帧/预览/特效变更入口统一调用 `useTimelineStore().isTrackLocked`（同时检查 `location.track.locked || location.parentTrack?.locked`），画布 `TransformControls.vue` 在拖拽、缩放、旋转、锚点、双击文案编辑及 `commitDrafts` 全入口统一校验 `isClipLocked`（仅保留只读选中与静止对齐参照），并由 `tests/timeline-store.test.ts`、`tests/keyframe-channels.test.ts`、`e2e/web/track-lock.spec.ts` 与 `e2e/web/preview-playback-scrub-regression.spec.ts` 锁死。
- **Seen**: 2×（2026-12-18 `42b6a8e` / Issue #47；2026-12-19 画布 `TransformControls.vue` 手势与内联编辑漏拦截）

**异步解码与工程水合/销毁路径必须通过 epoch 代际标记与 `disposed` 守卫防止过期写回或卸载后触发。**
- **原因与证据**：`f4bc39c` 暴露两类生命周期竞态：① `AudioEngine.loadAudioBuffer` 与 `WaveformCache` 的异步解码若在 `invalidateBuffer`/`clear`/`URL.revokeObjectURL` 之后才 resolve，会把已失效的旧缓冲回填进缓存；② `src/composables/useProjectAutoSave.ts` 的 100ms 水合定时器（`hydrationTimer`）与 `src/composables/useProjectHistory.ts` 在组件卸载后仍可能触发 `saveNow`/`markDirty`/`commit`（详见 `f4bc39c`、`src/stores/audio.ts` 的 `releaseAudioResourceUrl`、`src/utils/audio/audio-engine.ts`、`src/utils/audio/waveform-cache.ts`）。
- **防护方式**：移除/替换/清空音频时统一经 `releaseAudioResourceUrl` 与 `audioStore.clear()` / `replaceAll()` 同步清理并推进 `clearEpoch`/`urlEpochs`（`WaveformCache` 比对当前挂起 `promise` 才回填）；组合式函数在 `onBeforeUnmount` 置 `disposed = true` 并清理延迟定时器，由 `tests/audio-clip.test.ts` 回归锁定。
- **Seen**: 1×（2026-12-18，`f4bc39c` / Issue #43）

---

## 跨平台桌面端与存储安全

**桌面测试校验复合行内的文字时，先等待目标节点可见，再直接读取该节点的 `innerText`。**
- **原因与证据**：PR #237 的 Ubuntu 桌面录像中，导出体量排行已显示完整的素材名和编辑内容，但 WebKitWebDriver 对整行调用 `getText()` 后的子串断言失败。同一提交在 Windows 上通过。
- **防护方式**：`e2e/tauri/editor.spec.ts` 通过 `waitForVisible` 和串行 `browser.execute` 读取名称，分别校验渲染文本与 `title` 的完整值，失败时展示实际差异。
- **Seen**: 1×（2026-12-29，PR #237）
**Windows 同一工作树内，先完成 Tauri 构建，再启动 Web 端到端测试。**
- **原因与证据**：验证 XML 导入时，`playwright.config.ts` 启动的 Vite 正在监听文件，Cargo 同时写入 `src-tauri/target/debug/deps/` 中的可执行文件。文件锁触发 `EBUSY`，开发服务器退出，后续用例均在 `page.goto` 收到 `ERR_CONNECTION_REFUSED`。
- **防护方式**：两步串行执行。遇到批量连接失败，先查 Web 服务器首个异常，再重跑完整测试。
- **Seen**: 1×（2026-12-30）
**桌面端验证下拉框预填时，分别检查渲染出的文字和菜单实际选中的值。**
- **原因与证据**：`e2e/tauri/editor.spec.ts` 在 Ubuntu 上对帧率按钮调用 `getText()` 返回空串，失败录像中已显示 `60 FPS`。在 Windows 上将实际选择改为 25、仅把显示文字改成 `60 FPS`，原断言仍通过。
- **防护方式**：串行等待按钮及其 `SelectValue` 可见，通过 `browser.execute` 读取值节点的 `innerText`，再展开菜单核对唯一选中项的 `data-value`。
- **Seen**: 1×（2026-12-29，PR #239）
**历史快照与自动保存必须对已加载音频使用相同的元数据投影，复用同路径音频时也要校验文件。**
- **原因与证据**：旧工程可能缺少 `size` 和 `type`。回溯时 `replaceAll` 触发自动保存补齐字段，若历史基线没有相同信息，会被误记为新编辑，实测回到起点后可重做步数由 2 变成 0。重新链接到同一路径时，文件大小也可能已经变化。
- **防护方式**：历史和自动保存复用 `src/stores/audio.ts` 的 `describeLoadedAudio` 与 `resolveAudioLocation`，包括缺少位置字段的离线音频；`useProjectHistory` 在应用前校验复用、恢复和即将移出的音频，回归见 `tests/project-history.test.ts`。
- **Seen**: 1×（2026-12-29，Issue #142）

**修改 Tauri 窗口状态或平台窗口控制时，不要恢复旧版本的 `DECORATIONS | VISIBLE` 状态，且 Linux 须按工作区动态修正最小窗口尺寸。**
- **原因与证据**：`tauri-plugin-window-state` 默认会恢复旧版本缓存的装饰与可见性导致按钮错乱或首帧闪烁；Linux GTK 在小屏幕或高缩放比下使用固定 `1100x680` 最小尺寸会超出工作区。（见 `src-tauri/src/lib.rs`、`src-tauri/src/window_geometry.rs`、`src-tauri/src/window_preferences.rs`、`#7`、`#8`）
- **防护方式**：窗口默认 `visible: false`，由 Rust `window_preferences::initialize` 与 `window_geometry::initialize` 配置就绪后再 `show()`；前端 `src/main.ts` 在挂载前等待 `useWindowPreferencesStore().initialize()`；Web 端全部门控回退。
- **Seen**: 1×（`#7` / `#8` 历史沉淀）

**桌面端文件保存与外部链接绝不能复用浏览器 `<a download>`。**
- **原因与证据**：WKWebView 与 WebKitGTK 不支持 `<a download>`，静默失效。（见 `src/utils/desktop.ts` 中 `saveTextFile` 与 `openExternalUrl`）
- **防护方式**：所有导出文本统一走 `saveTextFile`（桌面弹系统保存框 + `write_text_file`，Web 回退 `<a download>`）。
- **Seen**: 1×（桌面端迁移沉淀）

**Tauri 与前端的命令名、事件名、权限和错误码必须视为同一份跨语言契约同步修改。**
- **原因与证据**：初始架构审计发现，Rust `src-tauri/src/project_files.rs` 返回了 `"INVALID_ASSET_DIRECTORY"` 和 `"BACKUP_TIMESTAMP_OVERFLOW"`，但未同步登记到 `src/core/errors.ts` 的 `APP_ERROR_CODES`，导致前端退化为 `UNKNOWN_ERROR` 提示。
- **防护方式**：已在 `tests/agent-guards.test.ts` 中建立 Tauri IPC 双向对齐守卫、Capabilities 权限守卫与 Rust 错误码棘轮守卫（存量 2 项记入待清理白名单，禁止新增）。
- **Seen**: 1×（2026-12-14 初始 Agent 架构审计）

**在 `ResourcesPanel.vue` 新增非音频拖放导入类型时，必须将其识别逻辑置于 `hasDesktopProjectSession` 音频拦截之前。**
- **原因与证据**：桌面端音频导入要求原生磁盘绝对路径（`sourcePath`），因此 `src/components/editor/ResourcesPanel.vue` 的 `handleDrop` 会在 `hasDesktopProjectSession` 分支直接拦截浏览器 `DragEvent` 文件并弹窗提示 `projects.selectAudioInstead`；若将 `.svg`、`.srt`、`.lrc` 等纯矢量/文本文件识别写在其后，桌面工程拖放导入会直接被误拦截（见 `8db8026` 中 `isSubtitleFile` 与 `isSvgFile` 的前置处理）。
- **防护方式**：凡无需原生路径即可在前端解析的资源类型，统一在 `handleDrop` 的 `hasDesktopProjectSession` 检查前分流返回，并在桌面与 Web 双端分别验证拖放路径。
- **Seen**: 1×（2026-12-16，`8db8026` / Issue #30）

**CI 变更检测在 `pull_request` 合并提交上应对比 `HEAD^1..HEAD`，且暂勿将 Rust backend matrix 绑到易队列饥饿的 `macos-latest`。**
- **原因与证据**：`9471d2e`（Issue #52）暴露出 `macos-latest`（`macos-26-arm64`）在 GitHub Actions 多次因 15 分钟队列饥饿零步骤被取消；此外直接对比 PR 基线 SHA 会在 `main` 推进后被无关 Rust 提交污染变更集，且仅改 `package.json` 的 `scripts`/`dependencies` 并不影响 `tauri.conf.json` 的 `version`。
- **防护方式**：`.github/workflows/ci.yml` 通过 `changes` job 调用 `scripts/detect-ci-changes.mjs`（`detectBackendChanges` / `shouldRunBackendChecks`，`pull_request` 优先取合并提交 `HEAD^1..HEAD`、`core.quotepath=false` + `-z`，仅在 `src-tauri/`、`rust-toolchain.toml`、工作流/检测脚本或 `package.json` 的 `version` 字段变化时触发 `backend`，缺失基准或 `workflow_dispatch` 安全回退为 `true`），macOS 构建固定 `macos-15-intel`，并由 `tests/agent-guards.test.ts` 真实临时 Git 仓单测锁死。
- **Seen**: 1×（2026-12-18，`9471d2e` / Issue #52）

---

## Agent 规则、i18n 与存量架构债（2026-12-14 初始审计登记）

**规则文件本身必须匹配仓库真实技术栈，不能照搬外部通用提示词模板。**
- **原因与证据**：`AGENTS.md` 引用的 `rule/vue3.md` 原内容是从通用 Nuxt 3 模板复制的（要求使用 `pages/`、`server/`、`useFetch`、`defineComponent`、Nuxt 自动导入），与 DanmakuCut 的 Vite + `<script setup>` + Tauri 2 栈直接冲突，会误导 Coding Agent。
- **防护方式**：已重写 `rule/vue3.md` 对齐真实技术栈，并在 `tests/agent-guards.test.ts` 中加守卫禁止 `rule/vue3.md` 出现 Nuxt 规则残留。
- **Seen**: 1×（2026-12-14）

**不能仅依赖 `vue-tsc` 检查 `t("...")` 是否存在，也不能假设 `typeof zhCN` 能防住占位符漂移。**
- **原因与证据**：`vue-i18n` 的 `t()` 存在宽松 `string` 重载，导致 `src/components/editor/ResourcesPanel.vue` 中的 `t("common.cancel")`（正确键为 `app.cancel`）逃过 `pnpm type-check`，运行时按钮直接显示字面量 `"common.cancel"`；此外 `typeof zhCN` 只检查键名不检查 `{param}` 占位符一致性。
- **防护方式**：已在 `tests/agent-guards.test.ts` 中建立全量 i18n 守卫（三语键/空串/占位符一致性 + 全仓源码静态 `t()`/`labelKey` 存在性校验；原 `ResourcesPanel.vue` 的 `common.cancel` 已修复并清空棘轮白名单）。
- **Seen**: 1×（2026-12-14）

**待后续专项清理的存量技术债清单（仅记录，不随无关任务顺手修改）**
- `src-tauri/src/project_files.rs` vs `src/core/errors.ts`：`INVALID_ASSET_DIRECTORY` 与 `BACKUP_TIMESTAMP_OVERFLOW` 尚未加入 `APP_ERROR_CODES` 与三语 `errors` 译文。
- `src/core/basImport.ts`：`FALLBACK_INITIAL_VALUES` 漏了 `color`（应与 `BAS_TEXT_DEFAULTS.color` 对齐）。
- `src/stores/counter.ts`（`useCounterStore`）与 `src/stores/danmu.ts` 中的 `viewport` 相关方法：全仓零引用，属于早期重构遗留代码。
- `src/components/editor/AssetBundleDialog.vue`、`useProjectAutoSave.ts`、`browserProjectFile.ts` 中存在少量绕过 `src/i18n/messages/` 的内联多语或硬编码文案；`browserMediaFile.ts` 音频扩展名列表相比桌面端缺少 `.opus`。
