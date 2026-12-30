import type { SubtitleCue, SubtitleCueStyle } from "@/core/subtitleImport";
import type { AnyDanmu, PathDanmu, TextDanmu } from "@/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "@/types/timeline";
import { assFadeTransitions, buildAssAnimation } from "@/core/assAnimation";
import { compileTimelineToBas } from "@/core/compiler";
import { DEFAULT_COORDINATE_REFERENCE } from "@/core/coordinates";
import { BAS_COMMON_DEFAULTS, BAS_TEXT_DEFAULTS } from "@/core/danmuDefaults";
import { createPathDanmu, createTextDanmu } from "@/core/danmuFactory";
import { BASE_KEYFRAME_ID, createKeyframeId, normalizeKeyframes, roundKeyframeTime } from "@/core/keyframes";
import { createTimelineId } from "@/core/timelineGroups";
import { i18n } from "@/i18n";
import { useAssetsStore } from "@/stores/assets";
import { useDanmuStore } from "@/stores/danmu";
import type { TimelineStoreContext } from "./context";

const SUBTITLE_STYLE_KEYS = [
  "x",
  "y",
  "anchorX",
  "anchorY",
  "fontFamily",
  "fontSize",
  "color",
  "opacity",
  "strokeWidth",
  "strokeColor",
  "bold",
  "textShadow",
  "scale",
  "rotateX",
  "rotateY",
  "rotateZ"
] as const satisfies readonly (keyof SubtitleCueStyle)[];

const DEFAULT_SUBTITLE_PLACEMENT = {
  x: "50%",
  y: "88%",
  anchorX: 0.5,
  anchorY: 1
} as const;

const FALLBACK_SUBTITLE_CUE_STYLE: Required<SubtitleCueStyle> = {
  ...DEFAULT_SUBTITLE_PLACEMENT,
  fontFamily: BAS_TEXT_DEFAULTS.fontFamily,
  fontSize: BAS_TEXT_DEFAULTS.fontSize,
  color: BAS_TEXT_DEFAULTS.color,
  opacity: BAS_TEXT_DEFAULTS.opacity,
  strokeWidth: BAS_TEXT_DEFAULTS.strokeWidth,
  strokeColor: BAS_TEXT_DEFAULTS.strokeColor,
  bold: BAS_TEXT_DEFAULTS.bold,
  textShadow: BAS_TEXT_DEFAULTS.textShadow,
  scale: BAS_COMMON_DEFAULTS.scale,
  rotateX: BAS_TEXT_DEFAULTS.rotateX,
  rotateY: BAS_TEXT_DEFAULTS.rotateY,
  rotateZ: BAS_TEXT_DEFAULTS.rotateZ
};

const pickDominantStyle = (cues: readonly SubtitleCue[]): SubtitleCueStyle => {
  const hasAnyCueStyle = cues.some(cue => Boolean(cue.style));
  if (!hasAnyCueStyle) {
    return { ...DEFAULT_SUBTITLE_PLACEMENT };
  }

  const result: SubtitleCueStyle = {};
  for (const key of SUBTITLE_STYLE_KEYS) {
    const counts = new Map<string | number, { value: string | number; count: number }>();
    for (const cue of cues) {
      const value = cue.style?.[key] ?? FALLBACK_SUBTITLE_CUE_STYLE[key];
      const entry = counts.get(value);
      if (entry) entry.count += 1;
      else counts.set(value, { value, count: 1 });
    }
    let best: { value: string | number; count: number } | null = null;
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry;
    }
    if (best) {
      (result as Record<string, string | number>)[key] = best.value;
    }
  }

  return result;
};

const makeTrack = (name: string): TimelineTrack => ({
  id: createTimelineId("track"), name, type: "danmu", clips: [], visible: true, muted: false, locked: false, expanded: false
});

export const createTimelineSubtitleImport = (ctx: TimelineStoreContext) => {
  const { rootTracks, tracks, selectedKeyframeId, recalculateDuration, setSelectedClip } = ctx;

  /** 先在内存预编译，随后将本次素材和轨道同步入库，整批只生成一条历史记录。 */
  const importSubtitleCues = (
    cues: SubtitleCue[],
    options: { name?: string; binId?: string | null; startTimeMs?: number } = {}
  ) => {
    if (cues.length === 0) throw new Error("No subtitle cues to import");
    if (ctx.isScopeLocked?.()) throw new Error(i18n.global.t("dialogs.subtitleImport.locked"));

    const danmuStore = useDanmuStore();
    const assetsStore = useAssetsStore();
    const startOffsetMs = Math.max(0, roundKeyframeTime(options.startTimeMs ?? 0));
    const binId = options.binId ?? null;
    const name = options.name?.trim() || i18n.global.t("dialogs.subtitleImport.title");
    const textCues = cues.filter(cue => !cue.path);
    const templateStyle = pickDominantStyle(textCues);
    const templateDefaults = { ...FALLBACK_SUBTITLE_CUE_STYLE, ...templateStyle };
    const textTrack = makeTrack(i18n.global.t("dialogs.subtitleImport.trackName", { name }));
    const pathTrack = makeTrack(i18n.global.t("dialogs.subtitleImport.pathTrackName", { name }));
    const resources: AnyDanmu[] = [];
    const paths = new Map<string, PathDanmu>();
    const first = textCues[0];
    const template = first && createTextDanmu({
      name: i18n.global.t("dialogs.subtitleImport.templateName", { name }),
      content: first.text, ...templateStyle, durationMs: first.durationMs
    });
    if (template) resources.push(template);

    const clips: TimelineResourceClip[] = [];
    for (const cue of [...cues].sort((a, b) => a.startTimeMs - b.startTimeMs)) {
      const track = cue.path ? pathTrack : textTrack;
      const title = cue.text.split("\n")[0]?.trim().slice(0, 32) || (cue.path ? pathTrack.name : name);
      // 直接传入的旧式 SubtitleCue 也支持两参数淡入淡出。
      const animation = cue.animation ?? (cue.fade && buildAssAnimation(
        { ...templateDefaults, x: 0, y: 0, fade: 1, opacity: cue.style?.opacity ?? templateDefaults.opacity },
        assFadeTransitions(cue.fade, cue.durationMs), DEFAULT_COORDINATE_REFERENCE
      ));
      const values = { ...cue.style, ...animation?.initial };
      let resource: PathDanmu | TextDanmu;
      const overrides: Partial<TextDanmu> = {};
      if (cue.path) {
        // 同一图形可在多个位置、不同时刻重复出现。位置和动画只存在于片段。
        const key = JSON.stringify(cue.path);
        const existing = paths.get(key);
        resource = existing ?? createPathDanmu({ ...cue.path, name: title, durationMs: cue.durationMs });
        if (!existing) {
          paths.set(key, resource);
          resources.push(resource);
        }
        overrides.x = values.x;
        overrides.y = values.y;
        if (values.opacity !== undefined) overrides.opacity = values.opacity;
      } else {
        resource = template!;
        overrides.content = cue.text;
        for (const key of SUBTITLE_STYLE_KEYS) {
          const value = values[key] ?? FALLBACK_SUBTITLE_CUE_STYLE[key];
          if (value !== templateDefaults[key]) Object.assign(overrides, { [key]: value });
        }
      }
      const clip: TimelineResourceClip = {
        kind: "resource", id: createTimelineId("clip"), resourceId: resource.id, name: title,
        startTime: roundKeyframeTime(startOffsetMs + cue.startTimeMs), duration: cue.durationMs, trackId: track.id, overrides,
        keyframes: normalizeKeyframes(animation?.keyframes.map(frame => ({ ...frame, id: createKeyframeId() })))
      };
      track.clips.push(clip);
      clips.push(clip);
    }

    // 背景先绘制。独立预编译保证在隐藏分组、其他轨道独奏时也能校验新片段。
    const inserted = [pathTrack, textTrack].filter(track => track.clips.length);
    compileTimelineToBas(inserted, resources);
    const ids = new Set(clips.map(clip => clip.id));
    const primary = clips.find(clip => clip.trackId === textTrack.id) ?? clips[0]!;
    const previousAssetCount = assetsStore.assets.length;
    const previousTrackCount = tracks.value.length;
    try {
      for (const resource of resources) {
        assetsStore.upsertAsset({ id: resource.id, type: resource.type, binId, danmu: resource });
      }
      tracks.value.push(...inserted);
      recalculateDuration();
      compileTimelineToBas(rootTracks.value, danmuStore.danmus, {
        onError(message, id) {
          if (!id || ids.has(id)) throw new Error(message);
        }
      });
      setSelectedClip(primary.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      danmuStore.select(primary.resourceId);
      return {
        trackId: primary.trackId,
        templateResourceId: primary.resourceId,
        pathTrackId: pathTrack.clips.length ? pathTrack.id : undefined,
        clipIds: clips.map(clip => clip.id)
      };
    } catch (error) {
      tracks.value.splice(previousTrackCount);
      assetsStore.assets.splice(previousAssetCount);
      recalculateDuration();
      throw error;
    }
  };

  return { importSubtitleCues };
};
