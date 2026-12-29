import { expect, test } from "@playwright/test";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import { holdEndFrame } from "../shared/pacing";
import { buildShotVideo, encodeShotColors } from "../shared/shotVideo";

test("#210 offline shot detection: review, cancel, apply, navigate, undo and release", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await installWebDirectoryPickerBridge(page, `shots-${Date.now()}`);
  await page.goto("./");
  const ui = (name: string) => page.locator(`[data-ui="${name}"]`);
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("镜头复核");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(ui("editor-shell")).toBeVisible();
  const openTimeline = async () => {
    await ui("timeline-marker-list-trigger").click();
    await ui("timeline-detect-shots").click();
  };
  await openTimeline();
  await expect(ui("shot-dialog")).toContainText("请先");
  await page.keyboard.press("Escape");
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  await ui("toggle-reference-popover").click();
  const file = {
    name: "shots.webm",
    mimeType: "video/webm",
    buffer: buildShotVideo(await page.evaluate(encodeShotColors))
  };
  await ui("preview-reference-file-input").setInputFiles(file);
  const video = ui("preview-reference-video");
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
  await ui("reference-detect-shots").click();
  const start = ui("shot-start");
  const cancelDuringScan = async (action: "cancel" | "close" | "replace") => {
    await page.evaluate(async mode => {
      const button = (name: string) => document.querySelector<HTMLButtonElement>(`[data-ui="shot-${name}"]`)!;
      button("start").click();
      await Promise.resolve();
      if (!document.querySelector('[role="progressbar"]')) throw new Error("Missing scan progress");
      if (mode === "cancel") button("cancel").click();
      if (mode === "close")
        document.querySelector<HTMLButtonElement>('[data-ui="shot-dialog"] [data-slot="dialog-close"]')!.click();
      if (mode === "replace") {
        const input = document.querySelector<HTMLInputElement>('[data-ui="preview-reference-file-input"]')!;
        const transfer = new DataTransfer();
        transfer.items.add(new File(["invalid"], "broken.webm", { type: "video/webm" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change"));
      }
    }, action);
  };
  const resources = await page.evaluateHandle(() => {
    const videos: HTMLVideoElement[] = [];
    const canvases: HTMLCanvasElement[] = [];
    const original = Document.prototype.createElement;
    // A seeked event can precede presentation by one frame. Keep a real earlier frame for the 1s seek.
    const NativeFrame = window.VideoFrame;
    let previous: VideoFrame | undefined;
    let delayed: VideoFrame | undefined;
    window.VideoFrame = new Proxy(NativeFrame, {
      construct(target, args) {
        const frame = Reflect.construct(target, args) as VideoFrame;
        const video = args[0];
        if (video instanceof HTMLVideoElement && !video.isConnected && !delayed) {
          if (previous && Math.abs(video.currentTime - 1) < 0.001) {
            frame.close();
            delayed = previous;
            previous = undefined;
            return delayed;
          }
          previous?.close();
          previous = frame.clone();
        }
        return frame;
      }
    });
    let seeks = 0;
    Document.prototype.createElement = function (tag: string, opts?: ElementCreationOptions) {
      const el = original.call(this, tag, opts);
      if (el instanceof HTMLVideoElement) {
        videos.push(el);
        el.addEventListener("seeking", () => seeks++);
      }
      if (el instanceof HTMLCanvasElement) canvases.push(el);
      return el;
    };
    return {
      released: () => videos.filter(v => !v.isConnected && v.muted && v.playsInline && !v.hasAttribute("src")).length,
      freed: () => canvases.filter(c => !c.width && !c.height).length,
      seeks: () => seeks,
      delayedFrameReleased: () => delayed?.codedWidth === 0,
      restore: () => {
        previous?.close();
        delayed?.close();
        window.VideoFrame = NativeFrame;
        Document.prototype.createElement = original;
      }
    };
  });
  await cancelDuringScan("cancel");
  await expect.poll(() => resources.evaluate(r => r.released())).toBe(1);
  await expect(start).toBeEnabled();
  await start.click();
  const results = ui("shot-row");
  await expect(results).toHaveCount(3);
  expect(await results.evaluateAll(rows => rows.map(row => row.getAttribute("data-time")))).toEqual([
    "1000",
    "2033.3",
    "3000"
  ]);
  expect(await time()).toBe(0);
  expect(await resources.evaluate(r => r.delayedFrameReleased())).toBe(true);
  await expect.poll(() => resources.evaluate(r => r.released())).toBe(2);
  await expect.poll(() => resources.evaluate(r => r.freed())).toBeGreaterThanOrEqual(2);
  const seeks = await resources.evaluate(r => r.seeks());
  expect(seeks).toBeGreaterThan(15);
  const slider = ui("shot-sensitivity").getByRole("slider");
  const rail = await ui("shot-sensitivity").boundingBox();
  const thumb = await slider.boundingBox();
  if (!rail || !thumb) throw new Error("Missing sensitivity slider");
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rail.x, rail.y + rail.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(results).toHaveCount(2);
  await slider.press("End");
  await expect(results).toHaveCount(3);
  await ui("shot-minimum").fill("1200");
  // The strongest transition is in the middle. Both neighbours are closer than 1.2 s.
  await expect(results).toHaveCount(1);
  await expect(results).toHaveAttribute("data-time", "2033.3");
  await ui("shot-minimum").fill("1000");
  await expect(results).toHaveCount(2);
  await expect(results.first()).toHaveAttribute("data-time", "1000");
  await expect(results.last()).toHaveAttribute("data-time", "2033.3");
  await ui("shot-minimum").fill("300");
  await expect(results).toHaveCount(3);
  expect(await resources.evaluate(r => r.seeks())).toBe(seeks);
  await results.first().locator("img").first().click();
  await expect.poll(time).toBeCloseTo(0.9667, 3);
  await results.first().locator("img").last().click();
  await expect.poll(time).toBeCloseTo(1, 3);
  await results.nth(1).getByRole("checkbox").click();
  await ui("shot-apply").click();
  const markers = page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="cut"]');
  await expect(markers).toHaveCount(2);
  await expect(markers.first()).toHaveAttribute("title", /切点/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(markers).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(markers).toHaveCount(2);
  await markers.first().click();
  await page.keyboard.press("]");
  await expect.poll(time).toBeCloseTo(3, 3);
  await page.keyboard.press("[");
  await expect.poll(time).toBeCloseTo(1, 3);
  await markers.last().click();
  await expect.poll(time).toBeCloseTo(3, 3);
  await markers.first().click({ modifiers: ["Alt"] });
  await expect(markers).toHaveCount(1);
  await openTimeline();
  await ui("shot-clear").click();
  await expect(markers).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(markers).toHaveCount(1);
  // Only replace [1s, 3s). The cut on the out point must retain its original ID.
  await markers.first().click();
  await page.keyboard.press("KeyO");
  await ui("preview-timecode-edit").click();
  await ui("preview-timecode-input").fill("1000ms");
  await ui("preview-timecode-input").press("Enter");
  await page.keyboard.press("KeyI");
  await expect(ui("timeline-work-area")).toBeVisible();
  await openTimeline();
  await expect(ui("shot-dialog").getByRole("button", { name: "当前工作区" })).toHaveAttribute("aria-pressed", "true");
  await ui("shot-dialog").getByRole("button", { name: /精细/ }).click();
  await start.click();
  await expect(results).toHaveCount(2);
  await expect(results.first()).toHaveAttribute("data-time", "1000");
  await expect(results.last()).toHaveAttribute("data-time", "2033.3");
  await ui("shot-dialog").getByRole("button", { name: /替换/ }).click();
  await ui("shot-apply").click();
  await expect(markers).toHaveCount(3);
  await openTimeline();
  await cancelDuringScan("close");
  await expect.poll(() => resources.evaluate(r => r.released())).toBe(4);
  await openTimeline();
  await cancelDuringScan("replace");
  await expect.poll(() => resources.evaluate(r => r.released())).toBe(5);
  await expect(ui("shot-dialog")).toHaveCount(0);
  await openTimeline();
  await start.click();
  await expect(ui("shot-dialog").getByRole("alert")).toContainText("无法读取视频帧");
  await expect.poll(() => resources.evaluate(r => r.released())).toBe(6);
  await page.keyboard.press("Escape");
  await expect(markers).toHaveCount(3);
  await resources.evaluate(r => r.restore());
  await resources.dispose();
  expect(errors).toEqual([]);
  await holdEndFrame();
});

test("#210 negative video offset: review and reopen cuts beyond the last clip", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 620 });
  await installWebDirectoryPickerBridge(page, `offset-${Date.now()}`);
  await page.goto("./");
  const ui = (name: string) => page.locator(`[data-ui="${name}"]`);
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("负偏移切点");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await ui("toggle-reference-popover").click();
  await ui("preview-reference-file-input").setInputFiles({
    name: "local.webm",
    mimeType: "video/webm",
    buffer: buildShotVideo(await page.evaluate(encodeShotColors))
  });
  await ui("reference-offset-input").fill("-60000");
  await ui("reference-offset-input").press("Enter");
  await ui("preview-reference-popover").evaluate(el => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(ui("reference-detect-shots")).toBeInViewport({ ratio: 1, timeout: 2000 });
  await ui("reference-detect-shots").click();
  await ui("shot-start").click();
  await expect(ui("shot-row").last()).toHaveAttribute("data-time", "63000");
  await ui("shot-apply").click();
  const markers = page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="cut"]');
  const scrollToCuts = async () => {
    await ui("timeline-tracks").evaluate(el => {
      el.scrollLeft = 5700;
    });
    await expect(markers).toHaveCount(3);
  };
  await scrollToCuts();
  await markers.last().click();
  const video = ui("preview-reference-video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(3, 3);
  await expect(ui("preview-timecode-mode")).toHaveText("00:01:03:00");
  await ui("editor-shell").locator('button[aria-label="返回项目列表"]').click();
  await expect(ui("projects-shell")).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: "负偏移切点" }).first().click();
  await expect(ui("editor-shell")).toBeVisible();
  await expect(video).toHaveCount(0);
  await scrollToCuts();
  await ui("timeline-marker-list-trigger").click();
  await page.locator("[data-marker-edit]").last().click();
  await expect(page.locator("[data-marker-edit-label]")).toBeDisabled();
  const timeInput = page.locator("[data-marker-id] input:enabled");
  await timeInput.fill("63500ms");
  await timeInput.press("Enter");
  await page.keyboard.press("Escape");
  await markers.last().click();
  await expect(ui("preview-timecode-mode")).toHaveText("00:01:03:15");
  await ui("timeline-marker-list-trigger").click();
  await ui("timeline-detect-shots").click();
  await ui("shot-clear").click();
  await expect(markers).toHaveCount(0);
  // Exercise the HTML5 fallback without VideoFrame. Choices follow timestamps across recycled rows.
  await page.evaluate(() => Reflect.deleteProperty(window, "VideoFrame"));
  await ui("toggle-reference-popover").click();
  await ui("preview-reference-file-input").setInputFiles({
    name: "fast.webm",
    mimeType: "video/webm",
    buffer: buildShotVideo(await page.evaluate(encodeShotColors), frame => Math.floor(frame / 15) % 2)
  });
  await ui("reference-detect-shots").click();
  await ui("shot-dialog").getByRole("button", { name: /精细/ }).click();
  await ui("shot-start").click();
  await expect(ui("shot-dialog")).toContainText("选中 7 / 7");
  const first = ui("shot-row").first();
  await first.getByRole("checkbox").click();
  await first.evaluate(row => {
    const viewport = row.parentElement!.parentElement!;
    viewport.scrollTop = viewport.scrollHeight;
  });
  const last = ui("shot-row").last();
  await expect(last).toHaveAttribute("data-time", "3500");
  await last.getByRole("checkbox").click();
  await last.locator("img").last().click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(3.5, 3);
  await ui("shot-minimum").fill("800");
  await expect(first).toHaveAttribute("data-time", "500");
  await expect(first.getByRole("checkbox")).not.toBeChecked();
  await ui("shot-minimum").fill("300");
  await expect(ui("shot-dialog")).toContainText("选中 5 / 7");
  await ui("shot-apply").click();
  await expect(markers).toHaveCount(5);
  await holdEndFrame();
});
