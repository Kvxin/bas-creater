import { dBToLinear } from "./audio-math";
import type { AudioScrubGrain } from "@/core/audioScrub";

// ============================================================
// 类型定义
// ============================================================

export interface ScheduledClip {
  clipId: string;
  buffer: AudioBuffer;
  startTime: number; // 相对于 AudioContext.currentTime 的调度时间（秒）
  offset: number; // 在音频文件中的偏移（秒）
  duration: number; // 播放时长（秒）
  gain: number; // 线性增益
}

export interface GainAutomationPoint {
  time: number; // 相对于片段开始的时间（秒）
  gain: number; // 线性增益
}

// ============================================================
// AudioEngine — Web Audio API 播放引擎
// ============================================================

export class AudioEngine {
  private audioContext: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSourceNodes: Map<
    string,
    { source: AudioBufferSourceNode; gainNode: GainNode }
  > = new Map();
  private bufferCache = new Map<string, AudioBuffer>();
  private activeScrubNodes = new Map<AudioBufferSourceNode, { node: GainNode; start: number; end: number }>();
  private scrubEpoch = 0;
  private pendingLoads = new Map<string, Promise<AudioBuffer>>();
  private clearEpoch = 0;
  private urlEpochs = new Map<string, number>();
  private _isDisposed = false;

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  hasCachedBuffer(url: string): boolean {
    return this.bufferCache.has(url);
  }

  cachedDurationSec(url: string): number | undefined {
    return this.bufferCache.get(url)?.duration;
  }

  get cachedBufferCount(): number {
    return this.bufferCache.size;
  }

  // ---- 初始化 ----

  private getContext(): AudioContext {
    if (!this.audioContext || this.audioContext.state === "closed") {
      this.audioContext = new AudioContext();
      this.masterGain = this.audioContext.createGain();
      this.masterGain.connect(this.audioContext.destination);
    }
    return this.audioContext;
  }

  private getMasterGain(): GainNode {
    this.getContext(); // ensure masterGain exists
    return this.masterGain!;
  }

  /** 确保 AudioContext 处于运行状态（需要在用户手势后调用） */
  async ensureResumed(): Promise<void> {
    const ctx = this.getContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
  }

  // ---- 音频加载 ----

  /** 加载音频文件为 AudioBuffer（带缓存与并发去重） */
  loadAudioBuffer(url: string): Promise<AudioBuffer> {
    if (this._isDisposed) {
      return Promise.reject(new Error("AudioEngine has been disposed"));
    }

    const cached = this.bufferCache.get(url);
    if (cached) return Promise.resolve(cached);

    const pending = this.pendingLoads.get(url);
    if (pending) return pending;

    const startClearEpoch = this.clearEpoch;
    const startUrlEpoch = this.urlEpochs.get(url) ?? 0;

    const loadPromise = (async () => {
      const ctx = this.getContext();
      const response = await fetch(url);
      const arrayBuffer = await response.arrayBuffer();
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

      // 仅在未被 invalidate/clear/dispose 取代时写入缓存，避免旧解码回填已失效 URL
      const stillValid =
        !this._isDisposed &&
        this.clearEpoch === startClearEpoch &&
        (this.urlEpochs.get(url) ?? 0) === startUrlEpoch;
      if (stillValid) {
        this.bufferCache.set(url, audioBuffer);
      }
      return audioBuffer;
    })();

    this.pendingLoads.set(url, loadPromise);
    return loadPromise.finally(() => {
      if (this.pendingLoads.get(url) === loadPromise) {
        this.pendingLoads.delete(url);
      }
    });
  }

  /** 从已解码的 ArrayBuffer 创建 AudioBuffer */
  async decodeAudioData(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.getContext();
    return ctx.decodeAudioData(arrayBuffer);
  }

  // ---- 片段调度 ----

  /**
   * 调度一个音频片段播放
   * @param clipId - 唯一标识
   * @param buffer - AudioBuffer
   * @param when - 相对于 AudioContext.currentTime 的开始时间（秒）
   * @param offset - 在音频文件中的偏移（秒）
   * @param duration - 播放时长（秒）
   * @param volumeDb - 音量（dB），会转换为线性增益
   * @param playbackRate - 播放速率（1.0 = 正常）
   */
  scheduleClip(
    clipId: string,
    buffer: AudioBuffer,
    when: number,
    offset: number,
    duration: number,
    volumeDb = 0,
    playbackRate = 1.0,
  ): void {
    const ctx = this.getContext();
    const masterGain = this.getMasterGain();

    // 停止已存在的同名片段
    this.stopClip(clipId);

    const gainNode = ctx.createGain();
    gainNode.gain.value = dBToLinear(volumeDb);
    gainNode.connect(masterGain);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    source.connect(gainNode);

    source.start(when, offset, duration);
    source.onended = () => {
      // A replacement may already be registered for this clip. An old source
      // must not remove the handle used to stop the newer source.
      if (this.activeSourceNodes.get(clipId)?.source === source) {
        this.activeSourceNodes.delete(clipId);
      }
    };

    this.activeSourceNodes.set(clipId, { source, gainNode });
  }

  /**
   * 调度带增益自动化的音频片段
   * @param clipId - 唯一标识
   * @param buffer - AudioBuffer
   * @param when - 相对于 AudioContext.currentTime 的开始时间（秒）
   * @param offset - 在音频文件中的偏移（秒）
   * @param duration - 播放时长（秒）
   * @param gainPoints - 增益自动化点数组
   * @param playbackRate - 播放速率
   */
  scheduleClipWithAutomation(
    clipId: string,
    buffer: AudioBuffer,
    when: number,
    offset: number,
    duration: number,
    gainPoints: GainAutomationPoint[],
    playbackRate = 1.0,
  ): void {
    const ctx = this.getContext();
    const masterGain = this.getMasterGain();

    this.stopClip(clipId);

    const gainNode = ctx.createGain();
    gainNode.gain.value = gainPoints.length > 0 ? (gainPoints[0]?.gain ?? 1) : 1;
    gainNode.connect(masterGain);

    // 设置增益自动化
    for (const point of gainPoints) {
      const absoluteTime = when + point.time;
      if (absoluteTime >= ctx.currentTime) {
        gainNode.gain.linearRampToValueAtTime(point.gain, absoluteTime);
      }
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    source.connect(gainNode);

    source.start(when, offset, duration);
    source.onended = () => {
      if (this.activeSourceNodes.get(clipId)?.source === source) {
        this.activeSourceNodes.delete(clipId);
      }
    };

    this.activeSourceNodes.set(clipId, { source, gainNode });
  }

  // ---- 控制 ----

  /** 热缓存直接调度。冷缓存共用解码，超过当前试听窗口后只预热，不补放。 */
  async playScrubGrains(
    grains: readonly (AudioScrubGrain & { url: string })[],
    isActive: () => boolean = () => true
  ): Promise<void> {
    this.endScrubBatch(true);
    if (this._isDisposed || !grains.length) return;
    const epoch = this.scrubEpoch;
    const requestedAt = performance.now();
    const ctx = this.getContext();
    if (ctx.state === "suspended") await this.ensureResumed();
    if (this.scrubEpoch !== epoch || !isActive()) return;
    await Promise.all(grains.map(async grain => {
      const buffer = this.bufferCache.get(grain.url) ?? await this.loadAudioBuffer(grain.url);
      if (this.scrubEpoch !== epoch || !isActive() || performance.now() - requestedAt > grain.durationSec * 1000) return;
      const duration = Math.min(grain.durationSec, buffer.duration - grain.offsetSec);
      if (!(duration > 0) || !Number.isFinite(grain.volumeDb) || grain.offsetSec < 0) return;
      const fade = Math.min(grain.fadeSec, duration / 3);
      const gain = dBToLinear(grain.volumeDb);
      const source = ctx.createBufferSource();
      const node = ctx.createGain();
      source.buffer = buffer;
      source.connect(node);
      node.connect(this.getMasterGain());
      const at = ctx.currentTime;
      node.gain.setValueAtTime(0, at);
      node.gain.linearRampToValueAtTime(gain, at + fade);
      node.gain.setValueAtTime(gain, at + duration - fade);
      node.gain.linearRampToValueAtTime(0, at + duration);
      source.onended = () => this.disconnectScrub(source, node);
      this.activeScrubNodes.set(source, { node, start: at, end: at + duration });
      try {
        source.start(at, grain.offsetSec, duration);
      } catch (error) {
        this.disconnectScrub(source, node);
        throw error;
      }
    }));
  }

  private disconnectScrub(source: AudioBufferSourceNode, node: GainNode): void {
    source.onended = null;
    source.disconnect();
    node.disconnect();
    this.activeScrubNodes.delete(source);
  }

  stopScrub(): void {
    this.endScrubBatch(false);
  }

  private endScrubBatch(replacing: boolean): void {
    this.scrubEpoch++;
    const now = this.getCurrentTime();
    for (const [source, voice] of this.activeScrubNodes) {
      const { node, start, end } = voice;
      // 连续擦洗时从当前增益快速淡出。仍跟踪至 onended，松手或失效时可立即断开。
      if (replacing && start < now && now < end && typeof node.gain.cancelAndHoldAtTime === "function") {
        voice.end = Math.min(end, now + 0.003);
        node.gain.cancelAndHoldAtTime(now);
        node.gain.linearRampToValueAtTime(0, voice.end);
        source.stop(voice.end);
        continue;
      }
      source.stop();
      this.disconnectScrub(source, node);
    }
  }

  /** 停止所有播放 */
  stopAll(): void {
    this.stopScrub();
    for (const [clipId] of this.activeSourceNodes) {
      this.stopClip(clipId);
    }
  }

  /** 停止特定片段 */
  stopClip(clipId: string): void {
    const entry = this.activeSourceNodes.get(clipId);
    if (entry) {
      try {
        entry.source.stop();
      } catch {
        // 可能已经停止
      }
      entry.source.disconnect();
      entry.gainNode.disconnect();
      this.activeSourceNodes.delete(clipId);
    }
  }

  /** 设置主音量（线性增益） */
  setMasterVolume(gain: number): void {
    const mg = this.masterGain;
    if (mg) {
      mg.gain.value = gain;
    }
  }

  /** 获取当前 AudioContext 时间 */
  getCurrentTime(): number {
    return this.audioContext?.currentTime ?? 0;
  }

  /** 获取 AudioContext 状态 */
  getState(): AudioContextState {
    return this.audioContext?.state ?? "closed";
  }

  /** 清除缓冲区缓存 */
  clearBufferCache(): void {
    this.stopScrub();
    this.clearEpoch += 1;
    this.urlEpochs.clear();
    this.pendingLoads.clear();
    this.bufferCache.clear();
  }

  /** 移除指定 URL 的缓冲区缓存并停止该缓冲对应的在播片段 */
  invalidateBuffer(url: string): void {
    this.stopScrub();
    const cached = this.bufferCache.get(url);
    if (cached) {
      for (const [clipId, entry] of [...this.activeSourceNodes.entries()]) {
        if (entry.source.buffer === cached) {
          this.stopClip(clipId);
        }
      }
    }
    this.urlEpochs.set(url, (this.urlEpochs.get(url) ?? 0) + 1);
    this.pendingLoads.delete(url);
    this.bufferCache.delete(url);
  }

  /** 销毁引擎 */
  dispose(): void {
    this._isDisposed = true;
    this.stopAll();
    this.clearBufferCache();
    if (this.audioContext && this.audioContext.state !== "closed") {
      void this.audioContext.close();
    }
    this.audioContext = null;
    this.masterGain = null;
  }
}

// ============================================================
// 单例
// ============================================================

let instance: AudioEngine | null = null;

export function getAudioEngine(): AudioEngine {
  if (!instance || instance.isDisposed) {
    instance = new AudioEngine();
  }
  return instance;
}
