import type { AnyDanmu } from "@/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip } from "@/types/timeline";
import { splitCameraClipAnimation } from "@/core/camera";
import {
  createKeyframeId,
  evaluateClipZAtTime,
  getBaseKeyframeProperties,
  getBaseKeyframeTimeMs,
  getEffectiveKeyframePropertiesAtTime,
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

  if (keyframes.some(keyframe => keyframe.easing && keyframe.easing !== "linear")) {
    throw new Error("Cannot split a clip with unsupported keyframe easing");
  }
  const hasDepth = typeof clip.z === "number" || keyframes.some(keyframe => typeof keyframe.properties.z === "number");
  const splitZ = hasDepth ? evaluateClipZAtTime(clip, offsetMs) : undefined;
  // 基准关键帧仍落在右段时 clip.z 属于该基准时刻，分割点的深度改由右段 0 时刻关键帧承载。
  const rightZ = rightBaseKeyframeTimeMs === undefined ? splitZ : undefined;
  if (keyframes.length > 0) {
    const { z: _z, ...rightProperties } = getEffectiveKeyframePropertiesAtTime(resource, clip, offsetMs, reference);
    const leftKeyframes = keyframes.filter((keyframe) => keyframe.timeMs <= offsetMs);
    const next = keyframes.find((keyframe) => keyframe.timeMs > offsetMs);

    if (next && !leftKeyframes.some((keyframe) => keyframe.timeMs === offsetMs)) {
      leftKeyframes.push({
        id: createKeyframeId(),
        timeMs: offsetMs,
        properties: splitZ === undefined ? rightProperties : { ...rightProperties, z: splitZ },
        interpolation: next.interpolation,
        easing: next.easing
      });
    }

    const rightKeyframes = keyframes.filter((keyframe) => keyframe.timeMs > offsetMs).map((keyframe) => ({
      ...keyframe,
      id: createKeyframeId(),
      timeMs: roundKeyframeTime(keyframe.timeMs - offsetMs),
      // Sparse targets can depend on properties in frames before the split.
      properties: resolveKeyframeProperties(resource, clip, keyframe.id)
    }));
    if (splitZ !== undefined && rightZ === undefined && !rightKeyframes.some((keyframe) => keyframe.timeMs === 0)) {
      rightKeyframes.unshift({
        id: createKeyframeId(),
        timeMs: 0,
        properties: { z: splitZ },
        interpolation: next?.interpolation ?? "linear",
        easing: next?.easing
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
