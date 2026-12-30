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

  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
};

test("#126 previews and applies a preset and an instance path, plays, edits and undoes", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await createFreshProject(page, `e2e-follow-${Date.now()}`, "沿路径运动");
  const ui = (id: string) => page.locator(`[data-ui="${id}"]`);
  const add = async (name: string) => {
    await ui("resources-header").locator(`button[title="添加${name}弹幕"]`).click();
    const row = ui("resources-list").locator(".resource-item").last();
    await row.hover();
    await row.locator('button[aria-label="添加到新轨道"]').click();
  };
  await add("路径");
  await ui("path-d-input").fill("M1 1Z M5 85 C5 0 95 0 95 85 M10 10H90");
  await ui("path-d-input").blur();
  await page.getByRole("tab", { name: "动画" }).click();
  await ui("follow-path").click();
  await expect(ui("follow-ghost")).toBeVisible();
  expect(await ui("follow-ghost").evaluate(node => {
    const stage = document.querySelector<HTMLElement>("#danmaku .bas-danmaku")!;
    const ghost = node.getBoundingClientRect();
    const box = stage.getBoundingClientRect();
    return [stage.offsetWidth, stage.offsetHeight, box.width - ghost.width, box.height - ghost.height];
  })).toEqual([800, 450, 0, 0]);
  await expect(ui("follow-orient")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(ui("follow-ghost")).toHaveCount(0);
  await add("文本");
  await page.getByRole("tab", { name: "动画" }).click();
  await expect(ui("follow-path")).toBeVisible({ timeout: 3000 });
  await ui("follow-path").click();
  await expect(ui("follow-ghost")).toBeVisible();
  const line = ui("follow-ghost").locator("polyline");
  const initial = await line.getAttribute("points");
  await ui("follow-width").fill("300");
  await expect(line).not.toHaveAttribute("points", initial!);
  await ui("follow-height").fill("300");
  await ui("follow-endProgress").fill("0");
  await expect(ui("follow-apply")).toBeDisabled();
  await ui("follow-endProgress").fill("100");
  await ui("follow-sampling").click();
  await page.locator('[role="option"][data-value="fixed"]').click();
  await ui("follow-segments").fill("20");
  await ui("follow-orient").click();
  await expect(ui("follow-heading")).toHaveCount(2);
  await ui("follow-offset").fill("-90");
  await ui("follow-apply").click();
  await expect(ui("follow-ghost")).toHaveCount(0);
  await expect(ui("motion-path-overlay")).toBeVisible();
  const waypoints = ui("motion-path-waypoint");
  await expect(waypoints).toHaveCount(21);
  await expect(ui("motion-path-speed-dot").first()).toBeVisible();
  await page.locator(".preview-play-button").click();
  const motion = await page.evaluate(async () => {
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < 850) {
      await new Promise(requestAnimationFrame);
      const text = document.querySelector("#danmaku .bas-danmaku-item-text")!;
      const m = new DOMMatrix(getComputedStyle(text).transform);
      samples.push({ x: m.e, y: m.f, angle: Math.atan2(m.b, m.a) * 180 / Math.PI });
    }
    return samples;
  });
  await page.locator(".preview-play-button").click();
  expect(motion.length).toBeGreaterThan(5);
  expect(motion[motion.length - 1]!.angle - motion[0]!.angle).toBeGreaterThan(30);
  for (const p of motion) {
    const theta = p.angle * Math.PI / 180;
    expect(Math.abs(p.x - 400 - Math.cos(theta) * 150)).toBeLessThan(3);
    expect(Math.abs(p.y - 225 - Math.sin(theta) * 150)).toBeLessThan(3);
  }
  // 选取远离当前文字缩放手柄的非当前路点，确认只改该帧。
  const handle = waypoints.nth(9);
  await handle.click({ trial: true });
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 36, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await handle.boundingBox())!.x).toBeGreaterThan(box.x + 30);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await handle.boundingBox())!.x).toBeCloseTo(box.x, 0);
  await waypoints.nth(3).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(waypoints).toHaveCount(0);
  await ui("follow-path").click();
  await ui("follow-path-tab").click();
  await expect(ui("follow-source")).toContainText("片段");
  await expect(ui("follow-subpath")).toContainText("子路径 2");
  await ui("follow-subpath").click();
  await page.getByRole("option", { name: "子路径 3" }).click();
  await expect(ui("follow-subpath")).toContainText("子路径 3");
  await ui("follow-source").click();
  await page.getByRole("option", { name: /素材/ }).click();
  await expect(ui("follow-subpath")).toHaveCount(0);
  await ui("follow-source").click();
  await page.getByRole("option", { name: /片段/ }).click();
  await expect(ui("follow-subpath")).toContainText("子路径 2");
  await ui("follow-playhead").click();
  expect(Number(await ui("follow-startMs").inputValue())).toBeGreaterThan(0);
  await ui("follow-full").click();
  await expect(ui("follow-startMs")).toHaveValue("0");
  await expect(line).toBeVisible();
  const error = await line.evaluate(node => {
    const ghost = node as SVGPolylineElement;
    const drawing = document.querySelector<SVGPathElement>("#danmaku .bas-danmaku-item-path svg path")!;
    const a = ghost.points[0]!.matrixTransform(ghost.getScreenCTM()!);
    const b = new DOMPoint(5, 85).matrixTransform(drawing.getScreenCTM()!);
    return Math.hypot(a.x - b.x, a.y - b.y);
  });
  expect(error).toBeLessThan(0.1);
  const forward = await line.getAttribute("points");
  await ui("follow-reverse").click();
  await expect(line).not.toHaveAttribute("points", forward!);
  await ui("follow-apply").click();
  await expect(ui("motion-path-overlay")).toBeVisible();
  await expect(waypoints.nth(5)).toBeVisible();
  await ui("editor-shell").getByRole("button", { name: "导出", exact: true }).click();
  const code = await ui("bas-export-preview").inputValue();
  expect(parseBas(code).defs).toHaveLength(2);
  await ui("bas-export-dialog").getByRole("button", { name: "取消" }).click();
  await expect(ui("bas-export-dialog")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(waypoints).toHaveCount(0);
  await add("按钮");
  await page.getByRole("tab", { name: "内容" }).click();
  await ui("parent-clip-select").click();
  await page.getByRole("option").last().click();
  await page.getByRole("tab", { name: "动画" }).click();
  await ui("follow-path").click();
  await expect(ui("follow-panel")).toContainText("按父级局部坐标生成");
  await expect(ui("follow-orient")).toHaveCount(0);
  await expect(ui("follow-ghost").locator("g").first()).toHaveAttribute("transform", /^matrix\(/);
  await ui("follow-anchor").click();
  await page.locator('[role="option"][data-value="current"]').click();
  const childError = await line.evaluate(node => {
    const ghost = node as SVGPolylineElement;
    const start = ghost.points[0]!.matrixTransform(ghost.getScreenCTM()!);
    const child = document.querySelector("#danmaku .bas-danmaku-item-button")!.getBoundingClientRect();
    return Math.hypot(start.x - child.left, start.y - child.top);
  });
  expect(childError).toBeLessThan(0.1);
  await ui("follow-path-tab").click();
  await expect(ui("follow-apply")).toBeDisabled();
  await expect(ui("follow-panel")).toContainText("源和目标都须独立于父级");
  await page.keyboard.press("Escape");
  await expect(ui("follow-panel")).toHaveCount(0);
  expect(errors).toEqual([]);
  await holdEndFrame();
});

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
    await expect(page.locator('[data-ui="follow-path"]')).toBeDisabled();
    await expect(page.locator('[data-ui="follow-path"]')).toHaveAttribute("title", "请先解锁目标轨道");
    await expect(page.locator('[data-ui="follow-path"]')).toHaveCSS("pointer-events", "auto");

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
