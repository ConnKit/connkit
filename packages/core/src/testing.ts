import type { Clock, Ids } from "./ports.ts";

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
