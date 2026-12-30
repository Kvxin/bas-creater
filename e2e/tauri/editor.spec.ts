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

    // Exercise actual desktop WAV restoration, Web Audio decoding and Canvas 2D output.
    const waveform = '[data-ui="waveform-view"]';
    await waitForVisible(waveform);
    for (const mode of ["frequency", "classic", "spectrogram"] as const) {
      if (mode !== "frequency") {
        await (await $(waveform)).click();
        const option = `[role="option"][data-value="${mode}"]`;
        await waitForVisible(option);
        await (await $(option)).click();
      }
      await browser.waitUntil(async () => browser.execute((view: string) => {
        const canvas = document.querySelector<HTMLCanvasElement>('[data-clip-id="clip196"] canvas');
        const ctx = canvas?.getContext("2d");
        if (!canvas?.width || !canvas.height || !ctx) return false;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const alpha = new Set<number>();
        let colored = false;
        for (let i = 0; i < pixels.length; i += 4) {
          if (!pixels[i + 3]) continue;
          alpha.add(pixels[i + 3]!);
          if (pixels[i + 1]! > pixels[i]! + 20) colored = true;
        }
        return view === "spectrogram" ? alpha.size > 2 : alpha.size === 2 && colored === (view === "frequency");
      }, mode), { timeout: 15_000, timeoutMsg: `Missing ${mode} waveform pixels` });
      await pauseForVideo();
    }

    // 3. 选中预置文本弹幕并在右侧属性面板修改内容（点击首个 <td> 单元格避免 WebKitWebDriver 对 <tr> 点击报不可交互，且满足 WDIO v10 strictSelectors）
    console.log("[e2e-tauri] Step 3: selecting seeded resource & editing danmaku content");
    const resourceCellSelector = '[data-ui="resources-list"] .resource-item td:first-child:has([title*="开场字幕"])';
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
    const hasEditedText = (snapshot: ReturnType<typeof readDiskProjectSnapshot>) => snapshot.assets.some(
      asset => asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText
    );
    await browser.waitUntil(
      () => {
        try {
          return hasEditedText(readDiskProjectSnapshot(state.projectFilePath));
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
    const clipSelector = '[data-ui="timeline-tracks"] [data-clip-id="e2e_clip_1"]';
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

    // #189：桌面原生 WebView 的导览条、轨高和颜色标签持久化。
    await waitForVisible('[data-ui="timeline-minimap"] canvas');
    await (await $('[data-ui="collapse-channels"]')).click();
    await browser.waitUntil(async () => browser.execute(() => !document.querySelector("[data-timeline-channel]")));
    await (await $('[data-track-height="76"]')).click();
    await waitForVisible(`${clipSelector}[data-clip-mode="filmstrip"]`);
    await browser.execute((selector: string) => {
      document.querySelector(selector)!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 300, clientY: 250, button: 2
      }));
    }, clipSelector);
    await waitForVisible('[data-label-color="teal"]');
    await (await $('[data-label-color="teal"]')).click();
    await waitForVisible(`${clipSelector}[data-clip-label="teal"]`);
    await browser.waitUntil(() => {
      try {
        const snapshot = readDiskProjectSnapshot(state.projectFilePath);
        return hasEditedText(snapshot) && snapshot.version === 7 && snapshot.tracks[0]?.clips[0]?.labelColor === "teal" &&
          !("height" in snapshot.tracks[0]);
      } catch {
        return false;
      }
    }, { timeout: 15_000, interval: 300, timeoutMsg: "Expected V7 clip label on disk without track height" });

    // #184: 面板切换和创建偏好不能污染当前工程或触发标题栏拖动。
    const saved = readDiskProjectSnapshot(state.projectFilePath);
    const windowBounds = () => browser.execute(() => [window.screenX, window.screenY, window.outerWidth, window.outerHeight]);
    const windowRect = await windowBounds();
    const layoutState = () => browser.execute(() => Array.from(
      document.querySelectorAll(".panel-resizer"),
      el => el.getBoundingClientRect().width ? Number(el.getAttribute("aria-valuenow")) : 0
    ));
    const initialLayout = await layoutState();
    await (await $('[data-ui="panel-left"]')).click();
    await (await $('[data-ui="panel-bottom"]')).click();
    await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "b", code: "KeyB", metaKey: true, altKey: true, bubbles: true, cancelable: true
    })));
    await browser.waitUntil(async () => {
      const [left, right, bottom] = await layoutState();
      return left === 0 && right === 0 && bottom! > initialLayout[2]!;
    }, { timeout: 10_000, timeoutMsg: "Expected both sidebars hidden and an expanded timeline" });
    assert.deepEqual(await windowBounds(), windowRect);

    // 5. 打开设置页切换三语（ja -> en -> zh-CN），确保默认 en（Windows）与默认 zh-CN（Linux）环境都触发真实切换
    console.log("[e2e-tauri] Step 5: toggling language in Settings");
    const settingsBtnSelector = '[data-ui="editor-shell"] [data-ui="title-bar"] button[data-ui="editor-settings"][aria-pressed]';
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
    await (await $('[data-ui="reset-layout"]')).click();
    await (await $('[data-ui="fps-preset"]')).click();
    await waitForVisible('[role="option"][data-value="60"]');
    await (await $('[role="option"][data-value="60"]')).click();
    await (await $(settingsBtnSelector)).click();
    await waitForVisible('[data-ui="resources-panel"]');
    assert.deepEqual(await layoutState(), initialLayout);
    await (await $('button[aria-label="返回项目列表"]')).click();
    await waitForVisible('[data-ui="projects-shell"]');
    const reopened = readDiskProjectSnapshot(state.projectFilePath);
    assert.deepEqual(reopened.timeline, saved.timeline);
    assert.deepEqual(reopened.canvas, saved.canvas);
    assert.deepEqual(reopened.assets, saved.assets);
    await (await $('button=新建项目')).click();
    const fpsTrigger = '[role="dialog"] [data-ui="fps-preset"]';
    await waitForVisible(fpsTrigger);
    // WebKitWebDriver 读取整个按钮的 getText() 可能为空，等 Reka 的值节点实际显示后再读。
    const valueSelector = `${fpsTrigger} [data-slot="select-value"]`;
    await waitForVisible(valueSelector);
    const fpsLabel = await browser.execute(
      (selector: string) => document.querySelector<HTMLElement>(selector)?.innerText.trim(),
      valueSelector
    );
    assert.equal(fpsLabel, "60 FPS");

    await (await $(fpsTrigger)).click();
    const selectedOption = '[role="listbox"] [role="option"][aria-selected="true"]';
    await waitForVisible(selectedOption);
    const selectedFps = await browser.execute(
      (selector: string) => Array.from(document.querySelectorAll(selector), option => option.getAttribute("data-value")),
      selectedOption
    );
    assert.deepEqual(selectedFps, ["60"]);
    await holdEndFrame();
    console.log("[e2e-tauri] All steps passed");
  });
});
