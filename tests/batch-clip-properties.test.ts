import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import {
  resolveBatchEditableTargets,
  resolveBoundResourceClip,
  summarizeBatchClipFields
} from "../src/core/batchClipProperties";
import { compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { findClipLocation } from "../src/core/timelineTracks";
import { useAssetsStore } from "../src/stores/assets";
import { useAudioStore } from "../src/stores/audio";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { TimelineResourceClip } from "../src/types/timeline";
import { parseBas } from "./helpers/basParser";

test("Issue #71: resolveBoundResourceClip isolates unrelated timeline clips from resource selection", () => {
  const clipA: TimelineResourceClip = {
    kind: "resource",
    id: "clip_a",
    resourceId: "res_1",
    trackId: "track_1",
    startTime: 0,
    duration: 4000,
    keyframes: []
  };

  assert.equal(resolveBoundResourceClip(clipA, "res_1", 1)?.id, "clip_a");
  assert.equal(resolveBoundResourceClip(clipA, "res_2", 1), null);
  assert.equal(resolveBoundResourceClip(clipA, null, 1), null);
  assert.equal(resolveBoundResourceClip(clipA, "res_1", 2), null);
  assert.equal(resolveBoundResourceClip(null, "res_1", 1), null);
});

test("Issue #71: summarizeBatchClipFields detects identical vs mixed fields and supports mixed-type fallback", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const textRes = danmu.add("text", {
    content: "Line 1",
    x: "50%",
    y: "88%",
    fontSize: 25,
    color: 0xffffff,
    bold: 1
  });
  const btnRes = danmu.add("button", {
    text: "Click",
    x: "50%",
    y: "20%",
    fontSize: 28
  });

  const t1 = timeline.addTrack("Track 1", "danmu")!;
  const t2 = timeline.addTrack("Locked Track", "danmu")!;

  const c1 = timeline.addClip(textRes, t1, 0) as TimelineResourceClip;
  const c2 = timeline.addClip(textRes, t1, 2000) as TimelineResourceClip;
  timeline.updateClip(c2.id, { duration: 3000, overrides: { content: "Line 2", fontSize: "4%", color: "#ffffff" } });
  const cLocked = timeline.addClip(textRes, t2, 0) as TimelineResourceClip;
  timeline.toggleTrackLock(t2);
  const cBtn = timeline.addClip(btnRes, t1, 6000) as TimelineResourceClip;

  const sameTypeTargets = resolveBatchEditableTargets(
    timeline.tracks,
    danmu.danmus,
    [c1.id, c2.id, cLocked.id]
  );
  assert.equal(sameTypeTargets.editable.length, 2);
  assert.equal(sameTypeTargets.lockedCount, 1);
  assert.equal(sameTypeTargets.commonType, "text");

  const summary = summarizeBatchClipFields(sameTypeTargets.editable);
  assert.equal(summary.fields.x?.mixed, false);
  assert.equal(summary.fields.x?.value, "50%");
  assert.equal(summary.fields.y?.mixed, false);
  assert.equal(summary.fields.y?.value, "88%");
  // 0xffffff vs "#ffffff" normalize to same color
  assert.equal(summary.fields.color?.mixed, false);
  assert.equal(summary.fields.bold?.mixed, false);
  assert.equal(summary.fields.bold?.value, 1);
  // fontSize and duration differ
  assert.equal(summary.fields.fontSize?.mixed, true);
  assert.equal(summary.fields.duration?.mixed, true);

  // Mixed text + button selection only exposes common transform & duration fields
  const mixedTypeTargets = resolveBatchEditableTargets(
    timeline.tracks,
    danmu.danmus,
    [c1.id, cBtn.id]
  );
  assert.equal(mixedTypeTargets.commonType, null);
  const mixedSummary = summarizeBatchClipFields(mixedTypeTargets.editable);
  assert.equal(mixedSummary.fields.x?.mixed, false);
  assert.equal(mixedSummary.fields.y?.mixed, true);
  assert.equal(mixedSummary.fields.fontSize, undefined);
});

test("Issue #71: batchUpdateResourceClips updates only unlocked compatible clips, preserves content/selection, and compiles valid BAS", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();
  const audio = useAudioStore();

  const parsed = timeline.importSubtitleCues(
    [
      { startTimeMs: 500, durationMs: 1500, text: "第一句" },
      { startTimeMs: 2500, durationMs: 1500, text: "第二句" },
      { startTimeMs: 4500, durationMs: 1500, text: "第三句" }
    ],
    { name: "歌词" }
  );

  const [c1Id, c2Id, c3Id] = parsed.clipIds as [string, string, string];
  const lockedTrackId = timeline.addTrack("Locked", "danmu")!;
  timeline.moveClipToTrack(c3Id, lockedTrackId);
  timeline.toggleTrackLock(lockedTrackId);

  const audioTrackId = timeline.addTrack("BGM", "audio")!;
  const audioRes = {
    id: "aud_1",
    type: "audio-file" as const,
    name: "bgm.mp3",
    duration: 10000,
    file: new File([], "bgm.mp3"),
    url: "blob:aud_1"
  };
  audio.add(audioRes);
  assets.upsertAsset({
    id: audioRes.id,
    type: "audio-file",
    binId: null,
    audio: { id: audioRes.id, name: audioRes.name, duration: 10000, size: 0, type: "audio/mpeg" }
  });
  const audioClip = timeline.addClip(audioRes, audioTrackId, 0)!;

  timeline.setSelectedClips([c1Id, c2Id, c3Id, audioClip.id], c1Id);

  const updated = timeline.batchUpdateResourceClips(timeline.selectedClipIds, {
    overrides: {
      fontSize: "4%",
      color: 0x00e5ff,
      strokeWidth: 2,
      strokeColor: 0x000000,
      y: "82%"
    },
    duration: 2200
  });

  // Only c1 and c2 are unlocked danmu clips; c3 (locked) and audioClip are skipped
  assert.equal(updated, 2);
  assert.deepEqual(timeline.selectedClipIds, [c1Id, c2Id, c3Id, audioClip.id]);

  const template = danmu.danmus[0]!;
  // Shared master template must remain untouched
  assert.equal(template.y, "88%");
  assert.equal((template as { fontSize?: unknown }).fontSize, undefined);

  const c1 = findClipLocation(timeline.rootTracks, c1Id)!.clip as TimelineResourceClip;
  const c2 = findClipLocation(timeline.rootTracks, c2Id)!.clip as TimelineResourceClip;
  const c3 = findClipLocation(timeline.rootTracks, c3Id)!.clip as TimelineResourceClip;

  // Individual content overrides preserved
  assert.equal(c1.overrides?.content, "第一句");
  assert.equal(c2.overrides?.content, "第二句");
  assert.equal(c3.overrides?.content, "第三句");

  assert.equal(c1.duration, 2200);
  assert.equal(c2.duration, 2200);
  assert.equal(c3.duration, 1500);

  assert.equal(getEffectiveDanmuAtTime(template, c1, 600).fontSize, "4%");
  assert.equal(getEffectiveDanmuAtTime(template, c2, 2600).color, 0x00e5ff);
  // Locked c3 stays at master defaults
  assert.equal(getEffectiveDanmuAtTime(template, c3, 4600).fontSize, 25);
  assert.equal(getEffectiveDanmuAtTime(template, c3, 4600).y, "88%");

  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const basParsed = parseBas(bas);
  assert.equal(basParsed.defs.length, 3);
});

test("Issue #71: clearUnlockedStyleOverrides clears style/transform overrides on unlocked instances while preserving content and locked instances", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const parsed = timeline.importSubtitleCues(
    [
      { startTimeMs: 0, durationMs: 1500, text: "台词 1" },
      { startTimeMs: 2000, durationMs: 1500, text: "台词 2" }
    ],
    { name: "对白" }
  );
  const [c1Id, c2Id] = parsed.clipIds as [string, string];
  const lockedTrackId = timeline.addTrack("锁定轨", "danmu")!;
  timeline.moveClipToTrack(c2Id, lockedTrackId);
  timeline.toggleTrackLock(lockedTrackId);

  // 给两个实例都先写一些 override（c2 在锁定前写，模拟历史覆盖）
  timeline.toggleTrackLock(lockedTrackId);
  timeline.updateClip(c1Id, { overrides: { content: "台词 1", fontSize: 32, color: 0xff0000 } });
  timeline.updateClip(c2Id, { overrides: { content: "台词 2", fontSize: 28, color: 0x00ff00 } });
  timeline.toggleTrackLock(lockedTrackId);

  // 母版改为 40
  danmu.updateDanmu(parsed.templateResourceId, { fontSize: 40, color: 0xffffff });

  const cleared = timeline.clearUnlockedStyleOverrides(parsed.templateResourceId);
  assert.equal(cleared, 1);

  const c1 = findClipLocation(timeline.rootTracks, c1Id)!.clip as TimelineResourceClip;
  const c2 = findClipLocation(timeline.rootTracks, c2Id)!.clip as TimelineResourceClip;
  assert.equal(c1.overrides?.content, "台词 1");
  assert.equal(c1.overrides?.fontSize, undefined);
  assert.equal(c1.overrides?.color, undefined);
  // 锁定实例保留自己的覆盖不被清除
  assert.equal(c2.overrides?.content, "台词 2");
  assert.equal(c2.overrides?.fontSize, 28);
  assert.equal(c2.overrides?.color, 0x00ff00);
});

test("Issue #71: syncClipStyleToUnlockedInstances and clearUnlockedStyleOverrides preserve button click targets", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const btnRes = danmu.add("button", {
    text: "Jump",
    fillColor: 0x00a1d6,
    target: { type: "seek", time: 5000 }
  });
  const trackId = timeline.addTrack("Buttons", "danmu")!;
  const clipA = timeline.addClip(btnRes, trackId, 0)!;
  const clipB = timeline.addClip(btnRes, trackId, 3000)!;

  timeline.updateClip(clipA.id, {
    overrides: { fillColor: 0xff0000, target: { type: "seek", time: 10000 } }
  });
  timeline.updateClip(clipB.id, {
    overrides: { fillColor: 0x00ff00, target: { type: "av", av: 170001 } }
  });

  const synced = timeline.syncClipStyleToUnlockedInstances(clipA.id);
  assert.equal(synced, 1);
  const updatedB = findClipLocation(timeline.rootTracks, clipB.id)!.clip as TimelineResourceClip;
  assert.equal(updatedB.overrides?.fillColor, 0xff0000);
  assert.deepEqual(updatedB.overrides?.target, { type: "av", av: 170001 });

  const cleared = timeline.clearUnlockedStyleOverrides(btnRes.id);
  assert.equal(cleared, 2);
  const clearedA = findClipLocation(timeline.rootTracks, clipA.id)!.clip as TimelineResourceClip;
  const clearedB = findClipLocation(timeline.rootTracks, clipB.id)!.clip as TimelineResourceClip;
  assert.equal(clearedA.overrides?.fillColor, undefined);
  assert.equal(clearedB.overrides?.fillColor, undefined);
  assert.deepEqual(clearedA.overrides?.target, { type: "seek", time: 10000 });
  assert.deepEqual(clearedB.overrides?.target, { type: "av", av: 170001 });
});

test("Issue #71: batchUpdateResourceClips blocks edits inside a locked ancestor group", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const textRes = danmu.add("text", { content: "hello", fontSize: 25 });
  const trackId = timeline.addTrack("Main", "danmu")!;
  const clip1 = timeline.addClip(textRes, trackId, 0)!;
  const clip2 = timeline.addClip(textRes, trackId, 2000)!;
  timeline.setSelectedClips([clip1.id, clip2.id]);
  const group = timeline.createGroup()!;
  timeline.toggleTrackLock(group.trackId);
  timeline.enterGroup(group.id);

  const innerClipIds = timeline.tracks.flatMap((t) => t.clips.map((c) => c.id));
  assert.equal(innerClipIds.length, 2);
  assert.equal(timeline.effectScopeLocked, true);

  const updated = timeline.batchUpdateResourceClips(innerClipIds, {
    overrides: { fontSize: 48 },
    duration: 5000
  });
  assert.equal(updated, 0);
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.kind === "resource") {
        assert.equal(clip.overrides?.fontSize, undefined);
      }
    }
  }
});

test("Issue #86: summarizeBatchClipFields and batchUpdateResourceClips support opacity across button, path, and mixed selections", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const textRes = danmu.add("text", { content: "Text", opacity: 1 });
  const btnRes = danmu.add("button", { text: "Button" });
  const pathRes = danmu.add("path", { d: "M0 0 H40 V40 H0 Z", viewBox: "0 0 40 40" });

  const t1 = timeline.addTrack("Track 1", "danmu")!;
  const cText = timeline.addClip(textRes, t1, 0) as TimelineResourceClip;
  const cBtn = timeline.addClip(btnRes, t1, 1000) as TimelineResourceClip;
  const cPath = timeline.addClip(pathRes, t1, 2000) as TimelineResourceClip;

  // Mixed text + button + path: default opacity (1 vs undefined) summarizes cleanly as unmixed 1
  const mixedTargets = resolveBatchEditableTargets(timeline.tracks, danmu.danmus, [cText.id, cBtn.id, cPath.id]);
  const mixedSummary = summarizeBatchClipFields(mixedTargets.editable);
  assert.equal(mixedSummary.commonType, null);
  assert.equal(mixedSummary.fields.opacity?.mixed, false);
  assert.equal(mixedSummary.fields.opacity?.value, 1);

  // Batch update opacity across mixed selection
  const updatedMixed = timeline.batchUpdateResourceClips([cText.id, cBtn.id, cPath.id], {
    overrides: { opacity: 0.45 }
  });
  assert.equal(updatedMixed, 3);
  assert.equal(getEffectiveDanmuAtTime(textRes, findClipLocation(timeline.rootTracks, cText.id)!.clip, 100).opacity, 0.45);
  assert.equal(getEffectiveDanmuAtTime(btnRes, findClipLocation(timeline.rootTracks, cBtn.id)!.clip, 1100).opacity, 0.45);
  assert.equal(getEffectiveDanmuAtTime(pathRes, findClipLocation(timeline.rootTracks, cPath.id)!.clip, 2100).opacity, 0.45);

  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.match(bas, /def button obj_[^\n]+\n[\s\S]*alpha = 0\.45/);
  assert.match(bas, /def path obj_[^\n]+\n[\s\S]*alpha = 0\.45/);
  assert.equal(parseBas(bas).defs.length, 3);

  // Restoring opacity = 1 omits redundant alpha = 1 on button & path
  timeline.batchUpdateResourceClips([cBtn.id, cPath.id], { overrides: { opacity: 1 } });
  const restoredBas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const btnClip = findClipLocation(timeline.rootTracks, cBtn.id)!.clip;
  const pathClip = findClipLocation(timeline.rootTracks, cPath.id)!.clip;
  assert.doesNotMatch(restoredBas, new RegExp(`def button obj_${btnClip.id} \\{[^}]*alpha = 1`));
  assert.doesNotMatch(restoredBas, new RegExp(`def path obj_${pathClip.id} \\{[^}]*alpha = 1`));
});

