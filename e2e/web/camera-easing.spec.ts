import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const jumpPlayheadTo = async (page: import("@playwright/test").Page, timecode: string) => {
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const input = page.locator('[data-ui="preview-timecode-input"]');
  await expect(input).toBeVisible();
  await input.fill(timecode);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
};

test("Issue #98: camera keyframes support presets, cubic-bezier overshoot, steps, undo, BAS export, and persistence", async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", err => errors.push(err));

  const workspace = `camera-easing-${Date.now()}`;
  await installWebDirectoryPickerBridge(page, workspace);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("摄像机缓动");
  await selectProjectFolder(page);
  await expect(page.getByText(workspace)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editor = page.locator('[data-ui="editor-shell"]');
  await expect(editor).toBeVisible();

  // 1. 添加 3D 文本弹幕与摄像机片段
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const textRow = page.locator('[data-ui="resources-list"] .resource-item').first();
  await textRow.hover();
  await textRow.locator('button[aria-label="添加到新轨道"]').click();
  await page.getByRole("tab", { name: "变换" }).click();
  await page.locator('[data-ui="danmu-3d-toggle"]').click();

  await page.locator('[data-ui="add-camera"]').click();
  const camProps = page.locator('[data-ui="camera-properties"]');
  await expect(camProps).toBeVisible();

  // 2. 切到摄像机关键帧页签，在 1000ms 添加关键帧并设置 camX = 40
  await camProps.getByRole("tab", { name: "关键帧" }).click();
  await page.locator('[data-ui="camera-add-keyframe"]').click();
  const camXKfInput = camProps.locator('[data-kf-input="camX"]');
  await camXKfInput.fill("40");
  await camXKfInput.press("Enter");
  await camXKfInput.blur();

  // 3. 选择预设 ease-out 与快捷弹性曲线 back-out，验证在镜头页签 500ms 产生过冲 (> 40)
  await camProps.locator('[data-ui="keyframe-easing-select"]').click();
  await page.getByRole("option", { name: /ease-out/ }).click();
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("ease-out");
  await expect(camProps.locator('[data-ui="bezier-readout"]')).toHaveText("0, 0, 0.58, 1");

  await camProps.locator('[data-bezier-quick="back-out"]').click();
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("bezier");
  await expect(camProps.locator('[data-ui="bezier-readout"]')).toHaveText("0.34, 1.56, 0.64, 1");
  await pauseForVideo();

  await camProps.getByRole("tab", { name: "镜头" }).click();
  await jumpPlayheadTo(page, "500ms");
  const overshootCamX = Number(await camProps.locator('[data-camera-field="camX"]').inputValue());
  expect(overshootCamX).toBeGreaterThan(40);
  await pauseForVideo();

  // 4. 切换为 steps(4, end)，验证 240ms -> 0、250ms -> 10 的离散阶梯跳变
  await camProps.getByRole("tab", { name: "关键帧" }).click();
  await camProps.locator("[data-keyframe-row]").last().click();
  await camProps.locator('[data-ui="keyframe-easing-select"]').click();
  await page.getByRole("option", { name: /steps/ }).click();
  await expect(camProps.locator('[data-ui="steps-easing-editor"]')).toBeVisible();
  await expect(camProps.locator('[data-ui="steps-readout"]')).toHaveText("steps(4, end)");
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("steps");
  await pauseForVideo();

  await camProps.getByRole("tab", { name: "镜头" }).click();
  await jumpPlayheadTo(page, "240ms");
  await expect(camProps.locator('[data-camera-field="camX"]')).toHaveValue("0");
  await jumpPlayheadTo(page, "250ms");
  await expect(camProps.locator('[data-camera-field="camX"]')).toHaveValue("10");

  // 5. 验证单步撤销回到 back-out，再改回 steps(4, end) 并导出 BAS 解析校验
  await camProps.getByRole("tab", { name: "关键帧" }).click();
  await page.keyboard.press("Control+z");
  await camProps.locator("[data-keyframe-row]").last().click();
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("bezier");
  await expect(camProps.locator('[data-ui="bezier-readout"]')).toHaveText("0.34, 1.56, 0.64, 1");

  await camProps.locator('[data-ui="keyframe-easing-select"]').click();
  await page.getByRole("option", { name: /steps/ }).click();
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("steps");

  await editor.getByRole("button", { name: "导出", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-ui="bas-export-save"]').click();
  const downloadedPath = await (await downloadPromise).path();
  const basCode = fs.readFileSync(downloadedPath!, "utf8");
  const parsed = parseBas(basCode);
  expect(parsed.defs).toHaveLength(1);
  expect(parsed.sets.length).toBeGreaterThan(0);
  for (const xTarget of ["-10%", "-20%", "-30%", "-40%"]) {
    expect(basCode).toContain(`x = ${xTarget}`);
  }

  // 6. 返回列表并刷新页面，验证摄像机关键帧 easing 持久化
  await editor.locator('button[aria-label="返回项目列表"]').click();
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: "摄像机缓动" }).first().click();
  await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="camera"]').first().click();
  await camProps.getByRole("tab", { name: "关键帧" }).click();
  await camProps.locator("[data-keyframe-row]").last().click();
  await expect(camProps.locator('[data-ui="keyframe-easing-badge"]').first()).toHaveText("steps");
  await expect(camProps.locator('[data-ui="steps-readout"]')).toHaveText("steps(4, end)");
  await holdEndFrame();

  expect(errors).toEqual([]);
  expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
});
