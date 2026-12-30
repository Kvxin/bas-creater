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
    const savedText = (expected: string) => {
      try {
        const snapshot = readDiskProjectSnapshot(state.projectFilePath);
        return snapshot.assets.some(asset =>
          asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === expected);
      } catch {
        return false;
      }
    };
    await browser.waitUntil(
      () => savedText(editedText),
      {
        timeout: 15_000,
        interval: 300,
        timeoutMsg: `Expected disk project ${state.projectFilePath} to persist "${editedText}"`
      }
    );
    await pauseForVideo();

    // #142 自绘标题栏上的历史控件应执行编辑命令，不拖动窗口。
    const position = () => browser.execute(() => [window.screenX, window.screenY, window.outerWidth, window.outerHeight]);
    const beforeHistory = await position();
    await waitForVisible('[data-ui="history-undo"]:enabled');
    await (await $('[data-ui="history-undo"]')).click();
    await waitForVisible('[data-ui="history-redo"]:enabled');
    const restoredText = await (await $("#properties-tab-identity textarea")).getValue();
    assert.notEqual(restoredText, editedText);
    await browser.waitUntil(() => savedText(restoredText), { timeout: 15_000, timeoutMsg: "Undo must auto-save" });
    await (await $('[data-ui="history-redo"]')).click();
    assert.equal(await (await $("#properties-tab-identity textarea")).getValue(), editedText);
    await (await $('[data-ui="history-trigger"]')).click();
    await waitForVisible('[data-ui="history-panel"] [aria-current="step"]');
    await pauseForVideo();
    await (await $('[data-ui="history-trigger"]')).click();
    assert.deepEqual(await position(), beforeHistory);
    await browser.waitUntil(() => savedText(editedText), { timeout: 15_000, timeoutMsg: "Redo must auto-save" });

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

    // #151: verify interception, focus and keyboard dispatch inside the desktop WebView.
    console.log("[e2e-tauri] Step 4c: command palette interception, focus and theme");
    const backgrounds = new Set<string>();
    for (let i = 0; i < 2; i++) {
      if (i === 0 && process.platform === "win32") {
        await browser.keys(["Control", "k"]);
      } else {
        const intercepted = await browser.execute(() => !window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true })
        ));
        assert.equal(intercepted, true);
      }
      await waitForVisible('[data-ui="command-palette"] input:focus');
      backgrounds.add(await browser.execute(() => getComputedStyle(document.querySelector('[data-ui="command-palette"]')!).backgroundColor));
      const search = await $('[data-ui="command-palette"] input');
      await search.setValue("theme");
      await waitForVisible('[data-command="theme"][aria-selected="true"]');
      await browser.execute(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      await browser.waitUntil(async () => browser.execute(() => !document.querySelector('[role="dialog"]')));
    }
    assert.equal(backgrounds.size, 2);

    // #211：点击画布后连续微调并切到时间轴帧微调，验证真实工程落盘与共享素材隔离。
    const target = '.transform-target[data-clip-id="e2e_clip_1"]';
    await waitForVisible(target);
    await $(target).click();
    const focused = await browser.execute(() => {
      if (!document.activeElement?.matches('[data-ui="transform-stage-focus"]')) return false;
      for (const options of [{}, { repeat: true }, { altKey: true, shiftKey: true }]) {
        const event = new KeyboardEvent("keydown", {
          key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true, ...options
        });
        document.activeElement.dispatchEvent(event);
        if (!event.defaultPrevented) return false;
      }
      return true;
    });
    assert.equal(focused, true, "Canvas focus and nudge shortcuts");
    await browser.waitUntil(() => {
      const project = readDiskProjectSnapshot(state.projectFilePath);
      const clip = project.tracks[0]?.clips[0];
      return clip?.kind === "resource" && clip.overrides?.x === "50.25%" && clip.startTime === 333.3 &&
        project.assets.some(asset => asset.type === "text" && asset.danmu.x === "50%");
    }, { timeout: 15_000, interval: 250, timeoutMsg: "Expected two logical pixels and ten frames on disk" });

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
    const saveLabels = new Set<string>();
    for (const targetLang of ["ja", "en", "zh-CN"] as const) {
      await langSelect.click();
      const optionSelector = `[role="option"][data-value="${targetLang}"]`;
      await waitForVisible(optionSelector, 10_000);
      await (await $(optionSelector)).click();
      await browser.waitUntil(
        async () => (await browser.execute(() => document.documentElement.getAttribute("lang"))) === targetLang,
        { timeout: 10_000, interval: 200, timeoutMsg: `Expected <html lang="${targetLang}">` }
      );
      await (await $('[data-ui="open-shortcuts"]')).click();
      await waitForVisible('[data-ui="shortcuts-dialog"] input:focus');
      const saveLabel = await browser.execute(() => document.querySelector('[data-shortcut="save"] dt')?.textContent);
      assert.ok(saveLabel && !saveLabel.startsWith("commands."));
      saveLabels.add(saveLabel);
      await (await $('[data-ui="shortcuts-dialog"] [data-slot="dialog-close"]')).click();
      await browser.waitUntil(async () => browser.execute(() => !document.querySelector('[role="dialog"]')));
      await pauseForVideo();
    }
    assert.equal(saveLabels.size, 3);
    await holdEndFrame();
    console.log("[e2e-tauri] All steps passed");
  });
});
