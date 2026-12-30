import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { compileTimelineToBas, computeBasCodeStats, type BasDiagnostic, type BasExportClip } from "../src/core/compiler";
import { analyzeConcurrencyTimeline, profileBasExport, type BasExportRange } from "../src/core/basProfiler";
import { parseBas } from "./helpers/basParser";

const track = (clips: TimelineClip[], id = "lane"): TimelineTrack => ({
  id, name: id, type: "danmu", visible: true, muted: false, locked: false, clips
});

const clip = (id: string, startTime: number, duration: number, extra: Partial<TimelineResourceClip> = {}): TimelineResourceClip => ({
  kind: "resource", id, resourceId: id, trackId: "lane", startTime, duration, ...extra
});

test("#138: ranges identify the actual clipped, resolved instances without changing BAS or project data", () => {
  const resources: AnyDanmu[] = [{ id: "base", type: "text", content: "Base" }];
  const tracks = [track([{
    kind: "group", id: "g", trackId: "outer", startTime: 5000, duration: 3000,
    tracks: [track([clip("c", 250, 2000, { resourceId: "base", overrides: { content: "Instance" } })])]
  }], "outer")];
  const before = structuredClone({ tracks, resources });
  const options = {
    scope: "workArea" as const, activeGroupPath: ["g"], workArea: { startMs: 500, endMs: 2000 }, rebaseToZero: true
  };
  const output: BasExportClip[] = [];
  const code = compileTimelineToBas(tracks, resources, {
    ...options, onRange: (_id, _start, _end, item) => output.push(item)
  });
  assert.equal(code, compileTimelineToBas(tracks, resources, options));
  assert.equal(parseBas(code).defs.length, 1);
  assert.deepEqual({ tracks, resources }, before);
  assert.equal(output[0]?.clip.startTime, 5500);
  assert.equal(output[0]?.clip.duration, 1500);
  assert.equal(output[0]?.rebaseOffsetMs, 5500);
  assert.deepEqual(output[0]?.resource, { ...resources[0], content: "Instance", parentId: undefined });
});

const inspect = (tracks: TimelineTrack[], resources: AnyDanmu[], options: Parameters<typeof compileTimelineToBas>[2] = {}) => {
  const ranges: BasExportRange[] = [];
  const diagnostics: BasDiagnostic[] = [];
  const code = compileTimelineToBas(tracks, resources, {
    ...options,
    onDiagnostic: diag => diagnostics.push(diag),
    onRange: (clipId, startLine, endLine, item) => ranges.push({ clipId, startLine, endLine, ...item })
  });
  assert.deepEqual(diagnostics.filter(d => d.severity !== "warning"), []);
  assert.equal(code, compileTimelineToBas(tracks, resources, options));
  const parsed = code ? parseBas(code) : { defs: [], sets: [] };
  const profile = profileBasExport(code, ranges, parsed.sets);
  assert.equal(profile.concurrency.totalDefs, parsed.defs.length);
  assert.equal(profile.clips.reduce((sum, c) => sum + c.charCount, 0), code.length);
  return { ...profile, code, diagnostics };
};

for (const format of ["readable", "compact"] as const) {
  test(`#138/#203: ${format} attributes each template to its own instances and preserves projected load`, () => {
    const resources: AnyDanmu[] = [
      { id: "p", type: "path", d: `M0 0${" L0 1 L2 2".repeat(1100)}Z`, viewBox: "0 0 2 2" },
      { id: "b", type: "button", text: "Open", scale: 2 },
      { id: "t", type: "text", content: "let a=tpl_0()", strokeWidth: 1 }
    ];
    const items = Array.from({ length: 16 }, (_, i) => clip(`c${i}`, 500, 1500, {
      resourceId: i < 8 ? "p" : "b", threeD: i < 8, z: 1,
      keyframes: [{ id: `k${i}`, timeMs: 500, properties: { x: "70%" } }]
    }));
    items.unshift(clip("t", 500, 1000));
    const tracks = [track(items)];
    const options = { format, scope: "selection" as const, selectedClipIds: items.map(c => c.id), rebaseToZero: true };
    const plain = inspect(tracks, resources, options);
    const result = inspect(tracks, resources, { ...options, dedupeTemplates: true });
    const stats = computeBasCodeStats(result.code);
    assert.ok((stats.templateCount ?? 0) >= 3);
    assert.equal(stats.objectCount, 33);
    assert.equal(result.concurrency.peakRootTimeMs, 500);
    assert.deepEqual({ ...result.concurrency, peakClipIds: result.concurrency.peakClipIds.sort() },
      { ...plain.concurrency, peakClipIds: plain.concurrency.peakClipIds.sort() });
    for (const row of result.clips) {
      const original = plain.clips.find(c => c.clipId === row.clipId)!;
      assert.equal(row.defCount, original.defCount);
      assert.equal(row.setCount, original.setCount);
      if (row.type === "text") assert.equal(row.charCount, original.charCount);
      assert.equal(row.sharePercent, row.charCount * 100 / result.code.length);
    }
    assert.ok(result.top.every(c => c.type === "path" && c.charCount >= 11000 / 8 && c.charCount < 10000));
    assert.equal(plain.warnings.filter(w => w.code === "heavySingleClip").length, 8);
    assert.deepEqual(result.warnings.map(w => w.code), Array(8).fill("buttonMissingTarget"));
  });

  test(`#138/#203: ${format} counts separators even when no template meets the savings threshold`, () => {
    const resources: AnyDanmu[] = [{ id: "a", type: "button" }, { id: "b", type: "text" }];
    const tracks = [track([clip("a", 0, 1000), clip("b", 200, 1000)])];
    assert.deepEqual(inspect(tracks, resources, { format, dedupeTemplates: true }), inspect(tracks, resources, { format }));
  });

  test(`#138: ${format} quantizes lifetime independently of the rounded start delay`, () => {
    const tracks = [track([clip("a", 1000.04, 1000.04), clip("b", 2000, 100)])];
    const result = inspect(tracks, [{ type: "text", id: "a" }, { type: "text", id: "b" }], { format });
    assert.match(result.code, /duration\s*=\s*2\.0001s/);
    assert.equal(result.clips.find(row => row.clipId === "a")!.outputEndMs, 2000.1);
    assert.equal(result.concurrency.peakActiveNodes, 2);
    assert.equal(result.concurrency.peakTimeMs, 2000);
  });

  test(`#138: ${format} counts both rig types and actual animation units, including compact chains`, () => {
    const resources: AnyDanmu[] = [
      { id: "title", type: "text", name: "Title", content: "base" },
      { id: "button", type: "button", text: "Go", scale: 2, target: { seek: { timeMs: 0 } } },
      { id: "path", type: "path", d: `M0 0${" L0 1 L2 2".repeat(1100)}Z`, viewBox: "0 0 2 2" }
    ];
    const move = [{ id: "k", timeMs: 500, properties: { x: "40%" } }];
    const tracks = [
      track([clip("title", 0, 1000, { overrides: { content: '😃 "then set a{}"\ndef text b{}' } })]),
      track([clip("button", 0, 2000, { trackId: "b", keyframes: move })], "b"),
      track([clip("path", 1000, 1000, { trackId: "p", threeD: true, z: 3, keyframes: move })], "p")
    ];
    const { code, clips, concurrency, warnings } = inspect(tracks, resources, { format });
    assert.match(code, /_cam/);
    assert.match(code, /_scale/);
    assert.equal(clips[0]!.clipId, "path");
    assert.ok(clips.every((c, i) => i === 0 || c.charCount <= clips[i - 1]!.charCount));
    const title = clips.find(c => c.clipId === "title")!;
    assert.equal(title.clipLabel, 'Title · 😃 "then set a{}"');
    assert.equal(title.charCount, code.indexOf("\ndef text ") + 1);
    assert.equal(title.sharePercent, title.charCount * 100 / code.length);
    assert.equal(title.setCount, 0);
    assert.equal(title.defCount, 1);
    // The scale rig emits a move and an empty 1.5 s hold.
    assert.equal(clips.find(c => c.clipId === "button")!.setCount, 2);
    assert.equal(clips.find(c => c.clipId === "button")!.defCount, 2);
    assert.equal(clips[0]!.defCount, 2);
    assert.equal(clips[0]!.setCount, code.slice(-clips[0]!.charCount).match(/\bset /g)?.length);
    assert.equal(concurrency.totalSets, clips[0]!.setCount + 2);
    assert.equal(concurrency.rigCount, 2);
    assert.equal(concurrency.peakActiveNodes, 4);
    assert.equal(concurrency.averageActiveNodes, 3.5);
    assert.equal(concurrency.peakTimeMs, 1000);
    assert.deepEqual(concurrency.peakClipIds.sort(), ["button", "path"]);
    assert.deepEqual(concurrency.buckets.map(b => b.peakNodes), [...Array(30).fill(3), ...Array(30).fill(4)]);
    assert.deepEqual(warnings.map(w => [w.code, w.clipId]), [["heavySingleClip", "path"]]);
  });
}

test("#138: nested selection, hidden/disabled/audio exclusion, zero duration and sub-bucket overlap", () => {
  const resources: AnyDanmu[] = [{ id: "s", type: "text", content: "Same" }];
  const item = (id: string, start: number, duration: number) => clip(id, start, duration, { resourceId: "s" });
  const tracks = [track([{
    kind: "group", id: "outer", trackId: "main", startTime: 10000, duration: 5000,
    tracks: [
      track([item("a", 300, 2000), item("zero", 1000, 0), item("ignored", 4000, 1000)]),
      track([item("b", 1333.3, 0.1), { ...item("off", 500, 700), disabled: true }], "other"),
      { ...track([item("hid", 300, 500)], "hide"), visible: false },
      { ...track([item("sound", 500, 500)], "audio"), type: "audio" as const }
    ]
  }], "main")];
  for (const rebaseToZero of [true, false]) {
    const { concurrency: c } = inspect(tracks, resources, {
      scope: "selection", activeGroupPath: ["outer"], selectedClipIds: ["a", "b", "zero", "off", "hid", "sound"], rebaseToZero
    });
    assert.equal(c.totalDefs, 3);
    assert.equal(c.peakActiveNodes, 2);
    assert.equal(c.peakTimeMs, rebaseToZero ? 1033.3 : 11333.3);
    assert.equal(c.peakRootTimeMs, 11333.3);
    assert.deepEqual(c.peakClipIds.sort(), ["a", "b"]);
    assert.equal(c.buckets.length, 60);
    const peak = c.buckets.find(b => b.peakNodes === 2)!;
    assert.ok(peak.startMs <= c.peakTimeMs && c.peakTimeMs < peak.endMs);
    assert.equal(peak.peakTimeMs, c.peakTimeMs);
    assert.ok(Math.abs(c.averageActiveNodes - 2000.1 / c.durationMs) < 1e-10);
  }
});

test("#138: parent warnings distinguish both truncations and disappear when cropped to the parent", () => {
  const resources: AnyDanmu[] = [{ id: "p", type: "text", content: "Parent" }];
  const child = (id: string, start: number, duration: number) => clip(id, start, duration, { resourceId: "p", parentClipId: "p" });
  const tracks = [track([clip("p", 200, 500)]), track([{
    kind: "group", id: "g", trackId: "outer", startTime: 100, duration: 700,
    tracks: [track([child("first", 0, 300), child("last", 300, 400), child("both", 0, 700), child("ok", 100, 500)])]
  }], "outer")];
  assert.deepEqual(inspect(tracks, resources).warnings.map(w => [w.clipId, w.code, w.params.reason]), [
    ["first", "parentLifecycleOutOfRange", "early"], ["last", "parentLifecycleOutOfRange", "late"],
    ["both", "parentLifecycleOutOfRange", "both"]
  ]);
  const cropped = inspect(tracks, resources, {
    scope: "workArea", rebaseToZero: true, workArea: { startMs: 200, endMs: 700 }
  });
  assert.deepEqual(cropped.warnings, []);
  assert.equal(cropped.concurrency.peakRootTimeMs, 200);
  assert.equal(cropped.concurrency.peakTimeMs, 0);
  assert.equal(cropped.concurrency.peakActiveNodes, 4);
});

test("#138: missing targets, aliases, font deduplication by first affected instance and path sizing", () => {
  const resources: AnyDanmu[] = [
    { id: "t", type: "text", fontFamily: " 'Rose' ,rose,黑体,微软雅黑,宋体,仿宋,楷体,Arial,sans-serif,serif,monospace" },
    { id: "b", type: "button", text: "Go" }, { id: "p", type: "path", d: "M1 2L3 4" }
  ];
  const items: [string, string, Partial<AnyDanmu>][] = [
    ["t", "first", {}], ["t", "second", { fontFamily: "ROSE,Another,SimHei" }],
    ["t", "third", { fontFamily: "Microsoft YaHei,SimSun,KaiTi,FangSong" }],
    ["b", "absent", {}], ["b", "avZero", { target: { av: { av: 0 } } }],
    ["b", "empty", { target: { av: {} } }], ["b", "badSeason", { target: { bangumi: { seasonId: -1 } } }],
    ["b", "video", { target: { av: { bvid: "BV1ab411c7Xd" } } }], ["b", "number", { target: { av: { av: 123 } } }],
    ["b", "series", { target: { bangumi: { seasonId: 42 } } }], ["b", "zero", { target: { seek: { timeMs: 0 } } }],
    ["p", "width", { width: "90%" }], ["p", "height", { height: 40, viewBox: "" }],
    ["p", "auto", {}], ["p", "ok", { width: 30, viewBox: "0 0 22 33" }]
  ];
  const { warnings, clips, top } = inspect([track(items.map(([resourceId, id, overrides], i) =>
    clip(id, i * 100, 100, { resourceId, overrides })))], resources);
  assert.equal(top.length, 8);
  assert.deepEqual(top, clips.slice(0, 8));
  assert.deepEqual(warnings.filter(w => w.code === "buttonMissingTarget").map(w => w.clipId),
    ["absent", "avZero", "empty", "badSeason"]);
  assert.deepEqual(warnings.filter(w => w.code === "pathSizeWithoutViewBox").map(w => w.clipId), ["width", "height"]);
  assert.deepEqual(warnings.filter(w => w.code === "nonStandardFontFamily").map(w => [w.clipId, w.params]), [
    ["first", { name: "Rose", count: 2 }], ["second", { name: "Another", count: 1 }]
  ]);
});

test("#138: thresholds are inclusive, empty timelines are finite and touching fractional spans never overlap", () => {
  const resources: AnyDanmu[] = [{ id: "r", type: "text", content: "A" }];
  const items = Array.from({ length: 80 }, (_, i) => clip(`n${i}`, 500, 1000, { resourceId: "r" }));
  assert.deepEqual(inspect([track(items.slice(1))], resources).warnings, []);
  const dense = inspect([track(items)], resources);
  assert.deepEqual(dense.warnings, [{ code: "highPeakConcurrency", severity: "warning", timeMs: 500, params: { count: 80 } }]);
  assert.deepEqual(inspect([track(items)], resources, { dedupeTemplates: true }).warnings, dense.warnings);
  const single = [track([clip("r", 0, 100)])];
  const baseLength = inspect(single, resources).code.length;
  for (const chars of [9999, 10000]) {
    const result = inspect(single, [{ id: "r", type: "text", content: "A".repeat(chars - baseLength + 1) }]);
    assert.equal(result.code.length, chars);
    assert.equal(result.warnings.length, chars === 10000 ? 1 : 0);
  }
  const empty = inspect([], []).concurrency;
  assert.equal(empty.averageActiveNodes, 0);
  assert.equal(empty.buckets.length, 60);
  assert.deepEqual(empty.peakClipIds, []);
  const sliced = analyzeConcurrencyTimeline(Array.from({ length: 60 }, (_, i) => ({
    ...dense.clips[0]!, clipId: String(i), outputStartMs: i / 10, outputEndMs: (i + 1) / 10, defCount: i % 2 + 1
  })));
  assert.equal(sliced.peakActiveNodes, 2);
  assert.equal(sliced.peakTimeMs, 0.1);
  assert.deepEqual(sliced.buckets.map(b => b.peakNodes), Array.from({ length: 60 }, (_, i) => i % 2 + 1));
});
