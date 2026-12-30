import type { Clock, Connection } from "@connkit/core";
import type { WebSocket } from "ws";

export type QueueLimits = {
  /** Undelivered bytes and age at which one slow socket is disconnected. */
  socketBytes: number;
  ageMs: number;
  /** Undelivered bytes across all sockets. */
  totalBytes: number;
};

/** Shared by every socket so that many slow ones together cannot exhaust memory. */
export class QueueBudget {
  readonly limits: QueueLimits;
  used = 0;

  constructor(limits: QueueLimits) {
    this.limits = limits;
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
    const { socketBytes, totalBytes } = this.#budget.limits;
    if (this.#bytes + bytes > socketBytes || this.#budget.used + bytes > totalBytes || this.stalled()) return this.#socket.terminate();
    this.#pending.push({ bytes, at: this.#clock.now() });
    this.#bytes += bytes;
    this.#budget.used += bytes;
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

  stalled(): boolean {
    const oldest = this.#pending[0];
    return oldest !== undefined && this.#clock.now() - oldest.at > this.#budget.limits.ageMs;
  }

  sweep(): void {
    if (this.stalled()) this.#socket.terminate();
  }
}
