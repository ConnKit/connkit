/** Monotonic milliseconds plus timers. */
export interface Clock {
  now(): number;
  /** Returns a function that cancels the timer. */
  after(ms: number, fn: () => void): () => void;
}

export interface Ids {
  session(): string;
  code(): string;
  ticket(): string;
  clockEpoch(): string;
}

/** One client socket. Both calls are fire and forget; the transport bounds its own queue. */
export interface Connection {
  send(text: string): void;
  close(code: number, reason: string): void;
}
