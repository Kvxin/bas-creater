import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readDiskProjectSnapshot } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { buildShotVideo, encodeShotColors } from "../shared/shotVideo";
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
    const hasEditedText = (snapshot: ReturnType<typeof readDiskProjectSnapshot>) =>
      snapshot.assets.some(asset =>
        asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText
      );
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

    // #130 桌面项目拖入 ASS 后，直接核对磁盘中的两条新轨、共享资源和关键帧，再单步撤销。
    const beforeImport = readDiskProjectSnapshot(state.projectFilePath);
    const subtitle = fs.readFileSync(path.join(rootDir, "tests/fixtures/subtitles/dynamic.ass"), "utf8");
    await browser.execute((body: string) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([body], "dynamic.ass", { type: "text/plain" }));
      document.querySelector('[data-ui="resources-panel"]')!.dispatchEvent(
        new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true })
      );
    }, subtitle);
    await waitForVisible('[data-ui="subtitle-path-count"]');
    await waitForVisible('[data-ui="subtitle-animation-count"]');
    await pauseForVideo();
    await (await $('[data-ui="subtitle-import-confirm"]')).click();
    const waitForTracks = async (count: number) => {
      await browser.waitUntil(() => {
        try {
          return readDiskProjectSnapshot(state.projectFilePath).tracks.length === count;
        } catch {
          return false;
        }
      }, { timeout: 15_000, interval: 300, timeoutMsg: `Expected ${count} saved tracks` });
      return readDiskProjectSnapshot(state.projectFilePath);
    };
    const imported = await waitForTracks(beforeImport.tracks.length + 2);
    assert.equal(imported.assets.length, beforeImport.assets.length + 2);
    const drawing = imported.assets.find(asset => asset.type === "path");
    assert.ok(drawing && drawing.type === "path" && drawing.danmu.type === "path");
    assert.equal(drawing.danmu.viewBox, "-1 -1 162 82");
    const clips = imported.tracks.slice(beforeImport.tracks.length).flatMap(track => track.clips);
    assert.equal(clips.length, 4);
    const panel = clips.find(clip => clip.kind === "resource" && clip.resourceId === drawing.id);
    assert.ok(panel?.kind === "resource");
    assert.deepEqual(panel.keyframes?.map(frame => frame.timeMs), [1000, 3000, 4000]);
    assert.equal(panel.keyframes?.[0]?.properties.x, "27.375%");
    const rotated = clips.find(clip => clip.name === "Turn");
    assert.ok(rotated?.kind === "resource");
    assert.match(rotated.keyframes?.[0]?.easing ?? "", /^cubic-bezier/);
    const undoImport = async () => {
      await browser.execute(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true }));
      });
      const restored = await waitForTracks(beforeImport.tracks.length);
      assert.deepEqual(restored.assets, beforeImport.assets);
      assert.deepEqual(restored.tracks, beforeImport.tracks);
      assert.ok(hasEditedText(restored));
    };
    await undoImport();

    // #168：桌面工程的原生音频路径限制不能误拦 XML。验证混合条目落盘及一次撤销。
    await waitForVisible('[data-ui="import-xml-btn"]');
    await browser.execute(() => {
      const transfer = new DataTransfer();
      const xml = `<i><d p="0,7,25,0">[0.25,0.5,"1-0",2,"Desktop XML"]</d>
        <d p="1.2345,9,25,0">def text x { content = &quot;Desktop BAS&quot; }</d></i>`;
      transfer.items.add(new File([xml], "desktop.XML", { type: "application/xml" }));
      document.querySelector('[data-ui="resources-panel"]')!.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer })
      );
    });
    await waitForVisible('[data-ui="xml-summary"]');
    await pauseForVideo();
    await (await $('[data-ui="xml-import-confirm"]')).click();
    await waitForVisible('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
    const importedXml = await waitForTracks(beforeImport.tracks.length + 1);
    assert.equal(importedXml.assets.length, beforeImport.assets.length + 2);
    assert.ok(importedXml.tracks.some(track => track.clips.some(clip =>
      clip.kind === "group" && clip.name === "desktop" && clip.tracks.some(child =>
        child.clips.some(item => item.kind === "resource" && item.startTime === 1234.5)))));
    await undoImport();

    // #210：两端检查无视频提示；在支持 Canvas WebP 编码的 WebView2 上生成确定帧率的本地 VP8 样本。
    await (await $('[data-ui="timeline-marker-list-trigger"]')).click();
    await waitForVisible('[data-ui="timeline-detect-shots"]');
    await (await $('[data-ui="timeline-detect-shots"]')).click();
    await waitForVisible('[data-ui="shot-dialog"] p');
    assert.match(await (await $('[data-ui="shot-dialog"] p')).getText(), /请先|Load a local video|先に/);
    await (await $('[data-ui="shot-dialog"] [data-slot="dialog-close"]')).click();
    if (process.platform === "win32") {
      const webm = buildShotVideo(await browser.execute(encodeShotColors));
      await (await $('[data-ui="toggle-reference-popover"]')).click();
      await browser.execute((base64: string) => {
        const input = document.querySelector<HTMLInputElement>('[data-ui="preview-reference-file-input"]')!;
        const transfer = new DataTransfer();
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        transfer.items.add(new File([bytes], "shots.webm", { type: "video/webm" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change"));
      }, webm.toString("base64"));
      await waitForVisible('[data-ui="reference-detect-shots"]');
      await (await $('[data-ui="reference-detect-shots"]')).click();
      await waitForVisible('[data-ui="shot-start"]');
      await (await $('[data-ui="shot-start"]')).click();
      await waitForVisible('[data-ui="shot-row"]');
      assert.deepEqual(await browser.execute(() =>
        Array.from(document.querySelectorAll('[data-ui="shot-row"]'), row => row.getAttribute("data-time"))
      ), ["1000", "2033.3", "3000"]);
      await (await $('[data-ui="shot-apply"]')).click();
      await browser.waitUntil(() => readDiskProjectSnapshot(state.projectFilePath).timeline?.markers?.length === 3);
      const saved = readDiskProjectSnapshot(state.projectFilePath);
      assert.equal(saved.version, 7);
      assert.ok(hasEditedText(saved), "Writing cuts must preserve the edited danmaku");
      assert.deepEqual(saved.timeline?.markers?.map(m => [m.label, m.timeMs]), [
        ["cut", 1000], ["cut", 2033.3], ["cut", 3000]
      ]);
    }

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
