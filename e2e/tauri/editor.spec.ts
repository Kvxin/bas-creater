import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildSeededProjectData, readDiskProjectSnapshot } from "../shared/fixtures";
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

const editedText = "Hello Tauri E2E Saved";
const clipSelector = '[data-ui="timeline-tracks"] [data-clip-id="e2e_clip_1"]';
const hasEditedText = (snapshot: ReturnType<typeof readDiskProjectSnapshot>) => snapshot.assets.some(
  asset => asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText
);

async function openSeed(state: DesktopE2EState) {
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
}

// A project edit can leave behind new tracks, selection, history, media and open dialogs.
// Reload the isolated WebView before replacing the temporary disk project for the next case.
async function openCleanProject() {
  const state = loadDesktopState();
  await browser.refresh();
  await waitForVisible('[data-ui="projects-shell"]', 20_000);
  const project = buildSeededProjectData({
    id: state.projectId, name: state.projectName, danmuContent: editedText
  });
  fs.writeFileSync(state.projectFilePath, JSON.stringify(project));
  await openSeed(state);
  await waitForVisible(clipSelector);
  await (await $(clipSelector)).click();
  await browser.execute(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "u", code: "KeyU", bubbles: true, cancelable: true }));
  });
  await waitForVisible('[data-timeline-channel="opacity"]');
  // U expands the track. Compare subsequent undo operations with the editor's
  // saved project, including the expanded track and resolved timeline defaults.
  await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", {
    key: "s", code: "KeyS", ctrlKey: true, cancelable: true
  })));
  await browser.waitUntil(() => {
    const snapshot = readDiskProjectSnapshot(state.projectFilePath);
    return snapshot.tracks[0]?.expanded === true && snapshot.timeline?.fps === 30;
  }, { interval: 100, timeoutMsg: "Expected the expanded seed track to be saved" });
  await pauseForVideo();
  return state;
}

describe("DanmakuCut Tauri Desktop E2E", () => {
  it("opens seeded project, edits danmaku, saves to disk .basproj, and checks history, monitoring and playback", async () => {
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

    await openSeed(state);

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

    // #156: the desktop seed contains an external WAV. Check its loaded URL and the local selection.
    const audioCell = '[data-ui="resources-list"] .resource-item td:first-child:has([title*="tones.wav"])';
    await waitForVisible(audioCell);
    await (await $(audioCell)).click();
    await waitForVisible('.resource-item[aria-selected="true"] [title*="tones.wav"]');
    const listenButton = `${audioCell} [data-ui="resource-thumbnail"] button`;
    await browser.execute((selector: string) => document.querySelector<HTMLButtonElement>(selector)?.focus(), listenButton);
    await waitForVisible(listenButton);
    await (await $(listenButton)).click();
    await browser.waitUntil(() => browser.execute(() => {
      const player = document.querySelector<HTMLAudioElement>('[data-ui="resources-list"] audio');
      return player?.src.startsWith("blob:") && !player.paused && player.currentTime > 0;
    }), { timeout: 5000, interval: 50, timeoutMsg: "WAV audition did not start" });
    await (await $(listenButton)).click();
    await browser.waitUntil(() => browser.execute(() => document.querySelector<HTMLAudioElement>('[data-ui="resources-list"] audio')?.paused));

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
    await browser.waitUntil(() => browser.execute(() => !document.querySelector('[data-ui="monitor-popover"]')));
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
    const resourceCellSelector = '[data-ui="resources-list"] .resource-item td:first-child:has([title*="开场字幕"])';
    await waitForVisible(resourceCellSelector, 15_000);
    await pauseForVideo();
    const resourceCell = await $(resourceCellSelector);
    await resourceCell.click();

    console.log("[e2e-tauri] Step 3b: waiting for #properties-tab-identity textarea");
    await waitForVisible("#properties-tab-identity textarea", 10_000);
    await pauseForVideo();
    const contentArea = await $("#properties-tab-identity textarea");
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

    const beforeProfile = readDiskProjectSnapshot(state.projectFilePath);
    // #138：以刚刚确认落盘的快照为基准，检查导出体检前后的代码和工程数据。
    assert.ok(beforeProfile);
    await (await $('[data-ui="export-bas"]')).click();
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

    // 4c. 在原生 WebView 内确认预览倍速同时作用于延时与活动动画。
    await waitForVisible('[data-ui="preview-rate-trigger"]');
    await (await $(".preview-play-button")).click();
    await waitForVisible("#danmaku .bas-danmaku:not(.bas-danmaku-pause)");
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Comma", key: "<", shiftKey: true }));
    });
    await browser.waitUntil(() => browser.execute(() => {
      const stage = document.querySelector("#danmaku .bas-danmaku:not(.bas-danmaku-pause)");
      const animations = stage?.getAnimations({ subtree: true }) ?? [];
      return animations.length > 0 && animations.every(a => a.playbackRate === 0.75);
    }), { timeout: 5000, timeoutMsg: "Expected BAS animations running at 0.75×" });
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Period", key: ">", shiftKey: true }));
      document.querySelector<HTMLButtonElement>(".preview-play-button")!.click();
    });
    assert.equal(await (await $('[data-ui="preview-rate-trigger"]')).getText(), "1×");
    await holdEndFrame();
  });

  it("#148 persists a numeric expression and fine steps in the inspector", async () => {
    const state = await openCleanProject();
    await (await $('[data-ui="resources-list"] .resource-item td:first-child')).click();
    await (await $('[aria-controls="properties-tab-identity"]')).click();
    await waitForVisible("#properties-tab-identity textarea");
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
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, cancelable: true }));
    });
    await browser.waitUntil(() => readDiskProjectSnapshot(state.projectFilePath).assets.some(asset =>
      asset.type === "text" && asset.danmu.type === "text" && asset.danmu.content === editedText && asset.danmu.x === "37.5%"
    ));
    await holdEndFrame();
  });

  it("#115 draws and undoes a pen path", async () => {
    const state = await openCleanProject();
    // 4c. 在已有片段上方绘制开放路径；检查 BAS 实际渲染与工程落盘，并单步撤销（#115）。
    console.log("[e2e-tauri] drawing, saving and undoing a pen path");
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
    await holdEndFrame();
  });

  it("#129 drops an SVG with symbol instances", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#130 imports animated ASS and undoes it", async () => {
    const state = await openCleanProject();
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
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const restored = await waitForTracks(beforeImport.tracks.length);
    assert.deepEqual(restored.assets, beforeImport.assets);
    assert.deepEqual(restored.tracks, beforeImport.tracks);
    await holdEndFrame();
  });

  it("#126 follows a vector path", async () => {
    const state = await openCleanProject();
    console.log("[e2e-tauri] follow-path preview, disk keyframes and undo (#126)");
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
        if (clip?.kind !== "resource" || project.version !== before.version || !hasEditedText(project)) return false;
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
    await holdEndFrame();
  });

  it("#134 toggles group context", async () => {
    await openCleanProject();
    // 成组后在另一条根轨复用素材。上下文应出现两个 BAS 实例，编辑层只留组内一个。
    console.log("[e2e-tauri] toggling group context with an overlapping root layer");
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
    await holdEndFrame();
  });

  it("#147 compensates text anchor changes", async () => {
    const state = await openCleanProject();
    // 4c. 对实例做原位锚点变更，核实真实 BAS 盒与磁盘快照中的共享素材。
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
        Number.parseFloat(String(clip.overrides.x)) > 50 && Number.parseFloat(String(clip.overrides.y)) > 40 &&
        !clip.keyframes?.length && text?.type === "text" && text.danmu.type === "text" &&
        text.danmu.content === editedText && !text.danmu.anchorX && !text.danmu.anchorY;
    }, { timeout: 15_000, timeoutMsg: "Expected only the clip to persist the anchor and compensated position" });
    assert.deepEqual(readDiskProjectSnapshot(state.projectFilePath).assets, beforeAssets);
    await holdEndFrame();
  });

  it("#175 toggles onion skins", async () => {
    const state = await openCleanProject();
    // #175：真实 WebView 在片头只叠加暖色后帧，关闭后释放画布，工程文件不变。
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
    await holdEndFrame();
  });

  it("#210 detects reference video cuts", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#151 dispatches commands with keyboard focus", async () => {
    await openCleanProject();
    // #151: verify interception, focus and keyboard dispatch inside the desktop WebView.
    console.log("[e2e-tauri] command palette interception, focus and theme");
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
    await holdEndFrame();
  });

  it("#189 sets track height and saves a clip label", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#181 creates a spotlight", async () => {
    const state = await openCleanProject();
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
    await waitForVisible("#danmaku .bas-danmaku-item-path");
    const spotlight = await browser.execute(() => {
      const stage = document.querySelector("#danmaku")!;
      const svg = stage.querySelector(".bas-danmaku-item-path svg")!;
      const box = svg.getBoundingClientRect();
      const canvas = stage.getBoundingClientRect();
      return { width: box.width / canvas.width, height: box.height / canvas.height,
        d: svg.querySelector("path")!.getAttribute("d"), count: stage.querySelectorAll(".bas-danmaku-item-path").length };
    });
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
    await holdEndFrame();
  });

  it("#131 simplifies a compound path", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#203 exports template instances", async () => {
    await openCleanProject();
    // #203: 复刻到同一轨道，检查真实桌面解析通过后可导出的模板实例。
    await browser.execute(() => {
      for (let i = 0; i < 3; i++) {
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "d", code: "KeyD", ctrlKey: true, bubbles: true, cancelable: true
        }));
      }
    });
    await (await $('[data-ui="export-bas"]')).click();
    const templateSwitch = '[data-ui="bas-export-dedupe-templates"]';
    const preview = '[data-ui="bas-export-preview"]';
    await waitForVisible(preview);
    assert.equal(await (await $(templateSwitch)).getAttribute("aria-checked"), "false");
    const plain = await (await $(preview)).getValue();
    assert.equal(plain.match(/^def text /gm)?.length, 4);
    await (await $(templateSwitch)).click();
    await waitForVisible('[data-ui="bas-export-copy"]:not(:disabled)');
    const templated = await (await $(preview)).getValue();
    assert.match(templated, /^def text tpl_0\(/);
    assert.equal(templated.match(/^let /gm)?.length, 4);
    assert.ok(templated.includes(editedText) && templated.length < plain.length);
    await pauseForVideo();
    await (await $('[data-ui="bas-export-dialog"] [data-slot="dialog-close"]')).click();
    await browser.waitUntil(async () => browser.execute(() => !document.querySelector('[data-ui="bas-export-dialog"]')));
    await holdEndFrame();
  });

  it("#168 imports XML and undoes it", async () => {
    const state = await openCleanProject();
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
    await browser.waitUntil(() => {
      const snapshot = readDiskProjectSnapshot(state.projectFilePath);
      return snapshot.assets.length === 3 && snapshot.tracks.some(track => track.clips.some(clip =>
        clip.kind === "group" && clip.name === "desktop" && clip.tracks.some(child =>
          child.clips.some(item => item.kind === "resource" && item.startTime === 1234.5))));
    }, { timeout: 15_000, timeoutMsg: "Expected mixed XML group and exact BAS offset on disk" });
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await browser.waitUntil(() => {
      const snapshot = readDiskProjectSnapshot(state.projectFilePath);
      return snapshot.tracks.length === 1 && snapshot.assets.length === 1 && hasEditedText(snapshot);
    }, { timeout: 15_000, timeoutMsg: "One undo should remove only the XML import" });
    await holdEndFrame();
  });

  it("#211 nudges in canvas and timeline", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#208 draws with native pointer capture", async () => {
    const state = await openCleanProject();
    // #208: use the native WebDriver pointer so setPointerCapture runs with a live pointer ID.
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
    await holdEndFrame();
  });

  it("#162 traces a raster image", async () => {
    const state = await openCleanProject();
    // #162: 桌面工程的图片拖入应先于原生音频路径拦截，选图、粘贴复用同一离线转换流程。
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
    await waitForVisible('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
    await browser.waitUntil(() => {
      const project = readDiskProjectSnapshot(state.projectFilePath);
      return project.assets.filter(asset => asset.type === "path").length === 2;
    }, { timeoutMsg: "Expected two raster layers saved on disk" });
    await browser.execute(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true }));
    });
    await browser.waitUntil(() => browser.execute(() =>
      !document.querySelector('[data-clip-kind="group"]') &&
      document.querySelectorAll('[data-ui="resources-list"] .resource-item').length === 1
    ), { timeoutMsg: "Expected one undo to remove both paths and group" });
    await holdEndFrame();
  });

  it("#198 inserts and undoes a screen transition", async () => {
    const state = await openCleanProject();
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
    await holdEndFrame();
  });

  it("#184 toggles panels, changes language and checks new project preferences", async () => {
    const state = await openCleanProject();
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
  });

  it("#156 browses nested bins, searches text and saves a move without changing clip references", async () => {
    const state = loadDesktopState();
    await browser.refresh();
    await waitForVisible('[data-ui="projects-shell"]');
    const project = buildSeededProjectData({ id: state.projectId, name: state.projectName, danmuContent: "Find this caption" });
    project.bins.push({ id: "op", parentId: null, name: "OP" }, { id: "line", parentId: "op", name: "Lyrics" });
    project.assets[0]!.binId = "line";
    fs.writeFileSync(state.projectFilePath, JSON.stringify(project));
    await openSeed(state);
    const box = '[data-ui="resources-header"] input[type="text"]';
    await waitForVisible('[data-bin-id="op"]');
    await (await $(box)).setValue("caption");
    const pathButton = '.resource-item button[title="OP / Lyrics"]';
    await waitForVisible(pathButton);
    await (await $(pathButton)).click();
    await waitForVisible('nav button[title="Lyrics"]');
    assert.equal(await (await $(box)).getValue(), "");
    const thumbnail = '.resource-item [data-ui="resource-thumbnail"] span';
    assert.equal(await browser.execute((sel: string) => document.querySelector(sel)?.textContent, thumbnail), "Find this caption");
    await browser.execute(() => {
      const transfer = new DataTransfer();
      const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      const item = document.querySelector(".resource-item")!;
      const op = document.querySelector('nav button[title="OP"]')!;
      fire(item, "dragstart");
      fire(op, "dragover");
      fire(op, "drop");
      fire(item, "dragend");
    });
    const checkSavedBin = async (binId: string) => {
      await browser.waitUntil(() => readDiskProjectSnapshot(state.projectFilePath).assets[0]?.binId === binId);
      const clip = readDiskProjectSnapshot(state.projectFilePath).tracks[0]?.clips[0];
      assert.ok(clip?.kind === "resource");
      assert.equal(clip.resourceId, project.assets[0]!.id);
    };
    await checkSavedBin("op");
    await (await $('nav button[title="OP"]')).click();
    await waitForVisible(thumbnail);
    await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", {
      code: "KeyZ", key: "z", ctrlKey: true, cancelable: true
    })));
    await checkSavedBin("line");
    await waitForVisible('[data-bin-id="line"]');
    await waitForVisible(clipSelector);
    await holdEndFrame();
  });
});
