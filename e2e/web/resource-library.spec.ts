import { expect, test, type Page } from "@playwright/test";
import { createTestWavBuffer } from "../shared/fixtures";
import { installWebDirectoryPickerBridge, selectProjectFolder } from "./helpers/fsaBridge";
import type { useAssetsStore } from "../../src/stores/assets";
import type { useAudioStore } from "../../src/stores/audio";
import type { useDanmuStore } from "../../src/stores/danmu";

const rows = (page: Page) => page.locator('[data-ui="resources-list"] .resource-item');
const search = (page: Page) => page.locator('[data-ui="resources-header"] input[type="text"]');
const toggleLayout = (page: Page) => page.getByRole("button", { name: /切换为(网格|列表)布局/ }).click();

async function populate(page: Page) {
  await page.goto("./?sandbox=1");
  await expect(search(page)).toBeVisible();
  await page.evaluate(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    const store = app.config.globalProperties.$pinia._s.get("assets") as ReturnType<typeof useAssetsStore>;
    const op = store.createBin("片头");
    const nested = store.createBin("副歌", op.id);
    store.upsertAsset({ id: "line", type: "text", binId: nested.id,
      danmu: { id: "line", type: "text", content: "深层歌詞" } });
    store.upsertAsset({ id: "jump", type: "button", binId: nested.id,
      danmu: { id: "jump", type: "button", text: "深层按钮" } });
    store.upsertAsset({ id: "star", type: "path", binId: null, danmu: {
      id: "star", type: "path", name: "C3", durationMs: 2000, d: "M5 5L25 5L15 25Z", fillColor: 0x123abc
    } });
    store.upsertAsset({ id: "title", type: "text", binId: null, danmu: {
      id: "title", type: "text", name: "A1", durationMs: 3000, content: "First\nSecond\nThird", color: 0xff8800
    } });
    store.upsertAsset({ id: "button", type: "button", binId: null, danmu: {
      id: "button", type: "button", name: "B2", durationMs: 1000, text: "Go", fillColor: 0x336699, textAlpha: 0.5
    } });
  });
  await expect(rows(page)).toHaveCount(3);
}

test("#156 列表与网格共用三列排序和真实样式", async ({ page }) => {
  await populate(page);
  const order = () => rows(page).locator('[title*="双击编辑"]').allTextContents();
  async function checkThumbnails() {
    const preview = (name: string) => rows(page).filter({ hasText: name }).locator('[data-ui="resource-thumbnail"]');
    await expect(preview("C3").locator("svg")).toHaveAttribute("viewBox", "5 5 20 20");
    await expect(preview("C3").locator("path")).toHaveAttribute("d", "M5 5L25 5L15 25Z");
    await expect(preview("C3").locator("path")).toHaveCSS("fill", "rgb(18, 58, 188)");
    await expect(preview("A1")).toHaveText("First Second");
    await expect(preview("A1").locator("span")).toHaveCSS("color", "rgb(255, 136, 0)");
    await expect(preview("B2").locator("span")).toHaveCSS("background-color", "rgb(51, 102, 153)");
    await expect(preview("B2").locator("span")).toHaveCSS("color", "rgba(0, 0, 0, 0.5)");
  }
  for (const column of ["名称", "类型", "时长"]) {
    await page.locator("th").getByRole("button", { name: column }).click();
    const asc = await order();
    if (column === "名称") expect(asc).toEqual(["A1", "B2", "C3"]);
    if (column === "时长") expect(asc).toEqual(["B2", "C3", "A1"]);
    await checkThumbnails();
    await toggleLayout(page);
    expect(await order()).toEqual(asc);
    await checkThumbnails();
    await page.getByRole("button", { name: "素材排序" }).click();
    await page.getByRole("button", { name: column, exact: true }).click();
    const desc = [...asc].reverse();
    expect(await order()).toEqual(desc);
    await checkThumbnails();
    await toggleLayout(page);
    expect(await order()).toEqual(desc);
  }
});

test("#156 窄面板下名称和路径可见，支持就地改名与上一级", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("danmakucut-workspace-layout-v1", JSON.stringify({ leftWidth: 180 }));
    localStorage.setItem("vueuse-color-scheme", "light");
  });
  await populate(page);
  const name = rows(page).first().locator('[title*="双击编辑"]');
  await expect(name).toBeVisible({ timeout: 2500 });
  expect(await name.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(44);
  await expect(rows(page).first().locator('[data-ui="resource-thumbnail"]')).toHaveCSS("width", "20px");
  await name.dblclick();
  const edit = rows(page).locator("input");
  await expect(edit).toBeFocused();
  await edit.fill("logo");
  await edit.press("Enter");
  await expect(name).toHaveText("logo");
  await search(page).fill("深层");
  const path = rows(page).first().getByRole("button", { name: "片头 / 副歌" });
  await expect(path).toBeVisible();
  await path.click();
  await page.getByRole("button", { name: "上一级", exact: true }).click();
  await expect(page.locator("[data-bin-id]")).toContainText("副歌");
});

test("#156 根目录从正文搜到深层未命名素材并按路径定位", async ({ page }) => {
  await populate(page);
  await search(page).fill(" 深层 ");
  await expect(rows(page)).toHaveCount(2, { timeout: 3000 });
  const tabs = page.locator('[data-ui="resources-tabs"] button');
  await tabs.nth(2).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("深层按钮");
  await tabs.first().click();
  await toggleLayout(page);
  await rows(page).first().getByRole("button", { name: "片头 / 副歌" }).click();
  await expect(search(page)).toHaveValue("");
  await expect(rows(page)).toHaveCount(2);
  const nav = page.getByRole("navigation", { name: "素材箱" });
  await nav.getByText("片头").click();
  const folder = page.locator("[data-bin-id]", { hasText: "副歌" });
  await expect(folder).toContainText("2");
  await folder.press("Enter");
  await expect(rows(page)).toHaveCount(2);
  await nav.getByText("根目录").click();
  await expect(rows(page)).toHaveCount(3);
});

test("#156 时间轴选中其他箱的素材时，归档范围仅包含可见选区", async ({ page }) => {
  await populate(page);
  const items = rows(page);
  await items.nth(1).click();
  await expect(page.locator("#properties-tab-identity textarea")).toHaveValue("First\nSecond\nThird");
  await page.evaluate(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    const danmu = app.config.globalProperties.$pinia._s.get("danmu") as ReturnType<typeof useDanmuStore>;
    danmu.select("line");
  });
  await items.first().click({ modifiers: ["Control"] });
  await items.first().dragTo(page.locator("[data-bin-id]"));
  await page.locator("[data-bin-id]").dblclick();
  await expect(items).toHaveCount(1, { timeout: 3000 });
  await expect(page.locator("[data-bin-id]")).toContainText("2");
});

test("#156 多选归档、回退、文件夹菜单与时间轴原生拖放", async ({ page }) => {
  test.setTimeout(100_000);
  await populate(page);
  const items = rows(page);
  const bin = (name: string) => page.locator("[data-bin-id]", { hasText: name });
  const root = page.getByRole("navigation", { name: "素材箱" }).getByText("根目录");
  const op = bin("片头");
  await items.first().click();
  await items.last().click({ modifiers: ["Control"] });
  await expect(page.locator('.resource-item[aria-selected="true"]')).toHaveCount(2);
  await items.first().dragTo(op);
  await expect(items).toHaveCount(1);
  await expect(op).toContainText("4");
  await page.keyboard.press("Control+z");
  await expect(items).toHaveCount(3);
  await expect(op).toContainText("2");
  await items.nth(1).dragTo(op);
  await op.dblclick();
  await expect(items).toHaveCount(1);
  await items.first().dragTo(root);
  await expect(items).toHaveCount(0);
  await root.click();
  await toggleLayout(page);
  await items.first().click();
  await items.last().click({ modifiers: ["Shift"] });
  await expect(page.locator('.resource-item[aria-pressed="true"]')).toHaveCount(3);
  await items.first().dragTo(op);
  await expect(items).toHaveCount(0);
  await op.dblclick();
  await items.first().click();
  await items.last().click({ modifiers: ["Shift"] });
  await items.last().dragTo(root);
  await expect(items).toHaveCount(0);
  await bin("副歌").dragTo(root);
  await root.click();
  await bin("副歌").dragTo(op);
  await expect(bin("副歌")).toHaveCount(0);
  await op.click({ button: "right" });
  await page.getByText("重命名", { exact: true }).click();
  const name = page.locator("#resource-bin-name");
  await name.fill("  ");
  await name.press("Enter");
  await expect(page.getByRole("alert")).toContainText("请输入素材箱名称");
  await name.fill("归档");
  await name.press("Enter");
  await bin("归档").click({ button: "right" });
  await page.getByText("移动素材箱", { exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByText(/副歌/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await items.first().click();
  await items.last().click({ modifiers: ["Control"] });
  await items.last().click({ button: "right" });
  await page.getByText("移动到素材箱…", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "归档", exact: true }).click();
  await expect(items).toHaveCount(1);
  await bin("归档").click({ button: "right" });
  await page.getByText("删除", { exact: true }).last().click();
  await page.getByRole("dialog").getByRole("button", { name: "删除" }).click();
  await expect(items).toHaveCount(3);
  await expect(bin("副歌")).toContainText("2");
  await bin("副歌").dragTo(bin("副歌"));
  await expect(bin("副歌")).toContainText("2");
  await items.first().click();
  await items.last().click({ modifiers: ["Shift"] });
  const payload = await page.evaluateHandle(() => {
    const data: string[] = [];
    document.addEventListener("drop", event => {
      const transfer = event.dataTransfer!;
      data.push(transfer.getData("application/json"), transfer.getData("application/x-danmakucut-asset-ids"));
    }, { once: true, capture: true });
    return data;
  });
  await items.filter({ hasText: "A1" }).dragTo(page.locator("[data-timeline-track-id]").first(), {
    targetPosition: { x: 40, y: 15 }
  });
  await expect(page.locator("[data-timeline-track-id] [data-clip-id]")).toHaveCount(1);
  const [timeline, library] = await payload.jsonValue();
  expect(JSON.parse(timeline!)).toEqual({ id: "title", type: "text", name: "A1", durationMs: 3000,
    content: "First\nSecond\nThird", color: 0xff8800 });
  expect(JSON.parse(library!).sort()).toEqual(["button", "star", "title"]);
  await expect(items).toHaveCount(3);
});

test("#156 音频选择、进度、切换与时间轴互斥", async ({ page }) => {
  await installWebDirectoryPickerBridge(page, `library-${Date.now()}`);
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("试听");
  await selectProjectFolder(page);
  await page.getByRole("button", { name: "创建项目" }).click();
  for (const name of ["one.wav", "two.wav"]) {
    await page.locator('[data-ui="resources-header"] input[accept*="audio/*"]').setInputFiles({
      name, mimeType: "audio/wav", buffer: createTestWavBuffer(8)
    });
    await expect(rows(page).filter({ hasText: name })).toBeVisible();
  }
  const first = rows(page).first();
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true", { timeout: 3000 });
  await expect(page.getByText("已选中: one.wav")).toBeVisible();
  const player = page.locator('[data-ui="resources-list"] audio');
  const audition = (index: number) => rows(page).nth(index).getByRole("button", { name: "试听", exact: true });
  const paused = () => player.evaluate(el => (el as HTMLAudioElement).paused);
  await expect(player).toHaveCount(1);
  // Simulate a rejected play() on the same element, then retry using the native implementation.
  await player.evaluate(el => {
    const media = el as HTMLAudioElement;
    const play = media.play;
    media.play = () => {
      media.play = play;
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    };
  });
  await audition(0).press("Enter");
  await expect(page.getByRole("alert")).toContainText("无法试听");
  await expect(player).not.toHaveAttribute("src");
  await first.hover();
  await audition(0).click();
  await expect.poll(paused).toBe(false);
  await expect(page.getByRole("alert")).toHaveCount(0);
  const source = await player.getAttribute("src");
  expect(source).toMatch(/^blob:/);
  const mute = page.locator('[data-ui="monitor-mute"]');
  await mute.click();
  await expect(player).toHaveJSProperty("muted", true, { timeout: 2000 });
  await mute.click();
  await expect(player).toHaveJSProperty("muted", false);
  const bar = first.getByRole("button", { name: "试听进度" });
  await bar.click();
  await expect.poll(() => player.evaluate(el => (el as HTMLAudioElement).currentTime)).toBeGreaterThan(3);
  await first.getByRole("button", { name: "暂停试听" }).click();
  expect(await paused()).toBe(true);
  await toggleLayout(page);
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await audition(0).press("Enter");
  await expect.poll(paused).toBe(false);
  await rows(page).last().hover();
  await audition(1).click();
  await expect(player).not.toHaveAttribute("src", source!);
  await expect.poll(paused).toBe(false);
  await expect(first.getByRole("button", { name: "暂停试听" })).toHaveCount(0);
  await player.evaluate(el => { (el as HTMLAudioElement).currentTime = 7.95; });
  await expect(player).not.toHaveAttribute("src");
  await first.hover();
  await first.getByRole("button", { name: "添加到新轨道" }).click();
  await audition(0).click();
  await expect.poll(paused).toBe(false);
  await page.locator(".preview-play-button").click();
  await expect.poll(paused).toBe(true);
  await expect(audition(0)).toBeDisabled();
  await page.locator(".preview-play-button").click();
  await expect(audition(0)).toBeEnabled();
  await audition(0).press("Enter");
  await expect.poll(paused).toBe(false);
  const audio = await page.evaluateHandle(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    return app.config.globalProperties.$pinia._s.get("audio") as ReturnType<typeof useAudioStore>;
  });
  await audio.evaluate(store => {
    const [old, second] = store.audioResources;
    store.replaceAll([{ ...old!, url: URL.createObjectURL(old!.file) }, second!]);
  });
  await expect(player).not.toHaveAttribute("src");
  expect(await paused()).toBe(true);
  await audition(1).press("Enter");
  await expect.poll(paused).toBe(false);
  await rows(page).last().hover();
  await rows(page).last().getByRole("button", { name: "删除", exact: true }).click();
  await expect(player).not.toHaveAttribute("src");
  await audition(0).press("Enter");
  await expect.poll(paused).toBe(false);
  const el = await player.elementHandle();
  await page.locator('[data-ui="resources-tabs"] button').last().click();
  await expect(player).toHaveCount(0);
  expect(await el!.evaluate(node => (node as HTMLAudioElement).paused && !node.hasAttribute("src"))).toBe(true);
});
