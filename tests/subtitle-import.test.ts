import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { decodeBasText } from "../src/core/basImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { countResourceReferences, flattenTimelineClips } from "../src/core/timelineGroups";
import { findClipLocation } from "../src/core/timelineTracks";
import {
  decodeSubtitleBytes,
  MAX_SUBTITLE_IMPORT_CUES,
  parseLrc,
  parseSrt,
  parseSubtitleFile
} from "../src/core/subtitleImport";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { TimelineResourceClip } from "../src/types/timeline";
import { parseBas } from "./helpers/basParser";

test("Issue #30: parseSrt handles multiline CRLF, HTML tag stripping, invalid skips, and preserves overlaps", () => {
  const srt = [
    "1",
    "00:00:01,250 --> 00:00:03,500",
    "<i>第一行\x07</i>",
    '<font color="#ffd700">第二行</font>',
    "",
    "2",
    "00:00:03.000 --> 00:00:05.000",
    "保留重叠原始时间",
    "",
    "3",
    "00:00:06,000 --> 00:00:06,000",
    "零时长跳过",
    "",
    "4",
    "00:00:08,000 --> 00:00:07,000",
    "负时长跳过"
  ].join("\r\n");

  const result = parseSrt(srt);
  assert.equal(result.cues.length, 2);
  assert.deepEqual(result.cues[0], {
    startTimeMs: 1250,
    durationMs: 2250,
    text: "第一行\n第二行"
  });
  // 重叠条目绝不自动顺延（保留 3000ms）
  assert.deepEqual(result.cues[1], {
    startTimeMs: 3000,
    durationMs: 2000,
    text: "保留重叠原始时间"
  });
  assert.equal(result.overlapCount, 1);
  assert.ok(result.warnings.some(w => w.code === "htmlStripped" && w.params?.count === 1));
  assert.ok(result.warnings.some(w => w.code === "skippedCues" && w.params?.count === 2));
});

test("Issue #30: parseLrc expands multi-timestamps, merges bilingual same-timestamp lines, applies offset & empty terminators", () => {
  const lrc = [
    "[ti:测试歌曲]",
    "[ar:歌手]",
    "[offset:500]",
    "[00:02.00][00:10.50]副歌重复",
    "[00:05.00]君の名は",
    "[00:05.00]你的名字",
    "[00:08.00]",
    "[00:15.000]尾奏收束"
  ].join("\n");

  const result = parseLrc(lrc, { lastCueDurationMs: 2500 });
  // offset +500ms 使整体提前 500ms：
  // 02.00 -> 1500ms（下一时间戳 05.00->4500ms，时长 3000ms）
  // 05.00 双语合并 -> 4500ms（下一空行终止符 08.00->7500ms，时长 3000ms）
  // 10.50 -> 10000ms（下一时间戳 15.00->14500ms，时长 4500ms）
  // 15.00 -> 14500ms（末句默认 2500ms）
  assert.equal(result.cues.length, 4);
  assert.deepEqual(result.cues[0], { startTimeMs: 1500, durationMs: 3000, text: "副歌重复" });
  assert.deepEqual(result.cues[1], { startTimeMs: 4500, durationMs: 3000, text: "君の名は\n你的名字" });
  assert.deepEqual(result.cues[2], { startTimeMs: 10000, durationMs: 4500, text: "副歌重复" });
  assert.deepEqual(result.cues[3], { startTimeMs: 14500, durationMs: 2500, text: "尾奏收束" });
});

test("Issue #30: decodeSubtitleBytes detects BOMs, falls back on GBK/Shift_JIS bytes, and enforces 100/300 cue limits", () => {
  // UTF-16LE BOM + "Hi"
  const utf16le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
  const dec16 = decodeSubtitleBytes(utf16le, "auto");
  assert.equal(dec16.detectedEncoding, "utf-16le");
  assert.equal(dec16.text, "Hi");

  // GBK 编码 "你好" (C4 E3 BA C3) 不是合法 UTF-8，auto 触发回退标记，显式切 gbk 精确还原
  const gbkHello = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
  const autoGbk = decodeSubtitleBytes(gbkHello, "auto");
  assert.equal(autoGbk.usedFallback, true);
  const explicitGbk = decodeSubtitleBytes(gbkHello, "gbk");
  assert.equal(explicitGbk.text, "你好");

  // Shift_JIS 编码 "テスト" (83 65 83 58 83 67)
  const sjisTest = new Uint8Array([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
  const explicitSjis = decodeSubtitleBytes(sjisTest, "shift_jis");
  assert.equal(explicitSjis.text, "テスト");

  // 305 条字幕触发 >100 提示与 300 截断告警
  const bigLrc = Array.from({ length: 305 }, (_, i) => {
    const min = String(Math.floor(i / 60)).padStart(2, "0");
    const sec = String(i % 60).padStart(2, "0");
    return `[${min}:${sec}.00]第 ${i + 1} 句`;
  }).join("\n");
  const bigParsed = parseSubtitleFile(new TextEncoder().encode(bigLrc), "big.lrc");
  assert.equal(bigParsed.cues.length, MAX_SUBTITLE_IMPORT_CUES);
  assert.ok(bigParsed.warnings.some(w => w.code === "truncatedCues" && w.params?.total === 305));
  assert.ok(bigParsed.warnings.some(w => w.code === "largeCueCount"));
});

test("Issue #30: timeline.importSubtitleCues creates 1 shared TextDanmu template, syncs global style & compiles valid BAS", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const parsed = parseSrt(
    [
      "1",
      "00:00:01,000 --> 00:00:02,500",
      "第一句台词",
      "",
      "2",
      "00:00:03,000 --> 00:00:04,500",
      "第二句台词"
    ].join("\n")
  );

  const imported = timeline.importSubtitleCues(parsed.cues, {
    name: "OP歌词",
    startTimeMs: 500
  });

  // 仅新增 1 个共享 TextDanmu 样式模板资源 + 1 条新轨道上的 2 个片段
  assert.equal(assets.assets.length, 1);
  assert.equal(danmu.danmus.length, 1);
  const template = danmu.danmus[0]!;
  assert.equal(template.type, "text");
  assert.equal(template.x, "50%");
  assert.equal(template.y, "88%");

  const subtitleTrack = timeline.rootTracks.find(t => t.id === imported.trackId)!;
  assert.equal(subtitleTrack.clips.length, 2);
  const [c1, c2] = subtitleTrack.clips as TimelineResourceClip[];
  assert.equal(c1!.resourceId, template.id);
  assert.equal(c2!.resourceId, template.id);
  assert.equal(c1!.startTime, 1500);
  assert.equal(c1!.overrides?.content, "第一句台词");
  assert.equal(c2!.startTime, 3500);
  assert.equal(c2!.overrides?.content, "第二句台词");

  // 修改共享模板颜色 -> 两条片段同时联动继承；单条片段改 overrides 只影响自身
  danmu.updateDanmu(template.id, { color: 0x00ffcc });
  timeline.updateClip(c2!.id, { overrides: { ...c2!.overrides, color: 0xff3366 } });
  assert.equal(getEffectiveDanmuAtTime(danmu.danmus[0]!, c1!, 1600).color, 0x00ffcc);
  assert.equal(getEffectiveDanmuAtTime(danmu.danmus[0]!, c2!, 3600).color, 0xff3366);

  // 真实 public/bas.js 编译与解析校验通过
  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const basParsed = parseBas(bas);
  assert.equal(basParsed.defs.length, 2);
});

test("Issue #71: counts hidden shared-template instances via visitTimelineClips and keeps locked/hidden overrides isolated from unlocked batch edits", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const parsed = parseSrt(
    [
      "1",
      "00:00:01,000 --> 00:00:02,500",
      "字幕 A",
      "",
      "2",
      "00:00:03,000 --> 00:00:04,500",
      "字幕 B"
    ].join("\n")
  );

  const imported = timeline.importSubtitleCues(parsed.cues, { name: "共享字幕" });
  const [clipAId, clipBId] = imported.clipIds as [string, string];
  const templateId = imported.templateResourceId;

  // 将 B 移到另一轨并锁定、隐藏
  const hiddenLockedTrackId = timeline.addTrack("锁定隐藏轨", "danmu")!;
  assert.equal(timeline.moveClipToTrack(clipBId, hiddenLockedTrackId), true);
  timeline.toggleTrackLock(hiddenLockedTrackId);
  timeline.toggleTrackVisibility(hiddenLockedTrackId);

  // flattenTimelineClips 仅统计可见轨（只数到 1 个），而统计母版引用必须用 visitTimelineClips 计入隐藏实例（2 个）
  assert.equal(flattenTimelineClips(timeline.rootTracks).filter(c => c.resourceId === templateId).length, 1);
  assert.equal(countResourceReferences(timeline.rootTracks, templateId), 2);

  // 1. 仅写入选中且未锁定片段的 overrides（模拟批量样式更新）：A 改为 40，锁定隐藏的 B 保持默认 25
  const updatedCount = timeline.batchUpdateResourceClips([clipAId, clipBId], {
    overrides: { fontSize: 40 }
  });
  assert.equal(updatedCount, 1);

  // 恢复显示 B 并模拟保存重开（serializeProjectData -> normalizeProjectData）
  timeline.toggleTrackVisibility(hiddenLockedTrackId);
  const serialized = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_sub_lock",
    name: "共享字幕隔离",
    assets: assets.assets,
    bins: assets.bins,
    tracks: timeline.rootTracks
  });
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(serialized)));
  const reopenedDanmus = reopened.assets.flatMap(a => (a.type === "audio-file" ? [] : [a.danmu]));
  const basOverridesOnly = compileTimelineToBas(reopened.tracks, reopenedDanmus);
  const parsedOverridesOnly = parseBas(basOverridesOnly);
  const unwrapBasValue = (val: unknown): unknown =>
    val && typeof val === "object" && "value" in val ? (val as { value: unknown }).value : val;

  const fontSizesByText = new Map(
    parsedOverridesOnly.defs.map(d => [decodeBasText(String(unwrapBasValue(d.attrs.content))), unwrapBasValue(d.attrs.fontSize)])
  );
  assert.equal(fontSizesByText.get("字幕 A"), 40);
  assert.equal(fontSizesByText.get("字幕 B"), 25);

  // 2. 对比：若再追加未锁定的片段 C 并从 A 同步样式到未锁定实例，C 同步为 40，锁定 B 仍保持 25
  const extraTrackId = timeline.addTrack("未锁定轨", "danmu")!;
  const clipC = timeline.addClip(danmu.danmus[0]!, extraTrackId, 5000)!;
  timeline.updateClip(clipC.id, { overrides: { content: "字幕 C" } });
  const synced = timeline.syncClipStyleToUnlockedInstances(clipAId);
  assert.equal(synced, 1);
  assert.equal(
    getEffectiveDanmuAtTime(danmu.danmus[0]!, findClipLocation(timeline.rootTracks, clipC.id)!.clip, 5100).fontSize,
    40
  );
  assert.equal(
    getEffectiveDanmuAtTime(danmu.danmus[0]!, findClipLocation(timeline.rootTracks, clipBId)!.clip, 3100).fontSize,
    25
  );

  // 3. 明确编辑母版：直接改共享模板 fontSize 到 40，所有未覆盖实例（含原锁定 B）都会继承 40
  danmu.updateDanmu(templateId, { fontSize: 40 });
  const basMasterEdit = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  const parsedMasterEdit = parseBas(basMasterEdit);
  const masterFontSizes = new Map(
    parsedMasterEdit.defs.map(d => [decodeBasText(String(unwrapBasValue(d.attrs.content))), unwrapBasValue(d.attrs.fontSize)])
  );
  assert.equal(masterFontSizes.get("字幕 A"), 40);
  assert.equal(masterFontSizes.get("字幕 B"), 40);
  assert.equal(masterFontSizes.get("字幕 C"), 40);
});
