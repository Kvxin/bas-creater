import type { SubtitleCue, SubtitleCueStyle } from "@/core/subtitleImport";
import type { TextDanmu } from "@/types/danmu";
import type { TimelineKeyframe, TimelineResourceClip } from "@/types/timeline";
import { compileTimelineToBas } from "@/core/compiler";
import { BAS_COMMON_DEFAULTS, BAS_TEXT_DEFAULTS } from "@/core/danmuDefaults";
import { BASE_KEYFRAME_ID, createKeyframeId, roundKeyframeTime } from "@/core/keyframes";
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
  "rotateZ"
] as const satisfies readonly (keyof SubtitleCueStyle)[];

const pickDominantStyle = (cues: readonly SubtitleCue[]): SubtitleCueStyle => {
  const styledCues = cues.map(cue => cue.style).filter((style): style is SubtitleCueStyle => Boolean(style));
  if (styledCues.length === 0) {
    return {
      x: "50%",
      y: "88%",
      anchorX: 0.5,
      anchorY: 1
    };
  }

  const result: SubtitleCueStyle = {};
  for (const key of SUBTITLE_STYLE_KEYS) {
    const counts = new Map<string | number, { value: string | number; count: number }>();
    for (const style of styledCues) {
      const value = style[key];
      if (value === undefined) continue;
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

  if (result.x === undefined) result.x = "50%";
  if (result.y === undefined) result.y = "88%";
  if (result.anchorX === undefined) result.anchorX = 0.5;
  if (result.anchorY === undefined) result.anchorY = 1;
  return result;
};

const buildFadeKeyframes = (
  durationMs: number,
  targetOpacity: number,
  fade: SubtitleCue["fade"]
): { startOpacity?: number; keyframes: TimelineKeyframe[] } => {
  if (!fade || durationMs <= 0 || targetOpacity <= 0) {
    return { keyframes: [] };
  }

  let inMs = Math.max(0, roundKeyframeTime(fade.inMs));
  let outMs = Math.max(0, roundKeyframeTime(fade.outMs));
  if (inMs <= 0 && outMs <= 0) {
    return { keyframes: [] };
  }

  if (inMs + outMs > durationMs) {
    if (inMs > 0 && outMs > 0) {
      const ratio = durationMs / (inMs + outMs);
      inMs = roundKeyframeTime(inMs * ratio);
      outMs = roundKeyframeTime(Math.max(0, durationMs - inMs));
    } else if (inMs > 0) {
      inMs = roundKeyframeTime(durationMs);
    } else {
      outMs = roundKeyframeTime(durationMs);
    }
  }

  const keyframes: TimelineKeyframe[] = [];
  let startOpacity: number | undefined;

  if (inMs > 0) {
    startOpacity = 0;
    keyframes.push({
      id: createKeyframeId(),
      timeMs: inMs,
      properties: { opacity: targetOpacity },
      interpolation: "linear"
    });
  }

  if (outMs > 0) {
    const fadeOutStart = roundKeyframeTime(durationMs - outMs);
    if (fadeOutStart > inMs) {
      keyframes.push({
        id: createKeyframeId(),
        timeMs: fadeOutStart,
        properties: { opacity: targetOpacity },
        interpolation: "linear"
      });
    }
    const endTime = roundKeyframeTime(durationMs);
    if (endTime > 0) {
      keyframes.push({
        id: createKeyframeId(),
        timeMs: endTime,
        properties: { opacity: 0 },
        interpolation: "linear"
      });
    }
  }

  return {
    ...(startOpacity !== undefined ? { startOpacity } : {}),
    keyframes
  };
};

export const createTimelineSubtitleImport = (ctx: TimelineStoreContext) => {
  const { rootTracks, tracks, selectedKeyframeId, recalculateDuration, setSelectedClip } = ctx;

  /**
   * 同步批量导入字幕/歌词条目：
   * - 仅新建 1 个共享 TextDanmu 样式模板资源（.srt/.lrc 默认底部居中：x="50%", y="88%", anchorX=0.5, anchorY=1；.ass/.ssa 提取主样式均值/众数）；
   * - 新建 1 条弹幕轨道并批量插入以 overrides 区分文本/局部样式覆盖、keyframes 承载 \fad 透明度的 TimelineResourceClip；
   * - 全程零 await，使 useProjectHistory 将整次导入合并为单条原子撤销记录（1 次 Ctrl/Cmd+Z 完整回滚）。
   */
  const importSubtitleCues = (
    cues: SubtitleCue[],
    options: { name?: string; binId?: string | null; startTimeMs?: number } = {}
  ) => {
    if (cues.length === 0) throw new Error("No subtitle cues to import");

    const danmuStore = useDanmuStore();
    const assetsStore = useAssetsStore();
    const startOffsetMs = Math.max(0, Math.round(options.startTimeMs ?? 0));
    const binId = options.binId ?? null;
    const baseName = options.name?.trim() || "Subtitles";
    const templateName = i18n.global.t("dialogs.subtitleImport.templateName", { name: baseName });
    const trackName = i18n.global.t("dialogs.subtitleImport.trackName", { name: baseName });

    const templateStyle = pickDominantStyle(cues);

    let createdResourceId: string | null = null;
    let insertedTrackId: string | null = null;

    try {
      const template = danmuStore.add(
        "text",
        {
          name: templateName,
          content: cues[0]!.text,
          ...templateStyle,
          durationMs: cues[0]!.durationMs
        },
        { select: false }
      );
      createdResourceId = template.id;
      if (binId !== null) {
        assetsStore.upsertAsset({ id: template.id, type: "text", binId, danmu: template });
      }

      const templateDefaults: Partial<TextDanmu> = {
        x: BAS_COMMON_DEFAULTS.x,
        y: BAS_COMMON_DEFAULTS.y,
        anchorX: BAS_TEXT_DEFAULTS.anchorX,
        anchorY: BAS_TEXT_DEFAULTS.anchorY,
        fontFamily: BAS_TEXT_DEFAULTS.fontFamily,
        fontSize: BAS_TEXT_DEFAULTS.fontSize,
        color: BAS_TEXT_DEFAULTS.color,
        opacity: BAS_TEXT_DEFAULTS.opacity,
        strokeWidth: BAS_TEXT_DEFAULTS.strokeWidth,
        strokeColor: BAS_TEXT_DEFAULTS.strokeColor,
        bold: BAS_TEXT_DEFAULTS.bold,
        textShadow: BAS_TEXT_DEFAULTS.textShadow,
        rotateZ: BAS_TEXT_DEFAULTS.rotateZ,
        ...templateStyle
      };

      const trackId = createTimelineId("track");
      const clips: TimelineResourceClip[] = cues.map(cue => {
        const overrides: Partial<TextDanmu> = { content: cue.text };
        if (cue.style) {
          for (const key of SUBTITLE_STYLE_KEYS) {
            const cueVal = cue.style[key];
            if (cueVal !== undefined && !Object.is(cueVal, templateDefaults[key])) {
              (overrides as Record<string, unknown>)[key] = cueVal;
            }
          }
        }

        const targetOpacity = cue.style?.opacity ?? (templateDefaults.opacity ?? BAS_TEXT_DEFAULTS.opacity);
        const fadePlan = buildFadeKeyframes(cue.durationMs, targetOpacity, cue.fade);
        if (fadePlan.startOpacity !== undefined) {
          overrides.opacity = fadePlan.startOpacity;
        }

        return {
          kind: "resource",
          id: createTimelineId("clip"),
          resourceId: template.id,
          name: cue.text.split("\n")[0]?.trim().slice(0, 32) || baseName,
          startTime: startOffsetMs + cue.startTimeMs,
          duration: cue.durationMs,
          trackId,
          overrides,
          keyframes: fadePlan.keyframes
        };
      });

      clips.sort((a, b) => a.startTime - b.startTime);

      tracks.value.push({
        id: trackId,
        name: trackName,
        type: "danmu",
        clips,
        visible: true,
        muted: false,
        locked: false,
        expanded: false
      });
      insertedTrackId = trackId;

      recalculateDuration();

      const errors: string[] = [];
      compileTimelineToBas(rootTracks.value, danmuStore.danmus, {
        onError: message => errors.push(message)
      });
      const importedClipIds = clips.map(clip => clip.id);
      const failure = errors.find(message => importedClipIds.some(clipId => message.includes(clipId)));
      if (failure) throw new Error(failure);

      setSelectedClip(clips[0]!.id);
      selectedKeyframeId.value = BASE_KEYFRAME_ID;
      danmuStore.select(template.id);

      return {
        trackId,
        templateResourceId: template.id,
        clipIds: importedClipIds
      };
    } catch (error) {
      if (insertedTrackId) {
        const idx = tracks.value.findIndex(track => track.id === insertedTrackId);
        if (idx !== -1) tracks.value.splice(idx, 1);
      }
      if (createdResourceId) {
        danmuStore.remove(createdResourceId);
      }
      recalculateDuration();
      throw error;
    }
  };

  return { importSubtitleCues };
};
