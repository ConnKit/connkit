/** Upper bounds in milliseconds. Fixed, so recording costs no memory however long the relay runs. */
const BOUNDS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 1000];

/** Distribution of durations. Percentiles are the upper bound of the bucket they fall in. */
export class Histogram {
  readonly #counts = new Array<number>(BOUNDS.length + 1).fill(0);
  #count = 0;
  #max = 0;

  record(ms: number): void {
    const bucket = BOUNDS.findIndex((bound) => ms <= bound);
    this.#counts[bucket === -1 ? BOUNDS.length : bucket]!++;
    this.#count++;
    this.#max = Math.max(this.#max, ms);
  }

  get summary(): { count: number; p50: number; p99: number; max: number } {
    const at = (share: number) => {
      let left = Math.ceil(this.#count * share);
      const bucket = this.#counts.findIndex((count) => (left -= count) <= 0);
      return Math.min(BOUNDS[bucket] ?? Infinity, this.#max);
    };
    return { count: this.#count, p50: at(0.5), p99: at(0.99), max: this.#max };
  }
}
