import { expect, test, type Page } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { TimelineResourceClip } from "../../src/types/timeline";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import { holdEndFrame } from "../shared/pacing";

const inner = (page: Page, id = "title") => page.locator(`.bas-danmaku-item--obj_${id} > .bas-danmaku-item-inner`);
const anchor = (page: Page) => page.locator(".transform-handle--anchor");
const grid = (page: Page, index: number) => page.locator('[data-ui="anchor-grid"] button').nth(index);

type TextScene = "motion" | "rotated" | "batch";

async function openProject(page: Page, mode: TextScene) {
  const folder = `anchors-${mode}-${Date.now()}`;
  await installWebDirectoryPickerBridge(page, folder);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(folder);
  await selectProjectFolder(page);
  await expect(page.getByText(folder, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();
  return seedText(page, mode);
}

async function seedText(page: Page, mode: TextScene) {
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);
  const store = await page.evaluateHandle(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    return app.config.globalProperties.$pinia._s.get("timeline") as ReturnType<typeof useTimelineStore>;
  });
  await store.evaluate((timeline, mode) => {
    const resourceId = timeline.tracks.flatMap(t => t.clips)[0]!.resourceId!;
    const ids = mode === "batch" ? ["title", "subtitle", "locked"] : ["title"];
    timeline.loadTimeline(ids.map((id, i) => ({
      id: `track_${id}`, name: id, type: "danmu", visible: true, muted: false, locked: i === 2,
      clips: [{
        id, kind: "resource", resourceId, trackId: `track_${id}`, duration: 3000, startTime: 0,
        overrides: {
          content: `Anchor ${i}`, fontSize: 36, fontFamily: "Arial", x: `${24 + i * 8}%`, y: `${20 + i * 25}%`,
          anchorX: 0.2, anchorY: 0.25, ...(mode === "rotated" ? { rotateZ: 45, scale: 1.5 } : {})
        },
        keyframes: mode === "motion" ? [
          { id: "first", timeMs: 1000, properties: { x: "42%", y: "45%" } },
          { id: "last", timeMs: 2000, properties: { x: "57%", y: "60%" } }
        ] : []
      }]
    })));
    timeline.setSelectedClips(ids);
    timeline.setAutoKeyframe(mode === "motion");
  }, mode);
  await expect(inner(page)).toHaveText("Anchor 0");
  if (mode !== "batch") await expect(anchor(page)).toBeVisible();
  const clips = () => store.evaluate(t => JSON.parse(JSON.stringify(t.tracks.map(track => track.clips[0]))) as TimelineResourceClip[]);
  return { clips, store };
}

const center = async (page: Page, id = "title") => inner(page, id).evaluate(element => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
});

async function expectStill(page: Page, before: { x: number; y: number }, id = "title") {
  await expect.poll(async () => {
    const after = await center(page, id);
    return Math.hypot(before.x - after.x, before.y - after.y);
  }).toBeLessThan(0.01);
}

test("#147 dragging the anchor preserves every position frame with auto-keying enabled", async ({ page }) => {
  const { clips, store } = await openProject(page, "motion");
  const original = await clips();
  const start = await center(page);
  const seek = async (time: number) => {
    const old = await inner(page).elementHandle();
    await store.evaluate((t, ms) => t.setCurrentTime(ms), time);
    await old!.waitForElementState("hidden");
    await expect(inner(page)).toBeVisible();
  };
  await seek(2000);
  const end = await center(page);
  expect(end.x - start.x).toBeGreaterThan(80);
  await seek(1000);
  const first = await center(page);
  await seek(1500);
  const current = await center(page);
  const drag = async () => {
    await anchor(page).hover();
    await page.mouse.down();
    await page.mouse.move(current.x + 4, current.y + 2, { steps: 5 });
  };
  await drag();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await clips()).toEqual(original);
  await expect(page.locator('[data-ui="anchor-point"]')).toHaveCount(0);
  await drag();
  await expect(page.locator('[data-ui="anchor-point"][data-snapped="true"]')).toHaveCount(1);
  expect(await clips()).toEqual(original);
  await page.mouse.up();
  const [updated] = await clips();
  expect(updated!.keyframes?.map(frame => frame.id)).toEqual(["first", "last"]);
  expect(updated!.overrides).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  await expectStill(page, current);
  await seek(0);
  await expectStill(page, start);
  await seek(1000);
  await expectStill(page, first);
  await seek(2000);
  await expectStill(page, end);
  await page.keyboard.press("Control+z");
  await expect.poll(clips).toEqual(original);
  await store.evaluate(t => { t.setSelectedClips(["title"]); t.setCurrentTime(1500); });
  await expectStill(page, current);
  await page.keyboard.down("Shift");
  await drag();
  const points = page.locator('[data-ui="anchor-point"]');
  await expect(points).toHaveCount(9);
  await expect(page.locator('[data-ui="anchor-point"][data-snapped="true"]')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  expect((await clips())[0]!.overrides!.anchorX).toBeGreaterThan(0.5);
  await expect(points).toHaveCount(0);
  await anchor(page).dblclick();
  await expect.poll(async () => (await clips())[0]!.overrides).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  await expectStill(page, current);
  await page.getByRole("tab", { name: "变换" }).click();
  await grid(page, 8).click();
  expect((await clips())[0]!.keyframes?.map(k => k.id)).toEqual(["first", "last"]);
  await seek(2000);
  await expectStill(page, end);
  await holdEndFrame();
});

test("#147 rotated text keeps its center and the toggle also controls precise inputs", async ({ page }) => {
  const { clips } = await openProject(page, "rotated");
  expect(await page.locator("#danmaku .bas-danmaku").evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([800, 450]);
  await page.getByRole("tab", { name: "变换" }).click();
  const before = await center(page);
  await expect(grid(page, 4)).toBeVisible();
  const old = await inner(page).elementHandle();
  await grid(page, 4).click();
  await old!.waitForElementState("hidden");
  await expect(grid(page, 4)).toHaveAttribute("aria-pressed", "true");
  const centered = (await clips())[0]!.overrides!;
  expect(centered).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  await expectStill(page, before);
  await page.locator('[data-ui="anchor-keep-position"]').click();
  await grid(page, 0).click();
  expect((await clips())[0]!.overrides).toMatchObject({ ...centered, anchorX: 0, anchorY: 0 });
  await expect.poll(async () => (await center(page)).y - before.y).toBeGreaterThan(20);
  const moved = await center(page);
  await page.locator('[data-ui="anchor-keep-position"]').click();
  const input = page.locator('[data-ui="anchor-x"]');
  await input.press("Shift+ArrowUp");
  await expect.poll(() => inner(page).evaluate(el => (el as HTMLElement).style.transform)).toContain("-10%");
  await expectStill(page, moved);
  expect((await clips())[0]!.overrides!.anchorX).toBe(0);
  await input.press("Escape");
  await expect(input).toHaveValue("0");
  await input.fill("25+12.5");
  await input.press("Enter");
  expect((await clips())[0]!.overrides!.anchorX).toBe(0.375);
  await page.locator('[data-ui="anchor-percent-x"]').click();
  await expect(input).toHaveValue("0.375");
  await expectStill(page, moved);
  for (const [locale, keep, label, hint] of [
    ["en", "Keep position", "Center", "double-click"], ["ja", "位置を維持", "中央", "ダブルクリック"],
    ["zh-CN", "保持位置", "居中", "双击"]
  ] as const) {
    await page.evaluate(lang => {
      const app = (document.querySelector("#app") as unknown as {
        __vue_app__: { config: { globalProperties: { $i18n: { locale: string } } } };
      }).__vue_app__;
      app.config.globalProperties.$i18n.locale = lang;
    }, locale);
    await expect(grid(page, 4)).toHaveAccessibleName(label);
    await expect(page.locator('[data-ui="anchor-keep-position"]')).toHaveAccessibleName(keep);
    await expect(anchor(page)).toHaveAttribute("title", new RegExp(hint));
  }
  await holdEndFrame();
});

test("#147 fractional text uses the browser's actual percentage translation box", async ({ page }) => {
  await page.goto("./?sandbox=1");
  const { clips, store } = await seedText(page, "rotated");
  // 固定两轴布局小数，避免依赖测试机字体恰好产生非整数宽度。
  const style = await page.addStyleTag({ content: `
    .bas-danmaku-item--obj_title > .bas-danmaku-item-inner { width: 392.875px; height: 32.3125px; }
  ` });
  await page.getByRole("tab", { name: "变换" }).click();
  await expect(inner(page)).toHaveCSS("width", "392.875px");
  const before = await center(page);
  for (const [index, value] of [[4, 0.5], [8, 1], [0, 0]] as const) {
    const old = await inner(page).elementHandle();
    await grid(page, index).click();
    await old!.waitForElementState("hidden");
    expect((await clips())[0]!.overrides).toMatchObject({ anchorX: value, anchorY: value });
    await expectStill(page, before);
  }

  // 无活动节点时也要先按 BAS 的 12px 布局，再应用小字号缩放。
  await style.evaluate(node => { node.parentNode?.removeChild(node); });
  await store.evaluate(t => {
    const clip = t.tracks[0]!.clips[0]!;
    t.updateClip(clip.id, { overrides: { ...clip.overrides, content: "Future", fontSize: 9, scale: 1 } });
  });
  await expect(inner(page)).toHaveText("Future");
  await expect(inner(page)).toHaveCSS("font-size", "12px");
  const small = await center(page);
  await store.evaluate(t => { t.tracks[0]!.visible = false; });
  await expect(inner(page)).toHaveCount(0);
  await grid(page, 4).click();
  expect((await clips())[0]!.overrides).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  await store.evaluate(t => { t.tracks[0]!.visible = true; });
  await expectStill(page, small);
  await holdEndFrame();
});

test("#147 anchor moves reuse the measured box and locking during a drag cancels the gesture", async ({ page }) => {
  const { clips, store } = await openProject(page, "rotated");
  const original = await clips();
  const queries = await anchor(page).evaluate(async handle => {
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await frame();
    await frame();
    const stage = handle.closest(".transform-controls")!.parentElement!;
    let reads = 0;
    const query = stage.querySelectorAll;
    stage.querySelectorAll = new Proxy(query, {
      apply(target, receiver, args) {
        if (args[0] === ".bas-danmaku-item") reads++;
        return Reflect.apply(target, receiver, args);
      }
    });
    try {
      const event = (clientX: number) => ({ pointerId: 42, clientX, clientY: 40, bubbles: true });
      handle.dispatchEvent(new PointerEvent("pointerdown", event(20)));
      for (let i = 0; i < 1000; i++) window.dispatchEvent(new PointerEvent("pointermove", event(30 + i % 40)));
      await frame();
      await frame();
      await frame();
      return reads;
    } finally {
      Reflect.deleteProperty(stage, "querySelectorAll");
    }
  });
  await expect(page.locator('[data-ui="anchor-point"]')).toHaveCount(9);
  expect(queries).toBe(0);
  await store.evaluate(t => { t.tracks[0]!.locked = true; });
  await expect(page.locator('[data-ui="anchor-point"]')).toHaveCount(0);
  await store.evaluate(t => { t.tracks[0]!.locked = false; });
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 42, clientX: 65, clientY: 40 })));
  expect(await clips()).toEqual(original);
  await holdEndFrame();
});

test("#147 batch center skips locked text, preserves each position and undoes in one step", async ({ page }) => {
  const { clips } = await openProject(page, "batch");
  const before = await clips();
  const positions = await Promise.all(before.map(clip => center(page, clip.id)));
  await expect(grid(page, 4)).toBeVisible();
  const old = await inner(page).elementHandle();
  await grid(page, 4).click();
  await old!.waitForElementState("hidden");
  const after = await clips();
  for (const clip of after.slice(0, 2)) expect(clip.overrides).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  expect(after[2]).toEqual(before[2]);
  for (const [index, clip] of after.entries()) await expectStill(page, positions[index]!, clip.id);
  await page.keyboard.press("Control+z");
  await expect.poll(clips).toEqual(before);
  await holdEndFrame();
});

test("#147 uses local size for children, 3D and off-playhead subtitles; master editing stays separate", async ({ page }) => {
  const { store, clips } = await openProject(page, "batch");
  await store.evaluate(t => {
    const [parent, child, later] = t.tracks.map(track => track.clips[0] as TimelineResourceClip);
    t.tracks[2]!.locked = false;
    t.updateClip(parent!.id, { overrides: { ...parent!.overrides, fontFamily: "NoSuchAnchorFont", scale: 1.2, rotateZ: 30 } });
    t.updateClip(child!.id, { parentClipId: parent!.id, overrides: { ...child!.overrides, rotateZ: -15 } });
    t.updateClip(later!.id, { startTime: 3500, threeD: true, z: 50,
      overrides: { ...later!.overrides, content: "Later\nSubtitle", fontSize: "4%", scale: 1.25, rotateZ: -15 } });
    t.setSelectedClips([child!.id]);
    t.setCurrentTime(4000);
  });
  await expect(inner(page, "locked")).toContainText("Subtitle");
  const subtitleCenter = await center(page, "locked");
  await store.evaluate(t => {
    // 延迟出场的 BAS 元素仍可能在 DOM 内，隐藏轨道以确实覆盖无节点的测量路径。
    t.tracks[2]!.visible = false;
    t.setCurrentTime(0);
  });
  await expect(inner(page, "locked")).toHaveCount(0);
  await expect(inner(page, "subtitle")).toBeVisible();
  await page.getByRole("tab", { name: "变换" }).click();
  const childCenter = await center(page, "subtitle");
  const old = await inner(page, "subtitle").elementHandle();
  await grid(page, 4).click();
  await old!.waitForElementState("hidden");
  await expectStill(page, childCenter, "subtitle");
  await store.evaluate(t => t.setSelectedClips(["locked"]));
  await grid(page, 4).click();
  expect((await clips())[2]!.overrides).toMatchObject({ anchorX: 0.5, anchorY: 0.5 });
  await store.evaluate(t => { t.tracks[2]!.visible = true; t.setCurrentTime(4000); });
  await expectStill(page, subtitleCenter, "locked");
  const projected = await inner(page, "locked").elementHandle();
  await grid(page, 0).click();
  await projected!.waitForElementState("hidden");
  await expectStill(page, subtitleCenter, "locked");
  const beforeMaster = await clips();
  await page.locator('[data-ui="resources-list"] .resource-item td').first().click();
  await page.getByRole("tab", { name: "变换" }).click();
  await expect(page.locator('[data-ui="anchor-keep-position"]')).toHaveCount(0);
  await grid(page, 8).click();
  await expect(grid(page, 8)).toHaveAttribute("aria-pressed", "true");
  expect(await clips()).toEqual(beforeMaster);
  await holdEndFrame();
});
