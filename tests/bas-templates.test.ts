import assert from "node:assert/strict";
import test from "node:test";
import { convertParsedBas } from "../src/core/basImport";
import { planBasTemplates, serializeBasDefinition, type BasDefinition } from "../src/core/basTemplates";
import {
  compileTimelineToBas,
  computeBasCodeStats,
  resolveBasParseError,
  type BasDiagnostic,
  type BasExportFormat
} from "../src/core/compiler";
import type { AnyDanmu, ButtonDanmu } from "../src/types/danmu";
import type { TimelineResourceClip, TimelineTrack } from "../src/types/timeline";
import { parseBas, pretreatBas } from "./helpers/basParser";
import { stabilizeImport } from "./helpers/golden";

const clipsFor = (resourceId: string, count: number): TimelineResourceClip[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `clip_${String(i).padStart(7, "0")}`,
    kind: "resource",
    trackId: "track",
    resourceId,
    startTime: 0,
    duration: 2000
  }));
const track = (clips: TimelineTrack["clips"]): TimelineTrack => ({
  id: "track",
  name: "Test",
  type: "danmu",
  visible: true,
  muted: false,
  locked: false,
  clips
});
const text: AnyDanmu = {
  id: "title",
  type: "text",
  x: "50%",
  y: "86%",
  anchorX: 0.5,
  anchorY: 1,
  color: 0xffeedd,
  content: 'line 1\n"line 2" \\ 倒影',
  fontSize: 44,
  fontFamily: "Noto Sans SC, Arial",
  strokeColor: 0,
  strokeWidth: 2,
  textShadow: 0
};
const path: AnyDanmu = {
  id: "path",
  type: "path",
  viewBox: "0, 0, 500, 500",
  width: "14%",
  d: `M0 0 ${Array.from({ length: 330 }, (_, i) => `L${i} ${i % 49}`).join(" ")} Z`
};

const roundTrip = (code: string) => {
  const parsed = parseBas(code);
  const runtime = pretreatBas(parsed);
  const result = stabilizeImport(convertParsedBas(parsed));
  assert.deepEqual(result.warnings, []);
  // bas.js 不给 button/path 补 alpha；与显式 1 的 CSS 和编辑器默认值相同。
  for (const { resource } of result.objects) {
    if (resource.type === "button" || resource.type === "path") resource.opacity ??= 1;
  }
  return { runtime, result };
};

const compare = (tracks: TimelineTrack[], resources: AnyDanmu[], format: BasExportFormat, minimum = 0) => {
  const diagnostics: BasDiagnostic[] = [];
  const before = JSON.stringify({ tracks, resources });
  const plain = compileTimelineToBas(tracks, resources, { format });
  const code = compileTimelineToBas(tracks, resources, {
    format,
    dedupeTemplates: true,
    onDiagnostic: d => diagnostics.push(d)
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(JSON.stringify({ tracks, resources }), before);
  assert.ok(code.length <= plain.length * (1 - minimum), `${plain.length} -> ${code.length}`);
  assert.equal(compileTimelineToBas(tracks, resources, { format, dedupeTemplates: true }), code);
  const actual = roundTrip(code);
  assert.deepEqual(actual, roundTrip(plain));
  assert.equal(Object.keys(actual.runtime.animations).length, computeBasCodeStats(code).objectCount);
  return { code, plain, objects: actual.result.objects };
};

test("#203 counts let instances and ordinary defs, excluding templates", () => {
  const source = ["def path t0(p0=50%){x=p0}", ...Array.from({ length: 40 }, (_, i) => `let a${i}=t0(${i}%)`)].join(
    "\r\n"
  );
  assert.equal(parseBas(source).defs.length, 40);
  assert.equal(computeBasCodeStats(source).objectCount, 40);
  assert.equal(computeBasCodeStats(source).templateCount, 1);
  const mixed = `${source}\n  def text _a {content="let a=t()"}\ndef button b {}\n def text t () {}\n let c = t()`;
  assert.deepEqual(computeBasCodeStats(mixed), {
    objectCount: 43,
    templateCount: 2,
    lineCount: 45,
    charCount: mixed.length
  });
  assert.deepEqual(computeBasCodeStats("def text a {}"), { objectCount: 1, lineCount: 1, charCount: 13 });
});

for (const format of ["readable", "compact"] as const) {
  test(`#203 ${format}: forty animated paths share d, viewBox and a variable reveal alpha`, t => {
    const clips = clipsFor(path.id, 40);
    clips.forEach((clip, i) => {
      clip.startTime = i * 125;
      clip.overrides = { x: `${i}%`, y: `${90 - i}%` };
      clip.keyframes = [{ id: `kf${i}`, timeMs: 1000, properties: { x: `${i + 20}%` }, easing: "ease-out" }];
    });
    assert.ok(path.d!.length > 2000);
    const { code, plain, objects } = compare([track(clips)], [path], format, 0.85);
    t.diagnostic(`${plain.length} -> ${code.length}`);
    assert.equal(objects.length, 40);
    assert.equal(code.split(path.d!).length, 2);
    assert.equal(computeBasCodeStats(code).templateCount, 1);
    assert.match(code, /alpha\s*=\s*p\d+/);
    assert.match(code, /viewBox\s*=\s*"0 0 500 500"/);
    assert.equal(objects[39]!.startTimeOffsetMs, 4875);
    assert.deepEqual(
      objects[39]!.keyframes.map(k => [k.timeMs, k.properties.x]),
      [
        [0, "39%"],
        [1000, "59%"]
      ]
    );
  });

  test(`#203 ${format}: sixty styled subtitles retain escapes, strokes and timing`, t => {
    const clips = clipsFor(text.id, 60);
    clips.forEach((clip, i) => {
      clip.startTime = i * 2000;
      clip.overrides = { content: i % 5 ? `字幕 ${i}` : text.content };
    });
    const { code, plain, objects } = compare([track(clips)], [text], format, 0.6);
    t.diagnostic(`${plain.length} -> ${code.length}`);
    assert.equal(objects.length, 60);
    assert.equal(objects[0]!.resource.type, "text");
    assert.equal(objects[0]!.resource.content, text.content);
    assert.equal(objects[0]!.resource.strokeColor, 1);
    assert.equal(code.split("line 1").length, 2);
    assert.match(code, /^def text tpl_0\(/);
    assert.equal(code.match(/^let /gm)?.length, 60);
  });

  test(`#203 ${format}: button targets, scale and camera rigs retain object order and precise ranges`, () => {
    const button: ButtonDanmu = { id: "b", type: "button", text: "open", scale: 1.4, x: "5%", y: "8%", fontSize: 36 };
    const targets: ButtonDanmu["target"][] = [
      { seek: { timeMs: 0 } },
      { av: { bvid: "BV1xx411c7mD" } },
      { bangumi: { seasonId: 12, episodeId: 34 } },
      { av: { av: 123, page: 2 } }
    ];
    const clips = clipsFor(button.id, 16);
    clips.forEach((clip, i) => {
      clip.startTime = i * 100;
      clip.overrides = { target: targets[i % 4], x: `${i + 1}%` };
      if (i >= 8) {
        clip.threeD = true;
        clip.z = 20;
      }
      clip.keyframes = [{ id: `k${i}`, timeMs: 500, properties: { x: "70%" } }];
    });
    const tracks = [track(clips)];
    const { code, objects } = compare(tracks, [button], format);
    assert.equal(objects.length, 24); // 8 个缩放支架折叠；摄像机支架保留。
    assert.match(code, /target\s*=\s*p\d+/);
    const importedTargets = objects.map(({ resource }) => (resource.type === "button" ? resource.target : undefined));
    assert.deepEqual(importedTargets[0], { seek: { timeMs: 1 } });
    assert.deepEqual(importedTargets[1], { av: { bvid: "BV1xx411c7mD", page: 1 } });
    assert.deepEqual(importedTargets[2], targets[2]);
    assert.equal(objects[0]!.resource.scale, 1.4);
    const ranges: { clipId: string; startLine: number; endLine: number }[] = [];
    compileTimelineToBas(tracks, [button], {
      format,
      dedupeTemplates: true,
      onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
    });
    const lines = code.split("\n");
    assert.equal(ranges.length, clips.length);
    ranges.forEach(({ clipId, startLine, endLine }, i) => {
      const block = lines.slice(startLine - 1, endLine);
      assert.match(block[0]!, i < 8 ? /^let \w+_scale\s*=/ : /^let \w+_cam\s*=/);
      assert.equal(block.filter(line => line.startsWith("let ")).length, 2);
      assert.ok(block.some(line => line.startsWith("set ")));
      for (let line = startLine; line <= endLine; line++) {
        assert.ok(lines[line - 1]?.trim());
        assert.equal(resolveBasParseError(`Parse error on line: ${line}`, code, ranges).clipId, clipId);
      }
    });
  });
}

test("#203 multi-level parents, sparse defaults and compatible field sets", () => {
  const clips = clipsFor(text.id, 12);
  clips.forEach((clip, i) => {
    if (i % 3) clip.parentClipId = clips[i - 1]!.id;
    if (i === 4) clip.overrides = { content: "override" };
  });
  const { code, objects } = compare([track(clips)], [text], "readable");
  assert.match(code, /^let obj_clip_0000002 = tpl_\d+\(p\d+\s*=/m);
  assert.equal(objects[2]!.parentName, objects[1]!.name);
  assert.equal(objects[1]!.parentName, objects[0]!.name);
  assert.equal(objects[0]!.parentName, undefined);
  const paths = clipsFor(path.id, 5);
  paths[1]!.overrides = { height: "30%" };
  const result = compare([track(paths)], [path], "readable");
  assert.match(result.code, /^def path obj_clip_0000001 \{/m);
  assert.equal(result.objects[0]!.resource.type, "path");
  assert.equal(result.objects[0]!.resource.height, undefined);
});

test("#203 no template for one object or an unprofitable pair; constant definitions can use zero arguments", () => {
  const tiny: AnyDanmu = { id: "t", type: "text", content: "a" };
  for (const count of [1, 2]) {
    const { code, plain } = compare([track(clipsFor(tiny.id, count))], [tiny], "compact");
    assert.equal(code, plain);
  }
  const { code } = compare([track(clipsFor(path.id, 2))], [path], "compact");
  assert.match(code, /^def path tpl_0\(\)\{/);
});

test("#203 rejects 31 characters of savings, accepts 32 and reserves every object name", () => {
  for (const [format, threshold] of [
    ["readable", 20],
    ["compact", 31]
  ] as const) {
    const tracks = [track(clipsFor("t", 2))];
    for (const length of [threshold - 1, threshold]) {
      const { code, plain } = compare(tracks, [{ type: "text", id: "t", content: "a".repeat(length) }], format);
      assert.equal(plain.length - code.length, length < threshold ? 0 : 32);
    }
  }
  const definitions = ["tpl_0", "tpl_1", "a_scale", "b_cam"].map((name): BasDefinition => ({
    name,
    type: "text",
    fields: { content: '"a repeated long string for reuse"', duration: "2s" }
  }));
  const plan = planBasTemplates(definitions, "compact");
  assert.match(plan.header, /^def text tpl_2\(/);
  const code = plan.header + definitions.map(d => plan.calls.get(d) ?? serializeBasDefinition(d, "compact")).join("");
  assert.deepEqual(
    Array.from(parseBas(code).defs, d => d.name),
    definitions.map(d => d.name)
  );
});

test("#203 real parser errors in an instance and its following set resolve to the source clip", () => {
  const clips = clipsFor(text.id, 4);
  clips[2]!.overrides = { x: "33%" };
  clips[2]!.keyframes = [{ id: "move", timeMs: 1500, properties: { x: "80%" } }];
  const ranges: { clipId: string; startLine: number; endLine: number }[] = [];
  const code = compileTimelineToBas([track(clips)], [text], {
    dedupeTemplates: true,
    onRange: (clipId, startLine, endLine) => ranges.push({ clipId, startLine, endLine })
  });
  for (const token of ["33%", "80%"]) {
    const broken = code.replace(token, "???");
    assert.throws(
      () => parseBas(broken),
      error => {
        const diagnostic = resolveBasParseError(error, broken, ranges);
        assert.equal(diagnostic.clipId, clips[2]!.id);
        assert.equal(diagnostic.property, token === "33%" ? undefined : "x");
        assert.ok(diagnostic.sourceLine?.includes("???"));
        return true;
      }
    );
  }
});

test("#203 templates only use the current scope after rebase and work area clipping", () => {
  const clips = clipsFor(text.id, 6);
  clips.forEach((clip, i) => {
    clip.startTime = 1000 + i * 500;
  });
  const tracks = [
    track([
      {
        kind: "group",
        id: "g",
        trackId: "track",
        name: "group",
        duration: 6000,
        startTime: 3000,
        tracks: [{ ...track(clips), id: "child", clips: clips.map(c => ({ ...c, trackId: "child" })) }]
      }
    ])
  ];
  for (const scope of ["currentGroup", "selection", "workArea"] as const) {
    for (const rebaseToZero of [false, true]) {
      const options = {
        scope,
        rebaseToZero,
        selectedClipIds: clips.slice(1, 4).map(c => c.id),
        activeGroupPath: ["g"],
        workArea: { startMs: 1200, endMs: 2800 }
      };
      const code = compileTimelineToBas(tracks, [text], { ...options, dedupeTemplates: true });
      assert.match(code, /^let /m);
      assert.deepEqual(roundTrip(code), roundTrip(compileTimelineToBas(tracks, [text], options)));
    }
  }
});
