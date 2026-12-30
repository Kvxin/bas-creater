import assert from "node:assert/strict";
import test from "node:test";
import { createRenderer, h, nextTick, ref } from "vue";
import { createPinia } from "pinia";
import { i18n } from "../src/i18n";
import { useProjectHistory } from "../src/composables/useProjectHistory";
import { useTimelineStore } from "../src/stores/timeline";

test("history separates nudge targets, 450ms idle, pointer and external edits; immediate undo flushes repeat", async t => {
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
  let run!: (key: string, edit: () => void) => void;
  const app = renderer.createApp({
    setup() {
      run = useProjectHistory(hydrating, "test");
      return () => h("root");
    }
  });
  const pinia = createPinia();
  app.use(pinia).use(i18n);
  app.mount({});
  mounted = true;
  const timeline = useTimelineStore(pinia);
  timeline.setFps(30);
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
  await undo(30);
  await undo(40, true);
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
  const count = clear.mock.callCount();
  app.unmount();
  mounted = false;
  assert.ok(clear.mock.callCount() > count);
  t.mock.timers.tick(500);
  await undo(41);
});
