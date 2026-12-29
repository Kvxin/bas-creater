import assert from "node:assert/strict";
import test from "node:test";
import { ANCHOR_GRID_PRESETS, computeAnchorPositionDeltaPercent, snapAnchorToGrid } from "../src/core/canvasAnchor";

test("#147 corner and center positions stay within 0.01px in canvas and parent planes", () => {
  const size = { width: 183.125, height: 43.75 };
  for (const reference of [{ width: 1920, height: 1080 }, { width: 225.429, height: 36 }]) {
    for (const rotateZ of [0, 45, 90, -30]) {
      for (const scale of [0.5, 1, 2]) {
        const from = { anchorX: 0.17, anchorY: 0.62 };
        for (const to of ANCHOR_GRID_PRESETS) {
          const delta = computeAnchorPositionDeltaPercent({ from, to, size, scale, rotateZ, reference })!;
          for (const point of ANCHOR_GRID_PRESETS) {
            const project = (anchor: typeof from) => {
              const x = size.width * (point.anchorX - anchor.anchorX);
              const y = size.height * (point.anchorY - anchor.anchorY);
              const length = Math.hypot(x, y) * scale;
              const angle = Math.atan2(y, x) + rotateZ * Math.PI / 180;
              return { x: length * Math.cos(angle), y: length * Math.sin(angle) };
            };
            const before = project(from);
            const after = project(to);
            assert.ok(Math.hypot(
              after.x + delta.x * reference.width / 100 - before.x,
              after.y + delta.y * reference.height / 100 - before.y
            ) < 0.01);
          }
        }
      }
    }
  }
});

test("#147 grid snaps to nearest point within a circular 8 screen-pixel threshold, Shift bypasses it", () => {
  assert.equal(new Set(ANCHOR_GRID_PRESETS.map(p => JSON.stringify(p))).size, 9);
  const size = { elementWidthPx: 128, elementHeightPx: 64, scale: 2, viewportScale: 0.5 };
  for (const [snappedIndex, preset] of ANCHOR_GRID_PRESETS.entries()) {
    const point = { anchorX: preset.anchorX + (preset.anchorX === 1 ? -1 : 1) / 16, anchorY: preset.anchorY };
    assert.deepEqual(snapAnchorToGrid({ ...size, ...point }), { ...preset, snappedIndex });
    assert.deepEqual(snapAnchorToGrid({ ...size, ...point, disableSnap: true }), { ...point, snappedIndex: -1 });
    assert.equal(snapAnchorToGrid({ ...size, ...point, viewportScale: 0.51 }).snappedIndex, -1);
    assert.equal(snapAnchorToGrid({ ...size, ...point, anchorY: point.anchorY + 0.01 }).snappedIndex, -1);
  }
  assert.equal(snapAnchorToGrid({ ...size, anchorX: 0.47, anchorY: 0.35, scale: 0.1 }).snappedIndex, 4);
});
