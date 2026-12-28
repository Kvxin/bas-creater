import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BASE_KEYFRAME_ID } from "../../src/core/keyframes";
import { computePathBoundingBox } from "../../src/core/svgPath";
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
  const exportDialog = page.getByRole("dialog");
  await exportDialog.locator("#export-file-name").fill(filename);
  const downloadPromise = page.waitForEvent("download");
  await exportDialog.getByRole("button", { name: "导出文件", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`${filename}.txt`);
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();
  return fs.readFileSync(downloadedPath!, "utf8");
};

test.describe("DanmakuCut SVG Path (#24), Native Easing (#25), and Button Targets (#26) E2E", () => {
  test("Issue #24: vector presets, viewBox auto-fit/width guard, multi-path SVG import & atomic Undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-svg-${Date.now()}`, "SVG 矢量演示");

    // 1. 添加默认路径弹幕并上轨：验证默认自带 viewBox = "0 0 100 100"
    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const pathRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(pathRow).toBeVisible();
    await pathRow.hover();
    await pathRow.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    const viewBoxInput = page.locator('[data-ui="path-viewbox-input"]');
    await expect(viewBoxInput).toHaveValue("0 0 100 100");
    await pauseForVideo();

    // 2. 点击基础几何预设（星形 -> 圆形 -> 箭头）快速切换矢量路径
    await page.locator('[data-path-preset="star"]').click();
    await expect(page.locator('[data-ui="path-d-input"]')).toHaveValue(/M50 4/);
    await pauseForVideo();
    await page.locator('[data-path-preset="circle"]').click();
    await expect(page.locator('[data-ui="path-d-input"]')).toHaveValue(/A50 50/);
    await pauseForVideo();
    await page.locator('[data-path-preset="arrow"]').click();
    await expect(page.locator('[data-ui="path-d-input"]')).toHaveValue(/M5 35/);
    await pauseForVideo();

    // 3. 清空 viewBox 后切到样式页签：验证 width/height 被禁用；再用一键自动适配恢复
    await viewBoxInput.fill("");
    await viewBoxInput.blur();
    await page.getByRole("tab", { name: "样式" }).click();
    await expect(page.locator('[data-ui="path-width-input"]')).toBeDisabled();
    await expect(page.locator('[data-ui="path-height-input"]')).toBeDisabled();
    await pauseForVideo();

    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="path-d-input"]').fill("M20 30 H120 V90 H20 Z");
    await page.locator('[data-ui="path-auto-viewbox"]').click();
    await expect(viewBoxInput).toHaveValue("20 30 100 60");
    await page.getByRole("tab", { name: "样式" }).click();
    await expect(page.locator('[data-ui="path-width-input"]')).toBeEnabled();
    await pauseForVideo();

    // 4. 导入多路径 SVG 文件：自动生成 TimelineGroupClip 与多个 PathDanmu 资源
    const multiPathSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0, 0, 120, 80">',
      '  <rect id="bg" x="0" y="0" width="120" height="80" rx="10" fill="#00a1d6" />',
      '  <circle id="ring" cx="60" cy="40" r="26" fill="none" stroke="#ffffff" stroke-width="4" />',
      '  <polygon id="play" points="52,28 76,40 52,52" fill="#ffd700" />',
      "</svg>"
    ].join("\n");

    await page.locator('[data-ui="import-svg-input"]').setInputFiles({
      name: "demo-badge.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(multiPathSvg, "utf8")
    });

    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]')).toHaveCount(1);
    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(4);
    await pauseForVideo();

    // 5. 导出 BAS 并用真实 public/bas.js 解析器校验全部路径与单空格 viewBox
    const exportedBas = await exportBasFromEditor(page, "svg-path-check");
    expect(exportedBas).toContain('viewBox = "20 30 100 60"');
    expect(exportedBas).toContain('viewBox = "0 0 120 80"');
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(4);
    for (const def of parsed.defs) {
      expect(def.type).toBe("DefPath");
      const vbWidth = Number.parseInt(String(def.attrs.viewBox).split(" ")[2]!, 10);
      expect(vbWidth).toBeGreaterThanOrEqual(1);
    }

    // 6. 单次 Ctrl+Z 原子撤销整个多路径 SVG 导入（分组与 3 条新增路径资源全部回滚）
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Control+z");
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(1);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #25: native BAS easing preset & custom cubic-bezier editing, export, and lossless BAS import", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-easing-${Date.now()}`, "原生缓动演示");

    // 1. 添加文本弹幕上轨并切到动画页签
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "动画" }).click();

    // 2. 添加第 2 个关键帧（1000ms），设置 x = 50% 并选择预设缓动 ease-out
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const xInput = page.locator('[data-kf-input="x"]');
    await xInput.fill("50%");
    await xInput.press("Enter");
    await xInput.blur();

    await page.locator('[data-ui="keyframe-easing-select"]').click();
    await page.getByRole("option", { name: /ease-out/ }).click();
    await expect(page.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("ease-out");
    const bezierEditor = page.locator('[data-ui="cubic-bezier-editor"]');
    await expect(bezierEditor).toBeVisible();
    await expect(page.locator('[data-ui="keyframe-bezier-inputs"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="bezier-readout"]')).toHaveText("0, 0, 0.58, 1");
    await expect(page.locator('[data-bezier-quick="ease-out"]')).toHaveAttribute("aria-pressed", "true");
    await pauseForVideo();

    // 3. 添加第 3 个关键帧（2000ms），设置 x = 85%，先体验快捷弹性回弹曲线，再在可视化贝塞尔画布上实时拖拽 P1/P2 手柄
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    await xInput.fill("85%");
    await xInput.press("Enter");
    await xInput.blur();

    await page.locator('[data-bezier-quick="back-out"]').click();
    await expect(page.locator('[data-ui="bezier-readout"]')).toHaveText("0.34, 1.56, 0.64, 1");
    await expect(page.locator('[data-ui="keyframe-easing-badge"]').last()).toHaveText("bezier");
    await bezierEditor.scrollIntoViewIfNeeded();
    await pauseForVideo();

    // 真实鼠标拖动 P1 与 P2 控制柄（模拟 Chrome DevTools / AE Flow 曲线拖拽交互）
    const canvasBox = await page.locator('[data-ui="bezier-canvas"]').boundingBox();
    expect(canvasBox, "Cubic Bezier SVG canvas should have bounding box").toBeTruthy();
    const dragHandleToNormalized = async (handle: "p1" | "p2", targetX: number, targetY: number) => {
      const handleBox = await page.locator(`[data-bezier-handle="${handle}"]`).boundingBox();
      expect(handleBox, `Bezier handle ${handle} should be visible`).toBeTruthy();
      const startX = handleBox!.x + handleBox!.width / 2;
      const startY = handleBox!.y + handleBox!.height / 2;
      // 对应 CubicBezierEditor.vue 的 SVG 布局：viewBox 220x176, plot X [20..200], plot Y [12..164], default minY=-0.6 maxY=1.6
      const svgX = 20 + targetX * 180;
      const svgY = 164 - ((targetY - -0.6) / 2.2) * 152;
      const endX = canvasBox!.x + (svgX / 220) * canvasBox!.width;
      const endY = canvasBox!.y + (svgY / 176) * canvasBox!.height;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(endX, endY, { steps: 14 });
      await page.mouse.up();
    };

    await dragHandleToNormalized("p1", 0.2, 1.25);
    await pauseForVideo();
    await dragHandleToNormalized("p2", 0.35, 1.0);
    await expect(page.locator('[data-ui="keyframe-easing-badge"]').last()).toHaveText("bezier");
    const draggedReadout = (await page.locator('[data-ui="bezier-readout"]').textContent())?.trim() ?? "";
    expect(draggedReadout).not.toBe("0.34, 1.56, 0.64, 1");
    await pauseForVideo();

    // 3.4 添加第 4 个关键帧（3000ms），切换为原生 steps(...) 阶梯缓动并调整步数与跳变位置（Issue #83）
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    await xInput.fill("20%");
    await xInput.press("Enter");
    await xInput.blur();

    await page.locator('[data-ui="keyframe-easing-select"]').click();
    await page.getByRole("option", { name: /阶梯 \(steps\)/ }).click();
    const stepsEditor = page.locator('[data-ui="steps-easing-editor"]');
    await expect(stepsEditor).toBeVisible();
    await expect(bezierEditor).toHaveCount(0);
    await expect(page.locator('[data-ui="steps-readout"]')).toHaveText("steps(4, end)");
    await expect(page.locator('[data-ui="keyframe-easing-badge"]').last()).toHaveText("steps");

    const stepsCountInput = page.locator('[data-ui="steps-count-input"]');
    await stepsCountInput.fill("6");
    await stepsCountInput.press("Enter");
    await stepsCountInput.blur();
    await page.locator('[data-ui="steps-position-select"]').click();
    await page.getByRole("option", { name: /jump-none/ }).click();
    await expect(page.locator('[data-ui="steps-readout"]')).toHaveText("steps(6, jump-none)");
    await pauseForVideo();

    // 3.5 在预览画布中实际播放一段，视频直观看见原生缓动曲线与阶梯跳变动画
    await page.locator('[data-ui="preview-panel"] button[title="从头播放"]').click();
    await page.waitForTimeout(1800);
    await page.locator('[data-ui="preview-panel"] button[title="暂停"]').click();
    await pauseForVideo();

    // 4. 导出 BAS 并用真实 public/bas.js 校验原生缓动语法（含拖拽 cubic-bezier 与 steps(6, jump-none)）
    const exportedBas = await exportBasFromEditor(page, "easing-check");
    expect(exportedBas).toContain(', "ease-out"');
    expect(exportedBas).toMatch(/, "cubic-bezier\([^)]+\)"/);
    expect(exportedBas).toContain(', "steps(6, jump-none)"');
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(1);

    // 5. 通过轨道右键菜单导入含原生缓动（含 steps(4, end)）的 BAS 脚本：验证无 easingApproximated 告警且无损保留缓动
    await page.locator("[data-track-header-id]").first().click({ button: "right" });
    await page.getByText("导入 BAS 弹幕", { exact: true }).click();
    const importDialog = page.getByRole("dialog");
    await expect(importDialog).toBeVisible();
    const sampleBas = [
      'def text imported_eased {',
      '  content = "无损缓动"',
      '  x = 10%',
      '  y = 60%',
      '  duration = 3s',
      '}',
      'set imported_eased { x = 70% } 1.5s, "ease-in"',
      'then set imported_eased { y = 25% } 1s, "cubic-bezier(0.22, 1, 0.36, 1)"',
      'then set imported_eased { x = 90% } 0.5s, "steps(4, end)"'
    ].join("\n");
    await importDialog.locator("#bas-import-source").fill(sampleBas);
    await expect(importDialog.getByText("1 个对象")).toBeVisible();
    await expect(importDialog.getByText(/近似为线性关键帧/)).toHaveCount(0);
    await pauseForVideo();

    await importDialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(importDialog).toHaveCount(0);

    // 选中导入的新片段并检查动画页签：保留了 ease-in、bezier 与 steps 标签
    await page.getByRole("tab", { name: "动画" }).click();
    const kfRows = page.locator(`[data-keyframe-row]:not([data-keyframe-row="${BASE_KEYFRAME_ID}"])`);
    await expect(kfRows).toHaveCount(4);
    await expect(page.locator('[data-ui="keyframe-easing-badge"]')).toHaveText(["ease-in", "bezier", "steps"]);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #26: button seek/av/bangumi targets, BAS export, playback seek click & av click guard", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    // 监听外链弹窗：确保点击 av/bangumi 按钮时不会调用 window.open 或打开新标签页
    await page.addInitScript(() => {
      (window as unknown as { __openCalls: string[] }).__openCalls = [];
      window.open = ((url?: string | URL) => {
        (window as unknown as { __openCalls: string[] }).__openCalls.push(String(url ?? ""));
        return null;
      }) as typeof window.open;
    });
    let popupOpened = false;
    page.on("popup", () => {
      popupOpened = true;
    });

    await createFreshProject(page, `e2e-button-${Date.now()}`, "交互按钮目标演示");

    // 1. 先添加一个 10s 的文本弹幕撑开时间轴总时长至 10 秒，便于演示 5s 空降跳转
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const firstRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await firstRow.hover();
    await firstRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "样式" }).click();
    const durationInput = page.locator('#properties-tab-style input[type="number"]').first();
    await durationInput.fill("10000");
    await durationInput.press("Enter");
    await durationInput.blur();

    // 2. 添加 seek 跳转按钮（5s 空降）并上轨
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const seekRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await seekRow.hover();
    await seekRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();

    await page.locator('#properties-tab-identity input[placeholder*="按钮"]').fill("空降 5 秒");
    await page.locator('[data-ui="button-target-type"]').click();
    await page.getByRole("option", { name: /seek/ }).click();
    const seekTimeInput = page.locator('[data-ui="button-target-seek-time"]');
    await seekTimeInput.fill("5s");
    await seekTimeInput.press("Enter");
    await expect(seekTimeInput).toHaveValue("00:05.000");

    // 将按钮位置移到 (15%, 40%) 避免与其他元素重叠，并设时长 8000ms
    await page.getByRole("tab", { name: "变换" }).click();
    const transformInputs = page.locator("#properties-tab-transform input");
    await transformInputs.nth(0).fill("15%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("40%");
    await transformInputs.nth(1).press("Enter");
    await page.getByRole("tab", { name: "样式" }).click();
    await page.locator('#properties-tab-style input[type="number"]').first().fill("8000");
    await pauseForVideo();

    // 3. 添加 av 按钮（av=1714157, page=2, time=1m30s）并放到 (55%, 40%)
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const avRow = page.locator('[data-ui="resources-list"] .resource-item').nth(2);
    await avRow.hover();
    await avRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('#properties-tab-identity input[placeholder*="按钮"]').fill("跳转视频");
    await page.locator('[data-ui="button-target-type"]').click();
    await page.getByRole("option", { name: /BV \/ AV/ }).click();
    await page.locator('[data-ui="button-target-av-id"]').fill("1714157");
    await page.locator('[data-ui="button-target-av-page"]').fill("2");
    const avTimeInput = page.locator('[data-ui="button-target-av-time"]');
    await avTimeInput.fill("1m30s");
    await avTimeInput.press("Enter");
    await expect(avTimeInput).toHaveValue("01:30.000");

    await page.getByRole("tab", { name: "变换" }).click();
    await transformInputs.nth(0).fill("55%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("40%");
    await transformInputs.nth(1).press("Enter");
    await page.getByRole("tab", { name: "样式" }).click();
    await page.locator('#properties-tab-style input[type="number"]').first().fill("8000");
    await pauseForVideo();

    // 4. 添加 bangumi 按钮（seasonId=28228738, episodeId=317925, time=12s）放到 (55%, 70%)
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const bgmRow = page.locator('[data-ui="resources-list"] .resource-item').nth(3);
    await bgmRow.hover();
    await bgmRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('#properties-tab-identity input[placeholder*="按钮"]').fill("追番入口");
    await page.locator('[data-ui="button-target-type"]').click();
    await page.getByRole("option", { name: /bangumi/ }).click();
    await page.locator('[data-ui="button-target-bangumi-season"]').fill("28228738");
    await page.locator('[data-ui="button-target-bangumi-episode"]').fill("317925");
    const bgmTimeInput = page.locator('[data-ui="button-target-bangumi-time"]');
    await bgmTimeInput.fill("12s");
    await bgmTimeInput.press("Enter");
    await expect(bgmTimeInput).toHaveValue("00:12.000");

    await page.getByRole("tab", { name: "变换" }).click();
    await transformInputs.nth(0).fill("55%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("70%");
    await transformInputs.nth(1).press("Enter");
    await pauseForVideo();

    // 5. 导出 BAS 并用真实 public/bas.js 验证 seek / av / bangumi 全目标编译与解析
    const exportedBas = await exportBasFromEditor(page, "button-targets-check");
    expect(exportedBas).toContain("target = seek {");
    expect(exportedBas).toContain("time = 5s");
    expect(exportedBas).toContain("target = av {");
    expect(exportedBas).toContain("av = 1714157");
    expect(exportedBas).toContain("page = 2");
    expect(exportedBas).toContain("time = 90s");
    expect(exportedBas).toContain("target = bangumi {");
    expect(exportedBas).toContain("seasonId = 28228738");
    expect(exportedBas).toContain("episodeId = 317925");
    expect(exportedBas).toContain("time = 12s");
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(4);

    // 6. 播放态点击联调：点击 av 按钮被安全拦截不弹窗；点击 seek 按钮实时跳转到 5s！
    await page.locator('[data-ui="preview-panel"] button[title="从头播放"]').click();
    const avBtnInCanvas = page.locator("#danmaku .bas-danmaku-item-button", { hasText: "跳转视频" });
    const seekBtnInCanvas = page.locator("#danmaku .bas-danmaku-item-button", { hasText: "空降 5 秒" });
    await expect(avBtnInCanvas).toBeVisible();
    await expect(seekBtnInCanvas).toBeVisible();

    await avBtnInCanvas.click();
    const openCalls = await page.evaluate(() => (window as unknown as { __openCalls: string[] }).__openCalls);
    expect(openCalls).toEqual([]);
    expect(popupOpened).toBe(false);
    await pauseForVideo();

    // 点击 seek 按钮：播放头实时跳至 >= 00:05
    await seekBtnInCanvas.click();
    await expect(page.locator('[data-ui="preview-panel"]')).toContainText(/00:0[56789]:|00:0[56789]\./);
    await pauseForVideo();

    // 暂停恢复编辑态
    await page.locator('[data-ui="preview-panel"] button[title="暂停"]').click();
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #48: SVG import bakes nested 2D affine transforms & initial relative m without warnings", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-svg-affine-${Date.now()}`, "SVG 仿射变换演示");

    const affineSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
      '  <g transform="translate(10, 20) scale(2)">',
      '    <path id="abs_tri" d="M1 2 L3 4 H1 Z" fill="#00a1d6" />',
      '    <path id="rel_tri" d="m1 2 l2 2 h-2 z" fill="#fb7299" />',
      "  </g>",
      '  <g transform="translate(60, 50) rotate(30)">',
      '    <rect id="skewed_box" x="-10" y="-5" width="20" height="10" transform="skewX(15)" fill="#ffd700" />',
      '    <circle id="mirrored_dot" cx="12" cy="0" r="6" transform="scale(-1, 1)" fill="#ffffff" stroke="#112233" stroke-width="2" />',
      "  </g>",
      "</svg>"
    ].join("\n");

    await page.locator('[data-ui="import-svg-input"]').setInputFiles({
      name: "affine-shapes.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(affineSvg, "utf8")
    });

    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]')).toHaveCount(1);
    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(4);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await pauseForVideo();

    const exportedBas = await exportBasFromEditor(page, "svg-affine-check");
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(4);
    const absBox = computePathBoundingBox(String(parsed.defs[0]!.attrs.d));
    const relBox = computePathBoundingBox(String(parsed.defs[1]!.attrs.d));
    expect(relBox).toEqual(absBox);
    expect(relBox).toEqual({ minX: 12, minY: 24, maxX: 16, maxY: 28, width: 4, height: 4 });
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #92: def path flip/rotate bakes d & viewBox, syncs path node overlay, exports valid BAS, and undoes in one step", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-svg-flip-rotate-${Date.now()}`, "路径翻转与旋转");

    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const pathRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(pathRow).toBeVisible();
    await pathRow.hover();
    await pathRow.locator('button[aria-label="添加到新轨道"]').click();

    const pathDInput = page.locator('[data-ui="path-d-input"]');
    const viewBoxInput = page.locator('[data-ui="path-viewbox-input"]');
    await pathDInput.fill("M20 30 H120 V90 H20 Z");
    await viewBoxInput.fill("10 20 200 100");
    await viewBoxInput.blur();

    // Enter canvas path node editing mode before clicking flip/rotate
    await page.locator('[data-ui="toggle-path-node-edit"]').click();
    const overlay = page.locator('[data-ui="path-node-overlay"]');
    await expect(overlay).toBeVisible();
    await expect(page.locator('[data-ui="path-node-handle"]')).toHaveCount(4);

    // 1. Horizontal flip: preserves viewBox and syncs stage SVG & node overlay draft
    await page.locator('[data-ui="path-flip-horizontal"]').click();
    await expect(viewBoxInput).toHaveValue("10 20 200 100");
    await expect(pathDInput).toHaveValue("M200 30 H100 V90 H200 Z");
    await expect(page.locator("#danmaku .bas-danmaku-item-path svg path").first()).toHaveAttribute(
      "d",
      "M200 30 H100 V90 H200 Z"
    );
    await expect(overlay.locator("path").first()).toHaveAttribute("d", "M200 30 H100 V90 H200 Z");
    await pauseForVideo();

    // 2. Rotate 90° CW: swaps non-square viewBox width/height around center & updates overlay
    await page.locator('[data-ui="path-rotate-cw"]').click();
    await expect(viewBoxInput).toHaveValue("60 -30 100 200");
    await expect(pathDInput).toHaveValue("M150 160 L150 60 L90 60 L90 160 Z");
    await expect(page.locator("#danmaku .bas-danmaku-item-path svg").first()).toHaveAttribute(
      "viewBox",
      "60 -30 100 200"
    );
    await expect(overlay.locator("svg").first()).toHaveAttribute("viewBox", "60 -30 100 200");
    const rotatedStageSvgBox = (await page.locator("#danmaku .bas-danmaku-item-path svg").first().boundingBox())!;
    expect(rotatedStageSvgBox.height).toBeGreaterThan(rotatedStageSvgBox.width);
    await pauseForVideo();

    // 3. Rotate 90° CCW restores previous state, then vertical flip mirrors around viewBox center
    await page.locator('[data-ui="path-rotate-ccw"]').click();
    await expect(viewBoxInput).toHaveValue("10 20 200 100");
    await expect(pathDInput).toHaveValue("M200 30 L100 30 L100 90 L200 90 Z");

    await page.locator('[data-ui="path-flip-vertical"]').click();
    await expect(viewBoxInput).toHaveValue("10 20 200 100");
    await expect(pathDInput).toHaveValue("M200 110 L100 110 L100 50 L200 50 Z");

    // Rotate 90° CW once more so BAS export verifies non-square rotated viewBox
    await page.locator('[data-ui="path-rotate-cw"]').click();
    await expect(viewBoxInput).toHaveValue("60 -30 100 200");
    const expectedRotatedD = await pathDInput.inputValue();

    // 4. Single-step Ctrl+Z restores both d and viewBox atomically
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Control+z");
    await expect(viewBoxInput).toHaveValue("10 20 200 100");
    await expect(pathDInput).toHaveValue("M200 110 L100 110 L100 50 L200 50 Z");

    // Redo back to rotated state and export BAS
    await page.keyboard.press("Control+y");
    await expect(viewBoxInput).toHaveValue("60 -30 100 200");
    await expect(pathDInput).toHaveValue(expectedRotatedD);

    const exportedBas = await exportBasFromEditor(page, "svg-flip-rotate-check");
    expect(exportedBas).not.toMatch(/rotate[XYZ]|scale\s*=\s*-/);
    const parsed = parseBas(exportedBas);
    expect(parsed.defs.length).toBe(1);
    expect(parsed.defs[0]!.type).toBe("DefPath");
    expect(parsed.defs[0]!.attrs.viewBox).toBe("60 -30 100 200");
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
