import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { ButtonDanmu, PathDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { compileTimelineToBas } from "../src/core/compiler";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import * as keyframeChannels from "../src/core/keyframeChannels";
import {
  DEFAULT_EXPANDED_CAMERA_CHANNELS,
  DEFAULT_EXPANDED_DANMU_CHANNELS,
  findAdjacentChannelKeyframe,
  formatChannelKeyframeSummary,
  getAnimatedChannelsForTrack,
  getChannelLabelKeyForClip,
  getClipChannelKeyframes,
  getSupportedChannelsForClip,
  getSupportedChannelsForResourceType,
  getSupportedChannelsForTrack,
  isClipKeyframeable,
  moveChannelKeyframeWithAdapter,
  moveClipChannelKeyframe,
  removeChannelKeyframeWithAdapter,
  removeClipChannelKeyframe,
  resolveRevealAnimatedChannels,
  resolveTrackExpandedChannels,
  snapshotChannelPropertiesAtTime,
  type ClipKeyframeAdapter
} from "../src/core/keyframeChannels";
import { getEffectiveCameraTransformAtTime } from "../src/core/camera";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import fadeInPlugin from "../src/effects/plugins/fade-in";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const createTextDanmu = (id = "text_1", overrides: Partial<TextDanmu> = {}): TextDanmu => ({
  id,
  type: "text",
  content: "请输入内容",
  x: "50%",
  y: "50%",
  anchorX: 0.5,
  anchorY: 0.5,
  scale: 1,
  rotateZ: 0,
  opacity: 1,
  duration: 5000,
  ...overrides
});

const createResourceClip = (
  id: string,
  trackId = "track_1",
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId: "text_1",
  trackId,
  startTime: 0,
  duration: 5000,
  keyframes: [],
  ...extra
});

const createCameraClip = (
  id: string,
  trackId = "cam_track",
  extra: Partial<TimelineCameraClip> = {}
): TimelineCameraClip => ({
  kind: "camera",
  id,
  name: "Camera 1",
  trackId,
  startTime: 0,
  duration: 4000,
  cameraModel: "one-node",
  scope: "track",
  camera: { ...DEFAULT_CAMERA_TRANSFORM },
  keyframes: [],
  ...extra
});

const createTrack = (id: string, clips: TimelineTrack["clips"] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...extra
});

const setupStores = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = createTextDanmu();
  assets.upsertAsset({ id: danmu.id, type: "text", binId: null, danmu });
  return {
    timeline: useTimelineStore(),
    danmuStore: useDanmuStore(),
    danmu
  };
};

test("supported channels follow resource and track capabilities", () => {
  assert.deepEqual(getSupportedChannelsForResourceType("text"), [
    "position",
    "scale",
    "rotation",
    "opacity",
    "style",
    "effects"
  ]);
  assert.deepEqual(getSupportedChannelsForResourceType("button"), ["position", "opacity", "style", "effects"]);
  assert.deepEqual(getSupportedChannelsForResourceType("path"), ["position", "opacity", "effects"]);

  assert.deepEqual(getSupportedChannelsForTrack(createTrack("audio", [], { type: "audio" })), []);
  assert.deepEqual(
    getSupportedChannelsForTrack(createTrack("cam", [], { kind: "camera", type: "danmu" })),
    [...DEFAULT_EXPANDED_CAMERA_CHANNELS]
  );
  assert.deepEqual(
    getSupportedChannelsForTrack(createTrack("path_t", [createResourceClip("c1", "path_t")]), () => "path"),
    ["position", "opacity", "effects"]
  );
});

test("resolveTrackExpandedChannels implements AE solo toggle and Shift-additive stacking", () => {
  const supported = getSupportedChannelsForResourceType("text");

  // Single key P opens only position; pressing P again collapses all
  assert.deepEqual(resolveTrackExpandedChannels([], "position", false, supported), ["position"]);
  assert.deepEqual(resolveTrackExpandedChannels(["position"], "position", false, supported), []);

  // Single key S replaces position with scale
  assert.deepEqual(resolveTrackExpandedChannels(["position"], "scale", false, supported), ["scale"]);

  // Shift+R appends rotation in canonical channel order; Shift+S removes scale
  assert.deepEqual(resolveTrackExpandedChannels(["scale"], "rotation", true, supported), ["scale", "rotation"]);
  assert.deepEqual(resolveTrackExpandedChannels(["scale", "rotation"], "position", true, supported), [
    "position",
    "scale",
    "rotation"
  ]);
  assert.deepEqual(resolveTrackExpandedChannels(["position", "scale", "rotation"], "scale", true, supported), [
    "position",
    "rotation"
  ]);

  // Unsupported channels are ignored without disturbing current selection
  assert.deepEqual(resolveTrackExpandedChannels(["position"], "opacity", true, ["position", "effects"]), ["position"]);
});

test("resolveRevealAnimatedChannels (U) reveals animated channels + effects and toggles closed", () => {
  const supported = getSupportedChannelsForResourceType("text");
  const animatedClip = createResourceClip("c1", "t1", {
    keyframes: [{ id: "kf_1", timeMs: 1200, properties: { scale: 1.5, rotateZ: 45 } }],
    effects: [
      {
        id: "fx_1",
        pluginId: "builtin.fade-in",
        apiVersion: 2,
        version: "1.0.0",
        params: { duration: 1.25 },
        span: [0, 1250]
      }
    ]
  });
  const animatedTrack = createTrack("t1", [animatedClip]);
  assert.deepEqual(getAnimatedChannelsForTrack(animatedTrack), ["scale", "rotation", "effects"]);

  // First U opens exactly animated channels
  const revealed = resolveRevealAnimatedChannels([], animatedTrack, supported);
  assert.deepEqual(revealed, ["scale", "rotation", "effects"]);
  // Pressing U again collapses
  assert.deepEqual(resolveRevealAnimatedChannels(revealed, animatedTrack, supported), []);

  // Track without keyframes/effects falls back to default transform channels
  const staticTrack = createTrack("t2", [createResourceClip("c2", "t2")]);
  assert.deepEqual(resolveRevealAnimatedChannels([], staticTrack, supported), [...DEFAULT_EXPANDED_DANMU_CHANNELS]);
});

test("moveClipChannelKeyframe splits a multi-channel keyframe without disturbing sibling channels", () => {
  const clip = createResourceClip("clip_77gbgts", "track_1", {
    keyframes: [{ id: "kf_combo", timeMs: 4966.7, properties: { scale: 0.9494, rotateZ: 66.3536 } }]
  });

  // Dragging ONLY rotation to 2500ms must keep scale at 4966.7ms
  const moved = moveClipChannelKeyframe(clip, "kf_combo", "rotation", 2500, 16);
  assert.ok(moved);
  assert.equal(moved.keyframes.length, 2);

  const rotationKf = moved.keyframes.find((kf) => kf.id === moved.selectedKeyframeId);
  const scaleKf = moved.keyframes.find((kf) => kf.id === "kf_combo");
  assert.ok(rotationKf && scaleKf);
  assert.equal(rotationKf.timeMs, 2500);
  assert.deepEqual(rotationKf.properties, { rotateZ: 66.3536 });
  assert.equal(scaleKf.timeMs, 4966.7);
  assert.deepEqual(scaleKf.properties, { scale: 0.9494 });

  // Moving a single-channel keyframe moves it in place and merges within tolerance
  clip.keyframes = [
    ...moved.keyframes,
    { id: "kf_pos", timeMs: 1000, properties: { x: "30%", y: "40%" } }
  ];
  const merged = moveClipChannelKeyframe(clip, rotationKf.id, "rotation", 1005, 16);
  assert.ok(merged);
  assert.equal(merged.selectedKeyframeId, "kf_pos");
  assert.equal(merged.keyframes.length, 2);
  const mergedKf = merged.keyframes.find((kf) => kf.id === "kf_pos")!;
  assert.deepEqual(mergedKf.properties, { x: "30%", y: "40%", rotateZ: 66.3536 });

  // Base keyframe cannot be moved via channel move
  assert.equal(moveClipChannelKeyframe(clip, BASE_KEYFRAME_ID, "position", 500, 16), null);
});

test("moveClipChannelKeyframe independently splits camera FOV (scale) from camera position/rotation", () => {
  const cameraClip = createCameraClip("cam_1", "cam_track", {
    keyframes: [
      {
        id: "ckf_1",
        timeMs: 1000,
        properties: { camX: 200, fov: 65, rotateY: 20 }
      }
    ]
  });

  const moved = moveClipChannelKeyframe(cameraClip, "ckf_1", "scale", 2200, 16);
  assert.ok(moved);
  assert.equal(moved.keyframes.length, 2);
  const original = moved.keyframes.find((kf) => kf.id === "ckf_1")!;
  const splitFov = moved.keyframes.find((kf) => kf.id === moved.selectedKeyframeId)!;
  assert.equal(original.timeMs, 1000);
  assert.deepEqual(original.properties, { camX: 200, rotateY: 20 });
  assert.equal(splitFov.timeMs, 2200);
  assert.deepEqual(splitFov.properties, { fov: 65 });
});

test("removeClipChannelKeyframe only strips the targeted channel and preserves sibling properties", () => {
  const clip = createResourceClip("clip_1", "track_1", {
    keyframes: [{ id: "kf_1", timeMs: 2000, properties: { scale: 1.4, rotateZ: 45 } }]
  });

  const first = removeClipChannelKeyframe(clip, "kf_1", "rotation");
  assert.ok(first);
  assert.equal(first.removedWholeKeyframe, false);
  assert.equal(first.keyframes.length, 1);
  assert.deepEqual(first.keyframes[0]!.properties, { scale: 1.4 });

  clip.keyframes = first.keyframes;
  const second = removeClipChannelKeyframe(clip, "kf_1", "scale");
  assert.ok(second);
  assert.equal(second.removedWholeKeyframe, true);
  assert.equal(second.keyframes.length, 0);
});

test("snapshotChannelPropertiesAtTime, findAdjacentChannelKeyframe, and summary helpers work accurately", () => {
  const danmu = createTextDanmu();
  const clip = createResourceClip("clip_3d", "track_1", {
    threeD: true,
    z: 100,
    keyframes: [
      { id: "kf_pos", timeMs: 2000, properties: { x: "70%", y: "50%", z: 300 } },
      { id: "kf_scale", timeMs: 3000, properties: { scale: 2 } }
    ]
  });

  const posMid = snapshotChannelPropertiesAtTime(clip, "position", 1000, {
    resource: danmu,
    reference: { width: 1000, height: 1000 }
  });
  assert.equal(posMid.z, 200);
  assert.equal("scale" in posMid, false);

  // BAS sequential segments hold scale=1 through kf_pos (2000ms), then interpolate 1->2 over [2000ms, 3000ms]
  const scaleBefore = snapshotChannelPropertiesAtTime(clip, "scale", 1500, { resource: danmu });
  assert.deepEqual(scaleBefore, { scale: 1 });
  const scaleMid = snapshotChannelPropertiesAtTime(clip, "scale", 2500, { resource: danmu });
  assert.deepEqual(scaleMid, { scale: 1.5 });

  assert.equal(findAdjacentChannelKeyframe(clip, "scale", 0, 1, 16)?.id, "kf_scale");
  assert.equal(findAdjacentChannelKeyframe(clip, "scale", 3000, -1, 16)?.id, BASE_KEYFRAME_ID);
  assert.equal(findAdjacentChannelKeyframe(clip, "position", 2000, 1, 16), null);

  assert.equal(
    formatChannelKeyframeSummary({ scale: 0.9494, rotateZ: 66.3536 }, "resource", "rotation"),
    "rotateZ: 66.35°"
  );
  assert.equal(
    formatChannelKeyframeSummary({ scale: 0.9494, rotateZ: 66.3536 }, "resource", "scale"),
    "scale: 0.95"
  );

  // Newly created minimal TextDanmu with omitted optional fields must still snapshot non-empty BAS defaults
  const bareDanmu: TextDanmu = { id: "bare", type: "text", content: "默认弹幕" };
  const bareClip = createResourceClip("clip_bare", "track_1", { resourceId: "bare" });
  assert.deepEqual(snapshotChannelPropertiesAtTime(bareClip, "position", 1000, { resource: bareDanmu }), {
    x: "0%",
    y: "0%"
  });
  assert.deepEqual(snapshotChannelPropertiesAtTime(bareClip, "scale", 1000, { resource: bareDanmu }), { scale: 1 });
  assert.deepEqual(snapshotChannelPropertiesAtTime(bareClip, "rotation", 1000, { resource: bareDanmu }), {
    rotateZ: 0
  });
  assert.deepEqual(snapshotChannelPropertiesAtTime(bareClip, "opacity", 1000, { resource: bareDanmu }), { opacity: 1 });
});

test("timeline store AE channel actions coordinate expansion, channel edits, locks, and valid BAS compilation", () => {
  const { timeline, danmu } = setupStores();
  const clip = createResourceClip("clip_77gbgts", "track_1", {
    keyframes: [{ id: "kf_combo", timeMs: 4966.7, properties: { scale: 0.9494, rotateZ: 66.3536 } }]
  });
  timeline.loadTimeline([createTrack("track_1", [clip])]);
  timeline.setSelectedClip(clip.id);

  // Attach fade-in effect and adjust its duration span directly (like dragging in the E channel)
  const fadeId = timeline.attachEffect(clip.id, fadeInPlugin);
  timeline.updateEffectSpan(clip.id, fadeId, [0, 1250]);

  // U reveals scale + rotation + effects
  assert.deepEqual(timeline.revealTrackAnimatedChannels("track_1"), ["scale", "rotation", "effects"]);
  assert.equal(timeline.tracks[0]!.expanded, true);
  assert.equal(timeline.selectedKeyframeChannel, "scale");

  // P switches to solo position; Shift+E stacks effects alongside position
  assert.deepEqual(timeline.toggleTrackChannel("track_1", "position"), ["position"]);
  assert.equal(timeline.selectedKeyframeChannel, "position");
  assert.deepEqual(timeline.toggleTrackChannel("track_1", "effects", { additive: true }), ["position", "effects"]);
  assert.equal(timeline.selectedKeyframeChannel, "effects");

  // Toggle position keyframe at 1000ms (add -> seek -> remove)
  timeline.setCurrentTime(1000);
  const added = timeline.toggleChannelKeyframeAtTime(clip.id, "position");
  assert.equal(added?.action, "added");
  assert.equal(getClipChannelKeyframes(timeline.tracks[0]!.clips[0]!, "position").length, 1);

  // Seek backwards in position channel lands on BASE_KEYFRAME_ID at 0ms
  assert.equal(timeline.seekAdjacentChannelKeyframe(clip.id, "position", -1), true);
  assert.equal(timeline.currentTime, 0);
  assert.equal(timeline.selectedKeyframeId, BASE_KEYFRAME_ID);
  assert.equal(timeline.seekAdjacentChannelKeyframe(clip.id, "position", 1), true);
  assert.equal(timeline.currentTime, 1000);

  // Independently move ONLY rotation from the combo keyframe to 2500ms
  const movedId = timeline.moveChannelKeyframe(clip.id, "kf_combo", "rotation", 2500);
  assert.ok(movedId && movedId !== "kf_combo");
  const liveClip = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
  assert.deepEqual(
    getClipChannelKeyframes(liveClip, "scale").map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
    [{ timeMs: 4966.7, properties: { scale: 0.9494 } }]
  );
  assert.deepEqual(
    getClipChannelKeyframes(liveClip, "rotation").map((kf) => ({ timeMs: kf.timeMs, properties: kf.properties })),
    [{ timeMs: 2500, properties: { rotateZ: 66.3536 } }]
  );

  // Locked track rejects channel mutations
  timeline.tracks[0]!.locked = true;
  assert.equal(timeline.moveChannelKeyframe(clip.id, movedId, "rotation", 3000), null);
  assert.equal(timeline.removeChannelKeyframe(clip.id, movedId, "rotation"), false);
  assert.equal(timeline.toggleChannelKeyframeAtTime(clip.id, "scale", 2000), null);
  timeline.tracks[0]!.locked = false;

  // Compiled BAS must remain 100% valid under real bas.js parser with independent channels + fade-in effect
  const basCode = compileTimelineToBas(timeline.tracks, [danmu]);
  assert.match(basCode, /alpha = 0/);
  assert.match(basCode, /alpha = 1/);
  assert.match(basCode, /rotateZ = 66\.3536/);
  assert.match(basCode, /scale = 0\.9494/);
  const parsed = parseBas(basCode);
  assert.ok(parsed);

  // Removing position keyframe via toggle cleans up only position channel
  timeline.setCurrentTime(1000);
  const removed = timeline.toggleChannelKeyframeAtTime(clip.id, "position");
  assert.equal(removed?.action, "removed");
  assert.equal(getClipChannelKeyframes(liveClip, "position").length, 0);

  // loadTimeline resets ephemeral UI channel state
  timeline.loadTimeline([createTrack("fresh_track")]);
  assert.deepEqual(timeline.expandedTrackChannels, {});
  assert.equal(timeline.selectedKeyframeChannel, null);
});

test("abstract ClipKeyframeAdapter handles path/camera capabilities and plugs in future clip types cleanly", () => {
  const pathClip = createResourceClip("clip_path", "track_p", { resourceId: "path_1" });
  const twoNodeCamera = createCameraClip("cam_two", "cam_track", {
    cameraModel: "two-node",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 10, poiX: 60, rotateZ: 15, fov: 50 }
  });
  const groupClip = {
    kind: "group" as const,
    id: "grp_1",
    trackId: "track_g",
    startTime: 0,
    duration: 2000,
    tracks: []
  };

  assert.equal(isClipKeyframeable(pathClip), true);
  assert.equal(isClipKeyframeable(twoNodeCamera), true);
  assert.equal(isClipKeyframeable(groupClip), false);

  assert.deepEqual(getSupportedChannelsForClip(pathClip, { resourceType: "path" }), ["position", "opacity", "effects"]);
  assert.equal(getChannelLabelKeyForClip(pathClip, "scale"), "timeline.channels.scale");
  assert.equal(getChannelLabelKeyForClip(twoNodeCamera, "scale"), "timeline.channels.cameraFov");

  // Two-node camera snapshots include POI coordinates in position and only rotateZ in rotation
  const twoNodePos = snapshotChannelPropertiesAtTime(twoNodeCamera, "position", 1000);
  assert.deepEqual(twoNodePos, { camX: 10, camY: 0, camZ: 0, poiX: 60, poiY: 50, poiZ: 0 });
  const twoNodeRot = snapshotChannelPropertiesAtTime(twoNodeCamera, "rotation", 1000);
  assert.deepEqual(twoNodeRot, { rotateZ: 15 });

  // Custom adapter proves any future timeline clip kind reuses the exact same generic split/remove engine
  type FutureProps = { posX?: number; gain?: number };
  type FutureKeyframe = { id: string; timeMs: number; interpolation?: "linear" | "step"; properties: FutureProps };
  const fakeClip = {
    ...createResourceClip("future_1", "track_f"),
    keyframes: [{ id: "fkf_1", timeMs: 1000, properties: { posX: 25, gain: -6 } }]
  } as unknown as TimelineResourceClip;

  const customAdapter: ClipKeyframeAdapter<TimelineResourceClip, FutureKeyframe, FutureProps> = {
    kind: "resource",
    getSupportedChannels: () => ["position", "opacity"],
    getChannelPropertyKeys: (ch) => (ch === "position" ? ["posX"] : ch === "opacity" ? ["gain"] : []),
    getBaseTimeMs: () => 0,
    getKeyframes: (c) => (c.keyframes as unknown as FutureKeyframe[]) ?? [],
    normalizeKeyframes: (list) => [...list].sort((a, b) => a.timeMs - b.timeMs),
    pickProperties: (props) => ({
      ...(props.posX !== undefined ? { posX: props.posX } : {}),
      ...(props.gain !== undefined ? { gain: props.gain } : {})
    }),
    createKeyframeId: () => "fkf_split",
    createKeyframe: ({ id, timeMs, interpolation, properties }) => ({ id, timeMs, interpolation, properties }),
    snapshotChannelAtTime: (_c, ch) => (ch === "position" ? { posX: 0 } : { gain: 0 }),
    getDefaultExpandedChannels: () => ["position", "opacity"]
  };

  const moved = moveChannelKeyframeWithAdapter(customAdapter, fakeClip, "fkf_1", "opacity", 2400, 16);
  assert.ok(moved);
  assert.equal(moved.keyframes.length, 2);
  assert.deepEqual(moved.keyframes[0], { id: "fkf_1", timeMs: 1000, properties: { posX: 25 } });
  assert.deepEqual(moved.keyframes[1], {
    id: "fkf_split",
    timeMs: 2400,
    interpolation: "linear",
    properties: { gain: -6 }
  });

  (fakeClip as unknown as { keyframes: FutureKeyframe[] }).keyframes = moved.keyframes;
  const removed = removeChannelKeyframeWithAdapter(customAdapter, fakeClip, "fkf_split", "opacity");
  assert.ok(removed);
  assert.equal(removed.removedWholeKeyframe, true);
  assert.equal(removed.keyframes.length, 1);
  assert.deepEqual(removed.keyframes[0]!.properties, { posX: 25 });
});

test("locking parent track allows seeking camera keyframes while blocking channel and keyframe mutations until unlocked", () => {
  const { timeline } = setupStores();
  timeline.loadTimeline([createTrack("parent_track")]);
  const camClip = timeline.addCameraClip({
    trackId: "parent_track",
    startTime: 0,
    duration: 4000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0, fov: 40 }
  });
  assert.ok(camClip);
  const created = timeline.addClipKeyframe(camClip.id, {
    timeMs: 1000,
    properties: { camX: 200, fov: 65 }
  });
  assert.ok(created);

  const parentTrack = timeline.tracks[0]!;
  const subTrack = parentTrack.subTracks![0]!;
  assert.equal(subTrack.locked, false);

  parentTrack.locked = true;
  assert.equal(timeline.isTrackLocked(subTrack.id), true);

  // Seeking remains available when locked
  timeline.setCurrentTime(0);
  timeline.setSelectedClip(camClip.id);
  timeline.setSelectedKeyframe(BASE_KEYFRAME_ID);
  assert.equal(timeline.seekAdjacentChannelKeyframe(camClip.id, "scale", 1), true);
  assert.equal(timeline.currentTime, 1000);
  assert.equal(timeline.selectedKeyframeId, created.id);
  assert.equal(timeline.selectedKeyframeChannel, "scale");

  // Single-channel delete, keyframe time/property update, channel move, toggle, and add are all blocked
  assert.equal(timeline.removeChannelKeyframe(camClip.id, created.id, "scale"), false);
  timeline.updateClipKeyframe(camClip.id, created.id, { timeMs: 2000, properties: { camX: 300, fov: 70 } });
  assert.equal(timeline.moveChannelKeyframe(camClip.id, created.id, "scale", 2000), null);
  assert.equal(timeline.toggleChannelKeyframeAtTime(camClip.id, "position", 1500), null);
  assert.equal(timeline.addClipKeyframe(camClip.id, { timeMs: 2500, properties: { camX: 50 } }), null);

  const liveCamera = timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
  assert.equal(liveCamera.keyframes!.length, 1);
  assert.equal(liveCamera.keyframes![0]!.timeMs, 1000);
  assert.deepEqual(liveCamera.keyframes![0]!.properties, { camX: 200, fov: 65 });

  // Unlocking restores single-channel deletion (removes only fov, keeps camX)
  parentTrack.locked = false;
  assert.equal(timeline.removeChannelKeyframe(camClip.id, created.id, "scale"), true);
  assert.equal(liveCamera.keyframes!.length, 1);
  assert.deepEqual(liveCamera.keyframes![0]!.properties, { camX: 200 });
});

test("Issue #86: button and path support T (opacity) channel snapshots, toggle, move, delete, and BAS compilation", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const timeline = useTimelineStore();

  const btn: ButtonDanmu = { id: "btn_t", type: "button", text: "Button" };
  const shape: PathDanmu = { id: "path_t", type: "path", d: "M0 0 H50 V50 H0 Z", viewBox: "0 0 50 50" };
  assets.upsertAsset({ id: btn.id, type: "button", binId: null, danmu: btn });
  assets.upsertAsset({ id: shape.id, type: "path", binId: null, danmu: shape });

  const btnClip = createResourceClip("clip_btn_t", "track_b", { resourceId: btn.id });
  const pathClip = createResourceClip("clip_path_t", "track_p", { resourceId: shape.id });
  timeline.loadTimeline([createTrack("track_b", [btnClip]), createTrack("track_p", [pathClip])]);

  // Base snapshot for button/path without explicit opacity yields { opacity: 1 }
  assert.deepEqual(snapshotChannelPropertiesAtTime(btnClip, "opacity", 500, { resource: btn }), { opacity: 1 });
  assert.deepEqual(snapshotChannelPropertiesAtTime(pathClip, "opacity", 500, { resource: shape }), { opacity: 1 });

  // T channel expands on both button and path tracks
  assert.deepEqual(timeline.toggleTrackChannel("track_b", "opacity"), ["opacity"]);
  assert.deepEqual(timeline.toggleTrackChannel("track_p", "opacity"), ["opacity"]);

  // Add, modify, move, and compile opacity keyframes on both button and path
  timeline.setCurrentTime(1000);
  const addedBtn = timeline.toggleChannelKeyframeAtTime(btnClip.id, "opacity");
  const addedPath = timeline.toggleChannelKeyframeAtTime(pathClip.id, "opacity");
  assert.equal(addedBtn?.action, "added");
  assert.equal(addedPath?.action, "added");

  timeline.updateClipKeyframe(btnClip.id, addedBtn!.keyframe!.id, { properties: { opacity: 0.25 } });
  timeline.updateClipKeyframe(pathClip.id, addedPath!.keyframe!.id, { properties: { opacity: 0.4 } });

  const movedPathKf = timeline.moveChannelKeyframe(pathClip.id, addedPath!.keyframe!.id, "opacity", 2000);
  assert.ok(movedPathKf);
  assert.equal(timeline.seekAdjacentChannelKeyframe(pathClip.id, "opacity", -1), true);
  assert.equal(timeline.currentTime, 0);
  assert.equal(timeline.seekAdjacentChannelKeyframe(pathClip.id, "opacity", 1), true);
  assert.equal(timeline.currentTime, 2000);

  const bas = compileTimelineToBas(timeline.tracks, [btn, shape]);
  assert.match(bas, /set obj_clip_btn_t \{ alpha = 0\.25 \} 1s/);
  assert.match(bas, /set obj_clip_path_t \{ alpha = 0\.4 \} 2s/);
  const parsed = parseBas(bas);
  assert.equal(parsed.defs.length, 2);

  assert.equal(timeline.removeChannelKeyframe(btnClip.id, addedBtn!.keyframe!.id, "opacity"), true);
  assert.equal(getClipChannelKeyframes(timeline.tracks[0]!.clips[0]!, "opacity").length, 0);
});

test("Issue #103: repeatClipKeyframes supports Ping-Pong symmetric easing/steps, base keyframe start, and valid BAS compilation", () => {
  const inspectRepeat = (keyframeChannels as Record<string, any>).inspectRepeatClipKeyframes;
  const canRepeat = (keyframeChannels as Record<string, any>).canRepeatClipKeyframes;
  const repeatFn = (keyframeChannels as Record<string, any>).repeatClipKeyframes;
  assert.equal(typeof inspectRepeat, "function", "inspectRepeatClipKeyframes must exist");
  assert.equal(typeof canRepeat, "function", "canRepeatClipKeyframes must exist");
  assert.equal(typeof repeatFn, "function", "repeatClipKeyframes must exist");

  const danmu = createTextDanmu("t_pingpong", { x: "10%", y: "50%", opacity: 1 });

  // 0 non-base keyframes cannot repeat
  const emptyClip = createResourceClip("c_empty", "track_1", { resourceId: danmu.id, duration: 4000, keyframes: [] });
  assert.equal(canRepeat(emptyClip), false);

  // Single non-base keyframe uses BASE_KEYFRAME_ID (0ms) -> [0, 500], maxFillCount = floor((4000 - 500) / 500) = 7
  const singleKfClip = createResourceClip("c_single", "track_1", {
    resourceId: danmu.id,
    duration: 4000,
    keyframes: [
      { id: "kf_1", timeMs: 500, interpolation: "linear", easing: "ease-in", properties: { x: "80%" } }
    ]
  });
  const singleInfo = inspectRepeat(singleKfClip, { channel: "position" });
  assert.equal(singleInfo.canRepeat, true);
  assert.equal(singleInfo.tStart, 0);
  assert.equal(singleInfo.tEnd, 500);
  assert.equal(singleInfo.cycleDuration, 500);
  assert.equal(singleInfo.maxFillCount, 7);

  // Multi-point ping-pong with cubic-bezier and steps(4, end)
  const clip = createResourceClip("c_pp", "track_1", {
    resourceId: danmu.id,
    duration: 5000,
    keyframes: [
      { id: "kf_0", timeMs: 0, interpolation: "linear", properties: { x: "10%", opacity: 1 } },
      {
        id: "kf_1",
        timeMs: 400,
        interpolation: "linear",
        easing: "ease-in",
        properties: { x: "45%", opacity: 0.6 }
      },
      {
        id: "kf_2",
        timeMs: 1000,
        interpolation: "linear",
        easing: "steps(4, end)",
        properties: { x: "90%", opacity: 0.2 }
      }
    ]
  });

  // count = 2 -> 1st repeat (1000..2000 reverse), 2nd repeat (2000..3000 forward)
  const res = repeatFn(clip, {
    mode: "ping-pong",
    count: 2,
    resource: danmu,
    toleranceMs: 15
  });
  assert.equal(res.ok, true);
  assert.equal(res.appliedCount, 2);
  assert.equal(res.keyframes.length, 7);

  const repeatedClip: TimelineResourceClip = { ...clip, keyframes: res.keyframes };
  // Check backward cycle [1000..2000]: 1600ms (x=45%, opacity=0.6, steps(4, start)), 2000ms (x=10%, opacity=1, ease-out)
  const kf1600 = repeatedClip.keyframes!.find((kf) => kf.timeMs === 1600)!;
  const kf2000 = repeatedClip.keyframes!.find((kf) => kf.timeMs === 2000)!;
  assert.ok(kf1600);
  assert.ok(kf2000);
  assert.equal(kf1600.easing, "steps(4, start)");
  assert.equal(kf2000.easing, "ease-out");
  assert.deepEqual(kf2000.properties, { x: "10%", opacity: 1 });

  // Check forward cycle [2000..3000]: 2400ms (ease-in), 3000ms (steps(4, end))
  const kf2400 = repeatedClip.keyframes!.find((kf) => kf.timeMs === 2400)!;
  const kf3000 = repeatedClip.keyframes!.find((kf) => kf.timeMs === 3000)!;
  assert.equal(kf2400.easing, "ease-in");
  assert.equal(kf3000.easing, "steps(4, end)");

  // Exact mirror evaluation between [0, 1000] and [1000, 2000] and identical forward cycle [2000, 3000]
  // (avoiding exact step-jump discontinuity boundary at dt=850 where right-continuous limits differ)
  for (const dt of [100, 250, 400, 625, 800]) {
    const fwd0 = getEffectiveDanmuAtTime(danmu, repeatedClip, dt);
    const rev1 = getEffectiveDanmuAtTime(danmu, repeatedClip, 2000 - dt);
    const fwd2 = getEffectiveDanmuAtTime(danmu, repeatedClip, 2000 + dt);
    assert.ok(Math.abs(Number.parseFloat(String(fwd0.x)) - Number.parseFloat(String(rev1.x))) < 1e-3);
    assert.ok(Math.abs(Number.parseFloat(String(fwd0.x)) - Number.parseFloat(String(fwd2.x))) < 1e-3);
    assert.ok(Math.abs((fwd0.opacity ?? 0) - (rev1.opacity ?? 0)) < 1e-3);
    assert.ok(Math.abs((fwd0.opacity ?? 0) - (fwd2.opacity ?? 0)) < 1e-3);
  }

  // Real public/bas.js parseBas validation
  const bas = compileTimelineToBas([createTrack("track_1", [repeatedClip])], [danmu]);
  assert.doesNotThrow(() => parseBas(bas));
});

test("Issue #103: repeatClipKeyframes Loop mode inserts 0.1ms step reset for mismatched endpoints, omits reset when matched, and respects fillToEnd", () => {
  const repeatFn = (keyframeChannels as Record<string, any>).repeatClipKeyframes;
  const inspectRepeat = (keyframeChannels as Record<string, any>).inspectRepeatClipKeyframes;
  assert.equal(typeof repeatFn, "function");
  assert.equal(typeof inspectRepeat, "function");

  const danmu = createTextDanmu("t_loop", { rotateZ: 0, x: "20%" });

  // Mismatched endpoints: base(0ms, rotateZ=0) -> kf_1(1000ms, rotateZ=360) on 3500ms clip -> fillToEnd = 2 cycles
  const spinClip = createResourceClip("c_spin", "track_1", {
    resourceId: danmu.id,
    duration: 3500,
    keyframes: [{ id: "kf_spin", timeMs: 1000, interpolation: "linear", properties: { rotateZ: 360 } }]
  });

  const spinRes = repeatFn(spinClip, {
    mode: "loop",
    fillToEnd: true,
    resource: danmu,
    toleranceMs: 15
  });
  assert.equal(spinRes.ok, true);
  assert.equal(spinRes.appliedCount, 2);
  const spunClip: TimelineResourceClip = { ...spinClip, keyframes: spinRes.keyframes };
  assert.deepEqual(
    spunClip.keyframes!.map((kf) => ({
      timeMs: kf.timeMs,
      interpolation: kf.interpolation,
      rotateZ: kf.properties.rotateZ
    })),
    [
      { timeMs: 1000, interpolation: "linear", rotateZ: 360 },
      { timeMs: 1000.1, interpolation: "step", rotateZ: 0 },
      { timeMs: 2000, interpolation: "linear", rotateZ: 360 },
      { timeMs: 2000.1, interpolation: "step", rotateZ: 0 },
      { timeMs: 3000, interpolation: "linear", rotateZ: 360 }
    ]
  );

  // Verify 0.1ms reset snaps back to 0 without drift and passes real parseBas
  assert.equal(getEffectiveDanmuAtTime(danmu, spunClip, 1000).rotateZ, 360);
  assert.equal(getEffectiveDanmuAtTime(danmu, spunClip, 1000.1).rotateZ, 0);
  assert.equal(getEffectiveDanmuAtTime(danmu, spunClip, 2000).rotateZ, 360);
  const bas = compileTimelineToBas([createTrack("track_1", [spunClip])], [danmu]);
  assert.doesNotThrow(() => parseBas(bas));

  // Matched endpoints: 0ms(x=20%) -> 500ms(x=80%) -> 1000ms(x=20%) -> NO 0.1ms step reset frames!
  const matchedClip = createResourceClip("c_matched", "track_1", {
    resourceId: danmu.id,
    duration: 3000,
    keyframes: [
      { id: "kf_a", timeMs: 0, interpolation: "linear", properties: { x: "20%" } },
      { id: "kf_b", timeMs: 500, interpolation: "linear", easing: "ease-out", properties: { x: "80%" } },
      { id: "kf_c", timeMs: 1000, interpolation: "linear", easing: "ease-in", properties: { x: "20%" } }
    ]
  });
  const matchedRes = repeatFn(matchedClip, { mode: "loop", fillToEnd: true, resource: danmu, toleranceMs: 15 });
  assert.equal(matchedRes.ok, true);
  assert.equal(matchedRes.appliedCount, 2);
  assert.deepEqual(
    matchedRes.keyframes.map((kf: any) => kf.timeMs),
    [0, 500, 1000, 1500, 2000, 2500, 3000]
  );
  assert.equal(matchedRes.keyframes.some((kf: any) => kf.interpolation === "step"), false);

  // Insufficient remaining duration for fillToEnd
  const shortClip = createResourceClip("c_short", "track_1", {
    resourceId: danmu.id,
    duration: 1999.9,
    keyframes: [{ id: "kf_s", timeMs: 1000, interpolation: "linear", properties: { rotateZ: 360 } }]
  });
  assert.equal(inspectRepeat(shortClip).maxFillCount, 0);
  const shortRes = repeatFn(shortClip, { mode: "loop", fillToEnd: true, resource: danmu, toleranceMs: 15 });
  assert.deepEqual(shortRes, { ok: false, reason: "insufficient-remaining-duration" });
});

test("Issue #103: repeatClipKeyframes preserves unselected linear channels and aborts atomically on easing conflict", () => {
  const repeatFn = (keyframeChannels as Record<string, any>).repeatClipKeyframes;
  assert.equal(typeof repeatFn, "function");
  const danmu = createTextDanmu("t_shared", { x: "10%", opacity: 1 });

  // Unselected linear opacity fade over [0, 3000ms]; repeating linear position [0..500ms] preserves opacity interpolation
  const linearSharedClip = createResourceClip("c_lin_shared", "track_1", {
    resourceId: danmu.id,
    duration: 3000,
    keyframes: [
      { id: "kf_p1", timeMs: 500, interpolation: "linear", properties: { x: "60%" } },
      { id: "kf_op", timeMs: 3000, interpolation: "linear", properties: { opacity: 0 } }
    ]
  });
  const sampleTimes = [0, 500, 1000, 1500, 2000, 3000];
  const beforeOpacities = sampleTimes.map((t) => getEffectiveDanmuAtTime(danmu, linearSharedClip, t).opacity ?? 0);
  const okRes = repeatFn(linearSharedClip, {
    mode: "ping-pong",
    count: 2,
    channel: "position",
    resource: danmu,
    toleranceMs: 15
  });
  assert.equal(okRes.ok, true);
  const updatedClip: TimelineResourceClip = { ...linearSharedClip, keyframes: okRes.keyframes };
  const afterOpacities = sampleTimes.map((t) => getEffectiveDanmuAtTime(danmu, updatedClip, t).opacity ?? 0);
  for (let i = 0; i < sampleTimes.length; i += 1) {
    assert.ok(
      Math.abs(afterOpacities[i]! - beforeOpacities[i]!) < 1e-4,
      `opacity drifted at ${sampleTimes[i]}: ${afterOpacities[i]} vs ${beforeOpacities[i]}`
    );
  }

  // Unselected eased opacity [0, 3000ms] conflicts with repeating position -> atomic abort
  const easedSharedClip = createResourceClip("c_ease_shared", "track_1", {
    resourceId: danmu.id,
    duration: 3000,
    keyframes: [
      { id: "kf_p1", timeMs: 500, interpolation: "linear", properties: { x: "60%" } },
      { id: "kf_op", timeMs: 3000, interpolation: "linear", easing: "ease-in", properties: { opacity: 0 } }
    ]
  });
  const beforeJson = JSON.stringify(easedSharedClip.keyframes);
  const conflictRes = repeatFn(easedSharedClip, {
    mode: "ping-pong",
    count: 2,
    channel: "position",
    resource: danmu,
    toleranceMs: 15
  });
  assert.deepEqual(conflictRes, { ok: false, reason: "easing-conflict" });
  assert.equal(JSON.stringify(easedSharedClip.keyframes), beforeJson);
});

test("Issue #103: store repeatKeyframesWithDetail works on 3D camera clips, enforces parent lock, compiles BAS, and undoes in one step", async () => {
  const { createRenderer, defineComponent, h, nextTick, ref } = await import("vue");
  const { useProjectHistory } = await import("../src/composables/useProjectHistory");
  const { i18n } = await import("../src/i18n");

  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  (globalThis as { window?: unknown }).window = {
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      listeners.get(type)?.delete(cb);
    }
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32" } });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });

  const { timeline, danmu } = setupStores();
  const resClip = createResourceClip("clip_3d", "parent_track", {
    threeD: true,
    z: 20,
    duration: 4000
  });
  timeline.loadTimeline([createTrack("parent_track", [resClip])]);
  const camClip = timeline.addCameraClip({
    trackId: "parent_track",
    startTime: 0,
    duration: 4000,
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 0, fov: 55 }
  })!;
  timeline.addClipKeyframe(camClip.id, { timeMs: 1000, properties: { camX: 30, fov: 45 } });

  const isHydrating = ref(true);
  const noop = () => {};
  const { createApp } = createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp: noop,
    insert: noop,
    remove: noop,
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText: noop,
    setElementText: noop,
    parentNode: () => null,
    nextSibling: () => null
  });
  const app = createApp(
    defineComponent({
      setup() {
        useProjectHistory(isHydrating, "proj_repeat");
        return () => h("root");
      }
    })
  );
  app.use(i18n);
  app.mount({});

  const storeAny = timeline as Record<string, any>;
  try {
    isHydrating.value = false;
    await nextTick();
    await nextTick();

    assert.equal(typeof storeAny.canRepeatKeyframes, "function", "timeline.canRepeatKeyframes must exist");
    assert.equal(typeof storeAny.repeatKeyframesWithDetail, "function", "timeline.repeatKeyframesWithDetail must exist");

    // Parent track lock blocks camera repeat
    timeline.tracks[0]!.locked = true;
    assert.equal(storeAny.canRepeatKeyframes(camClip.id), false);
    assert.deepEqual(storeAny.repeatKeyframesWithDetail({ clipId: camClip.id, mode: "ping-pong", count: 2 }), {
      repeated: false,
      conflict: false
    });
    timeline.tracks[0]!.locked = false;

    assert.equal(storeAny.canRepeatKeyframes(camClip.id), true);
    const repeatRes = storeAny.repeatKeyframesWithDetail({
      clipId: camClip.id,
      mode: "ping-pong",
      fillToEnd: true
    });
    assert.equal(repeatRes.repeated, true);
    assert.equal(repeatRes.conflict, false);
    assert.equal(repeatRes.appliedCount, 3);
    await nextTick();
    await nextTick();

    const liveCamera = timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
    assert.equal(liveCamera.keyframes!.length, 4);
    assert.deepEqual(
      liveCamera.keyframes!.map((kf) => ({ timeMs: kf.timeMs, camX: kf.properties.camX, fov: kf.properties.fov })),
      [
        { timeMs: 1000, camX: 30, fov: 45 },
        { timeMs: 2000, camX: 0, fov: 55 },
        { timeMs: 3000, camX: 30, fov: 45 },
        { timeMs: 4000, camX: 0, fov: 55 }
      ]
    );
    assert.equal(getEffectiveCameraTransformAtTime(liveCamera, 1500).camX, 15);
    assert.equal(getEffectiveCameraTransformAtTime(liveCamera, 2500).camX, 15);

    const bas = compileTimelineToBas(timeline.rootTracks, [danmu]);
    assert.doesNotThrow(() => parseBas(bas));

    // Single-step Ctrl+Z undo restores original 1-keyframe camera clip
    for (const cb of [...(listeners.get("keydown") ?? [])]) {
      cb({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: noop
      });
    }
    await nextTick();
    await nextTick();
    const afterUndoCamera = timeline.tracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
    assert.equal(afterUndoCamera.keyframes!.length, 1);
    assert.equal(afterUndoCamera.keyframes![0]!.timeMs, 1000);
  } finally {
    app.unmount();
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    if (prevHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHTMLElement });
  }
});

test("Issue #103: repeatClipKeyframes includes baseTimeMs for UI-authored multi-point cycles, overwrites selected channels in target range while preserving unselected/later frames, and emits 0.0001s BAS resets", () => {
  const danmu = createTextDanmu("t_real_ui", { x: "20%", opacity: 1, content: "A" });

  // 1. UI-authored 2-keyframe bounce (base@0ms x=20% -> kf_b@500ms x=80% -> kf_c@1000ms x=20%, no non-base keyframe at 0ms)
  const uiBounceClip = createResourceClip("c_ui_bounce", "track_1", {
    resourceId: danmu.id,
    duration: 3000,
    keyframes: [
      { id: "kf_b", timeMs: 500, interpolation: "linear", easing: "ease-out", properties: { x: "80%" } },
      { id: "kf_c", timeMs: 1000, interpolation: "linear", easing: "ease-in", properties: { x: "20%" } }
    ]
  });
  const bounceInfo = keyframeChannels.inspectRepeatClipKeyframes(uiBounceClip, { channel: "position" });
  assert.equal(bounceInfo.canRepeat, true);
  assert.equal(bounceInfo.tStart, 0);
  assert.equal(bounceInfo.tEnd, 1000);
  assert.equal(bounceInfo.cycleDuration, 1000);
  assert.equal(bounceInfo.maxFillCount, 2);

  const bounceLoop = keyframeChannels.repeatClipKeyframes(uiBounceClip, {
    mode: "loop",
    fillToEnd: true,
    channel: "position",
    resource: danmu
  });
  assert.equal(bounceLoop.ok, true);
  assert.deepEqual(
    bounceLoop.keyframes.map((kf) => ({ timeMs: kf.timeMs, x: kf.properties.x, easing: kf.easing })),
    [
      { timeMs: 500, x: "80%", easing: "ease-out" },
      { timeMs: 1000, x: "20%", easing: "ease-in" },
      { timeMs: 1500, x: "80%", easing: "ease-out" },
      { timeMs: 2000, x: "20%", easing: "ease-in" },
      { timeMs: 2500, x: "80%", easing: "ease-out" },
      { timeMs: 3000, x: "20%", easing: "ease-in" }
    ]
  );

  // Explicit sub-selection [kf_b@500ms, kf_c@1000ms] still repeats only [500, 1000] without base@0ms
  const subInfo = keyframeChannels.inspectRepeatClipKeyframes(uiBounceClip, {
    entries: [
      { keyframeId: "kf_b", channel: "position" },
      { keyframeId: "kf_c", channel: "position" }
    ]
  });
  assert.equal(subInfo.tStart, 500);
  assert.equal(subInfo.cycleDuration, 500);

  // 2. Overwriting existing selected-channel keyframes inside (tEnd, repeatEndTimeMs] while preserving unselected channels and frames > repeatEndTimeMs
  const overwriteClip = createResourceClip("c_overwrite", "track_1", {
    resourceId: danmu.id,
    duration: 4000,
    keyframes: [
      { id: "kf_0", timeMs: 100, interpolation: "linear", properties: { x: "10%" } },
      { id: "kf_1", timeMs: 500, interpolation: "linear", easing: "ease-out", properties: { x: "80%" } },
      { id: "kf_stale_eased", timeMs: 800, interpolation: "linear", easing: "ease-in", properties: { x: "99%" } },
      { id: "kf_mixed_mid", timeMs: 1100, interpolation: "linear", properties: { x: "95%", opacity: 0.5 } },
      { id: "kf_after", timeMs: 2500, interpolation: "linear", properties: { x: "40%" } }
    ]
  });
  // First verify non-linear repeat overwrites stale selected-channel keyframe when no unselected transition conflicts
  const overwriteEasedOnly = createResourceClip("c_overwrite_eased", "track_1", {
    resourceId: danmu.id,
    duration: 4000,
    keyframes: [
      { id: "kf_0", timeMs: 100, interpolation: "linear", properties: { x: "10%" } },
      { id: "kf_1", timeMs: 500, interpolation: "linear", easing: "ease-out", properties: { x: "80%" } },
      { id: "kf_stale_eased", timeMs: 800, interpolation: "linear", easing: "ease-in", properties: { x: "99%" } },
      { id: "kf_after", timeMs: 2500, interpolation: "linear", properties: { x: "40%" } }
    ]
  });
  const owEasedRes = keyframeChannels.repeatClipKeyframes(overwriteEasedOnly, {
    mode: "ping-pong",
    count: 2,
    entries: [
      { keyframeId: "kf_0", channel: "position" },
      { keyframeId: "kf_1", channel: "position" }
    ],
    resource: danmu
  });
  assert.equal(owEasedRes.ok, true);
  assert.deepEqual(
    owEasedRes.keyframes.map((kf) => ({ timeMs: kf.timeMs, x: kf.properties.x, easing: kf.easing })),
    [
      { timeMs: 100, x: "10%", easing: undefined },
      { timeMs: 500, x: "80%", easing: "ease-out" },
      { timeMs: 900, x: "10%", easing: "ease-in" },
      { timeMs: 1300, x: "80%", easing: "ease-out" },
      { timeMs: 2500, x: "40%", easing: undefined }
    ]
  );

  // Linear repeat overwrites x on kf_first_seg@700 & kf_mixed_mid@1100 while preserving unselected opacity
  const linearMixedClip: TimelineResourceClip = {
    ...overwriteClip,
    keyframes: [
      { id: "kf_0", timeMs: 100, interpolation: "linear", properties: { x: "10%" } },
      { id: "kf_1", timeMs: 500, interpolation: "linear", properties: { x: "90%" } },
      { id: "kf_first_seg", timeMs: 700, interpolation: "linear", properties: { x: "98%", opacity: 0.8 } },
      { id: "kf_mixed_mid", timeMs: 1100, interpolation: "linear", properties: { x: "95%", opacity: 0.5 } },
      { id: "kf_after", timeMs: 2500, interpolation: "linear", properties: { x: "40%" } }
    ]
  };
  const owMixedRes = keyframeChannels.repeatClipKeyframes(linearMixedClip, {
    mode: "ping-pong",
    count: 2,
    entries: [
      { keyframeId: "kf_0", channel: "position" },
      { keyframeId: "kf_1", channel: "position" }
    ],
    resource: danmu
  });
  assert.equal(owMixedRes.ok, true);
  const updatedLinearMixed: TimelineResourceClip = { ...linearMixedClip, keyframes: owMixedRes.keyframes };
  // At 700ms (halfway through 500ms:90% -> 900ms:10%) and 1100ms (halfway through 900ms:10% -> 1300ms:90%), x is 50%!
  const firstSegEval = getEffectiveDanmuAtTime(danmu, updatedLinearMixed, 700);
  assert.equal(firstSegEval.x, "50%");
  assert.equal(firstSegEval.opacity, 0.8);
  const midEval = getEffectiveDanmuAtTime(danmu, updatedLinearMixed, 1100);
  assert.equal(midEval.x, "50%");
  assert.equal(midEval.opacity, 0.5);

  // 3. +0.1ms step reset compiles to exact 0.0001s (never 0s) even with instant content & short cycle, and ping-pong reverses overshoot bezier / jump-none / jump-both / step
  const shortInstantClip = createResourceClip("c_short_instant", "track_1", {
    resourceId: danmu.id,
    duration: 500,
    keyframes: [
      { id: "kf_short", timeMs: 100, interpolation: "linear", properties: { x: "70%", content: "B" } }
    ]
  });
  const shortLoop = keyframeChannels.repeatClipKeyframes(shortInstantClip, {
    mode: "loop",
    count: 2,
    resource: danmu
  });
  assert.equal(shortLoop.ok, true);
  const basShort = compileTimelineToBas(
    [createTrack("track_1", [{ ...shortInstantClip, keyframes: shortLoop.keyframes }])],
    [danmu]
  );
  assert.match(basShort, /\b0\.0001s\b/, "0.1ms step reset wait must format as 0.0001s without zero-rounding");
  assert.doesNotThrow(() => parseBas(basShort));

  const exoticPingPongClip = createResourceClip("c_exotic_pp", "track_1", {
    resourceId: danmu.id,
    duration: 3000,
    keyframes: [
      {
        id: "kf_bez",
        timeMs: 300,
        interpolation: "linear",
        easing: "cubic-bezier(0.2, -0.3, 0.7, 1.4)",
        properties: { x: "40%" }
      },
      {
        id: "kf_jnone",
        timeMs: 600,
        interpolation: "linear",
        easing: "steps(3, jump-none)",
        properties: { x: "60%" }
      },
      {
        id: "kf_jboth",
        timeMs: 800,
        interpolation: "linear",
        easing: "steps(3, jump-both)",
        properties: { x: "80%" }
      },
      {
        id: "kf_step",
        timeMs: 1000,
        interpolation: "step",
        properties: { x: "90%" }
      }
    ]
  });
  const exoticRes = keyframeChannels.repeatClipKeyframes(exoticPingPongClip, {
    mode: "ping-pong",
    count: 1,
    resource: danmu
  });
  assert.equal(exoticRes.ok, true);
  const exoticClip: TimelineResourceClip = { ...exoticPingPongClip, keyframes: exoticRes.keyframes };
  // Verify exact reversed easing strings and step segment ownership
  assert.deepEqual(
    exoticClip.keyframes!.slice(4).map((kf) => ({
      timeMs: kf.timeMs,
      interpolation: kf.interpolation,
      easing: kf.easing,
      x: kf.properties.x
    })),
    [
      { timeMs: 1200, interpolation: "step", easing: undefined, x: "80%" },
      { timeMs: 1400, interpolation: "linear", easing: "steps(3, jump-both)", x: "60%" },
      { timeMs: 1700, interpolation: "linear", easing: "steps(3, jump-none)", x: "40%" },
      { timeMs: 2000, interpolation: "linear", easing: "cubic-bezier(0.3, -0.4, 0.8, 1.3)", x: "20%" }
    ]
  );
  // Exact mirror symmetry on overshoot cubic-bezier, steps(3, jump-none), and steps(3, jump-both)
  for (const dt of [50, 150, 350, 650]) {
    const fwd = Number.parseFloat(String(getEffectiveDanmuAtTime(danmu, exoticClip, dt).x));
    const rev = Number.parseFloat(String(getEffectiveDanmuAtTime(danmu, exoticClip, 2000 - dt).x));
    assert.ok(Math.abs(fwd - rev) < 1e-3, `exotic ping-pong mismatch at dt=${dt}: ${fwd} vs ${rev}`);
  }
  // Reversed step segment [1000, 1200] holds 90% until 1200ms then jumps to 80% (matching reverseClipKeyframes)
  assert.equal(getEffectiveDanmuAtTime(danmu, exoticClip, 1100).x, "90%");
  assert.equal(getEffectiveDanmuAtTime(danmu, exoticClip, 1200).x, "80%");
  assert.doesNotThrow(() => parseBas(compileTimelineToBas([createTrack("track_1", [exoticClip])], [danmu])));
});
