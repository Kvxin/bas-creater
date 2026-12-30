import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { convertParsedBas } from "../../src/core/basImport";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

test("#203 exports repeated paths as BAS templates, then imports the clipboard at the same positions", async ({
  page,
  context
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installWebDirectoryPickerBridge(page, `templates-${Date.now()}`);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("重复路径");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();

  const importDialog = page.locator('[data-ui="bas-import-dialog"]');
  const openImport = async () => {
    await page.locator("[data-track-header-id]").first().click({ button: "right" });
    await page.getByText("导入 BAS 弹幕", { exact: true }).click();
    await expect(importDialog).toBeVisible();
  };
  const confirmImport = async () => {
    await expect(importDialog.getByText("8 个对象")).toBeVisible();
    await expect(importDialog.locator("li")).toHaveCount(0);
    await importDialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(importDialog).toHaveCount(0);
  };
  const d = "M0 0 L80 10 L90 50 L40 60 L20 85 L10 45 Z";
  const source = Array.from(
    { length: 8 },
    (_, i) =>
      `def path pt${i} { d="${d}" viewBox="0 0 100 100" width=8% x=${5 + 10 * i}% y=${10 + i * 8}% duration=3s }`
  ).join("\n");
  const positions = (code: string) => {
    const result = convertParsedBas(parseBas(code));
    expect(result.warnings).toEqual([]);
    return result.objects.map(({ resource, durationMs }) => {
      if (resource.type !== "path") throw new Error(resource.type);
      return [resource.x, resource.y, resource.d, durationMs];
    });
  };
  await openImport();
  await page.locator("#bas-import-source").fill(source);
  await confirmImport();
  const groups = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]');
  await expect(groups).toHaveCount(1);

  const openExport = page.getByRole("button", { name: "导出", exact: true });
  const toggle = page.locator('[data-ui="bas-export-dedupe-templates"]');
  const preview = page.locator('[data-ui="bas-export-preview"]');
  const stats = page.locator('[data-ui="bas-export-stats"]');
  const cancel = page.getByRole("dialog").getByRole("button", { name: "取消" });
  await openExport.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const plain = await preview.inputValue();
  expect(positions(plain)).toEqual(positions(source));
  await toggle.click();
  await expect(stats).toContainText("1 个模板");
  const code = await preview.inputValue();
  expect(code).toMatch(/^def path tpl_0\(/);
  expect(code.match(/^let /gm)).toHaveLength(8);
  await expect(stats).toContainText("8 个对象");
  await expect(stats).toContainText(`已精简 ${Math.round(100 * (1 - code.length / plain.length))}%`);
  await expect(page.locator('[data-ui="bas-export-errors"]')).toHaveCount(0);
  await expect(page.locator('[data-ui="bas-export-warnings"]')).toHaveCount(0);
  expect(positions(code)).toEqual(positions(source));
  await page.locator('[data-ui="bas-export-profile"]').click();
  await expect(page.locator('[data-ui="profile-defs"]')).toHaveText("8");
  await expect(page.locator('[data-ui="profile-peak"]')).toHaveText("8");
  const sizes = page.locator('[data-ui="profile-chars"]');
  await expect(sizes).toHaveCount(8);
  const totalChars = async () => (await sizes.allTextContents()).reduce((sum, value) => sum + parseInt(value, 10), 0);
  expect(await totalChars()).toBe(code.length);
  await toggle.click();
  await expect.poll(totalChars).toBe(plain.length);
  await toggle.click();
  await expect.poll(totalChars).toBe(code.length);
  await page.getByRole("tab", { name: "代码预览", exact: true }).click();
  await page.locator('[data-ui="bas-export-compact"]').click();
  await expect(preview).toHaveValue(/\nlet a=/);
  expect(positions(await preview.inputValue())).toEqual(positions(source));
  await page.locator('[data-ui="bas-export-compact"]').click();
  await expect(preview).toHaveValue(code);
  await page.locator('[data-ui="bas-export-copy"]').click();
  // Chromium exports native CRLF to the Windows clipboard, textarea.value uses LF.
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe(process.platform === "win32" ? code.replace(/\n/g, "\r\n") : code);
  expect(positions(clipboard)).toEqual(positions(source));
  await pauseForVideo();

  for (const ext of ["txt", "bas"]) {
    if (ext === "bas") {
      await openExport.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(preview).toHaveValue(plain);
      await toggle.click();
      await page.locator('[data-ui="bas-export-ext"]').click();
      await page.getByRole("option", { name: ".bas" }).click();
    }
    const download = page.waitForEvent("download");
    await page.locator('[data-ui="bas-export-save"]').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`));
    expect(fs.readFileSync(await file.path(), "utf8")).toBe(code);
    await expect(toggle).toHaveCount(0);
  }

  await openImport();
  await page.locator("#bas-import-source").press("Control+v");
  await expect(page.locator("#bas-import-source")).toHaveValue(code);
  await confirmImport();
  await expect(groups).toHaveCount(2);
  await openExport.click();
  await expect(stats).toContainText("16 个对象");
  expect(positions(await preview.inputValue())).toEqual([...positions(source), ...positions(source)]);
  await cancel.click();
  await holdEndFrame();
  expect(errors).toEqual([]);
});
