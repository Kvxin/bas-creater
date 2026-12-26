import { expect, test, type Page } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

const createFreshProject = async (page: Page, workspaceName: string, projectName: string) => {
  await installWebDirectoryPickerBridge(page, workspaceName);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await page.getByRole("button", { name: "选择文件夹" }).click();
  await expect(page.getByText(workspaceName)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editorShell = page.locator('[data-ui="editor-shell"]');
  await expect(editorShell).toBeVisible();
  return editorShell;
};

const primaryUndoShortcut = process.platform === "darwin" ? "Meta+z" : "Control+z";
const primaryRedoShortcut = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

test.describe("Project Canvas Resolution Persistence & Undo/Redo (#113)", () => {
  test("persists preset and custom canvas resolution across reload/.basproj and supports undo/redo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    const workspace = `e2e-project-canvas-${Date.now()}`;
    const projectName = "工程画布分辨率持久化";
    const editorShell = await createFreshProject(page, workspace, projectName);

    const danmakuStage = page.locator("#danmaku");
    const resolutionTrigger = page.locator('[data-ui="preview-resolution-trigger"]');

    await expect(resolutionTrigger).toContainText("800×450");
    await expect(danmakuStage).toHaveCSS("width", "800px");
    await expect(danmakuStage).toHaveCSS("height", "450px");

    // 添加一条文本弹幕用于验证切换分辨率后舞台同步重编译
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row = page.locator('[data-ui="resources-list"] .resource-item').first();
    await row.hover();
    await row.locator('button[aria-label="添加到新轨道"]').click();
    await expect(danmakuStage.locator(".bas-danmaku-item")).toHaveCount(1);
    await pauseForVideo();

    // 1. 切换预设分辨率 1920×1080
    await resolutionTrigger.click();
    await page.getByRole("button", { name: /1920×1080/ }).click();
    await expect(resolutionTrigger).toContainText("1920×1080");
    await expect(danmakuStage).toHaveCSS("width", "1920px");
    await expect(danmakuStage).toHaveCSS("height", "1080px");
    await expect(danmakuStage.locator(".bas-danmaku-item")).toHaveCount(1);
    await pauseForVideo();

    // 2. 应用自定义分辨率 1280×720
    await resolutionTrigger.click();
    await page.locator('[data-ui="preview-resolution-width"]').fill("1280");
    await page.locator('[data-ui="preview-resolution-height"]').fill("720");
    await page.locator('[data-ui="preview-resolution-apply"]').click();
    await expect(resolutionTrigger).toContainText("1280×720");
    await expect(danmakuStage).toHaveCSS("width", "1280px");
    await expect(danmakuStage).toHaveCSS("height", "720px");
    await pauseForVideo();

    // 3. 撤销 / 重做分辨率变更
    await page.keyboard.press(primaryUndoShortcut);
    await expect(resolutionTrigger).toContainText("1920×1080");
    await expect(danmakuStage).toHaveCSS("width", "1920px");
    await expect(danmakuStage).toHaveCSS("height", "1080px");

    await page.keyboard.press(primaryRedoShortcut);
    await expect(resolutionTrigger).toContainText("1280×720");
    await expect(danmakuStage).toHaveCSS("width", "1280px");
    await expect(danmakuStage).toHaveCSS("height", "720px");
    await pauseForVideo();

    // 4. 切到竖屏 1080×1920，返回列表刷盘并校验 .basproj 中的 canvas
    await resolutionTrigger.click();
    await page.getByRole("button", { name: /1080×1920/ }).click();
    await expect(resolutionTrigger).toContainText("1080×1920");
    await expect(danmakuStage).toHaveCSS("width", "1080px");
    await expect(danmakuStage).toHaveCSS("height", "1920px");

    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    const persistedCanvas = await page.evaluate(async (dirName: string) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName);
      for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (handle.kind === "file" && name.endsWith(".basproj")) {
          const text = await (await (handle as FileSystemFileHandle).getFile()).text();
          const data = JSON.parse(text) as { canvas?: { width: number; height: number } };
          return data.canvas;
        }
      }
      return undefined;
    }, workspace);
    expect(persistedCanvas).toEqual({ width: 1080, height: 1920 });

    // 5. 刷新页面并重开工程，验证画布尺寸、自适应缩放与弹幕渲染同步恢复
    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();

    await expect(resolutionTrigger).toContainText("1080×1920");
    await expect(danmakuStage).toHaveCSS("width", "1080px");
    await expect(danmakuStage).toHaveCSS("height", "1920px");
    await expect(danmakuStage.locator(".bas-danmaku-item")).toHaveCount(1);

    const stageBox = (await danmakuStage.boundingBox())!;
    const viewportBox = (await page.locator(".preview-viewport").boundingBox())!;
    expect(stageBox.width).toBeLessThanOrEqual(viewportBox.width);
    expect(stageBox.height).toBeLessThanOrEqual(viewportBox.height);

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
