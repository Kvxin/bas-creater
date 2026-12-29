import type { AnyDanmu } from "./danmu";
import type { EffectInstance } from "./effects";

export type KeyframeInterpolation = "linear" | "step";

/** AE 风格时间轴动画属性通道（仅包含可设关键帧的属性通道）。 */
export type PropertyKeyframeChannelId = "position" | "scale" | "rotation" | "opacity" | "style";

/** AE 风格时间轴展开通道（属性关键帧通道 + 特效时间跨度通道）。 */
export type KeyframeChannelId = PropertyKeyframeChannelId | "effects";

/** 时间轴关键帧多选身份键：同时包含片段、关键帧与属性通道，避免同帧多通道属性混淆。 */
export interface KeyframeSelectionKey {
  clipId: string;
  keyframeId: string;
  channel: PropertyKeyframeChannelId;
}

export interface TimelineKeyframeProperties {
  x?: number | string;
  y?: number | string;
  z?: number;
  content?: string;
  text?: string;
  scale?: number;
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  opacity?: number;
  color?: number | string;
  fontSize?: number | string;
}

export interface TimelineKeyframe {
  id: string;
  timeMs: number;
  properties: TimelineKeyframeProperties;
  interpolation?: KeyframeInterpolation;
  easing?: string;
}

export type CameraModel = "one-node" | "two-node";
/** track：仅父轨道；composition：当前层级全部轨道；targets：指定片段。 */
export type CameraScopeMode = "track" | "composition" | "targets";

export interface CameraTransformProperties {
  camX?: number;
  camY?: number;
  camZ?: number;
  poiX?: number;
  poiY?: number;
  poiZ?: number;
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  fov?: number;
}

export interface TimelineCameraKeyframe {
  id: string;
  timeMs: number;
  properties: CameraTransformProperties;
  interpolation?: KeyframeInterpolation;
  easing?: string;
}

/** 音频片段参数 */
export interface TimelineClipParams {
  volume?: number; // dB 值，默认 0
  muted?: boolean; // 元素级静音
}

export type TimelineLabelColor = "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink";

export interface TimelineClipBase {
  labelColor?: TimelineLabelColor;
  id: string;
  name?: string;      // 显示名称，默认跟随资源
  /** 非破坏性禁用。字段缺省表示启用，true 时不参与预览、编译或音频调度。 */
  disabled?: boolean;
  startTime: number;  // 在时间轴上的开始时间 (ms)
  duration: number;   // 持续时间 (ms)，默认跟随资源的 durationMs
  trackId: string;    // 所属轨道 ID
}

export interface TimelineResourceClip extends TimelineClipBase {
  kind: "resource";
  resourceId: string;
  params?: TimelineClipParams; // 音频/视频参数（音量、静音等）
  overrides?: Partial<AnyDanmu>;
  parentClipId?: string;
  sourceInMs?: number;
  /** 基础关键帧相对片段起点的局部时间偏移（ms，默认 0）；左边缘裁剪时随关键帧一起无损平移。 */
  baseKeyframeTimeMs?: number;
  effects?: EffectInstance[];
  keyframes?: TimelineKeyframe[]; // AE/视频编辑器式关键帧
  /** AE 式 3D 图层开关（仅文本弹幕生效），开启后受场景摄像机影响。 */
  threeD?: boolean;
  /** 始终朝向摄像机（Billboard），避免粒子/星点等元素在侧面旋转时被压扁。 */
  billboard?: boolean;
  /** 世界空间 Z 轴深度（参考画布宽度百分比数值，0 为画布平面，>0 更远，<0 更近）。 */
  z?: number;
  tracks?: never;
  camera?: never;
  cameraModel?: never;
  scope?: never;
  targetClipIds?: never;
  scopePriority?: never;
  scopeDepth?: never;
  inheritedTargets?: never;
  cameraPassthrough?: never;
}

export interface TimelineGroupClip extends TimelineClipBase {
  kind: "group";
  effects?: never;
  tracks: TimelineTrack[];
  /** 是否允许外层摄像机穿透作用于组内 3D 弹幕（缺省为 true）。 */
  cameraPassthrough?: boolean;
  resourceId?: never;
  params?: never;
  keyframes?: never;
  overrides?: never;
  parentClipId?: never;
  sourceInMs?: never;
  baseKeyframeTimeMs?: never;
  threeD?: never;
  billboard?: never;
  z?: never;
  camera?: never;
  cameraModel?: never;
  scope?: never;
  targetClipIds?: never;
  scopePriority?: never;
  scopeDepth?: never;
  inheritedTargets?: never;
}

export interface TimelineCameraClip extends TimelineClipBase {
  kind: "camera";
  cameraModel?: CameraModel;
  scope?: CameraScopeMode;
  /** “指定片段”作用范围的片段，其他作用范围下保留但不参与匹配。 */
  targetClipIds?: string[];
  /** 解组时转为指定片段的摄像机沿用原作用范围的优先级，避免与其他摄像机的优先顺序改变。 */
  scopePriority?: CameraScopeMode;
  /** 解组展开的层数：同一层级中数值越大越优先，使原组内摄像机仍先于组外摄像机生效。 */
  scopeDepth?: number;
  /** “父轨道”摄像机额外作用的片段（成组/解组时离开父轨道的片段），只在父轨道仍为 trackId 时生效。 */
  inheritedTargets?: { trackId: string; clipIds: string[] };
  camera: CameraTransformProperties;
  baseKeyframeTimeMs?: number;
  keyframes?: TimelineCameraKeyframe[];
  resourceId?: never;
  params?: never;
  overrides?: never;
  parentClipId?: never;
  sourceInMs?: never;
  effects?: never;
  tracks?: never;
  threeD?: never;
  billboard?: never;
  z?: never;
  cameraPassthrough?: never;
}

export type TimelineClip = TimelineResourceClip | TimelineGroupClip | TimelineCameraClip;

export type TimelineTrackType = "danmu" | "audio";

/** 挂在普通轨道下的子轨道类型；目前只有摄像机。 */
export type TimelineSubTrackKind = "camera";

export interface TimelineTrack {
  labelColor?: TimelineLabelColor;
  id: string;
  name: string;
  type?: TimelineTrackType;
  clips: TimelineClip[];
  visible: boolean;
  muted?: boolean;
  solo?: boolean;
  locked: boolean;
  expanded?: boolean; // 是否展开显示动画详情与子轨道
  /** 仅子轨道设置，普通轨道为空。 */
  kind?: TimelineSubTrackKind;
  subTracks?: TimelineSubTrack[];
  /** 主轨道展开时，子轨道是否单独折叠；默认展开。 */
  subTracksCollapsed?: boolean;
}

export type TimelineSubTrack = TimelineTrack & {
  kind: TimelineSubTrackKind;
  subTracks?: undefined;
  subTracksCollapsed?: undefined;
  solo?: undefined;
};

export type TimelineDisplayMode = "frames" | "milliseconds";

export type TimelineMarker = {
  id: string;
  timeMs: number;
  label?: string;
};

export type TimelineSettings = {
  fps?: number;
  timeDisplayMode?: TimelineDisplayMode;
  snapEnabled?: boolean;
  markers?: TimelineMarker[];
};

export type TimelineSnapKind =
  | "playhead"
  | "marker"
  | "clipStart"
  | "clipEnd"
  | "keyframe"
  | "frame";

export type TimelineSnapCandidate = {
  timeMs: number;
  kind: Exclude<TimelineSnapKind, "frame">;
};

export type TimelineWorkArea = {
  inMs: number | null;
  outMs: number | null;
};

export type TimelineWorkAreaRange = {
  startMs: number;
  endMs: number;
};

export type PlaybackLoopBounds = TimelineWorkAreaRange & {
  isCustomWorkArea: boolean;
};

export interface TimelineState {
  tracks: TimelineTrack[];
  currentTime: number; // 当前游标位置 (ms)
  isPlaying: boolean;
  duration: number; // 总时长 (ms)
}
