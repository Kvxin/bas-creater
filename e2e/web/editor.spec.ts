import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Web E2E", () => {
  test("creates a project, edits danmaku on timeline, exports valid BAS, and persists across reload", async ({
    page
  }, testInfo) => {
    const workspaceName = `e2e-ws-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建工程（走真实的 File System Access + IndexedDB 持久化链路）
    await page.getByRole("button", { name: "新建项目" }).first().click();
    const projectName = "E2E 演示工程";
    await page.locator("#project-name").fill(projectName);
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    // 2. 进入编辑器主工作区
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();
    await expect(editorShell.locator("h1")).toHaveText(projectName);
    await pauseForVideo();

    // 3. 添加文本弹幕素材，并一键加入新轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    // 4. 在属性面板修改文本内容并等待自动保存落盘
    const editedText = "Hello DanmakuCut E2E";
    const contentBox = page.locator("#properties-tab-identity textarea").first();
    await expect(contentBox).toBeVisible();
    await contentBox.fill(editedText);
    await contentBox.blur();
    await expect(editorShell.getByText("已自动保存")).toBeVisible();
    await pauseForVideo();

    // 5. 导出 BAS 文本并用真实 public/bas.js 解析器校验输出合法性
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.getByRole("dialog");
    await exportDialog.locator("#export-file-name").fill("e2e-export-check");
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "导出文件", exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("e2e-export-check.txt");

    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const exportedBas = fs.readFileSync(downloadedPath!, "utf8");
    expect(exportedBas).toContain("def text");
    expect(exportedBas).toContain(editedText);

    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBeGreaterThanOrEqual(1);
    await pauseForVideo();

    // 6. 返回项目列表并刷新页面，验证工程与修改后的弹幕持久化恢复
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    const projectCard = page.locator("article", { hasText: projectName }).first();
    await expect(projectCard).toBeVisible();
    await projectCard.click();

    await expect(editorShell).toBeVisible();
    const timelineClip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
    await expect(timelineClip).toBeVisible();
    await timelineClip.click();
    await expect(page.locator("#properties-tab-identity textarea").first()).toHaveValue(editedText);
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);

    // 确认录像已开启
    const video = page.video();
    expect(video, `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("switches theme and locale (zh-CN / en / ja) and persists preferences", async ({ page }) => {
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 打开设置页
    await page.locator('button[aria-label="设置"]').click();
    const settingsPage = page.locator('[data-ui="settings-page"]');
    await expect(settingsPage).toBeVisible();

    // 浅色/深色主题切换
    const html = page.locator("html");
    await expect(html).toHaveClass(/dark/);
    await settingsPage.getByRole("button", { name: "浅色" }).click();
    await expect(html).not.toHaveClass(/dark/);
    await pauseForVideo();
    await settingsPage.getByRole("button", { name: "深色" }).click();
    await expect(html).toHaveClass(/dark/);
    await pauseForVideo();

    // 三语切换验证（含 <html lang> 同步）
    const selectLanguage = async (lang: string) => {
      await page.locator("#settings-language").click();
      await page.locator(`[role="option"][data-value="${lang}"]`).click();
    };

    await selectLanguage("en");
    await expect(html).toHaveAttribute("lang", "en");
    await expect(settingsPage.locator("h2")).toHaveText("Settings");
    await pauseForVideo();

    await selectLanguage("ja");
    await expect(html).toHaveAttribute("lang", "ja");
    await expect(settingsPage.locator("h2")).toHaveText("設定");
    await pauseForVideo();

    // 刷新页面验证语言持久化
    await page.reload();
    await expect(html).toHaveAttribute("lang", "ja");
    await page.locator('button[aria-label="設定"]').click();
    await expect(page.locator('[data-ui="settings-page"] h2')).toHaveText("設定");

    // 恢复为 zh-CN
    await selectLanguage("zh-CN");
    await expect(html).toHaveAttribute("lang", "zh-CN");
    await holdEndFrame();
    expect(pageErrors).toEqual([]);
  });
});
