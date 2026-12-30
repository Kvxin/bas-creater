import { expect, test, type Page } from "@playwright/test";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";

const createProject = async (page: Page) => {
  await installWebDirectoryPickerBridge(page, `shapes-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("图形工坊");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
};

test("#181 creates and replaces a path in one undo step per action", async ({ page }) => {
  await createProject(page);
  const create = page.locator('[data-ui="resources-header"] [data-ui="new-shape"]');
  await expect(create).toBeVisible();
  await create.click();
  const dialog = page.getByRole("dialog");
  const preview = dialog.locator('[data-ui="shape-preview"] path');
  await expect(preview).toHaveAttribute("d", /A/);
  const before = await preview.getAttribute("d");
  await dialog.getByRole("spinbutton", { name: "圆角半径" }).fill("19");
  await expect(preview).not.toHaveAttribute("d", before!);
  const rectangle = await preview.getAttribute("d");
  await pauseForVideo();
  await dialog.getByRole("button", { name: "新建片段" }).click();
  await expect(dialog).toHaveCount(0);
  const path = page.locator("#danmaku svg path");
  await expect(path).toHaveAttribute("d", rectangle!);
  await page.keyboard.press("Control+z");
  await expect(path).toHaveCount(0);
  await expect(page.locator(".resource-item")).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(path).toHaveAttribute("d", rectangle!);
  await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').click();
  const handle = page.locator(".transform-handle--se");
  await expect(handle).toBeVisible();
  const size = (await path.boundingBox())!;
  const corner = (await handle.boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + 48, corner.y + 32, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await path.boundingBox())!.width).toBeGreaterThan(size.width + 15);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await path.boundingBox())!.width).toBeCloseTo(size.width, 1);
  await page.locator('[data-ui="edit-shape"]').click();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "圆环 / 扇形" }).click();
  await dialog.getByRole("spinbutton", { name: "内径比" }).fill("0.55");
  await expect(preview).toHaveAttribute("d", /A27.5 27.5 0 0 0/);
  const ring = await preview.getAttribute("d");
  await dialog.getByRole("button", { name: "替换当前路径" }).click();
  await expect(path).toHaveAttribute("d", ring!);
  await expect(page.locator(".resource-item")).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(path).toHaveAttribute("d", rectangle!);
  await page.locator('[data-ui="track-lock-toggle"]').last().click();
  await expect(create).toBeDisabled();
  await expect(page.locator('[data-ui="edit-shape"]')).toBeDisabled();
  await expect(page.locator('[data-ui="invert-shape"]')).toBeDisabled();
  await expect(path).toHaveAttribute("d", rectangle!);
  await holdEndFrame();
});

test("#181 spotlight follows its dragged center, animates without uncovered stage edges and reopens", async ({
  page
}) => {
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await createProject(page);
  await page.locator('[data-ui="new-shape"]').click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "镂空遮罩" }).click();
  const preview = dialog.locator('[data-ui="shape-preview"]');
  await dialog.getByRole("spinbutton", { name: "开孔宽度" }).fill("20");
  await expect(preview.locator("path")).toHaveAttribute("d", /A10 10/);
  const rect = (await preview.boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.4, rect.y + rect.height * 0.6, { steps: 5 });
  await page.mouse.up();
  expect(Number(await dialog.getByRole("spinbutton", { name: "中心 X" }).inputValue())).toBeCloseTo(40, 0);
  expect(Number(await dialog.getByRole("spinbutton", { name: "中心 Y" }).inputValue())).toBeCloseTo(60, 0);
  const d = await preview.locator("path").getAttribute("d");
  await dialog.getByRole("button", { name: "新建片段" }).click();
  const svg = page.locator("#danmaku .bas-danmaku-item-path svg");
  await expect(svg).toHaveAttribute("viewBox", "-100 -56.25 300 168.75");
  await expect(svg.locator("path")).toHaveAttribute("d", d!);
  expect(await svg.getAttribute("height")).toBeNull();
  const stage = (await page.locator("#danmaku").boundingBox())!;
  const start = (await svg.boundingBox())!;
  expect(start.width / stage.width).toBeCloseTo(3, 2);
  expect(start.height / stage.height).toBeCloseTo(3, 2);
  await expect(page.locator(".transform-handle--corner")).toHaveCount(0);
  await expect(page.locator(".transform-controls")).toHaveCSS("overflow", "clip");
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width / 2 + 35, stage.y + stage.height / 2 - 25, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await svg.boundingBox())!.x - start.x)).toBe(35);
  expect(Math.round((await svg.boundingBox())!.y - start.y)).toBe(-25);
  await page.getByRole("tab", { name: "动画" }).click();
  await page.locator('[data-ui="animation-add-keyframe"]').click();
  for (const axis of ["x", "y"]) {
    const input = page.locator(`[data-kf-input="${axis}"]`);
    await input.fill(axis === "x" ? "-80%" : "-90%");
    await input.press("Enter");
    await input.blur();
  }
  await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
  await page.locator(".preview-play-button").click();
  const samples = await page.evaluate(async () => {
    const positions: number[] = [];
    const started = performance.now();
    while (performance.now() - started < 650) {
      await new Promise(requestAnimationFrame);
      const path = document.querySelector<SVGPathElement>("#danmaku .bas-danmaku-item-path path")!;
      const screen = document.querySelector("#danmaku")!.getBoundingClientRect();
      const matrix = path.getScreenCTM()!;
      for (const x of [screen.left + 1, screen.right - 1])
        for (const y of [screen.top + 1, screen.bottom - 1]) {
          if (!path.isPointInFill(new DOMPoint(x, y).matrixTransform(matrix.inverse())))
            throw new Error("Uncovered corner");
        }
      positions.push(matrix.e);
    }
    return positions;
  });
  expect(new Set(samples).size).toBeGreaterThan(3);
  expect(samples.every((v, i) => !i || v >= samples[i - 1]! - 0.01)).toBe(true);
  await page.locator('[data-ui="preview-panel"] button[title="回到开头"]').click();
  await page.keyboard.press("Control+s");
  await expect(page.getByText("已自动保存")).toBeVisible();
  await pauseForVideo();
  await page.locator('button[aria-label="返回项目列表"]').click();
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
  await page.reload();
  await page.locator("article", { hasText: "图形工坊" }).click();
  await expect(svg.locator("path")).toHaveAttribute("d", d!);
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const time = page.locator('[data-ui="preview-timecode-input"]');
  await time.fill("1s");
  await time.press("Enter");
  await expect.poll(async () => ((await svg.boundingBox())!.x - stage.x) / stage.width).toBeCloseTo(-0.8, 2);
  expect(errors).toEqual([]);
  await holdEndFrame();
});

test("#181 inverts a ring via the clip menu and inspector, keeping the island and original asset", async ({ page }) => {
  await createProject(page);
  const dialog = page.getByRole("dialog");
  await page.locator('[data-ui="new-shape"]').click();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "圆环 / 扇形" }).click();
  await dialog.getByRole("button", { name: "新建片段" }).click();
  const paths = page.locator("#danmaku .bas-danmaku-item-path path");
  await expect(paths).toHaveCount(1);
  const original = await paths.getAttribute("d");
  await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').click({ button: "right" });
  await page.getByText("反转为全屏镂空遮罩", { exact: true }).click();
  const preview = dialog.locator('[data-ui="shape-preview"] path');
  await expect(preview).toHaveAttribute("d", /^M0 0 H100 V56.25 H0 Z M.* Z M/);
  const inverted = await preview.getAttribute("d");
  await dialog.getByRole("button", { name: "新建片段" }).click();
  await expect(paths).toHaveCount(2);
  expect(await paths.evaluateAll(nodes => nodes.map(n => n.getAttribute("d")))).toEqual(
    expect.arrayContaining([original, inverted])
  );
  await page.keyboard.press("Control+z");
  await expect(paths).toHaveCount(1);
  await expect(paths).toHaveAttribute("d", original!);
  await page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]').click();
  await page.locator('[data-ui="invert-shape"]').click();
  await dialog.getByRole("button", { name: "替换当前路径" }).click();
  await expect(paths).toHaveAttribute("d", inverted!);
  const fills = await paths.evaluate(node => {
    const path = node as SVGPathElement;
    return [0, 8, 15].map(dx => path.isPointInFill(new DOMPoint(50 + dx, 28.125)));
  });
  expect(fills).toEqual([true, false, true]);
  await page.keyboard.press("Control+z");
  await expect(paths).toHaveAttribute("d", original!);
  await holdEndFrame();
});

test("#181 previews style, all shape families and fixed frames; rejects paths without an area", async ({ page }) => {
  await createProject(page);
  const header = page.locator('[data-ui="resources-header"]');
  await page.setViewportSize({ width: 760, height: 900 });
  // Compact layouts initially fold both sidebars. Exercise the minimum user-selectable width.
  await expect(header).toBeHidden();
  await page.locator('[data-ui="panel-left"]').click();
  await expect(header).toBeVisible();
  const handle = page.locator(".panel-resizer").first();
  const start = (await handle.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + 30);
  await page.mouse.down();
  await page.mouse.move(start.x - 160, start.y + 30);
  await page.mouse.up();
  await expect.poll(() => header.evaluate(el => el.clientWidth)).toBeLessThan(150);
  const clipped = await header.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return [...el.querySelectorAll("button")].filter(button => {
      const rect = button.getBoundingClientRect();
      return rect.left < bounds.left || rect.right > bounds.right || !rect.width;
    }).map(button => button.title);
  });
  expect(clipped).toEqual([]);
  await page.locator('[data-ui="new-shape"]').click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const preview = dialog.locator('[data-ui="shape-preview"] path');
  const select = async (name: string, index = 0) => {
    await dialog.getByRole("combobox").nth(index).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await dialog.getByRole("switch").click();
  await dialog.getByRole("spinbutton", { name: "左上" }).fill("7");
  await expect(preview).toHaveAttribute("d", /^M7 0/);
  await dialog.getByRole("button", { name: "填充", exact: true }).click();
  const color = page.getByRole("textbox", { name: "Hex color" });
  await color.fill("346abc");
  await color.press("Enter");
  await expect(preview).toHaveAttribute("fill", "#346abc");
  await color.press("Escape");
  await expect(color).toHaveCount(0);
  await dialog.getByRole("spinbutton", { name: "填充不透明度" }).fill("0.37");
  await dialog.getByRole("spinbutton", { name: "描边宽度" }).fill("3");
  await expect(preview).toHaveAttribute("fill-opacity", "0.37");
  await expect(preview).toHaveAttribute("stroke-width", "3");
  await expect(dialog.getByText(/BAS 约 \d+ 字符/)).toBeVisible();
  const drawings = new Set<string>();
  for (const name of ["正多边形 / 星形", "圆环 / 扇形", "气泡标注框", "箭头", "取景框 / 准星"]) {
    await select(name);
    drawings.add((await preview.getAttribute("d"))!);
  }
  expect(drawings.size).toBe(5);
  await dialog.locator('[data-ui="shape-mask-tab"]').click();
  for (const name of ["椭圆", "星形", "圆角矩形", "圆形"]) {
    await select(name);
    await expect(preview).toHaveAttribute("d", /^M-100 -56.25 H200/);
    drawings.add((await preview.getAttribute("d"))!);
  }
  await select("自定义边距");
  await expect(preview).toHaveAttribute("d", /^M0 0 H100 V56.25 H0 Z M.*A3 3/);
  await select("电影画幅");
  await expect(dialog.getByRole("switch")).not.toBeChecked();
  for (const ratio of ["2.39:1", "4:3", "1:1", "2.35:1"]) {
    await select(ratio, 1);
    drawings.add((await preview.getAttribute("d"))!);
  }
  expect(drawings.size).toBe(13);
  await dialog.locator('[data-ui="create-shape-clip"]').click();
  await expect(dialog).toHaveCount(0);
  await page.locator('[data-ui="panel-right"]').click();
  await expect(page.locator('[data-ui="properties-panel"]')).toBeVisible();
  const frame = page.locator("#danmaku .bas-danmaku-item-path svg");
  await expect(frame).toHaveAttribute("viewBox", "0 0 100 56.25");
  const stage = (await page.locator("#danmaku").boundingBox())!;
  expect((await frame.boundingBox())!.width).toBeCloseTo(stage.width, 1);
  expect((await frame.boundingBox())!.height).toBeCloseTo(stage.height, 1);
  const d = page.locator('[data-ui="path-d-input"]');
  await d.fill("M0 0 L20 20");
  await d.blur();
  await page.locator('[data-ui="invert-shape"]').click();
  await expect(dialog.getByRole("alert")).toContainText("有效面积");
  await expect(dialog.locator('[data-ui="create-shape-clip"]')).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "替换当前路径" })).toBeDisabled();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(d).toHaveValue("M0 0 L20 20");
  await holdEndFrame();
});
