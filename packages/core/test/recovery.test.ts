import assert from "node:assert/strict";
import { test } from "node:test";
import { Fenced, MemoryStore, type Store } from "../src/index.ts";
import { ok, setup } from "./harness.ts";

const CLAIM = { b: "claim-of-device-b".padEnd(32, "."), c: "claim-of-device-c".padEnd(32, ".") };
type Peer = ReturnType<ReturnType<typeof setup>["enter"]>;

/** A room whose host has a recovery code and a checkpoint. */
function recoverable(players = 1, options: Parameters<typeof setup>[0] = {}) {
  const s = setup(options);
  const r = s.room(players);
  r.host.say({ op: "recovery", requestId: "rc", action: "issue" });
  r.host.say({ op: "checkpoint", requestId: "cp", revision: 0, schema: 1, data: { round: 1 } });
  const [{ credential }] = r.host.take();
  const adopt = (claim: string, proof = credential) => {
    const result = s.relay.adopt("quiz", r.code, proof, claim);
    return result.ok ? result : result.code;
  };
  const ticket = (claim: string, proof?: string) => {
    const result = adopt(claim, proof);
    assert.ok(typeof result === "object", String(result));
    return result.ticket;
  };
  return { ...s, ...r, credential: credential as string, adopt, ticket };
}
const load = (peer: Peer) => {
  peer.say({ op: "load", requestId: "load", kind: "checkpoint" });
  return peer.take().at(-1).snapshot;
};

test("another device takes over with the recovery code, gets the checkpoint, and the old one is out", () => {
  const { relay, host, players, sessionId, enter, resume, ticket, wait } = recoverable(2);
  host.say({ op: "group", requestId: "g", member: "p2", group: "table", action: "add" });
  host.socket.closed();
  for (const player of players) player.take();
  const b = enter(ticket(CLAIM.b));
  const [welcome] = b.take();
  assert.deepEqual([welcome.id, welcome.generation, welcome.status, welcome.durability], ["host", 2, "restoring", "memory"]);
  assert.deepEqual(welcome.roster, [{ member: "p1", state: "online" }, { member: "p2", state: "online", groups: ["table"] }]);
  assert.deepEqual(welcome.checkpoint, { revision: 1, generation: 1, schema: 1, savedAt: 1_000_000_000 });
  assert.deepEqual(load(b).data, { round: 1 });
  assert.equal(resume(sessionId, host), "STALE_HOST");

  // State published before `ready` reaches players before they may send again.
  b.say({ op: "state", requestId: "s", revision: 0, schema: 1, data: "resumed" });
  b.say({ op: "ready", requestId: "r" });
  assert.deepEqual(players[0]!.take().map((frame) => frame.op === "state" ? frame.data : frame.status), ["resumed", "active"]);
  players[0]!.say({ op: "send", event: "buzz", data: 1 });
  assert.deepEqual(b.take().map(({ op }) => op), ["ack", "ack", "message"]);
  assert.equal(players[0]!.closed, undefined);
  wait(3_600_000);
  assert.deepEqual([relay.stats.rooms, relay.metrics.adoptions], [1, 1]);
});

test("of devices that claim at the same time exactly one wins, and only it sees the checkpoint", () => {
  const { host, enter, ticket, clock } = recoverable();
  host.socket.closed();
  const tickets = [ticket(CLAIM.b), ticket(CLAIM.c)];
  const [b, c] = tickets.map(enter) as [Peer, Peer];
  assert.equal(b.take()[0].generation, 2);
  assert.deepEqual([c.take(), c.closed], [[{ v: 1, op: "error", code: "STALE_HOST", retryable: false }], [4000, "STALE_HOST"]]);
  c.say({ op: "load", requestId: "l", kind: "checkpoint" });
  assert.deepEqual(c.take(), []);
  clock.advance(1);
});

test("a claimant whose welcome was lost asks again and gets the same room, others do not", () => {
  const { host, sessionId, relay, enter, adopt, ticket, resume } = recoverable();
  host.socket.closed();
  const lost = enter(ticket(CLAIM.b)); // Say its welcome never arrived.
  assert.equal(adopt(CLAIM.c), "HOST_ACTIVE");
  const again = enter(ticket(CLAIM.b));
  assert.deepEqual([again.take()[0].generation, lost.closed], [2, [4000, "REPLACED"]]);
  const viaResume = relay.resume(sessionId, CLAIM.b); // Its claim is also its resume secret.
  assert.ok(viaResume.ok);
  const third = enter(viaResume.ticket);
  third.say({ op: "ping", t1: 1 }); // Confirms the welcome, and so retires the claim.
  assert.equal(adopt(CLAIM.b), "HOST_ACTIVE");
  assert.ok(typeof resume(sessionId, third) === "object");
});

test("a live or returning host cannot be overtaken by the recovery code", () => {
  const { host, sessionId, enter, adopt, ticket, resume } = recoverable();
  assert.equal(adopt(CLAIM.b), "HOST_ACTIVE");
  assert.equal(adopt(CLAIM.b, "RECOVERY9"), "INVALID_CREDENTIAL");
  assert.equal(adopt("too short"), "MALFORMED");
  host.socket.closed();
  const early = ticket(CLAIM.b);
  const back = resume(sessionId, host); // The first device was faster.
  assert.ok(typeof back === "object");
  assert.deepEqual(enter(early).take().map(({ code, retryable }) => [code, retryable]), [["HOST_ACTIVE", true]]);
  back.say({ op: "ready", requestId: "r" });
  assert.equal(back.closed, undefined);
});

test("a ticket of the old host is worthless once another device has taken over", () => {
  const { host, sessionId, relay, enter, ticket } = recoverable();
  host.socket.closed();
  const old = ok(relay.resume(sessionId, host.secret)).ticket;
  const b = enter(ticket(CLAIM.b));
  assert.equal(enter(old).take()[0].code, "INVALID_CREDENTIAL");
  assert.equal(b.closed, undefined);
});

test("writes that the old host still had under way are not applied", () => {
  const { host, enter, ticket, players } = recoverable();
  host.say({ op: "transfer", requestId: "t" });
  const { credential } = host.take()[0];
  const b = enter(ticket(CLAIM.b, credential));
  assert.deepEqual([host.take().map(({ code }) => code), host.closed], [["STALE_HOST"], [4000, "STALE_HOST"]]);
  players[0]!.take();
  for (const frame of [
    { op: "checkpoint", requestId: "x", revision: 1, schema: 1, data: "stale" }, { op: "state", requestId: "x", revision: 0, schema: 1, data: "stale" },
    { op: "ready", requestId: "x" }, { op: "send", to: "all", event: "x", data: "stale" }, { op: "kick", requestId: "x", member: "p1" }, { op: "close", requestId: "x" },
  ]) host.say(frame);
  host.socket.closed();
  assert.deepEqual([players[0]!.take(), players[0]!.closed, load(b).data], [[], undefined, { round: 1 }]);
});

test("a transfer pauses the room first, so the last checkpoint holds every accepted input", () => {
  const { host, players, relay, code, enter, adopt, ticket } = recoverable();
  const [player] = players as [Peer];
  player.say({ op: "send", event: "buzz", data: "counts" });
  host.say({ op: "transfer", requestId: "t" });
  player.say({ op: "send", event: "buzz", data: "too late" });
  const [input, { credential }] = host.take();
  assert.equal(input.data, "counts");
  assert.deepEqual(player.take().map((frame) => frame.status ?? frame.code), ["suspended", "HOST_AWAY"]);
  assert.deepEqual(relay.join("quiz", code), { ok: false, code: "HOST_AWAY" });
  host.say({ op: "checkpoint", requestId: "c", revision: 1, schema: 1, data: "final" });

  const b = enter(ticket(CLAIM.b, ` ${credential.toLowerCase()} `));
  b.take();
  assert.equal(load(b).data, "final");
  assert.equal(adopt(CLAIM.c, credential), "INVALID_CREDENTIAL"); // Single use.
});

test("a host can take a transfer back, and an unused code runs out", () => {
  const { host, players, adopt, enter, ticket, wait } = recoverable();
  host.say({ op: "transfer", requestId: "t1" });
  const first = host.take()[0].credential;
  host.say({ op: "transfer", requestId: "t2" });
  const second = host.take()[0].credential;
  assert.equal(adopt(CLAIM.b, first), "INVALID_CREDENTIAL");
  const early = ticket(CLAIM.b, second);
  host.say({ op: "ready", requestId: "r" });
  assert.equal(enter(early).take()[0].code, "INVALID_CREDENTIAL");
  assert.deepEqual(players[0]!.take().map(({ status }) => status), ["suspended", "active"]);

  host.say({ op: "transfer", requestId: "t3" });
  const third = host.take().at(-1).credential;
  wait(5 * 60_000);
  assert.equal(adopt(CLAIM.b, third), "INVALID_CREDENTIAL");
  assert.equal(host.closed, undefined);
});

test("a device that takes over and is lost or slow neither extends the deadline nor blocks the next", () => {
  const { relay, host, players, enter, adopt, ticket, wait } = recoverable();
  host.socket.closed();
  wait(5 * 60_000);
  const b = enter(ticket(CLAIM.b));
  wait(119_999);
  assert.equal(adopt(CLAIM.c), "HOST_ACTIVE");
  wait(1);
  const c = enter(ticket(CLAIM.c)); // The first one took too long. It may still be connected.
  assert.equal(b.closed?.[1], "STALE_HOST");
  c.socket.closed();
  wait(8 * 60_000 - 1);
  assert.equal(relay.stats.rooms, 1);
  wait(1);
  assert.deepEqual([relay.stats.rooms, players[0]!.closed?.[1]], [0, "EXPIRED"]);
});

test("a slow host that nobody replaced can still get ready", () => {
  const { host, sessionId, players, resume, wait } = recoverable();
  host.socket.closed();
  const back = resume(sessionId, host);
  assert.ok(typeof back === "object");
  wait(3 * 60_000);
  back.say({ op: "ready", requestId: "r" });
  wait(60 * 60_000);
  assert.deepEqual([players[0]!.take().map(({ status }) => status), players[0]!.closed], [["suspended", "active"], undefined]);
});

test("a revoked or reissued recovery code is dead, and a new device may keep using the current one", () => {
  const { host, adopt, enter, ticket, credential } = recoverable();
  host.say({ op: "recovery", requestId: "x", action: "issue" });
  const next = host.take()[0].credential;
  host.socket.closed();
  assert.equal(adopt(CLAIM.b), "INVALID_CREDENTIAL");
  const b = enter(ticket(CLAIM.b, next));
  b.socket.closed();
  const c = enter(ticket(CLAIM.c, next));
  c.say({ op: "recovery", requestId: "x", action: "revoke" });
  c.socket.closed();
  assert.equal(adopt("claim-of-device-d".padEnd(32, "."), next), "INVALID_CREDENTIAL");
  assert.notEqual(credential, next);
});

test("snapshots are replaced only at the revision the host knows", () => {
  const { host, players, enter, relay, code } = recoverable();
  const write = (op: string, revision: number, data: unknown) => {
    host.say({ op, requestId: "w", revision, schema: 2, data });
    const { op: answer, revision: now, code } = host.take()[0];
    return answer === "ack" ? now : code;
  };
  assert.deepEqual([write("checkpoint", 0, "x"), write("checkpoint", 1, "y"), write("checkpoint", 1, "z"), load(host).data], ["CONFLICT", 2, "CONFLICT", "y"]);
  assert.deepEqual([write("state", 0, { score: 1 }), write("state", 0, 2)], [1, "CONFLICT"]);
  assert.deepEqual(players[0]!.take(), [{ v: 1, op: "state", revision: 1, data: { score: 1 } }]);
  const late = enter(ok(relay.join("quiz", code)).ticket);
  assert.deepEqual(late.take()[0].state, { revision: 1, data: { score: 1 } });
  late.say({ op: "load", requestId: "l", kind: "checkpoint" });
  late.say({ op: "checkpoint", requestId: "l", revision: 2, schema: 1, data: 1 });
  for (const op of ["transfer", "ready"]) late.say({ op, requestId: "l" });
  late.say({ op: "recovery", requestId: "l", action: "issue" });
  assert.deepEqual(late.take().map(({ code }) => code), Array(5).fill("FORBIDDEN"));
});

test("groups receive only while a member belongs to them", () => {
  const { host, players, enter, resume, sessionId, relay, code } = recoverable(3);
  const group = (member: string, action: string) => host.say({ op: "group", requestId: "g", member, group: "table", action });
  const deal = (data: unknown) => host.say({ op: "send", to: { group: "table" }, event: "deal", data });
  const heard = () => players.map((player) => player.take().map(({ data }) => data));
  deal(0);
  group("p1", "add");
  group("p2", "add");
  deal(1);
  group("p2", "remove");
  deal(2);
  assert.deepEqual([heard(), host.take().map(({ op }) => op)], [[[1, 2], [1], []], ["ack", "ack", "ack"]]);
  players[0]!.socket.closed();
  const back = resume(sessionId, players[0]!);
  assert.ok(typeof back === "object");
  back.take();
  deal(3);
  assert.deepEqual(back.take().map(({ data }) => data), [3]); // It is the same member.
  back.say({ op: "leave", requestId: "l" });
  enter(ok(relay.join("quiz", code)).ticket);
  host.take();
  group("p1", "add");
  for (let i = 0; i < 17; i++) host.say({ op: "group", requestId: `g${i}`, member: "p3", group: `g${i}`, action: "add" });
  assert.deepEqual(host.take().filter(({ op }) => op === "error").map(({ code }) => code), ["NOT_FOUND", "FULL"]);
});

// A restarted relay.

test("after a restart everyone comes back to the same room, and another device can take over", () => {
  const before = recoverable(3);
  before.host.say({ op: "group", requestId: "g", member: "p3", group: "table", action: "add" });
  before.host.say({ op: "send", to: "all", event: "x", data: 1 });
  before.players[0]!.say({ op: "leave", requestId: "l" });
  before.clock.advance(1_000);
  // Nothing says goodbye: the process was killed.
  const after = setup({ world: before.world });
  assert.deepEqual(after.relay.join("quiz", before.code), { ok: false, code: "HOST_AWAY" });
  const p2 = after.resume(before.sessionId, before.players[1]!);
  assert.ok(typeof p2 === "object");
  const { id, epoch, clockEpoch, status } = p2.take()[0];
  assert.deepEqual([id, epoch, clockEpoch, status], ["p2", 2, "c2", "suspended"]);
  assert.equal(after.resume(before.sessionId, before.players[0]!), "INVALID_CREDENTIAL");

  const b = after.enter(ok(after.relay.adopt("quiz", before.code, before.credential, CLAIM.b)).ticket);
  const [welcome] = b.take();
  assert.deepEqual([welcome.epoch, welcome.generation, welcome.roster], [2, 2, [{ member: "p2", state: "online" }, { member: "p3", state: "disconnected", groups: ["table"] }]]);
  assert.deepEqual(load(b).data, { round: 1 });
  assert.equal(after.resume(before.sessionId, before.host), "STALE_HOST");
  b.say({ op: "ready", requestId: "r" });
  assert.equal(after.enter(ok(after.relay.join("quiz", before.code)).ticket).take()[0].id, "p4"); // Not p1 again.

  // The process that was overtaken cannot write any more, and lets go of the room.
  before.host.say({ op: "checkpoint", requestId: "z", revision: 1, schema: 1, data: "split brain" });
  assert.deepEqual([before.players[2]!.closed, before.relay.stats.rooms], [[1012, ""], 0]);
  assert.deepEqual(load(b).data, { round: 1 });
});

test("a restart does not extend the time a room waits for its host", () => {
  const before = recoverable();
  before.host.socket.closed();
  before.wait(10 * 60_000);
  const { clock } = before;
  const [middle, last] = [setup({ world: before.world }), undefined];
  assert.equal(middle.relay.stats.rooms, 1);
  middle.wait(5 * 60_000 - 1);
  assert.equal(middle.relay.stats.rooms, 1);
  middle.wait(1);
  assert.equal(middle.relay.stats.rooms, 0);
  assert.deepEqual([before.world.store.open(), last], [[], undefined]);

  const late = recoverable();
  late.host.socket.closed();
  late.clock.advance(1); // Then the process is gone for an hour.
  const hour = { ...late.world, clock: Object.assign(Object.create(clock), { now: () => 0, wall: () => late.clock.wall() + 3_600_000 }) };
  assert.equal(setup({ world: hour }).relay.stats.rooms, 0);
});

test("a store on disk keeps rooms through an orderly stop, and clients are told to come back", () => {
  const store = Object.defineProperty(new MemoryStore(), "durability", { value: "disk" }) as Store;
  const { world } = setup();
  const before = recoverable(1, { world: { ...world, store } });
  assert.equal(before.host.frames.length, 0);
  const pending = ok(before.relay.create("quiz"));
  before.relay.stop();
  assert.deepEqual([before.host.closed, before.players[0]!.closed, before.players[0]!.take()], [[1012, ""], [1012, ""], []]);
  assert.deepEqual(before.relay.resume(before.sessionId, before.players[0]!.secret), { ok: false, code: "INTERNAL" }); // Not EXPIRED, which is final.
  assert.equal(before.clock.pending, 0);
  const after = setup({ world: before.world });
  assert.ok(typeof after.resume(before.sessionId, before.players[0]!) === "object");
  assert.equal(after.resume(pending.sessionId, before.host), "EXPIRED");
});

test("when the store fails nothing is acknowledged, and what mattered can be tried again", () => {
  let broken = false;
  const memory = new MemoryStore();
  const fails = <T extends unknown[], R>(call: (...args: T) => R) => (...args: T): R => {
    if (broken) throw new Error("disk full");
    return call(...args);
  };
  const store = Object.assign(Object.create(memory) as Store, {
    durability: "memory", open: () => memory.open(), create: fails(memory.create.bind(memory)), write: fails(memory.write.bind(memory)) as Store["write"], remove: fails(memory.remove.bind(memory)),
    snapshot: memory.snapshot.bind(memory), submitted: memory.submitted.bind(memory),
  });
  const reported: unknown[] = [];
  const s = recoverable(2, { world: { ...setup().world, store }, report: (error) => void reported.push(error) });
  const joining = ok(s.relay.join("quiz", s.code)).ticket;
  broken = true;
  s.host.say({ op: "checkpoint", requestId: "c", revision: 1, schema: 1, data: 2 });
  s.host.say({ op: "kick", requestId: "k", member: "p1" });
  s.host.say({ op: "group", requestId: "g", member: "p1", group: "a", action: "add" });
  s.host.say({ op: "recovery", requestId: "r", action: "issue" });
  assert.deepEqual(s.host.take().map(({ code, requestId, retryable }) => [code, requestId, retryable]), ["c", "k", "g", "r"].map((id) => ["NOT_SAVED", id, true]));
  assert.equal(s.players[0]!.closed, undefined);
  assert.equal(s.enter(joining).take()[0].code, "NOT_SAVED");
  s.host.say({ op: "send", to: "all", event: "x", data: 1 }); // Ordinary messages need no store.
  assert.equal(s.players[0]!.take().length, 1);
  s.host.socket.closed();
  const claim = s.ticket(CLAIM.b);
  assert.equal(s.enter(claim).take()[0].code, "NOT_SAVED");
  broken = false;
  const b = s.enter(s.ticket(CLAIM.b));
  assert.equal(b.take()[0].generation, 2);
  assert.deepEqual(load(b).data, { round: 1 });
  assert.equal(s.relay.metrics.notSaved, reported.length);
  assert.ok(reported.every((error) => !(error instanceof Fenced)));
  assert.equal(s.relay.stats.tickets, 0);
});

test("the store never sees a secret, and the bigger endpoint takes only hosts", () => {
  const memory = new MemoryStore();
  const seen: string[] = [];
  const store = new Proxy(memory, {
    get: (target, name) => {
      const value = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        seen.push(JSON.stringify(args));
        return name !== "write" ? value.apply(target, args) : target.write(args[0] as any, (tx) => (args[1] as any)(new Proxy(tx, {
          get: (inner, field) => (...values: unknown[]) => {
            seen.push(JSON.stringify(values));
            return (inner as any)[field](...values);
          },
        })));
      };
    },
  });
  const s = recoverable(1, { world: { ...setup().world, store } });
  s.host.socket.closed();
  s.enter(s.ticket(CLAIM.b));
  const text = seen.join();
  for (const secret of [s.host.secret, s.players[0]!.secret, s.credential, CLAIM.b]) {
    assert.ok(text.includes(`"#${secret}"`), secret);
    assert.ok(!text.replaceAll(`"#${secret}"`, "").includes(secret), secret);
  }

  const other = setup();
  const r = other.room();
  const frames: any[] = [];
  const socket = other.relay.connect({ send: (text) => frames.push(JSON.parse(text)) > 0, ping: () => {}, close: () => {}, abort: () => {} }, { host: true })!;
  socket.receive(JSON.stringify({ v: 1, op: "hello", ticket: ok(other.relay.join("quiz", r.code)).ticket }));
  assert.equal(frames[0].code, "FORBIDDEN");
  r.host.say({ op: "close", requestId: "c" });
  assert.equal(other.clock.pending, 0);
});

test("what happened while the store failed is stored later, so a restart neither ends an active room nor brings back the departed", () => {
  let broken = false;
  const memory = new MemoryStore();
  const store = Object.assign(Object.create(memory) as Store, {
    durability: "disk", open: () => memory.open(), create: memory.create.bind(memory), snapshot: memory.snapshot.bind(memory), submitted: memory.submitted.bind(memory),
    write: ((authority, change) => {
      if (broken) throw new Error("disk full");
      return memory.write(authority, change);
    }) as Store["write"],
    remove: (room: Parameters<Store["remove"]>[0]) => {
      if (broken) throw new Error("disk full");
      memory.remove(room);
    },
  });
  const s = recoverable(2, { world: { ...setup().world, store } });
  const other = s.room();
  s.host.socket.closed(); // The deadline is stored now.
  const host = s.resume(s.sessionId, s.host);
  assert.ok(typeof host === "object");
  broken = true;
  host.say({ op: "ready", requestId: "r" });
  s.players[0]!.say({ op: "leave", requestId: "l" });
  other.host.say({ op: "close", requestId: "x" });
  assert.equal(host.take().at(-1).state, "departed"); // Play goes on regardless.
  s.wait(5_000);
  broken = false;
  s.wait(1_001);
  s.wait(16 * 60_000); // Long past the old deadline.
  const after = setup({ world: s.world });
  assert.equal(after.relay.stats.rooms, 1);
  const again = after.resume(s.sessionId, host);
  assert.ok(typeof again === "object");
  assert.deepEqual(again.take()[0].roster.map(({ member }: { member: string }) => member), ["p2"]);
});

const KEY = "key-of-a-phone-that-hears-nothing";

test("joining again with the same key is the same player, until the client has confirmed its welcome", () => {
  const { relay, enter, room } = setup();
  const r = room(0, 2);
  const unused = ok(relay.join("quiz", r.code, KEY)).ticket;
  const first = enter(ok(relay.join("quiz", r.code, KEY)).ticket);
  assert.equal(enter(unused).frames[0].code, "INVALID_CREDENTIAL"); // One ticket at a time.
  assert.equal(first.frames[0].id, "p1");
  assert.equal(relay.metrics.resumes, 0);
  // The welcome got lost.
  const second = enter(ok(relay.resume(r.sessionId, KEY)).ticket);
  assert.deepEqual([second.frames[0].id, first.closed, relay.metrics.resumes], ["p1", [4000, "REPLACED"], 1]);
  r.host.socket.closed();
  const third = enter(ok(relay.join("quiz", r.code, KEY)).ticket); // It is in already, so it need not wait for the host.
  assert.deepEqual([third.frames[0].id, third.frames[0].status], ["p1", "suspended"]);
  third.say({ op: "ping", t1: 1 });
  assert.deepEqual(relay.resume(r.sessionId, KEY), { ok: false, code: "INVALID_CREDENTIAL" });
  assert.deepEqual(relay.join("quiz", r.code, KEY), { ok: false, code: "HOST_AWAY" }); // Somebody new by now.
});

test("a seat that was asked for with a key is given up like any other when its ticket is not used", () => {
  const { relay, room, wait } = setup();
  const r = room(0, 1);
  ok(relay.join("quiz", r.code, KEY));
  wait(20_000);
  ok(relay.join("quiz", r.code, KEY)); // Starts anew.
  wait(29_999);
  assert.deepEqual(relay.join("quiz", r.code), { ok: false, code: "FULL" });
  wait(1);
  assert.deepEqual(relay.resume(r.sessionId, KEY), { ok: false, code: "INVALID_CREDENTIAL" });
  ok(relay.join("quiz", r.code));
  assert.deepEqual([relay.stats.tickets, r.host.take()], [1, []]);
});

test("a key that is too short, or that the host has, is refused", () => {
  const { relay, enter } = setup();
  const own = "key-of-the-host".padEnd(32, ".");
  const { code, ticket } = ok(relay.create("quiz", { key: own }));
  enter(ticket);
  assert.deepEqual(relay.join("quiz", code, "short"), { ok: false, code: "MALFORMED" });
  assert.deepEqual(relay.join("quiz", code, own), { ok: false, code: "INVALID_CREDENTIAL" });
});

test("a player whose welcome was lost with the relay is found by the key at the next one, and its ID is not given out again", () => {
  const before = setup();
  const r = before.room();
  before.enter(ok(before.relay.join("quiz", r.code, KEY)).ticket);
  const after = setup({ world: { ...before.world, store: before.world.store } });
  assert.equal(after.enter(ok(after.relay.join("quiz", r.code, KEY)).ticket).frames[0].id, "p1");
  const host = after.resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  host.say({ op: "ready", requestId: "r" });
  assert.equal(after.enter(ok(after.relay.join("quiz", r.code)).ticket).frames[0].id, "p2");
});

test("a seat with a key whose admission cannot be saved does not stay taken", () => {
  const s = setup();
  const r = s.room(0, 1);
  const { ticket } = ok(s.relay.join("quiz", r.code, KEY));
  const { write } = s.world.store;
  s.world.store.write = () => { throw new Error("disk full"); };
  assert.equal(s.enter(ticket).frames[0].code, "NOT_SAVED");
  s.world.store.write = write;
  assert.equal(s.enter(ok(s.relay.join("quiz", r.code, KEY)).ticket).frames[0].op, "welcome");
});

test("whoever is kicked before hearing of its welcome is told so, and is not taken for somebody who never got in", () => {
  const { relay, enter, room } = setup();
  const r = room();
  enter(ok(relay.join("quiz", r.code, KEY)).ticket);
  r.host.say({ op: "kick", requestId: "k", member: "p1" });
  assert.deepEqual(relay.resume(r.sessionId, KEY), { ok: false, code: "KICKED" });
  assert.deepEqual(relay.join("quiz", r.code, KEY), { ok: false, code: "KICKED" });
  ok(relay.join("quiz", r.code, KEY.toUpperCase())); // Coming back on purpose is allowed.
});
