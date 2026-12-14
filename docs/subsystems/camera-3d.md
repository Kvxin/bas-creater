# 3D 摄像机与透视投影编译

## 职责与边界（Source of Truth）

本子系统在不修改 `public/bas.js` 的前提下，提供类似 Adobe After Effects 的时间轴三维摄像机能力：在编辑器内维护摄像机位姿与弹幕虚拟 Z 深度，预览与导出时统一在编译期烘焙为标准 BAS 2D/3D 变换关键帧。

| 关注点 | 唯一事实源（文件与符号） | 说明 |
| --- | --- | --- |
| **摄像机数学、作用域与烘焙** | `src/core/camera.ts`（`DEFAULT_CAMERA_FOV`、`DEFAULT_CAMERA_TRANSFORM`、`CAMERA_TRANSFORM_KEYS`、`CAMERA_BASE_KEYFRAME_ID`、`buildCameraSceneContext`、`resolveActiveCameraForClipAtTime`、`projectDanmuSampleWithCamera`、`unprojectScreenDanmuChanges`、`bakeClipWithCamera`、`splitCameraClip`、`splitCameraClipAnimation`、`normalizeCameraKeyframes`） | 全部为纯函数，零外部依赖 |
| **类型定义** | `src/types/timeline.ts`（`TimelineCameraClip`、`CameraModel`、`CameraScope`、`CameraTransform`、`CameraKeyframe`、`TimelineSubTrack`） | `kind: "camera"` 与 `resource`/`group` 互斥 |
| **隐藏支架与合流编译** | `src/core/compiler.ts`（`compileResolvedClip`、`compileCameraRig`、`composeOpacity`） | `text` 直接烘焙；`button`/`path` 经零宽字符 `def text <varName>_cam` 支架承载 3D 变换 |
| **编组/解组作用域继承** | `src/stores/timeline/groups.ts`（`createTimelineGroups`）、`src/core/timelineTracks.ts`（`cloneClip`） | 保证成组与解组前后活动摄像机决策完全等价 |
| **属性编辑与文案** | `src/components/editor/properties/CameraClipProperties.vue`、`src/i18n/messages/camera.ts` | 摄像机直接存在于时间轴子轨道，不在左侧资源栏增设分类 |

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

## 作用域规则与编译期烘焙路径

### 1. 轨道归属与三级作用域优先级
- `TimelineCameraClip` **只能存在于普通弹幕轨道的 `subTracks`（`kind: "camera"`）中**，不可放入普通主轨道或音频轨道；父轨道或摄像机子轨道隐藏时摄像机不生效。
- 仅 `clip.threeD === true` 且无 `parentClipId` 的弹幕参与投影（子元素随 3D 父元素 DOM 变换，避免二次叠加）。
- `buildCameraSceneContext` 为每个片段记录由内到外的作用域锚点链（分组 `cameraPassthrough === false` 时截断外层链）。同一作用域内按以下顺序决出唯一 `Active Camera`：
  1. `scopeDepth` 降序（解组保留原组内优先于组外）；
  2. `CAMERA_SCOPE_PRIORITY` 升序：`targets`（指定片段）> `track`（父轨道，默认）> `composition`（合成全局）；
  3. 轨道索引升序（靠上轨道优先）→ 起始时间升序。
- 连续衔接的两台摄像机在边界处优先命中 `[start, end)`，避免前机位覆盖后机位。

### 2. 重采样、RDP 抽稀与通道合流（`bakeClipWithCamera`）
1. 收集精确断点：片段起止、弹幕关键帧、相关摄像机切入/切出点与摄像机关键帧。
2. 对存在透视或旋转非线性变化的区间按 ~30fps（`CAMERA_SAMPLE_STEP_MS`）采样，在硬切点前 `0.1ms` 补采旧态，再经多维 RDP（`rdpSimplifyRange`）按位置/缩放/旋转/可见度容差抽稀；整段不可见或保守外包围盒完全在画布外时误差记为 `0` 自动跳过冗余帧。
3. 编译时保留中间空保持点（只裁末尾空点）防止 BAS 提前插值；近裁剪可见度经 `composeOpacity` 与宿主 `opacity` 及特效 `opacityLimit` 相乘合并为唯一 `alpha` 链。
4. `button`/`path` 因 `bas.js` 不支持对其动态 `set` 缩放与三维旋转，由 `compileCameraRig` 生成零宽字符隐藏 `def text <varName>_cam` 支架承担 `x/y/scale/rotateX/rotateY/rotateZ`，原元素挂载为子元素。

---

## 重要不变量与已知限制

- `TimelineCameraClip` 自身绝不生成独立 BAS `def`；`compileClipToBas` 直接拒绝 `kind === "camera"`。
- 导出 BAS 为单向烘焙（BAS 无 camera 语法），重导入时还原为普通关键帧弹幕。
- 当 FOV 偏离 `55°` 时，锚点位置与整体缩放仍精确，但倾斜文字的局部透视收敛受 `bas.js` 硬编码 `55°` 限制为近似效果。
- `zIndex` 在 BAS 中仅 `def` 静态生效，不支持动态穿插排序；需要前后穿插时须拆分片段。
- `CAMERA_BASE_KEYFRAME_ID` 必须始终等于 `BASE_KEYFRAME_ID`（由 `pnpm test:guards` 守卫）。

---

## Verification

```sh
node --import tsx --test tests/camera.test.ts
pnpm test:compiler
pnpm test:guards
pnpm type-check
```
