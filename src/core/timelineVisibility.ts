import type { TimelineTrack } from "@/types/timeline";

/** 判断当前轨道列表是否存在激活独奏（Solo）的音频轨道。 */
export const hasSoloAudioTrack = (tracks: ReadonlyArray<TimelineTrack>): boolean =>
  tracks.some((track) => track.type === "audio" && Boolean(track.solo));

/** 当前层级是否启用了弹幕轨道视觉独奏。摄像机子轨道不参与独奏集合。 */
export const hasSoloDanmuTrack = (tracks: ReadonlyArray<TimelineTrack>): boolean =>
  tracks.some((track) => track.kind !== "camera" && track.type === "danmu" && Boolean(track.solo));

/** 统一判断弹幕轨道是否应参与当前层级的预览、导出和时间轴显示。 */
export const isDanmuTrackEffectivelyVisible = (
  tracks: ReadonlyArray<TimelineTrack>,
  track: TimelineTrack,
  hasSolo = hasSoloDanmuTrack(tracks)
): boolean => {
  if (!track.visible) return false;
  if (track.kind === "camera" || track.type === "audio") return true;
  return !hasSolo || (track.type === "danmu" && Boolean(track.solo));
};

/** 统一轨道有效可听性判断，确保音频独奏与弹幕视觉独奏互不干扰。 */
export const isAudioTrackAudible = (tracks: ReadonlyArray<TimelineTrack>, track: TimelineTrack): boolean => {
  if (track.muted) return false;
  if (track.type !== "audio") return track.visible;
  if (hasSoloAudioTrack(tracks)) return Boolean(track.solo);
  return true;
};
