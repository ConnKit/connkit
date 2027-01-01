import {
  adoptionsPath, APP_ID, isAllocation, isCreatedRoom, isObject, joinsPath, normalizeCode, parseJson, parseRefusal, resumePath, roomsPath,
  type Allocation, type JoinedRoom, type Role,
} from "@connkit/protocol";
import { ConnKitError, type Messages } from "./errors.ts";
import { HostRoom, Participant, type AppEvents, type CheckpointOptions, type Validators } from "./rooms.ts";
import { nonce } from "./nonce.ts";
import { browser, type Platform, type SessionStore } from "./platform.ts";
import { isFinal, retryDelay, RETRY_TIMEOUT_MS, Session, TIMEOUT_MS, type Ticket } from "./session.ts";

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
  /**
   * Enters a room as a new participant. Keeps trying for up to 30 s while the relay cannot be reached or says that a
   * later attempt can work, for instance because it restarts or the host is away. Then rejects with the last reason.
   * Rejects at once if waiting does not help, as with a wrong code or, with FULL, a full room. Rejects with CLOSED if the
   * room was there and has ended meanwhile. Never takes two seats.
   */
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
/** For `join` as a whole. Long enough for a relay to restart, or for another one to take over its rooms. */
const JOIN_MS = 30_000;
const JOIN_RETRY_CAP_MS = 3_000;
/** The last attempt gets at least this much of it. */
const LAST_ATTEMPT_MS = 2_500;

/** A seat that we asked for. `keyed`: the relay knows it by `key`, so that asking again is safe even if we got in. `found`: a room had the code. */
type Seat = { readonly key: string; session?: string; keyed?: boolean; found?: boolean };
type Remembered = { session: string; resume: string; code: string; joinOrigin?: string };
/** There is nothing to return to with this secret. */
const isOver = (error: unknown): boolean => {
  const { code, retryable } = error as ConnKitError;
  return !retryable && (code === "EXPIRED" || code === "INVALID_CREDENTIAL" || code === "CLOSED");
};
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
    if (response.ok) return parseJson(response.text);
    const refusal = parseRefusal(response.text);
    if (!refusal) throw new ConnKitError("UNREACHABLE", messages);
    const { code, retryable, unknown } = refusal;
    throw new ConnKitError(code, messages, { retryable, ...(unknown === undefined ? {} : { cause: new Error(`The relay answered ${unknown}`) }) });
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

  function open(ticket: Ticket, role: Role, entry: Omit<Remembered, "resume">, timeoutMs?: number): Promise<Session> {
    return Session.connect(ticket, {
      platform, messages, expected: { session: entry.session, role },
      renew: (resume, timeoutMs) => renew(entry.session, resume, timeoutMs),
      remember: keeper(role, entry),
    }, timeoutMs);
  }

  /** Joins that failed, by code. The host may see one of them, so joining again asks for the same seat. */
  const unsettled = new Map<string, Seat>();

  const pause = (ms: number) => new Promise<void>((resolve) => void platform.after(ms, resolve));

  async function enter(code: string): Promise<Participant<A>> {
    const seat = unsettled.get(code) ?? { key: nonce(32) };
    unsettled.delete(code); // Joining twice at the same time means two participants.
    const until = platform.now() + JOIN_MS;
    for (let failures = 0; ; failures++) {
      const timeoutMs = () => Math.max(0, Math.min(failures ? RETRY_TIMEOUT_MS.rest : TIMEOUT_MS, until - platform.now()));
      let dialling = false;
      try {
        const ticket = await ticketFor(seat, code, timeoutMs);
        dialling = true;
        return new Participant<A>(await open(ticket, "participant", { session: seat.session!, code }, timeoutMs()), validate);
      } catch (cause) {
        let error = cause as ConnKitError;
        // A ticket proves it too. Nothing else does: even FULL can be about sockets, from a relay before M5.
        if (error.code === "HOST_AWAY") seat.found = true;
        // The code was right, so the room must have ended since. The person should not look for a typing error.
        if (seat.found && error.code === "NOT_FOUND" && isFinal(error)) error = new ConnKitError("CLOSED", messages, { cause });
        // A restart or a delay makes a ticket useless, which says nothing about the seat.
        const stale = dialling && error.code === "INVALID_CREDENTIAL";
        // Once we may be in, something that is not a relay, such as a login page, is only in the way.
        const passing = error.retryable || stale || (seat.keyed === true && !dialling && !isFinal(error));
        // The host may see us already, and an older relay would take another attempt for somebody else.
        const safe = !dialling || stale || seat.keyed;
        // A seat may become free much later or never, so the person should hear of it now. A relay that only lacks a socket
        // says BUSY, or closes the socket with FULL. One from before M5 says FULL for both.
        const full = !dialling && error.code === "FULL";
        const left = until - platform.now() - LAST_ATTEMPT_MS;
        if (!passing || !safe || full || left <= 0) {
          unsettled.set(code, seat);
          throw error;
        }
        await pause(Math.min(retryDelay(platform, failures, JOIN_RETRY_CAP_MS), left));
      }
    }
  }

  async function ticketFor(seat: Seat, code: string, timeoutMs: () => number): Promise<Ticket> {
    // By session first, since a code can pass to another room, and a relay that does not know the key may have the room by now.
    if (seat.keyed) try {
      return await renew(seat.session!, seat.key, timeoutMs());
    } catch (error) {
      if (!isOver(error)) throw error;
      seat.keyed = false; // We were never let in, or are not in any more.
    }
    const answer = await post(joinsPath(appId), { code, key: seat.key }, timeoutMs());
    if (!isAllocation(answer)) throw new ConnKitError("INVALID_DATA", messages);
    seat.session = answer.sessionId;
    seat.found = true;
    seat.keyed = (answer as JoinedRoom).keyed === true;
    return ticketFrom(answer);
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
      } catch (cause) {
        const error = cause as ConnKitError;
        // The claim may have succeeded without us hearing of it. The same one then finds the seat it won.
        // INTERNAL includes reasons that this version does not know. The others are for the person to decide on.
        const passing = error.retryable && (error.code === "UNREACHABLE" || error.code === "INTERNAL");
        if (attempt < REOPEN_ATTEMPTS && (passing || (ticketed && error.code === "INVALID_CREDENTIAL"))) {
          await pause(retryDelay(platform, attempt - 1));
          continue;
        }
        if (!isFinal(error) && entry) keeper("host", entry)(claim); // It is the first secret of a new host, so `resumeHost` finds the room too.
        throw error;
      }
    }
  }

  async function reopen(role: Role): Promise<{ session: Session; entry: Omit<Remembered, "resume"> } | undefined> {
    const saved = recall(role);
    if (!saved) return undefined;
    const { resume, ...entry } = saved;
    for (let attempt = 1; ; attempt++) {
      let ticket: Ticket;
      try {
        ticket = await renew(entry.session, resume);
      } catch (error) {
        if (isFinal(error as ConnKitError)) keeper(role, entry, resume)(undefined);
        if (isOver(error)) return undefined;
        throw error; // Quietly starting a new room after STALE_HOST would leave two hosts who both think they run the event.
      }
      try {
        return { session: await open(ticket, role, entry), entry };
      } catch (error) {
        // A ticket can expire or be overtaken, for instance by the last frame of the page before. Only the secret decides.
        if ((error as ConnKitError).code === "INVALID_CREDENTIAL" && attempt < REOPEN_ATTEMPTS) continue;
        throw isOver(error) ? new ConnKitError("UNREACHABLE", messages, { cause: error }) : error;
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
      return enter(code);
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
        if (isFinal(error as ConnKitError)) claims.delete(purpose);
        throw error;
      }
    },
  };
}
