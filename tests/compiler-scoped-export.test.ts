import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineGroupClip, TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import {
  compileTimelineToBas,
  countScopedExportClips,
  type BasDiagnostic
} from "../src/core/compiler";
import { buildInstance, defaultEffectParams } from "../src/core/effects";
import fadeInPlugin from "../src/effects/plugins/fade-in/index";
import shakePlugin from "../src/effects/plugins/shake/index";
import slideInPlugin from "../src/effects/plugins/slide-in/index";
import textOutlinePlugin from "../src/effects/plugins/text-outline/index";
import typewriterPlugin from "../src/effects/plugins/typewriter/index";
import { parseBas } from "./helpers/basParser";
import { computeWorkAreaResize, computeWorkAreaShift } from "../src/core/timeline";

const REF = { width: 800, height: 450 };

const makeTrack = (
  id: string,
  clips: TimelineClip[],
  options: Partial<TimelineTrack> = {}
): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  visible: true,
  muted: false,
  locked: false,
  clips,
  ...options
});

const makeResourceClip = (
  id: string,
  trackId: string,
  resourceId: string,
  overrides: Partial<TimelineResourceClip> = {}
): TimelineResourceClip => ({
  kind: "resource",
  id,
  trackId,
  resourceId,
  startTime: 0,
  duration: 2000,
  keyframes: [],
  ...overrides
});

test("Issue #84: project scope stays byte-for-byte identical to default export even when rebaseToZero is true", () => {
  const resources: AnyDanmu[] = [
    { id: "r1", type: "text", content: "Alpha", x: "20%", y: "30%" },
    { id: "r2", type: "text", content: "Beta", x: "60%", y: "40%" }
  ];
  const tracks: TimelineTrack[] = [
    makeTrack("t1", [
      makeResourceClip("c1", "t1", "r1", { startTime: 3000, duration: 2000 }),
      makeResourceClip("c2", "t1", "r2", { startTime: 5000, duration: 1500 })
    ])
  ];

  const baseline = compileTimelineToBas(tracks, resources, { reference: REF });
  const explicitProject = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "project",
    activeGroupPath: ["missing_grp"],
    selectedClipIds: ["c1"],
    rebaseToZero: true
  });

  assert.equal(explicitProject, baseline);
  assert.doesNotThrow(() => parseBas(explicitProject));
});

test("Issue #84: currentGroup export isolates nested group clips, supports rebaseToZero toggle, and never mutates source tracks", () => {
  const resources: AnyDanmu[] = [
    { id: "r_outer", type: "text", content: "OuterText", x: "10%", y: "10%" },
    { id: "r_in_a", type: "text", content: "InnerA", x: "25%", y: "25%" },
    { id: "r_in_b", type: "text", content: "InnerB", x: "75%", y: "60%" }
  ];
  const nestedGroup: TimelineGroupClip = {
    kind: "group",
    id: "grp_nested",
    trackId: "gt1",
    name: "Nested",
    startTime: 1500,
    duration: 2000,
    tracks: [makeTrack("ngt1", [makeResourceClip("c_in_b", "ngt1", "r_in_b", { startTime: 500, duration: 1500 })])]
  };
  const outerGroup: TimelineGroupClip = {
    kind: "group",
    id: "grp_outer",
    trackId: "t_grp",
    name: "OuterGroup",
    startTime: 10000,
    duration: 3500,
    tracks: [
      makeTrack("gt1", [
        makeResourceClip("c_in_a", "gt1", "r_in_a", { startTime: 0, duration: 2000 }),
        nestedGroup
      ]),
      makeTrack("gt_hidden", [makeResourceClip("c_hidden", "gt_hidden", "r_outer", { startTime: 0, duration: 1000 })], {
        visible: false
      })
    ]
  };
  const tracks: TimelineTrack[] = [
    makeTrack("t_outer", [makeResourceClip("c_outer", "t_outer", "r_outer", { startTime: 0, duration: 2000 })]),
    makeTrack("t_grp", [outerGroup])
  ];

  // 归零导出当前分组：c_in_a 从 10s -> 0s，c_in_b 从 12s (10s+1.5s+0.5s) -> 2s
  const rebased = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "currentGroup",
    activeGroupPath: ["grp_outer"],
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(rebased));
  assert.doesNotMatch(rebased, /obj_c_outer|obj_c_hidden/);
  assert.match(rebased, /def text obj_c_in_a[\s\S]*duration = 2s/);
  assert.doesNotMatch(rebased, /set obj_c_in_a \{\} 10s/);
  assert.match(rebased, /def text obj_c_in_b[\s\S]*duration = 3\.5s[\s\S]*alpha = 0/);
  assert.match(rebased, /set obj_c_in_b \{\} 2s/);

  // 保留原始时间导出当前分组：c_in_a 保持 10s，c_in_b 保持 12s
  const kept = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "currentGroup",
    activeGroupPath: ["grp_outer"],
    rebaseToZero: false
  });
  assert.doesNotThrow(() => parseBas(kept));
  assert.match(kept, /set obj_c_in_a \{\} 10s/);
  assert.match(kept, /set obj_c_in_b \{\} 12s/);

  // 进入内层子分组导出并归零：只有 c_in_b，起点归为 0s
  const nestedRebased = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "currentGroup",
    activeGroupPath: ["grp_outer", "grp_nested"],
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(nestedRebased));
  assert.doesNotMatch(nestedRebased, /obj_c_in_a/);
  assert.match(nestedRebased, /def text obj_c_in_b[\s\S]*duration = 1\.5s/);
  assert.doesNotMatch(nestedRebased, /set obj_c_in_b \{\}/);

  // 原工程数据未受任何修改
  assert.equal(outerGroup.startTime, 10000);
  assert.equal(nestedGroup.startTime, 1500);
});

test("#134 context keeps overlapping root timestamps, visible parent chains and a hidden host's own group", () => {
  const resources: AnyDanmu[] = [{ id: "r", type: "text", content: "Layer" }];
  const group: TimelineGroupClip = {
    kind: "group", name: "G", id: "G", trackId: "host", startTime: 10000, duration: 4000,
    tracks: [
      makeTrack("fg", [makeResourceClip("A", "fg", "r", { startTime: 500, parentClipId: "OuterParent" })]),
      makeTrack("tail", [makeResourceClip("B", "tail", "r", { startTime: 2000 })]),
      makeTrack("off", [makeResourceClip("hidden", "off", "r")], { visible: false })
    ]
  };
  const tracks = [
    makeTrack("host", [group]),
    makeTrack("bg", [
      makeResourceClip("OutEarly", "bg", "r", { duration: 5000 }),
      makeResourceClip("Bg", "bg", "r", { startTime: 8000, duration: 8000 }),
      makeResourceClip("OutLate", "bg", "r", { startTime: 20000 })
    ]),
    makeTrack("family", [
      makeResourceClip("Grand", "family", "r", { startTime: 4000 }),
      makeResourceClip("OuterParent", "family", "r", { startTime: 8000, parentClipId: "Grand" }),
      makeResourceClip("AtEnd", "family", "r", { startTime: 14000 })
    ]),
    makeTrack("silent", [makeResourceClip("muted", "silent", "r", { startTime: 11000, disabled: true })]),
    makeTrack("sound", [makeResourceClip("audio", "sound", "audio", { duration: 30000 })], { type: "audio" })
  ];
  const preview = (mode: "context" | "isolated") => compileTimelineToBas(tracks, resources, {
    groupPreview: { path: ["G"], mode }
  });
  for (const visible of [true, false]) {
    tracks[0]!.visible = visible;
    const before = JSON.stringify(tracks);
    const code = preview("context");
    // Hidden ancestors must not lift the group above its siblings in the equal-zIndex DOM order.
    assert.deepEqual(Array.from(parseBas(code).defs, def => def.name), [
      "obj_A", "obj_B", "obj_Bg", "obj_Grand", "obj_OuterParent"
    ]);
    assert.match(code, /set obj_A \{\} 10\.5s/);
    assert.match(code, /set obj_Bg \{\} 8s/);
    assert.match(code, /parent = "obj_OuterParent"/);
    assert.match(code, /parent = "obj_Grand"/);
    const isolated = preview("isolated");
    assert.deepEqual(Array.from(parseBas(isolated).defs, def => def.name), ["obj_B"]);
    assert.match(isolated, /set obj_B \{\} 2s/);
    assert.equal(JSON.stringify(tracks), before);
  }
  group.disabled = true;
  assert.equal(preview("isolated"), "");
  assert.equal(preview("context"), "");
  group.disabled = false;
  assert.equal(compileTimelineToBas(tracks, resources, { groupPreview: { path: ["G", "gone"], mode: "context" } }), "");
  const grand = tracks[2]!.clips[0]!;
  assert.equal(grand.kind, "resource");
  grand.parentClipId = "A";
  assert.throws(() => preview("context"), /Cyclic parent/);
  grand.parentClipId = "missing";
  assert.throws(() => preview("context"), /Missing or hidden parent clip missing/);
});

test("#134: decimal group context cuts exclude layers touching either end of the preview window", () => {
  const group: TimelineGroupClip = {
    id: "g", kind: "group", trackId: "host", startTime: 161.6, duration: 100,
    tracks: [makeTrack("local", [makeResourceClip("inside", "local", "r", { duration: 100 })])]
  };
  const tracks = [makeTrack("host", [group]), makeTrack("outside", [
    makeResourceClip("early", "outside", "r", { startTime: 128.3, duration: 33.3 }),
    makeResourceClip("late", "outside", "r", { startTime: 261.6 })
  ])];
  const code = compileTimelineToBas(tracks, [{ id: "r", type: "text", content: "Cut" }], {
    groupPreview: { path: ["g"], mode: "context" }
  });
  assert.deepEqual(Array.from(parseBas(code).defs, def => def.name), ["obj_inside"]);
});

test("Issue #84: selection export handles individual clips, group selection, audio filtering, and parent diagnostics", () => {
  const resources: AnyDanmu[] = [
    { id: "r_p", type: "text", content: "Parent", x: "50%", y: "40%" },
    { id: "r_c", type: "text", content: "Child", x: "10%", y: "20%" },
    { id: "r_btn", type: "button", text: "Click", x: "30%", y: "50%", scale: 1.5 }
  ];
  const fadeEffect = buildInstance(fadeInPlugin, "button", defaultEffectParams(fadeInPlugin), { span: [0, 500] });
  const parentClip = makeResourceClip("c_parent", "t1", "r_p", { startTime: 5000, duration: 3000 });
  const childClip = makeResourceClip("c_child", "t1", "r_c", {
    startTime: 6000,
    duration: 1500,
    parentClipId: "c_parent"
  });
  const btnClip = makeResourceClip("c_btn", "t2", "r_btn", {
    startTime: 7000,
    duration: 2000,
    effects: [fadeEffect],
    keyframes: [{ id: "kf_btn", timeMs: 2000, properties: { x: "60%" } }]
  });
  const groupClip: TimelineGroupClip = {
    kind: "group",
    id: "grp_sel",
    trackId: "t2",
    name: "SelGrp",
    startTime: 8000,
    duration: 2000,
    tracks: [
      makeTrack("gt_vis", [makeResourceClip("c_grp_vis", "gt_vis", "r_c", { startTime: 500, duration: 1000 })]),
      makeTrack("gt_hid", [makeResourceClip("c_grp_hid", "gt_hid", "r_c", { startTime: 0, duration: 1000 })], {
        visible: false
      })
    ]
  };
  const audioClip = makeResourceClip("c_audio", "t_audio", "aud_1", { startTime: 0, duration: 5000 });
  const tracks: TimelineTrack[] = [
    makeTrack("t_audio", [audioClip], { type: "audio" }),
    makeTrack("t1", [parentClip, childClip]),
    makeTrack("t2", [btnClip, groupClip])
  ];

  // 音频片段与相机片段不计入可导出数量
  assert.equal(
    countScopedExportClips(tracks, {
      scope: "selection",
      selectedClipIds: ["c_audio", "c_btn"],
      audioResourceIds: ["aud_1"]
    }),
    1
  );
  assert.equal(
    countScopedExportClips(tracks, {
      scope: "selection",
      selectedClipIds: ["c_audio"],
      audioResourceIds: ["aud_1"]
    }),
    0
  );

  // 选中父子片段 + 按钮（含 _scale 支架与淡入特效）归零导出：起点 5s -> 0s，子片段保留 +1s 偏移，按钮保留 +2s 偏移
  const selectionBas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    audioResourceIds: ["aud_1"],
    scope: "selection",
    selectedClipIds: ["c_audio", "c_parent", "c_child", "c_btn"],
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(selectionBas));
  assert.match(selectionBas, /def text obj_c_parent[\s\S]*duration = 3s/);
  assert.doesNotMatch(selectionBas, /set obj_c_parent \{\} 5s/);
  assert.match(selectionBas, /def text obj_c_child[\s\S]*parent = "obj_c_parent"[\s\S]*duration = 2\.5s[\s\S]*alpha = 0/);
  assert.match(selectionBas, /set obj_c_child \{\} 1s/);
  assert.match(selectionBas, /def text obj_c_btn_scale[\s\S]*duration = 4s/);
  assert.match(selectionBas, /set obj_c_btn_scale \{\} 2s/);

  // 选中包含组片段时展开组内可见片段并跳过隐藏轨道
  const groupSelBas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "selection",
    selectedClipIds: ["grp_sel"],
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(groupSelBas));
  assert.match(groupSelBas, /def text obj_c_grp_vis[\s\S]*duration = 1s/);
  assert.doesNotMatch(groupSelBas, /obj_c_grp_hid|set obj_c_grp_vis \{\} 8\.5s/);

  // 仅选中子片段未选中父片段时沿用诊断报错
  const diags: BasDiagnostic[] = [];
  compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "selection",
    selectedClipIds: ["c_child"],
    rebaseToZero: true,
    onDiagnostic: diag => diags.push(diag)
  });
  assert.equal(diags.length, 1);
  assert.equal(diags[0]!.clipId, "c_child");
  assert.match(diags[0]!.message, /Missing or hidden parent clip c_parent/);

  // 原片段时间未被修改
  assert.equal(parentClip.startTime, 5000);
  assert.equal(childClip.startTime, 6000);
  assert.equal(btnClip.startTime, 7000);
});

test("Issue #84: selection export inside activeGroupPath handles left-trimmed clips and hidden-ancestor fallback", () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "Trimmed", x: "10%", y: "50%" }];
  const trimmedClip = makeResourceClip("c_trim", "gt1", "r1", {
    startTime: 2000,
    duration: 2000,
    baseKeyframeTimeMs: -1000,
    keyframes: [{ id: "kf_end", timeMs: 1000, properties: { x: "90%" } }]
  });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_hid",
    trackId: "t_hid",
    name: "HiddenHost",
    startTime: 5000,
    duration: 4000,
    tracks: [makeTrack("gt1", [trimmedClip])]
  };
  const tracks: TimelineTrack[] = [makeTrack("t_hid", [group], { visible: false })];

  assert.equal(
    countScopedExportClips(tracks, {
      scope: "selection",
      activeGroupPath: ["grp_hid"],
      selectedClipIds: ["c_trim"]
    }),
    1
  );

  const bas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "selection",
    activeGroupPath: ["grp_hid"],
    selectedClipIds: ["c_trim"],
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(bas));
  assert.match(bas, /x = 50%/);
  assert.match(bas, /def text obj_c_trim[\s\S]*duration = 2s/);
  assert.doesNotMatch(bas, /set obj_c_trim \{\}/);
});

test("Issue #123: work-area resize and shift plans keep boundaries and span stable", () => {
  assert.deepEqual(
    computeWorkAreaResize({ startMs: 1000, endMs: 3000 }, "in", 2900, { durationMs: 5000, fps: 30 }),
    { startMs: 2900, endMs: 3000 }
  );
  assert.deepEqual(
    computeWorkAreaResize({ startMs: 1000, endMs: 3000 }, "out", 1050, { durationMs: 5000, fps: 30 }),
    { startMs: 1000, endMs: 1100 }
  );
  assert.deepEqual(
    computeWorkAreaShift({ startMs: 1000, endMs: 3000 }, 2500, { durationMs: 4000 }),
    { startMs: 2000, endMs: 4000 }
  );
  assert.deepEqual(
    computeWorkAreaResize({ startMs: 1000, endMs: 3000 }, "in", -500, { durationMs: 5000, fps: 30 }),
    { startMs: 0, endMs: 3000 }
  );
  assert.deepEqual(
    computeWorkAreaResize({ startMs: 1000, endMs: 3000 }, "out", 7000, { durationMs: 5000, fps: 30 }),
    { startMs: 1000, endMs: 5000 }
  );
  assert.deepEqual(
    computeWorkAreaShift({ startMs: 1000, endMs: 3000 }, -5000, { durationMs: 4000 }),
    { startMs: 0, endMs: 2000 }
  );
});

test("Issue #123: work-area export clips both boundaries, keeps source data intact, and rebases to In", () => {
  const resources: AnyDanmu[] = [
    { id: "r_left", type: "text", content: "Left", x: "10%", y: "20%" },
    { id: "r_right", type: "text", content: "Right", x: "30%", y: "40%" },
    { id: "r_full", type: "text", content: "Full", x: "50%", y: "60%" },
    { id: "r_out", type: "text", content: "Out", x: "70%", y: "80%" }
  ];
  const left = makeResourceClip("c_left", "t1", "r_left", {
    startTime: 0,
    duration: 3000,
    baseKeyframeTimeMs: 500,
    effects: [
      buildInstance(fadeInPlugin, "text", { ...defaultEffectParams(fadeInPlugin), percent: 100 }, { span: [0, 3000] })
    ],
    keyframes: [
      { id: "left_1", timeMs: 1000, properties: { x: "20%" } },
      { id: "left_2", timeMs: 2500, properties: { x: "80%" } }
    ]
  });
  const right = makeResourceClip("c_right", "t1", "r_right", { startTime: 1500, duration: 2000 });
  const full = makeResourceClip("c_full", "t1", "r_full", { startTime: 0, duration: 5000 });
  const out = makeResourceClip("c_out", "t1", "r_out", { startTime: 3000, duration: 500 });
  const tracks = [makeTrack("t1", [left, right, full, out])];

  const rebased = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 1000, endMs: 2500 },
    rebaseToZero: true
  });

  assert.doesNotThrow(() => parseBas(rebased));
  assert.match(rebased, /def text obj_c_left[\s\S]*duration = 1\.5s/);
  assert.match(rebased, /def text obj_c_left[\s\S]*alpha =/);
  assert.match(rebased, /alpha = 0\.3333/);
  assert.match(rebased, /def text obj_c_right[\s\S]*duration = 1\.5s/);
  assert.match(rebased, /def text obj_c_full[\s\S]*duration = 1\.5s/);
  assert.doesNotMatch(rebased, /obj_c_out/);
  assert.match(rebased, /set obj_c_left \{ x = 80% \} 1\.5s/);
  assert.match(rebased, /set obj_c_right \{\}[\s\S]*0\.5s/);
  assert.doesNotMatch(rebased, /set obj_c_left \{\}[\s\S]*1s/);

  assert.equal(left.startTime, 0);
  assert.equal(left.duration, 3000);
  assert.equal(left.baseKeyframeTimeMs, 500);
  assert.equal(left.keyframes?.[0]?.timeMs, 1000);
});

test("Issue #227: work-area left crop shifts an implicit base time across In", () => {
  const resources: AnyDanmu[] = [{ id: "r_implicit", type: "text", content: "Implicit", x: "0%", y: "20%" }];
  const clip = makeResourceClip("c_implicit", "t1", "r_implicit", {
    startTime: 0,
    duration: 2000,
    keyframes: [{ id: "kf_move", timeMs: 1000, properties: { x: "100%" } }]
  });
  const tracks = [makeTrack("t1", [clip])];

  const bas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 500, endMs: 1500 },
    rebaseToZero: true
  });

  assert.doesNotThrow(() => parseBas(bas));
  // At In=500ms the original animation is halfway to 100%, and that pose must
  // remain the exported initial value after the keyframe is shifted to 500ms.
  assert.match(bas, /def text obj_c_implicit[\s\S]*x = 50%/);
  assert.match(bas, /set obj_c_implicit \{ x = 100% \} 0\.5s/);
  assert.equal(clip.baseKeyframeTimeMs, undefined);
  assert.equal(clip.keyframes?.[0]?.timeMs, 1000);
});

test("Issue #227: work-area left crop preserves an explicit base time and its cross-In interpolation", () => {
  const resources: AnyDanmu[] = [{ id: "r_explicit", type: "text", content: "Explicit", x: "0%", y: "20%" }];
  const clip = makeResourceClip("c_explicit", "t1", "r_explicit", {
    startTime: 0,
    duration: 2000,
    baseKeyframeTimeMs: 500,
    keyframes: [{ id: "kf_move", timeMs: 1500, properties: { x: "100%" } }]
  });

  const bas = compileTimelineToBas([makeTrack("t1", [clip])], resources, {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 1000, endMs: 2000 },
    rebaseToZero: true
  });

  assert.doesNotThrow(() => parseBas(bas));
  assert.match(bas, /def text obj_c_explicit[\s\S]*x = 50%/);
  assert.match(bas, /set obj_c_explicit \{ x = 100% \} 0\.5s/);
  assert.equal(clip.baseKeyframeTimeMs, 500);
  assert.equal(clip.keyframes?.[0]?.timeMs, 1500);
});

test("Issue #123: work-area export honors left-closed right-open zero-duration clips and nested group offsets", () => {
  const resources: AnyDanmu[] = [
    { id: "r_at_in", type: "text", content: "AtIn", x: "10%", y: "10%" },
    { id: "r_at_out", type: "text", content: "AtOut", x: "20%", y: "20%" },
    { id: "r_nested", type: "text", content: "Nested", x: "30%", y: "30%" }
  ];
  const nested = makeResourceClip("c_nested", "nt1", "r_nested", { startTime: 500, duration: 2000 });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_work",
    trackId: "tg",
    startTime: 5000,
    duration: 3000,
    tracks: [makeTrack("nt1", [nested])]
  };
  const tracks = [
    makeTrack("t1", [
      makeResourceClip("c_at_in", "t1", "r_at_in", { startTime: 1000, duration: 0 }),
      makeResourceClip("c_at_out", "t1", "r_at_out", { startTime: 2500, duration: 0 })
    ]),
    makeTrack("tg", [group])
  ];

  const rootBas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 1000, endMs: 2500 },
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(rootBas));
  assert.match(rootBas, /obj_c_at_in/);
  assert.doesNotMatch(rootBas, /obj_c_at_out/);

  const nestedBas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "workArea",
    activeGroupPath: ["grp_work"],
    workArea: { startMs: 500, endMs: 1500 },
    rebaseToZero: true
  });
  assert.doesNotThrow(() => parseBas(nestedBas));
  assert.match(nestedBas, /def text obj_c_nested[\s\S]*duration = 1s/);
  assert.doesNotMatch(nestedBas, /set obj_c_nested \{\}/);
});

test("Issue #123: work-area export slices dynamic and static effects without mutating the source", () => {
  const resource: AnyDanmu = { id: "r_effects", type: "text", content: "Effects", x: "50%", y: "50%" };
  const clip = makeResourceClip("c_effects", "t1", resource.id, {
    startTime: 0,
    duration: 5000,
    effects: [
      buildInstance(slideInPlugin, "text", defaultEffectParams(slideInPlugin), { span: [500, 2500] }),
      buildInstance(shakePlugin, "text", defaultEffectParams(shakePlugin), { span: [500, 4500] }),
      buildInstance(typewriterPlugin, "text", defaultEffectParams(typewriterPlugin), { span: [1000, 4000] }),
      buildInstance(textOutlinePlugin, "text", defaultEffectParams(textOutlinePlugin), { span: [0, 5000] })
    ]
  });
  const tracks = [makeTrack("t1", [clip])];

  const bas = compileTimelineToBas(tracks, [resource], {
    reference: REF,
    scope: "workArea",
    workArea: { startMs: 1000, endMs: 3000 },
    rebaseToZero: true
  });

  assert.doesNotThrow(() => parseBas(bas));
  assert.match(bas, /def text obj_c_effects[\s\S]*duration = 2s/);
  assert.match(bas, /strokeWidth = 2/);
  assert.match(bas, /set obj_c_effects \{ x =/);
  assert.equal(clip.startTime, 0);
  assert.equal(clip.duration, 5000);
  assert.equal(clip.effects?.[0]?.span[0], 500);
  assert.equal(clip.effects?.[0]?.span[1], 2500);
});

test("Issue #123: work-area export reports a missing parent and preserves hidden-ancestor camera fallback", () => {
  const resources: AnyDanmu[] = [
    { id: "r_parent", type: "text", content: "Parent", x: "20%", y: "20%" },
    { id: "r_child", type: "text", content: "Child", x: "40%", y: "40%" }
  ];
  const parent = makeResourceClip("c_parent_outside", "gt1", "r_parent", { startTime: 0, duration: 500 });
  const child = makeResourceClip("c_child_inside", "gt1", "r_child", {
    startTime: 1000,
    duration: 1500,
    parentClipId: parent.id
  });
  const group: TimelineGroupClip = {
    kind: "group",
    id: "grp_hidden_work",
    trackId: "t_hidden_work",
    name: "Hidden work area",
    startTime: 5000,
    duration: 4000,
    tracks: [makeTrack("gt1", [parent, child])]
  };
  const tracks = [makeTrack("t_hidden_work", [group], { visible: false })];
  const diagnostics: BasDiagnostic[] = [];

  const bas = compileTimelineToBas(tracks, resources, {
    reference: REF,
    scope: "workArea",
    activeGroupPath: [group.id],
    workArea: { startMs: 1000, endMs: 2500 },
    rebaseToZero: true,
    onDiagnostic: diagnostic => diagnostics.push(diagnostic)
  });

  assert.doesNotThrow(() => parseBas(bas));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.clipId, child.id);
  assert.match(diagnostics[0]?.message ?? "", /Missing or hidden parent clip c_parent_outside/);
  assert.equal(parent.startTime, 0);
  assert.equal(child.startTime, 1000);
});
