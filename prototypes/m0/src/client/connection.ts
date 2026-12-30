import type { Frame, Json, Role } from "../shared/protocol.ts";

export type SendStatus = "SENT" | "DISCONNECTED";
export type Link = "online" | "reconnecting" | "closed";
export type Outgoing = { event: string; data: Json; to?: { member: string } | "all"; requestId?: string };

/** What the two browser adapters share, so the buzzer pages are identical. */
export interface Connection {
  readonly id: string;
  readonly role: Role;
  readonly code: string;
  /** Never queues while the link is down, so an old press cannot arrive after a reconnect. */
  send(message: Outgoing): SendStatus;
  onFrame(listener: (frame: Frame) => void): () => void;
  onLink(listener: (link: Link) => void): () => void;
}
export type Entry = { kind: "host" } | { kind: "join"; code: string };
export type Open = (entry: Entry) => Promise<Connection>;

export const APP = "buzzer";
/** Client liveness: a silent Wi-Fi loss produces no close event. */
export const PING_MS = 1_000;
export const DEAD_MS = 3_000;

export type Discovery = { sessionId: string; relayUrl: string; ticket: string; code?: string };

export class DiscoveryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export async function post(path: string, body: object): Promise<Discovery> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DEAD_MS),
  });
  const result = await response.json();
  if (!response.ok) throw new DiscoveryError(result.code);
  return result;
}

export const enter = (entry: Entry): Promise<Discovery> =>
  entry.kind === "host" ? post(`/v1/apps/${APP}/rooms`, {}) : post(`/v1/apps/${APP}/joins`, { code: entry.code });

/** Listener bookkeeping, liveness and resume loop. Each adapter supplies one attempt at a socket. */
export abstract class BaseConnection implements Connection {
  id = "";
  role: Role = "participant";
  code = "";
  protected session = "";
  protected resume = "";
  #link: Link = "reconnecting";
  #lastHeard = 0;
  #frames = new Set<(frame: Frame) => void>();
  #links = new Set<(link: Link) => void>();

  protected abstract connect(found: Discovery, resume?: string): Promise<void>;
  protected abstract transmit(op: string, payload: object): void;
  protected abstract drop(): void;

  async open(entry: Entry): Promise<this> {
    const found = await enter(entry);
    this.code = found.code!;
    await this.connect(found);
    this.#setLink("online");
    setInterval(() => this.#beat(), PING_MS);
    return this;
  }

  send(message: Outgoing): SendStatus {
    if (this.#link !== "online") return "DISCONNECTED";
    this.transmit("send", message);
    return "SENT";
  }

  onFrame(listener: (frame: Frame) => void): () => void {
    this.#frames.add(listener);
    return () => this.#frames.delete(listener);
  }

  onLink(listener: (link: Link) => void): () => void {
    this.#links.add(listener);
    return () => this.#links.delete(listener);
  }

  protected receive(frame: Frame): void {
    this.#lastHeard = performance.now();
    if (frame.op === "welcome") {
      this.id = frame.id as string;
      this.role = frame.role as Role;
      this.session = frame.session as string;
      this.resume = frame.resume as string;
      this.transmit("ping", { t1: performance.now() }); // Confirms the rotated secret arrived.
    }
    for (const listener of this.#frames) listener(frame);
  }

  protected lost(): void {
    if (this.#link !== "online") return;
    this.#setLink("reconnecting");
    void this.#retry();
  }

  #beat(): void {
    if (this.#link !== "online") return;
    if (performance.now() - this.#lastHeard > DEAD_MS) {
      this.drop();
      return this.lost();
    }
    this.transmit("ping", { t1: performance.now() });
  }

  async #retry(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const ceiling = Math.min(250 * 2 ** attempt, 8_000);
      await new Promise((resolve) => setTimeout(resolve, ceiling / 2 + Math.random() * (ceiling / 2)));
      const resume = this.resume;
      try {
        await this.connect(await post(`/v1/sessions/${this.session}/resume`, { credential: resume }), resume);
        return this.#setLink("online");
      } catch (error) {
        this.drop();
        if (error instanceof DiscoveryError && ["EXPIRED", "INVALID_CREDENTIAL"].includes(error.code)) {
          return this.#setLink("closed");
        }
      }
    }
  }

  #setLink(link: Link): void {
    this.#link = link;
    for (const listener of this.#links) listener(link);
  }
}
