import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut Timeline Zoom to Fit & Playhead Auto-Follow E2E (#61)", () => {
  test("fits a 600s project ending with a 1s group inside 900px viewport, preserves decimal zoom on reopen, and auto-follows playhead with user scroll yield", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-timeline-fit-follow-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    const projectName = "适配全长与播放跟随";
    await page.locator("#project-name").fill(projectName);
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await expect(editorShell).toBeVisible();

    // 1. 构造 600s 长工程：首段在 0..5s，末段在 599..600s 且为 1s 分组（触发最小宽度 28px）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await expect(row0).toBeVisible();
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const timeline = pinia._s.get("timeline");
      const firstClip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      timeline.updateClip(firstClip.id, { startTime: 0, duration: 5000 });
      const resId = firstClip.resourceId;
      timeline.loadTimeline([
        {
          id: "track_main",
          name: "轨道 1",
          type: "danmu",
          visible: true,
          muted: false,
          locked: false,
          clips: [
            { ...firstClip, trackId: "track_main", startTime: 0, duration: 5000 },
            {
              kind: "group",
              id: "clip_tail_group",
              trackId: "track_main",
              name: "末段分组",
              startTime: 599_000,
              duration: 1000,
              tracks: [
                {
                  id: "inner_track",
                  name: "组内轨道",
                  type: "danmu",
                  visible: true,
                  muted: false,
                  locked: false,
                  clips: [
                    {
                      kind: "resource",
                      id: "clip_tail_inner",
                      resourceId: resId,
                      trackId: "inner_track",
                      startTime: 0,
                      duration: 1000,
                      keyframes: []
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]);
    });

    // 调整窗口使时间轴轨道视口接近 900px（左侧轨道头 w-56 = 224px -> 视口约 1124px）
    await page.setViewportSize({ width: 1124, height: 900 });
    await page.waitForTimeout(100);

    // 先手动滚动到远离 0 的位置，然后点击「适配全长」按钮
    const tracksViewport = page.locator('[data-ui="timeline-tracks"]');
    await tracksViewport.evaluate((el) => {
      el.scrollLeft = 2400;
    });

    await page.locator('[data-ui="timeline-zoom-fit"]').click();
    await pauseForVideo();

    const fitMetrics = await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const viewport = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]')!;
      const viewportRect = viewport.getBoundingClientRect();
      const firstClipEl = viewport.querySelector<HTMLElement>('[data-clip-kind="resource"]')!;
      const tailGroupEl = viewport.querySelector<HTMLElement>('[data-clip-kind="group"]')!;
      return {
        zoomScale: timeline.zoomScale as number,
        zoomLabel: document.querySelector('[data-ui="timeline-zoom-label"]')?.textContent?.trim() ?? "",
        scrollLeft: viewport.scrollLeft,
        clientWidth: viewport.clientWidth,
        viewportLeft: viewportRect.left,
        viewportRight: viewportRect.right,
        firstLeft: firstClipEl.getBoundingClientRect().left,
        tailLeft: tailGroupEl.getBoundingClientRect().left,
        tailRight: tailGroupEl.getBoundingClientRect().right,
        tailWidth: tailGroupEl.getBoundingClientRect().width
      };
    });

    expect(fitMetrics.zoomScale).toBeLessThan(1);
    expect(fitMetrics.zoomLabel).toContain(".");
    expect(fitMetrics.scrollLeft).toBe(0);
    expect(fitMetrics.firstLeft).toBeGreaterThanOrEqual(fitMetrics.viewportLeft - 1);
    expect(fitMetrics.tailWidth).toBeGreaterThanOrEqual(27.5);
    expect(fitMetrics.tailRight).toBeLessThanOrEqual(fitMetrics.viewportRight + 0.5);

    // 验证 Shift+Z 快捷键也可在放大后重新适配并归零 scrollLeft
    await page.locator('[data-ui="timeline-zoom-in"]').click();
    await page.locator('[data-ui="timeline-zoom-in"]').click();
    await tracksViewport.evaluate((el) => {
      el.scrollLeft = 500;
    });
    await page.keyboard.press("Shift+Z");
    await expect.poll(async () => {
      return page.evaluate(() => {
        const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
        const timeline = app.config.globalProperties.$pinia._s.get("timeline");
        const viewport = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]')!;
        return { zoomScale: timeline.zoomScale, scrollLeft: viewport.scrollLeft };
      });
    }).toEqual({ zoomScale: fitMetrics.zoomScale, scrollLeft: 0 });
    await pauseForVideo();

    // 2. 触发一次轻编辑并保存重开工程，验证小数 zoomScale 经 normalizeProjectData / applyTimelineSettings 持久化恢复
    await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const firstClip = timeline.tracks[0].clips[0];
      timeline.updateClip(firstClip.id, { duration: 6000 });
    });
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();

    const restoredZoom = await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      return app.config.globalProperties.$pinia._s.get("timeline").zoomScale as number;
    });
    expect(restoredZoom).toBeCloseTo(fitMetrics.zoomScale, 2);
    await pauseForVideo();

    // 3. 放大到溢出视口后起播：验证播放头越过右边界时自动翻页跟随，且用户手动横向滚动时温和让位
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const viewport = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]')!;
      timeline.zoomScale = 100; // 200 px/s
      // 定位到接近右触发边界前 ~350ms 处，确保起播后很快跨越右缘触发翻页
      const edgeSec = viewport.clientWidth / 200;
      timeline.setCurrentTime(Math.max(0, Math.round((edgeSec - 0.35) * 1000)));
      viewport.scrollLeft = 0;
    });
    await page.waitForTimeout(80);

    const playButton = page.locator(".preview-play-button");
    await playButton.click();

    // 播放越过右边缘后，scrollLeft 应自动翻页前进
    await expect.poll(async () => tracksViewport.evaluate((el) => el.scrollLeft), { timeout: 5000 }).toBeGreaterThan(200);
    await pauseForVideo();

    // 播放中模拟触控板竖向滚动伴随轻微横向抖动，以及缩小缩放导致 scrollWidth 收缩：两者均不得误抑制播放头自动跟随
    await tracksViewport.hover();
    await page.mouse.wheel(3, 60);
    await page.locator('[data-ui="timeline-zoom-out"]').click();
    await page.waitForTimeout(100);
    const scrollBeforeNextPage = await tracksViewport.evaluate((el) => el.scrollLeft);
    await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } } }).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const viewport = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]')!;
      const pps = timeline.zoomScale * 2;
      const rightEdgeMs = Math.round(((viewport.scrollLeft + viewport.clientWidth) / pps) * 1000);
      timeline.setCurrentTime(rightEdgeMs + 400);
    });
    await expect
      .poll(async () => tracksViewport.evaluate((el) => el.scrollLeft), { timeout: 5000 })
      .toBeGreaterThan(scrollBeforeNextPage + 100);

    // 播放中用户主动横向滚轮回滚至 0：本轮播放应让位，不再把 scrollLeft 拉回后方
    await tracksViewport.hover();
    await page.mouse.wheel(-1500, 0);
    await tracksViewport.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await page.waitForTimeout(350);
    const yieldedScrollLeft = await tracksViewport.evaluate((el) => el.scrollLeft);
    expect(yieldedScrollLeft).toBeLessThan(20);

    // 暂停后重新起播：重新激活跟随，应再次翻页把当前播放头带回可视区
    await playButton.click();
    await expect(playButton).toHaveAttribute("title", "播放");
    await playButton.click();
    await expect.poll(async () => tracksViewport.evaluate((el) => el.scrollLeft), { timeout: 5000 }).toBeGreaterThan(200);

    // 停止播放收尾
    await playButton.click();
    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
