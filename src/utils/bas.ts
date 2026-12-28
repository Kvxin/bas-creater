/* Bas 工具库：封装 BasDanmaku 使用（依赖 index.html 全局引入的 BasDanmaku 与 jQuery） */

export type BasPlayerAdapter = {
  seek?: (sec: number) => void;
  pause?: () => void;
};

export type BasInitOptions = {
  container: HTMLElement;
  easing?: string;
  visible?: boolean;
  fontFamily?: string;
  timeSyncFunc?: () => number; // 返回毫秒
  player?: BasPlayerAdapter;
};

export type BasDanmakuObj = {
  dmid?: string;
  stime?: number; // 开始时间（秒）
  text?: string; // BAS DSL 源文本
  defs?: any[];
  sets?: any[];
  duration?: number;
};

import type { BasParseResult } from "@/core/basImport";
import { DEFAULT_PREVIEW_PLAYBACK_RATE, normalizePlaybackRate } from "@/core/timeline";

export type { BasParseResult };

class VirtualClock {
  private baseMs = 0;
  private startPerf = 0;
  private running = false;
  private rate: number = DEFAULT_PREVIEW_PLAYBACK_RATE;

  nowMs() {
    return this.running
      ? this.baseMs + (performance.now() - this.startPerf) * this.rate
      : this.baseMs;
  }
  get playbackRate() {
    return this.rate;
  }
  setRate(value: number) {
    const next = normalizePlaybackRate(value);
    if (this.rate === next) return;
    if (this.running) {
      const now = performance.now();
      this.baseMs += (now - this.startPerf) * this.rate;
      this.startPerf = now;
    }
    this.rate = next;
  }
  play() {
    if (!this.running) {
      this.startPerf = performance.now();
      this.running = true;
    }
  }
  pause() {
    if (this.running) {
      this.baseMs = this.nowMs();
      this.running = false;
    }
  }
  isRunning() {
    return this.running;
  }
  seek(ms: number) {
    this.baseMs = Math.max(0, ms);
    this.startPerf = performance.now();
  }
}

class BasService {
  private bas: any | null = null;
  private clock = new VirtualClock();
  private lastOpts: BasInitOptions | null = null;
  private readonly seekEpsilonSec = 0.000001;
  private animationObserver: MutationObserver | null = null;

  private syncAnimationRates(force = false) {
    const rate = this.clock.playbackRate;
    if (!force && rate === DEFAULT_PREVIEW_PLAYBACK_RATE) return;
    const wrap: HTMLElement | undefined = this.bas?.wrap;
    if (!wrap?.getAnimations) return;
    for (const animation of wrap.getAnimations({ subtree: true })) {
      if (animation.playbackRate !== rate) animation.playbackRate = rate;
    }
    // 已同步当前帧所有节点，避免同一轮 seek 再触发观察回调。
    this.animationObserver?.takeRecords();
  }

  private disconnectObserver() {
    this.animationObserver?.disconnect();
    this.animationObserver = null;
  }

  setPlaybackRate(value: number) {
    this.clock.setRate(value);
    const wrap: HTMLElement | undefined = this.bas?.wrap;
    if (this.clock.playbackRate === DEFAULT_PREVIEW_PLAYBACK_RATE) {
      this.disconnectObserver();
    } else if (wrap && !this.animationObserver && typeof MutationObserver !== "undefined") {
      this.animationObserver = new MutationObserver(changes => {
        if (changes.some(change => change.addedNodes.length > 0)) this.syncAnimationRates();
      });
      this.animationObserver.observe(wrap, { childList: true });
    }
    this.syncAnimationRates(true);
  }

  private refreshPausedFrame() {
    if (!this.bas?.paused) return;
    this.seek(this.clock.nowMs() / 1000, true);
  }

  init(opts: BasInitOptions) {
    if (this.bas) this.dispose();
    this.clock = new VirtualClock();
    this.lastOpts = opts; // Save options for reset
    const BasDanmaku = (window as any).BasDanmaku;
    if (!BasDanmaku)
      throw new Error(
        "BasDanmaku not found. Ensure bas.js is included in index.html"
      );

    this.bas = new BasDanmaku(
      {
        container: opts.container,
        easing: opts.easing ?? "linear",
        visible: opts.visible ?? true,
        fontFamily: opts.fontFamily ?? "",
        timeSyncFunc: () => {
          const time = this.clock.nowMs();
          // updateTime 按墙钟推算后才检查漂移。对齐其基准，保留 pTime 给入场区间判断。
          if (this.clock.isRunning() && this.bas) {
            this.bas.cTime = this.bas.time0 = time;
            this.bas.startTime = Date.now();
          }
          return time;
        },
      },
      opts.player
    );
    this.bas.workerDisabled = true;
    this.bas.init?.();
    this.bas.pause();
  }

  // 外部引擎的 destroy 为空实现，手动释放观察器并清空数据。
  reset() {
    this.disconnectObserver();
    this.clock.setRate(DEFAULT_PREVIEW_PLAYBACK_RATE);
    this.pause();
    this.clock.seek(0);

    if (this.bas) {
      try {
        this.bas.clear?.();
        if (Array.isArray(this.bas.dmList)) this.bas.dmList = [];
        if (Array.isArray(this.bas.testDanmakus)) this.bas.testDanmakus = [];
      } catch (e) {
        console.warn("Clear BAS failed", e);
      }

      return;
    }

    // 重新初始化（首次或异常状态）
    if (this.lastOpts) this.init(this.lastOpts);
  }

  dispose() {
    this.lastOpts = null;
    this.reset();
    // 外部引擎的 visibilitychange 回调仍可能访问上一个实例。
    if (this.bas?.options) this.bas.options.timeSyncFunc = null;
    this.bas = null;
  }

  isReady() {
    return !!this.bas;
  }
  play() {
    if (this.clock.isRunning()) return;
    const timeSec = this.clock.nowMs() / 1000;
    this.bas?.play?.();
    this.bas?.seek?.(timeSec + this.seekEpsilonSec, true);
    this.clock.play();
    this.syncAnimationRates();
  }
  pause() {
    if (!this.clock.isRunning()) return;
    this.clock.pause();
    this.bas?.pause?.();
  }
  clear() {
    this.bas?.clear?.();
  }
  visible(show: boolean) {
    this.bas?.visible?.(show);
    if (show) this.syncAnimationRates();
  }
  resize(width: number, height: number) {
    this.bas?.resize?.(width, height);
    this.syncAnimationRates();
  }
  seek(sec: number, refresh = true) {
    const safeSec = Number.isFinite(sec) ? Math.max(0, sec) : 0;
    this.clock.seek(safeSec * 1000);
    this.bas?.seek?.(safeSec + (refresh ? this.seekEpsilonSec : 0), refresh);
    if (refresh) this.syncAnimationRates();
  }
  
  getCurrentTime() {
    return this.clock.nowMs();
  }

  remove(dmid: string | number) {
    this.bas?.remove?.(dmid);
  }

  addParsed(
    dm: BasDanmakuObj,
    options?: {
      test?: boolean;
      noRefresh?: boolean;
      success?: (dm: any) => void;
      error?: (msg?: string) => void;
    }
  ) {
    this.bas?.add?.({
      dm,
      parsed: true,
      test: options?.test,
      noRefresh: options?.noRefresh,
      success: (addedDm: any) => {
        if (!options?.noRefresh) {
          this.refreshPausedFrame();
        }
        options?.success?.(addedDm);
      },
      error: options?.error,
    });
  }

  addParsedAsync(dm: BasDanmakuObj, options?: { noRefresh?: boolean }): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.bas) {
        reject(new Error("BAS engine is not initialized"));
        return;
      }
      try {
        this.addParsed(dm, {
          noRefresh: options?.noRefresh,
          success: () => resolve(),
          error: message => reject(new Error(message || "BAS engine failed to add parsed data"))
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * 原子替换当前已解析的 BAS 舞台数据并在目标时间点单次渲染，
   * 避免 reset() 将虚拟时钟归零及 add() 隐式 refresh 造成的 4 次清屏与 t=0 首帧闪回。
   */
  async replaceParsed(dm: BasDanmakuObj | null, targetTimeSec?: number): Promise<void> {
    if (!this.bas) {
      if (!this.lastOpts) throw new Error("BAS engine is not initialized");
      this.init(this.lastOpts);
    }
    this.pause();
    const resolvedSec =
      typeof targetTimeSec === "number" && Number.isFinite(targetTimeSec)
        ? Math.max(0, targetTimeSec)
        : this.clock.nowMs() / 1000;

    if (Array.isArray(this.bas.dmList)) this.bas.dmList = [];
    if (Array.isArray(this.bas.testDanmakus)) this.bas.testDanmakus = [];

    if (dm) {
      try {
        await this.addParsedAsync(dm, { noRefresh: true });
      } catch (error) {
        this.bas?.clear?.();
        throw error;
      }
    } else {
      this.bas?.clear?.();
    }
    this.seek(resolvedSec, true);
  }

  addRaw(
    text: string,
    options?: {
      test?: boolean;
      success?: (dm: any) => void;
      error?: (msg?: string) => void;
    }
  ) {
    this.bas?.add?.({
      dm: { text, stime: 0 },
      parsed: false,
      test: options?.test,
      success: (addedDm: any) => {
        this.refreshPausedFrame();
        options?.success?.(addedDm);
      },
      error: options?.error,
    });
  }

  addFromDSL(
    dslText: string,
    options?: {
      test?: boolean;
      success?: (dm: any) => void;
      error?: (msg?: string) => void;
    }
  ) {
    this.addRaw(dslText, options);
  }
}

// 只解析 BAS，预览和导入共用仓库播放器的语法规则。
export async function parseBasDSL(dslText: string): Promise<BasParseResult> {
  const BasDanmaku = (window as any).BasDanmaku;
  if (!BasDanmaku) throw new Error("BasDanmaku not found. Ensure bas.js is included in index.html");
  const parser = new BasDanmaku({
    container: document.createElement("div"),
    easing: "linear",
    visible: false,
    fontFamily: "",
    timeSyncFunc: () => 0
  });
  parser.workerDisabled = true;
  return new Promise((resolve, reject) => {
    parser.parse({
      danmaku: { text: dslText },
      success: ({ defs, sets }: BasParseResult) => resolve({ defs, sets }),
      error: (message?: string) => reject(new Error(message || "BAS parse error"))
    });
  });
}

const basService = new BasService();
export default basService;
