# Subsystem Design References

本目录记录 DanmakuCut（`bas-creater`）各个核心子系统的当前职责、单一事实源（Source of Truth）、运行路径、状态流转、关键不变量与验证命令。改动任何子系统前，先阅读对应的设计参考并核对所引源码符号。

| 子系统 | 参考文档 |
| --- | --- |
| BAS 编译、BAS 导入、弹幕属性注册表、百分比坐标、关键帧与旧动画迁移 | [BAS 编译与导入](bas-compiler-import.md) |
| AE 式时间轴 3D 摄像机、作用域解析、透视投影与编译期烘焙 | [3D 摄像机与透视编译](camera-3d.md) |
| 时间轴轨道树、子轨道、嵌套分组、参考帧率与磁吸、非破坏性裁剪/拆分与胶片条 | [时间轴领域模型](timeline-model.md) |
| 时间轴特效插件引擎：声明契约、校验、编译/预览合成、发现与新增插件流程 | [特效插件引擎](effects-engine.md) |
| Pinia Stores 权威边界、撤销重做、自动保存、交互 Composables 与音频引擎 | [编辑器状态与音频](editor-state-audio.md) |
| 工程 Schema v7 迁移、Web（FSA+IDB+Web Locks）与 Tauri 磁盘存储、备份、打包与结构化错误码 | [工程存储与迁移](project-storage.md) |
| Tauri 2 桌面壳、20 个 IPC 命令、自动更新、窗口控制、Vite 双基路径与三语 i18n | [桌面壳与国际化](desktop-shell-i18n.md) |
| Web（Playwright）与 Tauri（WebdriverIO + `tauri-driver`）端到端测试及跨平台录像 | [端到端测试系统](e2e-testing.md) |

> B 站官方 BAS 语法规范原始参考保留在 `docs/document/`（`docs/document/bas-docs.md`、`docs/document/docs.md`、`docs/document/guide.md`）；本仓库各模块的现行实现契约均以本目录（`docs/subsystems/`）及源码为准。

---

## 文档维护规范（Maintain a reference）

1. **同提交更新**：当改动改变了已文档化子系统的职责边界、公共接口、状态流转、持久化格式、兼容性规则或失败行为时，**必须在同一提交/PR 中更新归属子系统文档**。不改变外部契约的纯内部重构无需修改文档。
2. **单一事实、只写符号、不写行号**：每个事实只保留在归属文档中，其他文档以相对链接引用；引用源码只写文件路径与具名符号（如 `compileTimelineToBas`、`normalizeProjectData`），**严禁写行号**，避免高频改动后迅速过期。
3. **新增子系统文档的必备章节**：职责与边界（含 Source of Truth）、主运行路径与状态流转、重要不变量与失败/兼容行为、精确可执行的 Verification 命令。提案与设计草案放进 Issue/PR 或独立调研文档，不混入当前行为说明。

---

## 语义变更说明与四步审查法

提交 PR 或交付复杂改动时，针对每个受影响子系统写明：触发条件、修改前后可观察行为变化、涉及的接口/状态/持久化兼容影响，以及实际验证证据（含未跑项 `Not tried`）。

审查步骤：
1. **定位真实运行路径**：确认改动命中的子系统、`src/core` vs Store vs Rust 边界以及 Web/Tauri 分支。
2. **向调用方与边界外推**：对比修改前后语义，沿调用链排查兄弟类型（`text`/`button`/`path`、`resource`/`group`/`camera`）、撤销重做、持久化与编译/导入往返。
3. **核对契约与链接**：确认受影响的 `docs/subsystems/*.md` 已更新且所有链接与源码路径有效（`pnpm test:guards` 校验）。
4. **实跑与先红后绿验证**：运行 `pnpm type-check` 与对应测试，确认新回归测试在旧代码上真实失败，并记录未运行的验证项。
