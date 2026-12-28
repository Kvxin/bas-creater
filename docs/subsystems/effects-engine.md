# 时间轴特效插件引擎

## 职责与边界（Source of Truth）

时间轴特效系统采用“纯核心求值 + 声明式插件 + 持久化快照”架构，确保工程文件即使在插件缺失或版本升级时仍可离线预览与导出 BAS。

| 分层 | 文件与符号 | 边界约束 |
| --- | --- | --- |
| **类型契约** | `src/types/effects.ts`（`EffectPlugin`、`EffectSchema`、`EffectParam`、`EffectSelectOption`、`EffectPatch`、`EffectColorStop`、`EffectTypewriterPatch`、`EffectTextFrame`、`EffectTextScramblePatch`、`TypewriterMode`、`EffectTransformDelta`、`EffectTransformDeltaKey`、`EffectInstance`、`EffectCategory`、`EffectText`、`EffectPreviewConfig`） | 纯类型，只依赖 `src/types/` |
| **纯领域核心** | `src/core/effects.ts`（`defineEffect`、`assertPlugin`、`validateEffectParams`、`validateInstance`、`buildInstance`、`normalizeEffectPatch`、`isDynamicEffect`、`hasTransformDelta`、`hasTextContentEffect`、`resolveEffectDefStyle`、`resolveEffectColorAtTime`、`effectColorSegments`、`colorAt`、`sliceColorStops`、`EffectColorSegment`、`splitGraphemes`、`buildTypewriterSteps`、`evaluateTypewriterAtProgress`、`evaluateTextFramesAtProgress`、`evaluateTextScrambleAtProgress`、`effectTypewriterSegments`、`effectTextSegments`、`resolveEffectTypewriterAtTime`、`resolveEffectTextAtTime`、`applyOpacityLimits`、`resolveTransformDeltaCurves`、`evaluateTransformDeltaAtTime`、`sliceEffects`、`resolveEffectPreviewPatch`、`sampleEffectPreview`、`EFFECT_CATEGORIES`、`MAX_CLIP_EFFECTS`、`MAX_CURVE_POINTS`） | 严禁依赖 Vue、浏览器全局或 `src/effects/registry.ts` |
| **纯转发门面** | `src/effects/types.ts`、`src/effects/validation.ts`、`src/effects/instances.ts`、`src/effects/opacity.ts`、`src/effects/style.ts` | 仅转导出 `src/core/effects.ts`，受 `tests/architecture.test.ts` 纯度守卫 |
| **发现与 UI 响应式注册表** | `src/effects/registry.ts`（`discoverEffects`、`loadEffects`、`effectCatalog`、`draggedEffect`、`EFFECT_DRAG_TYPE`） | **唯一允许依赖 `vue` (`shallowRef`) 与 Vite `import.meta.glob` 的特效文件**；禁止反向耦合 `src/stores/`、`src/components/`、`src/i18n/`（由 `tests/architecture.test.ts` 守卫） |
| **内置插件目录** | `src/effects/plugins/*/index.ts`（`fade-in`、`fade-out`、`fade-in-out`、`pulse-blink`、`color-highlight`、`color-gradient`、`text-outline`、`typewriter`、`slide-in`、`slide-out`、`pop-in`、`pop-out`、`flip-3d`、`float-swing`、`counter`、`text-scramble`、`shake`） | 自动发现，无需手工维护注册表（`core.text-outline` 采用 `2.0.0` 以保证旧 `1.0.0` 快照按 `patch` 无损回放）；`core.slide-out` 对外使用 `left`/`right`/`up`/`down`，读取旧工程的 `top`/`bottom` 时分别兼容归一为 `up`/`down` |
| **UI 面板与预览卡片** | `src/components/editor/effects/EffectsLibrary.vue`、`EffectPreviewCard.vue`、`EffectProperties.vue`、`src/components/editor/TimelinePanel.vue` | 同源调用插件 `build()` 渲染卡片预览（含动态透明度、多色标渐变、相对变换与逐字打字机预览）；时间轴胶片条叠层（`[data-effect-rail]`）与按 `E` 展开的特效通道（`[data-timeline-channel="effects"]`）同源按轨道单选展示单个激活特效区间（新添加或首次加载默认优先最后添加项，支持经轨道/子轨 `FX` 菜单或右侧 `EffectProperties.vue` 点击/聚焦单选切换，避免多特效重叠遮挡），动态特效区间可直接拖拽起止手柄或数值调节 |

---

## 插件契约与状态模型

- **声明接口（`defineEffect`）**：`apiVersion: 2`、合法 `id`（符合 `isEffectKey` 且排除原型键）、非空 `version`、目标类型数组 `targets: DanmuType[]`、`category?: "animation" | "style"`、三语文案 `EffectText`（建议填齐 `zh-CN`/`en`/`ja`）、参数定义 `params`（`string` 含可选 `placeholder`、`color` `#rrggbb`、`number`、`select` 枚举选项）及纯函数 `build({ targetType, params }) → EffectPatch`。
- **与 BAS 对齐的六通道 `EffectPatch`**：
  1. `defStyle`：仅限 BAS `def` 静态读取的属性（`text: strokeWidth/strokeColor`、`button: textColor/fillColor`、`path: borderColor/fillColor`，与 `ANIMATABLE_KEYS_BY_TYPE` 严格互斥）；
  2. `color`：仅 `text` 支持，编译为独立 `color` `set` 链；
  3. `colorStops`：支持 `text` 与 `button`（与 `color` 互斥），由 `2..MAX_CURVE_POINTS`（`64`）个 `at` 严格递增（`0..1`）的 `EffectColorStop` 组成，编译为带精确时长的 `set { color = 0x... } <duration>` 渐变过渡链（`button` 在区间起止自动显式注入初始色并还原 `textColor`）；
  4. `opacityLimit`：`2..MAX_CURVE_POINTS`（`64`）个点组成的归一化上限曲线（`at` 严格递增且起止为 `0`/`1`，`value ∈ [0, 1]`）；
  5. `typewriter`：仅 `text` / `button` 支持，由 `mode`（`"reveal" | "erase"`）、归一化区间 `[start, end]`（`0 <= start < end <= 1`）与可选单行 `cursor`（`<= 16` 字符、禁用控制字符）构成，按字素（`splitGraphemes`）生成永不含空串 `""` 的离散 `0s` `content` / `text` 切换序列（规避 `public/bas.js` `transience` 忽略空串怪癖）；
  6. `textFrames` / `textScramble`：仅 `text` / `button` 支持的声明式动态文本序列。`textFrames` 保存归一化时刻与非空文案，`textScramble` 使用受控字符集、步数和整数种子生成可复现的逐字解密、擦除或故障跳变。两者与 `typewriter` 统一经 `effectTextSegments` 编译和预览，按 `effects[]` 栈顺序后者覆盖前者。
  7. `transformDelta`：相对变换曲线集合（`dx`/`dy` 画布百分比增量允许全类型，`scaleFactor`、`rotateX`、`rotateY` 与 `rotateZ` 角度增量仅允许 `text`；每条曲线 `2..MAX_CURVE_POINTS` 个点，起止为 `0`/`1`）。`rotateX` / `rotateY` 会与宿主旋转关键帧合流，并在 3D 摄像机烘焙时保持同一局部时间采样。
- **离线回放与静态/动态不变量**：
  - `buildInstance` 将校验后的 `patch` 深拷贝快照存入 `EffectInstance`。工程重开时即使插件未加载或版本变化（`matchesEffect` 校验 `id`+`version`+`apiVersion`），仍可正常渲染、导出和删除，仅禁用参数编辑。
  - 纯 `defStyle` 静态特效强制 `span === [0, clipDuration]`（在 `buildInstance`、`validateInstance`、`sliceEffects`、`updateEffectSpan` 四处锁死），不可缩为局部区间；动态特效（含 `opacityLimit`、`color`、`colorStops`、`typewriter` 或 `transformDelta`）允许局部 `span` 与归一化子区间 `range`。单片段最多 `MAX_CLIP_EFFECTS = 64` 个特效。
  - **多选批量挂载**：`useTimelineStore` 的 `getEffectTargets` 与 `attachEffectToClips` 支持 `EffectsLibrary.vue` 点击与 `TimelinePanel.vue` 拖放批量应用；共用同一组参数但为每个兼容且未锁定的片段独立调用 `buildInstance` 生成唯一 `id` 与自身 `[0, clip.duration]` `span`（跳过锁定轨、音频/`group`/`camera`、不兼容类型、存在宿主通道冲突及达 `MAX_CLIP_EFFECTS` 上限片段），全部校验通过后同步提交为单步撤销并保留多选状态。
- **故障隔离（`discoverEffects`）**：按路径排序并发加载，任一插件抛出异常、校验失败或出现重复 `plugin.id`（重复项全部拒绝）均记入 `catalog.errors`，不影响其余合法插件加载。

---

## 合成与编译路径

- **样式叠放**：`resolveEffectDefStyle` 按 `clip.effects` 顺序后覆盖前，并入 `def` 与预览基态。
- **动态颜色与冲突拦截**：预览与胶片条调用 `resolveEffectColorAtTime`（在 `getEffectiveDanmuAtTime` 中按类型写入 `text.color` 或 `button.textColor`）；编译调用 `effectColorSegments` 切分色标与区间边界并输出独立 `color` 链。若宿主关键帧同时动画修改了 `color`，`useTimelineStore` 的挂载/调参/调区间（经 `findEffectTimingConflict`）与 `compileResolvedClip` 直接报错拦截，防止触发 `bas.js` 通道冲突丢动画。
- **逐字打字机与瞬时保序合流**：预览（含胶片条）调用 `resolveEffectTypewriterAtTime` 按 `effectTypewriterSegments` 与编译器同源求值，同时 `PropertiesIdentityTab.vue` 与画布 `TransformControls.vue` 保持编辑完整源文案并写入片段覆盖而非冲突关键帧；编译调用 `effectTypewriterChain` 输出独立 `0s` `content` / `text` 链并经 `resolveTransienceSafeChains` 与 `other`/`alpha`/`color`/`transform` 链保序合流。若宿主关键帧已动画修改 `content` / `text`，在 `attachEffect`、`updateEffect`、`updateEffectSpan`、`findEffectTimingConflict` 与 `compileResolvedClip` 统一拦截。
- **透明度与相对变换合流**：`applyOpacityLimits` 将多条 `opacityLimit` 映射到对应 `span` 并在折线交点精确插值取 `min`，编译期经 `composeOpacity` 与宿主 `opacity` 及摄像机近裁剪可见度合并为唯一 `alpha` 链；`resolveTransformDeltaCurves` / `evaluateTransformDeltaAtTime` 将多条 `transformDelta` 的 `dx`/`dy`/`rotateZ` 叠加、`scaleFactor` 相乘，并在预览（`getEffectiveDanmuAtTime`）及编译期（`composeTransformChains` 与 3D `bakeClipWithCamera`）与宿主关键帧合流为唯一 `"transform"` 链。
- **裁剪与拆分**：`sliceEffects` 对静态特效重置为全片段区间，对动态特效按交集同步收窄 `range` 与 `span`（无交集丢弃），`colorStops` 结合 `sliceColorStops` 与 `colorAt` 按 RGB 通道线性插值重采样以在分割后保持两端颜色与斜率连续。

---

## 新增特效插件与能力扩展清单

1. **新增内置特效插件（复用现有参数与通道）**：
   - 新增 `src/effects/plugins/<slug>/index.ts` 默认导出 `defineEffect(...)`（自动由 `import.meta.glob("./plugins/*/index.ts")` 发现）；
   - 确保所有 `EffectText`（`title`、`description`、`params.*.label`、`params.*.placeholder`、`params.*.options.*.label`、`preview.sampleText`）提供完整的 `zh-CN`、`en`、`ja` 非空文案（由 `pnpm test:guards` 自动扫描磁盘插件并做编译 + 真实 `parseBas` 闭环验证）；
   - 在 `tests/effect-plugins.test.ts` 或专项测试中补充行为测试。
2. **扩展底层能力（跨文件同步清单）**：
   - 新增 `EffectCategory`：同步 `src/types/effects.ts`、`src/core/effects.ts`（`EFFECT_CATEGORIES`）、`src/components/editor/effects/EffectsLibrary.vue` 与 `src/i18n/messages/effects.ts`；
   - 新增 `EffectParam` 类型：同步 `src/types/effects.ts`、`src/core/effects.ts`（`validateEffectParams`）与 `src/components/editor/effects/EffectProperties.vue`；
   - 新增 `EffectPatch` 通道：同步 `src/types/effects.ts`、`src/core/effects.ts`、`src/core/keyframes.ts`、`src/core/compiler.ts` 与 `src/components/editor/effects/EffectPreviewCard.vue`。

---

## Verification

```sh
pnpm test:effects       # 插件校验、实例化、曲线合并、编译与裁剪测试
pnpm test:guards        # 自动扫描 src/effects/plugins/*/index.ts 三语 + 编译 + parseBas + defStyle 互斥守卫
pnpm test:architecture  # 纯特效模块与 registry.ts 边界守卫
pnpm type-check
```
