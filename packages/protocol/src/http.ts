import { ERRORS, isErrorCode, type ErrorCode } from "./errors.ts";
import { isObject, parseJson } from "./json.ts";

/** Path of the WebSocket endpoint on a relay that also serves discovery. */
export const RELAY_PATH = "/v1/relay";
/** The same endpoint with room for a checkpoint in one frame. It accepts only hosts. Clients use the `relayUrl` they are given. */
export const HOST_RELAY_PATH = "/v1/relay/host";
export const roomsPath = (appId: string): string => `/v1/apps/${appId}/rooms`;
export const joinsPath = (appId: string): string => `/v1/apps/${appId}/joins`;
export const adoptionsPath = (appId: string): string => `/v1/apps/${appId}/adoptions`;
export const resumePath = (sessionId: string): string => `/v1/sessions/${sessionId}/resume`;

export const APP_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** No 0/O, 1/I/L or U/V, which are easy to confuse on a projector. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTWXYZ";
const CODE = /^[A-Z0-9]{4,16}$/;

/** Trimmed and uppercased, or undefined if it cannot be a room code. */
export function normalizeCode(code: string): string | undefined {
  const normalized = code.trim().toUpperCase();
  return CODE.test(normalized) ? normalized : undefined;
}

/** Recovery codes are typed by hand, so case, spaces and dashes do not matter. */
export function normalizeCredential(credential: string): string | undefined {
  const normalized = credential.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{8,64}$/.test(normalized) ? normalized : undefined;
}

/**
 * `key` is a new secret of at least 32 characters that the client makes up. After a lost answer the same one gets
 * another ticket for the same room, until the host has confirmed its welcome. `code` asks for that code instead of a
 * random one. A managed application may require an `authorization` header for that, or for creating rooms at all.
 */
export type CreateRequest = { maxPlayers?: number; key?: string; code?: string };
/**
 * `key` is a new secret of at least 32 characters that the client makes up. The same one gets another ticket for the same
 * seat, until the client has confirmed its welcome. It is also the seat's first resume credential.
 */
export type JoinRequest = { code: string; key?: string };
export type ResumeRequest = { credential: string };
/**
 * `credential` is a recovery code or a transfer code. `claim` is a new secret of at least 32 characters that the client
 * makes up. It identifies the claimant when a request has to be repeated, and then resumes the seat it won.
 */
export type AdoptRequest = { code: string; credential: string; claim: string };
export type Allocation = {
  sessionId: string;
  /** Absolute, or relative to the discovery endpoint. The client picks ws or wss to match the endpoint. */
  relayUrl: string;
  ticket: string;
};
export type CreatedRoom = Allocation & {
  code: string;
  /** Where participants can reach this relay, when that differs from the host's own address. */
  joinOrigin?: string;
};

/** `keyed`: the relay knows the seat by the `key` of the request. One that does not say so ignored it, and would seat a repeated request twice. */
export type JoinedRoom = Allocation & { keyed?: boolean };

/** The body of every HTTP answer of a relay that is not a success. */
export type Refusal = {
  code: ErrorCode;
  /** Whether the same request can succeed later without anything being changed about it. Relays before M5 leave it out. */
  retryable: boolean;
};

/**
 * Reads the body of an HTTP answer that is not a success. Undefined means that it says nothing about the request: it is
 * not from a relay, or has a code from a newer one that does not say whether to retry. Such a failure is temporary.
 * `unknown` is a code that this version does not know. It reads as a general failure.
 */
export function parseRefusal(body: string): (Refusal & { unknown?: string }) | undefined {
  const raw = parseJson(body);
  if (!isObject(raw) || typeof raw.code !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(raw.code)) return undefined;
  const { code } = raw;
  const retryable = typeof raw.retryable === "boolean" ? raw.retryable : undefined;
  if (isErrorCode(code)) return { code, retryable: retryable ?? ERRORS[code].retryable };
  return retryable === undefined ? undefined : { code: "INTERNAL", retryable, unknown: code };
}

const text = (x: unknown): x is string => typeof x === "string" && x !== "";

export function isAllocation(x: unknown): x is Allocation {
  return isObject(x) && text(x.sessionId) && text(x.relayUrl) && text(x.ticket);
}
export function isCreatedRoom(x: unknown): x is CreatedRoom {
  return isAllocation(x) && text((x as CreatedRoom).code)
    && ((x as CreatedRoom).joinOrigin === undefined || text((x as CreatedRoom).joinOrigin));
}
