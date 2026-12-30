import { roundTimelineMs } from "@/core/timeline";
import { flattenTimelineClips, visitTimelineClips } from "@/core/timelineGroups";
import { isDanmuTrackEffectivelyVisible } from "@/core/timelineVisibility";
import type { TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";

export interface GroupPreviewOptions {
  path: readonly string[];
  mode: "isolated" | "context";
}

export interface ResolvedGroupTarget {
  group: TimelineGroupClip;
  offsetMs: number;
  ancestorsVisible: boolean;
  disabled: boolean;
}

export const resolveGroupTarget = (rootTracks: TimelineTrack[], path: readonly string[]): ResolvedGroupTarget | null => {
  let tracks = rootTracks;
  let offsetMs = 0;
  let ancestorsVisible = true;
  let disabled = false;
  let group: TimelineGroupClip | undefined;
  for (const id of path) {
    group = undefined;
    for (const track of tracks) {
      group = track.clips.find((clip): clip is TimelineGroupClip => clip.kind === "group" && clip.id === id);
      if (!group) continue;
      ancestorsVisible &&= isDanmuTrackEffectivelyVisible(tracks, track);
      break;
    }
    if (!group) return null;
    offsetMs += group.startTime;
    disabled ||= !!group.disabled;
    tracks = group.tracks;
  }
  return group ? { group, offsetMs, ancestorsVisible, disabled } : null;
};

/** 隐藏祖先时沿用局部导出的独立机位；上下文里其余图层仍需要根工程镜头。 */
export const scopedCameraTracks = (
  tracks: TimelineTrack[], target: ResolvedGroupTarget | null, includeContext = false
): TimelineTrack[] => {
  if (!target || target.ancestorsVisible) return tracks;
  const fallback: TimelineTrack = {
    id: "__scoped_export_root__", name: "", type: "danmu", visible: true, muted: false, locked: false,
    clips: [{ ...target.group, startTime: target.offsetMs, cameraPassthrough: false }]
  };
  return includeContext ? [...tracks, fallback] : [fallback];
};

// 父元素是 BAS 的 DOM 容器。隔离时随组外父级隐藏整条子链，避免残留旧舞台；
// 真正缺失、隐藏或循环的引用仍交给编译器诊断。
const isolateGroup = (tracks: TimelineTrack[], clips: TimelineResourceClip[]) => {
  const local = new Map(clips.map(clip => [clip.id, clip]));
  if (!clips.some(clip => clip.parentClipId && !local.has(clip.parentClipId))) return clips;
  const external = new Set(flattenTimelineClips(tracks).map(clip => clip.id));
  return clips.filter(clip => {
    let parent = clip.parentClipId;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      if (!local.has(parent)) return !external.has(parent);
      parent = local.get(parent)?.parentClipId;
    }
    return true;
  });
};

/** 仅筛选要编译的片段，不裁切动画。所有求值先用根时刻，仅在输出时平移隔离视图。 */
export const resolveGroupPreviewCompilation = (tracks: TimelineTrack[], options: GroupPreviewOptions) => {
  const target = resolveGroupTarget(tracks, options.path);
  if (!target || target.disabled) return { target: null, clips: [], cameraTracks: [], rebaseOffsetMs: 0 };
  const { group, offsetMs, ancestorsVisible } = target;
  const context = options.mode === "context";
  const cameraTracks = scopedCameraTracks(tracks, target, context);
  if (!context) {
    const clips = isolateGroup(tracks, flattenTimelineClips(group.tracks, offsetMs));
    return { target, clips, cameraTracks, rebaseOffsetMs: offsetMs };
  }

  const visible = flattenTimelineClips(tracks);
  if (!ancestorsVisible) visible.push(...flattenTimelineClips(group.tracks, offsetMs));
  const byId = new Map(visible.map(clip => [clip.id, clip]));
  const included = new Set<string>();
  const startMs = roundTimelineMs(offsetMs);
  const endMs = roundTimelineMs(offsetMs + group.duration);
  for (const clip of visible) {
    if (roundTimelineMs(clip.startTime) >= endMs || roundTimelineMs(clip.startTime + clip.duration) <= startMs) continue;
    let current: TimelineResourceClip | undefined = clip;
    while (current && !included.has(current.id)) {
      included.add(current.id);
      current = current.parentClipId ? byId.get(current.parentClipId) : undefined;
    }
  }
  const clips: TimelineResourceClip[] = [];
  if (ancestorsVisible) {
    for (const clip of visible) if (included.has(clip.id)) clips.push(clip);
  } else {
    // 补回隐藏分组时按根树顺序插回原位，同 zIndex 的图层依赖 BAS 定义顺序。
    visitTimelineClips(tracks, clip => {
      if (included.has(clip.id)) clips.push(byId.get(clip.id)!);
    });
  }
  return { target, clips, cameraTracks, rebaseOffsetMs: 0 };
};
