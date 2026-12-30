/** ConnKit draft v1 envelope, independent of how a transport frames it. */
export type Role = "host" | "participant";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Frame = { v: 1; op: string; [key: string]: Json };

export const MAX_EVENT_NAME_BYTES = 64;
export const MAX_EVENT_BYTES = 16 * 1024;
/** Event limit plus room for the envelope. Transports enforce it before parsing. */
export const MAX_FRAME_BYTES = MAX_EVENT_BYTES + 1024;
export const MAX_QUEUED_BYTES = 512 * 1024;

export type ErrorCode =
  | "MALFORMED" | "VERSION_UNSUPPORTED" | "UNKNOWN_OP" | "TOO_LARGE" | "FORBIDDEN"
  | "NOT_FOUND" | "HOST_AWAY" | "INVALID_CREDENTIAL" | "EXPIRED";

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(["HOST_AWAY"]);

export type Checked<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; requestId?: string };

export type Target = { member: string } | "all";
export type ClientFrame =
  | { op: "hello"; ticket: string }
  | { op: "ping"; t1: number }
  | { op: "send"; event: string; data: Json; to?: Target; requestId?: string };

/** Only the relay may state these, so a client that sends one is refused rather than ignored. */
const RELAY_ONLY = ["from", "seq", "epoch", "receivedAt", "estimatedSentAt", "uncertaintyMs"];

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 128;

export function errorFrame(code: ErrorCode, requestId?: string): Frame {
  return { v: 1, op: "error", ...(requestId === undefined ? {} : { requestId }), code, retryable: RETRYABLE.has(code) };
}

export function parseText(text: string): Checked<ClientFrame> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, code: "MALFORMED" };
  }
  return checkFrame(raw);
}

export function checkFrame(raw: unknown): Checked<ClientFrame> {
  if (!isObject(raw)) return { ok: false, code: "MALFORMED" };
  const requestId = isId(raw.requestId) ? raw.requestId : undefined;
  const fail = (code: ErrorCode): Checked<ClientFrame> =>
    ({ ok: false, code, ...(requestId === undefined ? {} : { requestId }) });

  if (raw.v !== 1) return fail("VERSION_UNSUPPORTED");
  if (raw.requestId !== undefined && requestId === undefined) return fail("MALFORMED");

  switch (raw.op) {
    case "hello":
      return isId(raw.ticket) ? { ok: true, value: { op: "hello", ticket: raw.ticket } } : fail("MALFORMED");
    case "ping":
      return typeof raw.t1 === "number" && Number.isFinite(raw.t1)
        ? { ok: true, value: { op: "ping", t1: raw.t1 } } : fail("MALFORMED");
    case "send": {
      if (RELAY_ONLY.some((key) => key in raw)) return fail("FORBIDDEN");
      if (typeof raw.event !== "string" || raw.event === "" || !("data" in raw)) return fail("MALFORMED");
      if (new TextEncoder().encode(raw.event).length > MAX_EVENT_NAME_BYTES) return fail("TOO_LARGE");
      if (new TextEncoder().encode(JSON.stringify(raw.data)).length > MAX_EVENT_BYTES) return fail("TOO_LARGE");
      let to: Target | undefined;
      if (raw.to !== undefined) {
        if (raw.to === "all") to = "all";
        else if (isObject(raw.to) && Object.keys(raw.to).length === 1 && isId(raw.to.member)) to = { member: raw.to.member };
        else return fail("MALFORMED");
      }
      return {
        ok: true,
        value: {
          op: "send", event: raw.event, data: raw.data as Json,
          ...(to === undefined ? {} : { to }), ...(requestId === undefined ? {} : { requestId }),
        },
      };
    }
    default:
      return fail(typeof raw.op === "string" ? "UNKNOWN_OP" : "MALFORMED");
  }
}
