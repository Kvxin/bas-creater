# 工程存储、Schema 迁移、备份打包与结构化错误码

## 职责与边界（Source of Truth）

本子系统负责 `.basproj` 工程文件的校验迁移、Web 与 Tauri 桌面双端持久化、自动备份恢复、自包含资产打包以及跨前后端的错误码归口。

| 关注域 | 唯一事实源（文件与符号） | 说明 |
| --- | --- | --- |
| **工程 Schema 与迁移** | `src/core/projectSchema.ts`（`PROJECT_VERSION = 7`、`normalizeProjectData`、`serializeProjectData`、`validateTracks`、`moveCameraClipsToSubTracks`）、`src/core/coordinates.ts`（`DEFAULT_COORDINATE_REFERENCE`、`CANVAS_MIN_SIZE`、`CANVAS_MAX_SIZE`、`clampCanvasDimension`） | 落盘前剥离 `danmus` 与 `audioMeta`，只写 `assets` 与 `bins`；`canvas` 默认 `800×450` 并经 `clampCanvasDimension` 整数钳制至 `[CANVAS_MIN_SIZE, CANVAS_MAX_SIZE]` |
| **结构化错误码与译文** | `src/types/error.ts`、`src/core/errors.ts`（`APP_ERROR_CODES`、`AppError`、`toStructuredError`、`toAppError`）、`src/utils/errorMessage.ts`（`resolveStructuredErrorMessage`、`formatErrorMessage`） | 35 个结构化错误码 + `never` 穷尽 `switch` 映射到 `src/i18n/messages/errors.ts` |
| **存储协调入口** | `src/services/storage/projectStorage.ts`、`projectAssets.ts`、`projectBundle.ts` | 统一分派 Web / Tauri 实现、处理资产打包与近期项目列表 |
| **Web 端实现** | `src/services/storage/browserProjectFile.ts`、`browserWorkspaceDb.ts`、`browserProjectHandles.ts`、`browserBackups.ts`、`browserMediaFile.ts` | FSA 文件夹会话与 IndexedDB Browser Workspace 并列存在。文件夹会话使用目录句柄缓存，工作区会话使用工程/音频 Blob/备份三类 Object Store，均保留 `localStorage` 近期列表与 Web Locks（**未使用 OPFS**） |
| **Tauri 桌面端实现** | `src/services/storage/desktopProjectFile.ts`、`src-tauri/src/project_files.rs`、`src-tauri/src/recent_projects.rs` | Rust 原子读写、`PROJECT_IO` / `RECENT_IO` 互斥锁、符号链接拒绝与跨平台原子替换 |

---

## 双端存储协议与主运行路径

### 新建工程的画布和参考帧率

`src/views/ProjectsView.vue` 每次打开新建弹窗时从 `useEditorPreferencesStore.projectDefaults` 预填独立的画布与 FPS 选项；`ProjectCreationFields.vue` 复用预览的 `CANVAS_PRESETS` 和时间轴的 `TIMELINE_FPS_PRESETS`，允许自定义尺寸与小数帧率。本次修改与取消不写回偏好。项目列表与 `src/views/HomeView.vue` 的开发沙盒均取当前默认值。

`src/services/storage/projectStorage.ts` 中 `createFolderProject`、`createBrowserWorkspaceProject`、`createDesktopFolderProject`、`createMemorySandboxProject` 的末尾参数均可传 `ProjectCreationOptions`（`canvas`、`fps` 均可省略）。`newProject` 校验尺寸和帧率、复制尺寸对象，将结果写入初始 V7 的 `canvas` 和 `timeline.fps`；缺省为 800×450 与 30 FPS。存储层不读取用户偏好，既有工程、导入、迁移和恢复继续采用工程自身的数据与原有回退规则。[用户偏好与布局](editor-state-audio.md) 只在本机保存。

### 1. 文件布局与附属目录约定
- 主工程文件：`<name>.basproj`（兼容旧文件夹格式 `<dir>/project.basproj`）。
- 附属支持目录：同级 `.<fileName>.danmakucut/`，内含自动备份 `.danmakucut-backups/` 与工程内置音频 `assets/audio/`。
- **旧附属目录迁移**：双端对称将旧 `.danmakucut-<projectId>` 按字节比对迁入 `.<fileName>.danmakucut/`；目标存在且内容一致则跳过，内容冲突或含符号链接则立刻抛 `SUPPORT_DIRECTORY_CONFLICT` 拒绝覆盖；成功后写幂等标记 `.legacy-<projectId>.migrated` 并保留旧目录。

### 2. Web vs Tauri 实现差异与回退路径
- **并发与防脏写**：
  - Web：`navigator.locks`（`danmakucut-create:<fileName>`、`danmakucut-project:<id>`）跨标签页串行化，写入前后以 `SHA-256` 比对探测外部修改。
  - Tauri：`reserve_project_support` + `OpenOptions::create_new` 防新建覆写；`save_disk_project` 执行 `expected` 比对 → 自动备份 → 临时文件 `sync_all` → 二次比对 → 原子 `rename`；`recent_projects.rs` 在 Windows 使用 `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)`。
- **音频素材位置**：
  - Web：导入/重新链接时复制到 `assets/audio/<uuid>.audio`（`location: { kind: "project", path }`），因浏览器无法持有本机绝对路径。
  - Tauri：默认保存外部绝对路径（`location: { kind: "external", path }`），读取走 `read_audio_reference`（扩展名白名单 + `512 MiB` 上限）；桌面端禁用拖放音频并提示改用文件选择；打开打包工程时支持读取 `kind: "project"` 音频（`read_project_audio`）。
- **自动备份与恢复**：双端均以 5 分钟最小间隔、最多 10 份滚动保留备份（Web 命名 `backup-<ms>-<uuid>.basproj`，Rust 命名 `backup-<ms>.basproj` 且兼容读取两者）。原文件缺失恢复走 `restore_missing_disk_project` / `recovered-<uuid>.basproj` 避免覆盖并发重建工程。
- **资产打包（`projectBundle.ts` 的 `bundleProject`）**：前置校验全部音频在线（任一缺失即抛 `AUDIO_OFFLINE`，不产出残缺工程），以新 `project.id` 将所有音频拷入目标工程 `assets/audio/` 并改写为 `kind: "project"`，不改动原工程。
- **Web 端入口与回退路径**：不支持 `showDirectoryPicker` 的浏览器默认使用 IndexedDB Browser Workspace，不再因缺少 FSA 而阻断新建工程。支持 FSA 的浏览器在 `ProjectsView.vue` 提供浏览器工作区与本地文件夹两种存储方式，工作区工程可以导出 `.basproj`，也可以通过 `migrateBrowserWorkspaceProject` 将工程、音频、备份完整转存到本地文件夹。标准文件选择器通过 `importBasprojToBrowserWorkspace` 导入 `.basproj` 并以副本策略避免覆盖已有工程。FSA 文件夹句柄失效时，仍须在用户手势首个 `await` 前触发 `pickProjectDirectory()` 重新授权。仅在开发模式（`import.meta.env.DEV`）下提供纯内存沙盒会话（`createMemorySandboxProject`、`discardMemorySandboxProject`、`hasMemorySandboxSession`，经 `?sandbox=1` 或 `[data-ui="open-sandbox"]` 进入），不写入磁盘、IndexedDB 或近期项目列表。
- **Browser Workspace 会话契约**：`browserWorkspaceDb.ts` 将 IndexedDB 工程定义为独立的 `BrowserWorkspaceSession`，其位置类型为 `{ kind: "browser-workspace"; projectId }`，工程记录保存 `revision`、SHA-256 `fingerprint`、规范化 `.basproj` JSON 与时间戳。`projects`、`audioBlobs`、`backups` 三个 Object Store 通过 `projectId` 归属音频与备份，删除工程在同一事务内级联清理两类附属记录。创建与保存经 `danmakucut-workspace:<projectId>` Web Lock 串行化，并以 revision/fingerprint 拒绝过期会话静默覆盖；不支持 Web Locks 时仍依赖同一 IndexedDB readwrite 事务中的 CAS 校验。配额耗尽映射为 `STORAGE_QUOTA_EXCEEDED`，数据库升级被阻塞映射为 `STORAGE_DATABASE_BLOCKED`。`.basproj` 导入默认拒绝同 ID 覆盖，可显式使用 `onIdConflict: "clone"` 创建新副本。`migrateBrowserWorkspaceToFolder` 先完整写入 FSA 工程、音频和备份，成功后原子清理 IndexedDB 工程、音频和备份，再由 `projectStorage.ts` 切换会话；目标写入或源清理失败时保留源数据并删除不完整目标。
- **会话互斥与切换**：`projectStorage.ts` 的 `clearProjectSessions` 只清理同一工程 ID 的 desktop、FSA browser、Browser Workspace、memory 和目录句柄会话，保留持久化数据。打开文件夹工程时若同 ID 已属于浏览器工作区，抛出 `PROJECT_ALREADY_EXISTS`；单文件导入的副本策略也保护旧版文件夹近期记录。`saveProjectDraft` 通过同 ID 会话队列与后端 CAS 串行化，防止自动保存写入旧后端。
- **转存冲突**：`migrateBrowserWorkspaceToFolder` 拒绝复用已有同名附属目录。写入前检查源会话，转存完成后在删除源数据的同一 IndexedDB 事务内再次核对版本和指纹；若复制期间有新保存则返回 `PROJECT_MODIFIED_EXTERNALLY`，保留新版源工程并尝试清理本次创建的副本。
- **单文件导出**：工程卡片通过 `loadProjectData` 读取工程数据并交给 `exportProjectFile`，只保留音频引用，避免创建无人释放的播放 URL。编辑器打开时才由 `loadProjectDraft` 恢复音频；单文件导入缺少附件时提示重新链接。
- **Browser Workspace 移除**：Browser Workspace 不能仅从近期列表移除；`deleteProject` 始终级联清理 IndexedDB 工程、音频和备份，ProjectsView 也禁用该模式的“仅从列表移除”选项，避免留下不可发现的孤儿记录。重新打开近期 Browser Workspace 只清理内存会话并保留 IndexedDB 源。
- **多工程文件选择**：`findBrowserProjectFile` 不直接操作原生对话框。目录包含多个 `.basproj` 时由调用方通过 `selectProjectFile` 回调展示候选文件名、工程名和更新时间，取消返回 `AbortError`，未提供回调则抛出 `PROJECT_FILE_NOT_FOUND_OR_AMBIGUOUS`。

### 3. Schema v1 → v7 升级迁移链（`src/core/projectSchema.ts`）
`normalizeProjectData` 接受版本 `1..PROJECT_VERSION`（缺失视作 `1`，高于 `PROJECT_VERSION` 抛 `UNSUPPORTED_PROJECT_VERSION`）：
1. **v1**：缺失 `kind` 的片段补齐 `kind: "resource"`；
2. **v1–v2 → v3+**：将 `danmus`/`audioMeta` 迁为 `assets`/`bins`，音频片段补 `sourceInMs = 0`，资源级 `parentId` 转为片段级 `clip.parentClipId`；
3. **v1–v3 → v4+**：像素坐标经 `normalizeCoordinates` 归一化为百分比；旧 `animations` 经 `convertLegacyAnimations` 一次性转关键帧（v4+ 禁止 `animations`，任何版本禁止 `keyframes` 与 `animations` 共存）；剥离废弃 `group.effect`；
4. **v5 → v6+**：为特效补齐 `span: [0, clip.duration]` 并迁移旧 `patch.style`；
5. **早期 v7 → 现行 v7**：`moveCameraClipsToSubTracks` 将主轨道摄像机片段迁入 `subTracks` 并规范旧 `scope: "below"` 为 `"composition"`。

校验阶段强制：全工程 ID 唯一、`bins` 无环、分组内无音频轨道/片段、`parentClipId` 合法无环、相对资源路径禁止绝对路径与 `..` 遍历、按钮 `target`（`seek`/`av`/`bangumi`，其中 `av` 分支要求至少含非负 `av` 或符合 `BVID_PATTERN` 的 `bvid`，兼容历史 `{ av: { av: 0 } }` 草稿）与资源/摄像机关键帧 `interpolation`（`"linear"`/`"step"`）及 `easing`（`isValidEasing`）格式合法；所有内部校验失败统一包装为 `AppError("INVALID_PROJECT_SCHEMA", { reason })`。

---

## 重要不变量与失败语义

- **时间轴标签与布局**：V7 的 `TimelineTrack`、子轨道和 `TimelineClipBase` 可省略 `labelColor`。`validateTracks` 递归检查显式值为 `red`、`orange`、`yellow`、`green`、`teal`、`blue`、`purple`、`pink` 之一，否则 `normalizeProjectData` 抛出 `INVALID_PROJECT_SCHEMA`。旧摄像机轨迁至子轨时保留标签。只存显式值，继承和类型色在显示时解析，BAS 输出不携带标签。
- `src/services/storage/trackHeights.ts` 将视图偏好保存在当前来源的 `localStorage` 键 `danmakucut:track-heights:v1`。按工程 ID 隔离，最多保留最近写入的 32 个工程，每个工程最多 1024 个非默认轨高。读取只接受 36–160 的整数，未知轨道不参与渲染，下一次提交轨高时按完整轨道树清理已删除 ID。数据损坏时使用默认值，存储不可用时可继续调整当前会话布局。偏好不进 `.basproj`、历史或备份。

- 所有持久化和迁移读写必须经 `src/services/storage/` 与 `src/core/projectSchema.ts`，严禁在组件中直读写工程 JSON 或 `localStorage` 工程数据。
- 磁盘读取/解析失败、外部并发修改或版本不支持时严禁静默覆盖原文件。
- 升级 `PROJECT_VERSION` 时必须同步扩展允许版本列表、补充迁移与往返测试（由 `pnpm test:guards` 校验 `1..PROJECT_VERSION` 连续兼容及 `PROJECT_VERSION + 1` 拒绝）。
- Rust 端新增返回给前端的 `UPPER_SNAKE_CASE` 错误码时，必须同步登记到 `src/core/errors.ts` 的 `APP_ERROR_CODES`、`src/utils/errorMessage.ts` 与 `src/i18n/messages/errors.ts`（由 `pnpm test:guards` 守卫）。

---

## Verification

```sh
pnpm test:storage       # 覆盖 app-errors、browser/folder storage、recent-projects、asset/legacy 迁移等
pnpm test:guards        # Schema 1..PROJECT_VERSION 连续兼容与 Rust 错误码映射守卫
pnpm type-check
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

Browser Workspace 的 revision/fingerprint、同 ID 导入保护、音频 Blob 级联清理、FSA 转存以及 IndexedDB 配额/阻塞错误由 `tests/browser-workspace.test.ts` 覆盖，并纳入 `pnpm test:storage`。
