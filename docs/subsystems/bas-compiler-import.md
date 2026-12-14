# BAS 编译与导入（含弹幕属性注册表与关键帧）

## 职责与边界（Source of Truth）

本子系统负责 DanmakuCut 编辑器数据模型与 B 站 BAS 高级弹幕 DSL 之间的双向转换，全部核心纯逻辑位于 `src/core/`，严禁依赖 Vue、Pinia、i18n、浏览器全局或 Tauri（由 `tests/architecture.test.ts` 守卫）。

| 概念 | 唯一事实源（文件与符号） | 约束说明 |
| --- | --- | --- |
| **弹幕属性注册表** | `src/core/danmuProperties.ts`（`DANMU_PROPERTY_LIST`、`DANMU_PROPERTY_BY_KEY`、`DEFINITION_FIELDS_BY_TYPE`、`IMPORTABLE_FIELDS_BY_TYPE`、`ANIMATABLE_KEYS_BY_TYPE`、`INSTANT_PROPERTY_KEYS`、`NUMERIC_INTERPOLATION_KEYS`、`toBasPropertyKey`、`toEditorPropertyKey`） | 编译器、导入器、默认值与关键帧插值的统一真源；维护 `opacity ↔ alpha`、`parentId ↔ parent`、`durationMs ↔ duration` 别名映射；列表顺序固定了可动画属性遍历顺序以稳定 golden 快照 |
| **百分比坐标换算** | `src/core/coordinates.ts`（`COORDINATE_FIELDS`、`DEFAULT_COORDINATE_REFERENCE`、`toPercentCoordinate`、`normalizeCoordinates`） | 自 Schema v4 起，`x`/`y` 仅保存百分比字符串（`toFixed(4)` + `%`），禁止写入像素值；数值/`px` 统一按 `CoordinateReferenceSize`（默认 `800×450`）换算 |
| **BAS 运行时默认值** | `src/core/danmuDefaults.ts`（`BAS_DEFAULT_TEXT`、`BAS_COMMON_DEFAULTS`、`BAS_TEXT_DEFAULTS`、`BAS_BUTTON_DEFAULTS`、`BAS_PATH_DEFAULTS`、`getBasDanmuDefaults`、`isDanmuFieldBasDefault`） | 严格对齐 `public/bas.js` 内部默认值；**禁止随界面语言本地化**，编译省略默认字段完全依赖它 |
| **弹幕工厂** | `src/core/danmuFactory.ts`（`createTextDanmu`、`createButtonDanmu`、`createPathDanmu`、`createDanmuByKey`） | 语言无关构造；本地化默认文案由 `src/stores/danmu.ts`（`localizedIdentity`）在新建时传入 |
| **关键帧求值与累积** | `src/core/keyframes.ts`（`BASE_KEYFRAME_ID`、`normalizeKeyframes`、`getCumulativeKeyframes`、`getEffectiveKeyframePropertiesAtTime`、`getEffectiveDanmuAtTime`、`interpolateValue`、`validateKeyframesForCompile`） | 支持窗口外有符号 `timeMs` 与 `baseKeyframeTimeMs` 双侧稀疏累积，支撑非破坏性裁剪 |
| **编译器** | `src/core/compiler.ts`（`compileTimelineToBas`、`compileClipToBas`、`compileDanmuDefinition`、`danmuToDSL`、`basNameForClip`、`formatBasParseError`） | 输出标准 BAS DSL，合并特效通道、延时透明度与 3D 摄像机烘焙 |
| **BAS 导入器** | `src/core/basImport.ts`（`convertParsedBas`、`buildKeyframesFromSegments`、`expandSetNode`、`decodeBasText`） | 将 `public/bas.js` 解析树转为资源、关键帧与警告 |
| **旧动画迁移** | `src/core/legacyAnimations.ts`（`convertLegacyAnimations`） | 一次性将 v1–v3 工程中的 `clip.animations` 转为关键帧，复用 `buildKeyframesFromSegments` |
| **外部 BAS 引擎边界** | `public/bas.js`（**绝对只读**）、`src/utils/bas.ts`（`BasService`、`VirtualClock`、`parseBasDSL`）、`tests/helpers/basParser.ts`（`parseBas`） | 浏览器预览与 Node 单测统一走真实 `public/bas.js` 解析器 |

---

## 主运行路径

### 1. 编译链路（时间轴 → BAS DSL）
1. `compileTimelineToBas` 收集音频资源 ID，经 `buildCameraSceneContext` 构建摄像机上下文，调用 `flattenTimelineClips` 展平全部可见轨道及嵌套分组（叠加分组偏移量）。
2. 过滤音频片段并校验片段 ID 唯一；校验 `parentClipId` 指向同批次可见的 `text` 片段且无环，将 `parentId` 映射为 `basNameForClip(parentClipId)`。
3. 对每个片段执行 `compileResolvedClip`：
   - **动画窗口投影**：`validateKeyframesForCompile` 拦截非 `linear` 缓动与不支持属性；存在窗口外关键帧或 `baseKeyframeTimeMs !== 0` 时，无损投影到 `[0, clip.duration]`（在 `0` 处覆盖初值、在 `duration` 处按需插值生成 `__trim_end__`）。
   - **3D 摄像机烘焙**：若片段开启 `threeD` 且无 `parentClipId`，经 `bakeClipWithCamera` 烘焙；`button`/`path` 经 `compileCameraRig` 生成隐藏 `def text <varName>_cam` 支架挂载子元素。
   - **多通道合流**：合并特效 `defStyle` 与初始色；若存在 `opacityLimit` 特效或摄像机近裁剪可见度 `< 1`，经 `composeOpacity` 将宿主 `opacity` 与特效/近裁剪曲线合流为唯一 `alpha` 链；若特效动态色与宿主 `color` 关键帧冲突，直接报错拦截。
   - **DSL 序列化**：`compileDanmuDefinition` 省略等价于 BAS 默认值的属性；延时片段（`startTime > 0`）写 `alpha = 0` 且 `duration = startTime + duration`，再通过 `set {} <startTime> then set { alpha = <initial> } 0s` 在起点显现；零时长片段补 `set {} 0s` 避免 `bas.js` 默认拉长为 4s。
4. 通过 `onRange` 记录每个片段的行号区间，供 `formatBasParseError` 将 `bas.js` 语法/通道错误反查回具体 `clipId` 与属性名。

### 2. 导入链路（BAS DSL → 编辑器模型）
1. `parseBasDSL`（浏览器）或 `parseBas`（测试 `node:vm`）执行 `public/bas.js` 输出 `BasParseResult = { defs, sets }`。
2. `convertParsedBas` 按 `referenceSize` 先将 `x`/`y` 数值统一经 `toPercentCoordinate` 转为百分比，再调用 `expandSetNode` 展开 `Parallel`/`Serial`/`Unit` 为绝对时间段，对字符串做 `decodeBasText`（最后解码 `&amp;` 防二次解码），并包装按钮 `target`。
3. `buildKeyframesFromSegments` 合并片段动画：
   - 不可动画属性仅在 `0ms` 出现一次时并入初始资源，否则发出 `unsupportedAnimation` 警告；
   - 非 `linear` 缓动按 `EASING_SAMPLE_INTERVAL_MS`（`100ms`）二分采样并记录 `easingApproximated` 警告；
   - 瞬时属性（`INSTANT_PROPERTY_KEYS`：`content`/`text`/`fontSize`）与零时长段起点标记 `step`（若同时刻存在进行中的连续动画则保持 `linear` 防冻结）；
   - 校验 `parentName` 仅允许指向同批次 `text` 对象，否则警告 `invalidParent` 并剥离。
4. Store 层 `src/stores/timeline/basImport.ts` 的 `importBasObjects` 将单对象插入轨道、多对象打组为 `TimelineGroupClip`，建立 `parentClipId` 后调用 `compileTimelineToBas` 回编译校验，失败则整体回滚。

---

## 重要不变量、失败语义与边界条件

- **严禁修改 `public/bas.js`**：所有兼容工作（如 `VirtualClock` 解决暂停恢复弹幕消失、`noRefresh: true` 解决拖拽播放双绘制、通道合流规避 `setsIntervals` 冲突）必须在应用层或编译器完成。
- **对象名碰撞防护**：`basNameForClip` 对合法标识符且不以 `encoded_` 开头的 ID 输出 `obj_<id>`，其余编码为 `obj_encoded_<hex>`，防止不同 clip ID 碰撞。
- **瞬时属性独立段**：`content`/`text`/`fontSize` 在 `bas.js` 中为段首瞬间切换，编译器将其拆分为独立 `0s` `then set`；`encodeBasString` 除 `\n`/`\t` 外拒绝控制字符。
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
