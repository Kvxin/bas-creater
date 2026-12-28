import type { AnyDanmu } from "@/types/danmu";
import type {
  TimelineCameraClip,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineResourceClip
} from "@/types/timeline";
import { splitCameraClipAnimation } from "@/core/camera";
import { sliceEffects } from "@/core/effects";
import { getStepsJumpTimesMs, isValidEasing, parseStepsEasing, splitEasingAtTime } from "@/core/easing";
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
import { createTimelineId } from "@/core/timelineGroups";

export function splitCameraClip(clip: TimelineCameraClip, offsetMs: number) {
  return splitCameraClipAnimation(clip, offsetMs);
}

export interface SplitTimelineClipParts {
  left: TimelineClip;
  right: TimelineClip;
}

/** 在不修改源片段的前提下预计算左右两半，供单片段和批量拆分共享。 */
export const splitTimelineClipParts = (
  clip: TimelineResourceClip | TimelineCameraClip,
  resource: AnyDanmu | undefined,
  offsetMs: number,
  reference?: KeyframeReferenceSize
): SplitTimelineClipParts => {
  const source = JSON.parse(JSON.stringify(clip)) as TimelineResourceClip | TimelineCameraClip;
  const splitOffset = roundKeyframeTime(offsetMs);
  const remainingMs = roundKeyframeTime(source.duration - splitOffset);
  if (source.kind === "camera") {
    const animation = splitCameraClip(source, splitOffset);
    const left: TimelineCameraClip = {
      ...source,
      duration: splitOffset,
      keyframes: animation.leftKeyframes
    };
    const right: TimelineCameraClip = {
      ...source,
      id: createTimelineId("clip"),
      startTime: roundKeyframeTime(source.startTime + splitOffset),
      duration: remainingMs,
      camera: animation.rightCamera,
      keyframes: animation.rightKeyframes
    };
    if (animation.rightBaseKeyframeTimeMs === undefined) delete right.baseKeyframeTimeMs;
    else right.baseKeyframeTimeMs = animation.rightBaseKeyframeTimeMs;
    return { left, right };
  }

  const animation = resource ? splitClipAnimation(source, resource, splitOffset, reference) : null;
  const left: TimelineResourceClip = {
    ...source,
    duration: splitOffset,
    ...(animation?.leftKeyframes ? { keyframes: animation.leftKeyframes } : {})
  };
  const right: TimelineResourceClip = {
    ...source,
    id: createTimelineId("clip"),
    startTime: roundKeyframeTime(source.startTime + splitOffset),
    duration: remainingMs,
    sourceInMs: resource ? source.sourceInMs : roundKeyframeTime((source.sourceInMs ?? 0) + splitOffset),
    overrides: animation ? { ...source.overrides, ...animation.rightProperties } : source.overrides,
    ...(animation?.rightKeyframes ? { keyframes: animation.rightKeyframes } : {})
  };
  if (animation?.rightBaseKeyframeTimeMs === undefined) delete right.baseKeyframeTimeMs;
  else right.baseKeyframeTimeMs = animation.rightBaseKeyframeTimeMs;
  if (animation?.rightZ !== undefined) right.z = animation.rightZ;
  if (source.effects?.length) {
    const leftEffects = sliceEffects(source.effects, 0, splitOffset);
    const rightEffects = sliceEffects(source.effects, splitOffset, remainingMs, true);
    if (leftEffects.length) left.effects = leftEffects;
    else delete left.effects;
    if (rightEffects.length) right.effects = rightEffects;
    else delete right.effects;
  }
  return { left, right };
};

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
    const hasAnimatedContent = keyframes.some((keyframe) => keyframe.properties.content !== undefined);
    const hasAnimatedText = keyframes.some((keyframe) => keyframe.properties.text !== undefined);
    const stripUnanimatedTextProps = (props: TimelineKeyframeProperties): TimelineKeyframeProperties => {
      if (hasAnimatedContent && hasAnimatedText) return props;
      const cleaned = { ...props };
      if (!hasAnimatedContent) delete cleaned.content;
      if (!hasAnimatedText) delete cleaned.text;
      return cleaned;
    };
    const { z: _z, ...rightProperties } = getEffectiveKeyframePropertiesAtTime(resource, clip, offsetMs, reference);
    const splitKeyframeProperties = stripUnanimatedTextProps(rightProperties);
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

    const midSegmentSteps = isMidSegmentSplit && next ? parseStepsEasing(next.easing) : null;

    if (isMidSegmentSplit && next && prevPoint && midSegmentSteps) {
      // steps(...) 无法用单条子贝塞尔曲线重归一化，按步长边界将左右两半展开为精确的离散 step 关键帧。
      const jumpTimes = getStepsJumpTimesMs(midSegmentSteps, prevPoint.timeMs, next.timeMs);
      for (const jt of jumpTimes) {
        if (jt > offsetMs || leftKeyframes.some((keyframe) => keyframe.timeMs === jt)) continue;
        const { z: _jz, ...rawJtProps } = getEffectiveKeyframePropertiesAtTime(resource, clip, jt, reference);
        const jtProps = stripUnanimatedTextProps(rawJtProps);
        const jtZ = hasDepth ? evaluateClipZAtTime(clip, jt) : undefined;
        leftKeyframes.push({
          id: createKeyframeId(),
          timeMs: jt,
          properties: jtZ === undefined ? jtProps : { ...jtProps, z: jtZ },
          interpolation: "step"
        });
      }
      if (!leftKeyframes.some((keyframe) => keyframe.timeMs === offsetMs)) {
        leftKeyframes.push({
          id: createKeyframeId(),
          timeMs: offsetMs,
          properties: splitZ === undefined ? splitKeyframeProperties : { ...splitKeyframeProperties, z: splitZ },
          interpolation: "step"
        });
      }

      const rightKeyframes: TimelineKeyframe[] = [];
      for (const jt of jumpTimes) {
        if (jt <= offsetMs || jt >= next.timeMs) continue;
        const { z: _jz, ...rawJtProps } = getEffectiveKeyframePropertiesAtTime(resource, clip, jt, reference);
        const jtProps = stripUnanimatedTextProps(rawJtProps);
        const jtZ = hasDepth ? evaluateClipZAtTime(clip, jt) : undefined;
        rightKeyframes.push({
          id: createKeyframeId(),
          timeMs: roundKeyframeTime(jt - offsetMs),
          properties: jtZ === undefined ? jtProps : { ...jtProps, z: jtZ },
          interpolation: "step"
        });
      }
      for (const [index, keyframe] of keyframes.filter((kf) => kf.timeMs > offsetMs).entries()) {
        const { easing: _oldEasing, ...rest } = keyframe;
        rightKeyframes.push({
          ...rest,
          id: createKeyframeId(),
          timeMs: roundKeyframeTime(keyframe.timeMs - offsetMs),
          properties: stripUnanimatedTextProps(resolveKeyframeProperties(resource, clip, keyframe.id)),
          interpolation: index === 0 ? "step" : keyframe.interpolation,
          ...(index > 0 && keyframe.easing ? { easing: keyframe.easing } : {})
        });
      }
      if (rightBaseKeyframeTimeMs !== undefined && !rightKeyframes.some((keyframe) => keyframe.timeMs === 0)) {
        rightKeyframes.unshift({
          id: createKeyframeId(),
          timeMs: 0,
          properties: splitZ === undefined ? splitKeyframeProperties : { ...splitKeyframeProperties, z: splitZ },
          interpolation: "step"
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
        properties: splitZ === undefined ? splitKeyframeProperties : { ...splitKeyframeProperties, z: splitZ },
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
          properties: stripUnanimatedTextProps(resolveKeyframeProperties(resource, clip, keyframe.id)),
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
