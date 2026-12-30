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
    const beforeProfile = await browser.waitUntil(
      () => {
        try {
          const snapshot = readDiskProjectSnapshot(state.projectFilePath);
          const saved = snapshot.assets.some(
            (asset) => asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText
          );
          return saved ? snapshot : false;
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

    // #138：以刚刚确认落盘的快照为基准，检查导出体检前后的代码和工程数据。
    assert.ok(beforeProfile);
    await (await $('[data-ui="editor-shell"] [data-ui="title-bar"] button.ui-button-primary')).click();
    const codeSelector = '[data-ui="bas-export-preview"]';
    await waitForVisible(codeSelector);
    const code = await (await $(codeSelector)).getValue();
    assert.ok(code.includes(editedText));
    await (await $('[data-ui="bas-export-profile"]')).click();
    await waitForVisible('[data-ui="profile-peak"]');
    assert.equal(await (await $('[data-ui="profile-peak"]')).getText(), "1");
    assert.equal(await (await $('[data-ui="profile-defs"]')).getText(), "1");
    assert.equal(await browser.execute(() => document.querySelectorAll('[data-ui="profile-bucket"]').length), 60);
    // WebKitWebDriver 的整行 getText() 可能漏掉已显示的名称。单独读取名称和悬停提示。
    const textAsset = beforeProfile.assets.find(asset => asset.type === "text");
    assert.ok(textAsset?.type === "text" && textAsset.danmu.name);
    const expectedLabel = `${textAsset.danmu.name} · ${editedText}`;
    const labelSelector = '[data-ui="profile-row"] span[title]';
    await waitForVisible(labelSelector);
    const labels = await browser.execute((selector: string) => {
      return Array.from(document.querySelectorAll<HTMLElement>(selector), el => ({ text: el.innerText, title: el.title }));
    }, labelSelector);
    assert.deepEqual(labels, [{ text: expectedLabel, title: expectedLabel }]);
    await pauseForVideo();
    await (await $('[data-ui="bas-export-dialog"] [role="tab"]:first-child')).click();
    await waitForVisible(codeSelector);
    assert.equal(await (await $(codeSelector)).getValue(), code);
    await (await $('[data-ui="bas-export-profile"]')).click();
    await waitForVisible('[data-ui="profile-jump"]');
    await (await $('[data-ui="profile-jump"]')).click();
    await browser.waitUntil(async () => browser.execute(() => !document.querySelector('[data-ui="bas-export-dialog"]')));
    const afterProfile = readDiskProjectSnapshot(state.projectFilePath);
    assert.deepEqual(afterProfile.tracks, beforeProfile.tracks);
    assert.deepEqual(afterProfile.assets, beforeProfile.assets);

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

    // #203: 复刻到同一轨道，检查真实桌面解析通过后可导出的模板实例。
    await browser.execute(() => {
      for (let i = 0; i < 3; i++) {
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "d", code: "KeyD", ctrlKey: true, bubbles: true, cancelable: true
        }));
      }
    });
    await (await $('[data-ui="editor-shell"] [data-ui="title-bar"] button.ui-button-primary')).click();
    const templateSwitch = '[data-ui="bas-export-dedupe-templates"]';
    await waitForVisible(codeSelector);
    assert.equal(await (await $(templateSwitch)).getAttribute("aria-checked"), "false");
    const plain = await (await $(codeSelector)).getValue();
    assert.equal(plain.match(/^def text /gm)?.length, 4);
    await (await $(templateSwitch)).click();
    await waitForVisible('[data-ui="bas-export-copy"]:not(:disabled)');
    const templated = await (await $(codeSelector)).getValue();
    assert.match(templated, /^def text tpl_0\(/);
    assert.equal(templated.match(/^let /gm)?.length, 4);
    assert.ok(templated.includes(editedText) && templated.length < plain.length);
    await (await $('[data-ui="bas-export-profile"]')).click();
    await waitForVisible('[data-ui="profile-defs"]');
    assert.equal(await (await $('[data-ui="profile-defs"]')).getText(), "4");
    await pauseForVideo();
    await (await $('[data-ui="bas-export-dialog"] [data-slot="dialog-close"]')).click();
    await browser.waitUntil(async () => browser.execute(() => !document.querySelector('[data-ui="bas-export-dialog"]')));

    // #198：真实桌面上生成转场，校验磁盘内的三个路径、分组及单步撤销。
    await waitForVisible('[data-ui="insert-transition"]');
    await $('[data-ui="insert-transition"]').click();
    await waitForVisible('[data-ui="transition-dialog"] canvas');
    await pauseForVideo();
    await $('[data-ui="transition-confirm"]').click();
    await waitForVisible('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
    const checkTransition = async (inserted: boolean) => {
      await browser.waitUntil(() => {
        try {
          const project = readDiskProjectSnapshot(state.projectFilePath);
          const paths = project.assets.filter(asset => asset.type === "path");
          const groups = project.tracks.flatMap(track => track.clips).filter(clip => clip.kind === "group");
          if (!inserted) return !paths.length && !groups.length && project.assets.length === 1;
          return paths.length === 3 && groups.length === 1 && groups[0]!.tracks.length === 3 &&
            groups[0]!.tracks.every(track => {
              const clip = track.clips[0];
              return clip?.kind === "resource" && paths.some(p => p.id === clip.resourceId) &&
                clip.keyframes?.length === 3 && clip.keyframes[0]?.easing?.startsWith("cubic-bezier");
            });
        } catch {
          return false;
        }
      }, { timeout: 15000, interval: 250, timeoutMsg: `Transition persistence mismatch: inserted=${inserted}` });
    };
    await checkTransition(true);
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true
      }));
    });
    await checkTransition(false);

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
