import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "@connkit/protocol";
import { Relay, type Limits, type Result } from "../src/index.ts";
import { FakeClock, sequentialIds } from "../src/testing.ts";

type Allocated = { sessionId: string; code: string; ticket: string };
const ok = (result: Result<Allocated>): Allocated => {
  assert.ok(result.ok, JSON.stringify(result));
  return result;
};

function setup(options: { codes?: string[]; limits?: Partial<Limits> } = {}) {
  const clock = new FakeClock();
  const relay = new Relay({ clock, ids: sequentialIds(options.codes), ...(options.limits ? { limits: options.limits } : {}) });
  const dial = () => {
    const frames: any[] = [];
    let closed: [number, string] | undefined;
    const socket = relay.connect({ send: (text) => void frames.push(JSON.parse(text)), close: (...args) => void (closed ??= args) });
    return {
      socket: socket!, frames, get closed() { return closed; },
      say: (frame: object) => socket!.receive(JSON.stringify({ v: 1, ...frame })),
      /** Frames since the last call. */
      take: () => frames.splice(0),
    };
  };
  const enter = (ticket: string) => {
    const peer = dial();
    peer.say({ op: "hello", ticket });
    return peer;
  };
  const room = (players = 0, max?: number) => {
    const allocated = ok(relay.create("quiz", max));
    const host = enter(allocated.ticket);
    const joined = Array.from({ length: players }, () => enter(ok(relay.join("quiz", allocated.code)).ticket));
    for (const peer of [host, ...joined]) peer.take();
    return { ...allocated, host, players: joined };
  };
  return { clock, relay, dial, enter, room };
}

test("two creates that draw the same code get different rooms", () => {
  const { relay } = setup({ codes: ["SAME22", "SAME22", "OTHER2"] });
  const [a, b] = [ok(relay.create("quiz")), ok(relay.create("quiz"))];
  assert.deepEqual([a.code, b.code], ["SAME22", "OTHER2"]);
  assert.notEqual(a.sessionId, b.sessionId);
});

test("the same code can be live in two applications", () => {
  const { relay, enter } = setup({ codes: ["SAME22", "SAME22"] });
  const quiz = ok(relay.create("quiz"));
  const cards = ok(relay.create("cards"));
  assert.equal(quiz.code, cards.code);
  enter(quiz.ticket);
  enter(cards.ticket);
  assert.equal(ok(relay.join("cards", "same22")).sessionId, cards.sessionId);
  assert.deepEqual(relay.join("other", "SAME22"), { ok: false, code: "NOT_FOUND" });
});

test("a room nobody activates expires, its code is reused and its tickets stay dead", () => {
  const { clock, relay, enter } = setup({ codes: ["SAME22", "SAME22"] });
  const old = ok(relay.create("quiz"));
  assert.deepEqual(relay.join("quiz", old.code), { ok: false, code: "HOST_AWAY" });
  clock.advance(29_999);
  assert.equal(relay.stats.rooms, 1);
  clock.advance(1);
  assert.deepEqual(relay.stats, { rooms: 0, tickets: 0, strangers: 0 });
  assert.deepEqual(relay.join("quiz", old.code), { ok: false, code: "NOT_FOUND" });

  const reused = ok(relay.create("quiz"));
  assert.equal(reused.code, old.code);
  const stale = enter(old.ticket);
  assert.deepEqual([stale.frames[0].code, stale.closed], ["INVALID_CREDENTIAL", [4000, "INVALID_CREDENTIAL"]]);
  assert.equal(enter(reused.ticket).frames[0].session, reused.sessionId);
  clock.advance(60_000); // The old room's expiry must not touch the new one.
  assert.equal(relay.stats.rooms, 1);
});

test("a participant ticket from an ended room cannot enter the next room with that code", () => {
  const { relay, enter, room } = setup({ codes: ["SAME22", "SAME22"] });
  const first = room();
  const ticket = ok(relay.join("quiz", first.code)).ticket;
  first.host.say({ op: "close", requestId: "r" });
  const second = room();
  assert.equal(second.code, first.code);
  assert.equal(enter(ticket).frames[0].code, "INVALID_CREDENTIAL");
  assert.deepEqual(second.host.take(), []);
});

test("tickets are single use and unused seats are released silently", () => {
  const { clock, relay, enter, room } = setup();
  const r = room(1, 2);
  const { ticket } = ok(relay.join("quiz", r.code));
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "FULL" });
  clock.advance(30_000);
  assert.deepEqual(r.host.take(), []);
  assert.equal(enter(ticket).frames[0].code, "INVALID_CREDENTIAL");

  const next = ok(relay.join("quiz", r.code));
  assert.equal(enter(next.ticket).frames[0].id, "p3");
  assert.equal(enter(next.ticket).frames[0].code, "INVALID_CREDENTIAL");
});

test("private payloads reach only their target and sessions never mix", () => {
  const { room } = setup();
  const a = room(3);
  const b = room(1);
  a.host.say({ op: "send", to: { member: "p2" }, event: "card", data: "ace" });
  assert.deepEqual(a.players.map((player) => player.take().map((frame) => frame.data)), [[], ["ace"], []]);
  b.host.say({ op: "send", to: "all", event: "x", data: 1 });
  assert.deepEqual([...a.players, a.host].flatMap((peer) => peer.take()), []);
  assert.equal(b.players[0]!.take().length, 1);
});

test("a closed participant departs once and frees its seat", () => {
  const { relay, room } = setup();
  const r = room(1, 1);
  r.players[0]!.socket.closed();
  r.players[0]!.socket.closed();
  assert.deepEqual(r.host.take(), [{ v: 1, op: "presence", member: "p1", state: "departed" }]);
  r.players[0]!.say({ op: "send", event: "late", data: 1 });
  assert.deepEqual(r.host.take(), []);
  ok(relay.join("quiz", r.code));
});

test("losing the host ends the room and later frames do nothing", () => {
  const { relay, room } = setup();
  const r = room(1);
  r.host.socket.closed();
  assert.deepEqual([r.players[0]!.take()[0].code, r.players[0]!.closed], ["CLOSED", [4000, "CLOSED"]]);
  assert.deepEqual(relay.stats, { rooms: 0, tickets: 0, strangers: 0 });
  r.players[0]!.say({ op: "send", event: "late", data: 1 });
  assert.deepEqual(r.players[0]!.take(), []);
});

test("sockets that do not say hello are bounded and time out", () => {
  const { clock, relay, dial } = setup({ limits: { strangers: 2 } });
  const [a, b, c] = [dial(), dial(), dial()];
  assert.equal(c.socket, undefined);
  b.say({ op: "ping", t1: 1 });
  assert.equal(b.frames[0].code, "FORBIDDEN");
  assert.equal(relay.stats.strangers, 1);
  clock.advance(5_000);
  assert.deepEqual(a.closed, [4000, "INVALID_CREDENTIAL"]);
  a.say({ op: "hello", ticket: "ticket-1" });
  a.socket.closed();
  assert.equal(relay.stats.strangers, 0);
  assert.equal(clock.pending, 0);
});

test("input bursts are limited per sender and recover with time", () => {
  const { clock, room } = setup();
  const r = room(2);
  const [loud, quiet] = r.players as [typeof r.host, typeof r.host];
  for (let i = 0; i < 45; i++) loud.say({ op: "send", event: "buzz", data: i, requestId: `r${i}` });
  assert.equal(r.host.take().length, 40);
  assert.deepEqual(loud.take().map((frame) => [frame.code, frame.requestId, frame.retryable]),
    [40, 41, 42, 43, 44].map((i) => ["RATE_LIMITED", `r${i}`, true]));
  quiet.say({ op: "send", event: "buzz", data: 0 });
  clock.advance(100);
  for (let i = 0; i < 3; i++) loud.say({ op: "send", event: "buzz", data: i });
  assert.deepEqual(r.host.take().map((frame) => frame.from), ["p2", "p1", "p1"]);
});

test("rejected input also counts toward the rate", () => {
  const { room } = setup();
  const r = room(1);
  for (let i = 0; i < 50; i++) r.players[0]!.socket.receive("{");
  assert.deepEqual(r.players[0]!.take().map((frame) => frame.code), [...Array(40).fill("MALFORMED"), ...Array(10).fill("RATE_LIMITED")]);
});

test("fan-out is budgeted by delivered bytes", () => {
  const { room } = setup({ limits: { egressRate: { perSecond: 1, burst: 10_000 } } });
  const r = room(3);
  const big = { op: "send", to: "all", event: "x", data: "x".repeat(2_000) };
  r.host.say(big);
  r.host.say({ ...big, requestId: "over" });
  assert.deepEqual(r.players.map((player) => player.take().length), [1, 1, 1]);
  assert.deepEqual(r.host.take().map((frame) => [frame.code, frame.requestId]), [["RATE_LIMITED", "over"]]);
});

test("fan-out is charged at the size actually delivered, and refused sends are free", () => {
  const frame = { op: "send", to: "all", event: "x", data: 1 };
  const measured = setup().room(2);
  measured.host.say(frame);
  const cost = 2 * JSON.stringify(measured.players[0]!.take()[0]).length;
  for (const [burst, delivered] of [[cost, 1], [cost - 1, 0]] as const) {
    const r = setup({ limits: { egressRate: { perSecond: 0, burst } } }).room(2);
    r.host.say({ ...frame, to: { member: "p9" } });
    r.host.say(frame);
    assert.equal(r.players[0]!.take().length, delivered);
  }
});

test("room and player limits hold", () => {
  const { relay } = setup({ limits: { rooms: 1 } });
  for (const bad of [0, -1, 1.5, 251, NaN]) assert.deepEqual(relay.create("quiz", bad), { ok: false, code: "MALFORMED" });
  ok(relay.create("quiz", 250));
  assert.deepEqual(relay.create("quiz"), { ok: false, code: "FULL" });
});

test("a maximally nested payload is relayed or refused, never thrown", () => {
  const { room } = setup();
  const r = room(1);
  const depth = LIMITS.eventBytes / 2;
  r.players[0]!.socket.receive(`{"v":1,"op":"send","event":"x","data":${"[".repeat(depth)}${"]".repeat(depth)}}`);
  assert.equal(r.host.take().length + r.players[0]!.take().length, 1);
});

test("shutdown ends every room, refuses newcomers and leaves no timers", () => {
  const { clock, relay, room, dial } = setup();
  const r = room(2);
  ok(relay.create("quiz"));
  ok(relay.join("quiz", r.code));
  const stranger = dial();
  relay.stop();
  assert.deepEqual(stranger.closed, [4000, "CLOSED"]);
  assert.deepEqual(relay.create("quiz"), { ok: false, code: "INTERNAL" });
  assert.equal(dial().socket, undefined);
  assert.deepEqual([r.host, ...r.players].map((peer) => peer.closed?.[1]), ["CLOSED", "CLOSED", "CLOSED"]);
  assert.equal(clock.pending, 0);
});
