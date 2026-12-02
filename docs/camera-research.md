# 摄像机功能调研：AE 摄像机 × BAS 弹幕

> 目标：在 DanmakuCut 中提供类似 After Effects（AE）摄像机的能力。摄像机不放在左侧独立栏，而是像 AE 一样作为时间轴中的一个“图层/片段”，作用于全局、某个分组，或某一个弹幕片段。最终产物仍是标准 BAS 脚本，通过改写弹幕的 `x`、`y`、`scale`、`rotateX/Y/Z` 实现镜头效果。
>
> 依据：`public/bas.js` 渲染源码（只读分析）、`docs/document/*.md` 官方文档、`src/core/compiler.ts` / `src/core/keyframes.ts` 等现有实现。

---

## 1. 结论速览

| 问题 | 结论 |
| --- | --- |
| BAS 能否原生支持摄像机？ | 不能。BAS 没有 `z`、`perspective`、相机对象，也没有矩阵变换语法。 |
| 能否在导出时“烘焙”成 BAS？ | 能。编辑器保存三维场景和相机数据，编译时投影成每个弹幕的 `x/y/scale/rotateX/Y/Z` 关键帧。 |
| 精度如何？ | 当相机视角等于 BAS 固定视角（水平 55°，约等于 AE 35mm 预设）时，**投影结果与真实三维相机完全一致**（`button` / `path` 通过 3.3 的父级支架同样适用）（已用数值脚本验证，误差为 0）。其他视角为近似。 |
| 哪些类型可以完整生效？ | 三种类型都可以。`text` 自身就能动画位置、缩放和三轴旋转。`button` / `path` 自身只能动画位置，但放进一个空内容的 `text` 父级后，父级的旋转、缩放和透视会作用到子元素上（见 3.3，已用真实 `bas.js` 实测）。 |
| 默认相机是否改变现有工程？ | 不改变。默认相机位置 `(W/2, H/2, -p)`、无旋转时，投影结果与原坐标完全一致，可作为无损的默认值。 |
| 主要代价 | 相机运动是非线性的，而 BAS 只做线性插值，需要按时间采样，生成更多 `then set`；`zIndex` 不能动画，深度排序只能静态决定或拆分片段。 |

---

## 2. AE 摄像机调研

### 2.1 AE 摄像机的基本模型

| 概念 | AE 中的行为 | 对本项目的意义 |
| --- | --- | --- |
| 摄像机是图层 | 通过“新建 > 摄像机”加入合成的时间轴，有入点、出点、关键帧，与普通图层排在同一列表中 | 摄像机应作为时间轴里的片段，而不是左侧独立面板 |
| 3D 图层开关 | 只有打开 3D 开关的图层受摄像机影响，2D 图层保持屏幕坐标 | 每个弹幕片段需要一个“3D 图层”开关 |
| 生效相机 | 同一时刻有多个摄像机时，时间轴中最上方、且在当前时间有效的摄像机生效 | 可直接沿用“最上层且覆盖当前时间”的规则 |
| 作用范围 | 摄像机只影响所在合成；预合成内部可有自己的相机 | 根时间轴相机 = 全局，分组片段内的相机 = 局部 |
| 单节点相机 | 只有位置、方向、X/Y/Z 旋转 | 自由运动，适合推拉、摇移 |
| 双节点相机 | 额外有“目标点”（Point of Interest），相机始终朝向目标点 | 适合环绕某个弹幕，方便“对准某个元素” |
| 镜头参数 | 缩放（Zoom）、焦距、胶片尺寸、视角；关系为 `zoom = (合成宽 / 2) / tan(视角 / 2)` | 本项目可以只暴露“视角/缩放”，其余作为预设 |
| 默认位置 | 默认相机在 `(W/2, H/2, -zoom)`，朝 +Z 方向看向合成中心，此时 3D 图层的 z=0 画面与 2D 画面一致 | 与 BAS 的固定透视正好对应，见 3.2 |
| 景深 | 焦距距离、光圈、模糊层次 | BAS 没有模糊滤镜，不做 |
| 相机工具 | 轨道（Orbit）、XY 平移（Track XY）、Z 推拉（Track Z）、统一摄像机工具 | 第二阶段可在预览画布上实现拖拽操作 |
| 父级与空对象 | 常用“空对象 + 父级”做相机绑定（如环绕运动） | 双节点相机的目标点可以绑定某个弹幕片段，替代空对象 |
| 坐标约定 | x 向右、y 向下、z 指向屏幕里面 | 需要和 CSS（z 指向观众）互相转换 |
| 近平面裁剪 | 位于相机背后的图层不渲染 | 编译时需要隐藏深度 ≤ 0 的弹幕 |

### 2.2 AE 中图层的 3D 变换

3D 图层的变换属性：锚点（xyz）、位置（xyz）、缩放（xyz）、方向（Orientation）、X/Y/Z 旋转、不透明度。

本项目已有 `x`、`y`、`scale`、`rotateX/Y/Z`、`anchorX/Y`、`opacity`，只缺少 **位置 Z**。不建议做非等比的三轴缩放和“方向 + 旋转”双套属性，因为 BAS 无法表达，也没有实际需求。

### 2.3 AE 镜头预设与 BAS 视角对照

| AE 预设（36mm 胶片） | 水平视角 | 1920 宽合成的 zoom |
| --- | --- | --- |
| 15mm | 100.4° | 约 800 px |
| 20mm | 83.97° | 约 1067 px |
| 24mm | 73.74° | 约 1280 px |
| 28mm | 65.47° | 约 1493 px |
| **35mm** | **54.43°** | **约 1867 px** |
| 50mm（默认） | 39.6° | 约 2667 px |
| 80mm | 25.36° | 约 4267 px |
| 135mm | 15.19° | 约 7200 px |
| 200mm | 10.29° | 约 10667 px |
| **BAS 固定透视** | **55°** | **约 1844 px（0.9605 × 宽度）** |

注：数值按 AE 36mm 胶片宽度计算：`视角 = 2·atan(18 / 焦距)`，`zoom = 合成宽 × 焦距 / 36`。

---

## 3. BAS 渲染机制调研（与摄像机相关的部分）

### 3.1 关键源码事实（`public/bas.js`）

1. **固定透视**：每条 BAS 弹幕会生成一个全屏的 `.bas-danmaku-item-wrap`，透视距离为

   ```js
   // bas.js 渲染器 init()
   t = (100 * this.xProportion) / 2 / Math.tan((Math.PI / 180) * 27.5);
   // <div class="bas-danmaku-item-wrap" style="perspective: t px">
   ```

   即 `p = W / 2 / tan(27.5°) ≈ 0.9605 W`，水平视角 55°，透视中心在画面中心（wrap 为 `left:0; right:0; top:0; height:100%`）。`W` 是 `resize(width, height)` 按分辨率比例算出的渲染区宽度，不是窗口宽度，因此画面比例固定。

2. **变换顺序**：文本弹幕的 `transform` 为

   ```text
   translate(x px, y px) rotateX(a deg) rotateY(b deg) rotateZ(c deg) scale(s)
   ```

   `.bas-danmaku-item` 的 `transform-origin` 为 `0 0`，内部元素再按 `translate(-anchorX*100%, -anchorY*100%)` 偏移，所以旋转和缩放都以锚点为中心。这和 AE 图层“锚点 + 位置 + 旋转 + 缩放”的模型一致。

3. **类型差异（元素自身的动画）**：
   - `text`：`x/y/scale/rotateX/Y/Z` 都可动画。
   - `button` / `path`：`keyframesTemplate` 中只输出 `translate(x, y)`，`path` 的 `scale` 被固定为 1；`path` 的静态缩放通过 SVG 宽高生效，`button` 的静态 `scale` 写在 `def` 的 transform 中。
   - 本项目 `src/core/danmuProperties.ts` 中 `scale` / `rotate*` 的 `animatableOn` 也只有 `text`。
   - 这只是“元素自身”的限制。借助 `parent`，`button` / `path` 可以跟随父级旋转和缩放，见 3.3。

4. **没有 z 与 `preserve-3d`**：BAS 不支持 `translateZ`，wrap 也没有 `transform-style: preserve-3d`。每个元素都在 z=0 平面上旋转。子元素嵌在父元素内部，会被压平到父元素平面上（详见 3.3）。

5. **线性插值**：每个 `set` 被编译成一段 CSS `@keyframes`（只有 0% / 100%），浏览器对相同函数列表的 `transform` 按分量线性插值。本项目编译器也只接受 `linear` 关键帧（`validateKeyframesForCompile`）。

6. **变换属性互斥**：官方文档说明“由于技术限制，x y rotateX rotateY rotateZ scale 视为相同属性”。并行的 `set` 链如果同时写这些属性，bas.js 的 `setsIntervals` 冲突检测会丢弃其中一组。**因此相机不能作为单独的 `set` 链叠加，必须与片段自身的变换关键帧合并成一条链。**

7. **不可动画的属性**：`zIndex`、`anchorX/Y`、`parent` 只能在 `def` 中设置。

### 3.2 核心发现：BAS 本身就是一台固定的 AE 相机

CSS 透视 `p` + 透视中心在画面中心，等价于一台位于 `(W/2, H/2, -p)`（AE 坐标）、朝向画面、视角 55° 的针孔相机。这与 AE 默认相机的摆放方式相同。

因此可以用**以视点为中心的等比缩放**，把任意相机下的三维图层换算成 BAS 能表达的二维变换：

- 中心投影下，图层以视点为中心整体缩放 `k` 倍后，成像不变。
- 选 `k = p / d`（`d` 为图层锚点在相机空间的深度），图层被移到 BAS 的 z=0 平面上，同时放大或缩小 `k` 倍。
- 图层的朝向用相对相机的旋转 `R = R_cam^-1 · R_layer` 表示，再分解成 BAS 的 `rotateX · rotateY · rotateZ` 欧拉角。

当相机 zoom 等于 `p` 时，上述换算对任意旋转的文本弹幕**完全精确**，包括透视变形。原型脚本随机生成相机位置、相机旋转、图层位置、图层旋转，对比真实三维投影和 BAS CSS 渲染公式，三组结果的屏幕坐标完全一致。

当 zoom ≠ `p` 时，锚点位置和整体大小仍然精确，只有元素自身的透视变形强弱有偏差（偏差系数为 `zoom / p`）。对弹幕这类小元素通常不易察觉，界面上应标注“非 BAS 原生视角为近似效果”。

### 3.3 `parent` 父级容器：让 `button` / `path` 也能旋转和缩放

**源码事实（`public/bas.js`）**

1. `itemsTemplate` 只输出没有 `parent` 的根元素。子元素只会在 `itemsTemplateOne` 的 `DefText` 分支中渲染，生成的 DOM 放在父元素的 `.bas-danmaku-item-inner` 里。`DefButton` / `DefPath` 分支不渲染子元素，所以**父级必须是 `text`**。本项目编译器也有同样的校验（`Parent clip ... must be text`）。父子可以多层嵌套。
2. 子元素是父元素 DOM 的后代，所以父元素的整个 `transform` 链都会作用到子元素上：`translate`、`rotateX/Y/Z`、`scale`，以及父级 inner 上的锚点偏移和 `fontSize < 12` 时的 `scale(fontSize/12)`。父级的 `alpha`（CSS `opacity`）也会和子元素的透明度相乘。
3. 子元素的 `x / y` 以父元素尺寸为参考：def 中用 `attrs.width / 100`、`attrs.height / 100` 换算，动画中 `animationTemplate` 用同样的参考尺寸。父元素尺寸来自 `defSize`：如果 `text` 同时写了 `width` 和 `height`，就直接使用它们（解析阶段的属性合并会保留这两个未写进文档的属性）；否则按 `content` 测量文字宽度，高度取 `fontSize`。
4. 父元素所有动画结束后，`animationCallback` 会移除父元素的 DOM，子元素随之消失，所以父元素的时长必须覆盖子元素。
5. `path` 可以显式设置 `anchorX / anchorY`，`getStyleIn` 会在 inner 上输出 `translate(-anchorX*100%, -anchorY*100%)`。`button` 的锚点只平移 inner 中的文字，不平移按钮背景，这是 BAS 现有的行为。
6. 父级没有 `preserve-3d`，所以子元素**自身**的 `rotateX / rotateY` 会先被压平到父元素平面，变成没有透视的正交压缩。子元素在父平面内的变换（平移、`rotateZ`、`scale`）仍然正确，因为它们会和父平面一起参与透视。

**实测**：在无头 Chrome 中用真实的 `public/bas.js` + jQuery 渲染，画布 1000×562，动画结束后读取 `getBoundingClientRect`：

```text
def text rigA { content="" x=25% y=50% }
def path p { parent="rigA" x=0 y=0 anchorX=0.5 anchorY=0.5 d="M0 0 L100 0 L100 50 L0 50 Z" viewBox="0 0 100 50" }
set rigA { rotateZ=90 scale=2 } 500ms
then set rigA {} 5s
```

| 用例 | 结果 | 结论 |
| --- | --- | --- |
| `path` 100×50，父级动画 `rotateZ=90 scale=2` | 包围盒 100×200，中心约在 (254, 281)，父级矩阵为 `matrix(0, 2, -2, 0, 250, 281)` | `path` 跟随父级完成旋转和缩放动画。中心偏离约 4px，是 inline SVG 基线留白导致的 |
| `button`，父级动画 `rotateY=60 scale=1.5` | 按钮呈透视梯形，宽高同步放大 | `button` 可以获得 3D 旋转、透视和缩放 |
| `text` 子元素自身 `rotateY=60`，对比不带父级的同一文本 | 子元素宽 37.8px，近似 cos60° 的正交压缩；不带父级的文本因透视宽 13.0px | 子元素自身的 X/Y 旋转没有透视，必须交给父级 |
| 父级 `alpha=0.5` | 子元素的有效透明度为 0.5 | 父级透明度会和子元素相乘 |

**对摄像机方案的意义**：编译时给每个受相机影响的片段生成一个隐藏的 `text` 父级（下文称“相机支架”，`content=""`）。相机投影出的位置、缩放和三轴旋转都写在支架上，原片段作为支架的子元素放在 `x=0, y=0`。这样 `text`、`button`、`path` 都能完整受相机影响，相机变换链和片段自身的动画链也分别位于两个 def 上，不会触发 BAS 的变换属性冲突。

---

## 4. 投影公式（编译期烘焙）

记号：画布参考尺寸 `W × H`（来自 `KeyframeReferenceSize`），`p = W / (2·tan 27.5°)`。下面使用 CSS 坐标（x 右、y 下、z 指向观众）；界面上的 Z 可以按 AE 习惯取反显示。

1. **图层世界坐标**：`P = (x_px, y_px, z)`，其中 `x_px / y_px` 由片段的百分比 `x / y` 换算，`z` 是新增属性（默认 0）。图层旋转 `R_l = Rx(rotateX)·Ry(rotateY)·Rz(rotateZ)`，缩放 `s_l = scale`。
2. **相机**：位置 `C`（默认 `(W/2, H/2, p)`），旋转 `R_c`（单节点由 X/Y/Z 旋转得到，双节点由 `lookAt(C, 目标点)` 得到），zoom `Z`（默认 `p`）。
3. **相机空间**：`Q = R_cᵀ (P − C)`，深度 `d = −Q.z`。`d ≤ 近平面` 时图层在相机背后，需要隐藏。
4. **输出到 BAS**：

   ```text
   k       = Z / d
   x'      = W/2 + Q.x · k     → 换算为百分比写入 x
   y'      = H/2 + Q.y · k     → 换算为百分比写入 y
   scale'  = s_l · k
   R       = R_cᵀ · R_l
   rotateY = asin(R[0][2])
   rotateX = atan2(−R[1][2], R[2][2])
   rotateZ = atan2(−R[0][1], R[0][0])
   ```

5. **角度连续性**：CSS 对角度数值线性插值，相邻采样需要展开角度（加减 360°，选与上一帧最接近的值），否则会出现“绕一大圈”。`rotateY` 接近 ±90° 时存在万向节锁，需要固定 `rotateX` 或 `rotateZ` 其中一个，避免抖动。
6. **默认值无损**：默认相机下 `Q = (x − W/2, y − H/2, −p)`，`d = p`，`k = 1`，输出与输入一致。可据此写回归测试。

---

## 5. 设计建议

### 5.1 摄像机在时间轴中的位置

参照 AE，摄像机是时间轴上的片段，不占用左侧栏：

- 新增轨道类型 `camera`（与现有 `danmu`、`audio` 并列），轨道里只放摄像机片段。用户可以在根时间轴或任意分组内部添加摄像机轨道。
- 摄像机片段拥有起止时间和关键帧，复用现有片段拖动、裁剪、吸附、复制、撤销重做和关键帧编辑能力。
- 生效规则沿用 AE：在同一作用域内，时间轴最上方、并且覆盖当前时间的摄像机生效；没有摄像机时等同于默认相机。

### 5.2 作用范围（满足“全局 / 某个元素”）

| 模式 | 设置方式 | 对应 AE 概念 |
| --- | --- | --- |
| 全局 | 摄像机轨道放在根时间轴；影响所有打开“3D 图层”开关的片段 | 合成级摄像机 |
| 分组 | 摄像机轨道放在分组片段内部；只影响该分组中的 3D 片段 | 预合成内的摄像机 |
| 指定元素 | 摄像机片段的“目标”设为一个或多个片段 ID；默认目标为“作用域内所有 3D 片段” | AE 中只给单个图层开 3D 开关的常见用法 |

快捷操作：选中某个弹幕片段，右键“添加摄像机”，自动在同一作用域创建摄像机轨道和片段，时间范围与该片段对齐，目标设为该片段，并自动打开该片段的 3D 开关。这样用户感觉是“直接给这个元素加摄像机”，数据模型仍然统一。

双节点相机的“目标点”可以选择“跟随某个片段的锚点”，相当于 AE 中把目标点绑定到图层，方便做环绕某条弹幕的镜头。

### 5.3 数据模型草案（需要工程版本升级）

```ts
// src/types/timeline.ts（草案）
export type TimelineTrackType = "danmu" | "audio" | "camera";

export interface CameraKeyframeProperties {
  positionX?: string; // 百分比，与 x/y 的规则保持一致
  positionY?: string;
  positionZ?: number; // 以画布宽度为单位的比例，避免分辨率相关
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  targetX?: string;   // 双节点相机的目标点
  targetY?: string;
  targetZ?: number;
  zoom?: number;      // 相对 BAS 固定透视的倍数，1 表示 55° 视角
}

export interface TimelineCameraClip extends TimelineClipBase {
  kind: "camera";
  mode: "one-node" | "two-node";
  targetClipIds?: string[];  // 为空表示作用域内所有 3D 片段
  lookAtClipId?: string;     // 双节点相机跟随的片段
  camera: CameraKeyframeProperties;
  keyframes?: { id: string; timeMs: number; properties: CameraKeyframeProperties; interpolation?: "linear" | "step" }[];
}

// TimelineResourceClip 新增
threeD?: boolean;
// TimelineKeyframeProperties 新增
z?: number;
```

要点：

- `x / y` 继续只保存百分比字符串，符合仓库约束；`z` 和相机深度用“相对画布宽度”的数值，因为 BAS 透视距离只与宽度有关。
- `PROJECT_VERSION` 从 6 升到 7。旧工程没有相机和 `threeD`，迁移时保持原样即可，结果不变。
- `normalizeProjectData` 需要校验 `camera` 轨道只包含 `camera` 片段，`targetClipIds` / `lookAtClipId` 指向存在的片段，丢失的引用要明确报错或清理并提示，不能静默丢弃。
- 删除、复制、分组、解组、拆分片段时，需要同步重映射 `targetClipIds` / `lookAtClipId`（参考 `src/core/timelineTracks.ts` 中对 `parentClipId` 的处理）。

### 5.4 编译流水线

在 `src/core` 新增纯函数模块（例如 `src/core/camera.ts`，只依赖 `src/core` 与 `src/types`），在 `compileTimelineToBas` 调用 `compileResolvedClip` 之前执行：

1. 根据作用域和时间确定每个 3D 片段在各时刻生效的相机。
2. 收集采样时间：片段关键帧时间、相机关键帧时间、相机切换时间，以及这些时间点之间的自适应细分点。
3. 在每个采样点计算片段的世界变换（复用 `getEffectiveKeyframePropertiesAtTime`）和相机参数，按第 4 节投影。
4. 为片段生成一个相机支架 def（隐藏的 `text`，`content=""`，名称避开现有的 `names`），把投影出的 `x / y / scale / rotateX/Y/Z` 线性关键帧写到支架的 `set` 链上。支架的时长和起始时间与片段一致，`zIndex` 也写在支架上。
5. 原片段改为支架的子元素（`parent` 指向支架），位置固定在 `x=0, y=0`，锚点继续由自身的 `anchorX / anchorY` 决定。片段的颜色、透明度、文字、特效等仍交给现有编译器输出，复用现有的透明度合成、特效、裁剪逻辑。
6. 可选的精简方式：因为 BAS 的旋转顺序是 `rotateX · rotateY · rotateZ · scale`，统一缩放又可以和旋转交换，`text` 片段自身的 `rotateZ` 和 `scale` 可以留在子元素上，支架只承担位置和 `rotateX/Y`，结果仍然精确（`R_cᵀ·Rx·Ry` 在支架上，`Rz·scale` 在子元素上）。`button` / `path` 自身不能动画旋转和缩放，这部分始终放在支架上。

**自适应采样**：对每段做递归二分，比较“线性插值结果”与“真实投影”在锚点和元素四角的误差。超过阈值（如 0.5 px 或 0.5°）时继续细分，最小步长为一帧（`TimelineSettings.fps`）。每个片段设置采样上限（如 600 段），超出时提示用户。静止相机配合静止片段时不产生额外的 `set`。

**预览**：预览本身就是把编译结果交给 `bas.js` 渲染，所以相机效果在预览中自动可见，无需单独写 3D 渲染器。

**BAS 导入**：导出是烘焙结果，无法从 BAS 还原相机。导入后的片段仍是普通关键帧动画，这一行为需要写进文档。

### 5.5 BAS 限制与处理方式

| 限制 | 影响 | 处理方式 |
| --- | --- | --- |
| `button` / `path` 自身不能动画旋转、缩放 | 不加处理时相机推拉、环绕对它们无效 | 使用相机支架，由 `text` 父级承担旋转和缩放（3.3 已实测） |
| `zIndex` 不能动画 | 相机环绕时前后遮挡关系不会互换 | `zIndex` 写在支架上（支架带 transform，会形成独立的层叠上下文）。第一阶段按起始深度排序，之后可在深度顺序变化处自动拆分片段 |
| 图层在相机背后 | 投影结果错误 | `d ≤ 近平面` 时把支架的 `alpha` 置 0。父级透明度会和子元素相乘，所以不用改动片段自身的透明度链 |
| 子元素自身的 X/Y 旋转没有透视 | 嵌套片段无法独立做 3D 旋转 | 只对根片段（无 `parentClipId`）生成支架，整条父子链放进支架，跟随根片段的 3D 变换；子片段的 3D 开关置灰 |
| 支架是 `text` | 支架的 `fontSize < 12` 会给子元素额外缩放，支架的锚点也会偏移子元素 | 支架固定使用 `fontSize >= 12`、`anchorX = anchorY = 0`、`alpha = 1`（背后隐藏时除外） |
| 只能线性插值 | 相机运动需要采样 | 自适应采样，详见 5.4 |
| zoom ≠ 55° 时为近似 | 元素自身透视变形强弱有偏差 | 默认锁定 BAS 视角，提供“近似”提示 |
| 万向节锁 | `rotateY ≈ ±90°` 时角度抖动 | 欧拉角连续化，并固定一个自由度 |
| 播放器分辨率 | 投影基于参考尺寸 | bas.js 通过 `resize` 固定比例渲染，百分比坐标与宽度相关的透视都随分辨率等比缩放，结果与分辨率无关 |

### 5.6 编辑器交互

- **时间轴**：摄像机轨道使用不同图标和颜色；片段展开后显示相机关键帧，复用现有关键帧行。
- **属性面板**：选中摄像机片段时，右侧属性面板显示“摄像机”页签，包括类型（单/双节点）、位置 XYZ、旋转 XYZ 或目标点、视角（预设下拉 + 数值）、目标片段。选中弹幕片段时，在“变换”页签增加“3D 图层”开关和 Z 位置。
- **预览画布**：
  - 第一阶段：`TransformControls` 显示投影后的包围框；在相机下拖动 3D 片段时，在其当前深度平面上做逆投影，写回世界坐标。
  - 第二阶段：选中摄像机时提供 AE 式的轨道、平移、推拉拖拽工具（例如 Alt + 鼠标左/中/右键）。
- **自动关键帧**：相机属性同样遵守现有的自动关键帧开关。

---

## 6. 分阶段实施建议

| 阶段 | 内容 | 验证 |
| --- | --- | --- |
| 1. 核心 | `src/core/camera.ts` 投影与欧拉角分解；默认相机无损测试；数值对比测试 | 新增单元测试 + `pnpm test:architecture` |
| 2. 数据 | `camera` 轨道 / 片段类型、`threeD`、`z`、工程版本 7 迁移和校验 | `pnpm test:storage` |
| 3. 编译 | 自适应采样烘焙并接入 `compileTimelineToBas`；`zIndex`、背后隐藏 | golden 测试：静止相机、推拉、环绕、指定目标、分组作用域 |
| 4. 界面 | 时间轴摄像机轨道、属性面板页签、右键“添加摄像机”、3D 开关、i18n | `pnpm build:renderer` + 手动预览 |
| 5. 增强 | 画布相机工具、双节点跟随片段、深度排序自动拆分 | 交互测试 |

---

## 7. 需要确认的问题

1. 第一版是否只支持 BAS 原生视角（55°），把自定义视角放到后续？这样结果在数学上完全精确。
2. 相机支架会让导出的 BAS 中每个 3D 片段多出一个父级 def。是否可以接受？另外，这个机制本身也能让 `button` / `path` 在没有相机时做旋转和缩放动画，是否要作为独立功能先做？
3. 指定元素的相机是否允许同时作用多个片段（`targetClipIds` 数组），还是只允许一个？
4. 是否需要第一版就做画布上的相机拖拽工具，还是先通过属性面板和关键帧编辑？
