import { expect, test, type Page } from "@playwright/test";
import { EDITOR_COMMANDS, SHORTCUT_REGISTRY, type CommandId } from "../../src/core/shortcuts";

const palette = '[data-ui="command-palette"]';
const help = '[data-ui="shortcuts-dialog"]';

async function openEditor(page: Page) {
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("Commands");
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"] h1')).toHaveText("Commands");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function openPalette(page: Page) {
  await page.keyboard.press("Control+k");
  await expect(page.locator(`${palette} input`)).toBeFocused();
}

async function execute(page: Page, id: CommandId) {
  await openPalette(page);
  const command = page.locator(`[data-command="${id}"]`);
  await expect(command).toBeEnabled();
  await command.click();
  await expect(page.locator(palette)).toHaveCount(0);
}

test("#151 palette keyboard, disabled actions, MRU, modal isolation and export", async ({ page }) => {
  await openEditor(page);
  const blocked = await page.evaluate(() => {
    const dispatch = (options: KeyboardEventInit) => !window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true, ...options
    }));
    return [dispatch({ isComposing: true }), dispatch({ altKey: true }), dispatch({ shiftKey: true }), dispatch({})];
  });
  expect(blocked).toEqual([false, false, false, true]);
  await expect(page.locator(`${palette} input`)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(palette)).toHaveCount(0);
  await openPalette(page);
  const search = page.locator(`${palette} input`);
  await search.fill("split");
  const split = page.locator('[data-command="split"]');
  await expect(split).toHaveAttribute("aria-disabled", "true");
  await expect(split).toContainText("选择");
  await search.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("zoom");
  const rows = page.locator(`${palette} [role=option]`);
  await expect(rows).toHaveCount(3);
  await search.press("ArrowUp");
  await expect(rows.last()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(search).toHaveCount(0);
  await openPalette(page);
  await expect(page.locator(palette)).toContainText("最近使用");
  await search.fill("export");
  await search.press("Enter");
  await expect(page.locator("#export-file-name")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.locator("#export-file-name")).toBeVisible();
});

test("#151 question mark, categories, settings and focus restoration", async ({ page }) => {
  await openEditor(page);
  const text = page.locator('[data-ui="resources-header"] input[type=text]');
  await text.focus();
  await page.keyboard.press("?");
  await expect(text).toHaveValue("?");
  await expect(page.locator(help)).toHaveCount(0);
  await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(text).toBeFocused();
  await text.blur();
  await page.keyboard.press("?");
  await expect(page.locator(`${help} input`)).toBeFocused();
  await page.locator('[data-category="timeline"]').click();
  await page.locator(`${help} input`).fill("ripple");
  await expect(page.locator(`${help} [data-shortcut]`)).toHaveCount(1);
  await expect(page.locator(`${help} kbd`)).toHaveText(["Shift", "Delete", "Shift", "Backspace"]);
  await page.keyboard.press("Escape");
  await expect(page.locator(help)).toHaveCount(0);
  await execute(page, "shortcuts");
  await expect(page.locator(`${help} input`)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(help)).toHaveCount(0);
  await execute(page, "settings");
  await page.keyboard.press("Control+k");
  await expect(page.locator(palette)).toHaveCount(0);
  await page.locator('[data-ui="settings-page"]').getByRole("button", { name: "快捷键速查" }).click();
  await expect(page.locator(`${help} [data-shortcut="save"]`)).toContainText("保存");
});

test("#151 resource and project actions bridge to the existing pickers, dialogs, history and playback", async ({ page }) => {
  await openEditor(page);
  const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
  const rows = page.locator('[data-ui="resources-list"] .resource-item');
  await execute(page, "newText");
  await rows.first().hover();
  await rows.first().locator('button[aria-label="添加到新轨道"]').click();
  await expect(clips).toHaveCount(1);
  await execute(page, "duplicate");
  await expect(clips).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(clips).toHaveCount(1);
  await page.keyboard.press("Control+s");
  await expect(page.getByText("已自动保存")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.locator(".preview-play-button")).toHaveAttribute("title", "暂停");
  await execute(page, "play");
  await expect(page.locator(".preview-play-button")).toHaveAttribute("title", "播放");
  await page.locator('[data-ui="resources-tabs"] button[title="特效"]').click();
  await expect(page.locator('[data-ui="resources-header"]')).toHaveCount(0);
  for (const [id, accept] of [["importSvg", ".svg"], ["importAudio", "audio/*"], ["importSubtitle", ".srt,.lrc,.ass,.ssa"]] as const) {
    const picker = page.waitForEvent("filechooser");
    await execute(page, id);
    const chooser = await picker;
    expect(await chooser.element().getAttribute("accept")).toContain(accept);
    await chooser.setFiles([]);
  }
  await execute(page, "importBas");
  await expect(page.locator("#bas-import-source")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await execute(page, "bundle");
  await expect(page.getByRole("dialog")).toContainText("集中打包工程");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await execute(page, "projects");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.keyboard.press("?");
  await expect(page.locator(help)).toHaveCount(0);
});

test("#151 command availability, last five commands, work area, canvas and 3D", async ({ page }) => {
  await openEditor(page);
  const trigger = page.locator('[data-ui="open-command-palette"]');
  await trigger.click();
  await expect(page.locator(`${palette} input`)).toBeFocused();
  await expect(page.locator("[data-command]")).toHaveCount(EDITOR_COMMANDS.length);
  await expect(page.locator(palette)).not.toContainText("正在加载");
  await expect(page.locator('[data-command="areaLoop"]')).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator('[data-command="areaIn"]')).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator('[data-command="areaOut"]')).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Control+k");
  await expect(trigger).toBeFocused();
  await execute(page, "newPath");
  await execute(page, "newButton");
  await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(2);
  await execute(page, "snap");
  await expect(page.locator('[data-ui="timeline-snap-toggle"]')).toHaveAttribute("aria-pressed", "false");
  await execute(page, "marker");
  await expect(page.locator('[data-ui="timeline-marker-toggle"]')).toHaveAttribute("aria-pressed", "true");
  await execute(page, "guides");
  await expect(page.locator('[data-ui="preview-composition-guides"]')).toBeVisible();
  await execute(page, "checkerboard");
  await expect(page.locator("#danmaku")).toHaveClass(/checkerboard/);
  await execute(page, "scene");
  await openPalette(page);
  const firstFive = await page.locator("[data-command]").evaluateAll(items => items.slice(0, 5).map(el => el.getAttribute("data-command")));
  expect(firstFive).toEqual(["scene", "checkerboard", "guides", "marker", "snap"]);
  await expect(page.locator('[data-command="guides"]')).toContainText("退出 3D");
  await page.keyboard.press("Enter");
  await expect(page.locator(palette)).toHaveCount(0);
  await expect(page.locator('[data-ui="preview-composition-guides"]')).toBeVisible();
  const path = page.locator('[data-ui="resources-list"] .resource-item').first();
  await path.hover();
  await path.locator('button[aria-label="添加到新轨道"]').click();
  await execute(page, "areaIn");
  await page.keyboard.press("Shift+ArrowRight");
  await execute(page, "areaOut");
  await execute(page, "areaLoop");
  await expect(page.locator('[data-ui="preview-loop-toggle"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-ui="timeline-work-area"]')).toHaveAttribute("data-loop-active", "true");
  await execute(page, "areaClear");
  await expect(page.locator('[data-ui="timeline-work-area"]')).toHaveCount(0);
  await execute(page, "loop");
  await expect(page.locator('[data-ui="preview-loop-toggle"]')).toHaveAttribute("aria-pressed", "false");
});

test("#151 track creation, zoom and editor toggles use the current panels", async ({ page }) => {
  // At 1440 × 900 the default fit scale can already be within 1% of 100%.
  await page.setViewportSize({ width: 1280, height: 760 });
  await openEditor(page);
  const tracks = page.locator('[data-track-header-id]');
  const previous = await tracks.count();
  await execute(page, "newTrack");
  await expect(tracks).toHaveCount(previous + 1);
  await execute(page, "trackCamera");
  await expect(page.locator('[data-clip-kind="camera"]')).toHaveCount(1);
  await execute(page, "cameraPreview");
  await expect(page.locator('[data-ui="toggle-camera-view"]')).toHaveAttribute("aria-pressed", "false");
  const zoom = page.locator('[data-ui="preview-panel"] [title="点击适配窗口"]');
  await execute(page, "resetZoom");
  await expect(zoom).toHaveText("100%");
  await execute(page, "fitCanvas");
  await expect(zoom).toHaveText("适应");
  const timelineZoom = page.locator('[data-ui="timeline-zoom-label"]');
  const oldZoom = await timelineZoom.innerText();
  await execute(page, "fitTimeline");
  await expect(timelineZoom).not.toHaveText(oldZoom);
  for (const id of ["autoKeyframe", "follow", "smartGuides"] as const) await execute(page, id);
  await openPalette(page);
  for (const id of ["autoKeyframe", "follow", "smartGuides"]) {
    await expect(page.locator(`[data-command="${id}"]`)).toContainText("已关闭");
  }
  await page.locator('[data-command="save"]').click();
  await expect(page.getByText("已自动保存")).toBeVisible();
});

test("#151 clip actions respect track locks and route to the current selection", async ({ page }) => {
  await openEditor(page);
  await execute(page, "newText");
  const row = page.locator('[data-ui="resources-list"] .resource-item').first();
  await row.hover();
  await row.locator('button[aria-label="添加到新轨道"]').click();
  const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
  const lock = page.locator('[data-track-header-id] [data-ui="track-lock-toggle"]').last();
  await lock.click();
  await openPalette(page);
  for (const id of ["group", "clipCamera", "trackCamera", "duplicate", "ripple", "trimStart", "trimEnd", "split"]) {
    await expect(page.locator(`[data-command="${id}"]`)).toHaveAttribute("aria-disabled", "true");
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(palette)).toHaveCount(0);
  await lock.click();
  await clips.first().click();
  await execute(page, "clipCamera");
  await expect(page.locator('[data-clip-kind="camera"]')).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(clips).toHaveCount(1);
  await clips.first().click();
  await execute(page, "trackCamera");
  await expect(page.locator('[data-clip-kind="camera"]')).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(clips).toHaveCount(1);
  await execute(page, "selectAll");
  await execute(page, "group");
  await expect(page.locator('[data-clip-kind="group"]')).toHaveCount(1);
  await execute(page, "ungroup");
  await expect(page.locator('[data-clip-kind="resource"]')).toHaveCount(1);
  await clips.first().click();
  await page.keyboard.press("Shift+ArrowRight");
  const before = (await clips.first().boundingBox())!;
  for (const id of ["trimStart", "trimEnd"] as const) {
    await execute(page, id);
    await expect.poll(async () => (await clips.first().boundingBox())!.width).toBeLessThan(before.width);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await clips.first().boundingBox())!.width).toBe(before.width);
    await clips.first().click();
  }
  await execute(page, "split");
  await expect(clips).toHaveCount(2);
  await page.keyboard.press("?");
  await page.locator('[data-category="project"]').click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Escape");
  await expect(page.locator(help)).toHaveCount(0);
  await expect(clips).toHaveCount(2);
  await execute(page, "selectAll");
  await execute(page, "ripple");
  await expect(clips).toHaveCount(0);
});

test("#151 languages, both themes and macOS legends at a narrow width", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  await openEditor(page);
  for (const locale of ["zh-CN", "en", "ja"]) {
    if (locale !== "zh-CN") {
      await page.evaluate(lang => localStorage.setItem("bas-locale", lang), locale);
      await page.reload();
      await page.locator("article", { hasText: "Commands" }).first().click();
    }
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator('[data-ui="open-command-palette"]')).toBeEnabled();
    const colors = new Set<string>();
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press("Meta+k");
      await expect(page.locator(`${palette} input`)).toBeFocused();
      await expect(page.locator(palette)).not.toContainText("commands.");
      const split = page.locator('[data-command="split"]');
      await expect(split.locator("kbd")).toHaveText(["⌘", "⇧", "D"]);
      colors.add(await page.locator(palette).evaluate(el => getComputedStyle(el).backgroundColor));
      await page.locator('[data-command="shortcuts"]').click();
      await expect(page.locator(`${help} input`)).toBeFocused();
      await expect(page.locator("[data-shortcut]")).toHaveCount(SHORTCUT_REGISTRY.length);
      await expect(page.locator(help)).not.toContainText("commands.");
      expect(await page.locator(help).evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.locator(help)).toHaveCount(0);
      await execute(page, "theme");
    }
    expect(colors.size).toBe(2);
  }
});
