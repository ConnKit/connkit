import { isObject } from "./json.ts";

/** Path of the WebSocket endpoint on a relay that also serves discovery. */
export const RELAY_PATH = "/v1/relay";
export const roomsPath = (appId: string): string => `/v1/apps/${appId}/rooms`;
export const joinsPath = (appId: string): string => `/v1/apps/${appId}/joins`;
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

export type CreateRequest = { maxPlayers?: number };
export type JoinRequest = { code: string };
export type ResumeRequest = { credential: string };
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

const text = (x: unknown): x is string => typeof x === "string" && x !== "";

export function isAllocation(x: unknown): x is Allocation {
  return isObject(x) && text(x.sessionId) && text(x.relayUrl) && text(x.ticket);
}
export function isCreatedRoom(x: unknown): x is CreatedRoom {
  return isAllocation(x) && text((x as CreatedRoom).code)
    && ((x as CreatedRoom).joinOrigin === undefined || text((x as CreatedRoom).joinOrigin));
}
