import { ERRORS, isErrorCode, type ErrorCode } from "./errors.ts";
import { byteLength, isObject, parseJson, type Json } from "./json.ts";

export const VERSION = 1;
export const LIMITS = {
  eventNameBytes: 64,
  /** UTF-8 size of `data` as compact JSON. */
  eventBytes: 16 * 1024,
  /** Largest frame a client may send. A transport enforces it before parsing. */
  frameBytes: 17 * 1024,
  idChars: 128,
  /** Largest frame a host may send, which has to hold a checkpoint. */
  hostFrameBytes: 260 * 1024,
  checkpointBytes: 256 * 1024,
  /** Smaller, since every player gets a copy. One update to a full room has to fit the relay's egress allowance. */
  stateBytes: 32 * 1024,
  groupNameBytes: 64,
  prompt: 4 * 1024,
  choices: 64,
  choiceBytes: 64,
  payloadBytes: 2 * 1024,
  perMember: 100,
  collectionMs: 24 * 60 * 60_000,
  page: 100,
} as const;

export type Role = "host" | "participant";
export type Target = "all" | { member: string } | { group: string };
export type SnapshotKind = "checkpoint" | "state";
/** `choice` counts one of the given choices per member. `payload` keeps up to `maxPerMember` JSON values of each. */
export type CollectionKind =
  | { kind: "choice"; choices: string[] }
  | { kind: "payload"; maxBytes: number; maxPerMember: number };

export type ClientFrame =
  | { v: 1; op: "hello"; ticket: string }
  | { v: 1; op: "ping"; t1: number }
  | { v: 1; op: "send"; event: string; data: Json; to?: Target; requestId?: string }
  | { v: 1; op: "leave"; requestId: string }
  | { v: 1; op: "kick"; requestId: string; member: string }
  | { v: 1; op: "close"; requestId: string }
  /** Host only. Asks for a `marked` once every input received up to `deadline`, in relay time, has been dispatched. */
  | { v: 1; op: "mark"; requestId: string; clockEpoch: string; deadline: number }
  /** Host only. Asks for the relay's current round-trip measurements. */
  | { v: 1; op: "timing"; requestId: string }
  /** Host only from here to `transfer`. `revision` is the one being replaced, 0 for the first. */
  | { v: 1; op: "checkpoint" | "state"; requestId: string; revision: number; schema: number; data: Json }
  | { v: 1; op: "load"; requestId: string; kind: SnapshotKind }
  /** Ends `restoring`. Inputs flow again. */
  | { v: 1; op: "ready"; requestId: string }
  | { v: 1; op: "group"; requestId: string; member: string; group: string; action: "add" | "remove" }
  /** Issues a recovery code in place of any earlier one, or only revokes that. */
  | { v: 1; op: "recovery"; requestId: string; action: "issue" | "revoke" }
  /** Pauses the room and issues a code with which one other device may take it over. `ready` takes that back. */
  | { v: 1; op: "transfer"; requestId: string }
  /** `key` is chosen by the client. A repeated one returns the collection it created before. */
  | ({ v: 1; op: "collection.create"; requestId: string; key: string; target: Target; prompt: Json; durationMs: number } & CollectionKind)
  | { v: 1; op: "collection.list"; requestId: string }
  | { v: 1; op: "collection.get"; requestId: string; collection: string; ifRevision?: number }
  | { v: 1; op: "collection.read"; requestId: string; collection: string; after?: string; until?: string; limit: number }
  | { v: 1; op: "collection.close"; requestId: string; collection: string }
  /** Participants only. `submission` is chosen by the client, once per answer. A repeated one returns its receipt. */
  | { v: 1; op: "collection.submit"; requestId: string; collection: string; submission: string; data: Json };

export type Link = "online" | "disconnected";
/** `restoring`: a host is connected and has not said that it is ready. Participants are told `suspended`. */
export type RoomStatus = "active" | "restoring" | "suspended";
export type Seating = { member: string; state: Link; groups?: string[] };
/** `savedAt` is wall-clock milliseconds, since it can come from before a restart. */
export type SnapshotInfo = { revision: number; generation: number; schema: number; savedAt: number };
export type Receipt = { id: string; choice?: string };
/** What a participant may know. Nothing here tells how many others answered. `closesAt` is relay time. */
export type OpenCollection = { id: string; prompt: Json; closesAt: number; submitted: Receipt[] } & CollectionKind;
/** What the host may know. Times are relay time. `cursor` is behind the last response so far. */
export type CollectionInfo = {
  id: string; target: Target; prompt: Json; status: "open" | "closed"; closesAt: number; expiresAt: number | null;
  revision: number; total: number; cursor: string; counts?: Record<string, number>;
} & CollectionKind;
/** `id` is unique in the collection. `at` is wall-clock milliseconds. */
export type ResponseItem = { id: string; member: string; data: Json; at: number };

export type Welcome = {
  v: 1; op: "welcome"; session: string; role: Role; id: string;
  generation: number; epoch: number; clockEpoch: string; status: RoomStatus;
  /** Relay time when this was sent. A first, rough clock reading. */
  at: number;
  /** Secret for `POST /v1/sessions/{id}/resume`. The one before it works until the client's next frame. */
  resume: string;
  /** Host only. */
  roster?: Seating[];
  /** Host only. What an acknowledged write survives: a restart of the relay, or nothing. */
  durability?: "memory" | "disk";
  /** Host only. The last committed checkpoint, without its data. */
  checkpoint?: SnapshotInfo;
  /** The public snapshot, if there is one. */
  state?: { revision: number; data: Json };
  /** Participant only. Every open collection it may answer, so any other it knew has ended. */
  collections?: OpenCollection[];
};
/**
 * `seq` and the estimates are present only on inputs to the host. A gap would tell a participant about traffic it
 * cannot see. The estimates are null until the relay has measured the sender's connection.
 */
export type Message = {
  v: 1; op: "message"; from: string; event: string; data: Json; epoch: number; receivedAt: number;
  seq?: number; estimatedSentAt?: number | null; uncertaintyMs?: number | null;
};
/** To the host. `online` can repeat: the member then has a new socket and may have missed messages. */
export type Presence = { v: 1; op: "presence"; member: string; state: Link | "departed" };
/** To participants. */
export type HostStatus = { v: 1; op: "hostStatus"; status: "active" | "suspended" };
/** To participants, replacing the public snapshot they have. */
export type PublicState = { v: 1; op: "state"; revision: number; data: Json };
/** Every later input has `receivedAt` after `deadline`. `seq` is the last one before this frame. */
export type Marked = { v: 1; op: "marked"; requestId: string; clockEpoch: string; deadline: number; epoch: number; seq: number };
/** Measured by the relay alone. A member that is not listed has no usable measurement on its current socket. */
export type MemberTiming = { member: string; rttMs: number; jitterMs: number; ageMs: number };
export type Timing = { v: 1; op: "timing"; requestId: string; members: MemberTiming[] };
export type Pong = { v: 1; op: "pong"; t1: number; t2: number; t3: number };
/** `revision` after a `checkpoint` or `state`. */
export type Ack = { v: 1; op: "ack"; requestId: string; revision?: number };
/** Answers `load`. `snapshot` is null if nothing was saved. */
export type Loaded = { v: 1; op: "snapshot"; requestId: string; snapshot: (SnapshotInfo & { data: Json }) | null };
/** Answers `recovery` and `transfer`. A secret: whoever has it can become the host. */
export type Credential = { v: 1; op: "credential"; requestId: string; credential: string };
/** Answers `collection.create`, `get` and `close`. Null if nothing changed since `ifRevision`. */
export type CollectionReply = { v: 1; op: "collection"; requestId: string; collection: CollectionInfo | null };
export type CollectionList = { v: 1; op: "collections"; requestId: string; collections: { id: string; kind: CollectionKind["kind"]; status: "open" | "closed" }[] };
/** `highWater` limits later reads through `until`, so that a busy collection can be read to an end. */
export type Page = { v: 1; op: "page"; requestId: string; items: ResponseItem[]; next: string; highWater: string; hasMore: boolean };
export type Submitted = { v: 1; op: "receipt"; requestId: string; receipt: Receipt };
export type Opened = { v: 1; op: "collection.opened"; collection: OpenCollection };
/** `closed` also goes to the host when the time ran out. `revoked`: this participant may no longer answer. */
export type Ended = { v: 1; op: "collection.closed" | "collection.revoked"; collection: string };
export type ErrorFrame = { v: 1; op: "error"; requestId?: string; code: ErrorCode; retryable: boolean };
/** What answers a request, apart from `error`. */
export type Reply = Ack | Marked | Timing | Loaded | Credential | CollectionReply | CollectionList | Page | Submitted;
export type ServerFrame = Welcome | Message | Presence | HostStatus | PublicState | Opened | Ended | Pong | Reply | ErrorFrame;

export type Rejection = { ok: false; code: ErrorCode; requestId?: string };
export type Checked<T> = { ok: true; value: T } | Rejection;

/** Only the relay may state these. Refused on `send`, unlike other unknown fields, which are ignored. */
export const RELAY_FIELDS = ["from", "seq", "epoch", "receivedAt", "estimatedSentAt", "uncertaintyMs"] as const;

/** A member and its submission. */
const isItemId = (x: unknown): boolean => typeof x === "string" && x.length > 0 && x.length <= 2 * LIMITS.idChars + 1;
const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= LIMITS.idChars;
const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isEstimate = (x: unknown): boolean => x === null || isNumber(x);
const isLink = (x: unknown): x is Link => x === "online" || x === "disconnected";
const isStatus = (x: unknown): x is RoomStatus => x === "active" || x === "restoring" || x === "suspended";
const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isText = (x: unknown, bytes: number): x is string => typeof x === "string" && x !== "" && byteLength(x) <= bytes;
const within = (x: unknown, max: number): x is number => isCount(x) && x > 0 && x <= max;

export function errorFrame(code: ErrorCode, requestId?: string): ErrorFrame {
  return { v: 1, op: "error", ...(requestId === undefined ? {} : { requestId }), code, retryable: ERRORS[code].retryable };
}

export function parseClientFrame(text: string): Checked<ClientFrame> {
  const raw = parseJson(text);
  if (!isObject(raw)) return { ok: false, code: "MALFORMED" };
  const requestId = isId(raw.requestId) ? raw.requestId : undefined;
  const fail = (code: ErrorCode): Rejection => ({ ok: false, code, ...(requestId === undefined ? {} : { requestId }) });
  const pass = (value: ClientFrame): Checked<ClientFrame> => ({ ok: true, value });

  if (raw.v !== VERSION) return fail("VERSION_UNSUPPORTED");
  if (raw.requestId !== undefined && requestId === undefined) return fail("MALFORMED");

  switch (raw.op) {
    case "hello":
      return isId(raw.ticket) ? pass({ v: 1, op: "hello", ticket: raw.ticket }) : fail("MALFORMED");
    case "ping":
      return isNumber(raw.t1) ? pass({ v: 1, op: "ping", t1: raw.t1 }) : fail("MALFORMED");
    case "leave":
    case "close":
    case "timing":
      return requestId === undefined ? fail("MALFORMED") : pass({ v: 1, op: raw.op, requestId });
    case "kick":
      return requestId === undefined || !isId(raw.member)
        ? fail("MALFORMED") : pass({ v: 1, op: "kick", requestId, member: raw.member });
    case "mark":
      return requestId === undefined || !isId(raw.clockEpoch) || !isNumber(raw.deadline)
        ? fail("MALFORMED") : pass({ v: 1, op: "mark", requestId, clockEpoch: raw.clockEpoch, deadline: raw.deadline });
    case "ready":
    case "transfer":
    case "collection.list":
      return requestId === undefined ? fail("MALFORMED") : pass({ v: 1, op: raw.op, requestId });
    case "recovery":
      return requestId === undefined || (raw.action !== "issue" && raw.action !== "revoke")
        ? fail("MALFORMED") : pass({ v: 1, op: "recovery", requestId, action: raw.action });
    case "load":
      return requestId === undefined || (raw.kind !== "checkpoint" && raw.kind !== "state")
        ? fail("MALFORMED") : pass({ v: 1, op: "load", requestId, kind: raw.kind });
    case "group":
      return requestId === undefined || !isId(raw.member) || !isText(raw.group, LIMITS.groupNameBytes) || (raw.action !== "add" && raw.action !== "remove")
        ? fail("MALFORMED") : pass({ v: 1, op: "group", requestId, member: raw.member, group: raw.group, action: raw.action });
    case "checkpoint":
    case "state": {
      if (requestId === undefined || !isCount(raw.revision) || !isCount(raw.schema) || !Object.hasOwn(raw, "data")) return fail("MALFORMED");
      const size = dataBytes(raw.data);
      if (size === undefined) return fail("MALFORMED");
      if (size > (raw.op === "state" ? LIMITS.stateBytes : LIMITS.checkpointBytes)) return fail("TOO_LARGE");
      return pass({ v: 1, op: raw.op, requestId, revision: raw.revision, schema: raw.schema, data: raw.data as Json });
    }
    case "collection.create": {
      const target = parseTarget(raw.target);
      const kind = parseKind(raw);
      if (requestId === undefined || !isId(raw.key) || !target || !kind || !Object.hasOwn(raw, "prompt") || !within(raw.durationMs, LIMITS.collectionMs)) return fail("MALFORMED");
      const size = dataBytes(raw.prompt);
      if (size === undefined) return fail("MALFORMED");
      if (size > LIMITS.prompt) return fail("TOO_LARGE");
      return pass({ v: 1, op: "collection.create", requestId, key: raw.key, target, prompt: raw.prompt as Json, durationMs: raw.durationMs, ...kind });
    }
    case "collection.get":
      return requestId === undefined || !isId(raw.collection) || (raw.ifRevision !== undefined && !isCount(raw.ifRevision))
        ? fail("MALFORMED") : pass({ v: 1, op: "collection.get", requestId, collection: raw.collection, ...(raw.ifRevision === undefined ? {} : { ifRevision: raw.ifRevision }) });
    case "collection.close":
      return requestId === undefined || !isId(raw.collection) ? fail("MALFORMED") : pass({ v: 1, op: "collection.close", requestId, collection: raw.collection });
    case "collection.read":
      return requestId === undefined || !isId(raw.collection) || !within(raw.limit, LIMITS.page)
        || (raw.after !== undefined && !isId(raw.after)) || (raw.until !== undefined && !isId(raw.until))
        ? fail("MALFORMED") : pass({
          v: 1, op: "collection.read", requestId, collection: raw.collection, limit: raw.limit,
          ...(raw.after === undefined ? {} : { after: raw.after }), ...(raw.until === undefined ? {} : { until: raw.until }),
        });
    case "collection.submit": {
      if (requestId === undefined || !isId(raw.collection) || !isId(raw.submission) || !Object.hasOwn(raw, "data")) return fail("MALFORMED");
      const size = dataBytes(raw.data);
      if (size === undefined) return fail("MALFORMED");
      if (size > LIMITS.payloadBytes) return fail("TOO_LARGE");
      return pass({ v: 1, op: "collection.submit", requestId, collection: raw.collection, submission: raw.submission, data: raw.data as Json });
    }
    case "send": {
      if (RELAY_FIELDS.some((field) => Object.hasOwn(raw, field))) return fail("FORBIDDEN");
      if (typeof raw.event !== "string" || raw.event === "" || !Object.hasOwn(raw, "data")) return fail("MALFORMED");
      const to = parseTarget(raw.to);
      if (to === null) return fail("MALFORMED");
      const size = dataBytes(raw.data);
      if (size === undefined) return fail("MALFORMED");
      if (byteLength(raw.event) > LIMITS.eventNameBytes || size > LIMITS.eventBytes) return fail("TOO_LARGE");
      return pass({
        v: 1, op: "send", event: raw.event, data: raw.data as Json,
        ...(to === undefined ? {} : { to }), ...(requestId === undefined ? {} : { requestId }),
      });
    }
    default:
      return fail(typeof raw.op === "string" ? "UNKNOWN_OP" : "MALFORMED");
  }
}

/** Size of `data` on the wire, or undefined if it cannot be serialized. */
export function dataBytes(data: unknown): number | undefined {
  try {
    const text = JSON.stringify(data);
    return text === undefined ? undefined : byteLength(text);
  } catch {
    return undefined; // Cycles, bigint, or nesting deeper than the stack allows.
  }
}

/** Null when present but invalid. */
function parseTarget(to: unknown): Target | undefined | null {
  if (to === undefined || to === "all") return to;
  if (!isObject(to) || Object.keys(to).length !== 1) return null;
  if (isId(to.member)) return { member: to.member };
  return isText(to.group, LIMITS.groupNameBytes) ? { group: to.group } : null;
}

function parseKind({ kind, choices, maxBytes, maxPerMember }: Record<string, unknown>): CollectionKind | undefined {
  if (kind === "choice" && Array.isArray(choices) && within(choices.length, LIMITS.choices)
    && choices.every((choice) => isText(choice, LIMITS.choiceBytes)) && new Set(choices).size === choices.length) return { kind, choices };
  if (kind === "payload" && within(maxBytes, LIMITS.payloadBytes) && within(maxPerMember, LIMITS.perMember)) return { kind, maxBytes, maxPerMember };
  return undefined;
}

const isInfo = (x: unknown): boolean => isObject(x) && isCount(x.revision) && isCount(x.generation) && isCount(x.schema) && isNumber(x.savedAt);
const isReceipt = (x: unknown): boolean => isObject(x) && isId(x.id) && (x.choice === undefined || typeof x.choice === "string");
const isOpen = (x: unknown): boolean => isObject(x) && isId(x.id) && Object.hasOwn(x, "prompt") && isNumber(x.closesAt)
  && Array.isArray(x.submitted) && x.submitted.every(isReceipt) && parseKind(x) !== undefined;
const isCollection = (x: unknown): boolean => isObject(x) && isId(x.id) && Object.hasOwn(x, "prompt") && isNumber(x.closesAt) && isEstimate(x.expiresAt)
  && (x.status === "open" || x.status === "closed") && isCount(x.revision) && isCount(x.total) && isId(x.cursor) && parseKind(x) !== undefined
  && (x.kind !== "choice" || (isObject(x.counts) && Object.values(x.counts).every(isCount)));

/**
 * For clients. Returns undefined for operations this version does not know, which are ignored so a relay can
 * add notifications, and throws on frames that break the contract.
 */
export function parseServerFrame(text: string): ServerFrame | undefined {
  const raw = parseJson(text);
  if (!isObject(raw) || raw.v !== VERSION || typeof raw.op !== "string") throw new Error("Not a ConnKit v1 frame");
  const need = (valid: boolean): void => {
    if (!valid) throw new Error(`Invalid ${raw.op} frame`);
  };
  switch (raw.op) {
    case "welcome":
      need(isId(raw.session) && isId(raw.id) && (raw.role === "host" || raw.role === "participant") && isNumber(raw.generation)
        && isNumber(raw.epoch) && isId(raw.clockEpoch) && isStatus(raw.status) && isNumber(raw.at) && isId(raw.resume)
        && (raw.role === "host"
          ? Array.isArray(raw.roster) && raw.roster.every((seat) => isObject(seat) && isId(seat.member) && isLink(seat.state)
              && (seat.groups === undefined || (Array.isArray(seat.groups) && seat.groups.every((group) => typeof group === "string"))))
            && (raw.durability === "memory" || raw.durability === "disk") && (raw.checkpoint === undefined || isInfo(raw.checkpoint))
          : raw.roster === undefined && raw.durability === undefined && raw.checkpoint === undefined
            && (raw.collections === undefined || (Array.isArray(raw.collections) && raw.collections.every(isOpen))))
        && (raw.state === undefined || (isObject(raw.state) && isCount(raw.state.revision) && Object.hasOwn(raw.state, "data"))));
      return raw as Welcome;
    case "message":
      need(isId(raw.from) && typeof raw.event === "string" && Object.hasOwn(raw, "data") && isNumber(raw.epoch)
        && isNumber(raw.receivedAt) && (raw.seq === undefined || (isNumber(raw.seq) && isEstimate(raw.estimatedSentAt) && isEstimate(raw.uncertaintyMs))));
      return raw as Message;
    case "presence":
      need(isId(raw.member) && (isLink(raw.state) || raw.state === "departed"));
      return raw as Presence;
    case "hostStatus":
      need(raw.status === "active" || raw.status === "suspended");
      return raw as HostStatus;
    case "state":
      need(isCount(raw.revision) && Object.hasOwn(raw, "data"));
      return raw as PublicState;
    case "snapshot":
      need(isId(raw.requestId) && (raw.snapshot === null || (isInfo(raw.snapshot) && Object.hasOwn(raw.snapshot as object, "data"))));
      return raw as Loaded;
    case "credential":
      need(isId(raw.requestId) && isId(raw.credential));
      return raw as Credential;
    case "collection":
      need(isId(raw.requestId) && (raw.collection === null || isCollection(raw.collection)));
      return raw as CollectionReply;
    case "collections":
      need(isId(raw.requestId) && Array.isArray(raw.collections) && raw.collections.every((entry) => isObject(entry) && isId(entry.id)
        && (entry.kind === "choice" || entry.kind === "payload") && (entry.status === "open" || entry.status === "closed")));
      return raw as CollectionList;
    case "page":
      need(isId(raw.requestId) && isId(raw.next) && isId(raw.highWater) && typeof raw.hasMore === "boolean" && Array.isArray(raw.items)
        && raw.items.every((item) => isObject(item) && isItemId(item.id) && isId(item.member) && Object.hasOwn(item, "data") && isNumber(item.at)));
      return raw as Page;
    case "receipt":
      need(isId(raw.requestId) && isReceipt(raw.receipt));
      return raw as Submitted;
    case "collection.opened":
      need(isOpen(raw.collection));
      return raw as Opened;
    case "collection.closed":
    case "collection.revoked":
      need(isId(raw.collection));
      return raw as Ended;
    case "marked":
      need(isId(raw.requestId) && isId(raw.clockEpoch) && isNumber(raw.deadline) && isNumber(raw.epoch) && isNumber(raw.seq));
      return raw as Marked;
    case "timing":
      need(isId(raw.requestId) && Array.isArray(raw.members) && raw.members.every((entry) =>
        isObject(entry) && isId(entry.member) && isNumber(entry.rttMs) && isNumber(entry.jitterMs) && isNumber(entry.ageMs)));
      return raw as Timing;
    case "pong":
      need(isNumber(raw.t1) && isNumber(raw.t2) && isNumber(raw.t3));
      return raw as Pong;
    case "ack":
      need(isId(raw.requestId) && (raw.revision === undefined || isCount(raw.revision)));
      return raw as Ack;
    case "error":
      need(typeof raw.code === "string" && typeof raw.retryable === "boolean" && (raw.requestId === undefined || isId(raw.requestId)));
      // A code from a newer relay keeps its retry hint but reads as a generic failure.
      return { ...raw, code: isErrorCode(raw.code) ? raw.code : "INTERNAL" } as ErrorFrame;
    default:
      return undefined;
  }
}
