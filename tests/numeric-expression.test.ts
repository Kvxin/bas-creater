import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { evaluateNumericExpression, stepNumericValue } from "../src/core/numericExpression";
import { previewNumericClip, projectInspectorTracks } from "../src/core/inspectorPreview";
import { mergeFollowPath, planFollowPath } from "../src/core/followPath";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import { compileTimelineToBas } from "../src/core/compiler";
import type { TimelineResourceClip, TimelineCameraClip, TimelineTrack } from "../src/types/timeline";
import type { AnyDanmu } from "../src/types/danmu";
import { parseBas } from "./helpers/basParser";
import { handleNumericInputChange } from "../src/components/editor/properties/propertyInputHelpers";

test("#148: numeric change evaluates the entire expression and preserves an explicit percentage", () => {
  const committed: string[] = [];
  for (const value of ["50%+12.5%", "(10px + 2)*3", "10/0", "", "4x", "Infinity"]) {
    const event = { target: { value, dataset: { originalValue: "20" } } } as unknown as Event;
    handleNumericInputChange(event, result => committed.push(result));
  }
  assert.deepEqual(committed, ["62.5%", "36"]);
});

test("#148: precedence, unary signs, exponent notation and unit suffixes", () => {
  for (const [raw, expected] of [
    ["50+12.5", 62.5], ["100/3%", 100 / 3], ["-(10 + 5)*2", -30], ["50%+25%", 75],
    [" +.5e+2px / (5. - 1) + 1E-1 ", 12.6], ["3 * -(-2) + 4/2/2", 7], ["1920px/2", 960],
    ["10--2", 12], ["0", 0], ["(".repeat(32) + "1" + ")".repeat(32), 1]
  ] as const) assert.equal(evaluateNumericExpression(raw), expected, raw);
});

test("#148: rejects unsafe, partial, unbounded and nonfinite expressions", () => {
  for (const raw of ["", " ", "(1", "1)", "10/0", "1/(2-2)", "1e309", "0/1e309", "1e308*2/3", "NaN", "Infinity",
    "0x10", "1+alert(1)", "1,2", "1+", "1**2", "1..1", "1e", "1 2", "1(2)", "1px%", "3%4", "px", "()",
    "(".repeat(33) + "1" + ")".repeat(33), "-".repeat(10000) + "1"]) {
    assert.equal(evaluateNumericExpression(raw), null, raw);
  }
  assert.doesNotMatch(readFileSync(new URL("../src/core/numericExpression.ts", import.meta.url), "utf8"), /\b(eval|Function)\b/);
});

test("#148: steps respect coarse, fine, minimum, clamp and precision without residuals", () => {
  assert.equal(stepNumericValue(0.2, 1, { step: 0.1 }), 0.3);
  assert.equal(stepNumericValue(5, -2, { step: 0.5, shiftKey: true }), -5);
  assert.equal(stepNumericValue(0, 3, { step: 0.1, altKey: true }), 0.03);
  assert.equal(stepNumericValue(2, -1, { minStep: 1, altKey: true }), 1);
  assert.equal(stepNumericValue(0.8, 5, { max: 1 }), 1);
  assert.equal(stepNumericValue(0.5, -3, { min: 0 }), 0);
  assert.equal(stepNumericValue(100 / 3, 0, { precision: 2 }), 33.33);
});

test("#148: transient frame matches the local tolerance, preserves sparse channels and leaves the document untouched", () => {
  const clip: TimelineResourceClip = {
    id: "clip_a", trackId: "track_a", startTime: 500, duration: 3000, kind: "resource", resourceId: "t",
    keyframes: [{ id: "k", timeMs: 506, properties: { scale: 2 }, easing: "ease-in" }]
  };
  const resource: AnyDanmu = { type: "text", id: "t", name: "T", content: "T", x: "10%" };
  const original = structuredClone(clip);
  const draft = previewNumericClip({ clip, resource }, "x", "37.5%", 1000, 10, true);
  assert.equal(draft?.kind, "resource");
  assert.deepEqual(draft.keyframes, [
    { id: "k", timeMs: 500, properties: { scale: 2, x: "37.5%" }, interpolation: "linear", easing: "ease-in" }
  ]);
  const explicit = previewNumericClip({ clip, resource, keyframeId: "k" }, "z", 45, 2000, 10, true);
  assert.equal(explicit?.kind, "resource");
  assert.equal(explicit.keyframes?.[0]?.properties.z, 45);
  const base = previewNumericClip({ clip, resource, keyframeId: BASE_KEYFRAME_ID }, "x", "3%", 1000, 10, true);
  assert.equal(base?.kind, "resource");
  assert.equal(base.overrides?.x, "3%");
  const track: TimelineTrack = { id: "track_a", name: "A", visible: true, locked: false, clips: [clip] };
  const projected = projectInspectorTracks([track], new Map([[clip.id, draft]]));
  const bas = compileTimelineToBas(projected, [resource]);
  assert.equal(parseBas(bas).defs.length, 1);
  assert.match(bas, /37\.5%/);
  const outer: TimelineTrack = { ...track, id: "parent", clips: [{
    id: "g", kind: "group", name: "G", startTime: 2000, duration: 4000, trackId: "parent", tracks: [track]
  }] };
  const root = projectInspectorTracks([outer], new Map([[clip.id, draft]]), ["g"]);
  assert.match(compileTimelineToBas(root, [resource]), /37\.5%/);
  assert.doesNotMatch(compileTimelineToBas([outer], [resource]), /37\.5%/);
  assert.equal(track.clips[0], clip);
  assert.deepEqual(clip, original);
  assert.equal(resource.x, "10%");
});

test("#126/#147/#148: anchor scrubbing offsets a generated path on the draft only and never auto-keys", () => {
  const resource: AnyDanmu = { type: "text", id: "t", content: "Heading", rotateZ: 90, scale: 2 };
  const source: TimelineResourceClip = {
    id: "moving", trackId: "t", startTime: 0, duration: 2000, kind: "resource", resourceId: "t"
  };
  const canvas = { width: 800, height: 450 };
  const plan = planFollowPath(source, resource, canvas, {
    source: { kind: "path", path: { type: "path", id: "p", d: "M80 90 H400" } }
  });
  assert.ok(typeof plan !== "string");
  const clip = { ...source, ...mergeFollowPath(source, resource, plan) };
  const original = structuredClone(clip);
  const anchorGeometry = { canvas, reference: canvas, size: { width: 90, height: 40 }, rotateZ: 90, scale: 2 };
  const target = { clip, resource, anchorGeometry };
  const draft = previewNumericClip(target, "anchorX", 0.5, 1000, 10, true);
  assert.equal(draft?.kind, "resource");
  assert.equal(draft.overrides?.anchorX, 0.5);
  assert.equal(draft.overrides?.y, "40%");
  assert.deepEqual(draft.keyframes, [{ ...clip.keyframes[0], properties: { x: "50%", y: "40%" } }]);
  const free = previewNumericClip({ clip, resource }, "anchorY", 1, 1000, 10, true);
  assert.equal(free?.kind, "resource");
  assert.equal(free.overrides?.anchorY, 1);
  assert.equal(free.overrides?.y, "20%");
  assert.deepEqual(free.keyframes, original.keyframes);
  assert.deepEqual(clip, original);
});

test("#148: scene preview replaces the camera subtrack only and channel time changes leave other axes in place", () => {
  const clip: TimelineCameraClip = {
    kind: "camera", id: "c", trackId: "s", startTime: 200, duration: 2000, camera: { camX: 5 },
    keyframes: [{ id: "k", timeMs: 400, properties: { poiZ: 2, fov: 45 } }]
  };
  const track: TimelineTrack = {
    id: "t", name: "T", visible: true, locked: false, clips: [],
    subTracks: [{ id: "s", name: "S", visible: true, locked: false, kind: "camera", clips: [clip] }]
  };
  const draft = previewNumericClip({ clip, keyframeId: "k", channel: "position" }, "timeMs", 750, 200, 10, true);
  assert.equal(draft?.kind, "camera");
  assert.deepEqual(draft.keyframes?.map(k => [k.timeMs, k.properties]), [[400, { fov: 45 }], [750, { poiZ: 2 }]]);
  const projected = projectInspectorTracks([track], new Map([[clip.id, draft]]));
  assert.equal(projected[0]?.subTracks?.[0]?.clips[0], draft);
  assert.equal(track.subTracks?.[0]?.clips[0], clip);
  assert.equal(clip.keyframes?.length, 1);
  assert.equal(clip.keyframes?.[0]?.properties.poiZ, 2);
});
