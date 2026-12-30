import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { normalizeProjectData, serializeProjectData } from "../../src/core/projectSchema";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../../src/types/timeline";
import { parseBas } from "../../tests/helpers/basParser";
import { buildSeededProjectData } from "../shared/fixtures";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";

const project = () => {
  const track = (item: TimelineClip): TimelineTrack => ({
    id: item.trackId, type: "danmu", name: item.id, clips: [item], visible: true, muted: false, locked: false
  });
  const clip = (id: string, startTime: number, duration: number, extra: Partial<TimelineResourceClip> = {}) =>
    track({ id, trackId: `lane_${id}`, resourceId: `r_${id}`, kind: "resource", startTime, duration, ...extra });
  const group = (id: string, tracks: TimelineTrack[], duration: number) =>
    track({ id, trackId: `lane_${id}`, name: id, kind: "group", startTime: 1000, tracks, duration });
  const inner = group("inner", [
    clip("action", 1500, 2000),
    clip("drawing", 500, 3500, { parentClipId: "caption" }),
    clip("caption", 1000, 2000, { keyframes: [{ id: "edit", timeMs: 500, properties: { content: "Next" } }] })
  ], 4000);
  const assets = [
    { id: "r_intro", type: "text", content: "Intro", fontFamily: "Custom Font" },
    { id: "r_drawing", type: "path", name: "Contour", d: `M0 0${" L20 10 L3 20".repeat(810)}Z`, width: 60 },
    { id: "r_caption", type: "text", content: "Caption" },
    { id: "r_action", type: "button", text: "Click", name: "Action" }
  ].map(danmu => ({ id: danmu.id, type: danmu.type, binId: null, danmu }));
  return serializeProjectData(normalizeProjectData({
    ...buildSeededProjectData(), assets,
    tracks: [group("outer", [inner], 5000), clip("intro", 0, 6000)]
  }));
};

test("#138 BAS export: inspect heavy clips and warnings, change scope, copy, save and navigate peaks", async ({
  page, context
}) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("./");
  await page.locator('input[accept*=".basproj"]').setInputFiles({
    name: "profile.basproj", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project()))
  });
  const open = page.getByRole("button", { name: "导出", exact: true });
  await open.click();
  const timeline = await page.evaluateHandle(() => {
    type AppRoot = { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, ReturnType<typeof useTimelineStore>> } } } } };
    return (document.querySelector("#app") as unknown as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
  });
  const dialog = page.locator('[data-ui="bas-export-dialog"]');
  const preview = dialog.locator('[data-ui="bas-export-preview"]');
  const check = dialog.getByRole("tab", { name: /体量与并发体检/ });
  const peak = dialog.locator('[data-ui="profile-peak"]');
  const rows = dialog.locator('[data-ui="profile-row"]');
  const notices = dialog.locator('[data-ui="profile-notice"]');
  const scope = async (name: RegExp) => {
    await dialog.locator('[data-ui="bas-export-scope"]').click();
    await page.getByRole("option", { name }).click();
  };
  const full = await preview.inputValue();
  expect(parseBas(full).defs).toHaveLength(4);
  await expect(check).toBeVisible();
  await expect(check).toContainText("6");
  await check.click();
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText("Contour");
  await expect(peak).toHaveText("4");
  await expect(dialog.locator('[data-ui="profile-defs"]')).toHaveText("4");
  await expect(dialog.locator('[data-ui="profile-sets"]')).toHaveText(String(full.match(/\bset /g)!.length));
  await dialog.getByRole("button", { name: /峰值时的 4 个片段/ }).click();
  const active = page.locator('[data-slot="popover-content"]');
  await expect(active.getByRole("button")).toHaveCount(4);
  await expect(active).toContainText("Contour");
  await page.keyboard.press("Escape");
  await expect(active).toBeHidden();
  await expect(dialog.getByText("00:03.500", { exact: true })).toBeVisible();
  await expect(notices.filter({ hasText: "innerHTML" })).toHaveCount(1);
  await expect(notices.filter({ hasText: "Contour" })).toHaveCount(3);
  await expect(notices.filter({ hasText: "Action" })).toHaveCount(1);
  await expect(notices.filter({ hasText: "Custom Font" })).toHaveCount(1);
  await expect(dialog.locator('[data-ui="profile-bucket"]')).toHaveCount(60);
  await dialog.locator('[data-ui="bas-export-copy"]').click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(full);
  await pauseForVideo();
  await rows.first().getByRole("button", { name: /定位片段/ }).click();
  await expect(dialog).toBeHidden();
  expect(await timeline.evaluate(t => [t.selectedClipId, ...t.activeGroupPath])).toEqual(["drawing", "outer", "inner"]);
  await open.click();
  await expect(preview).toHaveValue(full);
  await check.click();
  await scope(/选中片段/);
  await expect(dialog.locator('[data-ui="bas-export-errors"]')).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(dialog.locator('[data-ui="bas-export-save"]')).toBeDisabled();
  await scope(/当前分组/);
  await expect(peak).toHaveText("3");
  await expect(rows).toHaveCount(3);
  await expect(notices.filter({ hasText: "Custom Font" })).toHaveCount(0);
  await expect(dialog.getByText("00:01.000", { exact: true })).toBeVisible();
  const chars = rows.first().locator('[data-ui="profile-chars"]');
  const initialRow = await chars.innerText();
  await dialog.locator('[data-ui="bas-export-compact"]').click();
  await expect(chars).toBeVisible();
  await expect(chars).not.toHaveText(initialRow);
  await dialog.locator('[data-ui="bas-export-rebase-zero"]').click();
  await expect(dialog.getByText("00:03.500", { exact: true })).toBeVisible();
  await dialog.locator('[data-ui="profile-jump"]').click();
  await expect(dialog).toBeHidden();
  expect(await timeline.evaluate(t => [t.currentTime, ...t.activeGroupPath])).toEqual([1500, "outer", "inner"]);
  await page.locator('[data-ui="timeline-tracks"] [data-clip-id="action"]').click();
  await timeline.evaluate(t => t.setWorkArea(1250, 2500));
  await open.click();
  await check.click();
  await scope(/选中片段/);
  await expect(rows).toHaveCount(1);
  await expect(peak).toHaveText("1");
  await expect(notices).toHaveCount(1);
  await expect(notices).toContainText("Action");
  await scope(/工作区/);
  await expect(rows).toHaveCount(3);
  await expect(notices.filter({ hasText: "Contour" })).toHaveCount(2);
  await expect(dialog.getByText("00:00.250", { exact: true })).toBeVisible();
  await dialog.locator('[data-ui="profile-jump"]').click();
  await expect(dialog).toBeHidden();
  expect(await timeline.evaluate(t => [t.currentTime, ...t.activeGroupPath])).toEqual([1500, "outer", "inner"]);
  await open.click();
  await check.click();
  await scope(/工作区/);
  await timeline.evaluate(t => t.setWorkArea(0, 400));
  await expect(dialog.locator('[data-ui="bas-export-empty"]')).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(dialog.locator('[data-ui="bas-export-copy"]')).toBeDisabled();
  await scope(/完整工程/);
  await expect(peak).toHaveText("4");
  const bucket = dialog.locator('[data-ui="profile-bucket"]').nth(36);
  await bucket.hover();
  await expect(dialog.locator('[data-ui="profile-hover"]')).toContainText(/00:03\.600.*00:03\.700.*4/);
  await bucket.click();
  await expect(dialog).toBeHidden();
  expect(await timeline.evaluate(t => [t.currentTime, ...t.activeGroupPath])).toEqual([3600]);
  await open.click();
  await check.click();
  await dialog.locator('[data-ui="profile-jump"]').click();
  await expect(dialog).toBeHidden();
  expect(await timeline.evaluate(t => t.currentTime)).toBe(3500);
  await open.click();
  await check.click();
  const download = page.waitForEvent("download");
  await dialog.locator('[data-ui="bas-export-save"]').click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(full);
  await expect(dialog).toBeHidden();
  await timeline.dispose();
  await holdEndFrame();
  expect(errors).toEqual([]);
});
