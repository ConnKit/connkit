import {
  byteLength, dataBytes, isErrorCode, LIMITS, parseServerFrame,
  type ClientFrame, type Json, type Reply, type Role, type ServerFrame, type Target, type Welcome,
} from "@connkit/protocol";
import { RelayClock } from "./clock.ts";
import { ConnKitError, detailsOf, type ErrorCode, type ErrorDetails, type Messages } from "./errors.ts";
import type { Platform } from "./platform.ts";

/** `PAUSED` means that this side is connected and the recipient is not. Whatever is not `SENT` is dropped, never sent later. */
export type SendResult = "SENT" | "DISCONNECTED" | "PAUSED" | "BACKPRESSURE";
export type ConnectionState = "online" | "reconnecting" | "closed";
export type Ticket = { url: string; ticket: string };

export const TIMEOUT_MS = 10_000;
/** A lost network answers nothing, so while reconnecting it is better to start over soon. The rest suits slow networks. */
export const RETRY_TIMEOUT_MS = { first: 2_500, rest: 5_000 };
const RETRY_MS = { first: 250, most: 8_000 };
/** How long to wait after a number of failures in a row, so that many clients do not come back at once. */
export function retryDelay(platform: Platform, failures: number, cap = RETRY_MS.most): number {
  const most = Math.min(RETRY_MS.first * 2 ** failures, cap);
  return most / 2 + (platform.random() * most) / 2;
}
/** How long to go on trying to deliver a goodbye, and to wait for the answer to each. */
const FAREWELL_MS = { all: 60_000, answer: 5_000 };

/** Pings find dead connections, which browsers do not report, and are samples for the clock. */
const PING_MS = 2_000;
const SILENCE_MS = 4_000;
/** After waking up, when the connection is suspect. */
const SUSPECT_MS = 2_000;
const STARTUP_SAMPLES = 8;
const STARTUP_MS = 60;
/** A timer this late means that the page was frozen, or was too busy to read what had arrived. */
const FROZEN_MS = 1_000;

/** Unsent bytes at which `send` reports BACKPRESSURE instead of growing the browser's queue. */
const MAX_BUFFERED = 256 * 1024;
/** Codes that end an open connection's membership. Any other `error` there is about one message. */
const TERMINAL: ReadonlySet<ErrorCode> = new Set(["CLOSED", "EXPIRED", "KICKED", "REPLACED", "STALE_HOST", "INVALID_CREDENTIAL", "VERSION_UNSUPPORTED", "NOT_FOUND", "LIMIT_REACHED"]);

/** Whether a refusal says that trying again is over. An answer that makes no sense, as of a venue's login page, says nothing. */
export const isFinal = ({ code, retryable }: ConnKitError): boolean => retryable === false && code !== "INVALID_DATA";

type Unnumbered<F> = F extends unknown ? Omit<F, "v" | "requestId"> : never;
/** A frame that gets a reply, before it has a request ID. */
export type Request = Unnumbered<Extract<ClientFrame, { requestId: string }>>;
type Pending = { resolve: (reply: Reply) => void; reject: (error: ConnKitError) => void; cancel: () => void };
export type Handlers = {
  /** Before anything else, on the first task after the application got the room. */
  begin?: () => void;
  /** A `welcome` is passed on when it follows a reconnect. */
  frame: (frame: Exclude<ServerFrame, Reply | { op: "pong" }>) => void;
  state: (state: "online" | "reconnecting") => void;
  /** The end. Not called when this side asked for it. */
  close: (error: ConnKitError) => void;
};
export type SessionOptions = {
  platform: Platform;
  messages: Messages;
  expected: { session: string; role: Role };
  /** Exchanges the resume secret for a ticket. */
  renew: (resume: string, timeoutMs: number) => Promise<Ticket>;
  /** Called with each new secret, and with undefined once there is nothing to return to. */
  remember: (resume: string | undefined) => void;
};

/** One membership of a room, over as many sockets as it takes. */
export class Session {
  readonly clock: RelayClock;
  readonly #options: SessionOptions;
  readonly #platform: Platform;
  readonly #pending = new Map<string, Pending>();
  readonly #stopWaking: () => void;
  #welcome: Welcome | undefined;
  #state: ConnectionState = "reconnecting";
  /** Why there is no connection to make a request on. */
  #reason: [code: ErrorCode, details?: ErrorDetails | undefined] = ["DISCONNECTED"];
  #socket: WebSocket | undefined;
  #requests = 0;
  #reconnects = 0;
  #handlers: Handlers | undefined;
  #backlog: (() => void)[] | undefined = [];
  /** Requests waiting for the next connection, in the order in which they were made. */
  readonly #waiting = new Set<{ again: () => void; reject: (error: ConnKitError) => void }>();
  /** Requested by the application and not yet confirmed by the relay. `requestId` is that of the latest attempt. */
  #farewell: { op: "leave" | "close"; until: number; failures: number; requestId?: string } | undefined;
  #cancelFarewell = () => {};
  #cancelPing = () => {};
  #cancelWatch = () => {};
  #watching = false;
  /** Starts the next attempt now, whether the loop is waiting or stuck in one that the network has overtaken. */
  #hurry = () => {};
  /** Gives up on a socket that has not been welcomed. */
  #abort = () => {};
  /** Send times of pings whose answers still say something about the clock. */
  readonly #asked = new Set<number>();
  #drift: number;

  static async connect(ticket: Ticket, options: SessionOptions, timeoutMs = TIMEOUT_MS): Promise<Session> {
    const session = new Session(options);
    try {
      await session.#attempt(ticket, timeoutMs);
    } catch (error) {
      session.#stopWaking();
      throw error;
    }
    return session;
  }

  private constructor(options: SessionOptions) {
    this.#options = options;
    this.#platform = options.platform;
    this.#drift = this.#platform.wall() - this.#platform.now();
    this.clock = new RelayClock(this.#platform);
    this.#stopWaking = this.#platform.onWake((reason) => this.#wake(reason === "foreground"));
  }

  get welcome(): Welcome {
    return this.#welcome!;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  get reconnects(): number {
    return this.#reconnects;
  }

  get bufferedBytes(): number {
    return this.#socket?.bufferedAmount ?? 0;
  }

  /** Frames already received are delivered on the next task, after the caller had a chance to add listeners. */
  start(handlers: Handlers): void {
    this.#handlers = handlers;
    this.#backlog!.unshift(() => this.#handlers?.begin?.());
    this.#platform.after(0, () => {
      const backlog = this.#backlog!;
      for (let deliver; (deliver = backlog.shift()); ) deliver();
      this.#backlog = undefined;
    });
  }

  error(code: ErrorCode, options?: ErrorDetails): ConnKitError {
    return new ConnKitError(code, this.#options.messages, options);
  }

  /** Local result only. The relay or the network may still lose the message. */
  send(event: string, data: unknown, to?: Target, paused = false): SendResult {
    const size = dataBytes(data);
    if (event === "" || size === undefined) throw this.error("INVALID_DATA", { event });
    if (byteLength(event) > LIMITS.eventNameBytes || size > LIMITS.eventBytes) throw this.error("TOO_LARGE", { event });
    if (this.#state !== "online" || this.#socket?.readyState !== 1) return "DISCONNECTED";
    if (paused) return "PAUSED";
    if (this.#socket.bufferedAmount > MAX_BUFFERED) return "BACKPRESSURE";
    this.#transmit({ v: 1, op: "send", event, data: data as Json, ...(to === undefined ? {} : { to }) });
    return "SENT";
  }

  /** Resolves with the relay's answer, which may take `waitMs` longer than usual. Fails if the connection is lost first. */
  request(body: Request, waitMs = 0): Promise<Reply> {
    if (this.#state !== "online") return Promise.reject(this.error(...this.#reason));
    const requestId = `r${++this.#requests}`;
    const frame = { v: 1, requestId, ...body } as ClientFrame;
    // The relay cannot answer a frame beyond its limit. It would drop the connection, again with every attempt.
    const size = dataBytes(frame);
    if (size === undefined) return Promise.reject(this.error("INVALID_DATA"));
    if (size > (this.welcome.role === "host" ? LIMITS.hostFrameBytes : LIMITS.frameBytes)) return Promise.reject(this.error("TOO_LARGE"));
    return new Promise((resolve, reject) => {
      const cancel = this.#platform.after(waitMs + TIMEOUT_MS, () => this.#settle(requestId)?.reject(this.error("UNREACHABLE")));
      this.#pending.set(requestId, { resolve, reject, cancel });
      this.#transmit(frame);
    });
  }

  /**
   * The same for a request that is safe to repeat. Tries again whenever the connection is back, until the session ends.
   * That happens before the application hears of the connection, so an old request cannot undo what it does then.
   */
  insist(body: Request): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const again = () => void this.request(body).then(resolve, (error: ConnKitError) => {
        if (error.code === "DISCONNECTED" && this.#state === "reconnecting") this.#waiting.add({ again, reject });
        else reject(error);
      });
      again();
    });
  }

  /**
   * Ends the session from this side. Nothing is delivered afterwards. Goes on in the background until the relay has
   * confirmed it, or the relay would hold the seat, or the whole room, until its grace period is over.
   */
  end(op: "leave" | "close"): void {
    const before = this.#state;
    this.#stop("DISCONNECTED");
    this.#handlers = undefined;
    if (this.#backlog) this.#backlog.length = 0;
    if (before === "closed") return;
    this.#farewell = { op, until: this.#platform.now() + FAREWELL_MS.all, failures: 0 };
    if (before === "online") this.#sayGoodbye();
    else this.#hurry();
  }

  // One socket, from its ticket to its loss.

  #attempt({ url, ticket }: Ticket, timeoutMs: number): Promise<void> {
    const { expected } = this.#options;
    return new Promise((resolve, reject) => {
      const socket = this.#platform.socket(url);
      let welcomed = false;
      const detach = () => {
        cancel();
        socket.onopen = socket.onmessage = socket.onclose = null;
        socket.close();
      };
      const fail = (code: ErrorCode, details: ErrorDetails = {}) => {
        detach();
        this.#abort = () => {};
        reject(this.error(code, details));
      };
      this.#abort = () => fail("UNREACHABLE");
      const cancel = this.#platform.after(timeoutMs, () => fail("UNREACHABLE"));
      socket.onopen = () => socket.send(JSON.stringify({ v: 1, op: "hello", ticket } satisfies ClientFrame));
      socket.onmessage = ({ data }) => {
        let frame: ServerFrame | undefined;
        try {
          frame = parseServerFrame(String(data));
        } catch (error) {
          return welcomed ? this.#fail("INVALID_DATA") : fail("INVALID_DATA", { cause: error });
        }
        if (!frame) return;
        if (welcomed) return this.#receive(frame);
        if (frame.op === "error") return fail(frame.code, { retryable: frame.retryable });
        if (frame.op !== "welcome" || frame.session !== expected.session || frame.role !== expected.role) return fail("INVALID_DATA");
        welcomed = true;
        cancel();
        this.#abort = () => {};
        this.#bind(socket, frame);
        resolve();
      };
      socket.onclose = ({ reason }) => {
        const code = isErrorCode(reason) ? reason : undefined;
        if (!welcomed) return fail(code ?? "UNREACHABLE");
        if (code && TERMINAL.has(code)) return this.#fail(code);
        this.#lose();
      };
    });
  }

  #bind(socket: WebSocket, welcome: Welcome): void {
    const again = this.#welcome !== undefined;
    this.#socket = socket;
    this.#welcome = welcome;
    if (this.#farewell) return this.#sayGoodbye();
    // Before the first ping, which makes the relay forget the previous secret.
    this.#options.remember(welcome.resume);
    this.#state = "online";
    this.clock.begin(welcome.clockEpoch, welcome.at);
    this.#ping(STARTUP_SAMPLES - 1);
    if (!again) return;
    this.#reconnects++;
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const { again } of waiting) again();
    this.#deliver(() => this.#handlers?.frame(welcome));
    this.#deliver(() => this.#handlers?.state("online"));
  }

  /** Lets go of the socket, whatever state it is in. Nothing it still delivers is heard. */
  #unbind(): void {
    this.#cancelPing();
    this.#cancelWatch();
    this.#cancelFarewell();
    this.#asked.clear();
    const socket = this.#socket;
    this.#socket = undefined;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
  }

  /** The relay may stop before it has read this or stored it, so only its answer counts. */
  #sayGoodbye(): void {
    const farewell = this.#farewell!;
    if (this.#socket?.readyState !== 1) return this.#lose();
    farewell.requestId = `r${++this.#requests}`;
    this.#transmit({ v: 1, op: farewell.op, requestId: farewell.requestId });
    this.#cancelFarewell = this.#platform.after(FAREWELL_MS.answer, () => this.#lose());
  }

  /** The connection failed but the membership may not have. */
  #lose(): void {
    if (this.#farewell) {
      this.#unbind();
      return void this.#reconnect(this.#farewell.failures++);
    }
    if (this.#state !== "online") return;
    this.#unbind();
    this.#state = "reconnecting";
    this.#rejectAll("DISCONNECTED");
    this.#deliver(() => this.#handlers?.state("reconnecting"));
    void this.#reconnect();
  }

  async #reconnect(failures = 0): Promise<void> {
    let hurried = false;
    for (let attempt = failures; ; attempt++) {
      if (!hurried) await new Promise<void>((resolve) => {
        const cancel = this.#platform.after(retryDelay(this.#platform, attempt), resolve);
        this.#hurry = () => {
          cancel();
          resolve();
        };
      });
      hurried = false;
      const interrupted = new Promise<never>((_, reject) => {
        this.#hurry = () => {
          hurried = true;
          attempt = -1; // The network changed, so its history says nothing.
          this.#abort();
          reject(this.error("UNREACHABLE"));
        };
      });
      interrupted.catch(() => {});
      if (this.#farewell && this.#platform.now() >= this.#farewell.until) this.#farewell = undefined;
      if (this.#done) return;
      const timeoutMs = attempt === 0 ? RETRY_TIMEOUT_MS.first : RETRY_TIMEOUT_MS.rest;
      let ticket: Ticket;
      try {
        ticket = await Promise.race([this.#options.renew(this.welcome.resume, timeoutMs), interrupted]);
      } catch (error) {
        const refusal = error as ConnKitError;
        if (isFinal(refusal)) return this.#fail(refusal.code, detailsOf(refusal));
        continue;
      }
      if (this.#done) return;
      try {
        await this.#attempt(ticket, timeoutMs);
        this.#hurry = () => {};
        return;
      } catch (error) {
        const refusal = error as ConnKitError;
        // A ticket can expire on a slow network or be overtaken by a newer one. Only the secret decides.
        if (isFinal(refusal) && refusal.code !== "INVALID_CREDENTIAL") return this.#fail(refusal.code, detailsOf(refusal));
      }
    }
  }

  get #done(): boolean {
    return this.#state === "closed" && this.#farewell === undefined;
  }

  /** The membership is over. */
  #fail(code: ErrorCode, details?: ErrorDetails): void {
    this.#farewell = undefined;
    if (this.#state === "closed") return this.#unbind();
    this.#stop(code, details);
    this.#unbind();
    this.#deliver(() => {
      const handlers = this.#handlers;
      this.#handlers = undefined;
      handlers?.close(this.error(code, details));
    });
  }

  #stop(code: ErrorCode, details?: ErrorDetails): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#reason = [code, details];
    this.#cancelPing();
    this.#cancelWatch();
    this.#stopWaking();
    this.clock.stop();
    this.#rejectAll(code, details);
    for (const { reject } of this.#waiting) reject(this.error(code, details));
    this.#waiting.clear();
    this.#options.remember(undefined);
  }

  // Liveness and clock samples.

  /** Pings now, `quick` more times in short succession, then at the normal pace. */
  #ping(quick: number, silenceMs = SILENCE_MS): void {
    this.#cancelPing();
    if (this.#slept()) quick = STARTUP_SAMPLES - 1;
    const t1 = this.#platform.now();
    this.#asked.add(t1);
    this.#transmit({ v: 1, op: "ping", t1 });
    this.#watch(silenceMs);
    const wait = quick > 0 ? STARTUP_MS : PING_MS * (0.9 + this.#platform.random() * 0.2);
    this.#cancelPing = this.#platform.after(wait, () => this.#ping(quick - 1));
  }

  /** Whether the local clock stood still while the device slept. (Or someone set the time, which costs only a resync.) */
  #slept(): boolean {
    const drift = this.#platform.wall() - this.#platform.now();
    if (Math.abs(drift - this.#drift) <= FROZEN_MS) return false;
    this.#drift = drift;
    this.#distrustClock();
    return true;
  }

  #distrustClock(): void {
    this.#asked.clear(); // Answers to earlier pings span the sleep.
    this.clock.distrust();
  }

  #watch(silenceMs: number): void {
    if (this.#watching) return;
    this.#watching = true;
    const due = this.#platform.now() + silenceMs;
    const cancel = this.#platform.after(silenceMs, () => {
      this.#watching = false;
      // Answers may be waiting behind this timer. Ask again before giving up.
      if (this.#platform.now() - due > FROZEN_MS) this.#ping(0, SUSPECT_MS);
      else this.#lose();
    });
    this.#cancelWatch = () => {
      this.#watching = false;
      cancel();
    };
  }

  #wake(foreground: boolean): void {
    if (foreground) this.#distrustClock();
    if (this.#state !== "online") return this.#hurry();
    this.#cancelWatch();
    this.#ping(STARTUP_SAMPLES - 1, SUSPECT_MS);
  }

  // Frames.

  #transmit(frame: ClientFrame): void {
    this.#socket?.send(JSON.stringify(frame));
  }

  #settle(requestId: string): Pending | undefined {
    const pending = this.#pending.get(requestId);
    pending?.cancel();
    this.#pending.delete(requestId);
    return pending;
  }

  #rejectAll(code: ErrorCode, details?: ErrorDetails): void {
    for (const requestId of [...this.#pending.keys()]) this.#settle(requestId)!.reject(this.error(code, details));
  }

  #receive(frame: ServerFrame): void {
    if (this.#farewell) {
      if (!("requestId" in frame) || frame.requestId !== this.#farewell.requestId) return;
      if (frame.op === "error" && frame.retryable) return this.#lose();
      this.#farewell = undefined;
      return this.#unbind();
    }
    if (this.#state !== "online") return;
    this.#cancelWatch();
    const isHost = this.welcome.role === "host";
    switch (frame.op) {
      case "pong":
        if (this.#slept()) return this.#ping(STARTUP_SAMPLES - 1);
        if (this.#asked.delete(frame.t1)) this.clock.sample({ ...frame, t4: this.#platform.now() });
        return;
      case "ack":
      case "marked":
      case "timing":
      case "snapshot":
      case "credential":
      case "collection":
      case "collections":
      case "page":
      case "receipt":
        // In line with other frames: a marker promises that the application has seen every input before it.
        return this.#deliver(() => this.#settle(frame.requestId)?.resolve(frame));
      case "error": {
        const pending = frame.requestId === undefined ? undefined : this.#settle(frame.requestId);
        if (pending) return pending.reject(this.error(frame.code, { retryable: frame.retryable }));
        if (frame.requestId !== undefined) return; // The answer to a request that was given up.
        if (TERMINAL.has(frame.code) && frame.code !== "NOT_FOUND") return this.#fail(frame.code);
        break;
      }
      case "message":
        if ((frame.seq !== undefined) !== isHost) return this.#fail("INVALID_DATA");
        break;
      case "presence":
        if (!isHost) return this.#fail("INVALID_DATA");
        break;
      case "hostStatus":
      case "state":
      case "collection.opened":
      case "collection.revoked":
        if (isHost) return this.#fail("INVALID_DATA");
        break;
      case "welcome":
        return;
    }
    this.#deliver(() => this.#handlers?.frame(frame));
  }

  #deliver(call: () => void): void {
    if (this.#backlog) this.#backlog.push(call);
    else call();
  }
}
