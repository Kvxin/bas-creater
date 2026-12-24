import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineTrack } from "../src/types/timeline";
import { buildCameraSceneContext } from "../src/core/camera";
import { BASE_KEYFRAME_ID } from "../src/core/keyframes";
import {
  buildClipMotionPath,
  constrainMotionPathDragPoint
} from "../src/core/motionPath";

const createTextResource = (overrides: Partial<Extract<AnyDanmu, { type: "text" }>> = {}): AnyDanmu => ({
  id: "dm-1",
  type: "text",
  content: "Motion",
  x: "10%",
  y: "20%",
  fontSize: 24,
  color: "#ffffff",
  ...overrides
});

const createResourceClip = (overrides: Partial<Extract<TimelineClip, { kind: "resource" }>> = {}): Extract<TimelineClip, { kind: "resource" }> => ({
  id: "clip-1",
  kind: "resource",
  resourceId: "dm-1",
  startTime: 1000,
  duration: 2000,
  ...overrides
});

test("buildClipMotionPath returns null for non-resource, child, single-state, or stationary clips", () => {
  const resource = createTextResource();
  const groupClip: TimelineClip = {
    id: "group-1",
    kind: "group",
    name: "Group",
    startTime: 0,
    duration: 2000,
    tracks: []
  };
  assert.equal(buildClipMotionPath({ clip: groupClip, resource }), null);

  const childClip = createResourceClip({
    parentClipId: "parent-1",
    keyframes: [{ id: "kf-1", timeMs: 1000, interpolation: "linear", properties: { x: "80%" } }]
  });
  assert.equal(buildClipMotionPath({ clip: childClip, resource }), null);

  const opacityOnlyClip = createResourceClip({
    keyframes: [{ id: "kf-1", timeMs: 1000, interpolation: "linear", properties: { opacity: 0.2 } }]
  });
  assert.equal(buildClipMotionPath({ clip: opacityOnlyClip, resource }), null);

  const stationaryClip = createResourceClip({
    keyframes: [{ id: "kf-1", timeMs: 1000, interpolation: "linear", properties: { x: "10%", y: "20%" } }]
  });
  assert.equal(buildClipMotionPath({ clip: stationaryClip, resource }), null);
});

test("buildClipMotionPath samples linear, cubic-bezier overshoot, step, and steps(...) segments", () => {
  const resource = createTextResource({ x: "10%", y: "50%" });
  const reference = { width: 1000, height: 500 };

  // 1. Overshoot cubic-bezier: points must overshoot past x = 90% (900px) before settling back
  const overshootClip = createResourceClip({
    startTime: 500,
    duration: 1000,
    keyframes: [
      {
        id: "kf-overshoot",
        timeMs: 1000,
        interpolation: "linear",
        easing: "cubic-bezier(0.2, 1.6, 0.4, 1)",
        properties: { x: "90%", y: "50%" }
      }
    ]
  });
  const overshootPath = buildClipMotionPath({ clip: overshootClip, resource, reference });
  assert.ok(overshootPath);
  assert.equal(overshootPath.waypoints.length, 2);
  assert.deepEqual(
    overshootPath.waypoints.map(wp => ({ id: wp.id, x: wp.x, y: wp.y, abs: wp.absoluteTimeMs })),
    [
      { id: BASE_KEYFRAME_ID, x: 100, y: 250, abs: 500 },
      { id: "kf-overshoot", x: 900, y: 250, abs: 1500 }
    ]
  );
  assert.equal(overshootPath.stepJumps.length, 0);
  assert.ok(overshootPath.polylines.length >= 1);
  const maxSampleX = Math.max(...overshootPath.polylines.flat().map(pt => pt.x));
  assert.ok(maxSampleX > 900, `Expected overshoot sample X > 900, got ${maxSampleX}`);
  assert.ok(overshootPath.speedDots.length > 0);

  // 2. Ease-out speed dots must be sparser at start and denser near end
  const easeOutClip = createResourceClip({
    keyframes: [
      {
        id: "kf-ease-out",
        timeMs: 2000,
        interpolation: "linear",
        easing: "ease-out",
        properties: { x: "90%", y: "50%" }
      }
    ]
  });
  const easeOutPath = buildClipMotionPath({ clip: easeOutClip, resource, reference });
  assert.ok(easeOutPath);
  assert.ok(easeOutPath.speedDots.length >= 6);
  const firstGap = easeOutPath.speedDots[1]!.x - easeOutPath.speedDots[0]!.x;
  const lastIdx = easeOutPath.speedDots.length - 1;
  const lastGap = easeOutPath.speedDots[lastIdx]!.x - easeOutPath.speedDots[lastIdx - 1]!.x;
  assert.ok(firstGap > lastGap * 2, `Expected ease-out dots to compress near end (${firstGap} vs ${lastGap})`);

  // 3. step interpolation produces a dashed step jump rather than continuous polyline
  const stepClip = createResourceClip({
    keyframes: [
      {
        id: "kf-step",
        timeMs: 1000,
        interpolation: "step",
        properties: { x: "90%", y: "20%" }
      }
    ]
  });
  const stepPath = buildClipMotionPath({ clip: stepClip, resource, reference });
  assert.ok(stepPath);
  assert.equal(stepPath.polylines.length, 0);
  assert.equal(stepPath.stepJumps.length, 1);
  assert.deepEqual(stepPath.stepJumps[0], {
    from: { x: 100, y: 250 },
    to: { x: 900, y: 100 }
  });

  // 4. steps(4, end) produces 4 step jumps and 3 intermediate plateau markers
  const stepsClip = createResourceClip({
    keyframes: [
      {
        id: "kf-steps",
        timeMs: 1000,
        interpolation: "linear",
        easing: "steps(4, end)",
        properties: { x: "90%", y: "50%" }
      }
    ]
  });
  const stepsPath = buildClipMotionPath({ clip: stepsClip, resource, reference });
  assert.ok(stepsPath);
  assert.equal(stepsPath.polylines.length, 0);
  assert.equal(stepsPath.stepJumps.length, 4);
  assert.deepEqual(stepsPath.stepMarkers, [
    { x: 300, y: 250 },
    { x: 500, y: 250 },
    { x: 700, y: 250 }
  ]);
});

test("buildClipMotionPath orders baseKeyframeTimeMs != 0, out-of-bounds keyframes, round-trip paths, and overrides", () => {
  const resource = createTextResource({ x: "20%", y: "50%" });
  const reference = { width: 800, height: 450 };
  const clip = createResourceClip({
    startTime: 1000,
    duration: 2000,
    baseKeyframeTimeMs: 500,
    overrides: { x: "30%" },
    keyframes: [
      { id: "kf-before", timeMs: -200, interpolation: "linear", properties: { x: "10%" } },
      { id: "kf-opacity", timeMs: 1000, interpolation: "linear", properties: { opacity: 0.5 } },
      { id: "kf-after", timeMs: 2400, interpolation: "linear", properties: { x: "30%", y: "50%" } }
    ]
  });

  // Round-trip 10% -> 30% -> 30% still differs from start (10% vs 30%), and out-of-bounds flags are accurate
  const path = buildClipMotionPath({ clip, resource, reference });
  assert.ok(path);
  assert.deepEqual(
    path.waypoints.map(wp => ({
      id: wp.id,
      timeMs: wp.timeMs,
      abs: wp.absoluteTimeMs,
      isBase: wp.isBase,
      oob: wp.isOutOfBounds,
      x: wp.x,
      y: wp.y
    })),
    [
      { id: "kf-before", timeMs: -200, abs: 800, isBase: false, oob: true, x: 80, y: 225 },
      { id: BASE_KEYFRAME_ID, timeMs: 500, abs: 1500, isBase: true, oob: false, x: 240, y: 225 },
      { id: "kf-after", timeMs: 2400, abs: 3400, isBase: false, oob: true, x: 240, y: 225 }
    ]
  );

  // Also test exact loop A -> B -> A where start == end
  const loopClip = createResourceClip({
    keyframes: [
      { id: "kf-mid", timeMs: 1000, interpolation: "linear", properties: { x: "70%", y: "20%" } },
      { id: "kf-end", timeMs: 2000, interpolation: "linear", properties: { x: "20%", y: "50%" } }
    ]
  });
  const loopPath = buildClipMotionPath({ clip: loopClip, resource: createTextResource({ x: "20%", y: "50%" }), reference });
  assert.ok(loopPath);
  assert.equal(loopPath.waypoints.length, 3);

  // Waypoint override updates live preview coordinates without mutating clip
  const overridden = buildClipMotionPath({
    clip,
    resource,
    reference,
    waypointOverride: { waypointId: BASE_KEYFRAME_ID, x: "60%", y: "40%" }
  });
  assert.ok(overridden);
  assert.equal(overridden.waypoints[1]?.x, 480);
  assert.equal(overridden.waypoints[1]?.y, 180);
  assert.equal(clip.overrides?.x, "30%");
});

test("buildClipMotionPath projects waypoints through active 3D camera", () => {
  const resource = createTextResource({ x: "25%", y: "50%" });
  const reference = { width: 800, height: 450 };
  const clip = createResourceClip({
    id: "clip-3d",
    startTime: 0,
    duration: 2000,
    threeD: true,
    z: 100,
    keyframes: [
      { id: "kf-right", timeMs: 2000, interpolation: "linear", properties: { x: "75%", y: "50%" } }
    ]
  });
  const tracks: TimelineTrack[] = [
    {
      id: "track-1",
      name: "Track 1",
      type: "danmu",
      visible: true,
      locked: false,
      clips: [clip],
      subTracks: [
        {
          id: "sub-cam",
          kind: "camera",
          name: "Camera",
          visible: true,
          locked: false,
          cameraModel: "one-node",
          clips: [
            {
              id: "cam-1",
              kind: "camera",
              startTime: 0,
              duration: 2000,
              scope: "track",
              camera: { camX: 0, camY: -10, camZ: -20 }
            }
          ]
        }
      ]
    }
  ];

  const scene = buildCameraSceneContext(tracks);
  const projected = buildClipMotionPath({ clip, resource, reference, cameraScene: scene });
  assert.ok(projected);
  assert.equal(projected.waypoints.length, 2);
  // With z > 0 and camera pushed back (camZ = -20) and shifted up (camY = -10),
  // screen X shrinks toward center (50%) and screen Y shifts downward (> 225px).
  assert.ok(projected.waypoints[0]!.x > 200 && projected.waypoints[0]!.x < 400);
  assert.ok(projected.waypoints[1]!.x < 600 && projected.waypoints[1]!.x > 400);
  assert.ok(projected.waypoints[0]!.y > 225);
  assert.equal(projected.waypoints[0]!.worldZ, 100);
});

test("constrainMotionPathDragPoint enforces orthogonal horizontal/vertical axis when Shift is held", () => {
  assert.deepEqual(
    constrainMotionPathDragPoint({ x: 100, y: 200 }, { x: 160, y: 215 }, true),
    { x: 160, y: 200 }
  );
  assert.deepEqual(
    constrainMotionPathDragPoint({ x: 100, y: 200 }, { x: 110, y: 290 }, true),
    { x: 100, y: 290 }
  );
  assert.deepEqual(
    constrainMotionPathDragPoint({ x: 100, y: 200 }, { x: 160, y: 215 }, false),
    { x: 160, y: 215 }
  );
});
