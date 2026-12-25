import { expect, test } from "@playwright/test";
import { parseBas } from "../../tests/helpers/basParser";
import { holdEndFrame, pauseForVideo } from "../shared/pacing";
import { installWebDirectoryPickerBridge } from "./helpers/fsaBridge";

test.describe("DanmakuCut Multi-Select Keyframes, Batch Move & Alt Time-Stretch E2E", () => {
  test("supports Shift/Ctrl+Click per-channel multi-select, batch move, Alt time-stretch, lock-guarded Delete, and single-step undo", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-kf-multiselect-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    // 1. 新建项目并添加文本弹幕片段
    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("关键帧多选与时间拉伸");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row = page.locator('[data-ui="resources-list"] .resource-item').first();
    await row.hover();
    await row.locator('button[aria-label="添加到新轨道"]').click();

    const timelineClip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
    await expect(timelineClip).toBeVisible();

    // 配置片段时长 6s 与关键帧：1000ms(P+S+R)、2000ms(P)、3000ms(P)，并关闭吸附以便精确拖拽距离断言
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const timeline = pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      timeline.setSnapEnabled(false);
      timeline.updateClip(clip.id, {
        startTime: 0,
        duration: 6000,
        keyframes: [
          { id: "kf_1", timeMs: 1000, properties: { x: "30%", y: "50%", scale: 1.4, rotateZ: 30 } },
          { id: "kf_2", timeMs: 2000, properties: { x: "60%", y: "50%" } },
          { id: "kf_3", timeMs: 3000, properties: { x: "85%", y: "50%" } }
        ]
      });
      timeline.setSelectedClip(clip.id);
    });

    // 展开 P/S/R 通道（按 U 展开全部已设动画通道）
    await timelineClip.click();
    await page.keyboard.press("KeyU");

    const posLane = page.locator('[data-timeline-channel="position"]');
    const scaleLane = page.locator('[data-timeline-channel="scale"]');
    const rotLane = page.locator('[data-timeline-channel="rotation"]');
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(3);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await expect(rotLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await pauseForVideo();

    // 2. Shift+Click 与 Ctrl+Click 跨通道多选：选中 P@1000、S@1000、P@2000、P@3000（不选中 R@1000）
    const p1 = posLane.locator('[data-keyframe-marker="kf_1"]');
    const s1 = scaleLane.locator('[data-keyframe-marker="kf_1"]');
    const p2 = posLane.locator('[data-keyframe-marker="kf_2"]');
    const p3 = posLane.locator('[data-keyframe-marker="kf_3"]');
    const r1 = rotLane.locator('[data-keyframe-marker="kf_1"]');

    await p1.click();
    await s1.click({ modifiers: ["Shift"] });
    await p2.click({ modifiers: ["ControlOrMeta"] });
    await p3.click({ modifiers: ["Shift"] });

    await expect(p1).toHaveClass(/(^|\s)ring-2(\s|$)/);
    await expect(s1).toHaveClass(/(^|\s)ring-2(\s|$)/);
    await expect(p2).toHaveClass(/(^|\s)ring-2(\s|$)/);
    await expect(p3).toHaveClass(/(^|\s)ring-2(\s|$)/);
    await expect(r1).not.toHaveClass(/(^|\s)ring-2(\s|$)/);

    const readState = () =>
      page.evaluate(() => {
        const app = (
          document.querySelector("#app") as unknown as {
            __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
          }
        ).__vue_app__;
        const timeline = app.config.globalProperties.$pinia._s.get("timeline");
        const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
        return {
          keyframes: clip.keyframes.map((kf: any) => ({
            id: kf.id,
            timeMs: kf.timeMs,
            properties: kf.properties
          })),
          selectedKeysCount: timeline.selectedKeyframeKeys.length
        };
      });

    expect((await readState()).selectedKeysCount).toBe(4);
    await pauseForVideo();

    // 3. 批量平移：拖拽 P@2000 向右移动 +80px (+800ms)，未选中的 R@1000 原地不动
    const p2Box = await p2.boundingBox();
    const r1Before = await r1.boundingBox();
    expect(p2Box && r1Before).toBeTruthy();

    await page.mouse.move(p2Box!.x + p2Box!.width / 2, p2Box!.y + p2Box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(p2Box!.x + p2Box!.width / 2 + 80, p2Box!.y + p2Box!.height / 2, { steps: 6 });
    await page.mouse.up();

    const afterMove = await readState();
    expect(afterMove.selectedKeysCount).toBe(4);
    const r1AfterMove = await r1.boundingBox();
    expect(Math.abs(r1AfterMove!.x - r1Before!.x)).toBeLessThan(2);
    expect(afterMove.keyframes.find((kf: any) => kf.properties.rotateZ === 30)?.timeMs).toBe(1000);
    expect(afterMove.keyframes.find((kf: any) => kf.properties.scale === 1.4)?.timeMs).toBe(1800);
    expect(afterMove.keyframes.find((kf: any) => kf.properties.x === "60%")?.timeMs).toBe(2800);
    expect(afterMove.keyframes.find((kf: any) => kf.properties.x === "85%")?.timeMs).toBe(3800);
    await pauseForVideo();

    // 单步 Ctrl/Cmd+Z 撤销整个批量平移
    await page.keyboard.press("ControlOrMeta+KeyZ");
    const afterUndoMove = await readState();
    expect(afterUndoMove.keyframes.map((kf: any) => kf.timeMs)).toEqual([1000, 2000, 3000]);
    expect(afterUndoMove.selectedKeysCount).toBe(4);
    await pauseForVideo();

    // 4. Alt 等比时间拉伸：按住 Alt 拖拽最右边界帧 P@3000 向右 +200px (+2000ms -> 5000ms，锚点 1000ms，2x 拉伸)
    const p3Box = await p3.boundingBox();
    expect(p3Box).toBeTruthy();
    await page.keyboard.down("Alt");
    await page.mouse.move(p3Box!.x + p3Box!.width / 2, p3Box!.y + p3Box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(p3Box!.x + p3Box!.width / 2 + 200, p3Box!.y + p3Box!.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up("Alt");

    const afterStretch = await readState();
    // 1000ms 锚点（含同刻 P+S+R）保持 1000ms；2000ms 拉伸至 3000ms；3000ms 拉伸至 5000ms
    expect(afterStretch.keyframes.find((kf: any) => kf.properties.scale === 1.4)?.timeMs).toBe(1000);
    expect(afterStretch.keyframes.find((kf: any) => kf.properties.x === "60%")?.timeMs).toBe(3000);
    expect(afterStretch.keyframes.find((kf: any) => kf.properties.x === "85%")?.timeMs).toBe(5000);
    await pauseForVideo();

    // 单步撤销拉伸
    await page.keyboard.press("ControlOrMeta+KeyZ");
    const afterUndoStretch = await readState();
    expect(afterUndoStretch.keyframes.map((kf: any) => kf.timeMs)).toEqual([1000, 2000, 3000]);

    // 5. 轨道锁定时禁止 Delete 批量删除；解锁后 Delete 仅删选中通道，保留 R@1000，且单步撤销全量恢复
    const trackHeader = page.locator('[data-track-header-id]:not([data-sub-track-kind])').last();
    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(trackHeader).toHaveAttribute("data-track-locked", "true");

    await page.keyboard.press("Delete");
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(3);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    await trackHeader.locator('[data-ui="track-lock-toggle"]').click();
    await expect(trackHeader).not.toHaveAttribute("data-track-locked", "true");

    await page.keyboard.press("Delete");
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(0);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(0);
    await expect(rotLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(3);
    await expect(scaleLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);
    await expect(rotLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 6. Issue #72：多选关键帧批量复制粘贴与一键时间反转（Reverse Keyframes）及单步撤销
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      timeline.updateClipKeyframe(clip.id, "kf_2", { easing: "ease-in" });
      timeline.setCurrentTime(3500);
    });

    await p1.click();
    await p2.click({ modifiers: ["Shift"] });
    await page.keyboard.press("ControlOrMeta+KeyC");
    await page.keyboard.press("ControlOrMeta+KeyV");
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(5);

    // 切到属性面板「动画」页签，点击一键时间反转（仅反转当前选中的退场两帧 3500ms..4500ms）
    await page.locator('[data-ui="properties-panel"] button[aria-controls="properties-tab-animation"]').click();
    const reverseBtn = page.locator('[data-ui="animation-reverse-keyframes"]');
    await expect(reverseBtn).toBeEnabled();
    await reverseBtn.click();

    const afterReverse = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return clip.keyframes.slice(3).map((kf: any) => ({
        timeMs: kf.timeMs,
        easing: kf.easing,
        x: kf.properties.x
      }));
    });
    expect(afterReverse).toEqual([
      { timeMs: 3500, easing: undefined, x: "60%" },
      { timeMs: 4500, easing: "ease-out", x: "30%" }
    ]);

    // 单步 Ctrl/Cmd+Z 撤销反转
    await page.keyboard.press("ControlOrMeta+KeyZ");
    const afterUndoReverse = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return clip.keyframes.slice(3).map((kf: any) => ({
        timeMs: kf.timeMs,
        easing: kf.easing,
        x: kf.properties.x
      }));
    });
    expect(afterUndoReverse).toEqual([
      { timeMs: 3500, easing: undefined, x: "30%" },
      { timeMs: 4500, easing: "ease-in", x: "60%" }
    ]);

    // 7. Issue #94：多选关键帧批量修改缓动（含同帧多通道去重、混合态提示、右键菜单与单步撤销）
    // 先仅选中同一关键帧 kf_1 的 P + S 两个通道：去重后只有 1 个关键帧，仍维持单帧编辑视图
    await p1.click();
    await s1.click({ modifiers: ["ControlOrMeta"] });
    await expect(page.locator('[data-ui="batch-keyframe-count"]')).toHaveCount(0);
    await expect(page.locator('[data-kf-input="scale"]')).toBeVisible();

    // 再 Shift+Click 选中 kf_2（ease-in），去重后为 2 个关键帧且缓动混合（linear vs ease-in）
    await p2.click({ modifiers: ["Shift"] });
    const batchCount = page.locator('[data-ui="batch-keyframe-count"]');
    await expect(batchCount).toHaveText("已选 2 个关键帧");
    await expect(page.locator('[data-kf-input="scale"]')).toHaveCount(0);
    await expect(page.locator('[data-kf-input="x"]')).toHaveCount(0);
    const easingSelect = page.locator('[data-ui="keyframe-easing-select"]');
    await expect(easingSelect).toContainText("混合");
    await pauseForVideo();

    // 在属性面板批量设为 ease-out
    await easingSelect.click();
    await page.locator('[role="option"][data-value="ease-out"]').click();
    await expect(easingSelect).toContainText("缓出 (ease-out)");
    await expect(page.locator('[data-ui="bezier-readout"]')).toHaveText("0, 0, 0.58, 1");

    const afterBatchEaseOut = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return {
        kf1: { interpolation: clip.keyframes[0].interpolation, easing: clip.keyframes[0].easing },
        kf2: { interpolation: clip.keyframes[1].interpolation, easing: clip.keyframes[1].easing },
        selectedCount: timeline.selectedKeyframeKeys.length
      };
    });
    expect(afterBatchEaseOut).toEqual({
      kf1: { interpolation: "linear", easing: "ease-out" },
      kf2: { interpolation: "linear", easing: "ease-out" },
      selectedCount: 3
    });
    await pauseForVideo();

    // 校验导出 BAS 弹窗代码预览包含批量写入的 ease-out
    await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出" }).click();
    const exportDialog = page.getByRole("dialog");
    await expect(exportDialog.locator('[data-ui="bas-export-preview"]')).toHaveValue(/ease-out/);
    await page.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();

    // 右键多选中的关键帧菱形批量切换为定格 (step)
    await p2.click({ button: "right" });
    await page.locator('[data-menu-action="keyframe.easing.step"]').click();
    await expect(easingSelect).toContainText("定格 (step)");

    // 连续两步 Ctrl/Cmd+Z：先回退到 ease-out，再一步恢复各自原值 (linear & ease-in)
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(easingSelect).toContainText("缓出 (ease-out)");
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(easingSelect).toContainText("混合");
    const afterUndoBatchEasing = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return {
        kf1: { interpolation: clip.keyframes[0].interpolation, easing: clip.keyframes[0].easing },
        kf2: { interpolation: clip.keyframes[1].interpolation, easing: clip.keyframes[1].easing }
      };
    });
    expect(afterUndoBatchEasing).toEqual({
      kf1: { interpolation: "linear", easing: undefined },
      kf2: { interpolation: "linear", easing: "ease-in" }
    });

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });

  test("supports Loop and Ping-Pong keyframe repeat generator, preview playback, BAS export, and single-step undo (#103)", async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    const workspaceName = `e2e-kf-repeat-${Date.now()}`;
    await installWebDirectoryPickerBridge(page, workspaceName);

    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await page.goto("./");
    await expect(page.locator('[data-ui="projects-shell"]')).toBeVisible();

    await page.getByRole("button", { name: "新建项目" }).first().click();
    await page.locator("#project-name").fill("关键帧循环与往返重复");
    await page.getByRole("button", { name: "选择文件夹" }).click();
    await expect(page.getByText(workspaceName)).toBeVisible();
    await page.getByRole("button", { name: "创建项目" }).click();
    await expect(page.locator('[data-ui="editor-shell"]')).toBeVisible();

    await page.locator('[data-ui="resources-header"] button[title="添加文本弹幕"]').click();
    const row = page.locator('[data-ui="resources-list"] .resource-item').first();
    await row.hover();
    await row.locator('button[aria-label="添加到新轨道"]').click();

    const timelineClip = page.locator('[data-ui="timeline-tracks"] [data-clip-id]').first();
    await expect(timelineClip).toBeVisible();

    // 1. 配置单个位置关键帧（base@0ms x=0% -> kf_1@500ms x=70%, ease-in）于 4s 片段
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      timeline.updateClip(clip.id, {
        startTime: 0,
        duration: 4000,
        keyframes: [
          { id: "kf_pos_1", timeMs: 500, interpolation: "linear", easing: "ease-in", properties: { x: "70%" } }
        ]
      });
      timeline.setSelectedClip(clip.id);
    });

    await timelineClip.click();
    await page.keyboard.press("KeyU");
    const posLane = page.locator('[data-timeline-channel="position"]');
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 切到属性面板「动画」页签，打开重复关键帧浮层执行 Ping-Pong count=2
    await page.locator('[data-ui="properties-panel"] button[aria-controls="properties-tab-animation"]').click();
    const repeatTrigger = page.locator('[data-ui="animation-repeat-keyframes"]');
    await expect(repeatTrigger).toBeEnabled();
    await repeatTrigger.click();

    const repeatPopover = page.locator('[data-ui="keyframe-repeat-popover"]');
    await expect(repeatPopover).toBeVisible();
    await repeatPopover.locator('[data-ui="repeat-mode-ping-pong"]').click();
    await repeatPopover.locator('[data-ui="repeat-count-input"]').fill("2");
    await repeatPopover.locator('[data-ui="repeat-apply"]').click();

    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(3);
    const afterPingPong = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return clip.keyframes.map((kf: any) => ({
        timeMs: kf.timeMs,
        easing: kf.easing,
        x: kf.properties.x
      }));
    });
    expect(afterPingPong).toEqual([
      { timeMs: 500, easing: "ease-in", x: "70%" },
      { timeMs: 1000, easing: "ease-out", x: "0%" },
      { timeMs: 1500, easing: "ease-in", x: "70%" }
    ]);
    await pauseForVideo();

    // 触发预览播放并暂停
    const playToggle = page.locator(".preview-play-button");
    await playToggle.click();
    await page.waitForTimeout(350);
    await playToggle.click();

    // 单步 Ctrl/Cmd+Z 撤销整个往返重复
    await page.keyboard.press("ControlOrMeta+KeyZ");
    await expect(posLane.locator('[data-keyframe-base="false"]')).toHaveCount(1);

    // 2. 测试 Loop 模式「填满片段」与 0.1ms step 复位帧（0° -> 360°，duration = 3200ms -> 填满 2 轮）
    await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      timeline.updateClip(clip.id, {
        startTime: 0,
        duration: 3200,
        keyframes: [{ id: "kf_rot_1", timeMs: 1000, interpolation: "linear", properties: { rotateZ: 360 } }]
      });
      timeline.setSelectedClip(clip.id);
    });

    await page.locator('[data-channel-pill="rotation"]').click();
    await expect(repeatTrigger).toBeEnabled();
    await repeatTrigger.click();
    await expect(repeatPopover).toBeVisible();
    await repeatPopover.locator('[data-ui="repeat-mode-loop"]').click();
    await repeatPopover.locator('[data-ui="repeat-fill-clip"]').click();

    const afterLoopFill = await page.evaluate(() => {
      const app = (
        document.querySelector("#app") as unknown as {
          __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, any> } } } };
        }
      ).__vue_app__;
      const timeline = app.config.globalProperties.$pinia._s.get("timeline");
      const clip = timeline.tracks.flatMap((t: any) => t.clips)[0];
      return clip.keyframes.map((kf: any) => ({
        timeMs: kf.timeMs,
        interpolation: kf.interpolation,
        rotateZ: kf.properties.rotateZ
      }));
    });
    expect(afterLoopFill).toEqual([
      { timeMs: 1000, interpolation: "linear", rotateZ: 360 },
      { timeMs: 1000.1, interpolation: "step", rotateZ: 0 },
      { timeMs: 2000, interpolation: "linear", rotateZ: 360 },
      { timeMs: 2000.1, interpolation: "step", rotateZ: 0 },
      { timeMs: 3000, interpolation: "linear", rotateZ: 360 }
    ]);

    // 导出 BAS 预览并经真实 public/bas.js parseBas 校验
    await page.locator('[data-ui="editor-shell"]').getByRole("button", { name: "导出" }).click();
    const exportDialog = page.locator('[data-ui="bas-export-dialog"]');
    await expect(exportDialog).toBeVisible();
    const exportedBas = await exportDialog.locator('[data-ui="bas-export-preview"]').inputValue();
    expect(() => parseBas(exportedBas)).not.toThrow();
    await page.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();

    await holdEndFrame();
    expect(pageErrors, "Page must not throw uncaught runtime errors").toEqual([]);
    expect(page.video(), `Expected video recording for ${testInfo.title}`).toBeTruthy();
  });
});
