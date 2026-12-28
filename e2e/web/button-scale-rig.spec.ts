import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const createFreshProject = async (page: Page, workspaceName: string, projectName: string) => {
  await installWebDirectoryPickerBridge(page, workspaceName);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await selectProjectFolder(page);
  await expect(page.getByText(workspaceName)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editorShell = page.locator('[data-ui="editor-shell"]');
  await expect(editorShell).toBeVisible();
  return editorShell;
};

test.describe("DanmakuCut Button Scale Rig (#56) E2E", () => {
  test("Issue #56: scaled moving button preserves scale at t=0 and mid-animation, supports jump-free drag/scale, round-trips import, and warns when parented", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-btn-scale-${Date.now()}`, "按钮缩放支架演示");

    // 1. 新建按钮弹幕并上轨，设置初始 x = 15%, y = 25%, scale = 1.6
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const btnRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await btnRow.hover();
    await btnRow.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    await page.getByRole("tab", { name: "变换" }).click();
    const transformInputs = page.locator("#properties-tab-transform input");
    await transformInputs.nth(0).fill("15%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("25%");
    await transformInputs.nth(1).press("Enter");
    await transformInputs.nth(2).fill("1.6");
    await transformInputs.nth(2).press("Enter");
    await transformInputs.nth(2).blur();

    // 2. 添加 x 位移动画关键帧（1000ms 处 x = 45%）
    await page.getByRole("tab", { name: "动画" }).click();
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const xKfInput = page.locator('[data-kf-input="x"]');
    await xKfInput.fill("45%");
    await xKfInput.press("Enter");
    await xKfInput.blur();

    // 回到 t = 0 校验真实 button DOM 与选框完全对齐（scale 1.6 未被降回 1）
    await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
    const btnEl = page.locator("#danmaku .bas-danmaku-item-button").first();
    const boundsEl = page.locator(".transform-selection-bounds");
    await expect(btnEl).toBeVisible();
    await expect(boundsEl).toBeVisible();

    let initialBtnBox = (await btnEl.boundingBox())!;
    await expect(async () => {
      const b = await btnEl.boundingBox();
      const s = await boundsEl.boundingBox();
      expect(b && s).toBeTruthy();
      expect(Math.abs(s!.width - b!.width)).toBeLessThan(2);
      expect(Math.abs(s!.height - b!.height)).toBeLessThan(2);
      expect(Math.abs(s!.x - b!.x)).toBeLessThan(2);
      expect(Math.abs(s!.y - b!.y)).toBeLessThan(2);
      initialBtnBox = b!;
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 3. 步进到动画中段（约 667ms）：断言按钮随动画右移且宽高保持 scale = 1.6、选框精确贴合
    await page.locator('[data-ui="preview-panel"]').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");

    await expect(async () => {
      const midBox = await btnEl.boundingBox();
      const midSel = await boundsEl.boundingBox();
      expect(midBox && midSel).toBeTruthy();
      expect(midBox!.x).toBeGreaterThan(initialBtnBox.x + 30);
      expect(Math.abs(midBox!.width - initialBtnBox.width)).toBeLessThan(2);
      expect(Math.abs(midBox!.height - initialBtnBox.height)).toBeLessThan(2);
      expect(Math.abs(midSel!.width - midBox!.width)).toBeLessThan(2);
      expect(Math.abs(midSel!.x - midBox!.x)).toBeLessThan(2);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 4. 在动画中段直接拖拽画布元素：验证拖拽途中（未松手）与松手后不叠加双重变换、不丢 scale
    const beforeDragBox = (await btnEl.boundingBox())!;
    const targetEl = page.locator(".transform-target").first();
    const targetBox = (await targetEl.boundingBox())!;
    const dragStartX = targetBox.x + targetBox.width / 2;
    const dragStartY = targetBox.y + targetBox.height / 2;

    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down();
    await page.mouse.move(dragStartX + 80, dragStartY + 30, { steps: 6 });

    const midDragBox = (await btnEl.boundingBox())!;
    expect(Math.abs(midDragBox.width - beforeDragBox.width)).toBeLessThan(2);
    expect(midDragBox.x).toBeGreaterThan(beforeDragBox.x + 40);

    await page.mouse.up();
    await pauseForVideo();

    // 5. 拖动右下角手柄放大：验证按钮尺寸增大且选框贴合
    const seHandle = page.locator(".transform-handle--se");
    const seBox = (await seHandle.boundingBox())!;
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(seBox.x + seBox.width / 2 + 40, seBox.y + seBox.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    await pauseForVideo();

    await expect(async () => {
      const scaledBox = await btnEl.boundingBox();
      const scaledSel = await boundsEl.boundingBox();
      expect(scaledBox && scaledSel).toBeTruthy();
      expect(scaledBox!.width).toBeGreaterThan(beforeDragBox.width + 15);
      expect(Math.abs(scaledSel!.width - scaledBox!.width)).toBeLessThan(2);
      expect(Math.abs(scaledSel!.height - scaledBox!.height)).toBeLessThan(2);
    }).toPass({ timeout: 5000 });

    // 6. 导出 BAS 并用 parseBas 校验，再喂入导入弹窗确认折叠回 1 个对象（无幽灵 _scale 文本）
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.locator('[data-ui="bas-export-save"]').click();
    const download = await downloadPromise;
    const basCode = fs.readFileSync((await download.path())!, "utf8");
    expect(basCode).toContain("_scale");
    expect(parseBas(basCode).defs.length).toBe(2);

    await expect(exportDialog).toBeHidden();
    await page.locator("[data-track-header-id]").first().click({ button: "right" });
    await page.getByText("导入 BAS 弹幕", { exact: true }).click();
    const importDialog = page.getByRole("dialog");
    await expect(importDialog).toBeVisible();
    await importDialog.locator("#bas-import-source").fill(basCode);
    await expect(importDialog.getByText("1 个对象")).toBeVisible();
    await importDialog.getByRole("button", { name: "取消" }).click();
    await pauseForVideo();

    // 7. 绑定父级文本片段后导出：触发非阻塞兼容提示且仍可导出
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first().click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option").last().click();

    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    await expect(page.locator('[data-ui="bas-export-warnings"]')).toBeVisible();
    await expect(page.locator('[data-ui="bas-export-save"]')).toBeEnabled();
    await expect(page.locator('[data-ui="bas-export-copy"]')).toBeEnabled();
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
