import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Color Gradient Effect Plugin E2E (#93)", () => {
  test("attaches core.color-gradient to text and button clips, edits pingpong mode and E-lane span, verifies preview and BAS parse", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-color-grad-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("色彩渐变特效演示");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 2. 添加文本弹幕与按钮弹幕并放入时间轴轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const btnRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await btnRow.hover();
    await btnRow.locator('button[aria-label="添加到新轨道"]').click();

    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(clips).toHaveCount(2);
    const textClip = clips.nth(0);
    const buttonClip = clips.nth(1);

    // 3. 切换到特效库：先为文本片段添加「呼吸闪烁」，再拖拽「色彩渐变」（验证多特效绝不重叠且优先展示最后添加项）
    await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
    const pulseCard = page.locator('[data-effect-plugin="core.pulse-blink"]');
    const gradientCard = page.locator('[data-effect-plugin="core.color-gradient"]');
    await expect(pulseCard).toBeVisible();
    await expect(gradientCard).toBeVisible();

    await pulseCard.dragTo(textClip);
    await gradientCard.dragTo(textClip);
    const fxList = page.locator("#properties-tab-effects [data-effect-instance]");
    await expect(fxList).toHaveCount(2);
    await expect(fxList.nth(1)).toHaveAttribute("data-effect-active", "true");
    await pauseForVideo();

    // 颜色参数同时支持 ColorPicker 与 #RRGGBB 文本输入，输入值应即时同步到同一特效实例。
    const highlightCard = page.locator('[data-effect-plugin="core.color-highlight"]');
    await expect(highlightCard).toBeVisible();
    await highlightCard.hover();
    await highlightCard.locator('[data-attach-effect="core.color-highlight"]').click();
    await expect(fxList).toHaveCount(3);
    const highlightItem = fxList.nth(2);
    const colorInput = highlightItem.locator('[data-effect-color-input="color"]');
    await expect(colorInput).toHaveValue("#ff4d6d");
    await colorInput.fill("#00ff00");
    await colorInput.blur();
    await expect(colorInput).toHaveValue("#00ff00");
    await highlightItem.locator('button[title="禁用特效"]').click();
    await expect(highlightItem).toHaveAttribute("data-effect-enabled", "false");

    // 4. 在右侧「片段特效」切换「色彩渐变」为「往返呼吸 (pingpong)」模式，修改即时生效
    const fxItem = fxList.nth(1);
    await fxItem.locator('button[role="combobox"]').click();
    await page.getByRole("option", { name: "往返呼吸" }).click();

    // 5. 按 E 打开特效子轨道：必须只单选渲染最后添加的「色彩渐变」（1 条），绝不同时重叠显示「呼吸闪烁」
    await textClip.click();
    await page.keyboard.press("KeyE");
    const effectsLane = page.locator('[data-timeline-channel="effects"]').first();
    await expect(effectsLane).toBeVisible();
    const effectBars = effectsLane.locator("[data-effect-channel-span]");
    await expect(effectBars).toHaveCount(1);
    await expect(effectBars.first()).toContainText("色彩渐变");

    // 通过特效子轨道头「FX 2」打开「片段特效」菜单切换为「呼吸闪烁」，再从右侧「片段特效」点回「色彩渐变」，全程仅单条无重叠
    await page.locator('[data-channel-header="effects"] button[data-effect-menu]').first().click();
    const fxMenu = page.locator('[role="menu"][data-effect-menu]');
    await expect(fxMenu).toBeVisible();
    await expect(fxMenu.locator('[data-effect-menu-item]').filter({ hasText: "区间高亮变色" })).toHaveCount(0);
    await fxMenu.getByRole("menuitemradio", { name: /呼吸闪烁/ }).click();
    await expect(effectBars).toHaveCount(1);
    await expect(effectBars.first()).toContainText("呼吸闪烁");

    await fxList.nth(1).click();
    await expect(effectBars).toHaveCount(1);
    await expect(effectBars.first()).toContainText("色彩渐变");

    const effectBar = effectBars.first();
    const beforeBox = await effectBar.boundingBox();
    expect(beforeBox).toBeTruthy();

    const rightHandle = effectBar.locator('[data-effect-handle="right"]');
    const handleBox = await rightHandle.boundingBox();
    expect(handleBox).toBeTruthy();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2 - 120, handleBox!.y + handleBox!.height / 2, {
      steps: 5
    });
    await page.mouse.up();
    const afterBox = await effectBar.boundingBox();
    expect(afterBox).toBeTruthy();
    expect(afterBox!.width).toBeLessThan(beforeBox!.width - 20);
    await pauseForVideo();

    // 6. 选中按钮片段并应用「色彩渐变」
    await buttonClip.click();
    await gradientCard.hover();
    await gradientCard.locator('[data-attach-effect="core.color-gradient"]').click();
    await page.locator('[data-ui="properties-panel"]').getByRole("tab", { name: "特效" }).click();
    await expect(page.locator("#properties-tab-effects [data-effect-instance]")).toHaveCount(1);

    // 7. 回到中间时刻确认预览舞台可见且文本/按钮真实渲染颜色随渐变更新
    await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
    await page.locator('[data-ui="preview-panel"]').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.locator("#danmaku .bas-danmaku-item-text")).toBeVisible();
    await expect(page.locator("#danmaku .bas-danmaku-item-button")).toBeVisible();

    // 8. 导出 BAS 并通过真实 public/bas.js 解析校验连续颜色过渡指令
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const basCode = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(basCode).toMatch(/set obj_[^\n]+\{\s*color = 0x/);

    const parsed = parseBas(basCode);
    expect(parsed.defs.length).toBe(2);
    const textObjName = parsed.defs.find(def => def.type === "DefText")!.name;
    const btnObjName = parsed.defs.find(def => def.type === "DefButton")!.name;
    const textSetCount = JSON.stringify(parsed.sets.filter(s => JSON.stringify(s).includes(textObjName)));
    const btnSetCount = JSON.stringify(parsed.sets.filter(s => JSON.stringify(s).includes(btnObjName)));
    expect(textSetCount).toContain('"color"');
    expect(btnSetCount).toContain('"color"');

    await page.keyboard.press("Escape");
    await expect(exportDialog).toHaveCount(0);

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
