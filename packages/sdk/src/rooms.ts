import type { Link, Marked, Message, Timing } from "@connkit/protocol";
import type { Clock } from "./clock.ts";
import { Emitter, type Unsubscribe } from "./emitter.ts";
import type { ConnKitError } from "./errors.ts";
import type { ConnectionState, Handlers, SendResult, Session } from "./session.ts";

/** Events an application exchanges. `input` goes from players to the host, `output` from the host to players. */
export type AppEvents = { input: object; output: object };
export type Name<E> = keyof E & string;
/** T, with anything JSON would drop or change replaced by never. */
type JsonSafe<T> = unknown extends T ? T
  : T extends string | number | boolean | null ? T
  : T extends undefined | bigint | symbol | ((...args: never) => unknown) | { toJSON: unknown }
    | ReadonlyMap<any, any> | ReadonlySet<any> | ArrayBufferView | ArrayBuffer ? never
  : { [K in keyof T]: JsonSafe<Exclude<T[K], undefined>> | Extract<T[K], undefined> };
/** One [event, data] pair, so the data always belongs to the event even when the event is a union. */
export type SendArgs<E> = {
  [K in Name<E>]: [event: K, data: [E[K]] extends [JsonSafe<E[K]>] ? E[K] : never]
}[Name<E>];
/** Returns the typed value or throws. Schema libraries' `parse` functions fit. */
export type Validator<T> = (data: unknown) => T;
export type Validators<A extends AppEvents> = {
  input?: { [K in Name<A["input"]>]?: Validator<A["input"][K]> };
  output?: { [K in Name<A["output"]>]?: Validator<A["output"][K]> };
};

/** Relay clock and order for one input. `seq` increases across every player in the room. */
export type InputTiming = {
  readonly seq: number; readonly epoch: number; readonly receivedAt: number;
  /** Receipt minus half the sender's round trip. An assumption, not an observation. Null until it was measured. */
  readonly estimatedSentAt: number | null;
  readonly uncertaintyMs: number | null;
};
/** One player's round trip as the relay measures it, without trusting the player's device. */
export type PlayerTiming = { readonly rttMs: number; readonly jitterMs: number; readonly ageMs: number };
export type Mark = { readonly seq: number; readonly deadline: number };
export type ConnectionStats = { readonly state: ConnectionState; readonly rttMs: number | null; readonly jitterMs: number | null; readonly bufferedBytes: number; readonly reconnects: number };

type Table = Record<string, Validator<unknown> | undefined>;

/** What both roles share: subscriptions, validation and the end of a connection. */
abstract class Room {
  protected readonly session: Session;
  protected readonly events = new Emitter();
  /** Lifecycle listeners live apart, so an application event may use any name. */
  protected readonly system = new Emitter();
  readonly #validators: Table;

  constructor(session: Session, validators: object = {}) {
    this.session = session;
    this.#validators = validators as Table;
  }

  protected begin(receive: Handlers["frame"]): void {
    this.session.start({
      frame: (frame) => {
        if (frame.op === "error") this.system.emit("error", this.session.error(frame.code, { retryable: frame.retryable }));
        else receive(frame);
      },
      state: (state) => this.system.emit("connection", state),
      close: (error) => {
        this.system.emit("close", error);
        this.dispose();
      },
    });
  }

  get sessionId(): string {
    return this.session.welcome.session;
  }

  get connected(): boolean {
    return this.session.state === "online";
  }

  /** Relay time, shared by every device in the room. */
  get clock(): Clock {
    return this.session.clock;
  }

  get stats(): ConnectionStats {
    const { state, bufferedBytes, reconnects, clock } = this.session;
    const { rttMs, jitterMs } = clock.status;
    return { state, rttMs, jitterMs, bufferedBytes, reconnects };
  }

  /**
   * The connection was lost and is being restored, or is back. Messages sent by either side in between are gone,
   * so exchange the current state after `online`.
   */
  onConnection(listener: (state: "online" | "reconnecting") => void): Unsubscribe {
    return this.system.on("connection", listener);
  }

  /** The room is over for this device. A lost connection alone does not cause this. Not called after your own `leave` or `close`. */
  onClose(listener: (error: ConnKitError) => void): Unsubscribe {
    return this.system.on("close", listener);
  }

  /** A message was refused by the relay or failed validation. The connection stays usable. */
  onError(listener: (error: ConnKitError) => void): Unsubscribe {
    return this.system.on("error", listener);
  }

  protected dispose(): void {
    this.events.clear();
    this.system.clear();
  }

  /** Undefined, after reporting it, when the data does not have the declared shape. */
  protected check({ event, data }: Message): { data: unknown } | undefined {
    const validate = Object.hasOwn(this.#validators, event) ? this.#validators[event] : undefined;
    if (!validate) return { data };
    try {
      return { data: validate(data) };
    } catch {
      this.system.emit("error", this.session.error("INVALID_DATA", { event }));
      return undefined;
    }
  }
}

/** One player as the host sees it. The same object is passed to every listener while the player is present. */
export class Player<A extends AppEvents = AppEvents> {
  readonly id: string;
  readonly #session: Session;
  readonly #state: () => Link | undefined;

  constructor(id: string, session: Session, state: () => Link | undefined) {
    this.id = id;
    this.#session = session;
    this.#state = state;
  }

  /** False while they are reconnecting, and after they left. */
  get online(): boolean {
    return this.#state() === "online";
  }

  /** Sends to this player only. */
  send(...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.#session.send(event, data, { member: this.id }, !this.online);
  }

  /** Removes this player, connected or not. They can join again as someone new while the room is open. */
  async kick(): Promise<void> {
    await this.#session.request({ op: "kick", member: this.id });
  }
}

export class HostRoom<A extends AppEvents = AppEvents> extends Room {
  readonly code: string;
  readonly #players = new Map<string, Player<A>>();
  readonly #links = new Map<string, Link>();
  readonly #joinUrl: (path: string) => string;

  constructor(session: Session, code: string, joinUrl: (path: string) => string, validators?: object) {
    super(session, validators);
    this.code = code;
    this.#joinUrl = joinUrl;
    for (const { member, state } of session.welcome.roster ?? []) this.#add(member, state);
    this.begin((frame) => {
      if (frame.op === "message") {
        const player = this.#players.get(frame.from);
        const checked = player && this.check(frame);
        if (!checked) return;
        const { seq, epoch, receivedAt, estimatedSentAt = null, uncertaintyMs = null } = frame;
        const timing: InputTiming = { seq: seq!, epoch, receivedAt, estimatedSentAt, uncertaintyMs };
        this.events.emit(frame.event, player, checked.data, timing);
      } else if (frame.op === "presence") {
        if (frame.state === "departed") this.#remove(frame.member);
        else this.#presence(frame.member, frame.state);
      } else if (frame.op === "welcome") {
        // Catches up with everything that happened while this host was away.
        const roster = frame.roster ?? [];
        const present = new Set(roster.map(({ member }) => member));
        for (const id of [...this.#players.keys()]) if (!present.has(id)) this.#remove(id);
        for (const { member, state } of roster) if (this.#links.get(member) !== state) this.#presence(member, state);
      }
    });
  }

  #add(id: string, state: Link): Player<A> {
    const player = new Player<A>(id, this.session, () => this.#links.get(id));
    this.#players.set(id, player);
    this.#links.set(id, state);
    return player;
  }

  #presence(id: string, state: Link): void {
    const known = this.#players.get(id);
    if (!known) return this.system.emit("join", this.#add(id, state));
    this.#links.set(id, state);
    this.system.emit("presence", known, state);
  }

  #remove(id: string): void {
    const player = this.#players.get(id);
    this.#players.delete(id);
    this.#links.delete(id);
    if (player) this.system.emit("leave", player);
  }

  /** Current players by ID, in joining order. Includes those who are reconnecting. */
  get players(): ReadonlyMap<string, Player<A>> {
    return this.#players;
  }

  /** Address of a player page with this room's code filled in, using the relay's LAN address when it has one. */
  joinUrl(path: string): string {
    return this.#joinUrl(path);
  }

  on<K extends Name<A["input"]>>(event: K, listener: (player: Player<A>, data: A["input"][K], timing: InputTiming) => void): Unsubscribe {
    return this.events.on(event, listener);
  }

  onJoin(listener: (player: Player<A>) => void): Unsubscribe {
    return this.system.on("join", listener);
  }

  /**
   * A player lost its connection, or has a new one. `online` can come without `disconnected` before it. Either way
   * they missed what was sent in between, so send them the current state.
   */
  onPresence(listener: (player: Player<A>, state: "online" | "disconnected") => void): Unsubscribe {
    return this.system.on("presence", listener);
  }

  /** A player left, was kicked, or did not come back in time. */
  onLeave(listener: (player: Player<A>) => void): Unsubscribe {
    return this.system.on("leave", listener);
  }

  /**
   * Resolves once this host has received every input that reached the relay up to `deadline`, a relay time at most a
   * minute ahead. Inputs that arrive later have a later `receivedAt`. Rejects if the connection is lost first.
   */
  async mark(deadline: number): Promise<Mark> {
    const { clock } = this.session;
    const reply = await this.session.request({ op: "mark", clockEpoch: clock.status.epoch, deadline }, Math.max(0, deadline - clock.now()));
    const { seq } = reply as Marked;
    return { seq, deadline };
  }

  /** Round trips by player ID. Players without a usable measurement are missing. */
  async timing(): Promise<ReadonlyMap<string, PlayerTiming>> {
    const { members } = (await this.session.request({ op: "timing" })) as Timing;
    return new Map(members.map(({ member, rttMs, jitterMs, ageMs }) => [member, { rttMs, jitterMs, ageMs }]));
  }

  /** Sends to every player, not back to the host. */
  broadcast(...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.session.send(event, data, "all");
  }

  protected override dispose(): void {
    super.dispose();
    this.#players.clear();
    this.#links.clear();
  }

  /** Ends the room for everyone and frees its code. */
  close(): void {
    this.session.end("close");
    this.dispose();
  }
}

export class Participant<A extends AppEvents = AppEvents> extends Room {
  readonly #nonce: string;
  #inputs = 0;
  #hostOnline: boolean;

  constructor(session: Session, validators?: object) {
    super(session, validators);
    // Unlike crypto.randomUUID, this also works on a LAN page served over plain HTTP.
    this.#nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    this.#hostOnline = session.welcome.status === "active";
    this.begin((frame) => {
      if (frame.op === "message") {
        const checked = this.check(frame);
        if (checked) this.events.emit(frame.event, checked.data);
      } else if (frame.op === "hostStatus" || (frame.op === "welcome" && (frame.status === "active") !== this.#hostOnline)) {
        this.#hostOnline = frame.status === "active";
        this.system.emit("host", this.#hostOnline);
      }
    });
  }

  /** False while the host is reconnecting. Inputs are refused until it is back. */
  get hostOnline(): boolean {
    return this.#hostOnline;
  }

  /** The host lost its connection, or has a new one and may have missed inputs. */
  onHostChange(listener: (online: boolean) => void): Unsubscribe {
    return this.system.on("host", listener);
  }

  get id(): string {
    return this.session.welcome.id;
  }

  on<K extends Name<A["output"]>>(event: K, listener: (data: A["output"][K]) => void): Unsubscribe {
    return this.events.on(event, listener);
  }

  /** Sends to the host. Never queued: a message sent while disconnected or paused is dropped, not delivered late. */
  send(...[event, data]: SendArgs<A["input"]>): SendResult {
    return this.session.send(event, data, undefined, !this.#hostOnline);
  }

  /** An ID for one user action, so the host can ignore a repeat. */
  nextInputId(): string {
    return `${this.#nonce}-${++this.#inputs}`;
  }

  leave(): void {
    this.session.end("leave");
    this.dispose();
  }
}
