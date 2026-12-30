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

    const hasEditedText = (project: ReturnType<typeof readDiskProjectSnapshot>) =>
      project.assets.some(asset => asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText);

    // 4. 等待真实磁盘 `.basproj` 落盘包含新内容（覆盖 Ctrl+S 与自动保存链路）
    console.log("[e2e-tauri] Step 4: waiting for disk .basproj persistence");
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

    // 4c. 在已有片段上方绘制开放路径；检查 BAS 实际渲染与工程落盘，并单步撤销（#115）。
    console.log("[e2e-tauri] Step 4c: drawing, saving and undoing a pen path");
    const pen = '[data-ui="toggle-pen-tool"]';
    await waitForVisible(pen);
    await (await $(pen)).click();
    const center = await browser.execute(() => {
      const rect = document.querySelector('[data-ui="pen-overlay"]')!.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    });
    await browser.action("pointer").move({ x: center.x - 48, y: center.y }).down().up()
      .move({ x: center.x + 48, y: center.y }).down().up().perform();
    await browser.keys("Enter");
    await browser.waitUntil(async () => browser.execute(() => {
      const d = document.querySelector("#danmaku .bas-danmaku-item-path path")?.getAttribute("d");
      return !!d && /^M[^A-Z]+ L[^A-Z]+$/.test(d);
    }), { timeoutMsg: "Expected an open pen stroke in the BAS stage" });
    const findPathOnDisk = () => readDiskProjectSnapshot(state.projectFilePath).assets.find(asset => asset.type === "path");
    await browser.waitUntil(() => !!findPathOnDisk(), { timeoutMsg: "Pen stroke was not saved" });
    const saved = readDiskProjectSnapshot(state.projectFilePath);
    const pathAsset = saved.assets.find(asset => asset.type === "path");
    assert.ok(pathAsset && pathAsset.type === "path" && pathAsset.danmu.type === "path");
    assert.match(pathAsset.danmu.viewBox!, /^0 0 [1-9]\d* [1-9]\d*$/);
    assert.match(pathAsset.danmu.d!, /^M[^A-Z]+ L[^A-Z]+$/);
    assert.equal(saved.tracks.length, 2);
    const penClip = saved.tracks[1]!.clips[0];
    assert.ok(penClip?.kind === "resource" && penClip.resourceId === pathAsset.id);
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, cancelable: true }));
    });
    await browser.waitUntil(() => !findPathOnDisk(), { timeoutMsg: "Undo did not remove the pen stroke" });
    assert.equal(readDiskProjectSnapshot(state.projectFilePath).tracks.length, 1);

    // #208: use the native WebDriver pointer so setPointerCapture runs with a live pointer ID.
    await (await $(clipSelector)).click();
    await (await $('[data-ui="toggle-freehand"]')).click();
    const { x, y } = await browser.execute(() => {
      const box = document.querySelector('[data-ui="freehand-ink"]')!.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    });
    await browser.performActions([
      {
        type: "pointer", id: "pencil", parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", x: x - 50, y, duration: 0 },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", x, y: y - 35, duration: 180 },
          { type: "pointerMove", x: x + 50, y, duration: 180 },
          { type: "pointerUp", button: 0 }
        ]
      }
    ]);
    await browser.releaseActions();
    await waitForVisible("#danmaku .bas-danmaku-item-path");
    await browser.waitUntil(() => {
      const project = readDiskProjectSnapshot(state.projectFilePath);
      const paths = project.danmus.filter(item => item.type === "path");
      return paths.length === 1 && /^M.+C/.test(paths[0]!.d ?? "") &&
        project.tracks[0]!.clips.some(clip => clip.kind === "resource" && clip.resourceId === paths[0]!.id);
    }, { timeout: 15_000, timeoutMsg: "Freehand path and clip were not saved together" });
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, cancelable: true }));
    });
    await browser.waitUntil(() => {
      const project = readDiskProjectSnapshot(state.projectFilePath);
      return hasEditedText(project) && project.assets.length === 1 && project.tracks.length === 1 &&
        project.tracks[0]!.clips.length === 1;
    }, { timeout: 15_000, timeoutMsg: "Undo did not restore the project after drawing" });

    // #131：桌面端直接编辑母版，简化后验证磁盘文件仍保留所有子路径。
    const addPath =
      '[data-ui="resources-header"] button:is([title="添加路径弹幕"],[title="Add path danmaku"],[title="パス弾幕を追加"])';
    await waitForVisible(addPath);
    await (await $(addPath)).click();
    const pathRow = '[data-ui="resources-list"] .resource-item[aria-selected="true"] td:first-child';
    await waitForVisible(pathRow);
    await (await $(pathRow)).click();
    await (await $('[role="tab"][aria-controls="properties-tab-identity"]')).click();
    const pathInput = '[data-ui="path-d-input"]';
    await waitForVisible(pathInput);
    await browser.execute((selector: string) => {
      const el = document.querySelector(selector);
      if (!(el instanceof HTMLTextAreaElement)) throw new Error("Missing path textarea");
      el.value = "M1 1H2H3H4V8Z M10 10H20V15Z";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.blur();
    }, pathInput);
    await (await $('[data-ui="simplify-path"]')).click();
    await waitForVisible('[data-ui="simplify-stats"]');
    await pauseForVideo();
    await (await $('[data-ui="simplify-apply"]')).click();
    const simplified = "M1 1H4V8ZM10 10H20V15Z";
    await browser.waitUntil(async () => (await (await $(pathInput)).getValue()) === simplified);
    await browser.waitUntil(
      () => {
        const { assets } = readDiskProjectSnapshot(state.projectFilePath);
        return (
          assets.some(asset => asset.type === "path" && asset.danmu.type === "path" && asset.danmu.d === simplified) &&
          assets.some(
            asset => asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText
          )
        );
      },
      { timeout: 15_000, timeoutMsg: "Expected both path contours and the original text on disk" }
    );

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
