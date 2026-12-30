import { clampCanvasDimension, DEFAULT_COORDINATE_REFERENCE, type CoordinateReferenceSize } from "./coordinates";
import { clampTimelineFps, DEFAULT_TIMELINE_FPS } from "./timeline";

export interface EditorWorkspaceLayout {
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  timelineExpanded: boolean;
  /** Omitted until the expanded timeline is manually resized. */
  expandedHeight?: number;
}

export const DEFAULT_WORKSPACE_LAYOUT: EditorWorkspaceLayout = {
  leftWidth: 300,
  rightWidth: 280,
  bottomHeight: 280,
  leftCollapsed: false,
  rightCollapsed: false,
  timelineExpanded: false
};

export interface EditorCreationPreferences {
  defaultCanvas: CoordinateReferenceSize;
  defaultFps: number;
  defaultClipDurationMs: number;
  defaultFontSizeUnit: "percent" | "px";
}

export const DEFAULT_CREATION_PREFERENCES: EditorCreationPreferences = {
  defaultCanvas: { ...DEFAULT_COORDINATE_REFERENCE },
  defaultFps: DEFAULT_TIMELINE_FPS,
  defaultClipDurationMs: 5000,
  defaultFontSizeUnit: "px"
};

export const MIN_CLIP_PREFERENCE_MS = 500;
export const MAX_CLIP_PREFERENCE_MS = 60000;
const LEFT_MIN = 180;
const RIGHT_MIN = 210;
const SIDE_MAX = 600;
const TIMELINE_MIN = 100;

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const finite = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const pixels = (value: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Math.min(max, Math.max(min, Math.round(value)));

export function sanitizeWorkspaceLayout(value: unknown): EditorWorkspaceLayout {
  const layout = fields(value);
  const defaults = DEFAULT_WORKSPACE_LAYOUT;
  return {
    leftWidth: pixels(finite(layout.leftWidth, defaults.leftWidth), LEFT_MIN, SIDE_MAX),
    rightWidth: pixels(finite(layout.rightWidth, defaults.rightWidth), RIGHT_MIN, SIDE_MAX),
    bottomHeight: pixels(finite(layout.bottomHeight, defaults.bottomHeight), TIMELINE_MIN),
    leftCollapsed: layout.leftCollapsed === true,
    rightCollapsed: layout.rightCollapsed === true,
    timelineExpanded: layout.timelineExpanded === true,
    ...(finite(layout.expandedHeight, 0) > 0
      ? { expandedHeight: pixels(Number(layout.expandedHeight), TIMELINE_MIN) } : {})
  };
}

/** Clamp the view only. Narrow windows must never overwrite the user's preferred sizes. */
export function computeVisibleWorkspaceLayout(layout: EditorWorkspaceLayout, width: number, height: number, sceneMode = false) {
  // 6px outer gutters and dividers, 48px title bar. Reserve room for the two-row playback bar.
  const w = Math.max(0, Math.floor(finite(width, 0)));
  const h = Math.max(0, Math.floor(finite(height, 0)));
  const sideSpace = w - 12 - 360;
  const compact = sideSpace < LEFT_MIN + RIGHT_MIN + 12;
  const showLeft = !layout.leftCollapsed && (!compact || layout.rightCollapsed) && sideSpace >= LEFT_MIN + 6;
  const showRight = !layout.rightCollapsed && (!compact || layout.leftCollapsed) && sideSpace >= RIGHT_MIN + 6;
  const leftMax = showLeft ? Math.min(SIDE_MAX, sideSpace - 6 - (showRight ? RIGHT_MIN + 6 : 0)) : 0;
  const leftWidth = pixels(layout.leftWidth, LEFT_MIN, leftMax);
  const rightMax = showRight ? Math.min(SIDE_MAX, sideSpace - 6 - (showLeft ? leftWidth + 6 : 0)) : 0;
  const rightWidth = pixels(layout.rightWidth, RIGHT_MIN, rightMax);
  // The 3D scene has its own controls and needs vertical space around the camera handles.
  const previewMinHeight = sceneMode ? 322 : 180;
  const availableHeight = Math.max(0, h - 66 - previewMinHeight);
  const normalMax = Math.min(Math.floor(h * 0.5), availableHeight);
  const normalHeight = pixels(layout.bottomHeight, TIMELINE_MIN, normalMax);
  const bottomMax = layout.timelineExpanded ? Math.min(Math.floor(h * 0.72), availableHeight) : normalMax;
  const bottomMin = Math.min(layout.timelineExpanded ? normalHeight + 1 : TIMELINE_MIN, bottomMax);
  // A saved expanded size can be smaller than the normal height after changing displays.
  const expandedHeight = layout.expandedHeight && layout.expandedHeight > normalHeight ? layout.expandedHeight : bottomMax;
  return {
    leftWidth, rightWidth, bottomHeight: layout.timelineExpanded ? Math.min(expandedHeight, bottomMax) : normalHeight,
    leftMin: Math.min(LEFT_MIN, leftMax), leftMax,
    rightMin: Math.min(RIGHT_MIN, rightMax), rightMax,
    bottomMin, bottomMax,
    compact
  };
}

export function sanitizeCreationPreferences(value: unknown): EditorCreationPreferences {
  const prefs = fields(value);
  const canvas = fields(prefs.defaultCanvas);
  const defaults = DEFAULT_CREATION_PREFERENCES;
  return {
    defaultCanvas: {
      width: clampCanvasDimension(finite(canvas.width, defaults.defaultCanvas.width)),
      height: clampCanvasDimension(finite(canvas.height, defaults.defaultCanvas.height))
    },
    defaultFps: clampTimelineFps(finite(prefs.defaultFps, defaults.defaultFps)),
    defaultClipDurationMs: pixels(finite(prefs.defaultClipDurationMs, defaults.defaultClipDurationMs),
      MIN_CLIP_PREFERENCE_MS, MAX_CLIP_PREFERENCE_MS),
    defaultFontSizeUnit: prefs.defaultFontSizeUnit === "percent" ? "percent" : "px"
  };
}
