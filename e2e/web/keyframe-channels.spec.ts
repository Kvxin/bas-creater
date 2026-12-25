import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { BASE_KEYFRAME_ID } from "../../src/core/keyframes";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut AE Keyframe Channels & Timeline Effects Lane E2E", () => {
  test("adjusts fade-in on timeline Effects (E) lane and independently edits P/S/R/U keyframe channels", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-ae-kf-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目并进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    const projectName = "AE 关键帧演示";
    await page.locator("#project-name").fill(projectName);
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 2. 添加文本弹幕素材并放入轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    const timelineClip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
    await expect(timelineClip).toBeVisible();
    await pauseForVideo();

    // 3. 给弹幕附加「淡入」特效，然后按 E 在默认紧凑轨高下直接打开时间轴特效通道并拖拽区间
    await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
    const fadeCard = page.locator('[data-effect-plugin="core.fade-in"]');
    await expect(fadeCard).toBeVisible();
    await fadeCard.hover();
    await fadeCard.locator('[data-attach-effect="core.fade-in"]').click();
    await expect(page.locator("#properties-tab-effects [data-effect-instance]")).toHaveCount(1);
    await pauseForVideo();

    // 聚焦时间轴并按 E 打开「特效 (E)」子行
    await timelineClip.click();
    await page.keyboard.press("KeyE");
    const effectsLane = page.locator('[data-timeline-channel="effects"]');
    await expect(effectsLane).toBeVisible();
    const effectBar = effectsLane.locator("[data-effect-channel-span]").first();
    await expect(effectBar).toBeVisible();
    const beforeBox = await effectBar.boundingBox();
    expect(beforeBox).toBeTruthy();

    // 直接在时间轴特效行拖拽右边缘手柄缩短淡入区间（无需切到右侧特效栏输入数值）
    const rightHandle = effectBar.locator('[data-effect-handle="right"]');
    const handleBox = await rightHandle.boundingBox();
    expect(handleBox).toBeTruthy();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2 - 140, handleBox!.y + handleBox!.height / 2, {
      steps: 5
    });
    await page.mouse.up();
    const afterBox = await effectBar.boundingBox();
    expect(afterBox).toBeTruthy();
    expect(afterBox!.width).toBeLessThan(beforeBox!.width - 30);
    await pauseForVideo();

    // 4. 按 P 切换到「位置 (P)」单通道，添加并修改位置关键帧
    await page.keyboard.press("KeyP");
    await expect(page.locator('[data-timeline-channel="position"]')).toBeVisible();
    await expect(effectsLane).toHaveCount(0);
    await expect(page.locator('[data-kf-input="x"]')).toBeVisible();
    await expect(page.locator('[data-kf-input="scale"]')).toHaveCount(0);

    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const xInput = page.locator('[data-kf-input="x"]');
    await xInput.fill("75%");
    await xInput.press("Enter");
    await xInput.blur();
    await expect(
      page.locator('[data-timeline-channel="position"] [data-keyframe-base="false"]')
    ).toHaveCount(1);
    await pauseForVideo();

    // 5. 按 S 切换到「缩放 (S)」单通道，验证不显示多余按键徽标，在 1000ms 添加缩放关键帧（与位置关键帧同时间戳）
    await page.keyboard.press("KeyS");
    const scaleLane = page.locator('[data-timeline-channel="scale"]');
    await expect(scaleLane).toBeVisible();
    await expect(page.locator('[data-channel-header="scale"] kbd')).toHaveCount(0);
    await expect(page.locator('[data-ui="animation-channel-filter"] kbd')).toHaveCount(0);
    await expect(page.locator('[data-timeline-channel="position"]')).toHaveCount(0);

    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const scaleInput = page.locator('[data-kf-input="scale"]');
    await expect(scaleInput).toBeVisible();
    await scaleInput.fill("1.4");
    await scaleInput.press("Enter");
    await scaleInput.blur();
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 选中刚才添加的缩放关键帧以将游标同步到 1000ms
    await page.locator(`[data-keyframe-row]:not([data-keyframe-row="${BASE_KEYFRAME_ID}"])`).first().click();
    await pauseForVideo();

    // 6. 按住 Shift+R 叠加展开「旋转 (R)」通道，在同时间戳打旋转关键帧并修改 rotateZ
    await page.keyboard.press("Shift+KeyR");
    const rotationLane = page.locator('[data-timeline-channel="rotation"]');
    await expect(scaleLane).toBeVisible();
    await expect(rotationLane).toBeVisible();

    await page.locator('[data-channel-header="rotation"] [data-ui="channel-kf-toggle"]').click();
    const rotateZInput = page.locator('[data-kf-input="rotateZ"]');
    await expect(rotateZInput).toBeVisible();
    await rotateZInput.fill("45");
    await rotateZInput.press("Enter");
    await rotateZInput.blur();
    await expect(rotationLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    // 7. 独立拖拽旋转菱形向右移动：验证旋转关键帧拆分到了新时刻，而缩放关键帧原地不动！
    const scaleDiamond = scaleLane.locator('[data-keyframe-base="false"]').first();
    const rotDiamond = rotationLane.locator('[data-keyframe-base="false"]').first();
    const scaleBefore = await scaleDiamond.boundingBox();
    const rotBefore = await rotDiamond.boundingBox();
    expect(scaleBefore && rotBefore).toBeTruthy();

    await page.mouse.move(rotBefore!.x + rotBefore!.width / 2, rotBefore!.y + rotBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(rotBefore!.x + rotBefore!.width / 2 + 150, rotBefore!.y + rotBefore!.height / 2, {
      steps: 5
    });
    await page.mouse.up();

    const scaleAfter = await scaleDiamond.boundingBox();
    const rotAfter = await rotDiamond.boundingBox();
    expect(scaleAfter && rotAfter).toBeTruthy();
    expect(Math.abs(scaleAfter!.x - scaleBefore!.x)).toBeLessThan(2);
    expect(rotAfter!.x - rotBefore!.x).toBeGreaterThan(100);
    await pauseForVideo();

    // 8. 按 Delete 仅删除当前选中的旋转关键帧，确认缩放关键帧完好保留，再补一个旋转关键帧用于导出校验
    await page.keyboard.press("Delete");
    await expect(rotationLane.locator('[data-keyframe-base="false"]')).toHaveCount(0);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const rotateZInput2 = page.locator('[data-kf-input="rotateZ"]');
    await rotateZInput2.fill("60");
    await rotateZInput2.press("Enter");
    await rotateZInput2.blur();
    await expect(rotationLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 9. 按 U 一次性展开轨道上全部已设动画与特效的通道（位置 + 缩放 + 旋转 + 特效）
    await page.keyboard.press("KeyU");
    await expect(page.locator('[data-timeline-channel="position"]')).toBeVisible();
    await expect(page.locator('[data-timeline-channel="scale"]')).toBeVisible();
    await expect(page.locator('[data-timeline-channel="rotation"]')).toBeVisible();
    await expect(page.locator('[data-timeline-channel="effects"]')).toBeVisible();
    await pauseForVideo();

    // 10. 导出 BAS 并用真实 public/bas.js 解析器校验多通道动画 + 淡入特效编译完全合法
    await editorShell.getByRole("button", { name: "导出" }).click();
    const exportDialog = page.getByRole("dialog");
    await exportDialog.locator("#export-file-name").fill("ae-channels-check");
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "导出" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("ae-channels-check.txt");

    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const exportedBas = fs.readFileSync(downloadedPath!, "utf8");
    expect(exportedBas).toContain("alpha = 0");
    expect(exportedBas).toContain("alpha = 1");
    expect(exportedBas).toContain("x = 75%");
    expect(exportedBas).toContain("scale = 1.4");
    expect(exportedBas).toContain("rotateZ = 60");

    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBeGreaterThanOrEqual(1);
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("applies abstract keyframe channels consistently to Path danmaku and Camera clips", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-ae-abstract-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("抽象关键帧通道验证");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 2. 添加路径弹幕（Path）并上轨：按 P 展开位置通道，验证仅展示 Path 支持的通道，按 S 不会错误展开缩放通道
    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const pathRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(pathRow).toBeVisible();
    await pathRow.hover();
    await pathRow.locator('button[aria-label="添加到新轨道"]').click();

    const pathClip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first();
    await expect(pathClip).toBeVisible();
    await pathClip.click();
    await page.keyboard.press("KeyP");
    await expect(page.locator('[data-timeline-channel="position"]')).toBeVisible();
    await expect(page.locator('[data-channel-pill="position"]')).toBeVisible();
    await expect(page.locator('[data-channel-pill="scale"]')).toHaveCount(0);
    // 尝试按不支持的 S 快捷键：Path 轨道保持原通道不异常展开缩放行
    await page.keyboard.press("KeyS");
    await expect(page.locator('[data-timeline-channel="scale"]')).toHaveCount(0);
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    await expect(page.locator('[data-timeline-channel="position"] [data-keyframe-base="false"]')).toHaveCount(1);
    // Issue #86: Path 支持 T（不透明度）通道与样式面板整体不透明度控件
    await expect(page.locator('[data-channel-pill="opacity"]')).toBeVisible();
    await page.keyboard.press("KeyT");
    const pathOpacityLane = page.locator('[data-timeline-channel="opacity"]');
    await expect(pathOpacityLane).toBeVisible();
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const pathOpacityInput = page.locator('[data-kf-input="opacity"]');
    await expect(pathOpacityInput).toBeVisible();
    await pathOpacityInput.fill("0.4");
    await pathOpacityInput.press("Enter");
    await pathOpacityInput.blur();
    await expect(pathOpacityLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await page.locator('[data-ui="properties-panel"] [role="tab"][aria-controls="properties-tab-style"]').click();
    await expect(page.locator('[data-ui="style-opacity-slider"]')).toBeVisible();
    await pauseForVideo();

    // 3. 新建摄像机片段（Camera）：验证同一套 P / Shift+S(FOV) 快捷键、共享筛选条与独立拖拽拆分
    await page.locator('[data-ui="add-camera"]').click();
    const cameraClip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="camera"]').first();
    await expect(cameraClip).toBeVisible();
    await cameraClip.click();

    await page.keyboard.press("KeyP");
    const camPosLane = page.locator('[data-timeline-channel="position"]').last();
    await expect(camPosLane).toBeVisible();
    await expect(page.locator('[data-ui="camera-properties"] [data-channel-pill="position"]')).toBeVisible();
    await expect(page.locator('[data-ui="camera-properties"] [data-channel-pill="scale"]')).toContainText("FOV");
    await expect(page.locator('[data-ui="camera-properties"] [data-kf-input="camX"]')).toBeVisible();
    await expect(page.locator('[data-ui="camera-properties"] [data-kf-input="fov"]')).toHaveCount(0);

    await page.locator('[data-ui="camera-add-keyframe"]').click();
    const camXInput = page.locator('[data-ui="camera-properties"] [data-kf-input="camX"]');
    await camXInput.fill("120");
    await camXInput.press("Enter");
    await camXInput.blur();
    await expect(camPosLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 选中摄像机位置关键帧同步游标到 1000ms，按 Shift+S 叠加视场角 (FOV) 通道并在同时间戳打 FOV 关键帧
    await page
      .locator(`[data-ui="camera-properties"] [data-keyframe-row]:not([data-keyframe-row="${BASE_KEYFRAME_ID}"])`)
      .first()
      .click();
    await page.keyboard.press("Shift+KeyS");
    const camFovLane = page.locator('[data-timeline-channel="scale"]').last();
    await expect(camFovLane).toBeVisible();
    await page.locator('[data-channel-header="scale"] [data-ui="channel-kf-toggle"]').last().click();
    const fovInput = page.locator('[data-ui="camera-properties"] [data-kf-input="fov"]');
    await expect(fovInput).toBeVisible();
    await fovInput.fill("70");
    await fovInput.press("Enter");
    await fovInput.blur();
    await expect(camFovLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    // 独立拖拽摄像机 FOV 菱形：验证摄像机位置菱形原地不动，FOV 关键帧拆分到新时刻
    const camPosDiamond = camPosLane.locator('[data-keyframe-base="false"]').first();
    const camFovDiamond = camFovLane.locator('[data-keyframe-base="false"]').first();
    const posBefore = await camPosDiamond.boundingBox();
    const fovBefore = await camFovDiamond.boundingBox();
    expect(posBefore && fovBefore).toBeTruthy();

    await page.mouse.move(fovBefore!.x + fovBefore!.width / 2, fovBefore!.y + fovBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(fovBefore!.x + fovBefore!.width / 2 + 140, fovBefore!.y + fovBefore!.height / 2, {
      steps: 5
    });
    await page.mouse.up();

    const posAfter = await camPosDiamond.boundingBox();
    const fovAfter = await camFovDiamond.boundingBox();
    expect(posAfter && fovAfter).toBeTruthy();
    expect(Math.abs(posAfter!.x - posBefore!.x)).toBeLessThan(2);
    expect(fovAfter!.x - fovBefore!.x).toBeGreaterThan(90);
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("discovers and exports built-in fade-out and fade-in-out effects including overlapping fade lengths", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-fade-fx-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("淡出与淡入淡出验证");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 添加文本弹幕并上轨
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first()).toBeVisible();

    // 切到特效库与「动画」分类，确认首批三个内置动画特效全部可见
    await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
    await page.locator('[data-effect-category="animation"]').click();
    await expect(page.locator('[data-effect-plugin="core.fade-in"]')).toBeVisible();
    const fadeOutCard = page.locator('[data-effect-plugin="core.fade-out"]');
    const fadeInOutCard = page.locator('[data-effect-plugin="core.fade-in-out"]');
    await expect(fadeOutCard).toBeVisible();
    await expect(fadeInOutCard).toBeVisible();

    // 附加淡入淡出并调整为重叠边界 60% + 60%，再叠加淡出
    await fadeInOutCard.hover();
    await fadeInOutCard.locator('[data-attach-effect="core.fade-in-out"]').click();
    const fxList = page.locator("#properties-tab-effects [data-effect-instance]");
    await expect(fxList).toHaveCount(1);

    const firstFx = fxList.first();
    await firstFx.locator('input[id$="-inPercent"]').fill("60");
    await firstFx.locator('input[id$="-outPercent"]').fill("60");
    await firstFx.getByRole("button", { name: "应用参数" }).click();
    await expect(firstFx.locator('[role="alert"]')).toHaveCount(0);

    await fadeOutCard.hover();
    await fadeOutCard.locator('[data-attach-effect="core.fade-out"]').click();
    await expect(fxList).toHaveCount(2);
    await pauseForVideo();

    // 导出 BAS 并通过真实 public/bas.js 解析校验
    await editorShell.getByRole("button", { name: "导出" }).click();
    const exportDialog = page.getByRole("dialog");
    await exportDialog.locator("#export-file-name").fill("fade-effects-check");
    const downloadPromise = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "导出" }).click();
    const download = await downloadPromise;
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const exportedBas = fs.readFileSync(downloadedPath!, "utf8");
    expect(exportedBas).toContain("alpha = 0");
    expect(exportedBas).toContain("alpha = 1");

    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(1);
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
