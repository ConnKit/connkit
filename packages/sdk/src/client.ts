import {
  adoptionsPath, APP_ID, isAllocation, isCreatedRoom, isErrorCode, isObject, joinsPath, normalizeCode, parseJson, resumePath, roomsPath,
  type Allocation, type Role,
} from "@connkit/protocol";
import { ConnKitError, type Messages } from "./errors.ts";
import { HostRoom, Participant, type AppEvents, type CheckpointOptions, type Validators } from "./rooms.ts";
import { nonce } from "./nonce.ts";
import { browser, type Platform, type SessionStore } from "./platform.ts";
import { Session, TIMEOUT_MS, type Ticket } from "./session.ts";

export type ClientOptions<A extends AppEvents> = {
  /** Lowercase letters, digits and hyphens. Rooms of different apps never mix, even with equal codes. */
  appId: string;
  /** Origin of the relay. Defaults to the origin that served the page. */
  endpoint?: string;
  /** Checks incoming data at runtime. An event without a validator is trusted to have its declared type. */
  validate?: Validators<A>;
  /** How this version of the host page saves its state. */
  checkpoint?: CheckpointOptions<A>;
  /** Replacement error text, for translation. */
  messages?: Messages;
  /** Where to keep what `resume` needs. Defaults to the tab's `sessionStorage`. Null keeps nothing. */
  store?: SessionStore | null;
};

export type HostOptions = {
  maxPlayers?: number;
  /** 4 to 16 letters and digits, instead of a random code. Rejects with CODE_TAKEN while another room uses it. */
  code?: string;
  /**
   * An access key of a managed application, for reserved codes and applications that require one. A secret: let the
   * person who hosts enter it, and never put it into a page that others can load.
   */
  accessKey?: string;
};

export type Client<A extends AppEvents> = {
  /** Creates a room and resolves once players can join it. */
  host(options?: HostOptions): Promise<HostRoom<A>>;
  join(code: string): Promise<Participant<A>>;
  /**
   * Returns to the room this tab was in before it was reloaded or discarded, as the same participant. Undefined if
   * there is none, or it is over, or it is not the room with this code. Pass the code of a link the page was opened
   * with, so that it leads there. Rejects if the relay cannot be reached, after which trying again makes sense.
   */
  resume(code?: string): Promise<Participant<A> | undefined>;
  /**
   * The same for a host. Players are kept and wait. What the page itself knew is gone unless it saved a checkpoint, so
   * the room is `restoring` until it calls `ready`. Rejects with STALE_HOST if another device has taken over.
   */
  resumeHost(): Promise<HostRoom<A> | undefined>;
  /**
   * Makes this device the host of a running room, with a code from `recoveryCode` or `transfer`. The room is `restoring`
   * until this page calls `ready`. Rejects with HOST_ACTIVE, which is worth retrying, while a recovery code finds the
   * current host still connected. The relay needs up to 30 s to notice that a device is gone.
   */
  adopt(code: string, credential: string): Promise<HostRoom<A>>;
};

const REOPEN_ATTEMPTS = 3;

type Remembered = { session: string; resume: string; code: string; joinOrigin?: string };
const isRemembered = (x: unknown): x is Remembered => isObject(x) && [x.session, x.resume, x.code].every((field) => typeof field === "string");

export function createClient<A extends AppEvents>(options: ClientOptions<A>): Client<A> {
  return createClientOn(browser, options);
}

/** For tests, which bring their own platform. */
export function createClientOn<A extends AppEvents>(platform: Platform, options: ClientOptions<A>): Client<A> {
  const { appId, validate = {}, messages = {}, checkpoint } = options;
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

  /** Keeps one membership's secret up to date. The newest membership of a tab has the place, whatever older ones do. */
  function keeper(role: Role, entry: Omit<Remembered, "resume">, last?: string): (resume: string | undefined) => void {
    let entered = false;
    return (resume) => {
      try {
        const mine = recall(role)?.resume === last;
        if (resume === undefined) {
          if (mine) store?.removeItem(slot(role));
        } else if (mine || !entered) store?.setItem(slot(role), JSON.stringify({ ...entry, resume }));
      } catch {
        // Full or blocked. Only `resume` after a reload is lost.
      }
      entered = true;
      last = resume;
    };
  }

  async function post(path: string, body: object, timeoutMs = TIMEOUT_MS, authorization?: string): Promise<unknown> {
    let response: { ok: boolean; text: string };
    try {
      response = await platform.post(new URL(path, endpoint), JSON.stringify(body), timeoutMs, authorization);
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
      remember: keeper(role, entry),
    });
  }

  /** Claims of adoptions that did not come to an end. One of them may have won, and only the same one can find out. */
  const claims = new Map<string, string>();

  /** Asks for the seat of the host with a secret of our own, so that a lost answer does not lose the seat. */
  async function claimed(claim: string, ask: () => Promise<unknown>): Promise<HostRoom<A>> {
    let entry: Omit<Remembered, "resume"> | undefined;
    for (let attempt = 1; ; attempt++) {
      let ticketed = false;
      try {
        const room = await ask();
        if (!isCreatedRoom(room)) throw new ConnKitError("INVALID_DATA", messages);
        const { sessionId, code, joinOrigin } = room;
        entry = { session: sessionId, code, ...(joinOrigin === undefined ? {} : { joinOrigin }) };
        ticketed = true;
        return hostRoom(await open(ticketFrom(room), "host", entry), code, joinOrigin);
      } catch (error) {
        const reason = (error as ConnKitError).code;
        // The claim may have succeeded without us hearing of it. The same one then finds the seat it won.
        if (attempt < REOPEN_ATTEMPTS && (reason === "UNREACHABLE" || (ticketed && reason === "INVALID_CREDENTIAL"))) continue;
        if (reason === "UNREACHABLE" && entry) keeper("host", entry)(claim); // It is the first secret of a new host, so `resumeHost` finds the room too.
        throw error;
      }
    }
  }

  async function reopen(role: Role): Promise<{ session: Session; entry: Omit<Remembered, "resume"> } | undefined> {
    const saved = recall(role);
    if (!saved) return undefined;
    const { resume, ...entry } = saved;
    const over = (error: unknown) => ["EXPIRED", "INVALID_CREDENTIAL", "CLOSED"].includes((error as ConnKitError).code);
    for (let attempt = 1; ; attempt++) {
      let ticket: Ticket;
      try {
        ticket = await renew(entry.session, resume);
      } catch (error) {
        const taken = (error as ConnKitError).code === "STALE_HOST";
        if (!taken && !over(error)) throw error;
        keeper(role, entry, resume)(undefined);
        if (taken) throw error; // Quietly starting a new room would leave two hosts who both think they run the event.
        return undefined;
      }
      try {
        return { session: await open(ticket, role, entry), entry };
      } catch (error) {
        // A ticket can expire or be overtaken, for instance by the last frame of the page before. Only the secret decides.
        if ((error as ConnKitError).code === "INVALID_CREDENTIAL" && attempt < REOPEN_ATTEMPTS) continue;
        throw over(error) ? new ConnKitError("UNREACHABLE", messages, { cause: error }) : error;
      }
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
    return new HostRoom<A>(session, code, joinUrl, validate.input, checkpoint);
  }

  return {
    async host({ maxPlayers, code, accessKey } = {}) {
      const key = nonce(32);
      const room = await claimed(key, () => post(roomsPath(appId), {
        key, ...(maxPlayers === undefined ? {} : { maxPlayers }), ...(code === undefined ? {} : { code }),
      }, TIMEOUT_MS, accessKey === undefined ? undefined : `Bearer ${accessKey}`));
      // The first welcome was lost, and the relay takes this for a host who came back. There is nothing to restore yet.
      if (room.status === "restoring") await room.ready({ restart: true });
      return room;
    },
    async join(input) {
      const code = normalizeCode(input);
      if (code === undefined) throw new ConnKitError("NOT_FOUND", messages);
      const seat = await post(joinsPath(appId), { code });
      if (!isAllocation(seat)) throw new ConnKitError("INVALID_DATA", messages);
      return new Participant<A>(await open(ticketFrom(seat), "participant", { session: seat.sessionId, code }), validate);
    },
    async resume(code) {
      if (code !== undefined && recall("participant")?.code !== normalizeCode(code)) return undefined;
      const found = await reopen("participant");
      return found && new Participant<A>(found.session, validate);
    },
    async resumeHost() {
      const found = await reopen("host");
      return found && hostRoom(found.session, found.entry.code, found.entry.joinOrigin);
    },
    async adopt(input, credential) {
      const code = normalizeCode(input);
      if (code === undefined) throw new ConnKitError("NOT_FOUND", messages);
      const purpose = `${code} ${credential}`;
      const claim = claims.get(purpose) ?? nonce(32);
      claims.set(purpose, claim);
      try {
        const room = await claimed(claim, () => post(adoptionsPath(appId), { code, credential, claim }));
        claims.delete(purpose);
        return room;
      } catch (error) {
        if ((error as ConnKitError).code !== "UNREACHABLE") claims.delete(purpose);
        throw error;
      }
    },
  };
}
