import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut Preview Playback, Scrub Flicker & Locked Canvas Gesture Regressions", () => {
  test("preserves BAS playback under prefers-reduced-motion, pauses cleanly on playhead scrub without t=0 flash, and blocks locked-track canvas gestures", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-preview-regression-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);
    await page.emulateMedia({ reducedMotion: "reduce" });

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("预览播放与拖拽回归");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 1. 添加第一条文本弹幕 ("ONLY_AT_ZERO")，并将其右侧边缘裁剪至约 1s（仅在首秒区间可见）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();

    const clip0 = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').nth(0);
    await clip0.click();
    const contentBox = page.locator("#properties-tab-identity textarea").first();
    await expect(contentBox).toBeVisible();
    await contentBox.fill("ONLY_AT_ZERO");
    await contentBox.blur();

    const rightHandle0 = clip0.locator('[data-handle="right"]');
    const handleBox = await rightHandle0.boundingBox();
    expect(handleBox).toBeTruthy();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox!.x + handleBox!.width / 2 - 400, handleBox!.y + handleBox!.height / 2, { steps: 5 });
    await page.mouse.up();

    // 2. 添加第二条文本弹幕 ("LATER_ACTIVE")，添加 x 位移动画关键帧并在时间轴上向右拖动至 ~1.5s..6.5s
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row1 = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await row1.hover();
    await row1.locator('button[aria-label="添加到新轨道"]').click();

    const clip1 = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').nth(1);
    await clip1.click();
    await contentBox.fill("LATER_ACTIVE");
    await contentBox.blur();

    await page.getByRole("tab", { name: "变换" }).click();
    const transformInputs = page.locator("#properties-tab-transform input");
    await transformInputs.nth(0).fill("25%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("55%");
    await transformInputs.nth(1).press("Enter");

    await page.getByRole("tab", { name: "动画" }).click();
    await page.locator('[data-ui="animation-add-keyframe"]').click();
    const xKfInput = page.locator('[data-kf-input="x"]');
    await xKfInput.fill("65%");
    await xKfInput.press("Enter");
    await xKfInput.blur();

    const clip1Box = await clip1.boundingBox();
    expect(clip1Box).toBeTruthy();
    await page.mouse.move(clip1Box!.x + 40, clip1Box!.y + clip1Box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(clip1Box!.x + 40 + 150, clip1Box!.y + clip1Box!.height / 2, { steps: 5 });
    await page.mouse.up();

    await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
    await expect(page.locator("#danmaku .bas-danmaku-item")).toHaveCount(2);
    await pauseForVideo();

    // 3. 在 prefers-reduced-motion: reduce 激活状态下点击播放：250ms 后弹幕绝不能被 0.01ms animationend 清空
    const playButton = page.locator(".preview-play-button");
    await playButton.click();
    await page.waitForTimeout(250);

    const playingStats = await page.evaluate(() => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const items = Array.from(document.querySelectorAll<HTMLElement>("#danmaku .bas-danmaku-item"));
      return {
        reduced,
        count: items.length,
        firstAnimDuration: items[0] ? getComputedStyle(items[0]).animationDuration : ""
      };
    });
    expect(playingStats.reduced).toBe(true);
    expect(
      playingStats.count,
      "BAS danmaku items must remain mounted during playback under prefers-reduced-motion"
    ).toBeGreaterThan(0);
    expect(playingStats.firstAnimDuration).not.toContain("0.00001s");

    // 4. 播放进行中直接抓取时间轴游标并拖动至 ~3s：
    // 在同一帧内读取移动中游标的热区坐标并派发 mousedown，避免 CI 默认 slowMo=250ms 期间游标继续前移脱靶
    const scrubCoords = await page.evaluate(() => {
      const hit = document.querySelector<HTMLElement>(".timeline-playhead__hit-area");
      const tracks = document.querySelector<HTMLElement>('[data-ui="timeline-tracks"]');
      if (!hit || !tracks) {
        throw new Error("Missing timeline playhead hit area or tracks container");
      }
      const hitRect = hit.getBoundingClientRect();
      const tracksRect = tracks.getBoundingClientRect();
      const startX = hitRect.left + hitRect.width / 2;
      const y = hitRect.top + 20;
      hit.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          clientX: startX,
          clientY: y,
          button: 0
        })
      );
      return {
        targetX: tracksRect.left + 300,
        y
      };
    });
    await page.mouse.move(scrubCoords.targetX, scrubCoords.y, { steps: 6 });
    await page.evaluate(
      ({ x, y }) => {
        window.dispatchEvent(
          new MouseEvent("mouseup", {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            button: 0
          })
        );
      },
      { x: scrubCoords.targetX, y: scrubCoords.y }
    );

    await expect(playButton).toHaveAttribute("title", "播放");
    // 在 ~3s 处 ONLY_AT_ZERO 已过其 1s 生命周期，舞台上只剩 LATER_ACTIVE
    await expect(page.locator("#danmaku .bas-danmaku-item")).toHaveCount(1);
    await expect(page.locator("#danmaku .bas-danmaku-item").first()).toContainText("LATER_ACTIVE");

    // 5. 当前游标在 ~3s：修改 LATER_ACTIVE 文本触发重编译时，绝不能闪回 t=0（t=0 时 LATER_ACTIVE 处于 startTime=1.5s 前的 alpha=0 隐藏态）
    await page.evaluate(() => {
      (window as unknown as { __flashedZeroClip?: boolean }).__flashedZeroClip = false;
      const wrap = document.querySelector("#danmaku");
      if (wrap) {
        const obs = new MutationObserver(() => {
          const laterNode = Array.from(wrap.querySelectorAll<HTMLElement>(".bas-danmaku-item")).find((el) =>
            el.textContent?.includes("LATER_ACTIVE_EDITED")
          );
          if (laterNode && Number(getComputedStyle(laterNode).opacity) === 0) {
            (window as unknown as { __flashedZeroClip?: boolean }).__flashedZeroClip = true;
          }
        });
        obs.observe(wrap, { childList: true, subtree: true });
      }
    });

    await clip1.click();
    await page.getByRole("tab", { name: "内容" }).click();
    const editBox = page.locator("#properties-tab-identity textarea").first();
    await editBox.fill("LATER_ACTIVE_EDITED");
    await editBox.blur();

    await expect(page.locator("#danmaku .bas-danmaku-item").first()).toContainText("LATER_ACTIVE_EDITED");
    const flashedZeroClip = await page.evaluate(
      () => Boolean((window as unknown as { __flashedZeroClip?: boolean }).__flashedZeroClip)
    );
    expect(flashedZeroClip, "Recompiling at t ~ 3s must not flash the t = 0s frame").toBe(false);
    await pauseForVideo();

    // 6. 锁定第二条轨道后，在预览画布上拖拽与双击该弹幕：位置保持不动、不弹出内联编辑器、不残留 animation-name: none
    const clip1Id = await clip1.getAttribute("data-clip-id");
    expect(clip1Id).toBeTruthy();

    const secondTrackHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').last();
    await secondTrackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(secondTrackHeader).toHaveAttribute("data-track-locked", "true");

    const targetOverlay = page.locator(`.transform-target[data-clip-id="${clip1Id}"]`);
    await expect(targetOverlay).toBeVisible();
    const beforeBox = await targetOverlay.boundingBox();
    expect(beforeBox).toBeTruthy();

    await page.mouse.move(beforeBox!.x + beforeBox!.width / 2, beforeBox!.y + beforeBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeBox!.x + beforeBox!.width / 2 + 90, beforeBox!.y + beforeBox!.height / 2, { steps: 5 });
    await page.mouse.up();

    await targetOverlay.dblclick();
    await expect(page.locator(".transform-text-editor")).toHaveCount(0);

    const lockedNodeCheck = await page.evaluate(() => {
      const item = Array.from(document.querySelectorAll<HTMLElement>("#danmaku .bas-danmaku-item")).find((el) =>
        el.textContent?.includes("LATER_ACTIVE_EDITED")
      );
      return {
        inlineAnimationName: item?.style.getPropertyValue("animation-name") ?? ""
      };
    });
    expect(lockedNodeCheck.inlineAnimationName).not.toBe("none");

    const afterBox = await targetOverlay.boundingBox();
    expect(Math.abs(afterBox!.x - beforeBox!.x)).toBeLessThan(2);

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
