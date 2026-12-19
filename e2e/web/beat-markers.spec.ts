import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut BPM Beat Marker Generator & Tap Tempo (#73) E2E", () => {
  test("measures BPM with Tap Tempo, generates beat markers while preserving manual markers, clears beats only, and supports single-step undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-beat-markers-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("节拍标记生成测试");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 添加一条文本弹幕到轨道（默认时长 5000ms）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    // 切到毫秒模式并跳转至 1000ms 手动放置一个标记点
    await page.locator('[data-ui="timebase-trigger"]').click();
    await page.locator('[data-ui="timebase-mode-milliseconds"]').click();
    const jumpInput = page.locator('[data-ui="timebase-jump-input"]');
    await jumpInput.fill("1000ms");
    await jumpInput.press("Enter");
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:01.000");

    await page.locator('[data-ui="timeline-marker-toggle"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);
    await pauseForVideo();

    // 打开 BPM 节拍标记生成器浮层：先测试 Tap 测速，再按 120 BPM、250ms 偏移、4250ms 结束生成 9 个节拍点
    await page.locator('[data-ui="timeline-beat-trigger"]').click();
    const beatPopover = page.locator('[data-ui="beat-markers-popover"]');
    await expect(beatPopover).toBeVisible();

    const tapButton = page.locator('[data-ui="beat-tap-button"]');
    const bpmInput = page.locator('[data-ui="beat-bpm-input"]');
    await tapButton.click();
    await page.waitForTimeout(350);
    await tapButton.click();
    await page.waitForTimeout(350);
    await tapButton.click();
    const tappedBpm = Number(await bpmInput.inputValue());
    expect(tappedBpm).toBeGreaterThanOrEqual(20);
    expect(tappedBpm).toBeLessThanOrEqual(300);

    await bpmInput.fill("120");
    await page.locator('[data-ui="beat-offset-input"]').fill("250");
    await page.locator('[data-ui="beat-end-input"]').fill("4250");
    await page.locator('[data-ui="beat-subdivision-1"]').click();
    await page.locator('[data-ui="beat-generate-submit"]').click();

    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(9);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);
    await expect(page.locator('[data-ui="timeline-marker-nav"]')).toContainText("10");
    await pauseForVideo();

    // 关闭浮层后测试 ] 跳转到首个拍点 250ms
    await page.keyboard.press("Escape");
    await expect(beatPopover).toHaveCount(0);

    await page.locator('[data-ui="timebase-trigger"]').click();
    await page.locator('[data-ui="timebase-jump-input"]').fill("0ms");
    await page.locator('[data-ui="timebase-jump-input"]').press("Enter");
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00.000");

    await page.getByText("轨道列表").click();
    await page.keyboard.press("BracketRight");
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00.250");

    // 单步 Ctrl/Cmd+Z 撤销：整批 9 个节拍标记一次性回滚，手动标记仍保留
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);
    await pauseForVideo();

    // 重新生成后验证「仅清除节拍」按钮保留手动标记
    await page.locator('[data-ui="timeline-beat-trigger"]').click();
    await expect(beatPopover).toBeVisible();
    await page.locator('[data-ui="beat-generate-submit"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(9);

    await page.locator('[data-ui="beat-clear-submit"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
