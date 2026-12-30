import { expect, test, type Locator, type Page } from "@playwright/test";
import { createTestWavBuffer } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";

// Three consecutive test tones, with only the left channel active in the first second.
function stereoFixture() {
  const rate = 24000;
  const wav = createTestWavBuffer(36, rate);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  for (let i = 0; i < 18 * rate; i++) {
    const hz = [80, 1000, 8000][Math.floor(i / rate) % 3]!;
    const sample = Math.round(23000 * Math.sin((2 * Math.PI * hz * i) / rate));
    wav.writeInt16LE(sample, 44 + i * 4);
    wav.writeInt16LE(i < rate ? 0 : sample, 46 + i * 4);
  }
  return wav;
}

async function drag(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Missing drag target");
  const x = box.x + Math.min(200, box.width / 2);
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

function pixels(canvas: Locator, left = 0, width = 40) {
  return canvas.evaluate((el: HTMLCanvasElement, [x, w]) => {
    const { height } = el;
    const data = el.getContext("2d")!.getImageData(x!, 0, w!, height).data;
    const burn = parseInt(getComputedStyle(el).getPropertyValue("--waveform-clip").trim().slice(1), 16);
    let top = 0, bottom = 0, red = 0, green = 0, blue = 0, mass = 0, clipped = 0;
    const levels = new Set<number>();
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]!;
      if (!a) continue;
      if (a === 255 && ((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!) === burn) clipped++;
      levels.add(a);
      if (i < Math.round(height / 2) * w! * 4) top += a;
      else bottom += a;
      red += data[i]! * a;
      green += data[i + 1]! * a;
      blue += data[i + 2]! * a;
      mass += (1 - i / data.length) * a;
    }
    return { top, bottom, red, green, blue, clipped, levels: levels.size, ink: top + bottom, center: mass / (top + bottom || 1) };
  }, [left, width]);
}

test("audio views share playback decode, follow edits and theme, and stay idle during playback (#196)", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "showDirectoryPicker");
    const counts = { fetches: 0, decodes: 0 };
    Object.assign(window, { audioCounts: counts });
    window.fetch = new Proxy(window.fetch, {
      apply(target, receiver, args) {
        if (String(args[0]).startsWith("blob:")) counts.fetches++;
        return Reflect.apply(target, receiver, args);
      }
    });
    AudioContext.prototype.decodeAudioData = new Proxy(AudioContext.prototype.decodeAudioData, {
      apply(target, receiver, args) {
        counts.decodes++;
        return Reflect.apply(target, receiver, args);
      }
    });
  });
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).click();
  await page.locator("#project-name").fill("Waveform");
  await page.getByRole("button", { name: "创建项目" }).click();
  const mode = page.locator('[data-ui="waveform-view"]');
  const change = async (name: string) => {
    await mode.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(mode).toHaveAttribute("title", new RegExp(name));
  };
  const row = page.locator(".resource-item", { hasText: "tones.wav" });
  const addTrack = async () => {
    await row.hover();
    await row.getByRole("button", { name: "添加到新轨道" }).click();
  };
  await page.locator('input[accept*="audio/*"]').setInputFiles({ name: "tones.wav", mimeType: "audio/wav", buffer: stereoFixture() });
  await expect(row).toBeVisible();
  await expect(mode).toHaveCount(0);
  await addTrack();
  const tracks = page.locator('[data-ui="timeline-tracks"]');
  const clip = tracks.locator("[data-clip-id]").first();
  const canvas = clip.locator("canvas");
  await expect.poll(async () => (await pixels(canvas)).ink).toBeGreaterThan(0);
  await expect(mode).toHaveAttribute("title", /频谱着色/);
  await expect.poll(async () => (await pixels(canvas)).levels).toBeGreaterThanOrEqual(2);
  const play = page.locator(".preview-play-button");
  await play.click();
  await expect(play).toHaveAttribute("title", "暂停");
  const playback = await canvas.evaluate(async (el: HTMLCanvasElement) => {
    const parent = el.parentElement!;
    const head = document.querySelector<HTMLElement>(".timeline-playhead--content")!;
    const start = head.style.left;
    let reads = 0, draws = 0;
    const rect = parent.getBoundingClientRect.bind(parent);
    const ctx = el.getContext("2d")!;
    const draw = ctx.fillRect.bind(ctx);
    parent.getBoundingClientRect = () => { reads++; return rect(); };
    ctx.fillRect = (...args) => { draws++; draw(...args); };
    try {
      for (let i = 0; i < 15; i++) await new Promise(requestAnimationFrame);
      return { moved: head.style.left !== start, reads, draws };
    } finally {
      parent.getBoundingClientRect = rect;
      ctx.fillRect = draw;
    }
  });
  await play.click();
  expect(playback).toEqual({ moved: true, reads: 0, draws: 0 });
  const low = await pixels(canvas, 20), mid = await pixels(canvas, 120), high = await pixels(canvas, 220);
  expect(low.red).toBeGreaterThan(low.blue);
  expect(mid.green).toBeGreaterThan(mid.red);
  expect(high.blue).toBeGreaterThan(high.red);
  await page.evaluate(() => document.documentElement.classList.toggle("dark"));
  await expect.poll(async () => (await pixels(canvas, 20)).red).not.toBe(low.red);
  await change("经典");
  await expect.poll(async () => (await pixels(canvas, 20)).levels).toBeGreaterThanOrEqual(2);
  const header = page.locator("[data-track-header-id]").nth(1);
  const resize = header.locator("[data-track-resize-handle]");
  // #184 / #189: resetting the outer layout leaves track density and the audio view intact.
  const panel = page.locator('[data-ui="panel-bottom"]');
  const settings = page.locator('[data-ui="editor-settings"]');
  await panel.click();
  await expect(panel).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-track-height="76"]').click();
  await expect(resize).toHaveAttribute("aria-valuenow", "76");
  await expect.poll(async () => (await pixels(canvas, 20)).bottom).toBe(0);
  await settings.click();
  await page.locator('[data-ui="reset-layout"]').click();
  await settings.click();
  await expect(panel).toHaveAttribute("aria-pressed", "false");
  await expect(resize).toHaveAttribute("aria-valuenow", "76");
  await expect(mode).toHaveAttribute("title", /经典/);
  await expect.poll(async () => (await pixels(canvas, 20)).top).toBeGreaterThan(0);
  await page.locator('[data-track-height="40"]').click();
  await expect.poll(async () => (await pixels(canvas, 20)).bottom).toBeGreaterThan(0);
  for (let i = 0; i < 5; i++) await resize.press("ArrowDown");
  await expect(resize).toHaveAttribute("aria-valuenow", "80");
  await expect.poll(async () => (await pixels(canvas, 20)).bottom).toBe(0);
  expect((await pixels(canvas, 20)).top).toBeGreaterThan(0);
  expect((await pixels(canvas, 120)).bottom).toBeGreaterThan(0);
  const volume = clip.getByTitle("拖动调整片段音量");
  await drag(page, volume, 0, -10);
  await expect.poll(async () => (await pixels(canvas, 120)).clipped).toBeGreaterThan(0);
  await drag(page, volume, 0, 10);
  await expect.poll(async () => (await pixels(canvas, 120)).clipped).toBe(0);
  const before = await pixels(canvas, 120);
  await drag(page, volume, 0, 10);
  await expect.poll(async () => (await pixels(canvas, 120)).ink).toBeLessThan(before.ink);
  await header.getByTitle("静音轨道", { exact: true }).click();
  await expect.poll(async () => (await pixels(canvas)).ink).toBe(0);
  await change("频谱图");
  expect((await pixels(canvas, 120)).ink).toBe(0);
  await header.getByTitle("取消静音轨道").click();
  await expect.poll(async () => (await pixels(canvas, 120)).ink).toBeGreaterThan(0);
  await expect.poll(async () => (await pixels(canvas, 220)).center).toBeGreaterThan((await pixels(canvas, 120)).center);
  const quiet = await pixels(canvas, 120);
  await page.evaluate(() => document.documentElement.classList.toggle("dark"));
  await expect.poll(async () => (await pixels(canvas, 120)).red).not.toBe(quiet.red);
  await drag(page, volume, 0, -10);
  await expect.poll(async () => (await pixels(canvas, 120)).ink).toBeGreaterThan(quiet.ink);
  await addTrack();
  const solo = page.locator('[data-ui="track-solo-toggle"]').last();
  await solo.click();
  await expect.poll(async () => (await pixels(canvas)).ink).toBe(0);
  await change("频谱着色");
  expect((await pixels(canvas)).ink).toBe(0);
  await solo.click();
  await expect.poll(async () => (await pixels(canvas, 20)).top).toBeGreaterThan(0);
  await clip.click({ position: { x: 190, y: 23 } });
  await expect(clip.locator('[data-handle="left"]')).toBeVisible();
  await drag(page, clip.locator('[data-handle="left"]'), 105, 0);
  await expect.poll(async () => (await pixels(canvas, 20)).bottom).toBeGreaterThan(0);
  const trimmed = await pixels(canvas, 20);
  expect(trimmed.green).toBeGreaterThan(trimmed.red);
  await change("频谱图");
  const width = (await clip.boundingBox())!.width;
  await page.locator('[data-ui="timeline-zoom-in"]').click();
  await expect.poll(async () => (await clip.boundingBox())!.width).toBeGreaterThan(width);
  await tracks.evaluate(el => { el.scrollLeft = 600; });
  await expect.poll(() => canvas.evaluate(el => parseFloat(el.style.left))).toBeGreaterThan(0);
  await expect.poll(async () => (await pixels(canvas)).ink).toBeGreaterThan(0);
  expect(await page.evaluate(() => Reflect.get(window, "audioCounts"))).toEqual({ fetches: 1, decodes: 1 });
  await pauseForVideo();
  await page.getByRole("button", { name: "返回项目列表" }).click();
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.reload();
  await page.getByRole("article").filter({ hasText: "Waveform" }).click();
  await expect(mode).toHaveAttribute("title", /频谱图/);
  await expect(resize).toHaveAttribute("aria-valuenow", "80");
  await expect.poll(async () => (await pixels(canvas)).ink).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  await holdEndFrame();
});
