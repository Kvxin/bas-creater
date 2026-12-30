import { expect, test, type Locator, type Page } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { useDanmuStore } from "../../src/stores/danmu";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

type Timeline = ReturnType<typeof useTimelineStore>;
type Danmu = ReturnType<typeof useDanmuStore>;
type App = { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } } };
const projectName = "导览与标签";
const setup = async (page: Page, zoomScale = 50) => {
  const workspace = `minimap-${Date.now()}`;
  await installWebDirectoryPickerBridge(page, workspace);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="timeline-tracks"]')).toBeVisible();
  await page.evaluate(zoom => {
    const stores = (document.querySelector("#app") as unknown as App).__vue_app__.config.globalProperties.$pinia._s;
    const store = stores.get("timeline") as Timeline;
    const resource = (stores.get("danmu") as Danmu).add("text", { content: "Chapter" });
    store.loadTimeline(["first", "second", "third"].map((id, index) => ({
      id, name: id, type: "danmu", visible: true, locked: false,
      clips: [0, 300000 + index * 10000, 595000].map((startTime, i) => ({
        id: `${id}_${i}`, kind: "resource", trackId: id, resourceId: resource.id, startTime, duration: 5000, keyframes: []
      }))
    })), { zoomScale: zoom, markers: [{ id: "m", timeMs: 120000 }, { id: "b", timeMs: 240000, label: "beat" }] });
    store.setWorkArea(250000, 350000);
  }, zoomScale);
  await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(9);
};

const view = (page: Page) => page.evaluate(() => {
  const stores = (document.querySelector("#app") as unknown as App).__vue_app__.config.globalProperties.$pinia._s;
  const store = stores.get("timeline") as Timeline;
  const el = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]')!;
  return { zoom: store.zoomScale, left: el.scrollLeft, width: el.clientWidth, ids: store.selectedClipIds,
    saved: store.getTimelineSettings().zoomScale };
});

const drag = async (page: Page, locator: Locator, dx: number, dy = 0) => {
  const rect = (await locator.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
};

test("#189 400% long timeline: center, pan, zoom about either end, follow the playhead and fit", async ({ page }) => {
  await setup(page, 400);
  const bar = page.locator('[data-ui="timeline-minimap"]');
  await expect(bar).toBeVisible();
  const thumb = bar.locator('[data-ui="minimap-thumb"]');
  await expect(thumb).toHaveCSS("width", "20px");
  await bar.click();
  const center = await view(page);
  expect(Math.abs(center.left + center.width / 2 - 244000)).toBeLessThan(500);
  await drag(page, thumb, 125);
  const pan = await view(page);
  expect(pan.left).toBeGreaterThan(center.left + 30000);
  expect(pan.zoom).toBe(400);
  await drag(page, bar.locator('[data-edge="right"]'), 90);
  const right = await view(page);
  expect(right.zoom).toBeLessThan(20);
  expect(Math.abs(right.left - pan.left * right.zoom / pan.zoom)).toBeLessThan(1.1);
  await drag(page, bar.locator('[data-edge="left"]'), 35);
  const left = await view(page);
  expect(left.zoom).toBeGreaterThan(right.zoom);
  expect(Math.abs(left.left + left.width - (right.left + right.width) * left.zoom / right.zoom)).toBeLessThan(1.1);
  expect(left.saved).toBe(400);
  await bar.dblclick();
  const fit = await view(page);
  expect(fit.left).toBe(0);
  expect(fit.zoom).toBeLessThan(1.1);
  expect(fit.saved).toBe(400);
  await page.keyboard.press("Shift+Z");
  expect((await view(page)).zoom).toBe(fit.zoom);
  expect((await view(page)).saved).toBe(fit.zoom);
  await page.evaluate(() => {
    const stores = (document.querySelector("#app") as unknown as App).__vue_app__.config.globalProperties.$pinia._s;
    (stores.get("timeline") as Timeline).setCurrentTime(305000);
  });
  await expect.poll(() => bar.locator("canvas").evaluate(canvas => {
    if (!(canvas instanceof HTMLCanvasElement)) return false;
    const ctx = canvas.getContext("2d")!;
    const [red, green, blue] = ctx.getImageData(Math.floor(canvas.width / 2), 2, 1, 1).data;
    return red! > green! && red! > blue!;
  })).toBe(true);

  // Double-clicking to fit resumes follow after manual navigation, even within the same playback.
  const play = page.locator(".preview-play-button");
  await play.click();
  await expect(play).toHaveAttribute("title", "暂停");
  await bar.dblclick();
  await page.setViewportSize({ width: 720, height: 900 });
  await expect.poll(async () => (await view(page)).left).toBeGreaterThan(50);
  await play.click();
});

test("#189 track inheritance, multi-clip labels, undo/redo, selection, filmstrip and Shift height persist across reopen", async ({ page }) => {
  await setup(page);
  const header = page.locator('[data-track-header-id="first"]');
  const first = page.locator('[data-ui="timeline-tracks"] [data-clip-id="first_0"]');
  const second = page.locator('[data-ui="timeline-tracks"] [data-clip-id="second_0"]');
  const label = (color: string) => page.locator(`[data-label-color="${color}"]`).click();
  await header.click({ button: "right" });
  await label("purple");
  await expect(first).toHaveAttribute("data-clip-label", "purple");
  await first.click();
  await second.click({ modifiers: ["Shift"] });
  await first.click({ button: "right" });
  await label("green");
  await expect(second).toHaveAttribute("data-clip-label", "green");
  await expect(first).toHaveCSS("border-left-width", "2px");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(first).toHaveAttribute("data-clip-label", "purple");
  await expect(second).not.toHaveAttribute("data-clip-label", "green");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(second).toHaveAttribute("data-clip-label", "green");
  await first.click();
  await first.click({ button: "right" });
  await page.locator('[data-menu-action="label.select"]').click();
  expect((await view(page)).ids).toEqual(["first_0", "second_0"]);
  await first.click({ button: "right" });
  await label("clear");
  await expect(first).toHaveAttribute("data-clip-label", "purple");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(first).toHaveAttribute("data-clip-label", "green");
  await first.click();
  await page.keyboard.press("p");
  const channels = page.locator('[data-ui="timeline-tracks"] [data-timeline-channel]');
  await expect(channels.first()).toBeVisible();
  await page.locator('[data-ui="collapse-channels"]').click();
  await expect(channels).toHaveCount(0);
  for (const height of [36, 76, 40]) {
    await page.locator(`[data-track-height="${height}"]`).click();
    await expect(header).toHaveCSS("height", `${height}px`);
    await expect(second).toHaveAttribute("data-clip-mode", height === 76 ? "filmstrip" : "compact");
  }
  await page.keyboard.down("Shift");
  await drag(page, header.locator("[data-track-resize-handle]"), 0, 25);
  await page.keyboard.up("Shift");
  const checkHeight = async () => {
    for (const id of ["first", "second", "third"]) {
      await expect(page.locator(`[data-track-header-id="${id}"]`)).toHaveCSS("height", "65px");
      await expect(page.locator(`#timeline-track-row-${id}`)).toHaveCSS("height", "65px");
    }
  };
  await checkHeight();
  await page.getByRole("button", { name: "返回项目列表" }).click();
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: projectName }).first().click();
  await checkHeight();
  await expect(header).toHaveAttribute("data-track-label", "purple");
  await expect(second).toHaveAttribute("data-clip-label", "green");
  await expect(first).toHaveAttribute("data-clip-mode", "filmstrip");
});

test.describe("#189 high-DPI overview", () => {
  test.use({ deviceScaleFactor: 2 });
  test("draws labels, manual and beat markers and the work area; cancelling an edge drag restores the view", async ({ page }) => {
    await setup(page, 10);
    const bar = page.locator('[data-ui="timeline-minimap"]');
    const rect = (await bar.boundingBox())!;
    const header = page.locator('[data-track-header-id="first"]');
    await header.click({ button: "right" });
    await page.locator('[data-label-color="orange"]').click();
    await expect.poll(() => bar.locator("canvas").evaluate(el => {
      if (!(el instanceof HTMLCanvasElement)) return [];
      const ctx = el.getContext("2d")!;
      const sample = (time: number, y: number) => [...ctx.getImageData(Math.floor(time / 610 * el.width), y, 1, 1).data]
        .slice(0, 3).map(value => value.toString(16).padStart(2, "0")).join("");
      const matches = (time: number, y: number, key: string) =>
        `#${sample(time, y)}` === getComputedStyle(el).getPropertyValue(`--${key}`).trim();
      return [el.width === el.clientWidth * 2, el.height === el.clientHeight * 2,
        matches(302, 12, "clip-label-orange"), matches(120, 1, "caution"), matches(240, 1, "muted-foreground"),
        matches(270, 1, "primary"), matches(370, 1, "timeline")];
    })).toEqual([true, true, true, true, true, true, true]);
    const edge = (await bar.locator('[data-edge="right"]').boundingBox())!;
    const before = await view(page);
    await page.mouse.move(edge.x + 3, rect.y + 10);
    await page.mouse.down();
    await page.mouse.move(edge.x + 180, rect.y + 10, { steps: 3 });
    await expect(page.locator('[data-ui="timeline-zoom-label"]')).not.toHaveText("10%");
    await bar.evaluate(el => el.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true })));
    await page.mouse.up();
    await expect(page.locator('[data-ui="timeline-zoom-label"]')).toHaveText("10%");
    expect(await view(page)).toEqual(before);
  });
});
