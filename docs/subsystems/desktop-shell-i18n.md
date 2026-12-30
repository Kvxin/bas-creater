# 桌面壳（Tauri 2）、自动更新、窗口控制、路由与国际化

## 职责与边界（Source of Truth）

本子系统管理 Web 与 Tauri 2 桌面端的边界隔离、原生 IPC 契约、签名自动更新、跨平台窗口装饰、构建双基路径以及全应用三语国际化。

| 关注域 | 唯一事实源（文件与符号） | 边界约束 |
| --- | --- | --- |
| **Tauri 命令与插件注册** | `src-tauri/src/lib.rs`（`tauri::generate_handler![]`）、`src-tauri/capabilities/default.json` | 20 个命令与前端 `invoke()` 必须双向 1:1 匹配（由 `pnpm test:guards` 锁死）；`tauri-plugin-single-instance` 防止多开损坏本地存储，`tauri-plugin-window-state` 排除 `DECORATIONS \| VISIBLE` |
| **前端桌面边界封装** | `src/utils/desktop.ts`（`isDesktopApp`、`getWindowPreferences`、`setAppWindowControls`、`saveTextFile`、`openExternalUrl`、`getAppUpdateStatus`、`checkAppUpdate`、`downloadAppUpdate`、`installAppUpdate`、`listenToUpdateProgress`） | 仅白名单文件允许直接导入 `@tauri-apps/*`（由 `tests/architecture.test.ts` 守卫）；Web 端全部函数安全回退 |
| **窗口偏好与 Linux 几何约束** | `src-tauri/src/window_preferences.rs`、`src-tauri/src/window_geometry.rs`、`src/stores/windowPreferences.ts`（`useWindowPreferencesStore`）、`src/components/editor/WindowControls.vue`、`src/composables/useTitleBarDrag.ts` | Windows 固定应用内按钮，macOS 保留原生 Overlay 交通灯，Linux 默认应用内按钮并可切换持久化，动态按屏幕工作区修正最小窗口尺寸 |
| **签名自动更新** | `src-tauri/src/app_update.rs`（`UpdateState`、`auto_install_supported`）、`src/stores/appUpdate.ts`（`useAppUpdateStore`）、`src/services/updatePreparation.ts`、`scripts/generate-updater-manifest.mjs`（`generateUpdaterManifest`） | 后端推送事件 `"app-update-progress"`；安装前强制停播并等待工程保存完成 |
| **构建双基路径与单路由** | `vite.config.ts`、`src/router/index.ts`、`src-tauri/tauri.conf.json`、`package.json`、`src-tauri/Cargo.toml` | `TAURI_ENV_PLATFORM` 控制 `base` 在 `/` 与 `/bas-creater/` 间切换；固定端口 `5173`（`strictPort: true`）；路由仅注册 `/` 避免子路径刷新 404 |
| **三语国际化** | `src/i18n/index.ts`（`Locale`、`SUPPORTED_LOCALES`、`FALLBACK_LOCALE`、`i18n`、`locale`、`setLocale`）、`src/i18n/messages/index.ts`、`src/i18n/messages/*.ts` | 包括 `history`、`commands` 在内的命名空间支持 `zh-CN`、`en`、`ja`；三语 key 与 `{param}` 占位符由 `pnpm test:guards` 全量守卫，动态命令和快捷键名称由 `tests/shortcuts.test.ts` 遍历目录检查 |

---

## 核心运行路径与双端契约

### 1. 20 个 Tauri IPC 命令与权限清单
- **窗口偏好**（`src/utils/desktop.ts` ↔ `window_preferences.rs`）：`get_window_preferences`、`set_app_window_controls`。
- **自动更新**（`src/utils/desktop.ts` ↔ `app_update.rs`）：`app_update_status`、`check_app_update`、`download_app_update`、`install_app_update`，配套事件 `"app-update-progress"`。
- **通用文本保存**（`src/utils/desktop.ts` ↔ `commands.rs`）：`write_text_file`（规避 WKWebView/WebKitGTK 不支持 `<a download>`）。
- **近期项目**（`src/services/storage/projectStorage.ts` ↔ `recent_projects.rs`）：`read_recent_projects`、`write_recent_projects`。
- **磁盘工程/备份/音频**（`src/services/storage/{desktopProjectFile,projectStorage,projectAssets}.ts` ↔ `project_files.rs`）：`reserve_project_support`、`create_disk_project`、`read_disk_project`、`save_disk_project`、`restore_missing_disk_project`、`delete_disk_project_file`、`list_disk_backups`、`read_disk_backup`、`read_audio_reference`、`write_project_audio`、`read_project_audio`。
- 前端调用的 `getCurrentWindow()` 方法（`startDragging`/`minimize`/`toggleMaximize`/`isMaximized`/`close`）必须在 `src-tauri/capabilities/default.json` 中显式声明权限。

`src/composables/useSvgExport.ts` 的 `useSvgExport` 复用 `saveTextFile` 保存单路径 SVG。文件名从路径名称去掉已有后缀，替换非法字符，处理设备保留名和空名后添加 `.svg`。Web 下载 `image/svg+xml`，桌面使用 SVG 过滤器、系统保存框和已有 `write_text_file` 命令；取消保存不写入，空路径和保存错误通过应用弹窗提示。两个入口、过滤器和提示共用 `resources` 三语词条，无新增权限或命令。

### 2. 窗口初始化与自动更新状态流转
- **无闪烁启动顺序**：`tauri.conf.json` 主窗口默认 `visible: false` → Rust `window_preferences::initialize` 配置装饰（及 Linux `window_geometry::initialize` / Windows 阴影）后调用 `window.show()` → 前端 `src/main.ts` 在 `app.mount("#app")` 前 `await useWindowPreferencesStore().initialize()`。桌面初始化 IPC 失败时兜底 `{ platform: "unknown", useAppWindowControls: true }`；Linux 写配置失败自动回滚窗口装饰。
- **自动更新状态机**：`src/App.vue` 唯一调用 `updates.start()`。Rust `auto_install_supported` 仅在非 debug、非 `portable` 且为 Windows MSI/NSIS、Linux `APPIMAGE` 或 macOS 时返回 `true`（Windows MSI 注入 `REBOOT=ReallySuppress`；检查超时 30s，下载超时 30m）。点击安装时前端进入 `isInstalling`（`App.vue` 设 `:inert` 并屏蔽全局快捷键），先执行 `prepareForAppUpdate()` 保存当前工程，保存失败则取消安装并报 `updates.saveFailed`。
- **发布清单与版本同步**：推 `v*` tag 触发 `.github/workflows/release.yml` 校验 `tag`、`package.json` 与 `src-tauri/Cargo.toml` 版本一致（`tauri.conf.json` 读取 `../package.json`），并运行 `scripts/generate-updater-manifest.mjs` 生成签名 `latest.json`。

### 3. 国际化（vue-i18n v11）
- `src/i18n/messages/shapes.ts` 的 `shapes` 命名空间供资源栏、路径属性、时间轴右键菜单及 `ParametricShapeDialog.vue` 共用。参数键由几何种类和方向映射，`characters` 在三语中保留 `{n}`，画幅比、坐标和 BAS 路径数据保持原值。
- 模式：`legacy: false`（`vite.config.ts` 已开启 `__VUE_I18N_LEGACY_API__: false` tree-shaking）。
- 语言探测顺序：`localStorage["bas-locale"]` → `navigator.language`/`navigator.languages`（先精确匹配再主子标签匹配）→ `FALLBACK_LOCALE`（`"zh-CN"`），通过 `watch(locale)` 同步写回 `localStorage` 与 `<html lang>`。
- 组件从 `vue-i18n` 导入 `useI18n()`；非组件从 `@/i18n` 导入 `i18n` 调用 `i18n.global.t(...)`。新增命名空间须同时添加到 `src/i18n/messages/index.ts` 的三语对象。

---

## Verification

> CI（`.github/workflows/ci.yml`）通过 `scripts/detect-ci-changes.mjs` 按变更门控 `Backend Checks`：仅改动 `src-tauri/`、`rust-toolchain.toml`、`.github/workflows/ci.yml`、`scripts/detect-ci-changes.mjs`、`package.json` 的 `version` 字段、或手动 `workflow_dispatch`（及无法读取基线提交时的保守回退）才运行三端 Rust 检查；macOS 侧暂用 `macos-15-intel` 以规避托管 arm64 池（`macos-latest`）排队 15 分钟超时取消（预计 2027-11-29 退役前再切回 arm64）。

```sh
pnpm test:updater          # 更新状态机与 latest.json 生成器测试
pnpm test:window-controls  # 跨平台窗口偏好与 Web 回退测试
pnpm test:guards           # IPC 双向契约、Capabilities、版本同步、Vite/Tauri 端口、三语 i18n 键与占位符守卫
pnpm test:architecture     # @tauri-apps/* 导入白名单守卫
pnpm build:renderer        # Web (/bas-creater/) 完整类型检查与打包
TAURI_ENV_PLATFORM=linux pnpm build:renderer  # Tauri (/) 基路径构建验证
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --lib
```
