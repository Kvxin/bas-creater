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

  // 跨类型粘贴到 path 片段：自动过滤掉不支持的 scale 与 opacity，仅保留 x / y 与缓动
  timeline.setSelectedClip("c_path");
  timeline.setCurrentTime(1500);
  const pastedToPath = timeline.pasteKeyframeFromClipboard();
  assert.ok(pastedToPath);
  assert.equal(pastedToPath.timeMs, 1500);
  assert.equal(pastedToPath.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)");
  assert.deepEqual(pastedToPath.properties, { x: "60%", y: "45%" });

  // 不能将弹幕关键帧粘贴到摄像机片段
  timeline.setSelectedClip("c_cam");
  assert.equal(timeline.pasteKeyframeFromClipboard(), null);

  // 剪切仅含 opacity 的 step 关键帧：粘贴回文本保留 step；粘贴到 path 因无兼容属性返回 null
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
