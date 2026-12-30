import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoom, HOST, step, type RoomEvent, type RoomState } from "../src/index.ts";

const freeze = (state: RoomState): RoomState => Object.freeze(state);
const run = (events: RoomEvent[], state = freeze(createRoom("s1", "c1", 2))) => {
  const log = [];
  for (const event of events) {
    const before = [...state.participants];
    const result = step(state, event);
    assert.deepEqual([...state.participants], before, "input state must not change");
    state = freeze(result.state);
    log.push(result);
  }
  return { state, log };
};

const bind = (member: string): RoomEvent => ({ type: "bind", member, resume: "r", at: 0 });
const events: RoomEvent[] = [
  bind(HOST), { type: "reserve" }, bind("p1"), { type: "reserve" }, { type: "reserve" },
  { type: "frame", member: "p1", at: 5, frame: { v: 1, op: "send", event: "buzz", data: 1 } },
  { type: "expire", member: "p2" }, { type: "lost", member: "p1" }, { type: "lost", member: HOST }, { type: "expire", member: "p1" },
  bind(HOST), { type: "expire", member: "p1" }, { type: "frame", member: HOST, at: 6, frame: { v: 1, op: "ready", requestId: "r" } },
  { type: "expire", member: "p1" }, { type: "expire", member: "p1" },
];

test("the same events always give the same states and effects", () => {
  assert.deepEqual(run(events), run(events));
});

test("a lifecycle walk produces the expected results", () => {
  const { state, log } = run(events);
  assert.deepEqual(log.map(({ reserved, error, effects }) => reserved ?? error ?? effects.length), [1, "p1", 2, "p2", "FULL", 1, 1, 1, 0, 0, 1, 0, 1, 2, 0]);
  assert.deepEqual([state.status, state.participants.size, state.joined, state.seq], ["active", 0, 2, 1]);
});

test("nobody can join before activation or act after the end", () => {
  const { log } = run([{ type: "reserve" }, { type: "expire", member: HOST }, bind(HOST), { type: "reserve" }, { type: "expire", member: HOST }]);
  assert.deepEqual(log.map(({ error }) => error), ["HOST_AWAY", undefined, "CLOSED", "CLOSED", "CLOSED"]);
  assert.deepEqual(log.flatMap(({ effects }) => effects), [{ type: "end", code: "EXPIRED" }]);
});
