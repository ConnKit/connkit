import type { Clock, Connection } from "@connkit/core";
import type { WebSocket } from "ws";

export type QueueLimits = {
  /** Undelivered bytes and age at which one slow socket is disconnected. */
  socketBytes: number;
  ageMs: number;
  /** Undelivered bytes across all sockets. */
  totalBytes: number;
};

export type QueueMetrics = {
  bytes: number;
  /** Highest totals so far, for all sockets and for any one of them. */
  peakBytes: number;
  peakSocketBytes: number;
  /** Age of the oldest write that is still waiting. */
  oldestMs: number;
  /** Sockets cut off for being slow, by the limit they hit. */
  dropped: { size: number; age: number; total: number };
};

/** Shared by every socket so that many slow ones together cannot exhaust memory. */
export class QueueBudget {
  readonly limits: QueueLimits;
  used = 0;
  #peak = 0;
  #peakSocket = 0;
  readonly dropped = { size: 0, age: 0, total: 0 };

  constructor(limits: QueueLimits) {
    this.limits = limits;
  }

  /** Why a socket holding `held` bytes may not queue `bytes` more. */
  refuses(held: number, bytes: number): "size" | "total" | undefined {
    if (held + bytes > this.limits.socketBytes) return "size";
    return this.used + bytes > this.limits.totalBytes ? "total" : undefined;
  }

  take(bytes: number, held: number): void {
    this.used += bytes;
    this.#peak = Math.max(this.#peak, this.used);
    this.#peakSocket = Math.max(this.#peakSocket, held);
  }

  get metrics(): Omit<QueueMetrics, "oldestMs"> {
    return { bytes: this.used, peakBytes: this.#peak, peakSocketBytes: this.#peakSocket, dropped: { ...this.dropped } };
  }
}

/** Bounded sends for one socket. A client that falls behind is cut off; it never receives a partial history. */
export class Outbox implements Connection {
  readonly #socket: WebSocket;
  readonly #budget: QueueBudget;
  readonly #clock: Clock;
  readonly #pending: { bytes: number; at: number }[] = [];
  #bytes = 0;

  constructor(socket: WebSocket, budget: QueueBudget, clock: Clock) {
    this.#socket = socket;
    this.#budget = budget;
    this.#clock = clock;
    socket.once("close", () => {
      budget.used -= this.#bytes;
      this.#bytes = 0;
      this.#pending.length = 0;
    });
  }

  send(text: string): void {
    if (this.#socket.readyState !== this.#socket.OPEN) return;
    const bytes = Buffer.byteLength(text);
    const refused = this.stalled() ? "age" : this.#budget.refuses(this.#bytes, bytes);
    if (refused) return this.#cut(refused);
    this.#pending.push({ bytes, at: this.#clock.now() });
    this.#bytes += bytes;
    this.#budget.take(bytes, this.#bytes);
    // Called in order once the kernel accepts the bytes.
    this.#socket.send(text, () => {
      const sent = this.#pending.shift();
      if (!sent) return; // Settled by the close handler.
      this.#bytes -= sent.bytes;
      this.#budget.used -= sent.bytes;
    });
  }

  close(code: number, reason: string): void {
    this.#socket.close(code, reason);
  }

  ping(id: string): void {
    if (this.#socket.readyState === this.#socket.OPEN) this.#socket.ping(id);
  }

  abort(): void {
    this.#socket.terminate();
  }

  /** How long the oldest write has been waiting. */
  get age(): number {
    const oldest = this.#pending[0];
    return oldest === undefined ? 0 : this.#clock.now() - oldest.at;
  }

  stalled(): boolean {
    return this.age > this.#budget.limits.ageMs;
  }

  sweep(): void {
    if (this.stalled() && this.#socket.readyState !== this.#socket.CLOSED) this.#cut("age");
  }

  #cut(reason: keyof QueueMetrics["dropped"]): void {
    this.#budget.dropped[reason]++;
    this.#socket.terminate();
  }
}
