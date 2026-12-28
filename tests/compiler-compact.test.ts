import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ButtonDanmu } from "../src/types/danmu";
import type { TimelineCameraClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import {
  compileTimelineToBas,
  computeBasCodeStats,
  createCompactNameAllocator
} from "../src/core/compiler";
import { convertParsedBas, type BasImportResult } from "../src/core/basImport";
import { parseBas } from "./helpers/basParser";

type CompilerFixture = Parameters<typeof compileTimelineToBas> extends [infer Tracks, infer Resources, ...unknown[]]
  ? { tracks: Tracks; danmus: Resources }
  : never;

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/compiler/button-and-path.json"), "utf8")
) as CompilerFixture;

const fixtureDir = path.resolve(import.meta.dirname, "fixtures/compiler");
const fixtureNames = fs
  .readdirSync(fixtureDir)
  .filter(file => file.endsWith(".json") && !file.endsWith(".import.json"))
  .map(file => file.slice(0, -5))
  .sort();

const semanticImport = (result: BasImportResult) =>
  result.objects.map(object => ({
    type: object.resource.type,
    resource: Object.fromEntries(Object.entries(object.resource).filter(([key]) => key !== "id")),
    durationMs: object.durationMs,
    startTimeOffsetMs: object.startTimeOffsetMs,
    parentIndex:
      object.parentName === undefined
        ? undefined
        : result.objects.findIndex(candidate => candidate.name === object.parentName),
    keyframes: object.keyframes.map(keyframe => ({
      timeMs: keyframe.timeMs,
      properties: keyframe.properties,
      interpolation: keyframe.interpolation,
      easing: keyframe.easing
    }))
  }));

test("compiler compact format emits shorter single-line BAS that real bas.js parses", () => {
  const readable = compileTimelineToBas(fixture.tracks, fixture.danmus);
  const compact = compileTimelineToBas(fixture.tracks, fixture.danmus, { format: "compact" });

  assert.ok(compact.length < readable.length, "compact output should reduce character count");
  assert.ok(compact.split("\n").every(line => !/^def\s/.test(line) || /\}$/.test(line)));
  assert.doesNotThrow(() => parseBas(compact));
});

test("compiler compact format preserves import semantics for every compiler fixture", () => {
  for (const name of fixtureNames) {
    const current = JSON.parse(fs.readFileSync(path.join(fixtureDir, `${name}.json`), "utf8")) as CompilerFixture;
    const readable = compileTimelineToBas(current.tracks, current.danmus);
    const compact = compileTimelineToBas(current.tracks, current.danmus, { format: "compact" });
    const readableImported = convertParsedBas(parseBas(readable));
    const compactImported = convertParsedBas(parseBas(compact));
    assert.deepEqual(semanticImport(compactImported), semanticImport(readableImported), name);
  }
});

test("compact names avoid BAS reserved words and rig suffix collisions at scale", () => {
  const ids = Array.from({ length: 300 }, (_, index) => `clip_${index}`);
  const names = createCompactNameAllocator(ids);
  assert.equal(names.size, ids.length);
  assert.equal(new Set(names.values()).size, ids.length);
  for (const name of names.values()) {
    assert.match(name, /^[a-z][a-z0-9]*$/);
    assert.notEqual(name, "set");
    assert.notEqual(name, "def");
    assert.notEqual(name, "clone");
    assert.notEqual(name, "text");
    assert.notEqual(name, "button");
    assert.notEqual(name, "path");
  }
});

test("compact stats and ranges still map one def per exported clip", () => {
  const ranges: Array<{ clipId: string; startLine: number; endLine: number }> = [];
  const compact = compileTimelineToBas(fixture.tracks, fixture.danmus, {
    format: "compact",
    onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
  });
  const readable = compileTimelineToBas(fixture.tracks, fixture.danmus);
  const compactStats = computeBasCodeStats(compact);
  const readableStats = computeBasCodeStats(readable);
  assert.equal(compactStats.objectCount, readableStats.objectCount);
  assert.ok(compactStats.lineCount < readableStats.lineCount);
  for (const range of ranges) {
    assert.match(compact.split("\n")[range.startLine - 1]!, /^def\s+(?:text|button|path)\s+[a-z][a-z0-9]*\{/);
    assert.ok(range.endLine >= range.startLine);
  }
});

test("compact format keeps button scale rig semantics and easing syntax", () => {
  const button: ButtonDanmu = {
    id: "button_1",
    type: "button",
    text: "Click",
    x: "20%",
    y: "30%",
    scale: 1.5
  };
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "clip_button",
    resourceId: button.id,
    trackId: "track_button",
    startTime: 0,
    duration: 3000,
    keyframes: [{
      id: "keyframe_button",
      timeMs: 1500,
      properties: { x: "60%", y: "45%" },
      interpolation: "linear",
      easing: "ease-out"
    }]
  };
  const track: TimelineTrack = {
    id: "track_button",
    name: "Buttons",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [clip]
  };
  const compact = compileTimelineToBas([track], [button], { format: "compact", disableCamera: true });
  assert.match(compact, /def text a_scale\{/);
  assert.match(compact, /set a_scale\{x=60% y=45%\}1\.5s,"ease-out"/);
  assert.match(compact, /def button a\{[^\n]*parent="a_scale"/);
  assert.doesNotThrow(() => parseBas(compact));
  const imported = convertParsedBas(parseBas(compact));
  assert.equal(imported.objects.length, 1);
  assert.equal(imported.objects[0]!.resource.type, "button");
  assert.equal(imported.objects[0]!.resource.scale, 1.5);
  assert.equal(imported.objects[0]!.keyframes.at(-1)!.properties.x, "60%");
});

test("compact format keeps 3D button camera rigs parseable and linked", () => {
  const camera: TimelineCameraClip = {
    kind: "camera",
    id: "camera_1",
    trackId: "camera_sub",
    name: "Camera",
    startTime: 0,
    duration: 4000,
    cameraModel: "one-node",
    scope: "composition",
    camera: { ...DEFAULT_CAMERA_TRANSFORM, camX: 4, camY: 2, camZ: 10 },
    keyframes: []
  };
  const cameraSubTrack: TimelineTrack = {
    id: "camera_sub",
    kind: "camera",
    name: "Camera sub-track",
    type: "camera",
    visible: true,
    muted: false,
    locked: false,
    clips: [camera]
  };
  const cameraHostTrack: TimelineTrack = {
    id: "camera_host",
    name: "Camera host",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [],
    subTracks: [cameraSubTrack]
  };
  const button: ButtonDanmu = {
    id: "button_3d",
    type: "button",
    text: "3D",
    x: "30%",
    y: "50%",
    scale: 1.2
  };
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "clip_3d",
    resourceId: button.id,
    trackId: "button_track",
    startTime: 0,
    duration: 4000,
    threeD: true,
    z: 20,
    keyframes: [{
      id: "keyframe_3d",
      timeMs: 2000,
      properties: { x: "70%", y: "40%", z: 45 },
      interpolation: "linear",
      easing: "ease-out"
    }]
  };
  const buttonTrack: TimelineTrack = {
    id: "button_track",
    name: "Button",
    type: "danmu",
    visible: true,
    muted: false,
    locked: false,
    clips: [clip]
  };
  const compact = compileTimelineToBas([cameraHostTrack, buttonTrack], [button], { format: "compact" });
  assert.match(compact, /def text a_cam\{/);
  assert.match(compact, /def button a\{[^\n]*parent="a_cam"/);
  assert.doesNotThrow(() => parseBas(compact));
  const imported = convertParsedBas(parseBas(compact));
  assert.equal(imported.objects.length, 2);
  assert.ok(imported.objects.some(object => object.resource.type === "button"));
});
