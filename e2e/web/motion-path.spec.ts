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

  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
};

test.describe("Canvas Motion Path Visualization & Waypoint Manipulation (#99)", () => {
  test("renders eased & stepped motion paths, seeks on waypoint click, drags non-current waypoints with Shift/Escape/Undo, and blocks drag when locked", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-motion-path-${Date.now()}`, "运动轨迹直接操控");

    // 1. 添加文本弹幕上轨并打开动画页签
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "动画" }).click();

    const xInput = page.locator('[data-kf-input="x"]');
    const yInput = page.locator('[data-kf-input="y"]');

    // 设置基态帧位置为 (15%, 50%)
    await xInput.fill("15%");
    await xInput.press("Enter");
    await yInput.fill("50%");
    await yInput.press("Enter");
    await yInput.blur();

    // 2. 添加第 2 个关键帧（1000ms）：(45%, 20%) + ease-out
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    await xInput.fill("45%");
    await xInput.press("Enter");
    await yInput.fill("20%");
    await yInput.press("Enter");
    await yInput.blur();

    await page.locator('[data-ui="keyframe-easing-select"]').click();
    await page.getByRole("option", { name: /ease-out/ }).click();

    // 3. 添加第 3 个关键帧（2000ms）：(80%, 70%) + steps(4, end)
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    await xInput.fill("80%");
    await xInput.press("Enter");
    await yInput.fill("70%");
    await yInput.press("Enter");
    await yInput.blur();

    await page.locator('[data-ui="keyframe-easing-select"]').click();
    await page.getByRole("option", { name: /阶梯 \(steps\)/ }).click();

    // 验证画布叠加层渲染运动轨迹、速度点、阶梯跳跃断线与 3 个关键帧路点
    const motionOverlay = page.locator('[data-ui="motion-path-overlay"]');
    const waypoints = page.locator('[data-ui="motion-path-waypoint"]');
    await expect(motionOverlay).toBeVisible();
    await expect(waypoints).toHaveCount(3);
    await expect(page.locator('[data-ui="motion-path-line"]')).toHaveCount(1);
    expect(await page.locator('[data-ui="motion-path-speed-dot"]').count()).toBeGreaterThan(3);
    await expect(page.locator('[data-ui="motion-path-step-jump"]')).toHaveCount(4);
    await expect(page.locator('[data-ui="motion-path-step-marker"]')).toHaveCount(3);
    await pauseForVideo();

    // 4. 先单击第 3 个路点跳转到 00:00:02:00，再单击第 1 个路点（基态帧）跳回 00:00:00:00
    const timecodeBtn = page.locator('[data-ui="preview-timecode-mode"]');
    await waypoints.nth(2).click();
    await expect(timecodeBtn).toHaveText("00:00:02:00");
    await expect(waypoints.nth(2)).toHaveAttribute("data-waypoint-active", "true");
    await waypoints.nth(0).click();
    await expect(timecodeBtn).toHaveText("00:00:00:00");
    await expect(waypoints.nth(0)).toHaveAttribute("data-waypoint-active", "true");
    await pauseForVideo();

    // 5. 拖拽第 2 个路点后按 Escape 取消：验证坐标保持原值 45% / 20%
    const wp2Before = (await waypoints.nth(1).boundingBox())!;
    const wp2CenterX = wp2Before.x + wp2Before.width / 2;
    const wp2CenterY = wp2Before.y + wp2Before.height / 2;
    await page.mouse.move(wp2CenterX, wp2CenterY);
    await page.mouse.down();
    await page.mouse.move(wp2CenterX + 40, wp2CenterY + 30, { steps: 6 });
    await page.keyboard.press("Escape");
    await page.mouse.up();

    await waypoints.nth(1).click();
    await expect(timecodeBtn).toHaveText("00:00:01:00");
    await expect(xInput).toHaveValue("45%");
    await expect(yInput).toHaveValue("20%");

    // 6. 回到第 1 帧，按住 Shift 水平拖拽非当前帧（第 3 个路点），验证提交后仅更新 X、Y 不变且元素在新时刻对齐
    await waypoints.nth(0).click();
    await expect(timecodeBtn).toHaveText("00:00:00:00");

    const wp3Before = (await waypoints.nth(2).boundingBox())!;
    const wp3StartX = wp3Before.x + wp3Before.width / 2;
    const wp3StartY = wp3Before.y + wp3Before.height / 2;

    await page.keyboard.down("Shift");
    await page.mouse.move(wp3StartX, wp3StartY);
    await page.mouse.down();
    await page.mouse.move(wp3StartX - 60, wp3StartY + 14, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await pauseForVideo();

    const wp3After = (await waypoints.nth(2).boundingBox())!;
    expect(wp3After.x).toBeLessThan(wp3Before.x - 20);
    expect(Math.abs(wp3After.y - wp3Before.y)).toBeLessThan(2);

    // 单击第 3 个路点跳转至 2s：验证关键帧输入已更新且预览元素位于新路点附近
    await waypoints.nth(2).click();
    await expect(timecodeBtn).toHaveText("00:00:02:00");
    const updatedXVal = await xInput.inputValue();
    expect(updatedXVal).not.toBe("80%");
    await expect(yInput).toHaveValue("70%");

    const targetBox = (await page.locator(".transform-target").first().boundingBox())!;
    const wp3AtEnd = (await waypoints.nth(2).boundingBox())!;
    expect(Math.abs(targetBox.x - (wp3AtEnd.x + wp3AtEnd.width / 2))).toBeLessThan(8);
    await pauseForVideo();

    // 7. 单步 Ctrl+Z 撤销恢复第 3 个路点回 80%
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 10, y: 10 } });
    await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first().click();
    await page.keyboard.press("Control+z");
    const wp3Restored = (await waypoints.nth(2).boundingBox())!;
    expect(Math.abs(wp3Restored.x - wp3Before.x)).toBeLessThan(2);
    await page.locator('[data-keyframe-row]').nth(2).click();
    await expect(xInput).toHaveValue("80%");
    await expect(yInput).toHaveValue("70%");
    await pauseForVideo();

    // 8. 锁定轨道后仍可单击路点跳转播放头，但拖拽被拦截
    const trackHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').last();
    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(motionOverlay).toBeVisible();

    await waypoints.nth(0).click();
    await expect(timecodeBtn).toHaveText("00:00:00:00");

    const lockedWp3Before = (await waypoints.nth(2).boundingBox())!;
    const lockedStartX = lockedWp3Before.x + lockedWp3Before.width / 2;
    const lockedStartY = lockedWp3Before.y + lockedWp3Before.height / 2;
    await page.mouse.move(lockedStartX, lockedStartY);
    await page.mouse.down();
    await page.mouse.move(lockedStartX - 50, lockedStartY - 30, { steps: 6 });
    await page.mouse.up();

    await waypoints.nth(2).click();
    await expect(xInput).toHaveValue("80%");
    await expect(yInput).toHaveValue("70%");
    await holdEndFrame();

    expect(pageErrors, `Unexpected page errors: ${pageErrors.map((e) => e.message).join("; ")}`).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
