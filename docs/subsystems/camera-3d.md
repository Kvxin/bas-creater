# 3D 摄像机与透视投影编译

## 职责与边界（Source of Truth）

本子系统在不修改 `public/bas.js` 的前提下，提供类似 Adobe After Effects 的时间轴三维摄像机能力：在编辑器内维护摄像机位姿与弹幕虚拟 Z 深度，预览与导出时统一在编译期烘焙为标准 BAS 2D/3D 变换关键帧。

| 关注点 | 唯一事实源（文件与符号） | 说明 |
| --- | --- | --- |
| **摄像机数学、作用域与烘焙** | `src/core/camera.ts`（`DEFAULT_CAMERA_FOV`、`DEFAULT_CAMERA_TRANSFORM`、`CAMERA_TRANSFORM_KEYS`、`CAMERA_BASE_KEYFRAME_ID`、`buildCameraSceneContext`、`resolveActiveCameraForClipAtTime`、`getEffectiveCameraTransformAtTime`、`projectDanmuSampleWithCamera`、`unprojectScreenDanmuChanges`、`bakeClipWithCamera`、`splitCameraClip`、`splitCameraClipAnimation`、`normalizeCameraKeyframes`） | 全部为纯函数，零外部依赖 |
| **类型定义** | `src/types/timeline.ts`（`TimelineCameraClip`、`CameraModel`、`CameraScope`、`CameraTransform`、`CameraKeyframe`、`TimelineSubTrack`） | `kind: "camera"` 与 `resource`/`group` 互斥 |
| **隐藏支架与合流编译** | `src/core/compiler.ts`（`compileResolvedClip`、`compileCameraRig`、`composeOpacity`） | `text` 直接烘焙；`button`/`path` 经零宽字符 `def text <varName>_cam` 支架承载 3D 变换 |
| **编组/解组作用域继承** | `src/stores/timeline/groups.ts`（`createTimelineGroups`）、`src/core/timelineTracks.ts`（`cloneClip`） | 保证成组与解组前后活动摄像机决策完全等价 |
| **属性编辑与文案** | `src/components/editor/properties/CameraClipProperties.vue`、`KeyframeEasingControls.vue`、`src/i18n/messages/camera.ts` | 摄像机直接存在于时间轴子轨道，不在左侧资源栏增设分类；复用完整缓动曲线（预设、`cubic-bezier`、`steps`）编辑与实时求值 |
| **3D 场景与取景预览** | `src/components/editor/PreviewPanel.vue`、`src/components/editor/preview/CameraScene.vue`、`src/core/cameraScene.ts`（`sceneView`、`sceneCameraChanges`、`sampleSceneLayers`、`frameLayer`） | 编辑器正交观察视角与作品中的透视摄像机各自独立。场景手柄通过时间轴 Store 更新已有片段 |

---

## 坐标系与投影模型

- **参考空间**：横向归一化为 `100`（画布宽百分比），纵向乘以 `aspect = reference.height / reference.width`（默认 `800×450`）。默认水平视场角 `DEFAULT_CAMERA_FOV = 55`（区间 `[MIN_CAMERA_FOV = 10, MAX_CAMERA_FOV = 150]`），对应焦距 `f0 = getFocalLengthFromFov(55, 100) ≈ 96.05`，严格匹配 `public/bas.js` 硬编码的 `perspective = width / (2 * tan(27.5°))`。
- **世界空间与 CSS3D 转换**：
  - 世界空间：`+X` 向右、`+Y` 向下、`+Z` 指向屏幕深处（`z = 0` 为画布平面）；相机默认静止于 `(0, 0, -f0)`，偏移 `(camX, camY, camZ)` 默认全 `0`。
  - 支持单节点（`one-node`：`Position + Rotation + FOV`）与双节点（`two-node`：`Position + POI + Roll Z + FOV`）两种模式。
  - **零位恒等快路径（`isIdentityCamera`）**：当 `|z| < 1e-6` 且相机处于默认静止态时跳过投影计算，保证与无摄像机的 2D 画面逐像素一致。
- **近裁剪与欧拉展开**：
  - 相机前方深度 `depth <= CAMERA_NEAR_CLIP_NORM`（`2`）时可见度为 `0`，`2 < depth < CAMERA_FADE_END_NORM`（`5`）线性渐隐，`depth >= 5` 为 `1`；分母钳制在 `>= 2` 防止奇异点或背后倒像。
  - `billboard = true` 时强制 `rotateX = rotateY = 0` 仅保留平面滚转；否则按 `bas.js` 外层 DOM 的 `XYZ` 旋转顺序经 `decomposeCssEulerXYZ` + `unwrapDegree` 选择连续最短角度分支，避免跨 `±90°`/`±180°` 翻转狂转。
- **画布逆投影（`unprojectScreenDanmuChanges`）**：在活动摄像机预览下拖拽/缩放 3D 弹幕时，将屏幕射线反交至弹幕当前 `Z` 平面还原世界坐标；射线近乎平行或交点在相机背后时安全回退原改动。

---

## 3D 场景编辑

- `CameraClipProperties.vue` 的变换和关键帧页共用 `cameraRows`：单节点可调三轴旋转，双节点可调目标点 X/Y/Z 和旋转 Z。`fov` 遵循 `MIN_CAMERA_FOV` 与 `MAX_CAMERA_FOV`。拖标签或按方向键时，`CameraScene.vue` 与活动摄像机预览读取同一份[检查器草稿](editor-state-audio.md#检查器数值从输入到提交)。变换页提交到播放头或基态，关键帧页只编辑明确选中的帧或通道，父轨与子轨锁定均禁改。
- `PreviewPanel.vue` 在场景模式改变时发送 `sceneChange`。`EditorLayout.vue` 在窗口允许时为场景预留 322 像素高的面板，避免扩展时间轴遮住视角切换、添加摄像机或机位手柄；切回普通预览或开始播放时还原布局，不改写用户保存的高度。
- 点击预览右上角「3D 场景」会暂停播放，保留原 BAS 容器和尺寸，临时隐藏普通画布与变换控件。再次点击或开始播放时返回先前的活动摄像机或 2D 正交视图。右键拖动环绕，拖空白平移，滚轮缩放，左上角可以切换侧视、顶视、正视或复位。观察视角不写入工程。
- 手柄显示当前时间轴层级中处于播放头位置、且父轨和子轨均可见的一台摄像机。优先显示选中的摄像机，其次按选中弹幕实际命中的镜头、当前仍在播放区间的镜头选择。可在时间轴切换镜头。没有可见摄像机时可在播放头位置新建（通过 `addCameraClip` 的 `visibleOnly` 选项仅复用或新建可见且未锁定的非音频父轨与子轨）。要同时控制多轨弹幕，可将作用范围改为「当前层级全局」。
- 拖动机身沿观察平面移动，拖 X/Y/Z 端点仅改对应轴。拖动准星时，单节点调整俯仰和偏航，双节点移动目标点。金色取景框由 `cameraFrustum` 复用 `buildCameraPoseCss` 和水平视场角计算，截面距离恒为默认焦距。
- `sampleSceneLayers` 从根轨和根播放头采样动画、特效及父链。传入 `groupPreview` 时，范围与 BAS 舞台一致，返回图层的生效镜头及其片段 `cameraClip`。`CameraScene.vue` 使用已采样的外层镜头绘制视锥与取景框，锁定该镜头的位置、轴和目标手柄。可拖动的深度手柄只属于当前层级未锁定的 3D 根父层，子弹幕跟随根父层；2D 弹幕在画布平面淡显，保留静态 `zIndex` 顺序。
- `PreviewPanel.vue` 将组内片段起点、播放头和轨迹路点一起换算到根时间，统一给 `getEffectiveDanmuAtTime`、`unprojectScreenDanmuChanges` 和运动轨迹使用。路点跳转扣回 `activeGroupOffsetMs`，写关键帧时只使用片段局部时间。编译器、选框和场景通过 `scopedCameraTracks` 共用 `cameraPassthrough` 与 `inheritedTargets` 规则。祖先轨不可见时，以组的绝对起点构建禁止穿透的独立镜头作用域；上下文中其他可见图层继续使用其原工程镜头。
- 钢笔与铅笔共用 `cameraInView`。暂停时将根播放头和镜头绝对起止点按 `roundTimelineMs` 统一到 0.1ms，按左闭右开区间禁用绘制，避免新建镜头后因播放时钟尾差或分组偏移而误启用。
- 取景小窗按每个 3D 根图层各自命中的相机调用 `projectDanmuForCameraSample`，仅命中所编辑镜头的层使用临时机位。小窗和场景使用 `src/utils/danmuFilmstripRenderer.ts` 的 `drawDanmuItem` 快速绘制，文字排版、倾斜透视及路径样式为近似效果，播放和导出仍走原 BAS 链路。
- 拖动中的数据仅存在于组件。松手一次提交，自动关键帧开启时写入播放头对应的局部时刻，基帧或关闭自动关键帧时写入基态。已设动画可能覆盖基态。轨道锁定、Esc、失焦、失去指针捕获、播放头或选区变化都会取消编辑中的手势。

### 轨迹、速度与近裁剪

进组时 `sampleSceneLayers` 以镜头的根起点减去分组累计偏移，为外层镜头提供只读的 `cameraClip` 副本，起点可为负数。路点高亮和时间标签使用组内时间。外层镜头的路点仅显示，不能获取键盘焦点、拖动或改变播放头；当前层级的锁定镜头仍可点击定位。祖先轨锁定时同时禁用机身、目标和景深手柄。

`src/core/cameraScene.ts` 的 `buildCameraMotionPath` 使用 `getCameraKeyframeTimelinePoints` 的完整时间跨度，包含非破坏性裁剪前后的路点。`previewCameraWaypoint` 在求累计值前合入本地草稿，基态和稀疏帧均沿用摄像机的继承规则。每个路点记录局部时间、当前时间轴上的绝对时间和世界坐标。横纵坐标按项目宽高比换算；双节点目标发生位移才单独显示目标轨迹。

- 机身为金色实线，目标为主色虚线。连续段复用 `interpolateCameraPose`，保留过冲，按整条轨迹统一的时间间隔绘制速度点（最多 32 点，间距至少 25ms）。`step` 和 `steps(...)` 只连接跳跃虚线，标记阶梯落点；单段超过 1024 阶时场景仅显示首尾跳跃，原工程与烘焙不变。
- 红色虚线表示 `nearClipSegments`。只检查当前视口里实际命中该镜头的活动 3D 根图层，保持这些图层的当前坐标不变，沿机位计算视线方向的深度。采样发现跨越 `CAMERA_FADE_END_NORM` 时二分细化边界，包含已被近裁剪的部分。硬切只检查停留机位。图层自身后续运动、未激活图层和两个采样之间的极短碰撞可能不在提示内。
- 适配视角时包含轨迹及其过冲；手势中冻结适配基准。菱形表示基态或关键帧，窗口外弱化，选中或播放头命中时高亮。点击选中位置通道并跳转，重叠点可循环定位；键盘聚焦后按 Enter 或空格也可跳转。拖动在观察平面内移动，Shift 限制为屏幕水平或垂直方向。场景和取景小窗共享草稿，锁定时只允许定位。提交规则见[编辑器状态](editor-state-audio.md)。

### 运镜预设

当区间覆盖原基态且起点落在前段硬切、阶梯或缓动曲线上时，基态自身无法保存入段插值。`buildCameraMovePresetKeyframes` 在起点前 0.1ms 补一帧承接原姿态和入段曲线；已有该时刻的帧则沿用。这样预设前的运动与跳点仍在原时刻发生，补帧不计入预设自身的路点数。

在摄像机「关键帧」页的 `CameraMovePopover.vue` 选择整个片段或播放头起固定毫秒区间。`src/core/camera.ts` 的 `buildCameraMovePresetKeyframes` 预演首尾姿态、区间内路点数和替换帧数。确认替换闭区间内的镜头动画；保留区间外帧的 ID、时刻和累计姿态，交界处由新端点衔接。原有稀疏帧只补回会受基态或新端点影响的轴，避免给无关通道打帧。切入阶梯段时按原 0.1ms 时间格保留前段跳点。落在区间内的基态移到起点，区间外基态保留。非法区间、非有限参数、细分时间重合、不可安全细分的入段曲线或超过上限时禁止应用。

- 推拉沿实际视线移动，横移和升降可设正负幅度，双节点可固定目标或同步移动。手持微晃对 X、Y 和滚转生成低频变化并回到起始姿态。
- 环绕将**整个片段**切为双节点。可用已有 POI 或选择起点时可见的 3D 图层，以其世界空间锚点聚焦；可指定正负角度和仰角。缓动按整段角度反求时间。默认自动细分按弦高控制，使帧间半径误差低于 0.01 个画布宽度百分点，最多 720 段。手动选角度步长可减少帧数，路点在圆上，帧间仍按直线插值；界面提示较大误差上限。
- 预设应用后只保留普通 v7 摄像机字段及 `TimelineCameraKeyframe`。Web 与 Tauri 共用同一入口；`bakeClipWithCamera` 仍只烘焙受影响的弹幕。

## 作用域规则与编译期烘焙路径

二维舞台的[洋葱皮](editor-state-audio.md)使用与暂停预览相同的 `buildCameraSceneContext`。`collectRelevantCamerasForClip` 供烘焙和残影共用，按 3D 根片段的作用域列出候选镜头；残影再以 `resolveActiveCameraEntry` 核对各时刻的生效机位，避免逐个候选点重复展开整条曲线。`sampleClipDanmusAtTime` 经 `getEffectiveDanmuAtTime` 和 `projectDanmuForCameraSample` 投影根层，子层保留局部坐标。关闭活动摄像机时跳过摄像机时刻和投影，进入场景视图时卸载残影。验证：`node --import tsx --test tests/onion-skin.test.ts tests/camera.test.ts`。

### 1. 轨道归属与三级作用域优先级
- `TimelineCameraClip` **只能存在于普通弹幕轨道的 `subTracks`（`kind: "camera"`）中**，不可放入普通主轨道或音频轨道；父轨道或摄像机子轨道隐藏时摄像机不生效。
- 仅 `clip.threeD === true` 且无 `parentClipId` 的弹幕参与投影（子元素随 3D 父元素 DOM 变换，避免二次叠加）。
- `buildCameraSceneContext` 为每个片段记录由内到外的作用域锚点链（分组 `cameraPassthrough === false` 时截断外层链）。同一作用域内按以下顺序决出唯一 `Active Camera`：
  1. `scopeDepth` 降序（解组保留原组内优先于组外）；
  2. `CAMERA_SCOPE_PRIORITY` 升序：`targets`（指定片段）> `track`（父轨道，默认）> `composition`（合成全局）；
  3. 轨道索引升序（靠上轨道优先）→ 起始时间升序。
- 连续衔接的两台摄像机在边界处优先命中 `[start, end)`，避免前机位覆盖后机位。

### 2. 重采样、曲线压缩与通道合流（`bakeClipWithCamera`）
1. 收集精确断点：片段起止、弹幕关键帧、`transformDelta` 特效曲线顶点与边界跳变点、受非单位摄像机或非零 `z` 影响的 `steps(...)` 阶梯缓动跳变时刻（作为硬切点防止被 30fps RDP 插值抹平，纯静态单位相机且零深度段则保留原生 `steps(...)` 缓动）、相关摄像机切入/切出点、摄像机关键帧及摄像机自身的 `steps(...)` 跳变时刻（经 `getStepsJumpTimesMs` 展开到 `cameraStepBreaks`）。
2. `getEffectiveCameraTransformAtTime` 使用 `evaluateEasing` 统一求值摄像机预设、`cubic-bezier(...)`（保留过冲，仅对 `fov` 钳制到 `[MIN_CAMERA_FOV, MAX_CAMERA_FOV]`）与 `steps(...)`；对存在透视、缓动、旋转非线性变化或 `transformDelta` 重叠的区间按约 30fps（`CAMERA_SAMPLE_STEP_MS`）采样，在硬切点前 `0.1ms` 补采旧态。多维 RDP（`rdpSimplifyRange`）先尝试线性抽稀，整段不可见或保守外包围盒完全在画布外时跳过冗余帧。
3. 线性误差超限时，在同一对断点内尝试将多段推拉合并为 BAS 原生 `cubic-bezier`。`fitPerspectiveEasing` 用首尾缩放比估计透视曲线，同时旋转时按缩放和角度的变化量与容差加权。每段的所有变换共享缓动，按实际输出精度复查全部原始采样点（包括画面外）。每轴位置误差最多 0.15 个百分点、缩放绝对误差最多 0.008、每轴转角误差最多 0.5°。超限时保留子段。容差针对采样点，帧间由播放器插值。
4. `splitCameraClipAnimation`（及 `splitCameraClip`）在切点落入 `cubic-bezier(...)` 或预设缓动摄像机段内时通过 `splitEasingAtTime`（De Casteljau 细分）重归一化左右两侧子曲线；落入 `steps(...)` 段内时通过 `getStepsJumpTimesMs` 展开为离散 `step` 关键帧，保证拆分前后任一时刻摄像机位姿一致。
5. 遇到近裁剪、宿主颜色或透明度变化、与非零长动态特效（透明度或颜色，见 `isDynamicEffect`）重叠的区间，保留原线性抽稀，避免改变其他属性的时序、引入并行缓动冲突或在重导入时拉长颜色跳变。编译保留中间空保持点（只裁末尾空点）防止 BAS 提前插值。近裁剪可见度经 `composeOpacity` 与宿主 `opacity` 及特效 `opacityLimit` 相乘合并为唯一 `alpha` 链。
6. `button`/`path` 因 `bas.js` 不支持对其动态 `set` 缩放与三维旋转，由 `compileCameraRig` 生成零宽字符隐藏 `def text <varName>_cam` 支架承担 `x/y/scale/rotateX/rotateY/rotateZ`，原元素挂载为子元素。

---

## 重要不变量与已知限制

- 局部 BAS 导出（`currentGroup` / `selection`）仍沿用 `buildCameraSceneContext(rootTracks)` 在原工程绝对时刻完成 `bakeClipWithCamera` 采样，仅在启用 `rebaseToZero` 时平移输出时间轴，确保分组穿透（`cameraPassthrough`）与 `inheritedTargets` 画面与完整工程一致。
- `TimelineCameraClip` 自身绝不生成独立 BAS `def`；`compileClipToBas` 直接拒绝 `kind === "camera"`。
- 导出 BAS 为单向烘焙（BAS 无 camera 语法），重导入时还原为普通关键帧弹幕。
- 当 FOV 偏离 `55°` 时，锚点位置与整体缩放仍精确，但倾斜文字的局部透视收敛受 `bas.js` 硬编码 `55°` 限制为近似效果。
- `zIndex` 在 BAS 中仅 `def` 静态生效，不支持动态穿插排序；需要前后穿插时须拆分片段。
- `CAMERA_BASE_KEYFRAME_ID` 必须始终等于 `BASE_KEYFRAME_ID`（由 `pnpm test:guards` 守卫）。

---

## 画布键盘微调

暂停的 BAS 预览下，`src/core/canvasNudge.ts` 的 `nudgePosition` 对启用摄像机投影的目标提供完整屏幕坐标。即使只沿一条屏幕轴移动，倾斜摄像机也可能同时改变两个世界坐标。元素经 `PreviewPanel.vue` 的 `handleTransformCommit` 使用当前时刻与求值后的 Z，运动路点经 `TransformControls.vue` 使用路点的 `absoluteTimeMs` 与 `worldZ`，两者均由 `unprojectScreenDanmuChanges` 反投影。3D 场景视图保持原有交互。

## Verification

```sh
node --import tsx --test tests/canvas-nudge.test.ts
node --import tsx --test tests/camera.test.ts
pnpm test:compiler
pnpm test:guards
pnpm type-check
pnpm test:e2e:web camera-scene.spec.ts
```
