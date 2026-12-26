import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { flattenTimelineClips } from "../src/core/timelineGroups";
import { compileTimelineToBas } from "../src/core/compiler";
import { normalizeProjectData } from "../src/core/projectSchema";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { MENU_REGISTRY } from "../src/config/menus";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const makeClip = (id: string, trackId: string, startTime: number, disabled = false): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId: "text",
  trackId,
  startTime,
  duration: 1000,
  keyframes: [],
  ...(disabled ? { disabled: true } : {})
});

test("disabled clips are omitted from flattening and BAS compilation", () => {
  const track: TimelineTrack = {
    id: "track",
    name: "Track",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [makeClip("enabled", "track", 0), makeClip("disabled", "track", 1000, true)]
  };
  const resource = { id: "text", type: "text" as const, content: "hello" };
  assert.deepEqual(flattenTimelineClips([track]).map((clip) => clip.id), ["enabled"]);
  const code = compileTimelineToBas([track], [resource]);
  assert.match(code, /enabled/);
  assert.doesNotMatch(code, /disabled/);
});

test("timeline store toggles disabled state as one batch and respects locked tracks", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();
  const resource = danmu.add("text", { id: "text", content: "hello" });
  assets.upsertAsset({ id: resource.id, type: resource.type, binId: null, danmu: resource });
  const unlocked: TimelineTrack = {
    id: "unlocked",
    name: "Unlocked",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [makeClip("a", "unlocked", 0), makeClip("b", "unlocked", 1000, true)]
  };
  const locked: TimelineTrack = {
    id: "locked",
    name: "Locked",
    type: "danmu",
    visible: true,
    muted: false,
    locked: true,
    clips: [makeClip("c", "locked", 0)]
  };
  timeline.loadTimeline([unlocked, locked]);
  timeline.setSelectedClips(["a", "b", "c"]);
  assert.equal(timeline.canToggleClipsDisabled(), true);
  assert.equal(timeline.toggleClipsDisabled(), 2);
  assert.equal(unlocked.clips[0]!.disabled, true);
  assert.equal(unlocked.clips[1]!.disabled, true);
  assert.equal(locked.clips[0]!.disabled, undefined);
  timeline.toggleClipsDisabled(["a", "b"]);
  assert.equal(unlocked.clips[0]!.disabled, undefined);
  assert.equal(unlocked.clips[1]!.disabled, undefined);
});

test("project schema accepts optional disabled and rejects non-boolean values", () => {
  const base = {
    version: 7,
    name: "Disabled",
    canvas: { width: 800, height: 450 },
    assets: [{ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "x" } }],
    bins: [],
    tracks: [{
      id: "track",
      name: "Track",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeClip("clip", "track", 0, true)]
    }]
  };
  assert.equal(normalizeProjectData(base).tracks[0]!.clips[0]!.disabled, true);
  assert.throws(() => normalizeProjectData({ ...base, tracks: [{ ...base.tracks[0], clips: [{ ...base.tracks[0]!.clips[0], disabled: "yes" }] }] }));
});

test("timeline menus expose the same non-destructive toggle command for clip kinds", () => {
  for (const menuId of ["timeline-clip", "timeline-camera-clip", "timeline-group-clip", "timeline-audio-clip"] as const) {
    const item = MENU_REGISTRY[menuId]?.items.find((entry) => entry.action === "clip.toggleDisabled");
    assert.ok(item, `${menuId} should expose clip.toggleDisabled`);
  }
});
