import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { ButtonDanmu, PathDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { compileTimelineToBas } from "../src/core/compiler";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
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
