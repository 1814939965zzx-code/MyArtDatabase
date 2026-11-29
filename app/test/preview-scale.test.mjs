import assert from "node:assert/strict";
import test from "node:test";
import { clampPreviewScale, parsePreviewScale, PREVIEW_SCALE_DEFAULT, PREVIEW_SCALE_MAX, PREVIEW_SCALE_MIN } from "../src/previewScale.ts";

test("image scale defaults to 100% and no longer follows viewport breakpoints", () => {
  assert.equal(PREVIEW_SCALE_DEFAULT, 1);
  assert.equal(parsePreviewScale(null, null, null), 1);
  assert.equal(parsePreviewScale(null, JSON.stringify({ mode: "auto", value: 1 }), null), 1);
  assert.deepEqual(parsePreviewScale(null, JSON.stringify({ mode: "auto", value: 1 }), "0.7"), 1);
});

test("manual scale is kept from v3, v2 and v1 while invalid values fall back to 100%", () => {
  assert.equal(parsePreviewScale("1.35", null, null), 1.35);
  assert.equal(parsePreviewScale("0.7", JSON.stringify({ mode: "manual", value: 1.5 }), "1.2"), 0.7);
  assert.equal(parsePreviewScale("bad", JSON.stringify({ mode: "manual", value: 1.35 }), "0.7"), 1.35);
  assert.equal(parsePreviewScale("bad", null, "0.7"), 0.7);
  assert.equal(parsePreviewScale("bad", null, "1"), 1);
  assert.equal(parsePreviewScale("bad", null, "5"), 1);
  assert.equal(parsePreviewScale("bad", JSON.stringify({ mode: "manual", value: 5 }), null), 1);
  assert.equal(parsePreviewScale("bad", "not-json", null), 1);
});

test("scale stays inside the documented 50%–200% range", () => {
  for (const value of [0, 0.2, 0.5, 1, 2, 5]) {
    const clamped = clampPreviewScale(value);
    assert.ok(clamped >= PREVIEW_SCALE_MIN && clamped <= PREVIEW_SCALE_MAX);
  }
  assert.equal(clampPreviewScale(0.2), PREVIEW_SCALE_MIN);
  assert.equal(clampPreviewScale(5), PREVIEW_SCALE_MAX);
});
