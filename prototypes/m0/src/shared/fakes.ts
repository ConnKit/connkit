import type { Clock, IdKind, Ids } from "./ports.ts";

/** Deterministic monotonic clock. Timers run in deadline order, ties in insertion order. */
export class FakeClock implements Clock {
  #now: number;
  #order = 0;
  #timers = new Map<number, { at: number; fn: () => void }>();

  constructor(start = 0) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  after(ms: number, fn: () => void): () => void {
    const id = ++this.#order;
    this.#timers.set(id, { at: this.#now + ms, fn });
    return () => void this.#timers.delete(id);
  }

  advanceTo(target: number): void {
    if (target < this.#now) throw new Error(`clock cannot go back from ${this.#now} to ${target}`);
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.#timers) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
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

  get pending(): number {
    return this.#timers.size;
  }
}

const PREFIX: Record<IdKind, string> = {
  session: "s", code: "CODE", member: "p", ticket: "ticket-", resume: "resume-", clock: "c",
};

/** Predictable IDs: s1, CODE1, p1, ticket-1. Never use outside tests. */
export class SequentialIds implements Ids {
  #counts = new Map<IdKind, number>();

  next(kind: IdKind): string {
    const n = (this.#counts.get(kind) ?? 0) + 1;
    this.#counts.set(kind, n);
    return `${PREFIX[kind]}${n}`;
  }
}
