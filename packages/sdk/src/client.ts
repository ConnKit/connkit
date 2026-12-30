import {
  APP_ID, isAllocation, isCreatedRoom, isErrorCode, isObject, joinsPath, normalizeCode, parseJson, resumePath, roomsPath,
  type Allocation, type Role,
} from "@connkit/protocol";
import { ConnKitError, type Messages } from "./errors.ts";
import { HostRoom, Participant, type AppEvents, type Validators } from "./rooms.ts";
import { browser, type Platform, type SessionStore } from "./platform.ts";
import { Session, TIMEOUT_MS, type Ticket } from "./session.ts";

export type ClientOptions<A extends AppEvents> = {
  /** Lowercase letters, digits and hyphens. Rooms of different apps never mix, even with equal codes. */
  appId: string;
  /** Origin of the relay. Defaults to the origin that served the page. */
  endpoint?: string;
  /** Checks incoming data at runtime. An event without a validator is trusted to have its declared type. */
  validate?: Validators<A>;
  /** Replacement error text, for translation. */
  messages?: Messages;
  /** Where to keep what `resume` needs. Defaults to the tab's `sessionStorage`. Null keeps nothing. */
  store?: SessionStore | null;
};

export type Client<A extends AppEvents> = {
  /** Creates a room and resolves once players can join it. */
  host(options?: { maxPlayers?: number }): Promise<HostRoom<A>>;
  join(code: string): Promise<Participant<A>>;
  /**
   * Returns to the room this tab was in before it was reloaded or discarded, as the same participant. Undefined if
   * there is none, or it is over, or it is not the room with this code. Pass the code of a link the page was opened
   * with, so that it leads there. Rejects if the relay cannot be reached, after which trying again makes sense.
   */
  resume(code?: string): Promise<Participant<A> | undefined>;
  /** The same for a host. Players are kept, but what the page itself knew is gone unless it saved that. */
  resumeHost(): Promise<HostRoom<A> | undefined>;
};

type Remembered = { session: string; resume: string; code: string; joinOrigin?: string };
const isRemembered = (x: unknown): x is Remembered => isObject(x) && [x.session, x.resume, x.code].every((field) => typeof field === "string");

export function createClient<A extends AppEvents>(options: ClientOptions<A>): Client<A> {
  return createClientOn(browser, options);
}

/** For tests, which bring their own platform. */
export function createClientOn<A extends AppEvents>(platform: Platform, options: ClientOptions<A>): Client<A> {
  const { appId, validate = {}, messages = {} } = options;
  if (!APP_ID.test(appId)) throw new TypeError(`Invalid appId: ${JSON.stringify(appId)}`);
  const origin = options.endpoint ?? globalThis.location?.origin;
  if (!origin || !/^https?:/.test(origin)) throw new TypeError("Set endpoint to the relay's http or https origin");
  const endpoint = new URL(origin);

  const store = options.store === undefined ? platform.store : (options.store ?? undefined);
  const slot = (role: Role) => `connkit:${endpoint.origin}:${appId}:${role}`;

  function recall(role: Role): Remembered | undefined {
    try {
      const saved = parseJson(store?.getItem(slot(role)) ?? "");
      return isRemembered(saved) ? saved : undefined;
    } catch {
      return undefined;
    }
  }

  function remember(role: Role, entry: Omit<Remembered, "resume">, resume: string | undefined): void {
    try {
      if (resume !== undefined) store?.setItem(slot(role), JSON.stringify({ ...entry, resume }));
      // The tab may have entered another room since.
      else if (recall(role)?.session === entry.session) store?.removeItem(slot(role));
    } catch {
      // Full or blocked. Only `resume` after a reload is lost.
    }
  }

  async function post(path: string, body: object, timeoutMs = TIMEOUT_MS): Promise<unknown> {
    let response: { ok: boolean; text: string };
    try {
      response = await platform.post(new URL(path, endpoint), JSON.stringify(body), timeoutMs);
    } catch (cause) {
      throw new ConnKitError("UNREACHABLE", messages, { cause });
    }
    const result = parseJson(response.text);
    if (response.ok) return result;
    const code = isObject(result) ? result.code : undefined;
    // Without a ConnKit code, something other than a relay answered.
    throw new ConnKitError(isErrorCode(code) ? code : "UNREACHABLE", messages);
  }

  function ticketFrom({ relayUrl, ticket }: Allocation): Ticket {
    const url = new URL(relayUrl, endpoint);
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol === "https:") url.protocol = "wss:";
    // Never send a ticket in the clear when the endpoint was encrypted.
    if (endpoint.protocol === "https:" && url.protocol !== "wss:") throw new ConnKitError("INVALID_DATA", messages);
    return { url: url.href, ticket };
  }

  async function renew(session: string, credential: string, timeoutMs?: number): Promise<Ticket> {
    const seat = await post(resumePath(session), { credential }, timeoutMs);
    if (!isAllocation(seat) || seat.sessionId !== session) throw new ConnKitError("INVALID_DATA", messages);
    return ticketFrom(seat);
  }

  function open(ticket: Ticket, role: Role, entry: Omit<Remembered, "resume">): Promise<Session> {
    return Session.connect(ticket, {
      platform, messages, expected: { session: entry.session, role },
      renew: (resume, timeoutMs) => renew(entry.session, resume, timeoutMs),
      remember: (resume) => remember(role, entry, resume),
    });
  }

  async function reopen(role: Role): Promise<{ session: Session; entry: Omit<Remembered, "resume"> } | undefined> {
    const saved = recall(role);
    if (!saved) return undefined;
    const { resume, ...entry } = saved;
    try {
      return { session: await open(await renew(entry.session, resume), role, entry), entry };
    } catch (error) {
      if (!["EXPIRED", "INVALID_CREDENTIAL", "CLOSED"].includes((error as ConnKitError).code)) throw error;
      remember(role, entry, undefined);
      return undefined;
    }
  }

  function hostRoom(session: Session, code: string, joinOrigin: string | undefined): HostRoom<A> {
    const joinUrl = (path: string): string => {
      const url = new URL(path, globalThis.location?.href ?? endpoint);
      // Only pages this relay serves are also reachable at its LAN address.
      if (joinOrigin !== undefined && url.origin === endpoint.origin) {
        const { protocol, host } = new URL(joinOrigin);
        url.protocol = protocol;
        url.host = host;
      }
      url.searchParams.set("code", code);
      return url.href;
    };
    return new HostRoom<A>(session, code, joinUrl, validate.input);
  }

  return {
    async host({ maxPlayers } = {}) {
      const room = await post(roomsPath(appId), maxPlayers === undefined ? {} : { maxPlayers });
      if (!isCreatedRoom(room)) throw new ConnKitError("INVALID_DATA", messages);
      const { sessionId, code, joinOrigin } = room;
      const entry = { session: sessionId, code, ...(joinOrigin === undefined ? {} : { joinOrigin }) };
      return hostRoom(await open(ticketFrom(room), "host", entry), code, joinOrigin);
    },
    async join(input) {
      const code = normalizeCode(input);
      if (code === undefined) throw new ConnKitError("NOT_FOUND", messages);
      const seat = await post(joinsPath(appId), { code });
      if (!isAllocation(seat)) throw new ConnKitError("INVALID_DATA", messages);
      return new Participant<A>(await open(ticketFrom(seat), "participant", { session: seat.sessionId, code }), validate.output);
    },
    async resume(code) {
      if (code !== undefined && recall("participant")?.code !== normalizeCode(code)) return undefined;
      const found = await reopen("participant");
      return found && new Participant<A>(found.session, validate.output);
    },
    async resumeHost() {
      const found = await reopen("host");
      return found && hostRoom(found.session, found.entry.code, found.entry.joinOrigin);
    },
  };
}
