import { createRenderer, h, type Ref } from "vue";
import { useProjectHistory } from "../../src/composables/useProjectHistory";
import { i18n } from "../../src/i18n";

/** Node 中挂载真实历史监听器，使用独立事件目标且不读写用户配置。 */
export function mountHistory(isHydrating: Ref<boolean>, projectId: string) {
  const target = new EventTarget();
  const globals = { window: target, navigator: { platform: "Win32" }, HTMLElement: class {} };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const noop = () => {};
  const { createApp } = createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp: noop, insert: noop, remove: noop, setText: noop, setElementText: noop,
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    parentNode: () => null, nextSibling: () => null
  });
  const app = createApp({
    setup() {
      useProjectHistory(isHydrating, projectId);
      return () => h("root");
    }
  });
  app.use(i18n);
  app.mount({});
  return {
    dispatchKeyDown({ target: _target, ...event }: Record<string, unknown>) {
      target.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), event));
    },
    unmount() {
      app.unmount();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  };
}
