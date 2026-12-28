import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineCameraClip, TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { compileTimelineToBas } from "../src/core/compiler";
import { findClipGroupPath } from "../src/core/timelineGroups";
import { collectParentClipCandidates, diagnoseParentClipLink } from "../src/core/timelineTracks";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const textRes: AnyDanmu = { id: "res_text", type: "text", content: "父文本" };
  const btnRes: AnyDanmu = { id: "res_btn", type: "button", text: "子按钮" };
  const pathRes: AnyDanmu = { id: "res_path", type: "path", d: "M0 0 L10 10", viewBox: "0 0 100 100" };
  assets.upsertAsset({ id: textRes.id, type: "text", binId: null, danmu: textRes });
  assets.upsertAsset({ id: btnRes.id, type: "button", binId: null, danmu: btnRes });
  assets.upsertAsset({ id: pathRes.id, type: "path", binId: null, danmu: pathRes });
  return { timeline: useTimelineStore(), danmu: useDanmuStore(), assets };
};

const track = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...extra
});

const resourceClip = (
  id: string,
  resourceId: string,
  trackId: string,
  startTime = 0,
  duration = 2000,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId,
  trackId,
  startTime,
  duration,
  keyframes: [],
  ...extra
});

const groupClip = (
  id: string,
  trackId: string,
  startTime: number,
  tracks: TimelineTrack[]
): TimelineGroupClip => ({
  kind: "group",
  id,
  trackId,
  startTime,
  duration: 2000,
  tracks
});

test("Issue #28: removeClip clears orphaned parentClipId on root and nested child clips so compile succeeds", () => {
  const { timeline, danmu } = setup();
  timeline.loadTimeline([
    track("t_parent", [resourceClip("p1", "res_text", "t_parent", 0, 3000)]),
    track("t_child", [
      resourceClip("c1", "res_btn", "t_child", 500, 1000, { parentClipId: "p1" }),
      groupClip("g1", "t_child", 0, [
        track("t_inner", [resourceClip("c2", "res_path", "t_inner", 200, 1000, { parentClipId: "p1" })])
      ])
    ])
  ]);

  timeline.removeClip("p1");
  const child1 = timeline.rootTracks[1]!.clips[0] as TimelineResourceClip;
  const group = timeline.rootTracks[1]!.clips[1] as TimelineGroupClip;
  const child2 = group.tracks[0]!.clips[0] as TimelineResourceClip;

  assert.equal(child1.parentClipId, undefined);
  assert.equal(child2.parentClipId, undefined);
  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.doesNotThrow(() => parseBas(bas));
});

test("Issue #28: removeClipsByResourceId clears orphaned parentClipId across nested groups", () => {
  const { timeline, danmu } = setup();
  timeline.loadTimeline([
    track("t_group", [
      groupClip("g_parent", "t_group", 0, [
        track("t_in", [resourceClip("p_nested", "res_text", "t_in", 0, 3000)])
      ])
    ]),
    track("t_child", [resourceClip("c1", "res_btn", "t_child", 0, 1000, { parentClipId: "p_nested" })])
  ]);

  timeline.removeClipsByResourceId("res_text");
  const child = timeline.rootTracks[1]!.clips[0] as TimelineResourceClip;
  assert.equal(child.parentClipId, undefined);
  assert.doesNotThrow(() => parseBas(compileTimelineToBas(timeline.rootTracks, danmu.danmus)));
});

test("Issue #28: removeTrack cleans up both orphaned parentClipId and camera targetClipIds (including nested groups)", () => {
  const { timeline, danmu } = setup();
  const cam: TimelineCameraClip = {
    kind: "camera",
    id: "cam_1",
    trackId: "sub_cam",
    startTime: 0,
    duration: 3000,
    cameraModel: "one-node",
    scope: "targets",
    targetClipIds: ["p_in_group", "c_keep"],
    camera: { x: 0, y: 0, z: -800, rx: 0, ry: 0, rz: 0, fov: 50 },
    keyframes: []
  };
  timeline.loadTimeline([
    track("t_parent", [
      groupClip("g_p", "t_parent", 0, [
        track("t_p_in", [resourceClip("p_in_group", "res_text", "t_p_in", 0, 3000)])
      ])
    ]),
    track("t_child", [
      resourceClip("c_keep", "res_btn", "t_child", 0, 1000, { parentClipId: "p_in_group" })
    ], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "cam",
          type: "danmu",
          visible: true,
          muted: false,
          locked: false,
          clips: [cam]
        }
      ]
    })
  ]);

  timeline.removeTrack("t_parent");
  const child = timeline.rootTracks[0]!.clips[0] as TimelineResourceClip;
  const survivingCam = timeline.rootTracks[0]!.subTracks![0]!.clips[0] as TimelineCameraClip;
  assert.equal(child.parentClipId, undefined);
  assert.deepEqual(survivingCam.targetClipIds, ["c_keep"]);
  assert.doesNotThrow(() => parseBas(compileTimelineToBas(timeline.rootTracks, danmu.danmus)));
});

test("Issue #28: updateClip rejects non-text parentClipId and allows clearing parentClipId cleanly", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    track("t1", [
      resourceClip("btn_clip", "res_btn", "t1", 0, 2000),
      resourceClip("txt_clip", "res_text", "t1", 0, 2000),
      resourceClip("child_clip", "res_path", "t1", 0, 2000)
    ])
  ]);

  assert.throws(() => timeline.updateClip("child_clip", { parentClipId: "btn_clip" }), /text|parent/i);
  timeline.updateClip("child_clip", { parentClipId: "txt_clip" });
  assert.equal((timeline.rootTracks[0]!.clips[2] as TimelineResourceClip).parentClipId, "txt_clip");
  timeline.updateClip("child_clip", { parentClipId: undefined });
  assert.equal("parentClipId" in timeline.rootTracks[0]!.clips[2]!, false);
});

test("Issue #28: diagnoseParentClipLink handles nested group global offsets, ancestor hidden tracks, and lifecycle bounds", () => {
  const { danmu } = setup();
  // 父片段位于嵌套分组（offset=1000ms），局部 500..2500 -> 全局 [1500, 3500]
  const makeTree = (parentTrackVisible: boolean, groupTrackVisible: boolean, childStart: number, childDuration: number): TimelineTrack[] => [
    track("t_outer_group", [
      groupClip("g_parent", "t_outer_group", 1000, [
        track("t_inner_parent", [resourceClip("p1", "res_text", "t_inner_parent", 500, 2000)], { visible: parentTrackVisible })
      ])
    ], { visible: groupTrackVisible }),
    track("t_child", [
      resourceClip("c1", "res_btn", "t_child", childStart, childDuration, { parentClipId: "p1" })
    ])
  ];

  // 完全对齐 [1500, 3500] -> ok
  const exact = diagnoseParentClipLink(makeTree(true, true, 1500, 2000), "c1", danmu.danmus);
  assert.equal(exact.status, "ok");
  assert.deepEqual(exact.issues, []);

  // 早于父开始 [1000, 3000]
  const early = diagnoseParentClipLink(makeTree(true, true, 1000, 2000), "c1", danmu.danmus);
  assert.equal(early.status, "warning");
  assert.deepEqual(early.issues, ["startsBeforeParent"]);

  // 晚于父结束 [2000, 4000]
  const late = diagnoseParentClipLink(makeTree(true, true, 2000, 2000), "c1", danmu.danmus);
  assert.equal(late.status, "warning");
  assert.deepEqual(late.issues, ["endsAfterParent"]);

  // 祖先分组轨隐藏 -> parentHidden error
  const ancestorHidden = diagnoseParentClipLink(makeTree(true, false, 1500, 2000), "c1", danmu.danmus);
  assert.equal(ancestorHidden.status, "error");
  assert.equal(ancestorHidden.parentHidden, true);
  assert.ok(ancestorHidden.issues.includes("parentHidden"));

  const parentDisabled = makeTree(true, true, 1500, 2000);
  const parentClip = (parentDisabled[0]!.clips[0] as TimelineGroupClip).tracks[0]!.clips[0]! as TimelineResourceClip;
  parentClip.disabled = true;
  const disabledDiagnosis = diagnoseParentClipLink(parentDisabled, "c1", danmu.danmus);
  assert.equal(disabledDiagnosis.status, "error");
  assert.equal(disabledDiagnosis.parentDisabled, true);
  assert.ok(disabledDiagnosis.issues.includes("parentDisabled"));

  // collectParentClipCandidates 保留当前已绑定但隐藏的父片段，并使用文本内容作为标签回退（即使 clip.name 为默认"文本弹幕"）
  const treeWithDefaultClipName = makeTree(false, true, 1500, 2000);
  const innerGroup = treeWithDefaultClipName[0]!.clips[0] as TimelineGroupClip;
  innerGroup.tracks[0]!.clips[0]!.name = "文本弹幕";
  const candidates = collectParentClipCandidates(treeWithDefaultClipName, danmu.danmus, "c1", "p1");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.id, "p1");
  assert.equal(candidates[0]!.label, "父文本");
  assert.equal(candidates[0]!.hidden, true);
});

test("Issue #28/#29 shared: locateAndSelectClip navigates across nested groups and back to root", () => {
  const { timeline } = setup();
  timeline.loadTimeline([
    track("t_root", [
      resourceClip("root_clip", "res_text", "t_root", 0, 2000),
      groupClip("g1", "t_root", 500, [
        track("t_g1", [
          groupClip("g2", "t_g1", 200, [
            track("t_g2", [resourceClip("deep_clip", "res_btn", "t_g2", 100, 1000, { parentClipId: "root_clip" })])
          ])
        ])
      ])
    ])
  ]);

  assert.deepEqual(findClipGroupPath(timeline.rootTracks, "deep_clip"), ["g1", "g2"]);
  assert.equal(timeline.locateAndSelectClip("deep_clip"), true);
  assert.deepEqual(timeline.activeGroupPath, ["g1", "g2"]);
  assert.equal(timeline.selectedClipId, "deep_clip");

  assert.equal(timeline.locateAndSelectClip("root_clip"), true);
  assert.deepEqual(timeline.activeGroupPath, []);
  assert.equal(timeline.selectedClipId, "root_clip");
  assert.equal(timeline.locateAndSelectClip("non_existent"), false);
});
