# DanmakuCut UI 设计规范

本规范定义 DanmakuCut（`bas-creater`）的统一视觉风格与组件边界。样式 Token 真源在 `src/assets/main.css`，基础组件真源在 `src/components/ui/`。

## 1. 视觉风格（Dark-first · VS Code Modern UI）

- **暗黑为主、双主题可用**：以 `.dark` 暗黑色调为视觉基准（兼顾浅色模式可读性），参考 **VS Code Modern UI** 的冷静工具感。
- **现代化、扁平化（Modern Flat UI）**：去厚重阴影与拟物渐变，靠清晰的表面层级色差（`bg-background` → `bg-workspace` → `bg-panel` → `bg-surface` / `bg-input` → `bg-popover` / `bg-accent`）与 `1px` 细边框（`border-border` / `border-divider`）建立层次。
- **圆角卡片式布局**：工作台面板、设置分区、预览卡片与弹窗统一采用圆角卡片容器（`.workbench-panel` / `<Card>`，`rounded-md` / `rounded-lg`）；按钮、输入框与片段统一克制圆角（`rounded-sm` / `rounded-md`）。
- **克制的信息密度**：*Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.* 不堆砌 `<kbd>` 角标或冗长说明段，靠布局、分组与对齐自解释。

## 2. 组件收敛（shadcn-vue + Reka UI 优先）

- **统一收敛到 `src/components/ui/`**：所有交互控件优先使用 **shadcn-vue（`new-york`）+ Reka UI** 组件（`<Button>`、`<Input>`、`<Textarea>`、`<Switch>`、`<Slider>`、`<ColorPicker>`、`<Dialog>`、`<Tabs>`、`<Collapsible>`、`<ContextMenu>`、`<Card>` 等）与 `cn()`（`src/lib/utils.ts`）。
- **缺件先补库**：需要下拉选择、浮层、提示、复选/单选等基础组件时，优先按 shadcn-vue / Reka UI 规范补齐到 `src/components/ui/`（如 `Select`、`Popover`、`Tooltip`、`Checkbox`、`RadioGroup`），再在业务中复用。
- **严禁非必要原生组件**：禁止新增原生 `<select>`、可见原生 `<input type="checkbox|radio|range|color">`、原生 `<dialog>` / `<details>`、`window.alert/confirm/prompt` 以及 `src/components/ui/dialog/` 之外的手写 `fixed inset-0` 裸弹窗遮罩（仅允许 Web 上传兜底的 `<input type="file" class="hidden">`）。

## 3. 颜色、排版与交互底线

- **语义 Token 优先**：一律使用 `src/assets/main.css` 语义变量（`primary`、`secondary`、`destructive`、`constructive`、`caution`、`--clip-*`），禁止业务 `.vue` 文件新增硬编码 Tailwind 调色板色（如 `text-amber-500`、`bg-zinc-800`）。
- **紧凑一致的密度与排版**：检查器高频表单保持紧凑一致（`h-7 text-xs bg-input`），弹窗与设置页常规控件用默认高度（`h-8`）；所有时间码、坐标、数值必须带 `font-mono tabular-nums`；图标统一 `lucide-vue-next`。
- **三语、60fps 与无障碍**：三语（`zh-CN` / `en` / `ja`）文案防溢出（`min-w-0 truncate`）；60fps 拖拽/缩放元素严禁 `transition-all`；纯图标按钮必带 `title` + `aria-label`，切换按钮带 `aria-pressed`。

## 4. 自动化守卫

`tests/agent-guards.test.ts` 以双向棘轮白名单持续拦截以下新增违规（历史存量只减不增）：
1. 新增原生 `<select>` 或可见原生 `checkbox/radio/range/color`；
2. 新增 `<dialog>` / `<details>`、手写 `fixed inset-0` 裸遮罩或 `window.alert/confirm/prompt`；
3. 新增硬编码 Tailwind 调色板色。
