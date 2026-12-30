import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildSeededProjectData } from "../shared/fixtures";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const toggle = '[data-ui="toggle-onion-skin"]';
const overlay = '#danmaku > canvas[data-ui="preview-onion-skin"]';
const popover = '[data-ui="preview-onion-skin-popover"]';

async function openEditor(page: Page) {
  const directory = `onion-${Date.now()}`;
  await installWebDirectoryPickerBridge(page, directory);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("前后帧对照");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  return directory;
}

test("#175: shortcut, empty selection, settings and input isolation", async ({ page }) => {
  const directory = await openEditor(page);
  const trigger = page.locator(toggle);
  await expect(trigger).toHaveAttribute("aria-pressed", "false", { timeout: 3000 });
  await page.setViewportSize({ width: 916, height: 820 });
  const tools = page.locator(".preview-view-tools");
  await expect.poll(() => tools.evaluate(el =>
    el.getBoundingClientRect().left - el.parentElement!.getBoundingClientRect().left
  ), { timeout: 2500 }).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Alt+o");
  await expect(trigger).toHaveAttribute("aria-pressed", "true");
  await trigger.click();
  const panel = page.locator(popover);
  await expect(panel.getByRole("switch")).toBeChecked();
  await expect(panel.getByRole("status")).toBeVisible();
  await panel.getByRole("button", { name: "全部图层" }).click();
  await expect(panel.getByRole("status")).toHaveCount(0);
  await panel.getByText("当前帧上方").click();
  await expect(page.locator(overlay)).toHaveCSS("z-index", "15");
  await panel.getByRole("switch").click();
  await expect(page.locator(overlay)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').last();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await page.locator("#properties-tab-identity textarea").first().press("Alt+o");
  await expect(trigger).toHaveAttribute("aria-pressed", "false");
  await trigger.click();
  await panel.getByRole("switch").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(overlay)).toHaveCSS("z-index", "15");
  await page.locator('[data-ui="editor-shell"] button[aria-label="返回项目列表"]').click();
  const project = page.locator("article", { hasText: "前后帧对照" });
  await expect(project).toBeVisible();
  const saved = await page.evaluate(async name => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    for await (const [filename, file] of dir as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
      if (filename.endsWith(".basproj")) return (await file.getFile()).text();
    }
    throw new Error("Expected a saved project");
  }, directory);
  expect(JSON.parse(saved).version).toBe(7);
  expect(saved).not.toMatch(/onion|prevCount|nextCount|layerOrder|maxOpacity/i);
  await project.click();
  await expect(trigger).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(overlay)).toHaveCount(0);
});

async function loadFixture(page: Page, type: "path" | "text", animated = false) {
  const project = buildSeededProjectData({ danmuContent: "Motion" });
  const asset = project.assets[0]!;
  const clip = project.tracks[0]!.clips[0]!;
  if (clip.kind !== "resource") throw new Error("Expected the seeded text clip");
  if (type === "path") {
    project.assets[0] = {
      id: asset.id, type, binId: null,
      danmu: { id: asset.id, type, x: "25%", y: "40%", viewBox: "0 0 100 100", d: "M50 5 L95 95 H5 Z",
        width: 200, height: 100, durationMs: 4000 }
    };
  }
  if (animated) {
    clip.overrides = { x: "15%" };
    clip.keyframes = [
      { id: "mid", timeMs: 1000, properties: { x: "45%" } },
      { id: "end", timeMs: 2000, properties: { x: "75%" } }
    ];
  }
  await page.goto("./");
  await page.locator('input[accept*=".basproj"]').setInputFiles({
    name: "onion.basproj", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project))
  });
  await page.locator('[data-ui="timeline-tracks"] [data-clip-id]').click();
  await expect(page.locator(".transform-target")).toBeVisible();
  await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
  await page.keyboard.press("Alt+o");
  const canvas = page.locator(overlay);
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveCSS("pointer-events", "none");
  await expect(canvas).toHaveCSS("z-index", "5");
  const ratio = await page.evaluate(() => devicePixelRatio);
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual([800 * ratio, 450 * ratio]);
  expect(await canvas.evaluate((c: HTMLCanvasElement) => [c.clientWidth, c.clientHeight])).toEqual([800, 450]);
  return canvas;
}

// Observe actual repaints of the visible canvas, including accidental duplicate redraws of identical pixels.
async function observePaints(canvas: Locator) {
  await canvas.evaluate((el: HTMLCanvasElement) => {
    if (el.dataset.paints !== undefined) {
      el.dataset.paints = "0";
      return;
    }
    const ctx = el.getContext("2d")!;
    const clear = ctx.clearRect.bind(ctx);
    el.dataset.paints = "0";
    ctx.clearRect = (...args) => {
      el.dataset.paints = String(Number(el.dataset.paints) + 1);
      clear(...args);
    };
  });
}

async function dragWithSnapshot(page: Page, handle: Locator, dx: number, dy: number) {
  const canvas = page.locator(overlay);
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await observePaints(canvas);
  const before = await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  expect(await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())).toBe(before);
  await expect(canvas).toHaveAttribute("data-paints", "0");
  await page.mouse.up();
  await expect.poll(async () => (await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())) !== before).toBe(true);
  await expect(canvas).toHaveAttribute("data-paints", "1");
  return before;
}

test("#175: drag, scale and rotate against frozen frames, then undo once", async ({ page }) => {
  const canvas = await loadFixture(page, "text");
  for (const selector of [".transform-target", ".transform-handle--se", ".transform-handle--rotate"]) {
    const before = await dragWithSnapshot(page, page.locator(selector), 31, 14);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())) === before).toBe(true);
  }
});

test("#175: path pixels match the BAS SVG viewport, node edits leave the reference stationary", async ({ page }) => {
  const canvas = await loadFixture(page, "path");
  const svg = page.locator("#danmaku .bas-danmaku-item-path svg path");
  const bounds = (await svg.boundingBox())!;
  const rect = (await canvas.boundingBox())!;
  const pixels = await canvas.evaluate((el: HTMLCanvasElement) => {
    const { width: w, height: h } = el;
    const { data } = el.getContext("2d")!.getImageData(0, 0, w, h);
    let left = w, right = 0, top = h, bottom = 0;
    for (let i = 0; i < w * h; i++) {
      if (!data[4 * i + 3]) continue;
      left = Math.min(left, i % w);
      right = Math.max(right, i % w + 1);
      top = Math.min(top, Math.floor(i / w));
      bottom = Math.max(bottom, Math.floor(i / w) + 1);
    }
    return { x: left / w, y: top / h, width: (right - left) / w, height: (bottom - top) / h };
  });
  for (const key of ["x", "y", "width", "height"] as const) {
    const offset = key === "x" || key === "y" ? rect[key] : 0;
    const size = key === "width" || key === "x" ? rect.width : rect.height;
    expect(Math.abs(offset + pixels[key] * size - bounds[key])).toBeLessThan(1.1);
  }
  await page.locator(".transform-target").dispatchEvent("dblclick");
  const node = page.locator('[data-ui="path-node-handle"]').first();
  await expect(node).toBeVisible();
  await dragWithSnapshot(page, node, 20, 6);
  await expect(svg).not.toHaveAttribute("d", "M50 5 L95 95 H5 Z");
});

test("#175: fullscreen settings, opacity, clipping and repaint coalescing", async ({ page }) => {
  const canvas = await loadFixture(page, "path", true);
  const stage = page.locator("#danmaku");
  const bas = stage.locator(":scope > .bas-danmaku");
  await expect(bas).toHaveCSS("z-index", "10");
  const original = (await bas.elementHandle())!;
  await page.locator('.preview-view-tools [title="全屏"]').click();
  await expect(page.locator(":fullscreen")).toBeVisible();
  await page.locator(toggle).click();
  const panel = page.locator(":fullscreen").locator(popover);
  await expect(panel).toBeVisible();
  const alpha = () => canvas.evaluate((el: HTMLCanvasElement) => el.getContext("2d")!.getImageData(460, 240, 1, 1).data[3]);
  await panel.getByText("按关键帧").click();
  await panel.getByRole("group", { name: "前帧数" }).getByText("5").click();
  const next = panel.getByRole("group", { name: "后帧数" });
  await next.getByText("0").click();
  await expect.poll(alpha).toBe(0);
  await next.getByText("1").click();
  await expect.poll(alpha).toBe(97);
  const slider = panel.getByRole("slider");
  await slider.press("Home");
  await expect.poll(alpha).toBeCloseTo(25.5, -1);
  await slider.press("End");
  await expect.poll(alpha).toBeCloseTo(178.5, -1);
  await panel.getByText("当前帧上方").click();
  await expect(canvas).toHaveCSS("z-index", "15");
  await page.locator(toggle).click();
  await page.locator('.preview-view-tools [title="放大"]').click();
  expect(await canvas.boundingBox()).toEqual(await stage.boundingBox());
  expect(await original.evaluate(el => el.isConnected && !el.querySelector('[data-ui="preview-onion-skin"]'))).toBe(true);
  await page.locator('.preview-view-tools [title="退出全屏"]').click();
  await expect(page.locator(":fullscreen")).toHaveCount(0);
  const step = page.locator('[data-ui="preview-next-frame"]');
  await observePaints(canvas);
  await step.click();
  await expect(canvas).toHaveAttribute("data-paints", "1");
  await step.click();
  await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:02");
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(canvas).toHaveAttribute("data-paints", "1");
});

test.describe("#175: high DPI", () => {
  test.use({ deviceScaleFactor: 1.5 });
  test("keyframes, themes, waypoint gestures, scrubbing and playback/scene cleanup", async ({ page }) => {
    const canvas = await loadFixture(page, "path", true);
    const waypoint = page.locator('[data-ui="motion-path-waypoint"]');
    await waypoint.nth(1).click();
    await page.locator(toggle).click();
    const panel = page.locator(popover);
    const step = panel.getByRole("group", { name: "帧步长" });
    await step.getByText("5").click();
    await expect(step.getByText("5")).toHaveAttribute("aria-pressed", "true");
    await panel.getByText("按关键帧").click();
    await expect(step).toHaveCount(0);
    await page.keyboard.press("Escape");
    const colors = () => canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!;
      return ["prev", "next"].map((dir, index) => {
        const hex = getComputedStyle(el).getPropertyValue(`--onion-skin-${dir}`).trim();
        const expected = hex.slice(1).match(/../g)!.map(s => parseInt(s, 16));
        const actual = [...ctx.getImageData((index ? 700 : 220) * devicePixelRatio, 240 * devicePixelRatio, 1, 1).data];
        return { expected, actual };
      });
    });
    const checkColors = async () => {
      await expect.poll(async () => (await colors()).every(({ actual, expected }) =>
        actual[3] === 97 && expected.every((value, index) => Math.abs(value - actual[index]!) <= 2))).toBe(true);
    };
    await checkColors();
    const dark = await colors();
    expect(dark[0]!.actual[2]).toBeGreaterThan(dark[0]!.actual[0]!);
    expect(dark[1]!.actual[0]).toBeGreaterThan(dark[1]!.actual[2]!);
    const settings = page.locator('[data-ui="title-bar"] button[aria-pressed]');
    await settings.click();
    await page.locator('[data-ui="settings-page"] [role="group"] button').first().click();
    await settings.click();
    await checkColors();
    expect(await colors()).not.toEqual(dark);
    await dragWithSnapshot(page, waypoint.last(), -52, 8);
    await page.locator(toggle).click();
    await panel.getByText("按帧", { exact: true }).click();
    await page.keyboard.press("Escape");
    await observePaints(canvas);
    const head = (await page.locator(".timeline-playhead__hit-area").boundingBox())!;
    await page.mouse.move(head.x + head.width / 2, head.y + 10);
    await page.mouse.down();
    await page.mouse.move(head.x + 48, head.y + 10, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Number(await canvas.getAttribute("data-paints"))).toBeGreaterThan(0);
    for (const action of ['.preview-play-button', '[data-ui="toggle-camera-scene"]']) {
      const old = (await canvas.elementHandle())!;
      await page.locator(action).click();
      await expect(canvas).toHaveCount(0);
      expect(await old.evaluate(el => [el.getAttribute("width"), el.getAttribute("height")])).toEqual(["0", "0"]);
      await page.locator(action).click();
      await expect(canvas).toBeVisible();
    }
  });
});
