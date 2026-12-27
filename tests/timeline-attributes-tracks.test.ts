import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import {
  duplicateTrackInList,
  hasSoloDanmuTrack,
  insertTrackRelativeInList,
  isDanmuTrackEffectivelyVisible
} from "../src/core/timelineTracks";
import { flattenTimelineClips } from "../src/core/timelineGroups";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const makeClip = (id: string, trackId: string, resourceId = "text"): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId,
  trackId,
  startTime: 0,
  duration: 1000,
  keyframes: []
});

const makeTrack = (id: string, clips: TimelineResourceClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  clips,
  visible: true,
  locked: false,
  ...extra
});

test("visual solo only exposes danmu tracks and leaves audio independent", () => {
  const a = makeTrack("a", [makeClip("a1", "a")], { solo: true });
  const b = makeTrack("b", [makeClip("b1", "b")]);
  const audio = makeTrack("audio", [], { type: "audio", solo: true });
  assert.equal(hasSoloDanmuTrack([a, b, audio]), true);
  assert.equal(isDanmuTrackEffectivelyVisible([a, b, audio], a), true);
  assert.equal(isDanmuTrackEffectivelyVisible([a, b, audio], b), false);
  assert.equal(isDanmuTrackEffectivelyVisible([a, b, audio], audio), true);
  assert.deepEqual(flattenTimelineClips([a, b, audio]).map((clip) => clip.id), ["a1"]);
  b.visible = false;
  assert.equal(isDanmuTrackEffectivelyVisible([a, b, audio], b), false);
});

test("timeline store supports exclusive visual solo and whole-track selection", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    makeTrack("a", [makeClip("a1", "a")], { type: "danmu" }),
    makeTrack("b", [makeClip("b1", "b")], { type: "danmu" }),
    makeTrack("audio", [], { type: "audio" })
  ]);
  timeline.toggleTrackSolo("a");
  timeline.toggleTrackSolo("b", { exclusive: true });
  assert.equal(timeline.tracks[0]!.solo, undefined);
  assert.equal(timeline.tracks[1]!.solo, true);
  timeline.toggleTrackSolo("b", { exclusive: true });
  assert.equal(timeline.tracks[1]!.solo, undefined);
  assert.equal(timeline.selectTrackClips("a"), 1);
  assert.deepEqual(timeline.selectedClipIds, ["a1"]);
});

test("duplicateTrackInList remaps clip, camera and nested track ids", () => {
  const parent = makeTrack("parent", [makeClip("host", "parent")], {
    subTracks: [{ id: "cam", kind: "camera", name: "cam", type: "danmu", clips: [], visible: true, locked: false }]
  });
  parent.subTracks![0]!.clips.push({
    kind: "camera",
    id: "camera",
    trackId: "cam",
    startTime: 0,
    duration: 1000,
    targetClipIds: ["host"],
    inheritedTargets: { trackId: "parent", clipIds: ["host"] },
    camera: { camX: 0 }
  });
  const copy = duplicateTrackInList([parent], "parent", (name) => `${name} Copy`)!;
  assert.notEqual(copy.id, parent.id);
  assert.equal(copy.name, "parent Copy");
  assert.notEqual(copy.clips[0]!.id, "host");
  const camera = copy.subTracks![0]!.clips[0]!;
  assert.equal(camera.kind, "camera");
  if (camera.kind === "camera") {
    assert.equal(camera.targetClipIds![0], copy.clips[0]!.id);
    assert.equal(camera.inheritedTargets!.trackId, copy.id);
    assert.equal(camera.inheritedTargets!.clipIds[0], copy.clips[0]!.id);
  }
  assert.equal(parent.clips[0]!.id, "host");
});

test("insertTrackRelativeInList inserts above and below without touching source tracks", () => {
  const tracks = [makeTrack("a"), makeTrack("b")];
  assert.equal(insertTrackRelativeInList(tracks, "b", "above", makeTrack("x")), true);
  assert.deepEqual(tracks.map((track) => track.id), ["a", "x", "b"]);
  assert.equal(insertTrackRelativeInList(tracks, "b", "below", makeTrack("y")), true);
  assert.deepEqual(tracks.map((track) => track.id), ["a", "x", "b", "y"]);
});

test("attribute clipboard keeps identity fields while applying style, keyframes and effects", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "source", x: "10%", fontSize: 32 } });
  assets.upsertAsset({ id: "target", type: "text", binId: null, danmu: { id: "target", type: "text", content: "keep", x: "0%", fontSize: 12 } });
  assets.upsertAsset({ id: "button-target", type: "button", binId: null, danmu: { id: "button-target", type: "button", text: "keep", x: "0%", y: "0%" } });
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    makeTrack("a", [{ ...makeClip("sourceClip", "a", "text"), overrides: { fontSize: 48, color: 0xff0000 }, keyframes: [{ id: "kf", timeMs: 300, properties: { x: "20%", content: "do not copy" } }] }]),
    makeTrack("b", [makeClip("targetClip", "b", "target")]),
    makeTrack("c", [makeClip("buttonTarget", "c", "button-target")]),
    makeTrack("d", [makeClip("lockedTarget", "d", "target")], { locked: true })
  ]);
  assert.equal(timeline.copyClipAttributes("sourceClip"), true);
  timeline.setSelectedClips(["targetClip"]);
  const result = timeline.pasteClipAttributes(["targetClip", "buttonTarget", "lockedTarget"], { transform: true, style: true, keyframes: true, effects: false });
  assert.equal(result.updated, 2);
  assert.equal(result.locked, 1);
  const target = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
  assert.equal(target.overrides?.content, undefined);
  assert.equal(target.overrides?.fontSize, 48);
  assert.equal(target.keyframes?.[0]?.properties.content, undefined);
  assert.equal(target.keyframes?.[0]?.properties.x, "20%");
  const buttonTarget = timeline.tracks[2]!.clips[0] as TimelineResourceClip;
  assert.equal(buttonTarget.keyframes?.[0]?.properties.x, "20%");
  assert.equal(buttonTarget.keyframes?.[0]?.properties.content, undefined);
});
