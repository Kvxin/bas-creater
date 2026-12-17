import test from "node:test";
import assert from "node:assert/strict";
import type { ButtonDanmu } from "../src/types/danmu";
import type { TimelineResourceClip } from "../src/types/timeline";
import { convertParsedBas, parseStartTimeInput } from "../src/core/basImport";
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
    { av: { av: 1714157 } },
    { av: { av: 1714157, page: 2, timeMs: 5000 } },
    { bangumi: { seasonId: 123, episodeId: 456, timeMs: 1000 } }
  ]) {
    const normalized = normalizeProjectData(buildProject(validTarget));
    assert.equal(normalized.version, PROJECT_VERSION);
  }

  for (const invalidTarget of [
    { seek: { timeMs: -100 } },
    { seek: {} },
    { av: { page: 1 } },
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
