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

    // #129: exercise the real desktop drop path before the audio-only file gate.
    await browser.execute(() => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <style>.shape { fill: currentColor; stroke: dodgerblue; stroke-width: 2 }</style>
        <defs><path id="mark" class="shape" d="M0 0 L20 0 L0 20 Z"/></defs>
        <use href="#mark" x="5" y="10" transform="scale(2)" color="hsl(120 100% 50%)"/>
      </svg>`;
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([svg], "badge.svg", { type: "image/svg+xml" }));
      document.querySelector('[data-ui="resources-panel"]')?.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer })
      );
    });
    await browser.waitUntil(() => {
      const snapshot = readDiskProjectSnapshot(state.projectFilePath);
      return snapshot.assets.some(asset => asset.type === "path" && asset.danmu.type === "path" &&
        asset.danmu.d === "M10 20 L50 20 L10 60 Z" && asset.danmu.fillColor === 0x00ff00 &&
        asset.danmu.borderColor === 0x1e90ff && asset.danmu.borderWidth === 4);
    }, { timeout: 15_000, interval: 300, timeoutMsg: "Expected the styled SVG instance in the saved project" });
    // The channel shortcuts above leave the Animation tab selected.
    await (await $('[aria-controls="properties-tab-identity"]')).click();
    await waitForVisible('[data-ui="path-export-svg"]');

    // #181：跨 WebView2 / WebKit 验证聚光灯按画布比例显示，并持久化为单条标准路径。
    await waitForVisible('[data-ui="new-shape"]');
    await (await $('[data-ui="new-shape"]')).click();
    await waitForVisible('[data-ui="shape-mask-tab"]');
    await (await $('[data-ui="shape-mask-tab"]')).click();
    await browser.waitUntil(async () => browser.execute(() =>
      document.querySelector('[data-ui="shape-preview"] svg')?.getAttribute("viewBox") === "-100 -56.25 300 168.75"
    ));
    await pauseForVideo();
    await (await $('[data-ui="create-shape-clip"]')).click();
    const spotlightSelector = '.bas-danmaku-item-path svg[viewBox="-100 -56.25 300 168.75"]';
    await waitForVisible(`#danmaku ${spotlightSelector}`);
    const spotlight = await browser.execute((selector: string) => {
      const stage = document.querySelector("#danmaku")!;
      const svg = stage.querySelector(selector)!;
      const box = svg.getBoundingClientRect();
      const canvas = stage.getBoundingClientRect();
      return { width: box.width / canvas.width, height: box.height / canvas.height,
        d: svg.querySelector("path")!.getAttribute("d"), count: stage.querySelectorAll(selector).length };
    }, spotlightSelector);
    assert.equal(spotlight.count, 1);
    assert.ok(Math.abs(spotlight.width - 3) < 0.005 && Math.abs(spotlight.height - 3) < 0.005);
    assert.match(spotlight.d ?? "", /^M-100 -56.25 H200 V112.5 H-100 Z M.*A12 12/);
    await browser.waitUntil(() => {
      const snapshot = readDiskProjectSnapshot(state.projectFilePath);
      return snapshot.assets.some(asset => asset.type === "path" && asset.danmu.type === "path" &&
        asset.danmu.width === "300%" && asset.danmu.height === undefined && asset.danmu.d === spotlight.d &&
        asset.danmu.x === "-100%" && asset.danmu.y === "-100%" &&
        snapshot.tracks.some(track => track.clips.some(clip => clip.kind === "resource" && clip.resourceId === asset.id)));
    }, { timeout: 15_000, timeoutMsg: "Spotlight did not persist as one width-only path" });

    // #162: 桌面工程的图片拖入应先于原生音频路径拦截，选图、粘贴复用同一离线转换流程。
    const priorAssetIds = new Set(readDiskProjectSnapshot(state.projectFilePath).assets.map(asset => asset.id));
    const priorResourceCount = await browser.execute(() => document.querySelectorAll('[data-ui="resources-list"] .resource-item').length);
    const priorGroupCount = await browser.execute(() => document.querySelectorAll('[data-ui="timeline-tracks"] [data-clip-kind="group"]').length);
    const rasterDialog = '[data-ui="raster-dialog"]';
    for (const method of ["drop", "input", "paste"] as const) {
      await browser.execute((method: string) => {
        const canvas = document.createElement("canvas");
        canvas.width = 4;
        canvas.height = 2;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#ff0000";
        ctx.fillRect(0, 0, 4, 2);
        ctx.fillStyle = "#0000ff";
        ctx.fillRect(3, 0, 1, 2);
        const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]!), c => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], `${method}.png`, { type: "image/png" }));
        if (method === "input") {
          const input = document.querySelector<HTMLInputElement>('[data-ui="raster-dialog"] input[type=file]')!;
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          const target = document.querySelector(method === "drop" ? '[data-ui="resources-panel"]' : '[data-ui="raster-dialog"]')!;
          const event = new Event(method, { bubbles: true, cancelable: true });
          Object.defineProperty(event, method === "drop" ? "dataTransfer" : "clipboardData", { value: transfer });
          target.dispatchEvent(event);
        }
      }, method);
      await waitForVisible(rasterDialog);
      await browser.waitUntil(() => browser.execute((method: string) => {
        const dialog = document.querySelector('[data-ui="raster-dialog"]');
        return dialog?.textContent?.includes(`${method}.png`) &&
          !!dialog.querySelector('[data-ui="raster-submit"]:enabled') &&
          dialog.querySelectorAll('[data-ui="raster-preview"] path').length === 2;
      }, method), { timeoutMsg: `Raster preview failed after ${method}` });
    }
    await pauseForVideo();
    await (await $('[data-ui="raster-submit"]')).click();
    await browser.waitUntil(() => browser.execute((count: number) =>
      document.querySelectorAll('[data-ui="timeline-tracks"] [data-clip-kind="group"]').length === count + 1,
      priorGroupCount
    ));
    await browser.waitUntil(() => {
      const project = readDiskProjectSnapshot(state.projectFilePath);
      return project.assets.filter(asset => asset.type === "path" && !priorAssetIds.has(asset.id)).length === 2;
    }, { timeoutMsg: "Expected two raster layers saved on disk" });
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true }));
    });
    await browser.waitUntil(() => browser.execute((groups: number, resources: number) =>
      document.querySelectorAll('[data-ui="timeline-tracks"] [data-clip-kind="group"]').length === groups &&
      document.querySelectorAll('[data-ui="resources-list"] .resource-item').length === resources,
      priorGroupCount, priorResourceCount
    ), { timeoutMsg: "Expected one undo to remove both paths and group" });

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
