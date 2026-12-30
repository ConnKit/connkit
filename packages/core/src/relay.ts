import { byteLength, errorFrame, normalizeCode, parseClientFrame, type Checked, type ClientFrame, type ErrorCode, type ServerFrame } from "@connkit/protocol";
import { Bucket, type Rate } from "./bucket.ts";
import { Histogram } from "./metrics.ts";
import type { Clock, Connection, Ids } from "./ports.ts";
import { Probe } from "./probe.ts";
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
  /** Interval between probes of a socket, and how long it may stay silent before it is dropped. */
  heartbeatMs: number;
  silenceMs: number;
  /** How long a disconnected participant keeps its seat, and a room its missing host. */
  participantGraceMs: number;
  hostGraceMs: number;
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
  heartbeatMs: 10_000,
  silenceMs: 30_000,
  participantGraceMs: 90_000,
  hostGraceMs: 15 * 60_000,
  participantRate: { perSecond: 20, burst: 40 },
  hostRate: { perSecond: 200, burst: 400 },
  egressRate: { perSecond: 8 * 2 ** 20, burst: 16 * 2 ** 20 },
};

/** Extra probes right after a bind, so that a baseline exists before the first round. */
const EARLY_PROBES = 4;
const EARLY_PROBE_MS = 200;
/** Markers a host may have waiting. */
const MARKS = 16;

/** Close code for every deliberate disconnect. The preceding `error` frame and the close reason carry the code. */
export const CLOSE_CODE = 4000;

export type Allocated = { sessionId: string; code: string; ticket: string };
export type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode };

type Bound = { connection: Connection; probe: Probe; heard: number; cancelBeat: () => void };
/** What the relay keeps beside the room state for each member. */
type Seat = {
  socket?: Bound | undefined;
  /** Kept across sockets, so reconnecting does not refill it. */
  rate: Bucket;
  /** Oldest first. At most two: the one last proven to have arrived, and the one sent with the latest welcome. */
  secrets: string[];
  ticket?: string | undefined;
  cancelGrace?: (() => void) | undefined;
};
type Session = {
  app: string; code: string; state: RoomState; seats: Map<string, Seat>;
  /** Resume secret to member. */
  secrets: Map<string, string>;
  marks: Set<() => void>; egress: Bucket;
};
type Grant = { session: Session; member: string; credential: string | undefined; cancel: () => void };

export type Metrics = {
  /** Time from reading a frame to queueing everything it caused. */
  relayDelayMs: Histogram["summary"];
  resumes: number;
  /** Members seen on a second socket while the first still looked alive. */
  replaced: number;
  /** Sockets dropped for silence. */
  silent: number;
  /** Frames refused, by reason. */
  rateLimited: number;
  egressLimited: number;
  hostAway: number;
  /** Round trips the relay measured, over all sockets. Slowest is null without any. */
  timing: { sockets: number; measured: number; slowestMs: number | null };
};

/** What a transport drives for each socket. */
export interface RelaySocket {
  /** Null for a binary frame, which v1 does not use. */
  receive(text: string | null): void;
  pong(id: string): void;
  closed(): void;
}

/** Owns rooms, codes, tickets and quotas on one process. Every method is synchronous, so allocation cannot race. */
export class Relay {
  readonly #clock: Clock;
  readonly #ids: Ids;
  readonly #limits: Limits;
  readonly #codes = new Map<string, Session>();
  readonly #sessions = new Map<string, Session>();
  readonly #grants = new Map<string, Grant>();
  /** Refuses each socket that has not said hello yet. */
  readonly #strangers = new Set<(code: ErrorCode) => void>();
  readonly #delay = new Histogram();
  readonly #counts = { resumes: 0, replaced: 0, silent: 0, rateLimited: 0, egressLimited: 0, hostAway: 0 };
  #stopped = false;

  constructor(options: { clock: Clock; ids: Ids; limits?: Partial<Limits> }) {
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
  }

  get stats(): { rooms: number; tickets: number; strangers: number } {
    return { rooms: this.#codes.size, tickets: this.#grants.size, strangers: this.#strangers.size };
  }

  get metrics(): Metrics {
    const now = this.#clock.now();
    const sockets = [...this.#sessions.values()].flatMap(({ seats }) => [...seats.values()]).flatMap(({ socket }) => socket ?? []);
    const rtts = sockets.flatMap(({ probe }) => probe.measure(now)?.rttMs ?? []);
    const slowestMs = rtts.reduce<number | null>((slowest, rtt) => Math.max(slowest ?? 0, rtt), null);
    return { relayDelayMs: this.#delay.summary, ...this.#counts, timing: { sockets: sockets.length, measured: rtts.length, slowestMs } };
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
      seats: new Map(), secrets: new Map(), marks: new Set(), egress: new Bucket(this.#clock, this.#limits.egressRate),
    };
    this.#codes.set(key(app, code), session);
    this.#sessions.set(session.state.session, session);
    return this.#grant(session, HOST);
  }

  join(app: string, rawCode: string): Result<Allocated> {
    const code = normalizeCode(rawCode);
    const session = code && this.#codes.get(key(app, code));
    if (!session) return { ok: false, code: "NOT_FOUND" };
    const { reserved, error } = this.#apply(session, { type: "reserve" });
    return reserved === undefined ? { ok: false, code: error ?? "INTERNAL" } : this.#grant(session, reserved);
  }

  /** A new ticket for a member that proves it was there. It does not matter whether its old socket still looks alive. */
  resume(sessionId: string, credential: string): Result<Allocated> {
    const session = this.#sessions.get(sessionId);
    if (!session) return { ok: false, code: "EXPIRED" };
    const member = session.secrets.get(credential);
    return member === undefined ? { ok: false, code: "INVALID_CREDENTIAL" } : this.#grant(session, member, credential);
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
        this.#bind(grant, connection);
      },
      pong: (id) => {
        const socket = bound && this.#current(bound, connection);
        if (!socket) return;
        socket.heard = this.#clock.now();
        socket.probe.answer(id, socket.heard);
      },
      closed: () => {
        settle();
        // Already unbound if the relay closed or replaced it, so a late close cannot disconnect anyone.
        if (bound && this.#current(bound, connection)) this.#lose(bound.session, bound.member);
      },
    };
  }

  /** Ends every room, disconnects everyone and refuses anything new. */
  stop(): void {
    this.#stopped = true;
    for (const refuse of [...this.#strangers]) refuse("CLOSED");
    for (const session of [...this.#codes.values()]) this.#end(session, "CLOSED");
  }

  #grant(session: Session, member: string, credential?: string): Result<Allocated> {
    let seat = session.seats.get(member);
    if (!seat) {
      const rate = member === HOST ? this.#limits.hostRate : this.#limits.participantRate;
      session.seats.set(member, (seat = { rate: new Bucket(this.#clock, rate), secrets: [] }));
    }
    if (seat.ticket !== undefined) this.#redeem(seat.ticket); // One at a time, however often a client retries.
    const ticket = this.#ids.ticket();
    const cancel = this.#clock.after(this.#limits.ticketMs, () => {
      this.#redeem(ticket);
      // A seat that has a secret does not depend on this ticket.
      if (credential === undefined) this.#apply(session, { type: "expire", member });
    });
    this.#grants.set(ticket, { session, member, credential, cancel });
    seat.ticket = ticket;
    return { ok: true, sessionId: session.state.session, code: session.code, ticket };
  }

  /** Single use. A ticket names a session, never a code, so it cannot reach a room that later reuses the code. */
  #redeem(ticket: string): Grant | undefined {
    const grant = this.#grants.get(ticket);
    if (!grant) return undefined;
    grant.cancel();
    this.#grants.delete(ticket);
    const seat = grant.session.seats.get(grant.member);
    if (seat?.ticket === ticket) seat.ticket = undefined;
    return grant;
  }

  #current({ session, member }: { session: Session; member: string }, connection: Connection): Bound | undefined {
    const socket = session.seats.get(member)?.socket;
    return socket?.connection === connection ? socket : undefined;
  }

  #bind({ session, member, credential }: Grant, connection: Connection): void {
    const seat = session.seats.get(member)!;
    if (credential !== undefined) this.#counts.resumes++;
    if (seat.socket) {
      this.#counts.replaced++;
      this.#unbind(session, member);
      farewell(seat.socket.connection, "REPLACED");
    }
    seat.cancelGrace?.();

    const resume = this.#ids.resume();
    // The client has shown that it holds `credential`, so nothing else it was sent before matters.
    this.#keepSecrets(session, member, credential === undefined ? [resume] : [credential, resume]);
    const at = this.#clock.now();
    const wasSuspended = session.state.status === "suspended";
    seat.socket = { connection, probe: new Probe(), heard: at, cancelBeat: () => {} };
    this.#apply(session, { type: "bind", member, resume, at });
    this.#beat(session, member, seat.socket, EARLY_PROBES);

    // Seats lost while the host was away start their grace period now.
    if (wasSuspended && member === HOST) for (const [id, seat] of session.state.participants) if (seat === "disconnected") this.#startGrace(session, id);
  }

  #keepSecrets(session: Session, member: string, secrets: string[]): void {
    const seat = session.seats.get(member)!;
    for (const old of seat.secrets) session.secrets.delete(old);
    for (const secret of secrets) session.secrets.set(secret, member);
    seat.secrets = secrets;
  }

  #beat(session: Session, member: string, socket: Bound, early: number): void {
    const now = this.#clock.now();
    const { heartbeatMs, silenceMs } = this.#limits;
    if (now - socket.heard >= silenceMs) {
      this.#counts.silent++;
      this.#lose(session, member);
      return socket.connection.abort();
    }
    socket.connection.ping(socket.probe.start(now));
    const wait = Math.min(early > 0 ? EARLY_PROBE_MS : heartbeatMs, socket.heard + silenceMs - now);
    socket.cancelBeat = this.#clock.after(wait, () => {
      // If this ran late the relay itself was suspended, and answers may still be waiting to be read.
      if (this.#clock.now() - now - wait > heartbeatMs) socket.heard = this.#clock.now();
      this.#beat(session, member, socket, early - 1);
    });
  }

  /** Forgets a socket without telling the room. */
  #unbind(session: Session, member: string): void {
    const seat = session.seats.get(member);
    if (!seat?.socket) return;
    seat.socket.cancelBeat();
    // Markers answer to one connection. The next host socket has to ask again.
    if (member === HOST) {
      for (const cancel of session.marks) cancel();
      session.marks.clear();
    }
  }

  #lose(session: Session, member: string): void {
    this.#unbind(session, member);
    session.seats.get(member)!.socket = undefined;
    this.#apply(session, { type: "lost", member });
    if (member === HOST || session.state.status === "active") this.#startGrace(session, member);
  }

  #startGrace(session: Session, member: string): void {
    const seat = session.seats.get(member)!;
    seat.cancelGrace?.();
    seat.cancelGrace = this.#clock.after(member === HOST ? this.#limits.hostGraceMs : this.#limits.participantGraceMs,
      () => this.#apply(session, { type: "expire", member }));
  }

  #receive(session: Session, member: string, connection: Connection, text: string | null): void {
    const socket = this.#current({ session, member }, connection);
    if (!socket) return; // Replaced, kicked, left or ended, with frames still in flight.
    const at = this.#clock.now();
    socket.heard = at;
    const seat = session.seats.get(member)!;
    // Any frame proves that the welcome arrived, and with it the newest secret.
    if (seat.secrets.length > 1) {
      this.#keepSecrets(session, member, seat.secrets.slice(-1));
      if (seat.ticket !== undefined) this.#redeem(seat.ticket);
    }
    this.#dispatch(session, member, socket, seat, text, at);
    this.#delay.record(this.#clock.now() - at);
  }

  #dispatch(session: Session, member: string, { connection, probe }: Bound, seat: Seat, text: string | null, at: number): void {
    const reply = (frame: ServerFrame) => connection.send(JSON.stringify(frame));
    const checked: Checked<ClientFrame> = text === null ? { ok: false, code: "MALFORMED" } : parseClientFrame(text);
    const requestId = checked.ok ? requestIdOf(checked.value) : checked.requestId;
    // A goodbye always counts. Its sender is gone before it could hear that it was refused.
    const goodbye = checked.ok && checked.value.op === (member === HOST ? "close" : "leave");
    if (!goodbye && !seat.rate.take(1)) {
      this.#counts.rateLimited++;
      return reply(errorFrame("RATE_LIMITED", requestId));
    }
    if (!checked.ok) return reply(errorFrame(checked.code, requestId));

    const frame = checked.value;
    if (frame.op === "hello") return reply(errorFrame("FORBIDDEN"));
    if (frame.op === "ping") return reply({ v: 1, op: "pong", t1: frame.t1, t2: at, t3: this.#clock.now() });
    if (frame.op === "timing") {
      if (member !== HOST) return reply(errorFrame("FORBIDDEN", requestId));
      const members = [...session.seats].flatMap(([id, { socket }]) => {
        const measured = id === HOST ? undefined : socket?.probe.measure(at);
        return measured ? [{ member: id, ...measured }] : [];
      });
      return reply({ v: 1, op: "timing", requestId: frame.requestId, members });
    }
    if (frame.op === "mark" && session.marks.size >= MARKS) return reply(errorFrame("RATE_LIMITED", requestId));
    if (frame.op === "send" && member !== HOST && session.state.status === "suspended") this.#counts.hostAway++;

    const measured = member === HOST ? undefined : probe.measure(at);
    this.#apply(session, {
      type: "frame", member, frame, at,
      // Half the round trip, which could all have been spent in either direction.
      ...(measured ? { delay: { ms: measured.rttMs / 2, uncertaintyMs: measured.rttMs / 2 + measured.jitterMs } } : {}),
    });
  }

  /** Inputs are stamped as they are dispatched, so once the clock is past the deadline no earlier stamp can follow. */
  #mark(session: Session, requestId: string, deadline: number): void {
    const now = this.#clock.now();
    if (now > deadline) return void this.#apply(session, { type: "passed", requestId, deadline });
    const cancel = this.#clock.after(Math.floor(deadline - now) + 1, () => {
      session.marks.delete(cancel);
      this.#mark(session, requestId, deadline);
    });
    session.marks.add(cancel);
  }

  #apply(session: Session, event: RoomEvent): Step {
    const result = step(session.state, event);
    session.state = result.state;
    for (const effect of result.effects) {
      if (effect.type === "send") {
        const text = JSON.stringify(effect.frame); // Once, however many recipients there are.
        // A host's message changes no state, so it can still be refused here, where its true cost is known.
        if (effect.frame.op === "message" && effect.frame.from === HOST && !session.egress.take(byteLength(text) * effect.to.length)) {
          this.#counts.egressLimited++;
          const requestId = event.type === "frame" ? event.frame.requestId : undefined;
          session.seats.get(HOST)?.socket?.connection.send(JSON.stringify(errorFrame("RATE_LIMITED", requestId)));
          continue;
        }
        for (const id of effect.to) session.seats.get(id)?.socket?.connection.send(text);
      } else if (effect.type === "mark") {
        this.#mark(session, effect.requestId, effect.deadline);
      } else if (effect.type === "drop") {
        this.#drop(session, effect.member, effect.code);
      } else {
        this.#end(session, effect.code);
      }
    }
    return result;
  }

  /** The member is gone for good, with everything that could bring it back. */
  #drop(session: Session, member: string, code?: ErrorCode): void {
    const seat = session.seats.get(member);
    if (!seat) return;
    seat.cancelGrace?.();
    if (seat.ticket !== undefined) this.#redeem(seat.ticket);
    this.#keepSecrets(session, member, []);
    this.#unbind(session, member);
    session.seats.delete(member);
    if (!seat.socket) return;
    if (code) farewell(seat.socket.connection, code);
    else seat.socket.connection.close(1000, "");
  }

  #end(session: Session, code: ErrorCode): void {
    this.#sessions.delete(session.state.session);
    // Only this session's own entry: the code may already belong to a newer room.
    const slot = key(session.app, session.code);
    if (this.#codes.get(slot) === session) this.#codes.delete(slot);
    session.state = { ...session.state, status: "ended" };
    for (const member of [...session.seats.keys()]) this.#drop(session, member, code);
  }
}

const key = (app: string, code: string): string => `${app}:${code}`;
const requestIdOf = (frame: ClientFrame): string | undefined => ("requestId" in frame ? frame.requestId : undefined);

function farewell(connection: Connection, code: ErrorCode): void {
  connection.send(JSON.stringify(errorFrame(code)));
  connection.close(CLOSE_CODE, code);
}
