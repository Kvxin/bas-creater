import type { AnyDanmu } from "@/types/danmu";
import type {
  CameraTransformProperties,
  KeyframeInterpolation,
  KeyframeSelectionKey,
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
  applyBatchClipChannelKeyframes,
  applyBatchKeyframesEasing,
  batchRemoveClipChannelKeyframes,
  canRepeatClipKeyframes,
  canReverseClipKeyframes,
  computeClipKeyframeBatchMovePlan,
  computeClipKeyframeStretchPlan,
  computeCrossClipKeyframeBatchMovePlan,
  computeCrossClipKeyframeStretchPlan,
  computeKeyframeNudgePlan,
  findAdjacentChannelKeyframe,
  getClipChannelKeyframes,
  getClipKeyframeAdapter,
  inspectRepeatClipKeyframes,
  isClipKeyframeable,
  isPropertyKeyframeChannel,
  keyframeHasChannel,
  moveClipChannelKeyframe,
  PROPERTY_KEYFRAME_CHANNEL_IDS,
  removeClipChannelKeyframe,
  repeatClipKeyframes,
  reverseClipKeyframes,
  snapshotChannelPropertiesAtTime,
  type BatchUpdateKeyframesEasingResult,
  type KeyframeChannelSelectionEntry,
  type KeyframeChannelTargetItem,
  type CrossClipKeyframeTargetItem,
  type KeyframeEasingPatch,
  type KeyframeRepeatInspection,
  type KeyframeRepeatMode
} from "@/core/keyframeChannels";
import {
  buildMarkerBeatKeyframes,
  computeQuantizeKeyframesToMarkers,
  type MarkerBeatKeyframeOptions,
  type MarkerBeatProperty
} from "@/core/markerChoreography";
import { getKeyframeToleranceMs } from "@/core/timeline";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

export const createTimelineKeyframes = (ctx: TimelineStoreContext) => {
  const {
    tracks,
    markers,
    fps,
    currentTime,
    canvasReferenceSize,
    selectedClipId,
    selectedClipIds,
    selectedKeyframeId,
    selectedKeyframeChannel,
    selectedKeyframeKeys,
    findClipLocation,
    isTrackLocked,
    isScopeLocked,
    setCurrentTime,
  setSelectedClip,
  setSelectedClips
  } = ctx;

  const syncSelectedKeyframes = (
    keys: ReadonlyArray<KeyframeSelectionKey>,
    primary?: KeyframeSelectionKey | null,
    options: { preserveChannel?: boolean } = {}
  ) => {
    const deduped: KeyframeSelectionKey[] = [];
    const seen = new Set<string>();
    for (const key of keys) {
      if (!key.clipId || !key.keyframeId || key.keyframeId === BASE_KEYFRAME_ID) continue;
      const token = `${key.clipId}::${key.keyframeId}::${key.channel}`;
      if (seen.has(token)) continue;
      seen.add(token);
      deduped.push({ clipId: key.clipId, keyframeId: key.keyframeId, channel: key.channel });
    }
    selectedKeyframeKeys.value = deduped;
    if (!deduped.length) return;
    const preservedChannel = selectedKeyframeChannel.value;
    const head =
      primary &&
      deduped.some(
        (item) =>
          item.clipId === primary.clipId &&
          item.keyframeId === primary.keyframeId &&
          item.channel === primary.channel
      )
        ? primary
        : deduped[deduped.length - 1]!;
    const clipIds = [...new Set(deduped.map((item) => item.clipId))];
    if (clipIds.length > 1 || selectedClipIds.value.length !== clipIds.length || clipIds.some((id) => !selectedClipIds.value.includes(id))) {
      setSelectedClips(clipIds, head.clipId);
      selectedKeyframeKeys.value = deduped;
    } else if (selectedClipId.value !== head.clipId) {
      setSelectedClip(head.clipId);
      selectedKeyframeKeys.value = deduped;
    }
    selectedKeyframeId.value = head.keyframeId;
    selectedKeyframeChannel.value = options.preserveChannel ? preservedChannel : head.channel;
  };

  const clearSelectedKeyframes = () => {
    selectedKeyframeKeys.value = [];
  };

  const setSelectedKeyframeKeys = (keys: ReadonlyArray<KeyframeSelectionKey>) => {
    if (keys.length === 0) {
      selectedKeyframeKeys.value = [];
      selectedKeyframeId.value = null;
      return;
    }
    syncSelectedKeyframes(keys, keys[keys.length - 1] ?? null);
  };

  const quantizeKeyframesToMarkers = (options: {
    clipId?: string | null;
    toleranceMs?: number;
    keyframeIds?: ReadonlySet<string>;
    markerFilter?: "all" | "beat" | "manual";
  } = {}): number => {
    const clipId = options.clipId ?? selectedClipId.value;
    if (!clipId) return 0;
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id) || isScopeLocked?.()) return 0;
    const selectedIds = options.keyframeIds ?? new Set(
      selectedKeyframeKeys.value.filter((entry) => entry.clipId === clipId).map((entry) => entry.keyframeId)
    );
    const plan = computeQuantizeKeyframesToMarkers(location.clip, markers.value, {
      toleranceMs: options.toleranceMs,
      keyframeIds: selectedIds.size > 0 ? selectedIds : undefined,
      markerFilter: options.markerFilter
    });
    let updatedCount = 0;
    for (const update of plan) {
      updateClipKeyframe(clipId, update.keyframeId, { timeMs: update.timeMs });
      updatedCount += 1;
    }
    return updatedCount;
  };

  const generateMarkerBeatKeyframes = (
    clipId: string,
    options: MarkerBeatKeyframeOptions
  ): number => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id) || isScopeLocked?.()) return 0;
    const property = options.property as MarkerBeatProperty;
    const channel: PropertyKeyframeChannelId =
      property === "scale" || property === "fov"
        ? "scale"
        : property === "opacity"
          ? "opacity"
          : property === "rotateX" || property === "rotateY" || property === "rotateZ"
            ? "rotation"
            : property === "content" || property === "text" || property === "fontSize" || property === "color"
              ? "style"
              : "position";
    const baseTime = location.clip.kind === "camera" ? getCameraBaseKeyframeTimeMs(location.clip) : getBaseKeyframeTimeMs(location.clip);
    const resource = location.clip.kind === "resource"
      ? useDanmuStore().danmus.find((item) => item.id === location.clip.resourceId)
      : undefined;
    const snapshot = snapshotChannelPropertiesAtTime(location.clip, channel, baseTime, {
      resource,
      reference: canvasReferenceSize.value ?? undefined
    });
    const generated = buildMarkerBeatKeyframes(location.clip, markers.value, {
      ...options,
      baseValue: options.baseValue ?? (snapshot as Partial<Record<MarkerBeatProperty, number | string>>)[property]
    });
    let updatedCount = 0;
    for (const keyframe of generated) {
      const created = upsertClipKeyframeAtTime(clipId, keyframe.timeMs, keyframe.properties, {
        select: false,
        interpolation: keyframe.interpolation,
        easing: keyframe.easing
      });
      if (created) updatedCount += 1;
    }
    return updatedCount;
  };

  const selectChannelKeyframe = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId
  ) => {
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip)) return;
    if (selectedClipId.value !== clipId || selectedClipIds.value.length !== 1) {
      setSelectedClip(clipId);
    }
    if (keyframeId === BASE_KEYFRAME_ID) {
      selectedKeyframeKeys.value = [];
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      selectedKeyframeChannel.value = channel;
      return;
    }
    syncSelectedKeyframes([{ clipId, keyframeId, channel }]);
  };

  const toggleKeyframeSelection = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId | null = null
  ) => {
    if (keyframeId === BASE_KEYFRAME_ID) return;
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip)) return;
    const adapter = getClipKeyframeAdapter(location.clip);
    if (!adapter) return;

    const resolveKeyframeChannels = (properties: object): PropertyKeyframeChannelId[] => {
      const matched = PROPERTY_KEYFRAME_CHANNEL_IDS.filter((ch) =>
        keyframeHasChannel(properties as TimelineKeyframeProperties | CameraTransformProperties, location.clip, ch)
      );
      if (matched.length > 0) return matched;
      return adapter.getSupportedChannels(location.clip).filter(isPropertyKeyframeChannel).slice(0, 1);
    };

    const targetKeyframe = adapter.getKeyframes(location.clip).find((kf) => kf.id === keyframeId);
    if (!targetKeyframe) return;
    if (channel !== null && !keyframeHasChannel(targetKeyframe.properties, location.clip, channel)) return;

    const sameClipSelection = selectedClipIds.value.includes(clipId);
    let baseKeys = sameClipSelection ? [...selectedKeyframeKeys.value] : [];

    if (
      sameClipSelection &&
      baseKeys.length === 0 &&
      selectedKeyframeId.value &&
      selectedKeyframeId.value !== BASE_KEYFRAME_ID
    ) {
      if (selectedKeyframeChannel.value && isPropertyKeyframeChannel(selectedKeyframeChannel.value)) {
        baseKeys = [
          {
            clipId,
            keyframeId: selectedKeyframeId.value,
            channel: selectedKeyframeChannel.value
          }
        ];
      } else if (channel === null) {
        const seedKf = adapter.getKeyframes(location.clip).find((kf) => kf.id === selectedKeyframeId.value);
        if (seedKf) {
          baseKeys = resolveKeyframeChannels(seedKf.properties).map((ch) => ({
            clipId,
            keyframeId: seedKf.id,
            channel: ch
          }));
        }
      }
    }

    if (!sameClipSelection) {
      setSelectedClips([clipId], clipId);
    }

    if (channel === null) {
      const isRowSelected = baseKeys.some(
        (item) => item.clipId === clipId && item.keyframeId === keyframeId
      );
      if (isRowSelected) {
        const next = baseKeys.filter(
          (item) => !(item.clipId === clipId && item.keyframeId === keyframeId)
        );
        if (next.length > 0) {
          syncSelectedKeyframes(next, next[next.length - 1]!, { preserveChannel: true });
        } else {
          selectedKeyframeKeys.value = [];
          selectedKeyframeId.value = null;
        }
        return;
      }
      const addedKeys: KeyframeSelectionKey[] = resolveKeyframeChannels(targetKeyframe.properties).map((ch) => ({
        clipId,
        keyframeId,
        channel: ch
      }));
      if (addedKeys.length === 0) return;
      syncSelectedKeyframes([...baseKeys, ...addedKeys], addedKeys[addedKeys.length - 1]!, {
        preserveChannel: true
      });
      return;
    }

    const existingIndex = baseKeys.findIndex(
      (item) => item.clipId === clipId && item.keyframeId === keyframeId && item.channel === channel
    );
    if (existingIndex !== -1) {
      const next = baseKeys.filter((_, idx) => idx !== existingIndex);
      if (next.length > 0) {
        syncSelectedKeyframes(next, next[next.length - 1]!);
      } else {
        selectedKeyframeKeys.value = [];
        selectedKeyframeId.value = null;
      }
      return;
    }

    const added: KeyframeSelectionKey = { clipId, keyframeId, channel };
    syncSelectedKeyframes([...baseKeys, added], added);
  };

  const syncSelectionAfterSingleWrite = (clipId: string, keyframeId: string, properties: object) => {
    const location = findClipLocation(clipId);
    const channel = selectedKeyframeChannel.value;
    if (
      location &&
      channel &&
      isPropertyKeyframeChannel(channel) &&
      keyframeHasChannel(properties as TimelineKeyframeProperties | CameraTransformProperties, location.clip, channel)
    ) {
      selectedKeyframeKeys.value = [{ clipId, keyframeId, channel }];
    } else {
      selectedKeyframeKeys.value = [];
    }
  };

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
    if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id)) return null;

    if (location.clip.kind === "camera") {
      const baseTimeMs = getCameraBaseKeyframeTimeMs(location.clip);
      const nextTimeMs = roundKeyframeTime(keyframe.timeMs);

      if (nextTimeMs === baseTimeMs || (baseTimeMs === 0 && nextTimeMs <= 0)) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = BASE_KEYFRAME_ID;
        selectedKeyframeKeys.value = [];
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
        syncSelectionAfterSingleWrite(clipId, nextKeyframe.id, nextKeyframe.properties);
      }
      return nextKeyframe;
    }

    const baseTimeMs = getBaseKeyframeTimeMs(location.clip);
    const nextTimeMs = roundKeyframeTime(keyframe.timeMs);

    if (nextTimeMs === baseTimeMs || (baseTimeMs === 0 && nextTimeMs <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      selectedKeyframeKeys.value = [];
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
      syncSelectionAfterSingleWrite(clipId, nextKeyframe.id, nextKeyframe.properties);
    }

    return nextKeyframe;
  };

  const upsertClipKeyframeAtTime = (
    clipId: string,
    timeMs: number,
    properties: TimelineKeyframeProperties | CameraTransformProperties,
    options: {
      select?: boolean;
      toleranceMs?: number;
      interpolation?: KeyframeInterpolation;
      easing?: string;
    } = {}
  ) => {
    const location = findClipLocation(clipId);
    if (!location || location.clip.kind === "group" || isTrackLocked(location.track.id)) return null;

    if (location.clip.kind === "camera") {
      const baseTimeMs = getCameraBaseKeyframeTimeMs(location.clip);
      const targetTime = roundKeyframeTime(timeMs);
      if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = BASE_KEYFRAME_ID;
        selectedKeyframeKeys.value = [];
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
        if (options.interpolation !== undefined) {
          existing.interpolation = options.interpolation;
        }
        if ("easing" in options) {
          if (!options.easing || options.easing === "linear") delete existing.easing;
          else existing.easing = options.easing;
        }
        location.clip.keyframes = normalizeCameraKeyframes(location.clip.keyframes);

        if (options.select !== false) {
          selectedClipId.value = clipId;
          selectedKeyframeId.value = existing.id;
          syncSelectionAfterSingleWrite(clipId, existing.id, existing.properties);
        }
        return existing;
      }

      return addClipKeyframe(
        clipId,
        {
          timeMs: targetTime,
          properties,
          interpolation: options.interpolation ?? "linear",
          ...(options.easing && options.easing !== "linear" ? { easing: options.easing } : {})
        },
        options
      );
    }

    const baseTimeMs = getBaseKeyframeTimeMs(location.clip);
    const targetTime = roundKeyframeTime(timeMs);
    if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      selectedKeyframeKeys.value = [];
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
      if (options.interpolation !== undefined) {
        existing.interpolation = options.interpolation;
      }
      if ("easing" in options) {
        if (!options.easing || options.easing === "linear") delete existing.easing;
        else existing.easing = options.easing;
      }
      location.clip.keyframes = normalizeKeyframes(location.clip.keyframes);

      if (options.select !== false) {
        selectedClipId.value = clipId;
        selectedKeyframeId.value = existing.id;
        syncSelectionAfterSingleWrite(clipId, existing.id, existing.properties);
      }

      return existing;
    }

    return addClipKeyframe(
      clipId,
      {
        timeMs: targetTime,
        properties,
        interpolation: options.interpolation ?? "linear",
        ...(options.easing && options.easing !== "linear" ? { easing: options.easing } : {})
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
    if (
      !location ||
      location.clip.kind === "group" ||
      isTrackLocked(location.track.id) ||
      !location.clip.keyframes ||
      keyframeId === BASE_KEYFRAME_ID
    )
      return;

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
      if ("easing" in updates) {
        if (!updates.easing || updates.easing === "linear") delete keyframe.easing;
        else keyframe.easing = updates.easing;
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
    if ("easing" in updates) {
      if (!updates.easing || updates.easing === "linear") delete keyframe.easing;
      else keyframe.easing = updates.easing;
    }

    location.clip.keyframes = normalizeKeyframes(location.clip.keyframes);
  };

  const removeClipKeyframe = (clipId: string, keyframeId: string) => {
    const location = findClipLocation(clipId);
    if (
      !location ||
      location.clip.kind === "group" ||
      isTrackLocked(location.track.id) ||
      !location.clip.keyframes ||
      keyframeId === BASE_KEYFRAME_ID
    )
      return;

    const index = location.clip.keyframes.findIndex((item) => item.id === keyframeId);
    if (index === -1) return;

    location.clip.keyframes.splice(index, 1);
    selectedKeyframeKeys.value = selectedKeyframeKeys.value.filter(
      (item) => !(item.clipId === clipId && item.keyframeId === keyframeId)
    );
    if (selectedKeyframeId.value === keyframeId) {
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    }
  };

  /** 在单一属性通道中移动关键帧（经抽象适配器统一处理资源/摄像机等所有可关键帧片段）。 */
  const moveChannelKeyframe = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId,
    nextTimeMs: number
  ) => {
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return null;

    const toleranceMs = getKeyframeToleranceMs(fps.value);
    const moved = moveClipChannelKeyframe(location.clip, keyframeId, channel, nextTimeMs, toleranceMs);
    if (!moved) return null;

    (location.clip as { keyframes?: unknown[] }).keyframes = moved.keyframes;
    syncSelectedKeyframes([{ clipId, keyframeId: moved.selectedKeyframeId, channel }]);
    return moved.selectedKeyframeId;
  };

  /** 仅移除指定关键帧中单个通道的属性；其余通道仍保留原时刻与数值。 */
  const removeChannelKeyframe = (
    clipId: string,
    keyframeId: string,
    channel: PropertyKeyframeChannelId
  ) => {
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return false;

    const removed = removeClipChannelKeyframe(location.clip, keyframeId, channel);
    if (!removed) return false;

    (location.clip as { keyframes?: unknown[] }).keyframes = removed.keyframes;
    selectedKeyframeKeys.value = selectedKeyframeKeys.value.filter(
      (item) =>
        !(
          item.clipId === clipId &&
          item.keyframeId === keyframeId &&
          (removed.removedWholeKeyframe || item.channel === channel)
        )
    );
    if (selectedKeyframeId.value === keyframeId && (removed.removedWholeKeyframe || selectedKeyframeChannel.value === channel)) {
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    }
    return true;
  };

  /** 在单次 Store 事务中按 clip+channel 分组应用批量平移或时间拉伸目标时刻。 */
  const applyBatchKeyframeTargets = (
    clipId: string,
    targets: ReadonlyArray<KeyframeChannelTargetItem>,
    toleranceMs = getKeyframeToleranceMs(fps.value)
  ): boolean => {
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return false;

    const moved = applyBatchClipChannelKeyframes(location.clip, targets, toleranceMs);
    if (!moved) return false;

    (location.clip as { keyframes?: unknown[] }).keyframes = moved.keyframes;
    const nextKeys: KeyframeSelectionKey[] = moved.selectedEntries.map((entry) => ({
      clipId,
      keyframeId: entry.keyframeId,
      channel: entry.channel
    }));
    syncSelectedKeyframes(nextKeys, nextKeys[nextKeys.length - 1] ?? null);
    return true;
  };

  const resolveBatchTargetEntries = (
    clipId?: string,
    entries?: ReadonlyArray<KeyframeChannelSelectionEntry>
  ): { clipId: string; entries: KeyframeChannelSelectionEntry[] } | null => {
    const targetClipId = clipId ?? selectedClipId.value ?? selectedKeyframeKeys.value[0]?.clipId;
    if (!targetClipId) return null;
    if (entries) {
      return entries.length ? { clipId: targetClipId, entries: [...entries] } : null;
    }
    const fromSelection = selectedKeyframeKeys.value
      .filter((item) => item.clipId === targetClipId && item.keyframeId !== BASE_KEYFRAME_ID)
      .map((item) => ({ keyframeId: item.keyframeId, channel: item.channel }));
    if (fromSelection.length > 0) {
      return { clipId: targetClipId, entries: fromSelection };
    }
    if (
      selectedKeyframeId.value &&
      selectedKeyframeId.value !== BASE_KEYFRAME_ID &&
      selectedKeyframeChannel.value &&
      isPropertyKeyframeChannel(selectedKeyframeChannel.value)
    ) {
      return {
        clipId: targetClipId,
        entries: [{ keyframeId: selectedKeyframeId.value, channel: selectedKeyframeChannel.value }]
      };
    }
    return null;
  };

  const resolveCrossBatchEntries = () => {
    const grouped = new Map<string, KeyframeChannelSelectionEntry[]>();
    for (const key of selectedKeyframeKeys.value) {
      if (key.keyframeId === BASE_KEYFRAME_ID) continue;
      const list = grouped.get(key.clipId) ?? [];
      list.push({ keyframeId: key.keyframeId, channel: key.channel });
      grouped.set(key.clipId, list);
    }
    return [...grouped.entries()]
      .map(([clipId, entries]) => ({ clipId, entries, location: findClipLocation(clipId) }))
      .filter((item) => item.location && isClipKeyframeable(item.location.clip));
  };

  const applyCrossBatchKeyframeTargets = (
    targets: ReadonlyArray<CrossClipKeyframeTargetItem>,
    toleranceMs = getKeyframeToleranceMs(fps.value)
  ): boolean => {
    const grouped = new Map<string, KeyframeChannelTargetItem[]>();
    for (const target of targets) {
      const list = grouped.get(target.clipId) ?? [];
      list.push({ keyframeId: target.keyframeId, channel: target.channel, sourceTimeMs: target.sourceTimeMs, targetTimeMs: target.targetTimeMs });
      grouped.set(target.clipId, list);
    }
    const results: Array<{ clipId: string; keyframes: unknown[]; selectedEntries: KeyframeChannelSelectionEntry[] }> = [];
    for (const [clipId, entries] of grouped) {
      const location = findClipLocation(clipId);
      if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) continue;
      const moved = applyBatchClipChannelKeyframes(location.clip, entries, toleranceMs);
      if (moved) results.push({ clipId, keyframes: moved.keyframes as unknown[], selectedEntries: moved.selectedEntries });
    }
    if (!results.length) return false;
    for (const result of results) {
      const clip = findClipLocation(result.clipId)?.clip;
      if (clip) (clip as { keyframes?: unknown[] }).keyframes = result.keyframes;
    }
    const nextKeys = results.flatMap((result) => result.selectedEntries.map((entry) => ({
      clipId: result.clipId,
      keyframeId: entry.keyframeId,
      channel: entry.channel
    })));
    syncSelectedKeyframes(nextKeys, nextKeys[nextKeys.length - 1] ?? null);
    return true;
  };

  /** 精确微调不吸附邻帧；锁定片段不参与计算共同左界。未指定通道的单帧移动其全部属性。 */
  const nudgeSelectedKeyframes = (deltaMs: number): boolean => {
    if (isScopeLocked?.()) return false;
    const groups = resolveCrossBatchEntries().flatMap(({ clipId, location, entries }) =>
      location && !isTrackLocked(location.track.id) ? [{ clipId, clip: location.clip, entries }] : []
    );
    if (!groups.length && !selectedKeyframeKeys.value.length) {
      const clipId = selectedClipId.value;
      const keyframeId = selectedKeyframeId.value;
      const location = clipId && findClipLocation(clipId);
      if (!location || !keyframeId || keyframeId === BASE_KEYFRAME_ID || isTrackLocked(location.track.id)) return false;
      const clip = location.clip;
      const frame = clip.keyframes?.find(item => item.id === keyframeId);
      if (!frame) return false;
      const channel = selectedKeyframeChannel.value;
      const channels = channel && isPropertyKeyframeChannel(channel) ? [channel]
        : PROPERTY_KEYFRAME_CHANNEL_IDS.filter(id => keyframeHasChannel(frame.properties, clip, id));
      groups.push({ clipId: clip.id, clip, entries: channels.map(channel => ({ keyframeId, channel })) });
    }
    const targets = computeKeyframeNudgePlan(groups, deltaMs);
    if (!targets.length) return false;
    return groups.length === 1 ? applyBatchKeyframeTargets(groups[0]!.clipId, targets, 0)
      : applyCrossBatchKeyframeTargets(targets, 0);
  };

  /** 批量平移当前片段多选关键帧（单次同步事务 -> 单步撤销）。 */
  const moveSelectedKeyframes = (
    deltaMs: number,
    options: { clipId?: string; entries?: ReadonlyArray<KeyframeChannelSelectionEntry> } = {}
  ): boolean => {
    if (!options.clipId && !options.entries && new Set(selectedKeyframeKeys.value.map((item) => item.clipId)).size > 1) {
      const groups = resolveCrossBatchEntries();
      const plan = computeCrossClipKeyframeBatchMovePlan(
        groups.map((item) => ({ clipId: item.clipId, clip: item.location!.clip, entries: item.entries })),
        deltaMs
      );
      return plan ? applyCrossBatchKeyframeTargets(plan.targets) : false;
    }
    const resolved = resolveBatchTargetEntries(options.clipId, options.entries);
    if (!resolved) return false;
    const location = findClipLocation(resolved.clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return false;

    const plan = computeClipKeyframeBatchMovePlan(location.clip, resolved.entries, deltaMs);
    if (!plan) return false;
    return applyBatchKeyframeTargets(resolved.clipId, plan.targets);
  };

  /** 对当前片段多选关键帧按边界锚点执行等比时间拉伸（单次同步事务 -> 单步撤销）。 */
  const stretchSelectedKeyframes = (
    side: "left" | "right",
    targetBoundaryTimeMs: number,
    options: { clipId?: string; entries?: ReadonlyArray<KeyframeChannelSelectionEntry> } = {}
  ): boolean => {
    if (!options.clipId && !options.entries && new Set(selectedKeyframeKeys.value.map((item) => item.clipId)).size > 1) {
      const groups = resolveCrossBatchEntries();
      const plan = computeCrossClipKeyframeStretchPlan(
        groups.map((item) => ({ clipId: item.clipId, clip: item.location!.clip, entries: item.entries })),
        side,
        targetBoundaryTimeMs
      );
      return plan ? applyCrossBatchKeyframeTargets(plan.targets) : false;
    }
    const resolved = resolveBatchTargetEntries(options.clipId, options.entries);
    if (!resolved) return false;
    const location = findClipLocation(resolved.clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return false;

    const plan = computeClipKeyframeStretchPlan(location.clip, resolved.entries, side, targetBoundaryTimeMs);
    if (!plan) return false;
    return applyBatchKeyframeTargets(resolved.clipId, plan.targets);
  };

  /** 批量删除当前片段多选非基态通道关键帧（按通道剥离，受轨道/父轨锁门控，单步撤销）。 */
  const removeSelectedKeyframes = (
    options: { clipId?: string; entries?: ReadonlyArray<KeyframeChannelSelectionEntry> } = {}
  ): boolean => {
    if (!options.clipId && !options.entries && new Set(selectedKeyframeKeys.value.map((item) => item.clipId)).size > 1) {
      const groups = resolveCrossBatchEntries();
      const removedGroups: Array<{ clipId: string; keyframes: unknown[] }> = [];
      for (const group of groups) {
        if (!group.location || isTrackLocked(group.location.track.id)) continue;
        const removed = batchRemoveClipChannelKeyframes(group.location.clip, group.entries);
        if (removed) removedGroups.push({ clipId: group.clipId, keyframes: removed.keyframes as unknown[] });
      }
      if (!removedGroups.length) return false;
      for (const group of removedGroups) {
        const clip = findClipLocation(group.clipId)?.clip;
        if (clip) (clip as { keyframes?: unknown[] }).keyframes = group.keyframes;
      }
      selectedKeyframeKeys.value = [];
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      return true;
    }
    const resolved = resolveBatchTargetEntries(options.clipId, options.entries);
    if (!resolved) return false;
    const location = findClipLocation(resolved.clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return false;

    const removed = batchRemoveClipChannelKeyframes(location.clip, resolved.entries);
    if (!removed) return false;

    (location.clip as { keyframes?: unknown[] }).keyframes = removed.keyframes;
    selectedKeyframeKeys.value = [];
    selectedKeyframeId.value = BASE_KEYFRAME_ID;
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
    const adapter = location ? getClipKeyframeAdapter(location.clip) : null;
    if (!location || !adapter || isTrackLocked(location.track.id)) return null;

    const clip = location.clip;
    const rawLocal = localTimeMs ?? currentTime.value - clip.startTime;
    const targetTime = clampKeyframeTime(rawLocal, clip.duration);
    const baseTimeMs = adapter.getBaseTimeMs(clip);
    if (targetTime === baseTimeMs || (baseTimeMs === 0 && targetTime <= 0)) {
      selectedClipId.value = clipId;
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      selectedKeyframeChannel.value = channel;
      selectedKeyframeKeys.value = [];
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

    selectedKeyframeChannel.value = channel;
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
    if (!location || !isClipKeyframeable(location.clip)) return false;
    const clip = location.clip;
    const localTime = currentTime.value - clip.startTime;
    const found = findAdjacentChannelKeyframe(clip, channel, localTime, direction, getKeyframeToleranceMs(fps.value));
    if (!found) return false;

    setCurrentTime(Math.max(0, clip.startTime + found.timeMs));
    selectedClipId.value = clipId;
    selectedKeyframeId.value = found.id;
    selectedKeyframeChannel.value = channel;
    selectedKeyframeKeys.value = found.id === BASE_KEYFRAME_ID ? [] : [{ clipId, keyframeId: found.id, channel }];
    return true;
  };

  const resolveReverseContext = (
    clipId?: string | null,
    options: {
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ) => {
    if (isScopeLocked?.()) return null;
    const targetClipId = clipId ?? selectedClipId.value ?? selectedKeyframeKeys.value[0]?.clipId;
    if (!targetClipId) return null;
    const location = findClipLocation(targetClipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) return null;

    const selectionEntries =
      options.entries ??
      selectedKeyframeKeys.value
        .filter((item) => item.clipId === targetClipId && item.keyframeId !== BASE_KEYFRAME_ID)
        .map((item) => ({ keyframeId: item.keyframeId, channel: item.channel }));

    const fallbackChannel =
      options.channel !== undefined
        ? options.channel
        : selectedKeyframeChannel.value && isPropertyKeyframeChannel(selectedKeyframeChannel.value)
          ? selectedKeyframeChannel.value
          : null;

    return {
      clipId: targetClipId,
      location,
      entries: selectionEntries,
      channel: fallbackChannel
    };
  };

  /** 判断当前选中（或指定）片段是否存在至少 2 个不同时刻的非基态关键帧且所属轨道未锁定，可供时间反转。 */
  const canReverseKeyframes = (
    clipId?: string | null,
    options: {
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): boolean => {
    const resolved = resolveReverseContext(clipId, options);
    if (!resolved) return false;
    return canReverseClipKeyframes(resolved.location.clip, {
      entries: resolved.entries,
      channel: resolved.channel
    });
  };

  /** 执行关键帧时间反转并返回详细冲突状态（单次同步写回 -> 单步撤销）。 */
  const reverseKeyframesWithDetail = (
    options: {
      clipId?: string;
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): { reversed: boolean; conflict: boolean } => {
    const resolved = resolveReverseContext(options.clipId, options);
    if (!resolved) return { reversed: false, conflict: false };

    const clip = resolved.location.clip;
    const resource =
      clip.kind === "resource"
        ? useDanmuStore().danmus.find((item) => item.id === clip.resourceId)
        : undefined;
    if (clip.kind === "resource" && !resource) {
      return { reversed: false, conflict: false };
    }

    const result = reverseClipKeyframes(clip, {
      entries: resolved.entries,
      channel: resolved.channel,
      toleranceMs: getKeyframeToleranceMs(fps.value),
      resource,
      reference: canvasReferenceSize.value ?? undefined
    });
    if (!result.ok) {
      return {
        reversed: false,
        conflict: result.reason === "easing-conflict"
      };
    }

    (clip as { keyframes?: unknown[] }).keyframes = result.keyframes;
    const nextKeys: KeyframeSelectionKey[] = result.selectedEntries.map((entry) => ({
      clipId: resolved.clipId,
      keyframeId: entry.keyframeId,
      channel: entry.channel
    }));
    syncSelectedKeyframes(nextKeys, nextKeys[nextKeys.length - 1] ?? null);
    return { reversed: true, conflict: false };
  };

  /** 反转当前片段多选（或当前通道/整片段）非基态关键帧序列（单步撤销）。 */
  const reverseSelectedKeyframes = (
    options: {
      clipId?: string;
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): boolean => reverseKeyframesWithDetail(options).reversed;

  /** 批量更新所选关键帧的插值模式与缓动曲线（单次同步写回 -> 单步撤销，保留选区）。 */
  const batchUpdateKeyframesEasing = (
    keys: ReadonlyArray<KeyframeSelectionKey>,
    patch: KeyframeEasingPatch
  ): BatchUpdateKeyframesEasingResult =>
    applyBatchKeyframesEasing(tracks.value, keys, patch, {
      scopeLocked: isScopeLocked?.() ?? false
    });

  /** 探测指定片段在当前选中/通道上下文下的关键帧周期重复信息。 */
  const inspectRepeatKeyframes = (
    clipId?: string | null,
    options: {
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): KeyframeRepeatInspection | null => {
    const resolved = resolveReverseContext(clipId, options);
    if (!resolved) return null;
    return inspectRepeatClipKeyframes(resolved.location.clip, {
      entries: resolved.entries,
      channel: resolved.channel
    });
  };

  /** 判断当前选中（或指定）片段是否可执行关键帧周期重复展开（且所属轨道未锁定）。 */
  const canRepeatKeyframes = (
    clipId?: string | null,
    options: {
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
      fillToEnd?: boolean;
    } = {}
  ): boolean => {
    const resolved = resolveReverseContext(clipId, options);
    if (!resolved) return false;
    return canRepeatClipKeyframes(resolved.location.clip, {
      entries: resolved.entries,
      channel: resolved.channel,
      fillToEnd: options.fillToEnd
    });
  };

  /** 执行关键帧周期重复展开并返回详细状态（单次同步写回 -> 单步撤销）。 */
  const repeatKeyframesWithDetail = (
    options: {
      clipId?: string;
      mode?: KeyframeRepeatMode;
      count?: number;
      fillToEnd?: boolean;
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): {
    repeated: boolean;
    conflict: boolean;
    reason?: "insufficient-keyframes" | "insufficient-remaining-duration" | "easing-conflict";
    appliedCount?: number;
  } => {
    const resolved = resolveReverseContext(options.clipId, options);
    if (!resolved) return { repeated: false, conflict: false };

    const clip = resolved.location.clip;
    const resource =
      clip.kind === "resource"
        ? useDanmuStore().danmus.find((item) => item.id === clip.resourceId)
        : undefined;
    if (clip.kind === "resource" && !resource) {
      return { repeated: false, conflict: false };
    }

    const result = repeatClipKeyframes(clip, {
      mode: options.mode,
      count: options.count,
      fillToEnd: options.fillToEnd,
      entries: resolved.entries,
      channel: resolved.channel,
      toleranceMs: getKeyframeToleranceMs(fps.value),
      resource,
      reference: canvasReferenceSize.value ?? undefined
    });
    if (!result.ok) {
      return {
        repeated: false,
        conflict: result.reason === "easing-conflict",
        reason: result.reason
      };
    }

    (clip as { keyframes?: unknown[] }).keyframes = result.keyframes;
    const nextKeys: KeyframeSelectionKey[] = result.selectedEntries.map((entry) => ({
      clipId: resolved.clipId,
      keyframeId: entry.keyframeId,
      channel: entry.channel
    }));
    syncSelectedKeyframes(nextKeys, nextKeys[nextKeys.length - 1] ?? null);
    return {
      repeated: true,
      conflict: false,
      appliedCount: result.appliedCount
    };
  };

  /** 对当前片段关键帧执行周期重复展开（单步撤销）。 */
  const repeatSelectedKeyframes = (
    options: {
      clipId?: string;
      mode?: KeyframeRepeatMode;
      count?: number;
      fillToEnd?: boolean;
      entries?: ReadonlyArray<KeyframeChannelSelectionEntry>;
      channel?: PropertyKeyframeChannelId | null;
    } = {}
  ): boolean => repeatKeyframesWithDetail(options).repeated;

  return {
    selectChannelKeyframe,
    toggleKeyframeSelection,
    clearSelectedKeyframes,
    setSelectedKeyframeKeys,
    addClipKeyframe,
    upsertClipKeyframeAtTime,
    updateClipKeyframe,
    removeClipKeyframe,
    moveChannelKeyframe,
    removeChannelKeyframe,
    applyBatchKeyframeTargets,
    nudgeSelectedKeyframes,
    moveSelectedKeyframes,
    stretchSelectedKeyframes,
    removeSelectedKeyframes,
    canReverseKeyframes,
    reverseKeyframesWithDetail,
    reverseSelectedKeyframes,
    batchUpdateKeyframesEasing,
    inspectRepeatKeyframes,
    canRepeatKeyframes,
    repeatKeyframesWithDetail,
    repeatSelectedKeyframes,
    quantizeKeyframesToMarkers,
    generateMarkerBeatKeyframes,
    toggleChannelKeyframeAtTime,
    seekAdjacentChannelKeyframe
  };
};
