import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { normalizeProjectData } from "../../src/core/projectSchema";

const ui = (page: Page, name: string) => page.locator(`[data-ui="${name}"]`);
const choose = async (page: Page, name: string, value: string) => {
  await ui(page, name).click();
  await page.locator(`[role="option"][data-value="${value}"]`).click();
};

async function expectFit(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const stage = document.querySelector("#danmaku")!.getBoundingClientRect();
    const view = document.querySelector(".preview-viewport")!.getBoundingClientRect();
    return stage.width > 0 && stage.height > 0 && stage.width <= view.width && stage.height <= view.height &&
      Math.abs(stage.x + stage.width / 2 - view.x - view.width / 2) < 1 &&
      Math.abs(stage.y + stage.height / 2 - view.y - view.height / 2) < 1;
  })).toBe(true);
}

test("#184 resizes without selecting text, persists panel sizes and resets one axis at a time", async ({ page }) => {
  await page.goto("./?sandbox=1");
  const handles = page.locator(".panel-resizer");
  await expect(handles.first()).toBeVisible();
  for (const [index, dx, dy, size] of [[0, 40, 0, 340], [1, -32, 0, 312], [2, 0, -55, 335]] as const) {
    const handle = handles.nth(index);
    await handle.hover();
    const box = (await handle.boundingBox())!;
    await page.mouse.down();
    await expect(page.locator("body")).toHaveClass(/resizing/);
    const before = await page.evaluate(() => JSON.stringify(localStorage));
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
    await expect(page.locator("body")).toHaveCSS("cursor", index === 2 ? "row-resize" : "col-resize");
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
    await expect(handle).toHaveAttribute("aria-valuenow", String(size));
    expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
    await page.mouse.up();
    await expect(page.locator("body")).not.toHaveClass(/resizing/);
    await expectFit(page);
  }
  await page.reload();
  for (const [index, size] of [340, 312, 335].entries()) {
    const handle = handles.nth(index);
    await expect(handle).toHaveAttribute("aria-valuenow", String(size));
    await handle.dblclick();
    await expect(handle).toHaveAttribute("aria-valuenow", index === 0 ? "300" : "280");
  }
  await handles.first().press("ArrowRight");
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "316");
  const sizes = await handles.first().evaluate(handle => {
    const send = (type: string, x: number) => new MouseEvent(type, { bubbles: true, clientX: x });
    handle.dispatchEvent(send("mousedown", 325));
    for (let x = 326; x < 475; x++) window.dispatchEvent(send("mousemove", x));
    const before = handle.getAttribute("aria-valuenow");
    window.dispatchEvent(send("mouseup", 485));
    const saved = JSON.parse(localStorage.getItem("danmakucut-workspace-layout-v1")!);
    return [before, saved.leftWidth];
  });
  expect(sizes).toEqual(["316", 476]);
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "476");
  await handles.first().hover();
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.locator("body")).not.toHaveClass(/resizing/);
  await page.mouse.up();
  await page.reload();
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "476");
  await page.setViewportSize({ width: 850, height: 600 });
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "256");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "476");
  await handles.first().dispatchEvent("mousedown", { clientX: 490 });
  await page.evaluate(() => window.dispatchEvent(new MouseEvent("mousemove", { clientX: 500 })));
  await page.getByRole("button", { name: "返回项目列表" }).evaluate(button => (button as HTMLElement).click());
  await expect(ui(page, "projects-shell")).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/resizing/);
  await ui(page, "open-sandbox").click();
  await expect(handles.first()).toHaveAttribute("aria-valuenow", "486");
});

test("#184 edits creation preferences and prefills new projects", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(ui(page, "settings-page")).toBeVisible();
  await choose(page, "canvas-preset", "1080×1920");
  await choose(page, "fps-preset", "60");
  await page.locator("#default-duration").fill("7250");
  await choose(page, "font-size-unit", "percent");
  await page.reload();
  await page.getByRole("button", { name: "新建项目", exact: true }).first().click();
  await expect(ui(page, "canvas-preset")).toContainText("1080×1920");
  await expect(ui(page, "fps-preset")).toContainText("60 FPS");
  await page.locator("#project-name").fill("Portrait");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  await expect(ui(page, "preview-resolution-trigger")).toContainText("1080×1920");
  await expect(ui(page, "timebase-trigger")).toContainText("60 FPS");
  await expectFit(page);
  await ui(page, "resources-header").locator('button[title="添加按钮弹幕"]').click();
  const row = ui(page, "resources-list").locator(".resource-item").first();
  await row.hover();
  await row.getByRole("button", { name: "添加到新轨道" }).click();
  await expect(page.locator(".bas-danmaku-item-button")).toBeVisible();
  for (const panel of ["left", "bottom", "right", "bottom", "left", "right"]) {
    await ui(page, `panel-${panel}`).click();
    await expectFit(page);
    await expect(async () => {
      const button = (await page.locator("#danmaku .bas-danmaku-item-button").boundingBox())!;
      const selection = (await page.locator(".transform-selection-bounds").boundingBox())!;
      for (const key of ["x", "y", "width", "height"] as const) {
        expect(Math.abs(button[key] - selection[key])).toBeLessThan(2);
      }
    }).toPass({ timeout: 5000 });
  }
  await page.getByRole("button", { name: "返回项目列表" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("article").getByRole("button", { name: "导出 .basproj" }).click();
  const raw = JSON.parse(await readFile(await (await download).path(), "utf8"));
  expect(raw).not.toHaveProperty("layout");
  expect(raw).not.toHaveProperty("creation");
  const saved = normalizeProjectData(raw);
  expect(saved.canvas).toEqual({ width: 1080, height: 1920 });
  expect(saved.timeline.fps).toBe(60);
  expect(saved.danmus[0]).toMatchObject({ type: "button", fontSize: "2.3148%", durationMs: 7250 });
  expect(saved.tracks.flatMap(track => track.clips)[0]?.duration).toBe(7250);

  await page.getByRole("button", { name: "新建项目", exact: true }).first().click();
  await page.locator("#project-name").fill("Custom");
  await choose(page, "canvas-preset", "custom");
  await ui(page, "canvas-width").fill("1456");
  await ui(page, "canvas-height").fill("688");
  await choose(page, "fps-preset", "custom");
  await ui(page, "custom-fps").fill("23.976");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  await expect(ui(page, "preview-resolution-trigger")).toContainText("1456×688");
  await expect(ui(page, "timebase-trigger")).toContainText("23.976 FPS");
  await ui(page, "editor-settings").click();
  await expect(ui(page, "canvas-preset")).toContainText("1080×1920");
  await expect(ui(page, "fps-preset")).toContainText("60 FPS");
  await choose(page, "canvas-preset", "1080×1080");
  await choose(page, "fps-preset", "25");
  await ui(page, "editor-settings").click();
  await expect(ui(page, "preview-resolution-trigger")).toContainText("1456×688");
  await page.reload();
  await page.getByRole("article").getByText("Portrait").click();
  await expect(ui(page, "preview-resolution-trigger")).toContainText("1080×1920");
  await expect(ui(page, "timebase-trigger")).toContainText("60 FPS");
});

test("#184 expands and restores the timeline and both sidebars; ignores forms, dialogs and settings", async ({ page }) => {
  await page.goto("./?sandbox=1");
  const left = ui(page, "panel-left");
  const right = ui(page, "panel-right");
  const bottom = ui(page, "panel-bottom");
  const handles = page.locator(".panel-resizer");
  await left.click();
  await expect(ui(page, "resources-panel")).toBeHidden();
  await right.click();
  await expect(handles.nth(1)).toBeHidden();
  await bottom.click();
  await expect(handles.last()).toHaveAttribute("aria-valuenow", "648");
  await expectFit(page);
  await page.reload();
  await expect(left).toHaveAttribute("aria-pressed", "false");
  await expect(right).toHaveAttribute("aria-pressed", "false");
  await expect(bottom).toHaveAttribute("aria-pressed", "true");
  await handles.last().press("ArrowDown");
  await expect(handles.last()).toHaveAttribute("aria-valuenow", "632");
  await page.keyboard.press("Control+j");
  await expect(handles.last()).toHaveAttribute("aria-valuenow", "280");
  await page.keyboard.press("Control+Shift+b");
  await expect(ui(page, "resources-panel")).toBeVisible();
  await expect(handles.nth(1)).toBeVisible();
  await page.keyboard.press("Control+Alt+b");
  await expect(handles.nth(1)).toBeHidden();
  await page.keyboard.press("Control+Shift+b");
  await expect(handles.first()).toBeHidden();
  await page.keyboard.press("Control+Shift+b");
  await expect(handles.first()).toBeVisible();
  await expect(handles.nth(1)).toBeHidden();
  await page.keyboard.press("Meta+b");
  await expect(handles.first()).toBeHidden();
  await page.keyboard.press("Meta+Shift+b");
  await expect(handles.first()).toBeVisible();
  await expect(handles.nth(1)).toBeVisible();
  await ui(page, "preview-timecode-edit").click();
  await ui(page, "preview-timecode-input").press("Control+b");
  await expect(handles.first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "导出", exact: true }).click();
  await ui(page, "bas-export-dialog").getByRole("button").last().focus();
  await page.keyboard.press("Control+j");
  await expect(bottom).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(ui(page, "bas-export-dialog")).toHaveCount(0);
  await page.keyboard.press("Meta+j");
  await expect(handles.last()).toHaveAttribute("aria-valuenow", "632");
  await page.keyboard.press("Control+Shift+b");
  await expect(handles.first()).toBeHidden();
  await expect(handles.nth(1)).toBeHidden();
  await ui(page, "editor-settings").click();
  await ui(page, "reset-layout").click();
  await page.keyboard.press("Control+b");
  await ui(page, "editor-settings").click();
  await expect(handles.first()).toBeVisible();
  await expect(handles.nth(1)).toBeVisible();
  await expect(handles.last()).toHaveAttribute("aria-valuenow", "280");
  await page.reload();
  await expect(bottom).toHaveAttribute("aria-pressed", "false");
  await expectFit(page);
});

test("#184 validates custom defaults, discards dialog overrides and honors preferences in both sandboxes", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await choose(page, "canvas-preset", "custom");
  await ui(page, "canvas-width").fill("980");
  await ui(page, "canvas-height").fill("535");
  await choose(page, "fps-preset", "custom");
  await ui(page, "custom-fps").fill("59.94");
  const duration = page.locator("#default-duration");
  for (const [draft, saved] of [["70000", "60000"], ["", "60000"], ["1", "500"]] as const) {
    await duration.fill(draft);
    await duration.blur();
    await expect(duration).toHaveValue(saved);
  }
  await page.reload();
  const create = page.getByRole("button", { name: "新建项目", exact: true }).first();
  await create.click();
  await choose(page, "canvas-preset", "1440×1080");
  await choose(page, "fps-preset", "24");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await create.click();
  await expect(ui(page, "canvas-width")).toHaveValue("980");
  await expect(ui(page, "canvas-height")).toHaveValue("535");
  await expect(ui(page, "custom-fps")).toHaveValue("59.94");
  await page.keyboard.press("Escape");
  await ui(page, "open-sandbox").click();
  for (const entry of ["button", "query"]) {
    if (entry === "query") await page.goto("./?sandbox=1");
    await expect(ui(page, "preview-resolution-trigger")).toContainText("980×535");
    await expect(ui(page, "timebase-trigger")).toContainText("59.94 FPS");
  }
});

test("#184 keeps a fitted stage and reachable preview controls in short and narrow windows", async ({ page }) => {
  await page.goto("./?sandbox=1");
  await ui(page, "panel-bottom").click();
  for (const [width, height] of [[1100, 680], [846, 540], [390, 450]] as const) {
    await page.setViewportSize({ width, height });
    await expectFit(page);
    const stage = (await page.locator("#danmaku").boundingBox())!;
    const tools = (await page.locator(".preview-view-tools").boundingBox())!;
    expect(stage.y).toBeGreaterThanOrEqual(tools.y + tools.height);
    await ui(page, "toggle-reference-popover").click();
    await expect(ui(page, "preview-reference-popover")).toBeInViewport({ ratio: 0.98, timeout: 2000 });
    await ui(page, "toggle-reference-popover").click();
    const edit = (await ui(page, "preview-timecode-edit").boundingBox())!;
    const transport = (await page.locator(".preview-transport").boundingBox())!;
    expect(edit.x + edit.width <= transport.x || edit.y >= transport.y + transport.height).toBe(true);
    await ui(page, "preview-resolution-trigger").click();
    const preset = page.getByRole("button", { name: /800×450/ }).last();
    await expect(preset).toBeInViewport({ ratio: 0.95, timeout: 2000 });
    await preset.click();
  }
  await ui(page, "panel-left").click();
  await expect(ui(page, "resources-panel")).toBeVisible();
  await ui(page, "resources-header").locator('button[title="添加文本弹幕"]').click();
  const row = ui(page, "resources-list").locator(".resource-item").first();
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport({ ratio: 0.95 });
  await row.hover();
  await row.getByRole("button", { name: "添加到新轨道" }).click();
  await ui(page, "panel-left").click();
  await expect(ui(page, "resources-panel")).toBeHidden();
  await expect(page.locator("#danmaku .bas-danmaku-item-text")).toBeVisible();
  await expectFit(page);
  const timeline = page.locator(".panel-resizer").last();
  const expanded = await timeline.getAttribute("aria-valuenow");
  await ui(page, "toggle-camera-scene").click();
  const addCamera = ui(page, "camera-scene").getByRole("button", { name: "在当前时间添加摄像机" });
  await expect(addCamera).toBeInViewport({ ratio: 0.98, timeout: 2500 });
  await addCamera.click();
  await expect(ui(page, "scene-camera")).toBeInViewport({ ratio: 0.98 });
  await ui(page, "toggle-camera-scene").click();
  await expect(timeline).toHaveAttribute("aria-valuenow", expanded!);
  await expectFit(page);
});
