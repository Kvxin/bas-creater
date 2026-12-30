import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const xml = `<i>
  <d p="2,9,25,0">def text root { content = &quot;原生脚本&quot; x = 50% }</d>
  <d p="2,7,28,255">[280,210,"1-0",3,"高级定位",10,20,500,210,1500,500]</d>
  <d p="2.2,1,25,16777215">滚动弹幕</d>
  <d p="3,5,25,16777215">顶部固定</d>
  <d p="4,9,25,0">def ???</d>
  <d p="5,8,25,0">unsupported</d>
</i>`;

test("#168 XML 混合导入：文件选择与拖放、模式和窗口、响应字号、分组、预览导出与一次撤销", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await installWebDirectoryPickerBridge(page, `xml-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("XML 弹幕");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  const ui = (key: string) => page.locator(`[data-ui="${key}"]`);
  await expect(ui("resources-panel")).toBeVisible();
  const picker = page.waitForEvent("filechooser");
  await ui("import-xml-btn").click({ timeout: 5000 });
  await (await picker).setFiles({ name: "archive.xml", mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(ui("xml-import-dialog")).toBeVisible();
  await expect(ui("xml-summary")).toContainText("2 条");
  await expect(page.locator("#xml-encoding")).toContainText("UTF-8");
  await expect(ui("xml-warnings")).toContainText("BAS");
  await ui("xml-import-dialog").getByRole("button", { name: "取消" }).click();
  const clips = ui("timeline-tracks").locator("[data-clip-id]");
  const assets = ui("resources-list").locator(".resource-item");
  await expect(clips).toHaveCount(0);
  await expect(assets).toHaveCount(0);

  const gbk = Buffer.concat([
    Buffer.from('<d p="0,5,25,0">'),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
    Buffer.from("</d>")
  ]);
  await ui("import-xml-input").setInputFiles({ name: "archive.xml", mimeType: "text/xml", buffer: gbk });
  await expect(page.locator("#xml-encoding")).toContainText("GBK");
  await expect(ui("xml-import-dialog")).toContainText("中文");
  await expect(ui("xml-warnings")).toContainText("UTF-8");
  await page.keyboard.press("Escape");
  await expect(ui("xml-import-dialog")).toHaveCount(0);

  await ui("resources-panel").evaluate((panel, text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "archive.XML", { type: "application/xml" }));
    panel.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  }, xml);
  for (const [mode, count] of [
    ["bas", 2],
    ["advanced", 1],
    ["scroll", 1],
    ["fixed", 1]
  ] as const) {
    await expect(ui(`xml-count-${mode}`)).toHaveText(String(count));
    await expect(page.locator(`#xml-${mode}`)).toHaveAttribute(
      "aria-checked",
      String(["bas", "advanced"].includes(mode))
    );
  }
  await page.locator("#xml-scroll").click();
  await page.locator("#xml-fixed").click();
  await expect(ui("xml-summary")).toContainText("4 条");
  await page.locator("#xml-start").fill("3");
  await expect(ui("xml-summary")).toContainText("1 条");
  await page.locator("#xml-end").fill("2.2");
  await expect(ui("xml-import-confirm")).toBeDisabled();
  await page.locator("#xml-start").fill("2");
  await expect(ui("xml-summary")).toContainText("3 条");
  await page.locator("#xml-stage").click();
  await page.getByRole("option", { name: /560/ }).click();
  await page.locator("#xml-responsive").click();
  await page.locator("#xml-rebase").click();
  await expect(page.locator("#xml-group")).toHaveAttribute("aria-checked", "true");
  await pauseForVideo();
  await ui("xml-import-confirm").click();
  await expect(clips).toHaveCount(1);
  await expect(clips).toHaveAttribute("data-clip-kind", "group");
  await expect(assets).toHaveCount(3);
  await expect(page.locator("#danmaku .bas-danmaku-item").filter({ hasText: "高级定位" }).first()).toBeVisible();
  await expect(ui("preview-error-banner")).toHaveCount(0);
  await ui("editor-shell").getByRole("button", { name: "导出", exact: true }).click();
  await expect(ui("bas-export-preview")).toHaveValue(/滚动弹幕/);
  const code = await ui("bas-export-preview").inputValue();
  expect(parseBas(code).defs).toHaveLength(3);
  expect(code).toContain("fontSize = 5%");
  expect(code).toContain("原生脚本");
  expect(code).not.toContain("顶部固定");
  await ui("bas-export-dialog").getByRole("button", { name: "取消" }).click();
  await ui("timeline-tracks").click({ position: { x: 12, y: 12 } });
  await page.keyboard.press("Control+z");
  await expect(clips).toHaveCount(0);
  await expect(assets).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(clips).toHaveCount(1);
  await expect(assets).toHaveCount(3);
  expect(errors).toEqual([]);
  await holdEndFrame();
});
