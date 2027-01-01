import assert from "node:assert/strict";
import { test } from "node:test";
import { JournalStore, MemoryStore, type Store } from "../src/index.ts";
import { FakeClock, FakeDatabase, sequentialIds } from "../src/testing.ts";
import { ok, setup } from "./harness.ts";

type World = Parameters<typeof setup>[0] extends { world?: infer W } | undefined ? NonNullable<W> : never;
type Site = ReturnType<typeof setup>;
const GRACE = 15 * 60_000;

/** Two relay processes that run at the same time. `move` gives the second one rooms that the first has stored. */
const pairs: Record<string, () => { a: Site; b: Site; move: (sessions: string[]) => ReturnType<Site["relay"]["restore"]>; gone: (session: string) => boolean }> = {
  "one store": () => {
    const store = new MemoryStore();
    const world: World = { clock: new FakeClock(), ids: sequentialIds(), store };
    const [a, b] = [setup({ world }), setup({ world })];
    return { a, b, move: (sessions) => b.relay.restore(sessions), gone: (session) => store.open([session]).length === 0 };
  },
  "journals of one database": () => {
    const [clock, ids, database] = [new FakeClock(), sequentialIds(), new FakeDatabase()];
    const journal = () => new JournalStore({ clock, backend: { commit: (batch, done) => done(database.commit(batch)) } });
    const [a, b] = [setup({ world: { clock, ids, store: journal() } }), setup({ world: { clock, ids, store: journal() } })];
    const move = (sessions: string[]) => {
      const missing = sessions.filter((session) => !b.relay.rooms.some((room) => room.session === session));
      (b.world.store as JournalStore).load(database.load(missing));
      return b.relay.restore(sessions);
    };
    return { a, b, move, gone: (session) => database.load([session]).length === 0 };
  },
};

for (const [name, pair] of Object.entries(pairs)) {
  test(`${name}: a running relay restores a room with its members, groups, collections and codes`, () => {
    const { a, b, move } = pair();
    const own = b.room(1);
    const r = a.room(3);
    const [p1, p2, p3] = r.players;
    r.host.say({ op: "recovery", requestId: "rc", action: "issue" });
    const [{ credential }] = r.host.take();
    r.host.say({ op: "checkpoint", requestId: "cp", revision: 0, schema: 1, data: { round: 1 } });
    r.host.say({ op: "group", requestId: "g", member: "p2", group: "table", action: "add" });
    r.host.say({ op: "collection.create", requestId: "q", key: "k", target: "all", prompt: "?", durationMs: 60_000, kind: "choice", choices: ["x", "y"] });
    const collection = r.host.take().at(-1).collection.id;
    p2!.say({ op: "collection.submit", requestId: "s", collection, submission: "v", data: "x" });
    p1!.say({ op: "leave", requestId: "l" });

    assert.equal(b.resume(r.sessionId, p2!), "EXPIRED"); // Not here yet.
    assert.deepEqual(move([r.sessionId]), [{ session: r.sessionId, outcome: "restored", epoch: 2 }]);
    assert.deepEqual(b.relay.join("quiz", r.code), { ok: false, code: "HOST_AWAY" });
    // The resume secret is enough. Nobody enters a code.
    const back = b.resume(r.sessionId, p2!);
    assert.ok(typeof back === "object");
    const [welcome] = back.take();
    assert.deepEqual([welcome.id, welcome.epoch, welcome.status, welcome.collections[0].submitted], ["p2", 2, "suspended", [{ id: "v", choice: "x" }]]);
    assert.equal(b.resume(r.sessionId, p1!), "INVALID_CREDENTIAL"); // It had left.

    const claim = "claim-of-another-device".padEnd(32, ".");
    const host = b.enter(ok(b.relay.adopt("quiz", r.code, credential, claim)).ticket);
    const [hello] = host.take();
    assert.deepEqual([hello.generation, hello.checkpoint.revision, hello.roster], [2, 1, [{ member: "p2", state: "online", groups: ["table"] }, { member: "p3", state: "disconnected" }]]);
    assert.equal(b.resume(r.sessionId, r.host), "STALE_HOST");
    host.say({ op: "ready", requestId: "r" });
    host.say({ op: "collection.get", requestId: "c", collection });
    const poll = host.take().at(-1).collection;
    assert.deepEqual([poll.total, poll.counts, poll.closesAt], [1, { x: 1, y: 0 }, 60_000]);
    assert.equal(b.enter(ok(b.relay.join("quiz", r.code)).ticket).take()[0].id, "p4"); // No ID is given out twice.
    b.wait(60_001);
    assert.equal(host.take().at(-1).op, "collection.closed"); // Its timer runs here now.

    // The process that lost the room can neither write nor end it, and lets go.
    r.host.say({ op: "checkpoint", requestId: "z", revision: 1, schema: 1, data: "split brain" });
    assert.deepEqual([p3!.closed, a.relay.stats.rooms, b.relay.stats.rooms], [[1012, ""], 0, 2]);
    host.say({ op: "checkpoint", requestId: "z", revision: 1, schema: 1, data: { round: 2 } });
    assert.deepEqual(host.take().at(-1), { v: 1, op: "ack", requestId: "z", revision: 2 });
    own.host.say({ op: "send", to: "all", event: "x", data: 1 }); // What ran here before is not disturbed.
    assert.equal(own.players[0]!.take().at(-1).event, "x");
  });

  test(`${name}: moving a room does not extend the time it waits for its host`, () => {
    const { a, b, move, gone } = pair();
    const [waiting, active, late] = [a.room(), a.room(), a.room()];
    late.host.socket.closed();
    a.wait(60_000);
    waiting.host.socket.closed();
    const left = 1_000;
    a.relay.end(late.sessionId, "CLOSED");
    a.wait(GRACE - left);
    assert.deepEqual(move([waiting.sessionId, active.sessionId, late.sessionId]).map(({ outcome }) => outcome), ["restored", "restored", "missing"]);
    b.wait(left - 1);
    assert.equal(b.relay.stats.rooms, 2);
    b.wait(1);
    assert.deepEqual(b.relay.rooms.map(({ session }) => session), [active.sessionId]); // It was active, so it gets the full time.
    assert.ok(gone(waiting.sessionId));
    b.wait(GRACE - left - 1);
    assert.equal(b.relay.stats.rooms, 1);
    b.wait(1);
    assert.equal(b.relay.stats.rooms, 0);
  });

  test(`${name}: a room that is live here stays as it is, and one that nobody has is missing`, () => {
    const { b, move } = pair();
    const live = b.room(1);
    const pending = ok(b.relay.create("quiz"));
    assert.deepEqual(move([live.sessionId, "nobody", pending.sessionId, live.sessionId]), [
      { session: live.sessionId, outcome: "live", epoch: 1 }, { session: "nobody", outcome: "missing" }, { session: pending.sessionId, outcome: "live", epoch: 1 },
    ]);
    live.host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 });
    assert.equal(live.host.take().at(-1).op, "ack"); // It has not fenced itself out.
    assert.equal(live.players[0]!.closed, undefined);
    live.host.say({ op: "close", requestId: "x" });
    assert.deepEqual(move([live.sessionId]), [{ session: live.sessionId, outcome: "missing" }]);
    b.relay.stop();
    assert.throws(() => b.relay.restore([live.sessionId]), /stopped/);
  });
}

test("a room whose time to wait for a host is over is removed instead", () => {
  const store = new MemoryStore();
  const b = setup({ world: { clock: new FakeClock(), ids: sequentialIds(), store } });
  const room = { app: "quiz", capacity: 9, joined: 0, epoch: 4, generation: 1, recovery: null, retired: [] };
  store.create({ ...room, session: "over", code: "OVER", deadline: b.clock.wall() }, []);
  store.create({ ...room, session: "just", code: "JUST", deadline: b.clock.wall() + 1 }, []);
  store.create({ ...room, session: "other", code: "OTHER", deadline: null }, []);
  assert.deepEqual(b.relay.restore(["over", "just"]), [{ session: "over", outcome: "expired" }, { session: "just", outcome: "restored", epoch: 5 }]);
  assert.deepEqual(b.relay.restore(["over"]), [{ session: "over", outcome: "missing" }]);
  assert.deepEqual(store.open(["other"]).map(({ room }) => room.epoch), [5]); // Nobody touched what was not named.
});

test("restored rooms may exceed the room limit, and a code that is in use here stays with its room", () => {
  const store = new MemoryStore();
  const b = setup({ world: { clock: new FakeClock(), ids: sequentialIds(["SAME22"]), store }, limits: { rooms: 1 } });
  const here = b.room();
  store.create({ session: "moved", app: "quiz", code: here.code, capacity: 9, joined: 1, epoch: 1, generation: 1, deadline: null, recovery: null, retired: [] },
    [{ id: "host", secrets: ["#h"], groups: [] }, { id: "p1", secrets: ["#p"], groups: [] }]);
  assert.equal(b.relay.restore(["moved"])[0]!.outcome, "restored");
  assert.equal(b.relay.stats.rooms, 2);
  assert.deepEqual(b.relay.create("quiz"), { ok: false, code: "FULL" });
  assert.equal(ok(b.relay.join("quiz", here.code)).sessionId, here.sessionId);
  const host = b.resume("moved", { secret: "h" });
  assert.ok(typeof host === "object");
  assert.equal(host.take()[0].status, "restoring");
  assert.ok(typeof b.resume("moved", { secret: "p" }) === "object");
  host.say({ op: "close", requestId: "x" });
  assert.equal(b.relay.locate("quiz", here.code), here.sessionId);
  b.relay.restore([here.sessionId]);
  b.relay.stop();
  assert.equal(b.clock.pending, 0);
});

test("a room that has ended here does not come back while the store refuses to remove it", () => {
  let broken = false;
  const memory = new MemoryStore();
  const store = Object.assign(Object.create(memory) as Store, {
    durability: "disk", open: memory.open.bind(memory), create: memory.create.bind(memory), write: memory.write.bind(memory), snapshot: memory.snapshot.bind(memory),
    remove: (room: Parameters<Store["remove"]>[0]) => {
      if (broken) throw new Error("disk full");
      memory.remove(room);
    },
  });
  const s = setup({ world: { clock: new FakeClock(), ids: sequentialIds(), store } });
  const { sessionId } = s.room();
  broken = true;
  s.relay.end(sessionId, "CLOSED");
  const missing = [{ session: sessionId, outcome: "missing" }];
  assert.deepEqual(s.relay.restore([sessionId]), missing);
  s.wait(1_500);
  assert.deepEqual(s.relay.restore([sessionId]), missing);
  broken = false;
  assert.deepEqual(s.relay.restore([sessionId]), missing);
  assert.deepEqual([memory.open(), s.clock.pending], [[], 0]);
});

test("a journal lets a later epoch replace a room it had lost without noticing, and ignores anything older", () => {
  const { clock, ids } = setup().world;
  const database = new FakeDatabase();
  const waiting: (() => void)[] = [];
  let slow = false;
  const store = new JournalStore({ clock, backend: { commit: (batch, done) => {
    const answer = () => done(database.commit(batch));
    if (slow) waiting.push(answer);
    else answer();
  } } });
  const s = setup({ world: { clock, ids, store } });
  const r = s.room(1);
  store.load([{ room: { session: r.sessionId, app: "quiz", code: r.code, capacity: 9, joined: 0, epoch: 1, generation: 1, deadline: null, recovery: null, retired: [] }, members: [], collections: [], snapshots: [], responses: [], version: 0 }]);
  assert.deepEqual(s.relay.restore([r.sessionId]), [{ session: r.sessionId, outcome: "live", epoch: 1 }]);

  slow = true;
  r.host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: "never confirmed" });
  r.host.say({ op: "checkpoint", requestId: "d", revision: 1, schema: 1, data: "nor this" });
  let drained = 0;
  store.drained(() => void drained++);
  store.load(database.load([r.sessionId]));
  assert.deepEqual([r.host.closed, r.host.take(), s.relay.stats.rooms, drained], [[1012, ""], [], 0, 1]);
  const old = waiting.splice(0);
  assert.deepEqual(s.relay.restore([r.sessionId]), [{ session: r.sessionId, outcome: "restored", epoch: 2 }]);
  const own = waiting.splice(0); // The new deadline.
  for (const answer of old) answer(); // Refused by the database, which says nothing about the new epoch.
  assert.equal(s.relay.stats.rooms, 1);
  slow = false;
  for (const answer of own) answer();
  const host = s.resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  assert.equal(host.take()[0].checkpoint, undefined);
  host.say({ op: "checkpoint", requestId: "e", revision: 0, schema: 1, data: 1 });
  assert.equal(host.take().at(-1).op, "ack");
  assert.deepEqual(database.load([r.sessionId]).map(({ room, snapshots }) => [room.epoch, snapshots.length]), [[3, 1]]);
});

test("a room whose end is still being committed stays ended when it is taken over again, unless another process had it", () => {
  for (const [takeovers, busy] of [[1, false], [1, true], [2, false]] as const) {
    const { clock, ids } = setup().world;
    const database = new FakeDatabase();
    const waiting: (() => void)[] = [];
    let slow = false;
    const store = new JournalStore({ clock, backend: { commit: (batch, done) => {
      const answer = () => done(database.commit(batch));
      if (slow) waiting.push(answer);
      else answer();
    } } });
    const s = setup({ world: { clock, ids, store } });
    const r = s.room(1);
    slow = true;
    if (busy) r.host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 }); // The removal has to wait for it.
    r.host.say({ op: "close", requestId: "x" });
    for (let i = 1; i < takeovers; i++) database.load();
    store.load(database.load());
    const alone = takeovers === 1;
    assert.equal(s.relay.restore([r.sessionId])[0]!.outcome, alone ? "missing" : "restored");
    assert.equal(r.players[0]!.take().length, 0);
    for (let next; (next = waiting.shift()); ) next();
    assert.equal(s.relay.stats.rooms, alone ? 0 : 1);
    assert.equal(database.load().length, alone ? 0 : 1);
    if (!alone) continue;
    assert.equal(s.relay.locate("quiz", r.code), undefined);
    // Those who wait hear that it is over, but never that the lost checkpoint was saved.
    const heard = r.host.take().filter(({ op, requestId }) => op === "ack" && requestId === "c");
    assert.deepEqual(heard, []);
    if (!busy) assert.deepEqual(r.players[0]!.closed, [4000, "CLOSED"]);
    s.wait(10_000);
    assert.equal(s.clock.pending, 0);
  }
});

test("a room that ended here, moved on and then expired is no longer located here", () => {
  const { clock, ids } = setup().world;
  const database = new FakeDatabase();
  let slow = false;
  const store = new JournalStore({ clock, backend: { commit: (batch, done) => void (slow || done(database.commit(batch))) } });
  const s = setup({ world: { clock, ids, store } });
  const r = s.room();
  slow = true;
  s.relay.end(r.sessionId, "CLOSED");
  assert.equal(s.relay.locate("quiz", r.code), r.sessionId);
  slow = false;
  database.load();
  store.load(database.load().map((row) => ({ ...row, room: { ...row.room, deadline: clock.wall() } })));
  assert.deepEqual(s.relay.restore([r.sessionId]), [{ session: r.sessionId, outcome: "expired" }]);
  assert.equal(s.relay.locate("quiz", r.code), undefined);
  assert.equal(database.load().length, 0);
});

test("a room that was ended here but lived on elsewhere ends in its own way once it is back", () => {
  const world: World = { clock: new FakeClock(), ids: sequentialIds(), store: new MemoryStore() };
  const [a, b] = [setup({ world }), setup({ world })];
  const r = a.room(1);
  b.relay.restore([r.sessionId]);
  r.host.say({ op: "close", requestId: "c" }); // Too late: the room has another owner.
  assert.equal(a.relay.restore([r.sessionId])[0]!.outcome, "restored");
  assert.equal(typeof a.resume(r.sessionId, r.players[0]!), "object");
  a.wait(GRACE);
  assert.equal(a.resume(r.sessionId, r.players[0]!), "EXPIRED");
});
