import test from "node:test";
import assert from "node:assert/strict";
import type { ButtonDanmu } from "../src/types/danmu";
import type { TimelineResourceClip } from "../src/types/timeline";
import { convertParsedBas, parseStartTimeInput } from "../src/core/basImport";
import {
  formatVideoTargetId,
  isSafeSeekParsedTarget,
  parseVideoTargetId,
  replaceVideoTargetId
} from "../src/core/buttonTarget";
import { compileClipToBas } from "../src/core/compiler";
import { AppError } from "../src/core/errors";
import { normalizeProjectData, PROJECT_VERSION } from "../src/core/projectSchema";
import { parseBas } from "./helpers/basParser";

const makeButtonClip = (id: string, resourceId: string): TimelineResourceClip => ({
  kind: "resource",
  id,
  resourceId,
  trackId: "track_1",
  startTime: 0,
  duration: 4000,
  keyframes: []
});

test("button target: seek compiles 0ms as 0.001s so real bas.js preserves valid time > 0", () => {
  const button = {
    id: "btn_seek_zero",
    type: "button",
    text: "回到片头",
    target: { seek: { timeMs: 0 } }
  } as unknown as ButtonDanmu;

  const bas = compileClipToBas(makeButtonClip("c_seek0", button.id), button);
  assert.match(bas, /target = seek \{[\s\S]*time = 0\.001s[\s\S]*\}/);

  const parsed = parseBas(bas);
  assert.equal(parsed.defs.length, 1);
  assert.equal(parsed.defs[0]!.attrs.target?.objType, "seek");
  assert.equal(parsed.defs[0]!.attrs.target?.time, 1);
});

test("button target: seek 30s and 90s round-trip cleanly through compiler and basImport", () => {
  for (const timeMs of [30000, 90000]) {
    const button = {
      id: `btn_seek_${timeMs}`,
      type: "button",
      text: "跳转",
      target: { seek: { timeMs } }
    } as unknown as ButtonDanmu;

    const bas = compileClipToBas(makeButtonClip(`c_seek_${timeMs}`, button.id), button);
    const parsed = parseBas(bas);
    assert.equal(parsed.defs[0]!.attrs.target?.objType, "seek");
    assert.equal(parsed.defs[0]!.attrs.target?.time, timeMs);

    const imported = convertParsedBas(parsed);
    assert.deepEqual(imported.warnings, []);
    assert.deepEqual((imported.objects[0]!.resource as ButtonDanmu).target, {
      seek: { timeMs }
    });
  }
});

test("button target: raw BAS seek { time = 0s } restores timeMs: 0 without unsupportedTarget warning", () => {
  const rawBas = `
def button b_zero {
  text = "片头"
  target = seek {
    time = 0s
  }
}
`;
  const parsed = parseBas(rawBas);
  // 真实 bas.js 对 0s 存在 falsy 丢字段行为，导入器应安全还原为 timeMs: 0。
  assert.equal(parsed.defs[0]!.attrs.target?.objType, "seek");
  assert.equal(parsed.defs[0]!.attrs.target?.time, undefined);

  const imported = convertParsedBas(parsed);
  assert.deepEqual(imported.warnings, []);
  assert.deepEqual((imported.objects[0]!.resource as ButtonDanmu).target, {
    seek: { timeMs: 0 }
  });
});

test("button target: av and bangumi omit redundant default page=1 / timeMs=0 and round-trip non-defaults", () => {
  const avMinimal: ButtonDanmu = {
    id: "btn_av_min",
    type: "button",
    text: "AV",
    target: { av: { av: 1714157, page: 1, timeMs: 0 } }
  };
  const avMinBas = compileClipToBas(makeButtonClip("c_av_min", avMinimal.id), avMinimal);
  assert.match(avMinBas, /target = av \{[\s\S]*av = 1714157[\s\S]*\}/);
  assert.doesNotMatch(avMinBas, /\bpage\s*=/);
  assert.doesNotMatch(avMinBas, /\btime\s*=/);

  const avFull: ButtonDanmu = {
    id: "btn_av_full",
    type: "button",
    text: "AV P2",
    target: { av: { av: 1714157, page: 2, timeMs: 45500 } }
  };
  const avFullBas = compileClipToBas(makeButtonClip("c_av_full", avFull.id), avFull);
  const avImported = convertParsedBas(parseBas(avFullBas));
  assert.deepEqual(avImported.warnings, []);
  assert.deepEqual((avImported.objects[0]!.resource as ButtonDanmu).target, {
    av: { av: 1714157, page: 2, timeMs: 45500 }
  });

  const bangumiFull: ButtonDanmu = {
    id: "btn_bgm",
    type: "button",
    text: "追番",
    target: { bangumi: { seasonId: 28228738, episodeId: 317925, timeMs: 12000 } }
  };
  const bgmBas = compileClipToBas(makeButtonClip("c_bgm", bangumiFull.id), bangumiFull);
  const bgmImported = convertParsedBas(parseBas(bgmBas));
  assert.deepEqual(bgmImported.warnings, []);
  assert.deepEqual((bgmImported.objects[0]!.resource as ButtonDanmu).target, {
    bangumi: { seasonId: 28228738, episodeId: 317925, timeMs: 12000 }
  });

  const bangumiZeroTime: ButtonDanmu = {
    id: "btn_bgm0",
    type: "button",
    text: "追番",
    target: { bangumi: { seasonId: 12345, episodeId: 67890, timeMs: 0 } }
  };
  const bgmZeroBas = compileClipToBas(makeButtonClip("c_bgm0", bangumiZeroTime.id), bangumiZeroTime);
  assert.doesNotMatch(bgmZeroBas, /\btime\s*=/);
});

test("button target: parseStartTimeInput supports compound duration strings like 1m30s", () => {
  assert.equal(parseStartTimeInput("30s"), 30000);
  assert.equal(parseStartTimeInput("1m30s"), 90000);
  assert.equal(parseStartTimeInput("2m"), 120000);
  assert.equal(parseStartTimeInput("1h2m3s500ms"), 3723500);
  assert.equal(parseStartTimeInput("00:30.000"), 30000);
});

test("projectSchema validates button seek/av/bangumi targets and rejects malformed targets", () => {
  const buildProject = (target: unknown) => ({
    version: PROJECT_VERSION,
    id: "proj_btn_target",
    name: "Button Targets",
    assets: [
      {
        id: "btn_1",
        type: "button",
        binId: null,
        danmu: {
          id: "btn_1",
          type: "button",
          text: "Go",
          target
        }
      }
    ],
    bins: [],
    tracks: []
  });

  for (const validTarget of [
    undefined,
    { seek: { timeMs: 0 } },
    { seek: { timeMs: 30000 } },
    { av: { av: 0 } },
    { av: { av: 1714157 } },
    { av: { bvid: "BV1xx411c7mD" } },
    { av: { bvid: "BV1xx411c7mD", page: 2, timeMs: 90000 } },
    { av: { av: 0, bvid: "BV1xx411c7mD" } },
    { av: { av: 1714157, bvid: "BV1xx411c7mD", page: 2, timeMs: 5000 } },
    { bangumi: { seasonId: 123, episodeId: 456, timeMs: 1000 } }
  ]) {
    const normalized = normalizeProjectData(buildProject(validTarget));
    assert.equal(normalized.version, PROJECT_VERSION);
  }

  for (const invalidTarget of [
    { seek: { timeMs: -100 } },
    { seek: {} },
    { av: {} },
    { av: { page: 1 } },
    { av: { bvid: "BV1short" } },
    { av: { bvid: "BV1xx411c7mD99" } },
    { av: { bvid: "bv1xx411c7mD" } },
    { av: { bvid: 'BV1"x411c7mD' } },
    { av: { bvid: "BV1 xx411c7mD" } },
    { av: { bvid: "BV1xx411c7m/" } },
    { av: { av: -1 } },
    { bangumi: { episodeId: 1 } },
    { unknown: { foo: 1 } },
    { seek: { timeMs: 1000 }, av: { av: 1 } },
    "seek"
  ]) {
    assert.throws(
      () => normalizeProjectData(buildProject(invalidTarget)),
      (err: unknown) => err instanceof AppError && err.code === "INVALID_PROJECT_SCHEMA",
      `Expected INVALID_PROJECT_SCHEMA for target ${JSON.stringify(invalidTarget)}`
    );
  }
});

test("button target: bvid-only compiles with page=1 so real bas.js keeps objType=av, and ignores legacy av=0", () => {
  for (const target of [
    { av: { bvid: "BV1xx411c7mD" } },
    { av: { av: 0, bvid: "BV1xx411c7mD" } }
  ]) {
    const button = {
      id: "btn_bv_only",
      type: "button",
      text: "BV",
      target
    } as unknown as ButtonDanmu;

    const bas = compileClipToBas(makeButtonClip("c_bv_only", button.id), button);
    assert.match(bas, /target = av \{[\s\S]*bvid = BV1xx411c7mD[\s\S]*\}/);
    assert.match(bas, /\bpage = 1\b/);
    assert.doesNotMatch(bas, /\bav = 0\b/);

    const parsed = parseBas(bas);
    assert.equal(parsed.defs[0]!.attrs.target?.objType, "av");
    assert.equal(parsed.defs[0]!.attrs.target?.bvid, "BV1xx411c7mD");
    assert.equal(parsed.defs[0]!.attrs.target?.page, 1);
  }
});

test("button target: raw BAS bvid without page (quoted & unquoted) imports as av instead of seek, and bvid+av preserves both", () => {
  for (const rawExpr of ["BV1xx411c7mD", '"BV1xx411c7mD"']) {
    const rawBas = `
def button b_bv {
  text = "BV"
  target = av {
    bvid = ${rawExpr}
  }
}
`;
    const parsed = parseBas(rawBas);
    // 真实 bas.js 漏判缺 page 的 bvid 为 seek。
    assert.equal(parsed.defs[0]!.attrs.target?.objType, "seek");
    const imported = convertParsedBas(parsed);
    assert.deepEqual(imported.warnings, []);
    assert.deepEqual((imported.objects[0]!.resource as ButtonDanmu).target, {
      av: { bvid: "BV1xx411c7mD" }
    });
  }

  const bothBas = `
def button b_both {
  text = "Both"
  target = av {
    bvid = BV1xx411c7mD
    av = 1714157
    page = 2
    time = 90s
  }
}
`;
  const bothImported = convertParsedBas(parseBas(bothBas));
  assert.deepEqual(bothImported.warnings, []);
  assert.deepEqual((bothImported.objects[0]!.resource as ButtonDanmu).target, {
    av: { bvid: "BV1xx411c7mD", av: 1714157, page: 2, timeMs: 90000 }
  });

  // 同时含有效 bvid 与 av 时，默认 page=1 仍可省略；不破坏既有约束。
  const bothDefaultPage = {
    id: "btn_both_min",
    type: "button",
    text: "Both",
    target: { av: { bvid: "BV1xx411c7mD", av: 1714157, page: 1 } }
  } as unknown as ButtonDanmu;
  const bothMinBas = compileClipToBas(makeButtonClip("c_both_min", bothDefaultPage.id), bothDefaultPage);
  assert.match(bothMinBas, /\bbvid = BV1xx411c7mD\b/);
  assert.match(bothMinBas, /\bav = 1714157\b/);
  assert.doesNotMatch(bothMinBas, /\bpage\s*=/);
  assert.equal(parseBas(bothMinBas).defs[0]!.attrs.target?.objType, "av");

  // 非法 bvid 即使缺少 page 也不得静默退化为 seek，且 page=0 不会泄漏进模型。
  const badBvidImported = convertParsedBas(parseBas(`def button b_bad { target = av { bvid = "bad id" } }`));
  assert.equal(badBvidImported.objects[0]!.resource.type === "button" && badBvidImported.objects[0]!.resource.target, undefined);
  assert.equal(badBvidImported.warnings[0]?.code, "unsupportedTarget");

  const zeroPageImported = convertParsedBas(parseBas(`def button b_p0 { target = av { bvid = BV1xx411c7mD\n page = 0 } }`));
  assert.deepEqual(zeroPageImported.warnings, []);
  assert.deepEqual((zeroPageImported.objects[0]!.resource as ButtonDanmu).target, {
    av: { bvid: "BV1xx411c7mD" }
  });
});

test("button target: bvid with page and time round-trips cleanly and compiler rejects invalid bvid / omits zero ids", () => {
  const bvidFull = {
    id: "btn_bv_full",
    type: "button",
    text: "BV P2",
    target: { av: { bvid: "BV1xx411c7mD", page: 2, timeMs: 90000 } }
  } as unknown as ButtonDanmu;
  const bvidFullBas = compileClipToBas(makeButtonClip("c_bv_full", bvidFull.id), bvidFull);
  const bvidImported = convertParsedBas(parseBas(bvidFullBas));
  assert.deepEqual(bvidImported.warnings, []);
  assert.deepEqual((bvidImported.objects[0]!.resource as ButtonDanmu).target, {
    av: { bvid: "BV1xx411c7mD", page: 2, timeMs: 90000 }
  });

  // 省略会触发 bas.js 对象泄漏 ([object Object]) 的 0 值 ID。
  for (const target of [
    { av: { av: 0 } },
    { av: { av: 0, page: 2 } },
    { bangumi: { seasonId: 0 } },
    { bangumi: { seasonId: 0, episodeId: 12 } }
  ]) {
    const button = { id: "btn_z", type: "button", text: "Z", target } as unknown as ButtonDanmu;
    const bas = compileClipToBas(makeButtonClip("c_z", button.id), button);
    assert.doesNotMatch(bas, /\btarget\s*=/);
    assert.equal(parseBas(bas).defs[0]!.attrs.target, undefined);
  }

  const bgmZeroEp = {
    id: "btn_bgm_ep0",
    type: "button",
    text: "B",
    target: { bangumi: { seasonId: 123, episodeId: 0 } }
  } as unknown as ButtonDanmu;
  const bgmZeroEpBas = compileClipToBas(makeButtonClip("c_bgm_ep0", bgmZeroEp.id), bgmZeroEp);
  assert.match(bgmZeroEpBas, /\bseasonId = 123\b/);
  assert.doesNotMatch(bgmZeroEpBas, /\bepisodeId\s*=/);

  const injected = {
    id: "btn_bad_bv",
    type: "button",
    text: "Bad",
    target: { av: { bvid: "BV1 xx411c7mD" } }
  } as unknown as ButtonDanmu;
  assert.throws(() => compileClipToBas(makeButtonClip("c_bad_bv", injected.id), injected), /bvid/i);
});

test("button target helpers: prefer bvid for display, replace old id cleanly while preserving page/time, and guard seek", () => {
  assert.equal(formatVideoTargetId({ bvid: "BV1xx411c7mD", av: 1714157, page: 2 }), "BV1xx411c7mD");
  assert.equal(formatVideoTargetId({ av: 0, bvid: "BV1xx411c7mD" }), "BV1xx411c7mD");
  assert.equal(formatVideoTargetId({ av: 1714157 }), "1714157");
  assert.equal(formatVideoTargetId({ av: 0 }), "");

  assert.deepEqual(parseVideoTargetId(" BV1xx411c7mD "), { bvid: "BV1xx411c7mD" });
  assert.deepEqual(parseVideoTargetId("av1714157"), { av: 1714157 });
  assert.deepEqual(parseVideoTargetId("AV1714157"), { av: 1714157 });
  assert.deepEqual(parseVideoTargetId("1714157"), { av: 1714157 });
  assert.equal(parseVideoTargetId("bv1xx411c7mD"), null);
  assert.equal(parseVideoTargetId("BV1short"), null);
  assert.equal(parseVideoTargetId("not-an-id"), null);

  // 导入同时含 BV 与 AV 后改填新 AV：清除旧 BV，保留分 P 与时间。
  assert.deepEqual(
    replaceVideoTargetId({ bvid: "BV1xx411c7mD", av: 1714157, page: 2, timeMs: 90000 }, { av: 223344 }),
    { av: 223344, page: 2, timeMs: 90000 }
  );
  // 改填 BV：清除旧 AV，保留分 P 与时间。
  assert.deepEqual(
    replaceVideoTargetId({ av: 1714157, page: 3, timeMs: 12000 }, { bvid: "BV1i7411M7N9" }),
    { bvid: "BV1i7411M7N9", page: 3, timeMs: 12000 }
  );

  // 预览点击守卫：排除 bas.js 误判为 seek 的 bvid/av/bangumi 目标。
  assert.equal(isSafeSeekParsedTarget({ objType: "seek", time: 5000 }), true);
  assert.equal(isSafeSeekParsedTarget(parseBas("def button b { target = av { bvid = BV1xx411c7mD } }").defs[0]!.attrs.target), false);
  assert.equal(isSafeSeekParsedTarget({ objType: "seek", av: 1 }), false);
  assert.equal(isSafeSeekParsedTarget({ objType: "seek", seasonId: 1 }), false);
  assert.equal(isSafeSeekParsedTarget({ objType: "av", bvid: "BV1xx411c7mD", page: 1 }), false);
});
