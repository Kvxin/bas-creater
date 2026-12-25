import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import type {
  TimelineCameraClip,
  TimelineClip,
  TimelineResourceClip,
  TimelineTrack
} from "../src/types/timeline";
import { compileTimelineToBas } from "../src/core/compiler";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { MENU_REGISTRY } from "../src/config/menus";
import { isEditableEventTarget } from "../src/utils/keyboard";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const setup = () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "res_text",
    type: "text",
    binId: null,
    danmu: { id: "res_text", type: "text", content: "Parent", x: "10%", y: "10%" }
  });
  assets.upsertAsset({
    id: "res_path",
    type: "path",
    binId: null,
    danmu: {
      id: "res_path",
      type: "path",
      d: "M 0 0 H 50 V 50 H 0 Z",
      viewBox: "0 0 50 50",
      x: "20%",
      y: "20%"
    }
  });
  return { timeline: useTimelineStore(), danmu: useDanmuStore() };
};

const makeTrack = (id: string, clips: TimelineClip[] = [], extra: Partial<TimelineTrack> = {}): TimelineTrack => ({
  id,
  name: id,
  type: clips.length ? "danmu" : undefined,
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...extra
});

const makeResourceClip = (
  id: string,
  trackId: string,
  resourceId: string,
  startTime: number,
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

const makeCameraClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration = 2000,
  extra: Partial<TimelineCameraClip> = {}
): TimelineCameraClip => ({
  id,
  kind: "camera",
  name: "Cam",
  trackId,
  startTime,
  duration,
  cameraModel: "one-node",
  scope: "targets",
  camera: { ...DEFAULT_CAMERA_TRANSFORM },
  keyframes: [],
  ...extra
});

test("Issue #36: multi-clip copy & paste preserves relative timing/tracks, remaps parentClipId, and compiles valid BAS", () => {
  const { timeline, danmu } = setup();
  const parent = makeResourceClip("c_parent", "t1", "res_text", 500, 2000);
  const child = makeResourceClip("c_child", "t2", "res_path", 1000, 1000, { parentClipId: "c_parent" });
  timeline.loadTimeline([makeTrack("t1", [parent]), makeTrack("t2", [child])]);

  timeline.setSelectedClips(["c_parent", "c_child"], "c_parent");
  const copied = timeline.copyClipsToClipboard();
  assert.equal(copied, true);
  assert.equal(timeline.hasClipboardClip(), true);

  timeline.setCurrentTime(2000);
  const pasted = timeline.pasteClipsFromClipboard();
  assert.ok(Array.isArray(pasted) && pasted.length === 2, "should paste both clips");

  const pastedParent = pasted.find(
    (c): c is TimelineResourceClip => c.kind === "resource" && c.resourceId === "res_text"
  )!;
  const pastedChild = pasted.find(
    (c): c is TimelineResourceClip => c.kind === "resource" && c.resourceId === "res_path"
  )!;

  assert.notEqual(pastedParent.id, "c_parent");
  assert.notEqual(pastedChild.id, "c_child");
  assert.equal(pastedParent.startTime, 2000);
  assert.equal(pastedChild.startTime, 2500, "relative start offset (+500ms) preserved");
  assert.equal(pastedParent.trackId, "t1");
  assert.equal(pastedChild.trackId, "t2");
  assert.equal(pastedChild.parentClipId, pastedParent.id, "cross-clip parentClipId remapped to pasted parent");
  assert.deepEqual(
    [...timeline.selectedClipIds].sort(),
    [pastedParent.id, pastedChild.id].sort()
  );

  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.doesNotThrow(() => parseBas(bas));
});

test("Issue #36: cutClips removes unlocked clips, blocks locked tracks on cut and paste, and unlocks menu clip.cut", () => {
  const { timeline } = setup();
  const c1 = makeResourceClip("c1", "t1", "res_text", 0, 1500);
  const cLocked = makeResourceClip("c_locked", "t_locked", "res_path", 200, 1500);
  timeline.loadTimeline([
    makeTrack("t1", [c1]),
    makeTrack("t_locked", [cLocked], { locked: true })
  ]);

  // 右键菜单 clip.cut 不再硬编码 disabled: true，而是按轨道锁状态动态判定
  const clipCutItem = MENU_REGISTRY["timeline-clip"]!.items.find(item => item.id === "cut")!;
  const audioCutItem = MENU_REGISTRY["timeline-audio-clip"]!.items.find(item => item.id === "cut")!;
  assert.notEqual(clipCutItem.disabled, true);
  assert.notEqual(audioCutItem.disabled, true);
  if (typeof clipCutItem.disabled === "function") {
    assert.equal(clipCutItem.disabled(c1), false);
    assert.equal(clipCutItem.disabled(cLocked), true);
  }

  // 锁定轨道禁止剪切
  timeline.setSelectedClip("c_locked");
  assert.equal(timeline.cutClips(), false);
  assert.equal(timeline.tracks[1]!.clips.length, 1);

  // 正常剪切未锁定片段，粘贴到锁定轨道被拒绝，粘贴到未锁定轨道成功
  timeline.setSelectedClip("c1");
  assert.equal(timeline.cutClips(), true);
  assert.equal(timeline.tracks[0]!.clips.length, 0);
  assert.equal(timeline.hasClipboardClip(), true);

  const blocked = timeline.pasteClipsFromClipboard({ trackId: "t_locked", startTime: 500 });
  assert.deepEqual(blocked, []);
  assert.equal(timeline.tracks[1]!.clips.length, 1);

  const pasted = timeline.pasteClipsFromClipboard({ trackId: "t1", startTime: 800 });
  assert.equal(pasted.length, 1);
  assert.equal(pasted[0]!.startTime, 800);
});

test("Issue #36: duplicateSelectedClips duplicates immediately after selection without overwriting clipboard", () => {
  const { timeline } = setup();
  const c1 = makeResourceClip("c1", "t1", "res_text", 400, 1000);
  const c2 = makeResourceClip("c2", "t2", "res_path", 900, 1100, { parentClipId: "c1" });
  timeline.loadTimeline([makeTrack("t1", [c1]), makeTrack("t2", [c2])]);

  // 先在剪贴板存一份别的片段，确认 Ctrl+D 不会覆盖剪贴板
  timeline.copyClipToClipboard(c1);
  timeline.setSelectedClips(["c1", "c2"], "c1");
  const duplicated = timeline.duplicateSelectedClips();
  assert.ok(Array.isArray(duplicated) && duplicated.length === 2);

  // 原选区跨度为 [400, 2000]，复刻应紧接 2000ms 起始并保持 +500ms 相对偏移与父子重映射
  const dupParent = duplicated.find(
    (c): c is TimelineResourceClip => c.kind === "resource" && c.resourceId === "res_text"
  )!;
  const dupChild = duplicated.find(
    (c): c is TimelineResourceClip => c.kind === "resource" && c.resourceId === "res_path"
  )!;
  assert.equal(dupParent.startTime, 2000);
  assert.equal(dupChild.startTime, 2500);
  assert.equal(dupChild.parentClipId, dupParent.id);
  assert.equal(timeline.clipboardClip?.clipData.id, "c1");
});

test("Issue #36: keyframe clipboard copies/cuts/pastes easing & step keyframes and filters properties across danmu/camera types", () => {
  const { timeline } = setup();
  const textClip = makeResourceClip("c_text", "t1", "res_text", 0, 4000, {
    keyframes: [
      {
        id: "kf_eased",
        timeMs: 1000,
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        properties: { x: "60%", y: "45%", scale: 1.8, opacity: 0.4 }
      },
      {
        id: "kf_step",
        timeMs: 2000,
        interpolation: "step",
        properties: { opacity: 0.2 }
      }
    ]
  });
  const pathClip = makeResourceClip("c_path", "t2", "res_path", 0, 4000);
  const camClip = makeCameraClip("c_cam", "sub_cam", 0, 4000, {
    keyframes: [
      {
        id: "ckf_1",
        timeMs: 1200,
        interpolation: "linear",
        easing: "ease-out",
        properties: { camX: 25, fov: 42 }
      }
    ]
  });
  timeline.loadTimeline([
    makeTrack("t1", [textClip], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "Cam 1",
          type: "danmu",
          visible: true,
          locked: false,
          clips: [camClip]
        }
      ]
    }),
    makeTrack("t2", [pathClip])
  ]);

  // 基态关键帧不可复制/剪切
  timeline.setSelectedClip("c_text");
  timeline.setSelectedKeyframe(BASE_KEYFRAME_ID);
  assert.equal(timeline.copySelectedKeyframeToClipboard(), false);
  assert.equal(timeline.cutSelectedKeyframeToClipboard(), false);

  // 复制带自定义缓动的非基态关键帧，并在 2500ms 粘贴到同一文本片段
  timeline.setSelectedKeyframe("kf_eased");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);
  assert.equal(timeline.clipboardKind, "keyframe");

  timeline.setCurrentTime(2500);
  const pastedSame = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedSame);
  assert.equal(pastedSame.timeMs, 2500);
  assert.equal(pastedSame.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)");
  assert.deepEqual(pastedSame.properties, { x: "60%", y: "45%", scale: 1.8, opacity: 0.4 });

  // 跨类型粘贴到 path 片段：自动过滤掉不支持的 scale，保留 x / y / opacity 与缓动
  timeline.setSelectedClip("c_path");
  timeline.setCurrentTime(1500);
  const pastedToPath = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedToPath);
  assert.equal(pastedToPath.timeMs, 1500);
  assert.equal(pastedToPath.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)");
  assert.deepEqual(pastedToPath.properties, { x: "60%", y: "45%", opacity: 0.4 });

  // 不能将弹幕关键帧粘贴到摄像机片段
  timeline.setSelectedClip("c_cam");
  assert.equal(timeline.pasteKeyframeFromClipboard(), null);

  // 剪切仅含 opacity 的 step 关键帧：粘贴回文本与 path 均保留 step 与 opacity
  timeline.setSelectedClip("c_text");
  timeline.setSelectedKeyframe("kf_step");
  assert.equal(timeline.cutSelectedKeyframeToClipboard(), true);
  assert.equal(
    (timeline.tracks[0]!.clips[0] as TimelineResourceClip).keyframes!.some(kf => kf.id === "kf_step"),
    false
  );
  timeline.setCurrentTime(3000);
  const pastedStep = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedStep);
  assert.equal(pastedStep.interpolation, "step");
  assert.deepEqual(pastedStep.properties, { opacity: 0.2 });

  timeline.setSelectedClip("c_path");
  timeline.setCurrentTime(3000);
  const pastedStepToPath = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedStepToPath);
  assert.equal(pastedStepToPath.interpolation, "step");
  assert.deepEqual(pastedStepToPath.properties, { opacity: 0.2 });

  // 仅含 scale 的关键帧粘贴到 path 因无兼容属性返回 null
  const scaleOnly = timeline.addClipKeyframe("c_text", {
    timeMs: 3500,
    interpolation: "step",
    properties: { scale: 2 }
  })!;
  timeline.setSelectedClip("c_text");
  timeline.setSelectedKeyframe(scaleOnly.id);
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);
  timeline.setSelectedClip("c_path");
  timeline.setCurrentTime(3500);
  assert.equal(timeline.pasteKeyframeFromClipboard(), null);

  // 摄像机关键帧复制粘贴往返（保留 easing）
  timeline.setSelectedClip("c_cam");
  timeline.setSelectedKeyframe("ckf_1");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);
  timeline.setCurrentTime(2800);
  const pastedCamKf = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedCamKf);
  assert.equal(pastedCamKf.timeMs, 2800);
  assert.equal(pastedCamKf.easing, "ease-out");
  assert.deepEqual(pastedCamKf.properties, { camX: 25, fov: 42 });

  // 锁定轨道禁止剪切或粘贴关键帧
  timeline.tracks[0]!.locked = true;
  timeline.setSelectedClip("c_cam");
  timeline.setSelectedKeyframe("ckf_1");
  assert.equal(timeline.cutSelectedKeyframeToClipboard(), false);
  timeline.setCurrentTime(3200);
  assert.equal(timeline.pasteKeyframeFromClipboard(), null);
});

test("Issue #36: multi-clip copy & paste remaps camera targetClipIds across selected clips", () => {
  const { timeline } = setup();
  const target = makeResourceClip("c_target", "t1", "res_text", 0, 2000, { threeD: true });
  const cam = makeCameraClip("c_cam", "sub_cam", 0, 2000, {
    scope: "targets",
    targetClipIds: ["c_target"]
  });
  timeline.loadTimeline([
    makeTrack("t1", [target], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "Cam 1",
          type: "danmu",
          visible: true,
          locked: false,
          clips: [cam]
        }
      ]
    })
  ]);

  timeline.setSelectedClips(["c_target", "c_cam"], "c_target");
  assert.equal(timeline.copyClipsToClipboard(), true);
  const pasted = timeline.pasteClipsFromClipboard({ startTime: 2500 });
  assert.equal(pasted.length, 2);
  const pastedTarget = pasted.find((c): c is TimelineResourceClip => c.kind === "resource")!;
  const pastedCam = pasted.find((c): c is TimelineCameraClip => c.kind === "camera")!;
  assert.deepEqual(pastedCam.targetClipIds, [pastedTarget.id]);
});

test("isEditableEventTarget safely ignores non-Element targets such as Window and detects editable controls", () => {
  assert.equal(isEditableEventTarget(null), false);
  assert.equal(isEditableEventTarget(undefined), false);
  // 模拟 window.dispatchEvent(new KeyboardEvent(...)) 时 event.target === window（无 matches/closest）
  assert.equal(isEditableEventTarget({} as unknown as EventTarget), false);
  assert.equal(
    isEditableEventTarget({ isContentEditable: true } as unknown as EventTarget),
    true
  );
  assert.equal(
    isEditableEventTarget({
      matches: (sel: string) => sel.includes("textarea"),
      closest: () => null
    } as unknown as EventTarget),
    true
  );
  assert.equal(
    isEditableEventTarget({
      matches: () => false,
      closest: (sel: string) => (sel.includes("[role='slider']") ? {} : null)
    } as unknown as EventTarget, "[role='slider']"),
    true
  );
});

test("Issue #72: multi-selected channel keyframes copy & paste across times and resource types while filtering unsupported properties", () => {
  const { timeline, danmu } = setup();
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "res_btn",
    type: "button",
    binId: null,
    danmu: { id: "res_btn", type: "button", text: "Go", x: "15%", y: "25%" }
  });

  const clipA = makeResourceClip("c_src", "t1", "res_text", 0, 5000, {
    keyframes: [
      {
        id: "kf_1",
        timeMs: 500,
        interpolation: "linear",
        properties: { x: "20%", y: "30%", opacity: 0.2, rotateZ: 15 }
      },
      {
        id: "kf_2",
        timeMs: 1000,
        interpolation: "linear",
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        properties: { x: "55%", y: "45%", opacity: 0.7, rotateZ: 45 }
      },
      {
        id: "kf_3",
        timeMs: 1500,
        interpolation: "linear",
        easing: "ease-out",
        properties: { x: "85%", y: "60%", opacity: 1, rotateZ: 90 }
      }
    ]
  });
  const clipB = makeResourceClip("c_dst_text", "t1", "res_text", 6000, 5000);
  const clipBtn = makeResourceClip("c_dst_btn", "t2", "res_btn", 0, 5000);
  timeline.loadTimeline([makeTrack("t1", [clipA, clipB]), makeTrack("t2", [clipBtn])]);

  // 仅多选 position 与 opacity 通道（不选 rotation 通道）
  timeline.selectChannelKeyframe("c_src", "kf_1", "position");
  timeline.toggleKeyframeSelection("c_src", "kf_1", "opacity");
  timeline.toggleKeyframeSelection("c_src", "kf_2", "position");
  timeline.toggleKeyframeSelection("c_src", "kf_2", "opacity");
  timeline.toggleKeyframeSelection("c_src", "kf_3", "position");
  timeline.toggleKeyframeSelection("c_src", "kf_3", "opacity");
  assert.equal(timeline.selectedKeyframeKeys.length, 6);

  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);

  // 粘贴到另一条文本片段的局部 2000ms（全局 8000ms）：还原相对时间 +0/+500/+1000 与缓动，且不包含未选中的 rotateZ
  timeline.setSelectedClip("c_dst_text");
  timeline.setCurrentTime(8000);
  const pastedText = timeline.pasteKeyframesFromClipboard();
  assert.equal(pastedText.conflict, false);
  assert.equal(pastedText.keyframes.length, 3);

  const dstText = timeline.tracks[0]!.clips.find(c => c.id === "c_dst_text") as TimelineResourceClip;
  assert.deepEqual(
    dstText.keyframes?.map(kf => ({
      timeMs: kf.timeMs,
      easing: kf.easing,
      properties: kf.properties
    })),
    [
      { timeMs: 2000, easing: undefined, properties: { x: "20%", y: "30%", opacity: 0.2 } },
      {
        timeMs: 2500,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        properties: { x: "55%", y: "45%", opacity: 0.7 }
      },
      { timeMs: 3000, easing: "ease-out", properties: { x: "85%", y: "60%", opacity: 1 } }
    ]
  );

  // 跨类型粘贴到按钮片段局部 1200ms：保留按钮支持的 x / y / opacity 与缓动
  timeline.setSelectedClip("c_dst_btn");
  timeline.setCurrentTime(1200);
  const pastedBtn = timeline.pasteKeyframesFromClipboard();
  assert.equal(pastedBtn.conflict, false);
  assert.equal(pastedBtn.keyframes.length, 3);

  const dstBtn = timeline.tracks[1]!.clips[0] as TimelineResourceClip;
  assert.deepEqual(
    dstBtn.keyframes?.map(kf => ({
      timeMs: kf.timeMs,
      easing: kf.easing,
      properties: kf.properties
    })),
    [
      { timeMs: 1200, easing: undefined, properties: { x: "20%", y: "30%", opacity: 0.2 } },
      { timeMs: 1700, easing: "cubic-bezier(0.22, 1, 0.36, 1)", properties: { x: "55%", y: "45%", opacity: 0.7 } },
      { timeMs: 2200, easing: "ease-out", properties: { x: "85%", y: "60%", opacity: 1 } }
    ]
  );

  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.doesNotThrow(() => parseBas(bas));
});

test("Issue #72: pasting partial-channel keyframes preserves unselected channel intermediate values and aborts atomically on easing conflict", async () => {
  const { getEffectiveDanmuAtTime } = await import("../src/core/keyframes");
  const { timeline, danmu } = setup();
  const resText = danmu.danmus.find(d => d.id === "res_text")!;

  // 场景 1：分两次单帧粘贴仅含 x 的关键帧到 250ms、750ms，原文本在 0..1000ms 线性淡出（opacity: 1 -> 0）
  const targetTwoStep = makeResourceClip("c_fade_two_step", "t1", "res_text", 0, 2000, {
    keyframes: [{ id: "kf_fade", timeMs: 1000, interpolation: "linear", properties: { opacity: 0 } }]
  });
  const srcPos = makeResourceClip("c_pos_src", "t2", "res_text", 0, 2000, {
    keyframes: [
      { id: "kf_x1", timeMs: 250, interpolation: "linear", properties: { x: "30%" } },
      { id: "kf_x2", timeMs: 750, interpolation: "linear", properties: { x: "80%" } },
      { id: "kf_x_eased", timeMs: 1250, interpolation: "linear", easing: "ease-out", properties: { x: "90%" } }
    ]
  });
  const targetBatch = makeResourceClip("c_fade_batch", "t1", "res_text", 3000, 2000, {
    keyframes: [{ id: "kf_fade_b", timeMs: 1000, interpolation: "linear", properties: { opacity: 0 } }]
  });
  timeline.loadTimeline([makeTrack("t1", [targetTwoStep, targetBatch]), makeTrack("t2", [srcPos])]);

  const samplePoints = [125, 250, 500, 750, 875];
  const beforeOpacities = samplePoints.map(
    t => getEffectiveDanmuAtTime(resText, targetTwoStep, t).opacity
  );
  assert.deepEqual(beforeOpacities, [0.875, 0.75, 0.5, 0.25, 0.125]);

  // 分两次粘贴 250ms、750ms 的单通道 x 帧
  timeline.selectChannelKeyframe("c_pos_src", "kf_x1", "position");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);
  timeline.setSelectedClip("c_fade_two_step");
  assert.ok(timeline.pasteKeyframeFromClipboard("c_fade_two_step", 250));

  timeline.selectChannelKeyframe("c_pos_src", "kf_x2", "position");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);
  timeline.setSelectedClip("c_fade_two_step");
  assert.ok(timeline.pasteKeyframeFromClipboard("c_fade_two_step", 750));

  const updatedTwoStep = timeline.tracks[0]!.clips.find(c => c.id === "c_fade_two_step") as TimelineResourceClip;
  const afterTwoStepOpacities = samplePoints.map(
    t => getEffectiveDanmuAtTime(resText, updatedTwoStep, t).opacity
  );
  assert.deepEqual(afterTwoStepOpacities, beforeOpacities, "500ms opacity must stay 0.5 instead of jumping to 1");
  assert.equal(getEffectiveDanmuAtTime(resText, updatedTwoStep, 500).x, "55%");

  // 场景 2：单次批量粘贴 [kf_x1, kf_x2] 到 targetBatch 的 250ms，同样精确保持未选 opacity 中间值
  timeline.selectChannelKeyframe("c_pos_src", "kf_x1", "position");
  timeline.toggleKeyframeSelection("c_pos_src", "kf_x2", "position");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);

  timeline.setSelectedClip("c_fade_batch");
  const batchRes = timeline.pasteKeyframesFromClipboard("c_fade_batch", 250);
  assert.equal(batchRes.conflict, false);
  assert.equal(batchRes.keyframes.length, 2);

  const updatedBatch = timeline.tracks[0]!.clips.find(c => c.id === "c_fade_batch") as TimelineResourceClip;
  const afterBatchOpacities = samplePoints.map(
    t => getEffectiveDanmuAtTime(resText, updatedBatch, 3000 + t).opacity
  );
  assert.deepEqual(afterBatchOpacities, beforeOpacities);

  // 场景 3：缓动冲突整批不写入（粘贴含 ease-out 的多帧 [250ms linear, 750ms ease-out] 到正在线性淡出的片段）
  const conflictTarget = makeResourceClip("c_conflict", "t1", "res_text", 6000, 2000, {
    keyframes: [{ id: "kf_fade_c", timeMs: 1000, interpolation: "linear", properties: { opacity: 0 } }]
  });
  timeline.tracks[0]!.clips.push(conflictTarget);

  timeline.selectChannelKeyframe("c_pos_src", "kf_x2", "position");
  timeline.toggleKeyframeSelection("c_pos_src", "kf_x_eased", "position");
  assert.equal(timeline.copySelectedKeyframeToClipboard(), true);

  const conflictRes = timeline.pasteKeyframesFromClipboard("c_conflict", 250);
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.keyframes.length, 0);
  const untouchedConflict = timeline.tracks[0]!.clips.find(c => c.id === "c_conflict") as TimelineResourceClip;
  assert.deepEqual(
    untouchedConflict.keyframes,
    [{ id: "kf_fade_c", timeMs: 1000, interpolation: "linear", properties: { opacity: 0 } }],
    "entire batch must abort atomically without partial writes at 250ms"
  );

  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.doesNotThrow(() => parseBas(bas));
});

test("Issue #72: channel-aware cut strips only selected channels and respects track & parent-track locks", () => {
  const { timeline } = setup();
  const clip = makeResourceClip("c_multi_ch", "t1", "res_text", 0, 3000, {
    keyframes: [
      {
        id: "kf_all",
        timeMs: 1000,
        interpolation: "linear",
        properties: { x: "40%", y: "50%", scale: 1.6, rotateZ: 45 }
      }
    ]
  });
  const cam = makeCameraClip("c_cam", "sub_cam", 0, 3000, {
    keyframes: [
      { id: "ckf_a", timeMs: 500, interpolation: "linear", properties: { camX: 10, fov: 50 } },
      { id: "ckf_b", timeMs: 1500, interpolation: "linear", properties: { camX: 40, fov: 35 } }
    ]
  });
  timeline.loadTimeline([
    makeTrack("t1", [clip], {
      subTracks: [
        {
          id: "sub_cam",
          kind: "camera",
          name: "Cam",
          type: "danmu",
          visible: true,
          locked: false,
          clips: [cam]
        }
      ]
    })
  ]);

  // 仅选中 position 通道剪切：保留同帧的 scale 与 rotateZ 不丢失
  timeline.selectChannelKeyframe("c_multi_ch", "kf_all", "position");
  assert.equal(timeline.cutSelectedKeyframeToClipboard(), true);
  const afterPartialCut = (timeline.tracks[0]!.clips[0] as TimelineResourceClip).keyframes!;
  assert.equal(afterPartialCut.length, 1);
  assert.deepEqual(afterPartialCut[0]!.properties, { scale: 1.6, rotateZ: 45 });

  // 父轨道锁定时，拦截子轨道摄像机的剪切、粘贴与反转
  timeline.tracks[0]!.locked = true;
  timeline.selectChannelKeyframe("c_cam", "ckf_a", "position");
  timeline.toggleKeyframeSelection("c_cam", "ckf_b", "position");
  assert.equal(timeline.cutSelectedKeyframeToClipboard(), false);
  assert.equal(timeline.pasteKeyframeFromClipboard("c_cam", 2000), null);
  assert.equal(timeline.reverseSelectedKeyframes({ clipId: "c_cam" }), false);
});

test("Issue #72: Reverse Keyframes mirrors times, values, and symmetric cubic-bezier easings, compiles valid BAS, and undoes in one step", async () => {
  const { createRenderer, defineComponent, h, nextTick, ref } = await import("vue");
  const { getEffectiveDanmuAtTime } = await import("../src/core/keyframes");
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

  const { timeline, danmu } = setup();
  const resText = danmu.danmus.find(d => d.id === "res_text")!;
  const clip = makeResourceClip("c_rev", "t1", "res_text", 0, 5000, {
    keyframes: [
      {
        id: "kf_in_1",
        timeMs: 200,
        interpolation: "linear",
        properties: { x: "10%", y: "50%", opacity: 0 }
      },
      {
        id: "kf_in_2",
        timeMs: 500,
        interpolation: "linear",
        easing: "ease-in",
        properties: { x: "40%", y: "50%", opacity: 0.6 }
      },
      {
        id: "kf_in_3",
        timeMs: 1200,
        interpolation: "linear",
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        properties: { x: "85%", y: "50%", opacity: 1 }
      }
    ]
  });
  timeline.loadTimeline([makeTrack("t1", [clip])]);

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
        useProjectHistory(isHydrating, "proj_rev");
        return () => h("root");
      }
    })
  );
  app.use(i18n);
  app.mount({});

  try {
    isHydrating.value = false;
    await nextTick();

    // 1. 多选入场 3 帧（P + T），复制并粘贴到 2000ms 作为退场初稿
    timeline.selectChannelKeyframe("c_rev", "kf_in_1", "position");
    timeline.toggleKeyframeSelection("c_rev", "kf_in_1", "opacity");
    timeline.toggleKeyframeSelection("c_rev", "kf_in_2", "position");
    timeline.toggleKeyframeSelection("c_rev", "kf_in_2", "opacity");
    timeline.toggleKeyframeSelection("c_rev", "kf_in_3", "position");
    timeline.toggleKeyframeSelection("c_rev", "kf_in_3", "opacity");
    assert.equal(timeline.copySelectedKeyframeToClipboard(), true);

    const pasted = timeline.pasteKeyframesFromClipboard("c_rev", 2000);
    assert.equal(pasted.conflict, false);
    assert.equal(pasted.keyframes.length, 3);
    await nextTick();

    // 粘贴后自动选中新贴入的 3 帧（[2000, 2300, 3000]），直接执行一键反转
    assert.equal(timeline.canReverseKeyframes("c_rev"), true);
    assert.equal(timeline.reverseSelectedKeyframes(), true);
    await nextTick();

    const liveClip = timeline.tracks[0]!.clips[0] as TimelineResourceClip;
    assert.equal(liveClip.keyframes?.length, 6);

    // 入场前 3 帧保持不变，退场后 3 帧镜像为 [2000, 2700, 3000]，首尾数值与对称缓动精确翻转
    const exitFrames = liveClip.keyframes!.slice(3);
    assert.deepEqual(
      exitFrames.map(kf => ({
        timeMs: kf.timeMs,
        easing: kf.easing,
        properties: kf.properties
      })),
      [
        { timeMs: 2000, easing: undefined, properties: { x: "85%", y: "50%", opacity: 1 } },
        {
          timeMs: 2700,
          easing: "cubic-bezier(0.64, 0, 0.78, 0)",
          properties: { x: "40%", y: "50%", opacity: 0.6 }
        },
        { timeMs: 3000, easing: "ease-out", properties: { x: "10%", y: "50%", opacity: 0 } }
      ]
    );

    // 验证整段 [2000, 3000] 在任意对称采样时刻与原入场 [200, 1200] 精确镜像相等
    for (const dt of [0, 150, 300, 650, 850, 1000]) {
      const forward = getEffectiveDanmuAtTime(resText, liveClip, 200 + dt);
      const backward = getEffectiveDanmuAtTime(resText, liveClip, 3000 - dt);
      assert.ok(
        Math.abs(Number.parseFloat(String(forward.x)) - Number.parseFloat(String(backward.x))) < 1e-3,
        `x symmetry mismatch at dt=${dt}: ${forward.x} vs ${backward.x}`
      );
      assert.ok(
        Math.abs((forward.opacity ?? 0) - (backward.opacity ?? 0)) < 1e-3,
        `opacity symmetry mismatch at dt=${dt}: ${forward.opacity} vs ${backward.opacity}`
      );
    }

    const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
    assert.doesNotThrow(() => parseBas(bas));

    // 单步 Ctrl+Z 撤销整个反转，恢复为粘贴后的 [2000, 2300, 3000]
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
    const afterUndo = (timeline.tracks[0]!.clips[0] as TimelineResourceClip).keyframes!.slice(3);
    assert.deepEqual(
      afterUndo.map(kf => kf.timeMs),
      [2000, 2300, 3000]
    );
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
