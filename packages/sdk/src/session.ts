import {
  byteLength, dataBytes, isErrorCode, LIMITS, parseServerFrame,
  type ClientFrame, type ErrorCode as RelayCode, type Json, type Role, type ServerFrame, type Target, type Welcome,
} from "@connkit/protocol";
import { ConnKitError, type ErrorCode, type Messages } from "./errors.ts";

export type SendResult = "SENT" | "DISCONNECTED" | "BACKPRESSURE";

export const TIMEOUT_MS = 10_000;
/** Unsent bytes at which `send` reports BACKPRESSURE instead of growing the browser's queue. */
const MAX_BUFFERED = 256 * 1024;
/** The relay closes the socket right after these, so they are reported through `onClose` alone. */
const TERMINAL: ReadonlySet<RelayCode> = new Set(["CLOSED", "EXPIRED", "KICKED", "INVALID_CREDENTIAL"]);

type Pending = { resolve: () => void; reject: (error: ConnKitError) => void; timer: ReturnType<typeof setTimeout> };
export type Handlers = {
  frame: (frame: Exclude<ServerFrame, { op: "welcome" | "ack" }>) => void;
  /** Not called when this side asked to close. */
  close: (error: ConnKitError) => void;
};

/** One authenticated socket: handshake, request correlation and closing. */
export class Session {
  readonly welcome: Welcome;
  readonly #socket: WebSocket;
  readonly #messages: Messages;
  readonly #pending = new Map<string, Pending>();
  #requests = 0;
  #handlers: Handlers | undefined;
  #backlog: (() => void)[] | undefined = [];
  #open = true;
  #terminal: RelayCode | undefined;

  static connect(url: string, ticket: string, expected: { session: string; role: Role }, messages: Messages): Promise<Session> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      let session: Session | undefined;
      const fail = (code: ErrorCode, cause?: unknown) => {
        clearTimeout(timer);
        socket.close();
        reject(new ConnKitError(code, messages, { cause }));
      };
      const timer = setTimeout(() => fail("UNREACHABLE"), TIMEOUT_MS);
      socket.onopen = () => socket.send(JSON.stringify({ v: 1, op: "hello", ticket } satisfies ClientFrame));
      socket.onmessage = ({ data }) => {
        let frame: ServerFrame | undefined;
        try {
          frame = parseServerFrame(String(data));
        } catch (error) {
          if (session) return session.#lost("INVALID_DATA");
          return fail("INVALID_DATA", error);
        }
        if (!frame) return;
        if (session) return session.#receive(frame);
        if (frame.op === "error") return fail(frame.code);
        if (frame.op !== "welcome" || frame.session !== expected.session || frame.role !== expected.role) return fail("INVALID_DATA");
        clearTimeout(timer);
        session = new Session(socket, frame, messages);
        resolve(session);
      };
      socket.onclose = ({ reason }) => {
        const code = isErrorCode(reason) ? reason : undefined;
        if (session) session.#lost(code ?? session.#terminal ?? "DISCONNECTED");
        else fail(code ?? "UNREACHABLE");
      };
    });
  }

  private constructor(socket: WebSocket, welcome: Welcome, messages: Messages) {
    this.#socket = socket;
    this.welcome = welcome;
    this.#messages = messages;
  }

  get open(): boolean {
    return this.#open;
  }

  /** Frames already received are delivered on the next task, after the caller had a chance to add listeners. */
  start(handlers: Handlers): void {
    this.#handlers = handlers;
    setTimeout(() => {
      const backlog = this.#backlog!;
      for (let deliver; (deliver = backlog.shift()); ) deliver();
      this.#backlog = undefined;
    });
  }

  error(code: ErrorCode, event?: string): ConnKitError {
    return new ConnKitError(code, this.#messages, event === undefined ? {} : { event });
  }

  /** Local result only. The relay or the network may still lose the message. */
  send(event: string, data: unknown, to?: Target): SendResult {
    const size = dataBytes(data);
    if (event === "" || size === undefined) throw this.error("INVALID_DATA", event);
    if (byteLength(event) > LIMITS.eventNameBytes || size > LIMITS.eventBytes) throw this.error("TOO_LARGE", event);
    if (!this.#open || this.#socket.readyState !== WebSocket.OPEN) return "DISCONNECTED";
    if (this.#socket.bufferedAmount > MAX_BUFFERED) return "BACKPRESSURE";
    this.#transmit({ v: 1, op: "send", event, data: data as Json, ...(to === undefined ? {} : { to }) });
    return "SENT";
  }

  /** Resolves when the relay acknowledges it. */
  request(body: { op: "kick"; member: string }): Promise<void> {
    if (!this.#open) return Promise.reject(this.error("DISCONNECTED"));
    const requestId = `r${++this.#requests}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#settle(requestId)?.reject(this.error("UNREACHABLE")), TIMEOUT_MS);
      this.#pending.set(requestId, { resolve, reject, timer });
      this.#transmit({ v: 1, requestId, ...body });
    });
  }

  /** Ends the session from this side. Nothing is delivered afterwards. */
  end(op: "leave" | "close"): void {
    if (!this.#open) return this.#shut("DISCONNECTED"); // Drops whatever was still waiting to be delivered.
    this.#transmit({ v: 1, op, requestId: `r${++this.#requests}` });
    this.#shut("DISCONNECTED");
    // The browser sends what is queued before it closes.
    this.#socket.close(1000);
  }

  #transmit(frame: ClientFrame): void {
    this.#socket.send(JSON.stringify(frame));
  }

  #settle(requestId: string): Pending | undefined {
    const pending = this.#pending.get(requestId);
    if (pending) {
      clearTimeout(pending.timer);
      this.#pending.delete(requestId);
    }
    return pending;
  }

  #receive(frame: ServerFrame): void {
    if (!this.#open || frame.op === "welcome") return;
    if (frame.op === "ack") return void this.#settle(frame.requestId)?.resolve();
    if (frame.op === "error") {
      const pending = frame.requestId === undefined ? undefined : this.#settle(frame.requestId);
      if (pending) return pending.reject(this.error(frame.code));
      if (TERMINAL.has(frame.code)) return void (this.#terminal = frame.code);
    }
    const isHost = this.welcome.role === "host";
    if ((frame.op === "message" && (frame.seq !== undefined) !== isHost) || (frame.op === "presence" && !isHost)) {
      return this.#lost("INVALID_DATA");
    }
    this.#deliver(() => this.#handlers?.frame(frame));
  }

  #lost(code: ErrorCode): void {
    if (!this.#open) return;
    const handlers = this.#handlers;
    const backlog = this.#backlog;
    const tell = () => handlers?.close(this.error(code));
    this.#shut(code, true);
    this.#socket.close();
    if (backlog) backlog.push(() => (handlers ?? this.#handlers)?.close(this.error(code)));
    else tell();
  }

  #shut(code: ErrorCode, keepBacklog = false): void {
    this.#open = false;
    if (!keepBacklog) {
      if (this.#backlog) this.#backlog.length = 0;
      this.#handlers = undefined;
    }
    for (const requestId of [...this.#pending.keys()]) this.#settle(requestId)!.reject(this.error(code));
  }

  #deliver(call: () => void): void {
    if (this.#backlog) this.#backlog.push(call);
    else call();
  }
}
