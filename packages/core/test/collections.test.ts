import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIMITS, type CollectionLimits } from "../src/index.ts";
import { ok, setup } from "./harness.ts";

type Peer = ReturnType<ReturnType<typeof setup>["enter"]>;
const POLL = { kind: "choice", choices: ["a", "b", "__proto__"] };
const BOX = { kind: "payload", maxBytes: 100, maxPerMember: 3 };

function open(players: number, limits: Partial<CollectionLimits> = {}) {
  const s = setup({ limits: { collections: { ...DEFAULT_LIMITS.collections, ...limits } } });
  const r = s.room(players);
  let requests = 0;
  /** The last answer. Everything pushed before it stays in `frames` of the others. */
  const ask = (peer: Peer, frame: object) => {
    peer.say({ requestId: `q${++requests}`, ...frame });
    const answer = peer.frames.pop();
    assert.equal(answer.requestId, `q${requests}`);
    return answer;
  };
  const create = (kind: object, target: unknown = "all", durationMs = 60_000, key = `k${++requests}`) => ask(r.host, { op: "collection.create", key, target, prompt: "?", durationMs, ...kind });
  const submit = (peer: Peer, collection: string, submission: string, data: unknown) => {
    const answer = ask(peer, { op: "collection.submit", collection, submission, data });
    return answer.code ?? answer.receipt;
  };
  const get = (collection: string, extra = {}) => ask(r.host, { op: "collection.get", collection, ...extra });
  const read = (collection: string, extra = {}) => ask(r.host, { op: "collection.read", collection, limit: 100, ...extra });
  const close = (collection: string) => ask(r.host, { op: "collection.close", collection });
  return { ...s, ...r, ask, create, submit, get, read, close };
}

test("a poll counts one immutable choice per member, and pushes nothing to the host", () => {
  const { host, players, create, submit, get, close } = open(3);
  const [p1, p2, p3] = players as [Peer, Peer, Peer];
  const { collection } = create(POLL);
  assert.deepEqual([collection.counts, collection.total, collection.status], [JSON.parse('{"a":0,"b":0,"__proto__":0}'), 0, "open"]);
  assert.deepEqual(p1.take(), [{ v: 1, op: "collection.opened", collection: { id: "col1", prompt: "?", closesAt: 60_000, submitted: [], ...POLL } }]);

  assert.deepEqual(submit(p1, "col1", "x", "b"), { id: "x", choice: "b" });
  assert.deepEqual(submit(p1, "col1", "x", "b"), { id: "x", choice: "b" }); // A retry.
  assert.deepEqual([submit(p1, "col1", "x", "a"), submit(p1, "col1", "y", "a"), submit(p2, "col1", "x", "c"), submit(p2, "col1", "x", 1)],
    ["CONFLICT", "ALREADY_SUBMITTED", "MALFORMED", "MALFORMED"]);
  assert.deepEqual(submit(p2, "col1", "x", "__proto__"), { id: "x", choice: "__proto__" }); // Another member's IDs do not collide.
  assert.deepEqual(host.take(), []);
  const now = get("col1").collection;
  assert.deepEqual([now.counts, now.total, now.revision], [JSON.parse('{"a":0,"b":1,"__proto__":1}'), 2, 3]);
  assert.equal(get("col1", { ifRevision: 3 }).collection, null);

  const final = close("col1").collection;
  assert.deepEqual([final.total, final.status, close("col1").collection], [2, "closed", final]);
  assert.deepEqual([submit(p3, "col1", "z", "a"), submit(p1, "col1", "x", "b")], ["COLLECTION_CLOSED", { id: "x", choice: "b" }]);
  assert.deepEqual(p3.take(), [{ v: 1, op: "collection.opened", collection: { id: "col1", prompt: "?", closesAt: 60_000, submitted: [], ...POLL } }, { v: 1, op: "collection.closed", collection: "col1" }]);
});

test("responses are read in order of commit, in pages with an end, and only with their own cursors", () => {
  const { players, create, submit, read, close } = open(4);
  create(BOX);
  create(BOX);
  for (let i = 0; i < 3; i++) for (const player of players) submit(player, "col1", `s${i}`, { i });
  const first = read("col1", { limit: 5 });
  assert.deepEqual(first.items.map(({ id }: any) => id), ["p1/s0", "p2/s0", "p3/s0", "p4/s0", "p1/s1"]);
  assert.deepEqual([first.items[0].data, first.items[0].member, first.hasMore], [{ i: 0 }, "p1", true]);
  submit(players[0]!, "col2", "late", 1);
  const rest = read("col1", { after: first.next, until: first.highWater });
  assert.deepEqual([rest.items.length, rest.hasMore, rest.next], [7, false, first.highWater]);
  const empty = read("col1", { after: rest.next });
  assert.deepEqual([empty.items, empty.next, empty.hasMore], [[], rest.next, false]);
  assert.deepEqual({ ...read("col1", { after: first.next, until: first.highWater }), requestId: rest.requestId }, rest); // Repeatable.
  for (const after of ["col2.1", "col1.99", "col1.-1", "col1.1.0", "col1.", "nonsense"]) assert.equal(read("col1", { after }).code, "MALFORMED", after);
  assert.equal(submit(players[0]!, "col1", "s3", 1), "ALREADY_SUBMITTED");
  assert.equal(close("col1").collection.cursor, first.highWater);
});

test("a page stops at its size as well as its count", () => {
  const { players, create, submit, read } = open(1, { pageBytes: 400 });
  create(BOX);
  for (let i = 0; i < 3; i++) submit(players[0]!, "col1", `s${i}`, "x".repeat(98));
  let after: string | undefined;
  const sizes = [];
  for (let more = true; more;) {
    const page = read("col1", after ? { after } : {});
    sizes.push(page.items.length);
    ({ next: after, hasMore: more } = page);
  }
  assert.deepEqual(sizes, [2, 1]);
  assert.equal(submit(players[0]!, "col1", "s4", "x".repeat(99)), "TOO_LARGE");
});

test("eligibility follows membership of the group, and accepted answers stay", () => {
  const { host, players, relay, code, enter, resume, sessionId, create, submit, get, ask } = open(3);
  const [p1, p2, p3] = players as [Peer, Peer, Peer];
  const group = (member: string, action: string) => assert.equal(ask(host, { op: "group", member, group: "jury", action }).op, "ack");
  group("p1", "add");
  create(POLL, { group: "jury" });
  create(POLL, { member: "p3" });
  assert.deepEqual([p1, p2, p3].map((peer) => peer.take().map(({ op, collection }) => [op, collection.id])),
    [[["collection.opened", "col1"]], [], [["collection.opened", "col2"]]]);
  assert.deepEqual([submit(p2, "col1", "x", "a"), submit(p1, "col2", "x", "a"), submit(p1, "col9", "x", "a")], ["FORBIDDEN", "FORBIDDEN", "NOT_FOUND"]);
  submit(p1, "col1", "x", "a");
  group("p2", "add");
  group("p1", "remove");
  assert.deepEqual([p1.take(), p2.take().map(({ op }) => op)], [[{ v: 1, op: "collection.revoked", collection: "col1" }], ["collection.opened"]]);
  assert.deepEqual([submit(p1, "col1", "x", "a").id, submit(p1, "col1", "y", "a"), get("col1").collection.total], ["x", "FORBIDDEN", 1]);
  group("p1", "add");
  assert.deepEqual(p1.take()[0].collection.submitted, [{ id: "x", choice: "a" }]);

  // On resume a member gets what is open to it, with its own receipts.
  p2.socket.closed();
  group("p2", "remove");
  const back = resume(sessionId, p2);
  assert.ok(typeof back === "object");
  assert.equal(back.take()[0].collections, undefined);
  p1.socket.closed();
  const again = resume(sessionId, p1);
  assert.ok(typeof again === "object");
  assert.deepEqual(again.take()[0].collections.map(({ id, submitted }: any) => [id, submitted]), [["col1", [{ id: "x", choice: "a" }]]]);
  assert.equal(enter(ok(relay.join("quiz", code)).ticket).take()[0].collections, undefined);
  // Nothing sent to participants tells how many others answered.
  assert.ok(![...p1.frames, ...again.frames, ...back.frames].some((frame) => /revision|total|counts|cursor/.test(JSON.stringify(frame))));
});

test("a retried creation returns the same collection, whatever became of it", () => {
  const { host, players, create, close, ask, wait } = open(1);
  const first = create(POLL, "all", 60_000, "same").collection;
  assert.deepEqual(create(BOX, "all", 5, "same").collection, first);
  close("col1");
  assert.equal(create(POLL, "all", 60_000, "same").collection.status, "closed");
  assert.equal(players[0]!.take().filter(({ op }) => op === "collection.opened").length, 1);
  assert.deepEqual(ask(host, { op: "collection.list" }).collections, [{ id: "col1", kind: "choice", status: "closed" }]);
  wait(30 * 60_000);
  assert.equal(create(POLL, "all", 60_000, "same").code, "EXPIRED");
});

test("the deadline holds while the host is away, and results expire on their own", () => {
  const { host, players, relay, code, sessionId, resume, create, submit, clock, wait, ask } = open(2);
  const [p1, p2] = players as [Peer, Peer];
  create(POLL, "all", 10_000);
  host.socket.closed();
  p1.take();
  p2.take();
  wait(9_999);
  assert.equal(submit(p1, "col1", "x", "a").id, "x"); // The exception to a paused room.
  p1.say({ op: "send", event: "buzz", data: 1, requestId: "b" });
  assert.equal(p1.take()[0].code, "HOST_AWAY");
  assert.deepEqual(relay.join("quiz", code), { ok: false, code: "HOST_AWAY" });
  clock.advance(1);
  assert.equal(submit(p2, "col1", "x", "a"), "COLLECTION_CLOSED");
  assert.deepEqual(p1.take(), [{ v: 1, op: "collection.closed", collection: "col1" }]);
  const back = resume(sessionId, host);
  assert.ok(typeof back === "object");
  const { collection } = ask(back, { op: "collection.get", collection: "col1" });
  assert.deepEqual([collection.status, collection.total, collection.expiresAt], ["closed", 1, 10_000 + 30 * 60_000]);
  back.say({ op: "ready", requestId: "r" });
  wait(30 * 60_000);
  for (const op of ["collection.get", "collection.close"]) assert.equal(ask(back, { op, collection: "col1" }).code, "EXPIRED");
  assert.equal(ask(back, { op: "collection.read", collection: "col1", limit: 1 }).code, "EXPIRED");
  assert.equal(submit(p1, "col1", "x", "a"), "EXPIRED");
});

test("limits are refused before anything is accepted, and space comes back", () => {
  const { players, create, submit, close, get, wait } = open(2, { open: 2, bytes: 2 * (128 + 102), retentionMs: 1_000 });
  const [p1, p2] = players as [Peer, Peer];
  create(BOX);
  create(BOX);
  assert.equal(create(BOX).code, "FULL");
  submit(p1, "col1", "a", "x".repeat(98));
  submit(p1, "col2", "a", "x".repeat(98));
  assert.deepEqual([submit(p2, "col1", "a", "x".repeat(98)), get("col1").collection.total], ["FULL", 1]);
  close("col1");
  wait(1_000);
  assert.equal(submit(p2, "col2", "a", "x".repeat(98)).id, "a");
  assert.equal(create(BOX).op, "collection");
});

test("only the current host manages, only participants answer", () => {
  const { host, players, ask, create } = open(1);
  create(POLL);
  for (const frame of [{ op: "collection.list" }, { op: "collection.get", collection: "col1" }, { op: "collection.close", collection: "col1" }, { op: "collection.read", collection: "col1", limit: 1 },
    { op: "collection.create", key: "k", target: "all", prompt: 1, durationMs: 1, ...POLL }]) assert.equal(ask(players[0]!, frame).code, "FORBIDDEN");
  assert.equal(ask(host, { op: "collection.submit", collection: "col1", submission: "x", data: "a" }).code, "FORBIDDEN");
});

test("collections survive a restart with their deadline, receipts and results", () => {
  const before = open(2);
  before.create(POLL, "all", 60_000);
  before.create(BOX, "all", 5_000);
  before.submit(before.players[0]!, "col1", "x", "a");
  before.clock.advance(4_000);
  const after = setup({ world: before.world });
  const p1 = after.resume(before.sessionId, before.players[0]!);
  const p2 = after.resume(before.sessionId, before.players[1]!);
  assert.ok(typeof p1 === "object" && typeof p2 === "object");
  assert.deepEqual(p1.take()[0].collections.map(({ id, closesAt, submitted }: any) => [id, closesAt, submitted.length]), [["col1", 60_000, 1], ["col2", 5_000, 0]]);
  p1.say({ op: "collection.submit", requestId: "again", collection: "col1", submission: "x", data: "a" });
  p2.say({ op: "collection.submit", requestId: "new", collection: "col1", submission: "x", data: "a" });
  assert.deepEqual([p1.take()[0].receipt, p2.take().at(-1).receipt], [{ id: "x", choice: "a" }, { id: "x", choice: "a" }]);
  after.wait(1_000);
  assert.deepEqual(p2.take(), [{ v: 1, op: "collection.closed", collection: "col2" }]);
  const host = after.resume(before.sessionId, before.host);
  assert.ok(typeof host === "object");
  host.say({ op: "collection.get", requestId: "g", collection: "col1" });
  assert.deepEqual(host.take().at(-1).collection.counts, JSON.parse('{"a":2,"b":0,"__proto__":0}'));
  host.say({ op: "close", requestId: "c" });
  assert.equal(after.relay.stats.rooms, 0);
});

test("totals always equal the receipts given out", () => {
  const { players, create, submit, get, close } = open(40);
  create(POLL);
  const receipts = new Set<string>();
  players.forEach((player, index) => {
    for (const submission of ["x", "x", "y"]) if (index < 30 || submission === "x") {
      const answer = submit(player, "col1", submission, ["a", "b"][index % 2]);
      if (typeof answer === "object") receipts.add(`${index}/${answer.id}`);
    }
    if (index === 34) close("col1"); // In the middle of it.
  });
  const { total, counts } = get("col1").collection;
  assert.deepEqual([total, counts.a + counts.b, receipts.size], [35, 35, 35]);
});

test("nobody can ask who voted for what", () => {
  const { players, create, submit, read } = open(1);
  create(POLL);
  submit(players[0]!, "col1", "x", "a");
  assert.equal(read("col1").code, "FORBIDDEN");
});

test("answers are not kept for longer because the relay was off when the collection closed", () => {
  const { world } = setup();
  let running = true;
  const clock = {
    now: () => world.clock.now(), wall: () => world.clock.wall(),
    after: (ms: number, run: () => void) => world.clock.after(ms, () => void (running && run())),
  } as typeof world.clock;
  const before = setup({ world: { ...world, clock } });
  const r = before.room(1);
  r.host.say({ op: "collection.create", requestId: "c", key: "k", target: "all", prompt: "?", durationMs: 5_000, ...BOX });
  r.players[0]!.say({ op: "collection.submit", requestId: "s", collection: "col1", submission: "x", data: "a" });
  running = false;
  world.clock.advance(14 * 60_000);
  const after = setup({ world });
  const host = after.resume(r.sessionId, r.host);
  assert.ok(typeof host === "object");
  const listed = () => {
    host.say({ op: "collection.list", requestId: "l" });
    return host.take().at(-1).collections.length;
  };
  host.say({ op: "ready", requestId: "r" });
  after.wait(16 * 60_000);
  assert.equal(listed(), 1);
  after.wait(10_000); // 30 min and 5 s after the start, not after the restart.
  assert.equal(listed(), 0);
});
