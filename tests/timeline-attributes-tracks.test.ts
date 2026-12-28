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
import { GLOBAL_COMMANDS, MENU_REGISTRY } from "../src/config/menus";
import colorHighlightPlugin from "../src/effects/plugins/color-highlight";
import { findEffectTimingConflict } from "../src/core/compiler";

const makeClip = (
  id: string,
  trackId: string,
  resourceId = "text",
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId,
  trackId,
  startTime: 0,
  duration: 1000,
  keyframes: [],
  ...extra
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

test("selectTrackClips on a camera sub-track selects only that sub-track", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const parentClip = makeClip("parent_clip", "parent");
  const siblingClip = { ...makeClip("sibling_clip", "sibling"), kind: "camera" as const };
  const selectedClip = { ...makeClip("selected_clip", "selected"), kind: "camera" as const };
  timeline.loadTimeline([
    makeTrack("parent", [parentClip], {
      subTracks: [
        { id: "sibling", kind: "camera", name: "sibling", type: "danmu", clips: [siblingClip], visible: true, locked: false },
        { id: "selected", kind: "camera", name: "selected", type: "danmu", clips: [selectedClip], visible: true, locked: false }
      ]
    })
  ]);

  assert.equal(timeline.selectTrackClips("selected"), 1);
  assert.deepEqual(timeline.selectedClipIds, ["selected_clip"]);
});

test("track.clearSolo clears only the visual or audio solo domain", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    makeTrack("visual", [makeClip("visual_clip", "visual")], { solo: true }),
    makeTrack("audio", [], { type: "audio", solo: true }),
    makeTrack("visual_2", [makeClip("visual_clip_2", "visual_2")], { solo: true })
  ]);

  GLOBAL_COMMANDS["track.clearSolo"]!({ id: "audio" });
  assert.equal(timeline.tracks.find((track) => track.id === "audio")!.solo, undefined);
  assert.equal(timeline.tracks.find((track) => track.id === "visual")!.solo, true);
  assert.equal(timeline.tracks.find((track) => track.id === "visual_2")!.solo, true);

  GLOBAL_COMMANDS["track.clearSolo"]!({ id: "visual" });
  assert.equal(timeline.tracks.find((track) => track.id === "visual")!.solo, undefined);
  assert.equal(timeline.tracks.find((track) => track.id === "visual_2")!.solo, undefined);
});

test("empty track disables selectClips menu item", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.loadTimeline([makeTrack("empty"), makeTrack("filled", [makeClip("filled_clip", "filled")])]);
  const item = MENU_REGISTRY["track-header"]!.items.find((entry) => entry.id === "selectClips")!;
  assert.equal(typeof item.disabled, "function");
  assert.equal(item.disabled!({ id: "empty" }), true);
  assert.equal(item.disabled!({ id: "filled" }), false);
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

test("attribute style paste leaves baseKeyframeTimeMs unchanged, while keyframe paste copies it", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "source", type: "text", binId: null, danmu: { id: "source", type: "text", content: "source", color: 0xffffff } });
  assets.upsertAsset({ id: "target", type: "text", binId: null, danmu: { id: "target", type: "text", content: "target", color: 0xffffff } });
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    makeTrack("source_track", [
      { ...makeClip("source_clip", "source_track", "source"), baseKeyframeTimeMs: 900, overrides: { fontSize: 42 }, keyframes: [{ id: "source_kf", timeMs: 400, properties: { x: "25%" } }] }
    ]),
    makeTrack("target_track", [
      { ...makeClip("target_clip", "target_track", "target"), baseKeyframeTimeMs: 100, overrides: { fontSize: 12 }, keyframes: [] }
    ])
  ]);

  assert.equal(timeline.copyClipAttributes("source_clip"), true);
  assert.deepEqual(timeline.pasteClipAttributes(["target_clip"], { style: true, transform: false, keyframes: false, effects: false }), {
    updated: 1,
    locked: 0,
    skipped: 0
  });
  const target = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
  assert.equal(target.baseKeyframeTimeMs, 100);
  assert.equal(target.overrides?.fontSize, 42);

  assert.deepEqual(timeline.pasteClipAttributes(["target_clip"], { style: false, transform: false, keyframes: true, effects: false }), {
    updated: 1,
    locked: 0,
    skipped: 0
  });
  assert.equal(target.baseKeyframeTimeMs, 900);
  assert.equal(target.keyframes?.[0]?.properties.x, "25%");
});

test("attribute effect paste skips a host color keyframe conflict", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "source", type: "text", binId: null, danmu: { id: "source", type: "text", content: "source", color: 0xffffff } });
  assets.upsertAsset({ id: "target", type: "text", binId: null, danmu: { id: "target", type: "text", content: "target", color: 0xffffff } });
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    makeTrack("source_track", [makeClip("source_clip", "source_track", "source", { duration: 1000 })]),
    makeTrack("target_track", [
      makeClip("target_clip", "target_track", "target", {
        duration: 2000,
        keyframes: [{ id: "color_kf", timeMs: 500, properties: { color: 0x00ff00 } }]
      })
    ])
  ]);
  assert.equal(timeline.attachEffect("source_clip", colorHighlightPlugin) !== null, true);
  assert.equal(timeline.copyClipAttributes("source_clip"), true);
  const payload = timeline.clipboardAttributes!;
  assert.equal(
    findEffectTimingConflict(
      { ...(timeline.tracks[1]!.clips[0] as TimelineResourceClip), effects: payload.effects },
      useAssetsStore().assets.find((item) => item.id === "target")!.danmu
    ),
    "color"
  );

  const result = timeline.pasteClipAttributes(["target_clip"], { effects: true, transform: false, style: false, keyframes: false });
  assert.equal(result.updated, 0);
  assert.equal(result.skipped, 1);
  assert.equal((timeline.tracks[1]!.clips[0] as TimelineResourceClip).effects, undefined);
});
