import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

const createFreshProject = async (page: Page, workspaceName: string, projectName: string) => {
  await installWebDirectoryPickerBridge(page, workspaceName);
  await page.goto("./");
  await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill(projectName);
  await selectProjectFolder(page);
  await expect(page.getByText(workspaceName)).toBeVisible();
  await page.getByRole("button", { name: "创建项目" }).click();

  const editorShell = page.locator('[data-ui="editor-shell"]');
  await expect(editorShell).toBeVisible();
  return editorShell;
};

test("Issue #130: animated ASS text and vector backgrounds render, export and undo together", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  const editor = await createFreshProject(page, `ass-${Date.now()}`, "动态字幕");
  const tracks = page.locator('[data-ui="timeline-tracks"]');
  const rows = tracks.locator("[data-timeline-track-id]");
  const initialTracks = await rows.count();
  const assets = page.locator('[data-ui="resources-list"] .resource-item');
  await page.locator('[data-ui="import-subtitle-input"]').setInputFiles("tests/fixtures/subtitles/dynamic.ass");
  const dialog = page.locator('[data-ui="subtitle-import-dialog"]');
  await expect(dialog.locator('[data-ui="subtitle-import-stats"]')).toContainText("4 条");
  await expect(dialog).toContainText("矢量 1");
  await expect(dialog).toContainText("动画 3");
  await expect(dialog.locator('[data-ui="subtitle-preview-list"]')).toContainText("Panel");
  await expect(dialog).not.toContainText("m 0 0");
  await pauseForVideo();
  await dialog.locator('[data-ui="subtitle-import-confirm"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(assets).toHaveCount(2);
  await expect(rows).toHaveCount(initialTracks + 2);
  await expect(tracks.locator("[data-clip-id]")).toHaveCount(4);
  const stage = page.locator("#danmaku");
  const motion = stage.locator(".bas-danmaku-item-text").filter({ hasText: "Motion" });
  const turn = stage.locator(".bas-danmaku-item-text").filter({ hasText: "Turn" });
  const panel = stage.locator(".bas-danmaku-item-path");
  await expect(panel.locator("path")).toHaveAttribute("stroke-width", "2");
  const seek = async (seconds: number) => {
    const hit = page.locator(".timeline-playhead__hit-area");
    const rect = (await hit.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 20);
    await page.mouse.down();
    await page.mouse.move((await tracks.boundingBox())!.x + seconds * 100, rect.y + 20, { steps: 4 });
    await page.mouse.up();
  };
  await seek(0.5);
  await expect.poll(async () => Number(await motion.evaluate(el => getComputedStyle(el).opacity))).toBeCloseTo(0.5, 1);
  await expect.poll(async () => Number(await panel.evaluate(el => getComputedStyle(el).opacity))).toBeCloseTo(0.5, 1);
  const start = (await motion.boundingBox())!.x;
  const play = page.locator(".preview-play-button");
  await play.click();
  await expect.poll(async () => (await motion.boundingBox())!.x).toBeGreaterThan(start + 10);
  await play.click();
  await seek(2);
  await expect(motion).toHaveCSS("opacity", "1");
  const textBox = (await motion.locator(".bas-danmaku-item-inner").boundingBox())!;
  const pathBox = (await panel.locator("svg").boundingBox())!;
  expect(Math.abs(textBox.x + textBox.width / 2 - pathBox.x - pathBox.width / 2)).toBeLessThan(2);
  expect(Math.abs(textBox.y + textBox.height / 2 - pathBox.y - pathBox.height / 2)).toBeLessThan(2);
  await expect.poll(() => turn.evaluate(el => {
    const matrix = new DOMMatrix(getComputedStyle(el).transform);
    return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
  })).toBeCloseTo(30, 0);
  const scale = await turn.evaluate(el => {
    const matrix = new DOMMatrix(getComputedStyle(el).transform);
    return Math.hypot(matrix.a, matrix.b);
  });
  expect(scale).toBeCloseTo(1.15, 2);
  await expect(turn.locator(".bas-danmaku-item-inner")).toHaveCSS("color", /rgb\(255, 19[01], 19[01]\)/);
  await pauseForVideo();
  await seek(3.5);
  await expect.poll(async () => Number(await motion.evaluate(el => getComputedStyle(el).opacity))).toBeCloseTo(0.5, 1);
  await expect(page.locator('[data-ui="preview-error-banner"]')).toHaveCount(0);
  await editor.getByRole("button", { name: "导出", exact: true }).click();
  const exported = page.locator('[data-ui="bas-export-dialog"]');
  const bas = await exported.locator('[data-ui="bas-export-preview"]').inputValue();
  expect(bas).toContain("cubic-bezier");
  expect(bas).toContain("def path");
  expect(parseBas(bas).defs).toHaveLength(4);
  await pauseForVideo();
  await exported.getByRole("button", { name: "取消" }).click();
  await expect(exported).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(tracks.locator("[data-clip-id]")).toHaveCount(0);
  await expect(rows).toHaveCount(initialTracks);
  await expect(assets).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(page.video()).toBeTruthy();
  await holdEndFrame();
});

test.describe("DanmakuCut Parent Hierarchy (#28), BAS Export/Diagnostics (#29), and Subtitle Import (#30) E2E", () => {
  test("Issue #28: parent binding badge, lifecycle warning, canvas reference box, locate parent, cascade delete & Undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await createFreshProject(page, `e2e-parent-${Date.now()}`, "父子层级编排演示");

    // 1. 创建父级文本弹幕并设为 1500ms 时长（小于按钮默认 2000ms，用于触发子片段晚于父结束预警）
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const parentRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await parentRow.hover();
    await parentRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.getByRole("tab", { name: "内容" }).click();
    const contentInput = page.locator("#properties-tab-identity textarea").first();
    await contentInput.fill("父级容器标题");
    await contentInput.blur();

    await page.getByRole("tab", { name: "样式" }).click();
    const parentDurationInput = page.locator('#properties-tab-style input[type="number"]').first();
    await parentDurationInput.fill("1500");
    await parentDurationInput.press("Enter");
    await parentDurationInput.blur();

    // 2. 创建子级按钮弹幕（默认时长 > 2000ms）并绑定到父级文本片段
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const childRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await childRow.hover();
    await childRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option", { name: /父级容器标题/ }).click();

    // 校验时间轴父级角标、生命周期越界预警与画布父级参照框
    await expect(page.locator('[data-ui="clip-parent-badge"]')).toHaveCount(1);
    await expect(page.locator('[data-ui="parent-lifecycle-warning"]')).toContainText("晚于父片段结束");
    await expect(page.locator('[data-ui="parent-reference-box"]')).toBeVisible();
    await pauseForVideo();

    // 3. 点击「跳转并选中父片段」一键定位到父级文本片段
    await page.locator('[data-ui="locate-parent-clip"]').click();
    await expect(page.locator("#properties-tab-identity textarea").first()).toHaveValue("父级容器标题");
    await pauseForVideo();

    // 4. 右键删除父片段：验证级联清理悬空 parentClipId，预览零报错
    const parentTimelineClip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
    await parentTimelineClip.click({ button: "right" });
    await page.getByText("删除", { exact: true }).click();

    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(1);
    await expect(page.locator('[data-ui="clip-parent-badge"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="preview-error-banner"]')).toHaveCount(0);
    await pauseForVideo();

    // 5. 单次 Ctrl+Z 完整恢复父片段与子片段的父子绑定关系
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Control+z");
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(2);
    await expect(page.locator('[data-ui="clip-parent-badge"]')).toHaveCount(1);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #29: BAS export empty guard, file import & error line selection, cross-group error locate, one-click copy & .bas save", async ({
    page,
    context
  }, testInfo) => {
    test.setTimeout(120_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    const editorShell = await createFreshProject(page, `e2e-export-diag-${Date.now()}`, "导出预览与报错定位演示");

    // 1. 空时间轴打开导出弹窗：显示空态且禁用复制与导出按钮
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    await expect(exportDialog.locator('[data-ui="bas-export-empty"]')).toBeVisible();
    await expect(exportDialog.locator('[data-ui="bas-export-copy"]')).toBeDisabled();
    await expect(exportDialog.locator('[data-ui="bas-export-save"]')).toBeDisabled();
    await pauseForVideo();
    await exportDialog.getByRole("button", { name: "取消" }).click();

    // 2. 打开 BAS 导入弹窗：测试载入含语法错误的 .bas 文件并一键选中报错行，随后载入合法 .bas 文件导入
    await page.locator("[data-track-header-id]").first().click({ button: "right" });
    await page.getByText("导入 BAS 弹幕", { exact: true }).click();
    const importDialog = page.getByRole("dialog");
    await expect(importDialog).toBeVisible();

    const brokenBas = ['def text broken {', '  content = "测试"', "  fontSize = ???", "}"].join("\n");
    await importDialog.locator('[data-ui="bas-import-file-input"]').setInputFiles({
      name: "broken.bas",
      mimeType: "text/plain",
      buffer: Buffer.from(brokenBas, "utf8")
    });

    await expect(importDialog.locator('[data-ui="bas-import-error-line"]')).toContainText("fontSize = ???");
    await importDialog.locator('[data-ui="bas-import-locate-line"]').click();
    const selectedSlice = await importDialog.locator("#bas-import-source").evaluate((el: HTMLTextAreaElement) => {
      return el.value.slice(el.selectionStart, el.selectionEnd).trim();
    });
    expect(selectedSlice).toBe("fontSize = ???");
    await pauseForVideo();

    const validBas = [
      "def text root_title {",
      '  content = "主标题弹幕"',
      "  x = 25%",
      "  y = 30%",
      "  duration = 4s",
      "}"
    ].join("\n");
    await importDialog.locator('[data-ui="bas-import-file-input"]').setInputFiles({
      name: "valid.bas",
      mimeType: "text/plain",
      buffer: Buffer.from(validBas, "utf8")
    });
    await expect(importDialog.getByText("1 个对象")).toBeVisible();
    await importDialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(importDialog).toHaveCount(0);

    // 3. 新建子按钮绑定父级并打入分组，再隐藏父级轨道触发编译错误，验证点击报错跨组定位到子片段
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const btnRow = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await btnRow.hover();
    await btnRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator('[data-ui="parent-clip-select"]').click();
    await page.getByRole("option", { name: /主标题弹幕|root_title/ }).click();

    await page.getByRole("button", { name: "创建分组" }).click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="group"]')).toHaveCount(1);

    // 隐藏第 1 条承载父级文本的轨道，触发 Missing or hidden parent clip 诊断
    await page.locator("[data-track-header-id]").first().locator('button[aria-label="隐藏轨道"]').click();
    await expect(page.locator('[data-ui="preview-error-banner"]')).toBeVisible();
    await expect(page.locator('[data-ui="preview-error-banner"]')).toContainText("预览未同步最新修改");

    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    await expect(exportDialog.locator('[data-ui="bas-export-errors"]')).toBeVisible();
    await pauseForVideo();

    // 点击导出弹窗中的「定位片段」：自动关闭弹窗、钻入嵌套分组并选中出错子片段
    await exportDialog.locator('[data-ui="locate-diagnostic-clip"]').first().click();
    await expect(exportDialog).toHaveCount(0);
    await expect(page.locator('[data-ui="parent-lifecycle-warning"]')).toBeVisible();
    await pauseForVideo();

    // 返回主时间轴并恢复显示父轨道
    await page.getByRole("navigation", { name: "主时间轴" }).getByRole("button", { name: "主时间轴" }).click();
    await page.locator("[data-track-header-id]").first().locator('button[aria-label="显示轨道"]').click();
    await expect(page.locator('[data-ui="preview-error-banner"]')).toHaveCount(0);

    // 4. 再次打开导出弹窗：验证 BAS 代码预览、统计信息、一键复制与切换 .bas 扩展名保存
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    await expect(exportDialog.locator('[data-ui="bas-export-preview"]')).toHaveValue(/def text/);
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("2 个对象");

    await exportDialog.locator('[data-ui="bas-export-copy"]').click();
    await expect(exportDialog.locator('[data-ui="bas-export-copy"]')).toContainText("已复制");
    const clipboardCode = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardCode).toContain("主标题弹幕");
    expect(clipboardCode).not.toContain("obj_encoded_");
    await pauseForVideo();

    await exportDialog.locator("#export-file-name").fill("export-demo");
    await exportDialog.locator('[data-ui="bas-export-ext"]').click();
    await page.getByRole("option", { name: ".bas" }).click();

    const downloadPromise = page.waitForEvent("download");
    await exportDialog.locator('[data-ui="bas-export-save"]').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("export-demo.bas");
    const savedBas = fs.readFileSync((await download.path())!, "utf8");
    expect(parseBas(savedBas).defs.length).toBe(2);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #30: .srt (GBK encoding switch + offset) & bilingual .lrc batch import, shared style template & atomic Undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    const editorShell = await createFreshProject(page, `e2e-subtitle-${Date.now()}`, "字幕与双语歌词导入演示");

    // 1. 构造含真实 GBK 字节（"你好世界" = C4 E3 BA C3 CA C0 BD E7）与 HTML 标签的 .srt 文件
    const asciiPrefix = Buffer.from("1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>", "ascii");
    const gbkHelloWorld = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7]);
    const asciiSuffix = Buffer.from("</i>\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,500\r\nBAS Subtitle\r\n", "ascii");
    const gbkSrtBuffer = Buffer.concat([asciiPrefix, gbkHelloWorld, asciiSuffix]);

    await page.locator('[data-ui="import-subtitle-input"]').setInputFiles({
      name: "dialogue-gbk.srt",
      mimeType: "application/x-subrip",
      buffer: gbkSrtBuffer
    });

    const subDialog = page.locator('[data-ui="subtitle-import-dialog"]');
    await expect(subDialog).toBeVisible();
    await subDialog.locator('[data-ui="subtitle-encoding-select"]').click();
    await page.getByRole("option", { name: "GBK", exact: true }).click();
    await subDialog.locator('[data-ui="subtitle-start-offset"]').fill("0.5s");
    await expect(subDialog.locator('[data-ui="subtitle-preview-list"]')).toContainText("你好世界");
    await expect(subDialog.locator('[data-ui="subtitle-preview-list"]')).toContainText("00:01.500");
    await expect(subDialog.locator('[data-ui="subtitle-path-count"]')).toHaveCount(0);
    await expect(subDialog.locator('[data-ui="subtitle-animation-count"]')).toHaveCount(0);
    await pauseForVideo();

    await subDialog.locator('[data-ui="subtitle-import-confirm"]').click();
    await expect(subDialog).toHaveCount(0);

    // 验证仅创建 1 个共享样式模板资源，时间轴生成 2 个字幕片段
    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(1);
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(2);
    await pauseForVideo();

    // 2. 导入含同时间戳中日双语行与重复副歌时间戳的 .lrc 歌词文件
    const bilingualLrc = [
      "[ti:星海之歌]",
      "[00:01.00]君の名は",
      "[00:01.00]你的名字",
      "[00:03.00]",
      "[00:04.00][00:07.00]星空副歌"
    ].join("\n");

    await page.locator('[data-ui="import-subtitle-input"]').setInputFiles({
      name: "bilingual-song.lrc",
      mimeType: "text/plain",
      buffer: Buffer.from(bilingualLrc, "utf8")
    });

    await expect(subDialog).toBeVisible();
    await expect(subDialog.locator('[data-ui="subtitle-import-stats"]')).toContainText("3 条");
    await expect(subDialog.locator('[data-ui="subtitle-preview-list"]')).toContainText("君の名は");
    await expect(subDialog.locator('[data-ui="subtitle-preview-list"]')).toContainText("你的名字");
    await pauseForVideo();

    await subDialog.locator('[data-ui="subtitle-import-confirm"]').click();
    await expect(subDialog).toHaveCount(0);

    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(2);
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(5);

    // 3. 打开导出弹窗校验双语合并多行文本与全部 5 条延时 def text 均通过真实 public/bas.js 解析
    await editorShell.getByRole("button", { name: "导出", exact: true }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog.locator('[data-ui="bas-export-stats"]')).toContainText("5 个对象");
    const previewBas = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(previewBas).toContain("你好世界");
    expect(previewBas).toContain("君の名は\\n你的名字");
    expect(previewBas).not.toContain("obj_encoded_");
    expect(parseBas(previewBas).defs.length).toBe(5);
    await pauseForVideo();
    await exportDialog.getByRole("button", { name: "取消" }).click();

    // 4. 单次 Ctrl+Z 原子撤销整次 .lrc 导入（3 条歌词片段与对应共享模板资源一次完整回滚）
    await page.locator('[data-ui="timeline-tracks"]').click({ position: { x: 12, y: 12 } });
    await page.keyboard.press("Control+z");
    await expect(page.locator('[data-ui="resources-list"] .resource-item')).toHaveCount(1);
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id]')).toHaveCount(2);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
