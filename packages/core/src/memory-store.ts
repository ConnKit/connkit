import type { SnapshotKind } from "@connkit/protocol";
import {
  Fenced, type Authority, type CollectionRecord, type MemberRecord, type ResponseRecord, type RoomRecord, type SnapshotRecord, type Store, type StoredRoom, type Transaction,
} from "./store.ts";

type Entry = {
  room: RoomRecord;
  members: Map<string, MemberRecord>;
  snapshots: Map<SnapshotKind, SnapshotRecord>;
  collections: Map<string, CollectionRecord>;
  responses: Map<string, { all: ResponseRecord[]; byMember: Map<string, ResponseRecord[]> }>;
};

/** Lasts as long as the object, and so normally as long as the process. */
export class MemoryStore implements Store {
  readonly durability = "memory";
  readonly #rooms = new Map<string, Entry>();

  open(sessions: readonly string[] = [...this.#rooms.keys()]): StoredRoom[] {
    return sessions.flatMap((session) => this.#rooms.get(session) ?? []).map((entry) => {
      entry.room = { ...entry.room, epoch: entry.room.epoch + 1 };
      return { room: entry.room, members: [...entry.members.values()], collections: [...entry.collections.values()] };
    });
  }

  create(room: RoomRecord, members: readonly MemberRecord[]): void {
    this.#rooms.set(room.session, {
      room, members: new Map(members.map((member) => [member.id, member])), snapshots: new Map(), collections: new Map(), responses: new Map(),
    });
  }

  write<T>({ session, epoch, generation }: Authority, change: (tx: Transaction) => T): T {
    const entry = this.#rooms.get(session);
    if (!entry || entry.room.epoch !== epoch || entry.room.generation !== generation) throw new Fenced(session);
    // Applied only once `change` has returned, so that an error leaves nothing half done.
    const changes: (() => void)[] = [];
    const result = change({
      room: (fields) => void changes.push(() => void (entry.room = { ...entry.room, ...fields })),
      member: (record) => void changes.push(() => void entry.members.set(record.id, record)),
      removeMember: (id) => void changes.push(() => void entry.members.delete(id)),
      snapshot: (kind, expected, record) => {
        if ((entry.snapshots.get(kind)?.revision ?? 0) !== expected) return false;
        changes.push(() => void entry.snapshots.set(kind, record));
        return true;
      },
      collection: (record) => void changes.push(() => void entry.collections.set(record.id, record)),
      respond: (collection, record) => void changes.push(() => {
        let responses = entry.responses.get(collection);
        if (!responses) entry.responses.set(collection, (responses = { all: [], byMember: new Map() }));
        responses.all.push(record);
        const own = responses.byMember.get(record.member);
        if (own) own.push(record);
        else responses.byMember.set(record.member, [record]);
      }),
      removeResponses: (collection) => void changes.push(() => void entry.responses.delete(collection)),
    });
    for (const apply of changes) apply();
    return result;
  }

  remove({ session, epoch, generation }: Authority): void {
    const room = this.#rooms.get(session)?.room;
    if (room && (room.epoch !== epoch || room.generation !== generation)) throw new Fenced(session);
    this.#rooms.delete(session);
  }

  snapshot(session: string, kind: SnapshotKind): SnapshotRecord | undefined {
    return this.#rooms.get(session)?.snapshots.get(kind);
  }

  response(session: string, collection: string, member: string, submission: string): ResponseRecord | undefined {
    return this.submitted(session, collection, member).find((record) => record.submission === submission);
  }

  submitted(session: string, collection: string, member: string): ResponseRecord[] {
    return [...(this.#rooms.get(session)?.responses.get(collection)?.byMember.get(member) ?? [])];
  }

  responses(session: string, collection: string, after: number, until: number, limit: number): ResponseRecord[] {
    // `seq` counts from 1 without gaps, so it is also the position.
    return this.#rooms.get(session)?.responses.get(collection)?.all.slice(after, Math.min(until, after + limit)) ?? [];
  }

  /** Every call returns after its commit. */
  settled(_session: string, then: () => void): () => void {
    then();
    return () => {};
  }

  close(): void {}
}
