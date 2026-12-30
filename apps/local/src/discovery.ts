import type { Relay } from "@connkit/core";
import { APP_ID, isObject, parseJson, RELAY_PATH, type Allocation, type CreatedRoom, type ErrorCode } from "@connkit/protocol";

export type Answer = { status: number; body: object };

const STATUS: Partial<Record<ErrorCode, number>> = {
  MALFORMED: 400, INVALID_CREDENTIAL: 401, NOT_FOUND: 404, HOST_AWAY: 409, EXPIRED: 410, TOO_LARGE: 413, INTERNAL: 500, FULL: 503,
};
export const refusal = (code: ErrorCode): Answer => ({ status: STATUS[code] ?? 400, body: { code } });

/** Whether a POST to this path means anything, before its body is read. */
export function route(path: string): { operation: "rooms" | "joins" | "resume"; id: string } | undefined {
  const [, app, operation] = /^\/v1\/apps\/([^/]+)\/(rooms|joins)$/.exec(path) ?? [];
  if (app) return APP_ID.test(app) ? { operation: operation as "rooms" | "joins", id: app } : undefined;
  const session = /^\/v1\/sessions\/([\w-]{1,128})\/resume$/.exec(path)?.[1];
  return session === undefined ? undefined : { operation: "resume", id: session };
}

/** The JSON side of discovery, apart from HTTP. `full` tells whether a new seat could still get a socket. */
export function discover(relay: Relay, target: NonNullable<ReturnType<typeof route>>, text: string, full: boolean, joinOrigin?: string): Answer {
  const body = parseJson(text);
  if (!isObject(body)) return refusal("MALFORMED");
  const { operation, id } = target;

  if (operation === "resume") {
    if (typeof body.credential !== "string") return refusal("MALFORMED");
    // Not subject to `full`: the seat was granted before and usually takes the place of a dead socket.
    const resumed = relay.resume(id, body.credential);
    if (!resumed.ok) return refusal(resumed.code);
    return { status: 200, body: { sessionId: resumed.sessionId, ticket: resumed.ticket, relayUrl: RELAY_PATH } satisfies Allocation };
  }
  if (full) return refusal("FULL");
  if (operation === "rooms") {
    if (body.maxPlayers !== undefined && typeof body.maxPlayers !== "number") return refusal("MALFORMED");
    const created = relay.create(id, body.maxPlayers);
    if (!created.ok) return refusal(created.code);
    const { sessionId, code, ticket } = created;
    return { status: 200, body: { sessionId, code, ticket, relayUrl: RELAY_PATH, ...(joinOrigin === undefined ? {} : { joinOrigin }) } satisfies CreatedRoom };
  }
  if (typeof body.code !== "string") return refusal("MALFORMED");
  const joined = relay.join(id, body.code);
  if (!joined.ok) return refusal(joined.code);
  return { status: 200, body: { sessionId: joined.sessionId, ticket: joined.ticket, relayUrl: RELAY_PATH } satisfies Allocation };
}
