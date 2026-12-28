import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Scoped BAS Export E2E (#84)", () => {
  test("exports full project by default, supports selection/currentGroup scopes and rebase-to-0s toggle without mutating source clips", async ({
    page,
    context
  }, testInfo) => {
    test.setTimeout(120_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    const workspaceName = `e2e-scoped-export-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);
    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("局部 BAS 导出测试");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 1. 添加两条文本弹幕到不同轨道，并修改文案区分导出产物
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const firstRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await firstRow.hover();
    await firstRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    const contentInput = page.locator("#properties-tab-identity textarea").first();
    await contentInput.fill("OuterScope");
    await contentInput.blur();

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const secondRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await secondRow.hover();
    await secondRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    const secondContentInput = page.locator("#properties-tab-identity textarea").first();
    await secondContentInput.fill("InnerTarget");
    await secondContentInput.blur();

    // 2. 将第二条片段拖到约 7.5s 处，和第一条片段之间留下可验证的空档。
    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]');
    await expect(clips).toHaveCount(2);
    const secondClip = clips.nth(1);
    const boxBefore = await secondClip.boundingBox();
    expect(boxBefore).toBeTruthy();
    await page.mouse.move(boxBefore!.x + boxBefore!.width / 2, boxBefore!.y + boxBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(boxBefore!.x + boxBefore!.width / 2 + 750, boxBefore!.y + boxBefore!.height / 2, {
      steps: 6
    });
    await page.mouse.up();
    const boxAfterDrag = await secondClip.boundingBox();
    expect(boxAfterDrag!.x - boxBefore!.x).toBeGreaterThan(200);
    await pauseForVideo();

    // 3. 在选中第二条片段的状态下打开导出弹窗：默认仍为「完整工程」
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    await expect(exportDialog.locator('[data-ui="bas-export-scope"]')).toContainText("完整工程");
    await expect(exportDialog.locator('[data-ui="bas-export-rebase-zero"]')).toHaveCount(0);
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("2 个对象");
    const fullPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(fullPreview).toContain("OuterScope");
    expect(fullPreview).toContain("InnerTarget");
    expect(() => parseBas(fullPreview)).not.toThrow();

    // 开启 compact 输出，验证短名、单行 def、字符节省统计与真实解析。
    const compactSwitch = exportDialog.locator('[data-ui="bas-export-compact"]');
    await compactSwitch.click();
    await expect(compactSwitch).toHaveAttribute("aria-checked", "true");
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("已精简");
    const compactPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(compactPreview.length).toBeLessThan(fullPreview.length);
    expect(compactPreview.split("\n").filter((line) => line.startsWith("def ")).every((line) => line.endsWith("}"))).toBe(true);
    expect(() => parseBas(compactPreview)).not.toThrow();
    await compactSwitch.click();
    await expect(compactSwitch).toHaveAttribute("aria-checked", "false");

    // 4. 使用现有工作区导出窗口，验证跨边界片段裁剪、In 归零和取消归零。
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setWorkArea(1000, 2000);
    });
    await exportDialog.locator('[data-ui="bas-export-scope"]').click();
    await page.getByRole("option", { name: /工作区/ }).click();
    await expect(exportDialog.locator('[data-ui="bas-export-rebase-zero"]')).toHaveAttribute("aria-checked", "true");
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("1 个对象");
    const workAreaPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(workAreaPreview).toContain("OuterScope");
    expect(workAreaPreview).not.toContain("InnerTarget");
    expect(workAreaPreview).toMatch(/duration = 1s/);
    expect(workAreaPreview).not.toMatch(/set obj_[^\n]+\{\} 1s/);
    expect(() => parseBas(workAreaPreview)).not.toThrow();

    // A work area containing only a gap must show an explicit empty state and
    // keep both export actions unavailable.
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setWorkArea(5500, 6500);
    });
    await expect(exportDialog.locator('[data-ui="bas-export-empty"]')).toBeVisible();
    await expect(exportDialog.locator('[data-ui="bas-export-empty"]')).toContainText("当前导出范围内没有可见弹幕片段");
    await expect(exportDialog.locator('[data-ui="bas-export-save"]')).toBeDisabled();
    await expect(exportDialog.locator('[data-ui="bas-export-copy"]')).toBeDisabled();

    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setWorkArea(1000, 2000);
    });
    await expect(exportDialog.locator('[data-ui="bas-export-preview"]')).toBeVisible();

    await exportDialog.locator('[data-ui="bas-export-rebase-zero"]').click();
    const workAreaKeptPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(workAreaKeptPreview).toMatch(/set obj_[^\n]+\{\} 1s/);
    expect(() => parseBas(workAreaKeptPreview)).not.toThrow();
    await exportDialog.locator('[data-ui="bas-export-rebase-zero"]').click();

    // 5. 切换到「选中片段 (1)」并验证默认归零（无前导 set {} 等待）与取消归零（保留等待）
    await exportDialog.locator('[data-ui="bas-export-scope"]').click();
    await page.getByRole("option", { name: /选中片段 \(1\)/ }).click();
    const rebaseSwitch = exportDialog.locator('[data-ui="bas-export-rebase-zero"]');
    await expect(rebaseSwitch).toBeVisible();
    await expect(rebaseSwitch).toHaveAttribute("aria-checked", "true");
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("1 个对象");
    const rebasedSelPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(rebasedSelPreview).toContain("InnerTarget");
    expect(rebasedSelPreview).not.toContain("OuterScope");
    expect(rebasedSelPreview).not.toMatch(/set obj_[^\n]+\{\} \d+(?:\.\d+)?s/);
    expect(() => parseBas(rebasedSelPreview)).not.toThrow();
    await pauseForVideo();

    await rebaseSwitch.click();
    await expect(rebaseSwitch).toHaveAttribute("aria-checked", "false");
    const keptSelPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(keptSelPreview).toMatch(/set obj_[^\n]+\{\} \d+(?:\.\d+)?s/);
    expect(() => parseBas(keptSelPreview)).not.toThrow();
    await exportDialog.getByRole("button", { name: "取消" }).click();

    // 验证原片段在时间轴上的位置丝毫未变
    const boxAfterClose = await secondClip.boundingBox();
    expect(Math.abs(boxAfterClose!.x - boxAfterDrag!.x)).toBeLessThan(2);

    // 5. 将第二条片段成组并进入分组，验证「当前分组」导出 + 归零 + 一键复制
    await secondClip.click({ button: "right" });
    await page.getByText("创建分组", { exact: true }).click();
    const groupClip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]').first();
    await expect(groupClip).toBeVisible();
    await groupClip.dblclick();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    await expect(exportDialog).toBeVisible();
    await exportDialog.locator('[data-ui="bas-export-scope"]').click();
    await page.getByRole("option", { name: "当前分组" }).click();
    await expect(rebaseSwitch).toHaveAttribute("aria-checked", "true");
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("1 个对象");
    const groupRebasedPreview = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(groupRebasedPreview).toContain("InnerTarget");
    expect(groupRebasedPreview).not.toContain("OuterScope");
    expect(groupRebasedPreview).not.toMatch(/set obj_[^\n]+\{\} \d+(?:\.\d+)?s/);
    expect(() => parseBas(groupRebasedPreview)).not.toThrow();

    await exportDialog.locator('[data-ui="bas-export-copy"]').click();
    await expect(exportDialog.locator('[data-ui="bas-export-copy"]')).toContainText("已复制");
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText.replace(/\r\n/g, "\n")).toBe(groupRebasedPreview);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
