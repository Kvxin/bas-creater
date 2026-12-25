import test from "node:test";
import assert from "node:assert/strict";
import {
  ANIMATABLE_KEYS,
  ANIMATABLE_KEYS_BY_TYPE,
  COLOR_PROPERTY_KEYS,
  DANMU_PROPERTY_BY_KEY,
  DANMU_PROPERTY_CHANNEL_MAP,
  DANMU_PROPERTY_LIST,
  DEFINITION_FIELDS_BY_TYPE,
  IDENTITY_FIELD_BY_TYPE,
  IMPORTABLE_FIELDS_BY_TYPE,
  INSTANT_PROPERTY_KEYS,
  NUMERIC_INTERPOLATION_KEYS,
  PERCENTAGE_PROPERTY_KEYS,
  toBasPropertyKey,
  toEditorPropertyKey
} from "../src/core/danmuProperties";
import { isDanmuFieldBasDefault } from "../src/core/danmuDefaults";
import { getBaseKeyframeProperties } from "../src/core/keyframes";

test("danmu property registry has unique keys and reversible BAS aliases", () => {
  assert.equal(DANMU_PROPERTY_BY_KEY.size, DANMU_PROPERTY_LIST.length);

  for (const spec of DANMU_PROPERTY_LIST) {
    const basKey = toBasPropertyKey(spec.key);
    assert.equal(toEditorPropertyKey(basKey), spec.key);
  }

  assert.equal(toBasPropertyKey("opacity"), "alpha");
  assert.equal(toEditorPropertyKey("alpha"), "opacity");
  assert.equal(toBasPropertyKey("parentId"), "parent");
  assert.equal(toEditorPropertyKey("parent"), "parentId");
  assert.equal(toBasPropertyKey("durationMs"), "duration");
  assert.equal(toEditorPropertyKey("duration"), "durationMs");
});

test("all per-type definition, importable, and animatable fields are registered", () => {
  for (const type of ["text", "button", "path"] as const) {
    assert.ok(DANMU_PROPERTY_BY_KEY.has(IDENTITY_FIELD_BY_TYPE[type]));

    for (const key of DEFINITION_FIELDS_BY_TYPE[type]) {
      assert.ok(DANMU_PROPERTY_BY_KEY.has(key), `Unregistered definition field ${type}.${key}`);
    }

    for (const key of IMPORTABLE_FIELDS_BY_TYPE[type]) {
      assert.ok(DANMU_PROPERTY_BY_KEY.has(key), `Unregistered importable field ${type}.${key}`);
      assert.notEqual(key, "parentId");
    }

    for (const key of ANIMATABLE_KEYS_BY_TYPE[type]) {
      assert.ok(ANIMATABLE_KEYS.includes(key));
      assert.ok(
        IMPORTABLE_FIELDS_BY_TYPE[type].includes(key),
        `Animatable key ${type}.${key} should be importable on ${type}`
      );
    }
  }
});

test("derived property sets match expected BAS semantics", () => {
  const expectedAnimatable = DANMU_PROPERTY_LIST.filter(
    (spec) => "animatableOn" in spec && spec.animatableOn.length > 0
  ).map((spec) => spec.key);
  assert.deepEqual(ANIMATABLE_KEYS, expectedAnimatable);
  assert.deepEqual([...PERCENTAGE_PROPERTY_KEYS], ["x", "y", "fontSize", "width", "height"]);
  assert.deepEqual([...COLOR_PROPERTY_KEYS], ["color", "strokeColor", "textColor", "fillColor", "borderColor"]);
  assert.deepEqual([...INSTANT_PROPERTY_KEYS], ["content", "text", "fontSize"]);
  assert.deepEqual([...NUMERIC_INTERPOLATION_KEYS], ["x", "y", "scale", "rotateX", "rotateY", "rotateZ", "opacity"]);
});

test("button and path definitions exclude unsupported BAS rotation fields (Issue #31)", () => {
  for (const type of ["button", "path"] as const) {
    for (const rotKey of ["rotateX", "rotateY", "rotateZ"] as const) {
      assert.equal(
        DEFINITION_FIELDS_BY_TYPE[type].includes(rotKey),
        false,
        `${type} DEFINITION_FIELDS_BY_TYPE must not include ${rotKey}`
      );
      assert.equal(
        IMPORTABLE_FIELDS_BY_TYPE[type].includes(rotKey),
        false,
        `${type} IMPORTABLE_FIELDS_BY_TYPE must not include ${rotKey}`
      );
    }
  }
  for (const rotKey of ["rotateX", "rotateY", "rotateZ"] as const) {
    assert.equal(DEFINITION_FIELDS_BY_TYPE.text.includes(rotKey), true);
  }
});

test("color hex input helpers parse #RGB/#RRGGBB/0xRRGGBB/decimal, format uppercase #RRGGBB, and reject invalid input (Issue #38)", async () => {
  const {
    formatColorHexInput,
    handleColorInputChange,
    parseColorHexInput,
    toHtmlColor
  } = await import("../src/components/editor/properties/propertyInputHelpers");

  assert.equal(parseColorHexInput("#000000"), 0);
  assert.equal(parseColorHexInput("#fff"), 0xffffff);
  assert.equal(parseColorHexInput("#0a5"), 0x00aa55);
  assert.equal(parseColorHexInput("0x00a1d6"), 0x00a1d6);
  assert.equal(parseColorHexInput("0X0"), 0);
  assert.equal(parseColorHexInput("16777215"), 0xffffff);
  assert.equal(parseColorHexInput(16777215), 0xffffff);
  assert.equal(parseColorHexInput(0), 0);

  for (const invalid of ["", "   ", "#12", "#1234", "#1234567", "#gggggg", "0x1000000", "-1", "16777216", "12.5", "xyz"]) {
    assert.equal(parseColorHexInput(invalid), null, `expected "${invalid}" to be rejected`);
  }

  assert.equal(formatColorHexInput(16777215), "#FFFFFF");
  assert.equal(formatColorHexInput(0), "#000000");
  assert.equal(formatColorHexInput("0x00a1d6"), "#00A1D6");
  assert.equal(formatColorHexInput("#0a5"), "#00AA55");
  assert.equal(formatColorHexInput(undefined), "");

  assert.equal(toHtmlColor(16777215), "#ffffff");
  assert.equal(toHtmlColor("#0a5"), "#00aa55");
  assert.equal(toHtmlColor("0x00a1d6"), "#00a1d6");
  assert.equal(toHtmlColor("bad"), "#000000");

  // handleColorInputChange normalizes valid values and reverts invalid input
  const committed: number[] = [];
  const validInput = { value: "0x00a1d6", dataset: { originalValue: "#FFFFFF" } as Record<string, string> };
  handleColorInputChange({ target: validInput } as unknown as Event, (v) => committed.push(v));
  assert.deepEqual(committed, [0x00a1d6]);
  assert.equal(validInput.value, "#00A1D6");

  const invalidInput = { value: "not-a-color", dataset: { originalValue: "#00A1D6" } as Record<string, string> };
  handleColorInputChange({ target: invalidInput } as unknown as Event, (v) => committed.push(v));
  assert.deepEqual(committed, [0x00a1d6]);
  assert.equal(invalidInput.value, "#00A1D6");
});

test("Issue #86: button and path support opacity keyframes, CSS default=1 omission, and base keyframe fallback", () => {
  for (const type of ["text", "button", "path"] as const) {
    assert.ok(ANIMATABLE_KEYS_BY_TYPE[type].includes("opacity"), `${type} must allow opacity keyframes`);
  }
  assert.equal(DANMU_PROPERTY_CHANNEL_MAP.opacity, "opacity");

  const bareButton = { id: "b1", type: "button" as const, text: "Go" };
  const barePath = { id: "p1", type: "path" as const, d: "M0 0 H10 V10 Z" };
  for (const resource of [bareButton, barePath]) {
    assert.equal(isDanmuFieldBasDefault(resource, "opacity", 1), true);
    assert.equal(isDanmuFieldBasDefault(resource, "opacity", "1"), true);
    assert.equal(isDanmuFieldBasDefault(resource, "opacity", 0.5), false);
    assert.equal(isDanmuFieldBasDefault(resource, "opacity", 0), false);
    assert.equal(getBaseKeyframeProperties(resource).opacity, 1);
  }
});
