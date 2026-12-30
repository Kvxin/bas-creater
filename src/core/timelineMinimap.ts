import { getPixelsPerSecond, isBeatMarker, MAX_TIMELINE_ZOOM, MIN_TIMELINE_ZOOM } from "./timeline";
import { effectiveLabel, visibleLabelLanes } from "./timelineLabels";
import type { TimelineLabelColor, TimelineMarker, TimelineTrack, TimelineWorkAreaRange } from "@/types/timeline";

export const MIN_MINIMAP_THUMB_PX = 20;

export interface MinimapGeometry {
  totalContentDurationMs: number;
  viewportWidthPx: number;
  zoomScale: number;
  scrollLeft: number;
  minimapWidthPx: number;
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));
const pixelsPerMs = (zoom: number) => getPixelsPerSecond(zoom) / 1000;
const maxScroll = (g: MinimapGeometry) => Math.max(0, g.totalContentDurationMs * pixelsPerMs(g.zoomScale) - g.viewportWidthPx);

/** 最小滑窗仅改变可抓范围。用剩余行程作双向映射，最右端仍可到达。 */
export function computeMinimapViewportRect(g: MinimapGeometry) {
  const width = Math.max(0, g.minimapWidthPx);
  const travel = maxScroll(g);
  if (!travel || !width || g.viewportWidthPx <= 0) return { leftPx: 0, widthPx: width };
  const widthPx = Math.min(width, Math.max(MIN_MINIMAP_THUMB_PX, width * g.viewportWidthPx / (travel + g.viewportWidthPx)));
  return { leftPx: (width - widthPx) * clamp(g.scrollLeft, travel) / travel, widthPx };
}

export function resolveMinimapPanScrollLeft(g: MinimapGeometry & ({ leftPx: number } | { centerPx: number })) {
  const travel = maxScroll(g);
  if (g.minimapWidthPx <= 0 || !travel) return 0;
  if ("centerPx" in g) {
    return clamp(g.centerPx / g.minimapWidthPx * (travel + g.viewportWidthPx) - g.viewportWidthPx / 2, travel);
  }
  const range = g.minimapWidthPx - computeMinimapViewportRect(g).widthPx;
  return range > 0 ? clamp(g.leftPx / range * travel, travel) : clamp(g.scrollLeft, travel);
}

/** 以按下时的真实时间范围求解，不能拿放大后的抓手宽度反推时长。 */
export function resolveMinimapEdgeZoom(g: MinimapGeometry & { edge: "left" | "right"; deltaPx: number }) {
  const { totalContentDurationMs: duration, viewportWidthPx: viewport, minimapWidthPx: width } = g;
  const initial = { zoomScale: g.zoomScale, scrollLeft: clamp(g.scrollLeft, maxScroll(g)) };
  if (duration <= 0 || viewport <= 0 || width <= 0 || !g.deltaPx) return initial;
  const left = g.edge === "left";
  const start = initial.scrollLeft / pixelsPerMs(g.zoomScale);
  const span = Math.min(duration, viewport / pixelsPerMs(g.zoomScale));
  const anchor = left ? start + span : start;
  const maxSpan = left ? anchor : duration - anchor;
  const desired = span + (left ? -1 : 1) * g.deltaPx * duration / width;
  if (desired >= span && span >= maxSpan) return initial;
  const nextSpan = Math.min(maxSpan, Math.max(viewport / pixelsPerMs(MAX_TIMELINE_ZOOM), desired));
  const zoomScale = Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, viewport / nextSpan / pixelsPerMs(1)));
  const offset = anchor * pixelsPerMs(zoomScale) - (left ? viewport : 0);
  return { zoomScale, scrollLeft: clamp(offset, maxScroll({ ...g, zoomScale })) };
}

type ResourceType = "text" | "button" | "path" | "audio";
interface OverviewClip {
  row: number;
  startMs: number;
  durationMs: number;
  type: ResourceType | "camera" | "group";
  labelColor?: TimelineLabelColor;
  disabled?: boolean;
}

export function collectMinimapOverviewItems(
  tracks: readonly TimelineTrack[], markers: readonly TimelineMarker[], workArea: TimelineWorkAreaRange | null,
  resourceType?: (id: string) => ResourceType | undefined
) {
  const lanes = visibleLabelLanes(tracks);
  const clips: OverviewClip[] = [];
  lanes.forEach((lane, row) => {
    for (const clip of lane.clips) {
      const type = clip.kind !== "resource" ? clip.kind : lane.type === "audio" ? "audio" : resourceType?.(clip.resourceId) ?? "path";
      clips.push({ row, type, startMs: clip.startTime, durationMs: clip.duration,
        labelColor: effectiveLabel(lane, clip), disabled: clip.disabled });
    }
  });
  return {
    rows: lanes.length, clips, workArea,
    markers: markers.map(marker => ({ timeMs: marker.timeMs, beat: isBeatMarker(marker) }))
  };
}
