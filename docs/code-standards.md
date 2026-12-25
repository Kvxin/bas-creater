# Code Standards & Acceptance Criteria

本规范沉淀自仓库架构边界、历史复盘与评审实践。Coding Agent 编写代码与评审 PR 时须逐条核对；[LESSONS.md](../LESSONS.md) 中在 3 个不同日期重复出现的教训将自动晋升到本文件，并按作用域下沉为机械化防线：全局零例外红线进入 `.claude/settings.json`（`permissions.deny`）与 `.claude/hooks/pre-tool-guard.mjs`，条件性操作（如 `UPDATE_GOLDEN=1`）进入 `permissions.ask`（仅在特定会话如多 Agent `git worktree` 或带目录白名单的规则绝不设为全局 `deny`），提交边界由 `.githooks/pre-commit`、`.githooks/commit-msg`（`scripts/git-hooks.mjs`）拦截，静态与跨层不变量固化在 `tests/architecture.test.ts` 与 `tests/agent-guards.test.ts` 中。

---

## 1. 改动范围与设计纪律（What a change contains）

| 规则 | 评审与自检要点 |
| --- | --- |
| **一提交一目标（One goal）** | 每个改动只服务于当前任务目标。无关重构、顺手修复或新功能放进独立提交，便于精准回滚与审查。 |
| **按类根治，覆盖全部兄弟点** | 修复一个 Bug 后，全局搜索同模式代码（其他弹幕类型 `text`/`button`/`path`、其他片段类型 `resource`/`group`/`camera`、Web 与 Tauri 双端、主轨道与子轨道、嵌套分组内外），在同一次改动中一并处理。 |
| **全链路核对与下游重推** | 修改字段语义、坐标换算、Schema 结构、帧率精度或特效通道时，追踪从输入、Store、持久化、撤销重做、预览求值、BAS 编译器到 BAS 导入的完整链路，确认所有调用方和快照同步更新。 |
| **严格遵守纯领域层边界** | `src/core/**` 只依赖 `src/core/**` 与 `src/types/**`，纯 `src/effects/**` 不依赖 `src/effects/registry.ts`、Vue 或浏览器全局，`src/types/**` 保持纯类型；`public/bas.js` 绝对只读。 |
| **读取/解析失败 = 报错或未知，绝不等于“空”** | 工程文件损坏、权限拒绝、备份冲突、磁盘外部修改或未知 Schema 版本时，必须明确暴露结构化 `AppError` 或阻断后续自动保存（如 `saveBlocked`），绝不将失败当成空工程静默覆写原文件。 |
| **不覆盖用户已保存数据与外部状态** | 迁移旧工程、旧附属目录或用户窗口偏好时，保留原始数据语义或以冲突报错保护（如 `SUPPORT_DIRECTORY_CONFLICT`）；默认值绝不静默覆盖用户已设定值。 |
| **Web 与 Tauri 双端契约一致** | 新增桌面能力须保留 Web 回退，并同步维护：Rust `#[tauri::command]`、`src-tauri/src/lib.rs` 注册表、`src-tauri/capabilities/default.json` 权限白名单、前端边界封装及对应测试。 |
| **文档与注释只写符号名，不写行号** | 注释说明非显而易见的原因、外部引擎限制（如 `bas.js` 行为）或数据不变量；文档与注释引用代码只写文件路径与具名符号（函数/常量/类型名），不写易过期的行号。 |
| **高频路径按帧率计费** | 拖拽、滚轮缩放、游标移动、胶片条重绘、预览逐帧渲染等 60fps 路径，禁止每次事件直写 Pinia 全量状态或重复触发昂贵排序/编译/解码；优先走本地瞬态状态、`previewOverlay` 与缓存。 |
| **遵循统一 UI 规范，禁用非必要原生组件** | 界面改动须符合 [UI 设计规范](ui-design-standards.md)：控件统一收敛到 `src/components/ui/`（shadcn-vue / Reka UI），严禁新增原生 `<select>`、可见原生 `checkbox/radio/range/color`、`<dialog>`、`<details>`、`window.alert/confirm/prompt`、手写 `fixed inset-0` 裸遮罩或硬编码 Tailwind 调色板色（由 `tests/agent-guards.test.ts` 棘轮锁死）。 |
| **用户可见文案统一走三语 i18n** | 新增或修改界面文本放进 `src/i18n/messages/<namespace>.ts`，同步补齐 `zh-CN`、`en`、`ja` 且保持 `{param}` 占位符完全一致；模块级标签用 `computed` 或 `labelKey`。 |

---

## 2. 测试与验收标准（Tests & Acceptance Criteria）

任务交付或合并 PR 前，必须满足以下验收条目，并在 commit body 或交付汇报中**逐项列出实际运行的命令与结果；未运行的检查必须明写 `Not tried` / 未运行原因，绝不省略或模糊带过**：

1. **先红后绿（Red-before-Green）**
   - 每个 Bug 修复或行为不变量必须附带回归测试。
   - 验证测试有效性：先在旧代码（或手工破坏该不变量）上运行新测试，确认报出指向该行为的真实 `FAIL`（编译错误或 skip 不算数）；再恢复修复确认变绿。
2. **测试使用真实数据与隔离环境**
   - 编译器与 BAS 导入测试必须使用真实 `public/bas.js` 解析器（`tests/helpers/basParser.ts`）和真实结构 fixture，不靠过度 mock 制造伪绿。
   - 磁盘与存储测试只在临时目录或内存假句柄中运行，严禁读写宿主真实用户工程、配置目录或访问真实外网。
   - 任何测试启动的监听器、定时器、窗口事件或作用域必须在测试结束时释放（如 `onScopeDispose` / `cleanup`）。
3. **Golden 快照审阅纪律**
   - `tests/fixtures/compiler/` 与 `tests/fixtures/bas-import/` 的 golden 快照代表编译器与导入器的对外行为契约。
   - 严禁无脑执行 `UPDATE_GOLDEN=1 pnpm test:compiler` 盖过报错；刷新快照前必须确认每一行 diff 都是本次任务有意改变的行为。
4. **类型检查、构建与全量守卫**
   - 前端改动至少运行：`pnpm type-check`、`pnpm test:architecture`、`pnpm test:guards` 以及受影响的聚焦测试套件（建议直接运行 `pnpm test` 覆盖全部 7 组套件）。
   - 涉及构建配置、静态资源路径、路由、i18n 或桌面边界时，运行 `pnpm build:renderer`（必要时分别验证 `TAURI_ENV_PLATFORM` 开关下的 `/` 与 `/bas-creater/`）。
   - 修改 `src-tauri/` 时，在确保 `dist/` 存在的前提下运行 `cargo fmt --check`、`cargo clippy -- -D warnings` 与 `cargo test --lib`；若本机缺少 Rust 工具链，必须明确写明 `Not tried (no cargo)` 并交由 CI Backend job 验证。
5. **红灯即当下 Bug，绝不拿“原分支也红”当基线**
   - 发现主分支已有失败测试时，不得声称“与本次改动无关”直接绕过；须定位根因、单独修复或明确登记到 [LESSONS.md](../LESSONS.md) 与追踪 Issue。
6. **Ratchet 白名单只能缩小，绝不扩张**
   - `tests/agent-guards.test.ts` 中针对历史存量债务设置的 `KNOWN_*` 白名单只允许随修复逐项删减，严禁把新代码引入的违规项塞进白名单绕过红灯。

---

## 3. 多 Agent 并发与提交纪律（Concurrency & Commits）

- **独立 Worktree 隔离**：同一仓库并行运行多个 Agent 会话时，每个会话必须使用独立的 `git worktree add --detach` 工作树，严禁跨会话共享同一工作区、修改他人暂存区或在他人的 worktree 中切换分支。
- **推送/汇报前核对 `--stat`**：提交或交付前必查 `git status` 与 `git diff --stat`（提交后查 `git show --stat HEAD`），确认改动文件列表与任务目标一一对应，绝不出现陈旧树误回滚或误删无关文件。
- **提交信息规范**：
  - 标题：`type(scope): summary`（`type` 取 `feat`、`fix`、`docs`、`chore`、`refactor`、`test`；`scope` 取受影响子系统，如 `compiler`、`camera`、`timeline`、`effects`、`storage`、`desktop`、`i18n`、`agents`）。
  - 正文（Body）：说明触发场景、修改前后可观察行为变化、实际运行过的验证命令与结果（含 Red-before-Green 验证记录）以及 `Not tried` 列表。
- **文档与代码同步提交**：凡改动 [docs/subsystems/README.md](subsystems/README.md) 索引下任一子系统的职责边界、状态流转、持久化格式、IPC 契约或验证方式，须在同一提交中更新归属子系统文档。

---

## 4. 代码与 PR 审查清单（4-Step Semantic Review）

审查任何改动（含 AI 自身收尾自审）按四步执行：

1. **定位真实运行路径**：确认改动影响的子系统、Web/Tauri 双端分支，以及数据是落在 `src/core`、Store 还是 Rust 磁盘层。
2. **对比前后语义与调用方**：沿着修改行向外追踪调用方、持久化迁移、撤销重做、BAS 编译/导入与 UI 渲染，检查边界条件与失败语义。
3. **核对契约与文档**：确认受影响的 `docs/subsystems/*.md` 已同步更新且所有文件路径与符号链接有效（`pnpm test:guards` 通过）。
4. **实跑并破环验证**：不要只看 diff 放行；亲自跑通 `pnpm type-check` 与 `pnpm test`，对关键修复尝试临时还原实现确认对应回归测试会转红，并明确报告未覆盖的验证项。
