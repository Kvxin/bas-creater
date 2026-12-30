import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createRenderer, h, nextTick, ref } from "vue";
import { createPinia } from "pinia";
import { i18n } from "../src/i18n";
import { useHistoryNudge, useProjectHistory, type ProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineStore } from "../src/stores/timeline";

function mountEditor(t: TestContext) {
  const events = new EventTarget();
  const prev = Object.getOwnPropertyDescriptors(globalThis);
  let mounted = false;
  t.after(() => { if (mounted) app.unmount(); });
  for (const [key, value] of Object.entries({ window: events, HTMLElement: class {}, navigator: { platform: "Win32" } })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clear = t.mock.method(globalThis, "clearTimeout");
  const noop = () => {};
  const renderer = createRenderer<object, object>({
    patchProp: noop, insert: noop, remove: noop, setText: noop, setElementText: noop,
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    parentNode: () => null, nextSibling: () => null
  });
  const hydrating = ref(true);
  let run!: ReturnType<typeof useHistoryNudge>;
  let history!: ProjectHistory;
  const panel = {
    setup() {
      run = useHistoryNudge();
      return () => h("root");
    }
  };
  const app = renderer.createApp({
    setup() {
      history = useProjectHistory(hydrating, "test");
      return () => h(panel);
    }
  });
  const pinia = createPinia();
  app.use(pinia).use(i18n);
  app.mount({});
  mounted = true;
  const timeline = useTimelineStore(pinia);
  timeline.setFps(30);
  return { timeline, hydrating, history, run, events, clear, unmount: () => { app.unmount(); mounted = false; } };
}

test("history separates nudge targets, 450ms idle, pointer and external edits; immediate undo flushes repeat", async t => {
  const { timeline, hydrating, history, run, events, clear, unmount } = mountEditor(t);
  hydrating.value = false;
  const nudge = async (target = "a") => {
    run(target, () => timeline.setFps(timeline.fps + 1));
    await nextTick();
  };
  const undo = async (expected: number, redo = false) => {
    events.dispatchEvent(Object.assign(new Event("keydown"), { key: "z", ctrlKey: true, shiftKey: redo }));
    await nextTick();
    assert.equal(timeline.fps, expected);
  };
  for (let i = 0; i < 10; ++i) {
    await nudge();
    t.mock.timers.tick(449);
  }
  assert.equal(timeline.fps, 40);
  assert.equal(history.undoCount.value, 0, "repeat stays open until idle or navigation");
  await undo(30);
  assert.equal(history.redoCount.value, 1);
  await undo(40, true);
  assert.deepEqual(history.entries.value.map(row => row.summary.code), ["initial", "fpsChanged"]);
  await nudge();
  t.mock.timers.tick(450);
  await nudge();
  await nudge("b");
  events.dispatchEvent(new Event("pointerdown"));
  events.dispatchEvent(new Event("pointerup"));
  await nudge("b");
  timeline.setFps(50);
  await nextTick();
  await undo(44);
  await undo(43);
  await undo(42);
  await undo(41);
  await undo(40);
  await nudge();
  const first = history.entries.value[1]!.id;
  assert.equal(await history.jumpTo(0), true);
  assert.equal(timeline.fps, 30);
  assert.equal(history.redoCount.value, 2);
  assert.equal(history.entries.value[1]!.id, first);
  assert.equal(await history.jumpTo(2), true);
  assert.equal(timeline.fps, 41);
  await nudge();
  hydrating.value = true;
  timeline.setFps(40);
  hydrating.value = false;
  t.mock.timers.tick(500);
  assert.equal(history.entries.value.length, 1);
  await nudge();
  const count = clear.mock.callCount();
  unmount();
  assert.ok(clear.mock.callCount() > count);
  t.mock.timers.tick(500);
  await undo(41);
});

test("repeated channel splits retain one history entry and jump back with the selected channel intact", async t => {
  const { timeline, hydrating, history, run } = mountEditor(t);
  timeline.loadTimeline([{
    id: "track", name: "track", type: "danmu", visible: true, locked: false,
    clips: [{ id: "clip", trackId: "track", kind: "resource", resourceId: "text", startTime: 0, duration: 2000,
      keyframes: [{ id: "frame", timeMs: 500, properties: { x: "50%", opacity: 0.5 } }] }]
  }]);
  timeline.selectChannelKeyframe("clip", "frame", "position");
  hydrating.value = false;
  const times = () => timeline.rootTracks[0]!.clips[0]!.keyframes?.map(frame => frame.timeMs);
  for (let i = 0; i < 10; i++) {
    run("timeline", () => timeline.nudgeSelectionByFrames(1));
    await nextTick();
  }
  const movedId = timeline.selectedKeyframeId;
  assert.notEqual(movedId, "frame");
  assert.deepEqual(times(), [500, 833]);
  assert.equal(await history.jumpTo(0), true);
  assert.deepEqual(times(), [500]);
  assert.equal(timeline.selectedKeyframeId, "frame");
  assert.deepEqual(history.entries.value.map(row => row.summary.code), ["initial", "keyframesUpdated"]);
  assert.equal(await history.redo(), true);
  assert.deepEqual(times(), [500, 833]);
  assert.equal(timeline.selectedKeyframeId, movedId);
  assert.deepEqual(timeline.selectedKeyframeKeys, [{ clipId: "clip", keyframeId: movedId, channel: "position" }]);
});
