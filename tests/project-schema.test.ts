import test from "node:test";
import assert from "node:assert/strict";
import { normalizeProjectData, PROJECT_VERSION, serializeProjectData } from "../src/core/projectSchema";

const project = (trackColor?: unknown, clipColor?: unknown) => ({
  version: 7,
  name: "Labels",
  canvas: { width: 800, height: 450 },
  assets: [{ id: "text", type: "text", binId: null, danmu: { id: "text", type: "text", content: "x" } }],
  bins: [],
  tracks: [{
    id: "track", name: "Track", type: "danmu", visible: true, locked: false, labelColor: trackColor,
    clips: [{
      kind: "resource", id: "clip", resourceId: "text", trackId: "track", startTime: 0,
      duration: 1000, keyframes: [], labelColor: clipColor
    }]
  }]
});

test("V7 preserves optional track and clip labels and accepts older unlabeled data", () => {
  assert.equal(PROJECT_VERSION, 7);
  for (const color of [undefined, "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"]) {
    const data = normalizeProjectData(JSON.parse(JSON.stringify(project(color, color))));
    const track = normalizeProjectData(serializeProjectData(data)).tracks[0]!;
    assert.equal(track.labelColor, color);
    assert.equal(track.clips[0]!.labelColor, color);
  }
});

test("invalid labels fail with INVALID_PROJECT_SCHEMA on tracks and clips, including inside groups", () => {
  for (const color of [null, false, 0, "", "Blue", "#ff0000", "constructor", ["blue"], {}]) {
    for (const data of [project(color), project(undefined, color)]) {
      const nested = { ...data, tracks: [{ ...project().tracks[0], clips: [{
        kind: "group", id: "g", trackId: "root", startTime: 0, duration: 1000, tracks: data.tracks
      }], id: "root" }] };
      for (const input of [data, nested]) {
        assert.throws(() => normalizeProjectData(input), { code: "INVALID_PROJECT_SCHEMA" });
      }
    }
  }
});
