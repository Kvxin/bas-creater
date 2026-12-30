import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from "vue";
import { collectTimelineSnapCandidates, resolveTimelineSnap } from "@/core/timeline";
import type { TimelineDisplayMode, TimelineMarker, TimelineTrack } from "@/types/timeline";

/** 吸附候选的语义种类；显示文本在渲染时通过 t() 解析。 */
export type PlayheadSemanticSnapKind = "marker" | "clipStart" | "clipEnd" | "keyframe";

export type PlayheadSemanticSnapCandidate = {
  timeMs: number;
  kind: PlayheadSemanticSnapKind;
};

const PLAYHEAD_SEMANTIC_SNAP_SCREEN_PX = 5;

export type UseTimelinePlayheadParams = {
  tracks: Ref<TimelineTrack[]>;
  duration: Ref<number>;
  currentTime: Ref<number>;
  pixelsPerSecond: Ref<number>;
  scrollLeft: Ref<number>;
  timelineContentRef: Ref<HTMLElement | null>;
  setCurrentTime: (timeMs: number) => void;
  onDragStart?: () => void;
  onScrub?: (mode: "drag" | "jump") => void;
  onDragEnd?: () => void;
  translate: (key: string) => string;
  markers?: Ref<TimelineMarker[]>;
  mode?: Ref<TimelineDisplayMode>;
  fps?: Ref<number>;
  snapEnabled?: Ref<boolean>;
};

const isSemanticKind = (kind: string | null): kind is PlayheadSemanticSnapKind =>
  kind === "marker" || kind === "clipStart" || kind === "clipEnd" || kind === "keyframe";

/** 管理时间轴游标的语义吸附、帧网格对齐、拖拽交互与标尺位置计算。 */
export function useTimelinePlayhead(params: UseTimelinePlayheadParams) {
  const {
    tracks,
    duration,
    currentTime,
    pixelsPerSecond,
    scrollLeft,
    timelineContentRef,
    setCurrentTime,
    onDragStart,
    translate,
    markers,
    mode,
    fps,
    snapEnabled
  } = params;

  const isDraggingPlayhead = ref(false);
  const playheadSnapKind = ref<PlayheadSemanticSnapKind | null>(null);
  const playheadTooltipClientX = ref(0);
  const playheadTooltipTop = ref(0);
  let dragRafId: number | null = null;
  let pendingDragInput: { clientX: number; shiftKey: boolean } | null = null;

  const getPlayheadSnapText = (kind: PlayheadSemanticSnapKind) => {
    if (kind === "marker") return translate("timeline.snap.marker");
    if (kind === "clipStart") return translate("timeline.snap.clipStart");
    if (kind === "clipEnd") return translate("timeline.snap.clipEnd");
    return translate("timeline.snap.keyframe");
  };

  const playheadSnapText = computed(() =>
    playheadSnapKind.value ? getPlayheadSnapText(playheadSnapKind.value) : ""
  );

  const playheadSemanticSnapCandidates = computed(() =>
    collectTimelineSnapCandidates({
      tracks: tracks.value,
      markers: markers?.value,
      maxTimeMs: duration.value
    })
  );

  const resolvePlayheadPosition = (rawTimeMs: number, disableSnap = false) => {
    const resolved = resolveTimelineSnap(rawTimeMs, {
      candidates: playheadSemanticSnapCandidates.value,
      pixelsPerSecond: pixelsPerSecond.value,
      mode: mode?.value ?? "frames",
      fps: fps?.value,
      snapEnabled: snapEnabled?.value ?? true,
      disableSnap,
      maxTimeMs: duration.value,
      screenThresholdPx: PLAYHEAD_SEMANTIC_SNAP_SCREEN_PX
    });
    return {
      timeMs: resolved.timeMs,
      kind: isSemanticKind(resolved.kind) ? resolved.kind : null
    };
  };

  const playheadTooltipStyle = computed(() => ({
    left: `${Math.min(Math.max(80, playheadTooltipClientX.value), window.innerWidth - 80)}px`,
    top: `${playheadTooltipTop.value}px`
  }));

  const playheadStyle = computed(() => {
    const left = (currentTime.value / 1000) * pixelsPerSecond.value;
    return {
      left: `${left}px`
    };
  });

  const rulerPlayheadStyle = computed(() => {
    const rawLeft = (currentTime.value / 1000) * pixelsPerSecond.value;
    return {
      left: `${rawLeft - scrollLeft.value}px`,
      display: rawLeft - scrollLeft.value >= 0 ? "block" : "none"
    };
  });

  const updateTime = (time: number, disableSnap = false) => {
    const resolved = resolvePlayheadPosition(time, disableSnap);
    playheadSnapKind.value = resolved.kind;
    setCurrentTime(resolved.timeMs);
    params.onScrub?.("jump");
  };

  const cancelPendingDragFrame = () => {
    pendingDragInput = null;
    if (dragRafId !== null) {
      if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dragRafId);
      }
      dragRafId = null;
    }
  };

  const applyDragInput = (input: { clientX: number; shiftKey: boolean }) => {
    if (!isDraggingPlayhead.value || !timelineContentRef.value) return;

    const rect = timelineContentRef.value.getBoundingClientRect();
    const moveX = input.clientX - rect.left + scrollLeft.value;
    const rawTime = (moveX / pixelsPerSecond.value) * 1000;
    const resolved = resolvePlayheadPosition(rawTime, input.shiftKey);

    playheadSnapKind.value = resolved.kind;
    playheadTooltipClientX.value = input.clientX;
    setCurrentTime(resolved.timeMs);
    params.onScrub?.("drag");
  };

  const flushPendingDragFrame = () => {
    if (dragRafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(dragRafId);
    }
    dragRafId = null;
    const input = pendingDragInput;
    pendingDragInput = null;
    if (input) {
      applyDragInput(input);
    }
  };

  const onDragPlayhead = (e: MouseEvent) => {
    if (!isDraggingPlayhead.value || !timelineContentRef.value) return;

    const nextInput = { clientX: e.clientX, shiftKey: Boolean(e.shiftKey) };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      pendingDragInput = nextInput;
      if (dragRafId === null) {
        dragRafId = window.requestAnimationFrame(() => {
          dragRafId = null;
          const input = pendingDragInput;
          pendingDragInput = null;
          if (input) {
            applyDragInput(input);
          }
        });
      }
      return;
    }

    applyDragInput(nextInput);
  };

  const clearDragListeners = () => {
    const wasActive = isDraggingPlayhead.value;
    cancelPendingDragFrame();
    isDraggingPlayhead.value = false;
    playheadSnapKind.value = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", onDragPlayhead);
      window.removeEventListener("mouseup", stopDragPlayhead);
      window.removeEventListener("blur", clearDragListeners);
    }
    if (wasActive) params.onDragEnd?.();
    if (wasActive && typeof document !== "undefined") {
      document.body.style.cursor = "";
    }
  };

  const stopDragPlayhead = () => {
    if (isDraggingPlayhead.value && pendingDragInput) {
      flushPendingDragFrame();
    }
    clearDragListeners();
  };

  const startDragPlayhead = (e: MouseEvent) => {
    e.preventDefault();
    cancelPendingDragFrame();
    onDragStart?.();
    isDraggingPlayhead.value = true;
    playheadSnapKind.value = null;
    playheadTooltipClientX.value = e.clientX;
    playheadTooltipTop.value = (timelineContentRef.value?.getBoundingClientRect().top ?? 0) + 8;
    document.body.style.cursor = "ew-resize";
    window.addEventListener("mousemove", onDragPlayhead);
    window.addEventListener("mouseup", stopDragPlayhead);
    window.addEventListener("blur", clearDragListeners);
  };

  if (getCurrentScope()) {
    onScopeDispose(clearDragListeners);
  }

  return {
    isDraggingPlayhead,
    playheadSnapKind,
    playheadSnapText,
    playheadTooltipStyle,
    playheadStyle,
    rulerPlayheadStyle,
    updateTime,
    startDragPlayhead,
    stopDragPlayhead
  };
}
