import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readDiskProjectSnapshot } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import type { DesktopE2EState } from "./helpers/desktopEnv";

const rootDir = path.resolve(import.meta.dirname, "../..");
const stateFilePath = path.join(rootDir, "test-results", "tauri", ".session-state.json");

function loadDesktopState(): DesktopE2EState {
  assert.ok(fs.existsSync(stateFilePath), `Missing desktop E2E state file: ${stateFilePath}`);
  return JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as DesktopE2EState;
}

/**
 * 串行可见性等待（避免 WDIO v10 内置 isDisplayed() 内部 Promise.all 并发 executeScript
 * 在单线程 WebKitWebDriver 下触发死锁）。
 */
async function waitForVisible(selector: string, timeoutMs = 15_000): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute((sel: string) => {
        const el = document.querySelector(sel);
        if (!(el instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }, selector),
    {
      timeout: timeoutMs,
      interval: 200,
      timeoutMsg: `Timed out waiting for visible selector: ${selector}`
    }
  );
}

describe("DanmakuCut Tauri Desktop E2E", () => {
  it("opens seeded project, edits danmaku, saves to disk .basproj, and toggles settings", async () => {
    const state = loadDesktopState();

    // 1. 确认进入桌面版项目列表页与桌面标题栏
    console.log("[e2e-tauri] Step 1: waiting for projects-shell & title-bar");
    await waitForVisible('[data-ui="projects-shell"]', 20_000);
    await waitForVisible('[data-ui="title-bar"]', 10_000);

    const geom = await browser.execute(() => ({
      screenX: window.screenX,
      screenY: window.screenY,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight
    }));
    console.log("[e2e-tauri] Window geometry:", JSON.stringify(geom));

    // 2. 点击预置项目卡片进入编辑器（零侵入跳过系统原生对话框）
    console.log(`[e2e-tauri] Step 2: opening seeded project "${state.projectName}"`);
    await browser.waitUntil(
      async () =>
        browser.execute((name: string) => {
          const cards = Array.from(document.querySelectorAll("article"));
          return cards.some((card) => card.textContent?.includes(name));
        }, state.projectName),
      {
        timeout: 15_000,
        interval: 200,
        timeoutMsg: `Seeded project card "${state.projectName}" did not appear`
      }
    );
    const projectCard = await $(`article*=${state.projectName}`);
    await pauseForVideo();
    await projectCard.click();

    await waitForVisible('[data-ui="editor-shell"]', 20_000);
    await browser.waitUntil(
      async () => {
        const title = await browser.execute(
          () => document.querySelector('[data-ui="editor-shell"] h1')?.textContent?.trim() ?? ""
        );
        return title === state.projectName;
      },
      {
        timeout: 20_000,
        interval: 200,
        timeoutMsg: `Expected editor header title to become "${state.projectName}"`
      }
    );

    // #197: 监听偏好不依赖宿主提供音频输出设备。
    const clickSelector = '[data-ui="metronome-toggle"]';
    await waitForVisible(clickSelector);
    const clickTrack = await $(clickSelector);
    assert.equal(await clickTrack.getAttribute("aria-pressed"), "false");
    await clickTrack.click();
    await waitForVisible('[data-ui="monitor-popover"] [role="status"]');
    assert.equal(await clickTrack.getAttribute("aria-pressed"), "true");
    await $("#monitor-click").click();
    assert.equal(await clickTrack.getAttribute("aria-pressed"), "false");
    await $('[data-ui="monitor-settings"]').click();
    const mute = await $('[data-ui="monitor-mute"]');
    await mute.click();
    assert.equal(await mute.getAttribute("aria-pressed"), "true");
    await mute.click();
    assert.equal(await mute.getAttribute("aria-pressed"), "false");

    // #182：桌面 WebView 通过窗口快捷键切换试听，再从零点试播并回位。
    await waitForVisible('[data-ui="audio-scrub-toggle"]');
    const scrubState = () => browser.execute(() =>
      document.querySelector('[data-ui="audio-scrub-toggle"]')?.getAttribute("aria-pressed"));
    const initial = await scrubState();
    assert.ok(initial === "true" || initial === "false");
    await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", altKey: true })));
    await browser.waitUntil(async () => await scrubState() === String(initial !== "true"));
    await browser.execute(() => document.querySelector<HTMLButtonElement>('[data-ui="audio-scrub-toggle"]')?.click());
    await browser.waitUntil(async () => await scrubState() === initial);
    const timecode = () => browser.execute(() => document.querySelector('[data-ui="preview-timecode-mode"]')?.textContent);
    const anchor = await timecode();
    assert.ok(anchor);
    await browser.execute(() => document.querySelector<HTMLButtonElement>('[data-ui="play-around"]')?.click());
    await browser.waitUntil(async () => await timecode() !== anchor, { interval: 50, timeout: 3000 });
    await browser.waitUntil(async () => await timecode() === anchor, { interval: 100, timeout: 4000 });

    // 3. 选中预置文本弹幕并在右侧属性面板修改内容（点击首个 <td> 单元格避免 WebKitWebDriver 对 <tr> 点击报不可交互，且满足 WDIO v10 strictSelectors）
    console.log("[e2e-tauri] Step 3: selecting seeded resource & editing danmaku content");
    const resourceCellSelector = '[data-ui="resources-list"] .resource-item td:first-child';
    await waitForVisible(resourceCellSelector, 15_000);
    await pauseForVideo();
    const resourceCell = await $(resourceCellSelector);
    await resourceCell.click();

    console.log("[e2e-tauri] Step 3b: waiting for #properties-tab-identity textarea");
    await waitForVisible("#properties-tab-identity textarea", 10_000);
    await pauseForVideo();
    const contentArea = await $("#properties-tab-identity textarea");
    const editedText = "Hello Tauri E2E Saved";
    await contentArea.click();
    await contentArea.clearValue();
    if ((await contentArea.getValue()) !== "") {
      await browser.execute(() => {
        const el = document.querySelector("#properties-tab-identity textarea");
        if (!(el instanceof HTMLTextAreaElement)) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        setter?.call(el, "");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await contentArea.addValue(editedText);

    const currentValue = await contentArea.getValue();
    console.log(`[e2e-tauri] Step 3c: textarea value = ${JSON.stringify(currentValue)}`);
    assert.equal(currentValue, editedText, `Expected textarea value to equal "${editedText}"`);

    // 显式失焦（避免点击含 titleBarDrag preventDefault 的标题栏）并触发保存快捷键
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    });

    // 4. 等待真实磁盘 `.basproj` 落盘包含新内容（覆盖 Ctrl+S 与自动保存链路）
    console.log("[e2e-tauri] Step 4: waiting for disk .basproj persistence");
    await browser.waitUntil(
      () => {
        try {
          const snapshot = readDiskProjectSnapshot(state.projectFilePath);
          return snapshot.assets.some(
            (asset) => asset.type === "text" && asset.danmu.content === editedText
          );
        } catch {
          return false;
        }
      },
      {
        timeout: 15_000,
        interval: 300,
        timeoutMsg: `Expected disk project ${state.projectFilePath} to persist "${editedText}"`
      }
    );
    await pauseForVideo();

    // 4b. 验证时间轴 AE 风格独立关键帧通道快捷键（P / Shift+S / Shift+R / U）
    console.log("[e2e-tauri] Step 4b: exercising AE keyframe channel shortcuts (P / Shift+S / Shift+R / U)");
    const clipSelector = '[data-ui="timeline-tracks"] [data-clip-id]';
    await waitForVisible(clipSelector, 10_000);
    const clipEl = await $(clipSelector);
    await clipEl.click();
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", bubbles: true, cancelable: true }));
    });
    await waitForVisible('[data-timeline-channel="position"]', 10_000);
    await pauseForVideo();

    await browser.execute(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "S", code: "KeyS", shiftKey: true, bubbles: true, cancelable: true })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "R", code: "KeyR", shiftKey: true, bubbles: true, cancelable: true })
      );
    });
    await waitForVisible('[data-timeline-channel="scale"]', 10_000);
    await waitForVisible('[data-timeline-channel="rotation"]', 10_000);
    await pauseForVideo();

    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "u", code: "KeyU", bubbles: true, cancelable: true }));
    });
    await waitForVisible('[data-timeline-channel="opacity"]', 10_000);
    await pauseForVideo();

    // #175：成组前在真实 WebView 片头只叠加暖色后帧，关闭后释放画布，工程文件不变。
    const beforeOnion = readDiskProjectSnapshot(state.projectFilePath);
    const toggleOnion = () => browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyO", altKey: true, cancelable: true }));
    });
    const rewind = '[data-ui="preview-playback"] button:has(+ [data-ui="preview-prev-frame"])';
    await waitForVisible(rewind);
    await $(rewind).click();
    await browser.waitUntil(() => browser.execute(() =>
      document.querySelector('[data-ui="preview-timecode-mode"]')?.textContent?.trim() === "00:00:00:00"
    ));
    await toggleOnion();
    await browser.waitUntil(() => browser.execute(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('#danmaku > [data-ui="preview-onion-skin"]');
      if (!canvas || getComputedStyle(canvas).pointerEvents !== "none" || canvas.width !== Math.round(800 * devicePixelRatio)) {
        return false;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3]! > 80 && pixels[i]! > pixels[i + 2]!) return true;
      }
      return false;
    }), { timeout: 10_000, timeoutMsg: "No warm onion skin in the Tauri preview" });
    await pauseForVideo();
    await toggleOnion();
    await browser.waitUntil(() => browser.execute(() => !document.querySelector('[data-ui="preview-onion-skin"]')));
    const afterOnion = readDiskProjectSnapshot(state.projectFilePath);
    assert.deepEqual(afterOnion.assets, beforeOnion.assets);
    assert.deepEqual(afterOnion.tracks, beforeOnion.tracks);
    assert.equal(afterOnion.version, 7);

    // 成组后在另一条根轨复用素材。上下文应出现两个 BAS 实例，编辑层只留组内一个。
    console.log("[e2e-tauri] Step 4c: toggling group context with an overlapping root layer");
    const toggle = '[data-ui="toggle-group-context"]';
    const group = '[data-ui="timeline-tracks"] [data-clip-kind="group"]';
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", code: "KeyG", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await waitForVisible(group);
    await browser.execute(() => {
      document.querySelector<HTMLButtonElement>('[data-ui="resources-list"] button:has(svg.lucide-plus)')?.click();
    });
    const waitForStage = async (pressed: string | null, rendered: number) => {
      await browser.waitUntil(
        async () => browser.execute((selector: string, state: string | null, count: number) => {
          const button = document.querySelector(selector);
          return (state === null ? !button : button?.getAttribute("aria-pressed") === state) &&
            document.querySelectorAll("#danmaku .bas-danmaku-item-text").length === count &&
            document.querySelectorAll("#danmaku .transform-target").length === 1;
        }, toggle, pressed, rendered),
        { timeout: 15000, timeoutMsg: `Expected ${rendered} text instances, group context ${pressed}` }
      );
    };
    await waitForStage(null, 2);
    await browser.execute((selector: string) => {
      document.querySelector(selector)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    }, group);
    await waitForVisible(toggle);
    await waitForStage("false", 1);
    await (await $(toggle)).click();
    await waitForStage("true", 2);
    await pauseForVideo();
    await (await $(toggle)).click();
    await waitForStage("false", 1);
    await (await $('[data-ui="group-breadcrumb"] button[aria-label]')).click();
    await waitForStage(null, 2);

    // 5. 打开设置页切换三语（ja -> en -> zh-CN），确保默认 en（Windows）与默认 zh-CN（Linux）环境都触发真实切换
    console.log("[e2e-tauri] Step 5: toggling language in Settings");
    const settingsBtnSelector = '[data-ui="editor-shell"] [data-ui="title-bar"] button[aria-pressed]';
    await waitForVisible(settingsBtnSelector, 10_000);
    const settingsBtn = await $(settingsBtnSelector);
    await settingsBtn.click();

    await waitForVisible('[data-ui="settings-page"]', 10_000);
    await waitForVisible("#settings-language", 10_000);
    await pauseForVideo();
    const langSelect = await $("#settings-language");
    for (const targetLang of ["ja", "en", "zh-CN"] as const) {
      await langSelect.click();
      const optionSelector = `[role="option"][data-value="${targetLang}"]`;
      await waitForVisible(optionSelector, 10_000);
      await (await $(optionSelector)).click();
      await browser.waitUntil(
        async () => (await browser.execute(() => document.documentElement.getAttribute("lang"))) === targetLang,
        { timeout: 10_000, interval: 200, timeoutMsg: `Expected <html lang="${targetLang}">` }
      );
      await pauseForVideo();
    }
    await holdEndFrame();
    console.log("[e2e-tauri] All steps passed");
  });
});
