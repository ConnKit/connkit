import {
  byteLength, errorFrame, LIMITS, normalizeCode, normalizeCredential, parseClientFrame,
  type Checked, type ClientFrame, type ErrorCode, type RoomStatus, type ServerFrame, type Welcome,
} from "@connkit/protocol";
import { Bucket, type Rate } from "./bucket.ts";
import { COLLECTION_LIMITS, Collections, type CollectionFrame, type CollectionLimits } from "./collections.ts";
import { Histogram } from "./metrics.ts";
import { Outlet } from "./outlet.ts";
import type { Clock, Connection, Ids, Usage } from "./ports.ts";
import { Probe } from "./probe.ts";
import { createRoom, HOST, step, type RoomEvent, type RoomState, type Step } from "./room.ts";
import { Fenced, type Authority, type SnapshotRecord, type Store, type StoredRoom, type Transaction } from "./store.ts";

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
  /** How long a returning or new host may take to get ready before another device may take over. */
  restoreMs: number;
  /** Lifetime of an unused transfer code. */
  transferMs: number;
  /** Frames that one member may send. */
  participantRate: Rate;
  hostRate: Rate;
  /**
   * Bytes of the frames that one member may send. A burst below the largest frame would refuse that frame forever. What
   * arrives beyond this is refused, and beyond `ARRIVALS` times the rate it is not even read.
   */
  participantByteRate: Rate;
  hostByteRate: Rate;
  /** Bytes a host may cause to be delivered in one room. */
  egressRate: Rate;
  collections: CollectionLimits;
  /** How long a frame may wait for the commit it depends on before its connection is dropped. */
  holdMs: number;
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
  restoreMs: 2 * 60_000,
  transferMs: 5 * 60_000,
  participantRate: { perSecond: 20, burst: 40 },
  hostRate: { perSecond: 200, burst: 400 },
  participantByteRate: { perSecond: 64 * 1024, burst: 512 * 1024 },
  hostByteRate: { perSecond: 2 ** 20, burst: 4 * 2 ** 20 },
  egressRate: { perSecond: 8 * 2 ** 20, burst: 16 * 2 ** 20 },
  collections: COLLECTION_LIMITS,
  holdMs: 5_000,
};

/**
 * How many times the byte rate of a member is still read, so that an app that sends too much hears that it was refused
 * and its goodbye is not stuck behind the rest. Beyond that the transport stops reading, and the sender has to wait.
 */
const ARRIVALS = 4;
/** What a refused frame counts as having arrived on top of its size. Reading and answering a tiny one is not free. */
const REFUSAL_BYTES = 512;
/** Extra probes right after a bind, so that a baseline exists before the first round. */
const EARLY_PROBES = 4;
const EARLY_PROBE_MS = 200;
/** Markers a host may have waiting. */
const MARKS = 16;
/** Unused tickets of devices that want to take over one room. */
const CLAIMS = 8;
/** Secrets of earlier hosts to remember, two for each. */
const RETIRED = 32;
/** Keys of kicked members to remember. */
const KICKED = 32;
/** Rooms to remember that their hosts ended, by session ID. */
const CLOSED = 256;
/** Until the next attempt to store something that has already happened. */
const RETRY_MS = 1_000;
/** Shortest secret that a client may choose for itself: a claimant, the creator of a room, or someone who joins. */
const CLAIM_CHARS = 32;

/** Close code for every deliberate disconnect. The preceding `error` frame and the close reason carry the code. */
export const CLOSE_CODE = 4000;
/** Close code when only this process goes away. The room can be resumed at its next one. */
export const RESTART_CODE = 1012;

export type Allocated = { sessionId: string; code: string; ticket: string; host: boolean };
export type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode };

export type CreateOptions = {
  maxPlayers?: number | undefined;
  /** Instead of a generated one. */
  code?: string | undefined;
  /** A secret the creator makes up. The same one gets another ticket for the same room after a lost answer. */
  key?: string | undefined;
  /** The digest of `key`, for a caller that knows only that. */
  credential?: string | undefined;
  /** For a caller that has already recorded the room under this ID, and with this epoch. */
  session?: string | undefined;
  epoch?: number | undefined;
};
/** Contains no codes, so that it can be shown to an operator. */
export type RoomSummary = { session: string; app: string; status: "pending" | RoomStatus; players: number };

/**
 * What became of a room that a running relay was asked to restore. `live`: this relay serves it already, and nothing
 * changed. `expired`: its time to wait for a host was over, so it has been removed. `missing`: the store does not have it,
 * or not for this relay.
 */
export type Restored = { session: string } & ({ outcome: "restored" | "live"; epoch: number } | { outcome: "expired" | "missing" });

type Bound = { connection: Outlet; probe: Probe; heard: number; cancelBeat: () => void };
/** What the relay keeps beside the room state for each member. */
type Seat = {
  socket?: Bound | undefined;
  /** Kept across sockets, so reconnecting does not refill them. */
  rate: Bucket; bytes: Bucket; arrivals: Bucket;
  /** Digests, oldest first. At most two: the one last proven to have arrived, and the one sent with the latest welcome. */
  secrets: readonly string[];
  /** For the welcome that is about to be sent. */
  next?: { resume: string; extra: Partial<Welcome> } | undefined;
  ticket?: string | undefined;
  /** The digest of the secret with which the member joined, if it brought one. */
  key?: string;
  cancelGrace?: (() => void) | undefined;
};
type Session = {
  app: string; code: string; state: RoomState; seats: Map<string, Seat>;
  /** Digest of a resume secret to member. */
  secrets: Map<string, string>;
  marks: Set<() => void>; egress: Bucket; collections: Collections;
  /** Digests of the recovery code, and of what earlier hosts had. */
  recovery: string | null; retired: readonly string[];
  transfer?: { proof: string; cancel: () => void } | undefined;
  claims: string[];
  /** Digests with which members joined who were kicked before they were known to have heard that they are in. Only in memory. */
  kicked: readonly string[];
  /** When the room ends unless a host is ready before, on this relay's clock. Null while it is active. */
  deadline: number | null;
  /** What the store does not know yet because it failed: another deadline than this one, and members who are gone. */
  stored: number | null; owed: Set<string>; cancelRetry: () => void;
  /** Ends the room or the time to restore it, whichever its status calls for. */
  cancelWait: () => void;
  /** The host was gone, not just replaced, since the room was last active. */
  outage: boolean;
};
/** `credential` is the digest that led to it, if any. `adopts`: the bearer wants to become the host of that generation. */
type Grant = {
  session: Session; member: string; credential: string | undefined; cancel: () => void;
  adopts?: { proof: string; generation: number };
};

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
  byteLimited: number;
  egressLimited: number;
  hostAway: number;
  /** Times that a transport was told to stop reading from a socket for a while. */
  paused: number;
  /** Rooms taken over by another host device. */
  adoptions: number;
  /** Commits to the store, during which the relay does nothing else, and those that failed. */
  commitMs: Histogram["summary"];
  notSaved: number;
  /** Round trips the relay measured, over all sockets. Slowest is null without any. */
  timing: { sockets: number; measured: number; slowestMs: number | null };
};

/** What a transport drives for each socket. */
export interface RelaySocket {
  /** Null for a binary frame, which v1 does not use. */
  receive(text: string | null): void;
  /**
   * Counts bytes that came in, of any kind, after the frames in them were passed to `receive`. Returns for how many
   * milliseconds to read nothing more from this socket. Then ask again with 0. Without this, a client that ignores
   * refusals can go on sending as fast as its network allows.
   */
  received(bytes: number): number;
  pong(id: string): void;
  closed(): void;
}

/** Owns rooms, codes, tickets and quotas on one process. Every method is synchronous, so allocation cannot race. */
export class Relay {
  readonly #clock: Clock;
  readonly #ids: Ids;
  readonly #limits: Limits;
  readonly #store: Store;
  readonly #report: (error: unknown) => void;
  readonly #usage: Usage | undefined;
  readonly #codes = new Map<string, Session>();
  readonly #sessions = new Map<string, Session>();
  readonly #grants = new Map<string, Grant>();
  /** Rooms that ended while the store may still have them, by app and code. */
  readonly #ending = new Map<string, string>();
  /**
   * Sessions whose hosts ended them, the latest last, to tell whoever comes back. Only in memory, and nothing else about
   * them, so it cannot be told who is asking.
   */
  readonly #closed = new Set<string>();
  /** Refuses each socket that has not said hello yet. */
  readonly #strangers = new Set<(code: ErrorCode) => void>();
  readonly #delay = new Histogram();
  readonly #commits = new Histogram();
  readonly #counts = { resumes: 0, replaced: 0, silent: 0, rateLimited: 0, byteLimited: 0, egressLimited: 0, hostAway: 0, paused: 0, adoptions: 0, notSaved: 0 };
  /** By session: tries to remove a room from the store that could not be removed before. */
  readonly #removals = new Map<string, () => void>();
  #stopped = false;

  /** Takes over the rooms in `store`. `report` hears of commits that failed. */
  constructor(options: { clock: Clock; ids: Ids; store: Store; limits?: Partial<Limits>; report?: (error: unknown) => void; usage?: Usage }) {
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#store = options.store;
    this.#report = options.report ?? (() => {});
    this.#usage = options.usage;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    for (const stored of this.#store.open()) this.#revive(stored);
    this.#store.watch?.((id) => {
      const session = this.#sessions.get(id);
      if (session) this.#abandon(session);
    });
  }

  get stats(): { rooms: number; tickets: number; strangers: number } {
    return { rooms: this.#sessions.size, tickets: this.#grants.size, strangers: this.#strangers.size };
  }

  get metrics(): Metrics {
    const now = this.#clock.now();
    const sockets = [...this.#sessions.values()].flatMap(({ seats }) => [...seats.values()]).flatMap(({ socket }) => socket ?? []);
    const rtts = sockets.flatMap(({ probe }) => probe.measure(now)?.rttMs ?? []);
    const slowestMs = rtts.reduce<number | null>((slowest, rtt) => Math.max(slowest ?? 0, rtt), null);
    return { relayDelayMs: this.#delay.summary, ...this.#counts, commitMs: this.#commits.summary, timing: { sockets: sockets.length, measured: rtts.length, slowestMs } };
  }

  create(app: string, { maxPlayers = this.#limits.players.default, code: wanted, key: secret, credential = secret === undefined ? undefined : this.#ids.digest(secret), session: id, epoch = 1 }: CreateOptions = {}): Result<Allocated> {
    if (this.#stopped) return { ok: false, code: "INTERNAL" };
    const custom = wanted === undefined ? undefined : normalizeCode(wanted);
    if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > this.#limits.players.max || (wanted !== undefined && custom === undefined)
      || (secret !== undefined && secret.length < CLAIM_CHARS)) return { ok: false, code: "MALFORMED" };
    const known = credential === undefined ? undefined : this.created(app, credential);
    if (known !== undefined) return this.#grant(this.#sessions.get(known)!, HOST, credential);
    // The creator has moved on to another secret, so whoever repeats this one is late or somebody else.
    if (id !== undefined && this.#sessions.has(id)) return { ok: false, code: "INVALID_CREDENTIAL" };
    if (this.#sessions.size >= this.#limits.rooms) return { ok: false, code: "FULL" };
    if (custom !== undefined && this.#codes.has(key(app, custom))) return { ok: false, code: "CODE_TAKEN" };
    let code = custom ?? this.#ids.code();
    for (let tries = 1; this.#codes.has(key(app, code)); tries++) {
      if (tries === 20) return { ok: false, code: "FULL" };
      code = this.#ids.code();
    }
    const session = this.#track(app, code, { ...createRoom(id ?? this.#ids.session(), this.#ids.clockEpoch(), maxPlayers), epoch });
    if (credential !== undefined) {
      this.#seat(session, HOST);
      this.#keepSecrets(session, HOST, [credential]);
    }
    return this.#grant(session, HOST, credential);
  }

  /** The room that was created with a key of this digest, until its host has moved on to another secret. */
  created(app: string, credential: string): string | undefined {
    for (const session of this.#sessions.values()) if (session.app === app && session.secrets.get(credential) === HOST) return session.state.session;
    return undefined;
  }

  /** The room that has this code now, or one that had it and is not yet gone from the store. */
  locate(app: string, rawCode: string): string | undefined {
    const session = this.#find(app, rawCode);
    return typeof session === "string" ? this.#ending.get(key(app, normalizeCode(rawCode) ?? "")) : session.state.session;
  }

  get rooms(): RoomSummary[] {
    return [...this.#sessions.values()].map(({ app, state: { session, status, participants } }) =>
      ({ session, app, status: status as RoomSummary["status"], players: [...participants.values()].filter((seat) => seat !== "reserved").length }));
  }

  /** Ends a room for a reason outside of it. */
  end(sessionId: string, code: ErrorCode): boolean {
    const session = this.#sessions.get(sessionId);
    if (session) this.#end(session, code);
    return session !== undefined;
  }

  #track(app: string, code: string, state: RoomState): Session {
    const session: Session = {
      app, code, state, seats: new Map(), secrets: new Map(), marks: new Set(), egress: new Bucket(this.#clock, this.#limits.egressRate),
      collections: undefined!, recovery: null, retired: [], claims: [], kicked: [], deadline: null, stored: null, owed: new Set(), cancelRetry: () => {}, cancelWait: () => {}, outage: false,
    };
    session.collections = this.#collections(session, []);
    // Only a restored room can find its code in use. Its members come back by session, and newcomers reach the other room.
    const slot = key(app, code);
    if (!this.#codes.has(slot)) this.#codes.set(slot, session);
    this.#sessions.set(state.session, session);
    this.#closed.delete(state.session); // It is back from another process, and may end in another way.
    return session;
  }

  #collections(session: Session, records: ConstructorParameters<typeof Collections>[1]): Collections {
    return new Collections({
      clock: this.#clock, ids: this.#ids, store: this.#store, limits: this.#limits.collections,
      state: () => session.state,
      write: (change) => this.#write(session, change),
      attempt: (change) => this.#attempt(session, change),
      send: (to, frame) => this.#send(session, to, frame),
      accepted: () => this.#usage?.accepted(session.app),
    }, records);
  }

  /**
   * Takes over rooms that another process has left in the store, while this relay is running, just as a new relay takes
   * over all of them. The answer has one entry for each session, in order. The room limit does not apply, since these
   * rooms exist already. If a room here has the same code, it keeps it.
   *
   * The caller makes sure that the other process has stopped serving them. If not, the higher epoch keeps it from writing,
   * but not from passing on messages. Until a room is here, `resume` answers EXPIRED, which clients take as final.
   *
   * Throws if the relay has stopped or the store cannot be read.
   */
  restore(sessions: readonly string[]): Restored[] {
    if (this.#stopped) throw new Error("The relay has stopped");
    const asked = [...new Set(sessions)];
    // Opening a live room would raise its epoch and so lock out this very relay.
    const live = new Set(asked.filter((id) => this.#sessions.has(id)));
    const absent = asked.filter((id) => {
      if (live.has(id)) return false;
      // It has ended here, so it must be gone before anything else.
      const again = this.#removals.get(id);
      this.#removals.delete(id);
      again?.();
      return !this.#removals.has(id);
    });
    const stored = absent.length ? this.#store.open(absent) : [];
    const expired = new Set(stored.filter((room) => !this.#revive(room)).map(({ room }) => room.session));
    return asked.map((session): Restored => {
      const state = this.#sessions.get(session)?.state;
      if (state) return { session, outcome: live.has(session) ? "live" : "restored", epoch: state.epoch };
      return { session, outcome: expired.has(session) ? "expired" : "missing" };
    });
  }

  /** A room of an earlier process. Nobody is connected, and the time for a host to return goes on where it was. False if that is over. */
  #revive({ room, members, collections }: StoredRoom): boolean {
    const slot = key(room.app, room.code);
    if (this.#ending.get(slot) === room.session) this.#ending.delete(slot); // It ended here once, and another process had it since.
    const left = room.deadline === null ? this.#limits.hostGraceMs : Math.min(room.deadline - this.#clock.wall(), this.#limits.hostGraceMs);
    if (left <= 0) {
      this.#discard(room);
      return false;
    }
    const players = members.filter(({ id }) => id !== HOST);
    const session = this.#track(room.app, room.code, {
      ...createRoom(room.session, this.#ids.clockEpoch(), room.capacity),
      epoch: room.epoch, generation: room.generation, joined: room.joined, status: "suspended", host: "disconnected",
      participants: new Map(players.map(({ id }) => [id, "disconnected"])),
      groups: new Map(players.flatMap(({ id, groups }) => (groups.length ? [[id, groups]] : []))),
    });
    Object.assign(session, { recovery: room.recovery, retired: room.retired, outage: true, deadline: this.#clock.now() + left });
    for (const { id, secrets } of members) {
      this.#seat(session, id).secrets = secrets;
      for (const secret of secrets) session.secrets.set(secret, id);
    }
    session.collections = this.#collections(session, collections);
    if (room.deadline === null) this.#settle(session);
    else session.stored = session.deadline;
    this.#wait(session);
    return true;
  }

  /** `secret` is one that the client makes up. The same one gets another ticket for the same seat after a lost answer or welcome. */
  join(app: string, rawCode: string, secret?: string): Result<Allocated> {
    const session = this.#find(app, rawCode);
    if (typeof session === "string") return { ok: false, code: session };
    if (secret !== undefined && secret.length < CLAIM_CHARS) return { ok: false, code: "MALFORMED" };
    const credential = secret === undefined ? undefined : this.#ids.digest(secret);
    const known = credential === undefined ? undefined : session.secrets.get(credential);
    if (known === HOST) return { ok: false, code: "INVALID_CREDENTIAL" };
    if (credential !== undefined && session.kicked.includes(credential)) return { ok: false, code: "KICKED" };
    if (known !== undefined) return this.#grant(session, known, credential);
    const { reserved, error } = this.#apply(session, { type: "reserve" });
    if (reserved === undefined) return { ok: false, code: error ?? "INTERNAL" };
    if (credential !== undefined) {
      this.#seat(session, reserved).key = credential;
      this.#keepSecrets(session, reserved, [credential]);
    }
    return this.#grant(session, reserved, credential);
  }

  #find(app: string, rawCode: string): Session | ErrorCode {
    if (this.#stopped) return "INTERNAL";
    const code = normalizeCode(rawCode);
    return (code && this.#codes.get(key(app, code))) || "NOT_FOUND";
  }

  /**
   * A new ticket for a member that proves it was there. It does not matter whether its old socket still looks alive. For
   * a room that is not here, the answer is CLOSED if its host ended it here not long ago, and EXPIRED otherwise.
   */
  resume(sessionId: string, secret: string): Result<Allocated> {
    const session = this.#sessions.get(sessionId);
    if (!session) {
      // Rooms on disk are back when the relay is.
      if (this.#stopped && this.#store.durability === "disk") return { ok: false, code: "INTERNAL" };
      return { ok: false, code: this.#closed.has(sessionId) ? "CLOSED" : "EXPIRED" };
    }
    const credential = this.#ids.digest(secret);
    const member = session.secrets.get(credential);
    if (member !== undefined) return this.#grant(session, member, credential);
    return { ok: false, code: session.retired.includes(credential) ? "STALE_HOST" : session.kicked.includes(credential) ? "KICKED" : "INVALID_CREDENTIAL" };
  }

  /**
   * A ticket to become the host in place of the current device. Nothing changes until it is used, and everything is
   * checked again then. The same claimant can ask again after a lost response, even if it has already won.
   */
  adopt(app: string, rawCode: string, rawCredential: string, claim: string): Result<Allocated & { generation: number }> {
    const session = this.#find(app, rawCode);
    if (typeof session === "string") return { ok: false, code: session };
    if (claim.length < CLAIM_CHARS) return { ok: false, code: "MALFORMED" };
    const credential = this.#ids.digest(claim);
    const { generation } = session.state;
    const granted = (result: Result<Allocated>) => (result.ok ? { ...result, generation } : result);
    if (session.secrets.get(credential) === HOST) return granted(this.#grant(session, HOST, credential));
    if (session.retired.includes(credential)) return { ok: false, code: "STALE_HOST" };
    const code = normalizeCredential(rawCredential);
    const adopts = { proof: code === undefined ? "" : this.#ids.digest(code), generation };
    const refused = this.#refuses(session, adopts);
    return refused ? { ok: false, code: refused } : granted(this.#grant(session, HOST, credential, adopts));
  }

  /** Why the room cannot be taken over with this proof now. */
  #refuses({ state, recovery, transfer }: Session, { proof, generation }: NonNullable<Grant["adopts"]>): ErrorCode | undefined {
    if (state.generation !== generation) return "STALE_HOST";
    // The host approved a transfer by asking for its code, so it may still be connected.
    if (transfer?.proof === proof) return undefined;
    if (recovery !== proof) return "INVALID_CREDENTIAL";
    return state.status === "suspended" ? undefined : "HOST_ACTIVE";
  }

  /** Undefined when too many sockets are waiting to say hello. The transport then closes this one. */
  connect(transport: Connection, only?: { host: true }): RelaySocket | undefined {
    if (this.#stopped || this.#strangers.size >= this.#limits.strangers) return undefined;
    const connection = new Outlet(transport, this.#clock, this.#limits.holdMs);
    let bound: { session: Session; member: string } | undefined;
    // Enough for a hello, or for a goodbye once another socket has the seat. In between the member's own counts.
    const few = () => new Bucket(this.#clock, { perSecond: LIMITS.frameBytes, burst: LIMITS.frameBytes });
    let arrivals = few();
    let over = false;
    let early = 0;
    let paused = false;
    const settle = () => {
      this.#strangers.delete(refuse);
      cancel();
    };
    const refuse = (code: ErrorCode) => {
      settle();
      farewell(connection, code);
    };
    this.#strangers.add(refuse);
    const release = ({ session, member }: Grant, code: ErrorCode) => {
      refuse(code);
      this.#vacate(session, member);
    };
    const cancel = this.#clock.after(this.#limits.helloMs, () => refuse("INVALID_CREDENTIAL"));

    const receive = (text: string | null) => {
      if (bound) return this.#receive(bound.session, bound.member, connection, text);
      if (!this.#strangers.has(refuse)) return;
      const hello = text === null ? ({ ok: false, code: "MALFORMED" } as const) : parseClientFrame(text);
      if (!hello.ok) return refuse(hello.code);
      if (hello.value.op !== "hello") return refuse("FORBIDDEN");
      const grant = this.#redeem(hello.value.ticket);
      if (!grant) return refuse("INVALID_CREDENTIAL");
      if (only && grant.member !== HOST) return release(grant, "FORBIDDEN");
      const refused = grant.adopts && this.#refuses(grant.session, grant.adopts);
      if (refused) {
        this.#enter(connection, grant.session); // The reason may be a takeover that is still being stored.
        return refuse(refused);
      }
      if (!this.#admit(grant)) return release(grant, "NOT_SAVED");
      settle();
      bound = grant;
      arrivals = grant.session.seats.get(grant.member)!.arrivals;
      arrivals.spend(early);
      this.#bind(grant, connection);
    };
    return {
      received: (bytes) => {
        if (!bound) early += bytes;
        else if (!over && !this.#current(bound, connection)) {
          over = true;
          arrivals = few();
        }
        const wait = arrivals.spend(bytes);
        if (wait > 0 && !paused) this.#counts.paused++;
        paused = wait > 0;
        return wait;
      },
      receive: (text) => {
        try {
          receive(text);
        } catch (error) {
          // One room's trouble, such as a store that cannot be read, must not stop the others.
          this.#report(error);
          connection.abort();
        }
      },
      pong: (id) => {
        const socket = bound && this.#current(bound, connection);
        if (!socket) return;
        socket.heard = this.#clock.now();
        socket.probe.answer(id, socket.heard);
      },
      closed: () => {
        settle();
        connection.forget();
        // Already unbound if the relay closed or replaced it, so a late close cannot disconnect anyone.
        if (bound && this.#current(bound, connection)) this.#lose(bound.session, bound.member);
      },
    };
  }

  /** Disconnects everyone and refuses anything new. Ends every room, unless they are on disk for the next process. */
  stop(): void {
    this.#stopped = true;
    const survives = this.#store.durability === "disk";
    for (const again of this.#removals.values()) again(); // The last chance.
    this.#removals.clear();
    for (const refuse of [...this.#strangers]) refuse(survives ? "INTERNAL" : "CLOSED");
    for (const session of [...this.#sessions.values()]) {
      if (survives) this.#abandon(session);
      else this.#end(session, "CLOSED");
    }
  }

  #seat(session: Session, member: string): Seat {
    let seat = session.seats.get(member);
    if (!seat) {
      const { hostRate, hostByteRate, participantRate, participantByteRate } = this.#limits;
      const [rate, bytes] = member === HOST ? [hostRate, hostByteRate] : [participantRate, participantByteRate];
      const arrivals = { ...bytes, perSecond: ARRIVALS * bytes.perSecond };
      session.seats.set(member, (seat = { rate: new Bucket(this.#clock, rate), bytes: new Bucket(this.#clock, bytes), arrivals: new Bucket(this.#clock, arrivals), secrets: [] }));
    }
    return seat;
  }

  #grant(session: Session, member: string, credential?: string, adopts?: Grant["adopts"]): Result<Allocated> {
    const seat = this.#seat(session, member);
    // One at a time, however often a client retries. Devices that compete for the room each have their own.
    const previous = adopts ? (session.claims.length >= CLAIMS ? session.claims[0] : undefined) : seat.ticket;
    if (previous !== undefined) this.#redeem(previous);
    const ticket = this.#ids.ticket();
    const cancel = this.#clock.after(this.#limits.ticketMs, () => {
      this.#redeem(ticket);
      this.#vacate(session, member);
    });
    this.#grants.set(ticket, { session, member, credential, cancel, ...(adopts ? { adopts } : {}) });
    if (adopts) session.claims.push(ticket);
    else seat.ticket = ticket;
    return { ok: true, sessionId: session.state.session, code: session.code, ticket, host: member === HOST };
  }

  /** Gives up a seat that nobody has taken yet, and the room if that is its host's. Such a seat depends on its ticket. */
  #vacate(session: Session, member: string): void {
    if (session.state.status === "pending" || session.state.participants.get(member) === "reserved") this.#apply(session, { type: "expire", member });
  }

  /** Single use. A ticket names a session, never a code, so it cannot reach a room that later reuses the code. */
  #redeem(ticket: string): Grant | undefined {
    const grant = this.#grants.get(ticket);
    if (!grant) return undefined;
    grant.cancel();
    this.#grants.delete(ticket);
    const seat = grant.session.seats.get(grant.member);
    if (seat?.ticket === ticket) seat.ticket = undefined;
    grant.session.claims = grant.session.claims.filter((claim) => claim !== ticket);
    return grant;
  }

  #current({ session, member }: { session: Session; member: string }, connection: Outlet): Bound | undefined {
    const socket = session.seats.get(member)?.socket;
    return socket?.connection === connection ? socket : undefined;
  }

  /** Commits what a member needs to come back, and with it the change of host. False if that failed. */
  #admit(grant: Grant): boolean {
    const { session, member, credential, adopts } = grant;
    const { state } = session;
    const seat = this.#seat(session, member);
    const resume = this.#ids.resume();
    // The client has shown that it holds `credential`, so nothing else it was sent before matters.
    const secrets = [...(credential === undefined ? [] : [credential]), this.#ids.digest(resume)];
    const record = { id: member, secrets, groups: state.groups.get(member) ?? [] };
    const retired = adopts ? [...session.retired, ...seat.secrets].slice(-RETIRED) : session.retired;
    let extra: Partial<Welcome> = {};
    const saved = this.#guard(session, () => {
      extra = this.#extras(session, member); // First, since nothing may fail once this is committed.
      if (state.status === "pending") {
        const { session: id, epoch, generation, capacity, joined } = state;
        const { app, code, recovery } = session;
        this.#store.create({ session: id, app, code, capacity, joined, epoch, generation, deadline: null, recovery, retired }, [record]);
      } else this.#store.write(authorityOf(state), (tx) => {
        tx.member(record);
        if (state.participants.get(member) === "reserved") tx.room({ joined: state.joined }); // Or a restarted relay could give out this ID again.
        if (adopts) tx.room({ generation: state.generation + 1, retired });
      });
    });
    if (!saved || state.status === "ended") return false;
    this.#keepSecrets(session, member, secrets);
    session.retired = retired;
    seat.next = { resume, extra };
    return true;
  }

  /** From here on nothing reaches the client before what it depends on is stored. */
  #enter(connection: Outlet, { app, state: { session } }: Session): void {
    const usage = this.#usage;
    connection.enter((then) => this.#store.settled(session, then), usage && ((bytes) => usage.delivered(app, bytes)));
  }

  #bind({ session, member, adopts }: Grant, connection: Outlet): void {
    this.#enter(connection, session);
    const seat = session.seats.get(member)!;
    const replaced = seat.socket;
    if (replaced) {
      this.#unbind(session, member);
      farewell(replaced.connection, adopts ? "STALE_HOST" : "REPLACED");
    }
    if (adopts) {
      this.#counts.adoptions++;
      if (seat.ticket !== undefined) this.#redeem(seat.ticket);
      this.#endTransfer(session);
    } else if (session.state.status !== "pending" && session.state.participants.get(member) !== "reserved") {
      this.#counts.resumes++;
      if (replaced) this.#counts.replaced++;
    }
    seat.cancelGrace?.();
    seat.cancelGrace = undefined;
    this.#usage?.connected(session.app);

    const at = this.#clock.now();
    seat.socket = { connection, probe: new Probe(), heard: at, cancelBeat: () => {} };
    this.#apply(session, { type: "bind", member, at, adopts: adopts !== undefined, ...seat.next! });
    seat.next = undefined;
    this.#beat(session, member, seat.socket, EARLY_PROBES);
  }

  /** What a welcome says beyond the room's own state. */
  #extras({ state: { session }, collections }: Session, member: string): Partial<Welcome> {
    const shared = this.#store.snapshot(session, "state");
    const state = shared ? { state: { revision: shared.revision, data: JSON.parse(shared.data) } } : {};
    if (member !== HOST) {
      const open = collections.openTo(member);
      return { ...state, ...(open.length ? { collections: open } : {}) };
    }
    const checkpoint = this.#store.snapshot(session, "checkpoint");
    return { ...state, durability: this.#store.durability, ...(checkpoint ? { checkpoint: infoOf(checkpoint) } : {}) };
  }

  /** Only in memory. */
  #keepSecrets(session: Session, member: string, secrets: readonly string[]): void {
    const seat = session.seats.get(member)!;
    for (const old of seat.secrets) session.secrets.delete(old);
    for (const secret of secrets) session.secrets.set(secret, member);
    seat.secrets = secrets;
  }

  /** Runs something that commits. A failure is reported and leaves this relay's memory as it was. */
  #guard(session: Session, commit: () => void): boolean {
    const started = this.#clock.now();
    try {
      commit();
      this.#commits.record(this.#clock.now() - started);
      return true;
    } catch (error) {
      this.#counts.notSaved++;
      this.#report(error);
      // Another process owns the room now. Its clients have to find that one.
      if (error instanceof Fenced) this.#abandon(session);
      return false;
    }
  }

  #write<T>(session: Session, change: (tx: Transaction) => T, required = false): T {
    const started = this.#clock.now();
    const result = this.#store.write(authorityOf(session.state), change, required);
    this.#commits.record(this.#clock.now() - started);
    return result;
  }

  #attempt(session: Session, change: (tx: Transaction) => void, required = false): boolean {
    return this.#guard(session, () => void this.#store.write(authorityOf(session.state), change, required));
  }

  #wall(at: number): number {
    return this.#clock.wall() + at - this.#clock.now();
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
    this.#usage?.disconnected(session.app);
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
    if (member === HOST) session.outage = true;
    else if (session.state.status === "active") this.#startGrace(session, member);
  }

  #startGrace(session: Session, member: string): void {
    const seat = session.seats.get(member)!;
    seat.cancelGrace?.();
    seat.cancelGrace = this.#clock.after(this.#limits.participantGraceMs, () => {
      seat.cancelGrace = undefined;
      this.#apply(session, { type: "expire", member });
    });
  }

  /** Follows the room into its status, with the timers that belong to it. */
  #moved(session: Session): void {
    session.cancelWait();
    session.cancelWait = () => {};
    if (session.state.status !== "active") return this.#wait(session);
    this.#endTransfer(session);
    // After an outage everyone gets the full time. Otherwise only those whose time had not started or had run out.
    for (const [id, link] of session.state.participants) {
      if (link === "disconnected" && (session.outage || !session.seats.get(id)!.cancelGrace)) this.#startGrace(session, id);
    }
    session.outage = false;
  }

  #wait(session: Session): void {
    const { status } = session.state;
    // Never extended by a host that came back without getting ready.
    if (status === "suspended") session.cancelWait = this.#clock.after(Math.max(0, session.deadline! - this.#clock.now()), () => this.#apply(session, { type: "expire", member: HOST }));
    if (status === "restoring") session.cancelWait = this.#clock.after(this.#limits.restoreMs, () => this.#apply(session, { type: "stalled" }));
  }

  #endTransfer(session: Session): void {
    session.transfer?.cancel();
    session.transfer = undefined;
  }

  #receive(session: Session, member: string, connection: Outlet, text: string | null): void {
    const socket = this.#current({ session, member }, connection);
    if (!socket) return; // Replaced, kicked, left or ended, with frames still in flight.
    const at = this.#clock.now();
    socket.heard = at;
    const seat = session.seats.get(member)!;
    // Any frame proves that the welcome arrived, and with it the newest secret.
    if (seat.secrets.length > 1) {
      const secrets = seat.secrets.slice(-1);
      // If this fails the older secret stays good for longer, which harms nobody.
      if (this.#attempt(session, (tx) => tx.member({ id: member, secrets, groups: session.state.groups.get(member) ?? [] }))) {
        this.#keepSecrets(session, member, secrets);
        if (seat.ticket !== undefined) this.#redeem(seat.ticket);
      } else if (session.state.status === "ended") return;
    }
    this.#dispatch(session, member, socket, seat, text, at);
    this.#delay.record(this.#clock.now() - at);
  }

  #dispatch(session: Session, member: string, { connection, probe }: Bound, seat: Seat, text: string | null, at: number): void {
    const reply = (frame: ServerFrame) => connection.send(JSON.stringify(frame), needsOf(frame));
    const checked: Checked<ClientFrame> = text === null ? { ok: false, code: "MALFORMED" } : parseClientFrame(text);
    const requestId = checked.ok ? requestIdOf(checked.value) : checked.requestId;
    // A goodbye always counts. Its sender is gone before it could hear that it was refused.
    const goodbye = checked.ok && checked.value.op === (member === HOST ? "close" : "leave");
    const limited = goodbye ? undefined : !seat.rate.take(1) ? "rateLimited"
      // A ping keeps a connection alive, and nothing is done with its size.
      : !(checked.ok && checked.value.op === "ping") && !seat.bytes.take(byteLength(text ?? "")) ? "byteLimited" : undefined;
    if (limited) {
      this.#counts[limited]++;
      seat.arrivals.spend(REFUSAL_BYTES);
      return reply(errorFrame("RATE_LIMITED", requestId));
    }
    if (!checked.ok) return reply(errorFrame(checked.code, requestId));

    const frame = checked.value;
    if (frame.op === "hello") return reply(errorFrame("FORBIDDEN"));
    if (frame.op === "ping") return reply({ v: 1, op: "pong", t1: frame.t1, t2: at, t3: this.#clock.now() });
    if (isCollection(frame)) return reply(this.#collect(session, member, frame));
    if (isKept(frame)) return reply(member === HOST ? this.#keep(session, frame) : errorFrame("FORBIDDEN", requestId));
    if (frame.op === "timing") {
      if (member !== HOST) return reply(errorFrame("FORBIDDEN", requestId));
      const members = [...session.seats].flatMap(([id, { socket }]) => {
        const measured = id === HOST ? undefined : socket?.probe.measure(at);
        return measured ? [{ member: id, ...measured }] : [];
      });
      return reply({ v: 1, op: "timing", requestId: frame.requestId, members });
    }
    if (frame.op === "mark" && session.marks.size >= MARKS) return reply(errorFrame("RATE_LIMITED", requestId));
    if (frame.op === "send" && member !== HOST && session.state.status !== "active") this.#counts.hostAway++;

    const measured = member === HOST ? undefined : probe.measure(at);
    this.#apply(session, {
      type: "frame", member, frame, at,
      // Half the round trip, which could all have been spent in either direction.
      ...(measured ? { delay: { ms: measured.rttMs / 2, uncertaintyMs: measured.rttMs / 2 + measured.jitterMs } } : {}),
    });
  }

  #collect(session: Session, member: string, frame: CollectionFrame): ServerFrame {
    let answer: ServerFrame = errorFrame("NOT_SAVED", frame.requestId);
    this.#guard(session, () => void (answer = session.collections.handle(member, frame)));
    return answer;
  }

  /** The host's durable operations. An `ack` is sent only after the commit. */
  #keep(session: Session, frame: KeptFrame): ServerFrame {
    const { requestId } = frame;
    const { state } = session;
    if (frame.op === "load") {
      const saved = this.#store.snapshot(state.session, frame.kind);
      return { v: 1, op: "snapshot", requestId, snapshot: saved ? { ...infoOf(saved), data: JSON.parse(saved.data) } : null };
    }
    if (frame.op === "recovery") {
      const credential = frame.action === "issue" ? this.#ids.recovery() : undefined;
      const recovery = credential === undefined ? null : this.#ids.digest(credential);
      if (!this.#attempt(session, (tx) => tx.room({ recovery }))) return errorFrame("NOT_SAVED", requestId);
      session.recovery = recovery;
      return credential === undefined ? { v: 1, op: "ack", requestId } : { v: 1, op: "credential", requestId, credential };
    }
    const { op, schema, data } = frame;
    const revision = frame.revision + 1;
    const online = [...state.participants].flatMap(([id, link]) => (op === "state" && link === "online" ? [id] : []));
    const text = JSON.stringify({ v: 1, op: "state", revision, data } satisfies ServerFrame);
    if (!this.#afford(session, text, online.length)) return errorFrame("RATE_LIMITED", requestId);
    let current = false;
    const record: SnapshotRecord = { revision, generation: state.generation, schema, savedAt: this.#clock.wall(), data: JSON.stringify(data) };
    if (!this.#attempt(session, (tx) => (current = tx.snapshot(op, frame.revision, record)))) return errorFrame("NOT_SAVED", requestId);
    if (!current) return errorFrame("CONFLICT", requestId);
    for (const id of online) session.seats.get(id)?.socket?.connection.send(text);
    return { v: 1, op: "ack", requestId, revision };
  }

  #approve(session: Session): string {
    this.#endTransfer(session);
    const credential = this.#ids.recovery();
    session.transfer = { proof: this.#ids.digest(credential), cancel: this.#clock.after(this.#limits.transferMs, () => void (session.transfer = undefined)) };
    return credential;
  }

  #afford(session: Session, text: string, recipients: number): boolean {
    if (recipients === 0 || session.egress.take(byteLength(text) * recipients)) return true;
    this.#counts.egressLimited++;
    return false;
  }

  /** Serializes once, however many recipients there are. */
  #send(session: Session, to: readonly string[], frame: ServerFrame): void {
    if (to.length === 0) return;
    const text = JSON.stringify(frame);
    for (const id of to) session.seats.get(id)?.socket?.connection.send(text, needsOf(frame));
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
    const before = session.state;
    const result = step(before, event);
    const { state } = result;
    const requestId = event.type === "frame" ? event.frame.requestId : undefined;
    const deadline = state.status === "active" ? null : before.status === "active" ? this.#clock.now() + this.#limits.hostGraceMs : session.deadline;
    // A host is told that a kick or a change of groups failed. Anything else happens whether or not it can be saved.
    const optional = event.type === "frame" && (event.frame.op === "kick" || event.frame.op === "group");
    const saved = this.#save(session, state, deadline, !optional);
    if (!saved && optional) {
      this.#send(session, [event.member], errorFrame("NOT_SAVED", requestId));
      return { state: session.state, effects: [], error: "NOT_SAVED" };
    }
    if (session.state.status === "ended") return { state: session.state, effects: [], error: "CLOSED" }; // Lost to another process.
    session.state = state;
    session.deadline = deadline;
    if (!saved) {
      for (const id of before.participants.keys()) if (!state.participants.has(id)) session.owed.add(id);
      session.cancelRetry();
      session.cancelRetry = this.#clock.after(RETRY_MS, () => this.#settle(session));
    }
    // A new host device gets its own time to restore, even if the room was already waiting for one.
    const handedOver = state.generation !== before.generation;
    if ((state.status !== before.status || handedOver) && state.status !== "ended") this.#moved(session);
    // First, so that nobody hears that it is over before that is certain.
    const end = result.effects.find((effect) => effect.type === "end");
    if (end) this.#remove(session);
    if (end?.code === "CLOSED") this.#recordClosed(state.session);
    // Whether this member gets a message to the group depends on what is being stored.
    if (event.type === "frame" && event.frame.op === "group" && state !== before) session.seats.get(event.frame.member)?.socket?.connection.fence();
    for (const effect of result.effects) {
      if (effect.type === "send") {
        const { frame, to } = effect;
        // A host's message changes no state, so it can still be refused here, where its true cost is known.
        if (frame.op === "message" && frame.from === HOST && !this.#afford(session, JSON.stringify(frame), to.length)) {
          this.#send(session, [HOST], errorFrame("RATE_LIMITED", requestId));
        } else {
          if (frame.op === "message") this.#usage?.accepted(session.app);
          this.#send(session, to, frame);
        }
      } else if (effect.type === "mark") {
        this.#mark(session, effect.requestId, effect.deadline);
      } else if (effect.type === "drop") {
        this.#drop(session, effect.member, effect.code);
      } else {
        this.#close(session, effect.code);
      }
    }
    if (event.type === "frame" && event.frame.op === "transfer" && event.member === HOST) {
      this.#send(session, [HOST], { v: 1, op: "credential", requestId: event.frame.requestId, credential: this.#approve(session) });
    }
    if (event.type === "frame" && event.frame.op === "group") session.collections.regrouped(event.frame.member, before);
    return result;
  }

  /** Commits what a step changed that has to outlive this process. False if it could not. */
  #save(session: Session, after: RoomState, deadline: number | null, required: boolean): boolean {
    const before = session.state;
    if (before.status === "pending" || after.status === "ended") return true; // Not stored yet, or about to be removed.
    const gone = before.participants === after.participants ? []
      : [...before.participants].flatMap(([id, seat]) => (seat === "reserved" || after.participants.has(id) ? [] : [id]));
    const regrouped = before.groups === after.groups ? [] : [...after.participants.keys()].filter((id) => before.groups.get(id) !== after.groups.get(id));
    if (gone.length + regrouped.length === 0 && deadline === session.deadline) return true;
    // An adoption has already been committed when the room hears of it.
    const saved = this.#guard(session, () => this.#store.write(authorityOf(after), (tx) => {
      for (const id of [...gone, ...session.owed]) tx.removeMember(id);
      for (const id of regrouped) tx.member({ id, secrets: session.seats.get(id)!.secrets, groups: after.groups.get(id) ?? [] });
      if (deadline !== session.stored) tx.room({ deadline: deadline === null ? null : this.#wall(deadline) });
    }, required));
    if (saved) {
      session.owed.clear();
      session.stored = deadline;
    }
    return saved;
  }

  /** Brings the store up to date with what could not wait for it. A restart would otherwise go by an old deadline, or bring back the departed. */
  #settle(session: Session): void {
    session.cancelRetry();
    const { deadline, owed } = session;
    if (deadline === session.stored && owed.size === 0) return;
    const saved = this.#attempt(session, (tx) => {
      for (const id of owed) tx.removeMember(id);
      if (deadline !== session.stored) tx.room({ deadline: deadline === null ? null : this.#wall(deadline) });
    }, true);
    if (saved) {
      owed.clear();
      session.stored = deadline;
    } else if (session.state.status !== "ended") session.cancelRetry = this.#clock.after(RETRY_MS, () => this.#settle(session));
  }

  #remove(session: Session): void {
    const slot = key(session.app, session.code);
    const { session: id } = session.state;
    this.#discard(authorityOf(session.state));
    this.#ending.set(slot, id);
    this.#store.settled(id, () => void (this.#ending.get(slot) === id && this.#ending.delete(slot)));
  }

  #recordClosed(id: string): void {
    this.#closed.add(id);
    if (this.#closed.size > CLOSED) this.#closed.delete(this.#closed.values().next().value!);
  }

  /** Until it worked. A room that has ended must not come back with the next process. */
  #discard(room: Authority): void {
    try {
      this.#store.remove(room);
    } catch (error) {
      this.#counts.notSaved++;
      this.#report(error);
      if (error instanceof Fenced || this.#stopped) return;
      const cancel = this.#clock.after(RETRY_MS, () => {
        this.#removals.delete(room.session);
        this.#discard(room);
      });
      const again = () => {
        cancel();
        this.#discard(room);
      };
      this.#removals.set(room.session, again);
    }
  }

  /** The member is gone for good, with everything that could bring it back. */
  #drop(session: Session, member: string, code?: ErrorCode): void {
    const seat = session.seats.get(member);
    if (!seat) return;
    seat.cancelGrace?.();
    if (seat.ticket !== undefined) this.#redeem(seat.ticket);
    // Or its client, which may only know that its connection failed, would take the key for unused and join again.
    if (code === "KICKED" && seat.key !== undefined && seat.secrets.includes(seat.key)) session.kicked = [...session.kicked, seat.key].slice(-KICKED);
    this.#keepSecrets(session, member, []);
    this.#unbind(session, member);
    session.seats.delete(member);
    if (!seat.socket) return;
    if (code) farewell(seat.socket.connection, code);
    else seat.socket.connection.close(1000, "");
  }

  #end(session: Session, code: ErrorCode): void {
    this.#remove(session);
    this.#close(session, code);
  }

  /** For a room that is being removed from the store. */
  #close(session: Session, code: ErrorCode): void {
    this.#forget(session);
    for (const member of [...session.seats.keys()]) this.#drop(session, member, code);
  }

  /** Lets go of a room that lives on in the store. Clients see a lost connection and come back, here or elsewhere. */
  #abandon(session: Session): void {
    this.#forget(session);
    for (const member of [...session.seats.keys()]) {
      session.seats.get(member)!.socket?.connection.cut(RESTART_CODE);
      this.#drop(session, member);
    }
  }

  #forget(session: Session): void {
    this.#sessions.delete(session.state.session);
    // Only this session's own entry: the code may already belong to a newer room.
    const slot = key(session.app, session.code);
    if (this.#codes.get(slot) === session) this.#codes.delete(slot);
    session.state = { ...session.state, status: "ended" };
    session.cancelWait();
    session.cancelRetry();
    session.collections.dispose();
    this.#endTransfer(session);
    for (const ticket of session.claims) this.#redeem(ticket);
  }
}

const key = (app: string, code: string): string => `${app}:${code}`;
const authorityOf = ({ session, epoch, generation }: RoomState) => ({ session, epoch, generation });
const infoOf = ({ revision, generation, schema, savedAt }: SnapshotRecord) => ({ revision, generation, schema, savedAt });
type KeptFrame = Extract<ClientFrame, { op: "checkpoint" | "state" | "load" | "recovery" }>;
const isKept = (frame: ClientFrame): frame is KeptFrame => ["checkpoint", "state", "load", "recovery"].includes(frame.op);
const isCollection = (frame: ClientFrame): frame is CollectionFrame => frame.op.startsWith("collection.");
const requestIdOf = (frame: ClientFrame): string | undefined => ("requestId" in frame ? frame.requestId : undefined);

/** What has to be stored before a frame may leave. Order within a connection is kept in any case, except for clock samples. */
function needsOf(frame: ServerFrame): "commit" | "turn" | "nothing" {
  if (frame.op === "pong") return "nothing"; // Waiting would falsify the measurement.
  const live = frame.op === "message" || frame.op === "marked" || frame.op === "timing" || (frame.op === "error" && (frame.code === "NOT_SAVED" || frame.code === "RATE_LIMITED"));
  return live ? "turn" : "commit";
}

function farewell(connection: Outlet, code: ErrorCode): void {
  connection.send(JSON.stringify(errorFrame(code)));
  connection.close(CLOSE_CODE, code);
}
