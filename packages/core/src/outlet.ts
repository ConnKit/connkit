import { byteLength } from "@connkit/protocol";
import type { Clock, Connection } from "./ports.ts";

/** What may wait for one client. Beyond that it is better off reconnecting, as with a slow socket. */
const HELD_BYTES = 2 ** 20;

/** `commit`: whatever is being stored now. `turn`: only the frames before it. `nothing`: may overtake them. */
export type Needs = "commit" | "turn" | "nothing";

/**
 * One client's connection, behind the store. With a store that commits later, a frame waits here until everything that
 * was written before it is committed, so no client ever learns of something that a crash could undo.
 */
export class Outlet {
  readonly #transport: Connection;
  readonly #clock: Clock;
  readonly #holdMs: number;
  #settled: (then: () => void) => () => void = (then) => {
    then();
    return () => {};
  };
  #delivered: ((bytes: number) => void) | undefined;
  /** Frames that wait, oldest first, with when that began. */
  readonly #waiting: { at: number; bytes: number; cancel: () => void }[] = [];
  #bytes = 0;
  #cancel: (() => void) | undefined;
  #gone = false;

  constructor(transport: Connection, clock: Clock, holdMs: number) {
    this.#transport = transport;
    this.#clock = clock;
    this.#holdMs = holdMs;
  }

  /** `settled` calls back in the order in which it was called. */
  enter(settled: (then: () => void) => () => void, delivered?: (bytes: number) => void): void {
    this.#settled = settled;
    this.#delivered = delivered;
  }

  send(text: string, needs: Needs = "commit"): void {
    this.#pass(needs, () => {
      if (this.#transport.send(text)) this.#delivered?.(byteLength(text));
    }, text.length);
  }

  /** Everything after this waits for what is being stored now, also live messages. For a client that may only get them because of it. */
  fence(): void {
    this.#pass("commit", () => {});
  }

  ping(id: string): void {
    if (!this.#gone) this.#transport.ping(id);
  }

  close(code: number, reason: string): void {
    this.#pass("commit", () => {
      this.forget();
      this.#transport.close(code, reason);
    });
  }

  abort(): void {
    this.forget();
    this.#transport.abort();
  }

  /** Closes without what is still waiting, which must not be sent any more. */
  cut(code: number): void {
    if (this.#gone) return;
    this.forget();
    this.#transport.close(code, "");
  }

  /** The socket is gone, or as good as gone. */
  forget(): void {
    this.#gone = true;
    for (const { cancel } of this.#waiting.splice(0)) cancel();
    this.#bytes = 0;
    this.#cancel?.();
    this.#cancel = undefined;
  }

  #pass(needs: Needs, deliver: () => void, bytes = 0): void {
    if (this.#gone) return;
    if (needs === "nothing" || (needs === "turn" && this.#waiting.length === 0)) return deliver();
    if (this.#bytes + bytes > HELD_BYTES) return this.abort();
    const frame = { at: this.#clock.now(), bytes, cancel: () => {} };
    this.#waiting.push(frame);
    this.#bytes += bytes;
    frame.cancel = this.#settled(() => {
      if (this.#gone) return;
      this.#waiting.shift();
      this.#bytes -= bytes;
      if (this.#waiting.length === 0) {
        this.#cancel?.();
        this.#cancel = undefined;
      }
      deliver();
    });
    if (this.#waiting.length > 0) this.#cancel ??= this.#clock.after(this.#holdMs, () => this.#check());
  }

  /** The client learns nothing while it waits. It is better off reconnecting, which tells it where things stand. */
  #check(): void {
    const age = this.#clock.now() - this.#waiting[0]!.at;
    if (age >= this.#holdMs) return this.abort();
    this.#cancel = this.#clock.after(this.#holdMs - age, () => this.#check());
  }
}
