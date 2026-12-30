import { expect, test, type Page } from "@playwright/test";
import { holdEndFrame } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

// Exercise continuous pen motion without inserting an artificial pause between
// pointer samples. Keep the configured Chromium options, recording and end hold.
test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use(process.env.E2E_SLOW_MO === undefined ? { ...launchOptions, slowMo: 0 } : launchOptions);
  }
});

async function setup(page: Page) {
  await installWebDirectoryPickerBridge(page, `pencil-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("手绘路径");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
}

test("#208 native path double-click reaches the node editor after pointer capture", async ({ page }) => {
  await setup(page);
  await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await page.locator(".transform-target").dblclick();
  await expect(page.locator('[data-ui="path-node-overlay"]')).toBeVisible({ timeout: 3000 });
  await holdEndFrame();
});

test("#208 live pen samples, smoothing, close, play/scene suspension and pointer cancellation", async ({ page }) => {
  await setup(page);
  await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  const pencil = page.locator('[data-ui="toggle-freehand"]');
  const ink = page.locator('[data-ui="freehand-ink"]');
  const stats = page.locator('[data-ui="freehand-stats"]');
  await pencil.click();
  await page.locator('[data-ui="freehand-multi"]').click();
  await page.locator('[data-ui="freehand-close"]').click();
  await expect(page.locator(".transform-target")).toHaveCount(0);
  const box = (await ink.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x + 60, y);
  await page.mouse.down();
  // Keep a real primary pointer captured, supplying a pen's coalesced samples.
  await ink.evaluate(
    (svg, center) => {
      const event = new PointerEvent("pointermove", { pointerId: 1, pointerType: "pen", isPrimary: true });
      const samples = Array.from({ length: 99 }, (_, i) => {
        const angle = ((i + 1) * Math.PI) / 50;
        return new PointerEvent("pointermove", {
          clientX: center.x + 60 * Math.cos(angle),
          clientY: center.y + 40 * Math.sin(angle)
        });
      });
      Object.defineProperty(event, "getCoalescedEvents", { value: () => samples });
      svg.dispatchEvent(event);
    },
    { x, y }
  );
  await expect(ink.locator("polyline")).toBeVisible();
  await expect(stats).toHaveText(/点.*段.*字符/, { timeout: 2500 });
  await page.mouse.up();
  await expect(ink.locator("path")).toHaveAttribute("d", /Z$/);
  const old = await stats.innerText();
  await page.locator('[data-ui="freehand-smooth"] [role="slider"]').press("End");
  await expect(stats).not.toHaveText(old);
  const d = await ink.locator("path").getAttribute("d");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y + 25);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  await expect(ink.locator("path")).toHaveAttribute("d", d!);
  const pen = page.locator('[data-ui="toggle-pen-tool"]');
  await pen.click();
  await expect(ink).toHaveCount(0);
  await expect(pencil).toHaveAttribute("aria-pressed", "false");
  await page.mouse.click(x, y);
  await expect(page.locator('[data-ui="pen-anchor"]')).toHaveCount(1);
  await pencil.click();
  await expect(page.locator('[data-ui="pen-overlay"]')).toHaveCount(0);
  await expect(pen).toHaveAttribute("aria-pressed", "false");
  await expect(ink.locator("path")).toHaveAttribute("d", d!);
  await pen.click();
  await expect(page.locator('[data-ui="pen-anchor"]')).toHaveCount(0);
  await pencil.click();
  await page.locator('[data-ui="toggle-camera-scene"]').click();
  await expect(ink).toHaveCount(0);
  await page.locator('[data-ui="toggle-camera-scene"]').click();
  await pencil.click();
  await expect(ink.locator("path")).toHaveAttribute("d", d!);
  await ink.focus();
  await page.keyboard.press("Space");
  await expect(pencil).toBeDisabled();
  await expect(ink).toHaveCount(0);
  await page.keyboard.press("Space");
  await pencil.click();
  await expect(ink.locator("path")).toHaveAttribute("d", d!);
  await page.keyboard.press("Backspace");
  await expect(ink.locator("path")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(1);
  await page.setViewportSize({ width: 640, height: 900 });
  await expect(pencil).toBeInViewport({ ratio: 1, timeout: 2500 });
  await holdEndFrame();
});

for (const zoom of [50, 100, 200]) {
  test(`#208 freehand pencil at ${zoom}%: one stroke, compound strokes, edit and undo`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: Error[] = [];
    page.on("pageerror", error => errors.push(error));
    await setup(page);
    await page.getByTitle("视图缩放", { exact: true }).click();
    await page.locator(".preview-menu").getByText(`${zoom}%`, { exact: true }).click();
    const pencil = page.locator('[data-ui="toggle-freehand"]');
    await expect(pencil).toBeVisible({ timeout: 3000 });
    await pencil.click();
    const ink = page.locator('[data-ui="freehand-ink"]');
    const stage = await ink.boundingBox();
    if (!stage) throw new Error("Missing drawing surface");
    const x = Math.round(stage.x + stage.width / 2);
    const y = Math.round(stage.y + stage.height / 2);
    const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    const resources = page.locator('[data-ui="resources-list"] .resource-item');
    const path = page.locator("#danmaku .bas-danmaku-item-path svg path");
    const stroke = async (dy: number) => {
      await page.mouse.move(x - 55, y + dy);
      await page.mouse.down();
      await page.mouse.move(x - 5, y + dy - 32, { steps: 4 });
      await expect(ink.locator("polyline")).toBeVisible();
      await expect(resources).toHaveCount(0);
      await page.mouse.move(x + 52, y + dy + 12, { steps: 4 });
      await page.mouse.up();
    };
    await stroke(0);
    await expect(clips).toHaveCount(1);
    await expect(resources).toHaveCount(1);
    await expect(path).toBeVisible();
    const geometry = await path.evaluate(el => {
      const curve = el as SVGPathElement;
      const point = (length: number) => {
        const p = curve.getPointAtLength(length).matrixTransform(curve.getScreenCTM()!);
        return [p.x, p.y];
      };
      const box = curve.getBBox();
      const vb = curve.ownerSVGElement!.viewBox.baseVal;
      const radius = Number(curve.getAttribute("stroke-width")) / 2;
      return {
        start: point(0),
        end: point(curve.getTotalLength()),
        margin: Math.min(box.x, box.y, vb.width - box.x - box.width, vb.height - box.y - box.height) - radius
      };
    });
    [...geometry.start, ...geometry.end].forEach((v, i) => {
      expect(Math.abs(v - [x - 55, y, x + 52, y + 12][i]!)).toBeLessThan(0.5);
    });
    expect(geometry.margin).toBeGreaterThanOrEqual(0.95);
    await page.locator(".transform-target--selected").dblclick();
    await expect(page.locator('[data-ui="path-node-overlay"]')).toBeVisible();
    await expect(pencil).toBeDisabled();
    const handle = page.locator('[data-ui="path-control-handle"]').first();
    const before = await path.getAttribute("d");
    await handle.hover();
    await page.mouse.down();
    await page.mouse.move(x - 28, y + 15, { steps: 3 });
    await page.mouse.up();
    await expect(path).not.toHaveAttribute("d", before!);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    await expect(path).toHaveAttribute("d", before!);
    await page.keyboard.press("Control+z");
    await expect(clips).toHaveCount(0);
    await expect(resources).toHaveCount(0);
    await pencil.click();
    await page.locator('[data-ui="freehand-multi"]').click();
    await stroke(0);
    await stroke(20);
    await page.keyboard.press("Backspace");
    await expect(ink.locator("path")).toHaveAttribute("d", /^[^M]*M[^M]+$/);
    await stroke(25);
    await expect(clips).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(path).toHaveAttribute("d", /^M.+C.+M.+C/);
    await expect(clips).toHaveCount(1);
    await expect(resources).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(resources).toHaveCount(0);
    await expect(clips).toHaveCount(0);
    await pencil.click();
    await stroke(0);
    await page.keyboard.press("Escape");
    await expect(ink).toHaveCount(0);
    await expect(clips).toHaveCount(0);
    await page.keyboard.press("Control+y");
    await expect(path).toHaveAttribute("d", /^M.+C.+M.+C/);
    await holdEndFrame();
    expect(errors).toEqual([]);
  });
}
