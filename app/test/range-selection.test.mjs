import assert from "node:assert/strict";
import test from "node:test";
import { rangeBetweenIds } from "../src/rangeSelection.ts";

test("rangeBetweenIds returns an inclusive range in either direction", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(rangeBetweenIds(ids, "a", "c"), ["a", "b", "c"]);
  assert.deepEqual(rangeBetweenIds(ids, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeBetweenIds(ids, "b", "b"), ["b"]);
});

test("rangeBetweenIds falls back when the anchor or target is not visible", () => {
  const ids = ["a", "b", "c"];
  assert.equal(rangeBetweenIds(ids, null, "b"), null);
  assert.equal(rangeBetweenIds(ids, "x", "b"), null);
  assert.equal(rangeBetweenIds(ids, "a", "x"), null);
});
