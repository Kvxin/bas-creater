import { expect, test, type Locator, type Page } from "@playwright/test";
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

const readExportPreview = async (page: Page): Promise<string> => {
  const editorShell = page.locator('[data-ui="editor-shell"]');
  await editorShell.getByRole("button", { name: "导出", exact: true }).click();
  const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
  await expect(exportDialog).toBeVisible();
  const preview = exportDialog.locator('[data-ui="bas-export-preview"]');
  await expect(preview).toHaveValue(/def /);
  const code = await preview.inputValue();
  await pauseForVideo();
  await page.keyboard.press("Escape");
  await expect(exportDialog).toHaveCount(0);
  return code;
};

const getClipLeftPx = async (clip: Locator): Promise<number> =>
  clip.evaluate((el) => Number.parseFloat(getComputedStyle(el).left || "0"));

test.describe("DanmakuCut Button BVID (#37), Black Stroke (#38), and Multi-Select Batch Drag (#39) E2E", () => {
  test("Issue #37: button bvid target, BV+AV replacement preserving page/time, and playback click guard", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      (window as unknown as { __openCalls: string[] }).__openCalls = [];
      window.open = ((url?: string | URL) => {
        (window as unknown as { __openCalls: string[] }).__openCalls.push(String(url ?? ""));
        return null;
      }) as typeof window.open;
    });
    let popupOpened = false;
    page.on("popup", () => {
      popupOpened = true;
    });

    await createFreshProject(page, `e2e-bvid-${Date.now()}`, "BV 跳转按钮演示");

    // 1. 新建按钮弹幕上轨，切换「视频 (BV / AV)」，输入 BV1xx411c7mD
    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const btnRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await btnRow.hover();
    await btnRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();

    await page.locator('#properties-tab-identity input[placeholder*="按钮"]').fill("前往 BV 视频");
    await page.locator('[data-ui="button-target-type"]').click();
    await page.getByRole("option", { name: /BV \/ AV/ }).click();

    const videoIdInput = page.locator('[data-ui="button-target-av-id"]');
    await expect(videoIdInput).toHaveValue("");
    await videoIdInput.fill("BV1xx411c7mD");
    await videoIdInput.press("Enter");
    await expect(videoIdInput).toHaveValue("BV1xx411c7mD");

    await page.getByRole("tab", { name: "变换" }).click();
    const transformInputs = page.locator("#properties-tab-transform input");
    await transformInputs.nth(0).fill("20%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("40%");
    await transformInputs.nth(1).press("Enter");
    await pauseForVideo();

    // 2. 打开导出预览，确认包含 bvid = BV1xx411c7mD 与强制补齐的 page = 1，且真实 bas.js 解析为 objType = "av"
    const firstExport = await readExportPreview(page);
    expect(firstExport).toContain("bvid = BV1xx411c7mD");
    expect(firstExport).toContain("page = 1");
    expect(firstExport).not.toContain("av = 0");
    const firstParsed = parseBas(firstExport);
    expect(firstParsed.defs[0]!.attrs.target?.objType).toBe("av");
    expect(firstParsed.defs[0]!.attrs.target?.bvid).toBe("BV1xx411c7mD");

    // 3. 导入同时带 bvid 与 av（含 page = 2, time = 90s）的按钮，验证优先显示 BV；改填新 AV 后旧 BV 清除且分 P/时间不变
    await page.locator("[data-track-header-id]").first().click({ button: "right" });
    await page.getByText("导入 BAS 弹幕", { exact: true }).click();
    const importDialog = page.getByRole("dialog");
    await importDialog.locator("#bas-import-source").fill(
      [
        "def button dual_btn {",
        '  text = "双号改号"',
        "  x = 55%",
        "  y = 40%",
        "  duration = 5s",
        "  target = av {",
        "    bvid = BV1xx411c7mD",
        "    av = 1714157",
        "    page = 2",
        "    time = 90s",
        "  }",
        "}"
      ].join("\n")
    );
    await expect(importDialog.getByText("1 个对象")).toBeVisible();
    await importDialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(importDialog).toHaveCount(0);

    await page.getByRole("tab", { name: "内容" }).click();
    await expect(videoIdInput).toHaveValue("BV1xx411c7mD");
    await expect(page.locator('[data-ui="button-target-av-page"]')).toHaveValue("2");
    await expect(page.locator('[data-ui="button-target-av-time"]')).toHaveValue("01:30.000");
    await pauseForVideo();

    await videoIdInput.fill("av223344");
    await videoIdInput.press("Enter");
    await expect(videoIdInput).toHaveValue("223344");
    await expect(page.locator('[data-ui="button-target-av-page"]')).toHaveValue("2");
    await expect(page.locator('[data-ui="button-target-av-time"]')).toHaveValue("01:30.000");

    const secondExport = await readExportPreview(page);
    expect(secondExport.match(/bvid = BV1xx411c7mD/g)?.length ?? 0).toBe(1);
    expect(secondExport).toMatch(/text = "双号改号"[\s\S]*av = 223344[\s\S]*page = 2[\s\S]*time = 90s/);
    expect(secondExport).not.toContain("av = 1714157");

    // 4. 播放态点击 BV 按钮：不触发 window.open / 弹窗，不跳转播放头
    await page.locator('[data-ui="preview-panel"] button[title="从头播放"]').click();
    const bvBtn = page.locator("#danmaku .bas-danmaku-item-button", { hasText: "前往 BV 视频" });
    await expect(bvBtn).toBeVisible();
    await bvBtn.click();
    const openCalls = await page.evaluate(() => (window as unknown as { __openCalls: string[] }).__openCalls);
    expect(openCalls).toEqual([]);
    expect(popupOpened).toBe(false);
    await pauseForVideo();

    await page.locator('[data-ui="preview-panel"] button[title="暂停"]').click();
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #38: text pure black stroke renders via 0x000001 while persisted project keeps 0x000000", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    const workspace = `e2e-stroke-${Date.now()}`;
    const projectName = "纯黑描边修复演示";
    const editorShell = await createFreshProject(page, workspace, projectName);

    // 1. 新建文本弹幕上轨，设置文案、字号与位置
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const textRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await textRow.hover();
    await textRow.locator('button[aria-label="添加到新轨道"]').click();
    await page.getByRole("tab", { name: "内容" }).click();
    await page.locator("#properties-tab-identity textarea").first().fill("白字黑边测试");

    await page.getByRole("tab", { name: "变换" }).click();
    const transformInputs = page.locator("#properties-tab-transform input");
    await transformInputs.nth(0).fill("25%");
    await transformInputs.nth(0).press("Enter");
    await transformInputs.nth(1).fill("40%");
    await transformInputs.nth(1).press("Enter");

    // 2. 在样式页签验证默认文本色与描边色显示为大写 #FFFFFF（而非 16777215），设置字号 64、描边色 #000000、描边宽 2
    await page.getByRole("tab", { name: "样式" }).click();
    const fontSizeInput = page.locator('#properties-tab-style input[placeholder*="25px"]');
    await fontSizeInput.fill("64");
    await fontSizeInput.press("Enter");

    const textColorPickerBtn = page.locator('#properties-tab-style button[aria-label="Text color"]');
    const textColorInput = textColorPickerBtn.locator("..").locator("input");
    await expect(textColorInput).toHaveValue("#FFFFFF");

    // 输入非法颜色应回退，输入 0x00a1d6 应规范化为 #00A1D6，输入 #fff 应还原为 #FFFFFF
    await textColorInput.fill("not-a-color");
    await textColorInput.press("Enter");
    await expect(textColorInput).toHaveValue("#FFFFFF");
    await textColorInput.fill("0x00a1d6");
    await textColorInput.press("Enter");
    await expect(textColorInput).toHaveValue("#00A1D6");
    await textColorInput.fill("#fff");
    await textColorInput.press("Enter");
    await expect(textColorInput).toHaveValue("#FFFFFF");

    const strokePickerBtn = page.locator('#properties-tab-style button[aria-label="Stroke color"]');
    const strokeColorInput = strokePickerBtn.locator("..").locator("input");
    await expect(strokeColorInput).toHaveValue("#FFFFFF");
    await strokePickerBtn.click();
    const hexInput = page.locator('input[aria-label="Hex color"]');
    await hexInput.fill("000000");
    await hexInput.press("Enter");
    await page.keyboard.press("Escape");
    await expect(strokeColorInput).toHaveValue("#000000");

    const strokeWidthInput = page.locator('#properties-tab-style input[type="number"][step="0.5"]');
    await strokeWidthInput.fill("2");
    await strokeWidthInput.press("Enter");
    await pauseForVideo();

    // 3. 校验画布真实 DOM 渲染了 -webkit-text-stroke（2px rgb(0, 0, 1)），且导出代码为 0x000001
    const innerText = page.locator("#danmaku .bas-danmaku-item-text .bas-danmaku-item-inner").first();
    await expect(innerText).toBeVisible();
    await expect(async () => {
      const stroke = await innerText.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          width: style.getPropertyValue("-webkit-text-stroke-width").trim(),
          color: style.getPropertyValue("-webkit-text-stroke-color").trim()
        };
      });
      expect(stroke.width).toBe("2px");
      expect(stroke.color).toBe("rgb(0, 0, 1)");
    }).toPass({ timeout: 5000 });

    const exported = await readExportPreview(page);
    expect(exported).toContain("strokeWidth = 2");
    expect(exported).toContain("strokeColor = 0x000001");
    expect(exported).not.toContain("strokeColor = 0x000000");

    // 4. 返回项目列表刷盘并刷新重开，验证持久化 .basproj 与取色器仍保持纯黑 0 / #000000
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    const savedStrokeColor = await page.evaluate(async (dirName: string) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName);
      for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
        if (handle.kind === "file" && name.endsWith(".basproj")) {
          const text = await (await (handle as FileSystemFileHandle).getFile()).text();
          const data = JSON.parse(text) as {
            assets: Array<{ type: string; danmu?: { strokeColor?: unknown } }>;
            tracks: Array<{ clips: Array<{ overrides?: { strokeColor?: unknown } }> }>;
          };
          const clipOverride = data.tracks.flatMap((t) => t.clips)[0]?.overrides?.strokeColor;
          return clipOverride ?? data.assets.find((a) => a.type === "text")?.danmu?.strokeColor;
        }
      }
      return undefined;
    }, workspace);
    expect(savedStrokeColor).toBe(0);

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();
    await page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first().click();
    await page.getByRole("tab", { name: "样式" }).click();

    await expect(strokePickerBtn.locator("span")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    await expect(strokeColorInput).toHaveValue("#000000");
    await expect(innerText).toHaveCSS("-webkit-text-stroke-color", "rgb(0, 0, 1)");
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("Issue #39: multi-select horizontal drag skips locked track, clamps to 0, keeps selection for second drag & undoes in one step", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    const workspace = `e2e-batch-drag-${Date.now()}`;
    const projectName = "多选水平平移演示";
    const editorShell = await createFreshProject(page, workspace, projectName);

    // 1. 返回列表并在 OPFS 中写入含锁定参考轨 (0ms) 与两条字幕 (300ms, 900ms) 的合法 Schema v7 工程后重开
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.evaluate(async (dirName: string) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName);
      for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
        if (handle.kind === "file" && name.endsWith(".basproj")) {
          const fileHandle = handle as FileSystemFileHandle;
          const data = JSON.parse(await (await fileHandle.getFile()).text()) as Record<string, unknown>;
          data.assets = [
            { id: "res_ref", type: "text", binId: null, danmu: { id: "res_ref", type: "text", name: "锁定参考", content: "参考轨", x: "10%", y: "20%" } },
            { id: "res_s1", type: "text", binId: null, danmu: { id: "res_s1", type: "text", name: "字幕一", content: "字幕一", x: "20%", y: "50%" } },
            { id: "res_s2", type: "text", binId: null, danmu: { id: "res_s2", type: "text", name: "字幕二", content: "字幕二", x: "20%", y: "65%" } }
          ];
          data.tracks = [
            {
              id: "track_locked",
              name: "锁定参考轨",
              type: "danmu",
              visible: true,
              muted: false,
              locked: true,
              clips: [{ id: "clip_locked", kind: "resource", resourceId: "res_ref", trackId: "track_locked", startTime: 0, duration: 2400, keyframes: [] }]
            },
            {
              id: "track_sub",
              name: "字幕轨",
              type: "danmu",
              visible: true,
              muted: false,
              locked: false,
              clips: [
                { id: "clip_s1", kind: "resource", resourceId: "res_s1", trackId: "track_sub", startTime: 300, duration: 500, keyframes: [] },
                { id: "clip_s2", kind: "resource", resourceId: "res_s2", trackId: "track_sub", startTime: 900, duration: 1000, keyframes: [] }
              ]
            }
          ];
          const writable = await fileHandle.createWritable();
          await writable.write(JSON.stringify(data));
          await writable.close();
        }
      }
    }, workspace);

    await page.reload();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();

    const tracksArea = page.locator('[data-ui="timeline-tracks"]');
    const lockedClip = tracksArea.locator('[data-clip-id="clip_locked"]');
    const sub1Clip = tracksArea.locator('[data-clip-id="clip_s1"]');
    const sub2Clip = tracksArea.locator('[data-clip-id="clip_s2"]');
    const selectedClips = tracksArea.locator('[data-clip-id].outline-primary');
    await expect(lockedClip).toBeVisible();
    await expect(sub1Clip).toBeVisible();
    await expect(sub2Clip).toBeVisible();

    // 2. 关闭磁吸，Ctrl+Click 多选全部 3 条片段
    const snapToggle = page.locator('[data-ui="timeline-snap-toggle"]');
    if ((await snapToggle.getAttribute("aria-pressed")) === "true") {
      await snapToggle.click();
    }
    await expect(snapToggle).toHaveAttribute("aria-pressed", "false");

    await lockedClip.click();
    await sub1Clip.click({ modifiers: ["Control"] });
    await sub2Clip.click({ modifiers: ["Control"] });
    await expect(selectedClips).toHaveCount(3);
    await pauseForVideo();

    const initSub1Left = await getClipLeftPx(sub1Clip);
    const initSub2Left = await getClipLeftPx(sub2Clip);
    const pxPerMs = (initSub2Left - initSub1Left) / 600;
    expect(pxPerMs).toBeGreaterThan(0);

    const dragClipHorizontally = async (clip: Locator, deltaPx: number) => {
      const box = (await clip.boundingBox())!;
      const startX = box.x + box.width / 2;
      const startY = box.y + box.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + deltaPx, startY, { steps: 10 });
      await page.mouse.up();
    };

    // 3. 拖第二条字幕向左 500ms：锁定片段不阻挡且不动，两条字幕钳制落在 0ms / 600ms，选区保持 3 条
    await dragClipHorizontally(sub2Clip, -Math.round(500 * pxPerMs));
    await pauseForVideo();

    expect(await getClipLeftPx(lockedClip)).toBe(0);
    expect(await getClipLeftPx(sub1Clip)).toBe(0);
    expect(Math.abs((await getClipLeftPx(sub2Clip)) - 600 * pxPerMs)).toBeLessThanOrEqual(1);
    await expect(selectedClips).toHaveCount(3);

    // 4. 松手后直接再向右拖一次（400ms）：无需重新多选，两条字幕一起右移至 400ms / 1000ms
    await dragClipHorizontally(sub2Clip, Math.round(400 * pxPerMs));
    await pauseForVideo();

    expect(await getClipLeftPx(lockedClip)).toBe(0);
    expect(Math.abs((await getClipLeftPx(sub1Clip)) - 400 * pxPerMs)).toBeLessThanOrEqual(1);
    expect(Math.abs((await getClipLeftPx(sub2Clip)) - 1000 * pxPerMs)).toBeLessThanOrEqual(1);
    await expect(selectedClips).toHaveCount(3);

    // 5. 连续两次 Ctrl+Z：每次单步撤销整批平移
    await page.keyboard.press("Control+z");
    await expect(async () => {
      expect(await getClipLeftPx(sub1Clip)).toBe(0);
      expect(Math.abs((await getClipLeftPx(sub2Clip)) - 600 * pxPerMs)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    await page.keyboard.press("Control+z");
    await expect(async () => {
      expect(Math.abs((await getClipLeftPx(sub1Clip)) - initSub1Left)).toBeLessThanOrEqual(1);
      expect(Math.abs((await getClipLeftPx(sub2Clip)) - initSub2Left)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 5000 });
    await pauseForVideo();

    // 6. 原地单击仍切回单选
    await sub2Clip.click();
    await expect(selectedClips).toHaveCount(1);

    // 7. 轨道空白区拖拽框选：命中字幕轨两条片段，松手后不被 click 清空
    const tracksBox = (await tracksArea.boundingBox())!;
    const sub1Box = (await sub1Clip.boundingBox())!;
    const sub2Box = (await sub2Clip.boundingBox())!;
    const marqueeStartX = Math.max(tracksBox.x + 4, sub1Box.x - 10);
    const marqueeStartY = sub1Box.y + sub1Box.height + 24;
    const marqueeEndX = sub2Box.x + sub2Box.width + 10;
    const marqueeEndY = sub1Box.y + 6;
    await page.mouse.move(marqueeStartX, marqueeStartY);
    await page.mouse.down();
    await page.mouse.move(marqueeEndX, marqueeEndY, { steps: 8 });
    await expect(page.locator('[data-ui="timeline-marquee"]')).toBeVisible();
    await page.mouse.up();
    await expect(page.locator('[data-ui="timeline-marquee"]')).toHaveCount(0);
    await expect(selectedClips).toHaveCount(2);
    await pauseForVideo();

    // 普通单击空白区仍清空选区
    await page.mouse.click(marqueeEndX + 40, marqueeStartY);
    await expect(selectedClips).toHaveCount(0);

    // 8. Ctrl/Cmd+A 全选当前作用域全部 3 条片段；聚焦属性输入框时 Ctrl/Cmd+A 豁免不改时间轴选区
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${modKey}+KeyA`);
    await expect(selectedClips).toHaveCount(3);

    await sub2Clip.click();
    await expect(selectedClips).toHaveCount(1);
    await page.getByRole("tab", { name: "内容" }).click();
    const contentArea = page.locator("#properties-tab-identity textarea").first();
    await contentArea.click();
    await page.keyboard.press(`${modKey}+KeyA`);
    await expect(selectedClips).toHaveCount(1);

    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
