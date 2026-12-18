import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut Timeline Track & Sub-Track Lock E2E (#47)", () => {
  test("locks/unlocks tracks & sub-tracks via header button and context menu, allows seeking keyframes while blocking edits, and persists across reload", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-track-lock-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    const projectName = "轨道锁定演示";
    await page.locator("#project-name").fill(projectName);
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 2. 添加一条文本弹幕到轨道，并为该轨道添加摄像机子轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    const mainHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').last();
    await mainHeader.click({ button: "right" });
    await page.getByText("添加摄像机子轨道", { exact: true }).click();

    const headers = page.locator("[data-track-header-id]");
    await expect(headers).toHaveCount(3);
    const subHeader = page.locator('[data-sub-track-kind="camera"]').first();
    await expect(subHeader).toBeVisible();
    const subTrackId = await subHeader.getAttribute("data-track-header-id");
    expect(subTrackId).toBeTruthy();

    const cameraClip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="camera"]').first();
    await expect(cameraClip).toBeVisible();
    await pauseForVideo();

    // 3. 在摄像机片段 1s 处添加一个 FOV (S) 关键帧（播放头留在 0s）
    await cameraClip.click();
    await page.getByRole("tab", { name: "关键帧" }).click();
    await page.keyboard.press("KeyS");
    await page.locator('[data-ui="camera-add-keyframe"]').click();
    const scaleHeader = page.locator(`[data-channel-track-id="${subTrackId}"][data-channel-header="scale"]`);
    const scaleLane = page.locator(`[data-timeline-track-id="${subTrackId}"][data-timeline-channel="scale"]`);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    // 4. 点击父轨道头部的锁定按钮：验证主轨、子轨与时间轴行均进入锁定态且片段出现锁标
    await mainHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(mainHeader).toHaveAttribute("data-track-locked", "true");
    await expect(subHeader).toHaveAttribute("data-track-locked", "true");
    await expect(page.locator('[data-ui="clip-locked-icon"]')).toHaveCount(2);
    await expect(scaleHeader.locator('[data-ui="channel-kf-toggle"]')).toBeDisabled();

    // 5. 锁定态下尝试拖动文本片段：位置应保持原位不动
    const textClip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first();
    const textBefore = await textClip.boundingBox();
    expect(textBefore).toBeTruthy();
    await page.mouse.move(textBefore!.x + textBefore!.width / 2, textBefore!.y + textBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(textBefore!.x + textBefore!.width / 2 + 120, textBefore!.y + textBefore!.height / 2, {
      steps: 5
    });
    await page.mouse.up();
    const textAfterLockedDrag = await textClip.boundingBox();
    expect(Math.abs(textAfterLockedDrag!.x - textBefore!.x)).toBeLessThan(2);
    await pauseForVideo();

    // 6. 锁定态下仍可定位下一关键帧，但按 Delete 不会删除该通道关键帧
    await scaleHeader.locator('[data-ui="channel-kf-next-scale"]').click();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toContainText("00:00:01:00");
    await page.keyboard.press("Delete");
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    // 7. 通过子轨道右键菜单独立锁定子轨道，再右键解锁父轨道 -> 子轨道仍保留自身锁定
    await subHeader.click({ button: "right" });
    await page.getByText("锁定轨道", { exact: true }).click();
    await mainHeader.click({ button: "right" });
    await page.getByText("解锁轨道", { exact: true }).click();

    await expect(mainHeader).not.toHaveAttribute("data-track-locked", "true");
    await expect(subHeader).toHaveAttribute("data-track-locked", "true");
    await expect(scaleHeader.locator('[data-ui="channel-kf-toggle"]')).toBeDisabled();

    // 8. 解锁子轨道后，可正常用 Delete 删除选中的 FOV 关键帧，且重新锁定后持久化
    await subHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(subHeader).not.toHaveAttribute("data-track-locked", "true");
    await scaleLane.locator('[data-keyframe-base="false"]').first().click();
    await page.keyboard.press("Delete");
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(0);

    // 重新锁定主轨并通过返回项目列表刷盘，刷新重开工程校验锁定态持久化
    await mainHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(mainHeader).toHaveAttribute("data-track-locked", "true");
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    const projectCard = page.locator("article", { hasText: projectName }).first();
    await expect(projectCard).toBeVisible();
    await projectCard.click();
    await expect(editorShell).toBeVisible();
    await expect(page.locator('[data-track-header-id]:not([data-sub-track-kind])').last()).toHaveAttribute(
      "data-track-locked",
      "true"
    );
    await expect(page.locator('[data-sub-track-kind="camera"]').first()).toHaveAttribute("data-track-locked", "true");
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
