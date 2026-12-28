import type { ComputedRef, Ref, WritableComputedRef } from "vue";
import type {
  CameraTransformProperties,
  KeyframeChannelId,
  KeyframeInterpolation,
  KeyframeSelectionKey,
  TimelineCameraKeyframe,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineMarker,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import type { TimelineClipLocation } from "@/core/timelineTracks";

/** timeline store 拆分出的各功能模块共享的状态与操作。 */
export interface TimelineStoreContext {
  rootTracks: Ref<TimelineTrack[]>;
  /** 当前编辑层（根时间轴或进入的分组）的轨道。 */
  tracks: ComputedRef<TimelineTrack[]>;
  markers: ComputedRef<TimelineMarker[]>;
  activeGroupPath: Ref<string[]>;
  fps: Ref<number>;
  currentTime: Ref<number>;
  canvasReferenceSize: Ref<{ width: number; height: number } | null>;
  selectedClipIds: Ref<string[]>;
  selectedClipId: WritableComputedRef<string | null>;
  selectedTrackId: Ref<string | null>;
  selectedKeyframeId: Ref<string | null>;
  selectedKeyframeChannel: Ref<KeyframeChannelId | null>;
  selectedKeyframeKeys: Ref<KeyframeSelectionKey[]>;
  findClipLocation: (clipId: string) => TimelineClipLocation | null;
  isTrackLocked: (trackId: string | null | undefined) => boolean;
  isScopeLocked?: () => boolean;
  recalculateDuration: () => void;
  setCurrentTime: (time: number) => void;
  setSelectedClip: (id: string | null) => void;
  setSelectedClips: (ids: string[], primaryId?: string | null) => void;
  addTrack: (name?: string, type?: TimelineTrackType) => string | null;
  removeClip: (clipId: string) => void;
  upsertClipKeyframeAtTime: (
    clipId: string,
    timeMs: number,
    properties: TimelineKeyframeProperties | CameraTransformProperties,
    options?: {
      select?: boolean;
      toleranceMs?: number;
      interpolation?: KeyframeInterpolation;
      easing?: string;
    }
  ) => TimelineKeyframe | TimelineCameraKeyframe | null;
  removeClipKeyframe: (clipId: string, keyframeId: string) => void;
  /** 解析片段投放的实际轨道：摄像机片段投到普通轨道时改投其摄像机子轨道。 */
  resolveClipTargetTrack: (clip: TimelineClip, trackId: string, startTime: number) => TimelineTrack | null;
  /** 删除普通轨道下已经没有片段的子轨道。 */
  removeEmptySubTracks: (parent: TimelineTrack | undefined) => void;
}
