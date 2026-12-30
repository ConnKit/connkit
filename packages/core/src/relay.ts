import { byteLength, errorFrame, normalizeCode, parseClientFrame, type Checked, type ClientFrame, type ErrorCode, type ServerFrame } from "@connkit/protocol";
import { Bucket, type Rate } from "./bucket.ts";
import type { Clock, Connection, Ids } from "./ports.ts";
import { createRoom, HOST, step, type RoomEvent, type RoomState, type Step } from "./room.ts";

export type Limits = {
  rooms: number;
  /** Per room. The default when a host does not ask, and the most it may ask for. */
  players: { default: number; max: number };
  /** Sockets that have not said hello yet. */
  strangers: number;
  helloMs: number;
  /** Lifetime of an unused ticket, and so of a room whose host never arrives. */
  ticketMs: number;
  participantRate: Rate;
  hostRate: Rate;
  /** Bytes a host may cause to be delivered in one room. */
  egressRate: Rate;
};

export const DEFAULT_LIMITS: Limits = {
  rooms: 64,
  players: { default: 100, max: 250 },
  strangers: 128,
  helloMs: 5_000,
  ticketMs: 30_000,
  participantRate: { perSecond: 20, burst: 40 },
  hostRate: { perSecond: 200, burst: 400 },
  egressRate: { perSecond: 8 * 2 ** 20, burst: 16 * 2 ** 20 },
};

/** Close code for every deliberate disconnect. The preceding `error` frame and the close reason carry the code. */
export const CLOSE_CODE = 4000;

export type Allocated = { sessionId: string; code: string; ticket: string };
export type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode };

type Bound = { connection: Connection; rate: Bucket };
type Session = { app: string; code: string; state: RoomState; sockets: Map<string, Bound>; tickets: Set<string>; egress: Bucket };
type Grant = { session: Session; member: string; cancel: () => void };

/** What a transport drives for each socket. */
export interface RelaySocket {
  /** Null for a binary frame, which v1 does not use. */
  receive(text: string | null): void;
  closed(): void;
}

/** Owns rooms, codes, tickets and quotas on one process. Every method is synchronous, so allocation cannot race. */
export class Relay {
  readonly #clock: Clock;
  readonly #ids: Ids;
  readonly #limits: Limits;
  readonly #codes = new Map<string, Session>();
  readonly #grants = new Map<string, Grant>();
  /** Refuses each socket that has not said hello yet. */
  readonly #strangers = new Set<(code: ErrorCode) => void>();
  #stopped = false;

  constructor(options: { clock: Clock; ids: Ids; limits?: Partial<Limits> }) {
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
  }

  get stats(): { rooms: number; tickets: number; strangers: number } {
    return { rooms: this.#codes.size, tickets: this.#grants.size, strangers: this.#strangers.size };
  }

  create(app: string, maxPlayers = this.#limits.players.default): Result<Allocated> {
    if (this.#stopped) return { ok: false, code: "INTERNAL" };
    if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > this.#limits.players.max) return { ok: false, code: "MALFORMED" };
    if (this.#codes.size >= this.#limits.rooms) return { ok: false, code: "FULL" };
    let code = this.#ids.code();
    for (let tries = 1; this.#codes.has(key(app, code)); tries++) {
      if (tries === 20) return { ok: false, code: "FULL" };
      code = this.#ids.code();
    }
    const session: Session = {
      app, code, state: createRoom(this.#ids.session(), this.#ids.clockEpoch(), maxPlayers),
      sockets: new Map(), tickets: new Set(), egress: new Bucket(this.#clock, this.#limits.egressRate),
    };
    this.#codes.set(key(app, code), session);
    return this.#grant(session, HOST);
  }

  join(app: string, rawCode: string): Result<Allocated> {
    const code = normalizeCode(rawCode);
    const session = code && this.#codes.get(key(app, code));
    if (!session) return { ok: false, code: "NOT_FOUND" };
    const { reserved, error } = this.#apply(session, { type: "reserve" });
    return reserved === undefined ? { ok: false, code: error ?? "INTERNAL" } : this.#grant(session, reserved);
  }

  /** Undefined when too many sockets are waiting to say hello. The transport then closes this one. */
  connect(connection: Connection): RelaySocket | undefined {
    if (this.#stopped || this.#strangers.size >= this.#limits.strangers) return undefined;
    let bound: { session: Session; member: string } | undefined;
    const settle = () => {
      this.#strangers.delete(refuse);
      cancel();
    };
    const refuse = (code: ErrorCode) => {
      settle();
      farewell(connection, code);
    };
    this.#strangers.add(refuse);
    const cancel = this.#clock.after(this.#limits.helloMs, () => refuse("INVALID_CREDENTIAL"));

    return {
      receive: (text) => {
        if (bound) return this.#receive(bound.session, bound.member, connection, text);
        if (!this.#strangers.has(refuse)) return;
        const hello = text === null ? ({ ok: false, code: "MALFORMED" } as const) : parseClientFrame(text);
        if (!hello.ok) return refuse(hello.code);
        if (hello.value.op !== "hello") return refuse("FORBIDDEN");
        const grant = this.#redeem(hello.value.ticket);
        if (!grant) return refuse("INVALID_CREDENTIAL");
        settle();
        bound = grant;
        const { session, member } = grant;
        const rate = member === HOST ? this.#limits.hostRate : this.#limits.participantRate;
        session.sockets.set(member, { connection, rate: new Bucket(this.#clock, rate) });
        this.#apply(session, { type: "bind", member });
      },
      closed: () => {
        settle();
        // Already unbound if the relay closed it, so a late close cannot remove anyone.
        if (bound && bound.session.sockets.get(bound.member)?.connection === connection) {
          bound.session.sockets.delete(bound.member);
          this.#apply(bound.session, { type: "gone", member: bound.member });
        }
      },
    };
  }

  /** Ends every room, disconnects everyone and refuses anything new. */
  stop(): void {
    this.#stopped = true;
    for (const refuse of [...this.#strangers]) refuse("CLOSED");
    for (const session of [...this.#codes.values()]) this.#end(session, "CLOSED");
  }

  #grant(session: Session, member: string): Result<Allocated> {
    const ticket = this.#ids.ticket();
    const cancel = this.#clock.after(this.#limits.ticketMs, () => {
      this.#redeem(ticket);
      this.#apply(session, member === HOST ? { type: "expire" } : { type: "gone", member });
    });
    this.#grants.set(ticket, { session, member, cancel });
    session.tickets.add(ticket);
    return { ok: true, sessionId: session.state.session, code: session.code, ticket };
  }

  /** Single use. A ticket names a session, never a code, so it cannot reach a room that later reuses the code. */
  #redeem(ticket: string): Grant | undefined {
    const grant = this.#grants.get(ticket);
    if (!grant) return undefined;
    grant.cancel();
    this.#grants.delete(ticket);
    grant.session.tickets.delete(ticket);
    return grant;
  }

  #receive(session: Session, member: string, connection: Connection, text: string | null): void {
    const socket = session.sockets.get(member);
    if (socket?.connection !== connection) return; // Kicked, left or ended, with frames still in flight.
    const reply = (frame: ServerFrame) => connection.send(JSON.stringify(frame));

    const checked: Checked<ClientFrame> = text === null ? { ok: false, code: "MALFORMED" } : parseClientFrame(text);
    const requestId = checked.ok ? requestIdOf(checked.value) : checked.requestId;
    if (!socket.rate.take(1)) return reply(errorFrame("RATE_LIMITED", requestId));
    if (!checked.ok) return reply(errorFrame(checked.code, requestId));

    const frame = checked.value;
    const at = this.#clock.now();
    if (frame.op === "hello") return reply(errorFrame("FORBIDDEN"));
    if (frame.op === "ping") return reply({ v: 1, op: "pong", t1: frame.t1, t2: at, t3: this.#clock.now() });
    this.#apply(session, { type: "frame", member, frame, at });
  }

  #apply(session: Session, event: RoomEvent): Step {
    const result = step(session.state, event);
    session.state = result.state;
    for (const effect of result.effects) {
      if (effect.type === "send") {
        const text = JSON.stringify(effect.frame); // Once, however many recipients there are.
        // A host's message changes no state, so it can still be refused here, where its true cost is known.
        if (effect.frame.op === "message" && effect.frame.from === HOST && !session.egress.take(byteLength(text) * effect.to.length)) {
          const requestId = event.type === "frame" ? event.frame.requestId : undefined;
          session.sockets.get(HOST)?.connection.send(JSON.stringify(errorFrame("RATE_LIMITED", requestId)));
          continue;
        }
        for (const id of effect.to) session.sockets.get(id)?.connection.send(text);
      } else if (effect.type === "drop") {
        this.#drop(session, effect.member, effect.code);
      } else {
        this.#end(session, effect.code);
      }
    }
    return result;
  }

  #drop(session: Session, member: string, code?: ErrorCode): void {
    const socket = session.sockets.get(member);
    if (!socket) return;
    session.sockets.delete(member);
    if (code) farewell(socket.connection, code);
    else socket.connection.close(1000, "");
  }

  #end(session: Session, code: ErrorCode): void {
    // Only this session's own entry: the code may already belong to a newer room.
    const slot = key(session.app, session.code);
    if (this.#codes.get(slot) === session) this.#codes.delete(slot);
    session.state = { ...session.state, status: "ended" };
    for (const ticket of [...session.tickets]) this.#redeem(ticket);
    for (const member of [...session.sockets.keys()]) this.#drop(session, member, code);
  }
}

const key = (app: string, code: string): string => `${app}:${code}`;
const requestIdOf = (frame: ClientFrame): string | undefined => ("requestId" in frame ? frame.requestId : undefined);

function farewell(connection: Connection, code: ErrorCode): void {
  connection.send(JSON.stringify(errorFrame(code)));
  connection.close(CLOSE_CODE, code);
}
