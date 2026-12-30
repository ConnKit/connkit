import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeClock, SequentialIds } from "../src/shared/fakes.ts";
import { connect, discover, enter, resume } from "../src/tools/plain.ts";
import { startWsRelay } from "../src/ws/relay.ts";
import { conformance, eventually } from "./conformance.ts";

conformance("ws", (options) => startWsRelay(options));

async function relayWithClock() {
  const clock = new FakeClock();
  const relay = await startWsRelay({ clock, ids: new SequentialIds() });
  return { clock, relay, origin: `http://127.0.0.1:${relay.port}` };
}

test("every lifecycle deadline follows the injected clock and leaves no timers", async () => {
  const { clock, relay, origin } = await relayWithClock();
  const unused = await discover(origin, "/v1/apps/buzzer/rooms");
  clock.advance(30_000);
  await assert.rejects(discover(origin, "/v1/apps/buzzer/joins", { code: unused.code }), /NOT_FOUND/);

  const host = await enter("ws", origin);
  const player = await enter("ws", origin, host.found.code);
  player.client.terminate();
  // The player's heartbeat gives way to its grace timer. The host heartbeat remains.
  await eventually(() => relay.connections() === 1);
  assert.equal(clock.pending, 2);
  for (let i = 0; i < 9; i++) {
    clock.advance(10_000);
    await host.client.drain(); // Lets the ws pong arrive between heartbeats.
  }
  await assert.rejects(resume("ws", origin, host.found.sessionId, player.welcome.resume as string), /INVALID_CREDENTIAL/);

  host.client.terminate();
  await eventually(() => relay.connections() === 0);
  clock.advance(15 * 60_000);
  await assert.rejects(resume("ws", origin, host.found.sessionId, host.welcome.resume as string), /EXPIRED/);
  assert.equal(clock.pending, 0);
  await relay.close();
});

test("a silent socket is terminated after three missed heartbeats", async () => {
  const { clock, relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  // Nothing yields to the event loop, so no pong can be processed.
  clock.advance(40_000);
  await host.client.waitClosed();
  await relay.close();
});

test("text that is not a frame is rejected without closing a bound socket", async () => {
  const { relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  await host.client.drain();
  for (const bad of ["{", "[]", "null", '"x"', '{"v":1}', '{"v":1,"op":"send","event":"","data":1}']) host.client.raw(bad);
  host.client.raw(Buffer.from('{"v":1,"op":"ping","t1":0}')); // Binary, even when it holds JSON.
  // null and arrays are not envelopes. A frame without a version is an unsupported version.
  assert.deepEqual((await host.client.drain()).map((frame) => frame.code), Array(7).fill("MALFORMED"));
  await relay.close();
});

test("a second hello and a first frame that is not hello are refused", async () => {
  const { relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  await host.client.drain();
  host.client.send({ v: 1, op: "hello", ticket: "ticket-1" });
  assert.deepEqual((await host.client.drain()).map((frame) => frame.code), ["FORBIDDEN"]);

  const { WebSocket } = await import("ws");
  const raw = new WebSocket(`ws://127.0.0.1:${relay.port}/relay`);
  const received: string[] = [];
  raw.on("message", (data) => received.push(data.toString()));
  raw.on("open", () => raw.send('{"v":1,"op":"ping","t1":1}'));
  const code = await new Promise((resolve) => raw.on("close", resolve));
  assert.equal(code, 4000);
  assert.match(received.join(), /FORBIDDEN/);
  await relay.close();
});

test("a lost welcome does not lose the seat", async () => {
  const { relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  const player = await enter("ws", origin, host.found.code);
  const secret = player.welcome.resume as string;
  for (let i = 0; i < 3; i++) {
    const lost = await resume("ws", origin, host.found.sessionId, secret);
    await lost.welcome(); // Received here, but this client never acts on it.
    lost.terminate();
  }
  const back = await resume("ws", origin, host.found.sessionId, secret);
  assert.equal((await back.welcome()).id, player.welcome.id);
  await back.drain();
  await assert.rejects(resume("ws", origin, host.found.sessionId, secret), /INVALID_CREDENTIAL/);
  await relay.close();
});

test("codes are scoped to an application", async () => {
  const { relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  await assert.rejects(discover(origin, "/v1/apps/quiz/joins", { code: host.found.code }), /NOT_FOUND/);
  const stray = connect("ws", { ...host.found, ticket: "ticket-1" });
  await stray.waitClosed();
  await relay.close();
});

test("an unused resume ticket dies when a newer socket binds or the seat expires", async () => {
  const { clock, relay, origin } = await relayWithClock();
  const host = await enter("ws", origin);
  const player = await enter("ws", origin, host.found.code);
  const path = `/v1/sessions/${host.found.sessionId}/resume`;
  const unused = await discover(origin, path, { credential: player.welcome.resume });
  const current = await resume("ws", origin, host.found.sessionId, player.welcome.resume as string);
  const { resume: secret } = await current.welcome();
  await current.drain();
  await connect("ws", unused).waitClosed();
  await current.drain(); // Still bound.

  current.terminate();
  await eventually(() => relay.connections() === 1);
  for (let i = 0; i < 8; i++) {
    clock.advance(10_000);
    await host.client.drain();
  }
  const late = await discover(origin, path, { credential: secret });
  clock.advance(10_000); // Grace ends while the ticket has 20 s left.
  await connect("ws", late).waitClosed();
  await relay.close();
});
