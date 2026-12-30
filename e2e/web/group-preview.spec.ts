import { expect, test, type Locator } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { useDanmuStore } from "../../src/stores/danmu";
import type { useAudioStore } from "../../src/stores/audio";
import type { TimelineTrack } from "../../src/types/timeline";
import { parseBas } from "../../tests/helpers/basParser";
import { createTestWavBuffer } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

declare global {
  interface Window {
    groupTest: {
      timeline: ReturnType<typeof useTimelineStore>;
      danmu: ReturnType<typeof useDanmuStore>;
      starts: number[][];
      active: Set<AudioBufferSourceNode>;
      cleanup: () => void;
    };
  }
}

const center = async (locator: Locator) => locator.evaluate(el => {
  const rect = el.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
});

test("#134 isolates a group with the root camera and audio, then previews read-only context on the root clock", async ({ page }) => {
  test.setTimeout(120000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await installWebDirectoryPickerBridge(page, `group-preview-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("分组内预览");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  // Import silent PCM through the real audio picker, decoder and resource store.
  const wav = createTestWavBuffer(12);
  wav.fill(0, 44);
  await page.locator('[data-ui="resources-header"] input[accept*="audio/*"]').setInputFiles({
    name: "root.wav", mimeType: "audio/wav", buffer: wav
  });
  await expect(page.locator('[data-ui="resources-list"] .resource-item', { hasText: "root" })).toBeVisible();
  await page.evaluate(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    const stores = app.config.globalProperties.$pinia._s;
    const timeline = stores.get("timeline") as ReturnType<typeof useTimelineStore>;
    const audio = stores.get("audio") as ReturnType<typeof useAudioStore>;
    const danmu = stores.get("danmu") as ReturnType<typeof useDanmuStore>;
    const title = danmu.add("text", { content: "Front", x: "50%", y: "50%", anchorX: 0.5, anchorY: 0.5 });
    // Use named families for both Canvas and BAS's quoted CSS font list on Windows and Linux.
    const bg = danmu.add("text", { content: "Backdrop", x: "70%", y: "75%", fontFamily: "Arial,Liberation Sans,DejaVu Sans" });
    const soundId = audio.audioResources[0]!.id;
    const starts: number[][] = [];
    const active = new Set<AudioBufferSourceNode>();
    const start = AudioBufferSourceNode.prototype.start;
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration = 0) {
      starts.push([offset, duration]);
      active.add(this);
      this.addEventListener("ended", () => active.delete(this), { once: true });
      start.call(this, when, offset, duration);
    };
    AudioBufferSourceNode.prototype.stop = function (when = 0) {
      active.delete(this);
      stop.call(this, when);
    };
    window.groupTest = { timeline, danmu, starts, active, cleanup() {
      AudioBufferSourceNode.prototype.start = start;
      AudioBufferSourceNode.prototype.stop = stop;
      audio.remove(soundId);
    } };
    const track = (id: string): TimelineTrack => ({ id, name: id, type: "danmu", visible: true, muted: false, locked: false, clips: [] });
    timeline.loadTimeline([
      { ...track("front"), clips: [{ kind: "resource", id: "fg", trackId: "front", resourceId: title.id,
        startTime: 2000, duration: 4000, threeD: true, keyframes: [{ id: "right", timeMs: 2000, properties: { x: "70%" } }] }],
        subTracks: [{ ...track("camera"), kind: "camera", subTracks: undefined, solo: undefined, subTracksCollapsed: undefined,
          clips: [{ kind: "camera", id: "pan", name: "Pan", scope: "track",
          trackId: "camera", startTime: 0, duration: 10000, camera: { camX: 0 },
          keyframes: [{ id: "panEnd", timeMs: 10000, properties: { camX: 40 } }] }] }] },
      { ...track("behind"), clips: [{ kind: "resource", id: "bg", trackId: "behind", resourceId: bg.id, startTime: 0, duration: 8000 }] },
      { ...track("audio"), type: "audio", clips: [{ kind: "resource", id: "music", trackId: "audio", resourceId: soundId,
        sourceInMs: 2000, startTime: 0, duration: 10000 }] }
    ]);
    timeline.setSelectedClip("fg");
    timeline.createGroup();
    timeline.setCurrentTime(3000);
  });

  try {
    const toggle = page.locator('[data-ui="toggle-group-context"]');
    const stage = page.locator("#danmaku");
    const front = stage.locator(".bas-danmaku-item--obj_fg");
    const background = stage.locator(".bas-danmaku-item--obj_bg");
    const target = stage.locator('.transform-target[data-clip-id="fg"]');
    const play = page.locator(".preview-play-button");
    const starts = () => page.evaluate(() => window.groupTest.starts);
    const activeSounds = () => page.evaluate(() => window.groupTest.active.size);
    const project = () => page.evaluate(() => JSON.stringify(window.groupTest.timeline.rootTracks));
    await expect(toggle).toHaveCount(0);
    await expect(front).toBeVisible();
    const root = await center(front.locator(".bas-danmaku-item-inner"));
    await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]').dblclick();
    await page.evaluate(() => window.groupTest.timeline.setCurrentTime(1000));
    await expect(background).toHaveCount(0);
    await expect.poll(async () => (await center(target)).x).toBeCloseTo(root.x, 0);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toHaveAccessibleName("工程上下文");
    await expect(toggle).toHaveAttribute("title", "工程上下文");
    await play.click();
    await expect.poll(async () => (await starts()).length).toBeGreaterThan(0);
    await play.click();
    expect(await activeSounds()).toBe(0);
    const [offset, duration] = (await starts())[0]!;
    expect(offset).toBeGreaterThanOrEqual(5);
    expect(offset! + duration!).toBeCloseTo(8, 3);
    await page.evaluate(() => window.groupTest.timeline.setCurrentTime(1000));
    const original = await project();
    await toggle.click();
    await expect(background).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect((await center(target)).x).toBeCloseTo(root.x, 0);
    // #128 + #134: the BAS stage now runs 2s ahead of the local playhead.
    // Changing speed must publish local time and schedule root audio exactly once.
    const transport = await page.evaluate(async () => {
      const { timeline, starts } = window.groupTest;
      starts.length = 0;
      const button = document.querySelector<HTMLButtonElement>(".preview-play-button")!;
      button.click();
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      timeline.setPlaybackRate(0.5);
      const localTime = timeline.currentTime;
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      const latest = starts.at(-1);
      if (timeline.isPlaying) button.click();
      timeline.setPlaybackRate(1);
      timeline.setCurrentTime(1000);
      return { localTime, latest };
    });
    expect(transport.localTime).toBeGreaterThanOrEqual(1000);
    expect(transport.localTime).toBeLessThan(2000);
    expect(transport.latest![0]).toBeCloseTo(4 + transport.localTime / 1000, 1);
    expect(transport.latest![0]! + transport.latest![1]!).toBeCloseTo(8, 3);
    const bg = await center(background.locator(".bas-danmaku-item-inner"));
    await page.mouse.click(bg.x, bg.y);
    await page.mouse.move(bg.x - 70, bg.y - 35);
    await page.mouse.down();
    await page.mouse.move(bg.x + 70, bg.y + 35, { steps: 4 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.groupTest.timeline.selectedClipIds)).toEqual([]);
    expect(await project()).toBe(original);
    await expect(stage.locator(".transform-target")).toHaveCount(1);
    await target.click();
    const waypoint = page.locator('[data-ui="motion-path-waypoint"]').last();
    await waypoint.click();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:02:00");
    await expect(waypoint).toHaveAttribute("data-waypoint-active", "true");
    const point = await center(waypoint);
    expect(point.x).toBeCloseTo((await center(target)).x, 0);
    // At the playhead the transform anchor occupies the same point. Move away before grabbing the path handle.
    await page.locator('[data-ui="motion-path-waypoint"]').first().click();
    await expect(waypoint).toHaveAttribute("data-waypoint-active", "false");
    await expect.poll(async () => page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest("button")?.dataset.waypointId, point)).toBe("right");
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x - 32, point.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await center(waypoint)).x - point.x + 32)).toBeLessThan(1);
    await waypoint.click();
    await expect(waypoint).toHaveAttribute("data-waypoint-active", "true");
    await expect.poll(async () => Math.abs((await center(target)).x - point.x + 32)).toBeLessThan(1);
    const scene = page.locator('[data-ui="toggle-camera-scene"]');
    await scene.click();
    await expect(page.locator('[data-ui="scene-camera"]')).toBeDisabled();
    await expect(page.locator('[data-ui="scene-camera"]')).toContainText("Pan");
    const outerWaypoint = page.locator('[data-waypoint="origin"]').last();
    await expect(outerWaypoint).toHaveAttribute("aria-disabled", "true");
    await expect(outerWaypoint).toHaveCSS("pointer-events", "none");
    await outerWaypoint.dispatchEvent("keydown", { key: "Enter", code: "Enter" });
    expect(await page.evaluate(() => [window.groupTest.timeline.currentTime, window.groupTest.timeline.selectedClipId]))
      .toEqual([2000, "fg"]);
    await scene.click();
    await page.evaluate(() => window.groupTest.timeline.setSelectedClip(null));
    const before = await center(target);
    await page.mouse.move(before.x, before.y);
    await page.mouse.down();
    await page.mouse.move(before.x + 40, before.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await center(target)).x - before.x - 40)).toBeLessThan(1);
    await expect.poll(async () => Math.abs((await center(front.locator(".bas-danmaku-item-inner"))).x - before.x - 40)).toBeLessThan(1);
    await pauseForVideo();
    await page.evaluate(() => {
      const { timeline, starts } = window.groupTest;
      starts.length = 0;
      timeline.setWorkArea(500, 1500);
      timeline.setLoopEnabled(true);
    });
    await play.click();
    await expect.poll(async () => (await starts()).length).toBeGreaterThanOrEqual(2);
    await page.evaluate(() => window.groupTest.timeline.setCurrentTime(0));
    await expect.poll(async () => (await starts()).length).toBeGreaterThanOrEqual(3);
    await play.click();
    expect(await activeSounds()).toBe(0);
    for (const [offset, duration] of await starts()) {
      expect(offset).toBeGreaterThanOrEqual(4.5);
      expect(offset! + duration!).toBeCloseTo(5.5, 3);
    }
    await toggle.click();
    await expect(background).toHaveCount(0);
    await page.getByRole("button", { name: "导出", exact: true }).click();
    await page.locator('[data-ui="bas-export-scope"]').click();
    await page.getByRole("option", { name: "当前分组" }).click();
    const code = await page.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(parseBas(code).defs.map(def => def.name)).toEqual(["obj_fg"]);
    await page.locator('[data-ui="bas-export-dialog"]').getByRole("button", { name: "取消" }).click();
    await expect(page.locator('[data-ui="bas-export-dialog"]')).toHaveCount(0);
    await page.evaluate(() => {
      const { timeline } = window.groupTest;
      timeline.updateClip("fg", { parentClipId: "bg" });
      timeline.setSelectedClip("fg");
    });
    await toggle.click();
    await expect(background.locator(".bas-danmaku-item--obj_fg")).toBeVisible();
    const parentBox = stage.locator('[data-ui="parent-reference-box"]');
    await expect(parentBox).toBeVisible();
    const parent = background.locator(":scope > .bas-danmaku-item-inner");
    const parentRect = (await parent.boundingBox())!;
    const box = (await parentBox.boundingBox())!;
    expect(Math.hypot(parentRect.x - box.x, parentRect.y - box.y)).toBeLessThan(0.5);
    expect(Math.abs(box.width - parentRect.width)).toBeLessThan(1);
    // When a family is missing, BAS defSize and the rendered glyphs can use different fallbacks.
    // The actual child at (100%, 100%) defines the far corner of the local coordinate system.
    await page.evaluate(() => {
      const { timeline } = window.groupTest;
      const bg = timeline.rootTracks.find(track => track.id === "behind")!.clips[0]!;
      if (bg.kind !== "resource") throw new Error("Expected a text parent");
      bg.overrides = { fontFamily: "MissingGroupFont134" };
      timeline.updateClip("fg", { threeD: false, keyframes: [], overrides: { x: "100%", y: "100%" } });
    });
    await expect(parent).toHaveCSS("font-family", /MissingGroupFont134/);
    await expect(parentBox).toBeVisible();
    await expect.poll(async () => {
      const [origin, bounds, corner] = await Promise.all([parent.boundingBox(), parentBox.boundingBox(), front.boundingBox()]);
      if (!origin || !bounds || !corner) return Infinity;
      return Math.max(Math.hypot(origin.x - bounds.x, origin.y - bounds.y),
        Math.hypot(bounds.x + bounds.width - corner.x, bounds.y + bounds.height - corner.y));
    }).toBeLessThan(1);
    // A failed compile may keep the previous frame within one scope, but never leak the outer stage into isolation.
    const banner = page.locator('[data-ui="preview-error-banner"]');
    await page.evaluate(() => { window.groupTest.timeline.rootTracks.find(t => t.id === "behind")!.visible = false; });
    await expect(banner).toContainText("Missing or hidden parent clip bg");
    await toggle.click({ timeout: 5000 });
    await expect(banner).toContainText("Missing or hidden parent clip bg");
    await expect(background).toHaveCount(0);
    // A genuinely hidden parent blocks compilation; pre-roll must not move the playhead or start audio.
    await page.evaluate(() => {
      window.groupTest.timeline.setCurrentTime(1250);
      window.groupTest.starts.length = 0;
    });
    await page.keyboard.press("Shift+k");
    expect(await page.evaluate(() => [window.groupTest.timeline.currentTime, window.groupTest.timeline.isPlaying]))
      .toEqual([1250, false]);
    expect(await starts()).toHaveLength(0);
    await expect(banner).toContainText("Missing or hidden parent clip bg");
    await page.evaluate(() => { window.groupTest.timeline.rootTracks.find(t => t.id === "behind")!.visible = true; });
    await expect(banner).toHaveCount(0);
    await expect(front).toHaveCount(0);
    await expect(target).toHaveCount(0);
    await page.evaluate(() => window.groupTest.timeline.leaveGroup());
    await expect(toggle).toHaveCount(0);
    await expect(background).toBeVisible();
    // Two group origins, a root seek button, and a flat layer at the nested playhead.
    await page.evaluate(() => {
      const { timeline, starts, danmu } = window.groupTest;
      starts.length = 0;
      timeline.setLoopEnabled(false);
      const jump = danmu.add("button", { x: "10%", y: "20%", text: "Go", target: { seek: { timeMs: 5500 } } });
      const flat = danmu.add("text", { content: "Flat", x: "30%", y: "40%", anchorX: 0.5, anchorY: 0.5 });
      const track = (id: string): TimelineTrack => ({ id, name: id, type: "danmu", visible: true, locked: false, clips: [] });
      const audio = timeline.rootTracks.find(track => track.type === "audio")!;
      timeline.loadTimeline([
        { ...track("host"), clips: [{ kind: "group", name: "G", id: "G", trackId: "host", startTime: 2000, duration: 5500,
          tracks: [{ ...track("inner"), clips: [{ kind: "group", name: "N", id: "N", trackId: "inner", startTime: 1500, duration: 4000,
            tracks: [{ ...track("flat"), clips: [{ kind: "resource", id: "fg", resourceId: flat.id, trackId: "flat", startTime: 0, duration: 4000 }] }]
          }] }]
        }] },
        { ...track("btn"), clips: [{ kind: "resource", id: "jump", trackId: "btn", resourceId: jump.id, startTime: 0, duration: 9000 }] },
        audio
      ]);
      timeline.setCurrentTime(4000);
    });
    await expect(front).toHaveText("Flat");
    const flatRoot = await center(front.locator(".bas-danmaku-item-inner"));
    await page.evaluate(() => {
      window.groupTest.timeline.enterGroup("G");
      window.groupTest.timeline.enterGroup("N");
    });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => (await center(target)).x).toBeCloseTo(flatRoot.x, 0);
    await play.click();
    await expect.poll(activeSounds).toBe(1);
    expect((await starts())[0]![0]).toBeGreaterThanOrEqual(6);
    await toggle.click();
    await expect.poll(activeSounds).toBe(1);
    const jump = stage.locator(".bas-danmaku-item--obj_jump");
    await expect(jump).toBeVisible();
    // Moving the ancestor while playing must preserve the nested playhead and reschedule at the new root time.
    const oldLocal = await page.evaluate(() => {
      const { timeline, starts } = window.groupTest;
      starts.length = 0;
      const now = timeline.currentTime;
      timeline.activeGroups[0]!.startTime += 1500;
      return now;
    });
    await expect.poll(async () => (await starts()).length).toBeGreaterThan(0);
    const shifted = (await starts())[0]!;
    expect(shifted[0]).toBeGreaterThanOrEqual(7 + oldLocal / 1000 - 0.001);
    expect(shifted[0]! + shifted[1]!).toBeCloseTo(11, 3);
    await page.evaluate(() => {
      const { timeline, starts } = window.groupTest;
      starts.length = 0;
      timeline.activeGroups[0]!.startTime -= 1500;
    });
    await expect.poll(activeSounds).toBe(1);
    await expect.poll(async () => (await starts()).length).toBeGreaterThan(0);
    await page.evaluate(() => { window.groupTest.starts.length = 0; });
    await jump.click();
    await expect.poll(async () => (await starts())[0]?.[0] ?? 0).toBeGreaterThanOrEqual(7.5);
    expect(await page.evaluate(() => window.groupTest.timeline.currentTime)).toBeGreaterThanOrEqual(2000);
    await page.evaluate(() => { window.groupTest.timeline.rootTracks.find(track => track.type === "audio")!.muted = true; });
    await expect.poll(activeSounds).toBe(0);
    await page.evaluate(() => { window.groupTest.timeline.rootTracks.find(track => track.type === "audio")!.muted = false; });
    await expect.poll(activeSounds).toBe(1);
    await expect.poll(() => page.evaluate(() => window.groupTest.timeline.isPlaying)).toBe(false);
    expect(await activeSounds()).toBe(0);
    for (const [offset, duration] of await starts()) expect(offset! + duration!).toBeCloseTo(9.5, 3);
    expect(await page.evaluate(() => window.groupTest.timeline.currentTime)).toBe(4000);
    await page.evaluate(() => window.groupTest.timeline.setCurrentTime(500));
    await page.mouse.move(flatRoot.x, flatRoot.y);
    await page.mouse.down();
    await page.mouse.move(flatRoot.x + 48, flatRoot.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await center(target)).x - flatRoot.x - 48)).toBeLessThan(1);
    await page.evaluate(() => window.groupTest.timeline.navigateToGroup(0));
    await expect(toggle).toHaveCount(0);
    await expect.poll(async () => Math.abs((await center(front.locator(".bas-danmaku-item-inner"))).x - flatRoot.x - 48)).toBeLessThan(1);
    expect(errors).toEqual([]);
    await holdEndFrame();
  } finally {
    await page.evaluate(() => window.groupTest.cleanup());
  }
});
