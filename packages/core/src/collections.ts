import {
  byteLength, errorFrame,
  type ClientFrame, type CollectionInfo, type CollectionKind, type ErrorCode, type OpenCollection, type Receipt, type ServerFrame,
} from "@connkit/protocol";
import type { Clock, Ids } from "./ports.ts";
import { HOST, includes, type RoomState } from "./room.ts";
import type { CollectionRecord, ResponseRecord, Store, Transaction } from "./store.ts";

export type CollectionLimits = {
  open: number;
  /** Per room and its whole life, since even an expired collection is remembered. */
  total: number;
  /** Stored responses of one room, each counted with `ENTRY_BYTES` on top. */
  bytes: number;
  retentionMs: number;
  /** Serialized responses in one page. */
  pageBytes: number;
};
export const COLLECTION_LIMITS: CollectionLimits = { open: 8, total: 1_000, bytes: 16 * 2 ** 20, retentionMs: 30 * 60_000, pageBytes: 64 * 1024 };
/** What a receipt costs beside its data. */
const ENTRY_BYTES = 128;
/** Until the next attempt when the store refuses to close or expire a collection on time. */
const RETRY_MS = 1_000;

export type CollectionFrame = Extract<ClientFrame, { op: `collection.${string}` }>;
type Entry = { record: CollectionRecord; cancel: () => void };
/** What a room's collections need from the relay. */
export type Context = {
  clock: Clock; ids: Ids; store: Store; limits: CollectionLimits;
  state(): RoomState;
  /** Commits, or throws. */
  write<T>(change: (tx: Transaction) => T): T;
  /** The same for work that nobody waits for. False if it failed. */
  attempt(change: (tx: Transaction) => void): boolean;
  send(to: readonly string[], frame: ServerFrame): void;
  /** A new answer was stored. */
  accepted(): void;
};

/**
 * The collections of one room. Every request is handled in one go, so admission, closing and reading never overlap,
 * and memory changes only after the store has committed.
 */
export class Collections {
  readonly #context: Context;
  readonly #entries = new Map<string, Entry>();
  readonly #keys = new Map<string, string>();

  constructor(context: Context, records: readonly CollectionRecord[] = []) {
    this.#context = context;
    for (const record of records) this.#put(record);
  }

  dispose(): void {
    for (const { cancel } of this.#entries.values()) cancel();
    this.#entries.clear();
  }

  /** Every collection that this member may answer now. */
  openTo(member: string): OpenCollection[] {
    return [...this.#entries.values()].flatMap(({ record }) => (this.#answerable(record, member) ? [this.#offer(record, member)] : []));
  }

  /** Tells a member what changed for it with its groups. */
  regrouped(member: string, before: RoomState): void {
    const after = this.#context.state();
    if (after.participants.get(member) !== "online") return; // It learns the rest when it resumes.
    for (const { record } of this.#entries.values()) {
      if (!this.#accepts(record)) continue;
      const [was, is] = [includes(before, record.target, member), includes(after, record.target, member)];
      if (is && !was) this.#context.send([member], { v: 1, op: "collection.opened", collection: this.#offer(record, member) });
      if (was && !is) this.#context.send([member], { v: 1, op: "collection.revoked", collection: record.id });
    }
  }

  /** The answer to a request. Throws if the store fails. */
  handle(member: string, frame: CollectionFrame): ServerFrame {
    const { requestId } = frame;
    const refuse = (code: ErrorCode) => errorFrame(code, requestId);
    if ((frame.op === "collection.submit") === (member === HOST)) return refuse("FORBIDDEN");
    if (frame.op === "collection.create") return this.#create(frame);
    if (frame.op === "collection.list") {
      const collections = [...this.#entries.values()].flatMap(({ record: { id, kind: { kind }, status } }) => (status === "expired" ? [] : [{ id, kind, status }]));
      return { v: 1, op: "collections", requestId, collections };
    }
    const record = this.#entries.get(frame.collection)?.record;
    if (!record) return refuse("NOT_FOUND");
    if (record.status === "expired") return refuse("EXPIRED");
    switch (frame.op) {
      case "collection.get":
        return { v: 1, op: "collection", requestId, collection: frame.ifRevision === record.revision ? null : this.#info(record) };
      case "collection.close":
        return { v: 1, op: "collection", requestId, collection: this.#info(record.status === "open" ? this.#close(record, this.#context.write) : record) };
      case "collection.read":
        if (record.kind.kind === "choice") return refuse("FORBIDDEN"); // Who chose what is nobody's business.
        return this.#read(record, frame);
      case "collection.submit":
        return this.#submit(record, member, frame);
    }
  }

  #create({ requestId, key, target, prompt, durationMs, ...rest }: Extract<CollectionFrame, { op: "collection.create" }>): ServerFrame {
    const known = this.#entries.get(this.#keys.get(key) ?? "")?.record;
    if (known) return known.status === "expired" ? errorFrame("EXPIRED", requestId) : { v: 1, op: "collection", requestId, collection: this.#info(known) };
    const { limits, ids, clock } = this.#context;
    const open = [...this.#entries.values()].filter(({ record }) => record.status === "open").length;
    if (open >= limits.open || this.#entries.size >= limits.total) return errorFrame("FULL", requestId);
    const kind: CollectionKind = rest.kind === "choice" ? { kind: "choice", choices: rest.choices }
      : { kind: "payload", maxBytes: rest.maxBytes, maxPerMember: rest.maxPerMember };
    const record: CollectionRecord = {
      id: ids.collection(), key, target, prompt, kind, status: "open", closesAt: clock.wall() + durationMs, expiresAt: null,
      revision: 1, total: 0, bytes: 0, counts: kind.kind === "choice" ? kind.choices.map(() => 0) : [],
    };
    this.#context.write((tx) => tx.collection(record));
    this.#put(record);
    for (const member of this.#audience(record)) this.#context.send([member], { v: 1, op: "collection.opened", collection: this.#offer(record, member) });
    return { v: 1, op: "collection", requestId, collection: this.#info(record) };
  }

  #submit(record: CollectionRecord, member: string, { requestId, submission, data: value }: Extract<CollectionFrame, { op: "collection.submit" }>): ServerFrame {
    const { store, limits, clock } = this.#context;
    const { session } = this.#context.state();
    const refuse = (code: ErrorCode) => errorFrame(code, requestId);
    const data = JSON.stringify(value);
    // First, so that a lost receipt can be had again whatever has happened since.
    const known = store.response(session, record.id, member, submission);
    if (known) return known.data === data ? { v: 1, op: "receipt", requestId, receipt: receiptOf(record, known) } : refuse("CONFLICT");
    if (!includes(this.#context.state(), record.target, member)) return refuse("FORBIDDEN");
    if (!this.#accepts(record)) return refuse("COLLECTION_CLOSED");

    const { kind } = record;
    const choice = kind.kind === "choice" ? kind.choices.indexOf(value as string) : -1;
    if (kind.kind === "choice" && choice === -1) return refuse("MALFORMED");
    if (kind.kind === "payload" && byteLength(data) > kind.maxBytes) return refuse("TOO_LARGE");
    const most = kind.kind === "choice" ? 1 : kind.maxPerMember;
    if (store.submitted(session, record.id, member).length >= most) return refuse("ALREADY_SUBMITTED");
    const bytes = byteLength(data) + ENTRY_BYTES;
    let used = bytes;
    for (const { record } of this.#entries.values()) used += record.bytes;
    if (used > limits.bytes) return refuse("FULL");

    const response: ResponseRecord = { seq: record.total + 1, member, submission, data, at: clock.wall() };
    const next: CollectionRecord = {
      ...record, revision: record.revision + 1, total: response.seq, bytes: record.bytes + bytes,
      counts: record.counts.map((count, index) => (index === choice ? count + 1 : count)),
    };
    this.#context.write((tx) => {
      tx.respond(record.id, response);
      tx.collection(next);
    });
    this.#entries.get(record.id)!.record = next;
    this.#context.accepted();
    return { v: 1, op: "receipt", requestId, receipt: receiptOf(record, response) };
  }

  #read(record: CollectionRecord, { requestId, after, until, limit }: Extract<CollectionFrame, { op: "collection.read" }>): ServerFrame {
    const from = after === undefined ? 0 : position(record, after);
    const highWater = until === undefined ? record.total : position(record, until);
    if (from === undefined || highWater === undefined) return errorFrame("MALFORMED", requestId);
    const items = [];
    let next = from;
    let bytes = 0;
    for (const { seq, member, submission, data, at } of this.#context.store.responses(this.#context.state().session, record.id, from, highWater, limit)) {
      // Submission IDs are up to the member, so only together with the member ID are they unique.
      const item = { id: `${member}/${submission}`, member, data: JSON.parse(data), at };
      bytes += byteLength(JSON.stringify(item)) + 1;
      if (items.length > 0 && bytes > this.#context.limits.pageBytes) break;
      items.push(item);
      next = seq;
    }
    return { v: 1, op: "page", requestId, items, next: cursor(record, next), highWater: cursor(record, highWater), hasMore: next < highWater };
  }

  #close(record: CollectionRecord, commit: (change: (tx: Transaction) => void) => unknown): CollectionRecord {
    const closed: CollectionRecord = {
      ...record, status: "closed", revision: record.revision + 1, // A relay that was not running at the deadline does not keep answers for longer.
      expiresAt: Math.min(this.#context.clock.wall(), record.closesAt) + this.#context.limits.retentionMs,
    };
    if (commit((tx) => tx.collection(closed)) === false) return record;
    this.#put(closed);
    this.#context.send(this.#audience(record), { v: 1, op: "collection.closed", collection: record.id });
    return closed;
  }

  /** Stores a new status in memory and arranges for the next one. */
  #put(record: CollectionRecord): void {
    this.#entries.get(record.id)?.cancel();
    this.#keys.set(record.key, record.id);
    const entry: Entry = { record, cancel: () => {} };
    this.#entries.set(record.id, entry);
    const due = record.status === "open" ? record.closesAt : record.expiresAt;
    if (record.status === "expired" || due === null) return;
    const { clock } = this.#context;
    const arm = (ms: number) => void (entry.cancel = clock.after(ms, () => {
      if (record.status === "open") {
        if (this.#close(entry.record, this.#context.attempt) === entry.record) return arm(RETRY_MS);
        this.#context.send([HOST], { v: 1, op: "collection.closed", collection: record.id });
      } else {
        const expired: CollectionRecord = { ...entry.record, status: "expired", bytes: 0, prompt: null };
        const done = this.#context.attempt((tx) => {
          tx.removeResponses(record.id);
          tx.collection(expired);
        });
        if (!done) return arm(RETRY_MS);
        this.#put(expired);
      }
    }));
    arm(Math.max(0, due - clock.wall()));
  }

  /** Whatever the timer has got to so far. */
  #accepts(record: CollectionRecord): boolean {
    return record.status === "open" && this.#context.clock.wall() < record.closesAt;
  }
  #answerable(record: CollectionRecord, member: string): boolean {
    return this.#accepts(record) && includes(this.#context.state(), record.target, member);
  }
  #audience(record: CollectionRecord): string[] {
    const state = this.#context.state();
    return [...state.participants].flatMap(([id, seat]) => (seat === "online" && includes(state, record.target, id) ? [id] : []));
  }
  #relayTime(wall: number): number {
    const { clock } = this.#context;
    return Math.round((clock.now() + wall - clock.wall()) * 1000) / 1000;
  }

  #offer(record: CollectionRecord, member: string): OpenCollection {
    const { store } = this.#context;
    const submitted = store.submitted(this.#context.state().session, record.id, member).map((response) => receiptOf(record, response));
    return { id: record.id, prompt: record.prompt, closesAt: this.#relayTime(record.closesAt), submitted, ...record.kind };
  }
  #info({ id, target, prompt, status, closesAt, expiresAt, revision, total, kind, counts }: CollectionRecord): CollectionInfo {
    return {
      id, target, prompt, status: status === "open" ? "open" : "closed", closesAt: this.#relayTime(closesAt),
      expiresAt: expiresAt === null ? null : this.#relayTime(expiresAt), revision, total, cursor: `${id}.${total}`, ...kind,
      ...(kind.kind === "choice" ? { counts: Object.fromEntries(kind.choices.map((choice, index) => [choice, counts[index]!])) } : {}),
    };
  }
}

const receiptOf = ({ kind }: CollectionRecord, { submission, data }: ResponseRecord): Receipt =>
  ({ id: submission, ...(kind.kind === "choice" ? { choice: JSON.parse(data) as string } : {}) });
const cursor = ({ id }: CollectionRecord, seq: number): string => `${id}.${seq}`;
/** Undefined for a cursor of another collection, or one that was never given out. */
function position(record: CollectionRecord, text: string): number | undefined {
  const seq = Number(text.slice(record.id.length + 1));
  return Number.isSafeInteger(seq) && seq >= 0 && seq <= record.total && cursor(record, seq) === text ? seq : undefined;
}
