import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import type { AnyDanmu } from "../src/types/danmu";
import { searchTimelineMatches } from "../src/core/timelineSearch";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const track = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  clips,
  visible: true,
  locked: false,
  ...extra
});

const clip = (
  id: string,
  resourceId: string,
  trackId: string,
  startTime: number,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId,
  trackId,
  startTime,
  duration: 1000,
  keyframes: [],
  ...extra
});

const group = (id: string, trackId: string, startTime: number, tracks: TimelineTrack[]): TimelineGroupClip => ({
  id,
  kind: "group",
  trackId,
  startTime,
  duration: 2000,
  tracks
});

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const resources: AnyDanmu[] = [
    { id: "text", type: "text", name: "字幕资源", content: "共享文本" },
    { id: "button", type: "button", name: "按钮资源", text: "打开" }
  ];
  for (const resource of resources) {
    assets.upsertAsset({ id: resource.id, type: resource.type, binId: null, danmu: resource });
  }
  return useTimelineStore();
};

test("searchTimelineMatches orders nested text, keyframes, and names by global time", () => {
  const timeline = setup();
  const nested = group("g", "root", 1000, [
    track("inner", [
      clip("nested", "text", "inner", 300, {
        overrides: { content: "共享文本 / 共享文本" },
        keyframes: [{ id: "kf", timeMs: 200, properties: { content: "关键共享文本" } }]
      })
    ])
  ]);
  timeline.loadTimeline([track("root", [clip("top", "text", "root", 0, { name: "共享片段" }), nested])]);

  const matches = searchTimelineMatches(
    timeline.rootTracks,
    useAssetsStore().assets.map(asset => asset.danmu),
    "共享"
  );
  assert.deepEqual(
    matches.map(item => [item.clipId, item.field, item.globalStartTimeMs]),
    [
      ["top", "content", 0],
      ["top", "clipName", 0],
      ["nested", "content", 1300],
      ["nested", "keyframeContent", 1500]
    ]
  );
  assert.equal(matches.find(item => item.field === "content" && item.clipId === "nested")?.occurrenceCount, 2);
  assert.deepEqual(
    searchTimelineMatches(
      timeline.rootTracks,
      useAssetsStore().assets.map(asset => asset.danmu),
      "共享",
      {
        scope: "currentGroup",
        currentGroupPath: ["g"]
      }
    ).map(item => item.clipId),
    ["nested", "nested"]
  );
});

test("replaceAllTimelineMatches writes clip overrides and keyframes while skipping locked tracks", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("editable", [
      clip("editable_clip", "text", "editable", 0, {
        keyframes: [{ id: "kf", timeMs: 250, properties: { content: "旧词" } }]
      })
    ]),
    track("locked", [clip("locked_clip", "text", "locked", 0)], { locked: true })
  ]);
  const summary = timeline.replaceAllTimelineMatches("共享文本", "新文本");
  assert.equal(summary.replacedClips, 1);
  assert.equal(summary.replacedOccurrences, 1);
  assert.equal(summary.skippedLockedCount, 1);
  const editable = timeline.rootTracks[0]!.clips[0] as TimelineResourceClip;
  const locked = timeline.rootTracks[1]!.clips[0] as TimelineResourceClip;
  assert.equal(editable.overrides?.content, "新文本");
  assert.equal(locked.overrides, undefined);

  const keyframeSummary = timeline.replaceAllTimelineMatches("旧词", "新词");
  assert.equal(keyframeSummary.replacedOccurrences, 1);
  assert.equal(editable.keyframes?.[0]?.properties.content, "新词");
});

test("currentGroup replacement does not touch sibling groups or shared resource masters", () => {
  const timeline = setup();
  timeline.loadTimeline([
    track("root", [
      group("g1", "root", 0, [track("one", [clip("one", "text", "one", 0)])]),
      group("g2", "root", 2000, [track("two", [clip("two", "text", "two", 0)])])
    ])
  ]);
  timeline.enterGroup("g1");
  const result = timeline.replaceAllTimelineMatches("共享文本", "仅第一组", { scope: "currentGroup" });
  assert.equal(result.replacedClips, 1);
  const first = (timeline.rootTracks[0]!.clips[0] as TimelineGroupClip).tracks[0]!.clips[0] as TimelineResourceClip;
  const second = (timeline.rootTracks[0]!.clips[1] as TimelineGroupClip).tracks[0]!.clips[0] as TimelineResourceClip;
  assert.equal(first.overrides?.content, "仅第一组");
  assert.equal(second.overrides, undefined);
  assert.equal(useAssetsStore().assets.find(asset => asset.id === "text")?.danmu.content, "共享文本");
});
