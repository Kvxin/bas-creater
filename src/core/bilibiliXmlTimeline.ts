import type { BasImportObject } from "@/core/basImport";
import { compileTimelineToBas } from "@/core/compiler";
import { BAS_TEXT_DEFAULTS } from "@/core/danmuDefaults";
import { createDanmuByKey, createTextDanmu } from "@/core/danmuFactory";
import { roundKeyframeTime } from "@/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION } from "@/core/projectSchema";
import { createTimelineId, getTimelineDuration } from "@/core/timelineGroups";
import type { AnyDanmu, TextDanmu } from "@/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "@/types/timeline";

const newTrack = (name: string): TimelineTrack => ({
  id: createTimelineId("track"),
  name,
  type: "danmu",
  clips: [],
  visible: true,
  muted: false,
  locked: false,
  expanded: false
});

export interface XmlPlacement {
  name: string;
  group?: boolean;
  cursorMs?: number;
}

export interface XmlImportItem {
  mode: number;
  stimeMs: number;
  objects: BasImportObject[];
}

/** 先在独立轨道树上解析引用并校验，避免坏脚本、悬空父级或无效关键帧进入工程和撤销栈。 */
export function buildXmlTimeline(items: XmlImportItem[], { name, group = true, cursorMs }: XmlPlacement) {
  const origin = items[0]!.stimeMs;
  const start = cursorMs ?? origin;
  const resources: AnyDanmu[] = [];
  const templates = new Map<string, TextDanmu>();
  const clips: TimelineResourceClip[] = [];
  const sharedText = (object: BasImportObject) => {
    if (object.resource.type !== "text") throw new Error("Expected XML text");
    const {
      type,
      fontFamily = BAS_TEXT_DEFAULTS.fontFamily,
      fontSize,
      color,
      textShadow = BAS_TEXT_DEFAULTS.textShadow,
      ...overrides
    } = object.resource;
    const style = { fontFamily, fontSize, color, textShadow };
    const key = JSON.stringify([type, style]);
    let resource = templates.get(key);
    if (!resource) {
      resource = createTextDanmu({
        id: createTimelineId("asset"),
        name: `${name} · ${templates.size + 1}`,
        ...style,
        content: overrides.content,
        durationMs: object.durationMs
      });
      templates.set(key, resource);
      resources.push(resource);
    }
    return { resourceId: resource.id, overrides };
  };

  for (const { objects, mode, stimeMs } of items) {
    const ids = new Map(objects.map(object => [object.name, createTimelineId("clip")]));
    for (const object of objects) {
      const id = ids.get(object.name)!;
      const parentClipId = object.parentName ? ids.get(object.parentName) : undefined;
      const local = stimeMs - origin + (object.startTimeOffsetMs ?? 0);
      const clip = {
        kind: "resource" as const,
        id,
        trackId: "",
        name: object.name,
        startTime: roundKeyframeTime(group ? local : start + local),
        duration: object.durationMs,
        keyframes: object.keyframes.map(k => ({ ...k, properties: { ...k.properties }, id: createTimelineId("kf") })),
        ...(parentClipId ? { parentClipId } : {})
      };
      if (mode === 9) {
        const resource = createDanmuByKey(object.resource.type, {
          ...object.resource,
          id: createTimelineId("asset"),
          name: object.name,
          durationMs: object.durationMs
        });
        resources.push(resource);
        clips.push({ ...clip, resourceId: resource.id });
      } else {
        clips.push({ ...clip, ...sharedText(object) });
      }
    }
  }

  const tracks: TimelineTrack[] = [];
  for (const clip of clips.sort((a, b) => a.startTime - b.startTime)) {
    let track = tracks.find(t => {
      const last = t.clips[t.clips.length - 1]!;
      return roundKeyframeTime(last.startTime + last.duration) <= clip.startTime;
    });
    if (!track) {
      track = newTrack(`${name} · ${tracks.length + 1}`);
      tracks.push(track);
    }
    clip.trackId = track.id;
    track.clips.push(clip);
  }
  let result = tracks;
  if (group) {
    const outer = newTrack(name);
    outer.clips.push({
      kind: "group",
      id: createTimelineId("clip"),
      trackId: outer.id,
      name,
      tracks,
      startTime: start,
      duration: getTimelineDuration(tracks)
    });
    result = [outer];
  }
  const assets = resources.map(danmu => ({ id: danmu.id, type: danmu.type, binId: null, danmu }));
  normalizeProjectData({ version: PROJECT_VERSION, name, assets, bins: [], tracks: result });
  const errors: string[] = [];
  compileTimelineToBas(result, resources, { onError: message => errors.push(message) });
  if (errors.length) throw new Error(errors[0]);
  return { tracks: result, assets };
}
