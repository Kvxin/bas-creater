import test from "node:test";
import assert from "node:assert/strict";
import { planTextSplitLayout } from "../src/core/textSplit";
import { createPinia, setActivePinia } from "pinia";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import type { TimelineTrack } from "../src/types/timeline";

test("text split layout preserves the anchor center and rotates character positions", () => {
  const layout = planTextSplitLayout({
    text: "AB",
    mode: "character",
    originXPercent: 50,
    originYPercent: 50,
    anchorX: 0.5,
    anchorY: 0.5,
    canvas: { width: 800, height: 400 },
    fontSizePx: 40,
    measureText: () => 40
  });
  assert.equal(layout.length, 2);
  assert.equal(layout[0]!.xPercent, 47.5);
  assert.equal(layout[1]!.xPercent, 52.5);
  assert.equal(layout[0]!.yPercent, 50);

  const rotated = planTextSplitLayout({
    text: "AB",
    mode: "character",
    originXPercent: 50,
    originYPercent: 50,
    anchorX: 0.5,
    anchorY: 0.5,
    rotateZ: 90,
    canvas: { width: 800, height: 400 },
    fontSizePx: 40,
    measureText: () => 40
  });
  assert.equal(rotated[0]!.xPercent, 50);
  assert.equal(rotated[0]!.yPercent, 45);
  assert.equal(rotated[1]!.yPercent, 55);
});

test("text split layout creates one unit per line with independent vertical positions", () => {
  const layout = planTextSplitLayout({
    text: "A\nBC",
    mode: "line",
    originXPercent: 50,
    originYPercent: 50,
    anchorX: 0.5,
    anchorY: 0.5,
    canvas: { width: 800, height: 400 },
    fontSizePx: 40,
    lineHeightPx: 50,
    measureText: (value) => value.length * 20
  });
  assert.deepEqual(layout.map((unit) => unit.text), ["A", "BC"]);
  assert.equal(layout[0]!.xPercent, 50);
  assert.equal(layout[1]!.xPercent, 50);
  assert.equal(layout[0]!.yPercent, 43.75);
  assert.equal(layout[1]!.yPercent, 56.25);
});

test("character split keeps spaces as measured units and preserves newline rows", () => {
  const layout = planTextSplitLayout({
    text: "中 A\nB",
    mode: "character",
    originXPercent: 50,
    originYPercent: 50,
    anchorX: 0.5,
    anchorY: 0.5,
    canvas: { width: 1000, height: 500 },
    fontSizePx: 40,
    lineHeightPx: 50,
    measureText: (value) => value === " " ? 20 : 40
  });

  assert.deepEqual(layout.map((unit) => unit.text), ["中", " ", "A", "B"]);
  assert.deepEqual(layout.map((unit) => unit.widthPx), [40, 20, 40, 40]);
  assert.equal(layout[0]!.yPercent, 45);
  assert.equal(layout[1]!.yPercent, 45);
  assert.equal(layout[2]!.yPercent, 45);
  assert.equal(layout[3]!.yPercent, 55);
  assert.equal(layout[1]!.xPercent, 50);
  assert.equal(layout[2]!.xPercent, 53);
});

test("splitTextClipToGroup creates independent assets, staggered clips and one group", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();
  const source = danmu.add("text", {
    id: "source-text",
    name: "Title",
    content: "A🙂B",
    x: "50%",
    y: "50%",
    fontSize: 40,
    durationMs: 900
  });
  assets.upsertAsset({ id: source.id, type: source.type, binId: null, danmu: source });
  const track: TimelineTrack = {
    id: "track-source",
    name: "Source",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [{
      kind: "resource",
      id: "clip-source",
      resourceId: source.id,
      trackId: "track-source",
      startTime: 100,
      duration: 900,
      keyframes: []
    }]
  };
  timeline.loadTimeline([track]);
  const result = timeline.splitTextClipToGroup("clip-source", { mode: "character", staggerMs: 60 });
  assert.ok(result);
  const group = timeline.tracks[0]!.clips[0]!;
  assert.equal(group.kind, "group");
  if (group.kind !== "group") return;
  assert.equal(group.trackId, "track-source");
  assert.equal(group.tracks.length, 3);
  assert.deepEqual(group.tracks.map((lane) => lane.clips[0]!.startTime), [0, 60, 120]);
  assert.equal(assets.assets.filter((asset) => asset.type === "text").length, 4);
  assert.notEqual(group.tracks[0]!.clips[0]!.resourceId, source.id);
});

test("text split can preserve the source and omit inherited animation", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  const danmu = useDanmuStore();
  const timeline = useTimelineStore();
  const source = danmu.add("text", { id: "source-lines", content: "A\nB", durationMs: 500 });
  assets.upsertAsset({ id: source.id, type: source.type, binId: null, danmu: source });
  const sourceClip = {
    kind: "resource" as const,
    id: "clip-lines",
    resourceId: source.id,
    trackId: "track-lines",
    startTime: 25,
    duration: 500,
    threeD: true,
    baseKeyframeTimeMs: 10,
    keyframes: [{ id: "kf-source", timeMs: 100, properties: { x: "51%" } }]
  };
  const track: TimelineTrack = {
    id: "track-lines",
    name: "Lines",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [sourceClip]
  };
  timeline.loadTimeline([track]);
  const result = timeline.splitTextClipToGroup("clip-lines", {
    mode: "line",
    replaceSource: false,
    inheritAnimation: false
  });
  assert.ok(result);
  assert.equal(timeline.tracks.length, 2);
  assert.equal(timeline.tracks[0]!.clips[0]!.id, "clip-lines");
  const group = timeline.tracks[1]!.clips[0]!;
  assert.equal(group.kind, "group");
  if (group.kind !== "group") return;
  assert.notEqual(group.trackId, track.id);
  assert.equal(group.tracks[0]!.clips[0]!.threeD, undefined);
  assert.equal(group.tracks[0]!.clips[0]!.keyframes, undefined);
});
