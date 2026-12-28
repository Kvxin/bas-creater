import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import {
  buildMarkerBeatKeyframes,
  computeArrangeClipsToMarkers,
  computeQuantizeClipsToMarkers,
  computeQuantizeKeyframesToMarkers,
  filterChoreographyMarkers
} from "../src/core/markerChoreography";
import type { TimelineClip, TimelineMarker } from "../src/types/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";

const resource = (id: string, startTime: number, duration = 400): TimelineClip => ({
  id,
  kind: "resource",
  resourceId: "text",
  trackId: `${id}-track`,
  startTime,
  duration,
  keyframes: []
});

const markers: TimelineMarker[] = [
  { id: "manual", timeMs: 500 },
  { id: "beat-a", timeMs: 1000, label: "beat" },
  { id: "beat-a-duplicate", timeMs: 1000.04, label: "beat" },
  { id: "manual-late", timeMs: 1500, label: "drop" }
];

test("filterChoreographyMarkers filters beats and removes near duplicates deterministically", () => {
  assert.deepEqual(
    filterChoreographyMarkers(markers, "all").map((marker) => marker.id),
    ["manual", "beat-a", "manual-late"]
  );
  assert.deepEqual(
    filterChoreographyMarkers(markers, "beat").map((marker) => marker.timeMs),
    [1000]
  );
  assert.deepEqual(
    filterChoreographyMarkers(markers, "manual").map((marker) => marker.id),
    ["manual", "manual-late"]
  );
  assert.deepEqual(
    filterChoreographyMarkers([
      { id: "beat-first", timeMs: 200, label: "beat" },
      { id: "manual-wins", timeMs: 200.04, label: "drop" }
    ]).map((marker) => marker.id),
    ["manual-wins"]
  );
});

test("computeArrangeClipsToMarkers supports stride, duration fitting, and audio bounds", () => {
  const clips = [
    { clip: resource("a", 0, 200), trackIndex: 0, clipIndex: 0 },
    { clip: resource("b", 50, 200), trackIndex: 1, clipIndex: 0 },
    { clip: { ...resource("group", 100, 800), kind: "group", tracks: [] } as TimelineClip, trackIndex: 2, clipIndex: 0 }
  ];
  const plan = computeArrangeClipsToMarkers(clips, [
    { id: "m0", timeMs: 0 },
    { id: "m1", timeMs: 500, label: "beat" },
    { id: "m2", timeMs: 1000, label: "beat" },
    { id: "m3", timeMs: 1500, label: "beat" },
    { id: "m4", timeMs: 2000, label: "beat" }
  ], {
    stride: 2,
    from: "fromFirstClip",
    fitDurationToNextMarker: true,
    audioDurationByClipId: new Map([["a", 720]])
  });
  assert.deepEqual(plan, [
    { clipId: "a", startTime: 0, duration: 720 },
    { clipId: "b", startTime: 1000, duration: 1000 },
    { clipId: "group", startTime: 2000 }
  ]);
});

test("computeArrangeClipsToMarkers never extends an audio clip past its remaining source duration", () => {
  const clip = resource("short-source", 0, 400);
  const plan = computeArrangeClipsToMarkers(
    [{ clip, trackIndex: 0, clipIndex: 0 }],
    [
      { id: "m0", timeMs: 1000, label: "beat" },
      { id: "m1", timeMs: 1500, label: "beat" }
    ],
    {
      fitDurationToNextMarker: true,
      minClipDurationMs: 200,
      audioDurationByClipId: new Map([["short-source", 250]])
    }
  );
  assert.deepEqual(plan, [{ clipId: "short-source", startTime: 1000, duration: 250 }]);

  const trimmed = computeArrangeClipsToMarkers(
    [{ clip: { ...clip, id: "trimmed", sourceInMs: 220 }, trackIndex: 0, clipIndex: 0 }],
    [
      { id: "m0", timeMs: 1000, label: "beat" },
      { id: "m1", timeMs: 1500, label: "beat" }
    ],
    {
      fitDurationToNextMarker: true,
      minClipDurationMs: 200,
      audioDurationByClipId: new Map([["trimmed", 300]])
    }
  );
  assert.deepEqual(trimmed, [{ clipId: "trimmed", startTime: 1000, duration: 80 }]);
});

test("clip and keyframe quantization respect tolerance and local clip time", () => {
  const clip = resource("clip", 92, 1000);
  clip.keyframes = [{ id: "kf", timeMs: 408, properties: { scale: 1.2 } }];
  assert.deepEqual(
    computeQuantizeClipsToMarkers([{ clip, trackIndex: 0, clipIndex: 0 }], [{ id: "m", timeMs: 100 }], 20),
    [{ clipId: "clip", startTime: 100 }]
  );
  assert.deepEqual(
    computeQuantizeKeyframesToMarkers(clip, [{ id: "m2", timeMs: 500 }], { toleranceMs: 20 }),
    [{ keyframeId: "kf", timeMs: 408 }]
  );
  assert.deepEqual(
    computeQuantizeKeyframesToMarkers(clip, [{ id: "m2", timeMs: 520 }], { toleranceMs: 20 }),
    [{ keyframeId: "kf", timeMs: 428 }]
  );
});

test("buildMarkerBeatKeyframes generates bounded pulse, alternating, and step patterns", () => {
  const clip = resource("beat", 0, 1000);
  const beatMarkers = [0, 500, 900].map((timeMs, index) => ({ id: `b${index}`, timeMs, label: "beat" }));
  const pulse = buildMarkerBeatKeyframes(clip, beatMarkers, {
    property: "scale",
    baseValue: 1,
    delta: 0.5,
    pattern: "pulse",
    attackMs: 100,
    releaseMs: 100
  });
  assert.deepEqual(pulse.map((item) => item.timeMs), [0, 100, 200, 500, 600, 700, 900, 1000]);
  assert.equal(pulse[1]?.properties.scale, 1.5);
  assert.equal(pulse[1]?.easing, "ease-out");

  const alternate = buildMarkerBeatKeyframes(clip, beatMarkers, {
    property: "opacity",
    baseValue: 0.8,
    delta: 0.5,
    pattern: "alternate",
    phaseOffset: 1
  });
  assert.deepEqual(alternate.map((item) => item.properties.opacity), [0.3, 1, 0.3, 0.8]);

  const step = buildMarkerBeatKeyframes(clip, beatMarkers, {
    property: "rotateZ",
    baseValue: 0,
    delta: 8,
    pattern: "step"
  });
  assert.deepEqual(step.map((item) => ({ timeMs: item.timeMs, interpolation: item.interpolation })), [
    { timeMs: 0, interpolation: "step" },
    { timeMs: 500, interpolation: "step" },
    { timeMs: 900, interpolation: "step" }
  ]);
});

test("buildMarkerBeatKeyframes compresses narrow pulses without overlap deterministically", () => {
  const clip = resource("narrow", 0, 500);
  const markers = [100, 130, 160].map((timeMs, index) => ({ id: `n${index}`, timeMs, label: "beat" }));
  const options = {
    property: "scale" as const,
    baseValue: 1,
    delta: 0.5,
    pattern: "pulse" as const,
    attackMs: 80,
    releaseMs: 120
  };
  const first = buildMarkerBeatKeyframes(clip, markers, options);
  const second = buildMarkerBeatKeyframes(clip, markers, options);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((item) => item.timeMs), [100, 112, 130, 142, 160, 240, 360]);
  assert.ok(first.every((item, index) => index === 0 || item.timeMs >= first[index - 1]!.timeMs));
  assert.equal(first.find((item) => item.timeMs === 112)?.properties.scale, 1.5);
  assert.equal(first.find((item) => item.timeMs === 130)?.properties.scale, 1);
});

test("computeQuantizeKeyframesToMarkers filters all, beat, and manual marker types", () => {
  const clip = resource("quantized", 0, 1000);
  clip.keyframes = [
    { id: "near-beat", timeMs: 98, properties: { scale: 1.1 } },
    { id: "near-manual", timeMs: 198, properties: { scale: 1.2 } }
  ];
  const markerSet = [
    { id: "beat", timeMs: 100, label: "beat" },
    { id: "manual", timeMs: 200, label: "drop" }
  ];
  assert.deepEqual(
    computeQuantizeKeyframesToMarkers(clip, markerSet, { toleranceMs: 10, markerFilter: "beat" }),
    [{ keyframeId: "near-beat", timeMs: 100 }]
  );
  assert.deepEqual(
    computeQuantizeKeyframesToMarkers(clip, markerSet, { toleranceMs: 10, markerFilter: "manual" }),
    [{ keyframeId: "near-manual", timeMs: 200 }]
  );
  assert.equal(
    computeQuantizeKeyframesToMarkers(clip, markerSet, { toleranceMs: 10, markerFilter: "all" }).length,
    2
  );
});

test("timeline store marker choreography actions keep lock guards and generate keyframes", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "hello" } });
  const timeline = useTimelineStore();
  timeline.loadTimeline([
    {
      id: "track",
      name: "Track",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [resource("a", 100, 200), resource("b", 200, 200)]
    }
  ]);
  timeline.addMarker(0, "beat");
  timeline.addMarker(500, "beat");
  timeline.addMarker(1000, "beat");

  assert.equal(timeline.arrangeClipsToMarkers(["a", "b"], { markerFilter: "beat", stride: 1, from: "fromPlayhead", playheadMs: 0 }), 2);
  assert.deepEqual(timeline.tracks[0]!.clips.map((clip) => clip.startTime), [0, 500]);
  timeline.setSelectedClip("a");
  assert.ok(timeline.generateMarkerBeatKeyframes("a", { property: "scale", delta: 0.25, pattern: "pulse" }) > 0);
  assert.ok((timeline.tracks[0]!.clips[0]!.kind === "resource" ? timeline.tracks[0]!.clips[0]!.keyframes?.length : 0) > 0);

  timeline.toggleTrackLock("track");
  const before = JSON.stringify(timeline.tracks[0]!.clips);
  assert.equal(timeline.quantizeClipsToMarkers(["a", "b"], { toleranceMs: 1000 }), 0);
  assert.equal(JSON.stringify(timeline.tracks[0]!.clips), before);
});
