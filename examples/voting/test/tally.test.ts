import assert from "node:assert/strict";
import { test } from "node:test";
import { Tally } from "../src/tally.ts";

test("each player has one vote, and only for this question", () => {
  const tally = new Tally({ id: 7, title: "?", choices: ["a", "b", "c"] });
  assert.equal(tally.cast("p1", 7, 1), 1);
  assert.equal(tally.cast("p1", 7, 2), 1);
  assert.equal(tally.cast("p2", 6, 0), undefined);
  for (const choice of [-1, 3, 0.5]) assert.equal(tally.cast("p2", 7, choice), undefined);
  assert.equal(tally.cast("p3", 7, 1), 1);
  tally.close();
  assert.equal(tally.cast("p2", 7, 0), undefined);
  assert.equal(tally.cast("p1", 7, 0), 1);
  assert.deepEqual(tally.counts, [0, 2, 0]);
});
