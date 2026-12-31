import type { Clock, Connection } from "@connkit/core";
import type { WebSocket } from "ws";

export type QueueLimits = {
  /** Undelivered bytes and age at which one slow socket is disconnected. */
  socketBytes: number;
  ageMs: number;
  /** Undelivered bytes across all sockets. */
  totalBytes: number;
};

/** Frame header of a WebSocket control frame. */
const CONTROL_BYTES = 2;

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
  #cutOff = false;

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

  send(text: string): boolean {
    return this.#write(Buffer.byteLength(text), (done) => this.#socket.send(text, done));
  }

  /** Counted like everything else. A client that never reads could otherwise pile these up. */
  ping(id: string): void {
    this.#write(Buffer.byteLength(id) + CONTROL_BYTES, (done) => this.#socket.ping(id, false, done));
  }

  pong(data: Buffer): void {
    this.#write(data.length + CONTROL_BYTES, (done) => this.#socket.pong(data, false, done));
  }

  #write(bytes: number, write: (done: () => void) => void): boolean {
    if (this.#socket.readyState !== this.#socket.OPEN) return false;
    const refused = this.stalled() ? "age" : this.#budget.refuses(this.#bytes, bytes);
    if (refused) {
      this.#cut(refused);
      return false;
    }
    this.#pending.push({ bytes, at: this.#clock.now() });
    this.#bytes += bytes;
    this.#budget.take(bytes, this.#bytes);
    // Called in order once the kernel accepts the bytes.
    write(() => {
      const sent = this.#pending.shift();
      if (!sent) return; // Settled by the close handler.
      this.#bytes -= sent.bytes;
      this.#budget.used -= sent.bytes;
    });
    return true;
  }

  close(code: number, reason: string): void {
    this.#socket.close(code, reason);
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
    if (this.#cutOff) return; // Still closing, and already counted.
    this.#cutOff = true;
    this.#budget.dropped[reason]++;
    this.#socket.terminate();
  }
}
