import test from "node:test";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";

import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";
import * as timelineCore from "../src/core/timeline";
import { useAssetsStore } from "../src/stores/assets";
import { useTimelineStore } from "../src/stores/timeline";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";

const makeTextClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration: number
): TimelineResourceClip => ({
  id,
  kind: "resource",
  resourceId: "res_text",
  trackId,
  startTime,
  duration,
  keyframes: []
});

const makeGroupClip = (
  id: string,
  trackId: string,
  startTime: number,
  duration: number,
  tracks: TimelineTrack[] = []
): TimelineGroupClip => ({
  kind: "group",
  id,
  trackId,
  startTime,
  duration,
  tracks
});

const computeRenderedClipBox = (clip: TimelineClip, scale: number) => {
  const pps = timelineCore.getPixelsPerSecond(scale);
  const left = (clip.startTime / 1000) * pps;
  const minWidth = clip.kind === "group" ? 28 : 2;
  const width = Math.max(minWidth, (clip.duration / 1000) * pps);
  return { left, width, right: left + width };
};

test("computeFitTimelineZoom fits 600s project ending with a 1s group inside 900px viewport including 28px group min-width", () => {
  const computeFitTimelineZoom = (timelineCore as Record<string, unknown>).computeFitTimelineZoom as
    | ((
        durationMs: number,
        viewportWidthPx: number,
        options?: { tracks?: TimelineTrack[] }
      ) => number)
    | undefined;
  assert.equal(typeof computeFitTimelineZoom, "function", "Expected computeFitTimelineZoom export in src/core/timeline.ts");

  const firstClip = makeTextClip("clip_first", "track_1", 0, 5000);
  const tailGroup = makeGroupClip("clip_tail_group", "track_1", 599_000, 1000, [
    {
      id: "inner_1",
      name: "Inner",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeTextClip("clip_inner", "inner_1", 0, 1000)]
    }
  ]);
  const tracks: TimelineTrack[] = [
    {
      id: "track_1",
      name: "Track 1",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [firstClip, tailGroup]
    }
  ];

  // 1. Empty / invalid inputs fall back to default 50%
  assert.equal(computeFitTimelineZoom!(0, 900), 50);
  assert.equal(computeFitTimelineZoom!(600_000, 0), 50);

  // 2. 900px viewport, 600s project ending with a 1s group (min-width 28px)
  const fitZoom = computeFitTimelineZoom!(600_000, 900, { tracks });
  assert.ok(fitZoom < 1, `Expected fractional zoom < 1% for 600s in 900px, got ${fitZoom}`);
  assert.ok(fitZoom >= timelineCore.MIN_TIMELINE_ZOOM, `Zoom ${fitZoom} must be >= MIN_TIMELINE_ZOOM`);

  const firstBox = computeRenderedClipBox(firstClip, fitZoom);
  const tailBox = computeRenderedClipBox(tailGroup, fitZoom);
  assert.ok(firstBox.left >= 0, `First clip left (${firstBox.left}) must be >= 0`);
  assert.ok(
    tailBox.right <= 900,
    `Tail group clip right edge (${tailBox.right}px = ${tailBox.left} + ${tailBox.width}) must fit inside 900px viewport`
  );

  // 3. Without tracks, default tail reserve still keeps a 1s tail group within 900px
  const fitWithoutTracks = computeFitTimelineZoom!(600_000, 900);
  assert.ok(fitWithoutTracks < 1, `Expected fractional zoom without tracks, got ${fitWithoutTracks}`);
  const tailWithoutTracks = computeRenderedClipBox(tailGroup, fitWithoutTracks);
  assert.ok(tailWithoutTracks.right <= 900, `Tail group right (${tailWithoutTracks.right}) must fit within 900px`);

  // 4. Short 1s project clamps to MAX_TIMELINE_ZOOM
  assert.equal(computeFitTimelineZoom!(500, 1440), timelineCore.MAX_TIMELINE_ZOOM);
});

test("getRulerTicks adapts coarse intervals at low zoom scales so major labels never overlap", () => {
  for (const [scale, endMs] of [
    [0.72, 600_000],
    [2.45, 180_000],
    [6, 60_000]
  ] as const) {
    const pps = timelineCore.getPixelsPerSecond(scale);
    for (const mode of ["frames", "milliseconds"] as const) {
      const ticks = timelineCore.getRulerTicks({
        startTimeMs: 0,
        endTimeMs: endMs,
        scale,
        mode,
        fps: 30
      });
      const majorTicks = ticks.filter((tick) => tick.kind === "major");
      assert.ok(majorTicks.length >= 2, `Expected at least 2 major ticks for scale=${scale}, mode=${mode}`);

      for (let index = 1; index < majorTicks.length; index += 1) {
        const pxGap = ((majorTicks[index]!.timeMs - majorTicks[index - 1]!.timeMs) / 1000) * pps;
        assert.ok(
          pxGap >= 80,
          `Major tick spacing (${pxGap.toFixed(1)}px) at scale=${scale}, mode=${mode} is too tight and will overlap labels`
        );
      }

      for (let index = 1; index < ticks.length; index += 1) {
        const minorGap = ((ticks[index]!.timeMs - ticks[index - 1]!.timeMs) / 1000) * pps;
        assert.ok(
          minorGap >= 5,
          `Minor tick spacing (${minorGap.toFixed(1)}px) at scale=${scale}, mode=${mode} is too dense`
        );
      }
    }
  }
});

test("resolvePlayheadFollowScrollLeft performs page-scroll when playhead leaves viewport and returns null inside or at end", () => {
  const resolvePlayheadFollowScrollLeft = (timelineCore as Record<string, unknown>)
    .resolvePlayheadFollowScrollLeft as
    | ((options: {
        playheadTimeMs: number;
        pixelsPerSecond: number;
        scrollLeft: number;
        viewportWidthPx: number;
        contentWidthPx: number;
      }) => number | null)
    | undefined;
  assert.equal(
    typeof resolvePlayheadFollowScrollLeft,
    "function",
    "Expected resolvePlayheadFollowScrollLeft export in src/core/timeline.ts"
  );

  // Content fits entirely in viewport -> no scroll needed
  assert.equal(
    resolvePlayheadFollowScrollLeft!({
      playheadTimeMs: 5000,
      pixelsPerSecond: 100,
      scrollLeft: 0,
      viewportWidthPx: 900,
      contentWidthPx: 900
    }),
    null
  );

  // Comfortably inside viewport [0, 900] -> null (no micro-jitter)
  assert.equal(
    resolvePlayheadFollowScrollLeft!({
      playheadTimeMs: 4000,
      pixelsPerSecond: 100,
      scrollLeft: 0,
      viewportWidthPx: 900,
      contentWidthPx: 3000
    }),
    null
  );

  // Crossing right threshold (playhead at 890px inside 900px viewport) -> page scroll ahead
  const nextRight = resolvePlayheadFollowScrollLeft!({
    playheadTimeMs: 8900,
    pixelsPerSecond: 100,
    scrollLeft: 0,
    viewportWidthPx: 900,
    contentWidthPx: 3000
  });
  assert.ok(nextRight !== null && nextRight > 700 && nextRight < 890, `Expected page scroll near playhead, got ${nextRight}`);
  // After page scroll, the same playhead position must now be comfortably inside viewport (returns null)
  assert.equal(
    resolvePlayheadFollowScrollLeft!({
      playheadTimeMs: 8900,
      pixelsPerSecond: 100,
      scrollLeft: nextRight!,
      viewportWidthPx: 900,
      contentWidthPx: 3000
    }),
    null
  );

  // Already scrolled to maxScrollLeft (2100) -> returns null instead of thrashing
  assert.equal(
    resolvePlayheadFollowScrollLeft!({
      playheadTimeMs: 29_500,
      pixelsPerSecond: 100,
      scrollLeft: 2100,
      viewportWidthPx: 900,
      contentWidthPx: 3000
    }),
    null
  );

  // Playhead jumped left of current scrollLeft -> scrolls back to reveal playhead
  const nextLeft = resolvePlayheadFollowScrollLeft!({
    playheadTimeMs: 2000,
    pixelsPerSecond: 100,
    scrollLeft: 1200,
    viewportWidthPx: 900,
    contentWidthPx: 3000
  });
  assert.ok(nextLeft !== null && nextLeft <= 200, `Expected scrollLeft <= 200 to reveal 200px playhead, got ${nextLeft}`);
});

test("fractional zoomScale from Zoom to Fit survives project save, normalizeProjectData, and applyTimelineSettings", () => {
  setActivePinia(createPinia());
  const assets = useAssetsStore();
  assets.upsertAsset({
    id: "res_text",
    type: "text",
    binId: null,
    danmu: { id: "res_text", type: "text", content: "long-project" }
  });

  const timeline = useTimelineStore();
  const tailGroup = makeGroupClip("g_tail", "t1", 599_000, 1000, [
    {
      id: "inner",
      name: "Inner",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeTextClip("c_in", "inner", 0, 1000)]
    }
  ]);
  timeline.loadTimeline([
    {
      id: "t1",
      name: "Track 1",
      type: "danmu",
      visible: true,
      muted: false,
      locked: false,
      clips: [makeTextClip("c_0", "t1", 0, 2000), tailGroup]
    }
  ]);

  const computeFitTimelineZoom = (timelineCore as Record<string, unknown>).computeFitTimelineZoom as (
    durationMs: number,
    viewportWidthPx: number,
    options?: { tracks?: TimelineTrack[] }
  ) => number;
  const fitZoom = computeFitTimelineZoom(timeline.duration, 900, { tracks: timeline.tracks });
  timeline.zoomScale = fitZoom;

  const settings = timeline.getTimelineSettings();
  assert.equal(settings.zoomScale, fitZoom);

  const rawSaved = serializeProjectData({
    version: PROJECT_VERSION,
    id: "proj_fit_test",
    name: "Fit Test",
    createdAt: 1000,
    updatedAt: 2000,
    canvas: { width: 1280, height: 720 },
    assets: JSON.parse(JSON.stringify(assets.assets)),
    bins: JSON.parse(JSON.stringify(assets.bins)),
    tracks: JSON.parse(JSON.stringify(timeline.rootTracks)),
    timeline: {
      duration: timeline.rootDuration,
      ...settings
    }
  });
  const normalized = normalizeProjectData(JSON.parse(JSON.stringify(rawSaved)));
  assert.equal(
    normalized.timeline.zoomScale,
    fitZoom,
    `Expected normalizeProjectData to preserve fractional zoomScale=${fitZoom}, got ${normalized.timeline.zoomScale}`
  );

  // Simulate reopening into a fresh timeline store
  timeline.loadTimeline(normalized.tracks, normalized.timeline);
  assert.equal(
    timeline.zoomScale,
    fitZoom,
    `Expected applyTimelineSettings to restore fractional zoomScale=${fitZoom}, got ${timeline.zoomScale}`
  );
});

test("isHorizontalTimelineWheelGesture ignores vertical trackpad scroll with slight horizontal jitter", () => {
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(0, 0, false), false);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(0, 60, false), false);
  // Vertical trackpad scroll with minor horizontal jitter must NOT suppress playhead follow
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(2, 48, false), false);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(-6, 40, false), false);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(10, 10, false), false);
  // Genuine horizontal scroll or Shift+vertical wheel must suppress playhead follow
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(-24, 0, false), true);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(32, 6, false), true);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(0, 30, true), true);
  assert.equal(timelineCore.isHorizontalTimelineWheelGesture(0, 0, true), false);
});

