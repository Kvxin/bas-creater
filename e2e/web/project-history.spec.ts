import { expect, test } from "@playwright/test";
import { createTestWavBuffer } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test("#142 编辑历史：五步回溯、跨步重做、键盘导航、三语与重新打开", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  const project = "历史面板与工程回溯";
  await installWebDirectoryPickerBridge(page, `history-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(project);
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  const header = page.locator('[data-ui="editor-shell"] [data-ui="title-bar"]');
  const undo = header.locator('[data-ui="history-undo"]');
  const redo = header.locator('[data-ui="history-redo"]');
  const trigger = header.locator('[data-ui="history-trigger"]');
  const panel = page.locator('[data-ui="history-panel"]');
  const rows = panel.locator("[data-history-index]");
  const current = panel.locator('[aria-current="step"]');
  await expect(header.locator("h1")).toHaveText(project);
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await expect(undo).toHaveAttribute("title", /(?:Ctrl|⌘)\+Z/);
  await expect(redo).toHaveAttribute("title", /(?:Ctrl\+Shift\+Z \/ Ctrl\+Y|⌘\+⇧\+Z)/);

  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const item = page.locator('[data-ui="resources-list"] .resource-item').first();
  await item.hover();
  await item.getByRole("button", { name: "添加到新轨道" }).click();
  const stage = page.locator("#danmaku");
  const clip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').first();
  await expect(clip).toBeVisible();
  await page.locator('[data-ui="preview-resolution-trigger"]').click();
  await page.getByRole("button", { name: /1920×1080/ }).click();
  await clip.click();
  await page.getByRole("tab", { name: "动画" }).click();
  await page.locator('[data-ui="animation-add-keyframe"]').click();
  await page.locator('[data-ui="resources-tabs"] button[aria-label="特效"]').click();
  await page.locator('[data-effect-plugin="core.fade-in"]').hover();
  await page.locator('[data-attach-effect="core.fade-in"]').click();
  const effect = page.locator("#properties-tab-effects [data-effect-instance]");
  await expect(effect).toHaveCount(1);
  await trigger.click();
  await expect(rows).toHaveCount(6);
  await expect(rows).toContainText(["初始状态", "素材", "添加片段", "1920 × 1080", "弹幕关键帧", "特效"]);
  await expect(panel).toContainText("5 / 5");
  await expect(current).toBeFocused();
  await expect(rows.locator("time")).toHaveText(Array.from({ length: 6 }, () => /^\d{2}:\d{2}:\d{2}$/));
  await pauseForVideo();

  await rows.nth(2).click();
  await expect(current).toHaveAttribute("data-history-index", "2");
  await expect(panel.locator('[data-future="true"]')).toHaveCount(3);
  await expect(rows.nth(3)).toHaveClass(/text-muted-foreground\/70/);
  await expect(stage).toHaveCSS("width", "800px");
  await expect(clip).toBeVisible();
  await expect(effect).toHaveCount(0);
  await pauseForVideo();
  await rows.nth(5).click();
  await expect(stage).toHaveCSS("width", "1920px");
  await expect(current).toHaveAttribute("data-history-index", "5");
  await expect(effect).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(4)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(current).toHaveAttribute("data-history-index", "4");
  await expect(effect).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(effect).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await undo.click();
  await expect(effect).toHaveCount(0);
  await redo.click();
  await expect(effect).toHaveCount(1);

  const settings = header.locator('[data-ui="editor-settings"]');
  for (const [lang, label] of [["en", "Edit effects"], ["ja", "エフェクトを編集"], ["zh-CN", "编辑特效"]] as const) {
    await settings.click();
    await page.locator("#settings-language").click();
    await page.locator(`[role="option"][data-value="${lang}"]`).click();
    await settings.click();
    await trigger.click();
    await expect(current).toContainText(label);
    await expect(rows).toHaveCount(6);
    await page.keyboard.press("Escape");
  }
  await header.getByRole("button", { name: "返回项目列表" }).click();
  await page.locator("article", { hasText: project }).first().click();
  await expect(stage).toHaveCSS("width", "1920px");
  await trigger.click();
  await expect(rows).toHaveCount(1);
  await expect(current).toContainText("初始状态");
  await holdEndFrame();
  expect(errors).toEqual([]);
});

test("#142 狭窄标题栏保留工程名、历史与导出入口，长列表自动聚焦当前项", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("bas-locale", "ja"));
  await page.goto("./?sandbox=1");
  const header = page.locator('[data-ui="editor-shell"] [data-ui="title-bar"]');
  const trigger = header.locator('[data-ui="history-trigger"]');
  await expect(trigger).toBeVisible();
  for (const width of [360, 480, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    const title = await header.locator("h1").boundingBox();
    const history = await trigger.boundingBox();
    const actions = await header.locator(":scope > div").last().boundingBox();
    expect(title!.width).toBeGreaterThan(40);
    expect(history!.x + history!.width).toBeLessThanOrEqual(actions!.x);
    expect(actions!.x + actions!.width).toBeLessThanOrEqual(width);
    await expect(header.getByRole("button", { name: "書き出し", exact: true })).toBeVisible();
  }
  const lock = page.locator('[data-ui="track-lock-toggle"]').first();
  for (let i = 0; i < 14; i++) await lock.click();
  await trigger.click();
  const current = page.locator('[data-history-index][aria-current="step"]');
  await expect(current).toHaveAttribute("data-history-index", "14");
  await expect(current).toBeInViewport();
  await expect(current).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(current).toHaveAttribute("data-history-index", "0");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(current).toHaveAttribute("data-history-index", "14");
});

test("#142 回溯到素材箱创建前，清理失效选择并允许在根目录另起分支", async ({ page }) => {
  await page.goto("./?sandbox=1");
  await page.getByRole("button", { name: "新建素材箱" }).click();
  await page.locator("#resource-bin-name").fill("片头");
  await page.locator("#resource-bin-name").press("Enter");
  const bin = page.getByRole("combobox", { name: "素材箱", exact: true });
  await bin.click();
  await page.getByRole("option", { name: "片头" }).click();
  await page.getByRole("button", { name: "添加文本弹幕" }).click();
  const item = page.locator('[data-ui="resources-list"] .resource-item');
  await item.click();
  const move = page.getByRole("combobox", { name: "移动所选素材" });
  await expect(move).toBeVisible();
  await page.locator('[data-ui="history-trigger"]').click();
  await expect(page.locator('[data-history-index="1"]')).toContainText("编辑素材箱");
  await page.locator('[data-history-index="0"]').click();
  await page.keyboard.press("Escape");
  await expect(bin).toContainText("根目录");
  await expect(move).toHaveCount(0);
  await expect(page.locator('[data-ui="history-redo"]')).toBeEnabled();
  await page.getByRole("button", { name: "添加按钮弹幕" }).click();
  await expect(item).toBeVisible();
  await expect(page.locator('[data-ui="history-redo"]')).toBeDisabled();
});

test("#142 音频校验时锁定历史，读取失败保留工程，恢复访问后可再次跳转", async ({ page }) => {
  await installWebDirectoryPickerBridge(page, `history-audio-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("回溯含音频的工程");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await page.locator('[data-ui="resources-header"] input[accept*="audio/*"]').setInputFiles({
    name: "history.wav", mimeType: "audio/wav", buffer: createTestWavBuffer(1)
  });
  const audio = page.locator('[data-ui="resources-list"] .resource-item', { hasText: "history" });
  await audio.hover();
  await audio.getByRole("button", { name: "添加到新轨道" }).click();
  const clip = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]');
  await expect(clip).toHaveCount(1);
  // 仅在本次 OPFS 读取中模拟挂起和权限丢失；下次读取走原生实现。
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = async function () {
      if (!this.name.endsWith(".audio")) return original.call(this);
      FileSystemFileHandle.prototype.getFile = original;
      await new Promise(resolve => window.addEventListener("deny-audio", resolve, { once: true }));
      throw new DOMException("Test permission error", "NotAllowedError");
    };
  });
  const trigger = page.locator('[data-ui="history-trigger"]');
  const panel = page.locator('[data-ui="history-panel"]');
  const first = panel.locator('[data-history-index="0"]');
  await trigger.click();
  await expect(panel).toContainText("2 / 2");
  await first.click();
  await expect(panel).toHaveAttribute("aria-busy", "true");
  await expect(first).toBeDisabled();
  await expect(page.locator('[data-ui="history-undo"]')).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await page.evaluate(() => window.dispatchEvent(new Event("deny-audio")));
  await expect(page.locator('[data-ui="app-dialog"]')).toContainText("history.wav");
  await page.locator('[data-ui="app-dialog-confirm"]').click();
  await expect(clip).toHaveCount(1);
  await expect(audio).toBeVisible();
  if (await trigger.getAttribute("aria-expanded") === "false") await trigger.click();
  await expect(panel).toContainText("2 / 2");
  await first.click();
  await expect(panel).toContainText("0 / 2");
  await expect(clip).toHaveCount(0);
  await expect(audio).toHaveCount(0);
  await panel.locator('[data-history-index="2"]').click();
  await expect(panel).toContainText("2 / 2");
  await expect(clip).toHaveCount(1);
  await expect(audio).toBeVisible();
});
