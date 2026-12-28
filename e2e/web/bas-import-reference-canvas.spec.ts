import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

const createFreshProject = async (page: Page, workspaceName: string, projectName: string) => {
  await installWebDirectoryPickerBridge(page, workspaceName);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await page.getByRole("button", { name: "选择文件夹" }).click();
  await expect(page.getByText(workspaceName)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editorShell = page.locator('[data-ui="editor-shell"]');
  await expect(editorShell).toBeVisible();
  return editorShell;
};

const openBasImportDialog = async (page: Page) => {
  await page.locator("[data-track-header-id]").first().click({ button: "right" });
  await page.getByText("导入 BAS 弹幕", { exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
};

const importTextSource = async (dialog: Locator) => {
  await dialog.locator("#bas-import-source").fill(`
def text t {
  content = "reference canvas"
  fontSize = 50
  x = 100
  duration = 2s
}
set t {} 1s
then set t { fontSize = 10% } 1s
`);
  await expect(dialog.getByText("1 个对象")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "导入" })).toBeEnabled();
  await dialog.getByRole("button", { name: "导入" }).click();
  await expect(dialog).toBeHidden();
};

test("BAS import reference canvas follows the project and reparses preset changes", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const pageErrors: Error[] = [];
  page.on("pageerror", error => pageErrors.push(error));

  await createFreshProject(page, `e2e-bas-reference-${Date.now()}`, "BAS 参考画布导入");

  const projectDialog = await openBasImportDialog(page);
  const referenceTrigger = projectDialog.getByRole("combobox");
  await expect(referenceTrigger).toContainText("当前工程画布（800×450）");
  await importTextSource(projectDialog);

  const importedClips = page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]');
  await expect(importedClips).toHaveCount(1);
  await importedClips.first().click();
  await page.getByRole("tab", { name: "样式" }).click();
  await expect(page.locator("#properties-tab-style input").nth(1)).toHaveValue("6.25%");

  const presetDialog = await openBasImportDialog(page);
  const presetTrigger = presetDialog.getByRole("combobox");
  await presetTrigger.click();
  await page.locator('[role="option"][data-value="1920x1080"]').click();
  await expect(presetTrigger).toContainText("1920×1080");
  await importTextSource(presetDialog);

  await expect(importedClips).toHaveCount(2);
  await importedClips.last().click();
  await page.getByRole("tab", { name: "样式" }).click();
  await expect(page.locator("#properties-tab-style input").nth(1)).toHaveValue("2.604%");

  await holdEndFrame();
  expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
  expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  await pauseForVideo();
});
