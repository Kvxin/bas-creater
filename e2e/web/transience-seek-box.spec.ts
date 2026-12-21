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

const jumpToTimecode = async (page: Page, value: string) => {
  await page.locator('[data-ui="preview-timecode-edit"]').click();
  const input = page.locator('[data-ui="preview-timecode-input"]');
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
};

test.describe("DanmakuCut Transience Seek & Resume (#59)", () => {
  test("Issue #59: seek and resume update content/text/fontSize and TransformControls selection box accurately", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await createFreshProject(page, `e2e-transience-${Date.now()}`, "瞬时属性预览与测盒");

    // 添加 2 条文本弹幕和 1 条按钮弹幕并上轨
    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row0 = page.locator('[data-ui="resources-list"] .resource-item').nth(0);
    await row0.hover();
    await row0.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-ui="resources-header"] button[title="添加按钮弹幕"]').click();
    const row1 = page.locator('[data-ui="resources-list"] .resource-item').nth(1);
    await row1.hover();
    await row1.locator('button[aria-label="添加到新轨道"]').click();

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row2 = page.locator('[data-ui="resources-list"] .resource-item').nth(2);
    await row2.hover();
    await row2.locator('button[aria-label="添加到新轨道"]').click();

    const clipIds = await page.evaluate(() => {
      const app = (document.querySelector("#app") as unknown as {
        __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
      }).__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const timeline = pinia._s.get("timeline");
      const danmu = pinia._s.get("danmu");
      const clips = timeline.tracks.flatMap((t: any) => t.clips);

      const textClip = clips[0];
      const buttonClip = clips[1];
      const fontOnlyClip = clips[2];

      // 1. Text: 0s "Alpha" 24px -> 1s "Beta Longer Text" 48px -> 2s "Gamma" 32px
      danmu.updateDanmu(textClip.resourceId, { content: "Alpha", fontSize: 24, x: "10%", y: "15%" });
      timeline.updateClip(textClip.id, { startTime: 0, duration: 4000 });
      timeline.upsertClipKeyframeAtTime(textClip.id, 1000, { content: "Beta Longer Text", fontSize: 48 });
      timeline.upsertClipKeyframeAtTime(textClip.id, 2000, { content: "Gamma", fontSize: 32 });

      // 2. Button: 0s "BtnA" 24px -> 1s "BtnBeta Long" 48px -> 2s "BtnG" 32px
      danmu.updateDanmu(buttonClip.resourceId, { text: "BtnA", fontSize: 24, x: "10%", y: "45%" });
      timeline.updateClip(buttonClip.id, { startTime: 0, duration: 4000 });
      timeline.upsertClipKeyframeAtTime(buttonClip.id, 1000, { text: "BtnBeta Long", fontSize: 48 });
      timeline.upsertClipKeyframeAtTime(buttonClip.id, 2000, { text: "BtnG", fontSize: 32 });

      // 3. 仅字号瞬时关键帧（文本不变）：0s "SameSizeTest" 20px -> 1s 48px -> 2s 24px
      danmu.updateDanmu(fontOnlyClip.resourceId, { content: "SameSizeTest", fontSize: 20, x: "10%", y: "75%" });
      timeline.updateClip(fontOnlyClip.id, { startTime: 0, duration: 4000 });
      timeline.upsertClipKeyframeAtTime(fontOnlyClip.id, 1000, { fontSize: 48 });
      timeline.upsertClipKeyframeAtTime(fontOnlyClip.id, 2000, { fontSize: 24 });

      timeline.setCurrentTime(0);
      timeline.setSelectedClips([textClip.id], textClip.id);
      return {
        textClipId: textClip.id as string,
        buttonClipId: buttonClip.id as string,
        fontOnlyClipId: fontOnlyClip.id as string
      };
    });

    await expect(page.locator("#danmaku .bas-danmaku-item")).toHaveCount(3);
    await pauseForVideo();

    // 1. 先验证仅字号瞬时 animationend 在首帧同步之后到达时，TransformControls 不会因仅修改 style.fontSize 而漏同步
    await jumpToTimecode(page, "500ms");
    await expect(async () => {
      const preStats = await page.evaluate(({ fontOnlyClipId }) => {
        const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${fontOnlyClipId}`);
        const inner = item?.querySelector<HTMLElement>(".bas-danmaku-item-inner");
        const overlay = document.querySelector<HTMLElement>(`.transform-target[data-clip-id="${fontOnlyClipId}"]`);
        return {
          fontSize: inner ? getComputedStyle(inner).fontSize : "",
          itemW: inner?.getBoundingClientRect().width ?? 0,
          overlayW: overlay?.getBoundingClientRect().width ?? 0
        };
      }, clipIds);
      expect(preStats.fontSize).toBe("20px");
      expect(Math.abs(preStats.overlayW - preStats.itemW)).toBeLessThan(3);
    }).toPass({ timeout: 3000 });

    const dispatchedAnim = await page.evaluate(({ fontOnlyClipId }) => {
      const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${fontOnlyClipId}`);
      if (!item) return "";
      const animName = getComputedStyle(item).animationName.split(",")[0]?.trim() || "";
      if (animName) {
        item.dispatchEvent(new AnimationEvent("animationend", { animationName: animName, bubbles: true }));
      }
      return animName;
    }, clipIds);
    expect(dispatchedAnim).toBeTruthy();

    await expect(async () => {
      const afterFontOnlyEnd = await page.evaluate(({ fontOnlyClipId }) => {
        const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${fontOnlyClipId}`);
        const inner = item?.querySelector<HTMLElement>(".bas-danmaku-item-inner");
        const overlay = document.querySelector<HTMLElement>(`.transform-target[data-clip-id="${fontOnlyClipId}"]`);
        return {
          fontSize: inner ? getComputedStyle(inner).fontSize : "",
          itemW: inner?.getBoundingClientRect().width ?? 0,
          overlayW: overlay?.getBoundingClientRect().width ?? 0
        };
      }, clipIds);
      expect(afterFontOnlyEnd.fontSize).toBe("48px");
      expect(Math.abs(afterFontOnlyEnd.overlayW - afterFontOnlyEnd.itemW)).toBeLessThan(3);
    }).toPass({ timeout: 3000 });

    // 2. 通过时间码输入框跳转到 1500ms（暂停态）：验证 text / button / fontOnly 文案、字号与选框全部对齐
    await jumpToTimecode(page, "1500ms");

    await expect(async () => {
      const stats = await page.evaluate(({ textClipId, buttonClipId, fontOnlyClipId }) => {
        const readInfo = (clipId: string, isButton: boolean) => {
          const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${clipId}`);
          const inner = item?.querySelector<HTMLElement>(".bas-danmaku-item-inner");
          const target = isButton ? item : inner;
          const overlay = document.querySelector<HTMLElement>(`.transform-target[data-clip-id="${clipId}"]`);
          const itemRect = target?.getBoundingClientRect();
          const overlayRect = overlay?.getBoundingClientRect();
          return {
            text: (inner?.textContent ?? "").replace(/\u00a0/g, " "),
            fontSize: inner ? getComputedStyle(inner).fontSize : "",
            itemWidth: itemRect?.width ?? 0,
            itemHeight: itemRect?.height ?? 0,
            overlayWidth: overlayRect?.width ?? 0,
            overlayHeight: overlayRect?.height ?? 0
          };
        };
        const selBounds = document.querySelector<HTMLElement>(".transform-selection-bounds")?.getBoundingClientRect();
        return {
          text: readInfo(textClipId, false),
          button: readInfo(buttonClipId, true),
          fontOnly: readInfo(fontOnlyClipId, false),
          selWidth: selBounds?.width ?? 0,
          selHeight: selBounds?.height ?? 0
        };
      }, clipIds);

      expect(stats.text.text).toBe("Beta Longer Text");
      expect(stats.text.fontSize).toBe("48px");
      expect(Math.abs(stats.text.overlayWidth - stats.text.itemWidth)).toBeLessThan(3);
      expect(Math.abs(stats.text.overlayHeight - stats.text.itemHeight)).toBeLessThan(3);
      expect(Math.abs(stats.selWidth - stats.text.itemWidth)).toBeLessThan(3);
      expect(Math.abs(stats.selHeight - stats.text.itemHeight)).toBeLessThan(3);

      expect(stats.button.text).toBe("BtnBeta Long");
      expect(stats.button.fontSize).toBe("48px");
      expect(Math.abs(stats.button.overlayWidth - stats.button.itemWidth)).toBeLessThan(3);
      expect(Math.abs(stats.button.overlayHeight - stats.button.itemHeight)).toBeLessThan(3);

      expect(stats.fontOnly.text).toBe("SameSizeTest");
      expect(stats.fontOnly.fontSize).toBe("48px");
      expect(Math.abs(stats.fontOnly.overlayWidth - stats.fontOnly.itemWidth)).toBeLessThan(3);
      expect(Math.abs(stats.fontOnly.overlayHeight - stats.fontOnly.itemHeight)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });

    await pauseForVideo();

    // 3. 从 1500ms 续播跨越 2000ms（到 ~2250ms 后暂停）：不应提前销毁或跳帧，应准确切到 Gamma / BtnG / 24px 且选框对齐
    await page.locator(".preview-play-button").click();
    await page.waitForTimeout(750);
    await page.locator(".preview-play-button").click();

    await expect(async () => {
      const stats = await page.evaluate(({ textClipId, buttonClipId, fontOnlyClipId }) => {
        const readInfo = (clipId: string, isButton: boolean) => {
          const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${clipId}`);
          const inner = item?.querySelector<HTMLElement>(".bas-danmaku-item-inner");
          const target = isButton ? item : inner;
          const overlay = document.querySelector<HTMLElement>(`.transform-target[data-clip-id="${clipId}"]`);
          const itemRect = target?.getBoundingClientRect();
          const overlayRect = overlay?.getBoundingClientRect();
          return {
            mounted: Boolean(item),
            text: (inner?.textContent ?? "").replace(/\u00a0/g, " "),
            fontSize: inner ? getComputedStyle(inner).fontSize : "",
            itemWidth: itemRect?.width ?? 0,
            itemHeight: itemRect?.height ?? 0,
            overlayWidth: overlayRect?.width ?? 0,
            overlayHeight: overlayRect?.height ?? 0
          };
        };
        const selBounds = document.querySelector<HTMLElement>(".transform-selection-bounds")?.getBoundingClientRect();
        return {
          text: readInfo(textClipId, false),
          button: readInfo(buttonClipId, true),
          fontOnly: readInfo(fontOnlyClipId, false),
          selWidth: selBounds?.width ?? 0,
          selHeight: selBounds?.height ?? 0
        };
      }, clipIds);

      expect(stats.text.mounted).toBe(true);
      expect(stats.text.text).toBe("Gamma");
      expect(stats.text.fontSize).toBe("32px");
      expect(Math.abs(stats.text.overlayWidth - stats.text.itemWidth)).toBeLessThan(3);
      expect(Math.abs(stats.selWidth - stats.text.itemWidth)).toBeLessThan(3);

      expect(stats.button.mounted).toBe(true);
      expect(stats.button.text).toBe("BtnG");
      expect(stats.button.fontSize).toBe("32px");
      expect(Math.abs(stats.button.overlayWidth - stats.button.itemWidth)).toBeLessThan(3);

      expect(stats.fontOnly.mounted).toBe(true);
      expect(stats.fontOnly.fontSize).toBe("24px");
      expect(Math.abs(stats.fontOnly.overlayWidth - stats.fontOnly.itemWidth)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });

    // 4. 反向跳转回 1500ms：应重绘并稳定回到 Beta / BtnBeta / 48px 且选框重新贴合
    await jumpToTimecode(page, "1500ms");
    await expect(async () => {
      const reverted = await page.evaluate(({ textClipId, buttonClipId, fontOnlyClipId }) => {
        const readInfo = (clipId: string, isButton: boolean) => {
          const item = document.querySelector<HTMLElement>(`#danmaku .bas-danmaku-item--obj_${clipId}`);
          const inner = item?.querySelector<HTMLElement>(".bas-danmaku-item-inner");
          const target = isButton ? item : inner;
          const overlay = document.querySelector<HTMLElement>(`.transform-target[data-clip-id="${clipId}"]`);
          return {
            text: (inner?.textContent ?? "").replace(/\u00a0/g, " "),
            fontSize: inner ? getComputedStyle(inner).fontSize : "",
            itemWidth: target?.getBoundingClientRect().width ?? 0,
            overlayWidth: overlay?.getBoundingClientRect().width ?? 0
          };
        };
        return {
          text: readInfo(textClipId, false),
          button: readInfo(buttonClipId, true),
          fontOnly: readInfo(fontOnlyClipId, false)
        };
      }, clipIds);

      expect(reverted.text.text).toBe("Beta Longer Text");
      expect(reverted.text.fontSize).toBe("48px");
      expect(Math.abs(reverted.text.overlayWidth - reverted.text.itemWidth)).toBeLessThan(3);
      expect(reverted.button.text).toBe("BtnBeta Long");
      expect(reverted.button.fontSize).toBe("48px");
      expect(Math.abs(reverted.button.overlayWidth - reverted.button.itemWidth)).toBeLessThan(3);
      expect(reverted.fontOnly.fontSize).toBe("48px");
      expect(Math.abs(reverted.fontOnly.overlayWidth - reverted.fontOnly.itemWidth)).toBeLessThan(3);
    }).toPass({ timeout: 5000 });

    await holdEndFrame();
    expect(pageErrors).toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
