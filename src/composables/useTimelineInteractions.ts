import { computed, getCurrentScope, onScopeDispose, reactive, ref, shallowRef, type Ref } from "vue";
import { roundKeyframeTime } from "@/core/keyframes";
import {
  computeClipKeyframeBatchMovePlan,
  computeClipKeyframeStretchPlan,
  computeCrossClipKeyframeBatchMovePlan,
  computeCrossClipKeyframeStretchPlan,
  getClipKeyframeAdapter,
  type KeyframeChannelSelectionEntry,
  type KeyframeChannelTargetItem,
  type CrossClipKeyframeTargetItem
} from "@/core/keyframeChannels";
import { computeRateStretchClipPlan, isTrackEmpty } from "@/core/timelineTracks";
import {
  collectTimelineSnapCandidates,
  getMinClipDurationMs,
  resolveBatchClipDragDelta,
  resolveTimelineSnap,
  roundTimelineMs
} from "@/core/timeline";
import type {
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineSnapCandidate,
  TimelineSnapKind,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import type { useTimelineStore } from "@/stores/timeline";
import type { useDanmuStore } from "@/stores/danmu";
import type { useAudioStore } from "@/stores/audio";

export type UseTimelineInteractionsParams = {
  timelineStore: ReturnType<typeof useTimelineStore>;
  danmuStore: ReturnType<typeof useDanmuStore>;
  audioStore: ReturnType<typeof useAudioStore>;
  pixelsPerSecond: Ref<number>;
  editingGroupId: Ref<string | null>;
  getTrackType: (track: TimelineTrack) => TimelineTrackType | null;
  getClipTimelineType: (clip: TimelineClip) => TimelineTrackType;
};

/** 管理时间轴片段的拖拽跨轨/复制、边缘拉伸、网格/语义吸附与关键帧拖拽交互。 */
export function useTimelineInteractions(params: UseTimelineInteractionsParams) {
  const {
    timelineStore,
    danmuStore,
    audioStore,
    pixelsPerSecond,
    editingGroupId,
    getTrackType,
    getClipTimelineType
  } = params;

  const tempState = reactive({
    startTime: 0,
    duration: 0
  });

  const tooltipPosition = reactive({ x: 0, y: 0 });
  const interactionSnapKind = ref<TimelineSnapKind | null>(null);
  let activeSnapCandidates: TimelineSnapCandidate[] = [];

  // ---- Clip 拖拽逻辑 ----
  const isDraggingClip = ref(false);
  const draggedClipId = ref<string | null>(null);
  const initialClipStartTime = ref(0);
  const dragStartX = ref(0);
  const originalClipTrackId = ref<string | null>(null);
  const dragTargetTrackId = ref<string | null>(null);
  const dragTargetGroupId = ref<string | null>(null);
  const draggedClipType = ref<TimelineTrackType | null>(null);
  const isAltDragCopy = ref(false);
  const isBatchDraggingClips = ref(false);
  const batchDragDeltaMs = ref(0);
  const batchDragInitialStarts = shallowRef<ReadonlyMap<string, number>>(new Map());
  let batchDragMinStartMs = 0;
  let batchDragMovedPx = false;
  let suppressNextClipClick = false;
  let suppressClipClickTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSuppressedClipClick = () => {
    suppressNextClipClick = false;
    if (suppressClipClickTimer !== null) {
      clearTimeout(suppressClipClickTimer);
      suppressClipClickTimer = null;
    }
  };

  const armSuppressNextClipClick = () => {
    clearSuppressedClipClick();
    suppressNextClipClick = true;
    suppressClipClickTimer = setTimeout(() => {
      suppressNextClipClick = false;
      suppressClipClickTimer = null;
    }, 0);
  };

  /** 若刚刚完成实际位移的多选批量拖动，消费同一手势紧随其后的 `click` 以保留选区。 */
  const consumeSuppressedClipClick = (): boolean => {
    if (!suppressNextClipClick) return false;
    clearSuppressedClipClick();
    return true;
  };

  // ---- Clip 调整大小逻辑 (Resize) ----
  const isResizingClip = ref(false);
  const resizingClipId = ref<string | null>(null);
  const resizingHandle = ref<"left" | "right" | null>(null);
  const initialResizeStartTime = ref(0);
  const initialResizeDuration = ref(0);
  const resizeStartX = ref(0);
  const initialResizeSourceInMs = ref(0);
  const resizeAudioDurationMs = ref<number | null>(null);
  const resizingAudio = ref(false);
  const isRateStretchingClip = ref(false);
  const canRateStretchCurrentClip = ref(false);

  // ---- Keyframe 拖拽逻辑 ----
  const isDraggingKeyframe = ref(false);
  const draggedKeyframeId = ref<string | null>(null);
  const draggedKeyframeClipId = ref<string | null>(null);
  const draggedKeyframeChannel = ref<PropertyKeyframeChannelId | null>(null);
  const draggedKeyframeCount = ref(0);
  const isAltStretchingKeyframes = ref(false);
  const keyframeDragDeltaMs = ref(0);
  const keyframeStretchRatio = ref(1);
  const initialKeyframeTime = ref(0);
  const dragKeyframeStartX = ref(0);
  const tempKeyframeTime = ref(0);
  const tempKeyframeTimes = shallowRef<ReadonlyMap<string, number>>(new Map());
  let dragKeyframeEntries: KeyframeChannelSelectionEntry[] = [];
  let dragKeyframeCrossEntries: Array<{ clipId: string; entry: KeyframeChannelSelectionEntry }> = [];
  let pendingKeyframeTargets: KeyframeChannelTargetItem[] = [];
  let pendingCrossKeyframeTargets: CrossClipKeyframeTargetItem[] = [];
  let dragKeyframeStretchSide: "left" | "right" | null = null;
  let dragKeyframeMovedPx = false;
  let suppressNextKeyframeClick = false;
  let suppressKeyframeClickTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSuppressedKeyframeClick = () => {
    suppressNextKeyframeClick = false;
    if (suppressKeyframeClickTimer !== null) {
      clearTimeout(suppressKeyframeClickTimer);
      suppressKeyframeClickTimer = null;
    }
  };

  const armSuppressNextKeyframeClick = () => {
    clearSuppressedKeyframeClick();
    suppressNextKeyframeClick = true;
    suppressKeyframeClickTimer = setTimeout(() => {
      suppressNextKeyframeClick = false;
      suppressKeyframeClickTimer = null;
    }, 0);
  };

  const consumeSuppressedKeyframeClick = (): boolean => {
    if (!suppressNextKeyframeClick) return false;
    clearSuppressedKeyframeClick();
    return true;
  };

  const buildSnapCandidates = (
    excludeClipId?: string | null,
    excludeKeyframeId?: string | null,
    excludeClipIds?: ReadonlySet<string>,
    excludeKeyframeIds?: ReadonlySet<string>
  ) =>
    collectTimelineSnapCandidates({
      tracks: timelineStore.tracks,
      markers: timelineStore.markers,
      playheadTimeMs: timelineStore.currentTime,
      excludeClipId,
      excludeClipIds,
      excludeKeyframeId,
      excludeKeyframeIds
    });

  const snapTime = (rawTimeMs: number, disableSnap = false, clipDurationMs?: number) =>
    resolveTimelineSnap(rawTimeMs, {
      candidates: activeSnapCandidates,
      pixelsPerSecond: pixelsPerSecond.value,
      mode: timelineStore.timeDisplayMode,
      fps: timelineStore.fps,
      snapEnabled: timelineStore.snapEnabled,
      disableSnap,
      clipDurationMs
    });

  const draggedClip = computed(() => clipById.value.get(draggedClipId.value ?? "") ?? null);

  const trackLaneById = computed(() => new Map(timelineStore.trackLanes.map(track => [track.id, track])));
  const clipById = computed(() => {
    const map = new Map<string, TimelineClip>();
    for (const track of timelineStore.trackLanes) {
      for (const clip of track.clips) {
        map.set(clip.id, clip);
      }
    }
    return map;
  });

  const createRafMouseCoalescer = (apply: (event: MouseEvent) => void) => {
    let rafId: number | null = null;
    let pending: MouseEvent | null = null;

    const cancel = () => {
      pending = null;
      if (rafId !== null) {
        if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(rafId);
        }
        rafId = null;
      }
    };

    const flush = () => {
      if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      rafId = null;
      const event = pending;
      pending = null;
      if (event) apply(event);
    };

    const schedule = (event: MouseEvent) => {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        pending = event;
        if (rafId === null) {
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            const next = pending;
            pending = null;
            if (next) apply(next);
          });
        }
        return;
      }
      apply(event);
    };

    return { schedule, flush, cancel };
  };

  const getTrackIdAtPoint = (event: MouseEvent) => {
    const element = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
    const trackElement = element?.closest<HTMLElement>("[data-timeline-track-id]");
    const trackId = trackElement?.dataset.timelineTrackId ?? null;

    if (!trackId || !trackLaneById.value.has(trackId)) {
      return null;
    }

    return trackId;
  };

  /**
   * 单次读取 elementsFromPoint 同时解析鼠标下的目标分组或目标轨道，
   * 避免拖拽帧内重复触发强制同步命中测试与线性扫描。
   */
  const resolveDropTargetAtPoint = (event: MouseEvent): { groupId: string | null; trackId: string | null } => {
    const elements =
      typeof document.elementsFromPoint === "function"
        ? document.elementsFromPoint(event.clientX, event.clientY)
        : ([document.elementFromPoint(event.clientX, event.clientY)].filter(Boolean) as Element[]);

    for (const element of elements) {
      const groupElement = element.closest?.<HTMLElement>('[data-clip-kind="group"]') ?? null;
      const candidateGroupId = groupElement?.dataset.clipId ?? null;
      if (candidateGroupId && candidateGroupId !== draggedClipId.value) {
        if (clipById.value.get(candidateGroupId)?.kind === "group") {
          return { groupId: candidateGroupId, trackId: null };
        }
      }
    }

    for (const element of elements) {
      const trackElement = element.closest?.<HTMLElement>("[data-timeline-track-id]") ?? null;
      const candidateTrackId = trackElement?.dataset.timelineTrackId ?? null;
      if (candidateTrackId && trackLaneById.value.has(candidateTrackId)) {
        return { groupId: null, trackId: candidateTrackId };
      }
    }

    return { groupId: null, trackId: null };
  };

  const canDropDraggedClipIntoGroup = (groupId: string) =>
    timelineStore.canMoveClipIntoGroup(draggedClipId.value, groupId);

  const canDropDraggedClipOnTrack = (track: TimelineTrack) => {
    if (!isDraggingClip.value || isBatchDraggingClips.value || !draggedClipId.value || !draggedClipType.value) {
      return false;
    }
    if (track.id === originalClipTrackId.value) return true;
    if (timelineStore.isTrackLocked(track.id)) return false;

    const targetType = getTrackType(track);
    if (targetType && targetType !== draggedClipType.value) return false;

    return isTrackEmpty(track) || targetType === draggedClipType.value;
  };

  const isDragTargetTrack = (track: TimelineTrack) => {
    return isDraggingClip.value && dragTargetTrackId.value === track.id;
  };

  const isInvalidDragTargetTrack = (track: TimelineTrack) => {
    return isDragTargetTrack(track) && !canDropDraggedClipOnTrack(track);
  };

  const isDraggedClipLeavingTrack = (clip: TimelineClip) => {
    return (
      isDraggingClip.value &&
      draggedClipId.value === clip.id &&
      ((Boolean(dragTargetGroupId.value) && dragTargetGroupId.value !== clip.id) ||
        (Boolean(dragTargetTrackId.value) && dragTargetTrackId.value !== clip.trackId))
    );
  };

  const getClipDisplayStartMs = (clip: TimelineClip) => {
    if (isDraggingClip.value) {
      if (isBatchDraggingClips.value) {
        const batchInitialStart = batchDragInitialStarts.value.get(clip.id);
        if (batchInitialStart !== undefined) {
          return roundTimelineMs(batchInitialStart + batchDragDeltaMs.value);
        }
      } else if (draggedClipId.value === clip.id) {
        return tempState.startTime;
      }
    } else if (isResizingClip.value && resizingClipId.value === clip.id) {
      return tempState.startTime;
    }
    return clip.startTime;
  };

  const getClipStyle = (clip: TimelineClip) => {
    const startTime = getClipDisplayStartMs(clip);
    let duration = clip.duration;
    let zIndex = 1;

    if (
      isDraggingClip.value &&
      (isBatchDraggingClips.value ? batchDragInitialStarts.value.has(clip.id) : draggedClipId.value === clip.id)
    ) {
      zIndex = 100;
    } else if (isResizingClip.value && resizingClipId.value === clip.id) {
      duration = tempState.duration;
      zIndex = 100;
    }

    const left = (startTime / 1000) * pixelsPerSecond.value;
    const width = (duration / 1000) * pixelsPerSecond.value;

    return {
      left: `${left}px`,
      width: `${Math.max(clip.kind === "group" ? 28 : 2, width)}px`,
      zIndex
    };
  };

  const getDragGhostClipStyle = (clip: TimelineClip) => {
    const left = (tempState.startTime / 1000) * pixelsPerSecond.value;
    const width = (clip.duration / 1000) * pixelsPerSecond.value;

    return {
      left: `${left}px`,
      width: `${Math.max(clip.kind === "group" ? 28 : 2, width)}px`,
      zIndex: 110
    };
  };

  const applyDragClip = (e: MouseEvent) => {
    if (!isDraggingClip.value || !draggedClipId.value || pixelsPerSecond.value <= 0) return;

    const deltaX = e.clientX - dragStartX.value;
    const deltaMs = (deltaX / pixelsPerSecond.value) * 1000;

    if (isBatchDraggingClips.value) {
      if (Math.abs(deltaX) >= 3) batchDragMovedPx = true;
      const resolved = resolveBatchClipDragDelta({
        rawDeltaMs: deltaMs,
        anchorStartMs: initialClipStartTime.value,
        anchorDurationMs: tempState.duration,
        minStartMs: batchDragMinStartMs,
        candidates: activeSnapCandidates,
        pixelsPerSecond: pixelsPerSecond.value,
        mode: timelineStore.timeDisplayMode,
        fps: timelineStore.fps,
        snapEnabled: timelineStore.snapEnabled,
        disableSnap: Boolean(e.shiftKey)
      });
      batchDragDeltaMs.value = resolved.deltaMs;
      tempState.startTime = resolved.anchorStartTimeMs;
      interactionSnapKind.value = resolved.kind;
      isAltDragCopy.value = false;
      document.body.style.cursor = "move";
      tooltipPosition.x = e.clientX + 15;
      tooltipPosition.y = e.clientY + 15;
      return;
    }

    const rawStartTime = Math.max(0, initialClipStartTime.value + deltaMs);
    const snapped = snapTime(rawStartTime, Boolean(e.shiftKey), tempState.duration);

    tempState.startTime = snapped.timeMs;
    interactionSnapKind.value = snapped.kind;

    const hitTarget = resolveDropTargetAtPoint(e);
    dragTargetGroupId.value = hitTarget.groupId;
    dragTargetTrackId.value = hitTarget.groupId ? null : (hitTarget.trackId ?? dragTargetTrackId.value);

    isAltDragCopy.value = Boolean(e.altKey);
    const crossingTracks = Boolean(hitTarget.groupId) || dragTargetTrackId.value !== originalClipTrackId.value;
    document.body.style.cursor = e.altKey && crossingTracks ? "copy" : "move";

    tooltipPosition.x = e.clientX + 15;
    tooltipPosition.y = e.clientY + 15;
  };

  const dragClipCoalescer = createRafMouseCoalescer(applyDragClip);
  const onDragClip = (e: MouseEvent) => {
    if (!isDraggingClip.value || !draggedClipId.value || pixelsPerSecond.value <= 0) return;
    dragClipCoalescer.schedule(e);
  };

  const cancelDragClip = () => {
    const wasActive = isDraggingClip.value;
    dragClipCoalescer.cancel();
    isDraggingClip.value = false;
    draggedClipId.value = null;
    originalClipTrackId.value = null;
    dragTargetTrackId.value = null;
    dragTargetGroupId.value = null;
    draggedClipType.value = null;
    isAltDragCopy.value = false;
    isBatchDraggingClips.value = false;
    batchDragDeltaMs.value = 0;
    batchDragInitialStarts.value = new Map();
    batchDragMinStartMs = 0;
    batchDragMovedPx = false;
    interactionSnapKind.value = null;
    activeSnapCandidates = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", onDragClip);
      window.removeEventListener("mouseup", stopDragClip);
    }
    if (wasActive && typeof document !== "undefined") {
      document.body.style.cursor = "";
    }
  };

  const stopDragClip = () => {
    if (isDraggingClip.value && draggedClipId.value) {
      dragClipCoalescer.flush();
      if (isBatchDraggingClips.value) {
        const deltaMs = batchDragDeltaMs.value;
        const clipIds = [...batchDragInitialStarts.value.keys()];
        const didMove = deltaMs !== 0 || batchDragMovedPx;
        if (deltaMs !== 0 && clipIds.length > 0) {
          timelineStore.shiftClipsStartTime(clipIds, deltaMs);
        }
        if (didMove) {
          armSuppressNextClipClick();
        }
        cancelDragClip();
        return;
      }

      if (dragTargetGroupId.value) {
        if (isAltDragCopy.value) {
          timelineStore.copyClipIntoGroup(draggedClipId.value, dragTargetGroupId.value);
        } else {
          timelineStore.moveClipIntoGroup(draggedClipId.value, dragTargetGroupId.value);
        }
      } else {
        const targetTrackId = dragTargetTrackId.value ?? originalClipTrackId.value;
        const targetTrack = targetTrackId ? trackLaneById.value.get(targetTrackId) : undefined;

        if (isAltDragCopy.value && targetTrackId && targetTrackId !== originalClipTrackId.value && targetTrack) {
          timelineStore.copyClipToTrack(draggedClipId.value, targetTrackId, {
            startTime: tempState.startTime
          });
        } else {
          const moved =
            Boolean(targetTrackId) &&
            Boolean(targetTrack) &&
            timelineStore.moveClipToTrack(
              draggedClipId.value,
              targetTrackId!,
              { startTime: tempState.startTime },
              {
                clipType: draggedClipType.value ?? undefined,
                targetTrackType: targetTrack ? getTrackType(targetTrack) : null
              }
            );

          if (!moved && originalClipTrackId.value) {
            timelineStore.moveClipToTrack(
              draggedClipId.value,
              originalClipTrackId.value,
              { startTime: tempState.startTime },
              { clipType: draggedClipType.value ?? undefined }
            );
          }
        }
      }
    }

    cancelDragClip();
  };

  const startDragClip = (e: MouseEvent, clip: TimelineClip) => {
    clearSuppressedClipClick();
    if (e.button !== 0) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || editingGroupId.value === clip.id) return;
    if (timelineStore.isTrackLocked(clip.trackId)) return;

    if ((e.target as HTMLElement | null)?.dataset?.handle) return;

    e.stopPropagation();
    e.preventDefault();

    if (!timelineStore.selectedClipIds.includes(clip.id)) timelineStore.setSelectedClip(clip.id);

    const movableStarts = new Map<string, number>();
    let selectedInScopeCount = 0;
    if (timelineStore.selectedClipIds.length > 1) {
      const selectedSet = new Set(timelineStore.selectedClipIds);
      for (const track of timelineStore.trackLanes) {
        const locked = timelineStore.isTrackLocked(track.id);
        for (const item of track.clips) {
          if (!selectedSet.has(item.id)) continue;
          selectedInScopeCount += 1;
          if (!locked) movableStarts.set(item.id, item.startTime);
        }
      }
    }
    const isBatch = selectedInScopeCount > 1 && movableStarts.size > 0;

    isDraggingClip.value = true;
    draggedClipId.value = clip.id;
    initialClipStartTime.value = clip.startTime;
    dragStartX.value = e.clientX;
    originalClipTrackId.value = clip.trackId;
    dragTargetTrackId.value = isBatch ? null : clip.trackId;
    dragTargetGroupId.value = null;
    draggedClipType.value = getClipTimelineType(clip);
    isAltDragCopy.value = false;
    isBatchDraggingClips.value = isBatch;
    batchDragDeltaMs.value = 0;
    batchDragInitialStarts.value = isBatch ? movableStarts : new Map();
    batchDragMinStartMs = isBatch ? Math.min(...movableStarts.values()) : clip.startTime;
    batchDragMovedPx = false;
    interactionSnapKind.value = null;
    activeSnapCandidates = isBatch
      ? buildSnapCandidates(null, null, new Set(movableStarts.keys()))
      : buildSnapCandidates(clip.id);

    tempState.startTime = clip.startTime;
    tempState.duration = clip.duration;

    tooltipPosition.x = e.clientX + 15;
    tooltipPosition.y = e.clientY + 15;

    document.body.style.cursor = "move";
    window.addEventListener("mousemove", onDragClip);
    window.addEventListener("mouseup", stopDragClip);
  };

  const applyResizeClip = (e: MouseEvent) => {
    if (!isResizingClip.value || !resizingClipId.value) return;

    const deltaX = e.clientX - resizeStartX.value;
    const deltaMs = (deltaX / pixelsPerSecond.value) * 1000;
    const minFrameDuration = Math.min(getMinClipDurationMs(timelineStore.fps), initialResizeDuration.value);

    if (resizingHandle.value === "right") {
      const rawEndTime = Math.max(initialResizeStartTime.value + minFrameDuration, initialResizeStartTime.value + initialResizeDuration.value + deltaMs);
      const snapped = snapTime(rawEndTime, Boolean(e.shiftKey));
      let newDuration = roundTimelineMs(snapped.timeMs - initialResizeStartTime.value);
      newDuration = Math.max(minFrameDuration, newDuration);
      if (resizeAudioDurationMs.value !== null) {
        newDuration = Math.min(newDuration, roundTimelineMs(Math.max(0, resizeAudioDurationMs.value - initialResizeSourceInMs.value)));
      }

      tempState.duration = newDuration;
      interactionSnapKind.value = snapped.kind;
    } else {
      const initialEnd = initialResizeStartTime.value + initialResizeDuration.value;
      const rawStart = Math.max(0, initialResizeStartTime.value + deltaMs);
      const snapped = snapTime(rawStart, Boolean(e.shiftKey));
      let newStartTime = snapped.timeMs;
      let newDuration = roundTimelineMs(initialEnd - newStartTime);

      if (newStartTime < 0) {
        newStartTime = 0;
        newDuration = roundTimelineMs(initialEnd);
      }
      if (resizingAudio.value && newStartTime < initialResizeStartTime.value - initialResizeSourceInMs.value) {
        newStartTime = roundTimelineMs(initialResizeStartTime.value - initialResizeSourceInMs.value);
        newDuration = roundTimelineMs(initialEnd - newStartTime);
      }
      if (newDuration < minFrameDuration) {
        newDuration = minFrameDuration;
        newStartTime = roundTimelineMs(initialEnd - minFrameDuration);
      }

      tempState.startTime = newStartTime;
      tempState.duration = newDuration;
      interactionSnapKind.value = snapped.kind;
    }

    isRateStretchingClip.value = canRateStretchCurrentClip.value && Boolean(e.altKey);

    tooltipPosition.x = e.clientX + 15;
    tooltipPosition.y = e.clientY + 15;
  };

  const resizeClipCoalescer = createRafMouseCoalescer(applyResizeClip);
  const onResizeClip = (e: MouseEvent) => {
    if (!isResizingClip.value || !resizingClipId.value) return;
    resizeClipCoalescer.schedule(e);
  };

  const cancelResizeClip = () => {
    const wasActive = isResizingClip.value;
    resizeClipCoalescer.cancel();
    isResizingClip.value = false;
    resizingClipId.value = null;
    resizingHandle.value = null;
    isRateStretchingClip.value = false;
    canRateStretchCurrentClip.value = false;
    interactionSnapKind.value = null;
    activeSnapCandidates = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", onResizeClip);
      window.removeEventListener("mouseup", stopResizeClip);
    }
    if (wasActive && typeof document !== "undefined") {
      document.body.style.cursor = "";
    }
  };

  const stopResizeClip = () => {
    if (isResizingClip.value && resizingClipId.value) {
      resizeClipCoalescer.flush();
      if (isRateStretchingClip.value) {
        timelineStore.rateStretchClip(resizingClipId.value, tempState.startTime, tempState.duration);
      } else {
        timelineStore.trimClip(resizingClipId.value, tempState.startTime, tempState.duration);
      }
    }

    cancelResizeClip();
  };

  const startResizeClip = (e: MouseEvent, clip: TimelineClip, handle: "left" | "right") => {
    if (clip.kind === "group" || timelineStore.isTrackLocked(clip.trackId)) return;
    e.stopPropagation();
    e.preventDefault();

    isResizingClip.value = true;
    resizingClipId.value = clip.id;
    resizingHandle.value = handle;
    initialResizeStartTime.value = clip.startTime;
    initialResizeDuration.value = clip.duration;
    initialResizeSourceInMs.value = clip.sourceInMs ?? 0;
    const audio = audioStore.audioResources.find(resource => resource.id === clip.resourceId);
    resizingAudio.value = Boolean(audio);
    canRateStretchCurrentClip.value =
      !resizingAudio.value &&
      (clip.kind !== "resource" || clip.sourceInMs === undefined) &&
      getClipTimelineType(clip) !== "audio";
    isRateStretchingClip.value = false;
    resizeAudioDurationMs.value = audio?.duration && audio.duration > 0 ? audio.duration : null;
    resizeStartX.value = e.clientX;
    interactionSnapKind.value = null;
    activeSnapCandidates = buildSnapCandidates(clip.id);

    tempState.startTime = clip.startTime;
    tempState.duration = clip.duration;

    tooltipPosition.x = e.clientX + 15;
    tooltipPosition.y = e.clientY + 15;

    document.body.style.cursor = handle === "left" ? "w-resize" : "e-resize";
    window.addEventListener("mousemove", onResizeClip);
    window.addEventListener("mouseup", stopResizeClip);
  };

  const selectKeyframeMarker = (
    clip: TimelineClip,
    marker: { id: string; isBase: boolean },
    event?: MouseEvent,
    channel?: PropertyKeyframeChannelId | null
  ) => {
    if (consumeSuppressedKeyframeClick()) return;
    if (clip.kind === "group") return;
    event?.stopPropagation();

    if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      if (!marker.isBase && channel) {
        timelineStore.toggleKeyframeSelection(clip.id, marker.id, channel);
        danmuStore.select(clip.kind === "resource" ? clip.resourceId : null);
      }
      return;
    }

    if (
      event?.altKey &&
      channel &&
      timelineStore.selectedKeyframeKeys.length > 1 &&
      timelineStore.selectedKeyframeKeys.some(
        (item) => item.clipId === clip.id && item.keyframeId === marker.id && item.channel === channel
      )
    ) {
      return;
    }

    timelineStore.setSelectedClip(clip.id);
    if (!marker.isBase && channel) {
      timelineStore.selectChannelKeyframe(clip.id, marker.id, channel);
    } else {
      timelineStore.clearSelectedKeyframes();
      timelineStore.setSelectedKeyframe(marker.id);
      if (channel !== undefined) {
        timelineStore.setSelectedKeyframeChannel(channel);
      }
    }
    if (clip.kind === "resource") {
      danmuStore.select(clip.resourceId);
    } else {
      danmuStore.select(null);
    }
  };

  const getKeyframeMarkerStyle = (
    clip: TimelineClip,
    marker: { id: string; timeMs: number },
    channel?: PropertyKeyframeChannelId | null
  ) => {
    let timeMs = marker.timeMs;

    if (isRateStretchingClip.value && resizingClipId.value === clip.id) {
      const plan = computeRateStretchClipPlan(clip, tempState.startTime, tempState.duration);
      const mapped = plan?.keyframes?.find((keyframe) => keyframe.id === marker.id)?.timeMs;
      if (mapped !== undefined) timeMs = mapped;
    }

    if (isDraggingKeyframe.value && (draggedKeyframeClipId.value === clip.id || dragKeyframeCrossEntries.some(item => item.clipId === clip.id))) {
      if ((dragKeyframeEntries.length > 0 || dragKeyframeCrossEntries.length > 0) && channel) {
        const preview = tempKeyframeTimes.value.get(`${clip.id}::${marker.id}::${channel}`) ??
          tempKeyframeTimes.value.get(`${marker.id}::${channel}`);
        if (preview !== undefined) timeMs = preview;
      } else if (
        draggedKeyframeId.value === marker.id &&
        (!draggedKeyframeChannel.value || !channel || draggedKeyframeChannel.value === channel)
      ) {
        timeMs = tempKeyframeTime.value;
      }
    }

    // 实时向左/向右拖拽片段左边缘时，关键帧标记在时间轴上保持原绝对位置不动。
    if (
      isResizingClip.value &&
      resizingClipId.value === clip.id &&
      resizingHandle.value === "left" &&
      !resizingAudio.value
    ) {
      timeMs -= tempState.startTime - initialResizeStartTime.value;
    }

    const leftPx = (timeMs / 1000) * pixelsPerSecond.value;

    return {
      left: `${leftPx}px`
    };
  };

  const getEffectSpanPreview = (clip: TimelineClip, effectId: string, fallback: [number, number]): [number, number] => {
    if (!isRateStretchingClip.value || resizingClipId.value !== clip.id || clip.kind !== "resource") {
      return fallback;
    }
    const plan = computeRateStretchClipPlan(clip, tempState.startTime, tempState.duration);
    return plan?.effects?.find((effect) => effect.id === effectId)?.span ?? fallback;
  };

  const applyDragKeyframe = (event: MouseEvent) => {
    if (!isDraggingKeyframe.value || !draggedKeyframeClipId.value || pixelsPerSecond.value <= 0) return;
    const clip = clipById.value.get(draggedKeyframeClipId.value);
    if (!clip) return;

    const deltaX = event.clientX - dragKeyframeStartX.value;
    if (Math.abs(deltaX) >= 3) dragKeyframeMovedPx = true;
    const deltaMs = (deltaX / pixelsPerSecond.value) * 1000;
    const rawAbsoluteMs = Math.max(0, clip.startTime + initialKeyframeTime.value + deltaMs);
    const snapped = snapTime(rawAbsoluteMs, Boolean(event.shiftKey));
    interactionSnapKind.value = snapped.kind;
    const snappedLocalMs = roundKeyframeTime(snapped.timeMs - clip.startTime);

    if (dragKeyframeCrossEntries.length > 0) {
      const crossInputs = [...new Set(dragKeyframeCrossEntries.map(item => item.clipId))]
        .map(clipId => ({
          clipId,
          clip: clipById.value.get(clipId),
          entries: dragKeyframeCrossEntries.filter(item => item.clipId === clipId).map(item => item.entry)
        }))
        .filter((item): item is { clipId: string; clip: TimelineClip; entries: KeyframeChannelSelectionEntry[] } => Boolean(item.clip));
      if (Boolean(event.altKey) && dragKeyframeStretchSide !== null) {
        const stretchPlan = computeCrossClipKeyframeStretchPlan(
          crossInputs,
          dragKeyframeStretchSide,
          snapped.timeMs
        );
        if (stretchPlan) {
          if (stretchPlan.boundaryTimeMs !== snapped.timeMs) interactionSnapKind.value = null;
          isAltStretchingKeyframes.value = true;
          keyframeStretchRatio.value = stretchPlan.scaleRatio;
          tempKeyframeTime.value = stretchPlan.boundaryTimeMs;
          pendingCrossKeyframeTargets = stretchPlan.targets;
          tempKeyframeTimes.value = new Map(
            stretchPlan.targets.map(item => [`${item.clipId}::${item.keyframeId}::${item.channel}`, item.targetTimeMs] as const)
          );
        }
      } else {
        const requestedDeltaMs = roundKeyframeTime(snapped.timeMs - (draggedKeyframeClipId.value ? clip.startTime + initialKeyframeTime.value : snapped.timeMs));
        const movePlan = computeCrossClipKeyframeBatchMovePlan(crossInputs, requestedDeltaMs);
        isAltStretchingKeyframes.value = false;
        keyframeStretchRatio.value = 1;
        if (movePlan) {
          if (movePlan.deltaMs !== requestedDeltaMs) interactionSnapKind.value = null;
          keyframeDragDeltaMs.value = movePlan.deltaMs;
          tempKeyframeTime.value = roundKeyframeTime(initialKeyframeTime.value + movePlan.deltaMs);
          pendingCrossKeyframeTargets = movePlan.targets;
          tempKeyframeTimes.value = new Map(
            movePlan.targets.map(item => [`${item.clipId}::${item.keyframeId}::${item.channel}`, item.targetTimeMs] as const)
          );
        }
      }
    } else if (dragKeyframeEntries.length > 0) {
      if (Boolean(event.altKey) && dragKeyframeStretchSide !== null) {
        const stretchPlan = computeClipKeyframeStretchPlan(
          clip,
          dragKeyframeEntries,
          dragKeyframeStretchSide,
          snappedLocalMs
        );
        if (stretchPlan) {
          if (stretchPlan.boundaryTimeMs !== snappedLocalMs) {
            interactionSnapKind.value = null;
          }
          isAltStretchingKeyframes.value = true;
          keyframeStretchRatio.value = stretchPlan.scaleRatio;
          tempKeyframeTime.value = stretchPlan.boundaryTimeMs;
          pendingKeyframeTargets = stretchPlan.targets;
          tempKeyframeTimes.value = new Map(
            stretchPlan.targets.map((item) => [`${draggedKeyframeClipId.value}::${item.keyframeId}::${item.channel}`, item.targetTimeMs] as const)
          );
        }
      } else {
        const requestedDeltaMs = roundKeyframeTime(snappedLocalMs - initialKeyframeTime.value);
        const movePlan = computeClipKeyframeBatchMovePlan(clip, dragKeyframeEntries, requestedDeltaMs);
        isAltStretchingKeyframes.value = false;
        keyframeStretchRatio.value = 1;
        if (movePlan) {
          if (movePlan.deltaMs !== requestedDeltaMs) {
            interactionSnapKind.value = null;
          }
          keyframeDragDeltaMs.value = movePlan.deltaMs;
          tempKeyframeTime.value = roundKeyframeTime(initialKeyframeTime.value + movePlan.deltaMs);
          pendingKeyframeTargets = movePlan.targets;
          tempKeyframeTimes.value = new Map(
            movePlan.targets.map((item) => [`${draggedKeyframeClipId.value}::${item.keyframeId}::${item.channel}`, item.targetTimeMs] as const)
          );
        }
      }
    } else {
      isAltStretchingKeyframes.value = false;
      tempKeyframeTime.value = snappedLocalMs;
    }

    tooltipPosition.x = event.clientX + 15;
    tooltipPosition.y = event.clientY + 15;
  };

  const dragKeyframeCoalescer = createRafMouseCoalescer(applyDragKeyframe);
  const onDragKeyframe = (event: MouseEvent) => {
    if (!isDraggingKeyframe.value || !draggedKeyframeClipId.value) return;
    dragKeyframeCoalescer.schedule(event);
  };

  const cancelDragKeyframe = () => {
    const wasActive = isDraggingKeyframe.value;
    dragKeyframeCoalescer.cancel();
    isDraggingKeyframe.value = false;
    draggedKeyframeId.value = null;
    draggedKeyframeClipId.value = null;
    draggedKeyframeChannel.value = null;
    draggedKeyframeCount.value = 0;
    isAltStretchingKeyframes.value = false;
    keyframeDragDeltaMs.value = 0;
    keyframeStretchRatio.value = 1;
    tempKeyframeTimes.value = new Map();
    dragKeyframeEntries = [];
    dragKeyframeCrossEntries = [];
    pendingKeyframeTargets = [];
    pendingCrossKeyframeTargets = [];
    dragKeyframeStretchSide = null;
    dragKeyframeMovedPx = false;
    interactionSnapKind.value = null;
    activeSnapCandidates = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", onDragKeyframe);
      window.removeEventListener("mouseup", stopDragKeyframe);
    }
    if (wasActive && typeof document !== "undefined") {
      document.body.style.cursor = "";
    }
  };

  const stopDragKeyframe = () => {
    let didCommit = false;
    if (isDraggingKeyframe.value && draggedKeyframeClipId.value && draggedKeyframeId.value) {
      dragKeyframeCoalescer.flush();
      if (dragKeyframeCrossEntries.length > 0) {
        const hasMoved = pendingCrossKeyframeTargets.some((item) => item.targetTimeMs !== item.sourceTimeMs);
        if (hasMoved) {
          if (isAltStretchingKeyframes.value && dragKeyframeStretchSide) {
            timelineStore.stretchSelectedKeyframes(dragKeyframeStretchSide, tempKeyframeTime.value);
          } else {
            timelineStore.moveSelectedKeyframes(keyframeDragDeltaMs.value);
          }
          didCommit = true;
        }
      } else if (dragKeyframeEntries.length > 0) {
        const hasMoved = pendingKeyframeTargets.some((item) => item.targetTimeMs !== item.sourceTimeMs);
        if (hasMoved) {
          timelineStore.applyBatchKeyframeTargets(draggedKeyframeClipId.value, pendingKeyframeTargets);
          didCommit = true;
        }
      } else if (tempKeyframeTime.value !== initialKeyframeTime.value) {
        if (draggedKeyframeChannel.value) {
          timelineStore.moveChannelKeyframe(
            draggedKeyframeClipId.value,
            draggedKeyframeId.value,
            draggedKeyframeChannel.value,
            tempKeyframeTime.value
          );
        } else {
          timelineStore.updateClipKeyframe(draggedKeyframeClipId.value, draggedKeyframeId.value, {
            timeMs: tempKeyframeTime.value
          });
        }
        didCommit = true;
      }
    }

    if (dragKeyframeMovedPx || didCommit) {
      armSuppressNextKeyframeClick();
    }
    cancelDragKeyframe();
  };

  const startDragKeyframe = (
    event: MouseEvent,
    clip: TimelineClip,
    marker: { id: string; timeMs: number; isBase: boolean },
    channel?: PropertyKeyframeChannelId | null
  ) => {
    clearSuppressedKeyframeClick();
    if (event.button !== 0) return;
    if (event.ctrlKey || event.metaKey) return;

    const isInSelection =
      Boolean(channel) &&
      !marker.isBase &&
      timelineStore.selectedKeyframeKeys.some(
        (item) => item.clipId === clip.id && item.keyframeId === marker.id && item.channel === channel
      );

    if (event.shiftKey && !isInSelection) return;

    if (marker.isBase || timelineStore.isTrackLocked(clip.trackId)) {
      if (!event.shiftKey) {
        selectKeyframeMarker(clip, marker, event, channel);
      }
      return;
    }

    if (!event.shiftKey && !isInSelection) {
      selectKeyframeMarker(clip, marker, event, channel);
    }

    const activeSelection = isInSelection
      ? timelineStore.selectedKeyframeKeys
          .filter((item) => item.clipId === clip.id)
          .map((item) => ({ keyframeId: item.keyframeId, channel: item.channel }))
      : channel
        ? [{ keyframeId: marker.id, channel }]
        : [];
    dragKeyframeCrossEntries = isInSelection
      ? timelineStore.selectedKeyframeKeys.map(item => ({
          clipId: item.clipId,
          entry: { keyframeId: item.keyframeId, channel: item.channel }
        }))
      : [];
    if (new Set(dragKeyframeCrossEntries.map(item => item.clipId)).size < 2) dragKeyframeCrossEntries = [];

    const initialPlan = dragKeyframeCrossEntries.length > 0
      ? null
      : activeSelection.length
      ? computeClipKeyframeBatchMovePlan(clip, activeSelection, 0)
      : null;

    dragKeyframeEntries = initialPlan
      ? initialPlan.targets.map((item) => ({ keyframeId: item.keyframeId, channel: item.channel }))
      : [];
    pendingKeyframeTargets = initialPlan ? initialPlan.targets : [];
    pendingCrossKeyframeTargets = [];

    if (dragKeyframeCrossEntries.length > 0) {
      const grouped = [...new Set(dragKeyframeCrossEntries.map(item => item.clipId))]
        .map(clipId => ({
          clipId,
          clip: clipById.value.get(clipId),
          entries: dragKeyframeCrossEntries.filter(item => item.clipId === clipId).map(item => item.entry)
        }))
        .filter((item): item is { clipId: string; clip: TimelineClip; entries: KeyframeChannelSelectionEntry[] } => Boolean(item.clip));
      const allTimes = grouped.flatMap(item => item.entries.map(entry => {
        const keyframe = getClipKeyframeAdapter(item.clip)?.getKeyframes(item.clip).find(kf => kf.id === entry.keyframeId);
        return keyframe ? item.clip.startTime + keyframe.timeMs : null;
      })).filter((time): time is number => time !== null);
      const minTime = Math.min(...allTimes);
      const maxTime = Math.max(...allTimes);
      if (minTime < maxTime) {
        if (clip.startTime + marker.timeMs === minTime) dragKeyframeStretchSide = "left";
        else if (clip.startTime + marker.timeMs === maxTime) dragKeyframeStretchSide = "right";
        else dragKeyframeStretchSide = null;
      } else {
        dragKeyframeStretchSide = null;
      }
    } else if (initialPlan && initialPlan.targets.length >= 2) {
      const minTime = Math.min(...initialPlan.targets.map((item) => item.sourceTimeMs));
      const maxTime = Math.max(...initialPlan.targets.map((item) => item.sourceTimeMs));
      if (minTime < maxTime) {
        if (marker.timeMs === minTime) dragKeyframeStretchSide = "left";
        else if (marker.timeMs === maxTime) dragKeyframeStretchSide = "right";
        else dragKeyframeStretchSide = null;
      } else {
        dragKeyframeStretchSide = null;
      }
    } else {
      dragKeyframeStretchSide = null;
    }

    event.preventDefault();
    isDraggingKeyframe.value = true;
    draggedKeyframeId.value = marker.id;
    draggedKeyframeClipId.value = clip.id;
    draggedKeyframeChannel.value = channel ?? null;
    draggedKeyframeCount.value = dragKeyframeCrossEntries.length || dragKeyframeEntries.length || 1;
    isAltStretchingKeyframes.value = Boolean(event.altKey) && dragKeyframeStretchSide !== null;
    keyframeDragDeltaMs.value = 0;
    keyframeStretchRatio.value = 1;
    initialKeyframeTime.value = marker.timeMs;
    tempKeyframeTime.value = marker.timeMs;
    tempKeyframeTimes.value = initialPlan
      ? new Map(initialPlan.targets.map((item) => [`${clip.id}::${item.keyframeId}::${item.channel}`, item.targetTimeMs] as const))
      : new Map();
    dragKeyframeStartX.value = event.clientX;
    dragKeyframeMovedPx = false;
    interactionSnapKind.value = null;
    const excludedIds = new Set([
      ...dragKeyframeEntries.map((item) => item.keyframeId),
      ...dragKeyframeCrossEntries.map((item) => item.entry.keyframeId)
    ]);
    excludedIds.add(marker.id);
    activeSnapCandidates = buildSnapCandidates(clip.id, marker.id, undefined, excludedIds);
    tooltipPosition.x = event.clientX + 15;
    tooltipPosition.y = event.clientY + 15;
    document.body.style.cursor = "ew-resize";
    window.addEventListener("mousemove", onDragKeyframe);
    window.addEventListener("mouseup", stopDragKeyframe);
  };

  const cancelAllInteractions = () => {
    clearSuppressedClipClick();
    clearSuppressedKeyframeClick();
    cancelDragClip();
    cancelResizeClip();
    cancelDragKeyframe();
  };

  if (getCurrentScope()) {
    onScopeDispose(cancelAllInteractions);
  }

  return {
    tempState,
    tooltipPosition,
    interactionSnapKind,
    isDraggingClip,
    draggedClipId,
    originalClipTrackId,
    dragTargetTrackId,
    dragTargetGroupId,
    isAltDragCopy,
    isBatchDraggingClips,
    draggedClip,
    isResizingClip,
    isRateStretchingClip,
    resizingClipId,
    resizingHandle,
    initialResizeDuration,
    initialResizeStartTime,
    isDraggingKeyframe,
    draggedKeyframeChannel,
    draggedKeyframeCount,
    isAltStretchingKeyframes,
    keyframeDragDeltaMs,
    keyframeStretchRatio,
    tempKeyframeTime,
    getTrackIdAtPoint,
    canDropDraggedClipIntoGroup,
    canDropDraggedClipOnTrack,
    isDragTargetTrack,
    isInvalidDragTargetTrack,
    isDraggedClipLeavingTrack,
    getClipDisplayStartMs,
    getClipStyle,
    getDragGhostClipStyle,
    consumeSuppressedClipClick,
    startDragClip,
    stopDragClip,
    cancelDragClip,
    startResizeClip,
    stopResizeClip,
    cancelResizeClip,
    selectKeyframeMarker,
    getKeyframeMarkerStyle,
    getEffectSpanPreview,
    startDragKeyframe,
    stopDragKeyframe,
    cancelDragKeyframe,
    cancelAllInteractions
  };
}
