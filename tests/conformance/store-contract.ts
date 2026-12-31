import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Fenced, type CollectionRecord, type RoomRecord, type SnapshotRecord, type Store } from "@connkit/core";

const room = (session: string, code = session): RoomRecord =>
  ({ session, app: "quiz", code, capacity: 10, joined: 0, epoch: 1, generation: 1, deadline: null, recovery: null, retired: [] });
const snapshot = (revision: number, data = `{"n":${revision}}`): SnapshotRecord => ({ revision, generation: 1, schema: 3, savedAt: 1.5, data });
const collection = (id: string, total = 0): CollectionRecord => ({
  id, key: `key-${id}`, target: { group: "a" }, prompt: { title: "?" }, kind: { kind: "payload", maxBytes: 9, maxPerMember: 2 }, status: "open",
  closesAt: 5.5, expiresAt: null, revision: total + 1, total, bytes: 0, counts: [],
});
const first = { session: "s1", epoch: 1, generation: 1 };
const host = { id: "host", secrets: ["#h"], groups: [] };

/** `reopen` waits for every commit and returns the store as the next process finds it, with the same content. */
export type Subject = {
  store: Store;
  reopen(): Promise<Store>;
  /** Commits what was written, for a store that does that later. */
  flush?(): unknown;
};

/** What the relay relies on, whatever the store. */
export function storeContract(name: string, create: (t: TestContext) => Subject | Promise<Subject>): void {
  test(`${name}: a room comes back as it was written, under a new epoch`, async (t) => {
    const { store, reopen } = await create(t);
    store.create(room("s1"), [host]);
    store.write(first, (tx) => {
      tx.room({ joined: 11, deadline: 99.5, recovery: "#r", retired: ["#old"] });
      for (const id of ["p2", "p10", "p1"]) tx.member({ id, secrets: [`#${id}`], groups: id === "p2" ? ["a", "b"] : [] });
      tx.removeMember("p1");
      tx.collection(collection("c1"));
    });
    const [stored, ...others] = (await reopen()).open();
    assert.deepEqual([stored!.room, others], [{ ...room("s1"), epoch: 2, joined: 11, deadline: 99.5, recovery: "#r", retired: ["#old"] }, []]);
    assert.deepEqual(stored!.members.map(({ id, secrets, groups }) => [id, secrets, groups]).sort(),
      [["host", ["#h"], []], ["p10", ["#p10"], []], ["p2", ["#p2"], ["a", "b"]]]);
    assert.deepEqual(stored!.collections, [collection("c1")]);
  });

  test(`${name}: rooms can be taken over by name, and the others stay with their epoch`, async (t) => {
    const { store, reopen } = await create(t);
    for (const session of ["s1", "s2", "s3"]) store.create(room(session), [host]);
    store.write(first, (tx) => tx.collection(collection("c1")));
    const next = await reopen();
    assert.deepEqual(next.open([]), []);
    const [taken, ...others] = next.open(["nobody", "s1"]);
    assert.deepEqual([taken, others], [{ room: { ...room("s1"), epoch: 2 }, members: [host], collections: [collection("c1")] }, []]);
    next.write({ ...first, epoch: 2 }, (tx) => tx.room({ joined: 1 }));
    assert.deepEqual(next.open(["s3"]).map(({ room }) => [room.session, room.epoch]), [["s3", 2]]);
  });

  test(`${name}: only the current epoch and generation can write`, async (t) => {
    const { store, reopen } = await create(t);
    store.create(room("s1"), [host]);
    let ran = 0;
    let current = store;
    const refused = (authority: typeof first) => assert.throws(() => current.write(authority, () => void ran++), Fenced);
    refused({ ...first, session: "s2" });
    store.write(first, (tx) => tx.room({ generation: 2 }));
    refused(first);
    current = await reopen();
    current.open();
    refused({ ...first, generation: 2 });
    assert.equal(ran, 0);
    current.write({ session: "s1", epoch: 2, generation: 2 }, () => ran++);
    // An overtaken relay whose timer still runs must not delete the room of its successor.
    for (const old of [first, { ...first, generation: 2 }, { ...first, epoch: 2 }]) assert.throws(() => current.remove(old), Fenced);
    current.remove({ session: "s1", epoch: 2, generation: 2 });
    refused({ session: "s1", epoch: 2, generation: 2 });
    assert.equal(ran, 1);
  });

  test(`${name}: a snapshot is replaced only at the expected revision, and kinds are separate`, async (t) => {
    const { store, reopen } = await create(t);
    store.create(room("s1"), [host]);
    const save = (kind: "checkpoint" | "state", expected: number, data?: string) => store.write(first, (tx) => tx.snapshot(kind, expected, snapshot(expected + 1, data)));
    assert.deepEqual([save("checkpoint", 1), save("checkpoint", 0), save("checkpoint", 0, "stale"), save("checkpoint", 1)], [false, true, false, true]);
    for (const seen of [store, await reopen()]) assert.deepEqual([seen.snapshot("s1", "checkpoint"), seen.snapshot("s1", "state")], [snapshot(2), undefined]);
  });

  test(`${name}: a transaction that throws leaves nothing behind`, async (t) => {
    const { store, reopen } = await create(t);
    store.create(room("s1"), [host]);
    assert.throws(() => store.write(first, (tx) => {
      tx.room({ joined: 5 });
      tx.snapshot("state", 0, snapshot(1));
      throw new Error("halfway");
    }), /halfway/);
    assert.equal(store.snapshot("s1", "state"), undefined);
    const later = await reopen();
    assert.deepEqual([later.open()[0]!.room.joined, later.snapshot("s1", "state")], [0, undefined]);
  });

  test(`${name}: responses are found by member and read in order, until they are removed`, async (t) => {
    const { store, reopen } = await create(t);
    store.create(room("s1"), [host]);
    store.create(room("s2"), [host]);
    for (const session of ["s1", "s2"]) store.write({ ...first, session }, (tx) => tx.collection(collection("c1")));
    for (let seq = 1; seq <= 5; seq++) store.write(first, (tx) => {
      tx.respond("c1", { seq, member: `p${seq % 2}`, submission: `x${seq}`, data: String(seq), at: 0.5 });
      tx.collection(collection("c1", seq));
    });
    const seqs = (records: { seq: number }[]) => records.map(({ seq }) => seq);
    assert.deepEqual([seqs(store.responses("s1", "c1", 0, 5, 2)), seqs(store.responses("s1", "c1", 2, 4, 100)), seqs(store.responses("s1", "c1", 5, 5, 9))], [[1, 2], [3, 4], []]);
    assert.deepEqual([seqs(store.submitted("s1", "c1", "p1")), store.submitted("s2", "c1", "p1")], [[1, 3, 5], []]);
    assert.deepEqual(store.response("s1", "c1", "p0", "x4"), { seq: 4, member: "p0", submission: "x4", data: "4", at: 0.5 });
    assert.equal(store.response("s1", "c1", "p1", "x4"), undefined);
    assert.deepEqual((await reopen()).responses("s1", "c1", 0, 5, 9), store.responses("s1", "c1", 0, 5, 9));
    store.write(first, (tx) => tx.removeMember("p1"));
    assert.equal(store.submitted("s1", "c1", "p1").length, 3);
    store.write(first, (tx) => tx.removeResponses("c1"));
    assert.deepEqual([store.responses("s1", "c1", 0, 9, 9), store.submitted("s1", "c1", "p0")], [[], []]);
  });

  test(`${name}: responses can be replaced by others in one write`, async (t) => {
    const { store, reopen, flush } = await create(t);
    store.create(room("s1"), [host]);
    const replace = (data: string) => store.write(first, (tx) => {
      tx.collection(collection("c1"));
      tx.removeResponses("c1");
      tx.respond("c1", { seq: 1, member: "p1", submission: "x", data, at: 0 });
    });
    replace("1");
    await flush?.(); // So that the next one is a commit of its own.
    replace("2");
    assert.deepEqual((await reopen()).responses("s1", "c1", 0, 9, 9).map(({ data }) => data), ["2"]);
  });

  test(`${name}: removing a room removes everything of it and nothing else`, async (t) => {
    const { store, reopen } = await create(t);
    for (const session of ["s1", "s2"]) {
      store.create(room(session), [host]);
      store.write({ ...first, session }, (tx) => {
        tx.snapshot("checkpoint", 0, snapshot(1));
        tx.collection(collection("c1"));
        tx.respond("c1", { seq: 1, member: "p1", submission: "x", data: "1", at: 0 });
      });
    }
    store.remove(first);
    store.remove({ ...first, session: "unknown" });
    store.create(room("s3", "s1"), [host]); // The code is free again.
    const later = await reopen();
    for (const seen of [store, later]) {
      assert.deepEqual([seen.snapshot("s1", "checkpoint"), seen.responses("s1", "c1", 0, 9, 9)], [undefined, []]);
      assert.deepEqual([seen.snapshot("s2", "checkpoint")?.revision, seen.responses("s2", "c1", 0, 9, 9).length], [1, 1]);
    }
    assert.equal(later.open().length, 2);
  });
}
