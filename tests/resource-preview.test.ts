import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBinBreadcrumbs, countBinItemsRecursive, formatAssetBinPath, matchesResourceQuery,
  resolveButtonThumbnailStyle, resolvePathThumbnailProps, resolveTextThumbnailStyle
} from "../src/core/resourcePreview";

test("bin paths and nested asset counts terminate at root, dangling references and cycles", () => {
  const a = { id: "a", name: "OP", parentId: null };
  const b = { id: "b", name: "副歌", parentId: "a" };
  const bins = [b, a, { id: "c", name: "scene", parentId: "b" }];
  const assets = [null, "a", "b", "c", "c"].map(binId => ({ binId }));
  assert.deepEqual(buildBinBreadcrumbs(bins, "b"), [a, b]);
  assert.equal(formatAssetBinPath("c", bins), "OP / 副歌 / scene");
  assert.equal(formatAssetBinPath(null, bins), "");
  assert.equal(countBinItemsRecursive(null, bins, assets), 5);
  assert.equal(countBinItemsRecursive("b", bins, assets), 3);
  assert.deepEqual(buildBinBreadcrumbs([b], "b"), [b]);
  const cyclic = [...bins, { ...a, parentId: "c" }].slice(2).concat(b);
  assert.equal(buildBinBreadcrumbs(cyclic, "a").length, 3);
  assert.equal(countBinItemsRecursive("a", cyclic, assets), 4);
});

test("search covers labels and both kinds of copy, including unnamed and renamed assets", () => {
  const text = { id: "a", type: "text", name: "Intro", content: "标题" } as const;
  assert.ok(matchesResourceQuery(text, " INTRO "));
  assert.ok(matchesResourceQuery(text, "题"));
  assert.ok(matchesResourceQuery(text, "字幕", "默认字幕"));
  assert.ok(matchesResourceQuery({ type: "button", id: "b", text: "Go now" }, "NOW"));
  assert.ok(matchesResourceQuery({ type: "audio-file", name: "clip" }, "Wav", "sound.wav"));
  assert.ok(!matchesResourceQuery({ type: "path", id: "b", d: "M0 10" }, "M0"));
});

test("path thumbnail keeps explicit geometry, auto-fits malformed or missing boxes and limits strokes", () => {
  const path = { id: "p", type: "path", d: "M5 5L25 5L15 25Z" } as const;
  const styled = resolvePathThumbnailProps({ ...path, viewBox: "-1,0,1000,800", fillColor: 0xf, fillAlpha: 0.2,
    borderColor: 0x123456, borderAlpha: 0.8, borderWidth: 1, opacity: 0.9 });
  assert.deepEqual(styled, { d: path.d, viewBox: "-1 0 1000 800", fill: "#00000f", fillOpacity: 0.2,
    stroke: "#123456", strokeOpacity: 0.8, strokeWidth: 12.5, opacity: 0.9 });
  assert.equal(resolvePathThumbnailProps({ ...path, viewBox: "0 0 1 1", borderWidth: 20 }).strokeWidth, 0.125);
  for (const viewBox of [undefined, "broken", "0 0 1 -1", "0 0 9 7 invalid"]) {
    assert.equal(resolvePathThumbnailProps({ ...path, viewBox }).viewBox, "5 5 20 20");
  }
  const tiny = resolvePathThumbnailProps({ ...path, d: "M0 0L.5 .5" });
  assert.equal(tiny.viewBox, "0 0 100 100");
  assert.match(tiny.d, /100/);
  assert.equal(resolvePathThumbnailProps({ ...path, d: "" }).viewBox, "0 0 100 100");
});

test("thumbnail styles respect defaults, zero alpha, black, stroke and two-line summaries", () => {
  const text = resolveTextThumbnailStyle({ id: "t", type: "text", content: "a\r\nb\nc", bold: false,
    color: "0xabc", strokeColor: 0, strokeWidth: 1, textShadow: 0, fontFamily: "Arial, SimHei" });
  assert.equal(text.label, "a\nb");
  assert.deepEqual(text.style, { fontFamily: "Arial,SimHei", fontWeight: 400, color: "#aabbcc", opacity: 1,
    WebkitTextStroke: "1px #000000", textShadow: "none" });
  assert.equal(resolveTextThumbnailStyle({ id: "t", type: "text" }).style.color, "#ffffff");
  const button = resolveButtonThumbnailStyle({ id: "b", type: "button", text: "Go", fillAlpha: 0, textAlpha: 0.3 });
  assert.equal(button.label, "Go");
  assert.deepEqual(button.style, { backgroundColor: "rgba(255, 255, 255, 0)", color: "rgba(0, 0, 0, 0.3)", opacity: 1 });
});
