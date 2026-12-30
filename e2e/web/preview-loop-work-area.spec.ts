import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.describe("DanmakuCut Preview Loop & Work Area E2E (#65)", () => {
  test("sets In/Out work area (I/O), loops playback within [in, out), clips audio schedule, continues unclipped on loop disable, and clears with double-click", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-preview-loop-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    await page.addInitScript(() => {
      const recordedStarts: Array<{ offset: number; duration: number }> = [];
      (window as unknown as { __audioStarts?: typeof recordedStarts }).__audioStarts = recordedStarts;
      const origStart = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number, duration?: number) {
        recordedStarts.push({
          offset: typeof offset === "number" ? offset : 0,
          duration: typeof duration === "number" ? duration : 0
        });
        return origStart.call(this, when, offset, duration);
      };
    });

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("循环工作区演示");
    await selectProjectFolder(page);
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 2. 添加一条 5s 文本弹幕片段 + 两条合成 WAV 音频（0-10s sourceIn=5s，以及 3-4s 音效）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').first();
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();

    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const timeline = pinia._s.get("timeline");
      const audio = pinia._s.get("audio");

      // 生成静音 WAV Blob（用于触发真实 AudioEngine.loadAudioBuffer 与 scheduleClip）
      const makeSilentWavUrl = (seconds: number) => {
        const sampleRate = 8000;
        const numSamples = sampleRate * seconds;
        const buffer = new ArrayBuffer(44 + numSamples * 2);
        const view = new DataView(buffer);
        const writeStr = (offset: number, text: string) => {
          for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
        };
        writeStr(0, "RIFF");
        view.setUint32(4, 36 + numSamples * 2, true);
        writeStr(8, "WAVE");
        writeStr(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, "data");
        view.setUint32(40, numSamples * 2, true);
        return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
      };

      const bgmUrl = makeSilentWavUrl(16);
      const sfxUrl = makeSilentWavUrl(2);
      audio.add({
        id: "audio_bgm",
        type: "audio-file",
        name: "bgm.wav",
        url: bgmUrl,
        duration: 16_000
      });
      audio.add({
        id: "audio_sfx",
        type: "audio-file",
        name: "sfx.wav",
        url: sfxUrl,
        duration: 2_000
      });

      const bgmTrackId = timeline.addTrack("BGM", "audio");
      const bgmClip = timeline.addClip(
        audio.audioResources.find((r: any) => r.id === "audio_bgm"),
        bgmTrackId,
        0
      );
      timeline.updateClip(bgmClip.id, { duration: 10_000, sourceInMs: 5000 });

      const sfxTrackId = timeline.addTrack("SFX", "audio");
      const sfxClip = timeline.addClip(
        audio.audioResources.find((r: any) => r.id === "audio_sfx"),
        sfxTrackId,
        3000
      );
      timeline.updateClip(sfxClip.id, { duration: 1000, sourceInMs: 0 });
      timeline.setCurrentTime(0);
    });

    await expect(page.locator("#danmaku .bas-danmaku-item")).toHaveCount(1);
    await pauseForVideo();

    // 3. 设工作区入点 1s (I) 与出点 3s (O)，验证时间标尺渲染工作区范围条
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setCurrentTime(1000);
    });
    await page.keyboard.press("KeyI");

    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setCurrentTime(3000);
    });
    await page.keyboard.press("KeyO");

    const workAreaBar = page.locator('[data-ui="timeline-work-area"]');
    await expect(workAreaBar).toBeVisible();
    await expect(page.locator('[data-ui="timeline-work-area-in"]')).toBeVisible();
    await expect(page.locator('[data-ui="timeline-work-area-out"]')).toBeVisible();
    await expect(workAreaBar).toHaveAttribute("data-loop-active", "false");

    const readWorkArea = () =>
      page.evaluate(() => {
        const app = (
          document.querySelector("#app") as unknown as {
            __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
          }
        ).__vue_app__;
        const range = app.config.globalProperties.$pinia._s.get("timeline").workArea;
        return range ? { startMs: range.startMs, endMs: range.endMs } : null;
      });

    const initialWorkArea = await readWorkArea();
    expect(initialWorkArea).toEqual({ startMs: 1000, endMs: 3000 });

    // 普通点击标尺空白处仍应直接定位播放头，而不是被工作区层吞掉。
    const rulerBox = await page.locator(".time-ruler").boundingBox();
    expect(rulerBox).toBeTruthy();
    await page.mouse.click(rulerBox!.x + 190, rulerBox!.y + rulerBox!.height / 2);
    const clickedOutsideWorkArea = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      return app.config.globalProperties.$pinia._s.get("timeline").currentTime as number;
    });
    expect(clickedOutsideWorkArea).toBeGreaterThan(0);
    expect(clickedOutsideWorkArea).not.toBe(0);

    // 工作区入点手柄拖动 1s，范围应实时更新且保持出点不动。
    const inHandleBox = await page.locator('[data-ui="timeline-work-area-in"]').boundingBox();
    expect(inHandleBox).toBeTruthy();
    expect(inHandleBox!.width).toBe(8);
    await page.mouse.move(inHandleBox!.x + inHandleBox!.width / 2, inHandleBox!.y + inHandleBox!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(50);
    await page.mouse.move(inHandleBox!.x + inHandleBox!.width / 2 + 120, inHandleBox!.y + inHandleBox!.height / 2, { steps: 8 });
    await expect(page.locator('[data-ui="timeline-work-area-drag-tooltip"]')).toBeVisible();
    await page.mouse.up();
    const resizedWorkArea = await readWorkArea();
    expect(resizedWorkArea?.endMs).toBe(3000);
    expect(resizedWorkArea?.startMs).toBeGreaterThan(initialWorkArea!.startMs);
    expect(resizedWorkArea?.startMs).toBeLessThan(resizedWorkArea!.endMs);

    // Escape 应回滚未提交的出点拖动。
    const outHandleBox = await page.locator('[data-ui="timeline-work-area-out"]').boundingBox();
    expect(outHandleBox).toBeTruthy();
    await page.mouse.move(outHandleBox!.x + outHandleBox!.width / 2, outHandleBox!.y + outHandleBox!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(50);
    await page.mouse.move(outHandleBox!.x + outHandleBox!.width / 2 + 120, outHandleBox!.y + outHandleBox!.height / 2, { steps: 8 });
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-ui="timeline-work-area-drag-tooltip"]')).toHaveCount(0);
    await page.mouse.up();
    await expect.poll(readWorkArea).toEqual(resizedWorkArea);

    // 整体拖动保持 1s 跨度，并验证工作区内部单击仍然定位播放头。
    const barBox = await workAreaBar.boundingBox();
    expect(barBox).toBeTruthy();
    await page.mouse.move(barBox!.x + barBox!.width / 2, barBox!.y + barBox!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(50);
    await page.mouse.move(barBox!.x + barBox!.width / 2 + 120, barBox!.y + barBox!.height / 2, { steps: 8 });
    await page.mouse.up();
    const shiftedWorkArea = await readWorkArea();
    expect(shiftedWorkArea?.endMs).toBeGreaterThan(resizedWorkArea!.endMs);
    expect(shiftedWorkArea!.endMs - shiftedWorkArea!.startMs).toBe(
      resizedWorkArea!.endMs - resizedWorkArea!.startMs
    );

    await workAreaBar.click({ position: { x: barBox!.width / 2, y: barBox!.height / 2 } });
    const clickedTime = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      return app.config.globalProperties.$pinia._s.get("timeline").currentTime as number;
    });
    expect(clickedTime).toBeGreaterThan(shiftedWorkArea!.startMs);
    expect(clickedTime).toBeLessThan(shiftedWorkArea!.endMs);

    // 标记点吸附优先于自由时间，Shift 可临时关闭吸附。
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      timeline.setWorkArea(1000, 3000);
      timeline.addMarker(3500);
    });
    const snapOutHandle = await page.locator('[data-ui="timeline-work-area-out"]').boundingBox();
    const snapMarkerBox = await page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]').boundingBox();
    expect(snapOutHandle).toBeTruthy();
    expect(snapMarkerBox).toBeTruthy();
    await page.mouse.move(snapOutHandle!.x + snapOutHandle!.width / 2, snapOutHandle!.y + snapOutHandle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      snapMarkerBox!.x + snapMarkerBox!.width / 2 - 4,
      snapOutHandle!.y + snapOutHandle!.height / 2,
      { steps: 5 }
    );
    await page.mouse.up();
    await expect.poll(readWorkArea).toEqual({ startMs: 1000, endMs: 3500 });

    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setWorkArea(1000, 3000);
    });
    const freeOutHandle = await page.locator('[data-ui="timeline-work-area-out"]').boundingBox();
    expect(freeOutHandle).toBeTruthy();
    await page.mouse.move(freeOutHandle!.x + freeOutHandle!.width / 2, freeOutHandle!.y + freeOutHandle!.height / 2);
    await page.mouse.down();
    await page.keyboard.down("Shift");
    await page.mouse.move(
      snapMarkerBox!.x + snapMarkerBox!.width / 2 - 4,
      freeOutHandle!.y + freeOutHandle!.height / 2,
      { steps: 5 }
    );
    await page.keyboard.up("Shift");
    await page.mouse.up();
    const freeWorkArea = await readWorkArea();
    expect(freeWorkArea?.startMs).toBe(1000);
    expect(freeWorkArea?.endMs).toBeGreaterThan(3400);
    expect(freeWorkArea?.endMs).toBeLessThan(3500);

    // 重置工作区，保留后续循环播放断言的原始 [1s, 3s) 窗口。
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setWorkArea(1000, 3000);
    });
    await expect.poll(readWorkArea).toEqual({ startMs: 1000, endMs: 3000 });

    // 4. 开启循环开关，并将播放头置于工作区外 (0s) 点击播放 -> 自动从入点 1s 起播并在 [1s, 3s) 内持续循环
    const loopButton = page.locator('[data-ui="preview-loop-toggle"]');
    await loopButton.click();
    await expect(loopButton).toHaveAttribute("aria-pressed", "true");
    await expect(workAreaBar).toHaveAttribute("data-loop-active", "true");

    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      app.config.globalProperties.$pinia._s.get("timeline").setCurrentTime(0);
    });

    await page.locator(".preview-play-button").click();

    // 立刻跳转入点 >= 1000ms，并在 2.3s 后仍处于播放态且时间落在 [1000, 3000) 内（证明已越过 3s 回跳循环）
    await page.waitForTimeout(250);
    const startLoopState = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      return { isPlaying: timeline.isPlaying, currentTime: timeline.currentTime };
    });
    expect(startLoopState.isPlaying).toBe(true);
    expect(startLoopState.currentTime).toBeGreaterThanOrEqual(1000);

    await page.waitForTimeout(2300);
    const loopedState = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const audioStarts = (window as unknown as { __audioStarts?: Array<{ offset: number; duration: number }> }).__audioStarts ?? [];
      return { isPlaying: timeline.isPlaying, currentTime: timeline.currentTime, audioStarts: [...audioStarts] };
    });
    expect(loopedState.isPlaying, "Playback must continue looping past 3s out point").toBe(true);
    expect(loopedState.currentTime).toBeGreaterThanOrEqual(1000);
    expect(loopedState.currentTime).toBeLessThan(3000);
    expect(loopedState.audioStarts.length).toBeGreaterThanOrEqual(1);
    for (const entry of loopedState.audioStarts) {
      expect(entry.offset).toBeGreaterThanOrEqual(5.9);
      expect(entry.offset).toBeLessThan(8.1);
      expect(entry.duration).toBeLessThanOrEqual(2.05);
    }

    // 5. 播放中按 L 关闭循环 -> 不再在 3s 回跳，从当前位置重排未裁剪音频并继续向后播放
    await page.evaluate(() => {
      const starts = (window as unknown as { __audioStarts?: Array<{ offset: number; duration: number }> }).__audioStarts;
      if (starts) starts.length = 0;
    });
    await page.keyboard.press("KeyL");
    await expect(loopButton).toHaveAttribute("aria-pressed", "false");
    await expect(workAreaBar).toHaveAttribute("data-loop-active", "false");

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const app = (
              document.querySelector("#app") as unknown as {
                __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
              }
            ).__vue_app__;
            return app.config.globalProperties.$pinia._s.get("timeline").currentTime as number;
          }),
        { timeout: 5000 }
      )
      .toBeGreaterThan(3200);

    const unclippedStarts = await page.evaluate(
      () => (window as unknown as { __audioStarts?: Array<{ offset: number; duration: number }> }).__audioStarts ?? []
    );
    expect(unclippedStarts.some((entry) => entry.duration > 3)).toBe(true);

    // #211 播放中跳到工作区边界，5s 源入点应与新的 1s / 3s 播放头相加。
    for (const [key, offset] of [["Shift+Home", 6], ["Shift+End", 8]] as const) {
      await page.evaluate(() => {
        const starts = (window as unknown as { __audioStarts: unknown[] }).__audioStarts;
        starts.length = 0;
      });
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate(expected => {
        const starts = (window as unknown as { __audioStarts: Array<{ offset: number }> }).__audioStarts;
        return starts.some(entry => Math.abs(entry.offset - expected) < 0.1);
      }, offset)).toBe(true);
    }

    // 停止播放后双击工作区范围条清除工作区。
    await page.locator(".preview-play-button").click();
    await workAreaBar.dblclick();
    await expect(workAreaBar).toHaveCount(0);

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
