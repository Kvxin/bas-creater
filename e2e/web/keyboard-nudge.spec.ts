import { expect, test, type Page } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import { holdEndFrame } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

type Timeline = ReturnType<typeof useTimelineStore>;
type AppRoot = HTMLElement & { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, Timeline> } } } } };

async function openEditor(page: Page) {
  await installWebDirectoryPickerBridge(page, `nudge-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("键盘精修");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await page.locator('[data-ui="resources-header"] button[title="添加路径弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await expect(page.locator(".transform-target")).toBeVisible();
  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    timeline.setFps(30);
    timeline.setProjectCanvas(800, 450);
    timeline.updateClip(timeline.selectedClipId!, { overrides: {
      x: "25%", y: "20%", viewBox: "0 0 100 100", width: 200, d: "M10 10 L90 10 L90 90 L10 90 Z"
    } });
    timeline.setWorkArea(500, 1600);
  });
  await expect(page.locator(".bas-danmaku-item-path path")).toHaveAttribute("d", /M10 10/);
}

const state = (page: Page) => page.locator("#app").evaluate(root => {
  const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
  const clip = timeline.trackLanes.flatMap(track => track.clips)[0]!;
  if (clip.kind !== "resource") throw new Error("Missing path");
  return { time: timeline.currentTime, duration: timeline.duration, start: clip.startTime,
    x: clip.overrides?.x, y: clip.overrides?.y, keys: clip.keyframes ?? [] };
});

test("#211 画布像素、路径锚点与路点微调，焦点隔离、导航和按帧推移", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await openEditor(page);
  const press = (key: string) => page.keyboard.press(key);
  const target = page.locator(".transform-target");
  const stageFocus = page.locator('[data-ui="transform-stage-focus"]');
  await target.click();
  await press("ArrowRight");
  await press("Shift+ArrowDown");
  expect(await state(page)).toMatchObject({ x: "25.125%", y: "22.2222%", time: 0 });
  await expect(stageFocus).toBeFocused();
  await expect(target).toHaveCSS('outline-style', 'solid');
  await press("Control+z");
  expect(await state(page)).toMatchObject({ x: "25%", y: "20%" });
  await press("Period");
  expect((await state(page)).time).toBe(33.3);
  await press("Shift+Period");
  expect((await state(page)).time).toBe(366.7);
  await press("Shift+Comma");
  await press("Comma");
  expect((await state(page)).time).toBe(0);
  await press("Escape");
  await expect(stageFocus).not.toBeFocused();
  await press("ArrowRight");
  expect((await state(page)).time).toBe(33.3);
  await target.click();
  await page.locator('[data-ui="preview-panel"]').click({ position: { x: 2, y: 2 } });
  await expect(stageFocus).not.toBeFocused();
  await press("Shift+ArrowRight");
  expect((await state(page)).time).toBe(366.7);
  await press("Shift+Home");
  expect((await state(page)).time).toBe(500);
  await press("Shift+End");
  expect((await state(page)).time).toBe(1600);
  await press("End");
  expect((await state(page)).time).toBe((await state(page)).duration);
  await press("Home");
  expect((await state(page)).time).toBe(0);

  await expect(page.locator(".bas-danmaku-item-path path")).toBeVisible();
  await target.click();
  await page.locator('[data-ui="toggle-path-node-edit"]').click();
  const node = page.locator('[data-ui="path-node-handle"]').first();
  await expect(node).toBeVisible();
  await node.click();
  await expect(page.locator('.bas-danmaku-item-path svg')).toHaveAttribute('width', '200');
  await press("ArrowRight");
  await expect(page.locator(".bas-danmaku-item-path path")).toHaveAttribute("d", /^M10\.5 10 /);
  await press("Control+z");
  await expect(page.locator(".bas-danmaku-item-path path")).toHaveAttribute("d", /^M10 10 /);
  await press("Escape");
  await target.click();
  await press("Alt+ArrowRight");
  await press("Alt+Shift+ArrowRight");
  expect((await state(page)).start).toBe(366.6);
  await press("Control+z");
  expect((await state(page)).start).toBe(0);

  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    timeline.upsertClipKeyframeAtTime(timeline.selectedClipId!, 1000, { x: "60%", opacity: 0.6 });
  });
  const points = page.locator('[data-ui="motion-path-waypoint"]');
  await points.nth(1).click();
  await press("Shift+ArrowLeft");
  expect((await state(page)).keys[0]?.properties.x).toBe("58.75%");
  await press("Alt+ArrowLeft");
  await press("Alt+ArrowLeft");
  expect((await state(page)).keys.map(k => k.timeMs)).toEqual([933.4, 1000]);
  await press("Control+z");
  expect((await state(page)).keys).toMatchObject([{ timeMs: 1000, properties: { x: "58.75%", opacity: 0.6 } }]);
  await press("Control+z");
  expect((await state(page)).keys[0]?.properties.x).toBe("60%");
  await points.first().click();
  await press("ArrowLeft");
  expect((await state(page)).x).toBe("24.875%");
  await points.nth(1).hover();
  await page.mouse.down();
  try {
    await press("ArrowRight");
    await press("ArrowRight");
    expect((await state(page)).keys[0]?.properties.x).toBe("60.25%");
  } finally {
    await page.mouse.up();
  }
  await press("Control+z");
  expect((await state(page)).keys[0]?.properties.x).toBe("60%");
  // 推移位置通道后产生新的关键帧 ID。焦点仍应跟随该路点，而非播放头处的插值。
  await press("Alt+ArrowRight");
  await press("ArrowRight");
  expect((await state(page)).keys).toMatchObject([
    { timeMs: 1000, properties: { opacity: 0.6 } },
    { timeMs: 1033.3, properties: { x: "60.125%" } }
  ]);
  expect(errors).toEqual([]);
  await holdEndFrame();
});

test("#211 held arrow keys accumulate before the next draw and undo in one step", async ({ page }) => {
  await openEditor(page);
  await page.locator(".transform-target").click();
  await page.evaluate(() => {
    for (let i = 0; i < 20; i++) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true, repeat: i > 0
      }));
    }
  });
  expect((await state(page)).x).toBe("27.5%");
  await page.keyboard.press("Control+z");
  expect((await state(page)).x).toBe("25%");
});

test("#211 自动打帧、原位修改、锁定与时间码输入互不干扰", async ({ page }) => {
  await openEditor(page);
  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    timeline.setAutoKeyframe(true);
    timeline.setCurrentTime(500);
  });
  await page.locator(".transform-target").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const first = await state(page);
  expect(first.keys).toMatchObject([{ timeMs: 500, properties: { x: "25.25%" } }]);
  expect(first.x).toBe("25%");
  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    timeline.setAutoKeyframe(false);
  });
  await page.keyboard.press("Shift+ArrowRight");
  expect((await state(page)).keys).toMatchObject([{ id: first.keys[0]!.id, properties: { x: "26.5%" } }]);
  const isLocked = await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    const track = timeline.trackLanes.find(t => t.clips.some(c => c.id === timeline.selectedClipId))!;
    timeline.toggleTrackLock(track.id);
    return timeline.isTrackLocked(track.id);
  });
  expect(isLocked).toBe(true);
  const locked = await state(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Alt+ArrowRight");
  expect(await state(page)).toEqual(locked);
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const input = page.locator('[data-ui="preview-timecode-input"]');
  await expect(input).toBeFocused();
  for (const key of ["Home", "ArrowRight", "Period", "End"]) await input.press(key);
  expect(await state(page)).toEqual(locked);
});

test("#211 旋转缩放父级的子路径沿屏幕移动，父子同选只改父级", async ({ page }) => {
  await openEditor(page);
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const parentRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
  await parentRow.hover();
  await parentRow.locator('button[aria-label="添加到新轨道"]').click();
  const { child, parent } = await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    const parent = timeline.selectedClipId!;
    const child = timeline.trackLanes.flatMap(track => track.clips).find(c => c.id !== parent)!.id;
    timeline.updateClip(parent, { overrides: { content: "Parent", x: "65%", y: "30%", scale: 2, rotateZ: 90, fontSize: 32 } });
    timeline.updateClip(child, { parentClipId: parent, overrides: {
      d: "M0 0 L100 0 L100 100 Z", viewBox: "0 0 100 100", width: 30, x: "50%", y: "200%"
    } });
    timeline.setSelectedClip(child);
    return { child, parent };
  });
  const path = page.locator('.bas-danmaku-item-text .bas-danmaku-item-path svg');
  await expect(path).toHaveAttribute("width", "30");
  const position = () => path.evaluate(svg => {
    const rect = svg.getBoundingClientRect();
    const stage = document.querySelector(".transform-controls")!.getBoundingClientRect();
    return { x: (rect.x - stage.x) * 800 / stage.width, y: (rect.y - stage.y) * 450 / stage.height };
  });
  const target = page.locator(`.transform-target[data-clip-id="${child}"]`);
  await target.click({ timeout: 8000 });
  const before = await position();
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await position()).x - before.x, { timeout: 4000 }).toBeCloseTo(10, 1);
  expect((await position()).y - before.y).toBeCloseTo(0, 1);
  await page.evaluate(async () => {
    for (const code of ["ArrowLeft", "ArrowRight"]) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));
      await Promise.resolve();
    }
  });
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  expect((await position()).x - before.x).toBeCloseTo(10, 1);
  const after = await page.locator("#app").evaluate((root, { child, parent }) => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    timeline.setSelectedClips([parent, child], parent);
    return timeline.trackLanes.flatMap(t => t.clips).find(c => c.id === child)!.overrides;
  }, { child, parent });
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await position()).x - before.x, { timeout: 4000 }).toBeCloseTo(20, 1);
  expect(await page.locator("#app").evaluate((root, child) => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    return timeline.trackLanes.flatMap(t => t.clips).find(c => c.id === child)!.overrides;
  }, child)).toEqual(after);
});

test("#211 透视预览中分别微调元素和不同深度的路点", async ({ page }) => {
  await openEditor(page);
  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    const id = timeline.selectedClipId!;
    const trackId = timeline.trackLanes.flatMap(t => t.clips).find(c => c.id === id)!.trackId;
    timeline.updateClip(id, { threeD: true, z: 30 });
    timeline.upsertClipKeyframeAtTime(id, 1000, { x: "60%", y: "50%", z: 10 });
    timeline.addCameraClip({ trackId, startTime: 0, camera: {
      camX: 8, camY: -4, camZ: -15, rotateX: 6, rotateY: -12, fov: 55
    } });
    timeline.setSelectedClip(id);
    timeline.setCurrentTime(0);
  });
  const points = page.locator('[data-ui="motion-path-waypoint"]');
  await expect(points).toHaveCount(2);
  const readPoint = (index: number) => points.nth(index).evaluate(el => ({
    x: parseFloat(el.style.left), y: parseFloat(el.style.top)
  }));
  const base = await readPoint(0);
  await page.locator(".transform-target").click({ timeout: 8000 });
  await page.keyboard.press("ArrowRight");
  const moved = await readPoint(0);
  expect(Math.abs(moved.x - base.x - 1)).toBeLessThan(0.01);
  expect(Math.abs(moved.y - base.y)).toBeLessThan(0.01);
  const point = await readPoint(1);
  await points.nth(1).click({ timeout: 8000 });
  await page.keyboard.press("Shift+ArrowUp");
  const after = await readPoint(1);
  expect(Math.abs(after.x - point.x)).toBeLessThan(0.01);
  expect(Math.abs(after.y - point.y + 10)).toBeLessThan(0.01);
  expect(await readPoint(0)).toEqual(moved);
});
