import { expect, test, type Page } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const image = async (page: Page, mimeType = "image/png", size = 8) => {
  const url = await page.evaluate(({ mimeType, size }) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        ctx.fillStyle = (x + y) % 2 ? "#ffffff" : "#000000";
        ctx.fillRect(x, y, 1, 1);
      }
    }
    return canvas.toDataURL(mimeType);
  }, { mimeType, size });
  expect(url).toContain(`data:${mimeType}`);
  return { name: `check.${mimeType.slice(6)}`, mimeType, buffer: Buffer.from(url.split(",")[1]!, "base64") };
};

test("#162: offline raster previews, file/drop/paste, budget, BAS and one undo", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  await installWebDirectoryPickerBridge(page, `pixels-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("像素徽章");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  const entry = page.getByRole("button", { name: "图片转路径" });
  const header = page.locator('[data-ui="resources-header"]');
  await expect(header).toBeVisible();
  await expect(entry).toBeVisible();
  const rows = await header.locator("button").evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().top));
  expect(new Set(rows).size).toBe(1);
  await entry.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await entry.click();
  const input = dialog.locator('input[type="file"]');
  const confirm = dialog.getByRole("button", { name: "导入到时间轴" });
  const paths = dialog.locator("svg[data-ui=raster-preview] path");
  await expect(confirm).toBeDisabled();
  await input.setInputFiles({ name: "bad.jpg", mimeType: "image/jpeg", buffer: Buffer.from("bad") });
  await expect(dialog.getByRole("alert")).toContainText("解码");
  await input.setInputFiles(await image(page, "image/png", 64));
  await expect(paths).toHaveCount(2);
  await expect(dialog.locator('[data-ui="raster-warning"]')).toBeVisible();
  const chars = dialog.locator('[data-ui="raster-chars"]');
  const large = Number(await chars.innerText());
  expect(large).toBeGreaterThan(20 * 1024);
  await dialog.locator('[data-param="gridSize"] [role="slider"]').press("Home");
  await expect(confirm).toBeEnabled();
  await expect.poll(async () => Number(await chars.innerText())).toBeGreaterThan(0);
  await expect.poll(async () => Number(await chars.innerText())).toBeLessThan(large);
  await expect(dialog.locator('[data-ui="raster-warning"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: "原图", exact: true }).click();
  await expect(dialog.locator("canvas")).toBeVisible();
  await dialog.getByRole("button", { name: "对比", exact: true }).click();
  await dialog.getByRole("button", { name: "放大", exact: true }).click();
  await expect(dialog.getByText("200%", { exact: true })).toBeVisible();
  await pauseForVideo();

  const send = async (type: "drop" | "paste", mime: string) => {
    const file = await image(page, mime);
    await dialog.evaluate((el, { type, mime, name, bytes }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: mime }));
      el.dispatchEvent(type === "drop" ? new DragEvent(type, { dataTransfer: transfer, bubbles: true })
        : new ClipboardEvent(type, { clipboardData: transfer, bubbles: true }));
    }, { type, mime, name: file.name, bytes: [...file.buffer] });
    await expect(dialog.getByText(file.name, { exact: true })).toBeVisible();
    await expect(confirm).toBeEnabled();
  };
  await send("drop", "image/jpeg");
  await send("paste", "image/webp");
  await input.setInputFiles({ name: "empty.gif", mimeType: "image/gif",
    buffer: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64") });
  await expect(dialog.getByRole("alert")).toContainText("没有可见轮廓");
  await expect(confirm).toBeDisabled();
  await input.setInputFiles({ name: "one.gif", mimeType: "image/gif",
    buffer: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64") });
  await expect(paths).toHaveCount(1);
  await expect(paths.first()).toHaveAttribute("d", "M0 0H1V1H0Z");
  await input.setInputFiles(await image(page));
  await expect(paths).toHaveCount(2);
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "透明剪影" }).click();
  await expect(paths).toHaveCount(1);
  await dialog.getByRole("button", { name: "填充色" }).click();
  await page.getByRole("button", { name: "Use #3478f6" }).click();
  await expect(page.locator('[data-ui="raster-preview"] path')).toHaveAttribute("fill", "#3478f6");
  await page.locator('[data-slot="dialog-title"]').click();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "亮度阈值" }).click();
  await expect(paths).toHaveCount(1);
  const shape = await paths.first().getAttribute("d");
  await dialog.getByRole("switch", { name: "反选前景" }).click();
  await expect(paths.first()).not.toHaveAttribute("d", shape!);
  await dialog.getByRole("switch", { name: "平滑曲线" }).click();
  await expect(paths.first()).toHaveAttribute("d", /Q/);
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "多色分层" }).click();
  await expect(paths).toHaveCount(2);
  await dialog.getByLabel("素材基础名").fill("徽章");
  const preview = await paths.evaluateAll(list => list.map(path => path.getAttribute("d")));
  await confirm.click();
  const group = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
  const assets = page.locator('[data-ui="resources-list"] .resource-item');
  await expect(group).toHaveCount(1);
  await expect(assets).toHaveCount(2);
  await expect(assets.first()).toContainText("徽章");
  const stage = page.locator("#danmaku .bas-danmaku-item-path path");
  await expect(stage).toHaveCount(2);
  expect(await stage.evaluateAll(list => list.map(path => path.getAttribute("d")))).toEqual(preview);
  await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 10, y: 10 } });
  await page.keyboard.press("Control+z");
  await expect(group).toHaveCount(0);
  await expect(assets).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(group).toHaveCount(1);
  await expect(assets).toHaveCount(2);
  await holdEndFrame();
  expect(errors).toEqual([]);
  expect(page.video()).toBeTruthy();
});
