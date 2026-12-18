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

const setTransformPosition = async (page: Page, x: string, y: string) => {
  await page.getByRole("tab", { name: "变换" }).click();
  const inputs = page.locator("#properties-tab-transform input");
  await inputs.nth(0).fill(x);
  await inputs.nth(0).press("Enter");
  await inputs.nth(0).blur();
  await inputs.nth(1).fill(y);
  await inputs.nth(1).press("Enter");
  await inputs.nth(1).blur();
};

test.describe("Preview Smart Guides & Safe-Area / Rule-of-Thirds Overlay (#54)", () => {
  test("snaps dragged element to sibling edges, bypasses with Shift, and toggles safe-area/thirds overlay", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-smart-guides-${Date.now()}`, "智能参考线与安全区演示");

    // 1. 添加两个错落排布的文本弹幕（先置为不同坐标，避免直接落在画布中线）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("参考标题");
    await page.locator("#properties-tab-identity textarea").first().blur();
    await setTransformPosition(page, "15%", "16%");

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row1 = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await row1.hover();
    await row1.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("拖拽元素");
    await page.locator("#properties-tab-identity textarea").first().blur();
    await setTransformPosition(page, "55%", "62%");

    const targets = page.locator(".transform-target");
    await expect(targets).toHaveCount(2);
    await pauseForVideo();

    const refBox = (await targets.nth(0).boundingBox())!;
    const dragBox = (await targets.nth(1).boundingBox())!;
    const startX = dragBox.x + dragBox.width / 2;
    const startY = dragBox.y + dragBox.height / 2;
    // 将第 2 个元素的左边缘移到第 1 个元素左边缘 +3px 处，应触发元素间垂直 Smart Guide 吸附到完全对齐
    const alignLeftDeltaX = refBox.x - dragBox.x + 3;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + alignLeftDeltaX, startY, { steps: 8 });

    const smartGuide = page.locator('[data-ui="canvas-snap-line"][data-snap-type="vertical"][data-snap-source="element"]');
    await expect(smartGuide).toBeVisible();
    const snappedBox = (await targets.nth(1).boundingBox())!;
    expect(Math.abs(snappedBox.x - refBox.x)).toBeLessThan(2);
    await pauseForVideo();

    // 2. 按住 Shift 应立即解除吸附并隐藏 Smart Guide
    await page.keyboard.down("Shift");
    await page.mouse.move(startX + alignLeftDeltaX + 2, startY, { steps: 2 });
    await expect(smartGuide).toHaveCount(0);
    const unsnappedBox = (await targets.nth(1).boundingBox())!;
    expect(unsnappedBox.x - refBox.x).toBeGreaterThan(3);

    await page.keyboard.up("Shift");
    await page.mouse.up();
    await expect(smartGuide).toHaveCount(0);
    await pauseForVideo();

    // 3. 开启安全区与三分线参考层，校验证明 pointer-events-none 与百分比比例
    const guideToggle = page.locator('[data-ui="toggle-composition-guides"]');
    await expect(guideToggle).toHaveAttribute("aria-pressed", "false");
    await guideToggle.click();
    await expect(guideToggle).toHaveAttribute("aria-pressed", "true");

    const guidesOverlay = page.locator('[data-ui="preview-composition-guides"]');
    await expect(guidesOverlay).toBeVisible();
    const pointerEvents = await guidesOverlay.evaluate(el => getComputedStyle(el).pointerEvents);
    expect(pointerEvents).toBe("none");
    await expect(guidesOverlay.locator('[data-guide-part="thirds-vertical"]')).toHaveCount(2);
    await expect(guidesOverlay.locator('[data-guide-part="thirds-horizontal"]')).toHaveCount(2);

    const assertSafeAreaPercents = async () => {
      const stageBox = (await page.locator("#danmaku").boundingBox())!;
      const topBand = (await guidesOverlay.locator('[data-guide-part="safe-top"]').boundingBox())!;
      const bottomBand = (await guidesOverlay.locator('[data-guide-part="safe-bottom"]').boundingBox())!;
      expect(Math.abs(topBand.height / stageBox.height - 0.08)).toBeLessThan(0.01);
      expect(Math.abs(bottomBand.height / stageBox.height - 0.14)).toBeLessThan(0.01);
    };
    await assertSafeAreaPercents();
    await pauseForVideo();

    // 4. 切换为竖屏 1080×1920 分辨率后，安全区仍按画布百分比等比缩放
    await page.locator('.preview-settings button[title="画布分辨率"]').click();
    await page.getByRole("button", { name: /1080×1920/ }).click();
    await expect(async () => {
      await assertSafeAreaPercents();
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 切回 800×450
    await page.locator('.preview-settings button[title="画布分辨率"]').click();
    await page.getByRole("button", { name: /800×450/ }).click();

    // 5. 切入 3D 场景视图时参考层自动隐藏，退出后恢复
    await page.locator('[data-ui="toggle-camera-scene"]').click();
    await expect(guidesOverlay).toBeHidden();
    await page.locator('[data-ui="toggle-camera-scene"]').click();
    await expect(guidesOverlay).toBeVisible();

    // 6. 播放态参考层自动隐藏，暂停后恢复
    await page.locator(".preview-play-button").click();
    await expect(guidesOverlay).toBeHidden();
    await page.locator(".preview-play-button").click();
    await expect(guidesOverlay).toBeVisible();

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
