import { expect, test, type Page } from "@playwright/test";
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

  await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();
};

const jumpToTime = async (page: Page, value: string) => {
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const input = page.locator('[data-ui="preview-timecode-input"]');
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
};

const importBasOnNewTrack = async (page: Page, basSource: string) => {
  await page.getByRole("button", { name: "添加轨道" }).click();
  await page.locator('[data-track-header-id]:not([data-sub-track-kind])').last().click({ button: "right" });
  await page.getByText("导入 BAS 弹幕", { exact: true }).click();
  const importDialog = page.getByRole("dialog");
  await expect(importDialog).toBeVisible();
  await importDialog.locator("#bas-import-source").fill(basSource);
  await importDialog.getByRole("button", { name: "导入", exact: true }).click();
  await expect(importDialog).toHaveCount(0);
};

test.describe("DanmakuCut Canvas zIndex Hit Order, Active Range & Context Menu E2E (#78)", () => {
  test("unifies active [start, end) hit/marquee candidates, preserves timeline selection, and enables Select Layer Below only when overlapping", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-zindex-active-${Date.now()}`, "重叠候选区间与穿透演示");

    // 轨道 1：A 在 0-6s（zIndex = 0）；轨道 2：B 在 2-4s（zIndex = 10），两者在画布同一位置重叠
    await importBasOnNewTrack(
      page,
      [
        "def text text_a {",
        '  content = "底层A"',
        "  x = 30%",
        "  y = 35%",
        "  fontSize = 36",
        "  zIndex = 0",
        "  duration = 6s",
        "}"
      ].join("\n")
    );
    await importBasOnNewTrack(
      page,
      [
        "def text text_b {",
        '  content = "顶层B"',
        "  x = 30%",
        "  y = 35%",
        "  fontSize = 36",
        "  zIndex = 10",
        "  duration = 2s",
        "}"
      ].join("\n")
    );

    const timelineClips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(timelineClips).toHaveCount(2);

    // 将 B 的时间范围设置为 2000ms–4000ms（[2s, 4s)），对齐 Issue #78 评论中的回归场景
    await timelineClips.nth(1).click({ button: "right" });
    await page.getByText("查看详情", { exact: true }).click();
    const detailsDialog = page.getByRole("dialog");
    await expect(detailsDialog).toBeVisible();
    const startInput = detailsDialog.locator('input[type="number"]').nth(0);
    const durInput = detailsDialog.locator('input[type="number"]').nth(1);
    await startInput.fill("2000");
    await durInput.fill("2000");
    await durInput.press("Enter");
    await page.keyboard.press("Escape");
    await expect(detailsDialog).toHaveCount(0);
    const clipAId = (await timelineClips.nth(0).getAttribute("data-clip-id"))!;
    const clipBId = (await timelineClips.nth(1).getAttribute("data-clip-id"))!;
    expect(clipAId).toBeTruthy();
    expect(clipBId).toBeTruthy();

    // 记录 2s 时 B 的中心点击坐标与画布包围区，供 1s / 2s / 4s 同点点击与框选复用
    await jumpToTime(page, "2s");
    const targetA = page.locator(`.transform-target[data-clip-id="${clipAId}"]`);
    const targetB = page.locator(`.transform-target[data-clip-id="${clipBId}"]`);
    await expect(targetA).toBeVisible();
    await expect(targetB).toBeVisible();
    const boxB = (await targetB.boundingBox())!;
    const hitX = boxB.x + boxB.width / 2;
    const hitY = boxB.y + boxB.height / 2;

    const marqueeSelectOverlap = async () => {
      await page.mouse.move(boxB.x - 16, boxB.y - 16);
      await page.mouse.down();
      await page.mouse.move(boxB.x + boxB.width + 16, boxB.y + boxB.height + 16, { steps: 4 });
      await page.mouse.up();
    };

    // 1. t = 1s：B 尚未进入 [2s, 4s)，只有 A 活跃 -> 点击与框选均只命中 A，且「选择下层元素」禁用
    await jumpToTime(page, "1s");
    await expect(page.locator(".transform-target")).toHaveCount(1);
    await page.mouse.click(hitX, hitY);
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).not.toHaveClass(/outline-primary/);

    await marqueeSelectOverlap();
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).not.toHaveClass(/outline-primary/);

    await page.mouse.click(hitX, hitY, { button: "right" });
    const selectBelowItem = page.locator('[data-menu-action="canvas.selectLayerBelow"]');
    await expect(selectBelowItem).toBeVisible();
    await expect(selectBelowItem).toHaveAttribute("data-disabled", "");
    await page.mouse.click(10, 10);
    await pauseForVideo();

    // 2. t = 2s：A 与 B 均处于 [start, end) -> 点击同一点选 B；框选同时选 A 与 B；右键 B 可穿透选中 A
    await jumpToTime(page, "2s");
    await expect(page.locator(".transform-target")).toHaveCount(2);
    await page.mouse.click(hitX, hitY);
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(0)).not.toHaveClass(/outline-primary/);

    await marqueeSelectOverlap();
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);

    await page.mouse.click(hitX, hitY, { button: "right" });
    await expect(selectBelowItem).not.toHaveAttribute("data-disabled", "");
    await selectBelowItem.click();
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).not.toHaveClass(/outline-primary/);
    await pauseForVideo();

    // 3. 在时间轴选中 B 后拖至结束边界 t = 4s：保留时间轴对 B 的选中，但画布只剩 A 活跃
    await timelineClips.nth(1).click();
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);
    await jumpToTime(page, "4s");
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);
    await expect(page.locator(".transform-target")).toHaveCount(1);

    // t = 4s（B 结束边界，DOM 已由 bas.js 移除）：点击同一点与框选均只命中 A，且「选择下层元素」禁用
    await page.mouse.click(hitX, hitY);
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).not.toHaveClass(/outline-primary/);

    await marqueeSelectOverlap();
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await expect(timelineClips.nth(1)).not.toHaveClass(/outline-primary/);

    await page.mouse.click(hitX, hitY, { button: "right" });
    await expect(selectBelowItem).toHaveAttribute("data-disabled", "");
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("aligns zIndex hit order over background path, supports context-menu layer reorder with single-step Undo, track lock guard, and timeline locate", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-zindex-menu-${Date.now()}`, "画布层级右键编排演示");

    // 轨道 1（上轨）放高 zIndex=10 的小字；轨道 2（下轨）放 zIndex=0 的大面积背景矩形路径
    await importBasOnNewTrack(
      page,
      [
        "def text front_title {",
        '  content = "前景标题"',
        "  x = 30%",
        "  y = 35%",
        "  fontSize = 36",
        "  zIndex = 10",
        "  duration = 5s",
        "}"
      ].join("\n")
    );
    await importBasOnNewTrack(
      page,
      [
        "def path bg_card {",
        '  d = "M 0 0 H 100 V 100 H 0 Z"',
        '  viewBox = "0 0 100 100"',
        "  width = 320",
        "  height = 200",
        "  fillColor = 0x223355",
        "  x = 20%",
        "  y = 20%",
        "  zIndex = 0",
        "  duration = 5s",
        "}"
      ].join("\n")
    );

    const timelineClips = page.locator('[data-ui="timeline-tracks"] [data-clip-id]');
    await expect(timelineClips).toHaveCount(2);
    const textClipId = (await timelineClips.nth(0).getAttribute("data-clip-id"))!;
    const rectClipId = (await timelineClips.nth(1).getAttribute("data-clip-id"))!;

    const textTarget = page.locator(`.transform-target[data-clip-id="${textClipId}"]`);
    const rectTarget = page.locator(`.transform-target[data-clip-id="${rectClipId}"]`);
    await expect(textTarget).toBeVisible();
    await expect(rectTarget).toBeVisible();
    await expect(textTarget).toHaveAttribute("data-z-index", "10");
    await expect(rectTarget).toHaveAttribute("data-z-index", "0");

    // 先选中矩形（使其处于 selected 态），再点击标题重叠点：标题 zIndex=10 仍应胜出
    const rectBox = (await rectTarget.boundingBox())!;
    await page.mouse.click(rectBox.x + 12, rectBox.y + 12);
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);

    const textBox = (await textTarget.boundingBox())!;
    const overlapX = textBox.x + textBox.width / 2;
    const overlapY = textBox.y + textBox.height / 2;
    await page.mouse.click(overlapX, overlapY);
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await pauseForVideo();

    // 右键标题执行「置于底层」：标题 zIndex 降至 -1，再次点击重叠点改为选中矩形
    await page.mouse.click(overlapX, overlapY, { button: "right" });
    await page.locator('[data-menu-action="canvas.sendToBack"]').click();
    await expect(textTarget).toHaveAttribute("data-z-index", "-1");

    await page.mouse.click(overlapX, overlapY);
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);
    await pauseForVideo();

    // Ctrl+Z 单步撤销：标题恢复 zIndex=10，点击重叠点重新选中标题
    await page.keyboard.press("Control+z");
    await expect(textTarget).toHaveAttribute("data-z-index", "10");
    await page.mouse.click(overlapX, overlapY);
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await pauseForVideo();

    // 锁定文本所在轨道：画布右键菜单禁用层序编排/剪切/删除，但允许「在时间轴中定位」
    const textTrackHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').nth(1);
    await textTrackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(textTrackHeader).toHaveAttribute("data-track-locked", "true");

    // 先点选中矩形，再右键锁定轨道上的标题，测试层序禁用与「在时间轴中定位」
    await page.mouse.click(rectBox.x + 12, rectBox.y + 12);
    await expect(timelineClips.nth(1)).toHaveClass(/outline-primary/);

    await page.mouse.click(overlapX, overlapY, { button: "right" });
    await expect(page.locator('[data-menu-action="canvas.sendToBack"]')).toHaveAttribute("data-disabled", "");
    await expect(page.locator('[data-menu-action="canvas.sendBackward"]')).toHaveAttribute("data-disabled", "");
    await expect(page.locator('[data-menu-action="clip.cut"]')).toHaveAttribute("data-disabled", "");
    await expect(page.locator('[data-menu-action="clip.delete"]')).toHaveAttribute("data-disabled", "");
    const locateItem = page.locator('[data-menu-action="clip.locate"]');
    await expect(locateItem).not.toHaveAttribute("data-disabled", "");
    await locateItem.click();
    await expect(timelineClips.nth(0)).toHaveClass(/outline-primary/);
    await holdEndFrame();

    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
