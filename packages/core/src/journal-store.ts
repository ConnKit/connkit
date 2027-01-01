import type { SnapshotKind } from "@connkit/protocol";
import { MemoryStore } from "./memory-store.ts";
import type { Clock } from "./ports.ts";
import type {
  Authority, CollectionRecord, MemberRecord, ResponseRecord, RoomRecord, SnapshotRecord, Store, StoredRoom, Transaction,
} from "./store.ts";

/** Everything that changed in one room since the batch before. Later values have replaced earlier ones. */
export type Batch = {
  readonly session: string;
  readonly epoch: number;
  /** Batches of this room committed before this one, over its whole life. Tells a repeated batch from a new one. */
  readonly version: number;
  /** Nothing else matters if this is set. */
  removed: boolean;
  room: RoomRecord;
  readonly members: Map<string, MemberRecord>;
  readonly departed: Set<string>;
  readonly snapshots: Map<SnapshotKind, SnapshotRecord>;
  readonly collections: Map<string, CollectionRecord>;
  /** Collections whose earlier responses go, before `responses` are added. */
  readonly emptied: Set<string>;
  responses: { collection: string; record: ResponseRecord }[];
};

/**
 * `lost`: the room belongs to a later epoch, or can never be stored. `failed`: it may or may not have been committed.
 * The same batch is then offered again, and the backend has to recognize it if it was.
 */
export type Outcome = "committed" | "lost" | "failed";

/** Commits batches, each in one transaction. It is given one batch of a room at a time, and many rooms at once. */
export interface Backend {
  commit(batch: Batch, done: (outcome: Outcome) => void): void;
}

export type LoadedRoom = StoredRoom & {
  version: number;
  snapshots: { kind: SnapshotKind; record: SnapshotRecord }[];
  responses: { collection: string; record: ResponseRecord }[];
};

type Entry = {
  room: RoomRecord; version: number;
  /** With the time at which the first change in it was accepted. */
  current?: { batch: Batch; since: number } | undefined;
  next?: { batch: Batch; since: number } | undefined;
  /** Callbacks waiting for the current batch, and for the next. */
  waiting: [Waiting, Waiting];
  cancelRetry: () => void;
  /** Outcomes to handle in order, if a backend answers while an earlier one is being handled. */
  outcomes: (() => void)[] | undefined;
  /** This process has taken the room over again, so nothing that is still under way for this entry matters. */
  superseded: boolean;
};

type Waiting = Set<{ then: () => void }>;

const RETRY_MS = { first: 50, most: 1_000 };

/** Refused because earlier writes of the room have been waiting for too long. */
export class Stalled extends Error {
  override readonly name = "Stalled";
}

/**
 * A store for a database that cannot answer at once. Reads and checks use a copy in memory, which this process alone
 * changes while it owns the rooms. Changes go to the backend in order. What arrives during a commit shares the next one.
 */
export class JournalStore implements Store {
  readonly durability = "disk";
  readonly #clock: Clock;
  readonly #backend: Backend;
  readonly #stallMs: number;
  readonly #memory = new MemoryStore();
  /** Rooms that the relay has not asked for yet. */
  readonly #loaded = new Map<string, StoredRoom>();
  readonly #entries = new Map<string, Entry>();
  #lost: (session: string) => void = () => {};
  #closed = false;
  #drained: (() => void)[] = [];

  /** `loaded` holds the rooms this process has taken over, with their new epoch. */
  constructor(options: { clock: Clock; backend: Backend; loaded?: readonly LoadedRoom[]; stallMs?: number }) {
    this.#clock = options.clock;
    this.#backend = options.backend;
    this.#stallMs = options.stallMs ?? 5_000;
    this.load(options.loaded ?? []);
  }

  /**
   * Adds rooms that this process has taken over since, with their new epoch. The relay gets them with `open`. A room
   * that is here already gives way only to a later epoch, which means that it had been lost in between. One that has
   * ended here stays ended even if that is not committed yet, unless another process has owned it since.
   *
   * Take over a room only once at a time, and never one that the relay has created but not stored, as its host has not arrived.
   */
  load(rooms: readonly LoadedRoom[]): void {
    this.#refuseIfClosed();
    for (const { room, members, collections, version, snapshots, responses } of rooms) {
      const known = this.#entries.get(room.session);
      if (known) {
        if (known.room.epoch >= room.epoch) continue;
        known.superseded = true;
        known.cancelRetry();
        this.#entries.delete(room.session);
        const ending = known.current?.batch.removed === true;
        // One step is this takeover itself, so nobody else has had the room.
        if ((ending || known.next?.batch.removed) && room.epoch === known.room.epoch + 1) {
          this.#removeAgain(room, version, known.waiting, ending);
          continue;
        }
        this.#lost(room.session);
      }
      this.#memory.create(room, members);
      this.#memory.write(room, (tx) => {
        for (const { kind, record } of snapshots) tx.snapshot(kind, 0, record);
        for (const record of collections) tx.collection(record);
        for (const { collection, record } of responses) tx.respond(collection, record);
      });
      this.#track(room, version);
      this.#loaded.set(room.session, { room, members, collections });
    }
    this.#checkDrained();
  }

  /** Rooms with changes that are not committed yet, and how long the oldest of these has been waiting. */
  get backlog(): { rooms: number; oldestMs: number } {
    const since = [...this.#entries.values()].flatMap(({ current }) => current?.since ?? []);
    return { rooms: since.length, oldestMs: since.length ? this.#clock.now() - Math.min(...since) : 0 };
  }

  /** Each loaded room once. Its epoch has been raised already. */
  open(sessions: readonly string[] = [...this.#loaded.keys()]): StoredRoom[] {
    return sessions.flatMap((session) => {
      const room = this.#loaded.get(session);
      this.#loaded.delete(session);
      return room ?? [];
    });
  }

  create(room: RoomRecord, members: readonly MemberRecord[]): void {
    this.#refuseIfClosed();
    this.#memory.create(room, members);
    const batch = this.#batch(this.#track(room, 0));
    for (const member of members) batch.members.set(member.id, member);
    this.#flush(room.session);
  }

  write<T>(authority: Authority, change: (tx: Transaction) => T, required = false): T {
    this.#refuseIfClosed();
    const entry = this.#entries.get(authority.session);
    const since = entry?.current?.since;
    if (!required && since !== undefined && this.#clock.now() - since > this.#stallMs) throw new Stalled(`Not committed for ${Math.round(this.#clock.now() - since)} ms`);
    // Recorded beside the memory store's own list, and kept only if that accepted all of it.
    const changes: ((batch: Batch) => void)[] = [];
    const result = this.#memory.write(authority, (tx) => change({
      room: (fields) => {
        tx.room(fields);
        changes.push((batch) => void (entry!.room = batch.room = { ...entry!.room, ...fields }));
      },
      member: (record) => {
        tx.member(record);
        changes.push((batch) => {
          batch.departed.delete(record.id);
          batch.members.set(record.id, record);
        });
      },
      removeMember: (id) => {
        tx.removeMember(id);
        changes.push((batch) => {
          batch.members.delete(id);
          batch.departed.add(id);
        });
      },
      snapshot: (kind, expected, record) => {
        if (!tx.snapshot(kind, expected, record)) return false;
        changes.push((batch) => void batch.snapshots.set(kind, record));
        return true;
      },
      collection: (record) => {
        tx.collection(record);
        changes.push((batch) => void batch.collections.set(record.id, record));
      },
      respond: (collection, record) => {
        tx.respond(collection, record);
        changes.push((batch) => void batch.responses.push({ collection, record }));
      },
      removeResponses: (collection) => {
        tx.removeResponses(collection);
        changes.push((batch) => {
          batch.responses = batch.responses.filter((response) => response.collection !== collection);
          batch.emptied.add(collection);
        });
      },
    }));
    if (changes.length > 0) {
      const batch = this.#batch(entry!);
      for (const apply of changes) apply(batch);
      this.#flush(authority.session);
    }
    return result;
  }

  /** Accepted even while the backend fails. Also for a room that was recorded for this process but never created here. */
  remove(authority: Authority): void {
    this.#refuseIfClosed();
    this.#memory.remove(authority);
    const { session, epoch, generation } = authority;
    const entry = this.#entries.get(session)
      ?? this.#track({ session, epoch, generation, app: "", code: "", capacity: 0, joined: 0, deadline: null, recovery: null, retired: [] }, 0);
    this.#batch(entry).removed = true;
    this.#flush(session);
  }

  snapshot(session: string, kind: SnapshotKind): SnapshotRecord | undefined {
    return this.#memory.snapshot(session, kind);
  }
  response(session: string, collection: string, member: string, submission: string): ResponseRecord | undefined {
    return this.#memory.response(session, collection, member, submission);
  }
  submitted(session: string, collection: string, member: string): ResponseRecord[] {
    return this.#memory.submitted(session, collection, member);
  }
  responses(session: string, collection: string, after: number, until: number, limit: number): ResponseRecord[] {
    return this.#memory.responses(session, collection, after, until, limit);
  }

  settled(session: string, then: () => void): () => void {
    const entry = this.#entries.get(session);
    if (!entry?.current) {
      then();
      return () => {};
    }
    const waiting = entry.waiting[entry.next ? 1 : 0];
    const item = { then };
    waiting.add(item);
    return () => void waiting.delete(item);
  }

  watch(lost: (session: string) => void): void {
    this.#lost = lost;
  }

  /** Runs `then` once nothing is waiting to be committed. */
  drained(then: () => void): void {
    if (this.backlog.rooms === 0) then();
    else this.#drained.push(then);
  }

  /** Gives up on what is not committed. Nobody has been told about that. */
  close(): void {
    this.#closed = true;
    for (const { cancelRetry } of this.#entries.values()) cancelRetry();
    this.#entries.clear();
  }

  /** Under the new epoch, since the database ignores a removal with the old one. Whoever waits for the removal goes on waiting. */
  #removeAgain(room: RoomRecord, version: number, [ready, later]: [Waiting, Waiting], ending: boolean): void {
    const entry = this.#track(room, version);
    entry.waiting[1] = ending ? ready : later; // Otherwise `ready` waits for a write that is lost.
    this.#batch(entry).removed = true;
    this.#flush(room.session);
    if (ending) entry.waiting[1] = later;
  }

  #checkDrained(): void {
    if (this.#drained.length > 0 && this.backlog.rooms === 0) for (const then of this.#drained.splice(0)) then();
  }

  #refuseIfClosed(): void {
    if (this.#closed) throw new Error("The store is closed");
  }

  #track(room: RoomRecord, version: number): Entry {
    const entry: Entry = { room, version, waiting: [new Set(), new Set()], cancelRetry: () => {}, outcomes: undefined, superseded: false };
    this.#entries.set(room.session, entry);
    return entry;
  }

  /** The batch that the next change belongs to. */
  #batch(entry: Entry): Batch {
    entry.next ??= {
      since: this.#clock.now(),
      batch: {
        session: entry.room.session, epoch: entry.room.epoch, version: entry.version + (entry.current ? 1 : 0), removed: false, room: entry.room,
        members: new Map(), departed: new Set(), snapshots: new Map(), collections: new Map(), emptied: new Set(), responses: [],
      },
    };
    return entry.next.batch;
  }

  #flush(session: string): void {
    const entry = this.#entries.get(session)!;
    if (entry.current || !entry.next) return;
    entry.current = entry.next;
    entry.next = undefined;
    entry.waiting = [entry.waiting[1], new Set()];
    this.#offer(session, entry, entry.current.batch, RETRY_MS.first);
  }

  #offer(session: string, entry: Entry, batch: Batch, wait: number): void {
    const finish = (outcome: Outcome) => {
      if (this.#closed || entry.superseded) return;
      if (outcome === "failed") {
        entry.cancelRetry = this.#clock.after(wait, () => this.#offer(session, entry, batch, Math.min(wait * 2, RETRY_MS.most)));
        return;
      }
      entry.current = undefined;
      entry.version++;
      const [ready, later] = entry.waiting;
      if (outcome === "lost") {
        this.#entries.delete(session);
        // Whoever waits must never hear that it worked.
        if (!batch.removed) {
          if (!entry.next?.batch.removed) this.#memory.remove(entry.room);
          this.#lost(session);
        }
      } else {
        if (batch.removed) this.#entries.delete(session);
        else this.#flush(session);
        for (const { then } of ready) then();
        if (batch.removed) for (const { then } of later) then();
      }
      this.#checkDrained();
    };
    this.#backend.commit(batch, (outcome) => {
      // Whoever waits for this batch hears of it before anyone who waits for the next, even if that is committed at once.
      if (entry.outcomes) return void entry.outcomes.push(() => finish(outcome));
      entry.outcomes = [];
      try {
        finish(outcome);
        for (let next; (next = entry.outcomes.shift()); ) next();
      } finally {
        entry.outcomes = undefined;
      }
    });
  }
}
