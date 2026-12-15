import test from "node:test";
import assert from "node:assert/strict";
import type { AnyDanmu } from "../src/types/danmu";
import type { TimelineClip, TimelineTrack } from "../src/types/timeline";
import {
  compileTimelineToBas,
  computeBasCodeStats,
  extractBasErrorLineExcerpt,
  formatBasParseError,
  resolveBasParseError,
  type BasDiagnostic
} from "../src/core/compiler";

const makeTrack = (id: string, clips: TimelineClip[]): TimelineTrack => ({
  id,
  name: id,
  type: "danmu",
  visible: true,
  muted: false,
  locked: false,
  clips
});

test("Issue #29: compileTimelineToBas onDiagnostic collects multiple clip errors with clipIds in one pass", () => {
  const resources: AnyDanmu[] = [{ id: "r1", type: "text", content: "ok\x01bad" }];
  const tracks: TimelineTrack[] = [
    makeTrack("t1", [
      {
        kind: "resource",
        id: "clip_bad_char",
        resourceId: "r1",
        name: "非法控制字符",
        trackId: "t1",
        startTime: 0,
        duration: 1000,
        keyframes: []
      },
      {
        kind: "resource",
        id: "clip_missing_parent",
        resourceId: "r1",
        name: "丢失父级",
        trackId: "t1",
        startTime: 0,
        duration: 1000,
        parentClipId: "ghost_parent",
        keyframes: []
      }
    ])
  ];

  const diagnostics: BasDiagnostic[] = [];
  compileTimelineToBas(tracks, resources, {
    onDiagnostic: diag => diagnostics.push(diag)
  });

  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0]!.clipId, "clip_bad_char");
  assert.match(diagnostics[0]!.message, /clip_bad_char \/ 非法控制字符/);
  assert.equal(diagnostics[1]!.clipId, "clip_missing_parent");
  assert.match(diagnostics[1]!.message, /Missing or hidden parent clip ghost_parent/);
});

test("Issue #29: resolveBasParseError maps line number to clipId/property and preserves formatBasParseError string", () => {
  const code = [
    "def text obj_c1 {",
    '    content = "hello"',
    "}",
    "def button obj_c2 {",
    "    fontSize = ???",
    "}"
  ].join("\n");
  const ranges = [
    { clipId: "c1", startLine: 1, endLine: 3 },
    { clipId: "c2", startLine: 4, endLine: 6 }
  ];
  const tracks = [
    makeTrack("t1", [
      { kind: "resource", id: "c1", resourceId: "r1", name: "标题", trackId: "t1", startTime: 0, duration: 1000 },
      { kind: "resource", id: "c2", resourceId: "r2", name: "错按钮", trackId: "t1", startTime: 0, duration: 1000 }
    ])
  ];

  const err = new Error("Parse error on line: 5");
  const resolved = resolveBasParseError(err, code, ranges, tracks);
  assert.equal(resolved.clipId, "c2");
  assert.equal(resolved.line, 5);
  assert.equal(resolved.property, "fontSize");
  assert.equal(resolved.message, formatBasParseError(err, code, ranges, tracks));

  const unmapped = resolveBasParseError(new Error("Parse error on line: 99"), code, ranges, tracks);
  assert.equal(unmapped.clipId, undefined);
  assert.equal(unmapped.line, 99);
});

test("Issue #29: computeBasCodeStats handles empty code and counts def objects, lines, and characters", () => {
  assert.deepEqual(computeBasCodeStats(""), { objectCount: 0, lineCount: 0, charCount: 0 });
  assert.deepEqual(computeBasCodeStats("   \n  "), { objectCount: 0, lineCount: 0, charCount: 0 });

  const sample = ['def text a {', '  content = "hi"', '}', 'def path b {', '  d = "M0 0 L10 10"', '}'].join("\n");
  const stats = computeBasCodeStats(sample);
  assert.equal(stats.objectCount, 2);
  assert.equal(stats.lineCount, 6);
  assert.equal(stats.charCount, sample.length);
});

test("Issue #29: extractBasErrorLineExcerpt computes exact UTF-16 selection range for LF and CRLF sources", () => {
  const crlfSource = 'def text t {\r\n  content = "ok"\r\n  bad = ???\r\n}';
  const hit = extractBasErrorLineExcerpt("Syntax error at line: 3: unexpected ?", crlfSource);
  assert.ok(hit);
  assert.equal(hit.line, 3);
  assert.equal(hit.excerpt, "bad = ???");
  assert.equal(crlfSource.slice(hit.selectionStart, hit.selectionEnd), "  bad = ???");

  assert.equal(extractBasErrorLineExcerpt("Generic error without line", crlfSource), null);
  assert.equal(extractBasErrorLineExcerpt("Error on line: 42", crlfSource), null);
});
