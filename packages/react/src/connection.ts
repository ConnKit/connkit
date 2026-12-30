import { ConnKitError, type HostRoom, type Participant } from "@connkit/sdk";

/** What both sides of a room have in common, whatever its events are. */
export type AnyRoom = HostRoom<any> | Participant<any>;
export type ConnectionState<R> =
  /** `error` says why the last attempt failed, if there was one. */
  | { readonly phase: "idle"; readonly error?: unknown }
  | { readonly phase: "opening" }
  | { readonly phase: "open"; readonly room: R }
  /** `error` says why, unless this side ended it. */
  | { readonly phase: "ended"; readonly error?: ConnKitError };

/**
 * One place in a room for one page. It lives outside of React, normally as a module constant, because mounting,
 * unmounting and rendering twice must neither create a room nor leave one.
 */
export class Connection<R extends AnyRoom> {
  #state: ConnectionState<R> = { phase: "idle" };
  #opening: Promise<void> | undefined;
  readonly #listeners = new Set<() => void>();

  /**
   * Enters a room, unless this is happening or has happened. `enter` may resolve with undefined if there is no room to
   * return to. Attach game logic in there, before it returns, so that it misses nothing. Never rejects: see `state`.
   */
  open(enter: () => Promise<R | undefined>): Promise<void> {
    if (this.#state.phase === "open") return Promise.resolve();
    this.#opening ??= this.#open(enter).finally(() => void (this.#opening = undefined));
    return this.#opening;
  }

  async #open(enter: () => Promise<R | undefined>): Promise<void> {
    this.#set({ phase: "opening" });
    try {
      const room = await enter();
      if (!room) return this.#set({ phase: "idle" });
      if (room.stats.state === "closed") return this.#set({ phase: "ended" }); // While `enter` was still busy with it.
      room.onClose((error) => this.#set({ phase: "ended", error }));
      this.#set({ phase: "open", room });
    } catch (error) {
      this.#set({ phase: "idle", error });
    }
  }

  /** Leaves the room, or closes it for everyone if this is the host. */
  end(): void {
    if (this.#state.phase !== "open") return;
    const { room }: { room: AnyRoom } = this.#state;
    if ("close" in room) room.close();
    else room.leave();
    this.#set({ phase: "ended" });
  }

  get state(): ConnectionState<R> {
    return this.#state;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  #set(state: ConnectionState<R>): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}
