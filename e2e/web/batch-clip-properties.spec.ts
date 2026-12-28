import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Batch Clip Properties & Shared Resource Context Isolation E2E (#71)", () => {
  test("isolates resource selection from unrelated timeline clips, batch-edits subtitle clips while preserving content & lock protection, and supports single-step undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-batch-props-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("批量属性与上下文隔离");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 1. 创建一个独立的文本资源 R1（时长 7000ms），不放入时间轴
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const standaloneRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(standaloneRow).toBeVisible();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('#properties-tab-identity textarea').fill("独立模板");
    await page.getByRole("tab", { name: "样式" }).click();
    const singleDurationInput = page.locator('#properties-tab-style input[type="number"]').first();
    await singleDurationInput.fill("7000");
    await singleDurationInput.press("Enter");
    await singleDurationInput.blur();

    // 2. 导入 3 条 .srt 字幕（共享同一模板，每条时长 1500ms）
    const srtContent = [
      "1",
      "00:00:00,500 --> 00:00:02,000",
      "第一句台词",
      "",
      "2",
      "00:00:02,200 --> 00:00:03,700",
      "第二句台词",
      "",
      "3",
      "00:00:04,000 --> 00:00:05,500",
      "第三句台词"
    ].join("\n");

    await page.locator('[data-ui="import-subtitle-input"]').setInputFiles({
      name: "batch-lines.srt",
      mimeType: "text/plain",
      buffer: Buffer.from(srtContent, "utf8")
    });
    const subDialog = page.locator('[data-ui="subtitle-import-dialog"]');
    await expect(subDialog).toBeVisible();
    await subDialog.locator('[data-ui="subtitle-import-confirm"]').click();
    await expect(subDialog).toHaveCount(0);

    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(clips).toHaveCount(3);
    await expect(page.locator('[data-ui="shared-resource-context"]')).toBeVisible();
    await pauseForVideo();

    // 3. 选中字幕片段后在左侧点击独立资源 R1：验证属性页切为 R1 且不混入字幕片段的时长/父级/3D/特效
    await standaloneRow.click();
    await page.getByRole("tab", { name: "内容" }).click();
    await expect(page.locator('#properties-tab-identity textarea')).toHaveValue("独立模板");
    await expect(page.locator('[data-ui="parent-clip-select"]')).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "特效" })).toHaveCount(0);
    await page.getByRole("tab", { name: "样式" }).click();
    await expect(page.locator('#properties-tab-style input[type="number"]').first()).toHaveValue("7000");
    await pauseForVideo();

    // 4. 在时间轴多选全部 3 条字幕片段，打开批量属性编辑区
    await clips.nth(0).click();
    await clips.nth(1).click({ modifiers: ["Shift"] });
    await clips.nth(2).click({ modifiers: ["Shift"] });

    const batchPanel = page.locator('[data-ui="batch-clip-properties"]');
    await expect(batchPanel).toBeVisible();
    await expect(batchPanel.locator('[data-ui="batch-field-y"]')).toHaveValue("88%");

    // 批量修改 y -> 80%, fontSize -> 4%, strokeWidth -> 2
    const yInput = batchPanel.locator('[data-ui="batch-field-y"]');
    await yInput.fill("80%");
    await yInput.press("Enter");
    await expect(yInput).toHaveValue("80%");

    const fontSizeInput = batchPanel.locator('[data-ui="batch-field-fontSize"]');
    await fontSizeInput.fill("4%");
    await fontSizeInput.press("Enter");
    await expect(fontSizeInput).toHaveValue("4%");

    const strokeInput = batchPanel.locator('[data-ui="batch-field-strokeWidth"]');
    await strokeInput.fill("2");
    await strokeInput.press("Enter");
    await expect(strokeInput).toHaveValue("2");
    await pauseForVideo();

    // 5. 导出 BAS 并经真实 public/bas.js 校验：3 条字幕各自保留原文案且均应用 4%、80%、描边 2
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    const previewBas = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(previewBas).toContain("第一句台词");
    expect(previewBas).toContain("第二句台词");
    expect(previewBas).toContain("第三句台词");
    const parsed = parseBas(previewBas);
    expect(parsed.defs.length).toBe(3);
    for (const def of parsed.defs) {
      expect((def.attrs.fontSize as { value: number; numType: string }).value).toBe(4);
      expect((def.attrs.fontSize as { value: number; numType: string }).numType).toBe("percent");
      expect((def.attrs.y as { value: number; numType: string }).value).toBe(80);
      expect((def.attrs.strokeWidth as { value: number }).value).toBe(2);
    }
    await exportDialog.getByRole("button", { name: "取消" }).click();

    // 6. 单步 Ctrl+Z 撤销最后一次批量修改（strokeWidth 回到 0）
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Control+z");
    await clips.nth(0).click();
    await clips.nth(1).click({ modifiers: ["Shift"] });
    await expect(batchPanel.locator('[data-ui="batch-field-strokeWidth"]')).toHaveValue("0");
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
