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

    // #148: exercise expression parsing, a fine step and Escape in the real desktop WebView.
    await (await $('[aria-controls="properties-tab-transform"]')).click();
    const coordinate = '#properties-tab-transform [data-scrub-input="x"]';
    await waitForVisible(coordinate, 10_000);
    await browser.execute((selector: string) => {
      const input = document.querySelector(selector);
      if (!(input instanceof HTMLInputElement)) throw new Error("Missing coordinate input");
      input.focus();
      input.value = "25%+12.5%";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }, coordinate);
    await browser.waitUntil(async () => (await $(coordinate).getValue()) === "37.5%", { timeout: 5000 });
    const sendCoordinateKey = async (key: string) => browser.execute((selector: string, keyValue: string) => {
      const input = document.querySelector(selector);
      if (!(input instanceof HTMLInputElement)) throw new Error("Missing coordinate input");
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: keyValue, altKey: keyValue === "ArrowUp", bubbles: true }));
    }, coordinate, key);
    await sendCoordinateKey("ArrowUp");
    await browser.waitUntil(async () => (await $(coordinate).getValue()) === "37.6%", { timeout: 5000 });
    await sendCoordinateKey("Escape");
    assert.equal(await $(coordinate).getValue(), "37.5%");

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
    const containsEditedText = (snapshot: ReturnType<typeof readDiskProjectSnapshot>) => snapshot.assets.some(
      asset => asset.type === "text" && asset.danmu.type === "text" &&
        asset.danmu.content === editedText && asset.danmu.x === "37.5%"
    );
    await browser.waitUntil(
      () => {
        try {
          return containsEditedText(readDiskProjectSnapshot(state.projectFilePath));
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

    console.log("[e2e-tauri] Step 4c: follow-path preview, disk keyframes and undo (#126)");
    const before = readDiskProjectSnapshot(state.projectFilePath);
    await (await $('[aria-controls="properties-tab-animation"]')).click();
    await waitForVisible('[data-ui="follow-path"]');
    await (await $('[data-ui="follow-path"]')).click();
    await waitForVisible('[data-ui="follow-orient"]');
    await (await $('[data-ui="follow-orient"]')).click();
    await browser.waitUntil(() => browser.execute(() => document.querySelectorAll('[data-ui="follow-heading"]').length === 2));
    await (await $('[data-ui="follow-apply"]')).click();
    await waitForVisible('[data-ui="motion-path-waypoint"]');
    const diskMatches = (undo: boolean) => {
      try {
        const project = readDiskProjectSnapshot(state.projectFilePath);
        const clip = project.tracks[0]?.clips[0];
        if (clip?.kind !== "resource" || project.version !== before.version || !containsEditedText(project)) return false;
        assert.deepEqual(project.assets, before.assets);
        if (undo) {
          assert.deepEqual(project.tracks, before.tracks);
          return true;
        }
        const frames = clip.keyframes ?? [];
        return frames.length > 8 && frames[frames.length - 1]?.timeMs === clip.duration && frames.every(frame =>
          String(frame.properties.x).endsWith("%") && String(frame.properties.y).endsWith("%") &&
          Number.isFinite(frame.properties.rotateZ));
      } catch {
        return false;
      }
    };
    await browser.waitUntil(() => diskMatches(false), { timeout: 15_000, interval: 300 });
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await browser.waitUntil(() => diskMatches(true), { timeout: 15_000, interval: 300 });

    // 4d. 撤销后重新选中实例，核实原位锚点变更、真实 BAS 盒与磁盘快照中的共享素材。
    await (await $(clipSelector)).click();
    const transformTab = '[role="tab"][aria-controls="properties-tab-transform"]';
    await waitForVisible(transformTab);
    await (await $(transformTab)).click();
    const centerPreset = '[data-ui="anchor-grid"] button:nth-child(5)';
    const textSelector = ".bas-danmaku-item--obj_e2e_clip_1 > .bas-danmaku-item-inner";
    await waitForVisible(centerPreset);
    await waitForVisible(textSelector);
    const readPosition = () => browser.execute((selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.left, y: rect.top, transform: element.style.transform };
    }, textSelector);
    const beforeAnchor = await readPosition();
    assert.ok(beforeAnchor);
    const beforeAssets = readDiskProjectSnapshot(state.projectFilePath).assets;
    await (await $(centerPreset)).click();
    await browser.waitUntil(async () => {
      const pos = await readPosition();
      return Boolean(pos && pos.transform.includes("-50%") && Math.hypot(pos.x - beforeAnchor.x, pos.y - beforeAnchor.y) < 0.05);
    }, { timeout: 10_000, timeoutMsg: "Expected centered anchor to preserve the BAS text position" });
    await browser.waitUntil(() => {
      const saved = readDiskProjectSnapshot(state.projectFilePath);
      const clip = saved.tracks[0]?.clips[0];
      const text = saved.assets[0];
      return clip?.kind === "resource" && clip.overrides?.anchorX === 0.5 && clip.overrides.anchorY === 0.5 &&
        Number.parseFloat(String(clip.overrides.x)) > 37.5 && Number.parseFloat(String(clip.overrides.y)) > 40 &&
        !clip.keyframes?.length && text?.type === "text" && text.danmu.type === "text" &&
        text.danmu.content === editedText && !text.danmu.anchorX && !text.danmu.anchorY;
    }, { timeout: 15_000, timeoutMsg: "Expected only the clip to persist the anchor and compensated position" });
    assert.deepEqual(readDiskProjectSnapshot(state.projectFilePath).assets, beforeAssets);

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
