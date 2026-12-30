import type { AnyDanmu } from "@/types/danmu";
import type { CameraTransformProperties, TimelineCameraClip, TimelineTrack } from "@/types/timeline";
import { evaluateEasing, getStepsJumpEvents, parseStepsEasing } from "@/core/easing";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import {
  buildCameraSceneContext,
  CAMERA_BASE_KEYFRAME_ID,
  CAMERA_FADE_END_NORM,
  cameraFrustum,
  getCameraKeyframeTimelinePoints,
  interpolateCameraPose,
  parsePercentOrPixels,
  projectDanmuForCameraSample,
  resolveActiveCameraForClipAtTime,
  type ActiveCameraSample,
  type Vec3
} from "@/core/camera";
import { sampleClipDanmusAtTime } from "@/core/filmstrip";
import { evaluateClipZAtTime, roundKeyframeTime } from "@/core/keyframes";
import { flattenTimelineClips } from "@/core/timelineGroups";
import { resolveGroupPreviewCompilation, type GroupPreviewOptions } from "@/core/groupPreview";

/** 正交观察器的两个屏幕基向量。投影与拖动逆变换使用相同的基。 */
export const sceneView = (yaw: number, pitch: number) => {
  const sx = Math.sin(pitch);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const cy = Math.cos(yaw);
  const right: Vec3 = [cy, 0, -sy];
  const down: Vec3 = [sx * sy, cx, sx * cy];
  const project = ([x, y, z]: Vec3) => ({
    x: x * cy - z * sy,
    y: x * sx * sy + y * cx + z * sx * cy
  });
  const drag = (dx: number, dy: number, axis?: 0 | 1 | 2): Vec3 => {
    if (axis === undefined) return [dx * cy + dy * sx * sy, dy * cx, -dx * sy + dy * sx * cy];
    const delta: Vec3 = [0, 0, 0];
    const lengthSquared = right[axis] ** 2 + down[axis] ** 2;
    if (lengthSquared > 0.01) delta[axis] = (right[axis] * dx + down[axis] * dy) / lengthSquared;
    return delta;
  };
  return { project, drag };
};

export const sceneCameraChanges = (
  camera: ActiveCameraSample,
  aspect: number,
  handle: "position" | "target",
  [x, y, z]: Vec3
): CameraTransformProperties => {
  const cam = camera.transform;
  const result: CameraTransformProperties = {};
  const add = (key: keyof CameraTransformProperties, delta: number) => {
    if (Math.abs(delta) <= 1e-6) return;
    const next = Number((cam[key] + delta).toFixed(4)) || 0;
    const base = Number(cam[key].toFixed(4)) || 0;
    if (next !== base) result[key] = next;
  };
  if (handle === "position" || camera.model === "two-node") {
    const position = handle === "position";
    add(position ? "camX" : "poiX", x);
    add(position ? "camY" : "poiY", y / aspect);
    add(position ? "camZ" : "poiZ", z);
  } else {
    const { origin, target } = cameraFrustum(camera, aspect);
    const dx = target[0] + x - origin[0];
    const dy = target[1] + y - origin[1];
    const dz = target[2] + z - origin[2];
    const horizontal = Math.hypot(dx, dz);
    if (Math.hypot(horizontal, dy) < 1e-6) return {};
    // 保留已累计的旋转圈数，越过 ±180° 时沿最短角度变化。
    const nearest = (delta: number) => delta - 360 * Math.round(delta / 360);
    const pitch = -Math.atan2(dy, horizontal) * 180 / Math.PI;
    const inverted = Math.cos(cam.rotateX * Math.PI / 180) < 0;
    add("rotateX", nearest((inverted ? 180 - pitch : pitch) - cam.rotateX));
    if (horizontal > 1e-6) {
      add("rotateY", nearest(Math.atan2(dx, dz) * 180 / Math.PI + (inverted ? 180 : 0) - cam.rotateY));
    }
  }
  return result;
};

/** 一次采样世界坐标。手势期间复用结果，不重复遍历工程或烘焙 BAS。 */
export const sampleSceneLayers = (
  tracks: TimelineTrack[],
  resources: AnyDanmu[],
  time: number,
  reference: CoordinateReferenceSize,
  groupPreview?: GroupPreviewOptions
) => {
  const preview = groupPreview && resolveGroupPreviewCompilation(tracks, groupPreview);
  const scene = buildCameraSceneContext(preview?.cameraTracks ?? tracks);
  const cameras = new Map<string, TimelineCameraClip>();
  for (const entries of scene.camerasByScope.values()) {
    for (const { clip, scopeKey, absStartMs } of entries) {
      // 外层镜头仅作参照，路点时间要落在当前分组的时钟上，允许负起点。可编辑镜头保留原对象。
      const camera = preview?.target && scopeKey !== preview.target.group.id
        ? { ...clip, startTime: roundKeyframeTime(absStartMs - preview.target.offsetMs) }
        : clip;
      cameras.set(clip.id, camera);
    }
  }
  const resourcesById = new Map(resources.map(resource => [resource.id, resource]));
  const clips = (preview?.clips ?? flattenTimelineClips(tracks)).filter(clip =>
    resourcesById.has(clip.resourceId) && time >= clip.startTime && time <= clip.startTime + clip.duration
  );
  const byId = new Map(clips.map(clip => [clip.id, clip]));
  return clips.flatMap(clip => {
    let root = clip;
    const seen = new Set<string>();
    while (root.parentClipId) {
      if (seen.has(root.id)) return [];
      seen.add(root.id);
      const parent = byId.get(root.parentClipId);
      if (!parent) return [];
      root = parent;
    }
    const [item] = sampleClipDanmusAtTime({
      clip, localTimeMs: time - clip.startTime, resourcesById, allClipsById: byId, reference
    });
    if (!item) return [];
    const z = root.threeD ? evaluateClipZAtTime(root, time - root.startTime) : 0;
    const camera = root.threeD ? resolveActiveCameraForClipAtTime(scene, root.id, time) : null;
    const base = item.parentChain[0] ?? item.danmu;
    const point: Vec3 = [
      parsePercentOrPixels(base.x, "x", reference) - 50,
      (parsePercentOrPixels(base.y, "y", reference) - 50) * reference.height / reference.width,
      z
    ];
    const cameraClip = camera?.cameraClipId ? cameras.get(camera.cameraClipId) : undefined;
    return [{ clip, root, item, camera, cameraClip, point, base }];
  }).sort((a, b) => (a.item.danmu.zIndex ?? 0) - (b.item.danmu.zIndex ?? 0));
};

export type SceneLayer = ReturnType<typeof sampleSceneLayers>[number];

export interface CameraWaypoint {
  id: string;
  timeMs: number;
  absoluteTimeMs: number;
  isBase: boolean;
  isOutOfBounds: boolean;
  kind: "origin" | "poi";
  point: Vec3;
  sample: ActiveCameraSample;
}

export interface CameraWaypointDraft {
  id: string;
  changes: CameraTransformProperties;
}

/** 在累计稀疏属性之前覆写，保证拖动预演与松手后的继承关系相同。 */
export const previewCameraWaypoint = (clip: TimelineCameraClip, draft?: CameraWaypointDraft): TimelineCameraClip => {
  if (!draft) return clip;
  if (draft.id === CAMERA_BASE_KEYFRAME_ID) return { ...clip, camera: { ...clip.camera, ...draft.changes } };
  return { ...clip, keyframes: clip.keyframes?.map(k => k.id === draft.id
    ? { ...k, properties: { ...k.properties, ...draft.changes } } : k) };
};

interface CameraTrace {
  kind: CameraWaypoint["kind"];
  polylines: Vec3[][];
  stepJumps: Vec3[][];
  stepMarkers: Vec3[];
  speedDots: Vec3[];
}

const differs = (a: Vec3, b: Vec3) => a.some((v, i) => Math.abs(v - b[i]!) > 1e-8);

export const buildCameraMotionPath = ({ clip, aspect, waypointOverride, layers = [] }: {
  clip: TimelineCameraClip;
  aspect: number;
  waypointOverride?: CameraWaypointDraft;
  layers?: readonly Pick<SceneLayer, "point" | "camera">[];
}) => {
  const points = getCameraKeyframeTimelinePoints(previewCameraWaypoint(clip, waypointOverride));
  const model = clip.cameraModel ?? "one-node";
  const targets = layers.filter(layer => layer.camera?.cameraClipId === clip.id).map(layer => layer.point);
  const sampleAt = (transform: Required<CameraTransformProperties>, timeMs: number) => {
    const sample = { cameraClipId: clip.id, model, transform };
    const { origin, target: poi } = cameraFrustum(sample, aspect);
    const x = poi[0] - origin[0], y = poi[1] - origin[1], z = poi[2] - origin[2];
    const length = Math.hypot(x, y, z);
    const risk = targets.some(([px, py, pz]) => {
      const depth = length < 1e-8 ? pz - origin[2] : ((px - origin[0]) * x + (py - origin[1]) * y + (pz - origin[2]) * z) / length;
      return depth <= CAMERA_FADE_END_NORM;
    });
    return { sample, origin, poi, risk, timeMs };
  };
  const poses = points.map(p => sampleAt(p.properties, p.timeMs));
  const trace = (kind: CameraTrace["kind"]): CameraTrace => ({ kind, polylines: [], stepJumps: [], stepMarkers: [], speedDots: [] });
  const traces = [trace("origin")];
  if (model === "two-node" && poses.some(p => differs(p.poi, poses[0]!.poi))) traces.push(trace("poi"));
  const waypoints: CameraWaypoint[] = traces.flatMap(({ kind }) => points.map((p, i) => ({
    id: p.id, timeMs: p.timeMs, absoluteTimeMs: clip.startTime + p.timeMs,
    isBase: p.isBase, isOutOfBounds: p.timeMs < 0 || p.timeMs > clip.duration,
    point: poses[i]![kind], kind, sample: poses[i]!.sample
  })));
  const nearClipSegments: { startMs: number; endMs: number; points: Vec3[] }[] = [];
  type Pose = ReturnType<typeof sampleAt>;
  const warn = (a: Pose, b: Pose) => {
    if (b.timeMs > a.timeMs) nearClipSegments.push({ startMs: a.timeMs, endMs: b.timeMs, points: [a.origin, b.origin] });
  };
  const first = points[0]!.timeMs;
  const dotInterval = Math.max(25, (points[points.length - 1]!.timeMs - first) / 32);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const span = b.timeMs - a.timeMs;
    const at = (t: number, progress = evaluateEasing(b.easing, (t - a.timeMs) / span)) =>
      sampleAt(interpolateCameraPose(a, b, progress), t);
    const steps = parseStepsEasing(b.easing);
    let prev = poses[i - 1]!;
    if (span <= 0 || b.interpolation === "step" || steps) {
      // 极大 steps 只画首尾断线，避免在交互层按外部输入无界分配。
      const events = steps && steps.count <= 1024 && b.interpolation !== "step" && span > 0
        ? getStepsJumpEvents(steps, a.timeMs, b.timeMs) : [{ timeMs: b.timeMs, progress: 1 }];
      for (const event of events) {
        const next = at(event.timeMs, event.progress);
        if (prev.risk) warn(prev, { ...prev, timeMs: next.timeMs });
        for (const line of traces) {
          const key = line.kind;
          if (!differs(prev[key], next[key])) continue;
          line.stepJumps.push([prev[key], next[key]]);
          if (event.progress < 1) line.stepMarkers.push(next[key]);
        }
        prev = next;
      }
      if (prev.risk) warn(prev, poses[i]!);
      continue;
    }
    const count = Math.min(64, Math.max(b.easing ? 24 : targets.length ? 4 : 1, Math.ceil(span / 25)));
    const samples = [prev];
    for (let j = 1; j <= count; j++) {
      const next = j === count ? poses[i]! : at(a.timeMs + span * j / count);
      if (prev.risk !== next.risk) {
        // 细化穿过渐隐边界的时刻，避免把安全的半段也涂红。
        let lo = prev, hi = next;
        for (let k = 0; k < 16; k++) {
          const mid = at((lo.timeMs + hi.timeMs) / 2);
          if (mid.risk === prev.risk) lo = mid;
          else hi = mid;
        }
        if (prev.risk) warn(prev, lo);
        else warn(hi, next);
      } else if (prev.risk) warn(prev, next);
      samples.push(next);
      prev = next;
    }
    const dots: Pose[] = [];
    const startIndex = Math.floor((a.timeMs - first) / dotInterval) + 1;
    for (let k = startIndex; k <= 32 && first + k * dotInterval <= b.timeMs; k++) {
      dots.push(at(first + k * dotInterval));
    }
    for (const line of traces) {
      const key = line.kind;
      if (!differs(poses[i - 1]![key], poses[i]![key])) continue;
      line.polylines.push(samples.map(s => s[key]));
      for (const dot of dots) line.speedDots.push(dot[key]);
    }
  }
  return { traces, waypoints, nearClipSegments };
};

/** 子弹幕随父层一起投影，保留自身的局部坐标。 */
export const sceneLayerItem = (layer: SceneLayer, base: AnyDanmu) =>
  layer.item.parentChain.length
    ? { danmu: layer.item.danmu, parentChain: [base, ...layer.item.parentChain.slice(1)] }
    : { danmu: base, parentChain: [] };

export const frameLayer = (
  layer: SceneLayer,
  camera: ActiveCameraSample | null,
  reference: CoordinateReferenceSize,
  z = layer.point[2]
) => {
  if (!camera) return layer.item;
  return sceneLayerItem(layer, projectDanmuForCameraSample({
    danmu: layer.base,
    camera,
    z,
    billboard: layer.root.billboard,
    reference
  }));
};
