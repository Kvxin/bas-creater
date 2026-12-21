import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu, ButtonDanmu, TextDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { convertParsedBas } from "../src/core/basImport";
import { DEFAULT_CAMERA_TRANSFORM } from "../src/core/camera";
import { compileClipToBas, compileTimelineToBas, type BasDiagnostic } from "../src/core/compiler";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import fadeInPlugin from "../src/effects/plugins/fade-in/index";
import { parseBas } from "./helpers/basParser";

const makeTrack = (id: string, clips: TimelineClip[], subTracks?: TimelineTrack["subTracks"]): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...(subTracks ? { subTracks } : {})
});

const makeButton = (id = "b1", extra: Partial<ButtonDanmu> = {}): ButtonDanmu => ({
  id,
  type: "button",
  text: "Click",
  x: "20%",
  y: "30%",
  scale: 1.5,
  ...extra
});

const makeClip = (
  id: string,
  resourceId: string,
  extra: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId,
  trackId: "t1",
  startTime: 0,
  duration: 4000,
  keyframes: [],
  ...extra
});

test("Issue #56: independent button with scale !== 1 and x/y animation compiles via _scale rig and folds back cleanly on import", () => {
  const button = makeButton("b1", { x: "20%", y: "30%", scale: 1.5 });
  const clip = makeClip("cb", "b1", {
    duration: 3000,
    keyframes: [
      { id: "k1", timeMs: 1500, properties: { x: "60%", y: "45%" }, interpolation: "linear", easing: "ease-out" }
    ]
  });

  const code = compileTimelineToBas([makeTrack("t1", [clip])], [button]);
  assert.match(code, /def text obj_cb_scale \{/);
  assert.match(code, /content = "\\u200b"|content = "\u200b"/);
  assert.match(code, /textShadow = 0/);
  assert.match(code, /scale = 1\.5/);
  assert.match(code, /def button obj_cb \{/);
  assert.match(code, /parent = "obj_cb_scale"/);
  assert.doesNotMatch(code, /set obj_cb [^\n]*\b[xy]\s*=/);

  const parsed = parseBas(code);
  assert.equal(parsed.defs.length, 2);
  const rigDef = parsed.defs.find(d => d.name === "obj_cb_scale");
  const btnDef = parsed.defs.find(d => d.name === "obj_cb");
  assert.ok(rigDef && btnDef);
  assert.equal(rigDef.type, "DefText");
  assert.equal((rigDef.attrs.scale as { value: number }).value, 1.5);
  assert.equal(btnDef.type, "DefButton");
  assert.equal(btnDef.attrs.parent, "obj_cb_scale");
  assert.equal((btnDef.attrs.scale as { value: number } | undefined)?.value ?? 1, 1);

  const imported = convertParsedBas(parsed);
  assert.equal(imported.objects.length, 1);
  const obj = imported.objects[0]!;
  assert.equal(obj.name, "obj_cb");
  assert.equal(obj.parentName, undefined);
  assert.equal(obj.resource.type, "button");
  assert.equal(obj.resource.scale, 1.5);
  assert.equal(obj.resource.x, "20%");
  assert.equal(obj.resource.y, "30%");
  assert.equal(obj.keyframes.length, 2);
  assert.equal(obj.keyframes[1]!.timeMs, 1500);
  assert.equal(obj.keyframes[1]!.properties.x, "60%");
  assert.equal(obj.keyframes[1]!.properties.y, "45%");
  assert.equal(obj.keyframes[1]!.easing, "ease-out");
});

test("Issue #56: delayed button with seek target, zIndex, and instant text/fontSize keyframes preserves timing and folds back", () => {
  const button = makeButton("b_delay", {
    x: "15%",
    y: "25%",
    scale: 1.75,
    zIndex: 5,
    target: { seek: { timeMs: 0 } }
  });
  const clip = makeClip("cd", "b_delay", {
    startTime: 2000,
    duration: 3000,
    keyframes: [
      { id: "k1", timeMs: 1000, properties: { x: "55%", text: "Go", fontSize: 30 }, interpolation: "linear" }
    ]
  });

  const code = compileClipToBas(clip, button);
  assert.match(code, /def text obj_cd_scale \{/);
  assert.match(code, /zIndex = 5/);
  assert.match(code, /duration = 5s/);
  assert.match(code, /set obj_cd_scale \{\} 2s/);
  assert.match(code, /seek \{\s+time = 0\.001s/);
  assert.match(code, /set obj_cd \{\} 2s\nthen set obj_cd \{ alpha = 1 \} 0s/);

  const parsed = parseBas(code);
  const imported = convertParsedBas(parsed);
  assert.equal(imported.objects.length, 1);
  const obj = imported.objects[0]!;
  assert.equal(obj.name, "obj_cd");
  assert.equal(obj.startTimeOffsetMs, 2000);
  assert.equal(obj.durationMs, 3000);
  assert.equal(obj.resource.opacity, 1);
  assert.equal(obj.parentName, undefined);
  assert.equal(obj.resource.type, "button");
  assert.equal(obj.resource.scale, 1.75);
  assert.equal(obj.resource.zIndex, 5);
  assert.deepEqual((obj.resource as ButtonDanmu).target, { seek: { timeMs: 1 } });
  const moveFrame = obj.keyframes.find(kf => kf.timeMs === 1000);
  assert.ok(moveFrame);
  assert.equal(moveFrame.properties.x, "55%");
  assert.equal(moveFrame.properties.text, "Go");
  assert.equal(moveFrame.properties.fontSize, 30);
});

test("Issue #56: scaled moving button with fade-in opacity effect compiles and round-trips without phantom rig object", () => {
  const button = makeButton("b_fx", { x: "10%", y: "20%", scale: 1.5 });
  const fadeEffect = buildInstance(
    fadeInPlugin,
    "button",
    { ...defaultEffectParams(fadeInPlugin), percent: 25 },
    { id: "fx_fade", span: [0, 4000] },
    4000
  );
  const clip = makeClip("cfx", "b_fx", {
    duration: 4000,
    effects: [fadeEffect],
    keyframes: [{ id: "k1", timeMs: 2000, properties: { x: "40%" }, interpolation: "linear" }]
  });

  const code = compileTimelineToBas([makeTrack("t1", [clip])], [button]);
  assert.match(code, /def text obj_cfx_scale \{/);
  assert.match(code, /set obj_cfx \{ alpha = 1 \} 1s/);

  const parsed = parseBas(code);
  const imported = convertParsedBas(parsed);
  assert.equal(imported.objects.length, 1);
  assert.equal(imported.objects[0]!.name, "obj_cfx");
  assert.equal(imported.objects[0]!.resource.scale, 1.5);
});

test("Issue #56: scale=1 moving button or static scaled button emits no _scale rig", () => {
  const unitMoveBtn = makeButton("b_unit", { scale: 1 });
  const unitMoveClip = makeClip("cu", "b_unit", {
    keyframes: [{ id: "k1", timeMs: 1000, properties: { x: "40%" }, interpolation: "linear" }]
  });
  const unitCode = compileTimelineToBas([makeTrack("t1", [unitMoveClip])], [unitMoveBtn]);
  assert.doesNotMatch(unitCode, /_scale/);
  assert.equal(parseBas(unitCode).defs.length, 1);

  const staticScaledBtn = makeButton("b_static", { scale: 1.5 });
  const staticScaledClip = makeClip("cs", "b_static", {
    keyframes: [{ id: "k1", timeMs: 1000, properties: { text: "Updated" }, interpolation: "step" }]
  });
  const staticCode = compileTimelineToBas([makeTrack("t1", [staticScaledClip])], [staticScaledBtn]);
  assert.doesNotMatch(staticCode, /_scale/);
  assert.equal(parseBas(staticCode).defs.length, 1);
});

test("Issue #56: 3D camera button uses _cam rig when enabled, and falls back to _scale rig when camera disabled", () => {
  const button = makeButton("b_3d", { scale: 1.5 });
  const clip = makeClip("c3d", "b_3d", {
    threeD: true,
    keyframes: [{ id: "k1", timeMs: 1000, properties: { x: "40%" }, interpolation: "linear" }]
  });
  const camTrack = makeTrack("t1", [clip], [
    {
      id: "t1_cam",
      name: "Camera",
      type: "danmu",
      kind: "camera",
      visible: true,
      muted: false,
      locked: false,
      clips: [
        {
          kind: "camera",
          id: "cam1",
          trackId: "t1_cam",
          startTime: 0,
          duration: 4000,
          cameraModel: "one-node",
          scope: "composition",
          camera: { ...DEFAULT_CAMERA_TRANSFORM, camZ: 20 },
          keyframes: []
        }
      ]
    }
  ]);

  const code3d = compileTimelineToBas([camTrack], [button]);
  assert.match(code3d, /def text obj_c3d_cam \{/);
  assert.doesNotMatch(code3d, /obj_c3d_scale/);

  const code2d = compileTimelineToBas([camTrack], [button], { disableCamera: true });
  assert.match(code2d, /def text obj_c3d_scale \{/);
  assert.doesNotMatch(code2d, /obj_c3d_cam/);
});

test("Issue #56: parented button with scale !== 1 and x/y animation emits non-blocking buttonScaleLostInMove warning", () => {
  const parentText: TextDanmu = { id: "tp", type: "text", content: "Parent", x: "20%", y: "20%" };
  const childBtn = makeButton("bc", { x: "10%", y: "10%", scale: 1.5 });
  const parentClip = makeClip("cp", "tp");
  const childClip = makeClip("cc", "bc", {
    name: "子按钮",
    parentClipId: "cp",
    keyframes: [{ id: "k1", timeMs: 1000, properties: { x: "50%" }, interpolation: "linear" }]
  });

  const diagnostics: BasDiagnostic[] = [];
  const errors: string[] = [];
  const code = compileTimelineToBas([makeTrack("t1", [parentClip, childClip])], [parentText, childBtn], {
    onDiagnostic: diag => diagnostics.push(diag),
    onError: msg => errors.push(msg)
  });

  assert.equal(errors.length, 0);
  assert.doesNotMatch(code, /_scale/);
  assert.equal(parseBas(code).defs.length, 2);
  assert.equal(diagnostics.length, 1);
  const diag = diagnostics[0]! as BasDiagnostic & { severity?: string; code?: string };
  assert.equal(diag.severity, "warning");
  assert.equal(diag.code, "buttonScaleLostInMove");
  assert.equal(diag.clipId, "cc");
  assert.equal(diag.property, "scale");
});

test("Issue #56: convertParsedBas does not falsely fold genuine user-authored *_scale text objects", () => {
  const userRigCode = `
def text btn_scale {
    content = "Visible label"
    x = 20%
    y = 30%
    scale = 1.5
    duration = 3s
}
def button btn {
    text = "Go"
    parent = "btn_scale"
    duration = 3s
}
set btn_scale { x = 40% } 1s
`;
  const importedVisible = convertParsedBas(parseBas(userRigCode));
  assert.equal(importedVisible.objects.length, 2);

  const nonZeroChildCode = `
def text btn_scale {
    content = "\u200b"
    textShadow = 0
    x = 20%
    scale = 1.5
    duration = 3s
}
def button btn {
    text = "Go"
    x = 10%
    parent = "btn_scale"
    duration = 3s
}
set btn_scale { x = 40% } 1s
`;
  const importedOffsetChild = convertParsedBas(parseBas(nonZeroChildCode));
  assert.equal(importedOffsetChild.objects.length, 2);
});
