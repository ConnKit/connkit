import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { FakeClock } from "@connkit/core/testing";
import type { WebSocket } from "ws";
import { Outbox, QueueBudget } from "../src/outbox.ts";

/** Holds every write until told otherwise. */
class HeldSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly writes: (() => void)[] = [];
  terminated = false;
  send(_text: string, done: () => void) {
    this.writes.push(done);
  }
  ping(_data: unknown, _mask: boolean, done: () => void) {
    this.writes.push(done);
  }
  pong = this.ping;
  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
}

function setup(limits: Partial<QueueBudget["limits"]> = {}) {
  const clock = new FakeClock();
  const budget = new QueueBudget({ socketBytes: 100, totalBytes: 150, ageMs: 1_000, ...limits });
  const open = () => {
    const socket = new HeldSocket();
    return { socket, outbox: new Outbox(socket as unknown as WebSocket, budget, clock) };
  };
  return { clock, budget, open };
}

test("slow sockets share one budget, and closing one returns exactly its part", () => {
  const { budget, open } = setup();
  const [a, b, c] = [open(), open(), open()];
  a.outbox.send("x".repeat(80));
  b.outbox.send("x".repeat(70));
  assert.equal(budget.used, 150);
  c.outbox.send("x"); // Within its own limit, but nothing is left overall.
  assert.deepEqual([a, b, c].map(({ socket }) => socket.terminated), [false, false, true]);

  a.socket.emit("close");
  assert.equal(budget.used, 70);
  for (const done of a.socket.writes) done(); // Late callbacks after the close.
  assert.equal(budget.used, 70);
  b.socket.writes[0]!();
  assert.equal(budget.used, 0);
});

test("one socket is cut off at its own limit, counted in bytes", () => {
  const { budget, open } = setup();
  const { socket, outbox } = open();
  outbox.send("é".repeat(50));
  assert.deepEqual([budget.used, socket.terminated], [100, false]);
  outbox.send("x");
  assert.equal(socket.terminated, true);
});

test("age is measured from the oldest write still waiting", () => {
  const { clock, open } = setup();
  const { socket, outbox } = open();
  outbox.send("a");
  clock.advance(900);
  outbox.send("b");
  socket.writes[0]!();
  clock.advance(1_000);
  outbox.sweep();
  assert.equal(socket.terminated, false);
  clock.advance(1);
  outbox.sweep();
  assert.equal(socket.terminated, true);
});

test("pings and pongs count toward the limits", () => {
  const { budget, clock, open } = setup();
  const [quiet, chatty] = [open(), open()];
  quiet.outbox.ping("1");
  assert.equal(budget.used, 3);
  clock.advance(1_001);
  quiet.outbox.sweep();
  quiet.outbox.sweep(); // Counted once, however long it takes to close.
  assert.equal(quiet.socket.terminated, true);
  for (let i = 0; i < 10; i++) chatty.outbox.pong(Buffer.alloc(20));
  assert.equal(chatty.socket.terminated, true);
  assert.deepEqual(budget.dropped, { size: 1, age: 1, total: 0 });
});
