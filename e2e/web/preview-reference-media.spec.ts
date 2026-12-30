import { expect, test, type Page } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

// Minimal 1x1 RGBA PNG for image reference upload tests
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const createFreshProject = async (page: Page, workspaceName: string, projectName: string) => {
  await installWebDirectoryPickerBridge(page, workspaceName);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await selectProjectFolder(page);
  await expect(page.getByText(workspaceName)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editorShell = page.locator('[data-ui="editor-shell"]');
  await expect(editorShell).toBeVisible();
  return editorShell;
};

const generateSyntheticWebmBuffer = async (page: Page, durationMs = 8500): Promise<Buffer> => {
  const bytes = await page.evaluate(async (recordMs: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext("2d")!;
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = frame % 2 === 0 ? "#2563eb" : "#16a34a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      frame += 1;
    };
    draw();
    const timer = window.setInterval(draw, 100);
    const stream = canvas.captureStream(10);
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
      ? "video/webm;codecs=vp8"
      : "video/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start(200);
    await new Promise((resolve) => setTimeout(resolve, recordMs));
    recorder.stop();
    await stopped;
    window.clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(chunks, { type: "video/webm" });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, durationMs);
  return Buffer.from(bytes);
};

test.describe("Preview Backdrop & Local Reference Media (#77)", () => {
  test("toggles checkerboard backdrop, loads image/video reference, syncs cross-group jumps & 1-frame steps", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    const editorShell = await createFreshProject(page, `e2e-ref-${Date.now()}`, "参考底图与视频对轨演示");

    // 1. 创建父级文本（准备放入 7000ms 分组B）与子按钮（绑定父级后放入 2000ms 分组A）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const parentRow = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await parentRow.hover();
    await parentRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("父级参考标题");
    await page.locator("#properties-tab-identity textarea").first().blur();

    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const childRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await childRow.hover();
    await childRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option", { name: /父级参考标题/ }).click();

    // 将子按钮成组为 Group A（startTime = 2000ms）
    await page.getByRole("button", { name: "创建分组" }).click();
    const groupStartInputA = page.getByLabel("开始时间（ms）");
    await groupStartInputA.fill("2000");
    await groupStartInputA.press("Enter");
    await groupStartInputA.blur();

    // 选中轨道 2 中的父级文本并成组为 Group B（startTime = 7000ms）
    await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first().click();
    await page.getByRole("button", { name: "创建分组" }).click();
    const groupStartInputB = page.getByLabel("开始时间（ms）");
    await groupStartInputB.fill("7000");
    await groupStartInputB.press("Enter");
    await groupStartInputB.blur();

    // 2. 切换纯黑 / 透明棋盘格底图
    const danmakuStage = page.locator("#danmaku");
    await expect(danmakuStage).toHaveClass(/bg-black/);

    await page.locator('[data-ui="toggle-reference-popover"]').click();
    const refPopover = page.locator('[data-ui="preview-reference-popover"]');
    await expect(refPopover).toBeVisible();

    await refPopover.locator('[data-ui="reference-backdrop-checkerboard"]').click();
    await expect(danmakuStage).toHaveClass(/preview-canvas--checkerboard/);
    await expect(danmakuStage).not.toHaveClass(/\bbg-black\b/);
    await pauseForVideo();

    // 3. 载入本地参考图片，验证 pointer-events-none、位于 .bas-danmaku 下方及透明度调节
    await page.locator('[data-ui="preview-reference-file-input"]').setInputFiles({
      name: "reference-bg.png",
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG_BASE64, "base64")
    });

    const refLayer = page.locator('[data-ui="preview-reference-layer"]');
    const refImage = page.locator('[data-ui="preview-reference-image"]');
    await expect(refImage).toBeVisible();
    const stacking = await refLayer.evaluate((el) => {
      const style = getComputedStyle(el);
      const basEl = el.parentElement?.querySelector(".bas-danmaku") as HTMLElement | null;
      const basZ = basEl ? Number(getComputedStyle(basEl).zIndex || 0) : 10;
      const refZ = Number(style.zIndex || 0);
      return { pointerEvents: style.pointerEvents, refZ, basZ };
    });
    expect(stacking.pointerEvents).toBe("none");
    expect(stacking.refZ).toBeLessThan(stacking.basZ);
    await expect(refPopover.locator('[data-ui="reference-opacity-value"]')).toHaveText("100%");
    await refPopover.getByRole("slider").focus();
    await page.keyboard.press("Shift+Comma");
    await expect(page.locator('[data-ui="preview-rate-trigger"]')).toHaveText("1×");
    await pauseForVideo();

    // 4. 替换为本地参考视频（> 8s），验证默认静音且不自动循环
    const webmBuffer = await generateSyntheticWebmBuffer(page, 8500);
    await page.locator('[data-ui="preview-reference-file-input"]').setInputFiles({
      name: "reference-clip.webm",
      mimeType: "video/webm",
      buffer: webmBuffer
    });

    const refVideo = page.locator('[data-ui="preview-reference-video"]');
    await expect(refVideo).toBeVisible();
    await expect
      .poll(async () =>
        refVideo.evaluate((el: HTMLVideoElement) => ({
          readyState: el.readyState,
          muted: el.muted,
          loop: el.loop
        }))
      )
      .toMatchObject({ muted: true, loop: false });
    await refPopover.locator('[data-ui="reference-mute-switch"]').click();
    await expect(refVideo).toHaveJSProperty("muted", false);

    // 收起浮层，准备进入 Group A（2000ms）
    await page.locator('[data-ui="toggle-reference-popover"]').click();
    await expect(refPopover).toHaveCount(0);

    // 5. 进入起点为 2000ms 的 Group A（局部时间 = 0）-> 参考视频同步到 2.0s
    const groups = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
    await expect(groups).toHaveCount(2);
    await groups.filter({ hasText: "分组 1" }).dblclick();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:00");
    await expect
      .poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(1.85);
    const timeInGroupA = await refVideo.evaluate((el: HTMLVideoElement) => el.currentTime);
    expect(Math.abs(timeInGroupA - 2)).toBeLessThan(0.2);
    await pauseForVideo();

    // 隔离模式隐藏组外父级与其子链，但参考媒体仍能试播。等待真正回位，避免在途步进打断试播。
    await expect(page.locator('[data-ui="preview-error-banner"]')).toHaveCount(0);
    await page.locator('[data-ui="preview-next-frame"]').click();
    await page.keyboard.press("Shift+k");
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => !el.paused && el.currentTime > 2.1),
      { intervals: [50] }).toBe(true);
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(2.0333, 2);
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:01", { timeout: 2000 });
    await page.locator('[data-ui="preview-prev-frame"]').click();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:00");

    // 6. 在 Group A 内选中子按钮并点击「跳转并选中父片段」（locateAndSelectClip）直达 Group B（7000ms）
    // 两次局部时间均为 0，参考视频必须从 2s 跳至 7s
    await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first().click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="locate-parent-clip"]').click();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:00");
    await expect
      .poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(6.8);
    const timeInGroupB = await refVideo.evaluate((el: HTMLVideoElement) => el.currentTime);
    expect(Math.abs(timeInGroupB - 7)).toBeLessThan(0.2);

    // #182：在父片段所在的可编译分组试播，视频按根时间播放并回到组入点。
    await expect(page.locator("#danmaku .bas-danmaku-item-text").first()).toBeVisible();
    await page.keyboard.press("Shift+k");
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => !el.paused && el.currentTime > 7.1),
      { intervals: [50] }).toBe(true);
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(7, 1);
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:00");

    // 30fps 下步进一帧 -> 参考视频应进至 7.0333s
    await page.locator('[data-ui="preview-next-frame"]').click();
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:00:01");
    await expect
      .poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(7.01);
    const timeAfterStep = await refVideo.evaluate((el: HTMLVideoElement) => el.currentTime);
    expect(Math.abs(timeAfterStep - 7.0333)).toBeLessThan(0.15);
    // #211 分组内跳首帧和单帧步进同样保留根时间偏移。
    await page.keyboard.press("Home");
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(7, 2);
    await page.keyboard.press("Period");
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(7.0333, 2);
    await pauseForVideo();

    // 7. 调整时间偏移 offsetMs (-500ms) -> 画面立即对齐 6.5333s，之后归零
    await page.locator('[data-ui="toggle-reference-popover"]').click();
    const offsetInput = page.locator('[data-ui="reference-offset-input"]');
    await offsetInput.fill("-1020/2");
    await offsetInput.press("ArrowUp");
    await offsetInput.press("Enter");
    await expect(offsetInput).toHaveValue("-500");
    await expect
      .poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeLessThan(6.75);
    const timeWithOffset = await refVideo.evaluate((el: HTMLVideoElement) => el.currentTime);
    expect(Math.abs(timeWithOffset - 6.5333)).toBeLessThan(0.15);
    await offsetInput.fill("0");
    await offsetInput.press("Enter");
    await page.locator('[data-ui="toggle-reference-popover"]').click();

    // 8. 返回主时间轴，测试播放/暂停、3D 场景互斥隐藏、清除与 BAS 导出不变性
    await page.getByRole("navigation", { name: "主时间轴" }).getByRole("button", { name: "主时间轴" }).click();
    await page.locator('[data-ui="preview-timecode-edit"]').click();
    await page.locator('[data-ui="preview-timecode-input"]').fill("0");
    await page.locator('[data-ui="preview-timecode-input"]').press("Enter");

    await page.locator(".preview-play-button").click();
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
    const mute = page.locator('[data-ui="monitor-mute"]');
    await mute.click();
    await expect(refVideo).toHaveJSProperty("muted", true);
    await page.keyboard.press("Shift+Period");
    await expect(refVideo).toHaveJSProperty("playbackRate", 1.5);
    await expect(refVideo).toHaveJSProperty("muted", true);
    await page.keyboard.press("Shift+Comma");
    await expect(refVideo).toHaveJSProperty("playbackRate", 1);
    await expect(refVideo).toHaveJSProperty("muted", true);
    const mutedAt = await refVideo.evaluate((el: HTMLVideoElement) => el.currentTime);
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(mutedAt);
    await expect(refVideo).toHaveJSProperty("muted", true);
    await mute.click();
    await expect(refVideo).toHaveJSProperty("muted", false);
    await page.locator(".preview-play-button").click();
    await expect.poll(() => refVideo.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

    // 3D 场景视图自动隐藏并暂停参考图层，退出后恢复可见
    await page.locator('[data-ui="toggle-camera-scene"]').click();
    await expect(refLayer).toBeHidden();
    await page.locator('[data-ui="toggle-camera-scene"]').click();
    await expect(refLayer).toBeVisible();

    // 一键清除参考视频并切回纯黑底色
    await page.locator('[data-ui="toggle-reference-popover"]').click();
    await page.locator('[data-ui="reference-media-clear"]').click();
    await expect(refLayer).toHaveCount(0);
    await page.locator('[data-ui="reference-backdrop-black"]').click();
    await expect(danmakuStage).toHaveClass(/bg-black/);

    // 导出 BAS 校验无污染
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const exportedCode = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(exportedCode).toContain("def text");
    expect(exportedCode).not.toContain("reference-clip");
    expect(parseBas(exportedCode).defs.length).toBeGreaterThanOrEqual(2);
    await exportDialog.getByRole("button", { name: "取消" }).click();

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
