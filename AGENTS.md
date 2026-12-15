# DanmakuCut (bas-creater) Coding Agent 协作总控指南

DanmakuCut 是基于 Vue 3 + TypeScript + Vite + Pinia + Tailwind CSS v4 + Tauri 2（Rust）的 B 站 BAS 高级弹幕时间轴编辑器，同时提供 Web 与桌面端入口。

本文件是所有 Coding Agent 的统一入口与强路由地图。业务行为、数据契约和实现细节以源码、类型、测试与 `docs/subsystems/` 为准。

---

## 动手前必读（Control Plane）

1. **子系统设计与语义审查**：改动任何模块前，先查 [docs/subsystems/README.md](docs/subsystems/README.md) 阅读对应子系统参考，并核对文中链接的源码符号；凡改动接口、状态流转、持久化格式或失败语义，**必须在同一提交/PR 中同步更新对应子系统文档**。
2. **代码规范与验收红线**：编写与评审改动必须遵守 [docs/code-standards.md](docs/code-standards.md)（含先红后绿验证、诚实汇报 `Not tried`、多 Agent worktree 隔离与提交留痕规则）。
3. **统一 UI 设计规范**：编写或修改任何界面、面板、弹窗与交互控件前必读 [docs/ui-design-standards.md](docs/ui-design-standards.md)（严禁新增非必要原生控件，统一收敛到 `src/components/ui/` 的 shadcn-vue / Reka UI 组件与 `src/assets/main.css` 语义 Token，由 `pnpm test:guards` 棘轮锁死）。
4. **历史错题本**：动手改代码前必读 [LESSONS.md](LESSONS.md)，避免重踩已记录的 `public/bas.js`、时间轴性能、跨端存储与并发坑。
5. **Vue / 前端写法约束**：编写 Vue 组件、Composable 与 Pinia Store 遵循 [rule/vue3.md](rule/vue3.md)。

---

## 单一事实源地图（Source of Truth）

不要凭记忆或局部文件猜测权威位置，改动前先确认真源归属：

| 关注域 | 唯一权威位置（Source of Truth） | 关键红线 / 勿改错层 |
| --- | --- | --- |
| **BAS 运行时引擎** | `public/bas.js`（只读外部边界） | **严禁修改 `public/bas.js`**；封装层在 `src/utils/bas.ts`，Node 测试桥在 `tests/helpers/basParser.ts` |
| **纯领域核心** | `src/core/` 与 `src/types/` | `src/core` 只能依赖 `src/core` 与 `src/types`，严禁引用 Vue/Pinia/i18n/store/组件/浏览器全局/Tauri（由 `pnpm test:architecture` 锁死） |
| **弹幕属性与 BAS 默认值** | `src/core/danmuProperties.ts`、`src/core/danmuDefaults.ts` | `BAS_DEFAULT_TEXT` 与默认属性严格对齐 `public/bas.js`，**禁止随界面语言本地化**；位置 `x`/`y` 仅存百分比字符串（经 `src/core/coordinates.ts` 换算） |
| **工程持久化 Schema** | `src/core/projectSchema.ts`（当前 `PROJECT_VERSION = 7`） | 落盘仅存 `assets` 与 `bins`，不保存 `danmus`/`audioMeta`；修改格式须同步维护 `1..PROJECT_VERSION` 迁移与序列化测试 |
| **工程资产与弹幕数据** | `src/stores/assets.ts`（`useAssetsStore`） | 弹幕数据只保存在 `assets` store；`src/stores/danmu.ts` 的 `danmus` 是代理投影，禁止再另建独立弹幕数组 |
| **时间轴文档与编辑态** | `src/stores/timeline.ts` + `src/stores/timeline/` | 纯轨道树/分组/拆分/帧率逻辑放 `src/core/`；高频拖拽走本地瞬态或 `previewOverlay`，松手后再提交 store |
| **时间轴特效插件** | `src/core/effects.ts` + `src/effects/plugins/*/index.ts` | `src/effects/registry.ts` 负责 Vite `import.meta.glob` 发现与 `shallowRef` 状态，不得反向依赖 `stores`/`components`/`i18n` |
| **多端存储与错误码** | `src/services/storage/`、`src-tauri/src/project_files.rs`、`src/core/errors.ts` | 持久化必须经现有 storage 与 schema 边界；新增 Rust 错误码须同步登记到 `APP_ERROR_CODES` 与 `src/utils/errorMessage.ts` |
| **桌面 IPC 与权限** | `src-tauri/src/lib.rs`、`src-tauri/capabilities/default.json`、`src/utils/desktop.ts` | 仅白名单边界文件允许直接导入 `@tauri-apps/*`；Web 与 Tauri 双端必须同时可用并保留 Web 回退 |
| **国际化文案** | `src/i18n/messages/*.ts`（聚合于 `src/i18n/messages/index.ts`） | 三语（`zh-CN`/`en`/`ja`）同文件并列、`typeof zhCN` 校验形状，占位符 `{param}` 必须三语一致（由 `pnpm test:guards` 锁死） |
| **应用版本与发布** | `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` | 升级版本须同步 `package.json` 与 `src-tauri/Cargo.toml`（`tauri.conf.json` 指向 `../package.json`） |

---

## 核心仓库红线

- **禁止修改 `public/bas.js`**，只允许阅读和分析。
- **保留既有可观察行为（Preserve Existing Behavior）**：业务行为优先于架构美观。除非当前任务明确要求，不擅自改变编辑器交互、快捷键、工程打开/保存/迁移、导入导出、撤销重做、资源处理、Web/Tauri 分支行为或公共 API 契约。发现无关缺陷先记入 [LESSONS.md](LESSONS.md) 或向用户汇报，不顺手夹带修改。
- **KISS & YAGNI**：优先复用现有 Vue/Pinia/浏览器/Tauri/Rust 能力，不造无调用方的通用框架或假设性兼容层；只在复用、边界隔离或明显降复杂度时抽取抽象。
- **克制的界面信息密度**：Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.（避免不必要的辅助标签与说明。让布局本身发挥解释作用。）
- **双基路径兼容**：修改 `vite.config.ts`、路由或静态资源路径时，同时保证 Tauri 根路径 `/` 与 GitHub Pages 子路径 `/bas-creater/` 可用。
- **工作区与生成物纪律**：修改前先看 `git status`，保留用户已有修改，严禁批量丢弃无关改动；不提交 `dist/`、`src-tauri/target/`、`node_modules/`、用户媒体或密钥；修改依赖时保留并更新 `pnpm-lock.yaml`，仓库无 Changesets 流程，不添加 `.changeset/`。

---

## 标准开发与验证命令

Node 与 pnpm 版本遵循 `package.json` 的 `engines` 与 `packageManager`（CI 使用 `pnpm install --frozen-lockfile`）。

```sh
# 研发启动与构建
pnpm dev:renderer       # Web 入口 (Vite, http://localhost:5173)
pnpm dev                # Tauri 桌面入口
pnpm type-check         # vue-tsc --build
pnpm build:renderer     # 并行执行 type-check + vite build

# 自动化测试与守卫（核心推荐：改完跑 pnpm test）
pnpm test                 # 全量顺序运行全部 8 组单元/架构/守卫测试
pnpm test:architecture    # src/core、src/types、src/effects、Tauri 边界守卫
pnpm test:guards          # 跨层守卫：Tauri IPC/权限、i18n 占位符与 key、特效插件、Schema、文档链接、E2E 配置与测试覆盖
pnpm test:e2e:unit        # E2E 公共底座、跨平台录像参数与桌面隔离逻辑单测
pnpm test:compiler        # 编译器与 BAS 导入 golden 测试（用真实 public/bas.js 校验）、属性注册表、3D 摄像机
pnpm test:effects         # 时间轴特效插件单测
pnpm test:storage         # 工程存储、迁移、资产箱、时间轴、音频片段、胶片条与错误码测试
pnpm test:updater         # 更新清单与自动更新状态机测试
pnpm test:window-controls # 跨平台窗口按钮与偏好测试

# 端到端测试与全程录像（产物落盘在 test-results/）
pnpm test:e2e:web         # Web 端 Playwright E2E（Windows 本地与无 GUI Linux 均原生录像）
pnpm test:e2e:tauri       # Tauri 端 WebdriverIO + tauri-driver E2E（Linux 自动 xvfb-run + x11grab，Windows 用 gdigrab）
```

- 编译器与 BAS 导入有意变更输出时，使用 `UPDATE_GOLDEN=1 pnpm test:compiler` 刷新快照，并逐行审阅 `tests/fixtures/` 的 golden diff。
- 修改 Rust 端（`src-tauri/`）时，先确保存在前端 `dist/`，再运行：

```sh
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

- 端到端测试系统说明见 [docs/subsystems/e2e-testing.md](docs/subsystems/e2e-testing.md)；Web E2E 已接入常规 CI，Tauri 桌面 E2E 位于独立 workflow `.github/workflows/e2e-tauri.yml`。

---

## 提交与标准工作流

1. **先读后改**：先读目标文件、调用方、对应 `docs/subsystems/*.md`、[LESSONS.md](LESSONS.md) 与现有测试。
2. **先红后绿**：修 Bug 或补不变量时，先确认新测试在旧代码上真实 `FAIL`，修复后转 `PASS`。
3. **全量守卫**：运行 `pnpm type-check` 与对应测试；提交前至少运行 `pnpm test:architecture`、`pnpm test:guards` 与受影响套件（有条件优先跑完整 `pnpm test`）；涉及构建/路径/i18n/桌面边界时跑 `pnpm build:renderer`。
4. **文档同步**：改动模块契约、状态流转或守卫边界时，同步更新 `docs/subsystems/*.md`；踩到值得复用的坑时记录进 [LESSONS.md](LESSONS.md)。
5. **收尾核查**：执行 `git diff --stat`、`git diff --check` 与 `git status`，确认仅包含本次任务相关改动；提交信息遵循 `type(scope): summary`（`feat`/`fix`/`docs`/`chore`/`refactor`/`test`），并在汇报或 commit body 中诚实列明已跑检查与 `Not tried`。
