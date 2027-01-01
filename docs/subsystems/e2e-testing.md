# 端到端测试与跨平台录像系统（Web + Tauri）

## 职责与边界（Source of Truth）

本子系统提供覆盖 **Web 端（Playwright）** 与 **Tauri 2 桌面客户端（WebdriverIO + `tauri-driver`）** 的端到端回归测试与全程录像能力，同时兼容 Windows 本地开发与无 GUI Linux（含 GitHub Actions CI），且**对 `src/` 与 `src-tauri/` 业务代码零侵入**。

| 模块 | 文件与符号 | 职责边界 |
| --- | --- | --- |
| **Web E2E 配置** | `playwright.config.ts` | 对齐 `vite.config.ts`（端口 `5173`、路径 `/bas-creater/`），开启 `video: "on"` 原生跨平台 WebM 录像，产物输出至 `test-results/web/` 与 `playwright-report/web/` |
| **Web 目录选择桥** | `e2e/web/helpers/fsaBridge.ts`（`installWebDirectoryPickerBridge`、`selectProjectFolder`） | 利用 Chromium 原生 OPFS `navigator.storage.getDirectory()` 挂载 `window.showDirectoryPicker`，新建文件夹工程时显式切到本地项目再选择目录；刷新后验证 IndexedDB 句柄持久化 |
| **浏览器工作区** | `e2e/web/browser-workspace.spec.ts`、`e2e/shared/fixtures.ts`（`createTestWavBuffer`） | 移除 `showDirectoryPicker` 后验证默认工作区、弹幕与音频重开、备份恢复、单文件导出及副本导入；另用双工程目录验证应用内选择和取消 |
| **Web E2E 样板用例** | `e2e/web/editor.spec.ts`、`e2e/web/camera-scene.spec.ts`、`e2e/web/camera-easing.spec.ts`、`e2e/web/keyframe-channels.spec.ts`、`e2e/web/keyframe-multi-select-stretch.spec.ts`、`e2e/web/typewriter-effect.spec.ts`、`e2e/web/color-gradient-effect.spec.ts`、`e2e/web/svg-easing-button-targets.spec.ts`、`e2e/web/parent-export-subtitle.spec.ts`、`e2e/web/scoped-bas-export.spec.ts`、`e2e/web/canvas-transform-align-shortcuts.spec.ts`、`e2e/web/bvid-black-stroke-batch-drag.spec.ts`、`e2e/web/track-lock.spec.ts`、`e2e/web/track-reorder-solo.spec.ts`、`e2e/web/canvas-smart-guides-safe-area.spec.ts`、`e2e/web/button-scale-rig.spec.ts`、`e2e/web/transience-seek-box.spec.ts`、`e2e/web/preview-playback-scrub-regression.spec.ts`、`e2e/web/preview-loop-work-area.spec.ts`、`e2e/web/preview-reference-media.spec.ts`、`e2e/web/project-canvas-persistence.spec.ts`、`e2e/web/timeline-zoom-fit-follow.spec.ts`、`e2e/web/svg-path-node-editor.spec.ts`、`e2e/web/motion-path.spec.ts`、`e2e/web/batch-effect-attach.spec.ts`、`e2e/web/batch-clip-properties.spec.ts`、`e2e/web/beat-markers.spec.ts` | 覆盖：新建工程 → 进编辑器 → 添加文本弹幕并上新轨道 → 修改属性等待自动保存 → 导出 BAS 并经真实 `parseBas` 校验 → 刷新重开工程校验持久化 → 主题与三语切换持久化；3D 摄像机场景编辑与取景预览，以及摄像机关键帧完整缓动（`ease-out` / `cubic-bezier` 过冲 / `steps(...)`）、单步撤销、BAS 导出解析与持久化（#98）；附加淡入特效后在时间轴 `E` 通道直接拖拽区间、`P/S/Shift+R/U` 独立属性通道拆分/删除与 BAS 解析校验，及路径弹幕/摄像机抽象关键帧通道验证；从特效库拖拽 `core.typewriter` 打字机特效到时间轴片段、调整参数与 `E` 通道区间、保留完整源文案编辑、导出经真实 `parseBas` 校验零空串与轨道锁定拦截（#88）；`core.color-gradient` 色彩渐变拖放挂载、往返模式切换、`E` 轨区间调节与文本/按钮 BAS 真实解析校验（#93）；单片段关键帧 `Shift/Ctrl+Click` 跨通道多选、批量同步平移、`Alt` 边界等比时间拉伸、轨道锁定拦截 `Delete` 批量删除、多选关键帧 `Ctrl/Cmd+C/V` 批量复制粘贴、一键时间反转（`Reverse Keyframes`）、多选关键帧批量缓动与插值修改（含混合态与右键菜单）、正向循环与往返重复生成器（`Loop / Ping-Pong Repeat` 含 `0.1ms` 阶梯复位、填满片段与 BAS 导出解析）及单步撤销（#55 / #72 / #94 / #103）；SVG 矢量预设、`viewBox` 自动适配与多路径导入原子撤销（#24）、`def path` 镜像翻转与 90° 旋转烘焙及节点叠加同步与单步撤销（#92）、BAS 原生缓动（预设、`cubic-bezier` 与 `steps(...)` 阶梯缓动）编辑与无损导入（#25 / #83）、交互按钮 `seek`/`av`/`bangumi` 编辑与播放态点击跳转/外链拦截（#26）；父子绑定时间轴角标/画布参照框/生命周期预警/删除级联清理与撤销（#28）、BAS 导出代码预览与一键复制/空态禁用/文件导入与报错行定位/编译报错点击直达定位片段（#29）、`.srt`/`.lrc` 字幕与双语歌词批量导入/共享样式联动与单步原子撤销（#30）；导出范围筛选（完整工程/当前分组/选中片段）与起始时间归零、compact 精简开关、字符节省统计、短名和真实 BAS 解析校验及零污染校验（#84 / #124）；以及带 `viewBox` 的 `def path` 缩放选框精度与无跳变拖拽/缩放（#31）、画布多选 6 对齐 + 2 分布、单选对齐画布与目标切换及单步撤销（#35 / #102）、时间轴 `Ctrl/Cmd+C/X/V/D` 快捷键与右键剪切/关键帧跨时刻复用/输入框豁免/工具栏提示（#36）；主轨道与摄像机子轨道锁定/解锁控制、父轨锁定后保留关键帧定位并屏蔽修改、以及锁定态持久化（#47）；轨道头拖拽与右键上移/下移重排（子轨道随父轨道整体移动并支持单步撤销）、音频轨道 Solo 独奏切换与屏蔽提示以及重开持久化（#79）；元素间智能对齐参考线（Smart Guides）、`Shift` 禁用吸附与 B 站播放器安全区/三分线参考层缩放及播放/场景态隐藏（#54）；缩放且含位移动画的 `def button` `_scale` 支架在 `t=0` 与动画中段选框一致、无跳变拖拽/缩放、往返导入折叠与父级非阻塞导出警告（#56）；`def text`/`def button` 瞬时属性（`content`/`text`/`fontSize`，含 compact 输出）在暂停 `seek`、中段续播、反向跳转及 `animationend` 仅变更字号后的渲染稳定态与 `TransformControls` 选框贴合回归（#59）；`prefers-reduced-motion: reduce` 下 BAS 播放存活、播放中拖动游标自动暂停、非零时刻重编译无 `t=0` 首帧闪回与锁定轨道画布手势/双击拦截回归；`I`/`O` 工作区标尺绘制、左闭右开 `[in, out)` 循环播放、播放中关循环续播与 `Alt+X` 清除（#65）；预览画布纯黑/棋盘格切换、本地参考图/参考视频加载、跨分组定位（`currentTime` 不变仍跳转）与逐帧同步、偏移、播放/暂停、3D 场景隐藏、清除与 BAS 导出不变性（#77）；工程画布预设与自定义分辨率经 `Ctrl/Cmd+Z/Y` 撤销重做、`.basproj` 落盘及刷新重开持久化并自动适配预览视口（#113）；600s 长工程适配全长缩放（`Shift+Z`）、小数倍率持久化与播放态自动翻页跟随及横向滚轮让位（#61）；画布级 `def path` 锚点与贝塞尔控制柄拖拽、线段中点插点、直曲转换、闭合 `Z` 切换、选中节点 `Delete` 删点、共享实例隔离与单步撤销（`Shift` 约束、冻结 `viewBox`、`Escape`/点击空白/按钮切换）（#60 / #87）；预览画布位移动画轨迹（`ease-out` 速度点与 `steps(...)` 跳跃断线）、单击路点跳转播放头、拖拽非当前帧路点（含 `Shift` 正交约束、`Escape` 取消、单步撤销）与锁定轨道只读保护（#99）；多选字幕批量挂载独立特效实例与批量时序编排（统一时长/错帧顺排/对齐播放头）、跳过锁定轨、BAS 编译校验与单步原子撤销（#66）；共享资源上下文隔离、多选字幕/弹幕属性批量编辑与单步撤销（#71）；以及手动标记保护、Tap 测速与 BPM 批量生成节拍标记、仅清除节拍及单步撤销（#73） |
| **双端公共底座** | `e2e/shared/fixtures.ts`（`buildSeededProjectData`、`createSeededDiskProject`、`readDiskProjectSnapshot`）、`e2e/shared/pacing.ts`（`resolveE2EPacing`、`pauseForVideo`、`holdEndFrame`）、`e2e/shared/recorder.ts`（`buildFfmpegRecordArgs`、`startScreenRecording`、`isFfmpegAvailable`）、`e2e/shared/tauriRunner.ts`（`resolveTauriBinaryPath`、`buildTauriRunnerCommand`） | 复用 `src/core/projectSchema.ts` 构造合法 Schema v7 工程夹具；提供统一的双端录像节拍控制、跨平台 `ffmpeg` 全程录像与无 GUI Linux `xvfb-run` 自动包装 |
| **Tauri 桌面隔离环境** | `e2e/tauri/helpers/desktopEnv.ts`（`resolveDesktopIsolation`、`prepareDesktopE2EEnv`、`cleanupDesktopE2EEnv`） | 预置临时目录 `.basproj` 与 `recent-projects.json` 绕过原生 OS 文件夹对话框；Linux 隔离 `XDG_*`，Windows 隔离 `WEBVIEW2_USER_DATA_FOLDER` 并原样备份/恢复 `recent-projects.json` |
| **Tauri E2E 配置与用例** | `e2e/tauri/wdio.conf.ts`、`e2e/tauri/editor.spec.ts` | 管理 `tauri-driver` 进程与用例级 MP4 录像（失败同步截屏），验证真实桌面窗口打开工程、编辑弹幕、母版坐标算式与 Alt 步进取消、`Ctrl+S` 落盘校验真实磁盘 `.basproj`、时间轴 AE 关键帧通道快捷键（`P`/`Shift+S`/`Shift+R`/`U`）与语言切换 |
| **数值检查器 Web 回归** | `e2e/web/inspector-numeric.spec.ts`、`e2e/web/preview-reference-media.spec.ts` | 核对拖动中的 BAS 矩阵与 3D 场景、阈值与捕获释放、合帧、撤销和 OPFS 落盘隔离，覆盖自动帧、显式帧、阶梯步数、按钮和路径、锁轨、混合值、批量时序、分组以及视频偏移 |
| **CI 集成** | `.github/workflows/ci.yml`（Web E2E 常规 PR 必跑并上传可直接打开的索引、录像、报告与 Web 测试源代码）、`scripts/build-e2e-web-artifact.mjs`（生成当前运行元数据、Issue/PR 引用、开始时间排序和视频链接）、`.github/workflows/e2e-tauri.yml`（Linux + Windows Tauri E2E，支持手动触发与按路径/主干触发并上传录像） | 录像产物目录 `/test-results/`、`/playwright-report/` 与 `/e2e-web-artifact/` 均列入 `.gitignore` |

---

## 主运行路径与跨平台录像机制

**BAS 导出体检（#138）**：`e2e/web/bas-profiler.spec.ts` 导入含嵌套分组、长路径、跨父文本起止范围的子片段、无目标按钮与自定义字体的工程，校验默认代码、指标、活跃列表、预检、定位与跳帧。覆盖完整工程、分组、选区、工作区、归零、精简、空范围和编译错误，并逐字比对剪贴板和下载文件。`e2e/tauri/editor.spec.ts` 在真实磁盘工程上往返切换页签并跳到峰值，对照操作前后的脚本、轨道和资产。桌面用例等待排行中的片段名称可见，再逐字核对名称的 `innerText` 和 `title`，两者均须包含完整的素材名、分隔符和编辑后的文本。

### 1. Web 端（Playwright）

- 素材库夹具区分磁盘数据与加载后的工程：`buildSeededProjectData` 和 `SeededDiskProject.project` 使用 `serializeProjectData` 的返回类型，只从 `assets` 和 `bins` 建立素材树；`readDiskProjectSnapshot` 才返回包含派生字段的 `BasProjectData`。目录选择桥以实际的 `FileSystemHandle` 为接收者调用浏览器权限方法。
- `pnpm test:e2e:web resource-library.spec.ts project-history.spec.ts` 覆盖素材箱的双击与键盘导航、窄面板改名、跨箱正文检索、排序及真实样式、鼠标多选与批量归档、撤销、失效选区、时间轴拖放载荷和旧历史回退。音频用临时项目里的两份 WAV，核对单播放器的失败重试、进度、暂停、换曲、静音、时间轴互斥及结束、换源、删除、卸载后的释放。
- `e2e/web/editor-commands.spec.ts` 用真实键盘验证命令面板、焦点与模态守卫、最近记录、导入选择器与剪辑、速查分类、三语和主题；模拟 Mac 平台核对修饰键。可单跑 `pnpm test:e2e:web editor-commands.spec.ts`。
- `e2e/web/keyboard-nudge.spec.ts` 覆盖画布焦点、连续微调与单步撤销、路径锚点、运动路点、父子选区、自动关键帧、锁定和时间轴按帧推移。`preview-loop-work-area.spec.ts` 和 `preview-reference-media.spec.ts` 分别验证工作区跳转重排音频和分组时间偏移下的参考视频同步。
- `e2e/web/project-history.spec.ts` 验证五步编辑历史、跨步撤销与重做、方向键与 Enter 导航、三语切换、重开工程清空历史、窄屏标题栏、长列表定位、回退素材箱后另起分支与 OPFS 音频访问中断后的安全重试。可用 `pnpm test:e2e:web project-history.spec.ts` 单独运行。
- `pnpm test:e2e:web editor-preferences.spec.ts` 验证三轴拖拽与复位、侧栏及时间轴切换、快捷键豁免、窄窗预览和选框对齐、偏好预填与单次覆盖、浏览器工作区导出及重开。桌面 `e2e/tauri/editor.spec.ts` 用隔离的 WebView 验证面板切换不移动窗口、重置布局、默认 FPS 在新建弹窗中生效且不改写当前磁盘工程。
- `pnpm test:e2e:web timeline-minimap.spec.ts` 验证 600 秒多轨工程的缩略条平移、两端缩放锚点、双击和快捷键适配、播放中双击适配后缩窗仍跟随播放头、双倍像素密度绘制与取消；以及轨道和片段标签、跨轨同色选择、单步撤销重做、轨高预设、收起通道、Shift 调高、重开恢复。
- `pnpm test:e2e:web audio-spectrum.spec.ts` 导入分段立体声测试音，读取真实 Canvas 像素，验证频段、峰值与 RMS、左右声道、频谱图、音量、静音和 Solo、裁剪、缩放、滚动、主题以及播放时无额外布局读取或绘制。切换轨高预设时核对声道布局，并验证重置外层工作台不影响音轨高度和波形模式，重开工程后两项偏好仍保留。
- `pnpm test:e2e:web canvas-anchor.spec.ts` 在真实 BAS 舞台检查锚点的旋转缩放补偿、方向键预览与取消、算式提交、自动关键帧下轨迹首尾、拖动吸附、双击、父级参照、3D 字幕、母版隔离及批量锁定与单步撤销。

- `pnpm test:e2e:web canvas-pen.spec.ts` 验证参考底图上三档缩放落点与真实 BAS 路径的屏幕投影、对称与单侧控制柄、退点和取消、起点吸附、双击与键盘收笔、播放和场景互斥、节点拓扑与镜像、导出及单步撤销（#115）。
- `pnpm test:e2e:web compound-paths.spec.ts` 验证多图元 SVG 进组后合并、画布及属性栏拆分，测量每个轮廓的屏幕位置和尺寸，测试独立拖动、关键帧、单步撤销和重开工程。另核对锁定、超限提示、嵌套分组与实例覆盖、简化拖动期间的画布草稿、取消恢复、精度切换、应用和导出 BAS 解析。
- `pnpm test:e2e:web svg-roundtrip.spec.ts` 验证带内嵌样式和符号实例的 SVG 在真实舞台的几何、颜色与描边，单次撤销多图元导入，节点与配色编辑后的双入口下载、母版隔离、重导入及下载失败重试（#129）。
- `pnpm test:e2e:web parametric-shapes.spec.ts` 验证图形与遮罩参数、描边与填充、固定画幅、无面积路径提示、新建与覆盖、单步撤销、锁定、普通缩放及复合岛屿。聚光灯用例从拖动预览中心、画布平移到添加位置帧，播放期间逐帧将四角映射到 SVG 检查填充，再刷新重开并跳转验证位移。
- `e2e/web/raster-to-path.spec.ts` 在临时工程内生成棋盘格，验证 PNG、JPEG、WebP 和 GIF 的文件、拖入与剪贴板入口，损坏与透明图阻断、实时预算、缩放对比、剪影选色、反选、平滑、多层预览与实际 BAS 舞台路径一致，以及单步撤销和重做。可用 `pnpm test:e2e:web raster-to-path.spec.ts` 单独运行。

- `pnpm test:e2e:web bilibili-xml-import.spec.ts` 覆盖 XML 文件选择、取消与拖放，验证模式统计、时间窗口、有效预览数、响应式字号、分组、画布显示、真实 BAS 导出解析和整批撤销重做。
- `pnpm test:e2e:web shot-cut-detection.spec.ts`：`e2e/shared/shotVideo.ts` 用 Canvas 生成 VP8 纯色帧，按固定时间戳组成离线 WebM。覆盖无视频提示、双入口、两种步长、工作区边界、闪帧排除、拖动灵敏度和修改最短时长不再 seek、双图复核与主预览隔离、写入和清理、导航、Alt 删除、撤销重做，以及取消、关闭、换源和坏视频的资源释放。小窗口用例覆盖负偏移、超出工程时长的切点滚动与编辑、本地目录重开和无视频清理。
- `pnpm test:e2e:web bas-templates.spec.ts` 验证 #203：将八条路径导入已有轨道，核对模板实例、对象数、节省比例、精简开关叠加及重新打开后的默认值。在体检页切换模板去重，核对实例数、并发峰值及排行字符总和与相应预览一致。逐字核对剪贴板（含 Windows 换行）与两种下载格式，实际粘贴并回导后重新导出，对比每个对象的位置、路径和时长。
- `pnpm test:e2e:web screen-transitions.spec.ts` 覆盖 #198 的工具栏与空白菜单、窄屏布局、参数和调色、快速拖动预演滑块、切镜像素、预算与导出一致性，以及组内独立轨道和嵌套分组的单步撤销重做。对应桌面用例在 `e2e/tauri/editor.spec.ts` 检查真实临时工程中转场分组、路径、缓动与撤销后的资产回收。

- `pnpm test:e2e:web preview-playback-rate.spec.ts preview-reference-media.spec.ts` 验证 0.5× 与 2× 的真实播放耗时、延迟入场、运动终点、瞬时文本、无重建切速、音视频速率、循环与焦点保护。`e2e/tauri/editor.spec.ts` 另在桌面 WebView 中检查快捷键调速和舞台动画速率。
- `e2e/web/audio-monitor.spec.ts` 导入本地合成 WAV，观察原生振荡器的实际调度和输出增益，校验 120 BPM 工作区回跳、嵌套分组拍位、窄屏布局、静音、撤销与重开偏好；`e2e/web/preview-reference-media.spec.ts` 验证参考视频在播放对时中保持主静音。可用 `pnpm test:e2e:web audio-monitor.spec.ts preview-reference-media.spec.ts` 运行。
- 音频对轨（#182）：`e2e/web/audio-scrub.spec.ts` 上传合成 WAV，通过真实 Web Audio 调度参数与波形画布检查擦洗、停止、分组偏移、周边试播回位/中断、锁定、滑移、撤销与重开。分组用例还检查原速擦洗、2× 试播及节拍器局部窗口。`e2e/web/preview-reference-media.spec.ts` 在可编译分组中核对视频播放与回位。`e2e/tauri/editor.spec.ts` 另在桌面窗口检查擦洗快捷键、按钮和试播时间码。
- `pnpm test:e2e:web onion-skin.spec.ts` 验证窄面板与全屏、洋葱皮开关与输入保护、工程重开、前后帧像素、强度、主题和设备像素比，比较原生 SVG 与残影边界，检查相同采样去重、变换、节点和路点拖动期间零重绘、提交一次刷新、播放头跟随以及播放和场景切换清理。
- `e2e/web/camera-scene.spec.ts` 使用三条不同 Z 深度的文本轨道与全局摄像机，覆盖环绕、拖动取消、单步撤销、侧视深度拖动、逐帧自动关键帧、瞄准、返回 BAS 播放、导出解析及重开工程。另验证 90° 环绕预设、三视图轨迹、速度点、路点定位、取景小窗像素变化与撤销；从播放头横移时验证双节点目标、Shift 限轴、失焦与锁轨取消、只读跳转及基态改写；用仅含滚转的稀疏帧验证继承位置、近裁剪预警和编辑目标。可用 `pnpm test:e2e:web camera-scene.spec.ts` 单独运行。
- 自动拉起 Vite 开发服务器（`127.0.0.1:5173/bas-creater/`），在 `1440×900` 视口下全程录制 WebM 视频（Windows 本地与无 GUI Linux 均无需 Xvfb 或系统 `ffmpeg`）。
- CI 使用两个 Playwright worker 按文件并行，同一文件内的用例仍按顺序执行。本地默认单 worker，可设置 `CI=true` 复现并行模式。每个用例使用隔离的浏览器上下文，所有录像汇入同一份报告。40 分钟的作业上限包括 Chromium 安装、索引生成与上传。`vite.config.ts` 排除 `src-tauri/target/` 的文件监听，避免 Windows 并发编译桌面端时锁定的 Rust 产物令 Web 服务退出。
- 可通过环境变量 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向本机预装 Chromium，或先运行 `pnpm exec playwright install chromium`。

- `e2e/web/group-preview.spec.ts` 使用静音 PCM 文件和浏览器真实 Web Audio，记录音源偏移、时长、停止及循环重排；同时验证分组内外镜头、外层镜头路点的鼠标和键盘只读保护、2D/3D 拖拽、上下文只读、跨组父框、导出隔离、两层嵌套和播放态按钮跳转。跨组父框在字体一致时直接比较文字宽度，在字体缺失时以真实 BAS 子片段 `(100%, 100%)` 的位置校验右下角。用例清理音频 URL 并恢复原型方法。

### 2. Tauri 客户端（WebdriverIO + `tauri-driver`）

- `e2e/tauri/editor.spec.ts` 在预置工程选择并试听外部 WAV，校验实际 `blob:` 播放时间和暂停。另载入带嵌套素材箱的临时工程，从正文搜索定位，拖进上级目录，在磁盘快照核对 `binId` 和一次撤销，时间轴仍引用原素材。
- `e2e/tauri/editor.spec.ts` 的首项使用含 WAV 的临时工程，覆盖频谱、监听、历史、保存与倍速。后续各项通过 `openCleanProject` 重新加载隔离的 WebView，再以同一工程 ID 写入仅含一条文本轨的测试文件，避免新增资产、选区、撤销栈和弹窗影响下一项。布局与语言切换放在最后；每项独立录像。
- `e2e/tauri/editor.spec.ts` 在隔离的磁盘工程中成组并复用同一素材，验证进组、上下文开关及返回根层时的 BAS 实例数量与可编辑选框数量。
- `e2e/tauri/editor.spec.ts` 在无标记的预置工程核对监听浮层空态、节拍器快捷按钮与开关联动、全部静音及恢复，无需宿主音频设备。
- `e2e/tauri/editor.spec.ts` 在预置文本工程片头用 `Alt+O` 打开洋葱皮，读取真实 WebView 画布像素、检查指针穿透，关闭后核对工程版本、资产及轨道。
- `e2e/tauri/editor.spec.ts` 复刻已编辑的文本，比较普通导出的四个定义与模板模式的四个实例，并检查内容、字符减少和实际解析后的复制按钮状态。

- `e2e/tauri/editor.spec.ts` 在真实桌面工程的资源面板派发含 `File` 的 `drop`，确认桌面音频限制未拦截 XML，检查模式 7 和 9 混合分组、0.1ms 精度起点及一次撤销后的磁盘快照。
- `e2e/tauri/editor.spec.ts` 经空标记列表打开检测窗口，检查无视频提示。Windows WebView2 额外使用与 Web 相同的 WebP 编码夹具，验证三个切点和 V7 磁盘标记；Linux WebKitGTK 端不依赖系统 WebP 编码和 VP8 解码插件。
- `e2e/tauri/editor.spec.ts` 向资源栏投递内存 SVG 文件，检查单路径导出按钮可见及样式、坐标和描边实际写入临时 `.basproj`；自动化套件不操作系统保存对话框。
- `pnpm test:e2e:tauri` 的 `e2e/tauri/editor.spec.ts` 通过资源栏新建聚光灯，比较实际 SVG 与舞台尺寸，核实磁盘工程内的单条路径、百分比位置、宽度、省略高度及片段引用。
- `e2e/tauri/editor.spec.ts` 在桌面工程内把本地生成的双颜色 PNG 拖入素材库，经文件输入和粘贴事件重新加载，检查每次转换结果，确认两条路径写入磁盘，并用一次撤销移除分组和新增素材。文件与剪贴板均由测试在 WebView 内构造，不调用系统选择框或覆盖用户剪贴板。
- `e2e/tauri/editor.spec.ts` 在已有片段的时间范围内用钢笔绘制开放路径，核对 BAS 实际渲染、`.basproj` 中的路径素材、非退化 `viewBox` 和新轨片段引用，再单步撤销并检查落盘恢复（#115）。
- `e2e/tauri/editor.spec.ts` 在临时工程中简化双轮廓路径母版，确认属性显示与磁盘 `assets` 中的路径一致，原文本仍然存在。

- `e2e/tauri/editor.spec.ts` 点击文本实例的居中锚点，核对画面位置、磁盘工程中片段的锚点与坐标覆盖、关键帧数量和共享母版。
- `e2e/tauri/editor.spec.ts` 在通道快捷键检查之后验证导览画布、收起通道、胶片条高度和片段右键设色，在临时磁盘工程中核对 V7 颜色标签并排除轨高字段。
- `prepareDesktopE2EEnv` 在隔离临时目录为工程附加 WAV 引用及音频轨道。`e2e/tauri/editor.spec.ts` 在原有编辑和保存步骤前核验桌面端恢复音频后切换三种波形视图的像素结果。测试音只存在于临时目录，随桌面夹具释放。
- `e2e/tauri/editor.spec.ts` 在保存弹幕后点击顶栏撤销、重做与历史记录，核对内容、当前项和窗口位置及大小。
- `e2e/tauri/editor.spec.ts` 在桌面 WebView 派发可取消的 `Ctrl+K`，Windows 还通过 WebDriver 发送组合键。校验默认行为被拦截、搜索框获得焦点、英文搜索词与回车执行、两次主题切换的面板背景，以及设置页三语速查。
- `e2e/tauri/editor.spec.ts` 用 WebDriver 点击画布并向焦点元素发送键盘事件，在磁盘 `.basproj` 验证实例移动两像素、片段移动十帧以及素材坐标保持不变。
- **Linux 无 GUI 环境**：`pnpm test:e2e:tauri` 执行 `e2e/shared/tauriRunner.ts`，检测到 `platform === "linux"` 且未设置 `DISPLAY` 时，自动通过 `xvfb-run`（或在缺少 `xauth` 时直接拉起 `Xvfb`）提供 `1440x900x24` 虚拟 X11 显示并启动 WDIO；`wdio.conf.ts` 在无头 Xvfb 下若检测到 `openbox` 会一并拉起轻量窗口管理器以确保 GTK 窗口正确居中与获焦，在 `beforeTest` 启动 `ffmpeg -f x11grab -i $DISPLAY` 全程录屏，在 `afterTest` 向 `ffmpeg.stdin` 发送 `q` 优雅落盘 MP4（含 `+faststart` 索引）。
- **Windows 本地与 CI**：直接启动 WDIO 与 `tauri-driver`（依赖与本机 WebView2 Runtime 主版本匹配的 `msedgedriver`，微软官方下载地址为 `https://msedgedriver.microsoft.com/`），`recorder.ts` 自动切换为 `ffmpeg -f gdigrab -i desktop` 全程录制 MP4。由于 WebView2 Runtime 150+ 会对提权进程忽略 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`（`--remote-debugging-port`），Windows CI 通过 `e2e/tauri/helpers/runMediumIntegrity.ps1` 将测试步骤降权至标准用户（Medium Integrity）运行；本地非管理员开发机无需降权，直接运行 `pnpm test:e2e:tauri` 即可。
- **WebDriver Classic 与串行查询约束**：`wdio.conf.ts` 显式设置 `"wdio:enforceWebDriverClassic": true`，且桌面用例通过串行 `waitForVisible` 替代 WDIO v10 内置的 `waitForDisplayed()`（其内部 `Promise.all` 并发 `executeScript` 会在单线程 `WebKitWebDriver` 下死锁）；Linux 失败时直接依靠全程 MP4 录像而不调用在软件渲染下会阻塞的 `WebKitWebDriver` `GET /screenshot`。
- **帧率预填**：`e2e/tauri/editor.spec.ts` 在新建弹窗内等待帧率按钮和 `SelectValue` 均可见，通过 `browser.execute` 逐字核对 `innerText` 为 `60 FPS`。再展开菜单，确认 `aria-selected="true"` 的可见选项只有一个且值为 `60`，防止显示文字与实际选择不一致。
- **平台限制**：`tauri-driver` 官方仅支持 Linux（`WebKitWebDriver`）与 Windows（`msedgedriver`），不支持 macOS；在 macOS 上运行 `tauriRunner.ts` 会明确报错退出。

---

### ASS 双端导入回归

`tests/fixtures/subtitles/dynamic.ass` 含三段文字与一个移动底框。`e2e/web/parent-export-subtitle.spec.ts` 通过文件输入导入，校验预览计数、图形名称、素材与轨道数，拖播放头并播放以核对淡化、位移、文字和图形中心、颜色、角度及缩放，再解析导出 BAS 并单步撤销。`e2e/tauri/editor.spec.ts` 向素材面板发送同一文件的拖放事件，读取自动保存后的临时 `.basproj` 检查轨道、资源、视盒和关键帧，撤销后对照导入前的轨道与素材快照。

## 重要约束与故障隔离

- **宿主机零污染**：Web 测试只在浏览器临时上下文与 OPFS 独立子目录中运行；Linux Tauri 测试全部落入 `os.tmpdir()` 下的独立 `XDG_CONFIG_HOME`；Windows Tauri 测试将工程放进临时目录、通过 `WEBVIEW2_USER_DATA_FOLDER` 隔离浏览器态，并在 `onComplete` 字节级恢复原 `recent-projects.json`。
- **录像强制开关与回放节拍**：
  - 本地若缺少 `ffmpeg` 默认打印警告跳过录像不阻塞调试；CI 或设置 `E2E_REQUIRE_VIDEO=1` 时，缺少 `ffmpeg` 直接报错失败，防止假绿。
  - 默认启用温和录像节拍（`E2E_STEP_DELAY_MS=600`、`E2E_END_HOLD_MS=800`、Playwright `E2E_SLOW_MO=250`），让每一步操作在录像中清晰可读；传 `E2E_STEP_DELAY_MS=0` 可一键切回全速模式，或调大 `E2E_STEP_DELAY_MS` / `E2E_VIDEO_FPS` 录制慢速演示视频。
- **扩展新 E2E 场景**：
  - Web 新场景直接放 `e2e/web/*.spec.ts`，通过 `installWebDirectoryPickerBridge` 复用真实目录持久化；
  - Tauri 新场景放 `e2e/tauri/*.spec.ts` 并在 `e2e/tauri/wdio.conf.ts` 的 `specs` 覆盖（或改为 `./*.spec.ts`）。

### 3. Web E2E 产物索引

Web 作业的 40 分钟上限涵盖浏览器安装、全部用例和录像上传。单项测试超时仍由 `playwright.config.ts` 控制。

`.github/workflows/ci.yml` 在 Web E2E 结束后运行 `scripts/build-e2e-web-artifact.mjs`，把产物整理到 `e2e-web-artifact/` 再上传。下载并解压后，根目录的 `index.html` 是中文索引页，默认按测试开始时间从新到旧显示，并支持按状态、测试文件、测试标题和 Issue/PR 编号筛选，也能直接打开对应的 `video.webm`。

索引页同时展示本次 Actions 运行的 PR、分支、提交 SHA、运行链接和测试源位置。`e2e/web/`、`e2e/shared/` 与 `playwright.config.ts` 会随产物保留，`playwright-report/web/index.html` 仍是原始 Playwright 报告，`test-results/web/` 保存原始录像。Playwright JSON reporter 输出的 `test-results/web/results.json` 作为索引数据源，避免被 HTML reporter 清理报告目录时删除。

---

### 自由手绘回归（#208）

`freehand-pencil.spec.ts` 也覆盖钢笔与铅笔往返切换时仅保留已抬笔的铅笔笔画、各工具互斥且未提交不创建片段。

`pnpm test:e2e:web freehand-pencil.spec.ts` 用实际鼠标拖动检查 50%、100%、200% 单笔与多笔。该文件默认连续输入，保留全程录像与末帧停留；显式指定 `E2E_SLOW_MO` 仍可慢放操作。通过 `getScreenCTM` 将运行时路径首尾映回屏幕，并检查描边留白、原生双击、控制柄编辑、合并、撤回、取消不清空重做。另在真实捕获期间派发合并采样，覆盖平滑度重拟合、自动闭合、失焦、播放与 3D 切换及窄屏入口。`pnpm test:e2e:tauri` 在临时工程使用 WebDriver 指针绘制，核对落盘路径、轨道引用以及一步撤销后原字幕编辑仍保留。
`pnpm test:e2e:web motion-path.spec.ts` 同时覆盖路点操作（#99）与沿路径运动（#126）：对照真实 SVG 屏幕坐标、圆周播放的位置与角度、生成后的路点调整、撤销和 BAS 导出。`e2e/tauri/editor.spec.ts` 在预置工程中校验临时轨迹、应用后的百分比位置与角度落盘，以及单步撤销后的磁盘快照。

## Verification

```sh
# 1. E2E 公共底座与跨平台录像参数单测 + 全仓守卫
pnpm test:e2e:unit
pnpm test:guards
node --import tsx --test tests/e2e-artifact-index.test.ts

# 2. Web 端 E2E（Windows 本地与无 GUI Linux 均开箱即用，自动产出 WebM 录像）
pnpm exec playwright install chromium   # 首次运行安装浏览器
pnpm test:e2e:web

# 3. Tauri 桌面端 E2E（需先构建桌面二进制；Linux 需 tauri-driver + WebKitWebDriver + xvfb + ffmpeg；Windows 需 tauri-driver + msedgedriver + ffmpeg）
pnpm tauri build --debug --no-bundle
pnpm test:e2e:tauri
```
