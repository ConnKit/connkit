import assert from "node:assert/strict";
import { test } from "node:test";
import { Emitter } from "../src/emitter.ts";

test("unsubscribing is idempotent and only affects its own subscription", () => {
  const emitter = new Emitter();
  const calls: string[] = [];
  const same = () => void calls.push("same");
  const first = emitter.on("x", same);
  emitter.on("x", same);
  first();
  first();
  emitter.emit("x");
  assert.deepEqual(calls, ["same"]);
});

test("changes made during a dispatch are predictable", () => {
  const emitter = new Emitter();
  const calls: string[] = [];
  emitter.on("x", () => {
    calls.push("a");
    stopB();
    emitter.on("x", () => void calls.push("late"));
  });
  const stopB = emitter.on("x", () => void calls.push("b"));
  emitter.on("x", () => void calls.push("c"));
  emitter.emit("x");
  assert.deepEqual(calls, ["a", "c"]);
});

test("clear during a dispatch stops the remaining listeners", () => {
  const emitter = new Emitter();
  const calls: string[] = [];
  emitter.on("x", () => { calls.push("a"); emitter.clear(); });
  emitter.on("x", () => void calls.push("b"));
  emitter.emit("x");
  assert.deepEqual(calls, ["a"]);
});

test("a throwing listener does not stop the others", (t) => {
  const reported: (() => void)[] = [];
  t.mock.method(globalThis, "queueMicrotask", (task: () => void) => void reported.push(task));
  const emitter = new Emitter();
  let reached = false;
  emitter.on("x", () => { throw new Error("boom"); });
  emitter.on("x", () => void (reached = true));
  emitter.emit("x");
  assert.equal(reached, true);
  assert.throws(reported[0]!, /boom/);
});
