import {
  APP_ID, isAllocation, isCreatedRoom, isErrorCode, isObject, joinsPath, normalizeCode, parseJson, roomsPath,
  type Allocation, type Role,
} from "@connkit/protocol";
import { ConnKitError, type Messages } from "./errors.ts";
import { HostRoom, Participant, type AppEvents, type Validators } from "./rooms.ts";
import { Session, TIMEOUT_MS } from "./session.ts";

export type ClientOptions<A extends AppEvents> = {
  /** Lowercase letters, digits and hyphens. Rooms of different apps never mix, even with equal codes. */
  appId: string;
  /** Origin of the relay. Defaults to the origin that served the page. */
  endpoint?: string;
  /** Checks incoming data at runtime. An event without a validator is trusted to have its declared type. */
  validate?: Validators<A>;
  /** Replacement error text, for translation. */
  messages?: Messages;
};

export type Client<A extends AppEvents> = {
  /** Creates a room and resolves once players can join it. */
  host(options?: { maxPlayers?: number }): Promise<HostRoom<A>>;
  join(code: string): Promise<Participant<A>>;
};

export function createClient<A extends AppEvents>(options: ClientOptions<A>): Client<A> {
  const { appId, validate = {}, messages = {} } = options;
  if (!APP_ID.test(appId)) throw new TypeError(`Invalid appId: ${JSON.stringify(appId)}`);
  const origin = options.endpoint ?? globalThis.location?.origin;
  if (!origin || !/^https?:/.test(origin)) throw new TypeError("Set endpoint to the relay's http or https origin");
  const endpoint = new URL(origin);

  async function post(path: string, body: object): Promise<unknown> {
    let response: Response;
    let result: unknown;
    try {
      response = await fetch(new URL(path, endpoint), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      result = parseJson(await response.text());
    } catch (cause) {
      throw new ConnKitError("UNREACHABLE", messages, { cause });
    }
    if (response.ok) return result;
    const code = isObject(result) ? result.code : undefined;
    // Without a ConnKit code, something other than a relay answered.
    throw new ConnKitError(isErrorCode(code) ? code : "UNREACHABLE", messages);
  }

  function open({ sessionId, relayUrl, ticket }: Allocation, role: Role): Promise<Session> {
    const url = new URL(relayUrl, endpoint);
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol === "https:") url.protocol = "wss:";
    // Never send a ticket in the clear when the endpoint was encrypted.
    if (endpoint.protocol === "https:" && url.protocol !== "wss:") throw new ConnKitError("INVALID_DATA", messages);
    return Session.connect(url.href, ticket, { session: sessionId, role }, messages);
  }

  return {
    async host({ maxPlayers } = {}) {
      const room = await post(roomsPath(appId), maxPlayers === undefined ? {} : { maxPlayers });
      if (!isCreatedRoom(room)) throw new ConnKitError("INVALID_DATA", messages);
      const joinUrl = (path: string): string => {
        const url = new URL(path, globalThis.location?.href ?? endpoint);
        // Only pages this relay serves are also reachable at its LAN address.
        if (room.joinOrigin !== undefined && url.origin === endpoint.origin) {
          const { protocol, host } = new URL(room.joinOrigin);
          url.protocol = protocol;
          url.host = host;
        }
        url.searchParams.set("code", room.code);
        return url.href;
      };
      return new HostRoom<A>(await open(room, "host"), room.code, joinUrl, validate.input);
    },
    async join(input) {
      const code = normalizeCode(input);
      if (code === undefined) throw new ConnKitError("NOT_FOUND", messages);
      const seat = await post(joinsPath(appId), { code });
      if (!isAllocation(seat)) throw new ConnKitError("INVALID_DATA", messages);
      return new Participant<A>(await open(seat, "participant"), validate.output);
    },
  };
}
