import { expect, test, type Page } from "@playwright/test";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import { createTestWavBuffer } from "../shared/fixtures";

type Timeline = ReturnType<typeof import("../../src/stores/timeline").useTimelineStore>;
type Danmu = ReturnType<typeof import("../../src/stores/danmu").useDanmuStore>;
type AudioStore = ReturnType<typeof import("../../src/stores/audio").useAudioStore>;

const rateButton = (page: Page) => page.locator('[data-ui="preview-rate-trigger"]');
const chooseRate = async (page: Page, rate: number) => {
  await rateButton(page).click();
  await page.locator('[data-ui="preview-rate-menu"]').getByText(`${rate}×`, { exact: true }).click();
  await expect(rateButton(page)).toHaveText(`${rate}×`);
  await expect(rateButton(page)).toHaveAttribute("aria-expanded", "false");
};

test.beforeEach(async ({ page }) => {
  await installWebDirectoryPickerBridge(page, `playback-rate-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("变速预览");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
  await expect(rateButton(page)).toHaveText("1×");
});

const seedScene = async (page: Page, durationMs: number) => {
  const scene = await page.evaluateHandle(durationMs => {
    const root = document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    };
    const stores = root.__vue_app__.config.globalProperties.$pinia._s;
    const timeline = stores.get("timeline") as Timeline;
    const danmu = stores.get("danmu") as Danmu;
    const add = (content: string, start: number, y: string) => {
      const resource = danmu.add("text", { content, x: "10%", y, durationMs: durationMs - start });
      const clip = timeline.addClip(resource, timeline.addTrack()!, start)!;
      return clip.id;
    };
    const motion = add("Motion", 0, "15%");
    timeline.upsertClipKeyframeAtTime(motion, 4000, { x: "70%" });
    const delayed = add("Delayed", 1500, "45%");
    const label = add("Before", 0, "75%");
    timeline.upsertClipKeyframeAtTime(label, 2500, { content: "After" });
    timeline.setCurrentTime(0);
    return { timeline, audio: stores.get("audio") as AudioStore, motion, delayed, label };
  }, durationMs);
  await expect(page.locator("#danmaku .bas-danmaku-item")).toHaveCount(3);
  return scene;
};

for (const rate of [0.5, 2]) {
  test(`#128 ${rate}×: timecode, motion, delayed reveal, transience and end stop follow wall time`, async ({ page }) => {
    const scene = await seedScene(page, 5000);
    await chooseRate(page, rate);
    await expect(rateButton(page)).toHaveClass(/bg-secondary/);
    const result = await page.evaluate(async ({ motion, label, delayed, timeline }) => {
      const find = (id: string) => document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${id}`)!;
      const timecode = document.querySelector('[data-ui="preview-timecode-mode"]')!;
      const play = document.querySelector<HTMLButtonElement>(".preview-play-button")!;
      const start = performance.now();
      play.click();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      const item = find(motion);
      const x = () => new DOMMatrixReadOnly(getComputedStyle(item).transform).m41;
      const stage = item.closest<HTMLElement>(".bas-danmaku")!;
      // BAS 以舞台内容宽度换算百分比；外层 #danmaku 另含画布边框。
      const targetX = stage.offsetWidth * 0.7;
      const rates = Array.from(new Set(stage.getAnimations({ subtree: true }).map(a => a.playbackRate)));
      const motionAnimation = item.getAnimations().find(a => a.effect?.getTiming().duration === 4000)!;
      let revealMs = 0;
      let changeMs = 0;
      let arrivalMs = 0;
      let maxClockError = 0;
      let maxTimecodeError = 0;
      let maxAnimationError = 0;
      let replaced = false;
      while (performance.now() - start < 12000 && !document.querySelector(".bas-danmaku-pause")) {
        await frame();
        const elapsed = performance.now() - start;
        const [, , seconds, frames] = timecode.textContent!.trim().split(":").map(Number);
        const projectMs = 1000 * (seconds! + frames! / 30);
        if (projectMs >= 5000) break;
        replaced ||= item !== find(motion);
        maxClockError = Math.max(maxClockError, Math.abs(timeline.currentTime / rates[0]! - elapsed));
        maxTimecodeError = Math.max(maxTimecodeError, Math.abs(projectMs - timeline.currentTime));
        if (projectMs > 500 && projectMs < 3500) {
          maxAnimationError = Math.max(maxAnimationError, Math.abs(Number(motionAnimation.currentTime) - timeline.currentTime));
        }
        if (!revealMs && Number(getComputedStyle(find(delayed)).opacity) > 0.9) revealMs = elapsed;
        if (!changeMs && find(label).textContent?.includes("After")) changeMs = elapsed;
        if (!arrivalMs && Math.abs(x() - targetX) < 1) arrivalMs = elapsed;
      }
      return {
        rates, replaced, revealMs, changeMs, arrivalMs, maxClockError, maxTimecodeError, maxAnimationError,
        endMs: performance.now() - start
      };
    }, scene);
    await test.info().attach("时钟与动画实测（毫秒）", {
      body: JSON.stringify(result), contentType: "application/json"
    });
    expect(result.rates).toEqual([rate]);
    expect(result.replaced).toBe(false);
    expect(result.maxClockError, JSON.stringify(result)).toBeLessThan(180);
    expect(result.maxTimecodeError).toBeLessThanOrEqual(1000 / 30);
    expect(result.maxAnimationError / rate, JSON.stringify(result)).toBeLessThan(100);
    for (const [elapsed, expected] of [[result.revealMs, 1500], [result.changeMs, 2500],
      [result.arrivalMs, 4000], [result.endMs, 5000]] as const) {
      expect(Math.abs(elapsed - expected / rate), JSON.stringify(result)).toBeLessThan(180);
    }
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:05:00");
    await expect(page.locator(".bas-danmaku-pause")).toHaveCount(1);
  });
}

test("#128 live menu and keyboard rate changes preserve animations, reschedule audio and loop at 2×", async ({ page }) => {
  const scene = await seedScene(page, 30000);
  const nextFrame = page.locator('[data-ui="preview-next-frame"]');
  await expect(nextFrame).toHaveAttribute("title", /Shift\+\./);
  await page.evaluate(({ wav, scene }) => {
    const { timeline, audio } = scene;
    const data = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
    const file = new File([data], "tone.wav", { type: "audio/wav" });
    const url = URL.createObjectURL(file);
    const resource = { id: "tone", name: file.name, type: "audio-file" as const, duration: 12000, url, file };
    audio.add(resource);
    timeline.addClip(resource, timeline.addTrack("Audio", "audio")!, 0);
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      document.body.dataset.audioRate = String(this.playbackRate.value);
      document.body.dataset.audioOffset = String(args[1]);
      return start.apply(this, args);
    };
  }, { wav: createTestWavBuffer(12).toString("base64"), scene });
  await page.locator(".preview-play-button").click();
  await expect(page.locator("body")).toHaveAttribute("data-audio-rate", "1");
  const motion = await scene.evaluate(s => s.motion);
  const item = page.locator(`.bas-danmaku-item--obj_${motion}`);
  const animation = await item.evaluateHandle(el => el.getAnimations()[0]!);
  const start = await animation.evaluate(a => Number(a.currentTime));
  await chooseRate(page, 0.5);
  await expect(nextFrame).not.toHaveAttribute("title", /Shift\+\./, { timeout: 2000 });
  await expect(nextFrame).toHaveAttribute("title", /Shift\+→/);
  await expect(rateButton(page)).toHaveAttribute("title", /Shift\+\./);
  await expect(page.locator("body")).toHaveAttribute("data-audio-rate", "0.5");
  expect(await animation.evaluate(a => a.playbackRate)).toBe(0.5);
  await page.keyboard.press("Shift+Comma");
  await expect(rateButton(page)).toHaveText("0.25×");
  await page.keyboard.press("Shift+Period");
  await expect(rateButton(page)).toHaveText("0.5×");
  await chooseRate(page, 2);
  await expect(page.locator("body")).toHaveAttribute("data-audio-rate", "2");
  expect(Number(await page.locator("body").getAttribute("data-audio-offset"))).toBeGreaterThan(0);
  expect(await item.evaluate((el, a) => el.getAnimations().includes(a), animation)).toBe(true);
  expect(await animation.evaluate(a => Number(a.currentTime))).toBeGreaterThan(start);
  const drift = await page.evaluate(({ animation, scene }) =>
    Math.abs(Number(animation.currentTime) - scene.timeline.currentTime), { animation, scene });
  expect(drift).toBeLessThan(100);
  await animation.dispose();
  const loops = await page.evaluate(async ({ timeline }) => {
    timeline.setWorkArea(1000, 2000);
    timeline.setCurrentTime(1000);
    timeline.setLoopEnabled(true);
    const samples: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 1400) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      samples.push(timeline.currentTime);
    }
    const animations = document.querySelector(".bas-danmaku")!.getAnimations({ subtree: true });
    return {
      min: Math.min(...samples), max: Math.max(...samples), jumps: samples.filter((s, i) => s < samples[i - 1]!).length,
      resumed: animations.some(a => a.effect!.getTiming().delay! < 0 && a.playbackRate === 2)
    };
  }, scene);
  expect(loops.min).toBeGreaterThanOrEqual(1000);
  expect(loops.max).toBeLessThan(2000);
  expect(loops.jumps).toBeGreaterThanOrEqual(2);
  expect(loops.resumed).toBe(true);
  await page.locator(".preview-play-button").click();
  await page.evaluate(({ audio }) => audio.clear(), scene);
});

test("#128 menus are exclusive and input and dialog focus protect shortcuts", async ({ page }) => {
  await seedScene(page, 5000);
  const rate = rateButton(page);
  const menu = page.locator('[data-ui="preview-rate-menu"]');
  await rate.click();
  await expect(menu.locator("button")).toHaveCount(6);
  await page.locator('[data-ui="preview-resolution-trigger"]').click();
  await expect(menu).toBeHidden();
  await rate.click();
  await expect(page.locator('[data-ui="preview-resolution-width"]')).toBeHidden();
  await page.locator('.preview-settings button[title="视图缩放"]').click();
  await expect(menu).toBeHidden();
  await rate.click();
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  await expect(menu).toBeHidden();
  await page.keyboard.press("Shift+Period");
  await expect(rate).toHaveText("1×");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "导出", exact: true }).click();
  await expect(page.locator('[data-ui="bas-export-dialog"]')).toBeVisible();
  await page.keyboard.press("Shift+Comma");
  await expect(rate).toHaveText("1×");
});
