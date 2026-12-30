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
} as const;

export type Role = "host" | "participant";
export type Target = "all" | { member: string };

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
  | { v: 1; op: "timing"; requestId: string };

export type Link = "online" | "disconnected";
export type RoomStatus = "active" | "suspended";

export type Welcome = {
  v: 1; op: "welcome"; session: string; role: Role; id: string;
  generation: number; epoch: number; clockEpoch: string; status: RoomStatus;
  /** Relay time when this was sent. A first, rough clock reading. */
  at: number;
  /** Secret for `POST /v1/sessions/{id}/resume`. The one before it works until the client's next frame. */
  resume: string;
  /** Host only. */
  roster?: { member: string; state: Link }[];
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
/** To participants. `active` can repeat, for the same reason. */
export type HostStatus = { v: 1; op: "hostStatus"; status: RoomStatus };
/** Every later input has `receivedAt` after `deadline`. `seq` is the last one before this frame. */
export type Marked = { v: 1; op: "marked"; requestId: string; clockEpoch: string; deadline: number; epoch: number; seq: number };
/** Measured by the relay alone. A member that is not listed has no usable measurement on its current socket. */
export type MemberTiming = { member: string; rttMs: number; jitterMs: number; ageMs: number };
export type Timing = { v: 1; op: "timing"; requestId: string; members: MemberTiming[] };
export type Pong = { v: 1; op: "pong"; t1: number; t2: number; t3: number };
export type Ack = { v: 1; op: "ack"; requestId: string };
export type ErrorFrame = { v: 1; op: "error"; requestId?: string; code: ErrorCode; retryable: boolean };
export type ServerFrame = Welcome | Message | Presence | HostStatus | Marked | Timing | Pong | Ack | ErrorFrame;

export type Rejection = { ok: false; code: ErrorCode; requestId?: string };
export type Checked<T> = { ok: true; value: T } | Rejection;

/** Only the relay may state these. Refused on `send`, unlike other unknown fields, which are ignored. */
export const RELAY_FIELDS = ["from", "seq", "epoch", "receivedAt", "estimatedSentAt", "uncertaintyMs"] as const;

const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= LIMITS.idChars;
const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isEstimate = (x: unknown): boolean => x === null || isNumber(x);
const isLink = (x: unknown): x is Link => x === "online" || x === "disconnected";
const isStatus = (x: unknown): x is RoomStatus => x === "active" || x === "suspended";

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
  if (isObject(to) && Object.keys(to).length === 1 && isId(to.member)) return { member: to.member };
  return null;
}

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
          ? Array.isArray(raw.roster) && raw.roster.every((seat) => isObject(seat) && isId(seat.member) && isLink(seat.state))
          : raw.roster === undefined));
      return raw as Welcome;
    case "message":
      need(isId(raw.from) && typeof raw.event === "string" && Object.hasOwn(raw, "data") && isNumber(raw.epoch)
        && isNumber(raw.receivedAt) && (raw.seq === undefined || (isNumber(raw.seq) && isEstimate(raw.estimatedSentAt) && isEstimate(raw.uncertaintyMs))));
      return raw as Message;
    case "presence":
      need(isId(raw.member) && (isLink(raw.state) || raw.state === "departed"));
      return raw as Presence;
    case "hostStatus":
      need(isStatus(raw.status));
      return raw as HostStatus;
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
      need(isId(raw.requestId));
      return raw as Ack;
    case "error":
      need(typeof raw.code === "string" && typeof raw.retryable === "boolean" && (raw.requestId === undefined || isId(raw.requestId)));
      // A code from a newer relay keeps its retry hint but reads as a generic failure.
      return { ...raw, code: isErrorCode(raw.code) ? raw.code : "INTERNAL" } as ErrorFrame;
    default:
      return undefined;
  }
}
