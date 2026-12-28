import { computed, ref } from "vue";
import type {
  CameraTransformProperties,
  KeyframeInterpolation,
  TimelineCameraKeyframe,
  TimelineClip,
  TimelineKeyframe,
  TimelineKeyframeProperties,
  TimelineTrack,
  TimelineTrackType
} from "@/types/timeline";
import type { AnyDanmu, DanmuType } from "@/types/danmu";
import type { EffectInstance } from "@/types/effects";
import { BASE_KEYFRAME_ID } from "@/core/keyframes";
import {
  batchRemoveClipChannelKeyframes,
  extractClipKeyframeClipboardEntries,
  isClipKeyframeable,
  isPropertyKeyframeChannel,
  pasteClipKeyframeClipboardEntries,
  type KeyframeChannelSelectionEntry,
  type KeyframeClipboardEntry
} from "@/core/keyframeChannels";
import { getFrameDurationMs, getKeyframeToleranceMs, roundTimelineMs } from "@/core/timeline";
import {
  applyTrackType,
  applyClipUpdates,
  cloneClipsWithRemap,
  findTrackLocation,
  isTrackEmpty,
  type TimelineClipLocation
} from "@/core/timelineTracks";
import { filterCompatibleBatchOverrides, SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE } from "@/core/batchClipProperties";
import { resolveDanmuDefaults } from "@/core/danmuDefaults";
import { createTimelineId } from "@/core/timelineGroups";
import { validatePatch, sliceEffects, MAX_CLIP_EFFECTS } from "@/core/effects";
import { findEffectTimingConflict } from "@/core/compiler";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

export interface ClipboardClipEntry {
  clipData: TimelineClip;
  /** 原始轨道类型（复制时记录，粘贴时用于类型兼容性检查） */
  trackType: TimelineTrackType | undefined;
  /** 相对当前剪贴板批次最早起点的毫秒偏移 */
  relativeStartMs: number;
  /** 相对当前剪贴板批次最靠上普通轨道的索引偏移 */
  relativeTrackOffset: number;
  /** 原所属轨道 ID */
  sourceTrackId: string;
}

export interface ClipboardKeyframeData {
  sourceKind: "resource" | "camera";
  /** 首帧属性快照（向后兼容单关键帧读取方） */
  properties: TimelineKeyframeProperties | CameraTransformProperties;
  interpolation: KeyframeInterpolation;
  easing?: string;
  /** 按相对时间升序排列的批量关键帧条目（首项 relativeTimeMs === 0） */
  entries: KeyframeClipboardEntry[];
}

export type TimelineClipboardKind = "clips" | "keyframe" | null;

export type AttributePasteOptions = {
  transform?: boolean;
  style?: boolean;
  keyframes?: boolean;
  effects?: boolean;
};

export interface ClipboardAttributeData {
  sourceKind: "resource" | "camera";
  sourceType?: DanmuType;
  transform: Record<string, unknown>;
  style: Record<string, unknown>;
  baseKeyframeTimeMs?: number;
  keyframes: TimelineKeyframe[] | TimelineCameraKeyframe[];
  effects: EffectInstance[];
  camera?: CameraTransformProperties;
}

export const createTimelineClipboard = (ctx: TimelineStoreContext) => {
  const {
    tracks,
    activeGroupPath,
    fps,
    currentTime,
    canvasReferenceSize,
    selectedClipIds,
    selectedClipId,
    selectedTrackId,
    selectedKeyframeId,
    selectedKeyframeChannel,
    selectedKeyframeKeys,
    findClipLocation,
    isTrackLocked,
    recalculateDuration,
    setSelectedClip,
    setSelectedClips,
    addTrack,
    removeClip,
    removeClipKeyframe,
    resolveClipTargetTrack
  } = ctx;

  // ============================================================
  // 剪贴板系统（多选片段 & 关键帧跨时刻复用）
  // ============================================================

  const clipboardClips = ref<ClipboardClipEntry[]>([]);
  const clipboardKeyframe = ref<ClipboardKeyframeData | null>(null);
  const clipboardAttributes = ref<ClipboardAttributeData | null>(null);
  const attributePasteRequest = ref(0);
  const clipboardKind = ref<TimelineClipboardKind | "attributes">(null);

  /** 向后兼容单片段视图（始终指向剪贴板首项）。 */
  const clipboardClip = computed(() => {
    const first = clipboardClips.value[0];
    return first ? { clipData: first.clipData, trackType: first.trackType } : null;
  });

  const hasClipboardClip = () => clipboardClips.value.length > 0;
  const hasClipboardKeyframe = () => clipboardKeyframe.value !== null;
  const hasAttributeClipboard = () => clipboardAttributes.value !== null;
  const requestAttributePaste = () => {
    if (clipboardAttributes.value) attributePasteRequest.value += 1;
  };

  const copyClipAttributes = (clipId: string): boolean => {
    const location = findClipLocation(clipId);
    if (
      !location ||
      location.clip.kind === "group" ||
      (location.clip.kind === "resource" && location.track.type === "audio")
    ) {
      return false;
    }
    if (location.clip.kind === "camera") {
      clipboardAttributes.value = {
        sourceKind: "camera",
        transform: {},
        style: {},
        camera: JSON.parse(JSON.stringify(location.clip.camera)) as CameraTransformProperties,
        baseKeyframeTimeMs: location.clip.baseKeyframeTimeMs,
        keyframes: JSON.parse(JSON.stringify(location.clip.keyframes ?? [])) as TimelineCameraKeyframe[],
        effects: []
      };
    } else {
      const resource = useDanmuStore().danmus.find((item) => item.id === location.clip.resourceId);
      if (!resource) return false;
      const effective = resolveDanmuDefaults({ ...resource, ...(location.clip.overrides ?? {}) } as AnyDanmu);
      const transformKeys = new Set(["x", "y", "zIndex", "scale", "anchorX", "anchorY", "rotateX", "rotateY", "rotateZ", "opacity"]);
      const allKeys = SYNCABLE_STYLE_TRANSFORM_FIELDS_BY_TYPE[resource.type];
      const transform = Object.fromEntries(
        allKeys.filter((key) => transformKeys.has(key) && key in effective).map((key) => [key, effective[key as keyof AnyDanmu]])
      );
      if (location.clip.z !== undefined) transform.z = location.clip.z;
      const style = Object.fromEntries(
        allKeys.filter((key) => !transformKeys.has(key) && key in effective).map((key) => [key, effective[key as keyof AnyDanmu]])
      );
      const keyframes = (location.clip.keyframes ?? []).map((keyframe) => ({
        ...keyframe,
        properties: Object.fromEntries(
          Object.entries(filterCompatibleBatchOverrides(resource.type, keyframe.properties as Record<string, unknown>))
            .filter(([key]) => !["content", "text", "d", "viewBox", "target"].includes(key))
        )
      })) as TimelineKeyframe[];
      clipboardAttributes.value = {
        sourceKind: "resource",
        sourceType: resource.type,
        transform,
        style,
        baseKeyframeTimeMs: location.clip.baseKeyframeTimeMs,
        keyframes,
        effects: JSON.parse(JSON.stringify(location.clip.effects ?? [])) as EffectInstance[]
      };
    }
    clipboardKind.value = "attributes";
    return true;
  };

  const pasteClipAttributes = (
    targetIds: readonly string[] = selectedClipIds.value,
    options: AttributePasteOptions = { transform: true, style: true, keyframes: true, effects: true }
  ) => {
    const payload = clipboardAttributes.value;
    if (!payload) return { updated: 0, locked: 0, skipped: 0 };
    let updated = 0;
    let locked = 0;
    let skipped = 0;
    for (const clipId of new Set(targetIds)) {
      const location = findClipLocation(clipId);
      if (!location || location.clip.kind === "group" || (location.clip.kind === "resource" && location.track.type === "audio")) {
        skipped += 1;
        continue;
      }
      if (location.track.locked || location.parentTrack?.locked || isTrackLocked(location.track.id)) {
        locked += 1;
        continue;
      }
      if (payload.sourceKind !== location.clip.kind) {
        skipped += 1;
        continue;
      }
      if (location.clip.kind === "camera") {
        let changed = false;
        if (options.transform && payload.camera) {
          location.clip.camera = { ...payload.camera };
          changed = true;
        }
        if (options.keyframes) {
          if (payload.baseKeyframeTimeMs === undefined) delete location.clip.baseKeyframeTimeMs;
          else location.clip.baseKeyframeTimeMs = payload.baseKeyframeTimeMs;
          location.clip.keyframes = JSON.parse(JSON.stringify(payload.keyframes)).map((keyframe: TimelineCameraKeyframe) => ({ ...keyframe, id: createTimelineId("ckf") }));
          changed = true;
        }
        if (changed) updated += 1;
        continue;
      }
      const resource = useDanmuStore().danmus.find((item) => item.id === location.clip.resourceId);
      if (!resource) {
        skipped += 1;
        continue;
      }
      const nextOverrides = { ...(location.clip.overrides ?? {}) } as Record<string, unknown>;
      let changed = false;
      if (options.transform) Object.assign(nextOverrides, filterCompatibleBatchOverrides(resource.type, payload.transform));
      if (options.style) Object.assign(nextOverrides, filterCompatibleBatchOverrides(resource.type, payload.style));
      const nextClip = location.clip;
      if (Object.keys(nextOverrides).length && (options.transform || options.style)) {
        const filtered = filterCompatibleBatchOverrides(resource.type, nextOverrides);
        applyClipUpdates(nextClip, { overrides: filtered as Partial<AnyDanmu> });
        changed = true;
        if (options.transform && typeof payload.transform.z === "number") nextClip.z = payload.transform.z;
      }
      if (options.keyframes) {
        if (payload.baseKeyframeTimeMs === undefined) delete nextClip.baseKeyframeTimeMs;
        else nextClip.baseKeyframeTimeMs = payload.baseKeyframeTimeMs;
        nextClip.keyframes = (JSON.parse(JSON.stringify(payload.keyframes)) as TimelineKeyframe[]).map((keyframe) => ({
          ...keyframe,
          id: createTimelineId("kf"),
          properties: Object.fromEntries(
            Object.entries(filterCompatibleBatchOverrides(resource.type, keyframe.properties as Record<string, unknown>))
              .filter(([key]) => !["content", "text", "d", "viewBox", "target"].includes(key))
          )
        }));
        changed = true;
      }
      if (options.effects) {
        const copied = payload.effects.flatMap((effect) => {
          try {
            validatePatch(effect.patch, resource.type);
            return [{ ...effect, id: createTimelineId("fx") }];
          } catch {
            return [];
          }
        });
        if (copied.length > MAX_CLIP_EFFECTS) {
          skipped += 1;
        } else {
          const nextEffects = sliceEffects(copied, 0, nextClip.duration);
          const effectiveResource = {
            ...resource,
            ...(nextClip.overrides ?? {}),
            id: resource.id,
            type: resource.type
          } as AnyDanmu;
          const conflict = findEffectTimingConflict({ ...nextClip, effects: nextEffects }, effectiveResource);
          if (conflict) {
            skipped += 1;
          } else {
            nextClip.effects = nextEffects;
            if (nextClip.effects.length === 0) delete nextClip.effects;
            changed = true;
          }
        }
      }
      if (changed) updated += 1;
    }
    recalculateDuration();
    return { updated, locked, skipped };
  };

  const getOrdinaryTrackIndex = (location: TimelineClipLocation): number => {
    const ownerId = location.parentTrack?.id ?? location.track.id;
    const index = tracks.value.findIndex((track) => track.id === ownerId);
    return index >= 0 ? index : 0;
  };

  const resolveClipEntries = (clipIds: readonly string[], options: { unlockedOnly?: boolean } = {}) => {
    const seen = new Set<string>();
    const resolved: Array<{ location: TimelineClipLocation; trackIndex: number }> = [];
    for (const id of clipIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const location = findClipLocation(id);
      if (!location) continue;
      if (options.unlockedOnly && (location.track.locked || location.parentTrack?.locked)) continue;
      resolved.push({ location, trackIndex: getOrdinaryTrackIndex(location) });
    }
    resolved.sort((a, b) => a.trackIndex - b.trackIndex || a.location.clip.startTime - b.location.clip.startTime);
    return resolved;
  };

  const buildSnapshotEntries = (
    resolved: ReadonlyArray<{ location: TimelineClipLocation; trackIndex: number }>
  ): ClipboardClipEntry[] => {
    if (!resolved.length) return [];
    const minStartMs = Math.min(...resolved.map((item) => item.location.clip.startTime));
    const minTrackIndex = Math.min(...resolved.map((item) => item.trackIndex));
    return resolved.map(({ location, trackIndex }) => {
      const { clip, track } = location;
      const trackType: TimelineTrackType | undefined =
        clip.kind === "group" || clip.kind === "camera" ? "danmu" : track.type;
      return {
        clipData: JSON.parse(JSON.stringify(clip)) as TimelineClip,
        trackType,
        relativeStartMs: roundTimelineMs(Math.max(0, clip.startTime - minStartMs)),
        relativeTrackOffset: Math.max(0, trackIndex - minTrackIndex),
        sourceTrackId: location.parentTrack?.id ?? track.id
      };
    });
  };

  /** 复制单选或多选片段到剪贴板，保留相对时间偏移与轨道相对层级。 */
  const copyClipsToClipboard = (clipIds?: string[]): boolean => {
    const ids = clipIds ?? selectedClipIds.value;
    const resolved = resolveClipEntries(ids);
    if (!resolved.length) return false;
    clipboardClips.value = buildSnapshotEntries(resolved);
    clipboardKind.value = "clips";
    return true;
  };

  /** 兼容单片段入口（供右键菜单或旧调用方使用）。 */
  const copyClipToClipboard = (clip: TimelineClip) => {
    if (copyClipsToClipboard([clip.id])) return;
    clipboardClips.value = [
      {
        clipData: JSON.parse(JSON.stringify(clip)) as TimelineClip,
        trackType: clip.kind === "group" || clip.kind === "camera" ? "danmu" : undefined,
        relativeStartMs: 0,
        relativeTrackOffset: 0,
        sourceTrackId: clip.trackId
      }
    ];
    clipboardKind.value = "clips";
  };

  /** 判断指定片段（或其所在多选集）是否允许执行剪切。 */
  const canCutClip = (clipId?: string | null): boolean => {
    if (!clipId) return resolveClipEntries(selectedClipIds.value, { unlockedOnly: true }).length > 0;
    const targetIds = selectedClipIds.value.includes(clipId) ? selectedClipIds.value : [clipId];
    return resolveClipEntries(targetIds, { unlockedOnly: true }).length > 0;
  };

  /** 剪切未锁定轨道上的选中片段（先快照入剪贴板再删除，单步同步提交）。 */
  const cutClips = (clipIds?: string[]): boolean => {
    const ids = clipIds ?? selectedClipIds.value;
    const resolved = resolveClipEntries(ids, { unlockedOnly: true });
    if (!resolved.length) return false;
    clipboardClips.value = buildSnapshotEntries(resolved);
    clipboardKind.value = "clips";
    for (const { location } of resolved) {
      removeClip(location.clip.id);
    }
    return true;
  };

  const isTrackCompatibleWithEntry = (track: TimelineTrack, entry: ClipboardClipEntry): boolean => {
    if (track.locked) return false;
    if (entry.clipData.kind === "camera") {
      return track.type !== "audio";
    }
    if (!isTrackEmpty(track) && track.type && entry.trackType && track.type !== entry.trackType) {
      return false;
    }
    return true;
  };

  const resolveAnchorTrackIndex = (explicitTrackId?: string | null): number | null => {
    if (explicitTrackId) {
      const loc = findTrackLocation(tracks.value, explicitTrackId);
      if (!loc || loc.track.locked || loc.parentTrack?.locked) return null;
      const ownerId = loc.parentTrack?.id ?? loc.track.id;
      const idx = tracks.value.findIndex((track) => track.id === ownerId);
      return idx >= 0 ? idx : null;
    }

    const candidates: Array<string | null | undefined> = [
      selectedClipId.value ? findClipLocation(selectedClipId.value)?.track.id : null,
      selectedTrackId.value,
      clipboardClips.value[0]?.sourceTrackId,
      tracks.value[0]?.id
    ];

    for (const candidateId of candidates) {
      if (!candidateId) continue;
      const loc = findTrackLocation(tracks.value, candidateId);
      if (!loc) continue;
      // 若用户当前明确选中某条锁定轨道/片段，粘贴直接被轨道锁拦住，不越权改贴到其他轨道。
      if (loc.track.locked || loc.parentTrack?.locked) return null;
      const ownerId = loc.parentTrack?.id ?? loc.track.id;
      const idx = tracks.value.findIndex((track) => track.id === ownerId);
      if (idx >= 0) return idx;
    }

    const createdId = addTrack();
    if (!createdId) return null;
    const idx = tracks.value.findIndex((track) => track.id === createdId);
    return idx >= 0 ? idx : null;
  };

  /**
   * 批量粘贴剪贴板中的单选或多选片段到播放头或指定位置，保持相对偏移并跨片段重映射父子/摄像机目标。
   */
  const pasteClipsFromClipboard = (
    options: { trackId?: string | null; startTime?: number; strictTargetTrack?: boolean } = {}
  ): TimelineClip[] => {
    const entries = clipboardClips.value;
    if (!entries.length) return [];

    const validEntries = activeGroupPath.value.length
      ? entries.filter((entry) => entry.trackType !== "audio")
      : entries;
    if (!validEntries.length) return [];

    const baseStartTime = roundTimelineMs(Math.max(0, options.startTime ?? currentTime.value));

    // 显式指定目标轨道且仅单条片段时，严格校验该轨道（保持历史 pasteClipFromClipboard 行为一致）。
    if (options.trackId && (options.strictTargetTrack || validEntries.length === 1)) {
      const entry = validEntries[0]!;
      const targetStart = roundTimelineMs(baseStartTime + entry.relativeStartMs);
      const track = resolveClipTargetTrack(entry.clipData, options.trackId, targetStart);
      if (!track || track.locked || isTrackLocked(track.id)) return [];
      if (
        entry.clipData.kind !== "camera" &&
        !isTrackEmpty(track) &&
        track.type &&
        entry.trackType &&
        track.type !== entry.trackType
      ) {
        return [];
      }
      const [newClip] = cloneClipsWithRemap([{ clip: entry.clipData, trackId: track.id }]);
      if (!newClip) return [];
      newClip.startTime = targetStart;
      if ((!track.type || isTrackEmpty(track)) && entry.trackType) {
        applyTrackType(track, entry.trackType);
      }
      track.clips.push(newClip);
      track.clips.sort((a, b) => a.startTime - b.startTime);
      recalculateDuration();
      setSelectedClip(newClip.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      return [newClip];
    }

    const anchorIndex = resolveAnchorTrackIndex(options.trackId);
    if (anchorIndex === null) return [];

    // 预检所有涉及的既有目标轨道是否被锁定，避免半成功污染时间轴。
    for (const entry of validEntries) {
      const desired = tracks.value[anchorIndex + entry.relativeTrackOffset];
      if (desired?.locked) return [];
    }

    const planned: Array<{ entry: ClipboardClipEntry; targetTrack: TimelineTrack; targetStart: number }> = [];
    for (const entry of validEntries) {
      const targetStart = roundTimelineMs(baseStartTime + entry.relativeStartMs);
      const desiredIndex = anchorIndex + entry.relativeTrackOffset;

      while (tracks.value.length <= desiredIndex) {
        if (!addTrack()) return [];
      }

      let hostTrack: TimelineTrack | undefined = tracks.value[desiredIndex];
      if (!hostTrack || !isTrackCompatibleWithEntry(hostTrack, entry)) {
        if (options.strictTargetTrack) return [];
        hostTrack = tracks.value.find((track) => isTrackCompatibleWithEntry(track, entry));
        if (!hostTrack) {
          const newId = addTrack(undefined, entry.trackType);
          hostTrack = newId ? tracks.value.find((track) => track.id === newId) : undefined;
        }
      }
      if (!hostTrack) return [];

      const resolvedTrack = resolveClipTargetTrack(entry.clipData, hostTrack.id, targetStart);
      if (!resolvedTrack || resolvedTrack.locked || isTrackLocked(resolvedTrack.id)) return [];

      planned.push({ entry, targetTrack: resolvedTrack, targetStart });
    }

    const clonedClips = cloneClipsWithRemap(
      planned.map((item) => ({ clip: item.entry.clipData, trackId: item.targetTrack.id }))
    );

    const touchedTracks = new Set<TimelineTrack>();
    for (let index = 0; index < planned.length; index += 1) {
      const item = planned[index]!;
      const newClip = clonedClips[index]!;
      newClip.startTime = item.targetStart;
      if ((!item.targetTrack.type || isTrackEmpty(item.targetTrack)) && item.entry.trackType) {
        applyTrackType(item.targetTrack, item.entry.trackType);
      }
      item.targetTrack.clips.push(newClip);
      touchedTracks.add(item.targetTrack);
    }

    for (const track of touchedTracks) {
      track.clips.sort((a, b) => a.startTime - b.startTime);
    }
    recalculateDuration();

    if (clonedClips.length === 1) {
      setSelectedClip(clonedClips[0]!.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    } else if (clonedClips.length > 1) {
      setSelectedClips(
        clonedClips.map((clip) => clip.id),
        clonedClips[0]!.id
      );
    }
    return clonedClips;
  };

  /** 从剪贴板粘贴到指定轨道（兼容既有单片段返回签名）。 */
  const pasteClipFromClipboard = (trackId: string, startTime: number): TimelineClip | null => {
    const pasted = pasteClipsFromClipboard({
      trackId,
      startTime,
      strictTargetTrack: clipboardClips.value.length === 1
    });
    return pasted[0] ?? null;
  };

  /**
   * 复刻选中片段（Ctrl/Cmd+D）：紧邻选区末尾同轨复刻，保持相对偏移与父子重映射，不覆盖用户剪贴板。
   */
  const duplicateSelectedClips = (clipIds?: string[]): TimelineClip[] => {
    const ids = clipIds ?? selectedClipIds.value;
    const resolved = resolveClipEntries(ids, { unlockedOnly: true });
    if (!resolved.length) return [];

    const minStartMs = Math.min(...resolved.map((item) => item.location.clip.startTime));
    const maxEndMs = Math.max(
      ...resolved.map((item) => item.location.clip.startTime + Math.max(0, item.location.clip.duration))
    );
    const baseStartTime = roundTimelineMs(
      maxEndMs > minStartMs ? maxEndMs : minStartMs + Math.max(100, getFrameDurationMs(fps.value))
    );

    const planned: Array<{
      source: TimelineClip;
      targetTrack: TimelineTrack;
      targetStart: number;
      trackType: TimelineTrackType | undefined;
    }> = [];

    for (const { location } of resolved) {
      const { clip, track, parentTrack } = location;
      const targetStart = roundTimelineMs(baseStartTime + (clip.startTime - minStartMs));
      const targetTrack =
        clip.kind === "camera"
          ? resolveClipTargetTrack(clip, parentTrack?.id ?? track.id, targetStart)
          : track;
      if (!targetTrack || targetTrack.locked || isTrackLocked(targetTrack.id)) continue;
      const trackType: TimelineTrackType | undefined =
        clip.kind === "group" || clip.kind === "camera" ? "danmu" : track.type;
      planned.push({ source: clip, targetTrack, targetStart, trackType });
    }

    if (!planned.length) return [];

    const clonedClips = cloneClipsWithRemap(
      planned.map((item) => ({ clip: item.source, trackId: item.targetTrack.id }))
    );

    const touchedTracks = new Set<TimelineTrack>();
    for (let index = 0; index < planned.length; index += 1) {
      const item = planned[index]!;
      const newClip = clonedClips[index]!;
      newClip.startTime = item.targetStart;
      if ((!item.targetTrack.type || isTrackEmpty(item.targetTrack)) && item.trackType) {
        applyTrackType(item.targetTrack, item.trackType);
      }
      item.targetTrack.clips.push(newClip);
      touchedTracks.add(item.targetTrack);
    }

    for (const track of touchedTracks) {
      track.clips.sort((a, b) => a.startTime - b.startTime);
    }
    recalculateDuration();

    if (clonedClips.length === 1) {
      setSelectedClip(clonedClips[0]!.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    } else if (clonedClips.length > 1) {
      setSelectedClips(
        clonedClips.map((clip) => clip.id),
        clonedClips[0]!.id
      );
    }
    return clonedClips;
  };

  const resolveSelectedEditableKeyframes = (options: { unlockedOnly?: boolean } = {}): {
    location: TimelineClipLocation;
    channelEntries: KeyframeChannelSelectionEntry[];
    wholeKeyframeId: string | null;
  } | null => {
    const clipId = selectedClipId.value ?? selectedKeyframeKeys.value[0]?.clipId ?? null;
    if (!clipId || selectedClipIds.value.length > 1) return null;
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip)) return null;
    if (options.unlockedOnly && isTrackLocked(location.track.id)) return null;

    const channelEntries = selectedKeyframeKeys.value
      .filter((item) => item.clipId === clipId && item.keyframeId !== BASE_KEYFRAME_ID)
      .map((item) => ({ keyframeId: item.keyframeId, channel: item.channel }));

    if (channelEntries.length > 0) {
      return {
        location,
        channelEntries,
        wholeKeyframeId: null
      };
    }

    const kfId = selectedKeyframeId.value;
    if (!kfId || kfId === BASE_KEYFRAME_ID) return null;
    const exists = location.clip.keyframes?.some((item) => item.id === kfId);
    if (!exists) return null;
    return {
      location,
      channelEntries: [],
      wholeKeyframeId: kfId
    };
  };

  /** 复制当前单选或多选非基态关键帧到剪贴板（保留通道子集、相对时间偏移、interpolation 与 easing）。 */
  const copySelectedKeyframeToClipboard = (): boolean => {
    const resolved = resolveSelectedEditableKeyframes();
    if (!resolved) return false;
    const { location, channelEntries, wholeKeyframeId } = resolved;
    const entries = extractClipKeyframeClipboardEntries(
      location.clip,
      channelEntries.length > 0 ? { entries: channelEntries } : { keyframeId: wholeKeyframeId }
    );
    if (!entries || entries.length === 0) return false;
    const first = entries[0]!;
    clipboardKeyframe.value = {
      sourceKind: location.clip.kind === "camera" ? "camera" : "resource",
      properties: JSON.parse(JSON.stringify(first.properties)) as
        | TimelineKeyframeProperties
        | CameraTransformProperties,
      interpolation: first.interpolation,
      ...(first.easing ? { easing: first.easing } : {}),
      entries
    };
    clipboardKind.value = "keyframe";
    return true;
  };

  /** 剪切当前单选或多选非基态关键帧（通道选区仅剥离所选通道属性，锁定轨道与父轨锁定均拦截）。 */
  const cutSelectedKeyframeToClipboard = (): boolean => {
    const resolved = resolveSelectedEditableKeyframes({ unlockedOnly: true });
    if (!resolved) return false;
    const { location, channelEntries, wholeKeyframeId } = resolved;
    const entries = extractClipKeyframeClipboardEntries(
      location.clip,
      channelEntries.length > 0 ? { entries: channelEntries } : { keyframeId: wholeKeyframeId }
    );
    if (!entries || entries.length === 0) return false;

    if (channelEntries.length > 0) {
      const removed = batchRemoveClipChannelKeyframes(location.clip, channelEntries);
      if (!removed) return false;
      (location.clip as { keyframes?: unknown[] }).keyframes = removed.keyframes;
      selectedKeyframeKeys.value = [];
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
    } else if (wholeKeyframeId) {
      removeClipKeyframe(location.clip.id, wholeKeyframeId);
    } else {
      return false;
    }

    const first = entries[0]!;
    clipboardKeyframe.value = {
      sourceKind: location.clip.kind === "camera" ? "camera" : "resource",
      properties: JSON.parse(JSON.stringify(first.properties)) as
        | TimelineKeyframeProperties
        | CameraTransformProperties,
      interpolation: first.interpolation,
      ...(first.easing ? { easing: first.easing } : {}),
      entries
    };
    clipboardKind.value = "keyframe";
    return true;
  };

  /**
   * 批量将剪贴板关键帧贴入目标片段播放头局部时刻（单目标原子事务）：
   * 自动过滤不兼容属性，采样保持未选通道线性中间值；若与未选通道存在缓动冲突则整批中止并返回 `conflict: true`。
   */
  const pasteKeyframesFromClipboard = (
    targetClipId?: string | null,
    localTimeMs?: number
  ): {
    keyframes: Array<TimelineKeyframe | TimelineCameraKeyframe>;
    conflict: boolean;
  } => {
    const payload = clipboardKeyframe.value;
    if (!payload) return { keyframes: [], conflict: false };

    const clipId = targetClipId ?? selectedClipId.value;
    if (!clipId) return { keyframes: [], conflict: false };
    const location = findClipLocation(clipId);
    if (!location || !isClipKeyframeable(location.clip) || isTrackLocked(location.track.id)) {
      return { keyframes: [], conflict: false };
    }

    if (payload.sourceKind !== location.clip.kind) {
      return { keyframes: [], conflict: false };
    }

    const resource =
      location.clip.kind === "resource"
        ? useDanmuStore().danmus.find((item) => item.id === location.clip.resourceId)
        : undefined;
    if (location.clip.kind === "resource" && !resource) {
      return { keyframes: [], conflict: false };
    }

    const entries: KeyframeClipboardEntry[] =
      payload.entries && payload.entries.length > 0
        ? payload.entries
        : [
            {
              relativeTimeMs: 0,
              channels: [],
              properties: payload.properties,
              interpolation: payload.interpolation,
              ...(payload.easing ? { easing: payload.easing } : {})
            }
          ];

    const rawLocal = localTimeMs ?? currentTime.value - location.clip.startTime;
    const pasted = pasteClipKeyframeClipboardEntries(location.clip, entries, rawLocal, {
      toleranceMs: getKeyframeToleranceMs(fps.value),
      resource,
      reference: canvasReferenceSize.value ?? undefined
    });

    if (!pasted.ok) {
      return {
        keyframes: [],
        conflict: pasted.reason === "easing-conflict"
      };
    }

    (location.clip as { keyframes?: unknown[] }).keyframes = pasted.keyframes;
    if (selectedClipId.value !== clipId || selectedClipIds.value.length !== 1) {
      setSelectedClip(clipId);
    }
    selectedKeyframeKeys.value = pasted.selectedEntries.map((entry) => ({
      clipId,
      keyframeId: entry.keyframeId,
      channel: entry.channel
    }));
    const lastPasted = pasted.pastedKeyframes[pasted.pastedKeyframes.length - 1];
    if (lastPasted) {
      selectedKeyframeId.value = lastPasted.id;
    }
    if (
      selectedKeyframeChannel.value &&
      isPropertyKeyframeChannel(selectedKeyframeChannel.value) &&
      !pasted.selectedEntries.some((entry) => entry.channel === selectedKeyframeChannel.value)
    ) {
      selectedKeyframeChannel.value =
        pasted.selectedEntries[pasted.selectedEntries.length - 1]?.channel ?? null;
    }

    return {
      keyframes: pasted.pastedKeyframes,
      conflict: false
    };
  };

  /** 将剪贴板关键帧贴入目标片段播放头局部时刻（向后兼容返回首帧或 null）。 */
  const pasteKeyframeFromClipboard = (
    targetClipId?: string | null,
    localTimeMs?: number
  ): TimelineKeyframe | TimelineCameraKeyframe | null => {
    const result = pasteKeyframesFromClipboard(targetClipId, localTimeMs);
    return result.keyframes[0] ?? null;
  };

  /** 清空全部剪贴板内容（片段、属性与关键帧）。 */
  const clearClipboard = () => {
    clipboardClips.value = [];
    clipboardKeyframe.value = null;
    clipboardAttributes.value = null;
    clipboardKind.value = null;
  };

  return {
    clipboardClip,
    clipboardClips,
    clipboardKeyframe,
    clipboardAttributes,
    attributePasteRequest,
    clipboardKind,
    hasClipboardClip,
    hasClipboardKeyframe,
    canCutClip,
    copyClipToClipboard,
    copyClipsToClipboard,
    copyClipAttributes,
    pasteClipAttributes,
    hasAttributeClipboard,
    requestAttributePaste,
    cutClips,
    pasteClipFromClipboard,
    pasteClipsFromClipboard,
    duplicateSelectedClips,
    copySelectedKeyframeToClipboard,
    cutSelectedKeyframeToClipboard,
    pasteKeyframesFromClipboard,
    pasteKeyframeFromClipboard,
    clearClipboard
  };
};
