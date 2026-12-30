import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Batch Effect Attachment E2E (#66)", () => {
  test("attaches independent effect instances to multi-selected subtitle clips, skips locked tracks, exports valid BAS, and undoes in one step", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-batch-fx-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("批量挂载特效演示");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 1. 导入含 1s 与 3s 两条共用模板字幕的 .srt
    const srtContent = [
      "1",
      "00:00:00,000 --> 00:00:01,000",
      "First 1s Cue",
      "",
      "2",
      "00:00:01,500 --> 00:00:04,500",
      "Second 3s Cue",
      ""
    ].join("\r\n");

    await page.locator('[data-ui="import-subtitle-input"]').setInputFiles({
      name: "cues.srt",
      mimeType: "application/x-subrip",
      buffer: Buffer.from(srtContent, "utf8")
    });

    const subDialog = page.locator('[data-ui="subtitle-import-dialog"]');
    await expect(subDialog).toBeVisible();
    await subDialog.locator('[data-ui="subtitle-import-confirm"]').click();
    await expect(subDialog).toHaveCount(0);

    // 2. 添加一条独立弹幕到新轨道并锁定该轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').last();
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();

    const lockedTrackHeader = page.locator("[data-track-header-id]:not([data-sub-track-kind])").last();
    await lockedTrackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(lockedTrackHeader).toHaveAttribute("data-track-locked", "true");

    // 3. 多选两条字幕片段 + 锁定轨道上的片段
    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(clips).toHaveCount(3);
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    await clips.nth(0).click();
    await clips.nth(1).click({ modifiers: [modKey] });
    await clips.nth(2).click({ modifiers: [modKey] });

    await expect(page.locator('[data-ui="properties-panel"]')).toContainText("已选择 3 个片段");

    // 4. 切换到特效库：状态栏只统计 2 个可编辑弹幕；点击批量挂载 core.fade-in-out
    await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
    const effectsLib = page.locator('[data-ui="effects-library"]');
    await expect(effectsLib.getByRole("status").filter({ hasText: "已选弹幕 · 2 个" })).toBeVisible();

    const fadeInOutCard = effectsLib.locator('[data-effect-plugin="core.fade-in-out"]');
    await expect(fadeInOutCard).toBeVisible();
    await fadeInOutCard.hover();
    await fadeInOutCard.locator('[data-attach-effect="core.fade-in-out"]').click();
    await pauseForVideo();

    // 多选态保持不变
    await expect(page.locator('[data-ui="properties-panel"]')).toContainText("已选择 3 个片段");

    // 5. 分别选中两条字幕查看独立实例区间（1000ms 与 3000ms），锁定片段未挂载
    await clips.nth(0).click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    const fx0 = page.locator("#properties-tab-effects [data-effect-instance]");
    await expect(fx0).toHaveCount(1);
    await expect(fx0.getByLabel("时长 (ms)")).toHaveValue("1000");

    await clips.nth(1).click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    const fx1 = page.locator("#properties-tab-effects [data-effect-instance]");
    await expect(fx1).toHaveCount(1);
    await expect(fx1.getByLabel("时长 (ms)")).toHaveValue("3000");

    await clips.nth(2).click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    await expect(page.locator("#properties-tab-effects [data-effect-instance]")).toHaveCount(0);

    // 6. 验证 BAS 导出能通过真实 public/bas.js 解析
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const basCode = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(parseBas(basCode).defs.length).toBe(3);
    await page.keyboard.press("Escape");
    await expect(exportDialog).toHaveCount(0);

    // 7. 单步 Ctrl/Cmd+Z 同时撤回两条字幕的批量挂载
    await page.keyboard.press(`${modKey}+KeyZ`);

    await clips.nth(0).click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    await expect(page.locator("#properties-tab-effects [data-effect-instance]")).toHaveCount(0);

    await clips.nth(1).click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    await expect(page.locator("#properties-tab-effects [data-effect-instance]")).toHaveCount(0);

    // 8. 批量时序编排（#66 Phase 2）：重选全部 3 个片段 -> 统一时长 1200ms -> 错帧顺排 200ms -> 对齐播放头
    await clips.nth(0).click();
    await clips.nth(1).click({ modifiers: [modKey] });
    await clips.nth(2).click({ modifiers: [modKey] });
    await expect(page.locator('[data-ui="batch-timing-controls"]')).toBeVisible();

    await page.locator('[data-ui="batch-equal-duration-input"]').fill("1200");
    await page.locator('[data-ui="batch-equal-duration-apply"]').click();

    await page.locator('[data-ui="batch-stagger-step-input"]').fill("200");
    await page.locator('[data-ui="batch-stagger-apply"]').click();

    const clip0LeftAfterStagger = await clips.nth(0).evaluate((el) => Number.parseFloat(getComputedStyle(el).left || "0"));
    const clip1LeftAfterStagger = await clips.nth(1).evaluate((el) => Number.parseFloat(getComputedStyle(el).left || "0"));
    expect(clip1LeftAfterStagger).toBeGreaterThan(clip0LeftAfterStagger);

    // 对齐起点到播放头后，两条未锁定字幕起点一致
    await page.locator('[data-ui="batch-align-playhead"]').click();
    const clip0LeftAfterAlign = await clips.nth(0).evaluate((el) => Number.parseFloat(getComputedStyle(el).left || "0"));
    const clip1LeftAfterAlign = await clips.nth(1).evaluate((el) => Number.parseFloat(getComputedStyle(el).left || "0"));
    expect(Math.abs(clip0LeftAfterAlign - clip1LeftAfterAlign)).toBeLessThan(0.5);

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
