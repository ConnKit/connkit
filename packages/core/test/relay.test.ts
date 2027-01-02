import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "@connkit/protocol";
import { ok, setup } from "./harness.ts";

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
  const { clock, relay, enter, wait } = setup({ codes: ["SAME22", "SAME22"] });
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
  wait(60_000); // The old room's expiry must not touch the new one.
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
  const { relay, enter, room, wait } = setup();
  const r = room(1, 2);
  const { ticket } = ok(relay.join("quiz", r.code));
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "FULL" });
  wait(30_000);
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

test("a closed participant keeps its seat for the grace period, then departs once", () => {
  const { relay, room, wait } = setup();
  const r = room(1, 1);
  r.players[0]!.socket.closed();
  r.players[0]!.socket.closed();
  assert.deepEqual(r.host.take(), [{ v: 1, op: "presence", member: "p1", state: "disconnected" }]);
  r.players[0]!.say({ op: "send", event: "late", data: 1 });
  r.host.say({ op: "send", to: { member: "p1" }, event: "x", data: 1, requestId: "r" });
  r.host.say({ op: "send", to: "all", event: "x", data: 1 });
  assert.deepEqual(r.host.take().map((frame) => frame.code), ["MEMBER_AWAY"]);
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "FULL" }); // The seat still counts.
  wait(89_999);
  assert.deepEqual(r.host.take(), []);
  wait(1);
  assert.deepEqual(r.host.take(), [{ v: 1, op: "presence", member: "p1", state: "departed" }]);
  assert.deepEqual(relay.resume(r.sessionId, r.players[0]!.secret), { ok: false, code: "INVALID_CREDENTIAL" });
  ok(relay.join("quiz", r.code));
});

test("a resumed member keeps its ID, and what it missed stays missed", () => {
  const { room, resume, wait } = setup();
  const r = room(2);
  r.players[0]!.socket.closed();
  r.host.say({ op: "send", to: "all", event: "missed", data: 1 });
  wait(89_000);
  const back = resume(r.sessionId, r.players[0]!);
  assert.ok(typeof back === "object");
  assert.deepEqual(back.take().map(({ op, id, status }) => [op, id, status]), [["welcome", "p1", "active"]]);
  assert.deepEqual(r.host.take().map(({ member, state }) => [member, state]), [["p1", "disconnected"], ["p1", "online"]]);
  wait(120_000); // The old grace period must not end the new connection.
  back.say({ op: "send", event: "buzz", data: 1 });
  assert.deepEqual(r.host.take().map((frame) => [frame.from, frame.seq]), [["p1", 1]]);
});

test("a second socket replaces the first, which can do nothing afterwards", () => {
  const { relay, room, resume } = setup();
  const r = room(1);
  const [old] = r.players as [typeof r.players[0]];
  const next = resume(r.sessionId, old!);
  assert.ok(typeof next === "object");
  assert.deepEqual([old!.take().map((frame) => frame.code), old!.closed], [["REPLACED"], [4000, "REPLACED"]]);
  old!.say({ op: "send", event: "buzz", data: "stale" });
  old!.socket.closed();
  next.say({ op: "send", event: "buzz", data: "fresh" });
  assert.deepEqual(r.host.take().map((frame) => frame.state ?? frame.data), ["online", "fresh"]);
  assert.equal(relay.metrics.replaced, 1);
});

test("the old secret works until the new one is proven to have arrived", () => {
  const { relay, room, enter, resume } = setup();
  const r = room(1);
  const [player] = r.players as [typeof r.players[0]];
  player!.say({ op: "ping", t1: 1 });
  // Three attempts in a row whose welcome never reaches the client.
  for (let i = 0; i < 3; i++) assert.ok(typeof resume(r.sessionId, player!) === "object");
  const last = enter(ok(relay.resume(r.sessionId, player!.secret)).ticket);
  last.say({ op: "ping", t1: 1 });
  assert.equal(resume(r.sessionId, player!), "INVALID_CREDENTIAL");
  assert.ok(typeof resume(r.sessionId, last) === "object");
});

test("a member has one ticket at a time, and none from a secret that has been replaced", () => {
  const { relay, room, enter } = setup();
  const r = room(1);
  const first = ok(relay.resume(r.sessionId, r.players[0]!.secret)).ticket;
  const second = ok(relay.resume(r.sessionId, r.players[0]!.secret)).ticket;
  assert.equal(relay.stats.tickets, 1);
  assert.equal(enter(first).frames[0].code, "INVALID_CREDENTIAL");
  const back = enter(second);
  const old = ok(relay.resume(r.sessionId, r.players[0]!.secret)).ticket;
  back.say({ op: "ping", t1: 1 });
  assert.equal(enter(old).frames[0].code, "INVALID_CREDENTIAL");
  assert.equal(back.closed, undefined);
});

test("leaving and being kicked cancel every way back", () => {
  const { clock, relay, room, enter, resume } = setup();
  const r = room(3);
  const [leaver, kicked, away] = r.players as [typeof r.host, typeof r.host, typeof r.host];
  const tickets = [leaver, kicked, away].map((peer) => ok(relay.resume(r.sessionId, peer.secret)).ticket);
  away.socket.closed();
  leaver.say({ op: "leave", requestId: "l" });
  r.host.say({ op: "kick", requestId: "k1", member: "p2" });
  r.host.say({ op: "kick", requestId: "k2", member: "p3" }); // Also while it is disconnected.
  assert.deepEqual(r.host.take().map((frame) => frame.state ?? frame.requestId),
    ["disconnected", "departed", "departed", "k1", "departed", "k2"]);
  for (const ticket of tickets) assert.equal(enter(ticket).frames[0].code, "INVALID_CREDENTIAL");
  for (const peer of [leaver, kicked, away]) assert.equal(resume(r.sessionId, peer), "INVALID_CREDENTIAL");
  assert.equal(relay.stats.tickets, 0);
  r.host.say({ op: "close", requestId: "c" });
  assert.equal(clock.pending, 0);
});

test("a room without its host is suspended, takes no inputs and comes back with everyone", () => {
  const { relay, room, resume, wait } = setup();
  const r = room(2);
  const [here, away] = r.players as [typeof r.host, typeof r.host];
  r.host.socket.closed();
  assert.deepEqual(here.take(), [{ v: 1, op: "hostStatus", status: "suspended" }]);
  here.say({ op: "send", event: "buzz", data: 1, requestId: "r" });
  assert.deepEqual(here.take().map(({ code, retryable }) => [code, retryable]), [["HOST_AWAY", true]]);
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "HOST_AWAY" });
  away.socket.closed();
  wait(14 * 60_000); // Much longer than a participant's own grace period.

  const host = resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  assert.deepEqual(host.take()[0].roster, [{ member: "p1", state: "online" }, { member: "p2", state: "disconnected" }]);
  here.say({ op: "send", event: "buzz", data: 1 });
  assert.deepEqual(here.take().map(({ code }) => code), ["HOST_AWAY"]); // The host has to catch up first.
  host.say({ op: "ready", requestId: "r" });
  assert.deepEqual(here.take(), [{ v: 1, op: "hostStatus", status: "active" }]);
  assert.deepEqual(host.take(), [{ v: 1, op: "ack", requestId: "r" }]);
  wait(89_999);
  assert.deepEqual(host.take(), []);
  wait(1);
  assert.deepEqual(host.take().map((frame) => frame.state), ["departed"]);
  here.say({ op: "send", event: "buzz", data: 1 });
  assert.equal(host.take()[0].seq, 1);
});

test("a host that stays away ends the room", () => {
  const { clock, relay, room, resume, wait } = setup();
  const r = room(1);
  r.host.socket.closed();
  wait(15 * 60_000 - 1);
  assert.equal(relay.stats.rooms, 1);
  wait(1);
  assert.deepEqual(r.players[0]!.closed, [4000, "EXPIRED"]);
  assert.deepEqual([resume(r.sessionId, r.host), resume(r.sessionId, r.players[0]!)], ["EXPIRED", "EXPIRED"]);
  assert.deepEqual(relay.stats, { rooms: 0, tickets: 0, strangers: 0 });
  assert.equal(clock.pending, 0);
});

test("whoever comes back to a room that its host ended is told so, and nobody learns more about a running one", () => {
  const { relay, room, resume } = setup();
  const r = room(3);
  const [stays, kicked, left] = r.players as [typeof r.host, typeof r.host, typeof r.host];
  r.host.say({ op: "kick", requestId: "k", member: "p2" });
  left.say({ op: "leave", requestId: "l" });
  assert.deepEqual([resume(r.sessionId, kicked), resume(r.sessionId, left), resume(r.sessionId, { secret: "guess" })], Array(3).fill("INVALID_CREDENTIAL"));
  r.host.say({ op: "close", requestId: "c" });
  // It keeps nothing about members, so it says the same to everyone who knows the session ID.
  for (const peer of [stays, r.host, kicked, left, { secret: "guess" }]) assert.equal(resume(r.sessionId, peer), "CLOSED");
  assert.equal(resume("unknown", stays), "EXPIRED");
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "NOT_FOUND" });
});

test("only an end by the host is remembered, for the latest 256 rooms, and not by the next process", () => {
  const { world, relay, room, resume } = setup();
  const byServer = room(1);
  relay.end(byServer.sessionId, "CLOSED");
  assert.equal(resume(byServer.sessionId, byServer.players[0]!), "EXPIRED");
  const ended = Array.from({ length: 257 }, () => {
    const r = room(1);
    r.host.say({ op: "close", requestId: "c" });
    return r;
  });
  assert.deepEqual([0, 1, 256].map((i) => resume(ended[i]!.sessionId, ended[i]!.players[0]!)), ["EXPIRED", "CLOSED", "CLOSED"]);
  const next = setup({ world });
  assert.equal(next.resume(ended[256]!.sessionId, ended[256]!.players[0]!), "EXPIRED");
});

test("a member resuming during suspension learns that the host is away", () => {
  const { room, resume } = setup();
  const r = room(1);
  r.host.socket.closed();
  r.players[0]!.socket.closed();
  const back = resume(r.sessionId, r.players[0]!);
  assert.ok(typeof back === "object");
  assert.equal(back.take()[0].status, "suspended");
});

test("silence drops a socket at the deadline, and an idle one that answers stays", () => {
  const { relay, room, wait } = setup();
  const r = room(2);
  const [silent, idle] = r.players as [typeof r.host, typeof r.host];
  wait(5_000);
  silent.link.rtt = undefined;
  silent.say({ op: "ping", t1: 1 });
  wait(29_999);
  assert.equal(silent.link.aborted, false);
  wait(1);
  assert.equal(silent.link.aborted, true);
  assert.deepEqual(r.host.take().map(({ member, state }) => [member, state]), [["p1", "disconnected"]]);
  wait(3_600_000);
  assert.deepEqual([idle.link.aborted, relay.metrics.silent, relay.stats.rooms], [false, 1, 1]);
});

test("the relay measures round trips itself, per connection", () => {
  const { room, resume, wait } = setup();
  const r = room(2);
  const [near, far] = r.players as [typeof r.host, typeof r.host];
  far.link.rtt = 80;
  far.say({ op: "send", event: "buzz", data: 1 });
  assert.deepEqual((({ estimatedSentAt, uncertaintyMs }) => [estimatedSentAt, uncertaintyMs])(r.host.take()[0]), [null, null]);
  wait(60_000);
  far.link.rtt = 400; // One late answer changes the spread, not the baseline.
  wait(10_000);
  r.host.say({ op: "timing", requestId: "t" });
  const [timing] = r.host.take();
  assert.deepEqual(timing.members.map(({ member, rttMs }: any) => [member, rttMs]), [["p1", 0], ["p2", 80]]);
  assert.equal(timing.members[1].jitterMs, 40);
  far.say({ op: "send", event: "buzz", data: 1 });
  const [input] = r.host.take();
  assert.deepEqual([input.receivedAt - input.estimatedSentAt, input.uncertaintyMs], [40, 80]);
  near.say({ op: "timing", requestId: "t" });
  assert.equal(near.take()[0].code, "FORBIDDEN");

  assert.ok(typeof resume(r.sessionId, far) === "object"); // A new path has to be measured anew.
  r.host.say({ op: "timing", requestId: "t" });
  assert.deepEqual(r.host.take().at(-1).members.map(({ member }: any) => member), ["p1"]);
});

test("a marker follows every input stamped up to its deadline and precedes the rest", () => {
  const { clock, room } = setup();
  const r = room(1);
  const [player] = r.players as [typeof r.host];
  const mark = (requestId: string, deadline: number, clockEpoch = "c1") => r.host.say({ op: "mark", requestId, clockEpoch, deadline });
  clock.advanceTo(100);
  mark("later", 200);
  mark("sooner", 150.5);
  player.say({ op: "send", event: "buzz", data: "a" });
  clock.advanceTo(200);
  player.say({ op: "send", event: "buzz", data: "at the deadline" });
  clock.advanceTo(202);
  player.say({ op: "send", event: "buzz", data: "too late" });
  mark("past", 10);
  assert.deepEqual(r.host.take().map(({ op, requestId, seq, receivedAt }) => [op, requestId ?? receivedAt, seq]),
    [["message", 100, 1], ["marked", "sooner", 1], ["message", 200, 2], ["marked", "later", 2], ["message", 202, 3], ["marked", "past", 3]]);

  mark("stale", 300, "c0");
  mark("far", 1e9);
  player.say({ op: "mark", requestId: "mine", clockEpoch: "c1", deadline: 300 });
  assert.deepEqual([...r.host.take(), ...player.take()].map((frame) => frame.code), ["STALE_CLOCK", "MALFORMED", "FORBIDDEN"]);
  for (let i = 0; i < 17; i++) mark(`many${i}`, 1_000);
  assert.deepEqual(r.host.take().map(({ code, requestId }) => [code, requestId]), [["RATE_LIMITED", "many16"]]);
});

test("markers end with the host connection that asked for them", () => {
  const { room, resume, wait } = setup();
  const r = room();
  r.host.say({ op: "mark", requestId: "m", clockEpoch: "c1", deadline: 1_000 });
  const host = resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  wait(2_000);
  assert.deepEqual(host.take().map((frame) => frame.op), ["welcome"]);
});

test("reconnecting does not refill the input allowance", () => {
  const { room, resume } = setup();
  const r = room(1);
  for (let i = 0; i < 40; i++) r.players[0]!.say({ op: "send", event: "buzz", data: i });
  const back = resume(r.sessionId, r.players[0]!);
  assert.ok(typeof back === "object");
  back.take();
  back.say({ op: "send", event: "buzz", data: 40 });
  assert.equal(back.take()[0].code, "RATE_LIMITED");
});

test("a goodbye is heard even when the allowance is used up", () => {
  const { relay, room } = setup();
  const r = room(1, 1);
  for (let i = 0; i < 60; i++) r.players[0]!.say({ op: "ping", t1: i });
  r.players[0]!.say({ op: "leave", requestId: "l" });
  assert.equal(r.host.take().at(-1).state, "departed");
  for (let i = 0; i < 500; i++) r.host.say({ op: "ping", t1: i });
  r.host.say({ op: "leave", requestId: "l" }); // Not a goodbye for a host.
  assert.equal(r.host.take().at(-1).code, "RATE_LIMITED");
  r.host.say({ op: "close", requestId: "c" });
  assert.equal(relay.stats.rooms, 0);
});

test("replacing a live host does not extend anyone's grace period", () => {
  const { room, resume, wait } = setup();
  const r = room(1);
  r.players[0]!.socket.closed();
  wait(85_000);
  const host = resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  host.say({ op: "ready", requestId: "r" });
  host.take();
  wait(5_000);
  assert.deepEqual(host.take().map((frame) => frame.state), ["departed"]);
});

test("reconnecting for hours leaves nothing behind", () => {
  const { clock, relay, room, resume, wait } = setup();
  const r = room(1);
  wait(20_000);
  const timers = clock.pending;
  let [player, host] = [r.players[0]!, r.host];
  for (let i = 0; i < 2_000; i++) {
    if (i % 2) player.socket.closed();
    if (i % 3) host.socket.closed();
    [player, host] = [resume(r.sessionId, player), resume(r.sessionId, host)] as [typeof player, typeof host];
  }
  host.say({ op: "ready", requestId: "r" });
  wait(20_000);
  assert.deepEqual([clock.pending, relay.stats], [timers, { rooms: 1, tickets: 0, strangers: 0 }]);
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

/** A frame of exactly this many bytes. */
const sized = (bytes: number, frame: object) => {
  const text = JSON.stringify({ v: 1, ...frame, padding: "" });
  return text.replace('"padding":""', () => `"padding":"${"x".repeat(bytes - text.length)}"`);
};

test("bytes beyond a sender's allowance are refused with an answer and neither stored nor delivered", () => {
  for (const sender of ["host", "participant"] as const) {
    const { clock, relay, room } = setup({ limits: { [`${sender}ByteRate`]: { perSecond: 1_000, burst: 10_000 } } });
    const r = room(2);
    const [from, to] = sender === "host" ? [r.host, r.players[0]!] : [r.players[0]!, r.host];
    const send = (bytes: number, requestId: string) => from.socket.receive(sized(bytes, { op: "send", to: sender === "host" ? "all" : undefined, event: "x", data: 1, requestId }));
    send(6_000, "a");
    send(6_000, "b");
    send(4_000, "c"); // What was refused has cost nothing.
    assert.equal(to.take().length, 2);
    assert.deepEqual(from.take().map(({ code, requestId, retryable }) => [code, requestId, retryable]), [["RATE_LIMITED", "b", true]]);
    assert.deepEqual([relay.metrics.byteLimited, relay.metrics.rateLimited], [1, 0]);
    clock.advance(1_000);
    send(1_001, "d");
    send(1_000, "e");
    assert.deepEqual([to.take().length, from.take().map(({ requestId }) => requestId)], [1, ["d"]]);
    if (sender === "participant") {
      r.players[1]!.say({ op: "send", event: "x", data: 1 }); // Everyone has an allowance of their own.
      assert.equal(r.host.take().length, 1);
    }
  }
});

test("a checkpoint beyond the allowance is not stored", () => {
  const { room, world } = setup({ limits: { hostByteRate: { perSecond: 0, burst: 2_000 } } });
  const r = room();
  const save = (revision: number, requestId: string) => r.host.say({ op: "checkpoint", requestId, revision, schema: 1, data: "x".repeat(1_500) });
  save(0, "a");
  save(1, "b");
  assert.deepEqual(r.host.take().map(({ op, code, requestId }) => [op, code, requestId]), [["ack", undefined, "a"], ["error", "RATE_LIMITED", "b"]]);
  assert.equal(world.store.snapshot(r.sessionId, "checkpoint")!.revision, 1);
});

test("with the defaults, fifteen full checkpoints in a row and steady full states go through", () => {
  const { clock, room } = setup();
  const r = room(1);
  const save = (op: string, revision: number, data: string) => r.host.say({ op, requestId: "r", revision, schema: 1, data });
  for (let i = 0; i < 15; i++) save("checkpoint", i, "x".repeat(256 * 1024 - 2));
  clock.advance(4_000);
  for (let i = 0; i < 300; i++) {
    save("state", i, "x".repeat(32 * 1024 - 2));
    clock.advance(1_000 / 30);
  }
  assert.deepEqual(r.host.take().filter(({ op }) => op !== "ack"), []);
});

test("pings and goodbyes pass without any bytes left, and reconnecting brings none back", () => {
  const { relay, room, resume } = setup({ limits: { hostByteRate: { perSecond: 0, burst: 500 }, participantByteRate: { perSecond: 0, burst: 500 } } });
  const r = room(1);
  for (const peer of [r.players[0]!, r.host]) {
    peer.socket.receive(sized(500, { op: "ready", requestId: "r" }));
    peer.take();
    const back = resume(r.sessionId, peer);
    assert.ok(typeof back === "object");
    back.take();
    back.say({ op: "ping", t1: 1 });
    back.say({ op: "timing", requestId: "t" });
    assert.deepEqual(back.take().map(({ op, code }) => code ?? op), ["pong", "RATE_LIMITED"]);
    back.say({ op: peer === r.host ? "close" : "leave", requestId: "x" });
    assert.ok(back.closed);
  }
  assert.equal(relay.stats.rooms, 0);
});

test("a transport is told to stop reading beyond four times the rate, across sockets", () => {
  const { clock, relay, room, resume, dial } = setup({ limits: { participantByteRate: { perSecond: 1_000, burst: 10_000 } } });
  const r = room(1);
  const [player] = r.players as [typeof r.host];
  assert.equal(player.socket.received(10_000), 0);
  assert.equal(player.socket.received(2_000), 500);
  assert.equal(player.socket.received(2_000), 1_000);
  assert.equal(relay.metrics.paused, 1);
  clock.advance(400);
  assert.equal(player.socket.received(0), 600);
  const back = resume(r.sessionId, player);
  assert.ok(typeof back === "object");
  assert.equal(back.socket.received(400), 700);
  // What the old socket still brings is not at the expense of the new one, and it gets little.
  assert.equal(player.socket.received(17 * 1024), 0);
  assert.equal(player.socket.received(17 * 1024), 1_000);
  clock.advance(700);
  assert.equal(back.socket.received(0), 0);

  const stranger = dial();
  assert.equal(stranger.socket.received(17 * 1024), 0);
  assert.equal(stranger.socket.received(17 * 1024), 1_000);
});

test("what came before the hello counts, and so does each refusal", () => {
  const { relay, room, dial } = setup({ limits: { participantRate: { perSecond: 0, burst: 1 }, participantByteRate: { perSecond: 1_000, burst: 1_000 } } });
  const r = room();
  const peer = dial();
  peer.socket.received(600);
  peer.say({ op: "hello", ticket: ok(relay.join("quiz", r.code)).ticket });
  assert.equal(peer.socket.received(400), 0);
  for (let i = 0; i < 2; i++) peer.say({ op: "ping", t1: i });
  assert.equal(peer.socket.received(0), 128); // 512 bytes for the second.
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
  for (const bad of [0, -1, 1.5, 251, NaN]) assert.deepEqual(relay.create("quiz", { maxPlayers: bad }), { ok: false, code: "MALFORMED" });
  ok(relay.create("quiz", { maxPlayers: 250 }));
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
