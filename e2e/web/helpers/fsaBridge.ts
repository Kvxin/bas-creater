import type { Page } from "@playwright/test";

export async function selectProjectFolder(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: /本地项目/ }).click();
  await dialog.getByRole("button", { name: "选择文件夹" }).click();
}

/**
 * 为 Web 端 E2E 零侵入挂接 `window.showDirectoryPicker`。
 *
 * 原理：
 * - 无头浏览器无法交互原生 OS 文件夹选择器，但 Chromium 的 OPFS（`navigator.storage.getDirectory()`）
 *   返回的是浏览器原生的 `FileSystemDirectoryHandle` 实例；
 * - 该句柄可被真实 `IndexedDB` 结构化克隆持久化（不会像自定义 JS Mock 对象那样抛 DataCloneError），
 *   因此能完整覆盖 `createFolderProject -> IndexedDB 保存句柄 -> 刷新页面 -> 从近期列表重开工程` 全链路；
 * - 为确保 `ensureDirectoryPermission` 在所有 Chromium 版本中通过，仅在 OPFS 句柄不具备或未返回
 *   `"granted"` 时在原型链补齐 `queryPermission` / `requestPermission`。
 */
export async function installWebDirectoryPickerBridge(page: Page, workspaceName: string): Promise<void> {
  await page.addInitScript((dirName: string) => {
    const proto = (globalThis as unknown as { FileSystemHandle?: { prototype: Record<string, unknown> } })
      .FileSystemHandle?.prototype;

    if (proto) {
      const origQuery = proto.queryPermission as
        | ((this: FileSystemHandle, desc?: { mode?: string }) => Promise<PermissionState>)
        | undefined;
      const origRequest = proto.requestPermission as
        | ((this: FileSystemHandle, desc?: { mode?: string }) => Promise<PermissionState>)
        | undefined;

      proto.queryPermission = async function (this: FileSystemHandle, desc?: { mode?: string }): Promise<PermissionState> {
        if (typeof origQuery === "function") {
          try {
            const state = await origQuery.call(this, desc);
            if (state === "granted") return state;
          } catch {
            // OPFS 句柄在某些 Chromium 构建下未实现权限查询，回退到 granted
          }
        }
        return "granted";
      };

      proto.requestPermission = async function (this: FileSystemHandle, desc?: { mode?: string }): Promise<PermissionState> {
        if (typeof origRequest === "function") {
          try {
            const state = await origRequest.call(this, desc);
            if (state === "granted") return state;
          } catch {
            // 同上
          }
        }
        return "granted";
      };
    }

    (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
      async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(dirName, { create: true });
      };
  }, workspaceName);
}
