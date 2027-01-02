import type { Clock } from "./ports.ts";

export type Rate = { perSecond: number; burst: number };

/** Token bucket. Refills from the injected clock, so it needs no timer. */
export class Bucket {
  readonly #clock: Clock;
  readonly #rate: Rate;
  #tokens: number;
  #at: number;

  constructor(clock: Clock, rate: Rate) {
    this.#clock = clock;
    this.#rate = rate;
    this.#tokens = rate.burst;
    this.#at = clock.now();
  }

  /** Whether not even one is left. */
  get empty(): boolean {
    this.#refill();
    return this.#tokens < 1;
  }

  take(cost: number): boolean {
    this.#refill();
    if (cost > this.#tokens) return false;
    this.#tokens -= cost;
    return true;
  }

  /** Takes what has been used already, even if that is more than there is. Returns the milliseconds until the debt is paid. */
  spend(cost: number): number {
    this.#refill();
    this.#tokens -= cost;
    return this.#tokens >= 0 ? 0 : (-this.#tokens / this.#rate.perSecond) * 1000;
  }

  #refill(): void {
    const now = this.#clock.now();
    this.#tokens = Math.min(this.#rate.burst, this.#tokens + ((now - this.#at) / 1000) * this.#rate.perSecond);
    this.#at = now;
  }
}
