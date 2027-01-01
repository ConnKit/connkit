import {
  dataBytes, LIMITS,
  type Ack, type CollectionList, type CollectionReply, type Credential, type Json, type Link, type Loaded, type Marked, type Message,
  type OpenCollection, type SnapshotKind, type Timing, type Welcome,
} from "@connkit/protocol";
import type { Clock } from "./clock.ts";
import { manage, Question, type Box, type BoxSettings, type Poll, type PollSettings } from "./collections.ts";
import { Emitter, type Unsubscribe } from "./emitter.ts";
import type { ConnKitError } from "./errors.ts";
import { nonce } from "./nonce.ts";
import type { ConnectionState, Handlers, Request, SendResult, Session } from "./session.ts";

/**
 * What an application exchanges. `input` events go from players to the host, `output` from the host to players.
 * `state` is public: every player has the latest one. `checkpoint` is what a host saves for itself or a successor.
 */
export type AppEvents = { input: object; output: object; state?: unknown; checkpoint?: unknown };
export type StateOf<A> = A extends { state: infer S } ? S : unknown;
export type CheckpointOf<A> = A extends { checkpoint: infer C } ? C : unknown;
type Unkeyed<R> = R extends unknown ? Omit<R, "op" | "key"> : never;
/** The data itself, or never if JSON would change it. */
type Plain<T> = [T] extends [JsonSafe<T>] ? T : never;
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
  state?: Validator<StateOf<A>>;
};
export type CheckpointOptions<A extends AppEvents> = {
  /** Version of the format in which this page saves. Raise it when older pages could not read it any more. */
  schema: number;
  /** Turns what was saved under any schema into the current format, or throws. Without it only the same schema is accepted. */
  read?(data: unknown, schema: number): CheckpointOf<A>;
};
export type Checkpoint<A extends AppEvents> = {
  readonly data: CheckpointOf<A>;
  readonly revision: number;
  readonly schema: number;
  /** Wall-clock milliseconds of the relay. */
  readonly savedAt: number;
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

  protected begin(receive: Handlers["frame"], hooks: { begin?: () => void; online?: () => void } = {}): void {
    this.session.start({
      begin: () => {
        hooks.begin?.();
        this.changed();
      },
      frame: (frame) => {
        if (frame.op === "error") this.system.emit("error", this.session.error(frame.code, { retryable: frame.retryable }));
        else receive(frame);
        if (frame.op !== "message") this.changed();
      },
      state: (state) => {
        this.system.emit("connection", state);
        if (state === "online") hooks.online?.();
        this.changed();
      },
      close: (error) => {
        this.changed();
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

  /**
   * Something that this object shows may be different now: players, groups, state, questions, the connection. For user
   * interface libraries that read everything again. Application events do not count.
   */
  onChange(listener: () => void): Unsubscribe {
    return this.system.on("change", listener);
  }
  protected changed(): void {
    this.system.emit("change");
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
  readonly #groups: () => readonly string[];

  constructor(id: string, session: Session, state: () => Link | undefined, groups: () => readonly string[]) {
    this.id = id;
    this.#session = session;
    this.#state = state;
    this.#groups = groups;
  }

  /** The groups this player is in, as the relay last confirmed. */
  get groups(): readonly string[] {
    return this.#groups();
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
  readonly #groups = new Map<string, readonly string[]>();
  readonly #joinUrl: (path: string) => string;
  readonly #options: CheckpointOptions<A>;
  /** Stored revisions, or undefined after a write whose outcome is unknown. */
  readonly #revisions: Record<SnapshotKind, number | undefined> = { checkpoint: 0, state: 0 };
  /** Writes of one kind go one after the other, because each has to state the revision before it. */
  readonly #writes: Record<SnapshotKind, Promise<unknown>> = { checkpoint: Promise.resolve(), state: Promise.resolve() };
  #state: StateOf<A> | undefined;
  /** Whether this page knows the state of the event, and whether it has said so. */
  #restored: boolean;
  #ready: boolean;

  constructor(session: Session, code: string, joinUrl: (path: string) => string, validators?: object, options: CheckpointOptions<A> = { schema: 0 }) {
    super(session, validators);
    this.code = code;
    this.#joinUrl = joinUrl;
    this.#options = options;
    this.#restored = this.#ready = session.welcome.status === "active";
    this.#learn(session.welcome);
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
        this.#learn(frame);
        const roster = frame.roster ?? [];
        const present = new Set(roster.map(({ member }) => member));
        for (const id of [...this.#players.keys()]) if (!present.has(id)) this.#remove(id);
        for (const { member, state } of roster) if (this.#links.get(member) !== state) this.#presence(member, state);
      } else if (frame.op === "collection.closed") this.system.emit("collection", frame.collection);
    }, {
      // This page has its memory, so once the application has sent what players missed, the event goes on.
      online: () => void (this.#ready && this.session.request({ op: "ready" }).catch((error: ConnKitError) => {
        if (this.connected) this.system.emit("error", error);
      })),
    });
  }

  #learn({ roster = [], checkpoint, state }: Welcome): void {
    this.#state = state?.data as StateOf<A> | undefined; // Perhaps written by a request whose answer was lost.
    this.#revisions.checkpoint = checkpoint?.revision ?? 0;
    this.#revisions.state = state?.revision ?? 0;
    this.#groups.clear();
    for (const { member, groups = [] } of roster) this.#groups.set(member, groups);
  }

  #add(id: string, state: Link): Player<A> {
    const player = new Player<A>(id, this.session, () => this.#links.get(id), () => this.#groups.get(id) ?? []);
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
    this.#groups.delete(id);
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

  // Groups.

  /** Resolves once the relay has added the player. They stay in the group while they reconnect, and until they leave the room. */
  async addToGroup(group: string, player: Player<A>): Promise<void> {
    await this.#regroup("add", group, player);
  }
  /** Resolves once nothing sent to the group from now on can reach the player. */
  async removeFromGroup(group: string, player: Player<A>): Promise<void> {
    await this.#regroup("remove", group, player);
  }
  async #regroup(action: "add" | "remove", group: string, { id }: Player<A>): Promise<void> {
    await this.session.insist({ op: "group", action, group, member: id });
    const others = (this.#groups.get(id) ?? []).filter((name) => name !== group);
    if (this.#links.has(id)) this.#groups.set(id, action === "add" ? [...others, group] : others);
    this.changed();
  }
  /** Everyone whom the relay has in this group when the message arrives there. */
  group(name: string): { send(...args: SendArgs<A["output"]>): SendResult } {
    return { send: (...[event, data]) => this.session.send(event, data, { group: name }) };
  }
  /** For replies to a member that is known only by its ID, such as the author of an answer. */
  sendTo(memberId: string, ...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.session.send(event, data, { member: memberId }, this.#links.get(memberId) !== "online");
  }

  // Saved state and other hosts.

  /**
   * What a resolved `checkpoint`, `setState` or submitted answer survives. With "disk", a restart of the relay. With
   * "memory", the loss of this device, but not of the relay.
   */
  get durability(): "memory" | "disk" {
    return this.session.welcome.durability!;
  }

  /** `restoring` until a page that took over or was reloaded calls `ready`, and during a transfer. Players wait meanwhile. */
  get status(): "active" | "restoring" {
    return this.#ready ? "active" : "restoring";
  }

  /**
   * Saves everything another device needs to go on, in place of the last checkpoint. Only hosts can read it. Await it
   * before you announce anything that must not be lost. If it rejects with DISCONNECTED or UNREACHABLE it may have been
   * saved or not. Save the current state again once connected. Up to 256 KiB of JSON.
   */
  async checkpoint(data: Plain<CheckpointOf<A>>): Promise<{ revision: number }> {
    return { revision: await this.#write("checkpoint", data, LIMITS.checkpointBytes) };
  }

  /** The last checkpoint, or undefined if there is none. Rejects with INCOMPATIBLE if this page cannot use it. */
  async getCheckpoint(): Promise<Checkpoint<A> | undefined> {
    const { snapshot } = (await this.session.insist({ op: "load", kind: "checkpoint" })) as Loaded;
    if (!snapshot) return undefined;
    const { schema, read } = this.#options;
    if (!read && snapshot.schema !== schema) throw this.session.error("INCOMPATIBLE");
    let data: CheckpointOf<A>;
    try {
      data = read ? read(snapshot.data, snapshot.schema) : (snapshot.data as CheckpointOf<A>);
    } catch (cause) {
      throw this.session.error("INCOMPATIBLE", { cause });
    }
    this.#restored = true;
    return { data, revision: snapshot.revision, schema: snapshot.schema, savedAt: snapshot.savedAt };
  }

  /** The public state, also from before this page took over. */
  get state(): StateOf<A> | undefined {
    return this.#state;
  }

  /** Replaces the public state, which every player has and newcomers get at once. Up to 32 KiB of JSON. */
  async setState(data: Plain<StateOf<A>>): Promise<{ revision: number }> {
    const revision = await this.#write("state", data, LIMITS.stateBytes);
    this.#state = data as StateOf<A>;
    this.changed();
    return { revision };
  }

  async #write(kind: SnapshotKind, data: unknown, most: number): Promise<number> {
    const size = dataBytes(data);
    if (size === undefined) throw this.session.error("INVALID_DATA");
    if (size > most) throw this.session.error("TOO_LARGE");
    const copy = JSON.parse(JSON.stringify(data)) as Json; // The application may change it while this waits.
    const write = this.#writes[kind].then(async () => {
      try {
        const revision = this.#revisions[kind] ?? ((await this.session.request({ op: "load", kind })) as Loaded).snapshot?.revision ?? 0;
        const saved = (await this.session.request({ op: kind, revision, schema: this.#options.schema, data: copy })) as Ack;
        return (this.#revisions[kind] = saved.revision!);
      } catch (error) {
        if (["DISCONNECTED", "UNREACHABLE", "CONFLICT"].includes((error as ConnKitError).code)) this.#revisions[kind] = undefined;
        throw error;
      }
    });
    this.#writes[kind] = write.catch(() => {});
    return write;
  }

  /**
   * Lets the event go on after `resumeHost` or `adopt`, or takes back a `transfer`. Publish the restored state first.
   * Rejects with NOT_RESTORED unless `getCheckpoint` has returned something, because players would meet a page that
   * knows nothing of their game. Pass `restart` to do that on purpose.
   */
  async ready({ restart = false }: { restart?: boolean } = {}): Promise<void> {
    if (!this.#restored && !restart) throw this.session.error("NOT_RESTORED");
    await this.session.insist({ op: "ready" });
    this.#restored = true;
    this.#setReady(true);
  }

  #setReady(ready: boolean): void {
    this.#ready = ready;
    this.changed();
  }

  /**
   * A code that lets another device take over with `adopt` whenever this one is gone. Whoever has it can become the host,
   * so never show it to players. It works until the next call, `revokeRecoveryCode` or the end of the room.
   */
  async recoveryCode(): Promise<string> {
    return legible((await this.session.request({ op: "recovery", action: "issue" })) as Credential);
  }
  async revokeRecoveryCode(): Promise<void> {
    await this.session.insist({ op: "recovery", action: "revoke" });
  }

  /**
   * Hands the room to another device while this one still works. Pauses it, runs `save`, which should make the final
   * checkpoint, and returns a code for `adopt` that works once within 5 minutes. This page then gets STALE_HOST in
   * `onClose`. Until that happens `ready` takes everything back. If this rejects, the event goes on here.
   */
  async transfer(save?: () => unknown): Promise<string> {
    const before = this.#ready;
    this.#setReady(false);
    try {
      const credential = (await this.session.request({ op: "transfer" })) as Credential;
      await save?.();
      return legible(credential);
    } catch (error) {
      this.#setReady(before);
      if (before && this.connected) await this.session.request({ op: "ready" }).catch(() => {}); // Otherwise reconnecting does it.
      throw error;
    }
  }

  // Questions to the audience.

  /** Asks players to choose once. The relay counts, and this device hears nothing until it asks for results. */
  async createPoll({ target = "all", prompt, durationMs, choices }: PollSettings): Promise<Poll> {
    return (await this.#ask({ target, prompt, durationMs, kind: "choice", choices: [...choices] })) as Poll;
  }
  /** Asks players for answers of their own, to be read in pages. */
  async createCollection({ target = "all", prompt, durationMs, maxBytes = 1024, maxPerMember = 1 }: BoxSettings): Promise<Box> {
    return (await this.#ask({ target, prompt, durationMs, kind: "payload", maxBytes, maxPerMember })) as Box;
  }
  async #ask(settings: Unkeyed<Extract<Request, { op: "collection.create" }>>): Promise<Poll | Box> {
    const reply = await this.session.insist({ op: "collection.create", key: nonce(8), ...settings });
    return manage(this.session, (reply as CollectionReply).collection!);
  }
  /** Polls and boxes of this room, also those of an earlier host page. */
  readonly collections = {
    list: async (): Promise<{ id: string; kind: "choice" | "payload"; closed: boolean }[]> => {
      const { collections } = (await this.session.insist({ op: "collection.list" })) as CollectionList;
      return collections.map(({ id, kind, status }) => ({ id, kind, closed: status === "closed" }));
    },
    /** Rejects with NOT_FOUND, or with EXPIRED once the results have been deleted. */
    get: async (id: string): Promise<Poll | Box> => manage(this.session, ((await this.session.insist({ op: "collection.get", collection: id })) as CollectionReply).collection!),
  };
  /** The time of a poll or box ran out. Not called for one that was closed by `close`, nor for what happened while disconnected. */
  onCollectionClosed(listener: (id: string) => void): Unsubscribe {
    return this.system.on("collection", listener);
  }

  /** Sends to every player, not back to the host. */
  broadcast(...[event, data]: SendArgs<A["output"]>): SendResult {
    return this.session.send(event, data, "all");
  }

  protected override dispose(): void {
    super.dispose();
    this.#players.clear();
    this.#links.clear();
    this.#groups.clear();
  }

  /**
   * Ends the room for everyone and frees its code. Returns at once. The SDK repeats it for up to a minute until the relay
   * has confirmed it, as long as the page stays open.
   */
  close(): void {
    this.session.end("close");
    this.dispose();
  }
}

export class Participant<A extends AppEvents = AppEvents> extends Room {
  readonly #nonce: string;
  #inputs = 0;
  #hostOnline: boolean;
  readonly #readState: Validator<StateOf<A>>;
  #state: { revision: number; data: StateOf<A> } | undefined;
  readonly #questions = new Map<string, Question>();

  constructor(session: Session, { output, state = (data) => data as StateOf<A> }: Validators<A> = {}) {
    super(session, output);
    this.#nonce = nonce(8);
    this.#readState = state;
    this.#hostOnline = session.welcome.status === "active";
    if (session.welcome.state) this.#publish(session.welcome.state);
    for (const offer of session.welcome.collections ?? []) this.#open(offer);
    this.begin((frame) => {
      if (frame.op === "message") {
        const checked = this.check(frame);
        if (checked) this.events.emit(frame.event, checked.data);
      } else if (frame.op === "state") {
        if (this.#publish(frame)) this.system.emit("state", this.#state!.data);
      } else if (frame.op === "collection.opened") {
        this.system.emit("question", this.#open(frame.collection));
      } else if (frame.op === "collection.closed" || frame.op === "collection.revoked") {
        this.#close(frame.collection, frame.op === "collection.closed" ? "closed" : "revoked");
      } else if (frame.op === "welcome") {
        if (frame.state && this.#publish(frame.state)) this.system.emit("state", this.#state!.data);
        const open = frame.collections ?? [];
        for (const id of [...this.#questions.keys()]) if (!open.some((offer) => offer.id === id)) this.#close(id, "closed");
        for (const offer of open) this.system.emit("question", this.#open(offer));
        if ((frame.status === "active") !== this.#hostOnline) this.#host(frame.status === "active");
      } else if (frame.op === "hostStatus") this.#host(frame.status === "active");
    }, {
      begin: () => {
        for (const question of [...this.#questions.values()]) this.system.emit("question", question);
      },
    });
  }

  #host(online: boolean): void {
    this.#hostOnline = online;
    this.system.emit("host", online);
  }

  /** False if there is nothing new in it. */
  #publish({ revision, data }: { revision: number; data: Json }): boolean {
    if (revision === this.#state?.revision) return false;
    try {
      this.#state = { revision, data: this.#readState(data) };
      return true;
    } catch {
      this.system.emit("error", this.session.error("INVALID_DATA"));
      return false;
    }
  }

  #open(offer: OpenCollection): Question {
    const known = this.#questions.get(offer.id);
    if (known) Question.update(known, offer);
    const question = known ?? new Question(this.session, offer, () => this.nextInputId(), () => this.changed());
    this.#questions.set(offer.id, question);
    return question;
  }
  #close(id: string, reason: "closed" | "revoked"): void {
    const question = this.#questions.get(id);
    if (!question) return;
    this.#questions.delete(id);
    Question.update(question, undefined);
    this.system.emit("question-end", question, reason);
  }

  /** What the host last published with `setState`. Undefined if it never did. */
  get state(): StateOf<A> | undefined {
    return this.#state?.data;
  }
  onState(listener: (state: StateOf<A>) => void): Unsubscribe {
    return this.system.on("state", listener);
  }

  /** Open polls and boxes that this player may answer, oldest first. */
  get questions(): readonly Question[] {
    return [...this.#questions.values()];
  }
  /**
   * A poll or box to show. Also called for those that were already open when this page entered the room, and again after
   * a reconnect, with the same object and up-to-date receipts.
   */
  onCollection(listener: (question: Question) => void): Unsubscribe {
    return this.system.on("question", listener);
  }
  /** It takes no more answers from this player: it was closed, or the player left the group it was meant for. */
  onCollectionEnd(listener: (question: Question, reason: "closed" | "revoked") => void): Unsubscribe {
    return this.system.on("question-end", listener);
  }

  /** False while the host is reconnecting or being replaced. Inputs are refused until it is back. Answers to polls are not. */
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

  /** Gives up this seat. Returns at once, and is repeated like a host's `close`. */
  leave(): void {
    this.session.end("leave");
    this.dispose();
  }
}

/** In groups of four, for reading out and typing. The relay ignores the dashes. */
const legible = ({ credential }: Credential): string => credential.replace(/(.{4})(?=.)/g, "$1-");
