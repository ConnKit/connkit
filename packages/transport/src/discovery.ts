import type { Allocated, Relay } from "@connkit/core";
import {
  APP_ID, ERRORS, HOST_RELAY_PATH, isObject, parseJson, RELAY_PATH,
  type Allocation, type CreatedRoom, type ErrorCode, type JoinedRoom, type Refusal,
} from "@connkit/protocol";

export type Answer = { status: number; body: object };

const STATUS: Partial<Record<ErrorCode, number>> = {
  MALFORMED: 400, INVALID_CREDENTIAL: 401, NOT_FOUND: 404, HOST_AWAY: 409, STALE_HOST: 409, HOST_ACTIVE: 409, CODE_TAKEN: 409, FORBIDDEN: 403, KICKED: 403, EXPIRED: 410, CLOSED: 410, TOO_LARGE: 413, RATE_LIMITED: 429, TOO_MANY_ROOMS: 429, LIMIT_REACHED: 429, INTERNAL: 500, FULL: 503, BUSY: 503,
};
export const refusal = (code: ErrorCode): Answer => ({ status: STATUS[code] ?? 400, body: { code, retryable: ERRORS[code].retryable } satisfies Refusal });

export type Route = { operation: "rooms" | "joins" | "adoptions" | "resume"; id: string };

/** Whether a POST to this path means anything, before its body is read. */
export function route(path: string): Route | undefined {
  const [, app, operation] = /^\/v1\/apps\/([^/]+)\/(rooms|joins|adoptions)$/.exec(path) ?? [];
  if (app) return APP_ID.test(app) ? { operation: operation as "rooms" | "joins" | "adoptions", id: app } : undefined;
  const session = /^\/v1\/sessions\/([\w-]{1,128})\/resume$/.exec(path)?.[1];
  return session === undefined ? undefined : { operation: "resume", id: session };
}

/**
 * The JSON side of discovery, apart from HTTP. `full` tells that a new seat could not get a socket now. `session` is
 * the ID for a new room if it has been recorded already.
 */
export function discover(relay: Relay, target: Route, text: string, full: boolean, joinOrigin?: string, session?: string): Answer {
  const body = parseJson(text);
  if (!isObject(body)) return refusal("MALFORMED");
  const { operation, id } = target;

  if (operation === "resume") {
    if (typeof body.credential !== "string") return refusal("MALFORMED");
    // Not subject to `full`: the seat was granted before and usually takes the place of a dead socket.
    const resumed = relay.resume(id, body.credential);
    if (!resumed.ok) return refusal(resumed.code);
    return { status: 200, body: seat(resumed) };
  }
  const reach = joinOrigin === undefined ? {} : { joinOrigin };
  if (operation === "adoptions") {
    const { code, credential, claim } = body;
    if (typeof code !== "string" || typeof credential !== "string" || !isSecret(claim)) return refusal("MALFORMED");
    const adopted = relay.adopt(id, code, credential, claim);
    if (!adopted.ok) return refusal(adopted.code);
    return { status: 200, body: { ...seat(adopted), code: adopted.code, ...reach } satisfies CreatedRoom };
  }
  if (full) return refusal("BUSY");
  if (operation === "rooms") {
    const { maxPlayers, key, code } = body;
    if (!(maxPlayers === undefined || typeof maxPlayers === "number") || !(key === undefined || isSecret(key)) || !(code === undefined || typeof code === "string")) return refusal("MALFORMED");
    const created = relay.create(id, { maxPlayers, key, code, session });
    if (!created.ok) return refusal(created.code);
    return { status: 200, body: { ...seat(created), code: created.code, ...reach } satisfies CreatedRoom };
  }
  const { code, key } = body;
  if (typeof code !== "string" || !(key === undefined || isSecret(key))) return refusal("MALFORMED");
  const joined = relay.join(id, code, key);
  if (!joined.ok) return refusal(joined.code);
  return { status: 200, body: { ...seat(joined), ...(key === undefined ? {} : { keyed: true }) } satisfies JoinedRoom };
}

/** The running room that a request is about. Its answer may rest on something the store has not committed yet. */
export function roomOf(relay: Relay, { operation, id }: Route, text: string): string | undefined {
  if (operation === "resume") return id;
  const body = parseJson(text);
  return operation !== "rooms" && isObject(body) && typeof body.code === "string" ? relay.locate(id, body.code) : undefined;
}

/** One that the client made up. The relay checks that it is long enough. */
const isSecret = (x: unknown): x is string => typeof x === "string" && x.length <= 128;
const seat = ({ sessionId, ticket, host }: Allocated): Allocation => ({ sessionId, ticket, relayUrl: host ? HOST_RELAY_PATH : RELAY_PATH });
