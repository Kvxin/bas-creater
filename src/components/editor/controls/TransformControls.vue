<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CSSProperties } from 'vue'
import type { AnyDanmu } from '@/types/danmu'
import type { TimelineClip } from '@/types/timeline'
import { useI18n } from 'vue-i18n'
import { Pentagon, RotateCw, Spline, Trash2 } from "lucide-vue-next";
import { unprojectScreenDanmuChanges, type CameraSceneContext } from '@/core/camera'
import { evaluateClipZAtTime, KEYFRAME_TOLERANCE_MS } from '@/core/keyframes'
import {
  buildClipMotionPath,
  constrainMotionPathDragPoint,
  projectWorldPositionToCanvas,
  type MotionPathWaypoint,
  type MotionPathWaypointOverride
} from '@/core/motionPath'
import { basNameForClip, buttonScaleRigNameForClip } from '@/core/compiler'
import { ANCHOR_GRID_PRESETS, snapAnchorToGrid } from '@/core/canvasAnchor'
import { resolveTextAnchorSize } from '@/utils/textMeasure'
import {
  computeCanvasAlignment,
  resolveCanvasAlignmentPercentUpdates,
  type CanvasAlignAction,
  type CanvasAlignTarget,
  type CanvasBoundsItem
} from '@/core/canvasAlign'
import {
  computeCanvasSnap,
  computeUnionCanvasBounds,
  filterCanvasSnapReferenceItems,
  type CanvasBoundsRect,
  type CanvasSnapLine,
  type CanvasSnapTargetRect
} from '@/core/canvasSnap'
import {
  buildActualElementTransform,
  isDanmuCanvasTransformUnsupported,
  normalizeMeasuredDanmuRect,
  resolveCanvasDraftTransformFields
} from '@/core/canvasTransform'
import {
  constrainPathDragPoint,
  getSvgPathSegmentPreviews,
  getSvgPathSubpathStates,
  insertSvgPathNodeAtSegment,
  parseEditableSvgPath,
  parseViewBox,
  projectPathPointToCanvas,
  removeSvgPathNode,
  toggleSvgPathClosed,
  toggleSvgPathSegmentCurve,
  unprojectCanvasPointToPath,
  updateSvgPathPoint,
  type PathCanvasViewport,
  type SvgPathPoint,
  type SvgPathPointRole
} from '@/core/svgPath'
import {
  computeLayerZIndexChanges,
  filterActiveCanvasItems,
  findHitItemsAtCanvasPoint,
  getEffectiveZIndex,
  resolveNextLayerBelowClipId,
  sortCanvasOverlayItems,
  type CanvasLayerAction,
} from '@/core/canvasZOrder'
import { useContextMenuStore } from '@/stores/contextMenu'
import { useTimelineStore } from '@/stores/timeline'
import { isEditableEventTarget, isNavigationKeyReserved } from '@/utils/keyboard'
import { useHistoryNudge } from '@/composables/useProjectHistory'
import { editorShortcut } from '@/core/shortcuts'
import { canvasNudgeDelta, filterNudgeRoots, nudgePathAnchor, nudgePosition, type CanvasNudgeTarget } from '@/core/canvasNudge'

const { t } = useI18n()
const timelineStore = useTimelineStore()
const runNudge = useHistoryNudge()
const contextMenu = useContextMenuStore()

const MIN_SCALE = 0.1
const MIN_MEASURED_SIZE = 2
const HANDLE_HIT_SCREEN_SIZE = 20
const ROTATION_HANDLE_SCREEN_OFFSET = 28
const SNAP_SCREEN_THRESHOLD = 8
const ROTATION_SNAP_STEP = 90
const ROTATION_SNAP_THRESHOLD = 5

type Corner = 'nw' | 'ne' | 'se' | 'sw'
type ActiveGesture =
  | DragGesture
  | ChildDragGesture
  | ScaleGesture
  | RotateGesture
  | AnchorGesture
  | PathNodeGesture
  | MotionPathWaypointGesture
  | null

interface MotionPathContext {
  clip: Extract<TimelineClip, { kind: 'resource' }>
  resource: AnyDanmu
  cameraScene?: CameraSceneContext
  trackLocked?: boolean
}

interface TransformOverlayItem {
  clipId: string
  danmu: AnyDanmu
  parentClipId?: string
  /** 导出时由隐藏 text 支架承载摄像机旋转的 button/path，选框只能按实际渲染矩形测量。 */
  cameraRig?: boolean
  /** 片段在当前播放头时刻是否处于可见区间。 */
  activeAtPlayhead?: boolean
  /** 片段所在轨道是否锁定。 */
  trackLocked?: boolean
  /** 附加打字机特效时用于画布双击内联编辑的完整源文本（避免误用局部截断帧覆盖原文）。 */
  editableText?: string
}

interface ElementRect {
  width: number
  height: number
}

interface Point {
  x: number
  y: number
}

interface DraftTransform {
  x: number
  y: number
  width: number
  height: number
  scale: number
  rotateX: number
  rotateY: number
  rotateZ: number
  anchorX: number
  anchorY: number
}

interface GestureSnapshot extends DraftTransform {
  clipId: string
}

interface CapturedGesture {
  pointerId: number
}

interface DragGesture extends CapturedGesture {
  type: 'drag'
  startPoint: Point
  snapshots: GestureSnapshot[]
  startBounds: CanvasBoundsRect
  snapTargets: CanvasSnapTargetRect[]
  moved: boolean
}

interface ChildDragSnapshot {
  clipId: string
  startDraft: DraftTransform
  element: HTMLElement
  transform: DOMMatrix
  inverseParent: DOMMatrix
  parentWidth: number
  parentHeight: number
  canvasWidth: number
  canvasHeight: number
  inlineTransform: string
  inlinePriority: string
  localX: number
  localY: number
}

interface ChildDragGesture extends CapturedGesture {
  type: 'child-drag'
  startPoint: Point
  snapshots: ChildDragSnapshot[]
  valid: boolean
  moved: boolean
}

interface ScaleGesture extends CapturedGesture {
  type: 'scale'
  clipId: string
  corner: Corner
  startDraft: DraftTransform
  center: Point
  startDistance: number
}

interface RotateGesture extends CapturedGesture {
  type: 'rotate'
  clipId: string
  startDraft: DraftTransform
  pivot: Point
  startAngle: number
}

interface AnchorGesture extends CapturedGesture {
  type: 'anchor'
  clipId: string
  startDraft: DraftTransform
  center: Point
  handle: Point
  startClient: Point
  snappedIndex: number
  moved: boolean
}

interface PathNodeGesture extends CapturedGesture {
  type: 'path-node'
  clipId: string
  segmentIndex: number
  role: SvgPathPointRole
  viewport: PathCanvasViewport
  startD: string
  startPathPoint: SvgPathPoint
  startPointer: Point
  moved: boolean
}

interface MotionPathWaypointGesture extends CapturedGesture {
  type: 'motion-path-waypoint'
  clipId: string
  waypointId: string
  isBase: boolean
  timeMs: number
  absoluteTimeMs: number
  worldZ: number
  startScreenPoint: Point
  pointerOffset: Point
  startWorldX: string
  startWorldY: string
  startDraft: DraftTransform | null
  syncsCurrentDraft: boolean
  cameraScene?: CameraSceneContext
  threeD: boolean
  moved: boolean
}

interface TextEditorState {
  clipId: string
  field: 'content' | 'text'
  value: string
}

interface PathEditorState {
  clipId: string
  draftD: string
  selectedSegmentIndex: number | null
  selectedEdgeSegmentIndex: number | null
}

interface MarqueeState {
  startX: number
  startY: number
  currentX: number
  currentY: number
  additive: boolean
  baseSelection: string[]
}

const props = defineProps<{
  items: TransformOverlayItem[]
  smartGuidesEnabled: boolean
  selectedClipId: string | null
  selectedClipIds: string[]
  containerWidth: number
  containerHeight: number
  canvasScale: number
  motionPathContext?: MotionPathContext | null
  selectedKeyframeId?: string | null
  currentTimeMs?: number
  keyframeToleranceMs?: number
}>()

const emit = defineEmits<{
  (e: 'gesture-change', active: boolean): void
  (e: 'select', payload: { clipIds: string[]; primaryClipId: string | null; primaryDanmuId: string | null }): void
  (e: 'commit', updates: Array<{ clipId: string; changes: Partial<AnyDanmu> }>): void
  (e: 'nudge', targets: CanvasNudgeTarget[], delta: Point): void
  (e: 'select-motion-path-waypoint', payload: { clipId: string; waypointId: string; absoluteTimeMs: number }): void
  (
    e: 'commit-motion-path-waypoint',
    payload: { clipId: string; waypointId: string; isBase: boolean; worldX?: string; worldY?: string }
  ): void
}>()

const overlayRootRef = ref<HTMLElement | null>(null)
const stageFocus = ref<HTMLElement | null>(null)
let focusedWaypointClipId: string | null = null

function focusStage(waypointClipId: string | null = null) {
  focusedWaypointClipId = waypointClipId
  stageFocus.value?.focus({ preventScroll: true })
}

function blurStage() {
  if (document.activeElement === stageFocus.value) stageFocus.value?.blur()
  focusedWaypointClipId = null
}
const textEditorRef = ref<HTMLTextAreaElement | null>(null)
const activeGesture = ref<ActiveGesture>(null)
watch(() => !!activeGesture.value, active => emit('gesture-change', active))
const selectedClipIds = ref<string[]>([])
const drafts = ref<Record<string, DraftTransform>>({})
const unsupportedTransforms = ref<Set<string>>(new Set())
const marquee = ref<MarqueeState | null>(null)
const textEditor = ref<TextEditorState | null>(null)
const pathEditor = ref<PathEditorState | null>(null)
const motionPathDragOverride = ref<(MotionPathWaypointOverride & { clipId: string }) | null>(null)
const pathSvgRects = ref<Record<string, { left: number; top: number; width: number; height: number }>>({})
const snapLines = ref<CanvasSnapLine[]>([])
const parentReferenceBoxStyle = ref<CSSProperties | null>(null)
const penetrationCycle = ref<{ clipId: string } | null>(null)

const overlayElements = new Map<string, HTMLElement>()
const actualElements = new Map<string, HTMLElement>()
const actualInnerElements = new Map<string, HTMLElement>()
const gestureInlineTransformBackups = new Map<
  string,
  {
    element: HTMLElement
    transform: string
    priority: string
    animationName: string
    animationNamePriority: string
  }
>()

let mutationObserver: MutationObserver | null = null
let observedStageElement: HTMLElement | null = null
let mounted = false
let syncFrame = 0
let waypointMoveFrame = 0
let anchorMoveFrame = 0
let pendingAnchorMove: PointerEvent | null = null
let pendingWaypointMove: { pointerId: number; clientX: number; clientY: number; shiftKey: boolean } | null = null

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const round = (value: number, digits = 4) => Number(value.toFixed(digits))
const clampScale = (value: number) => Math.max(MIN_SCALE, value)
const getCanvasScale = () => props.canvasScale || 1
const getInverseCanvasScale = () => 1 / getCanvasScale()
const getLogicalSnapThreshold = () => SNAP_SCREEN_THRESHOLD * getInverseCanvasScale()

const allItemByClipId = computed(() => new Map(props.items.map((item) => [item.clipId, item])))
const activeItems = computed(() => filterActiveCanvasItems(props.items))
const sortedActiveItems = computed(() => sortCanvasOverlayItems(activeItems.value))
const itemByClipId = computed(() => new Map(sortedActiveItems.value.map((item) => [item.clipId, item])))
const selectedClipIdSet = computed(() => new Set(selectedClipIds.value))
const activeSelectedClipIds = computed(() =>
  selectedClipIds.value.filter((clipId) => itemByClipId.value.has(clipId))
)
const activeSelectedClipIdSet = computed(() => new Set(activeSelectedClipIds.value))

const primarySelectedClipId = computed(() => {
  return activeSelectedClipIds.value.length === 1 ? activeSelectedClipIds.value[0] ?? null : null
})

const selectedDraft = computed(() => {
  const clipId = primarySelectedClipId.value
  return clipId ? getDraft(clipId) : null
})

const isClipLocked = (clipId: string) => Boolean(allItemByClipId.value.get(clipId)?.trackLocked)

const selectedTransformSupported = computed(() =>
  activeSelectedClipIds.value.every(
    (clipId) =>
      !unsupportedTransforms.value.has(clipId) &&
      !itemByClipId.value.get(clipId)?.parentClipId &&
      !isClipLocked(clipId)
  )
)

const selectedSupportsTextTransform = computed(() => {
  const clipId = primarySelectedClipId.value
  return clipId ? itemByClipId.value.get(clipId)?.danmu.type === 'text' : false
})

/** 当前多选中可参与画布对齐/分布的顶层可见未锁定元素列表。 */
const alignableClipIds = computed(() =>
  activeSelectedClipIds.value.filter((clipId) => {
    const item = itemByClipId.value.get(clipId)
    if (!item || item.parentClipId || item.trackLocked || item.activeAtPlayhead === false) return false
    if (unsupportedTransforms.value.has(clipId)) return false
    return Boolean(getDraft(clipId))
  })
)

function alignSelection(action: CanvasAlignAction, target: CanvasAlignTarget = 'selection'): boolean {
  const targetIds = alignableClipIds.value
  const boundsItems: CanvasBoundsItem[] = []
  const initialDrafts = new Map<string, DraftTransform>()
  for (const clipId of targetIds) {
    const draft = getDraft(clipId)
    if (!draft) continue
    const aabb = getDraftAabb(draft)
    boundsItems.push({
      clipId,
      left: aabb.left,
      top: aabb.top,
      right: aabb.right,
      bottom: aabb.bottom,
    })
    initialDrafts.set(clipId, cloneDraft(draft))
  }

  const deltas = computeCanvasAlignment(boundsItems, action, {
    target,
    canvasBounds: {
      left: 0,
      top: 0,
      right: props.containerWidth,
      bottom: props.containerHeight,
    },
  })
  if (!deltas.length) return false

  const resolvedUpdates = resolveCanvasAlignmentPercentUpdates(deltas, initialDrafts, {
    width: props.containerWidth,
    height: props.containerHeight,
  })
  if (!resolvedUpdates.length) return false

  const commitPayload: Array<{ clipId: string; changes: Partial<AnyDanmu> }> = []
  for (const update of resolvedUpdates) {
    const item = itemByClipId.value.get(update.clipId)
    const initial = initialDrafts.get(update.clipId)
    if (!item || !initial || item.trackLocked) continue
    applyGestureDraft(update.clipId, {
      ...initial,
      x: update.nextX,
      y: update.nextY,
    })
    commitPayload.push({
      clipId: update.clipId,
      changes: update.changes,
    })
  }

  if (!commitPayload.length) {
    restoreGestureInlineTransforms()
    return false
  }
  emit('commit', commitPayload)
  return true
}

const percentToPixels = (val: number | string | undefined, dimension: 'x' | 'y'): number => {
  const size = dimension === 'x' ? props.containerWidth : props.containerHeight

  if (val == null) return 0

  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (trimmed.endsWith('%')) {
      const percent = parseFloat(trimmed)
      return Number.isFinite(percent) ? (percent / 100) * size : 0
    }
    const numericValue = parseFloat(trimmed)
    return Number.isFinite(numericValue) ? numericValue : 0
  }

  return Number.isFinite(val) ? val : 0
}

const pixelsToPercent = (px: number, dimension: 'x' | 'y'): number => {
  const size = dimension === 'x' ? props.containerWidth : props.containerHeight
  return size > 0 && Number.isFinite(px) ? (px / size) * 100 : 0
}



const cloneDraft = (draft: DraftTransform): DraftTransform => ({ ...draft })

const resolveFontSizePx = (danmu: AnyDanmu): number => {
  const raw = danmu.type === 'text'
    ? danmu.fontSize
    : danmu.type === 'button'
      ? danmu.fontSize
      : undefined

  const fallbackPx = 25

  if (typeof raw === 'number') {
    return raw
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase()

    if (trimmed.endsWith('%')) {
      const parsedPercent = parseFloat(trimmed)
      return Number.isFinite(parsedPercent) ? (parsedPercent / 100) * props.containerWidth : fallbackPx
    }

    if (trimmed.endsWith('px')) {
      const parsedPx = parseFloat(trimmed)
      return Number.isFinite(parsedPx) ? parsedPx : fallbackPx
    }

    const parsed = parseFloat(trimmed)
    return Number.isFinite(parsed) ? parsed : fallbackPx
  }

  return fallbackPx
}

const parseDimension = (
  value: number | string | undefined,
  dimension: 'x' | 'y',
  fallback: number
) => {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.endsWith('%')) {
      const parsedPercent = parseFloat(trimmed)
      const size = dimension === 'x' ? props.containerWidth : props.containerHeight
      return Number.isFinite(parsedPercent) ? (parsedPercent / 100) * size : fallback
    }
    const parsed = parseFloat(trimmed)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

const estimateElementSize = (danmu: AnyDanmu): ElementRect => {
  if (danmu.type === 'text') {
    const content = danmu.content ?? ''
    const fontSize = resolveFontSizePx(danmu)
    return {
      width: Math.max(50, content.length * fontSize * 0.6),
      height: Math.max(24, fontSize * 1.2),
    }
  }

  if (danmu.type === 'path') {
    const vb = danmu.viewBox ? parseViewBox(danmu.viewBox) : null
    return {
      width: Math.max(24, parseDimension(danmu.width, 'x', vb?.[2] ?? 120)),
      height: Math.max(24, parseDimension(danmu.height, 'y', vb?.[3] ?? 80)),
    }
  }

  if (danmu.type === 'button') {
    const text = danmu.text ?? ''
    const fontSize = resolveFontSizePx(danmu)
    return {
      width: Math.max(60, text.length * fontSize + 40),
      height: Math.max(32, fontSize + 20),
    }
  }

  const text = (danmu as any).text ?? ''
  return {
    width: Math.max(80, text.length * 14 + 40),
    height: 36,
  }
}

const measureElementRect = (element: HTMLElement | null): ElementRect | null => {
  if (!element) return null

  // Use layout size only. getBoundingClientRect() includes BAS transform,
  // editor zoom, and the draft scale, which would be multiplied again below.
  const width = Math.max(element.offsetWidth, element.clientWidth)
  const height = Math.max(element.offsetHeight, element.clientHeight)

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < MIN_MEASURED_SIZE ||
    height < MIN_MEASURED_SIZE
  ) {
    return null
  }

  return { width, height }
}

const resolveElementRect = (
  item: TransformOverlayItem,
  measurementTarget: HTMLElement | null,
  currentDraft: DraftTransform | undefined
): ElementRect => {
  const measuredRect = measureElementRect(measurementTarget)
  if (measuredRect) return normalizeMeasuredDanmuRect(item.danmu, measuredRect)

  if (
    currentDraft &&
    currentDraft.width >= MIN_MEASURED_SIZE &&
    currentDraft.height >= MIN_MEASURED_SIZE
  ) {
    return {
      width: currentDraft.width,
      height: currentDraft.height,
    }
  }

  return estimateElementSize(item.danmu)
}

const createDraft = (danmu: AnyDanmu, rect: ElementRect): DraftTransform => ({
  x: percentToPixels(danmu.x, 'x'),
  y: percentToPixels(danmu.y, 'y'),
  width: rect.width,
  height: rect.height,
  scale: clampScale(danmu.scale ?? 1),
  ...resolveCanvasDraftTransformFields(danmu),
})

function getDraft(clipId: string) {
  return drafts.value[clipId] ?? null
}

function rotatePoint(x: number, y: number, degrees: number): Point {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
  }
}

function unrotatePoint(x: number, y: number, degrees: number): Point {
  return rotatePoint(x, y, -degrees)
}

function getDraftPoint(draft: DraftTransform, relX: number, relY: number): Point {
  const localX = (relX - draft.anchorX) * draft.width * draft.scale
  const localY = (relY - draft.anchorY) * draft.height * draft.scale
  const rotated = rotatePoint(localX, localY, draft.rotateZ)
  return {
    x: draft.x + rotated.x,
    y: draft.y + rotated.y,
  }
}

function getDraftCenter(draft: DraftTransform): Point {
  return getDraftPoint(draft, 0.5, 0.5)
}

function getAnchorPointForCenter(
  center: Point,
  draft: DraftTransform,
  anchorX = draft.anchorX,
  anchorY = draft.anchorY,
  scale = draft.scale,
  rotateZ = draft.rotateZ
): Point {
  const localX = (0.5 - anchorX) * draft.width * scale
  const localY = (0.5 - anchorY) * draft.height * scale
  const rotated = rotatePoint(localX, localY, rotateZ)
  return {
    x: center.x - rotated.x,
    y: center.y - rotated.y,
  }
}

function getDraftCorners(draft: DraftTransform) {
  return {
    nw: getDraftPoint(draft, 0, 0),
    ne: getDraftPoint(draft, 1, 0),
    se: getDraftPoint(draft, 1, 1),
    sw: getDraftPoint(draft, 0, 1),
  } satisfies Record<Corner, Point>
}

function getDraftAabb(draft: DraftTransform) {
  const corners = Object.values(getDraftCorners(draft))
  const xs = corners.map((point) => point.x)
  const ys = corners.map((point) => point.y)
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
    centerX: (Math.min(...xs) + Math.max(...xs)) / 2,
    centerY: (Math.min(...ys) + Math.max(...ys)) / 2,
  }
}

function getBoundsStyle(draft: DraftTransform): CSSProperties {
  const center = getDraftCenter(draft)
  const width = Math.max(1, draft.width * draft.scale)
  const height = Math.max(1, draft.height * draft.scale)

  return {
    left: `${center.x - width / 2}px`,
    top: `${center.y - height / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
    transform: `rotate(${draft.rotateZ}deg)`,
  }
}

// 超画幅路径保留真实变换基点。只裁切舞台外的拾取区和辅助图层。
function isOversizedPath(clipId: string, draft: DraftTransform) {
  return itemByClipId.value.get(clipId)?.danmu.type === 'path' &&
    draft.width * draft.scale > props.containerWidth && draft.height * draft.scale > props.containerHeight &&
    !draft.rotateZ && !draft.anchorX && !draft.anchorY
}

const clipSelectionToStage = computed(() => Boolean(primarySelectedClipId.value && selectedDraft.value &&
  isOversizedPath(primarySelectedClipId.value, selectedDraft.value)))

function getOverlayStyle(clipId: string, stackOrder?: number): CSSProperties {
  const draft = getDraft(clipId)
  if (!draft) return { display: 'none' }
  const clipPath = isOversizedPath(clipId, draft)
    ? `inset(${[
        -draft.y / draft.scale,
        draft.width - (props.containerWidth - draft.x) / draft.scale,
        draft.height - (props.containerHeight - draft.y) / draft.scale,
        -draft.x / draft.scale,
      ].map(value => `${Math.max(0, value)}px`).join(' ')})`
    : undefined
  return {
    clipPath,
    left: `${draft.x - draft.width * draft.anchorX}px`,
    top: `${draft.y - draft.height * draft.anchorY}px`,
    width: `${draft.width}px`,
    height: `${draft.height}px`,
    transformOrigin: `${draft.anchorX * 100}% ${draft.anchorY * 100}%`,
    transform: `rotate(${draft.rotateZ}deg) scale(${draft.scale})`,
    ...(stackOrder !== undefined ? { zIndex: stackOrder } : {}),
  }
}

function getHandlePositionStyle(point: Point, size = HANDLE_HIT_SCREEN_SIZE): CSSProperties {
  const logicalSize = size * getInverseCanvasScale()
  return {
    left: `${point.x}px`,
    top: `${point.y}px`,
    width: `${logicalSize}px`,
    height: `${logicalSize}px`,
    marginLeft: `${-logicalSize / 2}px`,
    marginTop: `${-logicalSize / 2}px`,
  }
}

function getCornerCursor(corner: Corner, rotateZ: number) {
  const baseAngle = corner === 'ne' || corner === 'sw' ? 45 : -45
  const normalized = ((baseAngle + rotateZ) % 180 + 180) % 180
  if (normalized < 22.5 || normalized >= 157.5) return 'ew-resize'
  if (normalized < 67.5) return 'nesw-resize'
  if (normalized < 112.5) return 'ns-resize'
  return 'nwse-resize'
}

function canEditPathNodes(clipId: string): boolean {
  const item = itemByClipId.value.get(clipId)
  if (!item || item.danmu.type !== 'path') return false
  if (item.parentClipId || item.cameraRig || item.trackLocked || item.activeAtPlayhead === false) return false
  if (unsupportedTransforms.value.has(clipId)) return false
  return parseEditableSvgPath(item.danmu.d ?? '').nodes.length > 0
}

function resolvePathCanvasViewport(clipId: string): PathCanvasViewport | null {
  const item = itemByClipId.value.get(clipId)
  if (!item || item.danmu.type !== 'path') return null
  const draft = getDraft(clipId)
  const svgRect = pathSvgRects.value[clipId]
  const box = svgRect ?? (draft
    ? {
        left: draft.x,
        top: draft.y,
        width: Math.max(1, draft.width * draft.scale),
        height: Math.max(1, draft.height * draft.scale),
      }
    : null)
  if (!box) return null
  const viewBox = item.danmu.viewBox ? parseViewBox(item.danmu.viewBox) : null
  return {
    ...box,
    viewBox,
    fallbackScale: draft?.scale ?? item.danmu.scale ?? 1,
  }
}

function resolveSelectedPathSelection(
  d: string,
  preferredNodeIndex: number | null,
  preferredEdgeIndex: number | null
) {
  const model = parseEditableSvgPath(d)
  const segmentPreviews = getSvgPathSegmentPreviews(d)
  const selectedNode =
    preferredNodeIndex !== null
      ? model.nodes.find((node) => node.segmentIndex === preferredNodeIndex) ?? null
      : null
  const selectedEdgeSegmentIndex =
    preferredEdgeIndex !== null && segmentPreviews.some((seg) => seg.segmentIndex === preferredEdgeIndex)
      ? preferredEdgeIndex
      : null
  return {
    model,
    segmentPreviews,
    selectedSegmentIndex: selectedNode?.segmentIndex ?? null,
    selectedEdgeSegmentIndex,
  }
}

const pathNodeView = computed(() => {
  const editor = pathEditor.value
  if (!editor || textEditor.value) return null
  if (!canEditPathNodes(editor.clipId)) return null
  const viewport = resolvePathCanvasViewport(editor.clipId)
  if (!viewport) return null
  const { model, segmentPreviews, selectedSegmentIndex, selectedEdgeSegmentIndex } = resolveSelectedPathSelection(
    editor.draftD,
    editor.selectedSegmentIndex,
    editor.selectedEdgeSegmentIndex
  )
  if (!model.nodes.length) return null

  const subpathStates = getSvgPathSubpathStates(editor.draftD)
  const selectedNode =
    selectedSegmentIndex !== null
      ? model.nodes.find((node) => node.segmentIndex === selectedSegmentIndex) ?? null
      : null
  const activeCurveSegmentIndex =
    selectedEdgeSegmentIndex ?? (selectedNode && selectedNode.command !== 'M' ? selectedNode.segmentIndex : null)
  const activeCurveSegment =
    activeCurveSegmentIndex !== null
      ? segmentPreviews.find((seg) => seg.segmentIndex === activeCurveSegmentIndex) ?? null
      : null
  const activeSubpathIndex = selectedNode?.subpathIndex ?? activeCurveSegment?.subpathIndex ?? 0
  const activeSubpathState =
    subpathStates.find((state) => state.subpathIndex === activeSubpathIndex) ?? subpathStates[0] ?? null

  return {
    clipId: editor.clipId,
    d: editor.draftD,
    viewport,
    selectedSegmentIndex,
    selectedEdgeSegmentIndex,
    activeCurveSegment,
    activeSubpathIndex,
    activeSubpathClosed: Boolean(activeSubpathState?.closed),
    canDeleteSelectedNode: Boolean(selectedNode && activeSubpathState && activeSubpathState.nodeCount > 2),
    segments: segmentPreviews.map((seg) => ({
      ...seg,
      midpointCanvas: projectPathPointToCanvas(seg.midpoint, viewport),
    })),
    nodes: model.nodes.map((node) => ({
      ...node,
      canvas: projectPathPointToCanvas({ x: node.x, y: node.y }, viewport),
    })),
    handles: model.handles.map((handle) => ({
      ...handle,
      canvas: projectPathPointToCanvas({ x: handle.x, y: handle.y }, viewport),
      anchorCanvas: projectPathPointToCanvas({ x: handle.anchorX, y: handle.anchorY }, viewport),
      secondaryAnchorCanvas:
        handle.secondaryAnchorX !== undefined && handle.secondaryAnchorY !== undefined
          ? projectPathPointToCanvas({ x: handle.secondaryAnchorX, y: handle.secondaryAnchorY }, viewport)
          : undefined,
    })),
  }
})

const pathToolbarStyle = computed<CSSProperties | null>(() => {
  const view = pathNodeView.value
  if (!view) return null
  const inv = getInverseCanvasScale()
  const margin = 12 * inv
  const centerX = view.viewport.left + view.viewport.width / 2
  const minX = 60 * inv
  const maxX = Math.max(minX, props.containerWidth - 60 * inv)
  const left = clamp(centerX, minX, maxX)
  const placeBelow = view.viewport.top < 44 * inv
  const rawTop = placeBelow ? view.viewport.top + view.viewport.height + margin : view.viewport.top - margin
  const minTop = placeBelow ? 8 * inv : 36 * inv
  const maxTop = Math.max(minTop, props.containerHeight - (placeBelow ? 36 * inv : 8 * inv))
  const top = clamp(rawTop, minTop, maxTop)
  return {
    left: `${left}px`,
    top: `${top}px`,
    transform: placeBelow ? `translate(-50%, 0) scale(${inv})` : `translate(-50%, -100%) scale(${inv})`,
    transformOrigin: placeBelow ? 'center top' : 'center bottom',
  }
})

const followGhost = computed(() => {
  const plan = timelineStore.followPreview;
  if (!plan || plan.clipId !== props.selectedClipId || props.selectedClipIds.length !== 1) return null;
  const child = plan.parentClipId;
  if (child && !parentReferenceBoxStyle.value) return null;
  const context = props.motionPathContext;
  const points = plan.points.map(point => {
    if (!context?.clip.threeD || context.clip.kind !== "resource" || !context.cameraScene) return point;
    const pos = projectWorldPositionToCanvas({
      ...point, clip: context.clip, reference: plan.reference, cameraScene: context.cameraScene,
      localTimeMs: point.timeMs, z: evaluateClipZAtTime(context.clip, point.timeMs)
    });
    return { ...point, ...pos };
  });
  return {
    line: points.map(p => `${p.x},${p.y}`).join(" "),
    ends: [points[0]!, points[points.length - 1]!],
    matrix: child ? parentReferenceBoxStyle.value?.transform : undefined
  };
});

const motionPathView = computed(() => {
  const context = props.motionPathContext
  if (!context || followGhost.value || textEditor.value || pathNodeView.value) return null
  if (props.selectedClipIds.length !== 1 || props.selectedClipId !== context.clip.id) return null
  if (context.clip.parentClipId) return null

  const override =
    motionPathDragOverride.value && motionPathDragOverride.value.clipId === context.clip.id
      ? motionPathDragOverride.value
      : null

  return buildClipMotionPath({
    clip: context.clip,
    resource: context.resource,
    reference: {
      width: props.containerWidth,
      height: props.containerHeight,
    },
    cameraScene: context.cameraScene,
    waypointOverride: override,
  })
})

const isMotionWaypointActive = (waypoint: MotionPathWaypoint): boolean => {
  if (props.selectedKeyframeId && props.selectedKeyframeId === waypoint.id) return true
  const tolerance = props.keyframeToleranceMs ?? KEYFRAME_TOLERANCE_MS
  return Math.abs((props.currentTimeMs ?? 0) - waypoint.absoluteTimeMs) <= tolerance
}
const cornerEntries = computed(() => {
  const draft = selectedDraft.value
  if (!draft || textEditor.value || pathNodeView.value || !selectedTransformSupported.value) return []
  const corners = getDraftCorners(draft)
  return (Object.entries(corners) as Array<[Corner, Point]>)
    .filter(([, p]) => !clipSelectionToStage.value ||
      (p.x >= 0 && p.x <= props.containerWidth && p.y >= 0 && p.y <= props.containerHeight))
    .map(([corner, point]) => ({
      corner,
      point,
      cursor: getCornerCursor(corner, draft.rotateZ),
    }))
})

const selectedBoundsStyle = computed(() => {
  const draft = selectedDraft.value
  return draft && !textEditor.value && !pathNodeView.value ? getBoundsStyle(draft) : null
})

const anchorPoint = computed(() => {
  const draft = selectedDraft.value
  return draft && !textEditor.value && !pathNodeView.value ? { x: draft.x, y: draft.y } : null
})

const anchorHandlePoint = computed(() => {
  const draft = selectedDraft.value
  const point = anchorPoint.value
  if (!draft || !point || textEditor.value || pathNodeView.value || !selectedSupportsTextTransform.value || !selectedTransformSupported.value) return null
  if (timelineStore.effectScopeLocked) return null
  if (activeGesture.value?.type === 'anchor' && activeGesture.value.moved) return point

  const corners = Object.values(getDraftCorners(draft))
  const overlapThreshold = HANDLE_HIT_SCREEN_SIZE * getInverseCanvasScale()
  const overlapsCorner = corners.some((corner) => {
    return Math.hypot(corner.x - point.x, corner.y - point.y) <= overlapThreshold
  })

  if (!overlapsCorner) return point

  const center = getDraftCenter(draft)
  const dx = center.x - point.x
  const dy = center.y - point.y
  const length = Math.hypot(dx, dy) || 1
  const offset = HANDLE_HIT_SCREEN_SIZE * getInverseCanvasScale()

  return {
    x: point.x + (dx / length) * offset,
    y: point.y + (dy / length) * offset,
  }
})

const anchorPoints = computed(() => {
  const gesture = activeGesture.value
  if (gesture?.type !== 'anchor' || !gesture.moved) return []
  return ANCHOR_GRID_PRESETS.map(({ anchorX, anchorY }, index) => ({
    position: getDraftPoint(gesture.startDraft, anchorX, anchorY),
    snapped: index === gesture.snappedIndex
  }))
})

const rotationHandlePoint = computed(() => {
  const draft = selectedDraft.value
  if (!draft || textEditor.value || pathNodeView.value || !selectedSupportsTextTransform.value || !selectedTransformSupported.value) return null

  const center = getDraftCenter(draft)
  const topCenter = getDraftPoint(draft, 0.5, 0)
  const radians = (draft.rotateZ * Math.PI) / 180
  const offset = ROTATION_HANDLE_SCREEN_OFFSET * getInverseCanvasScale()

  return {
    x: topCenter.x + Math.sin(radians) * offset,
    y: topCenter.y - Math.cos(radians) * offset,
    center,
  }
})

const groupBoundsStyle = computed(() => {
  if (activeSelectedClipIds.value.length <= 1 || textEditor.value || pathNodeView.value) return null

  const boxes = activeSelectedClipIds.value
    .map((clipId) => getDraft(clipId))
    .filter((draft): draft is DraftTransform => !!draft)
    .map(getDraftAabb)

  if (!boxes.length) return null

  const left = Math.min(...boxes.map((box) => box.left))
  const top = Math.min(...boxes.map((box) => box.top))
  const right = Math.max(...boxes.map((box) => box.right))
  const bottom = Math.max(...boxes.map((box) => box.bottom))

  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${Math.max(1, right - left)}px`,
    height: `${Math.max(1, bottom - top)}px`,
  } satisfies CSSProperties
})

const marqueeStyle = computed(() => {
  if (!marquee.value) return {}

  const left = Math.min(marquee.value.startX, marquee.value.currentX)
  const top = Math.min(marquee.value.startY, marquee.value.currentY)
  const width = Math.abs(marquee.value.currentX - marquee.value.startX)
  const height = Math.abs(marquee.value.currentY - marquee.value.startY)

  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  } satisfies CSSProperties
})

const textEditorStyle = computed(() => {
  if (!textEditor.value) return {}
  return getOverlayStyle(textEditor.value.clipId)
})

const setOverlayElement = (clipId: string, element: unknown) => {
  const resolvedElement = element instanceof HTMLElement
    ? element
    : element && typeof element === 'object' && '$el' in element
      ? (element as { $el?: unknown }).$el
      : null

  if (resolvedElement instanceof HTMLElement) {
    overlayElements.set(clipId, resolvedElement)
    return
  }
  overlayElements.delete(clipId)
}

const findDanmakuElement = (clipId: string) => {
  const container = overlayRootRef.value?.parentElement ?? document
  return container.querySelector(`.bas-danmaku-item--${basNameForClip(clipId)}`) as HTMLElement | null
}

const findButtonScaleRigElement = (clipId: string) => {
  const container = overlayRootRef.value?.parentElement ?? document
  return container.querySelector(`.bas-danmaku-item--${buttonScaleRigNameForClip(clipId)}`) as HTMLElement | null
}

// 子坐标提交后，重新编译前会临时清空父尺寸。连按仅复用同一个 BAS 父节点的测量值。
const nudgeParentSizes = new WeakMap<HTMLElement, { width: number; height: number }>()

function childDragGeometry(item: TransformOverlayItem, element: HTMLElement | null, forNudge = false) {
  if (!item.parentClipId || !element || typeof DOMMatrix === 'undefined') return null
  const parent = findDanmakuElement(item.parentClipId)
  // .bas-danmaku 的 translate(-50%, -50%) 抵消自身 left/top，已与选框原点重合。
  // 只累乘其内部的父子变换，避免把居中平移再次叠加到父级参照框。
  const stage = element.closest('.bas-danmaku')
  if (!parent || !parent.contains(element) || !stage) return null
  const reference = timelineStore.parentReferenceSizes[item.parentClipId] ?? (forNudge ? nudgeParentSizes.get(parent) : null)
  const canvas = timelineStore.canvasReferenceSize
  if (!reference || !canvas ||
    ![reference.width, reference.height, canvas.width, canvas.height].every((value) => Number.isFinite(value) && value > 0)) return null
  if (forNudge) nudgeParentSizes.set(parent, reference)
  try {
    const readMatrix = (node: Element) => {
      const transform = getComputedStyle(node).transform
      return transform === 'none' ? new DOMMatrix() : new DOMMatrix(transform)
    }
    const transform = readMatrix(element)
    if (!transform.is2D) return null
    let matrix = new DOMMatrix()
    let node = element.parentElement
    while (node && node !== stage) {
      const next = readMatrix(node)
      if (!next.is2D) return null
      matrix = next.multiply(matrix)
      node = node.parentElement
    }
    if (node !== stage) return null
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-6) return null
    const inverseParent = matrix.inverse()
    if (![transform.a, transform.b, transform.c, transform.d, transform.e, transform.f,
      inverseParent.a, inverseParent.b, inverseParent.c, inverseParent.d].every(Number.isFinite)) return null
    return {
      element,
      transform,
      parentMatrix: matrix,
      inverseParent,
      parentWidth: reference.width,
      parentHeight: reference.height,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height
    }
  } catch {
    return null
  }
}

const buildInnerTransform = (anchorX: number, anchorY: number) => {
  return `translate(${round(-anchorX * 100)}%, ${round(-anchorY * 100)}%)`
}

const restoreGestureInlineTransforms = () => {
  for (const backup of gestureInlineTransformBackups.values()) {
    if (backup.transform) {
      backup.element.style.setProperty('transform', backup.transform, backup.priority)
    } else {
      backup.element.style.removeProperty('transform')
    }
    if (backup.animationName) {
      backup.element.style.setProperty('animation-name', backup.animationName, backup.animationNamePriority)
    } else {
      backup.element.style.removeProperty('animation-name')
    }
  }
  gestureInlineTransformBackups.clear()
}

const applyDraftToActualElement = (clipId: string) => {
  const draft = getDraft(clipId)
  const item = itemByClipId.value.get(clipId)
  const actualElement = actualElements.get(clipId)
  if (!draft || !item || !actualElement) return

  if (activeGesture.value && !gestureInlineTransformBackups.has(clipId)) {
    gestureInlineTransformBackups.set(clipId, {
      element: actualElement,
      transform: actualElement.style.getPropertyValue('transform'),
      priority: actualElement.style.getPropertyPriority('transform'),
      animationName: actualElement.style.getPropertyValue('animation-name'),
      animationNamePriority: actualElement.style.getPropertyPriority('animation-name'),
    })
  }
  actualElement.style.transformOrigin = '0 0'
  if (activeGesture.value) {
    // 含 x/y 关键帧或 _scale 支架的节点挂有 @keyframes 动画，手势预览期间需暂时屏蔽 animation-name。
    actualElement.style.setProperty('animation-name', 'none', 'important')
  }
  actualElement.style.setProperty(
    'transform',
    buildActualElementTransform(item.danmu, draft),
    activeGesture.value ? 'important' : ''
  )

  const innerElement = actualInnerElements.get(clipId)
  if (innerElement) {
    innerElement.style.transformOrigin = '0 0'
    innerElement.style.transform = buildInnerTransform(draft.anchorX, draft.anchorY)
  }
}

const emitSelection = (clipIds: string[], primaryClipId?: string | null) => {
  const validIds = Array.from(new Set(clipIds.filter((clipId) => allItemByClipId.value.has(clipId))))
  const resolvedPrimary = primaryClipId && validIds.includes(primaryClipId)
    ? primaryClipId
    : validIds[0] ?? null
  const orderedIds = resolvedPrimary
    ? [resolvedPrimary, ...validIds.filter((clipId) => clipId !== resolvedPrimary)]
    : validIds

  selectedClipIds.value = orderedIds

  const primaryItem = resolvedPrimary ? allItemByClipId.value.get(resolvedPrimary) : null

  emit('select', {
    clipIds: orderedIds,
    primaryClipId: resolvedPrimary,
    primaryDanmuId: primaryItem?.danmu.id ?? null,
  })
}

const scheduleStageSync = () => {
  if (syncFrame) {
    cancelAnimationFrame(syncFrame)
  }

  syncFrame = requestAnimationFrame(() => {
    syncFrame = 0
    void syncStageState()
  })
}

const collectStageDanmakuElements = (): Map<string, HTMLElement> => {
  const map = new Map<string, HTMLElement>()
  const container = overlayRootRef.value?.parentElement
  if (!container) return map
  const elements = container.querySelectorAll<HTMLElement>('.bas-danmaku-item')
  for (const el of elements) {
    for (const cls of el.classList) {
      if (cls.startsWith('bas-danmaku-item--')) {
        map.set(cls.slice('bas-danmaku-item--'.length), el)
        break
      }
    }
  }
  return map
}

const syncStageState = async () => {
  await nextTick()

  const nextDrafts: Record<string, DraftTransform> = {}
  const nextActualElements = new Map<string, HTMLElement>()
  const nextActualInnerElements = new Map<string, HTMLElement>()
  const nextUnsupported = new Set<string>()
  const nextPathSvgRects: Record<string, { left: number; top: number; width: number; height: number }> = {}
  const overlayRect = overlayRootRef.value?.getBoundingClientRect()
  const canvasScale = getCanvasScale()
  const stageElementsByName = collectStageDanmakuElements()

  for (const item of sortedActiveItems.value) {
    const danmakuElement = stageElementsByName.get(basNameForClip(item.clipId)) ?? null
    if (item.danmu.type === 'path' && overlayRect && canvasScale > 0) {
      const svgEl = danmakuElement?.querySelector('svg') as SVGSVGElement | null
      const svgBox = svgEl?.getBoundingClientRect()
      if (svgBox && svgBox.width > 0 && svgBox.height > 0) {
        nextPathSvgRects[item.clipId] = {
          left: (svgBox.left - overlayRect.left) / canvasScale,
          top: (svgBox.top - overlayRect.top) / canvasScale,
          width: svgBox.width / canvasScale,
          height: svgBox.height / canvasScale,
        }
      }
    }
    const scaleRigElement = item.danmu.type === 'button' && !item.parentClipId && !item.cameraRig
      ? (stageElementsByName.get(buttonScaleRigNameForClip(item.clipId)) ?? null)
      : null
    const actualElement = scaleRigElement ?? danmakuElement
    // 按钮弹幕在 BAS 中外层就是按钮容器（带 padding、背景、圆角），需直接测量 danmakuElement
    const measurementTarget = item.danmu.type === 'button'
      ? danmakuElement
      : ((danmakuElement?.querySelector('.bas-danmaku-item-inner') as HTMLElement | null) ?? danmakuElement)
    const currentDraft = drafts.value[item.clipId]
    const rect = resolveElementRect(item, measurementTarget, currentDraft)
    if (item.danmu.type === 'text' && measurementTarget) {
      nextActualInnerElements.set(item.clipId, measurementTarget)
    }

    const childGeometry = item.parentClipId ? childDragGeometry(item, danmakuElement) : null
    const unsupported = isDanmuCanvasTransformUnsupported(item.danmu, {
      hasParentWithoutGeometry: Boolean(item.parentClipId && !childGeometry),
      cameraRig: Boolean(item.cameraRig),
      minScale: MIN_SCALE,
    })
    if (unsupported || item.parentClipId) {
      if (unsupported) nextUnsupported.add(item.clipId)
      const visualTarget = item.danmu.type === 'path'
        ? ((danmakuElement?.querySelector('svg') as Element | null) ?? measurementTarget)
        : measurementTarget
      const targetRect = visualTarget?.getBoundingClientRect()
      const scale = getCanvasScale()
      if (targetRect && overlayRect && scale > 0 && targetRect.width > 0 && targetRect.height > 0) {
        if (activeGesture.value?.type === 'child-drag' && activeGesture.value.snapshots.some((snapshot) => snapshot.clipId === item.clipId) && currentDraft) {
          nextDrafts[item.clipId] = currentDraft
          continue
        }
        nextDrafts[item.clipId] = {
          x: (targetRect.left - overlayRect.left) / scale,
          y: (targetRect.top - overlayRect.top) / scale,
          width: targetRect.width / scale,
          height: targetRect.height / scale,
          scale: 1,
          rotateX: 0,
          rotateY: 0,
          rotateZ: 0,
          anchorX: 0,
          anchorY: 0,
        }
      }
      continue
    }

    if (actualElement) {
      nextActualElements.set(item.clipId, actualElement)
    }

    const shouldPreserveDraft = !!activeGesture.value && activeSelectedClipIdSet.value.has(item.clipId)
    const isText = item.danmu.type === 'text'

    nextDrafts[item.clipId] = shouldPreserveDraft && currentDraft
      ? {
          ...currentDraft,
          width: rect.width,
          height: rect.height,
          rotateX: isText ? (item.danmu.rotateX ?? currentDraft.rotateX) : 0,
          rotateY: isText ? (item.danmu.rotateY ?? currentDraft.rotateY) : 0,
        }
      : createDraft(item.danmu, rect)
  }

  actualElements.clear()
  actualInnerElements.clear()
  nextActualElements.forEach((value, key) => actualElements.set(key, value))
  nextActualInnerElements.forEach((value, key) => actualInnerElements.set(key, value))

  unsupportedTransforms.value = nextUnsupported
  drafts.value = nextDrafts
  pathSvgRects.value = nextPathSvgRects

  if (activeGesture.value?.type === 'path-node' && pathEditor.value?.clipId === activeGesture.value.clipId) {
    applyLivePathDomD(pathEditor.value.clipId, pathEditor.value.draftD)
  }

  // 选中同一父级的子片段且父级为纯 2D 变换（is2D）时，绘制父级 0%–100% 局部参照框；含 3D 旋转时跳过避免失真。
  let nextParentBox: CSSProperties | null = null
  if (activeSelectedClipIds.value.length > 0) {
    const selectedItems = activeSelectedClipIds.value
      .map((id) => itemByClipId.value.get(id))
      .filter((item): item is TransformOverlayItem => Boolean(item))
    const sharedParentId = selectedItems[0]?.parentClipId
    if (sharedParentId && selectedItems.length === activeSelectedClipIds.value.length && selectedItems.every((it) => it.parentClipId === sharedParentId)) {
      const sampleItem = selectedItems[0]!
      const geometry = childDragGeometry(sampleItem, findDanmakuElement(sampleItem.clipId))
      if (geometry) {
        const pm = geometry.parentMatrix
        nextParentBox = {
          left: '0px',
          top: '0px',
          width: `${round(geometry.parentWidth)}px`,
          height: `${round(geometry.parentHeight)}px`,
          transformOrigin: '0 0',
          transform: `matrix(${round(pm.a, 6)}, ${round(pm.b, 6)}, ${round(pm.c, 6)}, ${round(pm.d, 6)}, ${round(pm.e, 4)}, ${round(pm.f, 4)})`,
        }
      }
    }
  }
  parentReferenceBoxStyle.value = nextParentBox

  if (textEditor.value && !itemByClipId.value.has(textEditor.value.clipId)) {
    cancelTextEdit()
  }
}

function screenToCanvas(clientX: number, clientY: number, shouldClamp = false): Point | null {
  const overlayRect = overlayRootRef.value?.getBoundingClientRect()
  if (!overlayRect) return null

  const canvasScale = getCanvasScale()
  const rawPoint = {
    x: (clientX - overlayRect.left) / canvasScale,
    y: (clientY - overlayRect.top) / canvasScale,
  }

  if (!shouldClamp) return rawPoint

  return {
    x: clamp(rawPoint.x, 0, props.containerWidth),
    y: clamp(rawPoint.y, 0, props.containerHeight),
  }
}

function snapRotation(proposedRotation: number, enabled: boolean) {
  if (!enabled) return proposedRotation

  const nearest = Math.round(proposedRotation / ROTATION_SNAP_STEP) * ROTATION_SNAP_STEP
  const distance = Math.abs(proposedRotation - nearest)
  return distance <= ROTATION_SNAP_THRESHOLD ? nearest : proposedRotation
}

function collectSnapTargets(dragClipIds: readonly string[]): CanvasSnapTargetRect[] {
  const excludedIds = new Set(dragClipIds)
  const referenceItems = filterCanvasSnapReferenceItems(sortedActiveItems.value, excludedIds)
  const targets: CanvasSnapTargetRect[] = []

  for (const item of referenceItems) {
    const draft = getDraft(item.clipId)
    if (!draft) continue
    const aabb = getDraftAabb(draft)
    targets.push({
      id: item.clipId,
      left: aabb.left,
      top: aabb.top,
      right: aabb.right,
      bottom: aabb.bottom,
    })
  }

  return targets
}

function applyGestureDraft(clipId: string, nextDraft: DraftTransform) {
  drafts.value[clipId] = nextDraft
  applyDraftToActualElement(clipId)
  if (sortedActiveItems.value.some((item) => item.parentClipId === clipId)) scheduleStageSync()
}

type DraftCommitField = 'x' | 'y' | 'scale' | 'rotateZ' | 'anchorX' | 'anchorY'

const DRAFT_CHANGE_EPSILON = 0.0001

function commitDrafts(
  clipIds: string[],
  fields: DraftCommitField[],
  initialDrafts?: ReadonlyMap<string, DraftTransform>
) {
  const updates = new Map<string, Partial<AnyDanmu>>()

  for (const clipId of clipIds) {
    const item = itemByClipId.value.get(clipId)
    const draft = getDraft(clipId)
    if (!item || !draft || item.trackLocked) continue

    const initialDraft = initialDrafts?.get(clipId)
    const changedFields = initialDraft
      ? fields.filter((field) => Math.abs(draft[field] - initialDraft[field]) > DRAFT_CHANGE_EPSILON)
      : fields
    if (!changedFields.length) continue

    const values: Record<DraftCommitField, number | string> = {
      x: `${round(pixelsToPercent(draft.x, 'x'))}%`,
      y: `${round(pixelsToPercent(draft.y, 'y'))}%`,
      scale: round(clampScale(draft.scale)),
      rotateZ: round(draft.rotateZ),
      anchorX: round(clamp(draft.anchorX, 0, 1)),
      anchorY: round(clamp(draft.anchorY, 0, 1)),
    }
    updates.set(
      clipId,
      Object.fromEntries(changedFields.map((field) => [field, values[field]])) as Partial<AnyDanmu>
    )
  }

  if (!updates.size) return false

  emit(
    'commit',
    Array.from(updates.entries()).map(([clipId, changes]) => ({ clipId, changes }))
  )
  return true
}

let captureTarget: Element | null = null
function capturePointer(pointerId: number, target = overlayRootRef.value) {
  try {
    target?.setPointerCapture(pointerId)
    captureTarget = target
  } catch {
    // Pointer capture can fail if the pointer is already gone.
  }
}

function releasePointer(pointerId: number) {
  const root = captureTarget
  captureTarget = null
  if (!root) return
  try {
    if (root.hasPointerCapture(pointerId)) {
      root.releasePointerCapture(pointerId)
    }
  } catch {
    // Ignore stale pointer captures.
  }
}

function startDragGesture(event: PointerEvent, clipId: string) {
  if (isClipLocked(clipId)) return
  const startPoint = screenToCanvas(event.clientX, event.clientY)
  if (!startPoint) return

  const rawDragClipIds = activeSelectedClipIdSet.value.has(clipId) ? activeSelectedClipIds.value : [clipId]
  const dragClipIds = rawDragClipIds.filter((id) => !isClipLocked(id))
  if (!dragClipIds.length) return
  if (dragClipIds.some((id) => unsupportedTransforms.value.has(id))) return
  const childIds = dragClipIds.filter((id) => itemByClipId.value.get(id)?.parentClipId)
  if (childIds.length) {
    const parentId = itemByClipId.value.get(childIds[0]!)?.parentClipId
    if (childIds.length !== dragClipIds.length ||
      childIds.some((id) => itemByClipId.value.get(id)?.parentClipId !== parentId)) return
    const snapshots: ChildDragSnapshot[] = []
    for (const id of childIds) {
      const item = itemByClipId.value.get(id)
      const draft = getDraft(id)
      const geometry = item ? childDragGeometry(item, findDanmakuElement(id)) : null
      if (!draft || !geometry) return
      snapshots.push({
        clipId: id,
        startDraft: cloneDraft(draft),
        ...geometry,
        inlineTransform: geometry.element.style.getPropertyValue('transform'),
        inlinePriority: geometry.element.style.getPropertyPriority('transform'),
        localX: geometry.transform.e,
        localY: geometry.transform.f,
      })
    }
    activeGesture.value = {
      type: 'child-drag',
      pointerId: event.pointerId,
      startPoint,
      snapshots,
      moved: false,
      valid: true,
    }
    capturePointer(event.pointerId)
    return
  }
  const snapshots = dragClipIds
    .map((selectedClipId) => {
      const draft = getDraft(selectedClipId)
      return draft ? { clipId: selectedClipId, ...cloneDraft(draft) } : null
    })
    .filter((snapshot): snapshot is GestureSnapshot => !!snapshot)

  const startBounds = computeUnionCanvasBounds(snapshots.map(getDraftAabb))
  if (!snapshots.length || !startBounds) return

  activeGesture.value = {
    type: 'drag',
    pointerId: event.pointerId,
    startPoint,
    snapshots,
    startBounds,
    snapTargets: props.smartGuidesEnabled ? collectSnapTargets(dragClipIds) : [],
    moved: false,
  }
  // Capturing on the overlay retargets the browser's native dblclick away from the path.
  const target = event.currentTarget
  const pathTarget = itemByClipId.value.get(clipId)?.danmu.type === 'path' && target instanceof HTMLElement
  capturePointer(event.pointerId, pathTarget ? target : overlayRootRef.value)
}

function onCornerPointerDown(event: PointerEvent, corner: Corner) {
  const clipId = primarySelectedClipId.value
  const draft = clipId ? getDraft(clipId) : null
  const pointer = screenToCanvas(event.clientX, event.clientY)
  if (!clipId || !draft || !pointer || isClipLocked(clipId)) return

  event.preventDefault()
  event.stopPropagation()

  const center = getDraftCenter(draft)
  const startDistance = Math.max(
    1,
    Math.hypot(pointer.x - center.x, pointer.y - center.y)
  )

  activeGesture.value = {
    type: 'scale',
    pointerId: event.pointerId,
    clipId,
    corner,
    center,
    startDistance,
    startDraft: cloneDraft(draft),
  }
  capturePointer(event.pointerId)
}

function applyLivePathDomD(clipId: string, d: string) {
  const pathEl = findDanmakuElement(clipId)?.querySelector('svg path')
  if (pathEl) {
    pathEl.setAttribute('d', d)
  }
}

function startPathNodeEdit(clipId: string) {
  if (!canEditPathNodes(clipId)) return
  const item = itemByClipId.value.get(clipId)
  if (!item || item.danmu.type !== 'path') return
  if (textEditor.value) {
    commitTextEdit()
  }
  emitSelection([clipId], clipId)
  pathEditor.value = {
    clipId,
    draftD: item.danmu.d ?? '',
    selectedSegmentIndex: null,
    selectedEdgeSegmentIndex: null,
  }
  if (timelineStore.pathNodeEditClipId !== clipId) {
    timelineStore.setPathNodeEditClip(clipId)
  }
}

function exitPathNodeEdit() {
  if (activeGesture.value?.type === 'path-node') {
    const gesture = activeGesture.value
    releasePointer(gesture.pointerId)
    applyLivePathDomD(gesture.clipId, gesture.startD)
    activeGesture.value = null
  }
  pathEditor.value = null
  if (timelineStore.pathNodeEditClipId) {
    timelineStore.setPathNodeEditClip(null)
  }
}

function selectPathEdge(segmentIndex: number) {
  const editor = pathEditor.value
  if (!editor || !canEditPathNodes(editor.clipId)) return
  pathEditor.value = {
    ...editor,
    selectedSegmentIndex: null,
    selectedEdgeSegmentIndex: segmentIndex,
  }
}

function commitPathTopologyChange(
  nextD: string,
  selection: { selectedSegmentIndex?: number | null; selectedEdgeSegmentIndex?: number | null } = {}
) {
  const editor = pathEditor.value
  if (!editor) return
  const clipId = editor.clipId
  if (!canEditPathNodes(clipId) || isClipLocked(clipId)) {
    exitPathNodeEdit()
    return
  }

  const preferredNodeIndex =
    selection.selectedSegmentIndex !== undefined ? selection.selectedSegmentIndex : editor.selectedSegmentIndex
  const preferredEdgeIndex =
    selection.selectedEdgeSegmentIndex !== undefined ? selection.selectedEdgeSegmentIndex : editor.selectedEdgeSegmentIndex
  const resolved = resolveSelectedPathSelection(nextD, preferredNodeIndex, preferredEdgeIndex)

  pathEditor.value = {
    clipId,
    draftD: nextD,
    selectedSegmentIndex: resolved.selectedSegmentIndex,
    selectedEdgeSegmentIndex: resolved.selectedEdgeSegmentIndex,
  }

  if (nextD === editor.draftD) return
  applyLivePathDomD(clipId, nextD)
  emit('commit', [{ clipId, changes: { d: nextD } as Partial<AnyDanmu> }])
}

function insertPathNodeAtSegment(segmentIndex: number) {
  const editor = pathEditor.value
  if (!editor) return
  const nextD = insertSvgPathNodeAtSegment(editor.draftD, segmentIndex, 0.5)
  if (nextD === editor.draftD) return
  commitPathTopologyChange(nextD, {
    selectedSegmentIndex: segmentIndex,
    selectedEdgeSegmentIndex: null,
  })
}

function deleteSelectedPathNode() {
  const editor = pathEditor.value
  if (!editor) return
  const resolved = resolveSelectedPathSelection(
    editor.draftD,
    editor.selectedSegmentIndex,
    editor.selectedEdgeSegmentIndex
  )
  if (resolved.selectedSegmentIndex === null) return
  const nextD = removeSvgPathNode(editor.draftD, resolved.selectedSegmentIndex)
  if (nextD === editor.draftD) return
  commitPathTopologyChange(nextD, {
    selectedSegmentIndex: null,
    selectedEdgeSegmentIndex: null,
  })
}

function togglePathSegmentCurve(segmentIndex?: number) {
  const editor = pathEditor.value
  const view = pathNodeView.value
  if (!editor || !view) return
  const targetIndex = segmentIndex ?? view.activeCurveSegment?.segmentIndex ?? null
  if (targetIndex === null) return
  const nextD = toggleSvgPathSegmentCurve(editor.draftD, targetIndex)
  if (nextD === editor.draftD) return
  commitPathTopologyChange(nextD, {
    selectedSegmentIndex: null,
    selectedEdgeSegmentIndex: targetIndex,
  })
}

function togglePathClosedState() {
  const editor = pathEditor.value
  const view = pathNodeView.value
  if (!editor || !view) return
  const nextD = toggleSvgPathClosed(editor.draftD, view.activeSubpathIndex)
  if (nextD === editor.draftD) return
  commitPathTopologyChange(nextD)
}

function onPathPointPointerDown(
  event: PointerEvent,
  segmentIndex: number,
  role: SvgPathPointRole,
  startPathPoint: SvgPathPoint
) {
  if (event.button !== 0 || event.altKey || !pathEditor.value) return
  const clipId = pathEditor.value.clipId
  if (!canEditPathNodes(clipId)) {
    exitPathNodeEdit()
    return
  }
  const viewport = resolvePathCanvasViewport(clipId)
  const pointer = screenToCanvas(event.clientX, event.clientY)
  if (!viewport || !pointer) return

  event.preventDefault()
  event.stopPropagation()
  if (role === 'anchor') focusStage()

  pathEditor.value = {
    ...pathEditor.value,
    selectedSegmentIndex: role === 'anchor' ? segmentIndex : null,
    selectedEdgeSegmentIndex: role === 'anchor' ? null : segmentIndex,
  }

  activeGesture.value = {
    type: 'path-node',
    pointerId: event.pointerId,
    clipId,
    segmentIndex,
    role,
    viewport,
    startD: pathEditor.value.draftD,
    startPathPoint: { x: startPathPoint.x, y: startPathPoint.y },
    startPointer: pointer,
    moved: false,
  }
  capturePointer(event.pointerId)
}

function updatePathNodeGesture(gesture: PathNodeGesture, point: Point, event: PointerEvent) {
  if (!pathEditor.value || pathEditor.value.clipId !== gesture.clipId) return
  const dx = point.x - gesture.startPointer.x
  const dy = point.y - gesture.startPointer.y
  gesture.moved = gesture.moved || Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25

  const startInPath = unprojectCanvasPointToPath(gesture.startPointer, gesture.viewport)
  const currInPath = unprojectCanvasPointToPath(point, gesture.viewport)
  const rawTarget: SvgPathPoint = {
    x: gesture.startPathPoint.x + (currInPath.x - startInPath.x),
    y: gesture.startPathPoint.y + (currInPath.y - startInPath.y),
  }
  const nextPoint = constrainPathDragPoint(gesture.startPathPoint, rawTarget, event.shiftKey)
  const nextD = updateSvgPathPoint(
    gesture.startD,
    { segmentIndex: gesture.segmentIndex, role: gesture.role },
    nextPoint
  )
  pathEditor.value = {
    ...pathEditor.value,
    clipId: gesture.clipId,
    draftD: nextD,
  }
  applyLivePathDomD(gesture.clipId, nextD)
}

function formatWorldPercentValue(raw: number | string | undefined, pixelFallback: number, axis: 'x' | 'y'): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.endsWith('%')) {
      const parsed = Number.parseFloat(trimmed)
      if (Number.isFinite(parsed)) return `${round(parsed)}%`
    }
    const numeric = Number.parseFloat(trimmed)
    if (Number.isFinite(numeric)) return `${round(pixelsToPercent(numeric, axis))}%`
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return `${round(pixelsToPercent(raw, axis))}%`
  }
  return `${round(pixelsToPercent(pixelFallback, axis))}%`
}

function cancelPendingWaypointMove() {
  if (waypointMoveFrame) {
    cancelAnimationFrame(waypointMoveFrame)
    waypointMoveFrame = 0
  }
  pendingWaypointMove = null
}

function flushPendingWaypointMove() {
  if (waypointMoveFrame) {
    cancelAnimationFrame(waypointMoveFrame)
    waypointMoveFrame = 0
  }
  const pending = pendingWaypointMove
  pendingWaypointMove = null
  const gesture = activeGesture.value
  if (!pending || gesture?.type !== 'motion-path-waypoint' || gesture.pointerId !== pending.pointerId) {
    return
  }
  const point = screenToCanvas(pending.clientX, pending.clientY)
  if (!point) return
  updateMotionPathWaypointGesture(gesture, point, pending.shiftKey)
}

function abortMotionPathWaypointGesture() {
  const gesture = activeGesture.value
  if (gesture?.type !== 'motion-path-waypoint') return
  cancelPendingWaypointMove()
  releasePointer(gesture.pointerId)
  motionPathDragOverride.value = null
  if (gesture.syncsCurrentDraft && gesture.startDraft) {
    applyGestureDraft(gesture.clipId, cloneDraft(gesture.startDraft))
    restoreGestureInlineTransforms()
  }
  activeGesture.value = null
}

function onMotionWaypointPointerDown(event: PointerEvent, waypoint: MotionPathWaypoint) {
  if (event.button !== 0 || event.altKey) return
  const context = props.motionPathContext
  if (!context || context.clip.parentClipId) return

  event.preventDefault()
  event.stopPropagation()
  focusStage(context.clip.id)
  penetrationCycle.value = null

  if (textEditor.value) {
    commitTextEdit()
  }
  if (pathEditor.value) {
    exitPathNodeEdit()
  }

  if (context.trackLocked || isClipLocked(context.clip.id)) {
    emit('select-motion-path-waypoint', {
      clipId: context.clip.id,
      waypointId: waypoint.id,
      absoluteTimeMs: waypoint.absoluteTimeMs,
    })
    return
  }

  const pointer = screenToCanvas(event.clientX, event.clientY)
  if (!pointer) return

  cancelPendingWaypointMove()
  const tolerance = props.keyframeToleranceMs ?? KEYFRAME_TOLERANCE_MS
  const atPlayhead = Math.abs((props.currentTimeMs ?? 0) - waypoint.absoluteTimeMs) <= tolerance
  const currentDraft = getDraft(context.clip.id)
  const syncsCurrentDraft = Boolean(
    atPlayhead &&
      currentDraft &&
      itemByClipId.value.has(context.clip.id) &&
      !unsupportedTransforms.value.has(context.clip.id)
  )

  activeGesture.value = {
    type: 'motion-path-waypoint',
    pointerId: event.pointerId,
    clipId: context.clip.id,
    waypointId: waypoint.id,
    isBase: waypoint.isBase,
    timeMs: waypoint.timeMs,
    absoluteTimeMs: waypoint.absoluteTimeMs,
    worldZ: waypoint.worldZ,
    startScreenPoint: { x: waypoint.x, y: waypoint.y },
    pointerOffset: {
      x: pointer.x - waypoint.x,
      y: pointer.y - waypoint.y,
    },
    startWorldX: formatWorldPercentValue(waypoint.worldX, waypoint.x, 'x'),
    startWorldY: formatWorldPercentValue(waypoint.worldY, waypoint.y, 'y'),
    startDraft: syncsCurrentDraft && currentDraft ? cloneDraft(currentDraft) : null,
    syncsCurrentDraft,
    cameraScene: context.cameraScene,
    threeD: Boolean(context.clip.threeD),
    moved: false,
  }
  capturePointer(event.pointerId)
}

function updateMotionPathWaypointGesture(
  gesture: MotionPathWaypointGesture,
  point: Point,
  shiftKey: boolean
) {
  const rawTarget: Point = {
    x: point.x - gesture.pointerOffset.x,
    y: point.y - gesture.pointerOffset.y,
  }
  const screenDx = (rawTarget.x - gesture.startScreenPoint.x) * getCanvasScale()
  const screenDy = (rawTarget.y - gesture.startScreenPoint.y) * getCanvasScale()
  if (!gesture.moved && Math.hypot(screenDx, screenDy) <= 2) {
    return
  }
  gesture.moved = true

  const constrained = constrainMotionPathDragPoint(gesture.startScreenPoint, rawTarget, shiftKey)
  const screenXPct = `${round(pixelsToPercent(constrained.x, 'x'))}%`
  const screenYPct = `${round(pixelsToPercent(constrained.y, 'y'))}%`

  let worldX = screenXPct
  let worldY = screenYPct
  if (gesture.threeD && gesture.cameraScene && !gesture.cameraScene.disabled) {
    const unprojected = unprojectScreenDanmuChanges({
      changes: { x: screenXPct, y: screenYPct },
      currentScreenDanmu: { x: screenXPct, y: screenYPct } as AnyDanmu,
      zWorld: gesture.worldZ,
      clipId: gesture.clipId,
      timelineTimeMs: gesture.absoluteTimeMs,
      scene: gesture.cameraScene,
      reference: {
        width: props.containerWidth,
        height: props.containerHeight,
      },
    })
    if (typeof unprojected.x === 'string') worldX = unprojected.x
    if (typeof unprojected.y === 'string') worldY = unprojected.y
  }

  const changedX = worldX !== gesture.startWorldX ? worldX : undefined
  const changedY = worldY !== gesture.startWorldY ? worldY : undefined
  motionPathDragOverride.value =
    changedX !== undefined || changedY !== undefined
      ? {
          clipId: gesture.clipId,
          waypointId: gesture.waypointId,
          ...(changedX !== undefined ? { x: changedX } : {}),
          ...(changedY !== undefined ? { y: changedY } : {}),
        }
      : null

  if (gesture.syncsCurrentDraft && gesture.startDraft) {
    applyGestureDraft(gesture.clipId, {
      ...gesture.startDraft,
      x: constrained.x,
      y: constrained.y,
    })
  }
}

function onRotatePointerDown(event: PointerEvent) {
  const clipId = primarySelectedClipId.value
  const draft = clipId ? getDraft(clipId) : null
  const pointer = screenToCanvas(event.clientX, event.clientY)
  if (!clipId || !draft || !pointer || isClipLocked(clipId)) return

  event.preventDefault()
  event.stopPropagation()

  // `x`/`y` are the canvas coordinates of the element's configured anchor.
  // Rotating must preserve that point, rather than the element's visual center.
  const pivot = { x: draft.x, y: draft.y }
  activeGesture.value = {
    type: 'rotate',
    pointerId: event.pointerId,
    clipId,
    pivot,
    startDraft: cloneDraft(draft),
    startAngle: Math.atan2(pointer.y - pivot.y, pointer.x - pivot.x) * (180 / Math.PI),
  }
  capturePointer(event.pointerId)
}

function onAnchorPointerDown(event: PointerEvent) {
  const clipId = primarySelectedClipId.value
  const draft = clipId ? getDraft(clipId) : null
  const handle = anchorHandlePoint.value
  if (event.button !== 0 || activeGesture.value || !clipId || !draft || !handle || isClipLocked(clipId)) return

  event.preventDefault()
  event.stopPropagation()

  const startDraft = { ...draft, ...readTextSize(clipId) }
  activeGesture.value = {
    type: 'anchor',
    pointerId: event.pointerId,
    clipId,
    startDraft,
    center: getDraftCenter(startDraft),
    handle,
    startClient: { x: event.clientX, y: event.clientY },
    snappedIndex: -1,
    moved: false,
  }
}

function centerAnchor() {
  const clipId = primarySelectedClipId.value
  if (clipId && anchorHandlePoint.value && !isClipLocked(clipId)) {
    emit('commit', [{ clipId, changes: { anchorX: 0.5, anchorY: 0.5 } }])
  }
}

function updateDragGesture(gesture: DragGesture, point: Point, event: PointerEvent) {
  const deltaX = point.x - gesture.startPoint.x
  const deltaY = point.y - gesture.startPoint.y
  gesture.moved = gesture.moved || Math.abs(deltaX) > 0.5 || Math.abs(deltaY) > 0.5

  const snap = computeCanvasSnap({
    dragBounds: {
      left: gesture.startBounds.left + deltaX,
      top: gesture.startBounds.top + deltaY,
      right: gesture.startBounds.right + deltaX,
      bottom: gesture.startBounds.bottom + deltaY,
    },
    targets: gesture.snapTargets,
    containerWidth: props.containerWidth,
    containerHeight: props.containerHeight,
    threshold: getLogicalSnapThreshold(),
    enabled: props.smartGuidesEnabled && !event.shiftKey,
  })

  snapLines.value = snap.lines
  const snappedDelta = {
    x: deltaX + snap.deltaX,
    y: deltaY + snap.deltaY,
  }

  for (const snapshot of gesture.snapshots) {
    applyGestureDraft(snapshot.clipId, {
      ...snapshot,
      x: snapshot.x + snappedDelta.x,
      y: snapshot.y + snappedDelta.y,
    })
  }
}

function updateChildDragGesture(gesture: ChildDragGesture, point: Point) {
  const dx = point.x - gesture.startPoint.x
  const dy = point.y - gesture.startPoint.y
  gesture.moved = gesture.moved || Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5
  for (const snapshot of gesture.snapshots) {
    const inverse = snapshot.inverseParent
    const x = snapshot.transform.e + inverse.a * dx + inverse.c * dy
    const y = snapshot.transform.f + inverse.b * dx + inverse.d * dy
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      gesture.valid = false
      continue
    }
    snapshot.localX = x
    snapshot.localY = y
    const m = snapshot.transform
    snapshot.element.style.setProperty('transform', `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${x}, ${y})`, 'important')
    drafts.value[snapshot.clipId] = { ...snapshot.startDraft, x: snapshot.startDraft.x + dx, y: snapshot.startDraft.y + dy }
  }
}

function updateScaleGesture(gesture: ScaleGesture, point: Point) {
  const currentDistance = Math.max(
    1,
    Math.hypot(point.x - gesture.center.x, point.y - gesture.center.y)
  )
  const nextScale = clampScale(gesture.startDraft.scale * (currentDistance / gesture.startDistance))
  const nextAnchorPoint = getAnchorPointForCenter(
    gesture.center,
    gesture.startDraft,
    gesture.startDraft.anchorX,
    gesture.startDraft.anchorY,
    nextScale,
    gesture.startDraft.rotateZ
  )

  applyGestureDraft(gesture.clipId, {
    ...gesture.startDraft,
    ...nextAnchorPoint,
    scale: nextScale,
  })
}

function updateRotateGesture(gesture: RotateGesture, point: Point, event: PointerEvent) {
  const currentAngle = Math.atan2(point.y - gesture.pivot.y, point.x - gesture.pivot.x) * (180 / Math.PI)
  let deltaAngle = currentAngle - gesture.startAngle
  if (deltaAngle > 180) deltaAngle -= 360
  if (deltaAngle < -180) deltaAngle += 360

  const nextRotateZ = snapRotation(gesture.startDraft.rotateZ + deltaAngle, !event.shiftKey)

  applyGestureDraft(gesture.clipId, {
    ...gesture.startDraft,
    rotateZ: nextRotateZ,
  })
}

function flushAnchorMove() {
  if (anchorMoveFrame) cancelAnimationFrame(anchorMoveFrame)
  anchorMoveFrame = 0
  const gesture = activeGesture.value
  const event = pendingAnchorMove
  pendingAnchorMove = null
  if (gesture?.type !== 'anchor' || !event) return
  const draft = gesture.startDraft
  const dx = event.clientX - gesture.startClient.x
  const dy = event.clientY - gesture.startClient.y
  const scale = getCanvasScale()
  const local = unrotatePoint(gesture.handle.x + dx / scale - draft.x, gesture.handle.y + dy / scale - draft.y, draft.rotateZ)
  const snapped = snapAnchorToGrid({
    anchorX: draft.anchorX + local.x / (draft.width * draft.scale),
    anchorY: draft.anchorY + local.y / (draft.height * draft.scale),
    elementWidthPx: draft.width,
    elementHeightPx: draft.height,
    scale: draft.scale,
    viewportScale: scale,
    thresholdPx: SNAP_SCREEN_THRESHOLD,
    disableSnap: event.shiftKey,
  })
  const nextAnchorX = clamp(snapped.anchorX, 0, 1)
  const nextAnchorY = clamp(snapped.anchorY, 0, 1)
  gesture.snappedIndex = snapped.snappedIndex
  const nextAnchorPoint = getAnchorPointForCenter(
    gesture.center,
    draft,
    nextAnchorX,
    nextAnchorY,
    draft.scale,
    draft.rotateZ
  )

  // 原位操作只移动选框的变换原点，BAS 画面无须改写内联动画。
  drafts.value[gesture.clipId] = {
    ...draft,
    ...nextAnchorPoint,
    anchorX: nextAnchorX,
    anchorY: nextAnchorY,
  }
}

function finishGesture(event?: PointerEvent) {
  const gesture = activeGesture.value
  if (!gesture) return

  activeGesture.value = null
  snapLines.value = []
  releasePointer(gesture.pointerId)
  if (gesture.type === 'anchor') {
    const committed = event?.type === 'pointerup' && gesture.moved && anchorHandlePoint.value &&
      primarySelectedClipId.value === gesture.clipId &&
      commitDrafts([gesture.clipId], ['anchorX', 'anchorY'], new Map([[gesture.clipId, gesture.startDraft]]))
    if (!committed && gesture.moved) drafts.value[gesture.clipId] = gesture.startDraft
    return
  }
  if (gesture.type === 'child-drag') {
    const updates: Array<{ clipId: string; changes: Partial<AnyDanmu> }> = []
    let valid = event?.type !== 'pointercancel' && gesture.moved && gesture.valid
    for (const snapshot of gesture.snapshots) {
      const item = itemByClipId.value.get(snapshot.clipId)
      const geometry = item ? childDragGeometry(item, findDanmakuElement(snapshot.clipId)) : null
      const inverse = snapshot.inverseParent
      const unchangedParent = geometry?.element === snapshot.element &&
        (['a', 'b', 'c', 'd', 'e', 'f'] as const).every((key) => Math.abs(geometry.inverseParent[key] - inverse[key]) < 1e-6) &&
        geometry.parentWidth === snapshot.parentWidth && geometry.parentHeight === snapshot.parentHeight &&
        geometry.canvasWidth === snapshot.canvasWidth && geometry.canvasHeight === snapshot.canvasHeight
      if (snapshot.inlineTransform) {
        snapshot.element.style.setProperty('transform', snapshot.inlineTransform, snapshot.inlinePriority)
      } else {
        snapshot.element.style.removeProperty('transform')
      }
      if (!item || !unchangedParent || !Number.isFinite(snapshot.localX) || !Number.isFinite(snapshot.localY)) {
        valid = false
        continue
      }
      const changes: Partial<AnyDanmu> = {}
      if (Math.abs(snapshot.localX - snapshot.transform.e) > DRAFT_CHANGE_EPSILON) {
        changes.x = `${round(snapshot.localX / snapshot.parentWidth * 100)}%`
      }
      if (Math.abs(snapshot.localY - snapshot.transform.f) > DRAFT_CHANGE_EPSILON) {
        changes.y = `${round(snapshot.localY / snapshot.parentHeight * 100)}%`
      }
      if (Object.keys(changes).length) updates.push({ clipId: snapshot.clipId, changes })
    }
    if (valid && updates.length) emit('commit', updates)
    scheduleStageSync()
    return
  }


  if (gesture.type === 'drag') {
    if (event?.type === 'pointercancel') {
      for (const snapshot of gesture.snapshots) applyGestureDraft(snapshot.clipId, cloneDraft(snapshot))
      restoreGestureInlineTransforms()
      return
    }
    const committed = gesture.moved
      ? commitDrafts(
          gesture.snapshots.map((snapshot) => snapshot.clipId),
          ['x', 'y'],
          new Map(gesture.snapshots.map((snapshot) => [snapshot.clipId, snapshot]))
        )
      : false
    if (!committed) restoreGestureInlineTransforms()
    else gestureInlineTransformBackups.clear()
    return
  }

  if (gesture.type === 'path-node') {
    const currentEditor = pathEditor.value
    if (event?.type === 'pointercancel' || isClipLocked(gesture.clipId)) {
      if (currentEditor?.clipId === gesture.clipId) {
        pathEditor.value = {
          ...currentEditor,
          clipId: gesture.clipId,
          draftD: gesture.startD,
        }
      }
      applyLivePathDomD(gesture.clipId, gesture.startD)
      if (isClipLocked(gesture.clipId)) {
        exitPathNodeEdit()
      }
      return
    }
    if (gesture.moved && currentEditor && currentEditor.clipId === gesture.clipId && currentEditor.draftD !== gesture.startD) {
      emit('commit', [{ clipId: gesture.clipId, changes: { d: currentEditor.draftD } as Partial<AnyDanmu> }])
    }
    return
  }

  if (gesture.type === 'motion-path-waypoint') {
    if (event?.type === 'pointercancel') {
      cancelPendingWaypointMove()
    } else {
      flushPendingWaypointMove()
    }
    const override = motionPathDragOverride.value
    motionPathDragOverride.value = null
    const contextLocked = Boolean(props.motionPathContext?.trackLocked)
    if (event?.type === 'pointercancel' || contextLocked || isClipLocked(gesture.clipId)) {
      if (gesture.syncsCurrentDraft && gesture.startDraft) {
        applyGestureDraft(gesture.clipId, cloneDraft(gesture.startDraft))
        restoreGestureInlineTransforms()
      }
      return
    }
    if (!gesture.moved) {
      restoreGestureInlineTransforms()
      emit('select-motion-path-waypoint', {
        clipId: gesture.clipId,
        waypointId: gesture.waypointId,
        absoluteTimeMs: gesture.absoluteTimeMs,
      })
      return
    }
    const changedX = override?.x !== undefined ? String(override.x) : undefined
    const changedY = override?.y !== undefined ? String(override.y) : undefined
    if (changedX !== undefined || changedY !== undefined) {
      emit('commit-motion-path-waypoint', {
        clipId: gesture.clipId,
        waypointId: gesture.waypointId,
        isBase: gesture.isBase,
        ...(changedX !== undefined ? { worldX: changedX } : {}),
        ...(changedY !== undefined ? { worldY: changedY } : {}),
      })
      gestureInlineTransformBackups.clear()
    } else {
      restoreGestureInlineTransforms()
    }
    return
  }

  if (event?.type === 'pointercancel') {
    applyGestureDraft(gesture.clipId, cloneDraft(gesture.startDraft))
    restoreGestureInlineTransforms()
    return
  }

  let committed = false
  if (gesture.type === 'scale') {
    committed = commitDrafts(
      [gesture.clipId],
      ['x', 'y', 'scale'],
      new Map([[gesture.clipId, gesture.startDraft]])
    )
  } else if (gesture.type === 'rotate') {
    committed = commitDrafts(
      [gesture.clipId],
      ['rotateZ'],
      new Map([[gesture.clipId, gesture.startDraft]])
    )
  }
  if (!committed) restoreGestureInlineTransforms()
  else gestureInlineTransformBackups.clear()
}

function onTargetPointerDown(event: PointerEvent, clipId: string) {
  if (event.button !== 0 || event.altKey) return

  event.preventDefault()
  event.stopPropagation()
  focusStage()
  penetrationCycle.value = null

  if (textEditor.value && textEditor.value.clipId !== clipId) {
    commitTextEdit()
  }
  if (pathEditor.value && pathEditor.value.clipId !== clipId) {
    exitPathNodeEdit()
  }

  const additive = event.shiftKey || event.ctrlKey || event.metaKey
  const isSelected = selectedClipIdSet.value.has(clipId)

  if (additive) {
    const nextSelection = isSelected
      ? selectedClipIds.value.filter((selectedClipId) => selectedClipId !== clipId)
      : [...selectedClipIds.value, clipId]
    emitSelection(nextSelection, isSelected ? nextSelection[0] ?? null : clipId)
    return
  }

  if (!isSelected) {
    emitSelection([clipId], clipId)
  } else {
    emitSelection(selectedClipIds.value, clipId)
  }

  startDragGesture(event, clipId)
}

function onTargetContextMenu(event: MouseEvent, clipId: string) {
  event.preventDefault()
  event.stopPropagation()

  if (textEditor.value && textEditor.value.clipId !== clipId) {
    commitTextEdit()
  }

  const point = screenToCanvas(event.clientX, event.clientY)
  const hitItemsTopToBottom = point
    ? findHitItemsAtCanvasPoint(sortedActiveItems.value, point, getDraft)
    : []
  const hitClipIds = hitItemsTopToBottom.map((item) => item.clipId)
  const effectiveHitIds = hitClipIds.includes(clipId) ? hitClipIds : [clipId, ...hitClipIds]

  let targetClipId = clipId
  const currentPrimary = selectedClipIds.value[0] ?? null
  if (
    penetrationCycle.value &&
    currentPrimary === penetrationCycle.value.clipId &&
    effectiveHitIds.includes(penetrationCycle.value.clipId)
  ) {
    targetClipId = penetrationCycle.value.clipId
  } else {
    penetrationCycle.value = null
    if (!selectedClipIdSet.value.has(targetClipId)) {
      emitSelection([targetClipId], targetClipId)
    } else if (selectedClipIds.value[0] !== targetClipId) {
      emitSelection(selectedClipIds.value, targetClipId)
    }
  }

  const targetItem = itemByClipId.value.get(targetClipId)
  if (!targetItem) return

  const canMove = (action: CanvasLayerAction) =>
    computeLayerZIndexChanges(sortedActiveItems.value, targetClipId, action).length > 0

  const nextLayerBelowId = resolveNextLayerBelowClipId(effectiveHitIds, targetClipId)

  const applyLayerAction = (action: CanvasLayerAction) => {
    const updates = computeLayerZIndexChanges(sortedActiveItems.value, targetClipId, action)
    if (!updates.length) return
    emit(
      'commit',
      updates.map((update) => ({
        clipId: update.clipId,
        changes: { zIndex: update.zIndex } as Partial<AnyDanmu>,
      }))
    )
  }

  const selectLayerBelow = () => {
    if (!nextLayerBelowId) return
    penetrationCycle.value = { clipId: nextLayerBelowId }
    emitSelection([nextLayerBelowId], nextLayerBelowId)
  }

  contextMenu.show(
    event,
    'canvas-item',
    {
      id: targetClipId,
      clipId: targetClipId,
      trackLocked: Boolean(targetItem.trackLocked),
      canBringToFront: canMove('front'),
      canBringForward: canMove('forward'),
      canSendBackward: canMove('backward'),
      canSendToBack: canMove('back'),
      canSelectLayerBelow: Boolean(nextLayerBelowId),
    },
    {
      'canvas.bringToFront': () => applyLayerAction('front'),
      'canvas.bringForward': () => applyLayerAction('forward'),
      'canvas.sendBackward': () => applyLayerAction('backward'),
      'canvas.sendToBack': () => applyLayerAction('back'),
      'canvas.selectLayerBelow': () => selectLayerBelow(),
    }
  )
}

function onTargetDoubleClick(clipId: string) {
  const item = itemByClipId.value.get(clipId)
  if (item?.danmu.type === 'path') {
    startPathNodeEdit(clipId)
    return
  }
  startTextEdit(clipId)
}

function onStagePointerDown(event: PointerEvent) {
  if (event.button !== 0 || event.altKey) return
  if (!overlayRootRef.value) return
  penetrationCycle.value = null

  const target = event.target as HTMLElement | null
  if (
    target?.closest('.transform-handle') ||
    target?.closest('.transform-path-handle') ||
    target?.closest('.transform-path-hit') ||
    target?.closest('.transform-path-toolbar') ||
    target?.closest('.transform-motion-waypoint') ||
    target?.closest('.transform-target') ||
    target?.closest('.transform-text-editor')
  ) {
    return
  }

  if (textEditor.value) {
    commitTextEdit()
  }

  if (pathEditor.value) {
    exitPathNodeEdit()
    return
  }

  const point = screenToCanvas(event.clientX, event.clientY, true)
  if (!point) return

  marquee.value = {
    startX: point.x,
    startY: point.y,
    currentX: point.x,
    currentY: point.y,
    additive: event.shiftKey || event.ctrlKey || event.metaKey,
    baseSelection: event.shiftKey || event.ctrlKey || event.metaKey ? [...selectedClipIds.value] : [],
  }

  updateMarqueeSelection()
}

function getMarqueeBox() {
  if (!marquee.value) return null

  const left = Math.min(marquee.value.startX, marquee.value.currentX)
  const top = Math.min(marquee.value.startY, marquee.value.currentY)
  const right = Math.max(marquee.value.startX, marquee.value.currentX)
  const bottom = Math.max(marquee.value.startY, marquee.value.currentY)

  return { left, top, right, bottom }
}

function updateMarqueeSelection() {
  const marqueeBox = getMarqueeBox()
  if (!marqueeBox || !marquee.value) return

  const hitIds = sortedActiveItems.value
    .filter((item) => {
      const draft = getDraft(item.clipId)
      if (!draft) return false
      const bounds = getDraftAabb(draft)
      return !(
        bounds.right < marqueeBox.left ||
        bounds.left > marqueeBox.right ||
        bounds.bottom < marqueeBox.top ||
        bounds.top > marqueeBox.bottom
      )
    })
    .map((item) => item.clipId)

  const nextSelection = marquee.value.additive
    ? [...marquee.value.baseSelection, ...hitIds]
    : hitIds

  emitSelection(nextSelection, hitIds[hitIds.length - 1] ?? marquee.value.baseSelection[0] ?? null)
}

function onWindowPointerMove(event: PointerEvent) {
  const gesture = activeGesture.value
  if (gesture) {
    if (event.pointerId !== gesture.pointerId) return
    if (gesture.type === 'anchor') {
      if (!gesture.moved) {
        // 无位移的两次单击需要保留原手柄作为 dblclick 目标。
        if (Math.hypot(event.clientX - gesture.startClient.x, event.clientY - gesture.startClient.y) <= 2) return
        gesture.moved = true
        capturePointer(event.pointerId)
      }
      pendingAnchorMove = event
      if (!anchorMoveFrame) anchorMoveFrame = requestAnimationFrame(flushAnchorMove)
      return
    }
    if (gesture.type === 'motion-path-waypoint') {
      pendingWaypointMove = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey,
      }
      if (!waypointMoveFrame) {
        waypointMoveFrame = requestAnimationFrame(() => {
          flushPendingWaypointMove()
        })
      }
      return
    }
    const point = screenToCanvas(event.clientX, event.clientY)
    if (!point) return

    if (gesture.type === 'drag') {
      updateDragGesture(gesture, point, event)
    } else if (gesture.type === 'child-drag') {
      updateChildDragGesture(gesture, point)
    } else if (gesture.type === 'scale') {
      updateScaleGesture(gesture, point)
    } else if (gesture.type === 'rotate') {
      updateRotateGesture(gesture, point, event)
    } else if (gesture.type === 'path-node') {
      updatePathNodeGesture(gesture, point, event)
    }
    return
  }

  if (!marquee.value) return
  const point = screenToCanvas(event.clientX, event.clientY, true)
  if (!point) return

  marquee.value.currentX = point.x
  marquee.value.currentY = point.y
  updateMarqueeSelection()
}

function onWindowPointerUp(event: PointerEvent) {
  if (activeGesture.value) {
    if (event.pointerId !== activeGesture.value.pointerId) return
    if (activeGesture.value.type === 'anchor' && activeGesture.value.moved) {
      pendingAnchorMove = event.type === 'pointerup' ? event : null
      flushAnchorMove()
    }
    if (activeGesture.value.type === 'motion-path-waypoint') {
      if (event.type === 'pointercancel') {
        cancelPendingWaypointMove()
      } else {
        flushPendingWaypointMove()
      }
    }
    finishGesture(event)
    return
  }
  marquee.value = null
}

function commitTextEdit() {
  if (!textEditor.value) return

  const currentEditor = textEditor.value
  const item = itemByClipId.value.get(currentEditor.clipId)
  textEditor.value = null

  if (!item || item.trackLocked) return

  emit('commit', [
    {
      clipId: currentEditor.clipId,
      changes: {
        [currentEditor.field]: currentEditor.value,
      } as Partial<AnyDanmu>,
    },
  ])

  nextTick(() => {
    scheduleStageSync()
  })
}

function cancelTextEdit() {
  textEditor.value = null
}

function startTextEdit(clipId: string) {
  const item = itemByClipId.value.get(clipId)
  if (!item || item.trackLocked) return
  if (unsupportedTransforms.value.has(clipId)) return
  if (item.danmu.type !== 'text' && item.danmu.type !== 'button') return

  emitSelection([clipId], clipId)

  textEditor.value = {
    clipId,
    field: item.danmu.type === 'text' ? 'content' : 'text',
    value: item.editableText ?? (item.danmu.type === 'text' ? item.danmu.content ?? '' : item.danmu.text ?? ''),
  }

  nextTick(() => {
    textEditorRef.value?.focus()
    textEditorRef.value?.select()
  })
}

function onTextEditorKeydown(event: KeyboardEvent) {
  const currentEditor = textEditor.value
  if (!currentEditor) return

  if (event.key === 'Escape') {
    event.preventDefault()
    cancelTextEdit()
    return
  }

  if (event.key === 'Enter' && (currentEditor.field === 'text' || event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    commitTextEdit()
  }
}

function cancelAnchorGesture() {
  if (activeGesture.value?.type !== 'anchor') return
  pendingAnchorMove = null
  flushAnchorMove()
  finishGesture()
}

function nudgeCanvas(delta: Point) {
  if (textEditor.value || timelineStore.isPlaying || timelineStore.effectScopeLocked) return
  // 按住路点但尚未拖动时，先按单击完成选中，避免松手时旧手势覆盖按键结果。
  if (activeGesture.value?.type === 'motion-path-waypoint') {
    flushPendingWaypointMove()
    if (!activeGesture.value.moved) finishGesture()
  }
  if (activeGesture.value) return
  const view = pathNodeView.value
  if (view && view.selectedSegmentIndex !== null) {
    const node = view.nodes.find(item => item.segmentIndex === view.selectedSegmentIndex)
    if (!node || isClipLocked(view.clipId)) return
    runNudge(`node:${view.clipId}:${node.segmentIndex}`, () => {
      commitPathTopologyChange(nudgePathAnchor(view.d, node, delta, view.viewport))
    })
    return
  }

  const reference = timelineStore.canvasReferenceSize ?? { width: props.containerWidth, height: props.containerHeight }
  const context = props.motionPathContext
  // 时间轴微调可能拆出新位置通道帧；路点 ID 以 Store 重映射后的选区为准。
  if (context && focusedWaypointClipId === context.clip.id && timelineStore.selectedKeyframeId) {
    const waypoint = motionPathView.value?.waypoints.find(item => item.id === timelineStore.selectedKeyframeId)
    const clipId = context.clip.id
    if (!waypoint || context.trackLocked || isClipLocked(clipId)) return
    const projected = context.clip.threeD && context.cameraScene && !context.cameraScene.disabled
    const changes = nudgePosition(waypoint, delta, reference, { bothAxes: Boolean(projected) })
    const world = projected ? unprojectScreenDanmuChanges({
      changes, currentScreenDanmu: context.resource, zWorld: waypoint.worldZ, clipId,
      timelineTimeMs: waypoint.absoluteTimeMs, scene: context.cameraScene, reference
    }) : changes
    runNudge(`waypoint:${clipId}:${waypoint.id}`, () => emit('commit-motion-path-waypoint', {
      clipId, waypointId: waypoint.id, isBase: waypoint.isBase,
      worldX: typeof world.x === 'string' ? world.x : undefined,
      worldY: typeof world.y === 'string' ? world.y : undefined
    }), { allowPointerDown: true })
    return
  }

  const movable = activeSelectedClipIds.value.filter(id => !isClipLocked(id))
  const targets: CanvasNudgeTarget[] = []
  for (const clipId of filterNudgeRoots(movable, allItemByClipId.value)) {
    const item = itemByClipId.value.get(clipId)
    if (!item) continue
    if (item.parentClipId) {
      const geometry = childDragGeometry(item, findDanmakuElement(clipId), true)
      if (!geometry) continue
      const size = { width: geometry.parentWidth, height: geometry.parentHeight }
      targets.push({ clipId, parent: { size, inverse: geometry.inverseParent } })
    } else {
      targets.push({ clipId })
    }
  }
  if (targets.length) {
    runNudge(`canvas:${props.currentTimeMs}:${targets.map(item => item.clipId).join(',')}`, () => emit('nudge', targets, delta))
  }
}

function onWindowKeyDown(event: KeyboardEvent) {
  if (activeGesture.value?.type === 'anchor' && event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    cancelAnchorGesture()
    return
  }
  if (event.isComposing || event.keyCode === 229 || document.querySelector("[role='dialog'], [role='alertdialog']")) return
  if (document.activeElement === stageFocus.value) {
    const shortcut = editorShortcut(event, 'canvas')
    if (event.key === 'Escape') blurStage()
    if ((shortcut === 'nudgeCanvas' || shortcut === 'nudgeCanvasTen') && !isNavigationKeyReserved(event)) {
      const delta = canvasNudgeDelta(event.code, shortcut === 'nudgeCanvasTen')
      if (!delta) return
      event.preventDefault()
      event.stopPropagation()
      nudgeCanvas(delta)
      return
    }
  }
  if (activeGesture.value?.type === 'motion-path-waypoint' && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    abortMotionPathWaypointGesture()
    return
  }
  if (activeGesture.value?.type === 'path-node' && event.key === 'Escape') {
    const gesture = activeGesture.value
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    releasePointer(gesture.pointerId)
    if (pathEditor.value?.clipId === gesture.clipId) {
      pathEditor.value = {
        ...pathEditor.value,
        clipId: gesture.clipId,
        draftD: gesture.startD,
      }
    }
    applyLivePathDomD(gesture.clipId, gesture.startD)
    activeGesture.value = null
    return
  }
  if (!pathEditor.value) return
  const targetNode = event.target instanceof Node ? event.target : null
  if (isEditableEventTarget(event.target) && (!targetNode || !overlayRootRef.value?.contains(targetNode))) {
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    exitPathNodeEdit()
    return
  }
  if (
    (event.key === 'Delete' || event.key === 'Backspace') &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    if (isEditableEventTarget(event.target) || isEditableEventTarget(document.activeElement)) return
    const view = pathNodeView.value
    if (!view || view.selectedSegmentIndex === null) return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    deleteSelectedPathNode()
  }
}

const handleStageAnimationEnd = (event: AnimationEvent) => {
  if (activeGesture.value) return
  const target = event.target
  if (target instanceof HTMLElement && target.classList.contains('bas-danmaku-item')) {
    // bas.js transience 在 animationend 仅修改 style.fontSize/transform 时不会触发 childList 变更，须同步重测盒。
    scheduleStageSync()
  }
}

function observeStageMutations() {
  mutationObserver?.disconnect()
  mutationObserver = null
  observedStageElement?.removeEventListener('animationend', handleStageAnimationEnd)
  observedStageElement = null

  const stageElement = overlayRootRef.value?.parentElement
  if (!stageElement) return

  stageElement.addEventListener('animationend', handleStageAnimationEnd)
  observedStageElement = stageElement

  if (typeof MutationObserver === 'undefined') return

  mutationObserver = new MutationObserver((records) => {
    // 拖动时参考点挂载在选框内，不能触发对整台 BAS 舞台的重复测量。
    if (activeGesture.value?.type === 'anchor' && records.every(record => overlayRootRef.value?.contains(record.target))) return
    scheduleStageSync()
  })

  mutationObserver.observe(stageElement, {
    childList: true,
    subtree: true,
  })
}

// offsetWidth 会提前舍去布局小数；在未投影的内层盒上按浏览器实际平移规则换算。
function readTextSize(clipId: string) {
  const inner = actualInnerElements.get(clipId)
  if (!inner?.isConnected || !itemByClipId.value.has(clipId)) return null
  const style = getComputedStyle(inner)
  const scale = style.transform === 'none' ? 1 : new DOMMatrixReadOnly(style.transform).a
  const size = resolveTextAnchorSize(Number.parseFloat(style.width), Number.parseFloat(style.height), scale)
  return size.width > 0 && size.height > 0 ? size : null
}

onMounted(() => {
  mounted = true
  timelineStore.registerCanvasAlignHandler(alignSelection)
  timelineStore.registerTextSizeHandler(readTextSize)
  window.addEventListener('blur', cancelAnchorGesture)
  observeStageMutations()
  scheduleStageSync()
  if (document.fonts) {
    void document.fonts.ready.then(() => { if (mounted) scheduleStageSync() })
    document.fonts.addEventListener?.('loadingdone', scheduleStageSync)
  }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerdown', blurStage, true)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerUp)
  window.addEventListener('keydown', onWindowKeyDown, true)
})

onBeforeUnmount(() => {
  if (activeGesture.value) emit('gesture-change', false)
  mounted = false
  cancelAnchorGesture()
  window.removeEventListener('blur', cancelAnchorGesture)
  timelineStore.registerTextSizeHandler(null)
  cancelPendingWaypointMove()
  timelineStore.registerCanvasAlignHandler(null)
  timelineStore.setCanvasAlignTargetIds([])
  const gesture = activeGesture.value
  if (gesture) releasePointer(gesture.pointerId)
  if (gesture?.type === 'path-node') {
    applyLivePathDomD(gesture.clipId, gesture.startD)
  }
  motionPathDragOverride.value = null
  if (timelineStore.pathNodeEditClipId) {
    timelineStore.setPathNodeEditClip(null)
  }
  if (gesture?.type === 'child-drag') {
    for (const snapshot of gesture.snapshots) {
      if (snapshot.inlineTransform) {
        snapshot.element.style.setProperty('transform', snapshot.inlineTransform, snapshot.inlinePriority)
      } else {
        snapshot.element.style.removeProperty('transform')
      }
    }
  }
  restoreGestureInlineTransforms()
  if (syncFrame) {
    cancelAnimationFrame(syncFrame)
  }
  mutationObserver?.disconnect()
  mutationObserver = null
  observedStageElement?.removeEventListener('animationend', handleStageAnimationEnd)
  observedStageElement = null
  document.fonts?.removeEventListener?.('loadingdone', scheduleStageSync)
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerdown', blurStage, true)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
  window.removeEventListener('keydown', onWindowKeyDown, true)
})

watch(
  () => [props.motionPathContext?.clip.id ?? null, Boolean(props.motionPathContext?.trackLocked)] as const,
  ([clipId, locked]) => {
    const gesture = activeGesture.value
    if (gesture?.type === 'motion-path-waypoint') {
      if (!clipId || clipId !== gesture.clipId || locked || isClipLocked(gesture.clipId)) {
        abortMotionPathWaypointGesture()
      }
    }
  }
)

watch(() => Boolean(anchorHandlePoint.value), visible => {
  if (!visible) cancelAnchorGesture()
})

watch(
  () => [props.selectedClipIds, props.selectedClipId] as const,
  ([clipIds, propPrimaryId]) => {
    cancelAnchorGesture()
    if (marquee.value || activeGesture.value) return
    const validIds = clipIds.filter((clipId) => allItemByClipId.value.has(clipId))
    const primaryClipId = propPrimaryId && validIds.includes(propPrimaryId)
      ? propPrimaryId
      : validIds[0] ?? null
    const orderedIds = primaryClipId
      ? [primaryClipId, ...validIds.filter((clipId) => clipId !== primaryClipId)]
      : []
    if (orderedIds.join('|') !== selectedClipIds.value.join('|')) {
      selectedClipIds.value = orderedIds
    }
    if (pathEditor.value && (orderedIds.length !== 1 || orderedIds[0] !== pathEditor.value.clipId)) {
      exitPathNodeEdit()
    }
    if (penetrationCycle.value && primaryClipId !== penetrationCycle.value.clipId) {
      penetrationCycle.value = null
    }
    motionPathDragOverride.value = null
    scheduleStageSync()
  },
  { immediate: true, deep: true }
)

watch(
  () => timelineStore.pathNodeEditClipId,
  (clipId) => {
    if (!clipId) {
      if (pathEditor.value) {
        if (activeGesture.value?.type === 'path-node') {
          releasePointer(activeGesture.value.pointerId)
          applyLivePathDomD(activeGesture.value.clipId, activeGesture.value.startD)
          activeGesture.value = null
        }
        pathEditor.value = null
      }
      return
    }
    if (pathEditor.value?.clipId === clipId) return
    if (canEditPathNodes(clipId)) {
      startPathNodeEdit(clipId)
    } else {
      timelineStore.setPathNodeEditClip(null)
    }
  },
  { immediate: true }
)

watch(
  () => props.items,
  () => {
    if (pathEditor.value) {
      const clipId = pathEditor.value.clipId
      if (!canEditPathNodes(clipId) || selectedClipIds.value.length !== 1 || selectedClipIds.value[0] !== clipId) {
        exitPathNodeEdit()
      } else if (activeGesture.value?.type !== 'path-node') {
        const item = itemByClipId.value.get(clipId)
        if (item?.danmu.type === 'path') {
          const nextD = item.danmu.d ?? ''
          const resolved = resolveSelectedPathSelection(
            nextD,
            pathEditor.value.selectedSegmentIndex,
            pathEditor.value.selectedEdgeSegmentIndex
          )
          pathEditor.value = {
            clipId,
            draftD: nextD,
            selectedSegmentIndex: resolved.selectedSegmentIndex,
            selectedEdgeSegmentIndex: resolved.selectedEdgeSegmentIndex,
          }
        }
      }
    }
    scheduleStageSync()
  },
  { immediate: true }
)

watch(
  alignableClipIds,
  (ids) => {
    timelineStore.setCanvasAlignTargetIds(ids)
  },
  { immediate: true }
)

watch(
  () => [timelineStore.parentReferenceSizes, timelineStore.canvasReferenceSize],
  scheduleStageSync,
  { deep: true }
)
</script>

<template>
  <div
    ref="overlayRootRef"
    class="transform-controls absolute inset-0"
    :class="{ 'overflow-clip': clipSelectionToStage }"
    :style="{ '--transform-inverse-zoom': getInverseCanvasScale() }"
    @pointerdown="onStagePointerDown"
  >
    <div
      ref="stageFocus"
      data-ui="transform-stage-focus"
      class="transform-stage-focus pointer-events-none absolute outline-none"
      role="group"
      tabindex="-1"
      :aria-label="t('preview.transform.nudge')"
    />
    <div class="transform-targets-layer absolute inset-0 pointer-events-none">
      <div
        v-for="(item, index) in sortedActiveItems"
        :key="item.clipId"
        :ref="(el) => setOverlayElement(item.clipId, el)"
        class="transform-target absolute"
        :class="{
          'transform-target--selected': activeSelectedClipIdSet.has(item.clipId),
          'transform-target--editing': textEditor?.clipId === item.clipId || pathNodeView?.clipId === item.clipId,
          'transform-target--path-editing': pathNodeView?.clipId === item.clipId,
        }"
        :data-clip-id="item.clipId"
        :data-z-index="getEffectiveZIndex(item.danmu)"
        :title="
          unsupportedTransforms.has(item.clipId)
            ? t('preview.transform.unsupportedTransformTitle')
            : item.parentClipId
              ? t('preview.transform.childDragHintTitle')
              : activeSelectedClipIds.length > 1 && activeSelectedClipIds.some((id) => itemByClipId.get(id)?.parentClipId)
                ? t('preview.transform.mixedSelectionHintTitle')
                : t('preview.transform.nudge')
        "
        :style="getOverlayStyle(item.clipId, index + 1)"
        @pointerdown="(event) => onTargetPointerDown(event, item.clipId)"
        @dblclick.stop="onTargetDoubleClick(item.clipId)"
        @contextmenu.prevent.stop="(event) => onTargetContextMenu(event, item.clipId)"
      >
        <div v-if="(!selectedBoundsStyle && pathNodeView?.clipId !== item.clipId) || !activeSelectedClipIdSet.has(item.clipId)" class="transform-target__chrome" />
      </div>
    </div>

    <svg v-if="followGhost" data-ui="follow-ghost" aria-hidden="true"
      class="absolute inset-0 z-30 pointer-events-none overflow-visible text-primary"
      :width="containerWidth" :height="containerHeight" fill="none" stroke="currentColor">
      <g :transform="followGhost.matrix">
        <polyline :points="followGhost.line" stroke-dasharray="5 4" stroke-width="2" vector-effect="non-scaling-stroke" />
        <g v-for="(p, i) in followGhost.ends" :key="i" :transform="`translate(${p.x} ${p.y}) scale(${1 / (canvasScale || 1)})`">
          <circle v-if="!i" r="4" class="fill-panel" stroke-width="2" />
          <path :d="i ? 'M-13 -5 L-4 0 L-13 5 Z' : 'M5 -4 L12 0 L5 4'" :transform="`rotate(${p.angle})`"
            :fill="i ? 'currentColor' : 'none'" stroke-width="2" />
          <path v-if="p.rotateZ !== undefined" data-ui="follow-heading" d="M0 0 H19 M15 -3 L19 0 L15 3"
            :transform="`rotate(${p.rotateZ})`" class="stroke-caution" stroke-width="2" />
        </g>
      </g>
    </svg>
    <svg
      v-if="motionPathView"
      data-ui="motion-path-overlay"
      class="transform-motion-path-overlay pointer-events-none absolute inset-0 overflow-visible"
      :viewBox="`0 0 ${containerWidth} ${containerHeight}`"
      :width="containerWidth"
      :height="containerHeight"
    >
      <polyline
        v-for="(polyline, lineIdx) in motionPathView.polylines"
        :key="`mp-line-${lineIdx}`"
        data-ui="motion-path-line"
        class="transform-motion-path-overlay__line"
        fill="none"
        :points="polyline.map((pt) => `${pt.x},${pt.y}`).join(' ')"
      />
      <line
        v-for="(jump, jumpIdx) in motionPathView.stepJumps"
        :key="`mp-jump-${jumpIdx}`"
        data-ui="motion-path-step-jump"
        class="transform-motion-path-overlay__step"
        :x1="jump.from.x"
        :y1="jump.from.y"
        :x2="jump.to.x"
        :y2="jump.to.y"
      />
      <circle
        v-for="(marker, markerIdx) in motionPathView.stepMarkers"
        :key="`mp-step-marker-${markerIdx}`"
        data-ui="motion-path-step-marker"
        class="transform-motion-path-overlay__step-marker"
        :cx="marker.x"
        :cy="marker.y"
        :r="2.4 * getInverseCanvasScale()"
      />
      <circle
        v-for="(dot, dotIdx) in motionPathView.speedDots"
        :key="`mp-dot-${dotIdx}`"
        data-ui="motion-path-speed-dot"
        class="transform-motion-path-overlay__dot"
        :cx="dot.x"
        :cy="dot.y"
        :r="1.75 * getInverseCanvasScale()"
      />
    </svg>

    <template v-if="motionPathView">
      <button
        v-for="(wp, wpIdx) in motionPathView.waypoints"
        :key="`mp-wp-${wp.id}`"
        type="button"
        data-ui="motion-path-waypoint"
        :data-waypoint-id="wp.id"
        :data-waypoint-base="wp.isBase ? 'true' : 'false'"
        :data-waypoint-oob="wp.isOutOfBounds ? 'true' : 'false'"
        :data-waypoint-active="isMotionWaypointActive(wp) ? 'true' : 'false'"
        class="transform-handle transform-motion-waypoint absolute"
        :class="{
          'transform-motion-waypoint--active': isMotionWaypointActive(wp),
          'transform-motion-waypoint--base': wp.isBase,
          'transform-motion-waypoint--oob': wp.isOutOfBounds,
          'transform-motion-waypoint--locked': Boolean(props.motionPathContext?.trackLocked),
          'transform-handle--engaged':
            activeGesture?.type === 'motion-path-waypoint' && activeGesture.waypointId === wp.id,
        }"
        :style="getHandlePositionStyle({ x: wp.x, y: wp.y }, 16)"
        :title="t('preview.transform.motionPathWaypoint', { index: wpIdx + 1 })"
        :aria-label="t('preview.transform.motionPathWaypoint', { index: wpIdx + 1 })"
        @pointerdown="(event) => onMotionWaypointPointerDown(event, wp)"
      >
        <span class="transform-handle__cap" />
      </button>
    </template>

    <svg
      v-if="pathNodeView"
      data-ui="path-node-overlay"
      class="transform-path-overlay pointer-events-none absolute inset-0 overflow-visible"
      :viewBox="`0 0 ${containerWidth} ${containerHeight}`"
      :width="containerWidth"
      :height="containerHeight"
    >
      <svg
        v-if="pathNodeView.viewport.viewBox"
        :x="pathNodeView.viewport.left"
        :y="pathNodeView.viewport.top"
        :width="pathNodeView.viewport.width"
        :height="pathNodeView.viewport.height"
        :viewBox="pathNodeView.viewport.viewBox.join(' ')"
        class="overflow-visible"
      >
        <path
          :d="pathNodeView.d"
          class="transform-path-overlay__wire"
          fill="none"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="seg in pathNodeView.segments"
          :key="`wire-selected-${seg.segmentIndex}`"
          v-show="pathNodeView.selectedEdgeSegmentIndex === seg.segmentIndex"
          :d="seg.segmentD"
          class="transform-path-overlay__wire-selected"
          fill="none"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="seg in pathNodeView.segments"
          :key="`wire-hit-${seg.segmentIndex}`"
          data-ui="path-segment-wire"
          :data-segment-index="seg.segmentIndex"
          :data-segment-kind="seg.kind"
          :d="seg.segmentD"
          class="transform-path-overlay__hit transform-path-hit"
          fill="none"
          vector-effect="non-scaling-stroke"
          @pointerdown.stop="selectPathEdge(seg.segmentIndex)"
          @dblclick.stop="togglePathSegmentCurve(seg.segmentIndex)"
        />
      </svg>
      <g
        v-else
        :transform="`translate(${pathNodeView.viewport.left}, ${pathNodeView.viewport.top}) scale(${pathNodeView.viewport.fallbackScale ?? 1})`"
      >
        <path
          :d="pathNodeView.d"
          class="transform-path-overlay__wire"
          fill="none"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="seg in pathNodeView.segments"
          :key="`wire-selected-${seg.segmentIndex}`"
          v-show="pathNodeView.selectedEdgeSegmentIndex === seg.segmentIndex"
          :d="seg.segmentD"
          class="transform-path-overlay__wire-selected"
          fill="none"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="seg in pathNodeView.segments"
          :key="`wire-hit-${seg.segmentIndex}`"
          data-ui="path-segment-wire"
          :data-segment-index="seg.segmentIndex"
          :data-segment-kind="seg.kind"
          :d="seg.segmentD"
          class="transform-path-overlay__hit transform-path-hit"
          fill="none"
          vector-effect="non-scaling-stroke"
          @pointerdown.stop="selectPathEdge(seg.segmentIndex)"
          @dblclick.stop="togglePathSegmentCurve(seg.segmentIndex)"
        />
      </g>
      <template v-for="handle in pathNodeView.handles" :key="`stem-${handle.id}`">
        <line
          class="transform-path-overlay__stem"
          :x1="handle.anchorCanvas.x"
          :y1="handle.anchorCanvas.y"
          :x2="handle.canvas.x"
          :y2="handle.canvas.y"
        />
        <line
          v-if="handle.secondaryAnchorCanvas"
          class="transform-path-overlay__stem"
          :x1="handle.secondaryAnchorCanvas.x"
          :y1="handle.secondaryAnchorCanvas.y"
          :x2="handle.canvas.x"
          :y2="handle.canvas.y"
        />
      </template>
    </svg>

    <template v-if="pathNodeView">
      <div
        v-if="pathToolbarStyle"
        data-ui="path-node-toolbar"
        class="transform-path-toolbar absolute inline-flex items-center gap-0.5 rounded-md border border-border bg-popover/95 p-0.5 text-foreground shadow-sm"
        :style="pathToolbarStyle"
        @pointerdown.stop
      >
        <button
          type="button"
          data-ui="path-toggle-curve"
          class="transform-path-toolbar__btn size-6 rounded-sm inline-flex items-center justify-center transition-colors disabled:opacity-40 disabled:pointer-events-none"
          :class="pathNodeView.activeCurveSegment?.isCurve ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'"
          :disabled="!pathNodeView.activeCurveSegment?.canToggleCurve"
          :aria-pressed="Boolean(pathNodeView.activeCurveSegment?.isCurve)"
          :title="t('preview.transform.pathToggleCurve')"
          :aria-label="t('preview.transform.pathToggleCurve')"
          @click.stop="togglePathSegmentCurve()"
        >
          <Spline class="size-3.5" />
        </button>
        <button
          type="button"
          data-ui="path-toggle-closed"
          class="transform-path-toolbar__btn size-6 rounded-sm inline-flex items-center justify-center transition-colors"
          :class="pathNodeView.activeSubpathClosed ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'"
          :aria-pressed="pathNodeView.activeSubpathClosed"
          :title="t('preview.transform.pathToggleClosed')"
          :aria-label="t('preview.transform.pathToggleClosed')"
          @click.stop="togglePathClosedState"
        >
          <Pentagon class="size-3.5" />
        </button>
        <button
          type="button"
          data-ui="path-delete-node"
          class="transform-path-toolbar__btn size-6 rounded-sm inline-flex items-center justify-center text-destructive hover:bg-destructive/15 transition-colors disabled:opacity-40 disabled:pointer-events-none"
          :disabled="!pathNodeView.canDeleteSelectedNode"
          :title="t('preview.transform.pathDeleteNode')"
          :aria-label="t('preview.transform.pathDeleteNode')"
          @click.stop="deleteSelectedPathNode"
        >
          <Trash2 class="size-3.5" />
        </button>
      </div>

      <button
        v-for="seg in pathNodeView.segments"
        :key="`midpoint-${seg.segmentIndex}`"
        type="button"
        data-ui="path-segment-midpoint"
        :data-segment-index="seg.segmentIndex"
        :data-segment-kind="seg.kind"
        class="transform-handle transform-path-handle transform-path-handle--midpoint absolute"
        :style="getHandlePositionStyle(seg.midpointCanvas, 12)"
        :title="t('preview.transform.pathSegmentMidpoint')"
        :aria-label="t('preview.transform.pathSegmentMidpoint')"
        @pointerdown.stop
        @click.stop="insertPathNodeAtSegment(seg.segmentIndex)"
      >
        <span class="transform-handle__cap" />
      </button>

      <button
        v-for="handle in pathNodeView.handles"
        :key="handle.id"
        type="button"
        data-ui="path-control-handle"
        :data-segment-index="handle.segmentIndex"
        :data-handle-role="handle.role"
        class="transform-handle transform-path-handle transform-path-handle--control absolute"
        :class="{
          'transform-handle--engaged':
            activeGesture?.type === 'path-node' &&
            activeGesture.segmentIndex === handle.segmentIndex &&
            activeGesture.role === handle.role,
        }"
        :style="getHandlePositionStyle(handle.canvas, 16)"
        :aria-label="t('preview.transform.pathControlHandle')"
        @pointerdown="(event) => onPathPointPointerDown(event, handle.segmentIndex, handle.role, { x: handle.x, y: handle.y })"
      >
        <span class="transform-handle__cap" />
      </button>

      <button
        v-for="(node, nodeIdx) in pathNodeView.nodes"
        :key="node.id"
        type="button"
        data-ui="path-node-handle"
        :data-segment-index="node.segmentIndex"
        :data-command="node.command"
        :data-selected="pathNodeView.selectedSegmentIndex === node.segmentIndex ? 'true' : undefined"
        class="transform-handle transform-path-handle transform-path-handle--node absolute"
        :class="{
          'transform-path-handle--start': node.command === 'M',
          'transform-path-handle--selected': pathNodeView.selectedSegmentIndex === node.segmentIndex,
          'transform-handle--engaged':
            activeGesture?.type === 'path-node' &&
            activeGesture.segmentIndex === node.segmentIndex &&
            activeGesture.role === 'anchor',
        }"
        :style="getHandlePositionStyle(node.canvas, 18)"
        :aria-label="t('preview.transform.pathNodeHandle', { index: nodeIdx + 1 })"
        @pointerdown="(event) => onPathPointPointerDown(event, node.segmentIndex, 'anchor', { x: node.x, y: node.y })"
        @dblclick.stop="node.command !== 'M' && togglePathSegmentCurve(node.segmentIndex)"
      >
        <span class="transform-handle__cap" />
      </button>
    </template>

    <div
      v-if="parentReferenceBoxStyle"
      data-ui="parent-reference-box"
      class="transform-parent-reference absolute"
      :style="parentReferenceBoxStyle"
    />

    <div
      v-if="groupBoundsStyle"
      class="transform-group-bounds absolute"
      :style="groupBoundsStyle"
    />

    <div
      v-if="selectedBoundsStyle"
      class="transform-selection-bounds absolute"
      :style="selectedBoundsStyle"
    >
      <span
        v-if="rotationHandlePoint"
        class="transform-rotation-stem"
        :style="{ height: `${ROTATION_HANDLE_SCREEN_OFFSET * getInverseCanvasScale()}px` }"
      />
    </div>

    <button
      v-for="entry in cornerEntries"
      :key="entry.corner"
      type="button"
      class="transform-handle transform-handle--corner absolute"
      :class="[
        `transform-handle--${entry.corner}`,
        { 'transform-handle--engaged': activeGesture?.type === 'scale' && activeGesture.corner === entry.corner }
      ]"
      :style="{ ...getHandlePositionStyle(entry.point), cursor: entry.cursor }"
      :aria-label="t('preview.transform.scaleHandle', { corner: entry.corner })"
      @pointerdown="(event) => onCornerPointerDown(event, entry.corner)"
    >
      <span class="transform-handle__cap" />
    </button>

    <button
      v-if="rotationHandlePoint"
      type="button"
      class="transform-handle transform-handle--rotate absolute"
      :class="{ 'transform-handle--engaged': activeGesture?.type === 'rotate' }"
      :style="getHandlePositionStyle(rotationHandlePoint)"
      :aria-label="t('preview.transform.rotateHandle')"
      @pointerdown="onRotatePointerDown"
    >
      <span class="transform-handle__cap">
        <RotateCw :size="11" :stroke-width="2.25" aria-hidden="true" />
      </span>
    </button>

    <span v-for="(point, index) in anchorPoints" :key="index" data-ui="anchor-point" aria-hidden="true"
      :data-snapped="point.snapped" class="pointer-events-none absolute z-30 rounded-full ring-1 ring-background"
      :class="point.snapped ? 'bg-primary' : 'bg-foreground/50'"
      :style="getHandlePositionStyle(point.position, point.snapped ? 8 : 5)" />

    <button
      v-if="anchorHandlePoint"
      type="button"
      class="transform-handle transform-handle--anchor absolute"
      :class="{ 'transform-handle--engaged': activeGesture?.type === 'anchor' }"
      :style="getHandlePositionStyle(anchorHandlePoint, 18)"
      :aria-label="t('preview.transform.anchorHandle')"
      :title="t('preview.transform.anchorHint')"
      @pointerdown="onAnchorPointerDown"
      @dblclick.stop.prevent="centerAnchor"
      @keydown.enter.stop.prevent="centerAnchor"
    >
      <span class="transform-handle__cap" />
    </button>

    <div
      v-for="line in snapLines"
      :key="`${line.type}-${line.source}-${line.position}`"
      data-ui="canvas-snap-line"
      :data-snap-type="line.type"
      :data-snap-source="line.source"
      class="transform-snap-line absolute"
      :class="`transform-snap-line--${line.source}`"
      :style="line.type === 'vertical'
        ? {
            left: `${line.position}px`,
            top: `${line.start}px`,
            width: `${getInverseCanvasScale()}px`,
            height: `${Math.max(1, line.end - line.start)}px`,
          }
        : {
            top: `${line.position}px`,
            left: `${line.start}px`,
            height: `${getInverseCanvasScale()}px`,
            width: `${Math.max(1, line.end - line.start)}px`,
          }"
    />

    <textarea
      v-if="textEditor"
      ref="textEditorRef"
      v-model="textEditor.value"
      class="transform-text-editor absolute"
      :style="textEditorStyle"
      @blur="commitTextEdit"
      @keydown="onTextEditorKeydown"
    />

    <div
      v-if="marquee"
      class="transform-marquee absolute"
      :style="marqueeStyle"
    />
  </div>
</template>

<style scoped>
.transform-controls {
  --transform-selection: color-mix(in oklab, var(--primary) 56%, #d9edff);
  --transform-ink: #172541;
  --transform-screen-pixel: calc(var(--transform-inverse-zoom) * 1px);
  z-index: 100;
  pointer-events: auto;
  isolation: isolate;
}

.transform-targets-layer {
  z-index: 1;
  isolation: isolate;
  pointer-events: none;
}

.transform-target {
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  pointer-events: auto;
  transform-box: border-box;
  will-change: transform;
}

.transform-target:not(.transform-target--selected, .transform-target--editing):hover {
  border-color: color-mix(in oklab, var(--primary) 42%, transparent);
  background: color-mix(in oklab, var(--primary) 5%, transparent);
}

.transform-target--selected {
  border-color: transparent;
  background: transparent;
}

.transform-stage-focus:focus ~ .transform-targets-layer .transform-target--selected {
  outline: var(--transform-screen-pixel) solid var(--ring);
  outline-offset: calc(3 * var(--transform-screen-pixel));
}

.transform-target--editing {
  border-color: transparent;
  background: transparent;
}

.transform-target--path-editing {
  pointer-events: none;
}

.transform-path-overlay {
  z-index: 22;
  pointer-events: none;
}

.transform-motion-path-overlay {
  z-index: 14;
  pointer-events: none;
}

.transform-motion-path-overlay__line {
  stroke: color-mix(in oklab, var(--transform-selection) 88%, transparent);
  stroke-width: calc(1.5 * var(--transform-screen-pixel));
  stroke-linecap: round;
  stroke-linejoin: round;
}

.transform-motion-path-overlay__step {
  stroke: color-mix(in oklab, var(--transform-selection) 68%, transparent);
  stroke-width: calc(1.25 * var(--transform-screen-pixel));
  stroke-dasharray: calc(4 * var(--transform-screen-pixel)) calc(3 * var(--transform-screen-pixel));
}

.transform-motion-path-overlay__dot {
  fill: color-mix(in oklab, var(--transform-selection) 78%, transparent);
}

.transform-motion-path-overlay__step-marker {
  fill: var(--transform-ink);
  stroke: var(--transform-selection);
  stroke-width: calc(1.25 * var(--transform-screen-pixel));
}

.transform-motion-waypoint {
  z-index: 23;
  cursor: move;
}

.transform-motion-waypoint--locked {
  cursor: pointer;
}

.transform-motion-waypoint .transform-handle__cap {
  width: 8px;
  height: 8px;
  border-radius: 1.5px;
  border: 1.5px solid var(--transform-selection);
  background: var(--transform-ink);
  box-shadow: 0 0 0 1px var(--transform-ink);
  transform: scale(var(--transform-inverse-zoom)) rotate(45deg);
}

.transform-motion-waypoint--oob .transform-handle__cap {
  border-style: dashed;
  opacity: 0.78;
}

.transform-motion-waypoint--active .transform-handle__cap {
  width: 9px;
  height: 9px;
  border-color: var(--primary-foreground);
  background: var(--primary);
  box-shadow: 0 0 0 1px var(--primary);
}

.transform-path-overlay__wire {
  stroke: var(--transform-selection);
  stroke-width: calc(1.25 * var(--transform-screen-pixel));
  stroke-dasharray: calc(4 * var(--transform-screen-pixel)) calc(3 * var(--transform-screen-pixel));
}

.transform-path-overlay__wire-selected {
  stroke: var(--primary);
  stroke-width: calc(2.25 * var(--transform-screen-pixel));
}

.transform-path-overlay__hit {
  pointer-events: stroke;
  stroke: transparent;
  stroke-width: 10px;
  cursor: pointer;
}

.transform-path-overlay__stem {
  stroke: var(--primary);
  stroke-width: var(--transform-screen-pixel);
  opacity: 0.85;
}

.transform-path-toolbar {
  z-index: 30;
  pointer-events: auto;
}

.transform-path-handle {
  cursor: move;
}

.transform-path-handle--midpoint {
  z-index: 27;
  cursor: copy;
}

.transform-path-handle--midpoint .transform-handle__cap {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1px solid var(--primary);
  background: var(--transform-ink);
  opacity: 0.72;
}

.transform-path-handle--midpoint:hover .transform-handle__cap {
  opacity: 1;
  background: var(--primary);
}

.transform-path-handle--node {
  z-index: 29;
}

.transform-path-handle--node .transform-handle__cap {
  width: 9px;
  height: 9px;
  border-radius: 1.5px;
  border: 1.5px solid var(--transform-ink);
  background: var(--transform-selection);
  box-shadow: 0 0 0 1px var(--transform-selection);
}

.transform-path-handle--selected .transform-handle__cap {
  background: var(--primary);
  border-color: var(--primary-foreground);
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--primary) 55%, transparent);
}

.transform-path-handle--start .transform-handle__cap {
  border-radius: 2px;
  background: var(--primary);
  border-color: var(--primary-foreground);
}

.transform-path-handle--control {
  z-index: 28;
}

.transform-path-handle--control .transform-handle__cap {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--primary);
  background: var(--transform-ink);
  box-shadow: 0 0 0 1px var(--transform-ink);
}

.transform-target__chrome {
  position: absolute;
  inset: 0;
  border: 1px dashed color-mix(in oklab, var(--primary) 32%, transparent);
  border-radius: 2px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 120ms ease;
}

.transform-target:hover .transform-target__chrome,
.transform-target--selected .transform-target__chrome {
  opacity: 1;
}

.transform-selection-bounds,
.transform-group-bounds {
  box-sizing: border-box;
  z-index: 18;
  pointer-events: none;
  transform-origin: center center;
}

.transform-selection-bounds {
  box-shadow:
    inset 0 0 0 var(--transform-screen-pixel) var(--transform-selection),
    0 0 0 var(--transform-screen-pixel) rgb(12 22 41 / 0.7);
}

.transform-rotation-stem {
  position: absolute;
  bottom: 100%;
  left: 50%;
  width: var(--transform-screen-pixel);
  background: var(--transform-selection);
  box-shadow: 0 0 0 var(--transform-screen-pixel) rgb(12 22 41 / 0.45);
  transform: translateX(-50%);
}

.transform-group-bounds {
  border: var(--transform-screen-pixel) dashed var(--transform-selection);
  box-shadow: 0 0 0 var(--transform-screen-pixel) rgb(12 22 41 / 0.58);
}

.transform-parent-reference {
  box-sizing: border-box;
  z-index: 15;
  pointer-events: none;
  border: var(--transform-screen-pixel) dashed color-mix(in oklab, var(--primary) 62%, transparent);
  background: color-mix(in oklab, var(--primary) 4%, transparent);
  border-radius: 2px;
}

.transform-handle {
  z-index: 24;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  background: transparent;
  pointer-events: auto;
  touch-action: none;
}

.transform-handle__cap {
  display: grid;
  flex: none;
  place-items: center;
  box-sizing: border-box;
  pointer-events: none;
  /* 画布缩放仅影响位置，手柄图形和边框保持屏幕像素尺寸。 */
  transform: scale(var(--transform-inverse-zoom));
}

.transform-handle--corner {
  z-index: 27;
}

.transform-handle--corner .transform-handle__cap {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1px solid var(--transform-ink);
  background: var(--transform-selection);
  box-shadow: 0 0 0 1px var(--transform-selection);
}

.transform-handle--rotate {
  z-index: 28;
  cursor: grab;
}

.transform-handle--rotate.transform-handle--engaged {
  cursor: grabbing;
}

.transform-handle--rotate .transform-handle__cap {
  width: 18px;
  height: 18px;
  border-radius: 6px;
  border: 1px solid var(--transform-selection);
  background: var(--transform-ink);
  color: var(--transform-selection);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.55);
}

.transform-handle--anchor {
  z-index: 26;
  cursor: crosshair;
}

.transform-handle--anchor .transform-handle__cap {
  width: 8px;
  height: 8px;
  border: 1px solid var(--transform-selection);
  border-radius: 1px;
  background: var(--transform-ink);
  box-shadow: 0 0 0 1px var(--transform-ink);
  transform: scale(var(--transform-inverse-zoom)) rotate(45deg);
}

.transform-handle:hover .transform-handle__cap,
.transform-handle:focus-visible .transform-handle__cap,
.transform-handle--engaged .transform-handle__cap {
  outline: 1px solid var(--transform-selection);
  outline-offset: 2px;
}

.transform-handle:focus-visible {
  outline: none;
}

.transform-snap-line {
  z-index: 16;
  pointer-events: none;
  background: var(--guide-canvas);
  box-shadow: 0 0 0 var(--transform-screen-pixel) color-mix(in oklab, var(--primary) 35%, transparent);
}

.transform-snap-line--element {
  background: var(--guide-smart);
  box-shadow: 0 0 0 var(--transform-screen-pixel) color-mix(in oklab, var(--guide-smart) 32%, transparent);
}

.transform-text-editor {
  z-index: 40;
  box-sizing: border-box;
  min-width: 80px;
  min-height: 36px;
  padding: 8px 10px;
  border: 1px solid var(--primary);
  border-radius: 4px;
  background: var(--popover);
  color: white;
  resize: none;
  outline: none;
  box-shadow: none;
}

.transform-marquee {
  pointer-events: none;
  z-index: 30;
  border: 1px solid var(--primary);
  background: color-mix(in oklab, var(--primary) 10%, transparent);
  border-radius: 2px;
}
</style>
