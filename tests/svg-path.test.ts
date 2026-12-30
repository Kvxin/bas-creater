import test from "node:test";
import assert from "node:assert/strict";
import { DOMParser as XmlParser } from "@xmldom/xmldom";
import { parseSvgMarkup } from "../src/utils/svgImport";
import { readFileSync } from "node:fs";
import * as svg from "../src/core/svgPath";
import { createPinia, setActivePinia } from "pinia";
import type { PathDanmu } from "../src/types/danmu";
import type { TimelineResourceClip } from "../src/types/timeline";
import { compileClipToBas, compileTimelineToBas } from "../src/core/compiler";
import { convertParsedBas } from "../src/core/basImport";
import { createPathDanmu } from "../src/core/danmuFactory";
import {
  applySimpleTransformToPathD,
  applyTransformToPathD,
  circleToPathD,
  composeSvgTransforms,
  computeAutoPathViewBox,
  computePathBoundingBox,
  constrainPathDragPoint,
  ellipseToPathD,
  getSvgPathSegmentPreviews,
  getSvgPathSubpathStates,
  insertSvgPathNodeAtSegment,
  lineToPathD,
  MAX_SVG_IMPORT_PATHS,
  normalizeSvgImportElements,
  normalizeViewBoxString,
  parseEditableSvgPath,
  parseSimpleSvgTransform,
  parseSvgTransform,
  parseSvgColor,
  polygonToPathD,
  polylineToPathD,
  projectPathPointToCanvas,
  rectToPathD,
  removeSvgPathNode,
  serializePathDanmuToSvg,
  SVG_PATH_PRESETS,
  toggleSvgPathClosed,
  toggleSvgPathSegmentCurve,
  transformSvgPathGeometry,
  unprojectCanvasPointToPath,
  updateSvgPathPoint
} from "../src/core/svgPath";
import { useAssetsStore } from "../src/stores/assets";
import { useDanmuStore } from "../src/stores/danmu";
import { useTimelineStore } from "../src/stores/timeline";
import { parseBas } from "./helpers/basParser";
import * as svg from "../src/core/svgPath";

test("subpath reversal preserves smooth handles, arcs, winding and open ends", () => {
  for (const d of [
    "m10 20h40v50l-40 0z",
    "M10 20c2 -4 3 -6 10 1s5 8 10 0q6 8 7 3t9 2a8 5 30 1 1 9 3Z",
    "M1 3 S5 9 8 10 T9 20 A10 20 15 0 0 19 30"
  ]) {
    const commands = parseEditableSvgPath(d).segments;
    const reversed = svg.reverseSvgSubpathCommands(commands);
    assert.equal(reversed.at(-1)?.kind === "Z", /z$/i.test(d));
    for (const seg of commands) {
      if (seg.kind !== "A") continue;
      const arc = reversed.find((item) => item.kind === "A")!;
      assert.equal(arc.sweep, 1 - seg.sweep);
      assert.deepEqual([arc.rx, arc.ry, arc.rot, arc.largeArc], [seg.rx, seg.ry, seg.rot, seg.largeArc]);
    }
    assert.ok(Math.abs(svg.computeSvgSubpathSignedArea(commands) + svg.computeSvgSubpathSignedArea(reversed)) < 1e-8);
    const original = svg.sampleSvgSubpath(commands);
    const opposite = svg.sampleSvgSubpath(reversed).reverse();
    assert.equal(original.length, opposite.length);
    original.forEach(({ x, y }, i) => {
      assert.ok(Math.hypot(x - opposite[i]!.x, y - opposite[i]!.y) < 1e-7);
    });
  }
  assert.equal(svg.computeSvgSubpathSignedArea(parseEditableSvgPath("M1 2h6v4h-6z").segments), 24);
});

const importXml = (xml: string, options?: Parameters<typeof parseSvgMarkup>[1]) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  Object.defineProperty(globalThis, "DOMParser", { configurable: true, value: XmlParser });
  try {
    return parseSvgMarkup(xml, options);
  } finally {
    if (previous) Object.defineProperty(globalThis, "DOMParser", previous);
    else Reflect.deleteProperty(globalThis, "DOMParser");
  }
};

test("SVG CSS: Illustrator groups, specificity, source order, important and balanced at-rules", () => {
  const result = importXml(`<svg>
    <style>/* } #icon {fill:red} */ @import 'ignored';
      * {fill:teal} path {fill:red} rect, .cls-1 {fill:#00a1d6;stroke:white}
      .layer > path.cls-1 {stroke:orange;} .cls-1.b {fill:green}
      g .b {stroke-width:3} #icon {fill:gold;stroke:tomato !important}
      @media print { #icon {fill:red !important} @media screen { * {stroke:black} } }
      @keyframes fade { from {opacity:0} to {opacity:0} } @font-face {font-family:'}'}
    </style>
    <g class="layer">
      <rect width="2" height="3" fill="black"/>
      <path class="cls-1 b" d="M0 0L1 1"/>
      <g><path class="cls-1 b" d="M0 0L1 1"/></g>
      <path class="cls-1 b" id="icon" style="stroke:pink;fill:indigo" d="M0 0L1 1"/>
      <path class="cls-1" id="other" style="fill:blue !important; fill:lime" d="M0 0L1 1"/>
      <circle r="1" fill="red"/>
    </g>
    <style>.b.cls-1 {fill:purple} #other {fill:gold !important} #icon {stroke:blue}</style>
  </svg>`);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.paths.map(({ resource: r }) => [r.fillColor, r.borderColor, r.borderWidth]), [
    [0x00a1d6, 0xffffff, 1], [0x800080, 0xffa500, 3], [0x800080, 0xffffff, 3],
    [0x4b0082, 0xff6347, 3], [0x0000ff, 0xffa500, 1], [0x008080, 0, 0]
  ]);
});

test("SVG CSS: quoted delimiters inside an at-rule cannot swallow later rules", () => {
  const result = importXml(`<svg><style>
    @font-face { font-family: "/*"; src: local('};') }
    /* ignored */ .cls-1 { fill: dodgerblue }
  </style><circle class="cls-1" r="4"/></svg>`);
  assert.equal(result.paths[0]!.resource.fillColor, 0x1e90ff);
});

test("SVG CSS: non-ASCII names, child chains within descendants, ID specificity and inline important", () => {
  const result = importXml(`<svg><style>
    #标志 {fill:gold} .层 > g path.形状 {stroke:lime; fill:red} .形状 {stroke:blue}
    #inline {fill:red !important} .形状 {stroke-width:2}
  </style><g class="层"><g><g>
    <path class="形状" id="标志" d="M1 1 L2 2"/>
    <path class="形状" id="inline" d="M2 2 L4 4" style="fill:/*data*/green ! IMPORTANT"/>
  </g></g></g></svg>`);
  assert.deepEqual(result.paths.map(({ resource: r }) => [r.fillColor, r.borderColor, r.borderWidth]), [
    [0xffd700, 0x00ff00, 2], [0x008000, 0x00ff00, 2]
  ]);
});

test("SVG CSS: display prunes, visibility can recover, opacity multiplies, currentColor resolves at paint time", () => {
  const result = importXml(`<svg fill="currentColor" opacity="50%">
    <style>.hide {display:none} .show {visibility:visible} g .color {color:hsla(240,100%,50%,50%)}</style>
    <g class="hide"><circle r="2" class="show"/></g>
    <circle r="3"/>
    <g visibility="hidden" opacity=".5" fill-opacity="40%" color="red" stroke="CURRENTCOLOR" stroke-opacity="80%" stroke-width="2">
      <circle r="4"/><g class="show color"><circle r="5"/><circle r="6" color="lime"/></g>
    </g>
  </svg>`);
  assert.deepEqual(result.paths.map(({ resource: r }) => [r.fillColor, r.fillAlpha, r.borderColor, r.borderAlpha, r.borderWidth]), [
    [0, 0.5, 0, 1, 0], [0x0000ff, 0.05, 0x0000ff, 0.1, 2], [0x00ff00, 0.1, 0x00ff00, 0.2, 2]
  ]);
});

test("SVG colors: modern and legacy HSL with hue units, alpha, named colors and currentColor", () => {
  for (const hue of ["180", "-180deg", "200grad", "3.141592653589793rad", "1.5turn"]) {
    for (const value of [`hsla(${hue}, 100%, 50%, 0.4)`, `HSL(${hue} 100% 50% / 40%)`]) {
      assert.deepEqual(parseSvgColor(value), { kind: "color", color: 0x00ffff, alpha: 0.4 }, value);
    }
  }
  assert.deepEqual(parseSvgColor("hsl(0,0%,50%)"), { kind: "color", color: 0x808080, alpha: 1 });
  assert.deepEqual(parseSvgColor("CurrentColor"), { kind: "currentColor" });
  for (const [name, color] of Object.entries({
    rebeccapurple: 0x663399, CornflowerBlue: 0x6495ed, dodgerblue: 0x1e90ff, darkslategray: 0x2f4f4f,
    darkslategrey: 0x2f4f4f, yellowgreen: 0x9acd32, aliceblue: 0xf0f8ff
  })) assert.deepEqual(parseSvgColor(name), { kind: "color", color, alpha: 1 });
  for (const value of ["constructor", "hsl(bad 50% 50%)", "hsl(0 50%/30%)", "hsl(0,20%,50%,bad)"]) {
    assert.equal(parseSvgColor(value), null);
  }
});

test("SVG use: forward references, xlink, ordinary layers, symbol meet and inherited vs explicit paints", () => {
  const result = importXml(`<svg xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 300 100">
    <g transform="translate(5 2)"><use href="#glyph" transform="scale(2)" x="10" y="4" fill="#ff6699"/></g>
    <defs><linearGradient id="unused"/><g id="glyph" transform="translate(1 1)">
      <path d="M0 0 L2 3"/><path fill="blue" d="M0 0 L2 3"/>
    </g></defs>
    <symbol id="star" viewBox="-5 5 10 20"><path class="stroke" d="M-5 5 L5 25"/></symbol>
    <use xlink:href="#star" x="10" y="5" width="60" height="40" color="green"/>
    <use href="#star" width="0"/><use href="#star" height="0"/>
    <path id="live" d="M1 2 L3 4" fill="orange"/><use href="#live" x="-1" fill="red"/>
    <style>.stroke {stroke:currentColor; fill:none; stroke-width:1.5}</style>
  </svg>`);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.paths.map(({ resource: r }) => [r.d, r.fillColor, r.fillAlpha, r.borderColor, r.borderWidth]), [
    ["M27 12 L31 18", 0xff6699, 1, 0, 0], ["M27 12 L31 18", 0x0000ff, 1, 0, 0],
    ["M30 5 L50 45", 0, 0, 0x008000, 3], ["M1 2 L3 4", 0xffa500, 1, 0, 0], ["M0 2 L2 4", 0xffa500, 1, 0, 0]
  ]);
});

test("SVG use: skips cycles, external and missing targets without suppressing valid siblings", () => {
  for (const href of ["#self", "#a", "#missing", "sprite.svg#self", "https://example.invalid/#self", ""]) {
    const result = importXml(`<svg><defs><use id="self" href="#self"/><use id="a" href="#b"/>
      <use id="b" href="#a"/><linearGradient id="grad"/></defs><use href="${href}"/>
      <circle r="3" fill="url(#grad)"/></svg>`);
    assert.equal(result.paths.length, 1);
    assert.deepEqual(result.warnings, [
      { code: "unsupportedElement", params: { element: "<use>" } }, { code: "unsupportedPaint" }
    ]);
  }
});

test("SVG use: sibling instances resolve separate current colors, IDs and percentage offsets", () => {
  const result = importXml(`<svg viewBox="0 0 100 200" xmlns:xlink="http://www.w3.org/1999/xlink">
    <defs><path id="p" fill="currentColor" d="M0 0 L5 5"/><use id="one" href="#p" x="1"/></defs>
    <use href="#one" xlink:href="#missing" color="red" x="20%"/>
    <use href="#one" color="lime" y="20%"/>
  </svg>`);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.paths.map(({ resource: r }) => [r.d, r.fillColor]), [
    ["M21 0 L26 5", 0xff0000], ["M1 40 L6 45", 0x00ff00]
  ]);
});

test("SVG use: allows 16 nested instances, caps fan-out and still terminates on empty branches", () => {
  const tree = (depth: number, copies: number, leaf: string) => `<svg><defs><g id="n0">${leaf}</g>${
    Array.from({ length: depth }, (_, i) => `<g id="n${i+1}">${`<use href="#n${i}"/>`.repeat(copies)}</g>`).join("")
  }</defs><use href="#n${depth}"/></svg>`;
  const circle = '<circle r="3"/>';
  assert.equal(importXml(tree(15, 1, circle)).paths.length, 1);
  assert.equal(importXml(tree(16, 1, circle)).warnings[0]?.code, "unsupportedElement");
  const many = importXml(tree(10, 3, circle));
  assert.equal(many.paths.length, 64);
  assert.ok(many.warnings.some(w => w.code === "pathLimitExceeded"));
  const icons = importXml(`<svg><defs><path id="p" d="M0 0 H1"/></defs>${'<use href="#p"/>'.repeat(100)}</svg>`);
  assert.deepEqual(icons.warnings, [{ code: "pathLimitExceeded", params: { max: 64, total: 100 } }]);
  assert.equal(importXml(tree(15, 4, "")).warnings[0]?.code, "unsupportedElement");
});

test("SVG use: caller limits can lower but cannot disable the 64-path expansion cap", () => {
  const xml = `<svg><defs><path id="mark" d="M0 0H1V1Z"/></defs>${'<use href="#mark"/>'.repeat(75)}</svg>`;
  for (const maxPaths of [4, 100, Number.POSITIVE_INFINITY, Number.NaN]) {
    const max = maxPaths === 4 ? 4 : MAX_SVG_IMPORT_PATHS;
    const result = importXml(xml, { maxPaths });
    assert.equal(result.paths.length, max);
    assert.deepEqual(result.warnings, [{ code: "pathLimitExceeded", params: { max, total: 75 } }]);
  }
});

test("SVG use: deep ordinary groups between references cannot exhaust the call stack", () => {
  const chain = Array.from({ length: 15 }, (_, i) =>
    `<g id="n${i}">${"<g>".repeat(260)}<use href="#n${i + 1}"/>${"</g>".repeat(260)}</g>`
  ).join("");
  const result = importXml(`<svg><defs>${chain}<circle id="n15" r="2"/></defs>
    <use href="#n0" fill="red"/><circle r="3" fill="lime"/></svg>`);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.paths.map(p => p.resource.fillColor), [0xff0000, 0x00ff00]);
});

test("SVG export: round trip independent path paints and precision, infer bounds, escape XML", () => {
  const path: PathDanmu = {
    id: "p", type: "path", d: "M3 4 H23 V14 Z", viewBox: "-1, 1, 30.12345, 20",
    fillColor: 0x001abc, fillAlpha: 0.32109, borderColor: 0xff0000, borderWidth: 2.12345, borderAlpha: 0.75
  };
  const xml = serializePathDanmuToSvg(path);
  const root = new XmlParser().parseFromString(xml, "image/svg+xml").documentElement!;
  assert.equal(root.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(root.getAttribute("width"), "30.12345");
  assert.equal(root.getAttribute("height"), "20");
  const imported = importXml(xml);
  assert.deepEqual(imported.warnings, []);
  const resource = imported.paths[0]!.resource;
  assert.equal(resource.viewBox, "-1 1 30.12345 20");
  for (const field of ["d", "fillColor", "fillAlpha", "borderColor", "borderAlpha", "borderWidth"] as const) {
    assert.equal(resource[field], path[field], field);
  }
  for (const viewBox of [undefined, "0 0 10 0", "not0 0 3 4"]) {
    const auto = serializePathDanmuToSvg({ ...path, viewBox, borderWidth: 2 });
    assert.equal(importXml(auto).paths[0]!.resource.viewBox, "2 3 22 12");
  }
  for (const off of [{ borderWidth: 0 }, { borderAlpha: -1 }]) {
    const empty = serializePathDanmuToSvg({ ...path, fillAlpha: 0, ...off });
    assert.match(empty, /fill="none"/);
    assert.match(empty, /stroke="none"/);
    assert.doesNotMatch(empty, /-opacity=/);
  }
  const d = `M0 0 L1 1"/><desc>&'</desc>`;
  const escaped = serializePathDanmuToSvg({ ...path, d });
  const doc = new XmlParser().parseFromString(escaped, "image/svg+xml");
  assert.equal(doc.getElementsByTagName("desc").length, 0);
  assert.equal(doc.getElementsByTagName("path")[0]?.getAttribute("d"), d);
  const tiny = serializePathDanmuToSvg({ ...path, viewBox: undefined, d: "M0 0 H0.2 V0.4 Z", borderWidth: 0.05 });
  const expanded = importXml(tiny).paths[0]!.resource;
  assert.equal(expanded.viewBox, "-10 -10 100 180");
  assert.equal(expanded.borderWidth, 20);
  const defaults = importXml(serializePathDanmuToSvg({ id: "def", type: "path", d: path.d })).paths[0]!.resource;
  assert.equal(defaults.fillColor, 0xffffff);
  assert.equal(defaults.borderWidth, 0);
});

import { visitTimelineClips } from "../src/core/timelineGroups";
import fadeIn from "../src/effects/plugins/fade-in";

function setupPaths() {
  setActivePinia(createPinia());
  const store = useTimelineStore();
  const assets = useAssetsStore();
  const danmus = useDanmuStore();
  store.setProjectCanvas(1920, 1080);
  const bin = assets.createBin("Shapes");
  const { groupClipId, clipIds } = store.importSvgPaths(
    parts.map((path, i) => ({ name: `path${i}`, resource: path })),
    { binId: bin.id }
  );
  store.enterGroup(groupClipId!);
  store.setSelectedClips(clipIds);
  const snapshot = () => JSON.stringify([assets.assets, store.rootTracks]);
  const source = store.tracks[0]!.clips[0]!;
  assert.ok(source.kind === "resource");
  return { store, assets, danmus, source, snapshot, clipIds, bin };
}

test("#131 guards nested scopes, mixed targets, locked tracks, child and 3D merges without writes", () => {
  const { store, source, snapshot, clipIds } = setupPaths();
  for (const t of [store.tracks[0]!, store.rootTracks.find(t => t.clips.some(c => c.kind === "group"))!]) {
    t.locked = true;
    const before = snapshot();
    assert.equal(store.mergeSelectedPathClips().ok, false);
    assert.equal(store.simplifyPath(source.resourceId, source.id, 0.5, 2), false);
    assert.equal(snapshot(), before);
    t.locked = false;
  }
  for (const flag of [{ parentClipId: "other" }, { threeD: true }]) {
    Object.assign(source, flag);
    assert.equal(store.canMergePathClips(clipIds), false);
    delete source.parentClipId;
    delete source.threeD;
  }
  assert.equal(store.canMergePathClips([source.id, source.id]), false);
  assert.equal(store.canMergePathClips([source.id, "missing"]), false);
  source.overrides = { d: "M0 0H2V5ZM2 2H3V4Z" };
  store.tracks[0]!.locked = true;
  const before = snapshot();
  assert.equal(store.splitPathClipSubpaths(source.id).ok, false);
  assert.equal(snapshot(), before);
});

test("#115 #131 a locked ancestor also protects node edits and geometry changes after a split", () => {
  const { store, source, snapshot } = setupPaths();
  source.overrides = { d: "M0 0H2V5ZM2 2H3V4Z" };
  const camera = store.addCameraClip({ trackId: source.trackId })!;
  const split = store.splitPathClipSubpaths(source.id);
  assert.ok(split.ok);
  const root = store.rootTracks.find(t => t.clips.some(c => c.kind === "group"))!;
  root.locked = true;
  const before = snapshot();
  for (const id of split.clipIds) {
    store.setPathNodeEditClip(id);
    store.updateClip(id, { overrides: { d: "M1 1L2 3" } });
  }
  assert.equal(snapshot(), before);
  assert.equal(store.pathNodeEditClipId, null);
  assert.equal(store.isTrackLocked(camera.trackId), true);
  root.locked = false;
  assert.equal(store.isTrackLocked(camera.trackId), false);
  store.setPathNodeEditClip(split.clipIds[0]!);
  assert.equal(store.pathNodeEditClipId, split.clipIds[0]);
});

test("#131 compound replacement keeps primary track, sparse motion, effects, bins and camera references", () => {
  const { store, assets, danmus, source, bin, clipIds } = setupPaths();
  const master = JSON.stringify(danmus.danmus);
  source.startTime = 400;
  source.duration = 2500;
  source.overrides = { zIndex: 17, opacity: 0.75 };
  source.keyframes = [
    { id: "kf_x", timeMs: 800, properties: { x: "25%" } },
    { id: "kf_y", timeMs: 1800, properties: { y: "15%" } }
  ];
  const camera = store.addCameraClip({ trackId: source.trackId, startTime: 0 });
  assert.ok(camera?.kind === "camera");
  camera.targetClipIds = [...clipIds];
  camera.inheritedTargets = { trackId: source.trackId, clipIds: [...clipIds] };
  store.setSelectedClips(clipIds);
  assert.equal(store.mergeSelectedPathClips().ok, true);
  const merged = store.tracks[0]!.clips[0]!;
  assert.ok(merged.kind === "resource");
  assert.deepEqual([merged.startTime, merged.duration, merged.trackId], [400, 2500, source.trackId]);
  assert.equal(store.tracks.flatMap(t => t.clips).length, 1);
  assert.deepEqual(camera.targetClipIds, []);
  assert.deepEqual(camera.inheritedTargets.clipIds, []);
  const compound = danmus.danmus.find(item => item.id === merged.resourceId)!;
  assert.equal(compound.zIndex, 17);
  assert.equal(compound.opacity, 0.75);
  assert.equal(parseBas(compileTimelineToBas(store.tracks, danmus.danmus)).defs.length, 1);
  camera.targetClipIds = [merged.id];
  store.attachEffectToClips([merged.id], fadeIn);
  const result = store.splitPathClipSubpaths(merged.id);
  assert.ok(result.ok);
  assert.equal(result.clipIds.length, 3);
  assert.deepEqual(camera.targetClipIds, result.clipIds);
  const ids = new Set<string>();
  visitTimelineClips(store.rootTracks, clip => {
    if (clip.kind !== "resource") return;
    assert.ok(result.clipIds.includes(clip.id));
    const asset = assets.assets.find(a => a.id === clip.resourceId)!;
    assert.ok(asset.type === "path");
    assert.equal(asset.binId, bin.id);
    assert.equal(asset.danmu.opacity, 0.75);
    assert.deepEqual([clip.startTime, clip.duration], [400, 2500]);
    assert.equal(clip.effects?.[0]?.pluginId, "core.fade-in");
    assert.equal(clip.keyframes?.[0]?.properties.y, undefined);
    assert.equal(clip.keyframes?.[1]?.properties.x, undefined);
    for (const [i, axis, delta] of [
      [0, "x", 15],
      [1, "y", -5]
    ] as const) {
      assert.ok(
        Math.abs(
          parseFloat(String(clip.keyframes?.[i]?.properties[axis])) - parseFloat(String(asset.danmu[axis])) - delta
        ) < 0.0002
      );
    }
    for (const entry of [clip, ...clip.effects!, ...clip.keyframes!]) {
      assert.ok(!ids.has(entry.id));
      ids.add(entry.id);
    }
  });
  assert.equal(ids.size, 12);
  assert.equal(JSON.stringify(danmus.danmus.slice(0, 3)), master);
  assert.equal(parseBas(compileTimelineToBas(store.rootTracks, danmus.danmus)).defs.length, 3);
});

test("#131 simplifies an override independently, handles master edits and refuses invalid offsets atomically", () => {
  const { store, source, danmus, snapshot } = setupPaths();
  const d = "M0 0H1H2H3V2Z M4 4H6V8Z";
  danmus.updateDanmu(source.resourceId, { d });
  assert.equal(store.simplifyPath(source.resourceId, source.id, 0.1, 2), true);
  assert.equal((danmus.danmus[0] as PathDanmu).d, d);
  assert.equal((source.overrides as PathDanmu).d, "M0 0H3V2ZM4 4H6V8Z");
  store.setSelectedClip(null);
  assert.equal(store.simplifyPath(source.resourceId, null, 0.1, 2), true);
  assert.equal((danmus.danmus[0] as PathDanmu).d, "M0 0H3V2ZM4 4H6V8Z");
  source.keyframes = [{ id: "bad", timeMs: 200, properties: { x: "bad%" } }];
  const before = snapshot();
  assert.equal(store.splitPathClipSubpaths(source.id).ok, false);
  assert.equal(snapshot(), before);
});

test("#131 split uses parent text dimensions for offsets but canvas dimensions for SVG size", () => {
  const { store, source, danmus } = setupPaths();
  source.parentClipId = "caption";
  store.parentReferenceSizes.caption = { width: 120, height: 40 };
  source.overrides = {
    x: "10%",
    y: "20%",
    viewBox: "0 0 192 108",
    width: "10%",
    height: "10%",
    scale: 1,
    borderWidth: 0,
    d: "M12 8h10v10z M30 20h12v6z"
  };
  source.keyframes = [{ id: "move", timeMs: 200, properties: { x: "50%" } }];
  const result = store.splitPathClipSubpaths(source.id);
  assert.ok(result.ok);
  const part = store.tracks[0]!.clips[0]!;
  const asset = danmus.danmus.find(d => d.id === part.resourceId)!;
  assert.deepEqual([asset.x, asset.y], ["20%", "40%"]);
  assert.equal(part.parentClipId, "caption");
  assert.equal(part.keyframes![0]!.properties.x, "60%");
});

test("#131 simplifies dense independent runs, protects corners, rings, reflections and precision", () => {
  const run = Array.from({ length: 150 }, (_, i) => `L${i + 1}.0001 ${i % 2 ? 0.0123 : 0.0034}`).join("");
  const d = `m0 0h0${run}v80H0z m20 20l10 0 0 10z M0 5Q2 5.01 4 5T8 5L10 5`;
  const result = svg.simplifySvgPath(d, "0 0 200 100", 0.1)!;
  assert.equal(result.beforeChars, d.length);
  assert.equal(result.afterChars, result.d.length);
  assert.equal(result.beforeNodes, parseEditableSvgPath(d).nodes.length);
  assert.equal(result.afterNodes, 9);
  assert.ok(result.afterChars < d.length / 10);
  assert.deepEqual(
    getSvgPathSubpathStates(result.d).map(s => [s.closed, s.nodeCount]),
    [
      [true, 4],
      [true, 3],
      [false, 2]
    ]
  );
  assert.ok(parseEditableSvgPath(result.d).nodes.some(n => Math.hypot(n.x - 150, n.y - 80) < 0.1));
  assert.equal(
    getSvgPathSubpathStates(svg.simplifySvgPath("M0 0H1V1H0Z", undefined, 100, 0)!.d)[0]!.nodeCount >= 3,
    true
  );
  assert.equal(svg.simplifySvgPath("M0 0L1 0L2 3broken", undefined, 1), null);
  for (const precision of [0, 1, 2, 3]) {
    const sample = svg.simplifySvgPath("M0 0L12.3456 2.1234A8 9 0 0 1 13 8", undefined, 0, precision)!;
    assert.equal(parseEditableSvgPath(sample.d).nodes[1]!.x, Number((12.3456).toFixed(precision)));
  }
  const resource = createPathDanmu({ d: result.d, viewBox: "0 0 200 100" });
  assert.equal(
    parseBas(
      compileClipToBas(
        { kind: "resource", id: "piece", resourceId: resource.id, trackId: "t", startTime: 0, duration: 3000 },
        resource
      )
    ).defs[0]!.attrs.d,
    result.d
  );
});

test("#131 combines smooth cubic and quadratic subdivisions without straightening a loop", () => {
  for (const d of ["M0 0C0 4 2 6 4 6S8 4 8 0", "M0 0Q2 4 4 4T8 0"]) {
    const result = svg.simplifySvgPath(d, undefined, 0.01, 3)!;
    assert.equal(result.afterNodes, 2);
    assert.ok(Math.abs(computePathBoundingBox(result.d)!.height - computePathBoundingBox(d)!.height) < 0.01);
  }
  assert.match(svg.simplifySvgPath("M0 0C10 20 10 -20 0 0", undefined, 0.1)!.d, /C/);
});

test("#131 rounds once, keeps single quadratics and never creates a part from a zero-length contour", () => {
  assert.equal(svg.simplifySvgPath("M0 0L4.4999 5.4449", undefined, 0, 0)?.d, "M0 0L4 5");
  assert.equal(svg.simplifySvgPath("M0 0Q2 10 4 0", undefined, 0, 0)?.d, "M0 0Q2 10 4 0");
  const d = "M0 0H1V1H0Z M1 1L1 1";
  assert.equal(svg.simplifySvgPath(d, undefined, 0)?.d, "M0 0H1V1H0Z");
  assert.equal(svg.splitCompoundPathDanmu(createPathDanmu({ d }), reference).ok, false);
  assert.equal(svg.simplifySvgPath("M0 0L.1 .1V.2Z", undefined, 0, 0), null);
  const circle = svg.simplifySvgPath("M1 3A2 2 0 1 1 5 3A2 2 0 1 1 1 3Z", undefined, 0.5)!;
  const points = parseEditableSvgPath(circle.d).nodes;
  assert.ok(new Set(points.map(p => `${p.x},${p.y}`)).size >= 3);
  assert.ok(Math.abs(computePathBoundingBox(circle.d)!.height - 4) < 0.01);
});

test("#131 reduces 128 smooth quadratic sections without moving their extrema", () => {
  const y = (x: number) => (x * (128 - x)) / 32;
  const d =
    "M0 0" +
    Array.from(
      { length: 128 },
      (_, i) => `Q${i + 0.5} ${(y(i) + (64 - i) / 32).toFixed(4)} ${i + 1} ${y(i + 1).toFixed(4)}`
    ).join("");
  const simplified = svg.simplifySvgPath(d, undefined, 0.2, 3)!;
  assert.ok(simplified.afterNodes < 20);
  assert.ok(simplified.afterChars < d.length / 3);
  assert.ok(Math.abs(computePathBoundingBox(simplified.d)!.height - 128) < 0.2);
});

test("#131 rejects a flattened polygon instead of inserting a third point on its remaining line", () => {
  assert.equal(svg.simplifySvgPath("M0 0H2V.0001Z M2 2H3V5Z", undefined, 0, 2), null);
  assert.equal(svg.simplifySvgPath("M0 0H2V3Z", "broken 0 0 2 3", 1), null);
  assert.equal(svg.hasMultiplePathContours("M0 0H3V4ZM2 2H4V6Z M"), false);
});

test("#131 drops coincident nodes after rounding and guards arcs against losing their radii", () => {
  const compact = svg.simplifySvgPath("M0 0L.01 .01H10V10Z", undefined, 0, 0)!;
  assert.equal(compact.d, "M0 0H10V10Z");
  assert.equal(compact.afterNodes, 3);
  assert.equal(svg.simplifySvgPath("M0 0A.001 .01 0 0 0 10 0V20Z", undefined, 0, 0), null);
});

test("#131 validates the parent measurement and the whole split limit before creating any assets", () => {
  const { store, source, snapshot, assets } = setupPaths();
  const one = "M0 0H2V5Z";
  source.overrides = { d: one.repeat(MAX_SVG_IMPORT_PATHS + 1) };
  const before = snapshot();
  assert.deepEqual(store.splitPathClipSubpaths(source.id), { ok: false, reason: "limit", count: MAX_SVG_IMPORT_PATHS + 1 });
  assert.equal(snapshot(), before);
  source.parentClipId = "offstage";
  source.overrides = { d: one.repeat(MAX_SVG_IMPORT_PATHS) };
  const withParent = snapshot();
  assert.deepEqual(store.splitPathClipSubpaths(source.id), { ok: false, reason: "parent" });
  assert.equal(snapshot(), withParent);
  delete source.parentClipId;
  const result = store.splitPathClipSubpaths(source.id);
  assert.ok(result.ok);
  assert.equal(result.clipIds.length, MAX_SVG_IMPORT_PATHS);
  assert.equal(assets.assets.length, parts.length + MAX_SVG_IMPORT_PATHS);
});

test("#131 tiny contours retain a valid viewport and renderable dimensions", () => {
  const path = createPathDanmu({ d: "M0 0H2V.0001Z M2 2h.02v2Z", x: "10%", y: "20%" });
  const result = svg.splitCompoundPathDanmu(path, reference);
  assert.ok(result.ok);
  assertScreenBounds(result.paths[0]!, [192, 216, 2, 0.0001]);
  assertScreenBounds(result.paths[1]!, [194, 218, 0.02, 2]);
  assert.equal(svg.mergePathDanmusToCompound([{ ...path, viewBox: "bad 0 0 1 2" }, path], reference), null);
});

const reference = { width: 1920, height: 1080 };
const parts = [
  createPathDanmu({
    d: "M-10 5H10V15H-10Z",
    viewBox: "-10 5 20 10",
    width: "10%",
    height: "20%",
    x: "10%",
    y: "20%",
    scale: 1.5,
    borderWidth: 2,
    fillColor: 0xaabbcc
  }),
  createPathDanmu({ d: "m0 0h30v30z", viewBox: "0 0 30 30", height: "10%", x: "65%", scale: 2 }),
  createPathDanmu({ d: "M0 0L20 0L20 40Z", viewBox: "0 0 20.5 41", x: "-5%", y: "3%" })
];

function assertScreenBounds(path: PathDanmu, bounds: number[]) {
  const box = computePathBoundingBox(path.d!)!;
  const [vx, vy, vw] = svg.parseViewBox(path.viewBox)!;
  const s = (parseFloat(String(path.width)) * 19.2) / vw;
  const x = parseFloat(String(path.x)) * 19.2;
  const y = parseFloat(String(path.y)) * 10.8;
  assert.ok(vw >= 1);
  const actual = [x + (box.minX - vx) * s, y + (box.minY - vy) * s, box.width * s, box.height * s];
  actual.forEach((v, i) => assert.ok(Math.abs(v - bounds[i]!) < 0.1, `${actual} vs ${bounds}`));
  return s;
}

test("#131 rebasing a long circular arc includes its exact extrema between sample points", () => {
  // Circle centered at (0, 0). The first quadrant contains y=500, away from uniform samples.
  const path = createPathDanmu({ d: "M500 0A500 500 0 0 1 -300 400M0 0H10" });
  const split = svg.splitCompoundPathDanmu(path, reference);
  assert.ok(split.ok);
  const part = split.paths[0]!;
  const [, , , height] = svg.parseViewBox(part.viewBox)!;
  assert.ok(height >= 500, `arc clipped at ${height}`);
});

test("#131 meets mixed BAS viewports, preserves stroke, rebases and compiles a single compound", () => {
  const merged = svg.mergePathDanmusToCompound(parts, reference)!;
  assert.equal(merged.fillColor, parts[0]!.fillColor);
  assert.equal(merged.height, undefined);
  assert.equal(merged.scale, 1);
  assert.match(merged.viewBox!, /^0 0 /);
  const split = svg.splitCompoundPathDanmu(merged, reference);
  assert.ok(split.ok);
  const expected = [
    [192, 306, 288, 144],
    [1248, 0, 216, 216],
    [-96, 32.4, (20 * 20) / 20.5, (40 * 20) / 20.5]
  ];
  assert.equal(split.paths.length, 3);
  split.paths.forEach((path, i) => {
    const scale = assertScreenBounds(path, expected[i]!);
    assert.ok(Math.abs(path.borderWidth! * scale - 28.8) < 0.01);
  });
  const code = compileClipToBas(
    { kind: "resource", id: "c", trackId: "t", resourceId: merged.id, duration: 2000, startTime: 0 },
    merged
  );
  assert.deepEqual(
    Array.from(parseBas(code).defs, def => def.type),
    ["DefPath"]
  );
});

test("#131 splits the guide's nine contours without shifting and refuses oversized or incomplete paths", () => {
  const guide = readFileSync("docs/document/guide.md", "utf8").match(/def path p \{[^}]*\}/)![0];
  const imported = convertParsedBas(parseBas(guide), { startTimeMs: 0, referenceSize: reference });
  assert.deepEqual(imported.warnings, []);
  const sample = imported.objects[0]!.resource;
  assert.ok(sample.type === "path" && sample.d);
  const d = sample.d;
  const icon = createPathDanmu(sample);
  const split = svg.splitCompoundPathDanmu(icon, reference);
  assert.ok(split.ok);
  assert.equal(split.paths.length, 9);
  split.paths.forEach((path, i) => {
    const box = computePathBoundingBox(`M${d.split("M")[i + 1]}`)!;
    const scale = assertScreenBounds(path, [864 + box.minX * 3, 486 + box.minY * 3, box.width * 3, box.height * 3]);
    assert.ok(Math.abs(path.borderWidth! * scale - 3) < 0.01);
    assert.equal(path.fillAlpha, 0.8);
    assert.equal(path.borderAlpha, 0.8);
    assert.equal(path.fillColor, 0x00a1d6);
  });
  const compact = (resource: PathDanmu) => compileClipToBas(
    { kind: "resource", id: "p", trackId: "t", resourceId: resource.id, startTime: 0, duration: 2000 },
    resource, reference, undefined, "compact"
  );
  const joined = svg.mergePathDanmusToCompound(split.paths, reference)!;
  const code = compact(joined);
  assert.ok(code.length < split.paths.map(compact).join("").length);
  const roundTrip = convertParsedBas(parseBas(code));
  assert.deepEqual(roundTrip.warnings, []);
  assert.equal(roundTrip.objects.length, 1);
  const output = roundTrip.objects[0]!.resource;
  assert.ok(output.type === "path");
  assert.equal(output.d, joined.d);
  assert.deepEqual(
    svg.splitCompoundPathDanmu({ ...icon, d: "M0 0H1V1Z".repeat(MAX_SVG_IMPORT_PATHS + 1) }, reference),
    { ok: false, reason: "limit", count: MAX_SVG_IMPORT_PATHS + 1 }
  );
  assert.equal(svg.splitCompoundPathDanmu({ ...icon, d: "M1 1M2 2h3z" }, reference).ok, false);
  assert.equal(svg.splitCompoundPathDanmu({ ...icon, d: "M1 1H2M3 3H4L" }, reference).ok, false);
});

test("pen path preserves clicks, symmetric controls, broken tangents and a curved closing edge (#115)", () => {
  assert.equal(typeof svg.penPathData, "function");
  const first = { x: 10, y: 20, incoming: { x: 0, y: 10 }, outgoing: { x: 20, y: 30 } };
  const second = { x: 60, y: 50, incoming: { x: 45, y: 50 }, outgoing: { x: 70, y: 40 } };
  const anchors = [first, second, { x: 70, y: 60 }, { x: 30, y: 60 }];
  const open = "M10 20 C20 30 45 50 60 50 C70 40 70 60 70 60 L30 60";
  assert.equal(svg.penPathData(anchors, false), open);
  assert.equal(svg.penPathData(anchors, true), `${open} C30 60 0 10 10 20 Z`);
  assert.equal(svg.penPathData(anchors.slice(2), true), "M70 60 L30 60 Z");
});

test("pen path rebases to an integer viewBox without moving fractional, narrow or horizontal/vertical strokes (#115)", () => {
  assert.equal(typeof svg.buildPenPath, "function");
  const reference = { width: 1280, height: 720 };
  const start = { x: 0.125, y: 10.875 };
  const end = { x: 110.75, y: 45.625 };
  for (const anchors of [
    [start, { ...start, x: 45.9 }],
    [start, { ...start, y: 95 }],
    [start, { x: 0.13, y: 23.5 }],
    [start, { x: 12, y: 39, incoming: { x: 2, y: 100 }, outgoing: { x: 22, y: -22 } }, end]
  ]) {
    const closed = anchors.length > 2;
    const path = svg.buildPenPath(anchors, closed, reference);
    assert.ok(path);
    assert.match(path.viewBox, /^0 0 [1-9]\d* [1-9]\d*$/);
    assert.match(path.x, /%$/);
    assert.match(path.y, /%$/);
    assert.ok(path.borderWidth > 0 && path.borderAlpha > 0);
    assert.equal(path.fillAlpha > 0, closed);
    const dx = parseFloat(path.x) * reference.width / 100;
    const dy = parseFloat(path.y) * reference.height / 100;
    const { nodes } = parseEditableSvgPath(path.d);
    assert.equal(nodes.length, anchors.length);
    anchors.forEach(({ x, y }, index) => {
      assert.ok(Math.abs(nodes[index]!.x + dx - x) < 0.002);
      assert.ok(Math.abs(nodes[index]!.y + dy - y) < 0.002);
    });
    const bounds = computePathBoundingBox(path.d)!;
    const [, , width, height] = svg.parseViewBox(path.viewBox)!;
    assert.ok(bounds.minX >= 1 && bounds.minY >= 1 && bounds.maxX <= width - 1 && bounds.maxY <= height - 1);
    const resource = createPathDanmu(path);
    const parsed = parseBas(compileClipToBas({ kind: "resource", id: "pen", trackId: "t", resourceId: resource.id,
      startTime: 0, duration: 2000 }, resource));
    assert.equal(parsed.defs[0]!.attrs.d, path.d);
    assert.equal(parsed.defs[0]!.attrs.viewBox, path.viewBox);
  }
  for (const points of [[], [start], [start, start], [start, { x: NaN, y: 0 }]]) {
    assert.equal(svg.buildPenPath(points, false, reference), null);
  }
  assert.equal(svg.buildPenPath([start, end], true, { width: 0, height: 1 }), null);
});

test("createPathDanmu sets default single-space viewBox matching default path geometry", () => {
  const pathDanmu = createPathDanmu();
  assert.equal(pathDanmu.d, "M0 0 H100 V100 H0 Z");
  assert.equal(pathDanmu.viewBox, "0 0 100 100");

  const customD = createPathDanmu({ d: "M0 0 L20 20" });
  assert.equal(customD.viewBox, undefined);
});

test("compiler normalizes comma and multi-space viewBox into bas.js-safe single-space format", () => {
  const pathDanmu: PathDanmu = {
    id: "p_vb",
    type: "path",
    d: "M0 0 H100 V100 H0 Z",
    viewBox: "0, 0,  100,  50"
  };
  const clip: TimelineResourceClip = {
    kind: "resource",
    id: "c_pvb",
    resourceId: pathDanmu.id,
    trackId: "track_1",
    startTime: 0,
    duration: 2000,
    keyframes: []
  };
  const bas = compileClipToBas(clip, pathDanmu);
  assert.match(bas, /viewBox = "0 0 100 50"/);
  const parsed = parseBas(bas);
  const viewBox = String(parsed.defs[0]!.attrs.viewBox ?? "");
  assert.equal(viewBox, "0 0 100 50");
  assert.equal(Number.parseInt(viewBox.split(" ")[2]!, 10), 100);
});

test("svgPath converts all 6 basic geometric primitives to valid BAS-parseable path data", () => {
  const shapes = [
    rectToPathD({ x: 10, y: 20, width: 80, height: 40 }),
    rectToPathD({ x: 0, y: 0, width: 100, height: 60, rx: 12 }),
    circleToPathD({ cx: 50, cy: 50, r: 25 }),
    ellipseToPathD({ cx: 40, cy: 30, rx: 40, ry: 20 }),
    lineToPathD({ x1: 5, y1: 10, x2: 95, y2: 40 }),
    polylineToPathD("0,0 25,40 60 10"),
    polygonToPathD("50,0 100,100 0,100")
  ];

  for (const [index, d] of shapes.entries()) {
    assert.ok(d && d.length > 0, `Expected non-empty path d for shape #${index}`);
    const auto = computeAutoPathViewBox(d, 2);
    assert.ok(auto, `Expected bounding box for shape #${index}`);
    const danmu: PathDanmu = { id: `p_${index}`, type: "path", d: auto.d, viewBox: auto.viewBox };
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: `c_${index}`,
      resourceId: danmu.id,
      trackId: "track_1",
      startTime: 0,
      duration: 2000,
      keyframes: []
    };
    const parsed = parseBas(compileClipToBas(clip, danmu));
    assert.equal(parsed.defs.length, 1);
    const vbWidth = Number.parseInt(String(parsed.defs[0]!.attrs.viewBox).split(" ")[2]!, 10);
    assert.ok(Number.isFinite(vbWidth) && vbWidth >= 1, `Invalid parsed viewBox width: ${vbWidth}`);
  }

  assert.equal(rectToPathD({ width: 0, height: 10 }), null);
  assert.equal(circleToPathD({ r: -5 }), null);
  assert.equal(ellipseToPathD({ rx: 10, ry: 0 }), null);
  assert.equal(polylineToPathD("10 20"), null);
});

test("svgPath presets all compile cleanly and pass real bas.js parseBas", () => {
  assert.equal(SVG_PATH_PRESETS.length, 5);
  for (const preset of SVG_PATH_PRESETS) {
    const danmu: PathDanmu = { id: `preset_${preset.id}`, type: "path", d: preset.d, viewBox: preset.viewBox };
    const clip: TimelineResourceClip = {
      kind: "resource",
      id: `clip_${preset.id}`,
      resourceId: danmu.id,
      trackId: "track_1",
      startTime: 0,
      duration: 2000,
      keyframes: []
    };
    const parsed = parseBas(compileClipToBas(clip, danmu));
    assert.equal(parsed.defs.length, 1);
    assert.equal(parsed.defs[0]!.attrs.viewBox, "0 0 100 100");
  }
});

test("svgPath handles negative coordinates, scientific notation, viewBox normalization and width < 1 protection", () => {
  const negBox = computePathBoundingBox("M-2e1 -1.5e1 L3.5e1 2.5e1 C4e1 5e1 -1e1 6e1 0 1e1 Z");
  assert.ok(negBox);
  assert.ok(negBox.minX <= -20);
  assert.ok(negBox.minY <= -15);
  assert.ok(negBox.maxX >= 35);
  assert.ok(negBox.maxY > 25);

  assert.equal(normalizeViewBoxString(" -10, -20 ,  200 ,  150 "), "-10 -20 200 150");
  assert.equal(normalizeViewBoxString("0 0 0 100"), null);

  // width < 1 时自动放大 d 与 viewBox，规避 bas.js parseInt("0.5", 10) === 0
  const tiny = computeAutoPathViewBox("M0 0 H0.5 V0.25 H0 Z");
  assert.ok(tiny);
  assert.equal(tiny.scaled, true);
  assert.ok(tiny.scaleFactor >= 200);
  const parsedVbWidth = Number.parseInt(tiny.viewBox.split(" ")[2]!, 10);
  assert.ok(parsedVbWidth >= 100, `Expected scaled viewBox width >= 100, got ${tiny.viewBox}`);
});

test("svgPath parses CSS colors, alpha, simple transforms, and rejects complex transforms", () => {
  assert.deepEqual(parseSvgColor("#0af"), { kind: "color", color: 0x00aaff, alpha: 1 });
  assert.deepEqual(parseSvgColor("#12345680"), { kind: "color", color: 0x123456, alpha: Number((0x80 / 255).toFixed(4)) });
  assert.deepEqual(parseSvgColor("rgba(255, 128, 0, 0.5)"), { kind: "color", color: 0xff8000, alpha: 0.5 });
  assert.deepEqual(parseSvgColor("rgb(100%, 0%, 50%)"), { kind: "color", color: 0xff0080, alpha: 1 });
  assert.deepEqual(parseSvgColor("crimson"), { kind: "color", color: 0xdc143c, alpha: 1 });
  assert.deepEqual(parseSvgColor("none"), { kind: "none" });
  assert.deepEqual(parseSvgColor("transparent"), { kind: "none" });
  assert.deepEqual(parseSvgColor("url(#grad1)"), { kind: "url" });

  const simple = parseSimpleSvgTransform("translate(10, 20) scale(2)");
  assert.equal(simple.supported, true);
  if (simple.supported) {
    assert.equal(applySimpleTransformToPathD("M1 2 L3 4 Z", simple.transform), "M12 24 L16 28 Z");
  }

  for (const complex of ["rotate(45)", "skewX(15)", "scale(2, 3)", "scale(-1, 1)", "matrix(1, 0.2, 0, 1, 0, 0)"]) {
    assert.equal(parseSimpleSvgTransform(complex).supported, false, `Should reject complex transform: ${complex}`);
  }
});

test("normalizeSvgImportElements outputs percent coordinates, enforces path limit, and compiles cleanly to BAS", () => {
  const multi = normalizeSvgImportElements({
    baseName: "badge",
    rootViewBox: "0, 0,  0.5,  0.5",
    shapes: [
      { tag: "rect", name: "bg", attrs: { x: "0", y: "0", width: "0.5", height: "0.5" }, fill: "#00a1d6" },
      { tag: "circle", name: "dot", attrs: { cx: "0.25", cy: "0.25", r: "0.1" }, fill: "white", stroke: "#ff0000", strokeWidth: "0.02" }
    ]
  });

  assert.deepEqual(multi.warnings, []);
  assert.equal(multi.paths.length, 2);
  for (const item of multi.paths) {
    assert.match(String(item.resource.x), /%$/, "Imported x must be percentage string");
    assert.match(String(item.resource.y), /%$/, "Imported y must be percentage string");
    const vbWidth = Number.parseInt(String(item.resource.viewBox).split(" ")[2]!, 10);
    assert.ok(vbWidth >= 100, `Tiny SVG viewBox must be auto-scaled, got ${item.resource.viewBox}`);
  }
  assert.equal(multi.paths[0]!.resource.fillColor, 0x00a1d6);
  assert.equal(multi.paths[1]!.resource.fillColor, 0xffffff);
  assert.equal(multi.paths[1]!.resource.borderColor, 0xff0000);

  // 超过 MAX_SVG_IMPORT_PATHS 应截断并给出结构化警告
  const manyShapes = Array.from({ length: MAX_SVG_IMPORT_PATHS + 10 }, (_, idx) => ({
    tag: "rect" as const,
    attrs: { x: String(idx), y: "0", width: "10", height: "10" },
    fill: "#ffffff"
  }));
  const capped = normalizeSvgImportElements({ baseName: "heavy", rootViewBox: "0 0 200 200", shapes: manyShapes });
  assert.equal(capped.paths.length, MAX_SVG_IMPORT_PATHS);
  assert.deepEqual(capped.warnings, [
    { code: "pathLimitExceeded", params: { max: MAX_SVG_IMPORT_PATHS, total: MAX_SVG_IMPORT_PATHS + 10 } }
  ]);
});

test("timelineStore.importSvgPaths creates single clip or multi-path group atomically and compiles via real bas.js", () => {
  setActivePinia(createPinia());
  const assetsStore = useAssetsStore();
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();

  const singleResult = normalizeSvgImportElements({
    baseName: "icon",
    rootViewBox: "0 0 100 100",
    shapes: [{ tag: "circle", attrs: { cx: "50", cy: "50", r: "40" }, fill: "#00a1d6" }]
  });
  const importedSingle = timelineStore.importSvgPaths(singleResult.paths, { name: "icon", startTimeMs: 500 });
  assert.equal(importedSingle.groupClipId, null);
  assert.equal(importedSingle.resourceIds.length, 1);
  assert.equal(danmuStore.danmus.length, 1);

  const multiResult = normalizeSvgImportElements({
    baseName: "logo",
    rootViewBox: "0 0 120 80",
    shapes: [
      { tag: "rect", name: "plate", attrs: { x: "0", y: "0", width: "120", height: "80", rx: "8" }, fill: "#222222" },
      { tag: "polygon", name: "play", attrs: { points: "45,20 85,40 45,60" }, fill: "#ffffff" }
    ]
  });
  const importedMulti = timelineStore.importSvgPaths(multiResult.paths, { name: "logo", startTimeMs: 1000 });
  assert.ok(importedMulti.groupClipId, "Multi-path SVG should import as a TimelineGroupClip");
  assert.equal(importedMulti.resourceIds.length, 2);
  assert.equal(assetsStore.assets.length, 3);

  const compiled = compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus);
  const parsed = parseBas(compiled);
  assert.equal(parsed.defs.length, 3);
  for (const def of parsed.defs) {
    assert.equal(def.type, "DefPath");
    const vbWidth = Number.parseInt(String(def.attrs.viewBox).split(" ")[2]!, 10);
    assert.ok(Number.isFinite(vbWidth) && vbWidth >= 1);
  }
});

test("svgPath treats initial lowercase m as absolute coordinates under transforms and matches uppercase M", () => {
  const simple = parseSimpleSvgTransform("translate(10, 20) scale(2)");
  assert.equal(simple.supported, true);
  if (!simple.supported) return;

  const absTransformed = applySimpleTransformToPathD("M1 2 L3 4 H1 Z", simple.transform);
  const relTransformed = applySimpleTransformToPathD("m1 2 l2 2 h-2 z", simple.transform);
  const absBox = computePathBoundingBox(absTransformed);
  const relBox = computePathBoundingBox(relTransformed);
  assert.deepEqual(relBox, absBox);
  assert.deepEqual(relBox, { minX: 12, minY: 24, maxX: 16, maxY: 28, width: 4, height: 4 });

  // Multi-subpath: second `m` after `Z` is relative to previous subpath start `(10, 10)`, not origin.
  const multiSub = applySimpleTransformToPathD("M10 10 L20 10 L20 20 Z m5 5 l10 0 l0 10 z", simple.transform);
  const multiBox = computePathBoundingBox(multiSub);
  assert.deepEqual(multiBox, { minX: 30, minY: 40, maxX: 60, maxY: 70, width: 30, height: 30 });

  // Relative vs absolute equivalence across all path commands (m/l/h/v/c/s/q/t/a/z) under general 2D affine matrix
  const affine = parseSvgTransform("translate(25, -10) rotate(33, 10, 20) scale(-1.5, 0.8) skewX(12)");
  assert.equal(affine.supported, true);
  if (affine.supported) {
    const absCmds = "M10 10 L20 15 H30 V25 C35 25 40 35 45 30 S55 20 60 30 Q65 40 70 30 T80 30 A12 6 20 0 1 92 40 Z";
    const relCmds = "m10 10 l10 5 h10 v10 c5 0 10 10 15 5 s10 -10 15 0 q5 10 10 0 t10 0 a12 6 20 0 1 12 10 z";
    assert.equal(applyTransformToPathD(relCmds, affine.transform), applyTransformToPathD(absCmds, affine.transform));
    assert.deepEqual(
      computePathBoundingBox(applyTransformToPathD(relCmds, affine.transform)),
      computePathBoundingBox(applyTransformToPathD(absCmds, affine.transform))
    );
  }

  // Full pipeline inside 0 0 100 100 viewBox -> timeline -> compile -> real bas.js parseBas
  setActivePinia(createPinia());
  const danmuStore = useDanmuStore();
  const timelineStore = useTimelineStore();
  const imported = normalizeSvgImportElements({
    baseName: "rel-vs-abs",
    rootViewBox: "0 0 100 100",
    shapes: [
      { tag: "path", name: "abs", attrs: { d: "M1 2 L3 4 H1 Z" }, transform: simple.transform, fill: "#ffffff" },
      { tag: "path", name: "rel", attrs: { d: "m1 2 l2 2 h-2 z" }, transform: simple.transform, fill: "#ffffff" }
    ]
  });
  assert.deepEqual(
    computePathBoundingBox(imported.paths[1]!.resource.d),
    computePathBoundingBox(imported.paths[0]!.resource.d)
  );
  timelineStore.importSvgPaths(imported.paths, { name: "rel-vs-abs", startTimeMs: 0 });
  const parsed = parseBas(compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus));
  assert.equal(parsed.defs.length, 2);
  assert.deepEqual(
    computePathBoundingBox(String(parsed.defs[1]!.attrs.d)),
    computePathBoundingBox(String(parsed.defs[0]!.attrs.d))
  );
});

test("svgPath parses and applies full 2D affine transforms (rotate, non-uniform/negative scale, skew, matrix) and compiles to BAS", () => {
  const closeTo = (actual: number, expected: number, eps = 0.02) =>
    assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} to be within ${eps} of ${expected}`);

  // 1. rotate(angle, cx, cy): center (50, 50) remains invariant; H/V expand to L
  const rotCenter = parseSvgTransform("rotate(45, 50, 50)");
  assert.equal(rotCenter.supported, true);
  if (rotCenter.supported) {
    const centerTransformed = applyTransformToPathD("M50 50 L60 50", rotCenter.transform);
    assert.match(centerTransformed, /^M50 50 L/);

    const rot90 = parseSvgTransform("rotate(90)");
    assert.equal(rot90.supported, true);
    if (rot90.supported) {
      const rectD = applyTransformToPathD("M0 0 H10 V20 H0 Z", rot90.transform);
      assert.equal(/[HVhv]/.test(rectD), false, "Rotated path must expand H/V to L");
      const box = computePathBoundingBox(rectD)!;
      closeTo(box.minX, -20);
      closeTo(box.maxX, 0);
      closeTo(box.minY, 0);
      closeTo(box.maxY, 10);
    }
  }

  // 2. Non-uniform scale + negative mirror (including A arc sweep flip when det < 0)
  const nonUniform = parseSvgTransform("scale(2, 0.5)");
  assert.equal(nonUniform.supported, true);
  if (nonUniform.supported) {
    const circleScaled = applyTransformToPathD("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z", nonUniform.transform);
    const box = computePathBoundingBox(circleScaled)!;
    closeTo(box.minX, 0);
    closeTo(box.maxX, 200);
    closeTo(box.minY, 0);
    closeTo(box.maxY, 50);
  }

  const mirrorX = parseSvgTransform("scale(-1, 1)");
  assert.equal(mirrorX.supported, true);
  if (mirrorX.supported) {
    const mirroredArc = applyTransformToPathD("M0 50 A50 50 0 1 0 100 50", mirrorX.transform);
    assert.match(mirroredArc, /A50 50 0 1 1 -100 50/, "Negative det must flip arc sweep flag");
    const box = computePathBoundingBox(mirroredArc)!;
    closeTo(box.minX, -100);
    closeTo(box.maxX, 0);
    closeTo(box.minY, 50);
    closeTo(box.maxY, 100);
  }

  // Double negative mirror (det > 0) preserves sweep flag
  const mirrorBoth = parseSvgTransform("scale(-1, -1)");
  assert.equal(mirrorBoth.supported, true);
  if (mirrorBoth.supported) {
    const rotated180 = applyTransformToPathD("M0 50 A50 50 0 1 0 100 50", mirrorBoth.transform);
    assert.match(rotated180, /A50 50 0 1 0 -100 -50/);
  }

  // 3. Skew + general matrix + nested transform composition
  const skewX = parseSvgTransform("skewX(30)");
  assert.equal(skewX.supported, true);
  if (skewX.supported) {
    const skewed = applyTransformToPathD("M0 0 H10 V10 H0 Z", skewX.transform);
    const box = computePathBoundingBox(skewed)!;
    closeTo(box.minX, 0);
    closeTo(box.maxX, 10 + 10 * Math.tan((30 * Math.PI) / 180));
    closeTo(box.minY, 0);
    closeTo(box.maxY, 10);

    // Skewing a circle transforms the ellipse smoothly and matches analytical bounds
    const skewedArc = applyTransformToPathD("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z", skewX.transform);
    const arcBox = computePathBoundingBox(skewedArc)!;
    const t30 = Math.tan((30 * Math.PI) / 180);
    // For x' = 50 + 50 cos t + t30*(50 + 50 sin t), max/min offset is 50 * sqrt(1 + t30^2)
    const expectedHalfWidth = 50 * Math.hypot(1, t30);
    closeTo(arcBox.minX, 50 + 50 * t30 - expectedHalfWidth, 0.2);
    closeTo(arcBox.maxX, 50 + 50 * t30 + expectedHalfWidth, 0.2);
    closeTo(arcBox.minY, 0, 0.2);
    closeTo(arcBox.maxY, 100, 0.2);
  }

  const nestedOuter = parseSvgTransform("translate(100, 50) rotate(90)");
  const nestedInner = parseSvgTransform("scale(-2, 1)");
  const combinedInline = parseSvgTransform("translate(100, 50) rotate(90) scale(-2, 1)");
  assert.equal(nestedOuter.supported && nestedInner.supported && combinedInline.supported, true);
  if (nestedOuter.supported && nestedInner.supported && combinedInline.supported) {
    const composed = composeSvgTransforms(nestedOuter.transform, nestedInner.transform);
    assert.equal(
      applyTransformToPathD("m1 2 l3 4 h-2 z", composed),
      applyTransformToPathD("m1 2 l3 4 h-2 z", combinedInline.transform)
    );
  }

  // 4. borderWidth scales by sqrt(|det|) and compiles cleanly via real bas.js parseBas
  const scaledNegative = parseSvgTransform("scale(-2, 2)");
  const skewedUnit = parseSvgTransform("skewY(-20)");
  assert.equal(scaledNegative.supported && skewedUnit.supported, true);
  if (scaledNegative.supported && skewedUnit.supported) {
    const normalized = normalizeSvgImportElements({
      baseName: "affine-shapes",
      rootViewBox: "-120 -120 240 240",
      shapes: [
        {
          tag: "rect",
          name: "mirrored-rect",
          attrs: { x: "10", y: "10", width: "40", height: "20", rx: "5" },
          fill: "#00a1d6",
          stroke: "#ffffff",
          strokeWidth: "3",
          transform: scaledNegative.transform
        },
        {
          tag: "ellipse",
          name: "skewed-ellipse",
          attrs: { cx: "30", cy: "30", rx: "20", ry: "10" },
          fill: "#ff6699",
          stroke: "#112233",
          strokeWidth: "2",
          transform: skewedUnit.transform
        }
      ]
    });
    assert.equal(normalized.paths[0]!.resource.borderWidth, 6);
    assert.equal(normalized.paths[1]!.resource.borderWidth, 2);

    setActivePinia(createPinia());
    const danmuStore = useDanmuStore();
    const timelineStore = useTimelineStore();
    timelineStore.importSvgPaths(normalized.paths, { name: "affine-shapes", startTimeMs: 0 });
    const parsed = parseBas(compileTimelineToBas(timelineStore.rootTracks, danmuStore.danmus));
    assert.equal(parsed.defs.length, 2);
  }

  // 5. Invalid syntax or singular/degenerate matrices remain rejected
  for (const invalid of [
    "scale(0)",
    "scale(2, 0)",
    "rotate(45, 10)",
    "rotate(45deg)",
    "skewX(90)",
    "skewY(-90)",
    "matrix(1, 2, 2, 4, 0, 0)",
    "translate(10,,20)",
    "unknownFn(1, 2)"
  ]) {
    assert.equal(parseSvgTransform(invalid).supported, false, `Should reject invalid/singular transform: ${invalid}`);
  }
});

test("editable svgPath model expands relative multi-subpath commands, promotes H/V on drag, edits C/Q handles, and preserves A arcs", () => {
  // 1. Multi-subpath relative commands (m, l, z, c)
  const multi = parseEditableSvgPath("m10 20 l30 0 l0 40 z m50 10 c10 0 20 10 20 20 z");
  assert.equal(multi.hasUnsupportedArcOrReflection, false);
  assert.deepEqual(
    multi.nodes.map((n) => [n.subpathIndex, n.command, n.x, n.y]),
    [
      [0, "M", 10, 20],
      [0, "L", 40, 20],
      [0, "L", 40, 60],
      [1, "M", 60, 30],
      [1, "C", 80, 50]
    ]
  );
  assert.equal(multi.handles.length, 2);
  assert.deepEqual(multi.handles[0], {
    id: "handle-5-cp1",
    segmentIndex: 5,
    role: "cp1",
    x: 70,
    y: 30,
    anchorX: 60,
    anchorY: 30
  });
  assert.deepEqual(multi.handles[1], {
    id: "handle-5-cp2",
    segmentIndex: 5,
    role: "cp2",
    x: 80,
    y: 40,
    anchorX: 80,
    anchorY: 50
  });

  // Editing C cp1 updates only cp1 and compiles cleanly through parseBas
  const editedCubic = updateSvgPathPoint("m10 20 l30 0 l0 40 z m50 10 c10 0 20 10 20 20 z", {
    segmentIndex: 5,
    role: "cp1"
  }, { x: 75, y: 25 });
  assert.equal(editedCubic, "M10 20 L40 20 L40 60 Z M60 30 C75 25 80 40 80 50 Z");
  const parsedCubic = parseBas(
    compileClipToBas(
      { kind: "resource", id: "c_cubic", resourceId: "p_cubic", trackId: "t1", startTime: 0, duration: 1000, keyframes: [] },
      { id: "p_cubic", type: "path", d: editedCubic, viewBox: "0 0 100 100" }
    )
  );
  assert.equal(parsedCubic.defs.length, 1);

  // 2. H/V promotion to L while pinning downstream V/H absolute coordinates
  const rectMoved = updateSvgPathPoint("M0 0 H100 V100 H0 Z", { segmentIndex: 1, role: "anchor" }, { x: 110, y: 15 });
  assert.equal(rectMoved, "M0 0 L110 15 L100 100 H0 Z");

  // Moving M on triangle preserves untouched H5
  const triMoved = updateSvgPathPoint("M50 5 L95 95 H5 Z", { segmentIndex: 0, role: "anchor" }, { x: 60, y: 5 });
  assert.equal(triMoved, "M60 5 L95 95 H5 Z");

  // 3. Quadratic Q control handle editing
  const quad = parseEditableSvgPath("M10 80 Q50 10 90 80");
  assert.equal(quad.handles.length, 1);
  assert.deepEqual(quad.handles[0], {
    id: "handle-1-cp1",
    segmentIndex: 1,
    role: "cp1",
    x: 50,
    y: 10,
    anchorX: 10,
    anchorY: 80,
    secondaryAnchorX: 90,
    secondaryAnchorY: 80
  });
  const editedQuad = updateSvgPathPoint("M10 80 Q50 10 90 80", { segmentIndex: 1, role: "cp1" }, { x: 55, y: 20 });
  assert.equal(editedQuad, "M10 80 Q55 20 90 80");

  // 4. Arc A preservation and endpoint update
  const circle = parseEditableSvgPath("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z");
  assert.equal(circle.hasUnsupportedArcOrReflection, true);
  const editedArc = updateSvgPathPoint(
    "M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z",
    { segmentIndex: 1, role: "anchor" },
    { x: 60, y: 95 }
  );
  assert.equal(editedArc, "M50 0 A50 50 0 1 0 60 95 A50 50 0 1 0 50 0 Z");
  const parsedArc = parseBas(
    compileClipToBas(
      { kind: "resource", id: "c_arc", resourceId: "p_arc", trackId: "t1", startTime: 0, duration: 1000, keyframes: [] },
      { id: "p_arc", type: "path", d: editedArc, viewBox: "0 0 120 120" }
    )
  );
  assert.equal(parsedArc.defs.length, 1);

  // 5. Shift 45-degree angle constraint & viewBox <-> canvas round-trip projection
  assert.deepEqual(constrainPathDragPoint({ x: 10, y: 20 }, { x: 42, y: 24 }, true), { x: 42, y: 20 });
  assert.deepEqual(constrainPathDragPoint({ x: 10, y: 20 }, { x: 13, y: 55 }, true), { x: 10, y: 55 });
  const diag = constrainPathDragPoint({ x: 10, y: 20 }, { x: 32, y: 38 }, true);
  assert.ok(Math.abs((diag.x - 10) - (diag.y - 20)) < 1e-6);

  const viewport = { left: 100, top: 50, width: 200, height: 100, viewBox: [0, 0, 100, 100] as const };
  // Non-square 200x100 box with square 0..100 viewBox centers horizontally with offsetX = 50, uniformScale = 1
  const projected = projectPathPointToCanvas({ x: 50, y: 25 }, viewport);
  assert.deepEqual(projected, { x: 200, y: 75 });
  assert.deepEqual(unprojectCanvasPointToPath(projected, viewport), { x: 50, y: 25 });
});

test("transformSvgPathGeometry flips and rotates polylines, Beziers, arcs, relative paths, and non-square viewBox", () => {
  const closeTo = (actual: number, expected: number, eps = 0.01) =>
    assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} to be within ${eps} of ${expected}`);

  // 1. Arrow preset (0 0 100 100): flip-x, flip-y, rotate-90, rotate-270 and round-trip closure
  const arrowD = "M5 35 H58 V15 L95 50 L58 85 V65 H5 Z";
  const flippedX = transformSvgPathGeometry(arrowD, "0 0 100 100", "flip-x")!;
  assert.equal(flippedX.viewBox, "0 0 100 100");
  const flippedXNodes = parseEditableSvgPath(flippedX.d).nodes;
  closeTo(flippedXNodes[0]!.x, 95);
  closeTo(flippedXNodes[3]!.x, 5);
  const flippedXTwice = transformSvgPathGeometry(flippedX.d, flippedX.viewBox, "flip-x")!;
  assert.equal(flippedXTwice.d, arrowD);

  const flippedY = transformSvgPathGeometry("M50 5 L95 95 H5 Z", "0 0 100 100", "flip-y")!;
  assert.equal(flippedY.viewBox, "0 0 100 100");
  const flippedYBox = computePathBoundingBox(flippedY.d)!;
  closeTo(flippedYBox.minY, 5);
  closeTo(flippedYBox.maxY, 95);
  closeTo(parseEditableSvgPath(flippedY.d).nodes[0]!.y, 95);

  // Rotate 90 CW turns right-pointing arrow into down-pointing arrow; 4x restores original
  let curD = arrowD;
  let curVb: string | undefined = "0 0 100 100";
  for (let i = 0; i < 4; i++) {
    const rot = transformSvgPathGeometry(curD, curVb, "rotate-90")!;
    curD = rot.d;
    curVb = rot.viewBox;
    if (i === 0) {
      const tip = parseEditableSvgPath(curD).nodes[3]!;
      closeTo(tip.x, 50);
      closeTo(tip.y, 95);
      assert.equal(curVb, "0 0 100 100");
    }
  }
  assert.deepEqual(computePathBoundingBox(curD), computePathBoundingBox(arrowD));
  closeTo(parseEditableSvgPath(curD).nodes[3]!.x, 95);
  closeTo(parseEditableSvgPath(curD).nodes[3]!.y, 50);

  // rotate-90 followed by rotate-270 cancels out
  const rotCw = transformSvgPathGeometry(arrowD, "0 0 100 100", "rotate-90")!;
  const rotBack = transformSvgPathGeometry(rotCw.d, rotCw.viewBox, "rotate-270")!;
  closeTo(parseEditableSvgPath(rotBack.d).nodes[3]!.x, 95);
  closeTo(parseEditableSvgPath(rotBack.d).nodes[3]!.y, 50);

  // 2. Non-square offset viewBox: swaps width/height around viewBox center and closes after 4x rotate-90
  const rectD = "M20 30 H120 V90 H20 Z";
  const rectVb = "10 20 200 100";
  const rectFlipX = transformSvgPathGeometry(rectD, rectVb, "flip-x")!;
  assert.equal(rectFlipX.viewBox, "10 20 200 100");
  assert.deepEqual(computePathBoundingBox(rectFlipX.d), { minX: 100, minY: 30, maxX: 200, maxY: 90, width: 100, height: 60 });

  let nonSqD = rectD;
  let nonSqVb: string | undefined = rectVb;
  for (let i = 0; i < 4; i++) {
    const step = transformSvgPathGeometry(nonSqD, nonSqVb, "rotate-90")!;
    nonSqD = step.d;
    nonSqVb = step.viewBox;
    if (i === 0) {
      assert.equal(nonSqVb, "60 -30 100 200");
      assert.deepEqual(computePathBoundingBox(nonSqD), { minX: 90, minY: -20, maxX: 150, maxY: 80, width: 60, height: 100 });
    }
  }
  assert.equal(nonSqVb, rectVb);
  assert.deepEqual(computePathBoundingBox(nonSqD), computePathBoundingBox(rectD));

  // 3. Fallback to bounding-box center when viewBox is missing or invalid (never invents a viewBox)
  const noVb = transformSvgPathGeometry("M10 10 L50 10 L10 30 Z", undefined, "rotate-90")!;
  assert.equal(noVb.viewBox, undefined);
  assert.deepEqual(computePathBoundingBox(noVb.d), { minX: 20, minY: 0, maxX: 40, maxY: 40, width: 20, height: 40 });
  const badVb = transformSvgPathGeometry("M10 10 L50 10 L10 30 Z", "not-a-viewbox", "flip-x")!;
  assert.equal(badVb.viewBox, undefined);

  // 4. Arc (A/a), Cubic/Quadratic Beziers (C/S/Q/T), and lowercase relative commands
  const arcD = "M20 50 A30 15 0 0 1 80 50";
  const arcFlippedX = transformSvgPathGeometry(arcD, "0 0 100 100", "flip-x")!;
  assert.match(arcFlippedX.d, /A30 15 0 0 0 20 50/, "flip-x must flip arc sweep flag");
  const arcFlippedY = transformSvgPathGeometry(arcD, "0 0 100 100", "flip-y")!;
  assert.match(arcFlippedY.d, /A30 15 0 0 0 80 50/, "flip-y must flip arc sweep flag");
  const arcRot90 = transformSvgPathGeometry(arcD, "0 0 100 100", "rotate-90")!;
  assert.match(arcRot90.d, /A30 15 90 0 1 50 80/, "rotate-90 must preserve sweep and rotate arc axis");
  const arcRotBox = computePathBoundingBox(arcRot90.d)!;
  closeTo(arcRotBox.width, 15, 0.2);
  closeTo(arcRotBox.height, 60, 0.2);

  // Rotated elliptical arc (rx != ry, xAxisRotation != 0): verifies angle reflection/rotation, sweep flip, and exact bbox transform
  const rotEllArcD = "M15 40 A50 25 35 0 1 85 60";
  const rotEllBox = computePathBoundingBox(rotEllArcD)!;
  const rotEllFlipX = transformSvgPathGeometry(rotEllArcD, "0 0 100 100", "flip-x")!;
  assert.match(rotEllFlipX.d, /A50 25 -35 0 0 15 60/);
  const rotEllFlipXBox = computePathBoundingBox(rotEllFlipX.d)!;
  closeTo(rotEllFlipXBox.minX, 100 - rotEllBox.maxX, 0.05);
  closeTo(rotEllFlipXBox.maxX, 100 - rotEllBox.minX, 0.05);
  closeTo(rotEllFlipXBox.minY, rotEllBox.minY, 0.05);
  closeTo(rotEllFlipXBox.maxY, rotEllBox.maxY, 0.05);

  const rotEllFlipY = transformSvgPathGeometry(rotEllArcD, "0 0 100 100", "flip-y")!;
  assert.match(rotEllFlipY.d, /A50 25 -35 0 0 85 40/);
  const rotEllFlipYBox = computePathBoundingBox(rotEllFlipY.d)!;
  closeTo(rotEllFlipYBox.minX, rotEllBox.minX, 0.05);
  closeTo(rotEllFlipYBox.maxX, rotEllBox.maxX, 0.05);
  closeTo(rotEllFlipYBox.minY, 100 - rotEllBox.maxY, 0.05);
  closeTo(rotEllFlipYBox.maxY, 100 - rotEllBox.minY, 0.05);

  const rotEllCw = transformSvgPathGeometry(rotEllArcD, "0 0 100 100", "rotate-90")!;
  assert.match(rotEllCw.d, /A50 25 -55 0 1 40 85/);
  const rotEllCwBox = computePathBoundingBox(rotEllCw.d)!;
  closeTo(rotEllCwBox.minX, 100 - rotEllBox.maxY, 0.05);
  closeTo(rotEllCwBox.maxX, 100 - rotEllBox.minY, 0.05);
  closeTo(rotEllCwBox.minY, rotEllBox.minX, 0.05);
  closeTo(rotEllCwBox.maxY, rotEllBox.maxX, 0.05);

  const rotEllCcw = transformSvgPathGeometry(rotEllArcD, "0 0 100 100", "rotate-270")!;
  assert.match(rotEllCcw.d, /A50 25 -55 0 1 60 15/);
  const rotEllCcwBox = computePathBoundingBox(rotEllCcw.d)!;
  closeTo(rotEllCcwBox.minX, rotEllBox.minY, 0.05);
  closeTo(rotEllCcwBox.maxX, rotEllBox.maxY, 0.05);
  closeTo(rotEllCcwBox.minY, 100 - rotEllBox.maxX, 0.05);
  closeTo(rotEllCcwBox.maxY, 100 - rotEllBox.minX, 0.05);

  const relCommands = "m10 20 l20 0 c5 0 10 10 10 20 s10 10 20 0 q10 -20 20 0 t20 0 a10 5 0 0 1 0 10 z m5 5 l10 0 v10 z";
  const absCommands = "M10 20 L30 20 C35 20 40 30 40 40 S50 50 60 40 Q70 20 80 40 T100 40 A10 5 0 0 1 100 50 Z M15 25 L25 25 V35 Z";
  for (const op of ["flip-x", "flip-y", "rotate-90", "rotate-270"] as const) {
    assert.deepEqual(
      transformSvgPathGeometry(relCommands, "0 0 120 80", op),
      transformSvgPathGeometry(absCommands, "0 0 120 80", op)
    );
  }

  // 5. Thin viewBox (height < 1 -> rotated width < 1) upscales d & viewBox so public/bas.js parseInt(w, 10) >= 1
  const thinBarD = "M0 0 H10 V0.5 H0 Z";
  const thinRot = transformSvgPathGeometry(thinBarD, "0 0 10 0.5", "rotate-90")!;
  assert.equal(thinRot.scaled, true);
  assert.equal(thinRot.scaleFactor, 200);
  assert.equal(thinRot.viewBox, "950 -950 100 2000");
  assert.ok(Number.parseInt(thinRot.viewBox!.split(" ")[2]!, 10) >= 1);
  assert.deepEqual(computePathBoundingBox(thinRot.d), {
    minX: 950,
    minY: -950,
    maxX: 1050,
    maxY: 1050,
    width: 100,
    height: 2000
  });

  // 6. Compiled BAS stays valid and contains no negative scale or rotateZ
  const compiledBas = compileClipToBas(
    { kind: "resource", id: "c_rot", resourceId: "p_rot", trackId: "t1", startTime: 0, duration: 1500, keyframes: [] },
    { id: "p_rot", type: "path", d: nonSqD, viewBox: rotCw.viewBox }
  );
  assert.doesNotMatch(compiledBas, /rotate[XYZ]|scale\s*=\s*-/);
  const parsed = parseBas(compiledBas);
  assert.equal(parsed.defs.length, 1);
  assert.equal(parsed.defs[0]!.type, "DefPath");

  // 7. Empty/invalid d returns null
  assert.equal(transformSvgPathGeometry("", "0 0 100 100", "flip-x"), null);
  assert.equal(transformSvgPathGeometry("   ", undefined, "rotate-90"), null);
});

test("Issue #87: insertSvgPathNodeAtSegment splits L/H/V/Z, preserves C/Q/S/T geometry via De Casteljau, and splits A arcs", () => {
  // 1. Insert on H, V, and Z of rect preset
  const rect = "M0 0 H100 V100 H0 Z";
  const splitH = insertSvgPathNodeAtSegment(rect, 1, 0.5);
  assert.equal(splitH, "M0 0 L50 0 L100 0 V100 H0 Z");

  const splitV = insertSvgPathNodeAtSegment(rect, 2, 0.25);
  assert.equal(splitV, "M0 0 H100 L100 25 L100 100 H0 Z");

  const splitZ = insertSvgPathNodeAtSegment(rect, 4, 0.5);
  assert.equal(splitZ, "M0 0 H100 V100 H0 L0 50 Z");

  // 2. Cubic Bezier De Casteljau subdivision matches original curve within 1e-3
  const cubicD = "M10 80 C25 10 75 10 90 80";
  const splitCubicD = insertSvgPathNodeAtSegment(cubicD, 1, 0.5);
  const splitCubic = parseEditableSvgPath(splitCubicD);
  assert.equal(splitCubic.segments.length, 3);
  assert.equal(splitCubic.segments[1]?.kind, "C");
  assert.equal(splitCubic.segments[2]?.kind, "C");

  const evalCubic = (
    p0: { x: number; y: number },
    p1: { x: number; y: number },
    p2: { x: number; y: number },
    p3: { x: number; y: number },
    t: number
  ) => {
    const mt = 1 - t;
    return {
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
    };
  };

  const c1 = splitCubic.segments[1]!;
  const c2 = splitCubic.segments[2]!;
  assert.equal(c1.kind, "C");
  assert.equal(c2.kind, "C");
  for (const u of [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1]) {
    const orig = evalCubic({ x: 10, y: 80 }, { x: 25, y: 10 }, { x: 75, y: 10 }, { x: 90, y: 80 }, u);
    const piece =
      u <= 0.5
        ? evalCubic(
            { x: 10, y: 80 },
            { x: c1.x1, y: c1.y1 },
            { x: c1.x2, y: c1.y2 },
            { x: c1.x, y: c1.y },
            u * 2
          )
        : evalCubic(
            { x: c1.x, y: c1.y },
            { x: c2.x1, y: c2.y1 },
            { x: c2.x2, y: c2.y2 },
            { x: c2.x, y: c2.y },
            (u - 0.5) * 2
          );
    assert.ok(Math.hypot(orig.x - piece.x, orig.y - piece.y) < 1e-3, `Cubic mismatch at u=${u}`);
  }

  // 3. Quadratic Q & reflected S / T subdivision preserve curves and following reflections
  const quadD = "M10 80 Q50 10 90 80 T170 80";
  const splitQuadD = insertSvgPathNodeAtSegment(quadD, 1, 0.5);
  const splitQuad = parseEditableSvgPath(splitQuadD);
  assert.equal(splitQuad.segments[1]?.kind, "Q");
  assert.equal(splitQuad.segments[2]?.kind, "Q");
  // Following T must be materialized into Q so its reflected control point (130, 150) is preserved
  assert.equal(splitQuad.segments[3]?.kind, "Q");
  assert.deepEqual(
    { x1: (splitQuad.segments[3] as { x1: number }).x1, y1: (splitQuad.segments[3] as { y1: number }).y1 },
    { x1: 130, y1: 150 }
  );

  const smoothCubicD = "M0 50 C10 10 30 10 40 50 S70 90 80 50";
  // Subdividing C (index 1) when followed by S (index 2) must materialize S -> C so its reflected cp1 (50, 90) is preserved
  const splitLeadingCubicD = insertSvgPathNodeAtSegment(smoothCubicD, 1, 0.5);
  const splitLeadingCubic = parseEditableSvgPath(splitLeadingCubicD);
  assert.equal(splitLeadingCubic.segments[1]?.kind, "C");
  assert.equal(splitLeadingCubic.segments[2]?.kind, "C");
  assert.equal(splitLeadingCubic.segments[3]?.kind, "C");
  assert.deepEqual(
    {
      x1: (splitLeadingCubic.segments[3] as { x1: number }).x1,
      y1: (splitLeadingCubic.segments[3] as { y1: number }).y1
    },
    { x1: 50, y1: 90 }
  );

  // Subdividing S1 (index 2) in C -> S1 -> S2 must also materialize S2 -> C with reflected cp1 (90, 10)
  const chainedSmoothCubicD = "M0 50 C10 10 30 10 40 50 S70 90 80 50 S110 10 120 50";
  const splitChainedSmoothD = insertSvgPathNodeAtSegment(chainedSmoothCubicD, 2, 0.5);
  const splitChainedSmooth = parseEditableSvgPath(splitChainedSmoothD);
  assert.equal(splitChainedSmooth.segments[2]?.kind, "C");
  assert.equal(splitChainedSmooth.segments[3]?.kind, "C");
  assert.equal(splitChainedSmooth.segments[4]?.kind, "C");
  assert.deepEqual(
    {
      x1: (splitChainedSmooth.segments[4] as { x1: number }).x1,
      y1: (splitChainedSmooth.segments[4] as { y1: number }).y1
    },
    { x1: 90, y1: 10 }
  );

  const splitSmoothCubicD = insertSvgPathNodeAtSegment(smoothCubicD, 2, 0.5);
  const splitSmoothCubic = parseEditableSvgPath(splitSmoothCubicD);
  assert.equal(splitSmoothCubic.segments[2]?.kind, "C");
  assert.equal(splitSmoothCubic.segments[3]?.kind, "C");
  // S reflected cp1 = 2*(40,50) - (30,10) = (50,90); midpoint at t=0.5 of (40,50),(50,90),(70,90),(80,50) is (60,80)
  assert.ok(Math.abs((splitSmoothCubic.segments[2] as { x: number }).x - 60) < 1e-3);
  assert.ok(Math.abs((splitSmoothCubic.segments[2] as { y: number }).y - 80) < 1e-3);

  // 4. Arc A subdivision on circle preset, rotated elliptical arc (rx != ry, rot != 0), and degenerate rx=0 arc
  const circleSplitD = insertSvgPathNodeAtSegment("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z", 1, 0.5);
  const circleSplit = parseEditableSvgPath(circleSplitD);
  assert.equal(circleSplit.nodes.length, 4);
  assert.equal(circleSplit.segments[1]?.kind, "A");
  assert.ok(Math.abs(circleSplit.nodes[1]!.x - 0) < 1e-2);
  assert.ok(Math.abs(circleSplit.nodes[1]!.y - 50) < 1e-2);

  const rotatedArcD = "M15 40 A35 18 35 0 1 85 60";
  const rotatedArcSplitD = insertSvgPathNodeAtSegment(rotatedArcD, 1, 0.5);
  const origRotArcBox = computePathBoundingBox(rotatedArcD)!;
  const splitRotArcBox = computePathBoundingBox(rotatedArcSplitD)!;
  for (const key of ["minX", "minY", "maxX", "maxY", "width", "height"] as const) {
    assert.ok(Math.abs(splitRotArcBox[key] - origRotArcBox[key]) < 1e-2, `Rotated arc ${key} mismatch`);
  }
  const degenerateArcSplitD = insertSvgPathNodeAtSegment("M10 20 A0 25 0 0 1 90 20", 1, 0.5);
  assert.equal(degenerateArcSplitD, "M10 20 L50 20 L90 20");

  // 5. Multi-subpath with relative `m` after `Z` preserves second subpath origin across topology edits
  const relMultiSubpathD = "M10 20 l30 0 v20 z m40 30 l20 0 v20 z";
  const splitSecondSubpathD = insertSvgPathNodeAtSegment(relMultiSubpathD, 5, 0.5);
  assert.equal(splitSecondSubpathD, "M10 20 L40 20 V40 Z M50 50 L60 50 L70 50 V70 Z");
  assert.equal(toggleSvgPathClosed(splitSecondSubpathD, 1), "M10 20 L40 20 V40 Z M50 50 L60 50 L70 50 V70");

  // 6. Guard invalid indices and M
  assert.equal(insertSvgPathNodeAtSegment(rect, 0, 0.5), rect);
  assert.equal(insertSvgPathNodeAtSegment(rect, 99, 0.5), rect);
  assert.equal(insertSvgPathNodeAtSegment(rect, 1, 0), rect);
});

test("Issue #87: removeSvgPathNode deletes middle/M nodes, promotes H/V, preserves multi-subpath, and refuses degenerate paths", () => {
  // 1. Removing H100 from rect promotes following V100 to L100 100
  assert.equal(removeSvgPathNode("M0 0 H100 V100 H0 Z", 1), "M0 0 L100 100 H0 Z");

  // 2. Removing M promotes next node to M
  assert.equal(removeSvgPathNode("M0 0 H100 V100 H0 Z", 0), "M100 0 V100 H0 Z");
  assert.equal(removeSvgPathNode("M10 10 L50 20 L90 90", 0), "M50 20 L90 90");

  // 3. Removing C followed by S materializes S -> C so remaining curve doesn't collapse
  assert.equal(
    removeSvgPathNode("M0 50 C10 10 30 10 40 50 S70 90 80 50 L100 50", 1),
    "M0 50 C50 90 70 90 80 50 L100 50"
  );

  // 4. Refuse deleting when subpath would drop below 1 drawn segment (< 2 nodes)
  assert.equal(removeSvgPathNode("M10 10 L90 90", 0), "M10 10 L90 90");
  assert.equal(removeSvgPathNode("M10 10 L90 90", 1), "M10 10 L90 90");
  assert.equal(removeSvgPathNode("M10 10 L90 90 Z", 1), "M10 10 L90 90 Z");

  // 5. Multi-subpath isolation
  const multi = "M0 0 L40 0 L40 40 Z M60 60 L90 60 L90 90 Z";
  assert.equal(removeSvgPathNode(multi, 1), "M0 0 L40 40 Z M60 60 L90 60 L90 90 Z");
  assert.equal(removeSvgPathNode(multi, 5), "M0 0 L40 0 L40 40 Z M60 60 L90 90 Z");
});

test("Issue #87: toggleSvgPathSegmentCurve, toggleSvgPathClosed, segment previews, and BAS round-trip", () => {
  // 1. L/H/V <-> C
  const rect = "M0 0 H100 V100 H0 Z";
  const curvedTop = toggleSvgPathSegmentCurve(rect, 1);
  assert.equal(curvedTop, "M0 0 C33.333 0 66.667 0 100 0 V100 H0 Z");
  assert.equal(toggleSvgPathSegmentCurve(curvedTop, 1), "M0 0 L100 0 V100 H0 Z");

  // 2. Z closing edge -> C + Z keeping subpath closed
  const curvedClose = toggleSvgPathSegmentCurve("M50 5 L95 95 H5 Z", 3);
  assert.equal(curvedClose, "M50 5 L95 95 H5 C20 65 35 35 50 5 Z");
  const statesAfterCurveClose = getSvgPathSubpathStates(curvedClose);
  assert.deepEqual(statesAfterCurveClose, [{ subpathIndex: 0, closed: true, nodeCount: 4 }]);

  // 3. Toggle closed state Z on open and closed subpaths
  assert.equal(toggleSvgPathClosed(rect, 0), "M0 0 H100 V100 H0");
  assert.equal(toggleSvgPathClosed("M0 0 H100 V100 H0", 0), "M0 0 H100 V100 H0 Z");

  // 4. Segment previews expose midpoints (including non-zero Z, excluding zero-length Z)
  const rectPreviews = getSvgPathSegmentPreviews(rect);
  assert.equal(rectPreviews.length, 4);
  assert.deepEqual(rectPreviews[0]!.midpoint, { x: 50, y: 0 });
  assert.deepEqual(rectPreviews[3]!.midpoint, { x: 0, y: 50 });
  assert.equal(rectPreviews[3]!.isClosing, true);
  assert.equal(rectPreviews[3]!.canToggleCurve, true);

  const circlePreviews = getSvgPathSegmentPreviews("M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z");
  assert.equal(circlePreviews.length, 2); // zero-length Z omitted

  // 5. Edited path compiles and parses cleanly with real public/bas.js
  const sculpted = toggleSvgPathClosed(
    toggleSvgPathSegmentCurve(insertSvgPathNodeAtSegment(rect, 1, 0.5), 1),
    0
  );
  const compiled = compileClipToBas(
    { kind: "resource", id: "c_topo", resourceId: "p_topo", trackId: "t1", startTime: 0, duration: 1000, keyframes: [] },
    { id: "p_topo", type: "path", d: sculpted, viewBox: "0 0 100 100" }
  );
  const parsed = parseBas(compiled);
  assert.equal(parsed.defs.length, 1);
  assert.equal(parsed.defs[0]!.attrs.viewBox, "0 0 100 100");
});
