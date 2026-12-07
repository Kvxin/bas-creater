# AE 摄像机机制与 BAS 高级弹幕摄像机功能调研及架构设计报告

## 1. 调研背景与核心约束

### 1.1 需求目标
当前 **DanmakuCut** 基于 Bilibili 高级弹幕引擎（[bas.js](file:///workspace/bas-creater/public/bas.js)）与官方 BAS 规范（[bas-docs.md](file:///workspace/bas-creater/docs/document/bas-docs.md)、[docs.md](file:///workspace/bas-creater/docs/document/docs.md)、[guide.md](file:///workspace/bas-creater/docs/document/guide.md)）构建了时间轴、编组、关键帧与编译器体系。现计划引入一套参考 **Adobe After Effects (AE) 摄像机（Camera Layer）** 的三维镜头能力：
- **核心原理**：不改动底层 `bas.js` 运行时，而是通过虚拟摄像机的空间位姿，动态解算并驱动目标弹幕在 BAS 中的可变/可渐变属性（如位置 `x`、`y`，缩放 `scale`，三维旋转 `rotateX`、`rotateY`、`rotateZ`，以及近裁剪透明度 `alpha`）。
- **核心交互诉求**：
  1. **不占用左侧资源栏**：不在左侧面板（[ResourcesPanel.vue](file:///workspace/bas-creater/src/components/editor/ResourcesPanel.vue) / [ResourcesSidebar.vue](file:///workspace/bas-creater/src/components/editor/resources/ResourcesSidebar.vue)）新增单独一栏，保持与 AE 一致的心智——摄像机不是项目素材（Footage），而是**直接创建并存在于时间轴上的控场元素**。
  2. **兼顾“单元素作用”与“全局作用”**：既支持像 AE 全局/预合成摄像机一样统一驱动多条轨道的弹幕产生空间视差与整体运镜，也支持直接定向作用在某一条轨道中的单个弹幕元素上。

### 1.2 项目与引擎红线约束
根据仓库规范（[AGENTS.md](file:///workspace/bas-creater/AGENTS.md)）与 B 站线上播放器环境，设计必须满足以下硬约束：
- **禁止修改 `public/bas.js`**：所有摄像机效果必须在预览编译与 `.txt` 导出阶段（[compiler.ts](file:///workspace/bas-creater/src/core/compiler.ts)）编译为 100% 合法的标准 BAS DSL。
- **坐标百分比归一化**：工程内部弹幕位置 `x` / `y` 只允许存储百分比字符串（如 `"50%"`、`"-12.5%"`），经 [coordinates.ts](file:///workspace/bas-creater/src/core/coordinates.ts) 统一换算。
- **领域核心零外部依赖**：3D 相机矩阵、透视投影与重采样纯函数必须位于 `src/core/`，仅依赖 `src/core` 与 `src/types`，通过 `pnpm test:architecture` 校验。

---

## 2. After Effects (AE) 摄像机核心机制调研

AE 的摄像机之所以兼具易用性与强大表现力，核心在于**“时间轴图层化”**、**“单/双节点分离”**与**“3D 图层显式参与”**三大设计：

### 2.1 单节点摄像机（One-Node）vs 双节点摄像机（Two-Node）

| 维度 | 单节点摄像机 (One-Node Camera) | 双节点摄像机 (Two-Node Camera) |
| :--- | :--- | :--- |
| **控制核心** | 自身位置 `Position (X, Y, Z)` + 自身旋转 `Rotation (X, Y, Z)` + 焦距 `Zoom` | 自身位置 `Position (X, Y, Z)` + **目标点 `Point of Interest (POI)`** + 滚转角 `Roll (Z)` + 焦距 `Zoom` |
| **旋转轴心** | 绕**镜头自身光学中心**原地摇移（Pan / Tilt / Roll） | 镜头视线始终死锁指向目标点，移动相机即自动绕目标点做 **3D 环绕（Orbit）** |
| **典型弹幕场景** | 横纵平移扫镜（2.5D 漫游）、推进穿过弹幕海（Dolly In/Out）、镜头晃动（Shake/Roll） | 围绕画面中心主标题弹幕做 360° 空间环绕旋转、侧面斜切特写 |
| **上手门槛** | 低，参数独立直观，不会发生万向节翻转突变 | 中，做环绕极快，但当相机穿过目标点正上方时易发生朝向翻转（Up-vector flip） |

### 2.2 时间轴叠放与“活动摄像机（Active Camera）”规则
在 AE 中，新建摄像机（`图层 > 新建 > 摄像机`）会直接在时间轴中生成一条带起止时间的 **Camera 图层条**，遵循以下规则：
1. **最上层可见优先**：同一时刻若存在多个摄像机片段，时间轴上**最上方且未隐藏（`visible = true`）**的摄像机即为当前渲染的 `Active Camera`。
2. **多机位无缝切镜**：通过错开或上下叠放不同摄像机片段的 `startTime` 与 `duration`，无需复杂关键帧即可实现“机位 A 特写 → 硬切机位 B 全景”。
3. **空窗期回退默认视角**：当播放头所在时间没有任何摄像机片段覆盖时，画面自动回退到标准默认视角（与无摄像机时的 2D 画面严格一致）。

### 2.3 3D 图层开关（🎲）与预合成（Pre-comp）作用域
- **选择性受控（3D Switch）**：AE 的摄像机**只对开启了 3D 开关的图层生效**。未开启 3D 开关的图层（如固定 UI、水印、交互按钮、底部固定字幕）始终钉在屏幕 2D 坐标系中，不受镜头运动干扰。
- **预合成局部隔离（Pre-composition）**：将若干图层打组为预合成后，在预合成内部创建的摄像机仅影响该组内部图层；这与 DanmakuCut 现有的 **编组片段 `TimelineGroupClip`**（[timeline.ts](file:///workspace/bas-creater/src/types/timeline.ts#L55-L66)）天然同构。

---

## 3. BAS 弹幕引擎底层真相与能力边界分析

通过对官方文档与 [bas.js](file:///workspace/bas-creater/public/bas.js) 渲染器源码的逐行逆向核对，梳理出决定摄像机实现路径的四项核心技术事实：

### 3.1 三种 BAS 元素的动态变换支持度对比

结合 [bas-docs.md](file:///workspace/bas-creater/docs/document/bas-docs.md)、[danmuProperties.ts](file:///workspace/bas-creater/src/core/danmuProperties.ts#L32-L124) 与 `public/bas.js` 中的 `itemsTemplateOne` / `keyframesTemplate` 实现：

| BAS 属性 | `text` (`DefText`) | `button` (`DefButton`) | `path` (`DefPath`) | 对摄像机解算的意义 |
| :--- | :---: | :---: | :---: | :--- |
| `x` / `y` | `def` + `set` 连续渐变（支持负数与 `>100%` 百分比） | `def` + `set` 连续渐变 | `def` + `set` 连续渐变 | **核心平移与透视视差通道**：所有类型均可做 2D 视差位移 |
| `scale` | `def` + `set` 连续渐变 | 仅 `def` 静态生效（`set` 忽略） | 仅 `def` 静态生效（`set` 忽略） | **Z 轴纵深近大远小通道**：仅 `text` 支持动态推拉缩放 |
| `rotateX` / `Y` / `Z` | `def` + `set` 连续渐变（单位：`deg`） | **不支持** | **不支持** | **三维姿态倾角通道**：仅 `text` 支持镜头三维旋转映射 |
| `alpha` (`opacity`) | `def` + `set` 连续渐变 | 仅 `textAlpha`/`fillAlpha` 静态 | 仅 `borderAlpha`/`fillAlpha` 静态 | **近裁剪面消隐通道**：镜头穿过文字后隐藏背后倒像 |
| `anchorX` / `anchorY` | 仅 `def` 静态（`0~1`） | `bas.js` 内层支持静态偏移 | `bas.js` 内层支持静态偏移 | 决定旋转与缩放的局部参考中心点 |
| `zIndex` | 文档定义为 `def` 静态 | 文档定义为 `def` 静态 | 文档定义为 `def` 静态 | 跨客户端安全起见应视为静态层级 |
| **原生 `z` 坐标** | **无** | **无** | **无** | BAS 无 `translateZ`，必须由编辑器维护虚拟 `z` 并投影为 `x/y/scale` |

> [!IMPORTANT]
> **结论 1**：`text` 文本弹幕具备完整的 6 自由度投影载体（`x`, `y`, `scale`, `rotateX`, `rotateY`, `rotateZ` + `alpha`），可完美承载 3D 摄像机效果；而 `button` 与 `path` 在 `bas.js` 的 `@keyframes` 中仅输出 `translate(x, y)`，无法动态缩放或三维旋转，因此应默认作为 **2D 屏幕固定层**（或仅可选开启“纯 XY 视差跟随”）。

### 3.2 `bas.js` 内置透视距（Perspective）与 DOM 变换顺序
在 `public/bas.js` 的渲染器初始化逻辑中，每条弹幕容器 `.bas-danmaku-item-wrap` 硬编码了 CSS 透视属性：

```js
// public/bas.js 单条弹幕容器透视距计算
var t = (100 * this.xProportion) / 2 / Math.tan((Math.PI / 180) * 27.5);
// 即：perspective = containerWidth / (2 * tan(27.5°)) ≈ 0.9605 * containerWidth
// 在 800×450 画布下，perspective ≈ 768.40px，对应水平视场角 HFOV = 55°（约等效全画幅 36.8mm 标准镜头）
```

同时，`DefText` 的两层 DOM 结构变换顺序严格固定为：
- **外层 `.bas-danmaku-item`**（`transform-origin: 0 0`）：
  `transform: translate(x_px, y_px) rotateX(rx deg) rotateY(ry deg) rotateZ(rz deg) scale(s);`
- **内层 `.bas-danmaku-item-inner`**（`transform-origin: 0 0`）：
  `transform: [scale(fontSize/12)] translate(-anchorX * 100%, -anchorY * 100%);`

这一结构带来两个极佳的几何性质：
1. **锚点自洽**：旋转和缩放发生在外层原点 `(x_px, y_px)`，而内层将该原点对齐到了文字自身的 `(anchorX, anchorY)`，因此无论用户如何设置锚点，直接对锚点世界坐标做 3D 投影都不会产生偏移误差。
2. **原生单字透视畸变**：由于外层容器自带 `perspective`（灭点在画布中心 `50% 50%`），当 `DefText` 被赋予 `rotateX` / `rotateY` 时，文字平面自身会产生真实的近大远小透视收敛，而非生硬的平行四边形仿射切变。

### 3.3 为什么不能用 BAS 原生 `parent = "cam"` 虚拟父节点模拟摄像机？
表面上看，BAS 支持 `parent` 父子层级（[guide.md](file:///workspace/bas-creater/docs/document/guide.md#L302-L309)），似乎可以生成一个隐藏的根 `def text cam` 并让所有弹幕挂载 `parent = "cam"`。但源码分析证明**该路线在 `bas.js` 中完全不可行**：
1. **缺少 `preserve-3d`**：`.bas-danmaku-item` 与 `.bas-danmaku-item-inner` 均未声明 `transform-style: preserve-3d`（浏览器默认为 `flat`）。一旦挂载 `parent`，子元素会被强制压扁在父元素的 2D 平面内，彻底失去外层 `.bas-danmaku-item-wrap` 的 3D 透视投影，且无法表现不同 Z 深度的视差。
2. **空白父节点宽高坍缩为 0**：`bas.js` 的 `defSize()` 通过 Canvas `measureText(parent.content)` 计算父节点像素宽度作为子元素百分比坐标基准。若虚拟相机父节点 `content = ""`，则 `width = 0`，所有子元素的 `x = 50%` 都会变成 `0px`；若填入占位字符并设 `alpha = 0`，CSS `opacity` 继承会导致所有子弹幕一起透明消失。

> [!WARNING]
> **结论 2（关键技术选型）**：必须放弃运行时 `parent` 挂载方案，采用 **编译期三维空间投影烘焙（Compile-Time Camera Projection Baking）**——在编辑器内部维护相机与弹幕的 3D 坐标，在预览和导出时统一解算为每条独立弹幕的 `x / y / scale / rotateX / rotateY / rotateZ / alpha` 关键帧序列。

### 3.4 并联动画 `transform` 冲突检测机制（`setsIntervals`）
[docs.md](file:///workspace/bas-creater/docs/document/docs.md#L312) 明确指出，且 `public/bas.js` 的 `setsIntervals` 校验逻辑强制执行：
> `x`、`y`、`rotateX`、`rotateY`、`rotateZ`、`scale` 在 BAS 内部全部映射为同一个 `"transform"` 通道。同一对象若在两条并联 `set` 链中分别修改上述任意属性（例如一条链写弹幕自身 `x` 移动，另一条链写摄像机带来的 `scale` / `rotateY` 变化），`bas.js` 会判定区间冲突并**直接丢弃整组动画**。

因此，当一个弹幕既有**自身关键帧动画**、又受**摄像机运动**影响时，编译器必须像现有透明度合成函数 `composeOpacity`（[compiler.ts](file:///workspace/bas-creater/src/core/compiler.ts#L363-L421)）那样，将“弹幕局部变换曲线”与“摄像机视图变换曲线”在时间轴上**合并求值，输出唯一一条串联的 `set ... then set ...` 变换链**。

---

## 4. 产品交互与架构方案设计（不加左侧栏，兼顾单元素与全局）

围绕“不在左侧栏新增入口”且“同时支持作用于单个弹幕元素或全局”的诉求，我们对比两种候选形态，并提出一套完全契合 AE 直觉的融合方案。

### 4.1 架构方案对比

| 评估维度 | 方案 A：AE 式「时间轴摄像机片段 (`TimelineCameraClip`)」+ 作用域绑定（推荐） | 方案 B：挂载在弹幕片段上的「局部虚拟镜头修改器」 |
| :--- | :--- | :--- |
| **创建位置** | 时间轴工具栏按钮 / 时间轴空白处或片段右键菜单（**左侧栏零改动**） | 选中弹幕片段后，在右侧属性面板添加“镜头控制”折叠区（左侧栏零改动） |
| **时间轴可视化** | 独立的时间轴摄像机片段条，拥有独立 `startTime`、`duration` 与关键帧菱形点，支持拖拽、裁剪、复制、多机位切镜 | 寄生在单个弹幕片段内部，无独立时间区间，多弹幕同步运镜需逐个复制参数 |
| **全局运镜与视差** | **原生支持**：不同轨道的弹幕设置不同 Z 深度即可自动产生多层真实视差 | **不支持**：无法统一管理多个弹幕之间的公共镜头中心与相对深度 |
| **单元素定向运镜** | **原生支持**：将摄像机的 `scope` 设为“绑定指定片段 (`targets`)”或在单元素右键菜单一键“为此元素创建专属摄像机” | 原生支持 |
| **与现有编组 (`Group`) 协同** | **极佳**：放入 `TimelineGroupClip` 内部即自动成为局部预合成摄像机，放在根时间轴即为全局摄像机 | 一般：与编组无自然层级联动 |

### 4.2 推荐方案详解：时间轴原生 `Camera Clip` + 三级作用域模型

```mermaid
flowchart LR
    Create["创建入口（无左侧栏）<br/>1. 时间轴工具栏「新建摄像机」<br/>2. 轨道头右键「添加摄像机子轨道」<br/>3. 弹幕片段右键「添加专属摄像机」"] --> Clip["普通轨道的摄像机子轨道<br/>TimelineCameraClip"]
    Clip --> Scope{"作用范围 (Scope)"}
    Scope -->|"1. 当前合成/全局 (composition)"| Global["作用于当前层级（根时间轴或当前 Group 内）<br/>所有开启 3D 开关的 Text 弹幕"]
    Scope -->|"2. 指定元素 (targets)"| Single["仅直接作用于绑定的 1 个或多个弹幕片段<br/>（满足单元素独立镜头需求）"]
    Scope -->|"3. 父轨道 (track，默认)"| Parent["仅作用于摄像机子轨道所属的普通轨道"]
```

> **实现说明（PR #20）**：摄像机片段不再占用与普通轨道平级的轨道，而是放在普通轨道的通用子轨道模块 `subTracks`（`kind: "camera"`）中，时间轴左侧以可折叠的横向树形展示。父轨道的显示、锁定和删除同时作用于子轨道。作用范围为 `track`（默认，仅父轨道）、`composition`（当前层级全部轨道）和 `targets`（指定片段），优先级为指定片段 > 父轨道 > 全局；原设计中的 `below` 已移除。早期 v7 工程中的根层级摄像机轨道在加载时移入下方最近普通轨道的子轨道，`below` 转为 `composition`。

#### 1. 零左侧栏侵入的创建入口
- **全局创建**：在时间轴顶部工具栏（[TimelineToolbar.vue](file:///workspace/bas-creater/src/components/editor/timeline/TimelineToolbar.vue)）编组按钮旁增加一个 **摄像机图标按钮（New Camera）**，并在轨道空白右键菜单（[menus.ts](file:///workspace/bas-creater/src/config/menus.ts) 的 `timeline-bg`）增加「新建摄像机」。点击后在当前编辑层级（根时间轴或当前打开的编组 `Group`）最上方轨道插入一个 `TimelineCameraClip`（默认作用域为 `composition` 全局）。
- **单元素快捷创建**：在弹幕片段右键菜单（`timeline-clip`）增加 **「添加专属摄像机（Add Camera to Clip）」**。点击后自动在当前片段上方生成一条与该片段等长对齐的 `TimelineCameraClip`，且将其作用域自动绑定为 `targets: [clip.id]`（同时自动开启该弹幕的 3D 开关），一步到位实现“直接作用在某一个轨道里的某一个元素”。

#### 2. 弹幕元素的 3D 空间扩展（AE 3D Switch 体验）
在弹幕片段（`TimelineResourceClip`）及其关键帧属性上扩展两个编辑器级字段（仅保存在工程 JSON 中，不直接作为未知属性写入 BAS）：
- **`threeD?: boolean`（3D 图层开关）**：类似 AE 时间轴和变换面板里的“立方体图标”。`text` 弹幕可一键开启 3D 模式参与摄像机解算；未开启的 `text`、`button`、`path` 保持纯 2D 屏幕静止（完美保护固定字幕和交互按钮）。
- **`z?: number`（Z 轴深度，默认 `0`）**：开启 `threeD` 后，在右侧属性面板「变换（Transform）」与「动画（Animation）」标签页解锁 **Z 坐标（深度）**（支持静态偏移与关键帧动画！）。
  - `z = 0`：位于标准画布平面（默认 `scale` 比例为 `1:1`）；
  - `z > 0`：向屏幕深处推远（背景层，随镜头平移移动慢、视觉缩小）；
  - `z < 0`：向观众眼前拉近（前景层，随镜头平移移动快、视觉放大）。

#### 3. 摄像机片段自身属性设计
选中时间轴上的 `TimelineCameraClip` 时，右侧属性面板（[PropertiesPanel.vue](file:///workspace/bas-creater/src/components/editor/PropertiesPanel.vue)）自动切换为 **摄像机专属面板**，支持基础值与关键帧动画（复用现有的时间轴关键帧拖拽、吸附与插值交互！）：
- **相机类型（`cameraModel`）**：`one-node`（单节点自由相机，默认） | `two-node`（双节点目标锁定相机）。
- **作用范围（`scope`）**：`track`（仅父轨道 3D 弹幕，默认） | `composition`（当前全局/编组内全部 3D 弹幕） | `targets`（通过下拉/多选框指定一个或多个目标 `clipId`，交互与现有的父级选择器 `parentCandidates` 保持一致）。
- **空间变换（可打关键帧）**：
  - 相机位置偏移 `camX`、`camY`、`camZ`（以零偏移 `(0%, 0%, 0)` 为默认静止态，直观易调；或提供「重置机位」按钮）；
  - 目标点 `poiX`、`poiY`、`poiZ`（仅 `two-node` 模式显示，默认指向画布中心 `(50%, 50%, 0)`）；
  - 相机旋转 `rotateX`（俯仰 Pitch）、`rotateY`（偏航 Yaw）、`rotateZ`（滚转 Roll，单位 `deg`）；
  - 镜头视角 `fov`（水平视场角，默认 `55°` 严格对齐 `bas.js` 原生透视距；调小为长焦压缩，调大为广角夸张）。

---

## 5. 三维摄像机 → BAS 属性的数学投影与编译方案

### 5.1 统一参考空间与零位恒等性（Identity Guarantee）
设工程画布参考分辨率为 $W \times H$（取自工程 Schema 中的 `data.canvas`，默认 `800 × 450`，见 [projectSchema.ts](file:///workspace/bas-creater/src/core/projectSchema.ts#L126)）。定义与 `bas.js` 原生透视严格一致的基准焦距：

$$f_0 = \frac{W}{2 \tan(27.5^\circ)} \approx 0.9605 \cdot W$$

当前时刻 $t$ 摄像机的动态焦距为：

$$f(t) = \frac{W}{2 \tan\left(\frac{\text{fov}(t)}{2}\right)}$$

- **世界坐标系约定（对齐 AE 习惯）**：画布左上角为 $(0, 0, 0)$，画布中心为 $(W/2, H/2, 0)$；$+X$ 向右，$+Y$ 向下，**$+Z$ 指向屏幕深处**。
- **默认静止相机位姿**：相机光学中心默认位于 $C_0 = (W/2, H/2, -f_0)$，沿 $+Z$ 正视画布中心 $(W/2, H/2, 0)$，旋转角 $(0^\circ, 0^\circ, 0^\circ)$，视场角 $\text{fov} = 55^\circ$（即 $f = f_0$）。
- 当用户调节相机位移 $(\Delta C_x, \Delta C_y, \Delta C_z)$ 时，相机实际世界坐标为：
  $$C(t) = \left(\frac{W}{2} + \Delta C_x, \; \frac{H}{2} + \Delta C_y, \; -f_0 + \Delta C_z\right)$$

### 5.2 空间变换与 `bas.js` 属性反解流水线

对任意受控的 3D `text` 弹幕 $i$，在任意采样时刻 $t$，先由 [keyframes.ts](file:///workspace/bas-creater/src/core/keyframes.ts) 求出其局部属性 $(X_i, Y_i, Z_i, S_i, \theta_{xi}, \theta_{yi}, \theta_{zi}, \alpha_i)$，再执行以下四步几何投影：

#### 第一步：世界坐标转相机视图坐标（View Space）
将弹幕锚点 $P_i = (X_i, Y_i, Z_i)$ 变换到相机局部坐标系：
$$P_v = (x_v, y_v, z_v)^T = R_{\text{cam}}(t)^{-1} \cdot \big(P_i(t) - C(t)\big)$$
其中：
- **单节点模式**：$R_{\text{cam}}(t) = R_y(\psi) \cdot R_x(\theta) \cdot R_z(\phi)$（按航向-俯仰-滚转构建相机姿态矩阵）；
- **双节点模式**：由相机位置 $C(t)$、目标点 $T(t)$ 与滚转角 $\phi(t)$ 通过标准 `lookAt(C, T, up)` 正交化构造 $R_{\text{cam}}(t)$。

#### 第二步：近裁剪面保护（Near-Plane Clipping）
在透视投影中，若镜头推进穿过某条弹幕（即 $z_v \le z_{\text{near}}$，例如取 $z_{\text{near}} = 0.02 \cdot f_0$），分母 $z_v \le 0$ 会导致坐标发散至无穷大或产生上下颠倒的背后镜像。
- 当 $z_v \le z_{\text{near}}$ 时：将投影深度钳制在 $z_{\text{near}}$ 避免数值溢出，同时输出 **`alpha = 0`**（或在 $[z_{\text{near}}, 2 z_{\text{near}}]$ 区间内平滑乘上渐隐系数），使飞过镜头背后的弹幕像真实摄影机一样自然消隐。

#### 第三步：透视投影解算 BAS `x`、`y` 与 `scale`
$$k(t) = \frac{f(t)}{\max(z_v, z_{\text{near}})}$$
$$x_{\text{bas}}(t) = \left(\frac{1}{2} + \frac{x_v \cdot k(t)}{W}\right) \times 100\%, \qquad y_{\text{bas}}(t) = \left(\frac{1}{2} + \frac{y_v \cdot k(t)}{H}\right) \times 100\%$$
$$\text{scale}_{\text{bas}}(t) = S_i(t) \cdot k(t)$$

**零位校验**：当相机处于默认零位（$\Delta C = 0, R_{\text{cam}} = I, f = f_0$）且弹幕 $Z_i = 0$ 时，$z_v = f_0 \implies k(t) = 1 \implies x_{\text{bas}} = X_i/W \times 100\%, \; y_{\text{bas}} = Y_i/H \times 100\%, \; \text{scale}_{\text{bas}} = S_i$——**与未加摄像机时 100% 恒等**；且由于最终输出为相对 $W, H$ 的百分比，在任意 16:9 播放器窗口尺寸下缩放比例完全一致。

#### 第四步：三维姿态复合与 `bas.js` 欧拉角反解（`rotateX / Y / Z`）
注意世界空间 $+Z$ 指向屏幕内，而 CSS3D 规范中右手系 $+Z$ 指向屏幕外（因此 CSS `rotateX(+deg)` 上沿向屏幕内倒、`rotateY(+deg)` 右沿向屏幕外翘、`rotateZ(+deg)` 顺时针旋转）。将两者手性对齐后，弹幕相对相机的旋转矩阵为：
$$R_{\text{rel}}(t) = R_{\text{cam,css}}(t)^{-1} \cdot R_{i,\text{css}}(t)$$
严格按照 `public/bas.js` 的外层 DOM 矩阵乘法顺序 $R_{\text{rel}} = R_x(\theta_x') \cdot R_y(\theta_y') \cdot R_z(\theta_z')$ 反解内在欧拉角：
$$\theta_y' = \arcsin\big(\text{clamp}(R_{02}, -1, 1)\big)$$
$$\theta_x' = \text{atan2}(-R_{12}, R_{22}), \qquad \theta_z' = \text{atan2}(-R_{01}, R_{00}) \quad (\text{当 } |\cos\theta_y'| > 10^{-6})$$
- **跨帧连续角度展开（Angle Unwrapping）**：CSS `@keyframes` 对 `rotateX/Y/Z` 做纯标量线性插值。若前一采样点为 `179°`、下一采样点反解出 `-179°`，CSS 会在两帧间反向狂转 `358°`。因此在解算时间序列时，需执行 `unwrapAngle(prevDeg, rawDeg)`（加减 `360°` 的整数倍使相邻帧差值绝对值 $\le 180°$），保证任意多圈环绕平滑过渡。

### 5.3 非线性轨迹重采样与自适应曲线抽稀（RDP 算法）

```mermaid
flowchart TD
    A["合并时间区间<br/>弹幕片段可见窗口 [0, clip.duration]"] --> B{"当前区间内是否存在<br/>活动摄像机运动 / Z 推拉 / 旋转？"}
    B -->|"否（静态机位或纯 2D 静止）"| C["仅在原始关键帧时刻精准求值<br/>生成最简 set 链（零体积膨胀）"]
    B -->|"是（存在 1/z 透视或三角函数非线性运动）"| D["按帧步长 Δt（如 33ms / 帧率步长）密集采样<br/>计算投影序列 (x%, y%, scale, rX, rY, rZ, alpha)"]
    D --> E["Ramer-Douglas-Peucker (RDP) 多维误差简化<br/>容差示例：位置 0.05%、角度 0.2°、缩放 0.005"]
    E --> F["与现有 composeOpacity / colorChain 合流<br/>在 compiler.ts 输出单一无冲突 set / then set 序列"]
```

**为什么要做重采样 + RDP 抽稀？**
1. **解决透视非线性失真**：即使摄像机 `camZ` 做匀速直线推进，投影比例 $k(t) = f / (f_0 + Z_i - \Delta C_z(t))$ 也是关于时间 $t$ 的**双曲线函数**；相机环绕旋转时 $(x_{\text{bas}}, y_{\text{bas}})$ 则是正余弦/正切曲线。若只在首尾两个关键帧求值，BAS 的线性插值会导致近处加速感丢失、不同深度图层之间发生“打滑错位”。
2. **控制导出 BAS 文本体积**：B 站高级弹幕对单条脚本字符长度有限制。引入 **RDP（Ramer-Douglas-Peucker）自适应折线简化**后：
   - 摄像机静止区间自动合并为 **1 条 `set`**；
   - 纯 `camX / camY` 匀速横移（$k(t)$ 恒定，投影严格线性）经 RDP 简化后自动坍缩回 **1 条 `set`**；
   - 仅在剧烈推镜、加速缓动或三维环绕区间保留必要拐点，实现视觉精度与代码体积的最优平衡。

### 5.4 引擎固有局限与工程降级策略

| 局限项 | 根因说明（基于 `bas.js` 源码与多端播放器） | 工程应对策略 |
| :--- | :--- | :--- |
| **前后遮挡关系（Z-Sorting）无法在运动中动态互换** | 官方规范中 `zIndex` 仅在 `def` 静态定义；虽 Web `bas.js` 的 `getStyleOut` 偶然输出了 `z-index`，但移动端原生播放器不保证支持动态切换 `zIndex`。 | 1. 编译 `def` 时若未手动指定 `zIndex`，可按弹幕初始相机深度 $-z_v(0)$ 自动赋予默认层级；<br/>2. 若两层弹幕在环绕中发生前后穿插且需严格遮挡翻转，提示用户在穿插时刻使用时间轴现有的 **分割片段（Split Clip）** 功能切分即可无损更新 `zIndex`。 |
| **极端广角/长焦下单块超大文字内部的灭点固定** | `bas.js` 外层容器固定了 `perspective ≈ 0.96 W` 且 `perspective-origin: 50% 50%` 不可由 DSL 修改。 | 弹幕整体的锚点位置 `(x, y)` 和整体大小 `scale` 完全遵循相机的动态 `fov` 与镜头中心；仅单个特大号文字块在极大斜切角下的字形内部收敛率仍按 `55°` 渲染，实际观感差异极小。 |
| **`parent` 子弹幕与摄像机的叠加限制** | 若弹幕 A 已绑定 `parentClipId` 到弹幕 B，`bas.js` 中 A 的坐标相对 B 的局部平面且无 `preserve-3d`。 | 仅对**根级 3D 弹幕（无 `parentClipId`）**应用摄像机投影；其挂载的子弹幕自动随父弹幕 DOM 一起移动、缩放和旋转，无需二次投影（避免双重叠加）。 |
| **BAS `.txt` 逆向重导入为单向烘焙** | 导出的 `.txt` 中只包含烘焙后的标准 BAS `def` 与 `set` 语句，BAS 语法本身没有 `camera` 关键字。 | 工程文件（`.json` / 项目归档）完整保留 `TimelineCameraClip` 与弹幕原始局部关键帧（非破坏性编辑）；导出 `.txt` 再通过 `basImport.ts` 导入时，按普通关键帧弹幕还原画面。 |

---

## 6. 与 DanmakuCut 现有代码架构的落点规划

严格遵循项目现有的分层边界（`src/types` → `src/core` → `src/stores` → `src/components`），完全复用现有基础设施，不引入冗余抽象：

1. **类型定义层（`src/types/`）**
   - [timeline.ts](file:///workspace/bas-creater/src/types/timeline.ts)：
     - 新增 `CameraScopeMode = "track" | "composition" | "targets"` 与 `CameraModel = "one-node" | "two-node"`；
     - 新增 `TimelineCameraKeyframe` / `TimelineCameraClip`（`kind: "camera"`），并加入联合类型 `TimelineClip = TimelineResourceClip | TimelineGroupClip | TimelineCameraClip`；
     - 在 `TimelineResourceClip` 中新增可选字段 `threeD?: boolean`、`z?: number`，在 `TimelineKeyframeProperties` 中新增可选字段 `z?: number`。
2. **领域核心层（`src/core/`，纯函数无副作用）**
   - **新增 `src/core/camera.ts`**：实现活动摄像机查找（支持 `track` / `composition` / `targets` 过滤与编组嵌套隔离）、相机关键帧插值、3D 视图与透视投影矩阵、`bas.js` `XYZ` 欧拉角反解与连续展开、近裁剪面消隐、以及 RDP 自适应曲线采样器。
   - **[keyframes.ts](file:///workspace/bas-creater/src/core/keyframes.ts)**：在预览求值入口支持传入当前时间点的活动相机状态，供预览区变换控件与胶片缩略图（Filmstrip）读取投影后姿态。
   - **[compiler.ts](file:///workspace/bas-creater/src/core/compiler.ts)**：在 `compileTimelineToBas` 中跳过 `TimelineCameraClip` 自身的 `def` 输出，改为提取当前作用域摄像机上下文，在编译受控的 `threeD` 文本弹幕时调用 `camera.ts` 生成合成后的唯一 `transform` + `alpha` 关键帧链。
   - **[projectSchema.ts](file:///workspace/bas-creater/src/core/projectSchema.ts)**：升级 `PROJECT_VERSION`（如 `6 → 7`），旧版本工程（`v1~v6`）无缝兼容升级（无相机片段、`threeD` 缺省关闭），同时增加对 `TimelineCameraClip` 及其 `targetClipIds` 引用的合法性校验。
   - **[splitClip.ts](file:///workspace/bas-creater/src/core/splitClip.ts) & [timelineTracks.ts](file:///workspace/bas-creater/src/core/timelineTracks.ts)**：支持对 `TimelineCameraClip` 进行分割、复制粘贴、左右裁剪与移入/移出编组 `Group`。
3. **状态与视图交互层（`src/stores/` & `src/components/editor/`）**
   - **[TimelineToolbar.vue](file:///workspace/bas-creater/src/components/editor/timeline/TimelineToolbar.vue) & [menus.ts](file:///workspace/bas-creater/src/config/menus.ts)**：提供工具栏「新建摄像机」按钮、轨道空白右键「新建摄像机」、弹幕片段右键「新建专属摄像机」。
   - **[TimelinePanel.vue](file:///workspace/bas-creater/src/components/editor/TimelinePanel.vue)**：为 `kind === "camera"` 的片段配置专属视觉主题色（如青色/琥珀色镜头条与相机图标），直接复用现有的片段拖拽、边缘缩放与关键帧菱形点交互。
   - **[PropertiesPanel.vue](file:///workspace/bas-creater/src/components/editor/PropertiesPanel.vue)**：选中摄像机片段时渲染 `CameraClipProperties.vue`（模式、作用域、目标拾取、位置/目标点/旋转/FOV、关键帧列表）；选中 `text` 弹幕片段时在变换与动画页提供 `3D 开关` 与 `Z 深度` 输入。
   - **[PreviewPanel.vue](file:///workspace/bas-creater/src/components/editor/PreviewPanel.vue) & [TransformControls.vue](file:///workspace/bas-creater/src/components/editor/controls/TransformControls.vue)**：支持在预览区切换「活动摄像机视图（渲染真实镜头画面）」与「局部正交编辑视图（临时旁路摄像机以便精准摆放弹幕初始位置）」，防止镜头大角度倾斜时鼠标拖拽弹幕定位困难。

---

## 7. 最终落地实现与扩展能力（已实现）

围绕上述调研与讨论，已在当前代码库完整落地了 **AE 式时间轴三维摄像机（`TimelineCameraClip`）** 体系，关键补充设计如下：

1. **一/双节点协同支持**：同时支持 **单节点自由相机（`one-node`）**（位置 `camX/camY/camZ` + 旋转 `rotateX/rotateY/rotateZ` + 视场角 `fov`）与 **双节点目标锁定相机（`two-node`）**（含目标点 `poiX/poiY/poiZ` 与滚转 `rotateZ`）。
2. **AE 严谨 3D 开关 + Billboard 自动朝向**：
   - `text` 弹幕默认保持 2D 模式；开启 **3D 图层（`threeD`）** 后解锁 `Z 深度`（支持关键帧动画）并受活动摄像机驱动。
   - 新增 **始终朝向摄像机（`billboard`）** 开关：开启后星点/粒子类弹幕始终正对相机平面，避免在 360° 环视中被压扁成细线；主标题文本关闭该开关以保留完整的三维透视翻转质感。
3. **编组穿透控制（`cameraPassthrough`）**：
   - `TimelineGroupClip` 默认允许外层全局摄像机穿透作用于组内 3D 弹幕（同时支持在属性面板关闭以作独立隔离空间）；组内存在本地摄像机时，组内相机优先生效；对含全局相机的编组执行「解除编组」时，相机作用域自动收敛为原组内片段（`targets`），确保解组前后画面零跳变。
4. **预览双视角与逆投影交互**：
   - 预览工具栏提供 **「活动摄像机 / 2D 正交视图」** 一键切换；在「活动摄像机」模式下直接拖拽 3D 弹幕时，通过射线-平面交点逆投影自动反推修改弹幕世界坐标。

### 3D 星空全景环视 BAS 烘焙输出原理示例

以下为通过时间轴摄像机（`rotateY: 0° → 360°`）驱动静止三维星点（`billboard: true`）与四方立牌文案（`billboard: false`）后，自动编译生成的标准 BAS 代码结构示意（经 `public/bas.js` 解析器校验通过）：

```js
def text obj_star_far {
    content = "✦   ·   ✧"
    x = 50%
    y = 38%
    zIndex = 1
    scale = 0.7273
    color = 0x93c5fd
    anchorX = 0.5
    anchorY = 0.5
    fontSize = 3%
    duration = 8s
}
set obj_star_far { x = 35.12% y = 38% scale = 0.7421 } 0.4s
then set obj_star_far { x = -18.45% y = 38% scale = 0.8912 } 0.6s
then set obj_star_far { opacity = 0 } 0.05s // 进入镜头背后近裁剪面自动消隐

def text obj_sign_right {
    content = "⚡ 空间视差 · 右侧象限"
    x = 50%
    y = 50%
    zIndex = 10
    scale = 0.9605
    color = 0xfef08a
    anchorX = 0.5
    anchorY = 0.5
    fontSize = 5%
    rotateY = -90
    duration = 8s
}
set obj_sign_right { x = 92.4% scale = 0.98 rotateY = -45 } 1s
then set obj_sign_right { x = 50% scale = 1 rotateY = 0 } 1s // 相机转到 +90° 时端正居中
```
