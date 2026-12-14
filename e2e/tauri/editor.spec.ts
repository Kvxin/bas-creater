import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readDiskProjectSnapshot } from "../shared/fixtures";
import type { DesktopE2EState } from "./helpers/desktopEnv";

const rootDir = path.resolve(import.meta.dirname, "../..");
const stateFilePath = path.join(rootDir, "test-results", "tauri", ".session-state.json");

function loadDesktopState(): DesktopE2EState {
  assert.ok(fs.existsSync(stateFilePath), `Missing desktop E2E state file: ${stateFilePath}`);
  return JSON.parse(fs.readFileSync(stateFilePath, "utf8")) as DesktopE2EState;
}

describe("DanmakuCut Tauri Desktop E2E", () => {
  it("opens seeded project, edits danmaku, saves to disk .basproj, and toggles settings", async () => {
    const state = loadDesktopState();

    // 1. 确认进入桌面版项目列表页与桌面标题栏
    const projectsShell = await $('[data-ui="projects-shell"]');
    await projectsShell.waitForDisplayed({ timeout: 20_000 });
    const titleBar = await $('[data-ui="title-bar"]');
    await titleBar.waitForDisplayed({ timeout: 10_000 });

    // 2. 点击预置项目卡片进入编辑器（零侵入跳过系统原生对话框）
    const projectCard = await $(`article*=${state.projectName}`);
    await projectCard.waitForDisplayed({ timeout: 15_000 });
    await projectCard.click();

    const editorShell = await $('[data-ui="editor-shell"]');
    await editorShell.waitForDisplayed({ timeout: 20_000 });
    const headerTitle = await editorShell.$("h1");
    assert.equal((await headerTitle.getText()).trim(), state.projectName);

    // 3. 选中预置文本弹幕并在右侧属性面板修改内容
    const resourceItem = await $('[data-ui="resources-list"] .resource-item');
    await resourceItem.waitForDisplayed({ timeout: 15_000 });
    await resourceItem.click();

    const contentArea = await $("#properties-tab-identity textarea");
    await contentArea.waitForDisplayed({ timeout: 10_000 });
    const editedText = "Hello Tauri E2E Saved";
    await contentArea.setValue(editedText);
    await headerTitle.click();

    // 4. 触发保存并等待真实磁盘 `.basproj` 落盘包含新内容
    await browser.keys(["Control", "s"]);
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

    // 5. 打开设置页切换语言为 en，校验 <html lang="en">，再切回 zh-CN
    const settingsBtn = await editorShell.$('button[aria-label="设置"], button[aria-label="Settings"]');
    await settingsBtn.waitForDisplayed({ timeout: 10_000 });
    await settingsBtn.click();

    const settingsPage = await $('[data-ui="settings-page"]');
    await settingsPage.waitForDisplayed({ timeout: 10_000 });
    const langSelect = await $("#settings-language");
    await langSelect.selectByAttribute("value", "en");
    await browser.waitUntil(async () => (await $("html").getAttribute("lang")) === "en", { timeout: 10_000 });

    await langSelect.selectByAttribute("value", "zh-CN");
    await browser.waitUntil(async () => (await $("html").getAttribute("lang")) === "zh-CN", { timeout: 10_000 });
  });
});
