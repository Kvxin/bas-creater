---
type: "always_apply"
---

# DanmakuCut Vue 3 + TypeScript 前端编码规范

本项目是 **Vue 3.5 + TypeScript + Vite 7 + Pinia 3 + Tailwind CSS v4 + Reka UI (`src/components/ui/`) + vue-i18n v11 + Tauri 2** 单页与桌面端应用（不存在文件路由、`server/` 目录或框架级自动导入）。

## 组件结构与 Composition API

- 统一使用 `<script setup lang="ts">`，不使用 Options API，也不再使用 `defineComponent` + `PropType` 样板。
- 使用类型声明式的 `defineProps<{ ... }>()`（必要时配合 `withDefaults`）和 `defineEmits<{ ... }>()`，优先使用 `defineModel` 处理双向绑定。
- 所有导入必须显式声明（组件、Vue API、composables、stores 均无全局自动导入）；路径别名使用 `@/` 指向 `src/`。
- 保持单文件组件聚焦于视图渲染与交互接线：
  - 纯领域计算、数据转换、数学/矩阵/编译逻辑放 `src/core/`；
  - 跨组件复用的交互与生命周期逻辑抽入 `src/composables/use*.ts`；
  - 全局文档状态与跨面板协作状态放 `src/stores/`（Pinia setup store 风格）。

## TypeScript 与类型边界

- 遵循仓库 Prettier 约定：2 空格缩进、双引号、分号、120 列宽（详见 `prettier.config.js`）。
- 在外部输入边界（磁盘 JSON、BAS 导入、IPC 返回、浏览器文件句柄）校验未知数据；进入内部逻辑后使用精确类型，避免新增 `any` 与无必要的 `as` 断言。
- 优先使用联合字面量类型或 `as const` 对象替代 TypeScript `enum`。
- 布尔状态和判定函数使用语义清晰的前缀（`isLoading`、`hasError`、`canHold`、`shouldSnap`）。

## 响应性、性能与生命周期

- **高频交互禁止直写全局 Pinia Store**：拖拽片段、缩放轨道、拖动音量线或游标时，使用组件本地瞬态状态或 `timelineStore.previewOverlay`，在 `pointerup` / 结束时一次性提交，避免 60fps 触发整棵时间轴树重算、撤销历史污染和自动保存抖动；拖拽元素上避免添加 `transition-all`。
- **资源与事件清理**：在组件或 composable 中注册 `window`/`document` 监听、`ResizeObserver`、定时器和 `URL.createObjectURL` 时，必须在 `onBeforeUnmount` 或 `onScopeDispose` 中释放，防止卸载或切换工程后泄漏或误触发提交。
- **撤销重做与自动保存兼容**：新增需要持久化或支持撤销的 store 字段时，同步检查 `src/core/projectSchema.ts`、`src/composables/useProjectAutoSave.ts` 和 `src/composables/useProjectHistory.ts`。

## 国际化（vue-i18n v11）

- 组件内一律从 `vue-i18n` 导入 `useI18n()`（`@/i18n` 不再导出 `useI18n`）；非组件代码（stores/utils/config）使用 `import { i18n } from "@/i18n"` 并调用 `i18n.global.t(...)`。
- 所有用户可见文案必须放进 `src/i18n/messages/<namespace>.ts`，同时维护 `zh-CN`、`en`、`ja` 三语并保持占位符 `{param}` 一致；不要在组件中手写 `locale.value === "en"` 分支或硬编码中文/英文提示。
- 模块级数组/选项表若包含译文，必须使用 `computed(() => [...])` 或仅存 `labelKey` 并在渲染时翻译，防止切换语言后界面不刷新。

## UI、样式与桌面/Web 双端边界

- **统一遵循 UI 设计规范**：所有界面与控件改动必须遵守 [docs/ui-design-standards.md](../docs/ui-design-standards.md)。
- **克制的界面信息密度**：Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.（避免不必要的辅助标签与说明。让布局本身发挥解释作用。）不要在通道名、筛选项或控件旁堆砌多余的按键徽标（`<kbd>`）、次级分组标题或大段解释性说明，优先通过清晰的层级、对齐与上下文布局自解释。
- **严禁非必要原生组件，统一收敛到 shadcn-vue / Reka UI**：禁止新增原生 `<select>`、可见 `<input type="checkbox|radio|range|color">`、`<dialog>`、`<details>`、`window.alert/confirm/prompt` 或手写 `fixed inset-0` 裸弹窗遮罩；全部控件优先复用 `src/components/ui/`（基于 Reka UI + Tailwind CSS v4 + `class-variance-authority` + `tailwind-merge`），缺失基础组件时优先按 shadcn-vue / Reka UI 补齐到 `src/components/ui/`；颜色严格使用 `src/assets/main.css` 语义 Token，图标统一使用 `lucide-vue-next`。
- 组件层不得直接调用 Tauri IPC 处理业务存储或文件保存，必须经 `src/utils/desktop.ts` 或 `src/services/storage/` 边界；任何桌面专属行为必须保证 Web 端安全降级。
- 静态资源与路由路径须同时兼容 Tauri 根路径 `/` 与 GitHub Pages 子路径 `/bas-creater/`（始终通过 `import.meta.env.BASE_URL` 解析，不硬编码根斜杠路径）。
