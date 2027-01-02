import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip, TimelineTrack } from "@/types/timeline";
import type { CoordinateReferenceSize } from "@/core/coordinates";
import { buildCameraSceneContext, collectRelevantCamerasForClip, resolveActiveCameraEntry } from "@/core/camera";
import { computeLayerZIndexMoveChanges, getEffectiveZIndex, isClipActiveAtPlayhead, sortCanvasOverlayItems } from "@/core/canvasZOrder";
import { getEffectiveDanmuAtTime, roundKeyframeTime } from "@/core/keyframes";
import { diagnoseParentClipLink, formatClipDisplayLabel, type IndexedResourceClip, type ParentClipLinkDiagnosis } from "@/core/timelineTracks";
import { hasSoloDanmuTrack, isDanmuTrackEffectivelyVisible } from "@/core/timelineVisibility";

export interface SceneNode {
  track: TimelineTrack;
  clip?: TimelineClip;
  resource?: AnyDanmu;
  name: string;
  groupPath: string[];
  groupLabel: string;
  startTime: number;
  duration: number;
  visible: boolean;
  locked: boolean;
  linked?: boolean;
  diagnosis?: ParentClipLinkDiagnosis;
  inherited?: boolean;
  children: SceneNode[];
}

/** 静态树和全工程索引只依赖文档，不随游标变化重建。Map 插入顺序保留 BAS 同层的 DOM 顺位。 */
export function buildSceneHierarchyTree(tracks: TimelineTrack[], resources: AnyDanmu[]) {
  const byId = new Map<string, SceneNode>();
  const assets = new Map(resources.map(item => [item.id, item]));
  const parents = new Map<string, IndexedResourceClip>();
  function visit(rows: TimelineTrack[], offset: number, path: string[], label: string,
    visible: boolean, locked: boolean): SceneNode[] {
    const solo = hasSoloDanmuTrack(rows);
    return rows.map(track => {
      const lane: SceneNode = {
        track, name: track.name, groupPath: path, groupLabel: label, startTime: offset, duration: 0,
        visible: visible && isDanmuTrackEffectivelyVisible(rows, track, solo), locked: locked || !!track.locked,
        children: []
      };
      for (const clip of track.clips) {
        const startTime = roundKeyframeTime(offset + clip.startTime);
        const resource = clip.kind === "resource" ? assets.get(clip.resourceId) : undefined;
        const name = clip.name?.trim() || (clip.kind === "resource" ? formatClipDisplayLabel(clip, resource) : clip.id);
        const node: SceneNode = { ...lane, clip, resource, name, startTime, duration: clip.duration,
          visible: lane.visible && !clip.disabled, children: [] };
        byId.set(clip.id, node);
        if (clip.kind === "group") {
          node.children = visit(clip.tracks, startTime, [...path, clip.id], label ? `${label} / ${name}` : name,
            node.visible, node.locked);
        } else if (clip.kind === "resource") {
          parents.set(clip.id, { clip, globalStart: startTime, globalEnd: startTime + clip.duration, visible: lane.visible });
        }
        lane.children.push(node);
      }
      // 视觉独奏不禁用其它主轨上的摄像机，普通隐藏和祖先隐藏仍然生效。
      if (track.subTracks) lane.children.push(...visit(track.subTracks, offset, path, label, visible && track.visible, lane.locked));
      if (lane.children.length) {
        lane.startTime = Math.min(...lane.children.map(child => child.startTime));
        lane.duration = roundKeyframeTime(Math.max(...lane.children.map(child => child.startTime + child.duration)) - lane.startTime);
      }
      return lane;
    });
  }
  const roots = visit(tracks, 0, [], "", true, false);
  for (const [id, { clip }] of parents) {
    if (!clip.parentClipId) continue;
    const node = byId.get(id)!;
    node.linked = true;
    node.diagnosis = diagnoseParentClipLink(parents, id, assets);
    const parent = byId.get(clip.parentClipId);
    if (parent?.clip?.kind === "resource") parent.linked = true;
  }
  return { roots, byId, cameras: buildCameraSceneContext(tracks) };
}

type SceneTree = ReturnType<typeof buildSceneHierarchyTree>;

export function buildActiveLayerStack(tree: SceneTree, rootTimeMs: number, reference?: CoordinateReferenceSize,
  previewCamera = true) {
  const active = [];
  let order = 0;
  for (const node of tree.byId.values()) {
    const { clip, resource, startTime } = node;
    if (clip?.kind !== "resource" || !resource || !node.visible || !isClipActiveAtPlayhead(node, rootTimeMs)) continue;
    // 静态片段只读取层序、透明度，拖动游标时避免展开完整属性和关键帧。
    const animated = clip.keyframes?.length || clip.effects?.length || (previewCamera && clip.threeD && !clip.parentClipId);
    const danmu = animated
      ? getEffectiveDanmuAtTime(resource, { ...clip, startTime }, rootTimeMs, null, reference,
          previewCamera ? tree.cameras : undefined)
      : { opacity: clip.overrides?.opacity ?? resource.opacity, zIndex: clip.overrides?.zIndex ?? resource.zIndex };
    active.push({ node, clipId: clip.id, parentClipId: clip.parentClipId, trackLocked: node.locked, order: order++,
      resourceType: resource.type, danmu, zIndex: getEffectiveZIndex(danmu) });
  }
  const byId = new Map(active.map(item => [item.clipId, item]));
  return sortCanvasOverlayItems(active).reverse().map(item => {
    let effectiveOpacity = item.danmu.opacity ?? 1;
    const seen = new Set([item.clipId]);
    let parentId = item.parentClipId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      // 父级已离场时保留可定位的子片段，标为不可见。
      effectiveOpacity *= parent ? parent.danmu.opacity ?? 1 : 0;
      parentId = tree.byId.get(parentId)?.clip?.parentClipId;
    }
    return { ...item, depth: seen.size - 1, effectiveOpacity, transparent: effectiveOpacity <= 0.01 };
  });
}

export type SceneLayer = ReturnType<typeof buildActiveLayerStack>[number];

export function planSceneLayerDrop(layers: readonly SceneLayer[], sourceId: string, anchorId: string, before: boolean) {
  const source = layers.find(row => row.clipId === sourceId);
  const anchor = layers.find(row => row.clipId === anchorId);
  if (!source || !anchor || source.trackLocked || source.parentClipId !== anchor.parentClipId) return null;
  if (source === anchor) return [];
  const siblings = layers.filter(row => row.parentClipId === source.parentClipId);
  const original = siblings.indexOf(source);
  siblings.splice(original, 1);
  const index = siblings.indexOf(anchor) + (before ? 0 : 1);
  if (original === index) return [];
  // 视图从顶到底，算法以 DOM 顺序处理同值平局，最终下标从底部起算。
  const changes = computeLayerZIndexMoveChanges([...siblings, source].sort((a, b) => a.order - b.order),
    sourceId, siblings.length - index);
  return changes.length ? changes : null;
}

/** 仅记录在至少一个非空时间区间内胜出的镜头，排除被更高优先级镜头完全遮盖的候选。 */
export function buildSceneRelationsView(tree: SceneTree) {
  const parents = new Map<string, SceneNode>();
  const cameras = new Map<string, SceneNode>();
  const isolated: SceneNode[] = [];
  const issues: SceneNode[] = [];
  for (const [id, node] of tree.byId) {
    if (node.linked) parents.set(id, { ...node, children: [] });
    if (node.diagnosis?.issues.length) issues.push(node);
    if (node.clip?.kind === "camera") cameras.set(id, { ...node, children: [] });
    if (node.clip?.kind === "group" && node.clip.cameraPassthrough === false) isolated.push({ ...node, children: [] });
  }
  const roots: SceneNode[] = [];
  for (const node of parents.values()) {
    const parent = node.clip?.parentClipId && parents.get(node.clip.parentClipId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  for (const [id, node] of tree.byId) {
    if (!node.visible || !node.resource || !node.clip?.threeD || node.clip.parentClipId) continue;
    const end = node.startTime + node.duration;
    const times = new Set([node.startTime]);
    for (const camera of collectRelevantCamerasForClip(tree.cameras, id)) {
      for (const t of [camera.absStartMs, camera.absEndMs]) {
        if (t > node.startTime && t < end - 1e-6) times.add(t);
      }
    }
    const matched = new Set<string>();
    for (const time of times) {
      const camera = resolveActiveCameraEntry(tree.cameras, id, time, false);
      if (!camera || matched.has(camera.clip.id)) continue;
      matched.add(camera.clip.id);
      cameras.get(camera.clip.id)?.children.push({ ...node, inherited: !!camera.inheritedClipIds?.has(id), children: [] });
    }
  }
  return { parents: roots, cameras: [...cameras.values()], isolated, issues };
}
