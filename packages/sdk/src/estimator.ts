/** Local send, relay receive, relay reply, local receive. */
export type Sample = { t1: number; t2: number; t3: number; t4: number };
/** `offsetMs` is relay time minus local time. `uncertaintyMs` bounds its error, however unequal the two directions are. */
export type Estimate = { offsetMs: number; rttMs: number; jitterMs: number; uncertaintyMs: number };

/** Fewer than this and one odd sample decides alone. */
export const NEEDED = 3;
const WINDOW = 16;
/** Older samples would add clock drift to the error. */
const WINDOW_MS = 40_000;
/** A reply slower than this says more about a stall than about the clocks. */
const STALE_MS = 4_000;

type Reading = { offset: number; rtt: number; at: number };

/** Four-timestamp offset estimation as in RFC 5905, section 8, from the fastest three recent exchanges. */
export class Estimator {
  #readings: Reading[] = [];

  /** Whether the sample was usable. */
  add({ t1, t2, t3, t4 }: Sample): boolean {
    const rtt = t4 - t1 - (t3 - t2);
    if (rtt < 0 || t3 < t2 || t4 - t1 > STALE_MS) return false;
    this.#readings.push({ offset: (t2 - t1 + (t3 - t4)) / 2, rtt, at: t4 });
    this.#readings = this.#readings.slice(-WINDOW).filter(({ at }) => t4 - at <= WINDOW_MS);
    return true;
  }

  get estimate(): Estimate | undefined {
    if (this.#readings.length < NEEDED) return undefined;
    const fastest = [...this.#readings].sort((a, b) => a.rtt - b.rtt).slice(0, NEEDED);
    const rttMs = fastest[1]!.rtt;
    const [, middle] = fastest.map(({ offset }) => offset).sort((a, b) => a - b);
    return {
      offsetMs: middle!, rttMs, uncertaintyMs: fastest[2]!.rtt / 2,
      jitterMs: this.#readings.reduce((sum, { rtt }) => sum + Math.abs(rtt - rttMs), 0) / this.#readings.length,
    };
  }

  /** When the newest usable sample arrived, in local time. */
  get newest(): number | undefined {
    return this.#readings.at(-1)?.at;
  }

  clear(): void {
    this.#readings = [];
  }
}
