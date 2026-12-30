import { expect, test, type Page } from "@playwright/test";
import { createTestWavBuffer } from "../shared/fixtures";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import type { useTimelineStore } from "../../src/stores/timeline";

type Probe = Window & {
  starts: { offset: number; duration: number; rate: number }[];
  clicks: number[];
  stops: number;
  timeline: ReturnType<typeof useTimelineStore>;
};

async function setup(page: Page) {
  await installWebDirectoryPickerBridge(page, `audio-scrub-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("音频对轨");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  const buffer = createTestWavBuffer(6);
  buffer.fill(0, 44, 44 + 8000 * 2);
  await page.locator('[data-ui="resources-header"] input[accept*="audio/*"]').setInputFiles({
    name: "tone.wav", mimeType: "audio/wav", buffer
  });
  const row = page.locator(".resource-item", { hasText: "tone" });
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await page.locator('[data-clip-kind="resource"]').click({ position: { x: 35, y: 6 } });
  await page.evaluate(() => {
    const w = window as unknown as Probe;
    const app = document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, Probe["timeline"]> } } } };
    };
    w.timeline = app.__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    w.starts = [];
    w.clicks = [];
    w.stops = 0;
    const { start, stop } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (when, offset = 0, duration = 0) {
      w.starts.push({ offset, duration, rate: this.playbackRate.value });
      return start.call(this, when, offset, duration);
    };
    AudioBufferSourceNode.prototype.stop = function (when) {
      w.stops++;
      return stop.call(this, when);
    };
    const click = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      w.clicks.push(when);
      return click.call(this, when);
    };
  });
}

test("#182 锁定音轨同时禁用音量、静音与精确对轨，解锁后可滑移、撤销及重置", async ({ page }) => {
  await setup(page);
  const mute = page.getByRole("switch");
  const lock = page.locator('[data-ui="track-lock-toggle"]').last();
  await lock.click();
  await expect(mute).toBeDisabled({ timeout: 2500 });
  const timing = page.locator('[data-ui="audio-timing"]');
  await expect(timing.locator("input:disabled")).toHaveCount(3);
  await expect(timing.locator("button:disabled")).toHaveCount(2);
  await expect(page.locator('[data-ui="audio-controls"] [data-slot="slider"][data-disabled]')).toHaveCount(2);
  await lock.click();
  await mute.click();
  await expect(mute).toBeChecked();
  await mute.click();
  const start = timing.locator('[data-ui="audio-startTime"]');
  const duration = timing.locator('[data-ui="audio-duration"]');
  const offset = timing.locator('[data-ui="audio-sourceInMs"]');
  await start.fill("500.3");
  await start.press("Enter");
  await duration.fill("2000");
  await duration.press("Enter");
  await expect(start).toHaveValue("500.3");
  const wave = () => page.locator('[data-clip-kind="resource"] canvas').first().evaluate(c => (c as HTMLCanvasElement).toDataURL());
  const before = await wave();
  await offset.fill("1400");
  await expect.poll(wave).not.toBe(before);
  await offset.press("Enter");
  await expect(duration).toHaveValue("2000");
  await page.keyboard.press("Control+z");
  await expect(offset).toHaveValue("0");
  await expect(duration).toHaveValue("2000");
  await offset.fill("1000");
  await offset.press("Escape");
  await expect(offset).toHaveValue("0", { timeout: 2000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as Probe).timeline.slipPreview)).toBeNull();
  const slider = (await timing.locator('[data-slot="slider"]').boundingBox())!;
  await page.mouse.move(slider.x + 6, slider.y + slider.height / 2);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width / 2, slider.y + slider.height / 2, { steps: 4 });
  await expect.poll(async () => Number(await offset.inputValue())).toBeGreaterThan(1800);
  const source = () => page.evaluate(() => {
    const { tracks } = (window as unknown as Probe).timeline;
    return tracks.find(track => track.type === "audio")!.clips[0]!.sourceInMs ?? 0;
  });
  expect(await source()).toBe(0);
  await page.mouse.up();
  await expect.poll(source).toBeGreaterThan(1800);
  const saved = await source();
  await page.keyboard.press("Control+z");
  await expect.poll(source).toBe(0);
  await page.keyboard.press("Control+y");
  await expect.poll(source).toBe(saved);
  await expect(start).toHaveValue("500.3");
  await expect(duration).toHaveValue("2000");
  await page.evaluate(() => (window as unknown as Probe).timeline.setCurrentTime(800));
  await timing.locator('[data-ui="audio-align"]').click();
  await expect(start).toHaveValue("800");
  await timing.locator('[data-ui="audio-reset"]').click();
  await expect(offset).toHaveValue("0");
  await expect(duration).toHaveValue("6000");
  await page.keyboard.press("Control+z");
  await expect(duration).toHaveValue("2000");
  await expect.poll(source).toBeGreaterThan(1800);
  await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: "音频对轨" }).first().click();
  await page.locator('[data-clip-kind="resource"]').click({ position: { x: 35, y: 6 } });
  await expect(start).toHaveValue("800");
  await expect(offset).toHaveValue(String(saved));
  await expect(duration).toHaveValue("2000");
});

test("#182 标尺、拖动与逐帧试听；周边试播越过循环区后回位，手动中断不回弹", async ({ page }) => {
  await setup(page);
  const toggle = page.locator('[data-ui="audio-scrub-toggle"]');
  const around = page.locator('[data-ui="play-around"]');
  const count = () => page.evaluate(() => (window as unknown as Probe).starts.length);
  const read = () => page.evaluate(() => {
    const { timeline: t, starts } = window as unknown as Probe;
    return { time: t.currentTime, playing: t.isPlaying, area: [t.workAreaInMs, t.workAreaOutMs, t.loopEnabled], last: starts[starts.length - 1] };
  });
  await page.keyboard.press("ArrowRight");
  expect(await count()).toBe(0);
  await page.keyboard.press("Alt+s");
  await page.keyboard.press("ArrowRight");
  await expect.poll(count, { timeout: 3000 }).toBe(1);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  // 预览区刚超过 512px 时，时间码编辑按钮和播放控制不能相互遮挡。
  await page.setViewportSize({ width: 1120, height: 760 });
  await expect.poll(() => page.evaluate(() => {
    const edit = document.querySelector('[data-ui="preview-timecode-edit"]')!.getBoundingClientRect();
    const controls = document.querySelector('.preview-transport')!.getBoundingClientRect();
    return controls.bottom <= edit.top || edit.right <= controls.left;
  }), { timeout: 2500 }).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(".time-ruler").click({ position: { x: 140, y: 8 } });
  await expect.poll(count).toBe(2);
  expect((await read()).last?.duration).toBeCloseTo(0.055, 4);
  for (const key of ["ArrowLeft", "Shift+ArrowRight", "Shift+ArrowLeft", "prev", "next"]) {
    const n = await count();
    if (key.includes("Arrow")) await page.keyboard.press(key);
    else await page.locator(`[data-ui="preview-${key}-frame"]`).click();
    await expect.poll(count).toBe(n + 1);
    const { time, last } = await read();
    expect(last!.offset).toBeCloseTo(time / 1000, 4);
    expect(last!.duration).toBeGreaterThanOrEqual(0.035);
    expect(last!.duration).toBeLessThanOrEqual(0.08);
  }
  const drag = async (cancel = false) => page.evaluate(async blur => {
    const w = window as unknown as Probe;
    const hit = document.querySelector<HTMLElement>(".timeline-playhead__hit-area")!;
    const x = hit.getBoundingClientRect().left + 75;
    const n = w.starts.length;
    hit.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    for (let i = 0; i < 20; i++) window.dispatchEvent(new MouseEvent("mousemove", { clientX: x + i }));
    await new Promise(requestAnimationFrame);
    await Promise.resolve();
    const stopped = w.stops;
    window.dispatchEvent(blur ? new Event("blur") : new MouseEvent("mouseup"));
    return [w.starts.length - n, w.stops - stopped];
  }, cancel);
  expect(await drag()).toEqual([1, 1]);
  expect(await drag(true)).toEqual([1, 1]);
  await page.evaluate(() => {
    const t = (window as unknown as Probe).timeline;
    t.setWorkArea(100, 700);
    t.setLoopEnabled(true);
    t.setCurrentTime(2500);
  });
  const area = [100, 700, true];
  const n = await count();
  await page.keyboard.press("Shift+k");
  await expect.poll(count).toBe(n + 1);
  const during = await read();
  expect(during.playing).toBe(true);
  expect(during.area).toEqual(area);
  expect(during.time).toBeGreaterThanOrEqual(1500);
  expect(during.last!.offset + during.last!.duration).toBeCloseTo(3.5, 3);
  await expect.poll(async () => (await read()).playing).toBe(false);
  expect(await read()).toMatchObject({ time: 2500, area });
  await around.click();
  await expect.poll(async () => (await read()).playing).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await read()).playing).toBe(false);
  expect((await read()).time).toBeLessThan(2500);
  await page.keyboard.press("Shift+k");
  await expect.poll(async () => (await read()).playing).toBe(true);
  expect(await drag()).toEqual([1, 1]);
  expect(await read()).toMatchObject({ playing: false, area });
  const start = page.locator('[data-ui="audio-startTime"]');
  await start.focus();
  await page.keyboard.press("Alt+s");
  await page.keyboard.press("Shift+k");
  expect((await read()).playing).toBe(false);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.locator("article", { hasText: "音频对轨" }).first().click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出", exact: true }).click();
  await expect(page.locator('[role="dialog"]')).toBeVisible();
  await page.keyboard.press("Alt+s");
  await page.keyboard.press("Shift+k");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:00");
});

test("#182 在分组中使用根音轨入点，BAS 与受限音频窗口共同回位", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const t = (window as unknown as Probe).timeline;
    const audio = t.tracks.find(track => track.type === "audio")!.clips[0]!;
    t.updateAudioClipTiming(audio.id, { startTime: 500, duration: 5000, sourceInMs: 800 });
  });
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const row = page.locator(".resource-item", { hasText: "文本弹幕" });
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await page.getByRole("button", { name: "创建分组" }).click();
  const input = page.getByLabel("开始时间（ms）");
  await input.fill("2000");
  await input.press("Enter");
  await input.blur();
  await page.locator('[data-clip-kind="group"]').dblclick();
  await expect(page.locator("#danmaku .bas-danmaku").first()).toBeVisible();
  await page.locator('[data-ui="toggle-group-context"]').click();
  await expect(page.locator('[data-ui="toggle-group-context"]')).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => {
    const { timeline } = window as unknown as Probe;
    timeline.generateBeatMarkers({ bpm: 120, startOffsetMs: 250 });
    timeline.setPlaybackRate(2);
  });
  await page.locator('[data-ui="metronome-toggle"]').click();
  await page.locator('[data-ui="audio-scrub-toggle"]').click();
  await page.locator('[data-ui="preview-next-frame"]').click();
  const lastStart = () => page.evaluate(() => {
    const { starts } = window as unknown as Probe;
    return starts[starts.length - 1];
  });
  await expect.poll(async () => (await lastStart())?.offset).toBeCloseTo(2.3333, 3);
  expect((await lastStart())?.rate).toBe(1);
  const anchor = await page.evaluate(() => (window as unknown as Probe).timeline.currentTime);
  await page.keyboard.press("Shift+k");
  await expect.poll(async () => (await lastStart())!.duration).toBeGreaterThan(0.7);
  const start = (await lastStart())!;
  expect(start.rate).toBe(2);
  expect(start.offset + start.duration).toBeCloseTo(3.3 + anchor / 1000, 3);
  await expect.poll(() => page.evaluate(() => (window as unknown as Probe).timeline.isPlaying)).toBe(false);
  const clicks = await page.evaluate(() => (window as unknown as Probe).clicks);
  expect(clicks).toHaveLength(2);
  expect(clicks[1]! - clicks[0]!).toBeCloseTo(0.25, 3);
  expect(await page.evaluate(() => (window as unknown as Probe).timeline.currentTime)).toBe(anchor);
  await expect(page.locator("#danmaku .bas-danmaku").first()).toBeVisible();
});
