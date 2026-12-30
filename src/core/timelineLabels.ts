import type { TimelineClip, TimelineLabelColor, TimelineTrack } from "@/types/timeline";
import { hasSoloDanmuTrack, isDanmuTrackEffectivelyVisible } from "./timelineVisibility";

export const TIMELINE_LABEL_COLORS: readonly TimelineLabelColor[] = [
  "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"
];

export const isTimelineLabelColor = (value: unknown): value is TimelineLabelColor =>
  TIMELINE_LABEL_COLORS.some(color => color === value);

export const effectiveLabel = (track: TimelineTrack, clip: TimelineClip) => clip.labelColor ?? track.labelColor;

/** 折叠不影响摄像机生效，隐藏父轨时跳过子轨。 */
export function visibleLabelLanes(tracks: readonly TimelineTrack[]) {
  const solo = hasSoloDanmuTrack(tracks);
  const lanes: TimelineTrack[] = [];
  for (const track of tracks) {
    if (!isDanmuTrackEffectivelyVisible(tracks, track, solo)) continue;
    lanes.push(track);
    for (const sub of track.subTracks ?? []) if (sub.visible) lanes.push(sub);
  }
  return lanes;
}
