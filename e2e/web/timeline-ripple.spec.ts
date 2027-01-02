import { expect, test, type Page } from "@playwright/test";
import type { useTimelineStore } from "../../src/stores/timeline";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../../src/types/timeline";
import { parseBas } from "../../tests/helpers/basParser";
import { createTestWavBuffer } from "../shared/fixtures";
import { holdEndFrame } from "../shared/pacing";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";

type Timeline = ReturnType<typeof useTimelineStore>;
type AppRoot = HTMLElement & { __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, Timeline> } } } } };
const mod = process.platform === "darwin" ? "Meta" : "Control";

async function openMultitrack(page: Page) {
  await installWebDirectoryPickerBridge(page, `ripple-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("跨轨剪辑");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  const header = page.locator('[data-ui="resources-header"]');
  const resources = page.locator('[data-ui="resources-list"] .resource-item');
  await header.locator('button[title="添加文本弹幕"]').click();
  await resources.first().hover();
  await resources.first().getByRole("button", { name: "添加到新轨道" }).click();
  await header.locator('input[accept*="audio/*"]').setInputFiles({
    name: "ripple.wav", mimeType: "audio/wav", buffer: createTestWavBuffer(8)
  });
  const audio = resources.filter({ hasText: "ripple" });
  await audio.hover();
  await audio.getByRole("button", { name: "添加到新轨道" }).click();

  // 使用实际导入的文本和 WAV 母版构造确定的边界；被验收动作一律从界面触发。
  await page.locator("#app").evaluate(root => {
    const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
    const text = timeline.tracks.find(t => t.type === "danmu" && t.clips.length)!.clips[0]!;
    const sound = timeline.tracks.find(t => t.type === "audio")!.clips[0]!;
    if (text.kind !== "resource" || sound.kind !== "resource") throw new Error("Missing test media");
    const track = (id: string, clips: TimelineClip[]): TimelineTrack => ({
      id, name: id, type: "danmu", visible: true, locked: false, clips
    });
    const clip = (id: string, trackId: string, startTime = 0, duration = 5000): TimelineResourceClip => ({
      ...text, id, trackId, startTime, duration, name: id, overrides: { content: id }
    });
    timeline.loadTimeline([
      track("main", [clip("parent", "main")]),
      track("kids", [{ ...clip("child", "kids"), parentClipId: "parent" }]),
      { ...track("depth", [{ ...clip("layer", "depth"), threeD: true }]), expanded: true, subTracks: [{
        id: "sub", kind: "camera", name: "camera", visible: true, locked: false,
        clips: [{ kind: "camera", id: "camera", trackId: "sub", startTime: 0, duration: 5000,
          cameraModel: "one-node", camera: { camX: 0, camY: 0, camZ: 0, fov: 60 }, scope: "targets",
          targetClipIds: ["layer"], inheritedTargets: { trackId: "depth", clipIds: ["layer"] }, keyframes: [] }]
      }] },
      track("edge", [clip("left", "edge", 0, 1000), clip("inside", "edge", 1000, 1000), clip("right", "edge", 3000, 1000)]),
      track("groups", [{ kind: "group", id: "group", name: "片头字幕", trackId: "groups", startTime: 500, duration: 3000,
        tracks: [track("inner", [clip("subtitle", "inner", 0, 3000)])] }]),
      { ...track("fixed", [clip("locked", "fixed", 3000, 1000)]), locked: true },
      { ...track("music", [{ ...sound, id: "wav", trackId: "music", startTime: 0, duration: 5000, sourceInMs: 500 }]), type: "audio" }
    ], { timeDisplayMode: "milliseconds", markers: [500, 1000, 2000, 3000, 4000].map(timeMs => ({ id: `m${timeMs}`, timeMs })) });
  });
  await expect(page.locator('[data-clip-id="camera"]')).toHaveCount(1);
  await expect(page.locator('[data-ui="timeline-ruler-marker"]')).toHaveCount(5);
  await expect(page.locator("#danmaku")).toContainText("parent");
}

const read = (page: Page) => page.locator("#app").evaluate(root => {
  const timeline = (root as AppRoot).__vue_app__.config.globalProperties.$pinia._s.get("timeline")!;
  return {
    lanes: Object.fromEntries(timeline.trackLanes.map(track => [track.id, track.clips])),
    markers: timeline.rootMarkers, time: timeline.currentTime, area: timeline.workArea, ids: timeline.selectedClipIds
  };
});

async function jump(page: Page, timeMs: number) {
  await page.locator('[data-ui="timebase-trigger"]').click();
  const input = page.locator('[data-ui="timebase-jump-input"]');
  await input.fill(`${timeMs}ms`);
  await input.press("Enter");
  await expect(input).toBeHidden();
  expect((await read(page)).time).toBe(timeMs);
}

const toolbar = (page: Page) => page.locator('[data-ui="timeline-edit-trigger"]').click();
const action = (page: Page, id: string) => page.locator(`[data-menu-action="timeline.${id}"]`);
const ruler = (page: Page) => page.locator(".time-ruler").click({ button: "right", position: { x: 70, y: 6 } });

function checkCut(lanes: Record<string, TimelineClip[]>, start: number, offset: number) {
  for (const lane of ["main", "kids", "depth", "sub", "music"]) {
    expect(lanes[lane]!.map(c => [c.startTime, c.duration])).toEqual([[0, 1000], [start, 5000 - offset]]);
  }
  expect(lanes.kids![1]!.parentClipId).toBe(lanes.main![1]!.id);
  expect(lanes.sub![1]!.targetClipIds).toEqual([lanes.depth![1]!.id]);
  expect(lanes.sub![1]!.inheritedTargets?.clipIds).toEqual([lanes.depth![1]!.id]);
  expect(lanes.music![1]!.sourceInMs).toBe(500 + offset);
  expect(lanes.fixed![0]!.startTime).toBe(3000);
}

async function checkExtractedAudio(page: Page) {
  const probe = await page.evaluateHandle(() => {
    const start = AudioBufferSourceNode.prototype.start;
    const starts: { offset: number; duration: number }[] = [];
    AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
      start.call(this, when, offset, duration);
      starts.push({ offset: offset ?? 0, duration: duration ?? 0 });
    };
    return { starts, restore: () => { AudioBufferSourceNode.prototype.start = start; } };
  });
  try {
    const play = page.locator(".preview-play-button");
    await play.click();
    await expect.poll(() => probe.evaluate(p => p.starts.length)).toBeGreaterThan(0);
    await play.click();
    // Playback begins at the join. Decode latency can advance the offset but never the original source end.
    const { offset, duration } = await probe.evaluate(p => p.starts[0]!);
    expect(offset).toBeGreaterThanOrEqual(3.5);
    expect(duration).toBeGreaterThan(0);
    expect(offset + duration).toBeCloseTo(5.5, 3);
  } finally {
    await probe.evaluate(p => p.restore());
    await probe.dispose();
  }
}

test("#159 插空两种模式、工作区提取和单步撤销重做：WAV、父子绑定、摄像机与标记", async ({ page }) => {
  test.setTimeout(100_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await openMultitrack(page);
  await toolbar(page);
  await expect(action(page, "extract")).toBeDisabled();
  await page.keyboard.press("Escape");
  await jump(page, 3000);
  await page.keyboard.press("KeyO");
  await jump(page, 1000);
  await page.keyboard.press("KeyI");
  const before = await read(page);
  expect(before.area).toEqual({ startMs: 1000, endMs: 3000 });
  for (const split of [false, true]) {
    if (split) await ruler(page);
    else await toolbar(page);
    await action(page, "insertBlank").click();
    await expect(page.locator('[data-ui="blank-keep"]')).toHaveAttribute("aria-checked", "true");
    await expect(page.locator('[data-ui="blank-markers"]')).toHaveAttribute("aria-checked", "true");
    if (split) await page.locator('[data-ui="blank-split"]').click();
    await page.locator("#blank-duration").fill("2s");
    await page.locator('[data-ui="blank-submit"]').click();
    await expect(page.locator('[data-ui="timeline-edit-status"]')).toContainText("1 条锁定轨道");
    const inserted = await read(page);
    const { lanes, markers, area } = inserted;
    expect(area).toEqual({ startMs: 3000, endMs: 5000 });
    expect(markers.map(m => m.timeMs)).toEqual([500, 3000, 4000, 5000, 6000]);
    expect(lanes.edge!.map(c => c.startTime)).toEqual([0, 3000, 5000]);
    expect(lanes.groups).toEqual(before.lanes.groups);
    if (split) {
      checkCut(lanes, 3000, 1000);
      await expect(page.locator('[data-ui="timeline-edit-status"]')).toContainText("1 个跨界分组：片头字幕");
    }
    else for (const id of ["main", "kids", "depth", "sub", "music", "fixed"]) expect(lanes[id]).toEqual(before.lanes[id]);
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => read(page)).toEqual(before);
    if (split) {
      await page.keyboard.press(`${mod}+Shift+z`);
      await expect.poll(() => read(page)).toEqual(inserted);
      await page.keyboard.press(`${mod}+z`);
      await expect.poll(() => read(page)).toEqual(before);
    }
  }
  await jump(page, 2000);
  const initial = await read(page);
  const areaBar = page.locator('[data-ui="timeline-work-area"]');
  await areaBar.click({ button: "right", position: { x: 22, y: 5 } });
  await action(page, "extract").click();
  await expect(areaBar).toHaveCount(0);
  const extracted = await read(page);
  expect(extracted.time).toBe(1000);
  expect(extracted.area).toBeNull();
  expect(extracted.markers.map(marker => marker.timeMs)).toEqual([500, 1000, 2000]);
  await expect(page.locator('[data-ui="timeline-ruler-marker"]')).toHaveCount(3);
  expect(extracted.lanes.edge!.map(c => [c.id, c.startTime])).toEqual([["left", 0], ["right", 1000]]);
  checkCut(extracted.lanes, 1000, 3000);
  expect(extracted.lanes.groups).toEqual(initial.lanes.groups);
  await expect(page.locator('[data-ui="timeline-edit-status"]')).toContainText("片头字幕");
  await expect(page.locator("#danmaku")).toContainText("right");
  await expect(page.locator("#danmaku")).not.toContainText("inside");
  await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出", exact: true }).click();
  const bas = await page.locator('[data-ui="bas-export-preview"]').inputValue();
  expect((await parseBas(bas)).defs.length).toBeGreaterThanOrEqual(9);
  expect(bas).not.toContain("inside");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-ui="bas-export-dialog"]')).toBeHidden();
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => read(page)).toEqual(initial);
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect.poll(() => read(page)).toEqual(extracted);
  await checkExtractedAudio(page);
  expect(errors).toEqual([]);
  await holdEndFrame();
});

test("#159 前后全选：键盘、菜单、焦点豁免、时长格式与标记开关", async ({ page }) => {
  test.setTimeout(80_000);
  await openMultitrack(page);
  await jump(page, 1000);
  const forward = ["parent", "child", "layer", "camera", "inside", "right", "group", "wav"];
  const backward = ["parent", "child", "layer", "camera", "left", "group", "wav"];
  await page.keyboard.press("KeyA");
  expect((await read(page)).ids).toEqual(forward);
  await page.keyboard.press("Shift+KeyA");
  expect((await read(page)).ids).toEqual(backward);
  await page.keyboard.press("Alt+KeyA");
  expect((await read(page)).ids).toEqual(backward);
  await page.keyboard.press(`${mod}+a`);
  expect((await read(page)).ids).toContain("locked");
  const all = (await read(page)).ids;
  await page.locator('[data-ui="preview-rate-trigger"]').click();
  const rateMenu = page.locator('[data-ui="preview-rate-menu"]');
  await expect(rateMenu).toBeVisible();
  for (const key of ["KeyA", "Shift+KeyA"]) {
    await page.keyboard.press(key);
    expect((await read(page)).ids).toEqual(all);
  }
  await page.keyboard.press("Escape");
  await expect(rateMenu).toBeHidden();
  await toolbar(page);
  await action(page, "selectForward").click();
  expect((await read(page)).ids).toEqual(forward);
  await page.locator('[data-ui="timebase-trigger"]').click();
  await expect(page.locator('[data-ui="timebase-popover"]')).toBeVisible();
  await page.keyboard.press("Shift+KeyA");
  expect((await read(page)).ids).toEqual(forward);
  await page.locator('[data-ui="timebase-jump-input"]').press("Shift+KeyA");
  expect((await read(page)).ids).toEqual(forward);
  await page.keyboard.press("Escape");
  await ruler(page);
  await action(page, "selectBackward").click();
  expect((await read(page)).ids).toEqual(backward);
  await page.locator('[data-ui="timebase-trigger"]').click();
  await page.locator('[data-ui="timebase-jump-input"]').press("KeyA");
  expect((await read(page)).ids).toEqual(backward);
  await page.keyboard.press("Escape");
  await page.locator('[data-ui="timeline-search-trigger"]').click();
  const search = page.locator('[data-ui="timeline-search-input"]');
  await search.press("KeyA");
  await search.press("Shift+KeyA");
  await expect(search).toHaveValue("aA");
  expect((await read(page)).ids).toEqual(backward);
  await search.press("Escape");
  await toolbar(page);
  await action(page, "insertBlank").click();
  const submit = page.locator('[data-ui="blank-submit"]');
  const input = page.locator("#blank-duration");
  for (const text of ["0s", "-3", "bad"]) {
    await input.fill(text);
    await expect(submit).toBeDisabled();
  }
  await input.fill("00:03.000");
  await expect(submit).toBeEnabled();
  await input.fill("500ms");
  await page.locator('[data-ui="blank-markers"]').click();
  await page.keyboard.press("KeyA");
  expect((await read(page)).ids).toEqual(backward);
  await submit.click();
  const result = await read(page);
  expect(result.markers.map(m => m.timeMs)).toEqual([500, 1000, 2000, 3000, 4000]);
  expect(result.lanes.edge!.map(c => c.startTime)).toEqual([0, 1500, 3500]);
  const sub = page.locator('[data-track-header-id="sub"]');
  await sub.locator('[data-ui="track-lock-toggle"]').click();
  await expect(sub).toHaveAttribute("data-track-locked", "true");
  const locked = await read(page);
  await toolbar(page);
  await action(page, "insertBlank").click();
  await page.locator('[data-ui="blank-split"]').click();
  await input.fill("500ms");
  await submit.click();
  await expect(page.locator('[data-ui="timeline-edit-status"]')).toContainText("需要更新锁定片段的引用");
  expect(await read(page)).toEqual(locked);
  await holdEndFrame();
});
