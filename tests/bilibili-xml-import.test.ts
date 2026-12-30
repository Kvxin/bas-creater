import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { parseBilibiliXml, prepareXmlImport, type XmlImportOptions } from "../src/core/bilibiliXmlImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { evaluateEasing } from "../src/core/easing";
import { getEffectiveDanmuAtTime } from "../src/core/keyframes";
import { normalizeProjectData, serializeProjectData, PROJECT_VERSION } from "../src/core/projectSchema";
import { flattenTimelineClips } from "../src/core/timelineGroups";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const d = (mode: number, text: string, time = 0) => `<d p="${time},${mode},28,1193046,0,0,hash,999">${text}</d>`;
const read = (xml: string) => parseBilibiliXml(Buffer.from(`<i>${xml}</i>`));
const plan = (xml: string, options: XmlImportOptions = {}) => prepareXmlImport(read(xml), options, parseBas);
const textOf = (item: Awaited<ReturnType<typeof plan>>["items"][number]) => {
  const object = item.objects[0]!;
  assert.equal(object.resource.type, "text");
  return { ...object.resource, frames: object.keyframes, duration: object.durationMs };
};
const roundTrip = (expected: number) => {
  const { assets, bins } = useAssetsStore();
  const tracks = useTimelineStore().rootTracks;
  const json = serializeProjectData(
    normalizeProjectData({ version: PROJECT_VERSION, id: "xml", name: "xml", assets, bins, tracks })
  );
  const reopened = normalizeProjectData(JSON.parse(JSON.stringify(json)));
  const errors: string[] = [];
  const code = compileTimelineToBas(reopened.tracks, reopened.danmus, { onError: message => errors.push(message) });
  assert.deepEqual(errors, []);
  assert.equal(parseBas(code).defs.length, expected);
  assert.doesNotMatch(code, /obj_encoded_/);
  return code;
};

test("XML: single-pass references, bare ampersands, CDATA, comments, controls and recovery after bad rows", () => {
  const data = read(
    `<!--${d(1, "skip")}--><d id='p' a="a>b" p = '0.1234,1,28,0'>` +
      `A & B &amp;lt; &lt;&gt;&quot;&apos;&#65;&#x1F600;&#0;\x80<![CDATA[&lt; </d>]]></d>` +
      `<d p='no'>bad</d><d p="0,1,25,0">unclosed` +
      d(5, "ok") +
      d(8, "code")
  );
  assert.deepEqual(
    data.entries.map(row => [row.stimeMs, row.text]),
    [
      [123.4, `A & B &lt; <>"'A😀&lt; </d>`],
      [0, "ok"]
    ]
  );
  assert.equal(data.warnings.malformedEntry, 2);
  assert.equal(data.warnings.unsupportedMode, 1);
  assert.deepEqual(data.counts, { bas: 0, advanced: 0, scroll: 1, fixed: 1 });
  assert.deepEqual(data.modeCounts, { 1: 1, 5: 1 });
});

test("XML: report unterminated opening tags and recover at the next entry", async () => {
  const data = read(
    `<d p="0,1,28,0>bad quote</d>` + d(5, "first") +
    `<d p='1,7,28,0'` + d(1, "second", 2) + `<d p="3,9,28,0"`
  );
  assert.equal(data.warnings.malformedEntry, 3);
  assert.deepEqual(data.entries.map(row => row.text), ["first", "second"]);
  const batch = await prepareXmlImport(data, {}, parseBas);
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "recovered" });
  roundTrip(2);
});

test("XML: BOM, strict UTF-8, GBK fallback and manual Shift_JIS / UTF-16", () => {
  const xml = d(5, "中文");
  for (const bytes of [Buffer.from(xml), Buffer.from("\ufeff" + xml), Buffer.from("\ufeff" + xml, "utf16le")]) {
    assert.equal(parseBilibiliXml(bytes).entries[0]?.text, "中文");
  }
  const encoded = (chars: number[]) =>
    Buffer.concat([Buffer.from('<d p="0,5,25,0">'), Buffer.from(chars), Buffer.from("</d>")]);
  const gbk = parseBilibiliXml(encoded([0xd6, 0xd0, 0xce, 0xc4]));
  assert.equal(gbk.detectedEncoding, "gbk");
  assert.equal(gbk.entries[0]?.text, "中文");
  assert.equal(parseBilibiliXml(encoded([0x93, 0xfa]), "shift_jis").entries[0]?.text, "日");
  assert.equal(parseBilibiliXml(Buffer.from(xml, "utf16le").swap16(), "utf-16be").entries[0]?.text, "中文");
});

test("M7: coordinates, raw and legacy breaks, color, rotation, shadow, font, hold, movement and fade", async () => {
  const batch = await plan(
    d(7, '[0.2,0.5,"1-0",4,"A/nB\nC &amp; D",15,-20,0.8,0.1,2000,500,"false","Arial",1]', 1.1234),
    { responsive: true, stage: "560" }
  );
  const row = textOf(batch.items[0]!);
  assert.deepEqual([row.x, row.y, row.fontSize], ["20%", "50%", "5%"]);
  assert.deepEqual([row.anchorX, row.anchorY, row.rotateZ, row.rotateY, row.color], [0, 0, 15, -20, 0x123456]);
  assert.deepEqual([row.textShadow, row.fontFamily, row.content], [0, "Arial", "A\nB\nC & D"]);
  assert.equal(row.opacity, 1);
  assert.deepEqual(
    row.frames.map(k => [k.timeMs, k.properties.x, k.properties.opacity]),
    [
      [500, "20%", 0.875],
      [2500, "80%", 0.375],
      [4000, undefined, 0]
    ]
  );
  assert.equal(row.frames[1]?.properties.y, "10%");
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "M7" });
  assert.equal(flattenTimelineClips(useTimelineStore().rootTracks)[0]?.startTime, 1123.4);
  assert.match(roundTrip(1), /fontSize = 5%/);
});

test("M7: forced units, both legacy stages, project pixels, missing tail, delay and clipped ease-out", async () => {
  const rows =
    d(7, '[336,219,"0.5",1,"pixel"]') +
    d(7, '[1,1,"1",1,"small"]') +
    d(7, '[0,0,"1",1,"late",0,0,1,1,2000,1000]') +
    d(7, '[0,0,"1",1,"cut",0,0,1,1,1500,250,1,"",false]');
  const batch = await plan(rows, { stage: "672" });
  const [a, b, c, e] = batch.items.map(textOf);
  assert.deepEqual([a?.x, a?.y, a?.fontSize, a?.opacity], ["50%", "50%", 28, 0.5]);
  assert.equal(b?.x, "100%");
  assert.equal(c?.frames.length, 0);
  assert.equal(e?.frames[1]?.timeMs, 1000);
  const last = e!.frames[1]!;
  assert.match(last.easing!, /^cubic-bezier/);
  assert.ok(Math.abs(parseFloat(String(last.properties.x)) - evaluateEasing("ease-out", 0.5) * 100) < 0.0001);
  const pixels = await plan(rows, { stage: "project", units: "pixels", canvas: { width: 1000, height: 1000 } });
  assert.equal(textOf(pixels.items[1]!).x, "0.1%");
  const ratio = await plan(d(7, '[1.2,-0.1,"1",1,"off"]'), { units: "ratio" });
  assert.equal(textOf(ratio.items[0]!).x, "120%");
  const eased = await plan(d(7, '[280,210,"1",3,"ease",0,0,560,420,1500,0,true,"",false]'), { stage: "560" });
  assert.equal(textOf(eased.items[0]!).frames[0]?.easing, "ease-out");
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "cut", group: false });
  roundTrip(4);
});

test("M7: constant speed polyline, linear truncation and invalid JSON isolation", async () => {
  const batch = await plan(
    d(7, "[broken]") +
      d(7, '[0,0,"1-0",2,"path",0,0,0,0,3000,0,1,"",0,"M0,0L140,0L140,280"]') +
      d(7, '[0,0,"1",1,"clip",0,0,1,1,2000,0,1,"",1]'),
    { stage: "560", units: "pixels" }
  );
  assert.equal(batch.warnings.malformedEntry, 1);
  assert.deepEqual(
    textOf(batch.items[0]!).frames.map(k => [k.timeMs, k.properties.x, k.properties.y, k.properties.opacity]),
    [
      [1000, "25%", "0%", 0.5],
      [2000, "25%", "33.3333%", 0]
    ]
  );
  assert.equal(textOf(batch.items[1]!).frames[0]?.properties.x, "0.0893%");
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "path" });
  roundTrip(2);
});

test("M9: exact stime, independent parsing, local parent names, internal reveal and cursor offset", async () => {
  const script = `def text r { content = &quot;BAS&quot; duration = 3s }\ndef button b { text = &quot;button&quot; parent = &quot;r&quot; }`;
  const raw =
    d(9, script, 1.2501) +
    d(9, "def ???", 2) +
    d(9, script, 2.5002) +
    d(
      9,
      `<![CDATA[def path p { d = "M0 0L10 10" alpha = 0 duration = 4s } set p {} 0.25s then set p { alpha = 1 } 0s]]>`,
      3
    );
  assert.equal(read(raw).entries[0]?.text, script.replace(/&quot;/g, '"'));
  const batch = await plan(raw);
  assert.deepEqual(
    batch.items.map(row => row.stimeMs),
    [1250.1, 2500.2, 3000]
  );
  assert.equal(batch.warnings.invalidBas, 1);
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.importBilibiliXml(batch, { name: "M9", cursorMs: 5100.2 });
  const clips = flattenTimelineClips(timeline.rootTracks);
  assert.deepEqual(clips.map(c => +c.startTime.toFixed(1)).sort(), [5100.2, 5100.2, 6350.3, 6350.3, 7100.1]);
  assert.equal(clips.filter(c => c.parentClipId).length, 2);
  for (const child of clips.filter(c => c.parentClipId)) {
    assert.equal(clips.find(c => c.id === child.parentClipId)?.startTime, child.startTime);
  }
  roundTrip(5);
});

test("1/6 and 4/5: closed window, defaults, opposing directions, lanes, template sharing and compact tracks", async () => {
  const raw =
    d(4, "bottom", 1) + d(5, "top", 1) + d(1, "left", 1) + d(6, "right", 1) + d(1, "again", 5) + d(1, "omit", 5.1);
  const batch = await plan(raw, { startSec: 1, endSec: 5 });
  const rows = batch.items.map(textOf);
  assert.equal(rows.length, 5);
  assert.equal(new Set(rows.slice(0, 4).map(r => r.y)).size, 4);
  assert.deepEqual(
    rows.slice(0, 2).map(r => [r.x, r.anchorX, r.frames.length]),
    [
      ["50%", 0.5, 0],
      ["50%", 0.5, 0]
    ]
  );
  assert.ok(parseFloat(String(rows[0]?.y)) > parseFloat(String(rows[1]?.y)));
  assert.equal(rows[2]?.x, "100%");
  assert.ok(parseFloat(String(rows[2]?.frames[0]?.properties.x)) < 0);
  assert.ok(parseFloat(String(rows[3]?.x)) < 0);
  assert.equal(rows[3]?.frames[0]?.properties.x, "100%");
  assert.equal(rows[2]?.duration, 4000);
  const chosen = await plan(raw, { modes: ["fixed"], durationMs: 5000 });
  assert.deepEqual(
    chosen.items.map(r => textOf(r).duration),
    [5000, 5000]
  );
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const binId = assets.createBin("xml").id;
  const timeline = useTimelineStore();
  const before = timeline.tracks.length;
  timeline.importBilibiliXml(batch, { name: "ordinary", group: false, binId });
  assert.equal(timeline.tracks.length, before + 4);
  assert.equal(assets.assets.length, 1);
  assert.equal(assets.assets[0]?.binId, binId);
  assert.match(roundTrip(5), /again/);
});

test("XML: priority selection and chronological cap after filtering, warnings and no partial writes", async () => {
  const many = Array.from({ length: 310 }, (_, i) => d(1, String(i), 309 - i)).join("");
  const raw = many + d(7, '[0,0,"1",1,"advanced"]') + d(9, 'def text t { content = "BAS" }');
  assert.deepEqual(
    (await plan(raw)).items.map(row => row.mode),
    [7, 9]
  );
  const batch = await plan(raw, { modes: ["scroll"], startSec: 1 });
  assert.equal(batch.items.length, 300);
  assert.equal(batch.items[0]?.stimeMs, 1000);
  assert.equal(batch.warnings.truncatedItems, 9);
  assert.equal(batch.warnings.largeBatch, 300);
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const assets = useAssetsStore();
  const before = JSON.stringify([assets.assets, timeline.rootTracks, timeline.selectedClipId]);
  assert.throws(() => timeline.importBilibiliXml(batch, { name: "missing", binId: "invalid" }));
  assert.equal(JSON.stringify([assets.assets, timeline.rootTracks, timeline.selectedClipId]), before);
  timeline.importBilibiliXml(batch, { name: "batch" });
  roundTrip(300);
});

test("M9: a parsed but cyclic script must not invalidate adjacent imports", async () => {
  const batch = await plan(d(9, 'def text t { parent = "t" }') + d(9, 'def text t { content = "valid" }', 1));
  assert.equal(batch.items.length, 1);
  assert.equal(batch.warnings.invalidBas, 1);
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "isolated" });
  assert.match(roundTrip(1), /valid/);
});

test("M7: opacity fades independently of the ease-out trajectory through its clipped last segment", async () => {
  const batch = await plan(d(7, '[0,0,"1-0",1.7,"parallel",0,0,1,1,2000,100,1,"Arial",false]'));
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.importBilibiliXml(batch, { name: "parallel" });
  const clip = flattenTimelineClips(timeline.rootTracks)[0]!;
  const resource = useAssetsStore().assets[0]!;
  assert.equal(resource.type, "text");
  for (let ms = 0; ms <= 1700; ms += 10) {
    const value = getEffectiveDanmuAtTime(resource.danmu, clip, ms);
    assert.ok(Math.abs(value.opacity! - (1 - ms / 1700)) < 0.001, `opacity at ${ms}`);
    assert.ok(
      Math.abs(parseFloat(String(value.x)) - evaluateEasing("ease-out", Math.max(0, ms - 100) / 2000) * 100) < 0.01,
      `x at ${ms}`
    );
  }
  roundTrip(1);
});

test("M7: missing and trailing optional values, path fallback, JSON controls and dense lane warning", async () => {
  const batch = await plan(
    d(7, '[0,0,"1",1,"A\\u0000B",]') + d(7, '[0,0,"1",2,"fallback",0,0,1,1,1000,0,0,"",1,"M0,0Q10,10"]')
  );
  assert.equal(batch.items.length, 2);
  assert.equal(textOf(batch.items[0]!).content, "AB");
  assert.equal(batch.warnings.invalidPath, 1);
  assert.equal(textOf(batch.items[1]!).frames[0]?.properties.x, "100%");
  const crowded = await plan(d(1, "dense").repeat(60));
  assert.ok(crowded.warnings.crowded);
  assert.equal(new Set(crowded.items.map(i => textOf(i).y)).size, 60);
});

test("XML: active group lock and later schema failure leave tracks, resources and selection untouched", async () => {
  const batch = await plan(d(1, "first"));
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const assets = useAssetsStore();
  timeline.importBilibiliXml(batch, { name: "first" });
  const track = timeline.rootTracks.find(t => t.clips.length)!;
  timeline.toggleTrackLock(track.id);
  timeline.enterGroup(track.clips[0]!.id);
  assert.equal(timeline.effectScopeLocked, true);
  const snapshot = () => JSON.stringify([assets.assets, timeline.rootTracks, timeline.selectedClipId]);
  const before = snapshot();
  assert.throws(() => timeline.importBilibiliXml(batch, { name: "blocked" }));
  assert.equal(snapshot(), before);
  timeline.leaveGroup();
  timeline.toggleTrackLock(track.id);
  timeline.enterGroup(track.clips[0]!.id);
  timeline.importBilibiliXml(batch, { name: "nested", cursorMs: 50 });
  const nested = snapshot();
  batch.items[0]!.objects[0]!.durationMs = -1;
  assert.throws(() => timeline.importBilibiliXml(batch, { name: "bad" }));
  assert.equal(snapshot(), nested);
  roundTrip(2);
});

test("M7: reject control-only captions and invalid numbers without losing valid instantaneous moves", async () => {
  const batch = await plan(
    d(7, '[0,0,"1",1,"\\u0001\\u009f"]') +
      d(7, '[0,0,"1",1,"/n"]') +
      d(7, '[0,0,"1",1e999,"infinite"]') +
      d(7, '[0,0,"1",1,"bad",0,0,1,1,-1,100]') +
      d(7, '[0,0,"1",1,"jump",0,0,1,1,0,500]') +
      d(7, '[0,0,"1",1,"immediate",0,0,1,1,0,0]')
  );
  assert.equal(batch.warnings.malformedEntry, 4);
  assert.equal(batch.items.length, 2);
  const [jump, immediate] = batch.items.map(textOf);
  assert.equal(jump?.x, "0%");
  assert.equal(jump?.frames[0]?.properties.x, "100%");
  assert.equal(jump?.frames[0]?.timeMs, 500);
  assert.equal(jump?.frames[0]?.interpolation, "step");
  assert.equal(immediate?.x, "100%");
  assert.equal(immediate?.frames.length, 0);
  setActivePinia(createPinia());
  useTimelineStore().importBilibiliXml(batch, { name: "instant" });
  roundTrip(2);
});
