import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { buildSeededProjectData, createTestWavBuffer } from "../shared/fixtures";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test("without a directory picker, autosaves clips and audio, restores a backup and imports a copy", async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, "showDirectoryPicker"); });
  await page.goto("./");
  await expect(page.getByText(/建议定期导出/)).toBeVisible();
  await page.getByRole("button", { name: "新建项目" }).click();
  await expect(page.getByRole("radio", { name: /浏览器工作区/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /本地项目/ })).toHaveCount(0);
  await page.locator("#project-name").fill("Offline workspace");
  await page.getByRole("button", { name: "创建项目" }).click();
  const editor = page.locator('[data-ui="editor-shell"]');
  const back = editor.getByRole("button", { name: "返回项目列表" });
  const cards = page.getByRole("article").filter({ hasText: "Offline workspace" });
  const clip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
  const rows = page.locator('[data-ui="resources-list"] .resource-item');
  const audio = rows.filter({ hasText: "workspace.wav" });
  await editor.locator('button[title="添加文本弹幕"]').click();
  await rows.first().hover();
  await rows.first().getByRole("button", { name: "添加到新轨道" }).click();
  await expect(clip).toBeVisible();
  await editor.locator('input[accept*="audio/*"]').setInputFiles({
    name: "workspace.wav", mimeType: "audio/wav", buffer: createTestWavBuffer()
  });
  await expect(audio).toBeVisible();
  await expect(editor.getByText("已自动保存")).toBeVisible();
  await back.click();
  await expect(cards).toContainText("浏览器工作区");
  await page.reload();
  const audioUrls = await page.evaluateHandle(() => {
    const urls: string[] = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob && object.type.startsWith("audio/")) urls.push(url);
      return url;
    };
    return { urls, restore: () => { URL.createObjectURL = create; } };
  });
  const cardDownload = page.waitForEvent("download");
  await cards.getByRole("button", { name: "导出 .basproj" }).click();
  const cardFile = await cardDownload;
  const exported = JSON.parse(await readFile(await cardFile.path(), "utf8"));
  expect(exported.assets).toContainEqual(expect.objectContaining({ type: "audio-file" }));
  expect(await audioUrls.evaluate(state => { state.restore(); return state.urls; })).toEqual([]);
  await audioUrls.dispose();
  await cards.getByText("Offline workspace").click();
  await expect(clip).toBeVisible();
  await expect(audio).toBeVisible();
  await expect(editor.getByText("素材离线")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await editor.getByRole("button", { name: "导出 .basproj" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.basproj$/);
  await back.click();
  await cards.getByRole("button", { name: "历史备份" }).click();
  await page.getByRole("button", { name: "恢复", exact: true }).last().click();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await cards.getByText("Offline workspace").click();
  await expect(editor).toBeVisible();
  await expect(audio).toHaveCount(0);
  await back.click();
  await page.locator('input[accept*=".basproj"]').setInputFiles(await file.path());
  await expect(clip).toBeVisible();
  // A standalone .basproj references the audio; a new project ID cannot read the original Blob.
  await expect(editor.getByText("素材离线")).toBeVisible();
  await back.click();
  await expect(cards).toHaveCount(2);
});

test("chooses between two folder projects in the app and can cancel without opening either", async ({ page }) => {
  const directoryName = "multi-project";
  await installWebDirectoryPickerBridge(page, directoryName);
  const dialogs: string[] = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.type()); await dialog.dismiss(); });
  await page.goto("./");
  await page.evaluate(async ({ directoryName, projects }) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(directoryName, { create: true });
    for (const project of projects) {
      const handle = await dir.getFileHandle(`${project.id}.basproj`, { create: true });
      const writer = await handle.createWritable();
      await writer.write(JSON.stringify(project));
      await writer.close();
    }
  }, { directoryName, projects: ["alpha", "beta"].map(id => buildSeededProjectData({ id, name: `Project ${id}` })) });
  const open = page.getByRole("button", { name: "打开本地项目" });
  const chooser = page.getByRole("dialog", { name: "选择项目文件" });
  await open.click();
  await expect(chooser.getByText("Project alpha")).toBeVisible();
  await chooser.getByRole("button", { name: "取消" }).click();
  await expect(chooser).toBeHidden();
  await expect(page.getByRole("article")).toHaveCount(0);
  await open.click();
  await chooser.getByRole("button", { name: /beta\.basproj/ }).click();
  await expect(page.locator('[data-ui="editor-shell"] h1')).toHaveText("Project beta");
  expect(dialogs).toEqual([]);
});
