import { WebSocket } from "ws";
import { decode, encode, JOIN_ACK } from "../client/colyseus-codec.ts";
import type { Allocation } from "../shared/http.ts";
import type { Frame } from "../shared/protocol.ts";

export type Adapter = "ws" | "colyseus";
export type Discovery = Omit<Allocation, "relayPath"> & { relayUrl: string };
export type Trace = (direction: "sent" | "received", raw: string | Buffer) => void;

export async function discover(origin: string, path: string, body: object = {}): Promise<Discovery> {
  const response = await fetch(origin + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json() as any;
  if (!response.ok) throw Object.assign(new Error(result.code), { status: response.status });
  return result;
}

/** A client using nothing but a WebSocket. For Colyseus it also needs the codec above. */
export abstract class Plain {
  readonly frames: Frame[] = [];
  closed: number | undefined;
  protected readonly socket: WebSocket;
  protected readonly trace: Trace | undefined;
  #waiters = new Set<() => void>();
  #pings = 0;

  constructor(socket: WebSocket, trace?: Trace) {
    this.socket = socket;
    this.trace = trace;
    socket.on("message", (raw: Buffer, binary) => {
      trace?.("received", binary ? raw : raw.toString());
      this.receive(raw);
      this.#wake();
    });
    socket.on("close", (code) => {
      this.closed = code;
      this.#wake();
    });
    socket.on("error", () => {});
  }

  protected abstract receive(raw: Buffer): void;
  protected abstract encode(frame: object): string | Uint8Array;

  send(frame: object): void {
    this.raw(this.encode(frame));
  }

  raw(data: string | Uint8Array): void {
    this.trace?.("sent", typeof data === "string" ? data : Buffer.from(data));
    this.socket.send(data);
  }

  terminate(): void {
    this.socket.terminate();
  }

  async until<T>(find: () => T | undefined, ms = 5_000): Promise<T> {
    const deadline = performance.now() + ms;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`timed out; closed=${this.closed} frames=${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, left);
        const waiters = this.#waiters;
        function done() {
          clearTimeout(timer);
          waiters.delete(done);
          resolve();
        }
        waiters.add(done);
      });
    }
  }

  async welcome(ms?: number): Promise<Frame> {
    return this.until(() => {
      const found = this.frames.find((frame) => frame.op === "welcome");
      if (!found && this.closed !== undefined) throw new Error(`closed ${this.closed} before welcome`);
      return found;
    }, ms);
  }

  waitClosed(ms?: number): Promise<number> {
    return this.until(() => this.closed, ms);
  }

  /** Everything the relay queued for this client before answering a ping. */
  async drain(): Promise<Frame[]> {
    const t1 = ++this.#pings;
    this.send({ v: 1, op: "ping", t1 });
    const end = await this.until(() => {
      const index = this.frames.findIndex((frame) => frame.op === "pong" && frame.t1 === t1);
      return index < 0 ? undefined : index;
    });
    return this.frames.splice(0, end + 1).slice(0, -1);
  }

  #wake(): void {
    for (const wake of [...this.#waiters]) wake();
  }
}

class PlainWs extends Plain {
  constructor(found: Discovery, _resume: string | undefined, trace?: Trace) {
    super(new WebSocket(found.relayUrl), trace);
    this.socket.on("open", () => this.send({ v: 1, op: "hello", ticket: found.ticket }));
  }

  protected receive(raw: Buffer): void {
    this.frames.push(JSON.parse(raw.toString()));
  }

  protected encode(frame: object): string {
    return JSON.stringify(frame);
  }
}

class PlainColyseus extends Plain {
  constructor(found: Discovery, resume: string | undefined, trace?: Trace) {
    const query = new URLSearchParams({ sessionId: found.ticket, ...(resume ? { reconnectionToken: resume } : {}) });
    super(new WebSocket(`${found.relayUrl}?${query}`), trace);
  }

  protected receive(raw: Buffer): void {
    const decoded = decode(raw);
    if (decoded.kind === "joined") this.raw(JOIN_ACK);
    else if (decoded.kind === "frame") this.frames.push(decoded.frame);
  }

  protected encode(frame: object): Uint8Array {
    return encode(frame as Frame);
  }
}

/** Opens a socket. Await `welcome()` for the bound session. */
export function connect(adapter: Adapter, found: Discovery, resume?: string, trace?: Trace): Plain {
  return adapter === "ws" ? new PlainWs(found, resume, trace) : new PlainColyseus(found, resume, trace);
}

export async function enter(adapter: Adapter, origin: string, code?: string, trace?: Trace) {
  const found = await discover(origin, `/v1/apps/buzzer/${code === undefined ? "rooms" : "joins"}`, code === undefined ? {} : { code });
  const client = connect(adapter, found, undefined, trace);
  return { client, found, welcome: await client.welcome() };
}

export async function resume(adapter: Adapter, origin: string, session: string, credential: string) {
  const found = await discover(origin, `/v1/sessions/${session}/resume`, { credential });
  return connect(adapter, found, credential);
}
