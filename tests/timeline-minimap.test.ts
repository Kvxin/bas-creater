import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { useTimelineStore } from "../src/stores/timeline";
import { readTrackHeights, saveTrackHeights } from "../src/services/storage/trackHeights";
import { getPixelsPerSecond, MIN_TIMELINE_ZOOM, MAX_TIMELINE_ZOOM } from "../src/core/timeline";
import {
  computeMinimapViewportRect, resolveMinimapPanScrollLeft, resolveMinimapEdgeZoom, collectMinimapOverviewItems
} from "../src/core/timelineMinimap";

const geometry = { totalContentDurationMs: 600000, viewportWidthPx: 900, minimapWidthPx: 1000, zoomScale: 5, scrollLeft: 2100 };
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

test("short and empty projects have a full thumb, zero pan, and safe edge behavior", () => {
  for (const totalContentDurationMs of [0, 1, 10, 500]) {
    const g = { ...geometry, totalContentDurationMs };
    assert.deepEqual(computeMinimapViewportRect(g), { leftPx: 0, widthPx: 1000 });
    assert.equal(resolveMinimapPanScrollLeft({ ...g, centerPx: 900 }), 0);
    assert.equal(resolveMinimapEdgeZoom({ ...g, deltaPx: 100, edge: "right" }).scrollLeft, 0);
  }
  assert.deepEqual(computeMinimapViewportRect({ ...geometry, minimapWidthPx: 0 }), { leftPx: 0, widthPx: 0 });
});

test("600s pan maps both limits, clicks and minimum 20px grip back to real pixels", () => {
  assert.deepEqual(computeMinimapViewportRect(geometry), { leftPx: 350, widthPx: 150 });
  assert.equal(resolveMinimapPanScrollLeft({ ...geometry, centerPx: 500 }), 2550);
  for (const zoomScale of [MIN_TIMELINE_ZOOM, 0.75, 2.5, 400, MAX_TIMELINE_ZOOM]) {
    const max = Math.max(0, 600 * getPixelsPerSecond(zoomScale) - 900);
    for (const scrollLeft of [0, max / 3, max]) {
      const g = { ...geometry, zoomScale, scrollLeft };
      const rect = computeMinimapViewportRect(g);
      if (zoomScale >= 400) assert.equal(rect.widthPx, 20);
      near(resolveMinimapPanScrollLeft({ ...g, leftPx: rect.leftPx }), scrollLeft);
      near(resolveMinimapPanScrollLeft({ ...g, leftPx: -10 }), 0);
      near(resolveMinimapPanScrollLeft({ ...g, leftPx: 1010 }), max);
    }
  }
});

test("edge zoom clamps at ends and preserves the opposite time even with an expanded grab target", () => {
  for (const edge of ["left", "right"] as const) {
    const anchor = (g: { zoomScale: number; scrollLeft: number }) =>
      (g.scrollLeft + (edge === "left" ? 900 : 0)) / getPixelsPerSecond(g.zoomScale);
    for (const zoomScale of [5, 400, MAX_TIMELINE_ZOOM]) {
      const g = { ...geometry, zoomScale, edge };
      for (const deltaPx of [-10000, -2, -0.25, 0, 0.25, 2, 10000]) {
        const next = resolveMinimapEdgeZoom({ ...g, deltaPx });
        near(anchor(next), anchor(g));
        assert.ok(next.zoomScale >= MIN_TIMELINE_ZOOM && next.zoomScale <= MAX_TIMELINE_ZOOM);
        assert.ok(next.scrollLeft >= 0 && next.scrollLeft <= 600 * getPixelsPerSecond(next.zoomScale) - 900 + 1e-7);
      }
    }
    const direction = edge === "left" ? 1 : -1;
    near(resolveMinimapEdgeZoom({ ...geometry, edge, deltaPx: 75 * direction }).zoomScale, 10);
    near(resolveMinimapEdgeZoom({ ...geometry, edge, deltaPx: 900 * direction }).zoomScale, MAX_TIMELINE_ZOOM);
    near(resolveMinimapEdgeZoom({ ...geometry, edge, totalContentDurationMs: 20000000, scrollLeft: 96000,
      deltaPx: -1000 * direction }).zoomScale, MIN_TIMELINE_ZOOM);
  }
});

test("overview is scoped and includes effective colors, camera children, beats and a half-open work area", () => {
  setActivePinia(createPinia());
  const store = useTimelineStore();
  const lane = { name: "Lane", locked: false, visible: true };
  const clip = { startTime: 0, duration: 2000, keyframes: [] };
  store.loadTimeline([
    { ...lane, id: "a", type: "danmu", labelColor: "green", clips: [
      { ...clip, id: "b", trackId: "a", kind: "resource", resourceId: "r" },
      { startTime: 2000, duration: 1000, id: "g", trackId: "a", kind: "group", labelColor: "yellow", tracks: [] }
    ] },
    { ...lane, id: "s", type: "audio", clips: [{ ...clip, id: "m", kind: "resource", resourceId: "music", trackId: "s" }] },
    { ...lane, id: "hidden", visible: false, clips: [] }
  ]);
  const camera = store.addCameraClip({ trackId: "a", startTime: 0, duration: 2000 })!;
  assert.ok(camera);
  store.setTrackLabelColor(camera.trackId, "blue");
  const markers = [{ id: "1", timeMs: 0 }, { id: "2", timeMs: 1000, label: "beat" }];
  const area = { startMs: 100, endMs: 200 };
  const overview = () => collectMinimapOverviewItems(store.tracks, markers, area, () => "button");
  assert.equal(overview().rows, 3);
  assert.deepEqual(overview().clips.map(c => [c.row, c.type, c.labelColor]), [
    [0, "button", "green"], [0, "group", "yellow"], [1, "camera", "blue"], [2, "audio", undefined]
  ]);
  assert.deepEqual(overview().markers, [{ timeMs: 0, beat: false }, { timeMs: 1000, beat: true }]);
  assert.deepEqual(overview().workArea, area);
  store.tracks[0]!.locked = true;
  assert.equal(store.setClipsLabelColor([camera.id], "pink"), 0);
  assert.equal(store.setTrackLabelColor(camera.trackId, "red"), false);
  store.tracks[0]!.visible = false;
  assert.equal(overview().rows, 1);
  store.selectClipsByLabelColor("blue");
  assert.deepEqual(store.selectedClipIds, []);
});

test("minimap zoom stays in the scope's view, including after leaving a group, without leaking into save", () => {
  setActivePinia(createPinia());
  const store = useTimelineStore();
  store.loadTimeline([{ id: "t", name: "t", visible: true, locked: false, clips: [
    { id: "g", trackId: "t", kind: "group", startTime: 0, duration: 5000, tracks: [] }
  ] }]);
  store.zoomScale = 72.5;
  store.setMinimapZoom(235);
  assert.equal(store.zoomScale, 235);
  assert.equal(store.getTimelineSettings().zoomScale, 72.5);
  store.enterGroup("g");
  assert.equal(store.zoomScale, 50);
  store.setMinimapZoom(555);
  store.leaveGroup();
  assert.equal(store.zoomScale, 235);
  assert.equal(store.getTimelineSettings().zoomScale, 72.5);
  store.zoomScale = 60;
  assert.equal(store.getTimelineSettings().zoomScale, 60);
  store.loadTimeline([]);
  assert.equal(store.zoomScale, 50);
});

test("track heights isolate projects, prune removed IDs, retain nested lanes and recover from corrupt or full storage", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let data = "{";
  let deny = false;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem() { return data; },
    setItem(_key: string, value: string) {
      if (deny) throw new Error("quota");
      data = value;
    }
  } });
  try {
    setActivePinia(createPinia());
    const store = useTimelineStore();
    const track = { name: "track", locked: false, visible: true };
    store.loadTimeline([{ ...track, id: "parent", clips: [
      { id: "g", kind: "group", trackId: "parent", startTime: 0, duration: 1000, tracks: [{
        ...track, id: "nested", clips: [], subTracks: [{ ...track, id: "camera", kind: "camera", clips: [] }]
      }] }
    ] }]);
    assert.equal(readTrackHeights("one").size, 0);
    const save = (id: string) => saveTrackHeights(id, new Map([
      ["parent", 36], ["nested", 76], ["camera", 68], ["deleted", 88]
    ]), store.rootTracks);
    save("one");
    assert.deepEqual([...readTrackHeights("one")], [["parent", 36], ["nested", 76], ["camera", 68]]);
    assert.equal(readTrackHeights("two").size, 0);
    deny = true;
    save("two");
    assert.equal(readTrackHeights("two").size, 0);
    deny = false;
    data = JSON.stringify([["one", [["parent", 20], ["bad", 1000], ["x", "50"], ["y", 99.2], ["ok", 160]]]]);
    assert.deepEqual([...readTrackHeights("one")], [["ok", 160]]);
    for (let i = 0; i < 35; i++) save(String(i));
    assert.equal(readTrackHeights("one").size, 0);
    assert.equal(readTrackHeights("34").size, 3);
    assert.equal(JSON.parse(data).length, 32);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
