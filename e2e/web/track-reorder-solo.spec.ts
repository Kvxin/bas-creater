import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

function createTestWavBuffer(durationSec = 1, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

test.describe("DanmakuCut Track Reorder & Audio Solo E2E (#79)", () => {
  test("reorders tracks via drag and context menu with sub-tracks intact, toggles audio Solo, and persists across reload", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-track-reorder-solo-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目进入编辑器
    await page.getByRole("button", { name: "新建项目" }).first().click();
    const projectName = "轨道重排与独奏演示";
    await page.locator("#project-name").fill(projectName);
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    // 2. 添加一条文本弹幕到新轨道，并为其添加摄像机子轨道
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const danmuRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await danmuRow.hover();
    await danmuRow.locator('button[aria-label="添加到新轨道"]').click();

    const mainBlocks = page.locator("[data-track-block-id]");
    await expect(mainBlocks).toHaveCount(2);
    const danmuTrackId = await mainBlocks.nth(1).getAttribute("data-track-block-id");
    expect(danmuTrackId).toBeTruthy();

    const danmuHeader = page.locator(`#timeline-track-header-${danmuTrackId}`);
    await danmuHeader.click({ button: "right" });
    await page.getByText("添加摄像机子轨道", { exact: true }).click();
    await expect(page.locator(`[data-track-block-id="${danmuTrackId}"] [data-sub-track-kind="camera"]`)).toHaveCount(1);

    // 3. 上传两个音频资源并分别添加到新轨道
    const audioInput = page.locator('[data-ui="resources-header"] input[accept="audio/*"]');
    const wavBytes = createTestWavBuffer(1);
    await audioInput.setInputFiles({ name: "bgm.wav", mimeType: "audio/wav", buffer: wavBytes });
    await expect(page.locator('[data-ui="resources-list"] .resource-item', { hasText: "bgm" })).toBeVisible();
    await audioInput.setInputFiles({ name: "vocal.wav", mimeType: "audio/wav", buffer: wavBytes });
    await expect(page.locator('[data-ui="resources-list"] .resource-item', { hasText: "vocal" })).toBeVisible();

    const bgmRow = page.locator('[data-ui="resources-list"] .resource-item', { hasText: "bgm" }).first();
    await bgmRow.hover();
    await bgmRow.locator('button[aria-label="添加到新轨道"]').click();

    const vocalRow = page.locator('[data-ui="resources-list"] .resource-item', { hasText: "vocal" }).first();
    await vocalRow.hover();
    await vocalRow.locator('button[aria-label="添加到新轨道"]').click();

    await expect(mainBlocks).toHaveCount(4);
    const initialOrder = await mainBlocks.evaluateAll((els) => els.map((el) => el.getAttribute("data-track-block-id")));
    const audio1Id = initialOrder[2]!;
    const audio2Id = initialOrder[3]!;
    expect(initialOrder[1]).toBe(danmuTrackId);
    await pauseForVideo();

    // 4. 拖拽轨道头将带摄像机子轨道的弹幕轨移到末尾，确认子轨道一并跟随
    const danmuDragBox = await danmuHeader.locator('[data-ui="track-drag-handle"]').boundingBox();
    const lastBlockBox = await mainBlocks.nth(3).boundingBox();
    expect(danmuDragBox && lastBlockBox).toBeTruthy();

    await page.mouse.move(danmuDragBox!.x + danmuDragBox!.width / 2, danmuDragBox!.y + danmuDragBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(lastBlockBox!.x + 40, lastBlockBox!.y + lastBlockBox!.height - 4, { steps: 6 });
    await expect(page.locator('[data-ui="track-drop-indicator"]')).toBeVisible();
    await page.mouse.up();

    const orderAfterDrag = await mainBlocks.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-track-block-id"))
    );
    expect(orderAfterDrag).toEqual([initialOrder[0], audio1Id, audio2Id, danmuTrackId]);
    await expect(page.locator(`[data-track-block-id="${danmuTrackId}"] [data-sub-track-kind="camera"]`)).toHaveCount(1);
    await pauseForVideo();

    // 5. 右键轨道头执行「上移轨道」，并验证单步撤销恢复拖拽后的顺序
    await danmuHeader.click({ button: "right" });
    await expect(page.getByText("下移轨道", { exact: true })).toHaveAttribute("data-disabled", "");
    await page.getByText("上移轨道", { exact: true }).click();
    const orderAfterMenuUp = await mainBlocks.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-track-block-id"))
    );
    expect(orderAfterMenuUp).toEqual([initialOrder[0], audio1Id, danmuTrackId, audio2Id]);

    await page.keyboard.press("ControlOrMeta+z");
    const orderAfterUndo = await mainBlocks.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-track-block-id"))
    );
    expect(orderAfterUndo).toEqual([initialOrder[0], audio1Id, audio2Id, danmuTrackId]);
    await pauseForVideo();

    // 6. 对 vocal 音轨开启 Solo，检查非 Solo 音轨片段在属性面板提示被屏蔽且 Solo 按钮高亮
    const audio2Header = page.locator(`#timeline-track-header-${audio2Id}`);
    const soloBtn2 = audio2Header.locator('[data-ui="track-solo-toggle"]');
    await soloBtn2.click();
    await expect(soloBtn2).toHaveAttribute("aria-pressed", "true");

    const audio1Clip = page.locator(`[data-timeline-track-id="${audio1Id}"] [data-clip-kind="resource"]`).first();
    await audio1Clip.click();
    await expect(page.locator('[data-ui="audio-track-silenced"]')).toBeVisible();

    const audio2Clip = page.locator(`[data-timeline-track-id="${audio2Id}"] [data-clip-kind="resource"]`).first();
    await audio2Clip.click();
    await expect(page.locator('[data-ui="audio-track-silenced"]')).toHaveCount(0);
    await pauseForVideo();

    // 7. 返回项目列表刷盘并刷新重开，验证轨道顺序与 Solo 状态持久保留
    const editorShell = page.locator('[data-ui="editor-shell"]');
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();

    const persistedOrder = await page
      .locator("[data-track-block-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-track-block-id")));
    expect(persistedOrder).toEqual([initialOrder[0], audio1Id, audio2Id, danmuTrackId]);
    await expect(page.locator(`#timeline-track-header-${audio2Id} [data-ui="track-solo-toggle"]`)).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await holdEndFrame();

    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
