import type { AnyDanmu } from "@/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip } from "@/types/timeline";
import { splitCameraClipAnimation } from "@/core/camera";
import { isValidEasing, splitEasingAtTime } from "@/core/easing";
import {
  createKeyframeId,
  evaluateClipZAtTime,
  getBaseKeyframeProperties,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
  getKeyframeTimelinePoints,
  normalizeKeyframes,
  resolveKeyframeProperties,
  roundKeyframeTime
} from "@/core/keyframes";
import type { KeyframeReferenceSize } from "@/core/keyframes";

export function splitCameraClip(clip: TimelineCameraClip, offsetMs: number) {
  return splitCameraClipAnimation(clip, offsetMs);
}

/** Slice keyframe data without changing the resource shared by other clips. */
export function splitClipAnimation(clip: TimelineResourceClip, resource: AnyDanmu, offsetMs: number, reference?: KeyframeReferenceSize) {
  const keyframes = normalizeKeyframes(clip.keyframes);
  const baseTimeMs = getBaseKeyframeTimeMs(clip);
  const rightBaseKeyframeTimeMs = baseTimeMs > offsetMs ? roundKeyframeTime(baseTimeMs - offsetMs) : undefined;

  for (const keyframe of keyframes) {
    if (keyframe.easing !== undefined && !isValidEasing(keyframe.easing)) {
      throw new Error(`Cannot split a clip with unsupported keyframe easing: ${keyframe.easing}`);
    }
  }
  const hasDepth = typeof clip.z === "number" || keyframes.some(keyframe => typeof keyframe.properties.z === "number");
  const splitZ = hasDepth ? evaluateClipZAtTime(clip, offsetMs) : undefined;
  // 基准关键帧仍落在右段时 clip.z 属于该基准时刻，分割点的深度改由右段 0 时刻关键帧承载。
  const rightZ = rightBaseKeyframeTimeMs === undefined ? splitZ : undefined;
  if (keyframes.length > 0) {
    const { z: _z, ...rightProperties } = getEffectiveKeyframePropertiesAtTime(resource, clip, offsetMs, reference);
    const leftKeyframes = keyframes.filter((keyframe) => keyframe.timeMs <= offsetMs);
    const next = keyframes.find((keyframe) => keyframe.timeMs > offsetMs);

    const points = getKeyframeTimelinePoints(resource, clip);
    let prevPoint = points[0];
    for (const point of points) {
      if (point.timeMs <= offsetMs) prevPoint = point;
      else break;
    }

    let splitLeftEasing = next?.easing;
    let splitRightEasing = next?.easing;
    const isMidSegmentSplit =
      Boolean(next) &&
      next!.interpolation !== "step" &&
      !leftKeyframes.some((keyframe) => keyframe.timeMs === offsetMs) &&
      Boolean(prevPoint) &&
      prevPoint!.timeMs < offsetMs &&
      next!.timeMs > offsetMs;

    if (isMidSegmentSplit && next && prevPoint) {
      const span = next.timeMs - prevPoint.timeMs;
      const tSplit = (offsetMs - prevPoint.timeMs) / span;
      const divided = splitEasingAtTime(next.easing, tSplit);
      splitLeftEasing = divided.left.easing;
      splitRightEasing = divided.right.easing;
    }

    if (next && !leftKeyframes.some((keyframe) => keyframe.timeMs === offsetMs)) {
      leftKeyframes.push({
        id: createKeyframeId(),
        timeMs: offsetMs,
        properties: splitZ === undefined ? rightProperties : { ...rightProperties, z: splitZ },
        interpolation: next.interpolation,
        ...(splitLeftEasing ? { easing: splitLeftEasing } : {})
      });
    }

    const rightKeyframes = keyframes
      .filter((keyframe) => keyframe.timeMs > offsetMs)
      .map((keyframe, index) => {
        const nextEasing = index === 0 && isMidSegmentSplit ? splitRightEasing : keyframe.easing;
        const { easing: _oldEasing, ...rest } = keyframe;
        return {
          ...rest,
          id: createKeyframeId(),
          timeMs: roundKeyframeTime(keyframe.timeMs - offsetMs),
          // Sparse targets can depend on properties in frames before the split.
          properties: resolveKeyframeProperties(resource, clip, keyframe.id),
          ...(nextEasing ? { easing: nextEasing } : {})
        };
      });
    if (splitZ !== undefined && rightZ === undefined && !rightKeyframes.some((keyframe) => keyframe.timeMs === 0)) {
      rightKeyframes.unshift({
        id: createKeyframeId(),
        timeMs: 0,
        properties: { z: splitZ },
        interpolation: next?.interpolation ?? "linear",
        ...(splitRightEasing ? { easing: splitRightEasing } : {})
      });
    }

    return {
      leftKeyframes,
      rightKeyframes,
      rightProperties,
      rightBaseKeyframeTimeMs,
      rightZ
    };
  }

  return {
    leftKeyframes: [],
    rightKeyframes: [],
    rightProperties: getBaseKeyframeProperties({ ...resource, ...clip.overrides } as AnyDanmu),
    rightBaseKeyframeTimeMs,
    rightZ
  };
}
