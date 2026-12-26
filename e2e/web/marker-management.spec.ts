import { expect, test } from "@playwright/test";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

const primaryUndoShortcut = process.platform === "darwin" ? "Meta+z" : "Control+z";
const primaryRedoShortcut = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

test.describe("DanmakuCut Marker management (#117) E2E", () => {
  test("names, drags, edits, navigates, filters, and selectively clears markers", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-marker-management-${Date.now()}`;
    const projectName = "标记管理测试";
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", err => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill(projectName);
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await expect(resourceRow).toBeVisible();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-ui="timebase-trigger"]').click();
    await page.locator('[data-ui="timebase-mode-milliseconds"]').click();
    const jumpInput = page.locator('[data-ui="timebase-jump-input"]');
    await jumpInput.fill("1000ms");
    await jumpInput.press("Enter");
    await page.locator('[data-ui="timeline-marker-toggle"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);

    const markerPopover = page.locator('[data-ui="timeline-marker-popover"]');
    await page.locator('[data-ui="timeline-marker-list-trigger"]').click();
    await expect(markerPopover).toBeVisible();
    await expect(markerPopover.locator('[data-marker-id]')).toHaveCount(1);

    await markerPopover.locator('[data-marker-edit]').click();
    await markerPopover.locator('[data-marker-edit-label]').fill("Chorus");
    await markerPopover.locator('input[aria-label="时间"]').fill("1500ms");
    await markerPopover.locator('[data-ui="timeline-marker-inline-save"]').click();
    await expect(markerPopover.locator('[data-marker-id]').first()).toContainText("Chorus");
    await page.keyboard.press("Escape");
    await expect(markerPopover).toHaveCount(0);
    await expect(page.locator('[data-ui="timeline-ruler-marker-label"]')).toHaveText("Chorus");

    const markerButton = page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]');
    await markerButton.click({ button: "right" });
    await expect(page.locator('[data-menu-action="marker.edit"]')).toBeVisible();
    await page.locator('[data-menu-action="marker.edit"]').click();
    const editDialog = page.locator('[data-ui="timeline-marker-edit-dialog"]');
    await expect(editDialog).toBeVisible();
    await editDialog.locator('[data-ui="timeline-marker-label-input"]').fill("Chorus Drop");
    await editDialog.locator('[data-ui="timeline-marker-time-input"]').fill("1750ms");
    await editDialog.locator('[data-ui="timeline-marker-edit-submit"]').click();
    await expect(editDialog).toHaveCount(0);
    await expect(page.locator('[data-ui="timeline-ruler-marker-label"]')).toHaveText("Chorus Drop");

    await page.locator('[data-ui="timebase-trigger"]').click();
    await jumpInput.fill("2000ms");
    await jumpInput.press("Enter");
    const markerBox = await markerButton.boundingBox();
    expect(markerBox).toBeTruthy();
    await page.mouse.move(markerBox!.x + markerBox!.width / 2, markerBox!.y + markerBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(markerBox!.x + markerBox!.width / 2 + 20, markerBox!.y + markerBox!.height / 2);
    await page.mouse.up();
    await expect(page.locator('[data-ui="timeline-marker-drag-tooltip"]')).toHaveCount(0);

    await page.locator('[data-ui="timeline-marker-list-trigger"]').click();
    await expect(markerPopover.locator('[data-marker-id]').first()).toContainText("00:02.000");
    await page.keyboard.press("Escape");

    const bypassMarkerBox = await markerButton.boundingBox();
    expect(bypassMarkerBox).toBeTruthy();
    await page.keyboard.down("Shift");
    await page.mouse.move(bypassMarkerBox!.x + bypassMarkerBox!.width / 2, bypassMarkerBox!.y + bypassMarkerBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(bypassMarkerBox!.x + bypassMarkerBox!.width / 2 + 17, bypassMarkerBox!.y + bypassMarkerBox!.height / 2);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await page.locator('[data-ui="timeline-marker-list-trigger"]').click();
    await expect(markerPopover.locator('[data-marker-id]').first()).toContainText("00:02.170");
    await page.keyboard.press("Escape");

    await page.locator('[data-ui="timeline-beat-trigger"]').click();
    await page.locator('[data-ui="beat-bpm-input"]').fill("120");
    await page.locator('[data-ui="beat-offset-input"]').fill("500");
    await page.locator('[data-ui="beat-end-input"]').fill("1500");
    await page.locator('[data-ui="beat-generate-submit"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(3);
    await page.keyboard.press("Escape");

    const editorShell = page.locator('[data-ui="editor-shell"]');
    await editorShell.locator('button[aria-label="返回项目列表"]').click();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    const persistedMarkers = await page.evaluate(async (dirName: string) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName);
      for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (handle.kind !== "file" || !name.endsWith(".basproj")) continue;
        const text = await (await (handle as FileSystemFileHandle).getFile()).text();
        const data = JSON.parse(text) as {
          timeline?: { markers?: Array<{ label?: string; timeMs: number }> };
        };
        return data.timeline?.markers ?? [];
      }
      return [];
    }, workspaceName);
    expect(persistedMarkers).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: "Chorus Drop", timeMs: 2170 })])
    );
    expect(persistedMarkers.filter(marker => marker.label === "beat")).toHaveLength(3);

    await page.reload();
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();
    await page.locator("article", { hasText: projectName }).first().click();
    await expect(editorShell).toBeVisible();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(3);
    await expect(page.locator('[data-ui="timeline-ruler-marker-label"]')).toHaveText("Chorus Drop");

    await page.locator('[data-ui="timebase-trigger"]').click();
    await jumpInput.fill("0ms");
    await jumpInput.press("Enter");
    await page.getByText("轨道列表").click();
    await page.keyboard.press("Shift+BracketRight");
    await expect(page.locator('[data-ui="preview-timecode-mode"]')).toHaveText("00:00:02.170");

    await page.locator('[data-ui="timeline-marker-list-trigger"]').click();
    await markerPopover.locator('[data-ui="timeline-marker-filter-manual"]').click();
    await expect(markerPopover.locator('[data-marker-id]')).toHaveCount(1);
    await markerPopover.locator('[data-ui="timeline-marker-filter-all"]').click();
    await expect(markerPopover.locator('[data-marker-id]')).toHaveCount(4);
    await markerPopover.locator('[data-ui="timeline-markers-clear-manual"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(0);
    await page.keyboard.press(primaryUndoShortcut);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(1);
    await page.keyboard.press(primaryRedoShortcut);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="manual"]')).toHaveCount(0);
    await expect(page.locator('[data-ui="timeline-ruler-marker"][data-marker-kind="beat"]')).toHaveCount(3);
    await markerPopover.locator('[data-ui="timeline-markers-clear-beats"]').click();
    await expect(page.locator('[data-ui="timeline-ruler-marker"]')).toHaveCount(0);

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
