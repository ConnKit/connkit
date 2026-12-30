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
  resume(): string;
  clockEpoch(): string;
}

/** One client socket. Every call is fire and forget; the transport bounds its own queue. */
export interface Connection {
  send(text: string): void;
  /** Asks the client's transport to echo `id` through `RelaySocket.pong`, without involving the application. */
  ping(id: string): void;
  /** Closes after everything sent so far. */
  close(code: number, reason: string): void;
  /** Drops the socket at once. The other side has stopped answering. */
  abort(): void;
}
