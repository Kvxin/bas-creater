import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileDanmuDefinition } from "../src/core/compiler";
import { isDanmuFieldBasDefault } from "../src/core/danmuDefaults";
import { normalizeBasFontFamily } from "../src/core/fontFamily";
import { collectProjectFontFamilies } from "../src/core/fontFamily";
import type { TextDanmu } from "../src/types/danmu";
import type { TimelineTrack } from "../src/types/timeline";
import { parseBas } from "./helpers/basParser";

const text = (fontFamily?: string): TextDanmu => ({
  id: "font-test",
  type: "text",
  content: "Font",
  fontFamily
});

describe("BAS font family normalization", () => {
  it("trims fallback families and removes BAS-invalid punctuation", () => {
    assert.equal(normalizeBasFontFamily(' "PingFang SC", Microsoft YaHei / serif; '),
      "PingFang SC,Microsoft YaHei serif"
    );
  });

  it("returns undefined for empty or invalid-only values", () => {
    assert.equal(normalizeBasFontFamily("  , ; /  "), undefined);
  });

  it("treats padded SimHei as the BAS default", () => {
    assert.equal(isDanmuFieldBasDefault(text(" SimHei "), "fontFamily", " SimHei "), true);
  });

  it("compiler emits normalized fallback chain", () => {
    const code = compileDanmuDefinition(text("PingFang SC, Microsoft YaHei"), "font_test", 1000);
    assert.match(code, /fontFamily = "PingFang SC,Microsoft YaHei"/);
    assert.doesNotMatch(code, /fontFamily = "PingFang SC, Microsoft YaHei"/);
    assert.doesNotThrow(() => parseBas(code));
  });

  it("omits empty font families instead of emitting an invalid BAS value", () => {
    const code = compileDanmuDefinition(text(" , / ; "), "font_test", 1000);
    assert.doesNotMatch(code, /fontFamily/);
    assert.doesNotThrow(() => parseBas(code));
  });

  it("collects master and instance stacks with frequency ordering", () => {
    const tracks: TimelineTrack[] = [
      {
        id: "track",
        name: "Track",
        visible: true,
        locked: false,
        clips: [
          {
            id: "clip",
            kind: "resource",
            resourceId: "font-test",
            trackId: "track",
            startTime: 0,
            duration: 1000,
            overrides: { fontFamily: "Microsoft YaHei, SimHei" }
          }
        ]
      }
    ];
    assert.deepEqual(
      collectProjectFontFamilies([text("SimHei"), text("Microsoft YaHei,SimHei")], tracks),
      [
        { value: "Microsoft YaHei,SimHei", count: 2 },
        { value: "SimHei", count: 1 }
      ]
    );
  });
});
