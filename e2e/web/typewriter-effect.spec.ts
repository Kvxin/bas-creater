import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Typewriter Effect Plugin E2E (#88)", () => {
  test("drags typewriter effect from Effects library onto timeline clip, edits span and params, preserves full source text, and exports valid BAS", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-typewriter-fx-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("打字机特效演示");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 2. 添加文本弹幕、设置含 Emoji 文案并加入时间轴轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    const clip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first();
    await expect(clip).toBeVisible();
    await clip.click();

    // 在基本属性栏设置完整源文案，并确认右侧动画页签中不再直接暴露打字机设置面板
    const identityContent = page.locator("#properties-tab-identity textarea").first();
    await expect(identityContent).toBeVisible();
    await identityContent.fill("你好👋BAS");

    await page.locator('[data-ui="properties-panel"] [role="tab"][aria-controls="properties-tab-animation"]').click();
    await expect(page.locator('[data-ui="animation-typewriter-toggle"]')).toHaveCount(0);

    // 3. 打开左侧「特效」库，校验打字机卡片静态预览文本，并直接拖拽到时间轴片段上
    await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
    const typewriterCard = page.locator('[data-effect-plugin="core.typewriter"]');
    await expect(typewriterCard).toBeVisible();
    await expect(typewriterCard.locator('[data-ui="effect-preview-stage"]')).toContainText("逐字_");
    await pauseForVideo();

    await typewriterCard.dragTo(clip);
    await pauseForVideo();

    // 拖拽后自动挂载并切到片段「特效」页签
    const effectItem = page.locator("#properties-tab-effects [data-effect-instance]");
    await expect(effectItem).toHaveCount(1);
    await expect(effectItem).toContainText("打字机");

    // 4. 修改打字机特效参数（光标 "_" 与占比 100%），失焦后即时生效
    await effectItem.locator('[data-effect-param="percent"]').fill("100");
    await effectItem.locator('[data-effect-param="cursor"]').fill("_");
    await effectItem.locator('[data-effect-param="cursor"]').blur();
    await pauseForVideo();

    // 切回「基本」页签确认显示完整源文案（而非 t=0 截断帧 "_"）
    await page.locator('[data-ui="properties-panel"] [role="tab"][aria-controls="properties-tab-identity"]').click();
    await expect(page.locator("#properties-tab-identity textarea").first()).toHaveValue("你好👋BAS");

    // 5. 按 E 打开时间轴特效通道，直接拖拽右边缘手柄缩短打字机区间
    await clip.click();
    await page.keyboard.press("KeyE");
    const effectsLane = page.locator('[data-timeline-channel="effects"]');
    await expect(effectsLane).toBeVisible();
    const effectBar = effectsLane.locator("[data-effect-channel-span]").first();
    await expect(effectBar).toBeVisible();
    const beforeBox = await effectBar.boundingBox();
    expect(beforeBox).toBeTruthy();

    const rightHandle = effectBar.locator('[data-effect-handle="right"]');
    const handleBox = await rightHandle.boundingBox();
    expect(handleBox).toBeTruthy();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2 - 120, handleBox!.y + handleBox!.height / 2, {
      steps: 5
    });
    await page.mouse.up();
    const afterBox = await effectBar.boundingBox();
    expect(afterBox).toBeTruthy();
    expect(afterBox!.width).toBeLessThan(beforeBox!.width - 20);
    await pauseForVideo();

    // 6. 导出 BAS 并用真实 public/bas.js 解析校验零空串与完整打字序列
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.getByRole("dialog");
    await exportDialog.locator("#export-file-name").fill("typewriter-effect-check");
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "导出文件", exact: true }).click();
    const download = await downloadPromise;
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const exportedBas = fs.readFileSync(downloadedPath!, "utf8");
    expect(exportedBas).toContain('content = "_"');
    expect(exportedBas).toContain('content = "你好👋BAS"');
    expect(exportedBas).not.toContain('content = ""');
    expect(parseBas(exportedBas).defs.length).toBe(1);
    await page.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();

    // 7. 锁定轨道后禁止再拖拽添加特效，解锁后可正常移除
    const trackHeader = page.locator("[data-track-header-id]:not([data-sub-track-kind])").last();
    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await typewriterCard.dragTo(clip);
    await page.locator('[data-ui="properties-panel"] [role="tab"][aria-controls="properties-tab-effects"]').click();
    await expect(effectItem).toHaveCount(1);

    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await effectItem.locator('button[title="移除特效"]').click();
    await expect(effectItem).toHaveCount(0);
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
