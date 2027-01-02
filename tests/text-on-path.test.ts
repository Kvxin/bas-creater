import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { convertParsedBas } from "../src/core/basImport";
import { compileTimelineToBas } from "../src/core/compiler";
import { evaluateEasing } from "../src/core/easing";
import { collectFollowSources } from "../src/core/followPath";
import { getEffectiveKeyframePropertiesAtTime } from "../src/core/keyframes";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";
import type { TimelineResourceClip } from "../src/types/timeline";
import {
  samplePathArcLengthTable, evaluatePathAtDistance, layoutTextOnPath, buildPathTextTracks,
  MAX_TEXT_ON_PATH_CHARS, MAX_PATH_TEXT_FRAMES, type PathTextOptions
} from "../src/core/textOnPath";

const ref = { width: 800, height: 450 };
const ring = samplePathArcLengthTable({ kind: "circle", radius: 100, start: -90 }, ref)!;
const line = samplePathArcLengthTable({ kind: "path", path: { type: "path", id: "p", d: "M0 0H400" } }, ref)!;
const near = (a: number, b: number, tolerance = 0.01) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
const plan = (options: Partial<PathTextOptions> = {}, table = ring, text = "山A🌙") => {
  const layout = layoutTextOnPath(table, text, [...text].map(() => 20), { duration: 4000, ...options });
  if (typeof layout === "string") throw new Error(layout);
  return layout;
};

test("#171 projected circles, arcs, sine and quadratic curves use screen distance and continuous tangents", () => {
  for (const canvas of [ref, { width: 1080, height: 1920 }]) {
    const circle = samplePathArcLengthTable({ kind: "circle", radius: 200, start: 0 }, canvas)!;
    near(circle.length, Math.PI * 400);
    for (let i = -17; i <= 417; i++) {
      const point = evaluatePathAtDistance(circle, circle.length * i / 200);
      const angle = Math.PI * i / 100;
      near(point.xPct * canvas.width / 100, canvas.width / 2 + 200 * Math.cos(angle));
      near(point.yPct * canvas.height / 100, canvas.height / 2 + 200 * Math.sin(angle));
      near(point.tangentDeg, 90 + i * 1.8, 0.5);
      near(point.nxPct * canvas.width / 100, -Math.cos(angle));
      near(point.nyPct * canvas.height / 100, -Math.sin(angle));
    }
    const arc = samplePathArcLengthTable({ kind: "arc", radius: 150, start: 180, sweep: 90 }, canvas)!;
    near(arc.length, Math.PI * 75);
    near(arc.sample(1).y, canvas.height / 2 - 150);
    const wave = samplePathArcLengthTable({ kind: "wave", width: 600, amplitude: 30, cycles: 2 }, canvas)!;
    near(wave.sample(0.125).y, canvas.height / 2 + 30);
    near(wave.sample(0).angle, Math.atan(Math.PI / 5) * 180 / Math.PI, 0.5);
    const arch = samplePathArcLengthTable({ kind: "arch", width: 400, rise: 100 }, canvas)!;
    near(arch.sample(0.5).y, arch.sample(0).y - 100);
    near(arch.sample(0).angle, -45, 0.5);
    near(arch.length, 200 * (Math.SQRT2 + Math.asinh(1)));
  }
});

test("#171 SVG subpaths use the clip's viewport overrides, xMidYMid meet and original indices", () => {
  setActivePinia(createPinia());
  const tl = useTimelineStore();
  const asset = useDanmuStore().add("path", { d: "M0 0H1", x: "10%", y: "10%", viewBox: "0 0 100 100" });
  tl.addClip(asset, tl.tracks[0]!.id, 0);
  const clip = tl.tracks[0]!.clips[0] as TimelineResourceClip;
  clip.overrides = { d: "M0 0H1 M0 0H100V100L0 100Z M0 0C1 2 3 4 5 6S9 10 11 12Q12 14 18 20T22 24A5 5 0 0 1 32 24",
    x: "25%", width: "50%", height: 200, scale: 0.5 };
  const source = collectFollowSources(tl.tracks, [asset])[0]!;
  const table = samplePathArcLengthTable(source, ref)!;
  assert.equal(table.index, 1);
  assert.equal(table.length, 400);
  near(table.sample(0).x, 250);
  near(table.sample(0).y, 45);
  near(evaluatePathAtDistance(table, 450).xPct, 37.5);
  const last = samplePathArcLengthTable({ ...source, subpathIndex: 2 }, ref)!;
  near(last.sample(1).x, 282);
  near(last.sample(1).y, 69);
  assert.ok(last.length > 40);
  assert.equal(samplePathArcLengthTable({ ...source, subpathIndex: 3 }, ref), null);
});

test("#171 measured advances include spaces, grapheme clusters stay intact, alignment and limits", () => {
  const mixed = layoutTextOnPath(line, "中 i👨‍👩‍👧", [20, 8, 5, 25], {
    align: "start", trackingPercent: 1, startOffsetPercent: 10, normalOffsetPercent: 1, flipSide: true
  });
  assert.ok(typeof mixed !== "string");
  assert.deepEqual(mixed.glyphs.map(g => g.content), ["中", "i", "👨‍👩‍👧"]);
  near(mixed.glyphs[1]!.base.x, 40 + 20 + 8 + 16 + 2.5);
  near(mixed.glyphs[1]!.base.y, -8);
  near(plan({ align: "end" }, line).glyphs[2]!.base.x, 390);
  near(plan({ align: "center" }, line).glyphs[0]!.base.x, 180);
  assert.equal(plan({ alignToTangent: false }).glyphs[1]!.base.angle, 0);
  const seats = plan({ align: "spread" }, ring, "ABCD").glyphs;
  for (let i = 1; i < seats.length; i++) near(seats[i]!.base.angle - seats[i - 1]!.base.angle, 90);
  const upright = plan({ align: "center", keepUprightOnBottom: true }).glyphs;
  assert.ok(upright.every(g => Math.abs(g.base.angle) < 20));
  assert.ok(upright[0]!.base.x < upright[2]!.base.x);
  assert.equal(MAX_TEXT_ON_PATH_CHARS, 80);
  assert.equal(layoutTextOnPath(line, "a".repeat(81), Array(81).fill(10), {}), "limit");
  assert.equal(layoutTextOnPath(line, "   ", [1, 1, 1], {}), "empty");
  assert.equal(layoutTextOnPath(line, "a", [NaN], {}), "invalid");
});

test("#171 flow bounds the same-time chord and tangent errors, reversing and crossing the seam", () => {
  for (const travelPercent of [-100, 200]) {
    const result = plan({ mode: "flow", travelPercent, align: "center", easing: "ease-in-out" }, ring, "A");
    const glyph = result.glyphs[0]!;
    const points = [glyph.base, ...glyph.frames];
    assert.ok(points.length > 4 && points.length <= MAX_PATH_TEXT_FRAMES + 1);
    const last = points[points.length - 1]!;
    near(last.angle - glyph.base.angle, 3.6 * travelPercent);
    near(last.x, glyph.base.x);
    near(last.y, glyph.base.y);
    for (const [i, a] of points.slice(0, -1).entries()) {
      const b = points[i + 1]!;
      assert.ok(Math.abs(a.angle - b.angle) < 180);
      for (let j = 0; j <= 20; j++) {
        const f = j / 20;
        const progress = evaluateEasing("ease-in-out", (a.timeMs * (1 - f) + b.timeMs * f) / 4000);
        const expected = evaluatePathAtDistance(ring, ring.length * (0.5 + progress * travelPercent / 100));
        near(a.x * (1 - f) + b.x * f, expected.xPct * 8, 0.7);
        near(a.y * (1 - f) + b.y * f, expected.yPct * 4.5, 0.7);
        near(a.angle * (1 - f) + b.angle * f, expected.tangentDeg, 0.85);
      }
    }
  }
  const huge = samplePathArcLengthTable({ kind: "circle", radius: 1500, start: 0 }, ref)!;
  assert.equal(layoutTextOnPath(huge, "a", [12], { mode: "flow", travelPercent: 400 }), "budget");
  for (const [order, delays] of [["forward", [0, 100, 200]], ["reverse", [200, 100, 0]], ["outward", [100, 0, 100]]] as const) {
    assert.deepEqual(plan({ mode: "stagger", order }).glyphs.map(g => g.delay), delays);
  }
});

test("#171 all modes round-trip through the real BAS engine with one editable master", () => {
  const master = { type: "text", id: "style", anchorX: 0.5, anchorY: 0.5, fontSize: 28 } as const;
  for (const options of [{ mode: "static" }, { mode: "stagger", reveal: "fade" },
    { mode: "stagger", reveal: "pop", order: "reverse" }, { mode: "flow" }] as const) {
    const tracks = buildPathTextTracks(plan(options), master);
    const code = compileTimelineToBas(tracks, [master], { reference: ref });
    const result = convertParsedBas(parseBas(code));
    assert.deepEqual(result.warnings, []);
    assert.equal(result.objects.length, 3);
    for (const track of tracks) {
      const clip = track.clips[0] as TimelineResourceClip;
      if (options.mode === "static") assert.equal(clip.keyframes, undefined);
      const content = clip.overrides && "content" in clip.overrides ? clip.overrides.content : undefined;
      const back = result.objects.find(o => o.resource.type === "text" && o.resource.content === content)!;
      assert.ok(back);
      assert.equal(back.resource.anchorX, 0.5);
      assert.equal(back.resource.anchorY, 0.5);
      near((back.startTimeOffsetMs ?? 0) + back.durationMs, 4000);
      assert.ok(back.resource.type === "text");
      const imported = { ...clip, overrides: undefined, duration: back.durationMs, keyframes: back.keyframes };
      for (const f of [{ timeMs: 0 }, ...clip.keyframes ?? []]) {
        // 回导可以保留空等待，也可以把延迟还原为片段起点，比较同一画面时刻。
        const local = f.timeMs + clip.startTime - (back.startTimeOffsetMs ?? 0);
        const expected = getEffectiveKeyframePropertiesAtTime(master, clip, f.timeMs, ref);
        const actual = getEffectiveKeyframePropertiesAtTime({ ...back.resource, id: "back" }, imported, local, ref);
        for (const key of ["x", "y", "rotateZ", "opacity", "scale"] as const) {
          const fallback = key === "opacity" || key === "scale" ? 1 : 0;
          near(parseFloat(String(expected[key] ?? fallback)), parseFloat(String(actual[key] ?? fallback)), 0.002);
        }
      }
    }
  }
});

test("#171 store checks track and ancestor locks, shares style and inserts at the local playhead", () => {
  setActivePinia(createPinia());
  const tl = useTimelineStore();
  tl.setProjectCanvas(ref.width, ref.height);
  const store = useDanmuStore();
  const track = tl.tracks[0]!;
  tl.selectedTrackId = track.id;
  const options = { style: { content: "山A🌙", anchorX: 0, fontFamily: "SimHei" }, name: "Seal" };
  track.locked = true;
  assert.equal(tl.createTextOnPathGroup(plan(), options), false);
  assert.equal(store.danmus.length, 0);
  track.locked = false;
  tl.currentTime = 420;
  assert.equal(tl.createTextOnPathGroup(plan(), options), true);
  const outer = tl.tracks.find(t => t.clips[0]?.kind === "group")!;
  const group = outer.clips[0]!;
  assert.ok(group.kind === "group");
  assert.equal(group.trackId, outer.id);
  assert.equal(group.startTime, 420);
  assert.equal(tl.selectedClipId, group.id);
  assert.equal(store.danmus.length, 1);
  const resource = store.danmus[0]!;
  assert.ok(resource.type === "text");
  assert.deepEqual([resource.anchorX, resource.anchorY], [0.5, 0.5]);
  resource.fontFamily = "Arial";
  resource.color = 0x123456;
  const parsed = convertParsedBas(parseBas(compileTimelineToBas(group.tracks, store.danmus)));
  assert.equal(parsed.objects.length, 3);
  for (const item of parsed.objects) {
    assert.ok(item.resource.type === "text");
    assert.equal(item.resource.color, 0x123456);
    assert.equal(item.resource.fontFamily, "Arial");
  }
  tl.enterGroup(group.id);
  tl.currentTime = 200;
  outer.locked = true;
  assert.equal(tl.createTextOnPathGroup(plan(), options), false);
  assert.equal(store.danmus.length, 1);
  outer.locked = false;
  assert.equal(tl.createTextOnPathGroup(plan(), options), true);
  assert.equal(group.tracks[group.tracks.length - 1]!.clips[0]!.startTime, 200);
  assert.equal(store.danmus.length, 2);
});

test("#171 an open marquee re-enters at the other end and never takes a shortcut across the stage", () => {
  for (const travelPercent of [-100, 100]) {
    const glyph = plan({ mode: "flow", travelPercent }, line, "X").glyphs[0]!;
    const points = [glyph.base, ...glyph.frames];
    near(points[points.length - 1]!.x, glyph.base.x);
    assert.ok(points.every(p => p.x >= 0 && p.x <= line.length));
    assert.ok(points.some((p, i) => i > 0 && Math.abs(p.x - points[i - 1]!.x) > 390 &&
      Math.abs(p.timeMs - points[i - 1]!.timeMs) < 0.11));
  }
});

test("#171 upright flow stays readable on both halves and keeps the original spacing", () => {
  const glyphs = plan({ mode: "flow", keepUprightOnBottom: true }, ring, "ABC").glyphs;
  for (const t of [0, 2000, 4000]) {
    const xs = glyphs.map(g => {
      const points = [g.base, ...g.frames];
      const right = points.findIndex(p => p.timeMs >= t);
      const b = points[right]!;
      const a = points[right - 1] ?? b;
      const ratio = a === b ? 0 : (t - a.timeMs) / (b.timeMs - a.timeMs);
      assert.ok(Math.abs(a.angle + ratio * (b.angle - a.angle)) < 14);
      return a.x + ratio * (b.x - a.x);
    });
    near(xs[1]! - xs[0]!, 20, 1.3);
    near(xs[2]! - xs[1]!, 20, 1.3);
  }
});

test("#171 eased flow also bounds errors between sparse time samples on long straight segments", () => {
  const path = samplePathArcLengthTable({ kind: "path", path: { type: "path", id: "p", d: "M0 0H9000" } }, ref)!;
  const result = layoutTextOnPath(path, "A", [10], {
    mode: "flow", align: "start", travelPercent: 98, duration: 5000, easing: "ease"
  });
  assert.ok(typeof result !== "string");
  const glyph = result.glyphs[0]!;
  let prev = glyph.base;
  for (const next of glyph.frames) {
    const progress = evaluateEasing("ease", (prev.timeMs + next.timeMs) / 10000);
    near((prev.x + next.x) / 2, 5 + 8820 * progress, 0.65);
    prev = next;
  }
});
