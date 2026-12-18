<!-- reviewed-through: 8db8026 (2026-12-16 02:23 +0800) -->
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

## `public/bas.js` 运行时边界

**不要靠 `basService.reset()` 期望重置内部播放时钟，也不要在暂停刷新与播放之间触发两次绘制。**
- **原因与证据**：`public/bas.js` 的 `reset()`/`clear()` 不重置 `pTime`/`cTime` 且无 DOM 去重；`add()` 默认立刻调用 `refresh()`，紧接着 `play()` 的 `render()` 循环会再次把同一弹幕插入 DOM，导致拖拽后播放出现两条重复弹幕。此外，预览态中的负 `animation-delay = delay - startTime` 是 BAS 快进到中段状态的刻意特性，绝不可强制归零。（见 `src/utils/bas.ts`、`src/components/editor/PreviewPanel.vue`）
- **防护方式**：播放前重编译时通过 `addRaw(..., { noRefresh: true })` 避免双绘制，或暂停态仅更新预览、播放时复用实例恢复。
- **Seen**: 1×（历史排障沉淀）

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

**画布选框测量与手势预览必须区分 `public/bas.js` 对带 `viewBox` `DefPath` 的直接属性缩放，禁止对 `.bas-danmaku-item-path` 再叠加绝对 `scale()`，也不要把 `rotateX/Y/Z` 泄漏给非文本弹幕。**
- **原因与证据**：`public/bas.js` 的 `DefPath` 在 `viewBox` 非空时直接把 `<svg width/height>` 乘以 `o.scale || 1`（因此 `.bas-danmaku-item-inner` 的 `offsetWidth`/`offsetHeight` 已包含一次 `scale`），无 `viewBox` 时则由 `<svg style="transform:scale(...)">` 承载基础缩放，且外层 `.bas-danmaku-item-path` 仅输出 `translate(x, y)` 不支持旋转；`TransformControls.vue` 此前直接把已缩放布局尺寸当基态尺寸、在拖拽手势中再次往外层写入 `scale(draft.scale)`，导致 `scale != 1` 时选框出现 `scale²` 错位与拖拽瞬时跳变。（见 `src/core/canvasTransform.ts`、`src/core/danmuProperties.ts`、`src/components/editor/controls/TransformControls.vue`）
- **防护方式**：统一经 `src/core/canvasTransform.ts` 的 `normalizeMeasuredDanmuRect` / `buildActualElementTransform` / `resolveCanvasDraftTransformFields` / `isDanmuCanvasTransformUnsupported` 归一化基态尺寸与手势相对缩放，并由 `tests/canvas-transform.test.ts` 与 `tests/danmu-properties.test.ts` 锁死。
- **Seen**: 1×（2026-12-16，Issue #31）

**时间轴片段与轨道 ID 必须统一使用无连字符短字母数字 `createTimelineId`（`[a-z0-9]+`），严禁拼接 `crypto.randomUUID()`。**
- **原因与证据**：`src/core/compiler.ts` 的 `basNameForClip` 仅对纯 `[A-Za-z0-9_]+` 输出短名 `obj_<id>`；此前 `createTimelineId`（克隆、BAS/SVG/字幕导入）及 `splitClip` 直接拼接含 `-` 的 `crypto.randomUUID()`，导致编译出的 BAS 对象名退化为 143 字符的十六进制转义串 `obj_encoded_63_6c_69_70_5f_...`，在每条 `def` 与 `set` 语句中重复膨胀代码体积。
- **防护方式**：`src/core/timelineGroups.ts` 的 `createTimelineId` 统一基于 `crypto.getRandomValues` 生成 7 位 `[0-9a-z]` 短后缀（如 `clip_972utgp` → `obj_clip_972utgp`），全仓所有新建/克隆/拆分/导入片段一律调用 `createTimelineId("clip")`；同时 `basNameForClip` 对历史已落盘的 `clip_<uuid>` 做无碰撞短名压缩，并在 `tests/clip-instances.test.ts` 中由回归单测锁死所有创建路径。
- **Seen**: 2×（历史曾发生，2026-12-16 再次由 `createTimelineId` / `splitClip` 暴露并根治）

---

## 编辑器交互与渲染性能

**Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.（避免不必要的辅助标签与说明。让布局本身发挥解释作用。）**
- **原因与证据**：在实现时间轴关键帧通道（`src/components/editor/timeline/TimelineTrackHeaders.vue`、`src/components/editor/properties/KeyframeChannelFilterBar.vue`、`src/components/editor/properties/PropertiesAnimationTab.vue`）时，曾在通道名和筛选胶囊旁额外渲染 `<kbd>` 快捷键徽标（如 `缩放 S`）、次级标题「属性通道」及提示说明段落，反而让高频编辑界面显得嘈杂冗余。
- **防护方式**：已将该原则同步写入 `AGENTS.md` 与 `rule/vue3.md`（`always_apply`）；后续新增面板、通道或工具条控件时，只保留必要主标签，靠布局分组与对齐本身传达语义，不在常态界面展示多余按键角标或解释文案。
- **Seen**: 1×（2026-12-15）

**时间轴 60fps 拖拽、缩放与音量线编辑禁止每帧直写全局 Pinia Store，也禁止在拖拽元素上加 `transition-all`。**
- **原因与证据**：`mousemove` 直接调用 `timelineStore.updateClip` 会每帧触发整棵 `tracks` 响应式 Diff、片段排序、历史监听与自动保存防抖；叠加 CSS `transition-all` 会引发合成线程严重抖动卡顿。（见 `docs/subsystems/timeline-model.md`、`src/stores/timeline/preview.ts`、`src/composables/useTimelineInteractions.ts`）
- **防护方式**：拖拽过程中只写组件本地瞬态状态或 `timelineStore.previewOverlay`，`pointerup` 结束时一次性提交；同时在 `onScopeDispose` 中清理全局事件防止卸载后误提交。
- **Seen**: 1×（历史排障沉淀）

**全局 `window` 键盘监听器检查 `event.target` 是否为可编辑控件时，绝不可裸断言 `as HTMLElement` 后直接调 `.matches()` / `.closest()`。**
- **原因与证据**：在 Tauri 桌面 E2E（`e2e/tauri/editor.spec.ts`）或脚本中通过 `window.dispatchEvent(new KeyboardEvent(...))` 直接向 `window` 派发事件时，`event.target` 是 `Window` 对象而非 `HTMLElement`，没有 `.matches()` / `.closest()` 方法；`TimelinePanel.vue` 在 `3c92ed6` 对 `e.target` 裸调 `.matches()` 直接抛出 `TypeError`，导致 Linux/Windows 双平台 Tauri E2E 在 `KeyP` 通道快捷键处超时失败（同类隐患亦存在于 `PreviewPanel.vue` 的 `handleGlobalPlaybackKeyDown`）。
- **防护方式**：统一经 `src/utils/keyboard.ts` 的 `isEditableEventTarget` 做特征/类型守卫，并在 `tests/timeline-clipboard.test.ts` 与 `e2e/web/canvas-transform-align-shortcuts.spec.ts` 中覆盖 `window.dispatchEvent` 派发回归。
- **Seen**: 1×（2026-12-16，PR #27 Tauri Desktop E2E 实测）

**涉及片段删除或 `parentClipId` 父子关系时，必须跨嵌套分组按全局时间与全部祖先轨道可见性求值，并在所有删片段/删资源/删轨路径同步级联清理引用。**
- **原因与证据**：`8db8026`（Issue #28）暴露出早期删除逻辑仅清理摄像机目标（`cleanupCameraTargets`），遗漏了子片段对已删父片段/轨道/资源的 `parentClipId` 悬空引用；同时父子可跨嵌套分组存在且父轨道可能被隐藏，若只看直接轨道可见性或局部时间会导致生命周期诊断失准、候选下拉框丢失已绑定的隐藏父级，以及 `src/components/editor/controls/TransformControls.vue` 对含 3D 旋转（`!is2D`）父级套用 2D `DOMMatrix` 局部参照框时失真。
- **防护方式**：`src/stores/timeline.ts` 的 `removeClip`、`removeClipsByResourceId`、`removeTrack` 统一通过 `src/core/timelineTracks.ts` 的 `collectResourceClipIdsFromClip` / `collectResourceClipIdsFromTrack` 递归收集并调用 `cleanupRemovedClipReferences`；诊断与候选收集走 `diagnoseParentClipLink` 与 `collectParentClipCandidates`（保留已绑定的隐藏父级），画布参照框经 `childDragGeometry` 仅在纯 2D 父级时渲染。
- **Seen**: 1×（2026-12-16，`8db8026` / Issue #28）

---

## 跨平台桌面端与存储安全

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
- `src/components/editor/AssetBundleDialog.vue`、`EditorLayout.vue`、`useProjectAutoSave.ts`、`browserProjectFile.ts` 中存在少量绕过 `src/i18n/messages/` 的内联多语或硬编码文案；`browserMediaFile.ts` 音频扩展名列表相比桌面端缺少 `.opus`。
