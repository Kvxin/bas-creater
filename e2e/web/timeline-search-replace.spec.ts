import { expect, test, type Page } from "@playwright/test";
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

const readTimelineSearchState = async (page: Page) =>
  page.evaluate(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    const timeline = app.config.globalProperties.$pinia._s.get("timeline") as {
      activeGroupPath: string[];
      currentTime: number;
      selectedKeyframeId: string | null;
      selectedKeyframeChannel: string | null;
      rootTracks: Array<{
        clips: Array<{ id: string; kind: string; overrides?: { content?: string }; tracks?: Array<{
          clips: Array<{ id: string; kind: string; overrides?: { content?: string }; tracks?: unknown }>;
        }> }>;
        subTracks?: Array<{ clips: Array<{ id: string; kind: string; overrides?: { content?: string }; tracks?: unknown }> }>;
      }>;
    };
    type SearchTrack = (typeof timeline.rootTracks)[number];
    type SearchClip = SearchTrack["clips"][number];
    const collect = (tracks: SearchTrack[]): Array<string | null> => tracks.flatMap(track => [
      ...track.clips.flatMap((clip: SearchClip) =>
        clip.kind === "group" && clip.tracks ? collect(clip.tracks as SearchTrack[]) : [clip.overrides?.content ?? null]
      ),
      ...(track.subTracks ?? []).flatMap(subTrack => subTrack.clips.map(clip => clip.overrides?.content ?? null))
    ]);
    const contents = collect(timeline.rootTracks);
    return {
      activeGroupPath: timeline.activeGroupPath,
      currentTime: timeline.currentTime,
      selectedKeyframeId: timeline.selectedKeyframeId,
      selectedKeyframeChannel: timeline.selectedKeyframeChannel,
      contents
    };
  });

const dispatchHistoryShortcut = async (page: Page, redo: boolean) => {
  await page.evaluate((shiftKey) => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: shiftKey ? "Z" : "z",
        code: "KeyZ",
        ctrlKey: true,
        shiftKey,
        bubbles: true,
        cancelable: true
      })
    );
  }, redo);
};

test.describe("Timeline global search and replace (#122)", () => {
  test("finds across nested groups, selects keyframes, skips locked clips, and keeps replace-all undoable", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", error => pageErrors.push(error));
    await createFreshProject(page, `e2e-timeline-search-${Date.now()}`, "时间轴查找替换");

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const resourceRow = page.locator('[data-ui="resources-list"] .resource-item').first();
    await resourceRow.hover();
    await resourceRow.locator('button[aria-label="添加到新轨道"]').click();
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-kind="resource"]')).toHaveCount(1);

    await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
      }).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline") as {
        tracks: Array<{ clips: Array<{ resourceId: string }> }>;
        loadTimeline: (tracks: unknown[]) => void;
      };
      const resourceId = timeline.tracks.flatMap(track => track.clips)[0]!.resourceId;
      timeline.loadTimeline([
        {
          id: "search_root",
          name: "搜索根轨道",
          type: "danmu",
          visible: true,
          muted: false,
          locked: false,
          clips: [
            {
              kind: "resource",
              id: "search_top",
              trackId: "search_root",
              resourceId,
              startTime: 0,
              duration: 1000,
              overrides: { content: "共享台词一" },
              keyframes: []
            },
            {
              kind: "group",
              id: "search_group",
              trackId: "search_root",
              name: "嵌套搜索组",
              startTime: 2000,
              duration: 2000,
              tracks: [
                {
                  id: "search_inner",
                  name: "组内轨道",
                  type: "danmu",
                  visible: true,
                  muted: false,
                  locked: false,
                  clips: [
                    {
                      kind: "resource",
                      id: "search_nested",
                      trackId: "search_inner",
                      resourceId,
                      startTime: 500,
                      duration: 1000,
                      overrides: { content: "共享台词二" },
                      keyframes: [{ id: "search_keyframe", timeMs: 300, properties: { content: "关键字" } }]
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          id: "search_locked",
          name: "锁定轨道",
          type: "danmu",
          visible: true,
          muted: false,
          locked: true,
          clips: [
            {
              kind: "resource",
              id: "search_locked_clip",
              trackId: "search_locked",
              resourceId,
              startTime: 5000,
              duration: 1000,
              overrides: { content: "共享台词三" },
              keyframes: []
            }
          ]
        }
      ]);
    });

    const timeline = page.locator('[data-ui="timeline-tracks"]');
    await timeline.click({ position: { x: 12, y: 12 } });
    await page.locator('[data-ui="timeline-search-trigger"]').click();
    const search = page.locator('[data-ui="timeline-search"]');
    const findInput = search.locator('[data-ui="timeline-search-input"]');
    await expect(findInput).toBeFocused();
    await findInput.fill("共享台词");
    await expect(search.locator('[aria-live="polite"]')).toHaveText("1 / 3");

    await page.keyboard.press("Control+f");
    await expect(findInput).toBeFocused();
    await findInput.press("Enter");
    await expect.poll(async () => (await readTimelineSearchState(page)).activeGroupPath).toEqual(["search_group"]);
    await expect(page.locator('[data-ui="timeline-tracks"] [data-clip-id="search_nested"]')).toHaveClass(/ring-2/);

    const scopeButton = search.locator('button[aria-pressed="false"]').filter({ hasText: "全工程" });
    await expect(scopeButton).toBeVisible();
    await scopeButton.click();
    await expect(search.locator('[aria-live="polite"]')).toHaveText("1 / 1");
    await search.locator('button[aria-pressed="true"]').filter({ hasText: "当前分组" }).click();
    await expect(search.locator('[aria-live="polite"]')).toHaveText("1 / 3");

    await findInput.fill("关键字");
    await expect(search.locator('[aria-live="polite"]')).toHaveText("1 / 1");
    await findInput.press("Enter");
    await expect.poll(async () => (await readTimelineSearchState(page)).selectedKeyframeId).toBe("search_keyframe");
    await expect.poll(async () => (await readTimelineSearchState(page)).selectedKeyframeChannel).toBe("style");
    await expect.poll(async () => (await readTimelineSearchState(page)).currentTime).toBe(800);

    await page.keyboard.press("Control+h");
    const replaceInput = search.locator('[data-ui="timeline-replace-input"]');
    await expect(replaceInput).toBeFocused();
    await findInput.fill("共享台词");
    await replaceInput.fill("已修正");
    await replaceInput.press("Enter");
    await expect(search.locator('[aria-live="polite"]')).toHaveText("2 / 2");

    await timeline.click({ position: { x: 12, y: 12 } });
    await expect(replaceInput).not.toBeFocused({ timeout: 1500 });
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await readTimelineSearchState(page)).contents).toEqual([
      "共享台词一",
      "共享台词二",
      "共享台词三"
    ]);

    await search.getByRole("button", { name: "全部替换" }).click();
    await expect(search).toContainText("跳过锁定命中 1 处");
    await expect.poll(async () => (await readTimelineSearchState(page)).contents).toEqual([
      "已修正一",
      "已修正二",
      "共享台词三"
    ]);

    await timeline.click({ position: { x: 12, y: 12 } });
    await dispatchHistoryShortcut(page, false);
    await expect.poll(async () => (await readTimelineSearchState(page)).contents).toEqual([
      "共享台词一",
      "共享台词二",
      "共享台词三"
    ]);
    await dispatchHistoryShortcut(page, true);
    await expect.poll(async () => (await readTimelineSearchState(page)).contents).toEqual([
      "已修正一",
      "已修正二",
      "共享台词三"
    ]);

    await replaceInput.press("Escape");
    await expect(search).toHaveCount(0);
    await holdEndFrame();
    await pauseForVideo();
    expect(pageErrors, "Timeline search must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
