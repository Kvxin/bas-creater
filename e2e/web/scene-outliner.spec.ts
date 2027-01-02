import { expect, test } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { useDanmuStore } from "../../src/stores/danmu";
import type { TimelineTrack, TimelineClip, TimelineSubTrack } from "../../src/types/timeline";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";

declare global {
  interface Window { outlinerTimeline: ReturnType<typeof useTimelineStore> }
}

test("#178 reorders actual BAS layers and navigates nested relationships on the root clock", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await installWebDirectoryPickerBridge(page, `outliner-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("场景层次");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  await page.evaluate(() => {
    const stores = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__.config.globalProperties.$pinia._s;
    const timeline = stores.get("timeline") as ReturnType<typeof useTimelineStore>;
    window.outlinerTimeline = timeline;
    const danmu = stores.get("danmu") as ReturnType<typeof useDanmuStore>;
    const track = (id: string, clip: TimelineClip): TimelineTrack => ({
      id: `t${id}`, name: `T ${id}`, type: "danmu", visible: true, locked: false, clips: [{ ...clip, trackId: `t${id}` }]
    });
    const text = (id: string, zIndex: number, startTime = 0, duration = 10000): TimelineClip => ({
      kind: "resource", id, trackId: id, name: id, startTime, duration,
      resourceId: danmu.add("text", { content: "Stack", name: id, x: "50%", y: "50%", zIndex }).id
    });
    const camera = (id: string, target?: string): TimelineSubTrack => ({
      id, name: id, kind: "camera", visible: true, locked: false,
      clips: [{ kind: "camera", id: `${id}cam`, trackId: id, name: id, startTime: 0, duration: 10000,
        camera: {}, ...(target ? { scope: "targets", targetClipIds: [target] } : { scope: "composition" }) }]
    });
    const tracks = Array.from({ length: 6 }, (_, i) => track(`layer${i}`, text(`layer${i}`, 10 + i)));
    tracks[2]!.locked = true;
    const nested: TimelineTrack[] = [];
    for (let i = 0; i < 5; ++i) {
      const parent = text(`parent${i}`, i, i === 4 ? 1700 : 0, 8000);
      const child = text(`child${i}`, 50, 0, 5000);
      if (parent.kind !== "resource" || child.kind !== "resource") throw new Error("fixture");
      parent.threeD = i < 2;
      child.parentClipId = parent.id;
      tracks.push(track(parent.id, parent));
      nested.push(track(child.id, child));
    }
    tracks[6]!.subTracks = [camera("Wide")];
    tracks[7]!.subTracks = [camera("Detail", "parent1")];
    const group = (id: string, rows: TimelineTrack[], duration: number) => track(id, {
      id, trackId: id, name: id, kind: "group", tracks: rows, startTime: 500, duration
    });
    tracks.push(group("outer", [group("middle", [group("inner", nested, 5000)], 5500)], 6000));
    timeline.loadTimeline(tracks);
    timeline.setCurrentTime(2500);
  });
  const panel = page.locator('[data-ui="scene-outliner"]');
  const row = (id: string) => panel.locator(`[data-scene-clip="${id}"]`);
  const select = (id: string) => row(id).locator('[data-ui="scene-select"]');
  const grip = (id: string) => row(id).locator('[data-ui="layer-grip"]');
  const top = page.locator("#danmaku .bas-danmaku-item--obj_layer5");
  await expect(top).toBeVisible();
  // Only enable hit testing for the six text nodes while measuring Chromium's actual paint order.
  const painted = () => top.evaluate(el => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>('#danmaku [class*="bas-danmaku-item--obj_layer"]'));
    const rect = el.getBoundingClientRect();
    const original = elements.map(element => element.style.pointerEvents);
    try {
      elements.forEach(element => { element.style.pointerEvents = "auto"; });
      return document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        .filter(hit => elements.some(element => element === hit)).map(hit => hit.className.match(/obj_(layer\d+)/)?.[1]);
    } finally {
      elements.forEach((element, i) => { element.style.pointerEvents = original[i]!; });
    }
  });
  const originalOrder = ["layer5", "layer4", "layer3", "layer2", "layer1", "layer0"];
  await expect.poll(painted).toEqual(originalOrder);
  await page.getByRole("button", { name: "场景大纲与图层" }).click({ timeout: 5000 });
  await expect(panel.locator("[data-scene-clip]")).toHaveCount(16);
  await expect(grip("layer2")).toBeDisabled();
  await select("layer5").click();
  await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id="layer5"]')).toBeInViewport({timeout: 3000});
  await select("layer4").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(() => page.evaluate(() => window.outlinerTimeline.selectedClipIds)).toEqual(["layer5", "layer4"]);

  const drag = async (from: string, to: string, before = true) => {
    const start = (await grip(from).boundingBox())!;
    const end = (await row(to).boundingBox())!;
    await page.mouse.move(start.x + 6, start.y + 6);
    await page.mouse.down();
    await page.mouse.move(end.x + 60, end.y + (before ? 3 : end.height - 3), { steps: 5 });
  };
  await drag("layer0", "layer5");
  await expect(panel.locator('[data-ui="layer-insertion"]')).toBeVisible();
  await expect(panel.locator("[data-scene-clip]").first()).toHaveAttribute("data-scene-clip", "layer5");
  await page.mouse.up();
  const first = panel.locator("[data-scene-clip]").first();
  await expect(first).toHaveAttribute("data-scene-clip", "layer0");
  const layer0 = page.locator("#danmaku .bas-danmaku-item--obj_layer0");
  await expect(layer0).toHaveCSS("z-index", "16");
  await expect.poll(painted).toEqual(["layer0", ...originalOrder.slice(0, 5)]);
  await pauseForVideo();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(first).toHaveAttribute("data-scene-clip", "layer5");
  await expect(layer0).toHaveCSS("z-index", "10");
  await expect.poll(painted).toEqual(originalOrder);
  await drag("layer0", "child4");
  await expect(panel.getByRole("status")).toBeVisible();
  await expect(panel.locator('[data-ui="layer-insertion"]')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(painted).toEqual(originalOrder);
  await drag("layer5", "layer0", false);
  await expect(row("layer0").locator('[data-ui="layer-insertion"]')).toHaveCSS("bottom", "0px");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(painted).toEqual(originalOrder);
  await panel.locator('[data-filter="threeD"]').click();
  await expect(panel.locator("[data-scene-clip]")).toHaveCount(2);
  await panel.locator('[data-filter="threeD"]').click();
  await panel.locator('[data-filter="linked"]').click();
  await expect(panel.locator("[data-scene-clip]")).toHaveCount(10);
  await panel.locator('[data-filter="linked"]').click();

  await page.locator(".preview-play-button").click();
  await expect(grip("layer0")).toBeDisabled();
  const frozen = await panel.getAttribute("data-frame");
  await page.waitForFunction(t => window.outlinerTimeline.currentTime > Number(t) + 300, frozen);
  await expect(panel).toHaveAttribute("data-frame", frozen!);
  await page.evaluate(() => window.outlinerTimeline.setCurrentTime(7000));
  await expect(panel).toHaveAttribute("data-frame", "7000");
  await expect(row("child4")).toHaveCount(0);
  await page.locator(".preview-play-button").click();
  await expect(grip("layer0")).toBeEnabled();
  await expect(panel).not.toHaveAttribute("data-frame", "7000");
  const paused = await panel.getAttribute("data-frame");
  await page.locator('[data-ui="preview-next-frame"]').click();
  await expect(panel).not.toHaveAttribute("data-frame", paused!);
  await page.evaluate(() => window.outlinerTimeline.setCurrentTime(2500));

  await panel.getByRole("button", { name: "关系", exact: true }).click();
  await expect(row("Widecam")).toContainText("全局");
  await expect(row("Detailcam")).toContainText("指定");
  await expect(panel.locator('[data-camera-target="Detailcam"]')).toHaveAttribute("data-scene-clip", "parent1");
  await panel.locator('[data-camera-target="Detailcam"] [data-ui="scene-select"]').click();
  await expect.poll(() => page.evaluate(() => window.outlinerTimeline.selectedClipId)).toBe("parent1");
  await panel.getByRole("button", { name: "仅警告" }).click();
  await expect(panel.locator('[data-ui="scene-warning"]')).toHaveCount(1);
  await row("child4").locator('[data-ui="scene-warning"]').click();
  await expect.poll(() => page.evaluate(() => [window.outlinerTimeline.activeGroupPath,
    window.outlinerTimeline.selectedClipId, window.outlinerTimeline.currentTime])).toEqual([["outer", "middle", "inner"], "child4", 1000]);
  await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id="child4"]')).toBeInViewport();
  await panel.getByRole("button", { name: "仅警告" }).click();
  await panel.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(row("child0")).toHaveAttribute("data-active", "true");
  await page.evaluate(() => window.outlinerTimeline.setCurrentTime(5000));
  await expect(row("child0")).toHaveAttribute("data-active", "false");
  await page.evaluate(() => window.outlinerTimeline.setCurrentTime(1000));
  await select("child0").click();
  await expect.poll(() => page.evaluate(() => window.outlinerTimeline.selectedClipId)).toBe("child0");
  await select("outer").dblclick();
  await expect.poll(() => page.evaluate(() => window.outlinerTimeline.activeGroupPath)).toEqual(["outer"]);
  await select("layer0").click();
  await expect.poll(() => page.evaluate(() => window.outlinerTimeline.activeGroupPath)).toEqual([]);
  await row("outer").getByRole("button", { name: "折叠" }).click();
  await expect(row("child0")).toHaveCount(0);
  await row("outer").getByRole("button", { name: "展开" }).click();
  await select("middle").click({ button: "right" });
  await expect(page.locator('[data-menu-action="group.enter"]')).toBeVisible();
  await page.locator('[data-menu-action="group.rename"]').click();
  const rename = panel.locator('[data-ui="scene-rename"]');
  await rename.fill("Second");
  await rename.press("Enter");
  await expect(select("middle")).toHaveText("Second");
  await row("outer").locator('[data-ui="scene-select"]').click();
  await panel.locator('[data-view="layers"]').click();
  await row("child0").locator('[data-ui="scene-visibility"]').click();
  await expect(row("child0")).toHaveCount(0);
  await panel.locator('[data-view="outline"]').click();
  await panel.locator('[data-scene-track="tchild0"] [data-ui="scene-visibility"]').click();
  await expect(panel.locator('[data-ui="scene-search"]')).toBeVisible();
  await panel.locator('[data-ui="scene-search"]').fill("child2");
  await expect(row("child2")).toBeVisible();
  await expect(row("child0")).toHaveCount(0);
  await panel.locator('[data-ui="scene-search"]').fill("");
  await page.setViewportSize({ width: 1100, height: 680 });
  for (const [locale, layersLabel] of [["en", "Layers"], ["ja", "レイヤー"], ["zh-CN", "图层"]]) {
    await page.evaluate(lang => {
      const app = (document.getElementById("app") as unknown as {
        __vue_app__: { config: { globalProperties: { $i18n: { locale: string } } } }
      }).__vue_app__;
      app.config.globalProperties.$i18n.locale = lang!;
    }, locale);
    await expect(panel.locator('[data-view="layers"]')).toHaveText(layersLabel!);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth &&
      [...el.querySelectorAll("[data-view] span")].every(item => item.scrollWidth <= item.clientWidth))).toBe(true);
  }
  await panel.locator('[data-view="layers"]').click();
  await page.evaluate(() => {
    const timeline = window.outlinerTimeline;
    const clip = timeline.rootTracks[0]!.clips[0]!;
    timeline.loadTimeline(Array.from({ length: 150 }, (_, index) => ({
      id: `row${index}`, name: String(index), visible: true, locked: false, type: "danmu",
      clips: [{ ...clip, id: `object${index}`, trackId: `row${index}`, duration: 20000 }]
    })));
  });
  await expect(panel.locator("[data-scene-clip]")).toHaveCount(150);
  await page.locator(".preview-play-button").click();
  await expect(grip("object149")).toBeDisabled();
  const playback = await panel.evaluate(async el => {
    const start = window.outlinerTimeline.currentTime;
    const frames = new Set<string | null>();
    let updates = 0;
    const observer = new MutationObserver(records => { updates += records.length; });
    observer.observe(el, { childList: true, attributes: true, characterData: true, subtree: true });
    try {
      for (let index = 0; index < 30; index++) {
        await new Promise(requestAnimationFrame);
        frames.add(el.getAttribute("data-frame"));
      }
      return { updates, frames: frames.size, elapsed: window.outlinerTimeline.currentTime - start };
    } finally {
      observer.disconnect();
    }
  });
  expect(playback.elapsed).toBeGreaterThan(0);
  expect(playback.frames).toBe(1);
  expect(playback.updates).toBe(0);
  await page.locator(".preview-play-button").click();
  await expect(grip("object149")).toBeEnabled();
  expect(errors).toEqual([]);
  await holdEndFrame();
});
