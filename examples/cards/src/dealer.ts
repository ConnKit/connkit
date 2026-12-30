import type { HostRoom } from "@connkit/sdk";
import { codeOf, TABLE, type Cards } from "./app.ts";
import { deal, handOf, keep, newGame, play, rename, shuffled, tableOf, type Game } from "./game.ts";

const random = (below: number) => crypto.getRandomValues(new Uint32Array(1))[0]! % below;
export type DealerState = {
  readonly game: Game | undefined;
  /** What the host should know or decide. */
  readonly problem?: unknown;
};

/**
 * Runs the game for a room. Every change is saved before anyone hears of it, one after the other. A host that takes
 * over from the last checkpoint therefore never contradicts what a player has been told.
 */
export class Dealer {
  readonly room: HostRoom<Cards>;
  #state: DealerState = { game: undefined };
  #work: Promise<unknown> = Promise.resolve();
  /** A save is under way or its outcome is unknown, so what this page last told players may be out of date. */
  #saving = false;
  readonly #listeners = new Set<() => void>();

  constructor(room: HostRoom<Cards>) {
    this.room = room;
    room.on("name", ({ id }, name) => this.#change((game) => rename(game, id, name)));
    room.on("play", ({ id }, { round, card }) => this.#change((game) => play(game, id, round, card)));
    room.onJoin(({ id }) => this.#show(id));
    room.onPresence(({ id }, link) => void (link === "online" && this.#show(id)));
    room.onLeave(() => this.#change((game) => keep(game, (id) => room.players.has(id))));
    // Runs before the SDK lets the game go on, and repeats what was lost with the connection.
    room.onConnection((state) => void (state === "online" && this.#publish()));
  }

  /** A room that was just created. */
  async begin(): Promise<this> {
    const game = newGame();
    try {
      await this.room.checkpoint(game); // From here on there is always something to restore.
    } catch (problem) {
      this.room.close(); // Nobody has joined yet.
      throw problem;
    }
    this.#set({ game });
    this.#publish();
    return this;
  }

  /** A room that another page, or an earlier life of this one, has run so far. */
  async restore(): Promise<this> {
    try {
      const saved = await this.room.getCheckpoint();
      const game = keep(saved?.data ?? newGame(), (id) => this.room.players.has(id)); // Some may have left meanwhile.
      await this.#seat(game);
      await this.#resume(game, saved === undefined);
    } catch (problem) {
      if (this.room.stats.state === "closed") throw problem;
      this.#set({ game: undefined, problem }); // Often INCOMPATIBLE. Players keep waiting until the host decides.
    }
    return this;
  }

  /** Gives up the saved game, but keeps the room and its players. */
  async restart(): Promise<void> {
    const game = newGame();
    try {
      await this.#seat(game);
      await this.#resume(game, true);
    } catch (problem) {
      this.#set({ game: undefined, problem });
    }
  }

  async #resume(game: Game, restart: boolean): Promise<void> {
    await this.room.checkpoint(game);
    this.#set({ game });
    this.#publish(); // First what players should see, then the permission to act on it.
    await this.room.ready({ restart });
  }

  deal(): Promise<void> {
    return this.#change((game) => deal(game, [...this.room.players.values()].filter(({ online }) => online).map(({ id }) => id), shuffled(random)));
  }
  /** Out of this game, but still in the room. */
  dismiss(player: string): Promise<void> {
    return this.#change((game) => ({ ...keep({ ...game, names: {} }, (id) => id !== player), names: game.names }));
  }

  /** Saves the game a last time and returns the code for the next host. */
  handOver(): Promise<string> {
    return this.room.transfer(async () => {
      await this.#work;
      if (this.#state.game) await this.room.checkpoint(this.#state.game);
    });
  }

  #change(change: (game: Game) => Game): Promise<void> {
    const work = this.#work.then(async () => {
      const { game } = this.#state;
      if (!game) return;
      const next = change(game);
      if (next === game) return;
      this.#saving = true;
      try {
        await this.#seat(next);
        await this.#save(next);
        this.#set({ game: next });
      } catch (problem) {
        if (this.room.stats.state !== "closed") this.#set({ game, problem });
      }
      this.#saving = false;
      this.#publish(); // After a failure this gives players their card back.
    });
    this.#work = work;
    return work;
  }

  /**
   * Without an answer it may have been saved or not, and a successor would go on from it if it was. So neither the old
   * nor the new game may be shown until saving it again has succeeded.
   */
  async #save(game: Game): Promise<void> {
    for (;;) {
      try {
        return void (await this.room.checkpoint(game));
      } catch (error) {
        if (!["DISCONNECTED", "UNREACHABLE"].includes(codeOf(error)!) || this.room.stats.state === "closed") throw error;
        if (!this.room.connected) await new Promise<void>((resolve) => {
          const done = () => {
            stop();
            end();
            resolve();
          };
          const stop = this.room.onConnection((state) => void (state === "online" && done()));
          const end = this.room.onClose(done);
        });
      }
    }
  }

  /** Whoever leaves the table is out of the group before the next message to it. */
  async #seat({ phase, seats }: Game): Promise<void> {
    const seated = new Set(phase === "playing" ? seats.map(({ id }) => id) : []);
    for (const player of [...this.room.players.values()]) {
      const listed = player.groups.includes(TABLE);
      if (seated.has(player.id) && !listed) await this.room.addToGroup(TABLE, player);
      if (!seated.has(player.id) && listed) await this.room.removeFromGroup(TABLE, player);
    }
  }

  /** Public things to everyone, a hand only to its player. */
  #publish(): void {
    const { game } = this.#state;
    if (!game || this.#saving || !this.room.connected) return; // Follows as soon as it is saved.
    this.room.setState(tableOf(game)).catch(() => {}); // Repeated after a reconnect.
    for (const id of this.room.players.keys()) this.#show(id);
    if (game.phase === "playing") this.room.group(TABLE).send("turn", { round: game.round });
  }
  #show(id: string): void {
    if (this.#state.game && !this.#saving) this.room.players.get(id)?.send("hand", handOf(this.#state.game, id) ?? null);
  }

  get state(): DealerState {
    return this.#state;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  #set(state: DealerState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}
