import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileDanmuDefinition } from "../src/core/compiler";
import { isDanmuFieldBasDefault } from "../src/core/danmuDefaults";
import {
  BAS_FONT_PRESETS,
  collectProjectFontFamilies,
  matchesFontFamilySearchQuery,
  normalizeBasFontFamily
} from "../src/core/fontFamily";
import { messages } from "../src/i18n/messages";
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

  it("normalizes comma spacing in stack queries before matching", () => {
    assert.equal(
      matchesFontFamilySearchQuery("PingFang SC,Microsoft YaHei", "PingFang SC, Microsoft YaHei"),
      true
    );
    assert.equal(matchesFontFamilySearchQuery("PingFang SC,Microsoft YaHei", "yahei"), true);
    assert.equal(matchesFontFamilySearchQuery("PingFang SC,Microsoft YaHei", "Songti"), false);
  });

  it("matches preset display labels in Chinese, English, and Japanese", () => {
    const pingFang = BAS_FONT_PRESETS.find((preset) => preset.value === "PingFang SC,Microsoft YaHei")!;
    const monospace = BAS_FONT_PRESETS.find((preset) => preset.value === "Consolas,Menlo,monospace")!;
    const zhLabel = messages["zh-CN"].properties.style.fontPicker.preset.pingFang;
    const enLabel = messages.en.properties.style.fontPicker.preset.pingFang;
    const jaLabel = messages.ja.properties.style.fontPicker.preset.monospace;
    assert.equal(matchesFontFamilySearchQuery(pingFang.value, "苹方", zhLabel), true);
    assert.equal(matchesFontFamilySearchQuery(pingFang.value, "PingFang / Microsoft YaHei", enLabel), true);
    assert.equal(matchesFontFamilySearchQuery(monospace.value, "等幅", jaLabel), true);
    assert.equal(matchesFontFamilySearchQuery("PingFang SC,Microsoft YaHei", "宋体", "苹方 / 微软雅黑"), false);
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
