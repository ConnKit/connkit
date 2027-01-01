import type { SnapshotKind } from "@connkit/protocol";
import type { Backend, Batch, LoadedRoom, Outcome } from "./journal-store.ts";
import type { Clock, Ids } from "./ports.ts";
import type { ResponseRecord, SnapshotRecord } from "./store.ts";

/** Deterministic monotonic clock. Timers run in deadline order, ties in insertion order. */
export class FakeClock implements Clock {
  #now: number;
  #order = 0;
  readonly #timers = new Map<number, { at: number; fn: () => void }>();

  constructor(start = 0) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  wall(): number {
    return 1_000_000_000 + this.#now;
  }

  after(ms: number, fn: () => void): () => void {
    const id = ++this.#order;
    this.#timers.set(id, { at: this.#now + ms, fn });
    return () => void this.#timers.delete(id);
  }

  advanceTo(target: number): void {
    if (target < this.#now) throw new Error(`clock cannot go back from ${this.#now} to ${target}`);
    for (;;) {
      const next = [...this.#timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      this.#timers.delete(next[0]);
      this.#now = next[1].at;
      next[1].fn();
    }
    this.#now = target;
  }

  advance(ms: number): void {
    this.advanceTo(this.#now + ms);
  }

  /** When the next timer is due, or undefined if there is none. */
  get next(): number | undefined {
    let next: number | undefined;
    for (const { at } of this.#timers.values()) if (next === undefined || at < next) next = at;
    return next;
  }

  get pending(): number {
    return this.#timers.size;
  }
}

/** Predictable IDs such as s1 and ticket-1. Supply `codes` to force collisions. */
export function sequentialIds(codes: string[] = []): Ids {
  const next = (prefix: string) => {
    let n = 0;
    return () => `${prefix}${++n}`;
  };
  const code = next("CODE");
  return {
    session: next("s"), ticket: next("ticket-"), resume: next("resume-"), clockEpoch: next("c"), code: () => codes.shift() ?? code(),
    collection: next("col"), recovery: next("RECOVERY"), digest: (secret) => `#${secret}`,
  };
}

/** What happens to one commit. `lost-answer`: it works, and the caller does not hear of it. */
export type Fate = "works" | "fails" | "lost-answer";

/** Rooms as a database keeps them for a `JournalStore`: apart from every process, and reached with a delay. */
export class FakeDatabase {
  readonly #rooms = new Map<string, LoadedRoom>();
  commits = 0;

  /** One process's connection. `delay` is for each direction. */
  backend(clock: Clock, delay: () => number = () => 1, fate: () => Fate = () => "works"): Backend {
    return {
      commit: (batch, done) => {
        const chosen = fate();
        clock.after(delay(), () => {
          const outcome = chosen === "fails" ? "failed" : this.commit(batch);
          clock.after(delay(), () => done(chosen === "works" ? outcome : "failed"));
        });
      },
    };
  }

  commit(batch: Batch): Outcome {
    this.commits++;
    const { session, epoch, version } = batch;
    const row = this.#rooms.get(session);
    if (batch.removed) {
      if (row?.room.epoch === epoch) this.#rooms.delete(session);
      return "committed";
    }
    if (row ? row.room.epoch !== epoch : version > 0) return "lost";
    if (row && row.version === version + 1) return "committed"; // It was, the first time.
    if (row && row.version !== version) return "lost";
    const members = new Map([...(row?.members ?? []).map((member) => [member.id, member] as const), ...batch.members]);
    for (const id of batch.departed) members.delete(id);
    const snapshots = new Map<SnapshotKind, SnapshotRecord>([...(row?.snapshots ?? []).map(({ kind, record }) => [kind, record] as const), ...batch.snapshots]);
    const collections = new Map([...(row?.collections ?? []).map((record) => [record.id, record] as const), ...batch.collections]);
    const responses: { collection: string; record: ResponseRecord }[] = [...(row?.responses ?? []).filter(({ collection }) => !batch.emptied.has(collection)), ...batch.responses];
    this.#rooms.set(session, {
      room: batch.room, version: version + 1, members: [...members.values()], collections: [...collections.values()],
      snapshots: [...snapshots].map(([kind, record]) => ({ kind, record })), responses,
    });
    return "committed";
  }

  /** Takes rooms over for another process: every one, or only those named. */
  load(sessions: readonly string[] = [...this.#rooms.keys()]): LoadedRoom[] {
    return sessions.flatMap((session) => {
      const row = this.#rooms.get(session);
      if (!row) return [];
      const taken = { ...row, room: { ...row.room, epoch: row.room.epoch + 1 } };
      this.#rooms.set(session, taken);
      return [taken];
    });
  }
}
