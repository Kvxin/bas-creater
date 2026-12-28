import assert from "node:assert/strict";
import test from "node:test";
import { clearLocalFontCache, loadLocalFonts } from "../src/utils/localFonts";

const setWindow = (queryLocalFonts?: () => Promise<readonly { family: string }[]>): void => {
  if (queryLocalFonts) {
    Object.assign(globalThis, { window: { queryLocalFonts } });
  } else {
    Object.assign(globalThis, { window: {} });
  }
};

test("local font loading distinguishes unsupported access from a successful empty result", async () => {
  clearLocalFontCache();
  setWindow();
  assert.deepEqual(await loadLocalFonts(), { fonts: [], status: "unsupported" });

  clearLocalFontCache();
  setWindow(async () => []);
  assert.deepEqual(await loadLocalFonts(), { fonts: [], status: "loaded" });
});

test("local font loading preserves permission denial and unexpected API failures", async () => {
  clearLocalFontCache();
  setWindow(async () => {
    throw new DOMException("blocked", "NotAllowedError");
  });
  assert.deepEqual(await loadLocalFonts(), { fonts: [], status: "permission-denied" });

  clearLocalFontCache();
  setWindow(async () => {
    throw new Error("font service failed");
  });
  assert.deepEqual(await loadLocalFonts(), { fonts: [], status: "error" });
});

test("local font loading deduplicates and caches successfully queried families", async () => {
  clearLocalFontCache();
  let calls = 0;
  setWindow(async () => {
    calls += 1;
    return [{ family: "  Noto Sans  " }, { family: "Noto Sans" }, { family: "SimHei" }];
  });

  assert.deepEqual(await loadLocalFonts(), {
    fonts: [{ family: "Noto Sans" }, { family: "SimHei" }],
    status: "loaded"
  });
  assert.deepEqual(await loadLocalFonts(), {
    fonts: [{ family: "Noto Sans" }, { family: "SimHei" }],
    status: "loaded"
  });
  assert.equal(calls, 1);
});
