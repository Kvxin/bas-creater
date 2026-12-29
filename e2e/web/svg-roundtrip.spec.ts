import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const loadSvg = (page: Page, xml: string) => page.locator('[data-ui="import-svg-input"]').setInputFiles({
  name: "badge.svg", mimeType: "image/svg+xml", buffer: Buffer.from(xml)
});

const download = async (page: Page, trigger: Locator) => {
  const pending = page.waitForEvent("download");
  await trigger.click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("icon_blue.svg");
  return readFile(await file.path(), "utf8");
};

test.beforeEach(async ({ page }) => {
  await installWebDirectoryPickerBridge(page, `svg-roundtrip-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("SVG 往返");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
});

test("#129: import styled SVG instances, check actual stage geometry and undo the group", async ({ page }) => {
  await loadSvg(page, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100">
    <style>.cls-1 {fill:#00a1d6; stroke:cornflowerblue; stroke-width:2} .layer > use {color:hsl(120 100% 50%)}</style>
    <defs><path class="cls-1" id="mark" d="M0 0 L20 0 L0 20 Z"/><linearGradient id="unused"/>
      <symbol id="badge" viewBox="0 0 10 10"><path d="M0 0 L10 10 L10 0 Z" stroke="white" fill="currentColor"/></symbol>
    </defs>
    <g class="layer" transform="translate(10 5)"><use href="#mark" x="5" y="10" transform="scale(2)"/>
      <use xlink:href="#badge" x="80" y="10" width="80" height="40"/></g>
  </svg>`);
  const resources = page.locator('[data-ui="resources-list"] .resource-item');
  const group = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
  const paths = page.locator("#danmaku .bas-danmaku-item-path svg path");
  await expect(paths).toHaveCount(2);
  await expect(resources).toHaveCount(2);
  await expect(group).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const shapes = await paths.evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node);
    return [node.parentElement?.getAttribute("viewBox"), node.getAttribute("d"), style.fill, style.stroke, style.strokeWidth];
  }));
  expect(shapes).toEqual(expect.arrayContaining([
    ["0 0 200 100", "M20 25 L60 25 L20 65 Z", "rgb(0, 161, 214)", "rgb(100, 149, 237)", "4px"],
    ["0 0 200 100", "M110 15 L150 55 L150 15 Z", "rgb(0, 255, 0)", "rgb(255, 255, 255)", "4px"]
  ]));
  await pauseForVideo();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(group).toHaveCount(0);
  await expect(resources).toHaveCount(0);
  await expect(paths).toHaveCount(0);
  await holdEndFrame();
});

test("#129: download the edited clip from both SVG actions, reimport and isolate the master", async ({ page }) => {
  const original = "M50 10 L90 90 L10 90 Z";
  await loadSvg(page, `<svg viewBox="0 0 100 100"><path data-name="icon:blue.svg" d="${original}" fill="#123456"
    stroke="#0099ff" stroke-width="2" stroke-opacity="0.45"/></svg>`);
  const button = page.locator('[data-ui="path-export-svg"]');
  await expect(button).toHaveAccessibleName("导出 SVG");
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await page.locator('[data-ui="toggle-path-node-edit"]').click();
  const box = (await page.locator('[data-ui="path-node-handle"]').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2 + 8, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  const input = page.locator('[data-ui="path-d-input"]');
  await expect(input).not.toHaveValue(original);
  const edited = await input.inputValue();
  await page.locator('[aria-controls="properties-tab-style"]').click();
  await page.locator('button[aria-label="Fill color"]').click();
  const hex = page.getByLabel("Hex color");
  await hex.fill("ff6699");
  await hex.press("Enter");
  await page.keyboard.press("Escape");
  await page.locator('[aria-controls="properties-tab-identity"]').click();
  const xml = await download(page, button);
  expect(xml).toContain(`d="${edited}"`);
  expect(xml).toContain('fill="#ff6699"');
  expect(xml).toContain('stroke="#0099ff"');
  expect(xml).toContain('stroke-opacity="0.45"');
  await row.click({ button: "right" });
  const action = page.getByText("导出 SVG", { exact: true });
  await expect(action).toBeVisible();
  expect(await download(page, action)).toBe(xml);
  await row.click();
  await expect(input).toHaveValue(original);
  const master = await download(page, button);
  expect(master).toContain(`d="${original}"`);
  expect(master).toContain('fill="#123456"');
  await loadSvg(page, xml);
  await expect(input).toHaveValue(edited);
  const paths = page.locator("#danmaku .bas-danmaku-item-path svg path");
  await expect(paths).toHaveCount(2);
  for (const path of await paths.all()) {
    await expect(path).toHaveAttribute("d", edited);
    await expect(path).toHaveCSS("fill", "rgb(255, 102, 153)");
    await expect(path).toHaveCSS("stroke", "rgba(0, 153, 255, 0.45)");
    await expect(path).toHaveCSS("stroke-width", "2px");
  }
  await row.click({ button: "right" });
  expect(await download(page, action)).toBe(master);
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  await page.locator('[data-ui="resources-list"] .resource-item').last().click({ button: "right" });
  await expect(page.getByText("重命名", { exact: true })).toBeVisible();
  await expect(action).toHaveCount(0);
  await holdEndFrame();
});

test("#129: SVG download errors leave the path available for retry", async ({ page }) => {
  await loadSvg(page, '<svg><path data-name="icon:blue" d="M0 0 H10 V20 Z"/></svg>');
  const button = page.locator('[data-ui="path-export-svg"]');
  await expect(button).toBeVisible();
  await button.evaluate(el => {
    const create = URL.createObjectURL;
    try {
      URL.createObjectURL = data => {
        if (data instanceof Blob && data.type.startsWith("image/svg+xml")) throw new Error("SVG download unavailable");
        return create(data);
      };
      (el as HTMLButtonElement).click();
    } finally {
      URL.createObjectURL = create;
    }
  });
  await expect(page.locator('[data-ui="app-dialog"]')).toContainText("导出 SVG 失败：SVG download unavailable");
  await page.locator('[data-ui="app-dialog-confirm"]').click();
  expect(await download(page, button)).toContain('d="M0 0 H10 V20 Z"');
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(0);
  await holdEndFrame();
});
