import { expect, test, type Page } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { parseEditableSvgPath } from "../../src/core/svgPath";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { useDanmuStore } from "../../src/stores/danmu";

const pen = '[data-ui="toggle-pen-tool"]';
const overlay = '[data-ui="pen-overlay"]';
const anchors = '[data-ui="pen-anchor"]';
const clips = '[data-ui="timeline-tracks"] [data-clip-id]';
const resources = '[data-ui="resources-list"] .resource-item';
const rendered = '#danmaku .bas-danmaku-item-path svg path';

test.beforeEach(async ({ page }) => {
  await installWebDirectoryPickerBridge(page, `pen-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("钢笔描摹");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  await expect(page.locator(pen)).toBeEnabled();
});

const startDrawing = async (page: Page) => {
  await page.locator(pen).click();
  const layer = page.locator(overlay);
  await expect(layer).toHaveCSS("cursor", "crosshair");
  await expect(page.locator(".transform-target")).toHaveCount(0);
  const box = (await layer.boundingBox())!;
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
};

const exportPath = async (page: Page) => {
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const dialog = page.locator('[data-ui="bas-export-dialog"]');
  const { defs } = parseBas(await dialog.locator('[data-ui="bas-export-preview"]').inputValue());
  expect(defs).toHaveLength(1);
  expect(defs[0]!.type).toBe("DefPath");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  return defs[0]!.attrs;
};

test("#115 traces a reference at 50%, 100% and 200%, closes, exports and undoes the entire path", async ({ page }) => {
  test.setTimeout(120_000);
  await page.locator('[data-ui="preview-reference-file-input"]').setInputFiles({
    name: "guide.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="400" height="450" fill="white"/></svg>')
  });
  await expect(page.locator('[data-ui="preview-reference-image"]')).toBeVisible();
  for (const zoom of [50, 100, 200]) {
    await page.getByTitle("视图缩放").click();
    await page.getByRole("button", { name: `${zoom}%`, exact: true }).click();
    const { x, y } = await startDrawing(page);
    expect(await page.locator(overlay).evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([800, 450]);
    const unit = zoom / 100;
    if (zoom === 100) {
      const initial = (await page.locator(overlay).boundingBox())!;
      await page.mouse.move(x, y);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(x + 36, y - 12);
      await page.mouse.up({ button: "middle" });
      const panned = (await page.locator(overlay).boundingBox())!;
      expect(panned.x - initial.x).toBeCloseTo(36, 1);
      expect(panned.y - initial.y).toBeCloseTo(-12, 1);
    }
    const points = [[x - 50 * unit, y - 24 * unit], [x + 50 * unit, y - 24 * unit],
      [x + 50 * unit, y + 32 * unit], [x - 50 * unit, y + 32 * unit]] as const;
    await page.mouse.click(...points[0]);
    await page.mouse.click(...points[1]);
    await page.mouse.move(...points[2]);
    await page.mouse.down();
    await page.mouse.move(x + 30 * unit, y + 52 * unit, { steps: 4 });
    await expect(page.locator('[data-ui="pen-handle"]')).toHaveCount(2);
    await page.mouse.up();
    await page.mouse.move(...points[3]);
    await expect(page.locator('[data-ui="pen-next"]')).toHaveAttribute("d", /C/);
    await page.mouse.click(...points[3]);
    await expect(page.locator(anchors)).toHaveCount(4);
    // Playwright 的 SVG 包围盒包含两侧各 1px 的描边。
    expect((await page.locator(anchors).last().boundingBox())!.width).toBeCloseTo(10, 1);
    await page.mouse.move(points[0][0] + 5, points[0][1]);
    await expect(page.locator(anchors).first()).toHaveAttribute("data-closing", "true");
    await expect(page.locator(resources)).toHaveCount(0);
    await page.mouse.click(points[0][0] + 5, points[0][1]);
    await expect(page.locator(overlay)).toHaveCount(0);
    await expect(page.locator(clips)).toHaveCount(1);
    await expect(page.locator(resources)).toHaveCount(1);
    await expect(page.locator(".transform-selection-bounds")).toBeVisible();
    const path = page.locator(rendered);
    await expect(path).toHaveAttribute("d", /^M[^A-Z]+ L[^A-Z]+ C[^A-Z]+ C[^A-Z]+ Z$/);
    const d = (await path.getAttribute("d"))!;
    const actual = await path.evaluate((element, nodes) => {
      const matrix = (element as SVGPathElement).getScreenCTM()!;
      return nodes.map(node => {
        const p = new DOMPoint(node.x, node.y).matrixTransform(matrix);
        return [p.x, p.y];
      });
    }, parseEditableSvgPath(d).nodes);
    expect(actual).toHaveLength(points.length);
    for (const [i, [px, py]] of points.entries()) {
      expect(Math.abs(actual[i]![0]! - px)).toBeLessThan(0.1);
      expect(Math.abs(actual[i]![1]! - py)).toBeLessThan(0.1);
    }
    const attrs = await exportPath(page);
    expect(attrs.d).toBe(d);
    expect(attrs.viewBox).toMatch(/^0 0 [1-9]\d* [1-9]\d*$/);
    await page.keyboard.press("Control+z");
    await expect(page.locator(clips)).toHaveCount(0);
    await expect(page.locator(resources)).toHaveCount(0);
  }
  await holdEndFrame();
});

test("#115 constrains and breaks handles, backs up, finishes with Enter and hands off to topology editing", async ({ page }) => {
  const { x, y } = await startDrawing(page);
  await page.mouse.click(x - 90, y);
  await page.keyboard.press("Enter");
  await expect(page.locator(anchors)).toHaveCount(1);
  await page.mouse.click(x - 40, y + 25);
  const previous = await page.locator(`${overlay} .outline-stroke`).getAttribute("d");
  await page.keyboard.press("Backspace");
  await expect(page.locator(anchors)).toHaveCount(1);
  // 退点后即使指针没有移动，也要从上一个锚点预览到当前位置。
  await expect(page.locator('[data-ui="pen-next"]')).toHaveAttribute("d", previous!);
  const before = await page.locator(overlay).boundingBox();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(x + 30, y + 4, { steps: 4 });
  const handles = page.locator('[data-ui="pen-handle"]');
  await expect(handles).toHaveCount(2);
  const incoming = (await handles.first().boundingBox())!;
  expect(incoming.x + incoming.width / 2).toBeCloseTo(x - 30, 1);
  expect(incoming.y + incoming.height / 2).toBeCloseTo(y, 1);
  await page.keyboard.down("Alt");
  await page.mouse.move(x + 4, y + 32, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  expect(await handles.first().boundingBox()).toEqual(incoming);
  const outgoing = (await handles.last().boundingBox())!;
  expect(outgoing.x + outgoing.width / 2).toBeCloseTo(x, 1);
  expect(outgoing.y + outgoing.height / 2).toBeCloseTo(y + 32, 1);
  await page.mouse.click(x + 70, y + 45);
  expect(await page.locator(overlay).boundingBox()).toEqual(before);
  await page.keyboard.press("Enter");
  await expect(page.locator(rendered)).toHaveAttribute("d", /^M[^A-Z]+ C[^A-Z]+ C[^A-Z]+$/);
  const d = page.locator('[data-ui="path-d-input"]');
  const open = await d.inputValue();
  const model = parseEditableSvgPath(open);
  const mid = model.nodes[1]!;
  expect(model.handles[1]!.y).toBe(mid.y);
  expect(model.handles[2]!.x).toBe(mid.x);
  await page.locator('[data-ui="toggle-path-node-edit"]').click();
  await expect(page.locator(pen)).toBeDisabled();
  const nodes = page.locator('[data-ui="path-node-handle"]');
  await expect(nodes).toHaveCount(3);
  await page.locator('[data-ui="path-segment-midpoint"]').first().click();
  await expect(nodes).toHaveCount(4);
  await page.locator('[data-ui="path-toggle-curve"]').click();
  await expect(d).toHaveValue(/L/);
  // 转换后选中的是边，需要重新选中节点再按 Delete。
  await nodes.nth(1).click();
  await expect(nodes.nth(1)).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("Delete");
  await expect(nodes).toHaveCount(3);
  await page.locator('[data-ui="path-toggle-closed"]').click();
  await expect(d).toHaveValue(/Z$/);
  await page.keyboard.press("Escape");
  const unflipped = await d.inputValue();
  await page.locator('[data-ui="path-flip-horizontal"]').click();
  await expect(d).not.toHaveValue(unflipped);
  const flipped = await d.inputValue();
  expect((await exportPath(page)).d).toBe(flipped);
  await holdEndFrame();
});

test("#115 #208 #134 drawing tools respect the camera interval on a nested, fractional playhead", async ({ page }) => {
  const states = await page.evaluate(async () => {
    const app = document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    };
    const stores = app.__vue_app__.config.globalProperties.$pinia._s;
    const timeline = stores.get("timeline") as ReturnType<typeof useTimelineStore>;
    const danmu = stores.get("danmu") as ReturnType<typeof useDanmuStore>;
    const resourceId = danmu.add("text", { content: "Layer" }).id;
    const track = { name: "Layer", type: "danmu" as const, visible: true, locked: false, muted: false };
    timeline.loadTimeline([{ ...track, id: "root", clips: [{
      id: "nested", kind: "group", trackId: "root", name: "Group", startTime: 2000, duration: 1000,
      tracks: [{ ...track, id: "inside", clips: [{
        kind: "resource", id: "title", trackId: "inside", startTime: 0, duration: 1000, resourceId
      }] }]
    }] }]);
    timeline.addCameraClip({ trackId: "root", startTime: 2150, duration: 200 });
    timeline.enterGroup("nested");
    const sample = async (time: number) => {
      timeline.setCurrentTime(time);
      await new Promise(requestAnimationFrame);
      if (timeline.currentTime !== time) throw new Error(`Unexpected playhead: ${timeline.currentTime} instead of ${time}`);
      return ["toggle-pen-tool", "toggle-freehand"].map(id =>
        document.querySelector<HTMLButtonElement>(`[data-ui="${id}"]`)!.disabled);
    };
    const intervals = [await sample(149.9), await sample(150), await sample(350)];
    // Playback can pause between tenths of a millisecond. Camera clips store tenths.
    timeline.setCurrentTime(450.08);
    timeline.addCameraClip({ duration: 200 });
    return [...intervals, await sample(450.08), await sample(650.1)];
  });
  expect(states).toEqual([[false, false], [true, true], [false, false], [true, true], [false, false]]);
});

test("#115 double-click creates one open line; cancellation and mode changes leave the previous edit intact", async ({ page }) => {
  const { x, y } = await startDrawing(page);
  await page.mouse.click(x - 60, y);
  await page.keyboard.down("Shift");
  await page.mouse.dblclick(x + 60, y + 6);
  await page.keyboard.up("Shift");
  await expect(page.locator(rendered)).toHaveAttribute("d", /^M[^A-Z]+ L[^A-Z]+$/);
  const d = (await page.locator(rendered).getAttribute("d"))!;
  const { nodes } = parseEditableSvgPath(d);
  expect(nodes[0]!.y).toBe(nodes[1]!.y);
  await startDrawing(page);
  await page.mouse.click(x, y);
  const before = await page.locator(overlay).boundingBox();
  await page.keyboard.down("Alt");
  await page.mouse.move(x + 20, y + 20);
  await page.mouse.down();
  await page.mouse.move(x + 45, y + 37);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(page.locator('[data-ui="pen-handle"]')).toHaveCount(1);
  expect(await page.locator(overlay).boundingBox()).toEqual(before);
  await page.keyboard.press("Delete");
  await expect(page.locator(anchors)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(pen)).toHaveAttribute("aria-pressed", "false");
  await startDrawing(page);
  await page.mouse.click(x, y);
  await page.locator(pen).click();
  await expect(page.locator(overlay)).toHaveCount(0);
  await startDrawing(page);
  await page.mouse.click(x, y);
  await page.locator('[data-ui="toggle-camera-scene"]').click();
  await expect(page.locator(pen)).toBeDisabled();
  await expect(page.locator(overlay)).toHaveCount(0);
  await page.locator('[data-ui="toggle-camera-scene"]').click();
  await startDrawing(page);
  await page.mouse.click(x, y);
  await page.mouse.click(x + 50, y + 50);
  await page.keyboard.press("Space");
  await expect(page.locator(pen)).toBeDisabled();
  await expect(page.locator(overlay)).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(page.locator(pen)).toBeEnabled();
  await expect(page.locator(resources)).toHaveCount(1);
  await expect(page.locator(clips)).toHaveCount(1);
  await pauseForVideo();
  await page.keyboard.press("Control+z");
  await expect(page.locator(resources)).toHaveCount(0);
  await expect(page.locator(clips)).toHaveCount(0);
  await page.locator('[data-ui="add-camera"]').click();
  await expect(page.locator(pen)).toBeDisabled();
  await page.locator('[data-ui="toggle-camera-view"]').click();
  await expect(page.locator(pen)).toBeEnabled();
  await holdEndFrame();
});
