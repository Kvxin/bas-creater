import {
  CANVAS_MAX_SIZE,
  CANVAS_MIN_SIZE,
  clampCanvasDimension
} from "@/core/coordinates";
import {
  DEFAULT_TIMELINE_FPS,
  formatTimelineTime
} from "@/core/timeline";
import {
  PREVIEW_RULE_OF_THIRDS_PERCENTS,
  PREVIEW_SAFE_AREA_INSETS
} from "@/core/canvasSnap";
import type { TimelineDisplayMode } from "@/types/timeline";

export {
  CANVAS_MAX_SIZE,
  CANVAS_MIN_SIZE,
  PREVIEW_RULE_OF_THIRDS_PERCENTS,
  PREVIEW_SAFE_AREA_INSETS,
  clampCanvasDimension
};

// ---- 画布分辨率预设（快捷预设，用户可自定义任意宽高） ----
export const CANVAS_PRESETS = [
  {
    label: "800×450",
    aspect: "16:9",
    previewClass: "h-3 w-5",
    width: 800,
    height: 450
  },
  {
    label: "640×360",
    aspect: "16:9",
    previewClass: "h-3 w-5",
    width: 640,
    height: 360
  },
  {
    label: "1080×1920",
    aspect: "9:16",
    previewClass: "h-5 w-3",
    width: 1080,
    height: 1920
  },
  {
    label: "1920×1080",
    aspect: "16:9",
    previewClass: "h-3 w-5",
    width: 1920,
    height: 1080
  },
  { label: "1440×1080", aspect: "4:3", previewClass: "h-3 w-4", width: 1440, height: 1080 },
  { label: "1080×1080", aspect: "1:1", previewClass: "size-4", width: 1080, height: 1080 }
] as const;

export type CanvasPreset = (typeof CANVAS_PRESETS)[number];

// ---- 视图缩放预设 (Fit + 25% ~ 200%) ----
export const ZOOM_PRESETS = [25, 50, 75, 100, 150, 200] as const;

/** 视频/时间轴时间码显示：默认按参考帧率显示 HH:MM:SS:FF，并支持毫秒模式。 */
export const toPreviewTimecode = (
  timeMs: number,
  fps = DEFAULT_TIMELINE_FPS,
  mode: TimelineDisplayMode = "frames"
) =>
  formatTimelineTime(timeMs, {
    mode,
    fps,
    alwaysShowHours: true
  });
