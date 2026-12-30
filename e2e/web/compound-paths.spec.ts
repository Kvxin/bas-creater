import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const start = async (page: Page) => {
  await installWebDirectoryPickerBridge(page, `paths-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("路径编辑");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
};

const clips = (page: Page) => page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
const paths = (page: Page) => page.locator("#danmaku .bas-danmaku-item-path svg path");
const confirm = (page: Page) => page.locator('[data-ui="app-dialog-confirm"]').click();

test("#131 merge imported paths, split from canvas, undo each operation and animate one piece", async ({ page }) => {
  test.setTimeout(120_000);
  await start(page);
  await page.locator('[data-ui="import-svg-input"]').setInputFiles({
    name: "pieces.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 100"><path d="M10 10H70V80H10Z"/><path d="M140 15H220V85H140Z"/></svg>'
    )
  });
  await clips(page).first().dblclick();
  await expect(clips(page)).toHaveCount(2);
  await expect(paths(page)).toHaveCount(2);
  const assets = page.locator('[data-ui="resources-list"] .resource-item');
  const ids = () => clips(page).evaluateAll(nodes => nodes.map(n => n.getAttribute("data-clip-id")));
  const originalIds = await ids();
  await expect(assets).toHaveCount(2);
  const geometry = () =>
    paths(page).evaluateAll(nodes =>
      nodes
        .flatMap(element => {
          const path = element as SVGPathElement;
          const stage = document.querySelector("#danmaku")!.getBoundingClientRect();
          const matrix = path.getScreenCTM()!;
          return Array.from(path.getAttribute("d")!.matchAll(/M[^M]+/g), match => {
            const contour = path.cloneNode() as SVGPathElement;
            contour.setAttribute("d", match[0]);
            path.parentNode!.appendChild(contour);
            const b = contour.getBBox();
            contour.remove();
            return [
              matrix.a * b.x + matrix.e - stage.x,
              matrix.d * b.y + matrix.f - stage.y,
              matrix.a * b.width,
              matrix.d * b.height
            ];
          });
        })
        .sort((a, b) => a[0]! - b[0]!)
    );
  const baseline = await geometry();
  expect(baseline).toHaveLength(2);
  const checkGeometry = async (expected = baseline) => {
    const after = await geometry();
    expect(after).toHaveLength(2);
    after.flat().forEach((v, i) => expect(Math.abs(v - expected.flat()[i]!)).toBeLessThan(0.1));
  };
  await clips(page).first().click();
  await clips(page)
    .last()
    .click({ modifiers: ["Control"] });
  // 导入的图元共用整个 SVG 视口；从上层选框打开菜单。
  await page.locator(".transform-target").last().click({ button: "right", timeout: 8000 });
  await page.getByText("合并所选路径", { exact: true }).click({ timeout: 8000 });
  await page.locator('[data-ui="app-dialog-cancel"]').click();
  expect(await ids()).toEqual(originalIds);
  await clips(page).first().click({ button: "right" });
  await page.getByText("合并所选路径", { exact: true }).click();
  await confirm(page);
  await expect(clips(page)).toHaveCount(1);
  await expect(assets).toHaveCount(3);
  const mergedIds = await ids();
  await expect(paths(page)).toHaveCount(1);
  await checkGeometry();
  await pauseForVideo();
  await page.keyboard.press("Control+z");
  await expect(paths(page)).toHaveCount(2);
  await expect(assets).toHaveCount(2);
  expect(await ids()).toEqual(originalIds);
  await checkGeometry();
  await page.keyboard.press("Control+Shift+z");
  await expect(paths(page)).toHaveCount(1);
  await clips(page).first().click({ button: "right" });
  await page.getByText("拆分为独立子路径", { exact: true }).click({ timeout: 8000 });
  await page.locator('[data-ui="app-dialog-cancel"]').click();
  expect(await ids()).toEqual(mergedIds);
  await page.locator(".transform-target").first().click({ button: "right" });
  await page.getByText("拆分为独立子路径", { exact: true }).click();
  await expect(page.locator('[data-ui="app-dialog"]')).toContainText("孔洞");
  await confirm(page);
  await expect(paths(page)).toHaveCount(2);
  await expect(assets).toHaveCount(5);
  await checkGeometry();
  await page.keyboard.press("Control+z");
  await expect(paths(page)).toHaveCount(1);
  await expect(assets).toHaveCount(3);
  expect(await ids()).toEqual(mergedIds);
  await clips(page).first().click();
  await page.locator('[data-ui="split-subpaths"]').click();
  await confirm(page);
  await expect(clips(page)).toHaveCount(2);
  await expect(paths(page)).toHaveCount(2);
  await checkGeometry();
  const target = page.locator(".transform-target").first();
  const b = (await target.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 20, b.y + b.height / 2 + 15, { steps: 5 });
  await page.mouse.up();
  const moved = await geometry();
  expect(moved.filter((row, i) => Math.abs(row[0]! - baseline[i]![0]!) > 5)).toHaveLength(1);
  await clips(page).last().click();
  await page.getByRole("tab", { name: "动画" }).click();
  await page.locator('[data-ui="animation-add-keyframe"]').click();
  const x = page.locator('[data-kf-input="x"]');
  await x.fill("85%");
  await x.press("Enter");
  await x.blur();
  await expect(x).toHaveValue("85%");
  const savedIds = await ids();
  const contours = () => paths(page).evaluateAll(nodes => nodes.map(n => n.getAttribute("d")));
  const savedContours = await contours();
  await page.locator('[data-ui="editor-shell"] button[aria-label="返回项目列表"]').click();
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: "路径编辑" }).first().click();
  await clips(page).first().dblclick();
  await expect(clips(page)).toHaveCount(2);
  await expect(paths(page)).toHaveCount(2);
  expect(await ids()).toEqual(savedIds);
  expect(await contours()).toEqual(savedContours);
  await checkGeometry(moved);
  await holdEndFrame();
});

test("#131 slider previews only the stage, cancellation restores, apply is undoable and exports BAS", async ({
  page
}) => {
  await start(page);
  await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
  const resource = page.locator('[data-ui="resources-list"] .resource-item').first();
  await resource.hover();
  await resource.locator('button[aria-label="添加到新轨道"]').click();
  const d =
    "M1 20" + Array.from({ length: 90 }, (_, i) => `L${i + 2}.0001 ${20 + (i % 2) * 1.125}`).join("") + "V80H1Z";
  const data = page.locator('[data-ui="path-d-input"]');
  await data.fill(d);
  await data.blur();
  await expect(paths(page)).toHaveAttribute("d", d);
  const open = page.locator('[data-ui="simplify-path"]');
  const stats = page.locator('[data-ui="simplify-stats"]');
  await open.click();
  const before = await stats.locator("dd").allTextContents();
  expect(before).toHaveLength(2);
  const slider = page.locator('[data-ui="simplify-tolerance"]');
  const box = (await slider.boundingBox())!;
  await slider.getByRole("slider").hover();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2, { steps: 6 });
  await expect(stats.locator("dd").first()).toHaveText("93 → 4");
  await expect(stats.locator("dd").last()).toHaveText(`${d.length} → ${"M1 20L91 21.13V80H1Z".length}`);
  for (const [index, text] of before.entries()) await expect(stats.locator("dd").nth(index)).not.toHaveText(text);
  await expect(paths(page)).toHaveAttribute("d", "M1 20L91 21.13V80H1Z");
  await expect(data).toHaveValue(d);
  await page.mouse.up();
  await pauseForVideo();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(paths(page)).toHaveAttribute("d", d);
  await open.click();
  await slider.getByRole("slider").press("End");
  await page.locator('[data-ui="simplify-precision-0"]').click();
  const result = "M1 20L91 21V80H1Z";
  await expect(paths(page)).toHaveAttribute("d", result);
  await page.locator('[data-ui="simplify-apply"]').click();
  await expect(data).toHaveValue(result);
  await page.keyboard.press("Control+z");
  await expect(paths(page)).toHaveAttribute("d", d);
  await page.keyboard.press("Control+Shift+z");
  await expect(paths(page)).toHaveAttribute("d", result);
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出文件", exact: true }).click();
  const parsed = parseBas(readFileSync(await (await download).path(), "utf8"));
  expect(parsed.defs[0]!.attrs.d).toBe(result);
  await holdEndFrame();
});

test("#131 locked and oversized paths stay intact, with an explicit count on overflow", async ({ page }) => {
  await start(page);
  await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
  const resource = page.locator('[data-ui="resources-list"] .resource-item').first();
  await resource.hover();
  await resource.locator('button[aria-label="添加到新轨道"]').click();
  const d = "M0 0H3V3Z".repeat(65);
  const data = page.locator('[data-ui="path-d-input"]');
  await data.fill(d);
  await data.blur();
  const split = page.locator('[data-ui="split-subpaths"]');
  const lock = page.locator('[data-track-header-id] [data-ui="track-lock-toggle"]').last();
  await lock.click();
  await expect(split).toBeDisabled();
  await expect(page.locator('[data-ui="simplify-path"]')).toBeDisabled();
  await lock.click();
  await split.click();
  await confirm(page);
  await expect(page.locator('[data-ui="app-dialog"]')).toContainText("共有 65 条子路径，单次最多可拆分 64 条");
  await confirm(page);
  await expect(clips(page)).toHaveCount(1);
  await expect(data).toHaveValue(d);
  await expect(paths(page)).toHaveAttribute("d", d);
  await holdEndFrame();
});

test("#131 master previews reach nested clips and leave overrides untouched", async ({ page }) => {
  await start(page);
  const source = "M0 0H10H20H30V30Z";
  await page.locator('[data-ui="import-svg-input"]').setInputFiles({
    name: "group.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path id="line" d="${source}"/><path d="M60 60H80V80Z"/></svg>`
    )
  });
  const row = page.locator('[data-ui="resources-list"] .resource-item').filter({ hasText: "line" });
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  const input = page.locator('[data-ui="path-d-input"]');
  const override = "M1 1H5H6V10Z";
  await input.fill(override);
  await input.blur();
  await expect(paths(page)).toHaveCount(3);
  await row.click();
  await expect(input).toHaveValue(source);
  const values = () => paths(page).evaluateAll(nodes => nodes.map(n => n.getAttribute("d")).sort());
  const before = await values();
  expect(before).toContain(override);
  const preview = before.map(d => (d === source ? "M0 0H30V30Z" : d)).sort();
  expect(preview).not.toEqual(before);
  const simplify = page.locator('[data-ui="simplify-path"]');
  await simplify.click();
  await expect.poll(values, { timeout: 3000 }).toEqual(preview);
  await page.keyboard.press("Escape");
  await expect.poll(values).toEqual(before);
  await simplify.click();
  await page.locator('[data-ui="simplify-apply"]').click();
  await expect(input).toHaveValue("M0 0H30V30Z");
  await expect.poll(values).toEqual(preview);
  await page.keyboard.press("Control+z");
  await expect.poll(values).toEqual(before);
  await holdEndFrame();
});
