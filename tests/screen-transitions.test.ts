import assert from "node:assert/strict";
import { test } from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { convertParsedBas } from "../src/core/basImport";
import { profileBasExport, type BasExportRange } from "../src/core/basProfiler";
import { compileTimelineToBas, computeBasCodeStats } from "../src/core/compiler";
import { getEffectiveKeyframePropertiesAtTime } from "../src/core/keyframes";
import {
  buildTransitionTracks, planScreenTransition, resolveSuggestedTransitionZIndex, transitionCounts,
  transitionDefaults, TRANSITION_FAMILIES, TRANSITION_PALETTES
} from "../src/core/screenTransitions";
import { parseViewBox } from "../src/core/svgPath";
import { flattenTimelineClips, getTimelineDuration } from "../src/core/timelineGroups";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";

const canvases = [[800, 450], [450, 800], [640, 480], [600, 600], [2100, 900], [9999, 1], [1, 9999]] as const;
const percent = (value: unknown) => {
  assert.match(String(value), /^-?\d+(?:\.\d+)?%$/);
  return parseFloat(String(value));
};

for (const family of TRANSITION_FAMILIES) {
  test(`${family}: peak covers the entire canvas, including slanted edges and seams`, () => {
    for (const [width, height] of canvases) {
      const canvas = { width, height };
      for (const direction of ["right", "left", "up", "down"] as const) {
        const vertical = direction === "up" || direction === "down";
        if (family === "glitch-bars" && vertical) continue;
        const [min, max, normal] = transitionCounts[family];
        for (const count of [min, normal, max]) {
          const angle = (family === "split-doors" ? 25 : 35) * (count === min ? -1 : 1);
          const plan = planScreenTransition({ ...transitionDefaults(family), count, direction, angle }, 5000, canvas);
          assert.equal(plan.startTime + (plan.peakStart + plan.peakEnd) / 2, 5000);
          const { tracks, resources } = buildTransitionTracks(plan, family);
          assert.equal(getTimelineDuration(tracks), plan.duration);
          const clips = flattenTimelineClips(tracks);
          assert.equal(clips.length, count);
          for (const time of [plan.peakStart, plan.duration / 2, plan.peakEnd]) {
            // Recover the actual four vertices from the stored SVG and evaluated poses, in percent.
            const polygons = clips.map(clip => {
              const path = resources.find(item => item.id === clip.resourceId)!;
              assert.match(path.viewBox!, /^0 0 [\d.]+ [\d.]+$/);
              assert.equal(path.height, undefined);
              const vb = parseViewBox(path.viewBox)!;
              assert.ok(vb[2] >= 1);
              const scale = percent(path.width) / vb[2];
              assert.equal(scale, 1, "SVG width in percent equals the normalized viewBox width");
              assert.ok(clip.startTime <= time && clip.startTime + clip.duration >= time);
              const pose = getEffectiveKeyframePropertiesAtTime(path, clip, time - clip.startTime, canvas);
              return path.d!.slice(1, -2).split(" L").map(pair => {
                const [a, b] = pair.split(" ").map(Number);
                const x = percent(pose.x) + a! * scale;
                const y = percent(pose.y) + b! * scale * width / height;
                return vertical ? { u: y, v: x } : { u: x, v: y };
              });
            });
            if (family === "ribbon-wipe" || family === "split-doors") {
              // All edges are linear. Bounds and seam overlap at both ends prove coverage in between.
              for (const p of polygons) assert.ok(p[0]!.v < 0 && p[2]!.v > 100);
              for (const [left, right] of [[0, 1], [3, 2]] as const) {
                assert.ok(polygons[0]![left]!.u < 0 && polygons[count - 1]![right]!.u > 100);
                if (family === "split-doors") assert.ok(polygons[0]![right]!.u - polygons[1]![left]!.u >= 0.5);
                else for (const p of polygons) assert.ok(p[left]!.u < 0 && p[right]!.u > 100);
              }
            } else {
              assert.ok(polygons[0]![0]!.v < 0 && polygons[count - 1]![2]!.v > 100);
              polygons.forEach((p, i) => {
                assert.ok(p[0]!.u < 0 && p[1]!.u > 100);
                if (i) assert.ok(polygons[i - 1]![2]!.v - p[0]!.v >= 0.4);
              });
            }
          }
        }
      }
    }
  });
}

test("all families round-trip through real BAS without diagnostics, extra objects or lost easing", () => {
  for (const family of TRANSITION_FAMILIES) {
    for (const [width, height] of canvases) {
      for (const format of ["readable", "compact"] as const) {
        const reference = { width, height };
        const config = transitionDefaults(family);
        const plan = planScreenTransition(config, format === "readable" ? 2000 : 0, reference);
        const { tracks, resources } = buildTransitionTracks(plan, family);
        for (const track of tracks) track.clips[0]!.startTime += plan.startTime;
        const code = compileTimelineToBas(tracks, resources, { format, reference, onDiagnostic: d => assert.fail(d.message) });
        const parsed = parseBas(code);
        assert.equal(computeBasCodeStats(code).objectCount, config.count);
        assert.ok(parsed.defs.every(def => def.type === "DefPath"));
        const imported = convertParsedBas(parsed, { referenceSize: reference, startTimeMs: 0 });
        assert.deepEqual(imported.warnings, []);
        assert.equal(imported.objects.length, config.count);
        for (const object of imported.objects) {
          assert.deepEqual(object.keyframes.map(k => k.easing).filter(Boolean), [plan.enter, plan.exit]);
          assert.ok(object.keyframes.some(k => k.timeMs === plan.peakEnd));
        }
        assert.deepEqual(imported.objects.map(o => o.startTimeOffsetMs ?? 0).sort(),
          tracks.map(track => track.clips[0]!.startTime).sort());
      }
    }
  }
});

test("timing, wave ranks, exits, palettes and repeatable unequal glitch stripes", () => {
  const config = transitionDefaults("glitch-bars");
  const plan = planScreenTransition(config, 10);
  assert.equal(plan.startTime, 0);
  assert.deepEqual(plan.warning, { code: "startClamped", cutMs: plan.duration / 2 });
  assert.equal(plan.enter, "steps(3, end)");
  assert.deepEqual(planScreenTransition(config, 10), plan);
  assert.notDeepEqual(planScreenTransition({ ...config, seed: 23 }, 10).layers, plan.layers);
  const dense = planScreenTransition({ ...config, seed: 1742, count: 16 }, 10);
  assert.ok(percent(dense.layers[15]!.peak.y) < 100, "the last stripe must reach the visible canvas");
  assert.ok(new Set(plan.layers.map(l => l.geometry.viewBox)).size > 1);
  assert.equal(Object.keys(TRANSITION_PALETTES).length, 5);
  const sweep = transitionDefaults("stagger-sweep");
  for (const order of ["forward", "backward", "inward", "outward"] as const) {
    const p = planScreenTransition({ ...sweep, order, count: 5, staggerMs: 10, anchor: "from-playhead" }, 123);
    assert.equal(p.startTime, 123);
    assert.equal(p.warning, null);
    assert.deepEqual(p.layers.map(l => l.delay), {
      forward: [0, 10, 20, 30, 40], backward: [40, 30, 20, 10, 0],
      inward: [0, 10, 20, 10, 0], outward: [20, 10, 0, 10, 20]
    }[order]);
  }
  const doors = transitionDefaults("split-doors");
  const pair = planScreenTransition(doors, 0).layers;
  for (const l of pair) assert.deepEqual(l.start, l.end);
  assert.equal(planScreenTransition({ ...doors, direction: "left" }, 0).layers[1]!.fillColor, pair[0]!.fillColor);
  const sameWay = planScreenTransition({ ...doors, returnToStart: false }, 0).layers;
  assert.deepEqual(sameWay[0]!.end, sameWay[1]!.end);
  const blinds = transitionDefaults("venetian-blinds");
  for (const alternating of [true, false]) {
    const p = planScreenTransition({ ...blinds, alternating, easing: "linear", colors: ["#000000"] }, 0);
    assert.equal(p.enter, "linear");
    assert.equal(p.layers[0]!.start.x !== p.layers[1]!.start.x, alternating);
    assert.equal(buildTransitionTracks(p, "test").resources.length, 1);
  }
});

test("#198/#203/#138: templated blinds keep their scoped timing, peak load and complete size breakdown", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  timeline.currentTime = 2000;
  const config = transitionDefaults("venetian-blinds");
  const plan = planScreenTransition(config, timeline.currentTime);
  assert.ok(timeline.insertScreenTransition(config, { name: "blinds" }));
  for (const format of ["readable", "compact"] as const) {
    const ranges: BasExportRange[] = [];
    const code = compileTimelineToBas(timeline.rootTracks, useDanmuStore().danmus, {
      format, dedupeTemplates: true, scope: "selection", selectedClipIds: timeline.selectedClipIds, rebaseToZero: true,
      onDiagnostic: d => assert.fail(d.message),
      onRange: (clipId, startLine, endLine, item) => ranges.push({ clipId, startLine, endLine, ...item })
    });
    assert.equal(computeBasCodeStats(code).templateCount, 1);
    const parsed = parseBas(code);
    const profile = profileBasExport(code, ranges, parsed.sets);
    assert.equal(profile.concurrency.peakActiveNodes, config.count);
    assert.equal(profile.concurrency.peakRootTimeMs, plan.startTime + (config.count - 1) * config.staggerMs);
    assert.equal(profile.concurrency.rigCount, 0);
    assert.equal(profile.clips.reduce((sum, c) => sum + c.charCount, 0), code.length);
    assert.deepEqual(profile.warnings, []);
    const imported = convertParsedBas(parsed);
    assert.deepEqual(imported.warnings, []);
    assert.deepEqual(imported.objects.map(o => o.startTimeOffsetMs ?? 0), plan.layers.map(l => l.delay));
  }
});

test("every band can have its own color and zero hold needs no duplicate peak keyframe", () => {
  for (const family of ["glitch-bars", "stagger-sweep"] as const) {
    const count = transitionCounts[family][1];
    const colors = Array.from({ length: count }, (_, i) => `#${i.toString(16).padStart(6, "0")}`);
    const config = { ...transitionDefaults(family), colors, count, staggerMs: 0, holdMs: 0 };
    const plan = planScreenTransition(config, 2000.5);
    assert.equal(plan.peakStart, plan.peakEnd);
    assert.equal(plan.peakStart + plan.startTime, 2000.5);
    const { tracks, resources } = buildTransitionTracks(plan, family);
    assert.deepEqual(resources.map(p => p.fillColor), colors.map((_, i) => i));
    assert.ok(tracks.every(track => track.clips[0]!.keyframes?.length === 2));
  }
});

test("selected locks, camera lanes, occupied tracks and insertion before a later clip", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const target = timeline.tracks[0]!;
  const config = transitionDefaults("split-doors");
  const options = { name: "doors" };
  const camera = timeline.addCameraClip({ trackId: target.id })!;
  const lane = target.subTracks![0]!;
  assert.equal(timeline.selectedTrackId, camera.trackId);
  target.locked = true;
  assert.equal(timeline.insertScreenTransition(config, options), false);
  target.locked = false;
  lane.locked = true;
  assert.equal(timeline.insertScreenTransition(config, { ...options, trackId: lane.id }), false);
  lane.locked = false;
  assert.equal(timeline.insertScreenTransition(config, { ...options, trackId: "missing" }), false);
  assert.equal(useAssetsStore().assets.length, 0);
  assert.ok(timeline.insertScreenTransition(config, { ...options, trackId: lane.id }));
  assert.equal(lane.clips.length, 1);
  assert.equal(lane.clips[0]!.kind, "camera");
  assert.equal(timeline.tracks[1]!.clips[0]!.kind, "group");
  timeline.selectTrack(target.id);
  timeline.currentTime = 2000;
  assert.ok(timeline.insertScreenTransition(config, options));
  timeline.currentTime = 0;
  assert.ok(timeline.insertScreenTransition(config, options));
  assert.deepEqual(target.clips.map(c => c.startTime), [0, 1630]);
  assert.ok(timeline.insertScreenTransition(config, options));
  assert.equal(timeline.tracks.length, 3);
  assert.equal(timeline.tracks[2]!.clips[0]!.kind, "group");
});

test("store shares geometry, selects groups or separate tracks, respects solo, overrides and ancestor locks", () => {
  setActivePinia(createPinia());
  const timeline = useTimelineStore();
  const assets = useAssetsStore();
  const danmus = useDanmuStore();
  const track = timeline.tracks[0]!;
  const config = transitionDefaults("venetian-blinds");
  const options = { name: "test", trackId: track.id };
  track.locked = true;
  assert.equal(timeline.insertScreenTransition(config, options), false);
  track.locked = false;
  assert.throws(() => timeline.insertScreenTransition({ ...config, count: NaN }, options));
  assert.equal(assets.assets.length, 0);
  assert.equal(resolveSuggestedTransitionZIndex(timeline.tracks, []), 100);
  assert.ok(timeline.insertScreenTransition(config, options));
  const group = track.clips[0]!;
  assert.ok(group.kind === "group");
  assert.equal(timeline.selectedClipId, group.id);
  assert.equal(assets.assets.length, 2);
  assert.equal(resolveSuggestedTransitionZIndex(timeline.tracks, danmus.danmus), 115);
  group.tracks[5]!.visible = false;
  group.tracks[4]!.clips[0]!.disabled = true;
  assert.equal(resolveSuggestedTransitionZIndex(timeline.tracks, danmus.danmus), 113);
  group.tracks[0]!.solo = true;
  assert.equal(resolveSuggestedTransitionZIndex(timeline.tracks, danmus.danmus), 110);
  timeline.enterGroup(group.id);
  track.locked = true;
  assert.equal(timeline.insertScreenTransition(config, { name: "test" }), false);
  assert.equal(assets.assets.length, 2);
  assert.equal(group.tracks.length, 6);
  track.locked = false;
  timeline.currentTime = 350;
  assert.ok(timeline.insertScreenTransition({ ...config, anchor: "from-playhead" }, { name: "test", separate: true }));
  assert.equal(timeline.selectedClipIds.length, 6);
  assert.equal(group.tracks.length, 12);
  assert.equal(assets.assets.length, 4);
  assert.equal(group.tracks[6]!.clips[0]!.startTime, 350);
  assert.equal(parseBas(compileTimelineToBas(timeline.rootTracks, danmus.danmus)).defs.length, 7);
  for (const child of group.tracks) {
    assert.match(child.id, /^track_[a-z0-9]{7}$/);
    assert.match(child.clips[0]!.id, /^clip_[a-z0-9]{7}$/);
  }
});
