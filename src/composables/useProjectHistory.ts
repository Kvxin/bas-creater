import {
  computed, inject, nextTick, onBeforeUnmount, onMounted, provide, readonly, ref, shallowRef, watch,
  type InjectionKey, type Ref
} from "vue";
import { useI18n } from "vue-i18n";
import { isMacUserAgent, projectShortcut } from "@/core/shortcuts";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import { describeLoadedAudio, resolveAudioLocation, useAudioStore } from "@/stores/audio";
import { useTimelineStore } from "@/stores/timeline";
import { useAppDialogStore } from "@/stores/appDialog";
import { DEFAULT_COORDINATE_REFERENCE } from "@/core/coordinates";
import { summarizeProjectHistoryChange, type ProjectHistoryData, type ProjectHistorySummary } from "@/core/projectHistory";
import type { KeyframeChannelId, KeyframeSelectionKey } from "@/types/timeline";
import { restoreProjectAudio } from "@/services/storage/projectStorage";
import type { AudioResource } from "@/types/resource";
import { isEditableEventTarget } from "@/utils/keyboard";

const MAX_ENTRIES = 100;
const MAX_BYTES = 10 * 1024 * 1024;

type Snapshot = ProjectHistoryData & {
  selectedDanmuId: string | null;
  selectedTrackId: string | null;
  selectedClipIds: string[];
  selectedClipId: string | null;
  selectedKeyframeId: string | null;
  selectedKeyframeChannel?: KeyframeChannelId | null;
  selectedKeyframeKeys?: KeyframeSelectionKey[];
  activeGroupPath: string[];
};

type Metadata = { id: number; timestamp: number; summary: ProjectHistorySummary | { code: "initial" | "earliest" } };
type RippleView = { currentTime: number; inMs: number | null; outMs: number | null };
type Entry = { before: string; after: string; metadata: Metadata; ripple?: { before: RippleView; after: RippleView } };
const entryBytes = (entry: Entry) => (entry.before.length + entry.after.length) * 2;
const matchesFile = (file: File, expected: { size?: number; type?: string }) =>
  (expected.size === undefined || file.size === expected.size) && (!expected.type || !file.type || file.type === expected.type);

export type ProjectHistory = ReturnType<typeof useProjectHistory>;

type RunNudge = (target: string, edit: () => void, options?: { allowPointerDown: boolean }) => void;
const nudgeKey: InjectionKey<RunNudge> = Symbol("historyNudge");
export const useHistoryNudge = () => inject(nudgeKey, (_target, edit) => edit());

/** 工程历史只保留可序列化数据；播放状态和浏览器资源不进入历史。 */
export function useProjectHistory(isHydrating: Ref<boolean>, projectId: string, restoreAudio = restoreProjectAudio) {
  const { t } = useI18n();
  const dialog = useAppDialogStore();
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  const audio = useAudioStore();
  const assets = useAssetsStore();
  // 同一条时间线在 cursor 处分为可撤销前缀、可重做后缀；视图不持有快照字符串。
  const journal = shallowRef<Entry[]>([]);
  const cursor = ref(0);
  const initial = shallowRef<Metadata | null>(null);
  const pendingRestore = shallowRef<symbol | null>(null);
  const isRestoring = computed(() => pendingRestore.value !== null);
  const undoCount = computed(() => cursor.value);
  const redoCount = computed(() => journal.value.length - cursor.value);
  const canUndo = computed(() => !isRestoring.value && undoCount.value > 0);
  const canRedo = computed(() => !isRestoring.value && redoCount.value > 0);
  const entries = computed(() => {
    const rows = initial.value ? [initial.value, ...journal.value.map(entry => entry.metadata)] : [];
    return readonly(rows.map((row, index) => ({
      ...row, index, isCurrent: index === cursor.value, isFuture: index > cursor.value
    })));
  });
  let nextId = 0;
  let baseline = "";
  let dirty = false;
  let applying = false;
  let pointerDown = false;
  let inputActive = false;
  let scheduled = false;
  let revision = 0;
  let disposed = false;

  const snapshot = () => JSON.stringify({
    tracks: timeline.rootTracks,
    markers: timeline.rootMarkers,
    fps: timeline.fps,
    canvas: timeline.projectCanvas,
    assets: assets.assets.map((asset) => {
      if (asset.type !== "audio-file") return asset;
      const resource = audio.resourceMap.get(asset.id);
      return {
        ...asset,
        audio: resource ? describeLoadedAudio(resource, asset.audio) : asset.audio,
        location: resolveAudioLocation(asset.audio, asset.location, resource)
      };
    }),
    bins: assets.bins,
    loadedAudioIds: audio.audioResources.map((resource) => resource.id),
    selectedDanmuId: danmu.selectedId,
    selectedTrackId: timeline.selectedTrackId,
    selectedClipIds: timeline.selectedClipIds,
    selectedClipId: timeline.selectedClipId,
    selectedKeyframeId: timeline.selectedKeyframeId,
    selectedKeyframeChannel: timeline.selectedKeyframeChannel,
    selectedKeyframeKeys: timeline.selectedKeyframeKeys,
    activeGroupPath: timeline.activeGroupPath
  } satisfies Snapshot, (key, value: unknown) =>
    key === "coverUrl" && typeof value === "string" && value.startsWith("blob:") ? undefined : value);

  const projectData = (state: Snapshot) => JSON.stringify([
    state.tracks, state.markers, state.fps, state.canvas, state.assets, state.bins, state.loadedAudioIds
  ]);

  const commit = (captured?: string, ripple?: Entry["ripple"]) => {
    if (!dirty || isHydrating.value || applying || disposed) return;
    dirty = false;
    const after = captured ?? snapshot();
    const areaChanged = ripple && (ripple.before.inMs !== ripple.after.inMs || ripple.before.outMs !== ripple.after.outMs);
    if (baseline === after && !areaChanged) return;
    const beforeState = JSON.parse(baseline) as Snapshot;
    const afterState = JSON.parse(after) as Snapshot;
    if (areaChanged || projectData(beforeState) !== projectData(afterState)) {
      const metadata = {
        id: ++nextId, timestamp: Date.now(), summary: summarizeProjectHistoryChange(beforeState, afterState)
      };
      const next = journal.value.slice(0, cursor.value);
      next.push({ before: baseline, after, metadata, ripple });
      let bytes = next.reduce((sum, entry) => sum + entryBytes(entry), 0);
      while (next.length > MAX_ENTRIES || bytes > MAX_BYTES) {
        const removed = next.shift()!;
        bytes -= entryBytes(removed);
        initial.value = { ...removed.metadata, summary: { code: "earliest" } };
      }
      journal.value = next;
      cursor.value = next.length;
    }
    baseline = after;
  };

  // 外部写入之后才会触发同步监听，故需要按键结束时的快照来隔离下一笔编辑。
  let pendingNudge: { target: string; after: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let nudging = false;
  const flushNudge = () => {
    if (!pendingNudge) return;
    const { after, timer } = pendingNudge;
    pendingNudge = null;
    clearTimeout(timer);
    commit(after);
  };
  const runNudge: RunNudge = (target, edit, options) => {
    if (isHydrating.value || applying || isRestoring.value || disposed || inputActive || dialog.current) return;
    if (pointerDown && !options?.allowPointerDown) return;
    if (pendingNudge && pendingNudge.target !== target) flushNudge();
    if (!pendingNudge) {
      commit();
      baseline = snapshot();
    }
    nudging = true;
    try {
      edit();
    } finally {
      nudging = false;
      if (dirty) {
        if (pendingNudge) clearTimeout(pendingNudge.timer);
        pendingNudge = { target, after: snapshot(), timer: setTimeout(flushNudge, 450) };
      }
    }
  };
  provide(nudgeKey, runNudge);
  // 只有波纹事务附带操作前后视图；单独拖动播放头、工作区不应写历史或触发快照。
  const rippleView = (): RippleView => ({
    currentTime: timeline.currentTime, inMs: timeline.workAreaInMs, outMs: timeline.workAreaOutMs
  });
  const stopRippleHistory = timeline.$onAction(({ name, after }) => {
    if (name !== "insertBlankTimeAtPlayhead" && name !== "extractWorkArea") return;
    if (isHydrating.value || applying || disposed) return;
    flushNudge();
    commit();
    const before = rippleView();
    const previous = snapshot();
    after(result => {
      if (!result.applied) return;
      baseline = previous;
      // 仅顺移工作区端点时不会触发文档监听，也必须让旧分支上挂起的音频恢复失效。
      if (!dirty) markDirty();
      commit(undefined, { before, after: rippleView() });
    });
  });
  watch(() => [timeline.selectedClipIds, timeline.selectedClipId, timeline.selectedKeyframeId,
    timeline.selectedKeyframeChannel, timeline.selectedKeyframeKeys, timeline.activeGroupPath], () => {
    if (!nudging) flushNudge();
  }, { deep: true, flush: "sync" });

  const scheduleCommit = () => {
    if (scheduled) return;
    scheduled = true;
    void nextTick(() => {
      scheduled = false;
      if (!pointerDown && !inputActive && !pendingNudge) commit();
    });
  };

  const markDirty = () => {
    if (isHydrating.value || applying || disposed) return;
    if (!nudging) flushNudge();
    revision++;
    dirty = true;
    if (!nudging) scheduleCommit();
  };

  watch(() => [timeline.rootTracks, timeline.rootMarkers, timeline.fps, timeline.projectCanvas, assets.assets, assets.bins,
    audio.audioResources.map(({ id, name, duration, coverUrl, sourcePath, relativePath }) =>
      [id, name, duration, coverUrl, sourcePath, relativePath])], markDirty, { deep: true, flush: "sync" });
  const reset = () => {
    flushNudge();
    revision++;
    pendingRestore.value = null;
    journal.value = [];
    initial.value = null;
    cursor.value = 0;
    baseline = "";
    dirty = pointerDown = inputActive = false;
  };
  watch(isHydrating, hydrating => {
    if (hydrating) reset();
    else {
      baseline = snapshot();
      initial.value = { id: ++nextId, timestamp: Date.now(), summary: { code: "initial" } };
    }
  }, { flush: "sync", immediate: true });

  const apply = (state: Snapshot, resources: AudioResource[], ripple?: RippleView) => {
    applying = true;
    try {
      for (const resource of resources) {
        const asset = state.assets.find((item) => item.id === resource.id);
        if (asset?.type === "audio-file") {
          resource.name = asset.audio.name;
          resource.duration = asset.audio.duration;
          resource.coverUrl = asset.audio.coverUrl;
        }
      }
      timeline.rootTracks = state.tracks;
      timeline.rootMarkers = state.markers;
      timeline.setFps(state.fps);
      const nextCanvas = state.canvas ?? DEFAULT_COORDINATE_REFERENCE;
      timeline.setProjectCanvas(nextCanvas.width, nextCanvas.height);
      timeline.switchGroupView(state.activeGroupPath);
      if (ripple) {
        timeline.isPlaying = false;
        timeline.setWorkArea(ripple.inMs, ripple.outMs);
        timeline.currentTime = ripple.currentTime;
      }
      if (state.selectedTrackId && !state.selectedClipIds.length) {
        timeline.selectTrack(state.selectedTrackId);
      } else {
        timeline.setSelectedClips(state.selectedClipIds, state.selectedClipId);
      }
      audio.replaceAll(resources);
      assets.setProject(state.assets, state.bins);
      timeline.selectedKeyframeId = state.selectedKeyframeId;
      timeline.selectedKeyframeChannel = state.selectedKeyframeChannel ?? null;
      timeline.selectedKeyframeKeys = state.selectedKeyframeKeys ?? [];
      danmu.select(state.selectedDanmuId);
      baseline = snapshot();
      dirty = false;
    } finally {
      applying = false;
    }
  };

  const restore = async (target: number): Promise<boolean> => {
    if (target === cursor.value || target < 0 || target > journal.value.length) return false;
    // 保留原快捷键的选区语义：向后取下一次编辑前的选区，向前取目标编辑后的选区。
    const backward = target < cursor.value;
    const entry = journal.value[backward ? target : target - 1]!;
    const side = backward ? "before" : "after";
    const state = JSON.parse(entry[side]) as Snapshot;
    const atRevision = revision;
    const request = Symbol();
    pendingRestore.value = request;
    const stale = () => pendingRestore.value !== request || revision !== atRevision || disposed || isHydrating.value;
    const created: AudioResource[] = [];
    let applied = false;
    let unavailableName: string | null = null;
    try {
      const resources: AudioResource[] = [];
      const byId = new Map(state.assets.map(asset => [asset.id, asset]));
      for (const id of state.loadedAudioIds) {
        const asset = byId.get(id);
        if (asset?.type !== "audio-file") {
          unavailableName = id;
          break;
        }
        const sourcePath = asset.location?.kind === "external" ? asset.location.path : asset.audio.sourcePath;
        const relativePath = asset.location?.kind === "project" ? asset.location.path : asset.audio.relativePath;
        const existing = audio.resourceMap.get(asset.id);
        let resource = existing && existing.sourcePath === sourcePath && existing.relativePath === relativePath ? existing : null;
        if (!resource) {
          unavailableName = asset.audio.name;
          resource = await restoreAudio(projectId, asset);
          if (resource) created.push(resource);
          if (stale()) return false;
        }
        if (!resource || !matchesFile(resource.file, asset.audio)) {
          unavailableName = asset.audio.name;
          break;
        }
        unavailableName = null;
        resources.push(resource);
      }
      if (unavailableName === null && !stale()) {
        for (const resource of audio.audioResources) {
          if (resources.includes(resource)) continue;
          const asset = assets.assets.find(item => item.id === resource.id);
          if (!asset || asset.type !== "audio-file") {
            unavailableName = resource.name;
            break;
          }
          unavailableName = asset.audio.name;
          const probe = await restoreAudio(projectId, asset);
          if (!probe) break;
          URL.revokeObjectURL(probe.url);
          if (stale()) return false;
          if (!matchesFile(probe.file, resource.file)) break;
          unavailableName = null;
        }
      }
      if (stale()) return false;
      if (unavailableName !== null) {
        void dialog.alert(t("resources.historyAudioUnavailable", { name: unavailableName }));
        return false;
      }
      apply(state, resources, entry.ripple?.[side]);
      applied = true;
      cursor.value = target;
      return true;
    } catch (error) {
      if (!stale()) {
        console.error("[ProjectHistory] Failed to restore audio:", error);
        void dialog.alert(t("resources.historyAudioUnavailable", { name: unavailableName || "" }));
      }
      return false;
    } finally {
      if (!applied) for (const resource of created) URL.revokeObjectURL(resource.url);
      if (pendingRestore.value === request) pendingRestore.value = null;
    }
  };

  const navigate = async (command: "undo" | "redo" | number): Promise<boolean> => {
    if (isRestoring.value || isHydrating.value || disposed || dialog.current) return false;
    // 收口输入有可能淘汰最早记录或截断重做分支，按点击时的身份定位，避免跳到错位的记录。
    const id = typeof command === "number" ? entries.value[command]?.id : undefined;
    flushNudge();
    commit();
    if (typeof command === "number") return restore(entries.value.findIndex(row => row.id === id));
    return restore(cursor.value + (command === "undo" ? -1 : 1));
  };
  const undo = () => navigate("undo");
  const redo = () => navigate("redo");
  const jumpTo = (targetIndex: number) => navigate(targetIndex);

  const onKeyDown = (event: KeyboardEvent) => {
    if (isHydrating.value || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
    if (isEditableEventTarget(event.target)) return;
    if (event.target === window && isEditableEventTarget(globalThis.document?.activeElement, "[role='dialog'], [role='alertdialog']")) return;
    const mac = isMacUserAgent(navigator.platform, navigator.userAgent);
    if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
    const action = projectShortcut(event);
    if (action !== "undo" && action !== "redo") return;
    event.preventDefault();
    void navigate(action);
  };

  const onPointerDown = () => {
    flushNudge();
    if (!dirty && !isHydrating.value) baseline = snapshot();
    pointerDown = true;
  };
  const onPointerUp = () => {
    pointerDown = false;
    scheduleCommit();
  };
  const onFocusIn = (event: FocusEvent) => {
    inputActive = isEditableEventTarget(event.target);
    // 命令面板的搜索框可在上一个输入框的 focusout 提交微任务之前获得焦点。
    if (inputActive && !pointerDown && !pendingNudge) commit();
  };
  const onFocusOut = () => {
    inputActive = false;
    scheduleCommit();
  };

  onMounted(() => {
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("focusin", onFocusIn);
    window.addEventListener("focusout", onFocusOut);
  });
  onBeforeUnmount(() => {
    disposed = true;
    stopRippleHistory();
    reset();
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerUp, true);
    window.removeEventListener("focusin", onFocusIn);
    window.removeEventListener("focusout", onFocusOut);
  });

  return { canUndo, canRedo, undoCount, redoCount, isRestoring, entries, currentIndex: undoCount, undo, redo, jumpTo };
}
