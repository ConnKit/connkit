import type { Message } from "@connkit/protocol";
import { Emitter, type Unsubscribe } from "./emitter.ts";
import type { ConnKitError } from "./errors.ts";
import type { SendResult, Session } from "./session.ts";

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
export type InputTiming = { readonly seq: number; readonly epoch: number; readonly receivedAt: number };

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

  protected begin(receive: (frame: Parameters<Parameters<Session["start"]>[0]["frame"]>[0]) => void): void {
    this.session.start({
      frame: (frame) => {
        if (frame.op === "error") this.system.emit("error", this.session.error(frame.code));
        else receive(frame);
      },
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
    return this.session.open;
  }

  /** The room ended or the connection was lost. Not called after your own `leave` or `close`. */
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
      this.system.emit("error", this.session.error("INVALID_DATA", event));
      return undefined;
    }
  }
}

/** One player as the host sees it. The same object is passed to every listener while the player is present. */
export class Player<A extends AppEvents = AppEvents> {
  readonly id: string;
  readonly #session: Session;

  constructor(id: string, session: Session) {
    this.id = id;
    this.#session = session;
  }

  /** Sends to this player only. */
  send(...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.#session.send(event, data, { member: this.id });
  }

  /** Disconnects this player. They can join again as someone new while the room is open. */
  kick(): Promise<void> {
    return this.#session.request({ op: "kick", member: this.id });
  }
}

export class HostRoom<A extends AppEvents = AppEvents> extends Room {
  readonly code: string;
  readonly #players = new Map<string, Player<A>>();
  readonly #joinUrl: (path: string) => string;

  constructor(session: Session, code: string, joinUrl: (path: string) => string, validators?: object) {
    super(session, validators);
    this.code = code;
    this.#joinUrl = joinUrl;
    for (const id of session.welcome.roster ?? []) this.#players.set(id, new Player(id, session));
    this.begin((frame) => {
      if (frame.op === "message") {
        const player = this.#players.get(frame.from);
        const checked = player && this.check(frame);
        if (!checked) return;
        const timing: InputTiming = { seq: frame.seq!, epoch: frame.epoch, receivedAt: frame.receivedAt };
        this.events.emit(frame.event, player, checked.data, timing);
      } else if (frame.op === "presence") {
        if (frame.state === "online") {
          const player = new Player<A>(frame.member, session);
          this.#players.set(player.id, player);
          this.system.emit("join", player);
        } else {
          const player = this.#players.get(frame.member);
          this.#players.delete(frame.member);
          if (player) this.system.emit("leave", player);
        }
      }
    });
  }

  /** Current players by ID, in joining order. */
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

  onLeave(listener: (player: Player<A>) => void): Unsubscribe {
    return this.system.on("leave", listener);
  }

  /** Sends to every player, not back to the host. */
  broadcast(...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.session.send(event, data, "all");
  }

  protected override dispose(): void {
    super.dispose();
    this.#players.clear();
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

  constructor(session: Session, validators?: object) {
    super(session, validators);
    // Unlike crypto.randomUUID, this also works on a LAN page served over plain HTTP.
    this.#nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    this.begin((frame) => {
      const checked = frame.op === "message" ? this.check(frame) : undefined;
      if (frame.op === "message" && checked) this.events.emit(frame.event, checked.data);
    });
  }

  get id(): string {
    return this.session.welcome.id;
  }

  on<K extends Name<A["output"]>>(event: K, listener: (data: A["output"][K]) => void): Unsubscribe {
    return this.events.on(event, listener);
  }

  /** Sends to the host. Never queued: a message sent while disconnected is dropped, not delivered late. */
  send(...[event, data]: SendArgs<A["input"]>): SendResult {
    return this.session.send(event, data);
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
