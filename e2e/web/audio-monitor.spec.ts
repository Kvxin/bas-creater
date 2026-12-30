import { expect, test } from "@playwright/test";
import { createTestWavBuffer } from "../shared/fixtures";
import { holdEndFrame } from "../shared/pacing";
import type { useTimelineStore } from "../../src/stores/timeline";

test("#197 monitors a WAV and 120 BPM markers across loops, mute, undo and nested groups", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  await page.goto("./");
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.locator("#project-name").fill("监听与节拍器");
  await page.getByRole("button", { name: "创建项目" }).click();
  const ui = (name: string) => page.locator(`[data-ui="${name}"]`);
  const toggle = ui("metronome-toggle");
  const popover = ui("monitor-popover");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const conflicts = await ui("preview-playback").evaluate(bar => {
    const panel = bar.closest<HTMLElement>(".preview-panel")!;
    const original = panel.style.cssText;
    const overlap: number[] = [];
    try {
      for (const width of [280, 320, 400, 640, 660, 720, 820]) {
        panel.style.width = `${width}px`;
        panel.style.flex = "none";
        const rects = Array.from(bar.querySelectorAll("button"), button => button.getBoundingClientRect());
        if (bar.scrollWidth > bar.clientWidth || rects.some((a, i) => rects.some((b, j) =>
          i < j && b.left < a.right && b.right > a.left && b.bottom > a.top && b.top < a.bottom
        ))) overlap.push(width);
      }
    } finally {
      panel.style.cssText = original;
    }
    return overlap;
  });
  expect(conflicts).toEqual([]);
  await toggle.click();
  await expect(popover.getByRole("status")).toContainText("没有匹配的标记");
  await popover.getByRole("slider").first().press("ArrowLeft");
  await expect(popover.getByRole("slider").first()).toHaveAttribute("aria-valuenow", "99");
  await page.locator("#monitor-source").click();
  await page.getByRole("option", { name: "全部标记" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.locator("#monitor-source")).toContainText("全部标记");
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();

  const editor = ui("editor-shell");
  const rows = ui("resources-list").locator(".resource-item");
  await editor.locator('button[title="添加文本弹幕"]').click();
  await rows.first().hover();
  await rows.first().getByRole("button", { name: "添加到新轨道" }).click();
  const timeline = await page.evaluateHandle(() => {
    const app = (document.querySelector("#app") as unknown as {
      __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, unknown> } } } };
    }).__vue_app__;
    return app.config.globalProperties.$pinia._s.get("timeline") as ReturnType<typeof useTimelineStore>;
  });
  await timeline.evaluate(store => {
    store.createGroup();
    const outer = store.createGroup()!;
    store.updateClip(outer.id, { startTime: 1500 });
  });
  // The waveform decodes through the shared engine as soon as a clip is added.
  // Observe the real destination before importing the WAV.
  const probe = await page.evaluateHandle(() => {
    const starts: Array<{ hz: number; time: number }> = [];
    let output: GainNode | undefined;
    const start = OscillatorNode.prototype.start;
    const connect = AudioNode.prototype.connect;
    OscillatorNode.prototype.start = function (time = 0) {
      starts.push({ hz: this.frequency.value, time });
      start.call(this, time);
    };
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(fn, node, args) {
        if (node instanceof GainNode && args[0] instanceof AudioDestinationNode) output = node;
        return Reflect.apply(fn, node, args);
      }
    });
    return {
      starts, gain: () => output?.gain.value,
      restore() { OscillatorNode.prototype.start = start; AudioNode.prototype.connect = connect; }
    };
  });
  await editor.locator('input[accept*="audio/*"]').setInputFiles({
    name: "monitor.wav", mimeType: "audio/wav", buffer: createTestWavBuffer(8)
  });
  const audio = rows.filter({ hasText: "monitor.wav" });
  await audio.hover();
  await audio.getByRole("button", { name: "添加到新轨道" }).click();
  await ui("timeline-beat-trigger").click();
  await ui("beat-bpm-input").fill("120");
  await ui("beat-offset-input").fill("0");
  await ui("beat-end-input").fill("8000");
  await ui("beat-subdivision-1").click();
  await ui("beat-generate-submit").click();
  await page.keyboard.press("Escape");
  await expect(editor.getByText("已自动保存")).toBeVisible();
  await timeline.evaluate(store => {
    store.setWorkArea(1000, 3000);
    store.toggleLoop();
    store.setCurrentTime(0);
  });

  const play = page.locator(".preview-play-button");
  const peak = () => ui("monitor-peak").evaluate(el => el.getBoundingClientRect().height);
  await play.click();
  await expect.poll(peak).toBeGreaterThan(4);
  await expect.poll(() => probe.evaluate(p => p.starts.length)).toBeGreaterThanOrEqual(8);
  const starts = await probe.evaluate(p => p.starts.slice(0, 8));
  expect(starts.map(s => s.hz)).toEqual([720, 720, 1000, 720, 720, 720, 1000, 720]);
  expect(starts[3]!.time - starts[1]!.time).toBeCloseTo(1, 3);
  expect(await probe.evaluate(p => p.gain())).toBe(1);
  await ui("monitor-mute").click();
  await expect.poll(() => probe.evaluate(p => p.gain())).toBe(0);
  await play.click();
  await expect.poll(peak).toBe(0);
  await expect(editor.getByText("已自动保存")).toBeVisible();
  await page.getByText("轨道列表").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => timeline.evaluate(store => store.markers.length)).toBe(0);
  await expect(ui("monitor-mute")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+y");
  await expect.poll(() => timeline.evaluate(store => store.markers.length)).toBe(17);
  await ui("monitor-mute").click();
  await timeline.evaluate(store => {
    for (let level = 0; level < 2; level++) {
      const group = store.tracks.flatMap(track => track.clips).find(clip => clip.kind === "group")!;
      store.enterGroup(group.id);
    }
    store.setCurrentTime(0);
  });
  await expect.poll(() => timeline.evaluate(s => [s.activeGroupOffsetMs, s.duration, s.markers.length])).toEqual([1500, 5000, 11]);
  await probe.evaluate(p => { p.starts.length = 0; });
  await play.click();
  await expect.poll(() => probe.evaluate(p => p.starts.map(s => s.hz))).toEqual([
    1000, 720, 720, 720, 1000, 720, 720, 720, 1000, 720
  ]);
  await play.click();
  await probe.evaluate(p => p.restore());
  await probe.dispose();
  await timeline.dispose();
  await editor.getByRole("button", { name: "返回项目列表" }).click();
  await page.reload();
  await page.getByRole("article").filter({ hasText: "监听与节拍器" }).click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await ui("monitor-settings").click();
  await expect(popover.getByRole("slider", { name: "主监听音量" })).toHaveAttribute("aria-valuenow", "99");
  await expect(page.locator("#monitor-source")).toContainText("全部标记");
  await holdEndFrame();
  expect(errors).toEqual([]);
});
