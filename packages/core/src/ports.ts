/** Monotonic milliseconds plus timers. */
export interface Clock {
  now(): number;
  /** Wall-clock milliseconds, only for what has to make sense to another process. Advances in step with `now`. */
  wall(): number;
  /** Returns a function that cancels the timer. */
  after(ms: number, fn: () => void): () => void;
}

export interface Ids {
  session(): string;
  code(): string;
  ticket(): string;
  resume(): string;
  clockEpoch(): string;
  collection(): string;
  /** A code for a host to write down, in the form that `normalizeCredential` returns. */
  recovery(): string;
  /** One way. Secrets are compared and stored only in this form. */
  digest(secret: string): string;
}

/** One client socket. Every call is fire and forget; the transport bounds its own queue. */
export interface Connection {
  /** False if it was not even queued. */
  send(text: string): boolean;
  /** Asks the client's transport to echo `id` through `RelaySocket.pong`, without involving the application. */
  ping(id: string): void;
  /** Closes after everything sent so far. */
  close(code: number, reason: string): void;
  /** Drops the socket at once. The other side has stopped answering. */
  abort(): void;
}

/** Hears what a room uses, for metering. Called while the relay works, so it must return quickly and not call back. */
export interface Usage {
  /** One socket that has said hello, and its end. */
  connected(app: string): void;
  disconnected(app: string): void;
  /** A message or an answer that the relay took on. */
  accepted(app: string): void;
  /** UTF-8 bytes of a frame, once per recipient whose socket took it. */
  delivered(app: string, bytes: number): void;
}
