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

test.describe("Canvas SVG Path Node & Bezier Control Point Editor (#60)", () => {
  test("edits path anchors with Shift constraint, drags Bezier control handles, keeps viewBox frozen, exits via Escape, and undoes in one step", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-svg-path-nodes-${Date.now()}`, "矢量路径节点编辑");

    // 1. 添加路径弹幕到时间轴，并切换为三角形预设
    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-path-preset="triangle"]').click();
    const pathDInput = page.locator('[data-ui="path-d-input"]');
    const viewBoxInput = page.locator('[data-ui="path-viewbox-input"]');
    await expect(pathDInput).toHaveValue("M50 5 L95 95 H5 Z");
    await expect(viewBoxInput).toHaveValue("0 0 100 100");
    await pauseForVideo();

    // 2. 双击画布上的路径弹幕进入节点编辑态（slowMo 下用 dispatchEvent("dblclick") 避免跨过系统双击间隔阈值）
    const target = page.locator(".transform-target").first();
    await expect(target).toBeVisible();
    await target.dispatchEvent("dblclick");

    const overlay = page.locator('[data-ui="path-node-overlay"]');
    const nodeEditToggle = page.locator('[data-ui="toggle-path-node-edit"]');
    const nodeHandles = page.locator('[data-ui="path-node-handle"]');
    await expect(overlay).toBeVisible();
    await expect(nodeEditToggle).toHaveAttribute("aria-pressed", "true");
    await expect(nodeHandles).toHaveCount(3);
    await expect(page.locator(".transform-selection-bounds")).toHaveCount(0);
    await pauseForVideo();

    // 3. 按住 Shift 水平向右拖拽三角形顶点 M50 5 -> 应实时刷新 DOM <path d>，松手提交且保持 viewBox 不变
    const topNodeBox = (await nodeHandles.nth(0).boundingBox())!;
    const startX = topNodeBox.x + topNodeBox.width / 2;
    const startY = topNodeBox.y + topNodeBox.height / 2;

    await page.keyboard.down("Shift");
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 40, startY + 6, { steps: 6 });

    const liveDraftD = await page.locator("#danmaku .bas-danmaku-item-path svg path").first().getAttribute("d");
    expect(liveDraftD).toBeTruthy();
    expect(liveDraftD).not.toBe("M50 5 L95 95 H5 Z");
    expect(liveDraftD).toMatch(/^M\d+(?:\.\d+)? 5 L95 95 H5 Z$/);

    await page.mouse.up();
    await page.keyboard.up("Shift");

    await expect(pathDInput).toHaveValue(liveDraftD!);
    await expect(viewBoxInput).toHaveValue("0 0 100 100");
    await pauseForVideo();

    // 4. 单次 Ctrl+Z 撤销恢复三角形原始路径
    await page.keyboard.press("Control+z");
    await expect(pathDInput).toHaveValue("M50 5 L95 95 H5 Z");
    await pauseForVideo();

    // 5. 改为三次贝塞尔曲线 C，拖拽控制柄 cp1 并用 Escape 退出节点编辑恢复常规选框
    await pathDInput.fill("M10 80 C25 10 75 10 90 80");
    await pathDInput.blur();

    const controlHandles = page.locator('[data-ui="path-control-handle"]');
    await expect(nodeHandles).toHaveCount(2);
    await expect(controlHandles).toHaveCount(2);

    const cp1Box = (await controlHandles.nth(0).boundingBox())!;
    const cp1X = cp1Box.x + cp1Box.width / 2;
    const cp1Y = cp1Box.y + cp1Box.height / 2;
    await page.mouse.move(cp1X, cp1Y);
    await page.mouse.down();
    await page.mouse.move(cp1X + 24, cp1Y + 30, { steps: 6 });
    await page.mouse.up();

    const updatedBezierD = await pathDInput.inputValue();
    expect(updatedBezierD).not.toBe("M10 80 C25 10 75 10 90 80");
    expect(updatedBezierD).toMatch(/^M10 80 C[\d.-]+ [\d.-]+ 75 10 90 80$/);
    await pauseForVideo();

    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    await expect(nodeEditToggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".transform-selection-bounds")).toBeVisible();

    await page.keyboard.press("Control+z");
    await expect(pathDInput).toHaveValue("M10 80 C25 10 75 10 90 80");

    // 6. 通过属性面板切换按钮进入节点编辑，并验证点击画布空白处退出并恢复常规选框
    await nodeEditToggle.click();
    await expect(overlay).toBeVisible();
    await expect(nodeEditToggle).toHaveAttribute("aria-pressed", "true");
    const stageBox = (await page.locator("#danmaku").boundingBox())!;
    await page.mouse.click(stageBox.x + stageBox.width * 0.7, stageBox.y + stageBox.height * 0.7);
    await expect(overlay).toHaveCount(0);
    await expect(nodeEditToggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".transform-selection-bounds")).toBeVisible();

    await holdEndFrame();
    expect(pageErrors, `Unexpected page errors: ${pageErrors.map(e => e.message).join("; ")}`).toEqual([]);
    expect(testInfo.status).toBe("passed");
  });

  test("inserts midpoint nodes, converts segments between line and Bezier curve, toggles closed Z, deletes selected node without deleting clip, and isolates shared instances (#87)", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-svg-path-topo-${Date.now()}`, "矢量路径拓扑编辑");

    // 1. 添加路径弹幕到两条轨道（共享同一母版 PathDanmu，矩形预设 M0 0 H100 V100 H0 Z）
    await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();

    const timelineClips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(timelineClips).toHaveCount(2);
    await timelineClips.nth(0).click();
    await page.locator('[data-path-preset="rect"]').click();

    const pathDInput = page.locator('[data-ui="path-d-input"]');
    const viewBoxInput = page.locator('[data-ui="path-viewbox-input"]');
    await expect(pathDInput).toHaveValue("M0 0 H100 V100 H0 Z");
    await expect(viewBoxInput).toHaveValue("0 0 100 100");
    await pauseForVideo();

    // 2. 进入节点编辑态，验证显示 4 个节点与 4 个线段中点手柄
    await page.locator('[data-ui="toggle-path-node-edit"]').click();
    const overlay = page.locator('[data-ui="path-node-overlay"]');
    const nodeHandles = page.locator('[data-ui="path-node-handle"]');
    const midpointHandles = page.locator('[data-ui="path-segment-midpoint"]');
    const controlHandles = page.locator('[data-ui="path-control-handle"]');
    const toolbar = page.locator('[data-ui="path-node-toolbar"]');
    await expect(overlay).toBeVisible();
    await expect(toolbar).toBeVisible();
    await expect(nodeHandles).toHaveCount(4);
    await expect(midpointHandles).toHaveCount(4);

    // 3. 点击顶边（segmentIndex=1）中点插点 -> 变为 5 个节点且新节点处于选中态
    await midpointHandles.nth(0).click();
    await expect(pathDInput).toHaveValue("M0 0 L50 0 L100 0 V100 H0 Z");
    await expect(nodeHandles).toHaveCount(5);
    await expect(nodeHandles.nth(1)).toHaveAttribute("data-selected", "true");
    await expect(viewBoxInput).toHaveValue("0 0 100 100");
    await pauseForVideo();

    // 4. 点击工具栏直/曲切换，将新段转为三次贝塞尔曲线 C 并暴露 2 个控制柄
    const curveToggle = page.locator('[data-ui="path-toggle-curve"]');
    await expect(curveToggle).toBeEnabled();
    await curveToggle.click();
    await expect(pathDInput).toHaveValue("M0 0 C16.667 0 33.333 0 50 0 L100 0 V100 H0 Z");
    await expect(curveToggle).toHaveAttribute("aria-pressed", "true");
    await expect(controlHandles).toHaveCount(2);
    await pauseForVideo();

    // 5. 点击工具栏闭合切换（Z），再切换回闭合态
    const closedToggle = page.locator('[data-ui="path-toggle-closed"]');
    await expect(closedToggle).toHaveAttribute("aria-pressed", "true");
    await closedToggle.click();
    await expect(pathDInput).toHaveValue("M0 0 C16.667 0 33.333 0 50 0 L100 0 V100 H0");
    await expect(closedToggle).toHaveAttribute("aria-pressed", "false");
    await closedToggle.click();
    await expect(pathDInput).toHaveValue("M0 0 C16.667 0 33.333 0 50 0 L100 0 V100 H0 Z");
    await pauseForVideo();

    // 6. 选中刚插入的节点（index=1），按 Delete 仅删除该节点而不误删时间轴片段
    await nodeHandles.nth(1).click();
    await expect(nodeHandles.nth(1)).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("Delete");
    await expect(timelineClips).toHaveCount(2);
    await expect(nodeHandles).toHaveCount(4);
    await expect(pathDInput).toHaveValue("M0 0 L100 0 V100 H0 Z");
    await pauseForVideo();

    // 7. 退出节点编辑，验证 Ctrl+Z 单步撤销与共享兄弟片段隔离
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);

    await page.keyboard.press("Control+z");
    await expect(pathDInput).toHaveValue("M0 0 C16.667 0 33.333 0 50 0 L100 0 V100 H0 Z");

    // 8. 导出 BAS 并通过真实 public/bas.js 解析校验
    await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    const previewBas = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    const parsed = parseBas(previewBas);
    expect(parsed.defs.length).toBe(2);
    await exportDialog.getByRole("button", { name: "取消" }).click();

    // 切到兄弟片段 2，确认其路径仍保持原始矩形未受影响
    await timelineClips.nth(1).click();
    await expect(pathDInput).toHaveValue("M0 0 H100 V100 H0 Z");

    await holdEndFrame();
    expect(pageErrors, `Unexpected page errors: ${pageErrors.map(e => e.message).join("; ")}`).toEqual([]);
    expect(testInfo.status).toBe("passed");
  });
});
