# DanmakuCut (bas-creater) Coding Agent 协作总控指南

DanmakuCut 是基于 Vue 3 + TypeScript + Vite + Pinia + Tailwind CSS v4 + Tauri 2（Rust）的 B 站 BAS 高级弹幕时间轴编辑器，同时提供 Web 与桌面端入口。

本文件是所有 Coding Agent（含 Auto Mode 与 Project 线程）的统一入口与强路由地图。业务行为、数据契约和实现细节以源码、类型、测试与 `docs/subsystems/` 为准。

---

## 动手前必读（Control Plane）

1. **子系统设计与语义审查**：改动任何模块前必须先查 [docs/subsystems/README.md](docs/subsystems/README.md) 阅读对应子系统参考并核对源码符号，凡改动接口、状态流转、持久化格式或失败语义必须在同一提交同步更新对应 `docs/subsystems/*.md`。
2. **代码规范与验收红线**：编写与评审改动必须遵守 [docs/code-standards.md](docs/code-standards.md)（含先红后绿验证、诚实汇报 `Not tried`、多 Agent worktree 隔离与提交留痕规则）。
3. **统一 UI 设计规范**：修改任何界面、面板或弹窗前必须遵守 [docs/ui-design-standards.md](docs/ui-design-standards.md)，所有控件与颜色收敛到 `src/components/ui/`（shadcn-vue / Reka UI）、`src/assets/main.css` 语义 Token 与 `lucide-vue-next`。
4. **历史错题本**：动手改代码前必须阅读 [LESSONS.md](LESSONS.md)，避免重踩 `public/bas.js`、时间轴 60fps 性能、跨端存储与并发竞态陷阱。
5. **Vue / 前端写法约束**：编写 Vue 组件、Composable 与 Pinia Store 必须遵循 [rule/vue3.md](rule/vue3.md)。

---

## 单一事实源地图（Source of Truth）

不要凭记忆或局部文件猜测权威位置，改动前先确认真源归属：

| 关注域 | 唯一权威位置（Source of Truth） | 关键红线（每条保持单句供 Auto Mode / Project 线程直读） |
| --- | --- | --- |
| **BAS 运行时引擎** | `public/bas.js`（只读外部边界） | `public/bas.js` 是只读外部运行时边界，任何情况下严禁修改（封装在 `src/utils/bas.ts`，Node 测试桥在 `tests/helpers/basParser.ts`）。 |
| **纯领域核心** | `src/core/` 与 `src/types/` | `src/core/` 只能依赖 `src/core/` 与纯类型无运行时声明的 `src/types/`，严禁引用 Vue、Pinia、i18n、组件、浏览器全局或 Tauri。 |
| **弹幕属性与 BAS 默认值** | `src/core/danmuProperties.ts`、`src/core/danmuDefaults.ts` | `BAS_DEFAULT_TEXT` 与弹幕默认值必须严格对齐 `public/bas.js` 且禁止本地化，坐标 `x`/`y` 仅存经 `src/core/coordinates.ts` 换算的百分比字符串。 |
| **工程持久化 Schema** | `src/core/projectSchema.ts`（当前 `PROJECT_VERSION = 7`） | 工程落盘仅存 `assets` 与 `bins`（剥离 `danmus`/`audioMeta`），修改 Schema 时必须同步维护 `1..PROJECT_VERSION` 迁移测试及 `src/composables/useProjectAutoSave.ts`、`src/composables/useProjectHistory.ts`。 |
| **工程资产与弹幕数据** | `src/stores/assets.ts`（`useAssetsStore`） | 弹幕数据真源只允许保存在 `useAssetsStore` 中，`src/stores/danmu.ts` 的 `danmus` 仅为代理投影，严禁另建独立弹幕数组。 |
| **时间轴文档与编辑态** | `src/stores/timeline.ts` + `src/stores/timeline/` | 纯轨道树/分组/拆分/帧率逻辑放 `src/core/`（片段与轨道 ID 统一走 `createTimelineId`），60fps 拖拽必须经 `requestAnimationFrame` 写本地瞬态或 `previewOverlay` 并在松手后提交且严禁 `transition-all`。 |
| **时间轴特效插件** | `src/core/effects.ts` + `src/effects/plugins/*/index.ts` | 特效插件必须保持无框架纯逻辑，且唯一允许依赖 `vue` 的 `src/effects/registry.ts` 严禁反向依赖 `stores`、`components` 或 `i18n`。 |
| **多端存储与错误码** | `src/services/storage/`、`src-tauri/src/project_files.rs`、`src/core/errors.ts` | 工程读写必须经 `src/services/storage/` 与 `src/core/projectSchema.ts`（读取失败必须抛结构化 `AppError` 绝不静默覆写为空），新增 Rust 错误码必须同步登记到 `APP_ERROR_CODES`、`src/utils/errorMessage.ts` 与三语文案。 |
| **桌面 IPC 与权限** | `src-tauri/src/lib.rs`、`src-tauri/capabilities/default.json`、`src/utils/desktop.ts` | 仅桌面边界白名单文件可导入 `@tauri-apps/*`，Tauri 命令/事件/权限必须双向 1:1 对齐，导出与外链统一走 `saveTextFile`/`openExternalUrl` 并保留 Web 安全降级。 |
| **国际化文案** | `src/i18n/messages/*.ts`（聚合于 `src/i18n/messages/index.ts`） | 所有用户可见文案必须写入 `src/i18n/messages/*.ts` 保持 `zh-CN`/`en`/`ja` 键与 `{param}` 一致（组件从 `vue-i18n` 导入 `useI18n()`），禁止硬编码文案、手写 `locale` 分支或顶层直接求值译文。 |
| **应用版本与发布** | `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` | 升级应用版本时必须同步修改 `package.json` 与 `src-tauri/Cargo.toml`，并保持 `src-tauri/tauri.conf.json` 指向 `../package.json`。 |

---

## 核心硬规则与机械化执法分层（Hard Rules & Enforcement）

每条硬规则在下方保留一句直白陈述（供 Auto Mode 与 Project 线程读取），并按作用域下沉至对应机械化防线：

- **全局零例外红线（Deny Rule + Hook + CI 闭环：`.claude/settings.json`、`.claude/hooks/pre-tool-guard.mjs`、`.githooks/pre-commit`、`tests/agent-guards.test.ts`）**
  - `public/bas.js` 为只读外部引擎，严禁通过编辑工具或任何 Shell 命令修改（SHA-256 守卫锁死）。
  - 动手前先看 `git status` 保留用户已有改动，严禁执行 `git reset --hard`、`git clean -f`、`git checkout -- .` 或 `git restore .` 等批量丢弃命令。
  - 严禁向 Git 暂存或提交 `dist/`、`src-tauri/target/`、`node_modules/`、非测试 fixture 用户媒体文件或 `.env` 密钥凭据。
  - 本仓库无 Changesets 流程，严禁创建 `.changeset/` 目录或变更集文件。
  - 修改依赖时必须保留并同步更新 `pnpm-lock.yaml`，严禁删除锁文件或使用 `--no-lockfile`。
  - `tests/agent-guards.test.ts` 中的 `KNOWN_*` 棘轮白名单只能随修复缩减，严禁塞入新违规项绕过红灯。

- **条件性 / 局部作用域硬规则（严禁配为全局 Deny Rule，改由 `ask` 规则、路径感知 Hook 或 AST/CI Check 执行）**
  - 严禁无脑运行 `UPDATE_GOLDEN=1 pnpm test:compiler` 掩盖报错，仅在有意变更编译/导入契约时经确认刷新并逐行审阅 `tests/fixtures/` diff（`permissions.ask` + `PreToolUse` Hook）。
  - 并行运行多个 Agent / Subagent 会话时必须使用独立的 `git worktree add --detach`，严禁跨会话共享同一工作区或暂存区（仅并发会话生效，单 Agent 主工作区正常开发不适用）。
  - Vue 组件必须统一使用 `<script setup lang="ts">` 与类型声明式 `defineProps`/`defineEmits`，Pinia 统一用 setup store，禁止 Options API、`defineComponent`/`PropType`、TypeScript `enum` 与新增 `any`（`pnpm test:architecture` + `pnpm test:guards`）。
  - 界面严禁新增原生 `<select>`、可见原生 `checkbox/radio/range/color`、`<dialog>`/`<details>`、`window.alert/confirm/prompt`、非 `src/components/ui/dialog/` 的 `fixed inset-0` 裸遮罩或硬编码 Tailwind 调色板色（仅豁免 `<input type="file" class="hidden">` 上传兜底，`pnpm test:guards` 锁死）。
  - 静态资源与路由路径必须通过 `import.meta.env.BASE_URL` 解析，同时兼容 Tauri 根路径 `/` 与 GitHub Pages 子路径 `/bas-creater/`，严禁硬编码根斜杠静态资源路径（`pnpm test:guards`）。
  - 仓库文档与代码注释引用源码时只允许写文件路径与具名符号，严禁硬编码易过期的行号（`pnpm test:guards`）。

- **需模型与评审语义判断的硬准则（Stay in `AGENTS.md`）**
  - **保留既有可观察行为与一提交一目标**：除非当前任务明确要求，严禁擅自改变交互、快捷键、工程读写迁移、导入导出、撤销重做、双端分支或公共契约，发现无关缺陷只记录汇报、不顺手夹带修改。
  - **KISS & YAGNI**：优先复用现有 Vue/Pinia/浏览器/Tauri/Rust 能力，严禁编写无实际调用方的通用框架或假设性兼容层。
  - **克制的界面信息密度**：Avoid unnecessary secondary labels and descriptions; let the layout do the explaining（不在常态控件旁堆砌多余 `<kbd>` 角标、次级标题或冗长说明；数值带 `font-mono tabular-nums`，纯图标按钮带 `title` + `aria-label`）。
  - **生命周期清理与按类根治**：所有全局监听、`ResizeObserver`、定时器与 `URL.createObjectURL` 必须在 `onBeforeUnmount`/`onScopeDispose` 或测试结束时释放；修 Bug 必须同步排查全部兄弟类型（`text`/`button`/`path`、`resource`/`group`/`camera`、Web/Tauri、主/子轨与嵌套分组）及下游全链路。

---

## 标准开发与验证命令

Node 与 pnpm 版本遵循 `package.json` 的 `engines` 与 `packageManager`（`pnpm install` 会通过 `scripts/install-git-hooks.mjs` 自动启用 `.githooks/`；CI 使用 `pnpm install --frozen-lockfile`）。

```sh
# 研发启动与构建
pnpm dev:renderer       # Web 入口 (Vite, http://localhost:5173)
pnpm dev                # Tauri 桌面入口
pnpm type-check         # vue-tsc --build
pnpm build:renderer     # 并行执行 type-check + vite build

# 自动化测试与守卫（核心推荐：改完跑 pnpm test）
pnpm test                 # 全量顺序运行全部 8 组单元/架构/守卫测试
pnpm test:architecture    # src/core、src/types 纯类型、禁 enum、Pinia setup、UI 存储与 Tauri 边界守卫
pnpm test:guards          # 跨层守卫：public/bas.js 不可变、Tauri IPC/权限、i18n、特效、Schema、UI/Vue 棘轮、文档与 Hooks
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
2. **先红后绿**：修 Bug 或补不变量时，必须附带回归测试并先确认其在旧代码上真实 `FAIL`（编译错误或 skip 不算），修复后转 `PASS`；严禁拿“原分支也红”当基线绕过失败测试。
3. **全量守卫**：运行 `pnpm type-check` 与对应测试；提交前至少运行 `pnpm test:architecture`、`pnpm test:guards` 与受影响套件（有条件优先跑完整 `pnpm test`）；涉及构建/路径/i18n/桌面边界时跑 `pnpm build:renderer`。
4. **文档同步**：改动模块契约、状态流转或守卫边界时，在同一提交同步更新 `docs/subsystems/*.md`；踩到值得复用的坑时记录进 [LESSONS.md](LESSONS.md)。
5. **收尾核查**：执行 `git diff --stat`、`git diff --check` 与 `git status` 确认仅含当前任务改动；提交标题必须遵循 `type(scope): summary`（由 `.githooks/commit-msg` 校验），并在汇报或 commit body 中如实列明已跑检查与 `Not tried`。
