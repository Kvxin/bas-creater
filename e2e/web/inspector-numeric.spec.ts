import { expect, test, type Locator, type Page } from "@playwright/test";
import { BASE_KEYFRAME_ID } from "../../src/core/keyframes";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test.beforeEach(async ({ page }) => {
  await installWebDirectoryPickerBridge(page, "numeric-inspector");
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("数值调节");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
  const row = page.locator(".resource-item").first();
  await row.hover();
  await row.getByRole("button", { name: "添加到新轨道" }).click();
  await page.getByRole("tab", { name: "变换" }).click();
  await expect(page.locator("#danmaku .bas-danmaku-item-text")).toBeVisible();
});

async function drag(page: Page, label: Locator, dx: number) {
  await label.scrollIntoViewIfNeeded();
  const box = (await label.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
}

const pose = (page: Page) => page.locator("#danmaku .bas-danmaku-item-text").evaluate(el => getComputedStyle(el).transform);

test("#148 拖动旋转和坐标实时改变预览，松手单步撤销，取消不写入", async ({ page }) => {
  const panel = page.locator("#properties-tab-transform");
  const start = await pose(page);
  const rotate = panel.getByText("旋转 Z", { exact: true });
  await drag(page, rotate, -36);
  await expect.poll(() => pose(page), { timeout: 3000 }).not.toEqual(start);
  await page.mouse.up();
  await expect(panel.locator("input").nth(8)).toHaveValue("-36");
  await page.keyboard.press("Control+z");
  await expect.poll(() => pose(page)).toEqual(start);
  const x = panel.locator("input").first();
  const original = await x.inputValue();
  for (const cancel of [true, false]) {
    await drag(page, panel.locator('[data-scrub-label="x"]'), 15);
    await expect.poll(() => pose(page)).not.toEqual(start);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    if (!cancel) await page.keyboard.press("Control+z");
    await expect.poll(() => pose(page)).toEqual(start);
    await expect(x).toHaveValue(original);
  }
});

test("#148 表达式回车和失焦、非法还原、百分比步进与焦点回滚", async ({ page }) => {
  const x = page.locator("#properties-tab-transform input").first();
  await x.fill("25+12.5");
  await x.press("Enter");
  await expect(x).toHaveValue("37.5%", { timeout: 2000 });
  await x.fill("10/0");
  await x.press("Enter");
  await expect(x).toHaveValue("37.5%");
  await x.press("ArrowUp");
  await expect(x).toHaveValue("38.5%");
  await x.press("Shift+ArrowUp");
  await expect(x).toHaveValue("48.5%");
  await x.press("Alt+ArrowUp");
  await expect(x).toHaveValue("48.6%");
  await x.press("Escape");
  await expect(x).toHaveValue("37.5%");
  await page.getByRole("tab", { name: "样式" }).click();
  const duration = page.locator('#properties-tab-style [data-scrub-input="durationMs"]');
  await duration.click();
  await duration.fill("1500*2");
  await duration.press("Enter");
  await expect(duration).toHaveValue("3000");
  const size = page.locator('#properties-tab-style [data-scrub-input="fontSize"]');
  if (!(await size.inputValue()).endsWith("%")) await size.locator("..").getByRole("switch").click();
  await size.fill("(4+2)%");
  await size.blur();
  await expect(size).toHaveValue("6%");
  for (const [key, value] of [["ArrowUp", "7%"], ["Shift+ArrowUp", "17%"], ["Alt+ArrowUp", "17.1%"]] as const) {
    await size.press(key);
    await expect(size).toHaveValue(value);
  }
  await size.blur();
  await page.keyboard.press("Control+z");
  await expect(size).toHaveValue("6%");
});

test("#148 镜头位置和视角实时预览，父轨锁定禁止改写", async ({ page }) => {
  await page.locator('[data-ui="danmu-3d-toggle"]').click();
  await page.locator('[data-ui="add-camera"]').click();
  const camera = page.locator('[data-ui="camera-properties"]');
  const camX = camera.locator('[data-camera-field="camX"]');
  await expect(camX).toBeVisible();
  const start = await pose(page);
  await drag(page, camera.getByText("位置 X (%)", { exact: true }), -20);
  await expect.poll(() => pose(page), { timeout: 3000 }).not.toEqual(start);
  await page.mouse.up();
  await expect(camX).toHaveValue("-20");
  const shifted = await pose(page);
  await drag(page, camera.locator('[data-scrub-label="fov"]'), -10);
  await expect.poll(() => pose(page)).not.toEqual(shifted);
  await page.mouse.up();
  await page.locator('[data-track-header-id]:not([data-sub-track-kind])').last().locator('[data-ui="track-lock-toggle"]').click();
  await expect(camX).toBeDisabled();
  await drag(page, camera.locator('[data-scrub-label="camX"]'), 12);
  await page.mouse.up();
  await camX.dispatchEvent("keydown", { key: "ArrowUp" });
  await expect(camX).toHaveValue("-20");
});

test("#148 自动关键帧连续拖动只生成一个局部帧，取消不留空帧", async ({ page }) => {
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const time = page.locator('[data-ui="preview-timecode-input"]');
  await time.fill("500ms");
  await time.press("Enter");
  const label = page.locator("#properties-tab-transform").getByText("旋转 Z", { exact: true });
  const rows = page.locator(`[data-keyframe-row]:not([data-keyframe-row="${BASE_KEYFRAME_ID}"])`);
  await drag(page, label, -25);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(rows).toHaveCount(0);
  await drag(page, label, -30);
  await page.mouse.up();
  await expect(rows).toHaveCount(1, { timeout: 3000 });
  await page.getByRole("tab", { name: "变换" }).click();
  await drag(page, label, -10);
  await page.mouse.up();
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#properties-tab-transform [data-scrub-input="rotateZ"]')).toHaveValue("-40");
  await page.getByRole("tab", { name: "动画", exact: true }).click();
  await rows.click();
  const timeInput = page.locator('#properties-tab-animation [data-scrub-input="timeMs"]');
  await expect(timeInput).toHaveValue("500");
  await timeInput.fill("250*3");
  await timeInput.press("Enter");
  await expect(timeInput).toHaveValue("750");
  await expect(rows).toHaveCount(1);
  const angle = page.locator('[data-kf-input="rotateZ"]');
  await angle.fill("-(60+12)");
  await angle.blur();
  await expect(angle).toHaveValue("-72");
  await page.locator('[data-ui="keyframe-easing-select"]').click();
  await page.getByRole("option", { name: /阶梯 \(steps\)/ }).click();
  const steps = page.locator('[data-ui="steps-count-input"]');
  await steps.click();
  await steps.press("Control+a");
  await steps.pressSequentially("2*3");
  await steps.press("Enter");
  await expect(page.locator('[data-ui="steps-readout"]')).toHaveText("steps(6, end)");
});

test("#148 标签阈值与点击全选、取消捕获、修饰键和末帧同步", async ({ page }) => {
  const panel = page.locator("#properties-tab-transform");
  const x = panel.locator('[data-scrub-input="x"]');
  const label = panel.locator('[data-scrub-label="x"]');
  const before = await x.inputValue();
  await drag(page, label, 3);
  await page.mouse.up();
  await expect(x).toBeFocused();
  expect(await x.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, before.length]);
  await x.press("Escape");
  await page.keyboard.down("Shift");
  await drag(page, label, 5);
  await expect(x).toHaveValue("50%");
  await label.dispatchEvent("pointercancel", { pointerId: 1 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(x).toHaveValue(before);
  await page.keyboard.down("Alt");
  await drag(page, label, 9);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(x).toHaveValue("0.9%");
  const z = panel.locator('[data-scrub-input="zIndex"]');
  await z.press("Alt+ArrowDown");
  await z.press("Enter");
  await expect(z).toHaveValue("-1");
});

test("#148 多选混合值拒绝拖动、表达式批改、等长与错帧、分组起点", async ({ page }) => {
  const x = page.locator('#properties-tab-transform [data-scrub-input="x"]');
  await x.fill("60%");
  await x.press("Enter");
  const row = page.locator(".resource-item").first();
  await row.hover();
  await row.getByRole("button", { name: "添加到新轨道" }).click();
  const clips = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]');
  await clips.first().click();
  await clips.last().click({ modifiers: ["Shift"] });
  const batch = page.locator('[data-ui="batch-clip-properties"]');
  const mixed = batch.locator('[data-ui="batch-field-x"]');
  const label = batch.locator('[data-scrub-label="x"]');
  await expect(mixed).toHaveValue("");
  await expect(mixed).toHaveAttribute("placeholder", /.+/);
  await expect(label).toHaveCSS("cursor", "default");
  await drag(page, label, 16);
  await page.mouse.up();
  await expect(mixed).toHaveValue("");
  await mixed.fill("30%+15%");
  await mixed.press("Enter");
  await expect(mixed).toHaveValue("45%");
  const equal = page.locator('[data-ui="batch-equal-duration-input"]');
  const duration = batch.locator('[data-ui="batch-field-duration"]');
  await equal.fill("2750");
  await equal.blur();
  const prior = await duration.inputValue();
  for (const submit of ["Enter", "button"]) {
    await equal.fill("10/0");
    if (submit === "Enter") await equal.press("Enter");
    else await page.locator('[data-ui="batch-equal-duration-apply"]').click();
    await expect(equal).toHaveValue("2750");
    await expect(duration).toHaveValue(prior, { timeout: 1500 });
  }
  const opacity = batch.locator('[data-scrub-input="opacity"]');
  await expect(opacity).toHaveValue("100%", { timeout: 2000 });
  await opacity.fill("25%+15%");
  await opacity.press("Enter");
  await expect(opacity).toHaveValue("40%");
  await equal.fill("500*3");
  await equal.press("Enter");
  await expect(duration).toHaveValue("1500");
  const step = page.locator('[data-ui="batch-stagger-step-input"]');
  await step.fill("1200/4");
  await step.press("ArrowUp");
  await step.press("Enter");
  await expect(step).toHaveValue("350");
  await page.locator('[data-ui="properties-panel"]').getByRole("button", { name: "创建分组" }).click();
  const group = page.locator("#group-start");
  await group.fill("1000/2");
  await group.press("Enter");
  await expect(group).toHaveValue("500");
  await group.press("Alt+ArrowUp");
  await group.blur();
  await expect(group).toHaveValue("500.1");
});

test("#148 双节点相机目标 Z、取景与关键帧时间", async ({ page }) => {
  await page.locator('[data-ui="danmu-3d-toggle"]').click();
  await page.locator('[data-ui="add-camera"]').click();
  await page.locator('[data-ui="camera-model-select"]').click();
  await page.getByRole("option", { name: /双节点/ }).click();
  const camera = page.locator('[data-ui="camera-properties"]');
  await page.locator('[data-ui="toggle-camera-scene"]').click();
  const handle = page.locator('[data-ui="scene-camera"]');
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  await drag(page, camera.locator('[data-scrub-label="camX"]'), -10);
  await expect.poll(() => handle.boundingBox()).not.toEqual(box);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => handle.boundingBox()).toEqual(box);
  await camera.getByRole("tab", { name: "关键帧" }).click();
  await page.locator('[data-ui="camera-add-keyframe"]').click();
  const z = camera.locator('[data-kf-input="poiZ"]');
  await z.fill("-3e1 / 2");
  await z.press("Enter");
  await expect(z).toHaveValue("-15");
  const time = camera.locator('[data-scrub-input="timeMs"]');
  await time.fill("240*3");
  await time.press("Enter");
  await expect(time).toHaveValue("720");
  const fov = camera.locator('[data-kf-input="fov"]');
  await fov.fill("1-10");
  await fov.blur();
  await expect(fov).toHaveValue("10");
});

test("#148 按钮透明度和默认路径尺寸能直接微调，单位与上下限生效", async ({ page }) => {
  const style = page.locator("#properties-tab-style");
  for (const type of ["按钮", "路径"]) {
    await page.locator(`[data-ui="resources-header"] button[title="添加${type}弹幕"]`).click();
    const row = page.locator(".resource-item").last();
    await row.hover();
    await row.getByRole("button", { name: "添加到新轨道" }).click();
    await page.getByRole("tab", { name: "样式" }).click();
    const alpha = style.locator('[data-scrub-input="fillAlpha"]');
    await alpha.fill("0.15*2");
    await alpha.blur();
    await expect(alpha).toHaveValue("0.3");
    await alpha.press("Shift+ArrowDown");
    await alpha.blur();
    await expect(alpha).toHaveValue("0");
  }
  const width = style.locator('[data-ui="path-width-input"]');
  const height = style.locator('[data-ui="path-height-input"]');
  await width.press("ArrowUp");
  await expect(width).toHaveValue(/^\d+(\.\d+)?%$/, { timeout: 2000 });
  await width.press("Escape");
  await drag(page, style.locator('[data-scrub-label="height"]'), -4);
  await page.mouse.up();
  await expect(height).toHaveValue(/^\d+(\.\d+)?%$/);
  await width.fill("25%*2");
  await width.press("Enter");
  await expect(width).toHaveValue("50%");
  const border = style.locator('[data-scrub-input="borderWidth"]');
  await border.press("Alt+ArrowUp");
  await border.blur();
  await expect(border).toHaveValue("0.05");
});

test("#148 超过自动保存间隔的拖动不写盘，丢失捕获恢复，松手后只保存最终值", async ({ page }) => {
  const readClip = () => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("numeric-inspector");
    for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind !== "file" || !name.endsWith(".basproj")) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const project = JSON.parse(await file.text());
      const clip = project.tracks.flatMap((track: { clips: unknown[] }) => track.clips)[0];
      if (clip) return { changed: file.lastModified, x: clip.overrides?.x };
    }
    return null;
  });
  await expect.poll(readClip).not.toBeNull();
  const original = await readClip();
  const panel = page.locator("#properties-tab-transform");
  const label = panel.locator('[data-scrub-label="x"]');
  const x = panel.locator('[data-scrub-input="x"]');
  await drag(page, label, 12);
  await expect(x).toHaveValue("12%");
  // Deliberately hold past the editor's 800 ms debounce before checking the actual OPFS file.
  await page.waitForTimeout(1000);
  expect(await readClip()).toEqual(original);
  await label.evaluate(el => el.releasePointerCapture(1));
  await page.mouse.move(700, 400);
  await page.mouse.up();
  await expect(x).toHaveValue("0%");
  await drag(page, label, 16);
  await page.mouse.up();
  await expect.poll(readClip).toMatchObject({ x: "16%" });
});

test("#148 同帧多次移动只排一次绘制，切换面板释放捕获和待绘制帧", async ({ page }) => {
  await page.locator('[data-ui="danmu-3d-toggle"]').click();
  await page.locator('[data-ui="add-camera"]').click();
  const camera = page.locator('[data-ui="camera-properties"]');
  const label = camera.locator('[data-scrub-label="camX"]');
  const start = await pose(page);
  await drag(page, label, -9);
  await expect.poll(() => pose(page)).not.toEqual(start);
  const results = await label.evaluate(async el => {
    const frame = window.requestAnimationFrame;
    await new Promise<void>(resolve => frame(() => resolve()));
    const ids: number[] = [];
    const cancelled: number[] = [];
    const cancel = window.cancelAnimationFrame;
    const tab = el.closest('[data-ui="camera-properties"]')!.querySelectorAll<HTMLElement>('[role="tab"]')[1]!;
    try {
      window.requestAnimationFrame = callback => {
        const id = frame(callback);
        ids.push(id);
        return id;
      };
      window.cancelAnimationFrame = id => {
        cancelled.push(id);
        cancel(id);
      };
      const captured = el.hasPointerCapture(1);
      for (let i = 1; i <= 100; i++) {
        el.dispatchEvent(new PointerEvent("pointermove", { clientX: 900 + i, pointerId: 1 }));
      }
      const queued = ids.length;
      tab.click();
      await Promise.resolve();
      return { captured, queued, released: !el.hasPointerCapture(1), cancelled: cancelled.includes(ids[0]!) };
    } finally {
      window.requestAnimationFrame = frame;
      window.cancelAnimationFrame = cancel;
    }
  });
  await page.mouse.up();
  expect(results).toEqual({ captured: true, queued: 1, released: true, cancelled: true });
  await expect.poll(() => pose(page)).toEqual(start);
  await expect(camera.locator('[data-kf-input="camX"]')).toHaveValue("0");
});
