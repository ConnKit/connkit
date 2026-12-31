import assert from "node:assert/strict";
import { test } from "node:test";
import { JournalStore, Relay, Stalled, type Backend, type Batch, type Outcome } from "../src/index.ts";
import { FakeClock, FakeDatabase, sequentialIds, type Fate } from "../src/testing.ts";
import { ok, setup } from "./harness.ts";

/** A database that commits only when told to. */
function manual() {
  const database = new FakeDatabase();
  const waiting: { batch: Batch; done: (outcome: Outcome) => void }[] = [];
  const backend: Backend = { commit: (batch, done) => void waiting.push({ batch, done }) };
  const { clock, ids } = setup().world;
  const store = new JournalStore({ clock, backend });
  const s = setup({ world: { clock, ids, store } });
  /** Commits everything, including what becomes due meanwhile. */
  const commit = () => {
    for (let next; (next = waiting.shift()); ) next.done(database.commit(next.batch));
  };
  /** A room whose sockets commit as they arrive. */
  const room = (players: number) => {
    const allocated = ok(s.relay.create("quiz"));
    const enter = (ticket: string) => {
      const peer = s.dial();
      peer.say({ op: "hello", ticket });
      assert.deepEqual(peer.frames, [], "no welcome before the commit");
      commit();
      const secret = peer.take()[0].resume as string;
      peer.say({ op: "ping", t1: 0 }); // Drops the older secret.
      commit();
      peer.take();
      return Object.assign(peer, { secret });
    };
    const host = enter(allocated.ticket);
    const joined = Array.from({ length: players }, () => enter(ok(s.relay.join("quiz", allocated.code)).ticket));
    host.take();
    return { ...allocated, host, players: joined, enter };
  };
  return { ...s, database, waiting, commit, store, room };
}

test("nothing that depends on a commit is sent before it, and everything is afterwards", () => {
  const s = manual();
  const { host, players: [ada, bob, cy], sessionId, code } = s.room(3);
  type Peer = ReturnType<typeof s.dial>;
  const all: Record<string, Peer> = { host, ada: ada!, bob: bob!, cy: cy! };
  const ops = () => Object.fromEntries(Object.entries(all).map(([name, peer]) => [name, peer.take().map(({ op, code: reason, state }) => reason ?? (op === "presence" ? state : op))]).filter(([, seen]) => seen!.length));
  const expect = (act: () => void, after: object) => {
    act();
    assert.deepEqual(ops(), {}, "before");
    s.commit();
    assert.deepEqual(ops(), after);
  };
  const ask = (peer: Peer, frame: object) => () => peer.say({ requestId: "r", ...frame });
  expect(ask(host, { op: "checkpoint", revision: 0, schema: 1, data: 1 }), { host: ["ack"] });
  expect(ask(host, { op: "state", revision: 0, schema: 1, data: 1 }), { host: ["ack"], ada: ["state"], bob: ["state"], cy: ["state"] });
  expect(ask(host, { op: "recovery", action: "issue" }), { host: ["credential"] });
  expect(ask(host, { op: "group", member: "p1", group: "g", action: "add" }), { host: ["ack"] });
  expect(ask(host, { op: "collection.create", key: "k", target: "all", prompt: 1, durationMs: 60_000, kind: "choice", choices: ["a", "b"] }),
    { host: ["collection"], ada: ["collection.opened"], bob: ["collection.opened"], cy: ["collection.opened"] });
  const vote = (peer: Peer) => ask(peer, { op: "collection.submit", collection: "col1", submission: "x", data: "a" });
  expect(vote(ada!), { ada: ["receipt"] });
  // Asking is no write, but the answer counts a vote that is not safe yet.
  expect(() => {
    vote(bob!)();
    ask(host, { op: "collection.get", collection: "col1" })();
  }, { host: ["collection"], bob: ["receipt"] });
  expect(ask(host, { op: "collection.close", collection: "col1" }), { host: ["collection"], ada: ["collection.closed"], bob: ["collection.closed"], cy: ["collection.closed"] });
  expect(ask(host, { op: "kick", member: "p3" }), { host: ["departed", "ack"], cy: ["KICKED"] });
  assert.deepEqual(cy!.closed, [4000, "KICKED"]);
  expect(ask(bob!, { op: "leave" }), { host: ["departed"], bob: ["ack"] });
  expect(() => host.socket.closed(), { ada: ["hostStatus"] });

  const back = s.dial();
  Object.assign(all, { host: back });
  expect(() => back.say({ op: "hello", ticket: ok(s.relay.resume(sessionId, host.secret)).ticket }), { host: ["welcome"] });
  expect(ask(back, { op: "transfer" }), { host: ["credential"] });
  back.say({ op: "transfer", requestId: "t" });
  s.commit();
  const { credential } = back.take()[0];
  const next = s.dial();
  Object.assign(all, { next });
  expect(() => next.say({ op: "hello", ticket: ok(s.relay.adopt("quiz", code, credential, "c".repeat(32))).ticket }), { host: ["STALE_HOST"], next: ["welcome"] });
  expect(ask(next, { op: "ready" }), { next: ["ack"], ada: ["hostStatus"] });
  ask(next, { op: "close" })();
  assert.deepEqual([ops(), s.relay.locate("quiz", code)], [{}, sessionId]); // Whoever asks for the code has to wait as well.
  s.commit();
  assert.deepEqual([ops(), s.database.load(), s.relay.locate("quiz", code)], [{ next: ["ack"], ada: ["CLOSED"] }, [], undefined]);
  assert.equal(s.clock.pending, 0);
});

test("whoever leaves or loses its host while the store is behind hears of it once it is stored, not before", () => {
  const s = manual();
  const { host, players: [ada, bob] } = s.room(2);
  host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 });
  s.wait(5_100);
  ada!.say({ op: "leave", requestId: "l" });
  host.socket.closed();
  const { done, batch } = s.waiting.shift()!;
  done(s.database.commit(batch)); // The checkpoint, and nothing else.
  assert.deepEqual([ada!.take(), bob!.take()], [[], []]);
  s.commit();
  assert.deepEqual([ada!.take()[0].op, bob!.take()[0].op], ["ack", "hostStatus"]);
  const [{ room, members }] = s.database.load() as [ReturnType<FakeDatabase["load"]>[number]];
  assert.deepEqual([room.deadline === null, members.map(({ id }) => id)], [false, ["host", "p2"]]);
});

test("a message to a group reaches a new member once its membership is stored, and others at once", () => {
  const s = manual();
  const { host, players: [ada, bob] } = s.room(2);
  host.say({ op: "group", requestId: "1", member: "p2", group: "g", action: "add" });
  s.commit();
  host.say({ op: "group", requestId: "2", member: "p1", group: "g", action: "add" });
  host.say({ op: "send", event: "e", data: 1, to: { group: "g" } });
  assert.deepEqual([ada!.take().length, bob!.take().length], [0, 1]);
  s.commit();
  assert.deepEqual(ada!.take().map(({ op }) => op), ["message"]);
});

test("frames keep their order if a commit is done at once", () => {
  const database = new FakeDatabase();
  const { clock, ids } = setup().world;
  let first: (() => void) | undefined;
  const store = new JournalStore({ clock, backend: { commit: (batch, done) => {
    if (batch.version === 0) first = () => done(database.commit(batch));
    else done(database.commit(batch));
  } } });
  const s = setup({ world: { clock, ids, store } });
  const host = s.dial();
  host.say({ op: "hello", ticket: ok(s.relay.create("quiz")).ticket });
  host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 });
  first!();
  assert.deepEqual(host.take().map(({ op }) => op), ["welcome", "ack"]);
});

test("a client that asks for more than it can be told waits neither for ever nor in memory", () => {
  const s = manual();
  const { host } = s.room(0);
  let waiting = 0;
  const settled = s.store.settled.bind(s.store);
  s.store.settled = (session, then) => {
    waiting++;
    const cancel = settled(session, () => {
      waiting--;
      then();
    });
    return () => {
      waiting--;
      cancel();
    };
  };
  host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: "x".repeat(100_000) });
  for (let i = 0; i < 9; i++) host.say({ op: "load", requestId: `l${i}`, kind: "checkpoint" });
  assert.deepEqual([host.link.aborted, waiting], [false, 10]);
  for (let i = 0; i < 3; i++) host.say({ op: "load", requestId: `m${i}`, kind: "checkpoint" });
  assert.deepEqual([host.link.aborted, waiting], [true, 0]);
});

test("live traffic does not wait for the store, except behind frames of the same connection that do", () => {
  const s = manual();
  const { host, players: [ada, bob] } = s.room(2);
  host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 });
  host.say({ op: "ping", t1: 5 });
  host.say({ op: "send", to: "all", event: "x", data: 1 });
  ada!.say({ op: "send", event: "y", data: 2 });
  assert.deepEqual([host.take().map(({ op }) => op), ada!.take().map(({ op }) => op), bob!.take().map(({ op }) => op)], [["pong"], ["message"], ["message"]]);
  s.clock.advance(100);
  s.commit();
  const [ack, message] = host.take();
  assert.deepEqual([ack.op, message.op, message.receivedAt], ["ack", "message", 0]); // Stamped when it was read.
});

test("a room that cannot store anything for long lets its clients go, and is whole once the database is back", () => {
  const s = manual();
  const { host, players: [ada, bob], sessionId, code } = s.room(2);
  bob!.say({ op: "leave", requestId: "l" }); // Accepted before anyone knew.
  s.wait(4_000);
  assert.deepEqual([bob!.take(), bob!.link.aborted], [[], false]);
  s.wait(1_500);
  assert.deepEqual([bob!.take(), bob!.link.aborted], [[], true]); // Told nothing, rather than something that may not hold.
  assert.equal(host.link.aborted, true); // It was owed the news that Bob left.
  host.socket.closed();
  const again = s.dial();
  again.say({ op: "hello", ticket: ok(s.relay.resume(sessionId, host.secret)).ticket });
  assert.deepEqual([again.take()[0].code, ada!.link.aborted], ["NOT_SAVED", false]);
  s.wait(5_000);
  assert.deepEqual([ada!.take(), ada!.link.aborted], [[], true]); // It waited to hear that the host was gone.
  ada!.socket.closed();
  assert.throws(() => s.store.write({ session: sessionId, epoch: 1, generation: 1 }, () => {}), Stalled);
  s.commit();
  assert.deepEqual(s.store.backlog, { rooms: 0, oldestMs: 0 });
  const [row] = s.database.load();
  assert.deepEqual([row!.room.code, row!.members.map(({ id }) => id), row!.room.deadline !== null], [code, ["host", "p1"], true]);
});

test("players who owe the store nothing play on through a short outage of it", () => {
  const s = manual();
  const { host, players: [ada, bob] } = s.room(2);
  ada!.say({ op: "collection.submit", requestId: "s", collection: "none", submission: "x", data: 1 });
  s.commit();
  ada!.take();
  // Bob's connection breaks. Its new secret cannot be stored, and nobody else has to wait for that.
  const back = s.dial();
  back.say({ op: "hello", ticket: ok(s.relay.resume(s.relay.rooms[0]!.session, bob!.secret)).ticket });
  host.take();
  s.wait(3_000);
  host.say({ op: "send", to: { member: "p1" }, event: "x", data: 1 });
  assert.equal(ada!.take().at(-1).event, "x");
  assert.deepEqual(back.take(), []);
});

test("a room that turns out to belong to another process is let go, with nothing that was waiting", () => {
  const s = manual();
  const { host, players: [ada], sessionId } = s.room(1);
  const other = s.room(0);
  s.database.load(); // By another process.
  host.say({ op: "checkpoint", requestId: "c", revision: 0, schema: 1, data: 1 });
  host.say({ op: "kick", requestId: "k", member: "p1" });
  s.commit();
  assert.deepEqual([host.take(), host.closed, ada!.take().length], [[], [1012, ""], 0]);
  assert.deepEqual([s.relay.rooms.map(({ session }) => session), s.relay.resume(sessionId, host.secret)], [[other.sessionId], { ok: false, code: "EXPIRED" }]);
  assert.deepEqual(s.database.load().map(({ snapshots, version }) => [snapshots.length, version]), [[0, 2], [0, 1]]);
  other.host.socket.closed();
  s.commit();
  assert.equal(s.relay.stats.rooms, 0);
  s.clock.advance(5_000);
  assert.deepEqual([ada!.link.aborted, ada!.take(), s.clock.pending], [true, [], 0]); // Kicked or not, it has to ask the other process.
});

test("whatever a client was told survives a crash at any moment, with commits that fail or only seem to", () => {
  for (let seed = 1; seed <= 300; seed++) {
    let state = seed * 7919;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const clock = new FakeClock();
    const ids = sequentialIds();
    const database = new FakeDatabase();
    const fate = (): Fate => (random() < 0.1 ? "fails" : random() < 0.1 ? "lost-answer" : "works");
    const boot = () => setup({ world: { clock, ids, store: new JournalStore({ clock, loaded: database.load(), backend: database.backend(clock, () => random() * 20, fate) }) } });
    const s = boot();
    const { sessionId, ticket, code } = ok(s.relay.create("quiz"));
    const dial = (ticket: string) => {
      const peer = s.dial();
      peer.say({ op: "hello", ticket });
      return peer;
    };
    const host = dial(ticket);
    const peers = [host];
    clock.advance(2_000);
    host.say({ op: "collection.create", requestId: "q", key: "k", target: "all", prompt: 1, durationMs: 600_000, kind: "payload", maxBytes: 9, maxPerMember: 99 });
    clock.advance(2_000);
    const collection = host.frames.find(({ op }) => op === "collection")?.collection.id as string;
    let revision = 0;
    const kicks = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const peer = peers[Math.floor(random() * peers.length)]!;
      const dice = random();
      if (dice < 0.2) {
        const joined = s.relay.join("quiz", code);
        if (joined.ok) peers.push(dial(joined.ticket));
      } else if (dice < 0.4) host.say({ op: "checkpoint", requestId: `c${revision}`, revision: revision++, schema: 1, data: revision });
      else if (dice < 0.45) {
        kicks.add(`p${i % 6}`);
        host.say({ op: "kick", requestId: `k-p${i % 6}`, member: `p${i % 6}` });
      }
      else if (dice < 0.6) host.say({ op: "group", requestId: `g-p${i % 6}`, member: `p${i % 6}`, group: "g", action: "add" });
      else if (peer !== host) peer.say({ op: "collection.submit", requestId: `s${i}`, collection, submission: `x${i}`, data: i });
      clock.advance(random() * 8);
    }
    // The process is gone. What it had sent to the database may still arrive there, and nothing else.
    const told = peers.map(({ frames }) => [...frames]);
    const [row] = database.load();
    const members = new Map(row!.members.map((member) => [member.id, member]));
    const kicked = new Set(told[0]!.flatMap(({ op, requestId }) => (op === "ack" && requestId.startsWith("k-") ? [requestId.slice(2)] : [])));
    const saved = Math.max(0, ...told[0]!.flatMap((frame) => (frame.op === "ack" && frame.revision) || []));
    assert.ok((row!.snapshots[0]?.record.revision ?? 0) >= saved, `seed ${seed}: checkpoint`);
    for (const { op, requestId } of told[0]!) if (op === "ack" && requestId.startsWith("g-") && !kicked.has(requestId.slice(2))) assert.deepEqual(members.get(requestId.slice(2))?.groups ?? ["g"], ["g"]);
    for (const id of kicked) assert.ok(!members.has(id), `seed ${seed}: ${id} was kicked`);
    for (const frames of told) for (const frame of frames) {
      if (frame.op === "receipt") assert.ok(row!.responses.some(({ record }) => record.submission === frame.receipt.id), `seed ${seed}: receipt`);
      if (frame.op === "welcome" && !kicks.has(frame.id)) assert.ok(members.get(frame.id)?.secrets.includes(`#${frame.resume}`), `seed ${seed}: welcome`);
    }
    assert.deepEqual(row!.responses.map(({ record }) => record.seq), row!.responses.map((_, i) => i + 1), `seed ${seed}: no gap`);
    assert.equal(row!.collections[0]?.total ?? 0, row!.responses.length);
    assert.equal(row!.room.session, sessionId);
  }
});

test("after all commits the database has exactly what the relay has", () => {
  for (let seed = 1; seed <= 100; seed++) {
    let state = seed * 104729;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const clock = new FakeClock();
    const database = new FakeDatabase();
    const store = new JournalStore({ clock, backend: database.backend(clock, () => random() * 9, () => (random() < 0.2 ? "fails" : random() < 0.2 ? "lost-answer" : "works")) });
    const authority = { session: "s", epoch: 1, generation: 1 };
    store.create({ ...authority, app: "a", code: "C", capacity: 1, joined: 0, deadline: null, recovery: null, retired: [] }, []);
    const collection = (total: number) => ({ id: "c", key: "k", target: "all", prompt: 1, kind: { kind: "payload", maxBytes: 1, maxPerMember: 1 }, status: "open", closesAt: 1, expiresAt: null, revision: total, total, bytes: 0, counts: [] }) as const;
    let [seq, joined] = [0, 0];
    const members = new Map<string, string>();
    for (let i = 0; i < 60; i++) {
      store.write(authority, (tx) => {
        const id = `p${Math.floor(random() * 5)}`;
        if (random() < 0.4) tx.member({ id, secrets: [String(i)], groups: [] }), members.set(id, String(i));
        else if (random() < 0.4) tx.removeMember(id), members.delete(id);
        if (random() < 0.3) tx.respond("c", { seq: ++seq, member: "p", submission: String(i), data: "1", at: 1 }), tx.collection(collection(seq));
        if (random() < 0.05) tx.removeResponses("c"), seq = 0;
        if (random() < 0.3) tx.room({ joined: ++joined });
      });
      if (random() < 0.5) clock.advance(random() * 10);
    }
    let drained = false;
    store.drained(() => void (drained = true));
    clock.advance(60_000);
    const [row] = database.load();
    assert.ok(drained);
    assert.deepEqual([row!.room.joined, new Map(row!.members.map(({ id, secrets }) => [id, secrets[0]])), row!.responses.length], [joined, members, seq], `seed ${seed}`);
    assert.deepEqual(row!.responses.map(({ record }) => record), store.responses("s", "c", 0, 99, 99));
  }
});

test("the creator can repeat a request whose answer or welcome was lost, and nobody can afterwards", () => {
  const s = setup();
  const key = "k".repeat(32);
  assert.deepEqual(s.relay.create("quiz", { key: "short" }), { ok: false, code: "MALFORMED" });
  const first = ok(s.relay.create("quiz", { key }));
  const second = ok(s.relay.create("quiz", { key }));
  assert.deepEqual([second.sessionId, s.relay.stats], [first.sessionId, { rooms: 1, tickets: 1, strangers: 0 }]);
  assert.equal(s.enter(first.ticket).frames[0].code, "INVALID_CREDENTIAL");
  const lost = s.enter(second.ticket);
  assert.equal(lost.frames[0].op, "welcome");
  const third = ok(s.relay.create("quiz", { key }));
  const host = s.enter(third.ticket);
  assert.deepEqual([third.sessionId, host.frames[0].op, lost.closed], [first.sessionId, "welcome", [4000, "REPLACED"]]);
  host.say({ op: "ping", t1: 0 });
  assert.notEqual(ok(s.relay.create("quiz", { key })).sessionId, first.sessionId); // Another room, not a way in.
  assert.notEqual(ok(s.relay.create("cards", { key })).sessionId, first.sessionId);
  s.clock.advance(30_000);
  assert.equal(s.relay.stats.rooms, 1); // Those nobody came to are gone.
});

test("a chosen code is taken until its room ends, in its own application only", () => {
  const { relay } = setup();
  const party = ok(relay.create("quiz", { code: " party " }));
  assert.equal(party.code, "PARTY");
  assert.deepEqual([relay.create("quiz", { code: "PARTY" }), relay.create("quiz", { code: "no" })], [{ ok: false, code: "CODE_TAKEN" }, { ok: false, code: "MALFORMED" }]);
  ok(relay.create("cards", { code: "PARTY" }));
  assert.equal(relay.end(party.sessionId, "CLOSED"), true);
  assert.equal(relay.end(party.sessionId, "CLOSED"), false);
  ok(relay.create("quiz", { code: "PARTY" }));
});

test("usage counts every socket, accepted message and delivered byte once", () => {
  const { clock, ids, store } = setup().world;
  const seen = { online: 0, peak: 0, accepted: 0, bytes: 0 };
  const relay = new Relay({ clock, ids, store, usage: {
    connected: () => void (seen.peak = Math.max(seen.peak, ++seen.online)), disconnected: () => void seen.online--,
    accepted: () => void seen.accepted++, delivered: (_, bytes) => void (seen.bytes += bytes),
  } });
  let sent = 0;
  const dial = (ticket: string) => {
    const socket = relay.connect({ send: (text) => (sent += Buffer.byteLength(text)) > 0, ping: () => {}, close: () => {}, abort: () => {} })!;
    socket.receive(JSON.stringify({ v: 1, op: "hello", ticket }));
    return { ...socket, say: (frame: object) => socket.receive(JSON.stringify({ v: 1, ...frame })) };
  };
  const { ticket, code } = ok(relay.create("quiz"));
  const host = dial(ticket);
  const [a, b] = [1, 2].map(() => dial(ok(relay.join("quiz", code)).ticket));
  host.say({ op: "send", to: "all", event: "é", data: "ü" });
  a!.say({ op: "send", event: "x", data: 1 });
  a!.say({ op: "send", event: "x", data: 1, to: "all" }); // Refused.
  assert.deepEqual([seen.accepted, seen.online, seen.bytes], [2, 3, sent]);
  b!.closed();
  host.say({ op: "close", requestId: "c" });
  a!.closed();
  assert.deepEqual([seen.online, seen.peak, seen.bytes], [0, 3, sent]);
});
