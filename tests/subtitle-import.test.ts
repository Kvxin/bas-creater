import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { convertParsedBas, decodeBasText } from "../src/core/basImport";
import { evaluateEasing, isValidEasing } from "../src/core/easing";
import { compileTimelineToBas } from "../src/core/compiler";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import { countResourceReferences, flattenTimelineClips } from "../src/core/timelineGroups";
import { findClipLocation } from "../src/core/timelineTracks";
import {
  decodeSubtitleBytes,
  detectSubtitleFormat,
  MAX_SUBTITLE_IMPORT_CUES,
  parseAss,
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

test("Issue #109: parseSubtitleFile detects .ass/.ssa and parses Script Info, V4+ Styles, commas, &HAABBGGRR colors, \\pos, \\an, \\frz, \\fad & warnings", () => {
  const ass = [
    "[Script Info]",
    "; Comment line",
    "Title: Test ASS",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Noto Sans SC,60,&H00FF0000,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2.4,0,2,20,20,54,1",
    "Style: TopNote,SimHei,48,&H8000FF00,&H000000FF,&H000000FF,&H00000000,0,0,0,0,100,100,0,15,1,0,1,8,0,0,36,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Comment: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,Ignored comment line",
    "Dialogue: 0,0:00:01.25,0:00:04.50,Default,,0,0,0,,Hello, world\\NLine\\htwo",
    "Dialogue: 0,0:00:02.00,0:00:05.00,TopNote,,0,0,0,,{\\pos(960,270)\\c&H0000D7FF&\\frz30\\fad(400,600)\\k20\\blur2}Karaoke, title",
    "Dialogue: 0,0:00:06.00,0:00:06.00,Default,,0,0,0,,Zero duration skipped"
  ].join("\r\n");

  assert.equal(detectSubtitleFormat("lyric.ass", ""), "ass");
  assert.equal(detectSubtitleFormat("legacy.SSA", ""), "ass");
  assert.equal(detectSubtitleFormat("unknown.txt", ass), "ass");

  const parsed = parseSubtitleFile(new TextEncoder().encode(ass), "lyric.ass");
  assert.equal(parsed.format, "ass");
  assert.equal(parsed.cues.length, 2);
  assert.equal(parsed.overlapCount, 1);

  const first = parsed.cues[0]!;
  assert.equal(first.startTimeMs, 1250);
  assert.equal(first.durationMs, 3250);
  assert.equal(first.text, "Hello, world\nLine\u00a0two");
  assert.equal(first.style?.fontFamily, "Noto Sans SC");
  assert.equal(first.style?.fontSize, 25); // 60 * (450 / 1080)
  assert.equal(first.style?.color, 0x0000ff); // &H00FF0000 -> pure blue
  assert.equal(first.style?.opacity, 1);
  assert.equal(first.style?.strokeColor, 0x000000);
  assert.equal(first.style?.strokeWidth, 1); // 2.4 * (450 / 1080)
  assert.equal(first.style?.bold, 1);
  assert.equal(first.style?.textShadow, 0);
  assert.equal(first.style?.anchorX, 0.5);
  assert.equal(first.style?.anchorY, 1);
  assert.equal(first.style?.x, "50%");
  assert.equal(first.style?.y, "95%"); // (1080 - 54) / 1080 = 95%
  assert.equal(first.style?.rotateZ, 0);
  assert.equal(first.fade, undefined);

  const second = parsed.cues[1]!;
  assert.equal(second.startTimeMs, 2000);
  assert.equal(second.durationMs, 3000);
  assert.equal(second.text, "Karaoke, title");
  assert.equal(second.style?.x, "50%"); // 960 / 1920
  assert.equal(second.style?.y, "25%"); // 270 / 1080
  assert.equal(second.style?.anchorX, 0.5);
  assert.equal(second.style?.anchorY, 0); // TopNote Alignment=8
  assert.equal(second.style?.color, 0xffd700); // \c&H0000D7FF& -> RGB #FFD700
  assert.ok(Math.abs((second.style?.opacity ?? 0) - 0.498) < 0.01); // &H80... -> ~0.498
  assert.equal(second.style?.fontSize, 20); // 48 * (450 / 1080)
  assert.equal(second.style?.bold, 0);
  assert.equal(second.style?.textShadow, 1);
  assert.equal(second.style?.rotateZ, -30); // ASS CCW +30 -> CSS CW -30
  assert.deepEqual(second.fade, { inMs: 400, outMs: 600 });

  assert.ok(parsed.warnings.some(w => w.code === "assTagsStripped" && w.params?.count === 1));
  assert.ok(parsed.warnings.some(w => w.code === "skippedCues" && w.params?.count === 1));
  assert.ok(parsed.warnings.some(w => w.code === "overlaps" && w.params?.count === 1));
});

test("Issue #109: parseSubtitleFile supports SSA [V4 Styles], custom Format order, \\a alignment, and GBK .ass bytes", () => {
  const ssa = [
    "[Script Info]",
    "PlayResX: 800",
    "PlayResY: 450",
    "",
    "[V4 Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding",
    "Style: Main,SimHei,32,255,65535,0,0,0,0,1,2,0,6,10,10,20,0,1",
    "",
    "[Events]",
    "Format: Text, End, Start, Style, Marked",
    "Dialogue: {\\an3\\frz-45}Bottom Right,0:00:03.50,0:00:01.00,Main,Marked=0",
    "Dialogue: {\\a10}Mid Center,0:00:06.00,0:00:04.00,Main,Marked=0"
  ].join("\n");

  const parsed = parseSubtitleFile(new TextEncoder().encode(ssa), "legacy.ssa");
  assert.equal(parsed.format, "ass");
  assert.equal(parsed.cues.length, 2);
  assert.ok(!parsed.warnings.some(w => w.code === "assTagsStripped"));

  const first = parsed.cues[0]!;
  assert.equal(first.text, "Bottom Right");
  assert.equal(first.startTimeMs, 1000);
  assert.equal(first.durationMs, 2500);
  assert.equal(first.style?.color, 0xff0000); // decimal 255 in BGR -> red
  assert.equal(first.style?.fontSize, 32);
  assert.equal(first.style?.anchorX, 1);
  assert.equal(first.style?.anchorY, 1);
  assert.equal(first.style?.rotateZ, 45);

  const second = parsed.cues[1]!;
  assert.equal(second.style?.anchorX, 0.5);
  assert.equal(second.style?.anchorY, 0.5); // SSA \a10 -> numpad 5

  // GBK-encoded .ass bytes with fallback warning and explicit GBK decode
  const gbkPrefix = new TextEncoder().encode(
    "[Script Info]\nPlayResX: 1280\nPlayResY: 720\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:00.00,0:00:02.00,"
  );
  const gbkBytes = new Uint8Array([...gbkPrefix, 0xc4, 0xe3, 0xba, 0xc3]);
  const fallbackParsed = parseSubtitleFile(gbkBytes, "gbk.ass", { encoding: "auto" });
  assert.ok(fallbackParsed.warnings.some(w => w.code === "encodingFallback"));
  const gbkParsed = parseSubtitleFile(gbkBytes, "gbk.ass", { encoding: "gbk" });
  assert.equal(gbkParsed.cues[0]?.text, "你好");
});

test("Issue #109: timeline.importSubtitleCues maps ASS styles, per-clip overrides, clamped \\fad opacity keyframes & passes public/bas.js", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const ass = [
    "[Script Info]",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Bold, Outline, Shadow, Alignment, MarginL, MarginR, MarginV",
    "Style: Default,Noto Sans SC,60,&H00FFFFFF,&H00000000,-1,2.4,0,2,0,0,54",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\fad(500,500)}Line 1",
    "Dialogue: 0,0:00:05.00,0:00:07.00,Default,,0,0,0,,{\\pos(480,270)\\c&H00FF0000&\\fad(2000,2000)\\frz15}Line 2",
    "Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{plain comment}{\\t(0,500,\\alpha&HFF&)\\fad(400,400)}Line 0"
  ].join("\n");

  const parsed = parseSubtitleFile(new TextEncoder().encode(ass), "styled.ass");
  assert.ok(!parsed.warnings.some(w => w.code === "assTagsStripped"));
  const imported = timeline.importSubtitleCues(parsed.cues, {
    name: "StyledASS",
    startTimeMs: 0
  });

  assert.equal(assets.assets.length, 1);
  const template = danmu.danmus[0]!;
  assert.equal(template.type, "text");
  assert.equal(template.fontFamily, "Noto Sans SC");
  assert.equal(template.fontSize, 25);
  assert.equal(template.x, "50%");
  assert.equal(template.y, "95%");
  assert.equal(template.anchorX, 0.5);
  assert.equal(template.anchorY, 1);
  assert.equal(template.opacity, 1);

  const track = timeline.rootTracks.find(t => t.id === imported.trackId)!;
  assert.equal(track.clips.length, 3);
  const [c0, c1, c2] = track.clips as TimelineResourceClip[];

  // Line 0 (sorted first at startTime 0): nested \t(...,\alpha&HFF&) must not corrupt static opacity, \fad(400,400) works at t=0
  assert.equal(c0!.overrides?.content, "Line 0");
  assert.equal(c0!.overrides?.opacity, 0);
  assert.equal(getEffectiveDanmuAtTime(template, c0!, 0).opacity, 0);
  // #130: the transformed alpha now multiplies the fade envelope, without changing the shared style.
  assert.ok(Math.abs(getEffectiveDanmuAtTime(template, c0!, 200).opacity! - 0.3) < 0.002);
  assert.ok(Math.abs(getEffectiveDanmuAtTime(template, c0!, 400).opacity! - 0.2) < 0.002);
  assert.equal(getEffectiveDanmuAtTime(template, c0!, 500).opacity, 0);
  assert.equal(getEffectiveDanmuAtTime(template, c0!, 2000).opacity, 0);

  // Line 1: \fad(500, 500) on 3000ms clip -> base opacity=0, keyframes at 500 (1), 2500 (1), 3000 (0)
  assert.equal(c1!.overrides?.opacity, 0);
  assert.equal(getEffectiveDanmuAtTime(template, c1!, 1000).opacity, 0);
  assert.ok(Math.abs((getEffectiveDanmuAtTime(template, c1!, 1250).opacity ?? 0) - 0.5) < 0.01);
  assert.equal(getEffectiveDanmuAtTime(template, c1!, 1500).opacity, 1);
  assert.equal(getEffectiveDanmuAtTime(template, c1!, 3500).opacity, 1);
  assert.equal(getEffectiveDanmuAtTime(template, c1!, 4000).opacity, 0);

  // Line 2: \pos(480, 270) -> (25%, 25%), \c blue, \frz15 -> -15, \fad(2000,2000) on 2000ms -> clamped to 1000 in / 1000 out
  assert.equal(c2!.overrides?.x, "25%");
  assert.equal(c2!.overrides?.y, "25%");
  assert.equal(c2!.overrides?.color, 0x0000ff);
  assert.equal(c2!.overrides?.rotateZ, -15);
  assert.equal(c2!.overrides?.opacity, 0);
  assert.equal(getEffectiveDanmuAtTime(template, c2!, 5000).opacity, 0);
  assert.equal(getEffectiveDanmuAtTime(template, c2!, 6000).opacity, 1);
  assert.equal(getEffectiveDanmuAtTime(template, c2!, 7000).opacity, 0);

  // Round-trip schema & real public/bas.js parseBas check (including pure black strokeWidth > 0)
  const serialized = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_ass_import",
    name: "ASS Import",
    assets: assets.assets,
    bins: assets.bins,
    tracks: timeline.rootTracks
  });
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(serialized)));
  const reopenedDanmus = reopened.assets.flatMap(a => (a.type === "audio-file" ? [] : [a.danmu]));
  const bas = compileTimelineToBas(reopened.tracks, reopenedDanmus);
  const basParsed = parseBas(bas);
  assert.equal(basParsed.defs.length, 3);
});

test("Issue #109 edge cases: 6-digit/decimal opaque vs minority alpha template, \\b400/\\b700, BorderStyle=3 + \\bord, \\p1 drawings, mid-text overrides, \\an+\\r & out-of-bounds \\pos", () => {
  setActivePinia(createPinia());
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();

  const ass = [
    "[Script Info]",
    "PlayResX: 0",
    "PlayResY: -10",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV",
    "Style: Main,SimHei,28,&HFFFFFF&,0,-1,1,2,0,2,10,10,20",
    "Style: BoxStyle,SimHei,28,16777215,0,400,3,6,0,2,10,10,20",
    "",
    "[Events]",
    "Format: Start, End, Style, Text",
    // 1. Multiple leading blocks + out-of-bounds \pos on fallback 384x288 PlayRes + \an8 preserved across \rBoxStyle + \b700
    "Dialogue: 0:00:01.00,0:00:03.00,Main,{\\pos(-38.4,316.8)}{\\an8\\rBoxStyle\\bord4\\b700}Out of bounds box",
    // 2. Plain opaque cue (6-digit &HFFFFFF& must stay opacity=1 even when another cue has \alpha&H80&) + mid-text highlight must not clobber whole cue color/size
    "Dialogue: 0:00:03.00,0:00:05.00,Main,{\\c&H00D7FF&\\fs36}Primary gold\\N{\\c&H0000FF&\\fs18\\b400}Secondary line",
    // 3. Plain opaque cue #2
    "Dialogue: 0:00:05.00,0:00:07.00,Main,Opaque line three",
    // 4. Minority semi-transparent cue + \fad(0, 0) no-op + empty {\c} reset
    "Dialogue: 0:00:07.00,0:00:09.00,Main,{\\alpha&H80&\\c&H00FF00&\\c\\fad(0,0)}Semi-transparent line",
    // 5. Pure \p1 vector drawing line must not leak raw path coordinates as text danmaku
    "Dialogue: 0:00:09.00,0:00:10.00,Main,{\\p1}m 0 0 l 100 0 100 100 0 100{\\p0}",
    // 6. Inline \p1 icon prefix + real text after \p0 keeps only real text
    "Dialogue: 0:00:10.00,0:00:12.00,BoxStyle,{\\p1}m 0 0 l 10 10{\\p0}Clean caption"
  ].join("\n");

  const parsed = parseSubtitleFile(new TextEncoder().encode(ass), "edges.ass");
  // #130: both drawings are separate clips; neither leaks coordinates into the five text cues.
  const textCues = parsed.cues.filter(cue => !cue.path);
  assert.equal(textCues.length, 5);
  assert.equal(parsed.cues.length, 7);
  assert.ok(parsed.warnings.some(w => w.code === "assTagsStripped" && w.params?.count === 1));

  const [cue1, cue2, cue3, cue4, cue5] = textCues;
  // Fallback PlayRes 384x288: -38.4 / 384 = -10%, 316.8 / 288 = 110%
  assert.equal(cue1!.style?.x, "-10%");
  assert.equal(cue1!.style?.y, "110%");
  // \an8 must survive \rBoxStyle!
  assert.equal(cue1!.style?.anchorX, 0.5);
  assert.equal(cue1!.style?.anchorY, 0);
  // BorderStyle=3 on BoxStyle must keep strokeWidth=0 even after \bord4!
  assert.equal(cue1!.style?.strokeWidth, 0);
  // \b700 -> bold=1
  assert.equal(cue1!.style?.bold, 1);

  // Cue 2 keeps leading gold 0xffd700 & scaled fs36, not overwritten by mid-text red/fs18
  assert.equal(cue2!.text, "Primary gold\nSecondary line");
  assert.equal(cue2!.style?.color, 0xffd700);
  assert.equal(cue2!.style?.opacity, 1);

  // Cue 3 is opaque
  assert.equal(cue3!.style?.opacity, 1);

  // Cue 4 has minority alpha ~0.498, {\c} reset back to white 0xffffff, and \fad(0,0) ignored
  assert.ok(Math.abs((cue4!.style?.opacity ?? 0) - 0.498) < 0.01);
  assert.equal(cue4!.style?.color, 0xffffff);
  assert.equal(cue4!.fade, undefined);

  // Cue 5 stripped \p1 vector prefix and kept BoxStyle Bold=400 -> bold=0 (regular, not bold!)
  assert.equal(cue5!.text, "Clean caption");
  assert.equal(cue5!.style?.bold, 0);
  assert.equal(cue5!.style?.strokeWidth, 0);

  // Import into timeline: majority opacity is 1 (4 opaque cues vs 1 semi-transparent cue)
  const imported = timeline.importSubtitleCues(parsed.cues, { name: "EdgeASS" });
  const template = danmu.danmus[0]!;
  assert.equal(template.opacity, 1);

  const track = timeline.rootTracks.find(t => t.id === imported.trackId)!;
  const clips = track.clips as TimelineResourceClip[];
  assert.equal(getEffectiveDanmuAtTime(template, clips[2]!, 5500).opacity, 1);
  assert.ok(Math.abs((getEffectiveDanmuAtTime(template, clips[3]!, 7500).opacity ?? 0) - 0.498) < 0.01);

  // Compiled BAS with out-of-bounds percentages passes real public/bas.js
  const bas = compileTimelineToBas(timeline.rootTracks, danmu.danmus);
  assert.equal(parseBas(bas).defs.length, 7);
});

const parseDialogue = (text: string) => parseAss(String.raw`[Script Info]
PlayResX: 800
PlayResY: 400
[Events]
Format: Start, End, Text
Dialogue: 0:00:00.00,0:00:02.00,${text}`);

test("#130: move uses PlayRes, first position wins, holds and time bounds are explicit", () => {
  for (const suffix of ["", ",0,0", ",-25,2099", ",2500,-100"]) {
    const cue = parseDialogue(`{\\move(-80,20,400,200${suffix})\\pos(0,0)}move`).cues[0]!;
    assert.equal(cue.style?.x, "-10%");
    assert.equal(cue.style?.y, "5%");
    assert.deepEqual(cue.animation?.keyframes.map(k => [k.timeMs, k.properties.x, k.properties.y]), [[2000, "50%", "50%"]]);
  }
  const delayed = parseDialogue(String.raw`{\move(80,0,160,400,1200,100.27)}A`).cues[0]!;
  assert.deepEqual(delayed.animation?.keyframes.map(k => [k.timeMs, k.properties.x, k.properties.y]), [
    [100.3, "10%", "0%"], [1200, "20%", "100%"]
  ]);
  const fixed = parseDialogue(String.raw`{\pos(200,80)\move(0,0,160,200)}B`).cues[0]!;
  assert.equal(fixed.style?.x, "25%");
  assert.equal(fixed.animation, undefined);
});

test("#130: fractional fades and motion use the same 0.1 ms boundaries on text and paths", () => {
  const parsed = parseDialogue(String.raw`{\move(0,0,800,400,100.27,1799.43)\fad(100.27,200.57)\p1}m 0 0 l 80 0 80 40 c{\p0}caption`);
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.importSubtitleCues(parsed.cues, { startTimeMs: 70.28 });
  const clips = flattenTimelineClips(timeline.rootTracks);
  assert.equal(clips.length, 2);
  for (const clip of clips) {
    assert.deepEqual(clip.keyframes?.map(k => k.timeMs), [100.3, 1799.4, 2000]);
    assert.deepEqual(clip.keyframes?.map(k => k.properties.opacity), [1, 1, 0]);
    assert.equal(clip.startTime, 70.3);
  }
  assert.equal(parseBas(compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus)).defs.length, 2);
});

test("#130: seven-argument fade keeps partial alpha, exact jumps and simultaneous motion", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const parsed = parseDialogue(String.raw`{\move(0,0,800,0)\fade(192,0,128,250,250,1250,1250)}Step`);
  const result = timeline.importSubtitleCues(parsed.cues);
  const clip = flattenTimelineClips(timeline.rootTracks).find(c => c.id === result.clipIds[0])!;
  const frames = clip.keyframes!;
  assert.deepEqual(frames.filter(k => k.interpolation === "step").map(k => k.timeMs), [250, 1250]);
  assert.ok(frames.every((k, i) => k.timeMs > (frames[i - 1]?.timeMs ?? 0)));
  for (const [ms, alpha] of [[0, 192], [249.9, 192], [250, 0], [750, 0], [1250, 128], [2000, 128]] as const) {
    const value = getEffectiveDanmuAtTime(useDanmuStore().danmus[0]!, clip, ms);
    assert.ok(Math.abs(value.opacity! - (1 - alpha / 255)) < 0.0001);
    assert.ok(Math.abs(parseFloat(String(value.x)) - ms / 20) < 0.001);
  }
  const gradual = parseDialogue(String.raw`{\fade(300,32,-1,0,500,1250,2200)}Soft`).cues[0]!;
  assert.equal(gradual.animation?.initial.opacity, 0);
  assert.deepEqual(gradual.animation?.keyframes.map(k => k.timeMs), [500, 1250, 2000]);
  assert.ok(Math.abs(gradual.animation!.keyframes[0]!.properties.opacity! - 223 / 255) < 0.0001);
  assert.equal(gradual.animation?.keyframes[2]?.properties.opacity, 1);
  const roundTrip = convertParsedBas(parseBas(compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus)));
  assert.deepEqual(roundTrip.warnings, []);
  assert.deepEqual(roundTrip.objects[0]?.keyframes.filter(k => k.interpolation === "step").map(k => k.timeMs), [250, 1250]);
});

test("#130: parallel scale axes use one shared curve and the previous scale on a later single axis", () => {
  const together = parseDialogue(String.raw`{\t(2,\fscx200)\t(2,\frz45)\t(2,\fscy200)}scale`);
  assert.deepEqual(together.warnings, []);
  const frames = together.cues[0]!.animation!.keyframes;
  assert.equal(frames.length, 1);
  assert.equal(frames[0]!.properties.scale, 2);
  assert.match(frames[0]!.easing!, /^cubic-bezier/);
  const later = parseDialogue(String.raw`{\t(0,1000,\fscx200\fscy200)\t(1000,2000,\fscx50)}scale`);
  assert.equal(later.warnings[0]?.code, "assTagsStripped");
  assert.deepEqual(later.cues[0]!.animation!.keyframes.map(f => f.properties.scale), [2, 1]);
});

test("#130: trailing drawing paint and comments stay local and do not recolor earlier text", () => {
  const result = parseDialogue(String.raw`{\c&H0000FF&}red{\1c&H00FF00&\1a&H80&\3c&HFF0000&\3a&H40&\bord0.25\p4}m 0 0 {square}l 1 0 1 1 0 1 c{\p0}`);
  const [caption, shape] = result.cues;
  assert.equal(caption?.text, "red");
  assert.equal(caption?.style?.color, 0xff0000);
  assert.equal(caption?.style?.opacity, 1);
  assert.equal(caption?.style?.strokeWidth, 0);
  assert.equal(shape?.path?.fillColor, 0x00ff00);
  assert.equal(shape?.path?.fillAlpha, 0.498);
  assert.equal(shape?.path?.borderColor, 0x0000ff);
  assert.equal(shape?.path?.borderAlpha, 0.749);
  assert.equal(shape?.path?.borderWidth, 0.25 * Math.ceil(100 / 0.375));
  assert.equal(shape?.path?.width, "0.0469%");
  assert.deepEqual(result.warnings.filter(w => w.code !== "overlaps"), []);
});

test("#130: static and animated ASS axes, style resets, sequential transforms and unsupported tags", () => {
  const result = parseAss(String.raw`[V4+ Styles]
Format: Name, ScaleX, ScaleY, Angle
Style: Base,125,125,20
[Events]
Format: Start, End, Style, Text
Dialogue: 0:00:00.00,0:00:02.00,Base,{\frx20\fry-15\fr30\fscx200\fscy50}A
Dialogue: 0:00:02.00,0:00:04.00,Base,{\frx30\fry30\fr30\fscx300\fscy40\frx\fry\frz\fscx\fscy}B
Dialogue: 0:00:04.00,0:00:06.00,Base,{\t(0,1000,2,\1c&H0000FF&\1a&H80&\frx25\fry-40\frz-30\fscx200\fscy200)\t(1000,2000,\fr60\alpha&H00&\c&H00FF00&)}C
Dialogue: 0:00:06.00,0:00:08.00,Base,{\t(\fs30\bord4\blur2\frz40)}D`);
  assert.deepEqual(result.cues.map(({ style: s }) => [s?.scale, s?.rotateX, s?.rotateY, s?.rotateZ]), [
    [1, 20, -15, -30], [1.25, 0, 0, -20], [1.25, 0, 0, -20], [1.25, 0, 0, -20]
  ]);
  assert.deepEqual(result.warnings, [{ code: "assTagsStripped", params: { count: 2 } }]);
  const frames = result.cues[2]!.animation!.keyframes;
  assert.deepEqual(frames.map(f => f.timeMs), [1000, 2000]);
  assert.match(frames[0]!.easing!, /^cubic-bezier/);
  assert.deepEqual(frames[0]!.properties, { color: 0xff0000, opacity: 0.498, rotateX: 25, rotateY: -40, rotateZ: 30, scale: 2 });
  assert.equal(frames[1]!.properties.color, 0x00ff00);
  assert.equal(frames[1]!.properties.rotateZ, -60);
  assert.equal(frames[1]!.properties.opacity, 1);
  assert.equal(frames[1]!.easing, "linear");
  assert.deepEqual(result.cues[3]?.animation?.keyframes[0]?.properties, { rotateZ: -40 });
});

test("#130: accelerated transforms fit native easing, extreme exponents use finite subdivisions", () => {
  for (const power of [0.1, 0.25, 0.5, 0.8, 1, 1.3, 2, 2.8, 3, 3.31, 4, 10]) {
    const parsed = parseDialogue(`{\\t(${power},\\frz90)}turn`);
    assert.deepEqual(parsed.warnings, []);
    const frames = parsed.cues[0]!.animation!.keyframes;
    if (power >= 0.25 && power <= 4) {
      assert.equal(frames.length, 1);
      const easing = frames[0]!.easing!;
      assert.ok(isValidEasing(easing));
      if (power === 1) assert.equal(easing, "linear");
      else assert.match(easing, /^cubic-bezier/);
      for (let i = 1; i <= 100; i++) {
        assert.ok(Math.abs(evaluateEasing(easing, i / 100) - (i / 100) ** power) < 0.01, `${power}: ${easing}`);
      }
    } else assert.ok(frames.length > 1 && frames.length <= 128);
    assert.equal(frames[frames.length - 1]?.properties.rotateZ, -90);
  }
});

test("#130: p1/p2/p4 drawing geometry, alignment, baseline, local paint, cubic groups, tiny bounds and invalid splines", () => {
  for (const p of [1, 2, 4]) {
    const scale = 2 ** (p - 1);
    const box = [80, 0, 80, 40, 0, 40].map(v => v * scale).join(" ");
    const parsed = parseDialogue(`{\\an5\\pos(400,200)\\pbo8\\bord2\\1c&H0000FF&\\alpha&H80&\\3a&H40&\\3c&HFF0000&\\p${p}}m 0 0 l ${box} c`);
    assert.deepEqual(parsed.warnings, []);
    const cue = parsed.cues[0]!;
    assert.equal(cue.style?.x, "44.875%");
    assert.equal(cue.style?.y, "46.75%");
    assert.equal(cue.path?.width, "10.25%");
    assert.equal(cue.path?.viewBox, "-1 -1 82 42");
    assert.equal(cue.path?.fillColor, 0xff0000);
    assert.equal(cue.path?.borderColor, 0x0000ff);
    assert.equal(cue.path?.fillAlpha, 0.498);
    assert.equal(cue.path?.borderAlpha, 0.749);
    assert.equal(cue.path?.borderWidth, 2);
  }
  const compound = parseDialogue(String.raw`{\an7\p4}m 0 0 l 1 1 m 0 0 b 0 1 1 1 1 0 1 1 0 1 0 0 n 0 0 l 1 0 c`);
  const path = compound.cues[0]?.path;
  assert.ok(path);
  assert.equal(path.d.replace(/[^A-Z]/g, ""), "MLZMCCMLZ");
  assert.match(path.viewBox, /^\S+ \S+ \S+ \S+$/);
  assert.ok(Number(path.viewBox.split(" ")[2]) >= 1);
  assert.equal(path.width, "0.0156%");
  const partial = parseDialogue(String.raw`{\an7\pos(0,0)\pbo-.5\bord.5\p 2}m -1 -1 l 3 -1 s 2 1 3 2 4 1 p 3 2 l 3 3 c`);
  assert.equal(partial.warnings[0]?.code, "assTagsStripped");
  assert.equal(partial.cues[0]?.path?.d, "M-0.5 -0.5 L1.5 -0.5 L1.5 1.5 Z");
  assert.equal(partial.cues[0]?.path?.viewBox, "-0.75 -0.75 2.5 2.5");
  assert.equal(partial.cues[0]?.style?.y, "-0.125%");
  for (const bad of ["m 0 0 s 1 2 3 4 5 6 p 2 4", "m 1 2 b 1 2", "l 1 2", 'm 1 2 l 1 3\"']) {
    const result = parseDialogue(`{\\p1}${bad}{\\p0}safe`);
    assert.deepEqual(result.cues.map(c => c.text), ["safe"]);
    assert.equal(result.warnings[0]?.code, "assTagsStripped");
  }
});

test("#130: concurrent move, alpha and power curves share one clock, drawings share resources, schema and BAS round trip", () => {
  setActivePinia(createPinia());
  const parsed = parseAss(String.raw`[Script Info]
PlayResX: 800
PlayResY: 400
[Events]
Format: Start, End, Text
Dialogue: 0:00:00.00,0:00:02.00,{\an7\move(80,0,480,200)\fad(500,0)\p1}m 0 0 l 80 0 80 40 0 40 c
Dialogue: 0:00:00.00,0:00:02.00,{\move(0,0,800,400)\t(2,\frz-180)\t(0,1000,\alpha&HFF&)\t(1000,2000,\c&HFF0000&)}caption
Dialogue: 0:00:02.00,0:00:03.00,{\an3\pos(800,400)\fade(255,0,255,0,200,800,1000)\p1}m 0 0 l 80 0 80 40 0 40 c`);
  const assets = useAssetsStore();
  const timeline = useTimelineStore();
  const before = timeline.rootTracks.length;
  const imported = timeline.importSubtitleCues(parsed.cues, { startTimeMs: 100 });
  assert.equal(imported.clipIds.length, 3);
  assert.equal(timeline.rootTracks.length, before + 2);
  assert.equal(assets.assets.length, 2);
  const drawings = timeline.rootTracks.find(t => t.id === imported.pathTrackId)!.clips as TimelineResourceClip[];
  assert.equal(drawings[0]!.resourceId, drawings[1]!.resourceId);
  const [vector, text] = ["path", "text"].map(type => useDanmuStore().danmus.find(d => d.type === type)!);
  assert.equal(getEffectiveDanmuAtTime(vector!, drawings[0]!, 1100).x, "35%");
  assert.equal(getEffectiveDanmuAtTime(vector!, drawings[0]!, 350).opacity, 0.5);
  assert.equal(getEffectiveDanmuAtTime(vector!, drawings[1]!, 2200).opacity, 0.5);
  assert.equal(getEffectiveDanmuAtTime(vector!, drawings[1]!, 2200).x, "90%");
  assert.equal(getEffectiveDanmuAtTime(vector!, drawings[1]!, 2200).y, "90%");
  const caption = timeline.rootTracks.find(t => t.id === imported.trackId)!.clips[0] as TimelineResourceClip;
  for (let ms = 0; ms <= 2000; ms += 25) {
    const dm = getEffectiveDanmuAtTime(text!, caption, ms + 100);
    assert.ok(Math.abs(parseFloat(String(dm.x)) - ms / 20) < 0.001);
    assert.ok(Math.abs(dm.rotateZ! - 180 * (ms / 2000) ** 2) < 0.25);
    assert.ok(Math.abs(dm.opacity! - Math.max(0, 1 - ms / 1000)) < 0.001);
  }
  const saved = serializeProjectData(normalizeProjectData({
    version: PROJECT_VERSION, id: "ass", name: "ASS", assets: assets.assets, bins: [], tracks: timeline.rootTracks
  }));
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(saved)));
  const bas = compileTimelineToBas(reopened.tracks, reopened.assets.flatMap(a => a.type === "audio-file" ? [] : [a.danmu]));
  const result = convertParsedBas(parseBas(bas));
  assert.equal(result.objects.length, 3);
  assert.deepEqual(result.warnings, []);
});

test("#130: legacy SSA custom Text column preserves commas, pbo and all nine alignments in path-only imports", () => {
  setActivePinia(createPinia());
  const source = String.raw`[Script Info]
PlayResX: 800
PlayResY: 400
[V4 Styles]
Format: Name, PrimaryColour, TertiaryColour, Outline, Alignment
Style: Box,255,65535,0,5
[Events]
Format: Text, Start, End, Style
` + Array.from({ length: 9 }, (_, i) => String.raw`Dialogue: {\an${i + 1}\pos(400,200)\pbo-4\p2}m 0 0 l 160 0 160 80 0 80 c,0:00:00.00,0:00:02.00,Box`).join("\n");
  const parsed = parseSubtitleFile(new TextEncoder().encode(source), "boxes.ssa");
  assert.equal(parsed.cues.length, 9);
  for (const [i, cue] of parsed.cues.entries()) {
    assert.equal(cue.path?.fillColor, 0xff0000);
    assert.equal(cue.path?.borderColor, 0xffff00);
    assert.equal(cue.style?.x, `${50 - 5 * (i % 3)}%`);
    assert.equal(cue.style?.y, `${39 + Math.floor(i / 3) * 5}%`);
  }
  const timeline = useTimelineStore();
  const assets = useAssetsStore();
  const bin = assets.createBin("ASS");
  const before = timeline.rootTracks.length;
  const result = timeline.importSubtitleCues(parsed.cues, { binId: bin.id });
  assert.equal(result.trackId, result.pathTrackId);
  assert.equal(timeline.rootTracks.length, before + 1);
  assert.equal(assets.assets.length, 1);
  assert.equal(assets.assets[0]!.binId, bin.id);
  assert.equal(assets.assets[0]!.type, "path");
  assert.equal(parseBas(compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus)).defs.length, 9);
});

test("#130: mixed import fails atomically for invalid easing, missing bin or failed second asset write", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const timeline = useTimelineStore();
  const danmu = useDanmuStore();
  const old = timeline.importSubtitleCues(parseDialogue("prior").cues);
  const cues = parseDialogue(String.raw`{\move(0,0,40,40)\p1}m 0 0 l 10 0 10 10 c{\p0}caption`).cues;
  const snapshot = () => JSON.stringify([timeline.rootTracks, assets.assets, timeline.selectedClipId, danmu.selectedId]);
  const initial = snapshot();
  const invalid = structuredClone(cues);
  invalid[1]!.animation!.keyframes[0]!.easing = "invalid";
  assert.throws(() => timeline.importSubtitleCues(invalid), /easing/);
  assert.equal(snapshot(), initial);
  assert.throws(() => timeline.importSubtitleCues(cues, { binId: "missing" }), /Unknown bin/);
  assert.equal(snapshot(), initial);
  const unsubscribe = assets.$onAction(({ name, args }) => {
    if (name === "upsertAsset" && args[0].type === "path") throw new Error("insert failed");
  });
  try {
    assert.throws(() => timeline.importSubtitleCues(cues), /insert failed/);
    assert.equal(snapshot(), initial);
    assert.equal(danmu.selectedId, old.templateResourceId);
  } finally {
    unsubscribe();
  }
});

test("#130: nested groups respect ancestor locks and roll both tracks into the group duration", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const cues = parseDialogue(String.raw`{\move(0,0,40,40)\p1}m 0 0 l 10 0 10 10 c{\p0}caption`).cues;
  timeline.loadTimeline([{
    id: "outer", type: "danmu", visible: true, muted: false, locked: true, name: "outer", clips: [{
      kind: "group", id: "group", name: "group", startTime: 200, duration: 0, trackId: "outer", tracks: []
    }]
  }]);
  timeline.enterGroup("group");
  assert.throws(() => timeline.importSubtitleCues(cues));
  assert.equal(useAssetsStore().assets.length, 0);
  timeline.leaveGroup();
  timeline.toggleTrackLock("outer");
  timeline.enterGroup("group");
  const imported = timeline.importSubtitleCues(cues, { startTimeMs: 400 });
  assert.equal(imported.clipIds.length, 2);
  assert.equal(timeline.rootTracks[0]?.clips[0]?.duration, 2400);
  assert.deepEqual(flattenTimelineClips(timeline.rootTracks).map(c => c.startTime), [600, 600]);
});
