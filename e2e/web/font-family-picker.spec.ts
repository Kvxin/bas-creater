import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut font family workflow E2E (#146)", () => {
  test("selects presets, normalizes custom stacks, protects locked clips, and exports clean BAS", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-font-family-${Date.now()}`;
    await page.addInitScript(() => {
      (window as Window & { queryLocalFonts?: () => Promise<never> }).queryLocalFonts = async () => {
        throw new Error("Local font permission denied");
      };
    });
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", error => pageErrors.push(error));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill(`字体选择器验收-${workspaceName}`);
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    const addTextClip = async () => {
      await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
      const row = page.locator('[data-ui="resources-list"] .resource-item').last();
      await row.hover();
      await row.locator('button[aria-label="添加到新轨道"]').click();
    };

    await addTextClip();
    await addTextClip();
    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]');
    await expect(clips).toHaveCount(2);

    await clips.first().click();
    await page.getByRole("tab", { name: "样式" }).click();
    const picker = page.locator('[data-ui="style-field-fontFamily"]');
    await picker.click();
    const popover = page.locator('[data-ui="font-family-picker-popover"]');
    await expect(popover).toBeVisible();
    await expect(popover.getByText("微软雅黑", { exact: true })).toBeVisible();
    await popover.getByText("微软雅黑", { exact: true }).click();
    await expect(picker).toContainText("Microsoft YaHei");

    await picker.click();
    const search = popover.locator('[data-ui="font-family-picker-search"]');
    await search.fill("PingFang SC, Microsoft YaHei");
    await search.press("Enter");
    await expect(picker).toContainText("PingFang SC,Microsoft YaHei");

    await picker.click();
    await expect(popover.getByText("加载本机字体", { exact: true })).toBeVisible();
    await popover.getByText("加载本机字体", { exact: true }).click();
    await expect(popover).toBeVisible();
    await expect(popover.locator('[data-ui="font-family-picker-local-error"]')).toHaveText("读取本机字体失败，请稍后重试");

    await clips.nth(1).click({ modifiers: ["Shift"] });
    const batchPanel = page.locator('[data-ui="batch-clip-properties"]');
    await expect(batchPanel).toBeVisible();
    const batchPicker = batchPanel.locator('[data-ui="batch-field-fontFamily"]');
    await batchPicker.click();
    await expect(page.locator('[data-ui="font-family-picker-popover"]')).toBeVisible();
    await page.locator('[data-ui="font-family-picker-popover"]').getByText("Impact 标题", { exact: true }).click();
    await expect(batchPicker).toContainText("Impact,Arial Black");

    await clips.first().click();
    const trackHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').nth(1);
    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await page.getByRole("tab", { name: "样式" }).click();
    await expect(page.locator('[data-ui="style-field-fontFamily"]')).toBeDisabled();

    await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const code = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(code).toContain('fontFamily = "Impact,Arial Black"');
    expect(code).not.toContain('fontFamily = "Impact, Arial Black"');
    expect(parseBas(code).defs).toHaveLength(2);
    await exportDialog.getByRole("button", { name: "取消" }).click();
    await pauseForVideo();
    await holdEndFrame();

    expect(pageErrors, "字体选择器流程不应产生未捕获异常").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
