import type { AnyDanmu } from "@/types/danmu";
import type { CameraTransformProperties, TimelineTrack } from "@/types/timeline";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import {
  buildCameraSceneContext,
  cameraFrustum,
  parsePercentOrPixels,
  projectDanmuForCameraSample,
  resolveActiveCameraForClipAtTime,
  type ActiveCameraSample,
  type Vec3
} from "@/core/camera";
import { sampleClipDanmusAtTime } from "@/core/filmstrip";
import { evaluateClipZAtTime } from "@/core/keyframes";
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
  const cameras = new Map([...scene.camerasByScope.values()].flat().map(entry => [entry.clip.id, entry.clip]));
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
