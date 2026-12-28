import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BASE_KEYFRAME_ID } from "../../src/core/keyframes";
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

const exportBasFromEditor = async (page: Page, filename: string): Promise<string> => {
  const editorShell = page.locator('[data-ui="editor-shell"]');
  await editorShell.getByRole("button", { name: "导出", exact: true }).click();
  const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
  await expect(exportDialog).toBeVisible();
  await exportDialog.locator("#export-file-name").fill(filename);
  const downloadPromise = page.waitForEvent("download");
  await exportDialog.locator('[data-ui="bas-export-save"]').click();
  const download = await downloadPromise;
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();
  return fs.readFileSync(downloadedPath!, "utf8");
};

const setTransformFields = async (
  page: Page,
  values: { x?: string; y?: string; scale?: string; rotateZ?: string }
) => {
  await page.getByRole("tab", { name: "变换" }).click();
  const inputs = page.locator("#properties-tab-transform input");
  if (values.x !== undefined) {
    await inputs.nth(0).fill(values.x);
    await inputs.nth(0).press("Enter");
    await inputs.nth(0).blur();
  }
  if (values.y !== undefined) {
    await inputs.nth(1).fill(values.y);
    await inputs.nth(1).press("Enter");
    await inputs.nth(1).blur();
  }
  if (values.scale !== undefined) {
    await inputs.nth(2).fill(values.scale);
    await inputs.nth(2).press("Enter");
    await inputs.nth(2).blur();
  }
  if (values.rotateZ !== undefined) {
    await inputs.nth(8).fill(values.rotateZ);
    await inputs.nth(8).press("Enter");
    await inputs.nth(8).blur();
  }
};

test.describe("DanmakuCut Path Transform (#31), Canvas Align/Distribute (#35), and Timeline Shortcuts (#36) E2E", () => {
  test("Issue #31: def path (viewBox + scale=2) selection bounds accuracy, jump-free drag & corner resize", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-path-scale-${Date.now()}`, "矢量选框与缩放演示");

    // 1. 新建默认路径弹幕（自带 viewBox="0 0 100 100"）并上轨，切换星形预设并设置 scale = 2
    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const pathRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await pathRow.hover();
    await pathRow.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    await page.locator('[data-path-preset="star"]').click();
    await setTransformFields(page, { x: "20%", y: "20%", scale: "2" });

    const svgEl = page.locator(".bas-danmaku-item-path svg").first();
    const boundsEl = page.locator(".transform-selection-bounds");
    await expect(svgEl).toBeVisible();
    await expect(boundsEl).toBeVisible();

    // 2. 断言 scale = 2 时选框与真实 <svg> 宽高/位置误差 < 2px（彻底消除 scale² 双重缩放）
    await expect(async () => {
      const svgBox = await svgEl.boundingBox();
      const selBox = await boundsEl.boundingBox();
      expect(svgBox && selBox).toBeTruthy();
      expect(Math.abs(selBox!.width - svgBox!.width)).toBeLessThan(2);
      expect(Math.abs(selBox!.height - svgBox!.height)).toBeLessThan(2);
      expect(Math.abs(selBox!.x - svgBox!.x)).toBeLessThan(2);
      expect(Math.abs(selBox!.y - svgBox!.y)).toBeLessThan(2);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    const beforeDragSvg = (await svgEl.boundingBox())!;

    // 3. 拖拽位置：验证拖拽中（未松手）与松手后均不发生瞬时放大跳变
    const targetEl = page.locator(".transform-target").first();
    const targetBox = (await targetEl.boundingBox())!;
    const dragStartX = targetBox.x + targetBox.width / 2;
    const dragStartY = targetBox.y + targetBox.height / 2;

    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down();
    await page.mouse.move(dragStartX + 110, dragStartY + 55, { steps: 6 });

    const midDragSvg = (await svgEl.boundingBox())!;
    expect(Math.abs(midDragSvg.width - beforeDragSvg.width)).toBeLessThan(2);
    expect(Math.abs(midDragSvg.height - beforeDragSvg.height)).toBeLessThan(2);
    expect(midDragSvg.x).toBeGreaterThan(beforeDragSvg.x + 60);

    await page.mouse.up();
    await pauseForVideo();

    await expect(async () => {
      const svgBox = await svgEl.boundingBox();
      const selBox = await boundsEl.boundingBox();
      expect(svgBox && selBox).toBeTruthy();
      expect(Math.abs(selBox!.width - svgBox!.width)).toBeLessThan(2);
      expect(Math.abs(selBox!.height - svgBox!.height)).toBeLessThan(2);
      expect(Math.abs(selBox!.x - svgBox!.x)).toBeLessThan(2);
      expect(Math.abs(selBox!.y - svgBox!.y)).toBeLessThan(2);
    }).toPass({ timeout: 5000 });

    // 4. 拖动右下角手柄缩放：验证松手后 scale 增大且选框依然精确贴合 <svg>
    const seHandle = page.locator(".transform-handle--se");
    const seBox = (await seHandle.boundingBox())!;
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(seBox.x + seBox.width / 2 + 55, seBox.y + seBox.height / 2 + 55, { steps: 6 });
    await page.mouse.up();
    await pauseForVideo();

    await expect(async () => {
      const svgBox = await svgEl.boundingBox();
      const selBox = await boundsEl.boundingBox();
      expect(svgBox && selBox).toBeTruthy();
      expect(svgBox!.width).toBeGreaterThan(beforeDragSvg.width + 20);
      expect(Math.abs(selBox!.width - svgBox!.width)).toBeLessThan(2);
      expect(Math.abs(selBox!.height - svgBox!.height)).toBeLessThan(2);
      expect(Math.abs(selBox!.x - svgBox!.x)).toBeLessThan(2);
      expect(Math.abs(selBox!.y - svgBox!.y)).toBeLessThan(2);
    }).toPass({ timeout: 5000 });

    const scaleInputValue = Number(await page.locator("#properties-tab-transform input").nth(2).inputValue());
    expect(scaleInputValue).toBeGreaterThan(2.2);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #35: multi-select align (6) & equal distribute (2) with batch commit & single-step Undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-align-${Date.now()}`, "画布对齐与分布演示");

    // 1. 创建 3 个错落排布的画布元素（左文本、带旋转的中间文本、右侧星形矢量）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("左侧标题");
    await page.locator("#properties-tab-identity textarea").first().blur();
    await setTransformFields(page, { x: "8%", y: "14%" });

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row1 = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await row1.hover();
    await row1.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("中间节点");
    await page.locator("#properties-tab-identity textarea").first().blur();
    await setTransformFields(page, { x: "26%", y: "48%", rotateZ: "12" });

    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const row2 = page.locator('[data-ui="resources-list"] .resource-item').nth(2);
    await row2.hover();
    await row2.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-path-preset="star"]').click();
    await setTransformFields(page, { x: "72%", y: "62%", scale: "1.2" });

    const timelineClips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(timelineClips).toHaveCount(3);
    await expect(page.locator(".transform-target")).toHaveCount(3);
    await pauseForVideo();

    // 2. 先多选 2 个片段：校验 6 项对齐按钮可用，2 项分布按钮禁用
    await timelineClips.nth(0).click();
    await timelineClips.nth(1).click({ modifiers: ["Control"] });
    const alignControls = page.locator('[data-ui="canvas-align-controls"]');
    await expect(alignControls).toBeVisible();
    await expect(page.locator('[data-ui="canvas-align-top"]')).toBeEnabled();
    await expect(page.locator('[data-ui="canvas-distribute-x"]')).toBeDisabled();
    await expect(page.locator('[data-ui="canvas-distribute-y"]')).toBeDisabled();
    await pauseForVideo();

    // 3. 加选第 3 个片段：校验全部 8 个按钮均启用
    await timelineClips.nth(2).click({ modifiers: ["Control"] });
    await expect(page.locator('[data-ui="canvas-distribute-x"]')).toBeEnabled();
    await expect(page.locator('[data-ui="canvas-distribute-y"]')).toBeEnabled();

    const readTargetBoxes = async () => {
      const boxes = [];
      for (let i = 0; i < 3; i += 1) {
        boxes.push((await page.locator(".transform-target").nth(i).boundingBox())!);
      }
      return boxes;
    };

    const initialBoxes = await readTargetBoxes();
    expect(Math.abs(initialBoxes[2]!.y - initialBoxes[0]!.y)).toBeGreaterThan(40);

    // 4. 点击「顶对齐」：验证 3 个元素上边缘齐平
    await page.locator('[data-ui="canvas-align-top"]').click();
    await expect(async () => {
      const boxes = await readTargetBoxes();
      const tops = boxes.map(b => b.y);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 5. 点击「水平等距分布」：验证相邻水平间距相等
    await page.locator('[data-ui="canvas-distribute-x"]').click();
    await expect(async () => {
      const sorted = (await readTargetBoxes()).sort((a, b) => a.x - b.x);
      const gap1 = sorted[1]!.x - (sorted[0]!.x + sorted[0]!.width);
      const gap2 = sorted[2]!.x - (sorted[1]!.x + sorted[1]!.width);
      expect(Math.abs(gap1 - gap2)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 6. 连续两次 Ctrl+Z：第 1 次单步还原等距分布，第 2 次单步还原顶对齐回到原始错落位置
    await page.keyboard.press("Control+z");
    await pauseForVideo();
    await page.keyboard.press("Control+z");

    await expect(async () => {
      const restored = await readTargetBoxes();
      expect(Math.abs(restored[2]!.y - restored[0]!.y)).toBeGreaterThan(40);
    }).toPass({ timeout: 5000 });

    // 7. 导出 BAS 并用真实 public/bas.js 解析校验
    const exportedBas = await exportBasFromEditor(page, "canvas-align-check");
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(3);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #36: Ctrl+C/X/V/D shortcuts, right-click Cut, keyframe easing copy/paste, input guard & toolbar tooltips", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-shortcuts-${Date.now()}`, "时间轴快捷键与剪贴板演示");

    // 1. 校验时间轴工具栏按钮悬停提示附带快捷键（无额外常驻 <kbd> 角标）
    await expect(page.locator('[data-ui="split-element"]')).toHaveAttribute("title", /Ctrl\+Shift\+D|Cmd\+Shift\+D/);
    await expect(page.locator('[data-ui="create-group"]')).toHaveAttribute("title", /Ctrl\+G|Cmd\+G/);
    await expect(page.locator('[data-ui="ungroup"]')).toHaveAttribute("title", /Ctrl\+Shift\+G|Cmd\+Shift\+G/);
    await expect(page.locator('[data-ui="timeline-marker-toggle"]')).toHaveAttribute("title", /\(M\)/);

    // 2. 新建文本弹幕上轨
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row = page.locator('[data-ui="resources-list"] .resource-item').first();
    await row.hover();
    await row.locator('button[aria-label="添加到新轨道"]').click();

    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(clips).toHaveCount(1);

    // 3. 输入框豁免校验：焦点在文本内容框内按 Ctrl+C/V/D 绝不触发时间轴复制/复刻
    await page.getByRole("tab", { name: "内容" }).click();
    const textarea = page.locator("#properties-tab-identity textarea").first();
    await textarea.fill("卡点节拍");
    await textarea.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    await page.keyboard.press("Control+d");
    await expect(clips).toHaveCount(1);
    await textarea.blur();
    await pauseForVideo();

    // 4. 时间轴选中片段：验证通过 window.dispatchEvent 直接派发快捷键（e.target === window，对齐 Tauri E2E）不报错且正常展开通道，再按 Ctrl+D 就地复刻并撤销
    await clips.first().click();
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", bubbles: true, cancelable: true }));
    });
    await expect(page.locator('[data-timeline-channel="position"]')).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", bubbles: true, cancelable: true }));
    });
    await expect(page.locator('[data-timeline-channel="position"]')).toHaveCount(0);

    await page.keyboard.press("Control+d");
    await expect(clips).toHaveCount(2);
    await pauseForVideo();

    await page.keyboard.press("Control+z");
    await expect(clips).toHaveCount(1);

    await page.keyboard.press("Control+d");
    await expect(clips).toHaveCount(2);
    await pauseForVideo();

    // 5. 右键第 2 个片段点击解禁的「剪切」，再按 Ctrl+V 在播放头处粘贴回来
    await clips.nth(1).click({ button: "right" });
    const cutMenuItem = page.getByText("剪切", { exact: true });
    await expect(cutMenuItem).toBeVisible();
    await cutMenuItem.click();
    await expect(clips).toHaveCount(1);
    await pauseForVideo();

    await page.keyboard.press("Control+v");
    await expect(clips).toHaveCount(2);
    await pauseForVideo();

    // 删除粘贴出的第 2 个片段，留下第 1 个片段演示关键帧跨时刻复制粘贴
    await page.keyboard.press("Delete");
    await expect(clips).toHaveCount(1);

    // 6. 在动画页签添加带 ease-out 缓动的关键帧，选中该关键帧按 Ctrl+C，移动播放头后按 Ctrl+V 粘贴关键帧并单步 Ctrl+Z 撤销
    await clips.first().click();
    await page.getByRole("tab", { name: "动画" }).click();
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const kfXInput = page.locator('[data-kf-input="x"]');
    await kfXInput.fill("65%");
    await kfXInput.press("Enter");
    await kfXInput.blur();

    await page.locator('[data-ui="keyframe-easing-select"]').click();
    await page.getByRole("option", { name: /ease-out/ }).click();
    await expect(page.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("ease-out");

    const nonBaseRows = page.locator(`[data-keyframe-row]:not([data-keyframe-row="${BASE_KEYFRAME_ID}"])`);
    await expect(nonBaseRows).toHaveCount(1);
    await nonBaseRows.first().click();
    await pauseForVideo();

    // 按 Ctrl+C 复制关键帧，使用 Shift+ArrowRight 将游标向后步进 60 帧（2000ms），再按 Ctrl+V 粘贴关键帧
    await page.keyboard.press("Control+c");
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Shift+ArrowRight");
    }
    await page.keyboard.press("Control+v");

    await expect(nonBaseRows).toHaveCount(2);
    await expect(page.locator('[data-ui="keyframe-easing-badge"]')).toHaveCount(2);
    await expect(page.locator('[data-kf-input="x"]')).toHaveValue("65%");
    await pauseForVideo();

    // 单次 Ctrl+Z 撤销粘贴出的关键帧
    await page.keyboard.press("Control+z");
    await expect(nonBaseRows).toHaveCount(1);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #102: single-select align to canvas, locked/child disablement, multi-select target switch & Undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-align-canvas-${Date.now()}`, "单选对齐画布演示");

    // 1. 新建带旋转与偏置的文本弹幕并上轨
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("画布居中标题");
    await page.locator("#properties-tab-identity textarea").first().blur();
    await setTransformFields(page, { x: "12%", y: "15%", rotateZ: "25" });

    const stageEl = page.locator("#danmaku");
    const boundsEl = page.locator(".transform-selection-bounds");
    const transformAlign = page.locator('[data-ui="transform-align-controls"]');
    await expect(transformAlign).toBeVisible();
    await expect(transformAlign.locator('[data-ui="canvas-align-center-x"]')).toBeEnabled();

    const beforeBounds = (await boundsEl.boundingBox())!;
    const stageBox = (await stageEl.boundingBox())!;
    const stageCenterX = stageBox.x + stageBox.width / 2;
    const stageCenterY = stageBox.y + stageBox.height / 2;
    expect(beforeBounds.x + beforeBounds.width / 2).toBeLessThan(stageCenterX - 60);

    // 2. 单选点击水平居中与垂直居中：验证选框与 BAS 渲染中心对齐画布中心
    await transformAlign.locator('[data-ui="canvas-align-center-x"]').click();
    await transformAlign.locator('[data-ui="canvas-align-center-y"]').click();
    await expect(async () => {
      const selBox = (await boundsEl.boundingBox())!;
      const itemBox = (await page.locator(".bas-danmaku-item").first().boundingBox())!;
      expect(Math.abs(selBox.x + selBox.width / 2 - stageCenterX)).toBeLessThan(3);
      expect(Math.abs(selBox.y + selBox.height / 2 - stageCenterY)).toBeLessThan(3);
      expect(Math.abs(itemBox.x + itemBox.width / 2 - stageCenterX)).toBeLessThan(5);
      expect(Math.abs(itemBox.y + itemBox.height / 2 - stageCenterY)).toBeLessThan(5);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 两次 Ctrl+Z 分别撤销垂直居中与水平居中
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(async () => {
      const restored = (await boundsEl.boundingBox())!;
      expect(restored.x + restored.width / 2).toBeLessThan(stageCenterX - 60);
    }).toPass({ timeout: 5000 });

    // 3. 单选左对齐 + 顶对齐画布
    await transformAlign.locator('[data-ui="canvas-align-left"]').click();
    await transformAlign.locator('[data-ui="canvas-align-top"]').click();
    await expect(async () => {
      const selBox = (await boundsEl.boundingBox())!;
      expect(Math.abs(selBox.x - stageBox.x)).toBeLessThan(3);
      expect(Math.abs(selBox.y - stageBox.y)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 4. 锁定轨道后 6 项单选对齐画布按钮保持禁用，解锁后恢复
    const lockToggle = page
      .locator('[data-track-header-id]:not([data-sub-track-kind])')
      .last()
      .locator('[data-ui="track-lock-toggle"]');
    await lockToggle.click();
    for (const action of ["align-left", "align-center-x", "align-right", "align-top", "align-center-y", "align-bottom"]) {
      await expect(transformAlign.locator(`[data-ui="canvas-${action}"]`)).toBeDisabled();
    }
    await lockToggle.click();
    await expect(transformAlign.locator('[data-ui="canvas-align-center-x"]')).toBeEnabled();

    // 5. 新建交互按钮并绑定为子片段：验证子片段在变换页签禁用「对齐到画布」，解绑后恢复可用
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const buttonRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await buttonRow.hover();
    await buttonRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option", { name: /画布居中标题/ }).click();

    await page.getByRole("tab", { name: "变换" }).click();
    await expect(transformAlign.locator('[data-ui="canvas-align-center-x"]')).toBeDisabled();

    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option", { name: "无", exact: true }).click();
    await setTransformFields(page, { x: "72%", y: "66%" });
    await expect(transformAlign.locator('[data-ui="canvas-align-center-x"]')).toBeEnabled();
    await pauseForVideo();

    // 6. 多选 2 个片段：默认目标为「选区」，切换为「画布」后点击水平居中，两元素均居中到画布中心，分布按钮仍禁用
    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(clips).toHaveCount(2);
    await clips.nth(0).click();
    await clips.nth(1).click({ modifiers: ["Control"] });

    const multiAlign = page.locator('[data-ui="canvas-align-controls"]');
    await expect(multiAlign).toBeVisible();
    await expect(multiAlign.locator('[data-ui="canvas-align-target-selection"]')).toHaveAttribute("aria-pressed", "true");
    await expect(multiAlign.locator('[data-ui="canvas-align-target-canvas"]')).toHaveAttribute("aria-pressed", "false");

    await multiAlign.locator('[data-ui="canvas-align-target-canvas"]').click();
    await expect(multiAlign.locator('[data-ui="canvas-align-target-canvas"]')).toHaveAttribute("aria-pressed", "true");
    await expect(multiAlign.locator('[data-ui="canvas-distribute-x"]')).toBeDisabled();
    await expect(multiAlign.locator('[data-ui="canvas-distribute-y"]')).toBeDisabled();

    await multiAlign.locator('[data-ui="canvas-align-center-x"]').click();
    await expect(async () => {
      const box0 = (await page.locator(".transform-target").nth(0).boundingBox())!;
      const box1 = (await page.locator(".transform-target").nth(1).boundingBox())!;
      expect(Math.abs(box0.x + box0.width / 2 - stageCenterX)).toBeLessThan(3);
      expect(Math.abs(box1.x + box1.width / 2 - stageCenterX)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 单步 Ctrl+Z 同步还原两个元素
    await page.keyboard.press("Control+z");
    await expect(async () => {
      const box0 = (await page.locator(".transform-target").nth(0).boundingBox())!;
      expect(Math.abs(box0.x - stageBox.x)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });

    // 7. 导出 BAS 并用真实 public/bas.js 解析校验
    const exportedBas = await exportBasFromEditor(page, "align-to-canvas-check");
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(2);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
