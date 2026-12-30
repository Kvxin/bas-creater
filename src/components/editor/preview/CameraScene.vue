<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch, watchPostEffect } from "vue";
import { useElementSize, useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { Crosshair, LockKeyhole, Plus, RotateCcw, Video } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { useTimelineStore } from "@/stores/timeline";
import { useInspectorPreview } from "@/composables/useInspectorPreview";
import {
  cameraFrustum,
  getEffectiveCameraTransformAtTime,
  layerDirections,
  type ActiveCameraSample,
  type CameraTransformKey,
  type Vec3
} from "@/core/camera";
import {
  buildCameraMotionPath, frameLayer, previewCameraWaypoint, sampleSceneLayers, sceneCameraChanges, sceneLayerItem,
  sceneView, type CameraWaypoint, type CameraWaypointDraft, type SceneLayer
} from "@/core/cameraScene";
import { drawDanmuItem } from "@/utils/danmuFilmstripRenderer";
import type { GroupPreviewOptions } from "@/core/groupPreview";
import type { CameraTransformProperties, TimelineCameraClip } from "@/types/timeline";

const props = defineProps<{ canvasWidth: number; canvasHeight: number; groupPreview?: GroupPreviewOptions }>();
const zoom = defineModel<number>("zoom", { required: true });
const { t } = useI18n();
const timeline = useTimelineStore();
const { tracks, rootTracks, danmus } = useInspectorPreview();
const host = ref<HTMLElement>();
const world = ref<HTMLCanvasElement>();
const monitor = ref<HTMLCanvasElement>();
const { width, height } = useElementSize(host);
const reference = computed(() => ({ width: props.canvasWidth, height: props.canvasHeight }));
const aspect = computed(() => props.canvasHeight / props.canvasWidth);
const layers = computed(() => timeline.activeScopeDisabled
  ? []
  : sampleSceneLayers(rootTracks.value, danmus.value, timeline.activeGroupOffsetMs + timeline.currentTime,
    reference.value, props.groupPreview));
const localIds = computed(() => new Set(timeline.tracks.flatMap(track => track.clips.map(clip => clip.id))));
const editableIds = computed(() =>
  timeline.activeScopeDisabled || timeline.effectScopeLocked
    ? new Set<string>()
    : new Set(timeline.tracks.flatMap(track => track.locked ? [] : track.clips.map(clip => clip.id)))
);
const cameras = computed(() => {
  if (timeline.activeScopeDisabled) return [];
  const time = timeline.currentTime;
  const visible = tracks.value.flatMap(track => track.visible
    ? (track.subTracks ?? []).flatMap(sub => sub.visible ? sub.clips : []) : []);
  return visible.filter((clip): clip is TimelineCameraClip =>
    clip.kind === "camera" && !clip.disabled && time >= clip.startTime && time <= clip.startTime + clip.duration
  );
});
const current = computed(() => {
  const list = cameras.value;
  const selected = list.find(clip => clip.id === timeline.selectedClipId);
  if (selected) return selected;
  const layer = layers.value.find(layer => layer.clip.id === timeline.selectedClipId);
  return (props.groupPreview ? layer?.cameraClip : list.find(clip => clip.id === layer?.camera?.cameraClipId)) ??
    list.find(clip => timeline.currentTime < clip.startTime + clip.duration) ?? list[0] ??
    (props.groupPreview ? layers.value.find(item => localIds.value.has(item.clip.id) && item.cameraClip)?.cameraClip : undefined);
});
const external = computed(() => !!current.value && !cameras.value.includes(current.value));
const locked = computed(() => external.value || timeline.effectScopeLocked || timeline.isTrackLocked(current.value?.trackId));
const waypointDraft = shallowRef<CameraWaypointDraft>();
const motion = computed(() => {
  const clip = current.value;
  if (!clip?.keyframes?.length) return null;
  return buildCameraMotionPath({ clip, aspect: aspect.value, waypointOverride: waypointDraft.value,
    layers: layers.value.filter(layer => layer.clip.id === layer.root.id && layer.root.threeD) });
});
const camera = computed<ActiveCameraSample | null>(() => {
  const clip = current.value;
  if (!clip) return null;
  if (external.value) return layers.value.find(layer => layer.cameraClip?.id === clip.id)?.camera ?? null;
  return {
    cameraClipId: clip.id,
    model: clip.cameraModel ?? "one-node",
    transform: getEffectiveCameraTransformAtTime(previewCameraWaypoint(clip, waypointDraft.value), timeline.currentTime - clip.startTime)
  };
});
const patch = shallowRef<CameraTransformProperties>({});
const depthDraft = shallowRef<{ id: string; z: number }>();
const draft = computed(() => {
  const sample = camera.value;
  return sample && { ...sample, transform: { ...sample.transform, ...patch.value } };
});
const frustum = computed(() => draft.value && cameraFrustum(draft.value, aspect.value));
const noLayers = computed(() => !layers.value.some(layer => layer.root.threeD));
const hasTargets = computed(() => layers.value.some(layer => layer.camera?.cameraClipId === current.value?.id));
const roundDepth = (value: number) => Number(value.toFixed(4)) || 0;
const depthOf = (layer: SceneLayer) =>
  depthDraft.value?.id === layer.root.id ? depthDraft.value.z : layer.point[2];
const cameraOf = (layer: SceneLayer) =>
  layer.camera && layer.camera.cameraClipId === draft.value?.cameraClipId ? draft.value : layer.camera;

const initialYaw = 1.02;
const initialPitch = -0.34;
const yaw = ref(initialYaw);
const pitch = ref(initialPitch);
const pan = shallowRef({ x: 0, y: 0 });
const view = computed(() => sceneView(yaw.value, pitch.value));
const pointsToFit = () => {
  const f = frustum.value;
  const h = 50 * aspect.value;
  const points: Vec3[] = [[-50, -h, 0], [50, h, 0], [-50, h, 0], [50, -h, 0]];
  if (f) points.push(f.origin, f.target, ...f.corners);
  if (motion.value) {
    for (const w of motion.value.waypoints) points.push(w.point);
    for (const trace of motion.value.traces) {
      for (const line of trace.polylines) for (const point of line) points.push(point);
    }
  }
  for (const layer of layers.value) points.push(layer.point);
  return points;
};
// 调整镜头时冻结观察中心和缩放基准，避免指针下的机位随视图自动适配而漂移。
const fitPoints = shallowRef(pointsToFit());
const fit = computed(() => {
  const projected = fitPoints.value.map(view.value.project);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of projected) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const scale = Math.max(0.01, Math.min((width.value - 160) / Math.max(70, maxX - minX),
    (height.value - 144) / Math.max(70, maxY - minY)));
  return { x: (maxX + minX) / 2, y: (maxY + minY) / 2, scale };
});
const scale = computed(() => fit.value.scale * zoom.value / 100);
const screen = (v: Vec3) => {
  const p = view.value.project(v);
  return {
    x: width.value / 2 + pan.value.x + (p.x - fit.value.x) * scale.value,
    y: height.value / 2 + pan.value.y + (p.y - fit.value.y) * scale.value
  };
};
const position = ({ x, y }: { x: number; y: number }) => ({ left: x + "px", top: y + "px" });
const projectedWaypoints = computed(() => {
  const points = motion.value?.waypoints.map(w => ({
    waypoint: w, ...screen(w.point),
    selected: timeline.selectedClipId === current.value?.id && timeline.selectedKeyframeId === w.id,
    atPlayhead: Math.abs(timeline.currentTime - w.absoluteTimeMs) < 0.05,
    label: t(`camera.moves.${w.kind}`, { time: Number(w.absoluteTimeMs.toFixed(1)) })
  })) ?? [];
  return points.map((p, i) => {
    const close = [points[i - 1], points[i + 1]].some(q => q && Math.hypot(q.x - p.x, q.y - p.y) < 11);
    return { ...p, compact: close && !p.selected && !p.atPlayhead };
  });
});
const monitorWidth = computed(() => Math.min(width.value * .24, 220, height.value * .28 / aspect.value));
const monitorLeft = ref(false);
watchPostEffect(() => {
  if (drag.value) return;
  const top = width.value > 495 ? 56 : height.value - 80 - monitorWidth.value * aspect.value;
  let score = 0;
  for (const p of projectedWaypoints.value) {
    if (p.y < top - 8 || p.y > top + 36 + monitorWidth.value * aspect.value) continue;
    if (p.x > width.value - monitorWidth.value - 20) score++;
    if (p.x < monitorWidth.value + 20) score--;
  }
  monitorLeft.value = score > 0;
});
const cameraHandle = computed(() => {
  if (!frustum.value) return null;
  const p = screen(frustum.value.origin);
  const overlap = projectedWaypoints.value.some(w => Math.hypot(w.x - p.x, w.y - p.y) < 26);
  return { p, handle: overlap ? { x: p.x, y: p.y - 34 } : p };
});
const aim = computed(() => {
  const f = frustum.value;
  if (!f) return null;
  const origin = screen(f.origin);
  const target = screen(f.target);
  const close = Math.hypot(origin.x - target.x, origin.y - target.y) < 36 ||
    projectedWaypoints.value.some(w => Math.hypot(w.x - target.x, w.y - target.y) < 24);
  return { target, handle: close ? { x: target.x - 42, y: target.y - 32 } : target };
});
const path = (points: Vec3[]) => points.map((point, index) => {
  const p = screen(point);
  return (index ? "L" : "M") + p.x + " " + p.y;
}).join(" ");
const tracePaths = computed(() => motion.value?.traces.map(trace => ({
  kind: trace.kind,
  line: trace.polylines.map(path).join(" "), jumps: trace.stepJumps.map(path).join(" "),
  markers: trace.stepMarkers.map(screen), dots: trace.speedDots.map(screen)
})));
const warningPath = computed(() => motion.value?.nearClipSegments.map(s => path(s.points)).join(" "));
const plane = (z: number) => {
  const h = 50 * aspect.value;
  return path([[-50, -h, z], [50, -h, z], [50, h, z], [-50, h, z]]) + "Z";
};
const grid = computed(() => {
  const lines = [];
  const floor = aspect.value * 50;
  for (let i = -160; i <= 160; i += 10) {
    lines.push(path([[i, floor, -160], [i, floor, 160]]), path([[-160, floor, i], [160, floor, i]]));
  }
  return lines.join(" ");
});
const planes = computed(() => [...new Set(layers.value.filter(layer => layer.root.threeD).map(depthOf))]);
const canDragDepth = computed(() => {
  const z = view.value.project([0, 0, 1]);
  return Math.hypot(z.x, z.y) > 0.1;
});
const handles = computed(() => layers.value.filter(layer => layer.clip.id === layer.root.id && layer.root.threeD)
  .map(layer => {
    const anchor = screen([layer.point[0], layer.point[1], depthOf(layer)]);
    const target = aim.value?.handle;
    const overlap = target && Math.hypot(anchor.x - target.x, anchor.y - target.y) < 28;
    const point = overlap ? { x: anchor.x, y: anchor.y + (anchor.y < target.y ? -30 : 30) } : anchor;
    return {
      id: layer.root.id,
      z: roundDepth(depthOf(layer)),
      name:
        layer.root.name ||
        layer.base.name ||
        (layer.base.type === "text" ? layer.base.content : layer.base.type === "button" ? layer.base.text : ""),
      style: position(point),
      offset: anchor.y - point.y,
      disabled: !canDragDepth.value || !editableIds.value.has(layer.root.id),
      active: layer.camera?.cameraClipId === current.value?.id
    };
  }));

const axes = [
  { index: 0, label: "X", color: "var(--destructive)" },
  { index: 1, label: "Y", color: "var(--constructive)" },
  { index: 2, label: "Z", color: "var(--primary-hover)" }
] as const;
const gizmo = computed(() => {
  const f = frustum.value;
  if (!f) return [];
  const origin = screen(f.origin);
  return axes.flatMap(axis => {
    const v: Vec3 = [0, 0, 0];
    v[axis.index] = 1;
    const vector = view.value.project(v);
    const length = Math.hypot(vector.x, vector.y);
    if (length < 0.12) return [];
    const dx = vector.x * 58 / length, dy = vector.y * 58 / length;
    return [{ ...axis, origin, x: origin.x + dx, y: origin.y + dy }];
  });
});

const viewModes = [
  { mode: "side", labelKey: "camera.scene.side" },
  { mode: "top", labelKey: "camera.scene.top" },
  { mode: "front", labelKey: "camera.scene.front" }
] as const;
const paramLabels = computed<Record<CameraTransformKey, string>>(() => ({
  camX: t("camera.params.camX"),
  camY: t("camera.params.camY"),
  camZ: t("camera.params.camZ"),
  poiX: t("camera.params.poiX"),
  poiY: t("camera.params.poiY"),
  poiZ: t("camera.params.poiZ"),
  rotateX: t("camera.params.rotateX"),
  rotateY: t("camera.params.rotateY"),
  rotateZ: t("camera.params.rotateZ"),
  fov: t("camera.params.fov")
}));
const dragReadout = computed(() =>
  (Object.entries(patch.value) as Array<[CameraTransformKey, number]>)
    .map(([key, value]) => `${paramLabels.value[key]} ${(Math.abs(value) < 0.05 ? 0 : value).toFixed(1)}`)
    .join(" · ")
);

const reset = (mode: "orbit" | "front" | "side" | "top" = "orbit") => {
  cancel();
  yaw.value = mode === "orbit" ? initialYaw : mode === "side" ? Math.PI / 2 : 0;
  pitch.value = mode === "orbit" ? initialPitch : mode === "top" ? -Math.PI / 2 : 0;
  fitScene();
};
const fitScene = () => {
  fitPoints.value = pointsToFit();
  pan.value = { x: 0, y: 0 };
  zoom.value = 100;
};
defineExpose({ fitScene });

// 世界平面使用独立的正交观察器，小窗按每个图层真实命中的相机求值。
watchPostEffect(() => {
  const canvas = world.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx || !width.value || !height.value) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(width.value * dpr), h = Math.round(height.value * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.resetTransform();
  ctx.clearRect(0, 0, w, h);
  const ratio = dpr * scale.value * 100 / props.canvasWidth;
  for (const layer of layers.value) {
    const { base, root } = layer;
    const camera = cameraOf(layer);
    const basis = layerDirections(base, root.billboard && camera ? camera : undefined, aspect.value);
    const u = view.value.project(basis.right), v = view.value.project(basis.down);
    const p = screen([layer.point[0], layer.point[1], depthOf(layer)]);
    ctx.setTransform(u.x * ratio, u.y * ratio, v.x * ratio, v.y * ratio, p.x * dpr, p.y * dpr);
    ctx.globalAlpha = root.threeD ? 1 : 0.52;
    drawDanmuItem(ctx, sceneLayerItem(layer, { ...base, x: 0, y: 0, rotateX: 0, rotateY: 0, rotateZ: 0 }),
      props.canvasWidth, props.canvasHeight);
  }
});
watchPostEffect(() => {
  const canvas = monitor.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const refSize = reference.value;
  const ratio = 480 / Math.max(refSize.width, refSize.height);
  const w = Math.max(1, Math.round(refSize.width * ratio));
  const h = Math.max(1, Math.round(refSize.height * ratio));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.resetTransform();
  ctx.clearRect(0, 0, w, h);
  ctx.scale(ratio, ratio);
  for (const layer of layers.value) {
    drawDanmuItem(ctx, frameLayer(layer, cameraOf(layer), refSize, depthOf(layer)), refSize.width, refSize.height);
  }
});

type Action = "orbit" | "pan" | "position" | "target" | "depth" | "waypoint";
interface Gesture {
  action: Action;
  pointer: number;
  x: number;
  y: number;
  yaw: number;
  pitch: number;
  pan: { x: number; y: number };
  axis?: 0 | 1 | 2;
  depth?: { id: string; z: number };
  waypoint?: CameraWaypoint;
  nextWaypoint?: CameraWaypoint;
  moved?: boolean;
}
const drag = shallowRef<Gesture>();
const seekWaypoint = (w: CameraWaypoint) => {
  if (!current.value || external.value || timeline.isPlaying) return;
  timeline.selectChannelKeyframe(current.value.id, w.id, "position");
  timeline.setCurrentTime(Math.max(0, w.absoluteTimeMs));
};
// 密集圆弧在适配视图下的间距可能小于菱形宽度，优先命中距离指针最近的中心。
const beginWaypoint = (event: PointerEvent, waypoint: CameraWaypoint) => {
  if (external.value) return;
  const box = host.value?.getBoundingClientRect();
  if (!box) return;
  const x = event.clientX - box.left, y = event.clientY - box.top;
  let best = Infinity;
  for (const w of projectedWaypoints.value) {
    const distance = (w.x - x) ** 2 + (w.y - y) ** 2;
    if (distance < best) {
      best = distance;
      waypoint = w.waypoint;
    }
  }
  // 同一投影点可对应停留、整圈首尾或不同深度。点击循环定位，拖动优先改选中帧。
  const same = projectedWaypoints.value.filter(w => Math.abs((w.x - x) ** 2 + (w.y - y) ** 2 - best) < 1e-6);
  const selected = same.findIndex(w => w.selected);
  begin(event, "waypoint", undefined, undefined, same[selected]?.waypoint ?? waypoint);
  if (drag.value?.action === "waypoint" && same.length > 1) {
    drag.value.nextWaypoint = same[(selected + 1) % same.length]?.waypoint;
  }
};
const begin = (event: PointerEvent, action: Action, axis?: 0 | 1 | 2, depth?: Gesture["depth"], waypoint?: CameraWaypoint) => {
  if (drag.value || !host.value || event.button > 2) return;
  if (event.button === 2) action = "orbit";
  if (event.button === 1) action = "pan";
  if (action === "position" || action === "target") {
    if (!current.value || locked.value) return;
    timeline.setSelectedClip(current.value.id);
  }
  if (action === "depth" && depth) {
    if (!editableIds.value.has(depth.id) || !canDragDepth.value) return;
    timeline.setSelectedClip(depth.id);
  }
  event.preventDefault();
  host.value.setPointerCapture(event.pointerId);
  drag.value = { action, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    yaw: yaw.value, pitch: pitch.value, pan: pan.value, axis, depth, waypoint };
};
let pendingFrame: number | undefined;
let pendingMove: PointerEvent | undefined;
const move = (event: PointerEvent) => {
  if (drag.value?.pointer !== event.pointerId) return;
  pendingMove = event;
  pendingFrame ??= requestAnimationFrame(() => {
    pendingFrame = undefined;
    if (pendingMove) applyMove(pendingMove);
    pendingMove = undefined;
  });
};
const applyMove = (event: PointerEvent) => {
  const g = drag.value;
  if (!g || g.pointer !== event.pointerId) return;
  const dx = event.clientX - g.x, dy = event.clientY - g.y;
  if (g.action === "orbit") {
    yaw.value = g.yaw + dx * 0.009;
    pitch.value = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, g.pitch - dy * 0.009));
  } else if (g.action === "pan") {
    pan.value = { x: g.pan.x + dx, y: g.pan.y + dy };
  } else if (g.action === "waypoint" && g.waypoint) {
    if (Math.hypot(dx, dy) >= 3) g.moved = true;
    if (!g.moved || locked.value) return;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const delta = view.value.drag(event.shiftKey && !horizontal ? 0 : dx / scale.value,
      event.shiftKey && horizontal ? 0 : dy / scale.value);
    const w = g.waypoint;
    const changes = sceneCameraChanges(w.sample, aspect.value, w.kind === "origin" ? "position" : "target", delta);
    waypointDraft.value = Object.keys(changes).length ? { id: w.id, changes } : undefined;
  } else {
    const delta = view.value.drag(dx / scale.value, dy / scale.value, g.axis);
    if (g.action === "depth" && g.depth) {
      depthDraft.value = Math.abs(delta[2]) > 1e-6
        ? { id: g.depth.id, z: roundDepth(g.depth.z + delta[2]) }
        : undefined;
    } else if (camera.value && (g.action === "position" || g.action === "target")) {
      patch.value = sceneCameraChanges(camera.value, aspect.value, g.action, delta);
    }
  }
};
function cancel() {
  if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
  pendingFrame = undefined;
  pendingMove = undefined;
  const g = drag.value;
  drag.value = undefined;
  waypointDraft.value = undefined;
  patch.value = {};
  depthDraft.value = undefined;
  if (g && host.value?.hasPointerCapture(g.pointer)) host.value.releasePointerCapture(g.pointer);
}
const finish = (event: PointerEvent) => {
  const g = drag.value;
  if (!g || g.pointer !== event.pointerId) return;
  applyMove(event);
  const edit = waypointDraft.value;
  const changes = patch.value, depth = depthDraft.value;
  cancel();
  if (timeline.isPlaying) return;
  if (g.action === "waypoint" && g.waypoint) {
    if (!g.moved) return seekWaypoint(g.nextWaypoint ?? g.waypoint);
    const clip = current.value;
    if (!edit || !clip || locked.value || clip.id !== g.waypoint.sample.cameraClipId) return;
    if (g.waypoint.isBase) {
      timeline.updateClip(clip.id, { camera: { ...clip.camera, ...edit.changes } });
    } else {
      const frame = clip.keyframes?.find(k => k.id === edit.id);
      if (frame) timeline.updateClipKeyframe(clip.id, edit.id, { properties: { ...frame.properties, ...edit.changes } });
    }
  } else if (g.action === "depth" && depth && g.depth && depth.z !== g.depth.z && editableIds.value.has(depth.id)) {
    timeline.editDepthAtPlayhead(depth.id, depth.z);
  } else if (current.value && !locked.value && Object.keys(changes).length) {
    timeline.editCameraAtPlayhead(current.value.id, changes);
  }
};
const wheel = (event: WheelEvent) => {
  if (drag.value) return;
  zoom.value = Math.min(800, Math.max(10, Math.round(zoom.value * Math.exp(-event.deltaY * 0.0015))));
};
onScopeDispose(cancel);
useEventListener(window, "blur", cancel);
useEventListener(window, "keydown", event => {
  if (event.key === "Escape" && drag.value) cancel();
});
watch([() => timeline.currentTime, () => timeline.selectedClipId, () => timeline.navigationRevision,
  () => timeline.isPlaying, () => timeline.autoKeyframe, current, locked, editableIds, width, height, aspect], cancel, { flush: "sync" });
watch([() => current.value?.id, () => current.value?.keyframes?.length, aspect], () => {
  if (!drag.value) fitScene();
});
</script>

<template>
  <div ref="host" data-ui="camera-scene"
    class="absolute inset-0 isolate touch-none select-none overflow-hidden bg-preview"
    :class="drag ? 'cursor-grabbing' : 'cursor-grab'"
    @pointerdown="begin($event, 'pan')" @pointermove="move" @pointerup="finish"
    @lostpointercapture="cancel" @pointercancel="cancel" @contextmenu.stop.prevent
    @mousedown.stop @wheel.prevent.stop="wheel">
    <svg class="pointer-events-none absolute inset-0 size-full" fill="none" stroke-width="1">
      <path :d="grid" stroke="var(--muted-foreground)" opacity="0.13" />
      <path :d="plane(0)" fill="var(--foreground)" fill-opacity=".025" stroke="var(--muted-foreground)"
        stroke-dasharray="5 4" stroke-opacity=".65" />
      <path v-for="z in planes" :key="z" :d="plane(z)" stroke="var(--constructive)" stroke-opacity=".45"
        fill="var(--constructive)" :fill-opacity="Math.min(.045, .4 / planes.length)" />
      <g v-if="frustum" stroke="var(--caution)">
        <path v-for="(corner, i) in frustum.corners" :key="i"
          :d="path([frustum.origin, corner, frustum.corners[(i + 1) % 4]!]) + 'Z'"
          stroke-opacity=".36" fill="var(--caution)" fill-opacity=".035" />
        <path :d="path(frustum.corners) + 'Z'" stroke-width="1.4" />
        <path :d="path([frustum.origin, frustum.target])" stroke-dasharray="4 4" opacity=".8" />
      </g>
    </svg>
    <canvas ref="world" class="pointer-events-none absolute inset-0 size-full" />
    <div class="monitor pointer-events-none absolute top-14 overflow-hidden rounded-md border border-border bg-panel"
      :class="monitorLeft ? 'left-3' : 'right-3'">
      <div class="flex items-center gap-1 px-2 py-1 text-[10px] text-muted-foreground">
        <Video class="size-3" />{{ t("camera.scene.frame") }}
      </div>
      <canvas ref="monitor" class="block bg-black" :style="{ width: monitorWidth + 'px' }" />
    </div>
    <Button v-for="h in handles" :key="h.id" type="button" variant="ghost" size="icon-xs"
      :data-scene-depth="h.z" :title="[h.name, t('camera.scene.depth')].filter(Boolean).join(' · ')"
      :aria-label="t('camera.scene.depth')" :disabled="h.disabled"
      class="handle rounded-full transition-none" :class="{ 'z-10': timeline.selectedClipId === h.id }"
      :style="h.style" @pointerdown.stop="begin($event, 'depth', 2, h)">
      <span v-if="h.offset" :style="{ top: (h.offset > 0 ? 12 : 12 + h.offset) + 'px', height: Math.abs(h.offset) + 'px' }"
        class="pointer-events-none absolute left-3 border-l border-dashed border-constructive" />
      <span class="relative size-2.5 rounded-full border-2 bg-panel" :class="h.active ? 'border-constructive' : 'border-muted-foreground'" />
      <span v-if="depthDraft?.id === h.id || timeline.selectedClipId === h.id"
        class="absolute top-5 left-3 font-mono text-xs text-constructive tabular-nums">Z {{ h.z }}</span>
    </Button>
    <template v-if="frustum && current && aim && cameraHandle">
      <svg class="pointer-events-none absolute inset-0 size-full">
        <line :x1="cameraHandle.p.x" :y1="cameraHandle.p.y" :x2="cameraHandle.handle.x" :y2="cameraHandle.handle.y"
          stroke="var(--caution)" stroke-dasharray="4 3" />
        <line :x1="aim.target.x" :y1="aim.target.y" :x2="aim.handle.x" :y2="aim.handle.y"
          stroke="var(--caution)" stroke-dasharray="3 3" />
        <line v-for="axis in gizmo" :key="axis.index" :x1="axis.origin.x" :y1="axis.origin.y"
          :x2="axis.x" :y2="axis.y" :stroke="axis.color" stroke-width="1.8" />
      </svg>
      <Button v-for="axis in gizmo" :key="axis.index" type="button" variant="ghost" size="icon-xs"
        class="handle rounded-full border bg-panel font-mono text-xs transition-none"
        :style="{ left: axis.x + 'px', top: axis.y + 'px', color: axis.color, borderColor: axis.color }"
        :data-scene-axis="axis.label" :disabled="locked"
        :title="t('camera.scene.move') + ' ' + axis.label" :aria-label="t('camera.scene.move') + ' ' + axis.label"
        @pointerdown.stop="begin($event, 'position', axis.index)">{{ axis.label }}</Button>
      <Button type="button" size="icon" variant="ghost" class="handle rounded-full border border-caution bg-panel text-caution transition-none"
        :style="position(aim.handle)" :disabled="locked" data-ui="scene-target"
        :title="t('camera.scene.aim')" :aria-label="t('camera.scene.aim')" @pointerdown.stop="begin($event, 'target')">
        <Crosshair class="size-4" />
      </Button>
      <Button type="button" size="icon" variant="ghost" class="handle size-9 border border-caution bg-panel text-caution transition-none"
        :style="position(cameraHandle.handle)" :disabled="locked" data-ui="scene-camera"
        :title="locked ? t('camera.scene.locked') : t('camera.scene.move')" :aria-label="t('camera.scene.move')"
        @pointerdown.stop="begin($event, 'position')">
        <LockKeyhole v-if="locked" /><Video v-else class="size-5 -scale-x-100" />
        <span class="absolute bottom-full mb-1.5 max-w-36 truncate rounded-sm bg-panel/80 px-1 text-[11px]">{{ current.name }}</span>
      </Button>
    </template>
    <div v-if="!current || !cameras.length" class="scene-add absolute left-3 top-12" @pointerdown.stop>
      <Button type="button" size="sm" variant="outline" @click="timeline.addCameraClip({ visibleOnly: true })">
        <Plus />{{ t("camera.scene.add") }}
      </Button>
    </div>
    <svg v-if="motion" class="pointer-events-none absolute inset-0 size-full" fill="none">
      <g v-for="trace in tracePaths" :key="trace.kind" :color="trace.kind === 'origin' ? 'var(--caution)' : 'var(--primary)'"
        :opacity="trace.kind === 'origin' ? 1 : .78">
        <path :data-camera-path="trace.kind" :d="trace.line" stroke-width="1.5"
          :stroke="trace.kind === 'origin' ? 'var(--caution)' : 'var(--primary)'" :stroke-dasharray="trace.kind === 'poi' ? '6 3' : undefined" />
        <path :d="trace.jumps" stroke="currentColor" stroke-dasharray="2 4" />
        <circle v-for="(v, i) in trace.markers" :key="`step-${i}`" :cx="v.x" :cy="v.y" r="3"
          stroke="currentColor" fill="var(--panel)" />
        <circle v-for="(v, i) in trace.dots" :key="i" :data-speed-dot="trace.kind" :cx="v.x" :cy="v.y"
          r="2" fill="currentColor" />
      </g>
      <path :d="warningPath" stroke="var(--destructive)" stroke-width="3"
        stroke-dasharray="5 3" stroke-linecap="round" />
      <g v-for="w in projectedWaypoints" :key="w.waypoint.kind + w.waypoint.id" :transform="`translate(${w.x} ${w.y})`"
        :data-waypoint="w.waypoint.kind" :data-at-playhead="w.atPlayhead" :aria-pressed="w.selected" :aria-label="w.label"
        :opacity="w.waypoint.isOutOfBounds ? .45 : 1" role="button" :aria-disabled="external" :tabindex="external ? -1 : 0"
        class="waypoint" :class="{ 'pointer-events-auto': !external, 'cursor-pointer': locked, 'cursor-move': !locked }"
        @pointerdown.stop="beginWaypoint($event, w.waypoint)"
        @keydown.enter.stop.prevent="seekWaypoint(w.waypoint)" @keydown.space.stop.prevent="seekWaypoint(w.waypoint)">
        <title>{{ w.label }}</title>
        <circle v-if="w.compact" r="5" fill="transparent" />
        <path :d="w.compact ? 'M0 -2.5 2.5 0 0 2.5 -2.5 0Z' : 'M0 -5 5 0 0 5 -5 0Z'"
          :stroke="w.selected || w.atPlayhead ? 'var(--foreground)' : 'var(--panel)'"
          :stroke-width="w.selected || w.atPlayhead ? 2 : 1" :fill="w.waypoint.kind === 'origin' ? 'var(--caution)' : 'var(--primary)'" />
      </g>
    </svg>
    <div class="scene-tools absolute left-2.5 top-2.5 inline-flex items-center gap-0.5 rounded-lg border bg-panel p-0.5" @pointerdown.stop>
      <Button type="button" variant="ghost" size="icon" data-ui="scene-reset" :title="t('camera.scene.reset')"
        :aria-label="t('camera.scene.reset')" @click="reset()"><RotateCcw /></Button>
      <Button v-for="item in viewModes" :key="item.mode" type="button" variant="ghost" size="sm"
        class="px-1.5 text-[11px]" @click="reset(item.mode)">{{ t(item.labelKey) }}</Button>
    </div>
    <div class="pointer-events-none absolute bottom-3 left-3 max-w-[90%] space-y-1 text-[11px] text-muted-foreground">
      <div v-if="drag && draft && Object.keys(patch).length" class="font-mono text-caution tabular-nums">
        {{ dragReadout }}
      </div>
      <div v-else-if="noLayers">{{ t("camera.scene.noLayers") }}</div>
      <div v-else-if="current && !hasTargets">{{ t("camera.scene.noTargets") }}</div>
      <div v-else-if="motion?.nearClipSegments.length" class="text-destructive">{{ t("camera.moves.warning") }}</div>
      <div>{{ t("camera.scene.hint") }}</div>
    </div>
  </div>
</template>

<style scoped>
.waypoint:hover path, .waypoint:focus-visible path {
  stroke: var(--foreground);
  stroke-width: 2;
}
.handle {
  position: absolute;
  transform: translate(-50%, -50%);
  cursor: move;
}
@container preview-panel (max-width: 495px) {
  .scene-tools {
    top: 3.25rem;
  }
  .scene-add {
    top: 5.75rem;
  }
  .monitor {
    top: auto;
    bottom: 3.25rem;
  }
}
</style>
