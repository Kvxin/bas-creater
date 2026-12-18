import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut Editable Timecode Jump (#42) E2E", () => {
  test("jumps via preview inline timecode and timeline timebase popover across frames and milliseconds modes", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-timecode-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("时间码跳转测试");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 添加文本弹幕并将其时长设为 120000ms（2 分钟），便于覆盖分秒帧、复合时长与边界钳制
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.getByRole("tab", { name: "样式" }).click();
    const durationInput = page.locator('#properties-tab-style input[type="number"]').first();
    await durationInput.fill("120000");
    await durationInput.press("Enter");
    await durationInput.blur();

    const previewTimeBtn = page.locator('[data-ui="preview-timecode-mode"]');
    const previewTimeEditBtn = page.locator('[data-ui="preview-timecode-edit"]');
    const previewTimeInput = page.locator('[data-ui="preview-timecode-input"]');
    const timebaseTrigger = page.locator('[data-ui="timebase-trigger"]');

    await expect(previewTimeBtn).toHaveText("00:00:00:00");
    await expect(timebaseTrigger).toContainText("00:00:00");

    // 1. 保留单击切换 frames <-> milliseconds 模式行为
    await previewTimeBtn.click();
    await expect(previewTimeBtn).toHaveText("00:00:00.000");
    await expect(timebaseTrigger).toContainText("00:00.000");
    await previewTimeBtn.click();
    await expect(previewTimeBtn).toHaveText("00:00:00:00");
    await expect(timebaseTrigger).toContainText("00:00:00");
    await pauseForVideo();

    // 2. 点击紧凑编辑按钮（以及双击时间码）进入原位输入态，输入含空格的 "1m 30s" 与方向键时不触发全局播放/步帧
    await previewTimeEditBtn.click();
    await expect(previewTimeInput).toBeVisible();
    await expect(previewTimeInput).toHaveValue("00:00:00:00");
    await previewTimeInput.fill("");
    await previewTimeInput.type("1m 30s");
    await previewTimeInput.press("ArrowLeft");
    await previewTimeInput.press("ArrowRight");
    await expect(previewTimeInput).toHaveValue("1m 30s");
    await previewTimeInput.press("Enter");
    await expect(previewTimeInput).toHaveCount(0);
    await expect(previewTimeBtn).toHaveText("00:01:30:00");
    await expect(timebaseTrigger).toContainText("01:30:00");
    await pauseForVideo();

    // 3. Esc 取消与失焦非法输入均回退到原时间码（同时覆盖 dblclick 入口）
    await previewTimeBtn.dispatchEvent("dblclick");
    await expect(previewTimeInput).toBeVisible();
    await previewTimeInput.fill("00:02:15");
    await previewTimeInput.press("Escape");
    await expect(previewTimeBtn).toHaveText("00:01:30:00");

    await previewTimeEditBtn.click();
    await previewTimeInput.fill("invalid-tc");
    await previewTimeInput.blur();
    await expect(previewTimeBtn).toHaveText("00:01:30:00");

    // 4. frames (30fps) 下输入 00:02:15 -> 2500ms，越界输入 99:99:00 -> 钳制到 02:00:00
    await previewTimeEditBtn.click();
    await previewTimeInput.fill("00:02:15");
    await previewTimeInput.press("Enter");
    await expect(previewTimeBtn).toHaveText("00:00:02:15");
    await expect(timebaseTrigger).toContainText("00:02:15");

    await previewTimeEditBtn.click();
    await previewTimeInput.fill("99:99:00");
    await previewTimeInput.press("Enter");
    await expect(previewTimeBtn).toHaveText("00:02:00:00");
    await expect(timebaseTrigger).toContainText("02:00:00");
    await pauseForVideo();

    // 5. 时间轴工具栏 timebase-popover 跳转：frames 下输入 45.5s -> 00:00:45:15
    await timebaseTrigger.click();
    const popover = page.locator('[data-ui="timebase-popover"]');
    const jumpInput = page.locator('[data-ui="timebase-jump-input"]');
    await expect(popover).toBeVisible();
    await expect(jumpInput).toHaveValue("02:00:00");
    await jumpInput.fill("45.5s");
    await page.locator('[data-ui="timebase-jump-submit"]').click();
    await expect(popover).toHaveCount(0);
    await expect(previewTimeBtn).toHaveText("00:00:45:15");
    await expect(timebaseTrigger).toContainText("00:45:15");

    // 6. 切换至 milliseconds 模式并通过 timebase-popover 跳转到 00:02.500，再测 Esc 取消
    await timebaseTrigger.click();
    await page.locator('[data-ui="timebase-mode-milliseconds"]').click();
    await expect(jumpInput).toHaveValue("00:45.500");
    await jumpInput.fill("00:02.500");
    await jumpInput.press("Enter");
    await expect(popover).toHaveCount(0);
    await expect(previewTimeBtn).toHaveText("00:00:02.500");
    await expect(timebaseTrigger).toContainText("00:02.500");

    await timebaseTrigger.click();
    await jumpInput.fill("bad-input");
    await jumpInput.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(previewTimeBtn).toHaveText("00:00:02.500");
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
