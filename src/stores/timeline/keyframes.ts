import type { AnyDanmu } from "@/types/danmu";
import type {
  CameraTransformProperties,
  KeyframeInterpolation,
  PropertyKeyframeChannelId,
  TimelineCameraKeyframe,
  TimelineKeyframe,
  TimelineKeyframeProperties
} from "@/types/timeline";
import {
  createCameraKeyframeId,
  getCameraBaseKeyframeTimeMs,
  normalizeCameraKeyframes,
  pickCameraTransformProperties
} from "@/core/camera";
import {
  BASE_KEYFRAME_ID,
  clampKeyframeTime,
  createKeyframeId,
  getBaseKeyframeTimeMs,
  normalizeKeyframes,
  pickKeyframeProperties,
  roundKeyframeTime
} from "@/core/keyframes";
import {
  findAdjacentChannelKeyframe,
  getClipChannelKeyframes,
  moveClipChannelKeyframe,
  removeClipChannelKeyframe,
  snapshotChannelPropertiesAtTime
} from "@/core/keyframeChannels";
import { getKeyframeToleranceMs } from "@/core/timeline";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

export const createTimelineKeyframes = (ctx: TimelineStoreContext) => {
  const {
    fps,
    currentTime,
    canvasReferenceSize,
    selectedClipId,
    selectedKeyframeId,
    selectedKeyframeChannel,
    findClipLocation,
    setCurrentTime
  } = ctx;

  const addClipKeyframe = (
    clipId: string,
    keyframe: {
      id?: string;
      timeMs: number;
      properties: TimelineKeyframeProperties | CameraTransformProperties;
      interpolation?: KeyframeInterpolation;
      easing?: string;
    },
    options: { select?: boolean } = {}
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || location.track.locked) return null;

    if (location.clip.kind === "camera") {
      const baseTimeMs = getCameraBaseKeyframeTimeMs(location.clip);
      const nextTimeMs = roundKeyframeTime(keyframe.timeMs);

      if (nextTimeMs === baseTimeMs || (baseTimeMs === 0 && nextTimeMs <= 0)) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = BASE_KEYFRAME_ID;
        return null;
      }

      const nextKeyframe: TimelineCameraKeyframe = {
        ...keyframe,
        id: keyframe.id ?? createCameraKeyframeId(),
        timeMs: nextTimeMs,
        interpolation: keyframe.interpolation ?? "linear",
        properties: pickCameraTransformProperties(keyframe.properties as CameraTransformProperties)
      };

      if (!location.clip.keyframes) location.clip.keyframes = [];
      location.clip.keyframes.push(nextKeyframe);
      location.clip.keyframes = normalizeCameraKeyframes(location.clip.keyframes);

      if (options.select !== false) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = nextKeyframe.id;
      }
      return nextKeyframe;
    }

    const baseTimeMs = getBaseKeyframeTimeMs(location.clip);
    const nextTimeMs = roundKeyframeTime(keyframe.timeMs);

    if (nextTimeMs === baseTimeMs || (baseTimeMs === 0 && nextTimeMs <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      return null;
    }

    const nextKeyframe: TimelineKeyframe = {
      ...keyframe,
      id: keyframe.id ?? createKeyframeId(),
      timeMs: nextTimeMs,
      interpolation: keyframe.interpolation ?? "linear",
      properties: pickKeyframeProperties(keyframe.properties as TimelineKeyframeProperties)
    };

    if (!location.clip.keyframes) location.clip.keyframes = [];
    location.clip.keyframes.push(nextKeyframe);
    location.clip.keyframes = normalizeKeyframes(location.clip.keyframes);

    if (options.select !== false) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = nextKeyframe.id;
    }

    return nextKeyframe;
  };

  const upsertClipKeyframeAtTime = (
    clipId: string,
    timeMs: number,
    properties: TimelineKeyframeProperties | CameraTransformProperties,
    options: { select?: boolean; toleranceMs?: number } = {}
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || location.track.locked) return null;

    if (location.clip.kind === "camera") {
      const baseTimeMs = getCameraBaseKeyframeTimeMs(location.clip);
      const targetTime = roundKeyframeTime(timeMs);
      if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = BASE_KEYFRAME_ID;
        return null;
      }

      if (!location.clip.keyframes) location.clip.keyframes = [];

      const toleranceMs = options.toleranceMs ?? getKeyframeToleranceMs(fps.value);
      const existing = location.clip.keyframes.find((keyframe) => {
        const existingTime = roundKeyframeTime(keyframe.timeMs);
        return Math.abs(existingTime - targetTime) <= toleranceMs;
      });

      if (existing) {
        existing.timeMs = targetTime;
        existing.properties = pickCameraTransformProperties({
          ...existing.properties,
          ...(properties as CameraTransformProperties)
        });
        location.clip.keyframes = normalizeCameraKeyframes(location.clip.keyframes);

        if (options.select !== false) {
          selectedClipId.value = clipId;
          selectedKeyframeId.value = existing.id;
        }
        return existing;
      }

      return addClipKeyframe(
        clipId,
        {
          timeMs: targetTime,
          properties,
          interpolation: "linear"
        },
        options
      );
    }

    const baseTimeMs = getBaseKeyframeTimeMs(location.clip);
    const targetTime = roundKeyframeTime(timeMs);
    if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      return null;
    }

    if (!location.clip.keyframes) location.clip.keyframes = [];

    const toleranceMs = options.toleranceMs ?? getKeyframeToleranceMs(fps.value);
    const existing = location.clip.keyframes.find((keyframe) => {
      const existingTime = roundKeyframeTime(keyframe.timeMs);
      return Math.abs(existingTime - targetTime) <= toleranceMs;
    });

    if (existing) {
      existing.timeMs = targetTime;
      existing.properties = pickKeyframeProperties({
        ...existing.properties,
        ...(properties as TimelineKeyframeProperties)
      });
      location.clip.keyframes = normalizeKeyframes(location.clip.keyframes);

      if (options.select !== false) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = existing.id;
      }

      return existing;
    }

    return addClipKeyframe(
      clipId,
      {
        timeMs: targetTime,
        properties,
        interpolation: "linear"
      },
      options
    );
  };

  const updateClipKeyframe = (
    clipId: string,
    keyframeId: string,
    updates: {
      timeMs?: number;
      properties?: TimelineKeyframeProperties | CameraTransformProperties;
      interpolation?: KeyframeInterpolation;
      easing?: string;
    }
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || !location.clip.keyframes || keyframeId === BASE_KEYFRAME_ID) return;

    if (location.clip.kind === "camera") {
      const keyframe = location.clip.keyframes.find((item) => item.id === keyframeId);
      if (!keyframe) return;
      if (updates.timeMs !== undefined) {
        const baseTimeMs = getCameraBaseKeyframeTimeMs(location.clip);
        let nextTime = roundKeyframeTime(updates.timeMs);
        if (location.clip.startTime + nextTime < 0) {
          nextTime = roundKeyframeTime(-location.clip.startTime);
        }
        if (nextTime === baseTimeMs) {
          nextTime = location.clip.duration > 0 ? roundKeyframeTime(baseTimeMs + 1) : baseTimeMs;
        }
        keyframe.timeMs = nextTime;
      }
      if (updates.properties !== undefined) {
        keyframe.properties = pickCameraTransformProperties(updates.properties as CameraTransformProperties);
      }
      if (updates.interpolation !== undefined) {
        keyframe.interpolation = updates.interpolation;
      }
      if (updates.easing !== undefined) {
        keyframe.easing = updates.easing;
      }
      location.clip.keyframes = normalizeCameraKeyframes(location.clip.keyframes);
      return;
    }

    const keyframe = location.clip.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) return;

    if (updates.timeMs !== undefined) {
      const baseTimeMs = getBaseKeyframeTimeMs(location.clip);
      let nextTime = roundKeyframeTime(updates.timeMs);
      if (location.clip.startTime + nextTime < 0) {
        nextTime = roundKeyframeTime(-location.clip.startTime);
      }
      if (nextTime === baseTimeMs) {
        nextTime = location.clip.duration > 0 ? roundKeyframeTime(baseTimeMs + 1) : baseTimeMs;
      }
      keyframe.timeMs = nextTime;
    }
    if (updates.properties !== undefined) {
      keyframe.properties = pickKeyframeProperties(updates.properties as TimelineKeyframeProperties);
    }
    if (updates.interpolation !== undefined) {
      keyframe.interpolation = updates.interpolation;
    }
    if (updates.easing !== undefined) {
      keyframe.easing = updates.easing;
    }

    location.clip.keyframes = normalizeKeyframes(location.clip.keyframes);
  };

  const removeClipKeyframe = (clipId: string, keyframeId: string) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || !location.clip.keyframes || keyframeId === BASE_KEYFRAME_ID) return;

    const index = location.clip.keyframes.findIndex((item) => item.id === keyframeId);
    if (index === -1) return;

    location.clip.keyframes.splice(index, 1);
    if (selectedKeyframeId.value === keyframeId) {
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    }
  };

  /** 在单一属性通道中移动关键帧（多通道共存时自动拆分，不影响其他通道的关键帧）。 */
  const moveChannelKeyframe = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId,
    nextTimeMs: number
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || location.track.locked) return null;

    const toleranceMs = getKeyframeToleranceMs(fps.value);
    if (location.clip.kind === "camera") {
      const moved = moveClipChannelKeyframe(location.clip, keyframeId, channel, nextTimeMs, toleranceMs);
      if (!moved) return null;
      location.clip.keyframes = moved.keyframes;
      selectedClipId.value = clipId;
      selectedKeyframeId.value = moved.selectedKeyframeId;
      selectedKeyframeChannel.value = channel;
      return moved.selectedKeyframeId;
    }

    const moved = moveClipChannelKeyframe(location.clip, keyframeId, channel, nextTimeMs, toleranceMs);
    if (!moved) return null;
    location.clip.keyframes = moved.keyframes;
    selectedClipId.value = clipId;
    selectedKeyframeId.value = moved.selectedKeyframeId;
    selectedKeyframeChannel.value = channel;
    return moved.selectedKeyframeId;
  };

  /** 仅移除指定关键帧中单个通道的属性；其余通道仍保留原时刻与数值。 */
  const removeChannelKeyframe = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || location.track.locked) return false;

    if (location.clip.kind === "camera") {
      const removed = removeClipChannelKeyframe(location.clip, keyframeId, channel);
      if (!removed) return false;
      location.clip.keyframes = removed.keyframes;
      if (selectedKeyframeId.value === keyframeId && (removed.removedWholeKeyframe || selectedKeyframeChannel.value === channel)) {
        selectedKeyframeId.value = BASE_KEYFRAME_ID;
      }
      return true;
    }

    const removed = removeClipChannelKeyframe(location.clip, keyframeId, channel);
    if (!removed) return false;
    location.clip.keyframes = removed.keyframes;
    if (selectedKeyframeId.value === keyframeId && (removed.removedWholeKeyframe || selectedKeyframeChannel.value === channel)) {
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    }
    return true;
  };

  /** 在游标（或指定局部时刻）处为单个属性通道添加或移除关键帧（AE 菱形按钮语义）。 */
  const toggleChannelKeyframeAtTime = (
    clipId: string,
    channel: PropertyKeyframeChannelId,
    localTimeMs?: number,
    resourceOverride?: AnyDanmu
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || location.track.locked) return null;

    const clip = location.clip;
    const rawLocal = localTimeMs ?? currentTime.value - clip.startTime;
    const targetTime = clampKeyframeTime(rawLocal, clip.duration);
    const baseTimeMs = clip.kind === "camera" ? getCameraBaseKeyframeTimeMs(clip) : getBaseKeyframeTimeMs(clip);
    if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      selectedKeyframeChannel.value = channel;
      return { action: "base" as const };
    }

    const toleranceMs = getKeyframeToleranceMs(fps.value);
    const existing = getClipChannelKeyframes(clip, channel).find(
      (keyframe) => Math.abs(keyframe.timeMs - targetTime) <= toleranceMs
    );
    if (existing) {
      removeChannelKeyframe(clipId, existing.id, channel);
      selectedKeyframeChannel.value = channel;
      return { action: "removed" as const, keyframeId: existing.id };
    }

    const resource =
      clip.kind === "resource"
        ? (resourceOverride ?? useDanmuStore().danmus.find((item) => item.id === clip.resourceId))
        : undefined;
    const snapshot = snapshotChannelPropertiesAtTime(clip, channel, targetTime, {
      resource,
      reference: canvasReferenceSize.value ?? undefined
    });
    if (Object.keys(snapshot).length === 0) return null;

    const created = upsertClipKeyframeAtTime(clipId, targetTime, snapshot);
    if (!created) return null;
    selectedKeyframeChannel.value = channel;
    return { action: "added" as const, keyframe: created };
  };

  /** 在单个属性通道内跳转到上一帧或下一帧关键帧并同步选中。 */
  const seekAdjacentChannelKeyframe = (
    clipId: string,
    channel: PropertyKeyframeChannelId,
    direction: -1 | 1
  ): boolean => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group") return false;
    const clip = location.clip;
    const localTime = currentTime.value - clip.startTime;
    const found = findAdjacentChannelKeyframe(clip, channel, localTime, direction, getKeyframeToleranceMs(fps.value));
    if (!found) return false;

    setCurrentTime(Math.max(0, clip.startTime + found.timeMs));
    selectedClipId.value = clipId;
    selectedKeyframeId.value = found.id;
    selectedKeyframeChannel.value = channel;
    return true;
  };

  return {
    addClipKeyframe,
    upsertClipKeyframeAtTime,
    updateClipKeyframe,
    removeClipKeyframe,
    moveChannelKeyframe,
    removeChannelKeyframe,
    toggleChannelKeyframeAtTime,
    seekAdjacentChannelKeyframe
  };
};
