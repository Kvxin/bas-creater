import type { AnyDanmu } from "@/types/danmu";
import type { EffectPoint } from "@/types/effects";
import type {
  CameraModel,
  CameraScopeMode,
  CameraTransformProperties,
  PropertyKeyframeChannelId,
  TimelineCameraClip,
  TimelineCameraKeyframe,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineResourceClip,
  TimelineTrack
} from "@/types/timeline";
import { DEFAULT_COORDINATE_REFERENCE, type CoordinateReferenceSize } from "@/core/coordinates";
import {
  type CubicBezierPoints,
  EASING_PRESETS,
  type EasingPreset,
  evaluateCubicBezierAtU,
  evaluateEasing,
  formatCubicBezier,
  getStepsJumpTimesMs,
  isDefaultLinearEasing,
  isValidEasing,
  parseCubicBezier,
  parseStepsEasing,
  solveCubicBezierUForX,
  splitEasingAtTime
} from "@/core/easing";
import { getActiveEffects, isDynamicEffect } from "@/core/effects";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";

export const DEFAULT_CAMERA_FOV = 55;
export const MIN_CAMERA_FOV = 10;
export const MAX_CAMERA_FOV = 150;
export const CAMERA_BASE_KEYFRAME_ID = "__base_keyframe__";

export const CAMERA_TRANSFORM_KEYS = [
  "camX",
  "camY",
  "camZ",
  "poiX",
  "poiY",
  "poiZ",
  "rotateX",
  "rotateY",
  "rotateZ",
  "fov"
] as const satisfies readonly (keyof CameraTransformProperties)[];

export type CameraTransformKey = (typeof CAMERA_TRANSFORM_KEYS)[number];

/** 摄像机变换属性到抽象关键帧通道的映射，与 `CAMERA_TRANSFORM_KEYS` 严格一一对应。 */
export const CAMERA_PROPERTY_CHANNEL_MAP: Readonly<Record<CameraTransformKey, PropertyKeyframeChannelId>> = {
  camX: "position",
  camY: "position",
  camZ: "position",
  poiX: "position",
  poiY: "position",
  poiZ: "position",
  rotateX: "rotation",
  rotateY: "rotation",
  rotateZ: "rotation",
  fov: "scale"
};

export const DEFAULT_CAMERA_TRANSFORM: Required<CameraTransformProperties> = {
  camX: 0,
  camY: 0,
  camZ: 0,
  poiX: 50,
  poiY: 50,
  poiZ: 0,
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0,
  fov: DEFAULT_CAMERA_FOV
};

const CAMERA_SAMPLE_STEP_MS = 1000 / 30;
const SCALE_TOLERANCE = 0.008;
const ROTATION_TOLERANCE = 0.5;
const CAMERA_NEAR_CLIP_NORM = 2;
export const CAMERA_FADE_END_NORM = 5;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const roundTenths = (value: number) => Math.round(value * 10) / 10;
const roundCoord = (value: number) => Number(value.toFixed(4));
const roundScalar = (value: number) => Number(value.toFixed(4));
const roundAlpha = (value: number) => Number(value.toFixed(6));

export const createCameraKeyframeId = () =>
  `ckf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export const getFocalLengthFromFov = (fovDeg = DEFAULT_CAMERA_FOV, widthNorm = 100): number => {
  const safeFov = clamp(Number.isFinite(fovDeg) ? fovDeg : DEFAULT_CAMERA_FOV, MIN_CAMERA_FOV, MAX_CAMERA_FOV);
  return widthNorm / (2 * Math.tan((safeFov * DEG_TO_RAD) / 2));
};

export const pickCameraTransformProperties = (
  source: CameraTransformProperties | undefined
): CameraTransformProperties => {
  const picked: CameraTransformProperties = {};
  if (!source) return picked;
  for (const key of CAMERA_TRANSFORM_KEYS) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      picked[key] = key === "fov" ? clamp(value, MIN_CAMERA_FOV, MAX_CAMERA_FOV) : value;
    }
  }
  return picked;
};

export const resolveCameraTransformDefaults = (
  source: CameraTransformProperties | undefined
): Required<CameraTransformProperties> => ({
  ...DEFAULT_CAMERA_TRANSFORM,
  ...pickCameraTransformProperties(source)
});

export const getCameraBaseKeyframeTimeMs = (clip: Pick<TimelineCameraClip, "baseKeyframeTimeMs">): number =>
  typeof clip.baseKeyframeTimeMs === "number" && Number.isFinite(clip.baseKeyframeTimeMs)
    ? roundTenths(clip.baseKeyframeTimeMs)
    : 0;

export const normalizeCameraKeyframes = (
  keyframes: TimelineCameraKeyframe[] | undefined
): TimelineCameraKeyframe[] =>
  [...(keyframes ?? [])]
    .map((keyframe) => ({
      ...keyframe,
      timeMs: roundTenths(Number.isFinite(keyframe.timeMs) ? keyframe.timeMs : 0),
      properties: pickCameraTransformProperties(keyframe.properties),
      interpolation: keyframe.interpolation ?? "linear"
    }))
    .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));

export interface CameraKeyframeTimelinePoint {
  id: string;
  timeMs: number;
  isBase: boolean;
  interpolation: "linear" | "step";
  easing?: string;
  properties: Required<CameraTransformProperties>;
}

const getCumulativeCameraKeyframes = (clip: TimelineCameraClip) => {
  const base = resolveCameraTransformDefaults(clip.camera);
  const baseTimeMs = getCameraBaseKeyframeTimeMs(clip);
  const normalized = normalizeCameraKeyframes(clip.keyframes);
  const beforeBase = normalized.filter((kf) => kf.timeMs < baseTimeMs);
  const fromBase = normalized.filter((kf) => kf.timeMs >= baseTimeMs);

  let beforeAcc: Required<CameraTransformProperties> = { ...base };
  const beforeEntries = beforeBase.map((keyframe) => {
    beforeAcc = { ...beforeAcc, ...pickCameraTransformProperties(keyframe.properties) };
    return { keyframe, properties: { ...beforeAcc } };
  });

  let afterAcc: Required<CameraTransformProperties> = { ...base };
  const afterEntries = fromBase.map((keyframe) => {
    afterAcc = { ...afterAcc, ...pickCameraTransformProperties(keyframe.properties) };
    return { keyframe, properties: { ...afterAcc } };
  });

  return [...beforeEntries, ...afterEntries];
};

export const getCameraKeyframeTimelinePoints = (clip: TimelineCameraClip): CameraKeyframeTimelinePoint[] => {
  const base = resolveCameraTransformDefaults(clip.camera);
  const baseTimeMs = getCameraBaseKeyframeTimeMs(clip);
  const cumulative = getCumulativeCameraKeyframes(clip);
  const before = cumulative.filter(({ keyframe }) => keyframe.timeMs < baseTimeMs);
  const fromBase = cumulative.filter(({ keyframe }) => keyframe.timeMs >= baseTimeMs);

  return [
    ...before.map(({ keyframe, properties }) => ({
      id: keyframe.id,
      timeMs: keyframe.timeMs,
      isBase: false,
      interpolation: keyframe.interpolation ?? ("linear" as const),
      easing: keyframe.easing,
      properties
    })),
    {
      id: CAMERA_BASE_KEYFRAME_ID,
      timeMs: baseTimeMs,
      isBase: true,
      interpolation: "linear" as const,
      properties: base
    },
    ...fromBase.map(({ keyframe, properties }) => ({
      id: keyframe.id,
      timeMs: keyframe.timeMs,
      isBase: false,
      interpolation: keyframe.interpolation ?? ("linear" as const),
      easing: keyframe.easing,
      properties
    }))
  ];
};

export const resolveCameraKeyframeProperties = (
  clip: TimelineCameraClip,
  keyframeId: string | null | undefined
): Required<CameraTransformProperties> => {
  const base = resolveCameraTransformDefaults(clip.camera);
  if (!keyframeId || keyframeId === CAMERA_BASE_KEYFRAME_ID) return base;
  return (
    getCumulativeCameraKeyframes(clip).find(({ keyframe }) => keyframe.id === keyframeId)?.properties ?? base
  );
};

export const getEffectiveCameraTransformAtTime = (
  clip: TimelineCameraClip,
  localTimeMs: number
): Required<CameraTransformProperties> => {
  const points = getCameraKeyframeTimelinePoints(clip);
  const timeMs = roundTenths(Number.isFinite(localTimeMs) ? localTimeMs : 0);
  const first = points[0];
  if (!first) return resolveCameraTransformDefaults(clip.camera);
  if (points.length === 1 || timeMs < first.timeMs) return first.properties;

  let index = 0;
  while (index + 1 < points.length && points[index + 1]!.timeMs <= timeMs) {
    index += 1;
  }

  const previous = points[index]!;
  const next = points[index + 1];
  if (!next || timeMs <= previous.timeMs) return previous.properties;

  const span = next.timeMs - previous.timeMs;
  if (span <= 0) return next.properties;

  const rawProgress = clamp((timeMs - previous.timeMs) / span, 0, 1);
  if (rawProgress <= 0) return previous.properties;
  if (rawProgress >= 1) return next.properties;
  if (next.interpolation === "step") return previous.properties;

  // 不对缓动输出做 [0, 1] 截断，以完整保留过冲曲线的弹性表现，仅对 fov 做物理边界钳制。
  const progress = evaluateEasing(next.easing, rawProgress);
  return interpolateCameraPose(previous, next, progress);
};

export const interpolateCameraPose = (
  previous: CameraKeyframeTimelinePoint, next: CameraKeyframeTimelinePoint, progress: number
) => {
  const result = { ...previous.properties };
  for (const key of CAMERA_TRANSFORM_KEYS) {
    const start = previous.properties[key];
    const end = next.properties[key];
    result[key] = start + (end - start) * progress;
  }
  result.fov = clamp(result.fov, MIN_CAMERA_FOV, MAX_CAMERA_FOV);
  return result;
};

export const splitCameraClipAnimation = (clip: TimelineCameraClip, offsetMs: number) => {
  const keyframes = normalizeCameraKeyframes(clip.keyframes);
  const baseTimeMs = getCameraBaseKeyframeTimeMs(clip);
  const rightBaseKeyframeTimeMs = baseTimeMs > offsetMs ? roundTenths(baseTimeMs - offsetMs) : undefined;

  for (const keyframe of keyframes) {
    if (keyframe.easing !== undefined && !isValidEasing(keyframe.easing)) {
      throw new Error(`Cannot split a camera clip with unsupported keyframe easing: ${keyframe.easing}`);
    }
  }

  const poseAtSplit = getEffectiveCameraTransformAtTime(clip, offsetMs);
  // 基准关键帧仍落在右段时 rightCamera 保留原基准姿态，切点姿态改由右段 0ms 关键帧承载。
  const rightCamera =
    rightBaseKeyframeTimeMs === undefined ? poseAtSplit : resolveCameraTransformDefaults(clip.camera);

  if (!keyframes.length) {
    return {
      leftKeyframes: [],
      rightKeyframes: [],
      rightCamera,
      rightBaseKeyframeTimeMs
    };
  }

  const leftKeyframes = keyframes.filter((kf) => kf.timeMs <= offsetMs);
  const points = getCameraKeyframeTimelinePoints(clip);
  let prevPoint = points[0];
  for (const point of points) {
    if (point.timeMs <= offsetMs) prevPoint = point;
    else break;
  }
  const nextPoint = points.find((point) => point.timeMs > offsetMs);

  const isMidSegmentSplit =
    Boolean(nextPoint) &&
    nextPoint!.interpolation !== "step" &&
    !leftKeyframes.some((kf) => kf.timeMs === offsetMs) &&
    Boolean(prevPoint) &&
    prevPoint!.timeMs < offsetMs &&
    nextPoint!.timeMs > offsetMs;

  const midSegmentSteps = isMidSegmentSplit && nextPoint ? parseStepsEasing(nextPoint.easing) : null;

  if (isMidSegmentSplit && nextPoint && prevPoint && midSegmentSteps) {
    const jumpTimes = getStepsJumpTimesMs(midSegmentSteps, prevPoint.timeMs, nextPoint.timeMs);
    for (const jt of jumpTimes) {
      if (jt > offsetMs || leftKeyframes.some((kf) => kf.timeMs === jt)) continue;
      leftKeyframes.push({
        id: createCameraKeyframeId(),
        timeMs: jt,
        properties: pickCameraTransformProperties(getEffectiveCameraTransformAtTime(clip, jt)),
        interpolation: "step"
      });
    }
    if (!leftKeyframes.some((kf) => kf.timeMs === offsetMs)) {
      leftKeyframes.push({
        id: createCameraKeyframeId(),
        timeMs: offsetMs,
        properties: pickCameraTransformProperties(poseAtSplit),
        interpolation: "step"
      });
    }

    const rightKeyframes: TimelineCameraKeyframe[] = [];
    for (const jt of jumpTimes) {
      if (jt <= offsetMs || jt >= nextPoint.timeMs) continue;
      rightKeyframes.push({
        id: createCameraKeyframeId(),
        timeMs: roundTenths(jt - offsetMs),
        properties: pickCameraTransformProperties(getEffectiveCameraTransformAtTime(clip, jt)),
        interpolation: "step"
      });
    }
    for (const [index, kf] of keyframes.filter((item) => item.timeMs > offsetMs).entries()) {
      const { easing: _oldEasing, ...rest } = kf;
      const isSplitTarget = index === 0 && kf.id === nextPoint.id;
      rightKeyframes.push({
        ...rest,
        id: createCameraKeyframeId(),
        timeMs: roundTenths(kf.timeMs - offsetMs),
        properties: pickCameraTransformProperties(resolveCameraKeyframeProperties(clip, kf.id)),
        interpolation: isSplitTarget ? "step" : kf.interpolation,
        ...(!isSplitTarget && kf.easing ? { easing: kf.easing } : {})
      });
    }
    if (
      rightBaseKeyframeTimeMs !== undefined &&
      points[0]!.timeMs <= offsetMs &&
      !rightKeyframes.some((kf) => kf.timeMs === 0)
    ) {
      rightKeyframes.unshift({
        id: createCameraKeyframeId(),
        timeMs: 0,
        properties: pickCameraTransformProperties(poseAtSplit),
        interpolation: "step"
      });
    }

    return {
      leftKeyframes,
      rightKeyframes,
      rightCamera,
      rightBaseKeyframeTimeMs
    };
  }

  let splitLeftEasing = nextPoint?.easing;
  let splitRightEasing = nextPoint?.easing;
  if (isMidSegmentSplit && nextPoint && prevPoint) {
    const span = nextPoint.timeMs - prevPoint.timeMs;
    const tSplit = (offsetMs - prevPoint.timeMs) / span;
    const divided = splitEasingAtTime(nextPoint.easing, tSplit);
    splitLeftEasing = divided.left.easing;
    splitRightEasing = divided.right.easing;
  }

  if (nextPoint && !leftKeyframes.some((kf) => kf.timeMs === offsetMs)) {
    leftKeyframes.push({
      id: createCameraKeyframeId(),
      timeMs: offsetMs,
      properties: pickCameraTransformProperties(poseAtSplit),
      interpolation: nextPoint.interpolation,
      ...(splitLeftEasing ? { easing: splitLeftEasing } : {})
    });
  }

  const rightKeyframes: TimelineCameraKeyframe[] = keyframes
    .filter((kf) => kf.timeMs > offsetMs)
    .map((kf, index) => {
      const isSplitTarget = index === 0 && isMidSegmentSplit && kf.id === nextPoint?.id;
      const nextEasing = isSplitTarget ? splitRightEasing : kf.easing;
      const { easing: _oldEasing, ...rest } = kf;
      return {
        ...rest,
        id: createCameraKeyframeId(),
        timeMs: roundTenths(kf.timeMs - offsetMs),
        properties: pickCameraTransformProperties(resolveCameraKeyframeProperties(clip, kf.id)),
        ...(nextEasing ? { easing: nextEasing } : {})
      };
    });

  if (
    rightBaseKeyframeTimeMs !== undefined &&
    points[0]!.timeMs <= offsetMs &&
    !rightKeyframes.some((kf) => kf.timeMs === 0)
  ) {
    rightKeyframes.unshift({
      id: createCameraKeyframeId(),
      timeMs: 0,
      properties: pickCameraTransformProperties(poseAtSplit),
      interpolation: "linear"
    });
  }

  return {
    leftKeyframes,
    rightKeyframes,
    rightCamera,
    rightBaseKeyframeTimeMs
  };
};

// ============================================================
// 场景作用域与活动摄像机解析
// ============================================================

export interface CameraEntry {
  clip: TimelineCameraClip;
  scopeKey: string;
  trackIndex: number;
  /** 摄像机子轨道所属的普通轨道。 */
  parentTrackId: string;
  absStartMs: number;
  absEndMs: number;
  model: CameraModel;
  scope: CameraScopeMode;
  /** 解组展开的层数，越大越优先。 */
  depth: number;
  /** 排序用优先级，越小越优先。 */
  priority: number;
  targetClipIds: ReadonlySet<string> | null;
  inheritedClipIds: ReadonlySet<string> | null;
}

export interface ClipScopeAnchor {
  scopeKey: string;
  trackIndex: number;
  trackId: string;
}

export interface CameraSceneContext {
  disabled: boolean;
  camerasByScope: ReadonlyMap<string, readonly CameraEntry[]>;
  clipScopeChains: ReadonlyMap<string, readonly ClipScopeAnchor[]>;
}

const ROOT_SCOPE_KEY = "__root__";

const CAMERA_SCOPE_PRIORITY: Record<CameraScopeMode, number> = { targets: 0, track: 1, composition: 2 };

export const buildCameraSceneContext = (
  tracks: TimelineTrack[],
  options: { disabled?: boolean } = {}
): CameraSceneContext => {
  if (options.disabled) {
    return {
      disabled: true,
      camerasByScope: new Map(),
      clipScopeChains: new Map()
    };
  }

  const camerasByScope = new Map<string, CameraEntry[]>();
  const clipScopeChains = new Map<string, ClipScopeAnchor[]>();

  const visitScope = (
    scopeTracks: TimelineTrack[],
    scopeKey: string,
    offsetMs: number,
    ancestorAnchors: readonly ClipScopeAnchor[]
  ) => {
    const scopeCameras: CameraEntry[] = [];

    for (let trackIndex = 0; trackIndex < scopeTracks.length; trackIndex += 1) {
      const track = scopeTracks[trackIndex]!;
      if (!track.visible) continue;
      const currentChain: ClipScopeAnchor[] = [{ scopeKey, trackIndex, trackId: track.id }, ...ancestorAnchors];

      for (const subTrack of track.subTracks ?? []) {
        if (subTrack.kind !== "camera" || !subTrack.visible) continue;
        for (const clip of subTrack.clips) {
          if (clip.kind !== "camera" || clip.disabled) continue;
          const absStartMs = offsetMs + clip.startTime;
          scopeCameras.push({
            clip,
            scopeKey,
            trackIndex,
            parentTrackId: track.id,
            absStartMs,
            absEndMs: absStartMs + clip.duration,
            model: clip.cameraModel ?? "one-node",
            scope: clip.scope ?? "track",
            depth: clip.scopeDepth ?? 0,
            priority: CAMERA_SCOPE_PRIORITY[clip.scopePriority ?? clip.scope ?? "track"],
            targetClipIds: clip.scope === "targets" ? new Set(clip.targetClipIds ?? []) : null,
            inheritedClipIds:
              (clip.scope ?? "track") === "track" && clip.inheritedTargets?.trackId === track.id
                ? new Set(clip.inheritedTargets.clipIds)
                : null
          });
        }
      }

      for (const clip of track.clips) {
        if (clip.disabled) continue;
        const absStartMs = offsetMs + clip.startTime;
        if (clip.kind === "group") {
          const passthroughChain = clip.cameraPassthrough === false ? [] : currentChain;
          visitScope(clip.tracks, clip.id, absStartMs, passthroughChain);
        } else {
          clipScopeChains.set(clip.id, currentChain);
        }
      }
    }

    if (scopeCameras.length > 0) {
      // 原组内摄像机先于组外摄像机；作用范围越具体越优先（指定片段 > 父轨道 > 全局），同级再按自顶向下轨道顺序与起始时间排序。
      scopeCameras.sort(
        (a, b) =>
          b.depth - a.depth ||
          a.priority - b.priority ||
          a.trackIndex - b.trackIndex ||
          a.absStartMs - b.absStartMs
      );
      camerasByScope.set(scopeKey, scopeCameras);
    }
  };

  visitScope(tracks, ROOT_SCOPE_KEY, 0, []);

  return {
    disabled: false,
    camerasByScope,
    clipScopeChains
  };
};

const isCameraActiveAtTime = (entry: CameraEntry, timeMs: number, inclusiveEnd: boolean): boolean => {
  if (entry.clip.duration <= 0) {
    return Math.abs(timeMs - entry.absStartMs) <= 0.5;
  }
  if (inclusiveEnd) {
    return timeMs >= entry.absStartMs - 1e-6 && timeMs <= entry.absEndMs + 1e-6;
  }
  return timeMs >= entry.absStartMs - 1e-6 && timeMs < entry.absEndMs - 1e-6;
};

const cameraMatchesClip = (entry: CameraEntry, targetClipId: string, anchor: ClipScopeAnchor): boolean => {
  if (entry.scope === "composition") return true;
  // “父轨道”摄像机动态匹配父轨道上的片段，另外包含成组/解组时从父轨道移走的片段。
  if (entry.scope === "track") {
    return anchor.trackId === entry.parentTrackId || Boolean(entry.inheritedClipIds?.has(targetClipId));
  }
  return Boolean(entry.targetClipIds?.has(targetClipId));
};

export interface ActiveCameraSample {
  cameraClipId: string | null;
  model: CameraModel;
  transform: Required<CameraTransformProperties>;
}

/** 仅判断作用域和优先级，收集采样时刻时无需为每个候选点展开整条曲线。 */
export const resolveActiveCameraEntry = (
  scene: CameraSceneContext | undefined,
  clipId: string,
  absoluteTimeMs: number,
  /** false 时只取 [start, end) 区间：用于导出烘焙切点右侧，避免已结束的摄像机继续生效。 */
  inclusiveEnd = true
): CameraEntry | undefined => {
  if (!scene || scene.disabled) return undefined;

  const chain = scene.clipScopeChains.get(clipId);
  if (!chain?.length) return undefined;

  for (const anchor of chain) {
    const entries = scene.camerasByScope.get(anchor.scopeKey);
    if (!entries?.length) continue;

    // 第一轮优先匹配 [start, end) 区间，保证连续衔接的两台摄像机在边界帧切换到新机位。
    let matched = entries.find(
      (entry) => cameraMatchesClip(entry, clipId, anchor) && isCameraActiveAtTime(entry, absoluteTimeMs, false)
    );
    if (!matched && inclusiveEnd) {
      matched = entries.find(
        (entry) => cameraMatchesClip(entry, clipId, anchor) && isCameraActiveAtTime(entry, absoluteTimeMs, true)
      );
    }

    if (matched) return matched;
  }
  return undefined;
};

export const resolveActiveCameraForClipAtTime = (
  scene: CameraSceneContext | undefined,
  clipId: string,
  absoluteTimeMs: number,
  inclusiveEnd = true
): ActiveCameraSample => {
  const matched = resolveActiveCameraEntry(scene, clipId, absoluteTimeMs, inclusiveEnd);
  if (!matched) return { cameraClipId: null, model: "one-node", transform: DEFAULT_CAMERA_TRANSFORM };
  const localTimeMs = clamp(absoluteTimeMs - matched.absStartMs, 0, matched.clip.duration);
  return {
    cameraClipId: matched.clip.id,
    model: matched.model,
    transform: getEffectiveCameraTransformAtTime(matched.clip, localTimeMs)
  };
};

// ============================================================
// 3D 矩阵运算、投影与双分支连续欧拉角分解
// ============================================================

export type Vec3 = [number, number, number];
// 行优先 3x3 矩阵: [m00, m01, m02, m10, m11, m12, m20, m21, m22]
type Mat3 = [number, number, number, number, number, number, number, number, number];

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const rotXMat3 = (deg: number): Mat3 => {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};

const rotYMat3 = (deg: number): Mat3 => {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};

const rotZMat3 = (deg: number): Mat3 => {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

const mulMat3 = (a: Mat3, b: Mat3): Mat3 => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
  a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
  a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
  a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
  a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
  a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
  a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
];

const transposeMat3 = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

const mulMat3Vec3 = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
];

const crossVec3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

const normalizeVec3 = (v: Vec3): Vec3 | null => {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-8) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
};

const isIdentityCamera = (model: CameraModel, cam: Required<CameraTransformProperties>): boolean => {
  if (model === "two-node") {
    return (
      Math.abs(cam.camX) < 1e-6 &&
      Math.abs(cam.camY) < 1e-6 &&
      Math.abs(cam.camZ) < 1e-6 &&
      Math.abs(cam.poiX - 50) < 1e-6 &&
      Math.abs(cam.poiY - 50) < 1e-6 &&
      Math.abs(cam.poiZ) < 1e-6 &&
      Math.abs(cam.rotateZ) < 1e-6 &&
      Math.abs(cam.fov - DEFAULT_CAMERA_FOV) < 1e-6
    );
  }
  return (
    Math.abs(cam.camX) < 1e-6 &&
    Math.abs(cam.camY) < 1e-6 &&
    Math.abs(cam.camZ) < 1e-6 &&
    Math.abs(cam.rotateX) < 1e-6 &&
    Math.abs(cam.rotateY) < 1e-6 &&
    Math.abs(cam.rotateZ) < 1e-6 &&
    Math.abs(cam.fov - DEFAULT_CAMERA_FOV) < 1e-6
  );
};

interface CameraPoseCss {
  centerCss: Vec3;
  rotCamCss: Mat3;
  focalLength: number;
}

const buildCameraPoseCss = (
  model: CameraModel,
  cam: Required<CameraTransformProperties>,
  aspect: number
): CameraPoseCss => {
  const f0 = getFocalLengthFromFov(DEFAULT_CAMERA_FOV, 100);
  const focalLength = getFocalLengthFromFov(cam.fov, 100);
  const centerCss: Vec3 = [cam.camX, cam.camY * aspect, f0 - cam.camZ];

  let rotCamCss: Mat3;
  if (model === "two-node") {
    const camWorld: Vec3 = [cam.camX, cam.camY * aspect, -f0 + cam.camZ];
    const poiWorld: Vec3 = [cam.poiX - 50, (cam.poiY - 50) * aspect, cam.poiZ];
    const forward = normalizeVec3([
      poiWorld[0] - camWorld[0],
      poiWorld[1] - camWorld[1],
      poiWorld[2] - camWorld[2]
    ]) ?? [0, 0, 1];
    // 世界坐标中 Y 轴向下，因此 worldDown × forward 指向右侧 X。
    const right = normalizeVec3(crossVec3([0, 1, 0], forward)) ?? [1, 0, 0];
    const down = normalizeVec3(crossVec3(forward, right)) ?? [0, 1, 0];
    const baseWorld: Mat3 = [
      right[0], down[0], forward[0],
      right[1], down[1], forward[1],
      right[2], down[2], forward[2]
    ];
    const rotWorld = Math.abs(cam.rotateZ) > 1e-8 ? mulMat3(baseWorld, rotZMat3(cam.rotateZ)) : baseWorld;
    // S_z = diag(1, 1, -1) 将世界 (+Z_into) 转换到 CSS (+Z_out)。
    rotCamCss = [
      rotWorld[0], rotWorld[1], -rotWorld[2],
      rotWorld[3], rotWorld[4], -rotWorld[5],
      -rotWorld[6], -rotWorld[7], rotWorld[8]
    ];
  } else {
    rotCamCss = mulMat3(mulMat3(rotYMat3(-cam.rotateY), rotXMat3(-cam.rotateX)), rotZMat3(cam.rotateZ));
  }

  return { centerCss, rotCamCss, focalLength };
};

export interface EulerAngles {
  rotateX: number;
  rotateY: number;
  rotateZ: number;
}

const unwrapDegree = (reference: number, angle: number): number => {
  let result = angle;
  while (result - reference > 180) result -= 360;
  while (result - reference < -180) result += 360;
  return result;
};

/**
 * 从相对旋转矩阵 `R = R_x(rx) * R_y(ry) * R_z(rz)` 分解欧拉角。
 *
 * 在两个等价分支 `(rx, ry, rz)` 与 `(rx + 180, 180 - ry, rz + 180)` 中
 * 选择距离上一采样帧连续且最近的分支，避免 `rotateY` 跨过 ±90° 时出现翻转跳变。
 */
const decomposeCssEulerXYZ = (m: Mat3, previous?: EulerAngles): EulerAngles => {
  const sy = clamp(m[2], -1, 1);
  const ry1 = Math.asin(sy) * RAD_TO_DEG;

  let candidates: EulerAngles[];
  if (Math.abs(Math.cos(ry1 * DEG_TO_RAD)) > 1e-5) {
    const rx1 = Math.atan2(-m[5], m[8]) * RAD_TO_DEG;
    const rz1 = Math.atan2(-m[1], m[0]) * RAD_TO_DEG;
    candidates = [
      { rotateX: rx1, rotateY: ry1, rotateZ: rz1 },
      { rotateX: rx1 + 180, rotateY: 180 - ry1, rotateZ: rz1 + 180 }
    ];
  } else {
    const ry = sy >= 0 ? 90 : -90;
    const rz = Math.atan2(m[3], m[4]) * RAD_TO_DEG;
    candidates = [{ rotateX: 0, rotateY: ry, rotateZ: rz }];
  }

  if (!previous) {
    let best = candidates[0]!;
    let bestScore = Math.abs(best.rotateX) + Math.abs(best.rotateY) + Math.abs(best.rotateZ);
    for (const candidate of candidates) {
      const normalized = {
        rotateX: unwrapDegree(0, candidate.rotateX),
        rotateY: unwrapDegree(0, candidate.rotateY),
        rotateZ: unwrapDegree(0, candidate.rotateZ)
      };
      const score = Math.abs(normalized.rotateX) + Math.abs(normalized.rotateY) + Math.abs(normalized.rotateZ);
      if (score < bestScore) {
        best = normalized;
        bestScore = score;
      } else if (candidate === candidates[0]) {
        best = normalized;
        bestScore = score;
      }
    }
    return best;
  }

  let best = candidates[0]!;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const unwrapped: EulerAngles = {
      rotateX: unwrapDegree(previous.rotateX, candidate.rotateX),
      rotateY: unwrapDegree(previous.rotateY, candidate.rotateY),
      rotateZ: unwrapDegree(previous.rotateZ, candidate.rotateZ)
    };
    const dx = unwrapped.rotateX - previous.rotateX;
    const dy = unwrapped.rotateY - previous.rotateY;
    const dz = unwrapped.rotateZ - previous.rotateZ;
    const cost = dx * dx + dy * dy + dz * dz;
    if (cost < bestCost) {
      bestCost = cost;
      best = unwrapped;
    }
  }
  return best;
};

export const parsePercentOrPixels = (
  value: number | string | undefined,
  axis: "x" | "y",
  reference: CoordinateReferenceSize
): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    const size = axis === "x" ? reference.width : reference.height;
    return size > 0 ? (value / size) * 100 : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const numeric = Number.parseFloat(trimmed.replace(/%$|px$/i, ""));
    if (!Number.isFinite(numeric)) return 0;
    if (trimmed.endsWith("%")) return numeric;
    const size = axis === "x" ? reference.width : reference.height;
    return size > 0 ? (numeric / size) * 100 : 0;
  }
  return 0;
};

export interface ProjectedCameraSample {
  x: string;
  y: string;
  scale: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  visibility: number;
  rawEuler: EulerAngles;
}

export const projectDanmuSampleWithCamera = (params: {
  danmu: {
    x?: number | string;
    y?: number | string;
    z?: number;
    scale?: number;
    rotateX?: number;
    rotateY?: number;
    rotateZ?: number;
  };
  camera: ActiveCameraSample;
  billboard?: boolean;
  reference?: CoordinateReferenceSize;
  previousEuler?: EulerAngles;
}): ProjectedCameraSample => {
  const reference = params.reference && params.reference.width > 0 && params.reference.height > 0
    ? params.reference
    : DEFAULT_COORDINATE_REFERENCE;
  const aspect = reference.height / reference.width;

  const xPct = parsePercentOrPixels(params.danmu.x, "x", reference);
  const yPct = parsePercentOrPixels(params.danmu.y, "y", reference);
  const zWorld = typeof params.danmu.z === "number" && Number.isFinite(params.danmu.z) ? params.danmu.z : 0;
  const baseScale = typeof params.danmu.scale === "number" && Number.isFinite(params.danmu.scale) ? params.danmu.scale : 1;
  const rx = typeof params.danmu.rotateX === "number" && Number.isFinite(params.danmu.rotateX) ? params.danmu.rotateX : 0;
  const ry = typeof params.danmu.rotateY === "number" && Number.isFinite(params.danmu.rotateY) ? params.danmu.rotateY : 0;
  const rz = typeof params.danmu.rotateZ === "number" && Number.isFinite(params.danmu.rotateZ) ? params.danmu.rotateZ : 0;

  if (Math.abs(zWorld) < 1e-6 && isIdentityCamera(params.camera.model, params.camera.transform)) {
    const rawEuler = params.billboard
      ? { rotateX: 0, rotateY: 0, rotateZ: rz }
      : {
          rotateX: params.previousEuler ? unwrapDegree(params.previousEuler.rotateX, rx) : rx,
          rotateY: params.previousEuler ? unwrapDegree(params.previousEuler.rotateY, ry) : ry,
          rotateZ: params.previousEuler ? unwrapDegree(params.previousEuler.rotateZ, rz) : rz
        };
    return {
      x: `${roundCoord(xPct)}%`,
      y: `${roundCoord(yPct)}%`,
      scale: roundScalar(baseScale),
      rotateX: roundScalar(rawEuler.rotateX),
      rotateY: roundScalar(rawEuler.rotateY),
      rotateZ: roundScalar(rawEuler.rotateZ),
      visibility: 1,
      rawEuler
    };
  }

  const pose = buildCameraPoseCss(params.camera.model, params.camera.transform, aspect);
  const posCss: Vec3 = [xPct - 50, (yPct - 50) * aspect, -zWorld];
  const deltaCss: Vec3 = [
    posCss[0] - pose.centerCss[0],
    posCss[1] - pose.centerCss[1],
    posCss[2] - pose.centerCss[2]
  ];
  const rotInv = transposeMat3(pose.rotCamCss);
  const viewCss = mulMat3Vec3(rotInv, deltaCss);
  const depth = -viewCss[2];

  let visibility = 1;
  if (depth <= CAMERA_NEAR_CLIP_NORM) {
    visibility = 0;
  } else if (depth < CAMERA_FADE_END_NORM) {
    visibility = (depth - CAMERA_NEAR_CLIP_NORM) / (CAMERA_FADE_END_NORM - CAMERA_NEAR_CLIP_NORM);
  }

  const perspectiveScale = pose.focalLength / Math.max(depth, CAMERA_NEAR_CLIP_NORM);
  const screenXPct = 50 + viewCss[0] * perspectiveScale;
  const screenYPct = 50 + (viewCss[1] * perspectiveScale) / aspect;
  const projScale = Math.max(0.001, baseScale * perspectiveScale);

  let rawEuler: EulerAngles;
  if (params.billboard) {
    const targetRz = rz - params.camera.transform.rotateZ;
    rawEuler = {
      rotateX: 0,
      rotateY: 0,
      rotateZ: params.previousEuler ? unwrapDegree(params.previousEuler.rotateZ, targetRz) : targetRz
    };
  } else {
    const danmuCss = mulMat3(mulMat3(rotXMat3(rx), rotYMat3(ry)), rotZMat3(rz));
    const relCss = mulMat3(rotInv, danmuCss);
    rawEuler = decomposeCssEulerXYZ(relCss, params.previousEuler);
  }

  return {
    x: `${roundCoord(screenXPct)}%`,
    y: `${roundCoord(screenYPct)}%`,
    scale: roundScalar(projScale),
    rotateX: roundScalar(rawEuler.rotateX),
    rotateY: roundScalar(rawEuler.rotateY),
    rotateZ: roundScalar(rawEuler.rotateZ),
    visibility: roundAlpha(clamp(visibility, 0, 1)),
    rawEuler
  };
};

/** 世界空间的机位、瞄准点和固定距离处的取景框。与烘焙共享同一个 CSS 相机姿态。 */
export const cameraFrustum = (camera: ActiveCameraSample, aspect: number) => {
  const { model, transform: cam } = camera;
  const { centerCss, rotCamCss, focalLength } = buildCameraPoseCss(model, cam, aspect);
  const origin: Vec3 = [centerCss[0], centerCss[1], -centerCss[2]];
  const distance = getFocalLengthFromFov();
  const at = (x: number, y: number): Vec3 => {
    const [dx, dy, dz] = mulMat3Vec3(rotCamCss, [x, y, -distance]);
    return [origin[0] + dx, origin[1] + dy, origin[2] - dz];
  };
  const w = (50 * distance) / focalLength;
  const h = w * aspect;
  const target: Vec3 = model === "two-node" ? [cam.poiX - 50, (cam.poiY - 50) * aspect, cam.poiZ] : at(0, 0);
  return { origin, target, corners: [at(-w, -h), at(w, -h), at(w, h), at(-w, h)] };
};

export const CAMERA_MOVES = ["orbit", "dollyIn", "dollyOut", "truck", "pedestal", "drift"] as const;
export interface CameraMoveOptions {
  move: (typeof CAMERA_MOVES)[number];
  aspect: number;
  startMs?: number;
  durationMs?: number;
  easing?: EasingPreset;
  distance?: number;
  fixedTarget?: boolean;
  target?: Vec3;
  angle?: number;
  pitch?: number;
  stepDegrees?: number;
}

/** 沿等角度路点反求时刻，缓动作用于整段圆弧，避免每个小段反复启停。 */
const orbitTime = (easing: EasingPreset, progress: number) => {
  if (easing === "linear" || progress === 0 || progress === 1) return progress;
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (evaluateEasing(easing, mid) < progress) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
};

/** 预演只产生确定性局部 ID；写入时由 Store 提供工程关键帧 ID。 */
export const buildCameraMovePresetKeyframes = ({ clip, move, aspect, startMs = 0, durationMs = clip.duration,
  easing = "linear", distance = move === "drift" ? 1 : 20, fixedTarget = true, target,
  angle = 90, pitch, stepDegrees = 0, makeId = (time: number) => `preview_${time}`
}: CameraMoveOptions & { clip: TimelineCameraClip; makeId?: (time: number) => string }) => {
  const start = roundTenths(startMs);
  const end = roundTenths(startMs + durationMs);
  if (![aspect, startMs, durationMs, end, distance, angle, pitch ?? 0, stepDegrees].every(Number.isFinite) ||
      aspect <= 0 || startMs < 0 || start >= end || end > roundTenths(clip.duration) ||
      !CAMERA_MOVES.includes(move) || !EASING_PRESETS.includes(easing)) return null;
  const first = getEffectiveCameraTransformAtTime(clip, start);
  const model = clip.cameraModel ?? "one-node";
  const { origin, target: aim } = cameraFrustum({ cameraClipId: clip.id, model, transform: first }, aspect);
  const poses: Required<CameraTransformProperties>[] = [];
  let chordError = 0;
  if (move === "orbit") {
    if (!angle || Math.abs(angle) > 360 || Math.abs(pitch ?? 0) > 89 || stepDegrees < 0 || stepDegrees > 30) return null;
    const [x, y, z] = target ?? [first.poiX - 50, (first.poiY - 50) * aspect, first.poiZ];
    const radius = Math.hypot(origin[0] - x, origin[1] - y, origin[2] - z);
    if (!Number.isFinite(radius) || radius < 1e-4) return null;
    const elevation = pitch === undefined ? Math.asin((y - origin[1]) / radius) : pitch * DEG_TO_RAD;
    const azimuth = Math.atan2(origin[0] - x, z - origin[2]);
    const horizontal = radius * Math.cos(elevation);
    // 笛卡尔插值的最大半径误差不超过弦高 r(1-cos(Δθ/2))。
    const autoStep = 2 * Math.acos(1 - Math.min(1, 0.009 / radius)) * RAD_TO_DEG;
    const count = Math.ceil(Math.abs(angle) / (stepDegrees || Math.min(15, autoStep)));
    if (count > 720 || horizontal < 1e-6) return null;
    chordError = radius * (1 - Math.cos(angle * DEG_TO_RAD / (2 * count)));
    for (let i = 0; i <= count; i++) {
      const a = azimuth + angle * DEG_TO_RAD * i / count;
      poses.push({ ...first, poiX: x + 50, poiY: y / aspect + 50, poiZ: z,
        camX: x + horizontal * Math.sin(a), camY: (y - radius * Math.sin(elevation)) / aspect,
        camZ: z + getFocalLengthFromFov() - horizontal * Math.cos(a) });
    }
  } else if (move === "drift") {
    if (distance <= 0) return null;
    const count = clamp(Math.ceil(durationMs / 900), 4, 64);
    for (let i = 0; i <= count; i++) {
      const phase = Math.PI * 2 * i / count;
      const amplitude = i === count ? 0 : distance * Math.sin(phase / 2);
      poses.push({ ...first, camX: first.camX + amplitude * Math.sin(i * 1.7),
        camY: first.camY + amplitude * Math.cos(i * 1.3), rotateZ: first.rotateZ + amplitude * Math.sin(i * 2.2) / 2 });
    }
  } else {
    if (!distance) return null;
    const last = { ...first };
    if (move === "truck" || move === "pedestal") {
      last[move === "truck" ? "camX" : "camY"] += distance;
      if (model === "two-node" && !fixedTarget) last[move === "truck" ? "poiX" : "poiY"] += distance;
    } else {
      const direction = normalizeVec3([aim[0] - origin[0], aim[1] - origin[1], aim[2] - origin[2]]);
      if (distance <= 0 || !direction) return null;
      const amount = move === "dollyIn" ? distance : -distance;
      last.camX += direction[0] * amount;
      last.camY += direction[1] * amount / aspect;
      last.camZ += direction[2] * amount;
    }
    poses.push(first, last);
  }

  const oldBase = getCameraBaseKeyframeTimeMs(clip);
  const replaceBase = oldBase >= start && oldBase <= end;
  const baseKeyframeTimeMs = replaceBase ? start : oldBase;
  const points = getCameraKeyframeTimelinePoints(clip);
  const nextIndex = points.findIndex(p => p.timeMs >= start);
  const incoming = points[nextIndex];
  const previous = points[nextIndex - 1];
  // 保留区间外的稀疏通道。只有新基态或新终点改变继承值时，才把受影响的轴补到衔接帧。
  const original = new Map(clip.keyframes?.map(k => [k.id, k.properties]));
  const base = replaceBase ? poses[0]! : resolveCameraTransformDefaults(clip.camera);
  const keyframes: TimelineCameraKeyframe[] = [];
  let inherited = base;
  let passedEnd = false;
  for (const p of points) {
    if (p.timeMs >= start && p.timeMs <= end) continue;
    if (p.timeMs > end && !passedEnd) {
      inherited = poses[poses.length - 1]!;
      passedEnd = true;
    }
    if (p.isBase) {
      inherited = base;
      continue;
    }
    const properties = { ...original.get(p.id) };
    for (const key of CAMERA_TRANSFORM_KEYS) {
      if (p.properties[key] !== inherited[key]) properties[key] = p.properties[key];
    }
    keyframes.push({ id: p.id, timeMs: p.timeMs, properties, interpolation: p.interpolation, easing: p.easing });
    inherited = p.properties;
  }
  let previousTime = -1;
  for (const [index, properties] of poses.entries()) {
    const progress = index / (poses.length - 1);
    const t = move === "orbit" ? orbitTime(easing, progress) : progress;
    let timeMs = roundTenths(start + (end - start) * t);
    if (timeMs <= previousTime || !Object.values(properties).every(Number.isFinite)) return null;
    previousTime = timeMs;
    let pose = properties;
    if (timeMs === baseKeyframeTimeMs) {
      // 基态不携带入段缓动。若将它前移到非线性段内，用前一个 0.1ms 网格点承接原曲线。
      if (!previous || !incoming || (incoming.interpolation !== "step" && isDefaultLinearEasing(incoming.easing))) continue;
      timeMs = roundTenths(start - 0.1);
      if (timeMs <= previous.timeMs) continue;
      pose = getEffectiveCameraTransformAtTime(clip, timeMs);
    }
    let curve: string | undefined = move === "orbit" ? undefined : easing;
    let interpolation: TimelineCameraKeyframe["interpolation"] = "linear";
    if (index === 0) {
      interpolation = incoming?.interpolation ?? "linear";
      curve = incoming?.easing;
      if (previous && incoming && timeMs < incoming.timeMs && curve && interpolation !== "step") {
        const steps = parseStepsEasing(curve);
        if (steps) {
          // 截短 steps 会挪动既有跳点；按原 0.1ms 时间格展开左侧阶梯。
          if (steps.count > 1024) return null;
          for (const time of getStepsJumpTimesMs(steps, previous.timeMs, incoming.timeMs)) {
            if (time >= timeMs) break;
            keyframes.push({ id: makeId(time), timeMs: time, interpolation: "step",
              properties: getEffectiveCameraTransformAtTime(clip, time) });
          }
          curve = undefined;
          interpolation = "step";
        } else {
          const split = splitEasingAtTime(curve, (timeMs - previous.timeMs) / (incoming.timeMs - previous.timeMs));
          if (split.left.fallbackLinear && !isDefaultLinearEasing(curve)) return null;
          curve = split.left.easing;
        }
      }
    }
    keyframes.push({ id: makeId(timeMs), timeMs, properties: pose, interpolation,
      ...(curve && curve !== "linear" ? { easing: curve } : {}) });
  }
  const cameraModel: CameraModel = move === "orbit" ? "two-node" : model;
  return {
    patch: { camera: replaceBase ? poses[0]! : { ...clip.camera }, cameraModel, baseKeyframeTimeMs,
      keyframes: normalizeCameraKeyframes(keyframes) },
    generatedCount: poses.length, chordError,
    replacedCount: points.filter(p => !p.isBase && p.timeMs >= start && p.timeMs <= end).length
  };
};

/** 弹幕平面在世界空间的两个单位方向，用于场景正交观察。非文本弹幕不应用残留旋转角。 */
export const layerDirections = (danmu: AnyDanmu, billboardCamera?: ActiveCameraSample, aspect = 1) => {
  const finiteAngle = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const isText = danmu.type === "text";
  const rz = isText ? finiteAngle(danmu.rotateZ) : 0;
  const matrix = billboardCamera
    ? mulMat3(
        buildCameraPoseCss(billboardCamera.model, billboardCamera.transform, aspect).rotCamCss,
        rotZMat3(rz - billboardCamera.transform.rotateZ)
      )
    : isText
      ? mulMat3(mulMat3(rotXMat3(finiteAngle(danmu.rotateX)), rotYMat3(finiteAngle(danmu.rotateY))), rotZMat3(rz))
      : IDENTITY_MAT3;
  const right: Vec3 = [matrix[0], matrix[3], -matrix[6] || 0];
  const down: Vec3 = [matrix[1], matrix[4], -matrix[7] || 0];
  return { right, down };
};

export const projectDanmuWithCamera = (params: {
  danmu: AnyDanmu;
  z?: number;
  clipId: string;
  timelineTimeMs: number;
  billboard?: boolean;
  scene?: CameraSceneContext;
  reference?: CoordinateReferenceSize;
}): AnyDanmu => projectDanmuForCameraSample({
  ...params,
  camera: resolveActiveCameraForClipAtTime(params.scene, params.clipId, params.timelineTimeMs)
});

export const projectDanmuForCameraSample = (params: {
  danmu: AnyDanmu;
  z?: number;
  camera: ActiveCameraSample;
  billboard?: boolean;
  reference?: CoordinateReferenceSize;
}): AnyDanmu => {
  const resolved = resolveDanmuDefaults(params.danmu);
  const projected = projectDanmuSampleWithCamera({
    danmu: {
      x: resolved.x,
      y: resolved.y,
      z: params.z ?? 0,
      scale: resolved.scale,
      rotateX: resolved.type === "text" ? resolved.rotateX : 0,
      rotateY: resolved.type === "text" ? resolved.rotateY : 0,
      rotateZ: resolved.type === "text" ? resolved.rotateZ : 0
    },
    camera: params.camera,
    billboard: params.billboard,
    reference: params.reference
  });

  const baseOpacity = typeof resolved.opacity === "number" ? resolved.opacity : 1;
  const nextOpacity = roundAlpha(baseOpacity * projected.visibility);

  if (resolved.type === "text") {
    return {
      ...params.danmu,
      x: projected.x,
      y: projected.y,
      scale: projected.scale,
      rotateX: projected.rotateX,
      rotateY: projected.rotateY,
      rotateZ: projected.rotateZ,
      opacity: nextOpacity
    };
  }

  // button/path 在导出时由隐藏 text 支架承载缩放与旋转，预览选框只需同步位置与缩放。
  return {
    ...params.danmu,
    x: projected.x,
    y: projected.y,
    scale: projected.scale,
    opacity: nextOpacity
  };
};

/**
 * 预览画布在「活动摄像机」模式下拖拽 3D 弹幕时，将屏幕百分比位移反投影回弹幕世界平面 `Z = zWorld`。
 */
export const unprojectScreenDanmuChanges = (params: {
  changes: Partial<AnyDanmu>;
  currentScreenDanmu: AnyDanmu;
  zWorld: number;
  clipId: string;
  timelineTimeMs: number;
  scene?: CameraSceneContext;
  reference?: CoordinateReferenceSize;
}): Partial<AnyDanmu> => {
  const { changes, currentScreenDanmu, zWorld, clipId, timelineTimeMs, scene, reference } = params;
  if (changes.x === undefined && changes.y === undefined && changes.scale === undefined) {
    return changes;
  }

  const ref = reference && reference.width > 0 && reference.height > 0 ? reference : DEFAULT_COORDINATE_REFERENCE;
  const aspect = ref.height / ref.width;
  const camera = resolveActiveCameraForClipAtTime(scene, clipId, timelineTimeMs);
  if (Math.abs(zWorld) < 1e-6 && isIdentityCamera(camera.model, camera.transform)) {
    return changes;
  }

  const pose = buildCameraPoseCss(camera.model, camera.transform, aspect);
  const screenXPct = parsePercentOrPixels(changes.x ?? currentScreenDanmu.x, "x", ref);
  const screenYPct = parsePercentOrPixels(changes.y ?? currentScreenDanmu.y, "y", ref);

  const rayView: Vec3 = [
    screenXPct - 50,
    (screenYPct - 50) * aspect,
    -pose.focalLength
  ];
  const rayWorldCss = mulMat3Vec3(pose.rotCamCss, rayView);
  const targetCssZ = -zWorld;
  const dz = rayWorldCss[2];
  if (Math.abs(dz) < 1e-5) {
    return changes;
  }

  const tRay = (targetCssZ - pose.centerCss[2]) / dz;
  if (!Number.isFinite(tRay) || tRay <= 1e-4) {
    return changes;
  }

  const hitXCss = pose.centerCss[0] + rayWorldCss[0] * tRay;
  const hitYCss = pose.centerCss[1] + rayWorldCss[1] * tRay;
  const viewHit = mulMat3Vec3(transposeMat3(pose.rotCamCss), [
    hitXCss - pose.centerCss[0],
    hitYCss - pose.centerCss[1],
    targetCssZ - pose.centerCss[2]
  ]);
  const depth = Math.max(-viewHit[2], CAMERA_NEAR_CLIP_NORM);
  const perspectiveScale = pose.focalLength / depth;

  const result: Partial<AnyDanmu> = { ...changes };
  if (changes.x !== undefined) {
    result.x = `${roundCoord(50 + hitXCss)}%`;
  }
  if (changes.y !== undefined) {
    result.y = `${roundCoord(50 + hitYCss / aspect)}%`;
  }
  if (changes.scale !== undefined && typeof changes.scale === "number" && perspectiveScale > 1e-4) {
    result.scale = roundScalar(Math.max(0.05, changes.scale / perspectiveScale));
  }
  return result;
};

// ============================================================
// 编译期关键帧采样与 RDP 自适应抽稀
// ============================================================

interface BakedSamplePoint {
  timeMs: number;
  xPct: number;
  yPct: number;
  scale: number;
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  visibility: number;
  /** 保守绘制半径（画面宽度百分比），见 estimateLayerExtentPct。 */
  extentPct: number;
  instantProps?: Pick<TimelineKeyframeProperties, "content" | "text" | "fontSize">;
  color?: number | string;
  opacity?: number;
  forceBreak?: boolean;
  easing?: string;
}

const parsePercentNumeric = (value: number | string | undefined, axis: "x" | "y", ref: CoordinateReferenceSize): number =>
  parsePercentOrPixels(value, axis, ref);

const parseLengthPx = (value: number | string | undefined, base: number): number => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return Number.NaN;
  const parsed = Number.parseFloat(value);
  return value.trim().endsWith("%") ? (parsed / 100) * base : parsed;
};

/**
 * 保守估计 scale=1 时图层绘制范围的半径（画面宽度百分比）：取未缩放尺寸对角线的两倍，
 * 覆盖任意锚点位置与倾斜透视。无法从资源推断尺寸时返回 Infinity，不做画面外判定。
 */
const estimateLayerExtentPct = (
  resource: AnyDanmu,
  ref: CoordinateReferenceSize,
  fontSizes: ReadonlyArray<number | string | undefined>,
  labels: readonly string[]
): number => {
  let widthPx: number;
  let heightPx: number;
  if (resource.type === "path") {
    const box = (resource.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
    widthPx = resource.width !== undefined ? parseLengthPx(resource.width, ref.width) : box[2] ?? Number.NaN;
    heightPx = resource.height !== undefined ? parseLengthPx(resource.height, ref.height) : box[3] ?? Number.NaN;
  } else {
    // 绘制半径与字号成正比，取最大字号与最长行/最多行即可得到所有组合的上界。
    const longest = Math.max(ref.width, ref.height);
    // BAS 把负字号渲染为反向 scale，尺寸与绝对值成正比。
    const fontPx = fontSizes.reduce<number>((max, size) => Math.max(max, Math.abs(parseLengthPx(size, longest))), 0);
    let maxChars = 1;
    let maxLines = 1;
    for (const label of labels) {
      const lines = label.split("\n");
      maxLines = Math.max(maxLines, lines.length);
      for (const line of lines) maxChars = Math.max(maxChars, [...line].length);
    }
    const padEm = resource.type === "button" ? 2 : 0;
    widthPx = (maxChars + padEm) * fontPx;
    heightPx = (maxLines * 1.5 + padEm) * fontPx;
  }
  const diagonal = Math.hypot(widthPx, heightPx) * Math.max(1, Math.abs(resource.scale ?? 1));
  return Number.isFinite(diagonal) && diagonal > 0 ? ((2 * diagonal) / ref.width) * 100 : Number.POSITIVE_INFINITY;
};

const isOffscreen = (point: Pick<BakedSamplePoint, "xPct" | "yPct" | "scale">, extentPct: number, aspect: number) => {
  const margin = extentPct * Math.max(point.scale, 0);
  return Math.abs(point.xPct - 50) > 50 + margin || Math.abs(point.yPct - 50) > 50 + margin / aspect;
};

const segmentPerpError = (
  a: BakedSamplePoint,
  b: BakedSamplePoint,
  p: BakedSamplePoint,
  aspect: number,
  curve?: CubicBezierPoints
): number => {
  if (a.visibility <= 1e-6 && b.visibility <= 1e-6 && p.visibility <= 1e-6) {
    return 0;
  }
  const span = b.timeMs - a.timeMs;
  const progress = span > 1e-6 ? clamp((p.timeMs - a.timeMs) / span, 0, 1) : 0;
  const t = curve ? evaluateCubicBezierAtU(curve, solveCubicBezierUForX(curve, progress)).y : progress;
  const lerp = (v0: number, v1: number) => v0 + (v1 - v0) * t;
  const interpolated = { xPct: lerp(a.xPct, b.xPct), yPct: lerp(a.yPct, b.yPct), scale: lerp(a.scale, b.scale) };
  // 线性抽稀允许跳过画面外的点，拟合新曲线时仍校验这些点。
  if (!curve && isOffscreen(p, p.extentPct, aspect) && isOffscreen(interpolated, p.extentPct, aspect)) {
    return 0;
  }
  // 可视区误差约 0.15% 画面宽度（1000px 画布约 1.5px）。
  const posTol = 0.15;
  const visTol = 0.01;
  const opacityErr =
    a.opacity !== undefined || b.opacity !== undefined || p.opacity !== undefined
      ? Math.abs((p.opacity ?? 1) - lerp(a.opacity ?? 1, b.opacity ?? 1)) / visTol
      : 0;

  return Math.max(
    Math.abs(p.xPct - lerp(a.xPct, b.xPct)) / posTol,
    Math.abs(p.yPct - lerp(a.yPct, b.yPct)) / posTol,
    Math.abs(p.scale - lerp(a.scale, b.scale)) / SCALE_TOLERANCE,
    Math.abs(p.rotateX - lerp(a.rotateX, b.rotateX)) / ROTATION_TOLERANCE,
    Math.abs(p.rotateY - lerp(a.rotateY, b.rotateY)) / ROTATION_TOLERANCE,
    Math.abs(p.rotateZ - lerp(a.rotateZ, b.rotateZ)) / ROTATION_TOLERANCE,
    Math.abs(p.visibility - lerp(a.visibility, b.visibility)) / visTol,
    opacityErr
  );
};

/**
 * 匀速推拉时缩放与深度成反比，归一化进度为 r*t/(1+(r-1)*t)，r 为首尾缩放比。
 * 纯推拉曲线匹配两端斜率和与 y=1-x 的交点。同时旋转时按两种变化量各占多少个
 * 容差单位来加权，让共享的曲线向匀速旋转靠拢。
 */
const fitPerspectiveEasing = (points: BakedSamplePoint[], aspect: number): string | undefined => {
  const a = points[0]!;
  const b = points[points.length - 1]!;
  if (a.scale <= 0 || b.scale <= 0 || a.scale === b.scale) return;
  const scaleWeight = Math.abs(a.scale - b.scale) / SCALE_TOLERANCE;
  const rotationWeight = Math.max(
    Math.abs(a.rotateX - b.rotateX), Math.abs(a.rotateY - b.rotateY), Math.abs(a.rotateZ - b.rotateZ)
  ) / ROTATION_TOLERANCE;
  const root = Math.sqrt(a.scale / b.scale);
  const bend = ((root - 1) / (root + 1)) * (scaleWeight / (scaleWeight + rotationWeight));
  const x = (1 - bend) ** 2 / 3;
  const y = (1 + bend) ** 2 / 3;
  if (!Number.isFinite(bend) || x + y > 1) return;

  // 一个 set 的全部属性共享同一缓动，必须按 BAS 实际输出精度复核所有原始采样点。
  const easing = formatCubicBezier([x, y, 1 - y, 1 - x]);
  const curve = parseCubicBezier(easing);
  if (!curve) return;
  for (let i = 1; i < points.length - 1; i += 1) {
    const error = segmentPerpError(a, b, points[i]!, aspect, curve);
    if (!Number.isFinite(error) || error > 1) return;
  }
  return easing;
};

const fitsLinear = (points: BakedSamplePoint[], start: number, end: number, aspect: number): boolean => {
  const first = points[start]!;
  const last = points[end]!;
  for (let i = start + 1; i < end; i += 1) {
    if (segmentPerpError(first, last, points[i]!, aspect) > 1) return false;
  }
  return true;
};

const rdpSimplifyRange = (points: BakedSamplePoint[], aspect: number, allowEasing: boolean): BakedSamplePoint[] => {
  if (points.length <= 2) return points;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  let maxErr = 0;
  let maxIndex = -1;

  for (let i = 1; i < points.length - 1; i += 1) {
    const err = segmentPerpError(first, last, points[i]!, aspect);
    if (err > maxErr) {
      maxErr = err;
      maxIndex = i;
    }
  }

  if (maxErr > 1 && maxIndex > 0) {
    if (allowEasing) {
      // 只有两段线性缩放时，新增的缓动字符串可能比省下的 set 更长。
      const scaleOnly = first.xPct === last.xPct && first.yPct === last.yPct &&
        first.rotateX === last.rotateX && first.rotateY === last.rotateY && first.rotateZ === last.rotateZ;
      if (scaleOnly && fitsLinear(points, 0, maxIndex, aspect) && fitsLinear(points, maxIndex, points.length - 1, aspect)) {
        return [first, points[maxIndex]!, last];
      }
      const easing = fitPerspectiveEasing(points, aspect);
      if (easing) return [first, { ...last, easing }];
    }
    const left = rdpSimplifyRange(points.slice(0, maxIndex + 1), aspect, allowEasing);
    const right = rdpSimplifyRange(points.slice(maxIndex), aspect, allowEasing);
    // 缓动存放在段末点，合并时保留左段的末点。
    return [...left, ...right.slice(1)];
  }
  return [first, last];
};

export const collectRelevantCamerasForClip = (scene: CameraSceneContext, clipId: string): CameraEntry[] => {
  const chain = scene.clipScopeChains.get(clipId);
  if (!chain?.length) return [];
  const collected: CameraEntry[] = [];
  for (const anchor of chain) {
    const entries = scene.camerasByScope.get(anchor.scopeKey);
    if (!entries) continue;
    for (const entry of entries) {
      if (cameraMatchesClip(entry, clipId, anchor)) {
        collected.push(entry);
      }
    }
  }
  return collected;
};

const hasSameTransform = (a: Required<CameraTransformProperties>, b: Required<CameraTransformProperties>) =>
  CAMERA_TRANSFORM_KEYS.every((key) => Math.abs(a[key] - b[key]) < 1e-6);

export interface BakedCameraAnimationResult {
  clip: TimelineResourceClip;
  resource: AnyDanmu;
  cameraVisibilityPoints: EffectPoint[];
}

export const bakeClipWithCamera = (params: {
  clip: TimelineResourceClip;
  resource: AnyDanmu;
  scene: CameraSceneContext;
  reference?: CoordinateReferenceSize;
  getEffectivePropsAtTime: (localTimeMs: number) => TimelineKeyframeProperties;
  evaluateZAtTime: (localTimeMs: number) => number;
  localKeyframeTimes: number[];
  stepKeyframeTimes: ReadonlySet<number>;
  /** 额外采样断点（例如 `transformDelta` 曲线顶点），确保静态相机下也能精确命中特效折点。 */
  extraBoundaries?: readonly number[];
  /** 额外硬切点（例如局部 `transformDelta` 区间边界跃变）。 */
  extraHardBreaks?: readonly number[];
  /** 是否存在影响位置/缩放/旋转的相对变换特效。 */
  forceDenseSampling?: boolean;
  /** 为 button/path 的 text 支架烘焙时置为 true：即使资源本身不支持旋转动画也输出 rotateX/Y/Z。 */
  includeRotation?: boolean;
}): BakedCameraAnimationResult => {
  const { clip, resource, scene, getEffectivePropsAtTime, evaluateZAtTime, localKeyframeTimes, stepKeyframeTimes } = params;
  const ref = params.reference && params.reference.width > 0 && params.reference.height > 0
    ? params.reference
    : DEFAULT_COORDINATE_REFERENCE;
  const resolvedBase = resolveDanmuDefaults(resource);
  // BAS 运行时会忽略空文案等关键帧值、沿用之前的显示，因此按整个片段出现过的字号与非空文案取最大绘制范围。
  const fontSizes = [
    ...new Set([resolvedBase.type === "path" ? undefined : resolvedBase.fontSize, ...(clip.keyframes ?? []).map(kf => kf.properties.fontSize)])
  ].filter(value => value !== undefined);
  const labels = [
    ...new Set([
      resolvedBase.type === "text" ? resolvedBase.content : resolvedBase.type === "button" ? resolvedBase.text : undefined,
      ...(clip.keyframes ?? []).map(kf => (resolvedBase.type === "button" ? kf.properties.text : kf.properties.content))
    ])
  ].filter((value): value is string => !!value);
  const layerExtentPct = estimateLayerExtentPct(resolvedBase, ref, fontSizes, labels);
  const includeRotation = params.includeRotation ?? resource.type === "text";
  const relevantCameras = collectRelevantCamerasForClip(scene, clip.id);

  // 1. 收集所有精确断点（片段起点/终点、弹幕关键帧、阶梯缓动跳变点、相机切入切出与相机关键帧）
  const clipEndMs = roundTenths(clip.duration);
  const boundarySet = new Set<number>([0, clipEndMs]);
  for (const t of localKeyframeTimes) {
    if (t > 0 && t < clip.duration) boundarySet.add(roundTenths(t));
  }
  for (const t of params.extraBoundaries ?? []) {
    const rounded = roundTenths(t);
    if (rounded > 0 && rounded < clipEndMs) boundarySet.add(rounded);
  }
  const extraHardBreakSet = new Set<number>(
    (params.extraHardBreaks ?? []).map(t => roundTenths(t)).filter(t => t > 0 && t <= clipEndMs)
  );
  const cameraStepBreaks = new Set<number>();
  for (const cam of relevantCameras) {
    const localCamStart = roundTenths(cam.absStartMs - clip.startTime);
    const localCamEnd = roundTenths(cam.absEndMs - clip.startTime);
    if (localCamStart > 0 && localCamStart < clip.duration) {
      boundarySet.add(localCamStart);
      cameraStepBreaks.add(localCamStart);
    }
    if (localCamEnd > 0 && localCamEnd < clip.duration) {
      boundarySet.add(localCamEnd);
      cameraStepBreaks.add(localCamEnd);
    }
    const camPoints = getCameraKeyframeTimelinePoints(cam.clip);
    for (let i = 0; i < camPoints.length; i += 1) {
      const point = camPoints[i]!;
      const localPt = roundTenths(cam.absStartMs + point.timeMs - clip.startTime);
      if (localPt > 0 && localPt < clip.duration) {
        boundarySet.add(localPt);
        if (point.interpolation === "step") cameraStepBreaks.add(localPt);
      } else if (localPt === clipEndMs && point.interpolation === "step") {
        cameraStepBreaks.add(localPt);
      }
      if (i > 0 && point.interpolation !== "step") {
        const prevPoint = camPoints[i - 1]!;
        const stepsEasing = parseStepsEasing(point.easing);
        if (stepsEasing && point.timeMs > prevPoint.timeMs) {
          for (const jt of getStepsJumpTimesMs(stepsEasing, prevPoint.timeMs, point.timeMs)) {
            if (jt <= 0 || jt > cam.clip.duration) continue;
            const localJt = roundTenths(cam.absStartMs + jt - clip.startTime);
            if (localJt > 0 && localJt < clipEndMs) boundarySet.add(localJt);
            if (localJt > 0 && localJt <= clipEndMs) cameraStepBreaks.add(localJt);
          }
        }
      }
    }
  }

  // 当 steps(...) 区间受非单位摄像机变换或 Z 深度影响时，将每个跳变时刻加入采样边界与硬切点，防止被 30fps RDP 插值抹平。
  const stepsEasingBreaks = new Set<number>();
  const expandedStepsKeyframeIds = new Set<string>();
  let prevKfTime = 0;
  for (const kf of clip.keyframes ?? []) {
    const kfTime = roundTenths(kf.timeMs);
    if (kfTime > prevKfTime && kf.interpolation !== "step") {
      const stepsEasing = parseStepsEasing(kf.easing);
      if (stepsEasing) {
        const segStart = Math.max(0, prevKfTime);
        const segEnd = Math.min(clipEndMs, kfTime);
        if (segEnd > segStart) {
          const epsCheck = Math.min(0.1, segEnd - segStart);
          const camAtStart = resolveActiveCameraForClipAtTime(scene, clip.id, clip.startTime + segStart + epsCheck);
          const camAtEnd = resolveActiveCameraForClipAtTime(
            scene,
            clip.id,
            clip.startTime + segEnd,
            segEnd >= clipEndMs
          );
          const hasOverlappingCamera = relevantCameras.some(
            cam => cam.absEndMs > clip.startTime + segStart && cam.absStartMs < clip.startTime + segEnd
          );
          const hasNonZeroZ =
            Math.abs(evaluateZAtTime(segStart)) > 1e-6 || Math.abs(evaluateZAtTime(segEnd)) > 1e-6;
          const isPureStaticIdentity =
            !params.forceDenseSampling &&
            !hasNonZeroZ &&
            !hasOverlappingCamera &&
            isIdentityCamera(camAtStart.model, camAtStart.transform) &&
            isIdentityCamera(camAtEnd.model, camAtEnd.transform);
          if (!isPureStaticIdentity) {
            expandedStepsKeyframeIds.add(kf.id);
            for (const jt of getStepsJumpTimesMs(stepsEasing, prevKfTime, kfTime)) {
              if (jt > 0 && jt < clipEndMs) boundarySet.add(jt);
              if (jt > 0 && jt <= clipEndMs) stepsEasingBreaks.add(jt);
            }
          }
        }
      }
    }
    prevKfTime = kfTime;
  }

  const boundaries = [...boundarySet].sort((a, b) => a - b);
  const keyframeByTime = new Map<number, TimelineKeyframe>();
  for (const kf of clip.keyframes ?? []) {
    keyframeByTime.set(roundTenths(kf.timeMs), kf);
  }

  const sampleAt = (
    localTimeMs: number,
    prevEuler?: EulerAngles,
    evalTimeOverrideMs?: number
  ): BakedSamplePoint => {
    const evalTimeMs = evalTimeOverrideMs ?? localTimeMs;
    const localProps = getEffectivePropsAtTime(evalTimeMs);
    const zWorld = evaluateZAtTime(evalTimeMs);
    const absTimeMs = clip.startTime + evalTimeMs;
    const activeCam = resolveActiveCameraForClipAtTime(scene, clip.id, absTimeMs, evalTimeMs >= clip.duration);
    const projected = projectDanmuSampleWithCamera({
      danmu: {
        x: localProps.x ?? resolvedBase.x,
        y: localProps.y ?? resolvedBase.y,
        z: zWorld,
        scale: localProps.scale ?? resolvedBase.scale,
        rotateX: localProps.rotateX ?? (resolvedBase.type === "text" ? resolvedBase.rotateX : 0),
        rotateY: localProps.rotateY ?? (resolvedBase.type === "text" ? resolvedBase.rotateY : 0),
        rotateZ: localProps.rotateZ ?? (resolvedBase.type === "text" ? resolvedBase.rotateZ : 0)
      },
      camera: activeCam,
      billboard: clip.billboard,
      reference: ref,
      previousEuler: prevEuler
    });

    const sourceKf = keyframeByTime.get(roundTenths(localTimeMs));
    const instantProps: Pick<TimelineKeyframeProperties, "content" | "text" | "fontSize"> = {};
    if (evalTimeOverrideMs === undefined && sourceKf?.properties.content !== undefined) {
      instantProps.content = sourceKf.properties.content;
    }
    if (evalTimeOverrideMs === undefined && sourceKf?.properties.text !== undefined) {
      instantProps.text = sourceKf.properties.text;
    }
    if (evalTimeOverrideMs === undefined && sourceKf?.properties.fontSize !== undefined) {
      instantProps.fontSize = sourceKf.properties.fontSize;
    }

    return {
      timeMs: roundTenths(localTimeMs),
      xPct: parsePercentNumeric(projected.x, "x", ref),
      yPct: parsePercentNumeric(projected.y, "y", ref),
      scale: projected.scale,
      rotateX: projected.rotateX,
      rotateY: projected.rotateY,
      rotateZ: projected.rotateZ,
      visibility: projected.visibility,
      extentPct: layerExtentPct,
      ...(Object.keys(instantProps).length ? { instantProps } : {}),
      // 采样点逐个携带原始透明度/颜色，保证宿主渐变在 BAS 单条链里仍按原时刻开始。
      ...(localProps.color !== undefined ? { color: localProps.color } : {}),
      ...(localProps.opacity !== undefined ? { opacity: localProps.opacity } : {})
    };
  };

  // 2. 分段采样与 RDP 简化
  const simplifiedPoints: BakedSamplePoint[] = [];
  let rollingEuler: EulerAngles | undefined;

  for (let i = 0; i < boundaries.length; i += 1) {
    const tA = boundaries[i]!;
    if (i === 0) {
      const startSample = sampleAt(tA, rollingEuler);
      rollingEuler = { rotateX: startSample.rotateX, rotateY: startSample.rotateY, rotateZ: startSample.rotateZ };
      simplifiedPoints.push(startSample);
      continue;
    }

    const tPrev = boundaries[i - 1]!;
    const span = tA - tPrev;
    const isHardBreak =
      stepKeyframeTimes.has(tA) ||
      cameraStepBreaks.has(tA) ||
      stepsEasingBreaks.has(tA) ||
      extraHardBreakSet.has(tA);

    if (span <= 0) continue;

    // 检测当前子区间内是否有透视/旋转非线性变化（在硬切点前 0.1ms 处采样旧区间终态）。
    // 求值器按 0.1ms 取整，更小的偏移会被取整回切点而读到新状态。
    const eps = Math.min(0.1, span);
    const evalEnd = isHardBreak ? tA - eps : tA;
    const quarterTime = tPrev + span * 0.25;
    const midTime = tPrev + span / 2;
    const camStart = resolveActiveCameraForClipAtTime(scene, clip.id, clip.startTime + tPrev + eps);
    const camQuarter = resolveActiveCameraForClipAtTime(scene, clip.id, clip.startTime + quarterTime);
    const camMid = resolveActiveCameraForClipAtTime(scene, clip.id, clip.startTime + midTime);
    const camEnd = resolveActiveCameraForClipAtTime(scene, clip.id, clip.startTime + evalEnd);
    const camChanged =
      camStart.cameraClipId !== camEnd.cameraClipId ||
      camStart.cameraClipId !== camMid.cameraClipId ||
      camStart.cameraClipId !== camQuarter.cameraClipId ||
      !hasSameTransform(camStart.transform, camEnd.transform) ||
      !hasSameTransform(camStart.transform, camMid.transform) ||
      !hasSameTransform(camStart.transform, camQuarter.transform);
    const danmuStart = getEffectivePropsAtTime(tPrev);
    const danmuMid = getEffectivePropsAtTime(midTime);
    const danmuEnd = getEffectivePropsAtTime(evalEnd);
    const zStart = evaluateZAtTime(tPrev);
    const zEnd = evaluateZAtTime(evalEnd);
    const zChanged = Math.abs(zStart - zEnd) > 1e-6;
    const danmuRotChanged =
      Math.abs((danmuStart.rotateX ?? 0) - (danmuEnd.rotateX ?? 0)) > 1e-6 ||
      Math.abs((danmuStart.rotateY ?? 0) - (danmuEnd.rotateY ?? 0)) > 1e-6 ||
      Math.abs((danmuStart.rotateZ ?? 0) - (danmuEnd.rotateZ ?? 0)) > 1e-6;
    const isCameraStatic = !camChanged && isIdentityCamera(camStart.model, camStart.transform) && !zChanged;
    const endKf = keyframeByTime.get(tA);
    const segmentEasing =
      !isHardBreak && endKf && !expandedStepsKeyframeIds.has(endKf.id) && !isDefaultLinearEasing(endKf.easing)
        ? endKf.easing
        : undefined;

    const enclosingHostKf = (clip.keyframes ?? []).find(
      kf => roundTenths(kf.timeMs) >= tA && kf.interpolation !== "step"
    );
    const hasEnclosingHostEasing = Boolean(enclosingHostKf && !isDefaultLinearEasing(enclosingHostKf.easing));
    const needsDenseSampling =
      (!isCameraStatic &&
        (Boolean(params.forceDenseSampling) ||
          camChanged ||
          zChanged ||
          danmuRotChanged ||
          Boolean(segmentEasing) ||
          danmuStart.x !== danmuEnd.x ||
          danmuStart.y !== danmuEnd.y ||
          danmuStart.scale !== danmuEnd.scale ||
          danmuMid.x !== danmuStart.x)) ||
      (Boolean(params.forceDenseSampling) && (hasEnclosingHostEasing || danmuStart.scale !== danmuEnd.scale));

    if (needsDenseSampling && span > CAMERA_SAMPLE_STEP_MS) {
      const segmentSamples: BakedSamplePoint[] = [simplifiedPoints[simplifiedPoints.length - 1]!];
      const steps = Math.max(2, Math.ceil(span / CAMERA_SAMPLE_STEP_MS));
      for (let step = 1; step < steps; step += 1) {
        const sampleTime = roundTenths(tPrev + (span * step) / steps);
        if (sampleTime >= tA) continue;
        const pt = sampleAt(sampleTime, rollingEuler);
        rollingEuler = { rotateX: pt.rotateX, rotateY: pt.rotateY, rotateZ: pt.rotateZ };
        segmentSamples.push(pt);
      }
      if (!isHardBreak) {
        const lastOfSeg = sampleAt(tA, rollingEuler);
        rollingEuler = { rotateX: lastOfSeg.rotateX, rotateY: lastOfSeg.rotateY, rotateZ: lastOfSeg.rotateZ };
        segmentSamples.push(lastOfSeg);
      } else {
        const preTime = roundTenths(Math.max(tPrev, tA - 0.1));
        const preSample = sampleAt(preTime, rollingEuler, tA - eps);
        rollingEuler = { rotateX: preSample.rotateX, rotateY: preSample.rotateY, rotateZ: preSample.rotateZ };
        segmentSamples.push(preSample);
      }
      // 与动态透明度/颜色特效或宿主渐变重叠时保留线性抽稀，避免并行缓动冲突或重导入拉长颜色跳变。
      const first = segmentSamples[0]!;
      const allowEasing = !getActiveEffects(clip.effects).some(effect =>
        isDynamicEffect(effect) && effect.span[1] > effect.span[0] && effect.span[0] < tA && effect.span[1] > tPrev
      ) && segmentSamples.every(point =>
        point.visibility === 1 && point.opacity === first.opacity && point.color === first.color
      );
      const kept = rdpSimplifyRange(segmentSamples, ref.height / ref.width, allowEasing);
      for (let k = 1; k < kept.length; k += 1) {
        simplifiedPoints.push(kept[k]!);
      }
    } else if (isHardBreak) {
      const preTime = roundTenths(Math.max(tPrev, tA - 0.1));
      if (preTime > tPrev) {
        const preSample = sampleAt(preTime, rollingEuler, tA - eps);
        rollingEuler = { rotateX: preSample.rotateX, rotateY: preSample.rotateY, rotateZ: preSample.rotateZ };
        simplifiedPoints.push(preSample);
      }
    }

    if (isHardBreak || !needsDenseSampling || span <= CAMERA_SAMPLE_STEP_MS) {
      const alreadyAtEnd =
        !isHardBreak &&
        simplifiedPoints.length > 0 &&
        Math.abs(simplifiedPoints[simplifiedPoints.length - 1]!.timeMs - tA) < 1e-4;
      if (!alreadyAtEnd) {
        const endSample = sampleAt(tA, isHardBreak ? undefined : rollingEuler);
        rollingEuler = { rotateX: endSample.rotateX, rotateY: endSample.rotateY, rotateZ: endSample.rotateZ };
        if (isHardBreak) endSample.forceBreak = true;
        else if (isCameraStatic && segmentEasing && !params.forceDenseSampling) endSample.easing = segmentEasing;
        simplifiedPoints.push(endSample);
      }
    }
  }

  const firstPoint = simplifiedPoints[0] ?? sampleAt(0);
  const initialResource: AnyDanmu = {
    ...resource,
    x: `${roundCoord(firstPoint.xPct)}%`,
    y: `${roundCoord(firstPoint.yPct)}%`,
    scale: roundScalar(firstPoint.scale),
    ...(firstPoint.opacity !== undefined ? { opacity: roundAlpha(firstPoint.opacity) } : {}),
    ...(firstPoint.color !== undefined && resource.type === "text" ? { color: firstPoint.color } : {}),
    ...(firstPoint.instantProps ?? {}),
    ...(includeRotation
      ? {
          rotateX: roundScalar(firstPoint.rotateX),
          rotateY: roundScalar(firstPoint.rotateY),
          rotateZ: roundScalar(firstPoint.rotateZ)
        }
      : {})
  };

  const bakedKeyframes: TimelineKeyframe[] = [];
  let prevPoint = firstPoint;
  for (let i = 1; i < simplifiedPoints.length; i += 1) {
    const pt = simplifiedPoints[i]!;
    const props: TimelineKeyframeProperties = {};
    if (Math.abs(pt.xPct - prevPoint.xPct) > 1e-4) props.x = `${roundCoord(pt.xPct)}%`;
    if (Math.abs(pt.yPct - prevPoint.yPct) > 1e-4) props.y = `${roundCoord(pt.yPct)}%`;
    if (Math.abs(pt.scale - prevPoint.scale) > 1e-4) props.scale = roundScalar(pt.scale);
    if (includeRotation) {
      if (Math.abs(pt.rotateX - prevPoint.rotateX) > 1e-4) props.rotateX = roundScalar(pt.rotateX);
      if (Math.abs(pt.rotateY - prevPoint.rotateY) > 1e-4) props.rotateY = roundScalar(pt.rotateY);
      if (Math.abs(pt.rotateZ - prevPoint.rotateZ) > 1e-4) props.rotateZ = roundScalar(pt.rotateZ);
    }
    if (pt.instantProps) Object.assign(props, pt.instantProps);
    if (pt.color !== undefined && pt.color !== prevPoint.color) props.color = pt.color;
    if (pt.opacity !== undefined && Math.abs(pt.opacity - (prevPoint.opacity ?? pt.opacity)) > 1e-4) {
      props.opacity = roundAlpha(pt.opacity);
    }

    // 空关键帧也保留：BAS 用相邻 set 的时间差插值，省略保持点会让后续变化提前开始。
    bakedKeyframes.push({
      id: `__cam_bake_${i}`,
      timeMs: pt.timeMs,
      properties: props,
      interpolation: pt.forceBreak ? "step" : "linear",
      ...(pt.easing ? { easing: pt.easing } : {})
    });
    prevPoint = pt;
  }

  // 去掉末尾空占位关键帧
  while (
    bakedKeyframes.length > 0 &&
    Object.keys(bakedKeyframes[bakedKeyframes.length - 1]!.properties).length === 0
  ) {
    bakedKeyframes.pop();
  }

  const cameraVisibilityPoints: EffectPoint[] = simplifiedPoints.map((pt) => ({
    at: pt.timeMs,
    value: pt.visibility
  }));

  return {
    clip: {
      ...clip,
      baseKeyframeTimeMs: undefined,
      keyframes: bakedKeyframes
    },
    resource: initialResource,
    cameraVisibilityPoints
  };
};
