import type { BasProjectData } from "@/types/storage";
import { isValidBvid } from "@/core/buttonTarget";
import { CAMERA_TRANSFORM_KEYS } from "@/core/camera";
import { isValidEasing } from "@/core/easing";
import { MAX_CLIP_EFFECTS, validateInstance } from "@/core/effects";
import { AppError } from "@/core/errors";
import { isTimelineLabelColor } from "./timelineLabels";
import type { TimelineCameraClip, TimelineClip, TimelineDisplayMode, TimelineMarker, TimelineTrack } from "@/types/timeline";
import { updateGroupDurations } from "@/core/timelineGroups";
import { convertLegacyAnimations } from "@/core/legacyAnimations";
import {
  DEFAULT_COORDINATE_REFERENCE,
  clampCanvasDimension,
  normalizeCoordinates
} from "@/core/coordinates";
import {
  MAX_TIMELINE_FPS,
  MAX_TIMELINE_ZOOM,
  MIN_TIMELINE_FPS,
  MIN_TIMELINE_ZOOM,
  roundTimelineMs
} from "@/core/timeline";
import type { LegacyAnimationSegment } from "@/core/legacyAnimations";

export const PROJECT_VERSION = 7;

type LegacyAnimatedClip = { animations?: LegacyAnimationSegment[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isSignedTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const validateButtonTarget = (target: unknown) => {
  if (target === undefined) return;
  if (!isRecord(target)) throw new Error("Invalid button target");
  const keys = Object.keys(target).filter((key) => target[key] !== undefined);
  if (keys.length !== 1) throw new Error("Invalid button target");
  const kind = keys[0];
  const payload = target[kind!];
  if (!isRecord(payload)) throw new Error("Invalid button target payload");

  if (kind === "seek") {
    if (!isTime(payload.timeMs)) throw new Error("Invalid button seek target");
    for (const key of Object.keys(payload)) {
      if (key !== "timeMs") throw new Error("Invalid button seek target");
    }
    return;
  }

  if (kind === "av") {
    const hasAv = payload.av !== undefined;
    const hasBvid = payload.bvid !== undefined;
    if (!hasAv && !hasBvid) {
      throw new Error("Invalid button av target");
    }
    if (hasAv && (typeof payload.av !== "number" || !Number.isFinite(payload.av) || payload.av < 0)) {
      throw new Error("Invalid button av target");
    }
    if (hasBvid && !isValidBvid(payload.bvid)) {
      throw new Error("Invalid button av bvid");
    }
    if (payload.page !== undefined && (typeof payload.page !== "number" || !Number.isFinite(payload.page) || payload.page < 1)) {
      throw new Error("Invalid button av page");
    }
    if (payload.timeMs !== undefined && !isTime(payload.timeMs)) {
      throw new Error("Invalid button av time");
    }
    for (const key of Object.keys(payload)) {
      if (!["av", "bvid", "page", "timeMs"].includes(key)) throw new Error("Invalid button av target");
    }
    return;
  }

  if (kind === "bangumi") {
    if (typeof payload.seasonId !== "number" || !Number.isFinite(payload.seasonId) || payload.seasonId < 0) {
      throw new Error("Invalid button bangumi target");
    }
    if (
      payload.episodeId !== undefined &&
      (typeof payload.episodeId !== "number" || !Number.isFinite(payload.episodeId) || payload.episodeId < 0)
    ) {
      throw new Error("Invalid button bangumi episodeId");
    }
    if (payload.timeMs !== undefined && !isTime(payload.timeMs)) {
      throw new Error("Invalid button bangumi time");
    }
    for (const key of Object.keys(payload)) {
      if (!["seasonId", "episodeId", "timeMs"].includes(key)) throw new Error("Invalid button bangumi target");
    }
    return;
  }

  throw new Error("Invalid button target type");
};

/**
 * 校验并迁移工程数据到当前持久化版本。
 *
 * 除了补齐旧版本片段的 kind 字段，还会递归验证分组轨道、资源引用、动画
 * 节点和 ID 唯一性；任何结构异常都会在写入 Store 前抛出，避免污染当前工程。
 *
 * @param input 待校验和迁移的工程数据
 * @param fallbackName 输入数据缺少工程名称时使用的默认名称
 * @returns 已校验并迁移到当前版本的工程数据
 * @throws 当工程结构、资源引用或 ID 不合法时抛出错误
 */
/**
 * 早期 v7 工程把摄像机片段放在普通轨道里，加载时移入摄像机子轨道：
 * 混合轨道挂在自身下；纯摄像机轨道挂到下方最近的可见普通轨道（没有则上方，仍没有则留在原轨道），
 * 已删除的“下方轨道”作用范围和未设置的作用范围按原默认值转为全局。
 */
const moveCameraClipsToSubTracks = (tracks: TimelineTrack[]) => {
  if (!Array.isArray(tracks)) return;
  const isRecordTrack = (track: unknown): track is TimelineTrack => isRecord(track) && Array.isArray(track.clips);
  for (const track of tracks) {
    if (!isRecordTrack(track)) return;
    for (const clip of track.clips) {
      if (isRecord(clip) && clip.kind === "group") moveCameraClipsToSubTracks(clip.tracks);
    }
  }
  const cameraOnly = (track: TimelineTrack) =>
    track.kind === undefined && track.clips.length > 0 && track.clips.every((clip) => isRecord(clip) && clip.kind === "camera");
  const legacy = tracks.filter((track) => track.kind === undefined && track.clips.some((clip) => isRecord(clip) && clip.kind === "camera"));
  for (const track of legacy) {
    const index = tracks.indexOf(track);
    // 隐藏的父轨道会连带屏蔽摄像机，只能挂到显示状态不会让原摄像机失效的轨道下。
    const canHost = (item: TimelineTrack) =>
      !cameraOnly(item) && item.type !== "audio" && (item.visible || !track.visible);
    const host = !cameraOnly(track)
      ? track
      : (tracks.slice(index + 1).find(canHost) ?? [...tracks.slice(0, index)].reverse().find(canHost) ?? track);
    const cameras = track.clips.filter((clip): clip is TimelineCameraClip => isRecord(clip) && clip.kind === "camera");
    track.clips = track.clips.filter((clip) => !cameras.includes(clip as TimelineCameraClip));
    const subTrackId = host === track ? `${track.id}_camera` : track.id;
    for (const clip of cameras) {
      clip.trackId = subTrackId;
      if (clip.scope === undefined || (clip.scope as string) === "below") clip.scope = "composition";
    }
    host.subTracks = [
      ...(host.subTracks ?? []),
      {
        id: subTrackId, kind: "camera", name: track.name, clips: cameras, visible: track.visible, locked: track.locked,
        ...(track.labelColor !== undefined ? { labelColor: track.labelColor } : {})
      }
    ];
    if (!host.clips.length) host.type ??= "danmu";
    if (host !== track) tracks.splice(tracks.indexOf(track), 1);
  }
};

const normalizeProjectDataInner = (input: unknown, fallbackName: string): BasProjectData => {
  if (!isRecord(input) || !Array.isArray(input.tracks)) throw new Error("Invalid project structure");
  const version = input.version == null ? 1 : typeof input.version === "number" ? input.version : NaN;
  if (![1, 2, 3, 4, 5, 6, PROJECT_VERSION].includes(version)) {
    throw new AppError("UNSUPPORTED_PROJECT_VERSION", {
      message: "Unsupported project version",
      details: {
        ...(typeof input.version === "number" && Number.isFinite(input.version) ? { version: input.version } : {}),
        maxVersion: PROJECT_VERSION
      }
    });
  }
  // v3 起工程只保存 assets；更早的版本以 danmus/audioMeta 为准。
  const hasLegacyLists = version < 3;
  if (hasLegacyLists && !Array.isArray(input.danmus)) throw new Error("Invalid project structure");
  const data: BasProjectData = JSON.parse(JSON.stringify(input));
  if (hasLegacyLists) {
    data.audioMeta ??= [];
    if (!Array.isArray(data.audioMeta)) throw new Error("Invalid audio metadata");
    data.assets = [
      ...data.danmus.map((danmu) => ({ id: danmu.id, type: danmu.type, binId: null, danmu })),
      ...data.audioMeta.map((audio) => ({
        id: audio.id,
        type: "audio-file" as const,
        binId: null,
        audio,
        ...(audio.sourcePath
          ? { location: { kind: "external" as const, path: audio.sourcePath } }
          : audio.relativePath
            ? { location: { kind: "project" as const, path: audio.relativePath } }
            : {})
      }))
    ];
    data.bins = [];
  }
  if (!Array.isArray(data.assets) || !Array.isArray(data.bins)) throw new Error("Invalid assets or bins");
  const binIds = new Set<string>();
  for (const bin of data.bins) {
    if (
      !isRecord(bin) ||
      typeof bin.name !== "string" ||
      !bin.name.trim() ||
      (bin.parentId !== null && typeof bin.parentId !== "string")
    )
      throw new Error("Invalid bin");
    if (typeof bin.id !== "string" || !bin.id || binIds.has(bin.id)) throw new Error("Invalid or duplicate bin ID");
    binIds.add(bin.id);
  }
  const binMap = new Map(data.bins.map((bin) => [bin.id, bin]));
  for (const bin of data.bins) {
    const seen = new Set([bin.id]);
    let parent = bin.parentId;
    while (parent !== null) {
      if (seen.has(parent) || !binMap.has(parent)) throw new Error("Invalid bin hierarchy");
      seen.add(parent);
      parent = binMap.get(parent)!.parentId;
    }
  }
  const assetIds = new Set<string>();
  for (const asset of data.assets) {
    if (
      !isRecord(asset) ||
      typeof asset.id !== "string" ||
      !asset.id ||
      assetIds.has(asset.id) ||
      (asset.binId !== null && (typeof asset.binId !== "string" || !binIds.has(asset.binId)))
    )
      throw new Error("Invalid asset");
    assetIds.add(asset.id);
    if (asset.type === "audio-file") {
      if (!isRecord(asset.audio) || asset.audio.id !== asset.id || typeof asset.audio.name !== "string")
        throw new Error("Invalid audio asset");
      if (
        asset.location !== undefined &&
        (!isRecord(asset.location) ||
          !["external", "project"].includes(String(asset.location.kind)) ||
          typeof asset.location.path !== "string" ||
          !asset.location.path ||
          (asset.location.kind === "project" &&
            (/^(?:[a-z]:|[/\\])/i.test(asset.location.path) || asset.location.path.split(/[/\\]/).includes(".."))))
      ) {
        throw new Error("Invalid asset location");
      }
    } else if (
      !["text", "button", "path"].includes(String(asset.type)) ||
      !isRecord(asset.danmu) ||
      asset.danmu.id !== asset.id ||
      asset.danmu.type !== asset.type
    )
      throw new Error("Invalid danmaku asset");
  }
  data.danmus = data.assets.flatMap((asset) => (asset.type === "audio-file" ? [] : [asset.danmu]));
  data.audioMeta = data.assets.flatMap((asset) => (asset.type === "audio-file" ? [asset.audio] : []));
  const danmuTypes = new Map(data.danmus.map((item) => [item.id, item.type]));
  data.canvas ??= { ...DEFAULT_COORDINATE_REFERENCE };
  if (
    !isRecord(data.canvas) ||
    !isTime(data.canvas.width) ||
    !isTime(data.canvas.height) ||
    !data.canvas.width ||
    !data.canvas.height
  )
    throw new Error("Invalid canvas size");
  const canvas = {
    width: clampCanvasDimension(data.canvas.width),
    height: clampCanvasDimension(data.canvas.height)
  };
  data.canvas = canvas;
  const resourceIds = new Set<string>();
  const audioIds = new Set<string>();
  const nodeIds = new Set<string>();
  const clipsById = new Map<string, Extract<TimelineClip, { kind: "resource" }>>();
  const clipsByResource = new Map<string, Extract<TimelineClip, { kind: "resource" }>[]>();
  const registerId = (id: unknown, ids: Set<string>) => {
    if (typeof id !== "string" || !id || ids.has(id)) throw new Error("Invalid or duplicate project ID");
    ids.add(id);
  };
  for (const resource of data.danmus) {
    if (!isRecord(resource) || !["text", "button", "path"].includes(String(resource.type))) {
      throw new Error("Invalid danmaku resource");
    }
    if (resource.type === "button") {
      validateButtonTarget(resource.target);
    }
    registerId(resource.id, resourceIds);
    // v4 起 x/y 只保存百分比，旧工程的像素值按工程画布换算。
    normalizeCoordinates(resource, canvas);
  }
  data.audioMeta ??= [];
  if (!Array.isArray(data.audioMeta)) throw new Error("Invalid audio metadata");
  for (const audio of data.audioMeta) {
    if (!isRecord(audio) || typeof audio.name !== "string") throw new Error("Invalid audio metadata");
    registerId(audio.id, resourceIds);
    audioIds.add(audio.id);
  }
  const validateAnimationData = (clip: TimelineClip) => {
    if (clip.kind !== "resource") return;
    if (clip.keyframes !== undefined) {
      if (!Array.isArray(clip.keyframes)) throw new Error("Invalid keyframes");
      for (const keyframe of clip.keyframes) {
        if (
          !isRecord(keyframe) ||
          !isSignedTime(keyframe.timeMs) ||
          !isRecord(keyframe.properties) ||
          (keyframe.properties.z !== undefined && !isSignedTime(keyframe.properties.z)) ||
          (keyframe.interpolation !== undefined &&
            keyframe.interpolation !== "linear" &&
            keyframe.interpolation !== "step") ||
          (keyframe.easing !== undefined && !isValidEasing(keyframe.easing))
        ) {
          throw new Error("Invalid keyframe");
        }
        registerId(keyframe.id, nodeIds);
      }
    }
    const { animations } = clip as LegacyAnimatedClip;
    if (animations !== undefined) {
      if (version >= 4) throw new Error("Legacy animations are not supported in this project version");
      if (!Array.isArray(animations)) throw new Error("Invalid animations");
      for (const animation of animations) {
        if (
          !isRecord(animation) ||
          !["set", "then"].includes(String(animation.type)) ||
          !isTime(animation.duration) ||
          !isRecord(animation.properties) ||
          (animation.delay !== undefined && !isTime(animation.delay))
        ) {
          throw new Error("Invalid animation");
        }
        registerId(animation.id, nodeIds);
      }
    }
    if (clip.keyframes?.length && animations?.length) {
      throw new Error(
        `Clip ${clip.id} contains both keyframes and legacy animations; preserve the original project and restore or save a corrected copy`
      );
    }
  };
  /**
   * 递归校验轨道及其片段，并限制分组内部不能出现音频轨道或音频片段。
   *
   * @param tracks 待校验的轨道列表
   * @param insideGroup 当前轨道列表是否位于分组内部
   * @returns 无返回值；发现非法结构时直接抛出错误
   * @throws 当轨道、片段、资源引用或分组层级不合法时抛出错误
   */
  const validateTracks = (tracks: TimelineTrack[], insideGroup: boolean, subTrackOf?: TimelineTrack) => {
    if (!Array.isArray(tracks)) throw new Error("Invalid group tracks");
    for (const track of tracks) {
      if (
        !isRecord(track) ||
        !Array.isArray(track.clips) ||
        typeof track.name !== "string" ||
        typeof track.visible !== "boolean" ||
        typeof track.locked !== "boolean" ||
        (track.labelColor !== undefined && !isTimelineLabelColor(track.labelColor)) ||
        (track.muted !== undefined && typeof track.muted !== "boolean") ||
        (track.solo !== undefined && (subTrackOf || typeof track.solo !== "boolean")) ||
        (track.type !== undefined && track.type !== "audio" && track.type !== "danmu") ||
        (subTrackOf ? track.kind !== "camera" || track.subTracks !== undefined : track.kind !== undefined) ||
        (track.subTracksCollapsed !== undefined && (subTrackOf || typeof track.subTracksCollapsed !== "boolean"))
      ) {
        throw new Error("Invalid timeline track");
      }
      registerId(track.id, nodeIds);
      if (track.subTracks !== undefined) {
        if (!Array.isArray(track.subTracks) || track.type === "audio") throw new Error("Invalid timeline sub-tracks");
        validateTracks(track.subTracks, insideGroup, track);
      }
      for (const clip of track.clips) {
        if ((clip.kind === "camera") !== (subTrackOf !== undefined)) {
          throw new Error("Camera clips must be placed in camera sub-tracks");
        }
        if (
          !isRecord(clip) ||
          clip.trackId !== track.id ||
          !isTime(clip.startTime) ||
          !isTime(clip.duration) ||
          (clip.name !== undefined && typeof clip.name !== "string") ||
          (clip.labelColor !== undefined && !isTimelineLabelColor(clip.labelColor)) ||
          (clip.disabled !== undefined && typeof clip.disabled !== "boolean")
        ) {
          throw new Error("Invalid timeline clip");
        }
        registerId(clip.id, nodeIds);
        if (version === 1 && !Object.prototype.hasOwnProperty.call(clip, "kind")) {
          Object.assign(clip, { kind: "resource" });
        }
        if (clip.kind === "group") {
          if (
            track.type === "audio" ||
            clip.resourceId !== undefined ||
            clip.keyframes !== undefined ||
            (clip as LegacyAnimatedClip).animations !== undefined ||
            clip.params !== undefined ||
            clip.overrides !== undefined ||
            clip.parentClipId !== undefined ||
            clip.sourceInMs !== undefined ||
            clip.baseKeyframeTimeMs !== undefined ||
            clip.threeD !== undefined ||
            clip.billboard !== undefined ||
            clip.z !== undefined ||
            clip.camera !== undefined ||
            clip.cameraModel !== undefined ||
            clip.scope !== undefined ||
            clip.targetClipIds !== undefined ||
            clip.scopePriority !== undefined ||
            clip.scopeDepth !== undefined ||
            clip.inheritedTargets !== undefined ||
            (clip.cameraPassthrough !== undefined && typeof clip.cameraPassthrough !== "boolean")
          )
            throw new Error("Invalid group clip");
          validateTracks(clip.tracks, true);
          if (clip.effects !== undefined) throw new Error("Groups cannot own attached effects");
          if ("effect" in clip) {
            // v4 的生成组没有宿主 ID，保留实际子轨和素材即可重现旧画面。
            if (version !== 4) throw new Error("Invalid legacy effect group");
            delete clip.effect;
          }
        } else if (clip.kind === "camera") {
          if (
            track.type === "audio" ||
            clip.resourceId !== undefined ||
            clip.tracks !== undefined ||
            clip.params !== undefined ||
            clip.overrides !== undefined ||
            clip.parentClipId !== undefined ||
            clip.sourceInMs !== undefined ||
            clip.effects !== undefined ||
            clip.threeD !== undefined ||
            clip.billboard !== undefined ||
            clip.z !== undefined ||
            clip.cameraPassthrough !== undefined ||
            !isRecord(clip.camera)
          ) {
            throw new Error("Invalid camera clip");
          }
          if (clip.cameraModel !== undefined && !["one-node", "two-node"].includes(String(clip.cameraModel))) {
            throw new Error("Invalid camera model");
          }
          for (const scope of [clip.scope, clip.scopePriority]) {
            if (scope !== undefined && !["track", "composition", "targets"].includes(String(scope))) {
              throw new Error("Invalid camera scope");
            }
          }
          if (clip.targetClipIds !== undefined) {
            if (
              !Array.isArray(clip.targetClipIds) ||
              clip.targetClipIds.some((id) => typeof id !== "string" || !id)
            ) {
              throw new Error("Invalid camera target clip IDs");
            }
          }
          if (clip.scopeDepth !== undefined && (!Number.isInteger(clip.scopeDepth) || clip.scopeDepth < 0)) {
            throw new Error("Invalid camera scope depth");
          }
          if (clip.inheritedTargets !== undefined) {
            const inherited: unknown = clip.inheritedTargets;
            if (
              !isRecord(inherited) ||
              typeof inherited.trackId !== "string" ||
              !inherited.trackId ||
              !Array.isArray(inherited.clipIds) ||
              inherited.clipIds.some((id) => typeof id !== "string" || !id)
            ) {
              throw new Error("Invalid camera inherited targets");
            }
          }
          const validateCameraProps = (props: Record<string, unknown>) => {
            const allowedKeys = new Set<string>(CAMERA_TRANSFORM_KEYS);
            for (const [key, value] of Object.entries(props)) {
              if (!allowedKeys.has(key) || (value !== undefined && !isSignedTime(value))) {
                throw new Error("Invalid camera transform property");
              }
            }
          };
          validateCameraProps(clip.camera);
          if (clip.baseKeyframeTimeMs !== undefined) {
            if (!isSignedTime(clip.baseKeyframeTimeMs)) throw new Error("Invalid camera base keyframe offset");
            if (clip.baseKeyframeTimeMs === 0) delete clip.baseKeyframeTimeMs;
          }
          if (clip.keyframes !== undefined) {
            if (!Array.isArray(clip.keyframes)) throw new Error("Invalid camera keyframes");
            for (const keyframe of clip.keyframes) {
              if (
                !isRecord(keyframe) ||
                !isSignedTime(keyframe.timeMs) ||
                !isRecord(keyframe.properties) ||
                (keyframe.interpolation !== undefined &&
                  keyframe.interpolation !== "linear" &&
                  keyframe.interpolation !== "step") ||
                (keyframe.easing !== undefined && !isValidEasing(keyframe.easing))
              ) {
                throw new Error("Invalid camera keyframe");
              }
              validateCameraProps(keyframe.properties);
              registerId(keyframe.id, nodeIds);
            }
          }
        } else if (clip.kind === "resource") {
          if (!resourceIds.has(clip.resourceId) || clip.tracks !== undefined) throw new Error("Missing clip resource");
          if ("effect" in clip) throw new Error("Invalid legacy effect metadata");
          const isAudio = audioIds.has(clip.resourceId);
          if (
            clip.camera !== undefined ||
            clip.cameraModel !== undefined ||
            clip.scope !== undefined ||
            clip.targetClipIds !== undefined ||
            clip.scopePriority !== undefined ||
            clip.scopeDepth !== undefined ||
            clip.inheritedTargets !== undefined ||
            clip.cameraPassthrough !== undefined
          ) {
            throw new Error("Invalid clip camera metadata");
          }
          if (clip.threeD !== undefined && (isAudio || typeof clip.threeD !== "boolean")) {
            throw new Error("Invalid clip 3D flag");
          }
          if (clip.billboard !== undefined && (isAudio || typeof clip.billboard !== "boolean")) {
            throw new Error("Invalid clip billboard flag");
          }
          if (clip.z !== undefined && (isAudio || !isSignedTime(clip.z))) {
            throw new Error("Invalid clip Z depth");
          }
          if (clip.effects !== undefined) {
            const type = danmuTypes.get(clip.resourceId);
            if (
              !type ||
              version < 5 ||
              !Array.isArray(clip.effects) ||
              clip.effects.length > MAX_CLIP_EFFECTS
            )
              throw new Error("Invalid clip effects");
            for (const effect of clip.effects) {
              // v5 的特效随片段整体拉伸，没有独立区间；迁移为覆盖整个片段，播放结果不变。
              if (version === 5 && isRecord(effect)) {
                if (effect.span !== undefined) throw new Error("Invalid v5 effect span");
                effect.span = [0, clip.duration];
              }
              validateInstance(effect, type, clip.duration);
              registerId(effect.id, nodeIds);
            }
          }
          if ((insideGroup && isAudio) || (track.type === "audio" && !isAudio) || (track.type === "danmu" && isAudio))
            throw new Error("Incompatible clip type");
          if (clip.sourceInMs !== undefined && (!isAudio || !isTime(clip.sourceInMs)))
            throw new Error("Invalid source offset");
          if (clip.baseKeyframeTimeMs !== undefined) {
            if (isAudio || !isSignedTime(clip.baseKeyframeTimeMs)) throw new Error("Invalid base keyframe offset");
            if (clip.baseKeyframeTimeMs === 0) delete clip.baseKeyframeTimeMs;
          }
          if (hasLegacyLists && isAudio && clip.sourceInMs === undefined) clip.sourceInMs = 0;
          if (
            clip.overrides !== undefined &&
            (isAudio ||
              !isRecord(clip.overrides) ||
              (clip.overrides.id !== undefined && clip.overrides.id !== clip.resourceId) ||
              (clip.overrides.type !== undefined &&
                clip.overrides.type !== data.danmus.find((item) => item.id === clip.resourceId)?.type))
          ) {
            throw new Error("Invalid clip overrides");
          }
          if (!isAudio && clip.overrides && danmuTypes.get(clip.resourceId) === "button") {
            validateButtonTarget((clip.overrides as Record<string, unknown>).target);
          }
          if (
            clip.parentClipId !== undefined &&
            (isAudio || typeof clip.parentClipId !== "string" || !clip.parentClipId)
          )
            throw new Error("Invalid parent clip");
          if (hasLegacyLists && !isAudio) {
            const source = data.danmus.find((item) => item.id === clip.resourceId)!;
            clip.overrides = { ...source };
          }
          clipsById.set(clip.id, clip);
          const instances = clipsByResource.get(clip.resourceId) ?? [];
          instances.push(clip);
          clipsByResource.set(clip.resourceId, instances);
          validateAnimationData(clip);
          if (!isAudio) {
            normalizeCoordinates(clip.overrides, canvas);
            for (const keyframe of clip.keyframes ?? []) normalizeCoordinates(keyframe.properties, canvas);
            for (const animation of (clip as LegacyAnimatedClip).animations ?? [])
              normalizeCoordinates(animation.properties, canvas);
          }
        } else {
          throw new Error("Invalid clip kind");
        }
      }
      if (insideGroup && track.type === "audio") throw new Error("Audio tracks are not supported in groups");
    }
  };
  if (version === PROJECT_VERSION) moveCameraClipsToSubTracks(data.tracks);
  validateTracks(data.tracks, false);
  for (const clip of clipsById.values()) {
    if (hasLegacyLists && clip.overrides?.parentId) {
      const parents = clipsByResource.get(clip.overrides.parentId) ?? [];
      if (parents.length !== 1 || parents[0]!.id === clip.id) throw new Error("Ambiguous or missing legacy parent clip");
      clip.parentClipId = parents[0]!.id;
    }
    if (hasLegacyLists && clip.overrides) delete clip.overrides.parentId;
  }
  // v4 删除了旧的 set/then 动画模型，加载旧工程时一次性转换为关键帧。
  for (const clip of clipsById.values()) {
    const legacy = clip as typeof clip & LegacyAnimatedClip;
    if (legacy.animations === undefined) continue;
    if (legacy.animations.length > 0) {
      const source = data.danmus.find((item) => item.id === clip.resourceId)!;
      const resource = { ...source, ...clip.overrides, id: source.id, type: source.type } as typeof source;
      const converted = convertLegacyAnimations(clip.id, resource, legacy.animations, clip.duration);
      clip.keyframes = converted.keyframes;
      if (Object.keys(converted.overrides).length > 0) clip.overrides = { ...clip.overrides, ...converted.overrides };
    }
    delete legacy.animations;
  }
  for (const clip of clipsById.values()) {
    const seen = new Set([clip.id]);
    let parent = clip.parentClipId;
    while (parent !== undefined) {
      const target = clipsById.get(parent);
      if (!target || audioIds.has(target.resourceId) || seen.has(parent)) throw new Error("Invalid parent clip hierarchy");
      seen.add(parent);
      parent = target.parentClipId;
    }
  }
  if (hasLegacyLists) {
    for (const danmu of data.danmus) delete danmu.parentId;
  }
  if (data.timeline !== undefined && !isRecord(data.timeline)) throw new Error("Invalid timeline metadata");
  const rawTimeline: Record<string, unknown> = isRecord(data.timeline) ? data.timeline : {};
  const normalizedTimeline: BasProjectData["timeline"] = { duration: updateGroupDurations(data.tracks) };
  if (rawTimeline.zoomScale !== undefined) {
    if (typeof rawTimeline.zoomScale !== "number" || !Number.isFinite(rawTimeline.zoomScale) || rawTimeline.zoomScale <= 0) {
      throw new Error("Invalid timeline zoomScale");
    }
    normalizedTimeline.zoomScale = Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, rawTimeline.zoomScale));
  }
  if (rawTimeline.fps !== undefined) {
    if (
      typeof rawTimeline.fps !== "number" ||
      !Number.isFinite(rawTimeline.fps) ||
      rawTimeline.fps < MIN_TIMELINE_FPS ||
      rawTimeline.fps > MAX_TIMELINE_FPS
    ) {
      throw new Error("Invalid timeline FPS");
    }
    normalizedTimeline.fps = rawTimeline.fps;
  }
  if (rawTimeline.timeDisplayMode !== undefined) {
    if (!["frames", "milliseconds"].includes(String(rawTimeline.timeDisplayMode))) {
      throw new Error("Invalid timeline display mode");
    }
    normalizedTimeline.timeDisplayMode = rawTimeline.timeDisplayMode as TimelineDisplayMode;
  }
  if (rawTimeline.snapEnabled !== undefined) {
    if (typeof rawTimeline.snapEnabled !== "boolean") throw new Error("Invalid timeline snap setting");
    normalizedTimeline.snapEnabled = rawTimeline.snapEnabled;
  }
  if (rawTimeline.markers !== undefined) {
    if (!Array.isArray(rawTimeline.markers)) throw new Error("Invalid timeline markers");
    const markers: TimelineMarker[] = rawTimeline.markers.map((marker) => {
      if (
        !isRecord(marker) ||
        typeof marker.id !== "string" ||
        !marker.id ||
        !isTime(marker.timeMs) ||
        (marker.label !== undefined && typeof marker.label !== "string")
      ) {
        throw new Error("Invalid timeline marker");
      }
      registerId(marker.id, nodeIds);
      const label = marker.label?.trim();
      return {
        id: marker.id,
        timeMs: roundTimelineMs(marker.timeMs),
        ...(label ? { label } : {})
      };
    });
    markers.sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
    normalizedTimeline.markers = markers;
  }
  data.version = PROJECT_VERSION;
  data.id = typeof data.id === "string" ? data.id : crypto.randomUUID();
  data.name = typeof data.name === "string" ? data.name : fallbackName;
  data.createdAt = isTime(data.createdAt) ? data.createdAt : Date.now();
  data.updatedAt = isTime(data.updatedAt) ? data.updatedAt : Date.now();
  data.timeline = normalizedTimeline;
  return data;
};

export const normalizeProjectData = (input: unknown, fallbackName = "DanmakuProject"): BasProjectData => {
  try {
    return normalizeProjectDataInner(input, fallbackName);
  } catch (error) {
    if (error instanceof AppError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new AppError("INVALID_PROJECT_SCHEMA", {
      message,
      details: { reason: message },
      cause: error
    });
  }
};

/** Produce the on-disk representation, with runtime projections removed. */
export const serializeProjectData = (project: BasProjectData): Omit<BasProjectData, "danmus" | "audioMeta"> => {
  const { danmus: _danmus, audioMeta: _audioMeta, ...serialized } = normalizeProjectData(project);
  return serialized;
};
