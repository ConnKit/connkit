import { Emitter, type Unsubscribe } from "./emitter.ts";
import { Estimator, type Sample } from "./estimator.ts";
import type { Platform } from "./platform.ts";

export type ClockStatus = {
  /** False until enough samples arrived, for 30 s without one, and after the page was in the background. */
  readonly synchronized: boolean;
  /** Changes if the relay's time base is reset. Times from different epochs cannot be compared. */
  readonly epoch: string;
  /** Estimated network round trip. Not a measure of clock error. */
  readonly rttMs: number | null;
  readonly jitterMs: number | null;
  /** Largest error `now()` can have from unequal network paths. Excludes screen, touch and clock drift delays. */
  readonly uncertaintyMs: number | null;
  /** Time since the newest usable sample. */
  readonly ageMs: number | null;
};
export type Fired = {
  /** How long after the requested time the callback ran, by the same estimate. */
  readonly lateMs: number;
  readonly synchronized: boolean;
};

/** Relay time as this device estimates it. Every device in a room shares it. */
export interface Clock {
  /** Relay milliseconds. Usable at once, but rough until `status.synchronized`. Can step slightly as estimates improve. */
  now(): number;
  /** Runs once at a relay time, or as soon as possible if that has passed. Never runs after leaving or an epoch change. */
  at(time: number, run: (fired: Fired) => void): Unsubscribe;
  readonly status: ClockStatus;
  /** Synchronization was gained or lost, or the epoch changed. */
  onChange(listener: (status: ClockStatus) => void): Unsubscribe;
}

const EXPIRES_MS = 30_000;
/** Timers may not be exact. Those that come early by less than this count as on time. */
const EARLY_MS = 0.5;
const MAX_TIMER_MS = 2 ** 31 - 1;

type Schedule = { time: number; run: (fired: Fired) => void; cancel: () => void };

/** The SDK's side of `Clock`. */
export class RelayClock implements Clock {
  readonly #platform: Platform;
  readonly #estimator = new Estimator();
  readonly #events = new Emitter();
  readonly #schedules = new Set<Schedule>();
  #epoch = "";
  #offset = 0;
  #synchronized = false;
  #cancelExpiry = () => {};

  constructor(platform: Platform) {
    this.#platform = platform;
  }

  now(): number {
    return this.#platform.now() + this.#offset;
  }

  get status(): ClockStatus {
    const { rttMs, jitterMs, uncertaintyMs } = this.#estimator.estimate ?? { rttMs: null, jitterMs: null, uncertaintyMs: null };
    const { newest } = this.#estimator;
    return {
      synchronized: this.#trusted, epoch: this.#epoch, rttMs, jitterMs, uncertaintyMs,
      ageMs: newest === undefined ? null : this.#platform.now() - newest,
    };
  }

  at(time: number, run: (fired: Fired) => void): Unsubscribe {
    const schedule: Schedule = { time, run, cancel: () => {} };
    this.#schedules.add(schedule);
    this.#arm(schedule);
    return () => this.#cancel(schedule);
  }

  onChange(listener: (status: ClockStatus) => void): Unsubscribe {
    return this.#events.on("change", listener);
  }

  /** A relay accepted this session at relay time `at`. */
  begin(epoch: string, at: number): void {
    if (epoch === this.#epoch) return; // The same time base. What is known about it still holds.
    const first = this.#epoch === "";
    this.#epoch = epoch;
    for (const schedule of [...this.#schedules]) this.#cancel(schedule);
    this.#estimator.clear();
    this.#offset = at - this.#platform.now();
    if (!this.#set(false) && !first) this.#announce();
  }

  sample(sample: Sample): void {
    if (!this.#estimator.add(sample)) return;
    const { estimate } = this.#estimator;
    if (!estimate) return;
    const moved = Math.abs(estimate.offsetMs - this.#offset) > EARLY_MS;
    this.#offset = estimate.offsetMs;
    if (moved) for (const schedule of [...this.#schedules]) this.#arm(schedule);
    this.#cancelExpiry();
    this.#cancelExpiry = this.#platform.after(EXPIRES_MS, () => this.#set(false));
    this.#set(true);
  }

  /** The device may have slept, so earlier samples may no longer fit its clock. Keeps the last offset as a rough guess. */
  distrust(): void {
    this.#estimator.clear();
    this.#cancelExpiry();
    this.#set(false);
  }

  stop(): void {
    this.#cancelExpiry();
    for (const schedule of [...this.#schedules]) this.#cancel(schedule);
    this.#synchronized = false;
    this.#events.clear();
  }

  /** The expiry timer may itself be late, as after the page was frozen. */
  get #trusted(): boolean {
    const { newest } = this.#estimator;
    return this.#synchronized && newest !== undefined && this.#platform.now() - newest <= EXPIRES_MS;
  }

  #arm(schedule: Schedule): void {
    schedule.cancel();
    const wait = Math.max(0, schedule.time - this.now());
    schedule.cancel = this.#platform.after(Math.min(wait, MAX_TIMER_MS), () => {
      const lateMs = this.now() - schedule.time;
      if (lateMs < -EARLY_MS) return this.#arm(schedule); // The estimate moved, or the timer came early.
      this.#schedules.delete(schedule);
      schedule.run({ lateMs: Math.max(0, lateMs), synchronized: this.#trusted });
    });
  }

  #cancel(schedule: Schedule): void {
    schedule.cancel();
    this.#schedules.delete(schedule);
  }

  #set(synchronized: boolean): boolean {
    if (synchronized === this.#synchronized) return false;
    this.#synchronized = synchronized;
    this.#announce();
    return true;
  }

  #announce(): void {
    this.#events.emit("change", this.status);
  }
}
