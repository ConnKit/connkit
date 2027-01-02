import type { IncomingMessage } from "node:http";
import type { Server } from "node:net";
import { WebSocketServer } from "ws";
import type { Clock, Relay } from "@connkit/core";
import { HOST_RELAY_PATH, LIMITS, RELAY_PATH } from "@connkit/protocol";
import { pathOf } from "./http.ts";
import { Outbox, QueueBudget, type QueueLimits, type QueueMetrics } from "./outbox.ts";

export const SOCKET_LIMITS = {
  sockets: 512,
  queues: { socketBytes: 512 * 1024, ageMs: 2_000, totalBytes: 64 * 2 ** 20 },
} as const;

/** What a ping or pong of a client counts as having arrived on top of its size, since handling one is not free. */
const CONTROL_BYTES = 512;
/** Longest time without reading before asking the relay again. */
const PAUSE_MS = 60_000;

/** How long a closing socket may take to say goodbye. A phone that lost its network never does. */
const CLOSE_MS = 3_000;

export type SocketOptions = {
  relay: Relay;
  clock: Clock;
  sockets?: number | undefined;
  queues?: Partial<QueueLimits> | undefined;
  /** Whether this request may open a socket. If so, returns what to do when that is gone. */
  admit?: (req: IncomingMessage) => (() => void) | undefined;
  /** Called before each frame is handled. If false, the frame is ignored. */
  mayServe?: () => boolean;
};

/** Every WebSocket of one relay process. */
export class Sockets {
  readonly #options: SocketOptions;
  readonly #budget: QueueBudget;
  readonly #outboxes = new Set<Outbox>();
  readonly #players: WebSocketServer;
  readonly #hosts: WebSocketServer;
  #cancelSweep = () => {};

  constructor(options: SocketOptions) {
    this.#options = options;
    this.#budget = new QueueBudget({ ...SOCKET_LIMITS.queues, ...options.queues });
    const acceptor = (maxPayload: number) => new WebSocketServer({
      noServer: true, maxPayload, perMessageDeflate: false,
      autoPong: false, // Answered through the outbox, which has limits.
      ...{ closeTimeout: CLOSE_MS }, // Missing from @types/ws.
    });
    // The frame limit applies before a frame is read, so before anyone knows who sent it. Hosts get an endpoint of their own.
    this.#players = acceptor(LIMITS.frameBytes);
    this.#hosts = acceptor(LIMITS.hostFrameBytes);
    this.#sweep();
  }

  get count(): number {
    return this.#players.clients.size + this.#hosts.clients.size;
  }

  /** A ticket is a promise of a socket, so allocation stops before the promise cannot be kept. */
  get full(): boolean {
    return !this.fits(0);
  }

  /** Whether there is room for one more besides `promised`, which have no ticket yet. */
  fits(promised: number): boolean {
    return this.count + this.#options.relay.stats.tickets + promised < this.#limit;
  }

  get queuedBytes(): number {
    return this.#budget.used;
  }

  get metrics(): QueueMetrics {
    return { ...this.#budget.metrics, oldestMs: Math.max(0, ...[...this.#outboxes].map((outbox) => outbox.age)) };
  }

  get #limit(): number {
    return this.#options.sockets ?? SOCKET_LIMITS.sockets;
  }

  attach(server: Server): void {
    const { relay, clock, admit, mayServe } = this.#options;
    server.on("upgrade", (req, socket, head) => {
      socket.on("error", () => socket.destroy());
      const path = pathOf(req);
      const sockets = path === RELAY_PATH ? this.#players : path === HOST_RELAY_PATH ? this.#hosts : undefined;
      const release = sockets && this.count < this.#limit ? (admit ? admit(req) : () => {}) : undefined;
      if (!sockets || !release) {
        return void socket.end(`HTTP/1.1 ${sockets ? "503 Service Unavailable" : "404 Not Found"}\r\nConnection: close\r\n\r\n`);
      }
      socket.once("close", release); // Also if the handshake fails.
      sockets.handleUpgrade(req, socket, head, (client) => {
        const outbox = new Outbox(client, this.#budget, clock);
        const peer = relay.connect(outbox, sockets === this.#hosts ? { host: true } : undefined);
        client.on("error", () => {}); // A close event always follows and does the cleanup.
        if (!peer) {
          let ignored = 0;
          socket.on("data", (chunk: Buffer) => void ((ignored += chunk.length) > LIMITS.frameBytes && client.terminate()));
          return client.close(1013, "FULL");
        }
        this.#outboxes.add(outbox);
        // Counts everything that arrives, not only whole frames. While nothing is read, the network makes the sender wait.
        let cancelPause: (() => void) | undefined;
        const arrived = (bytes: number) => {
          const wait = peer.received(bytes);
          cancelPause?.();
          cancelPause = undefined;
          if (wait <= 0) return client.isPaused ? client.resume() : undefined;
          client.pause();
          cancelPause = clock.after(Math.min(Math.ceil(wait), PAUSE_MS), () => arrived(0));
        };
        socket.on("data", (chunk: Buffer) => arrived(chunk.length)); // After ws, which has passed on what was in it.
        client.on("message", (data, binary) => {
          if (!mayServe || mayServe()) peer.receive(binary ? null : data.toString());
        });
        client.on("ping", (data) => {
          peer.received(CONTROL_BYTES);
          outbox.pong(data);
        });
        client.on("pong", (id) => {
          peer.received(CONTROL_BYTES);
          peer.pong(id.toString());
        });
        client.on("close", () => {
          cancelPause?.();
          this.#outboxes.delete(outbox);
          peer.closed();
        });
      });
    });
  }

  terminate(): void {
    for (const client of [...this.#players.clients, ...this.#hosts.clients]) client.terminate();
  }

  close(): void {
    this.#cancelSweep();
  }

  /** Catches a stalled socket that nothing is being sent to. */
  #sweep(): void {
    for (const outbox of this.#outboxes) outbox.sweep();
    this.#cancelSweep = this.#options.clock.after(1_000, () => this.#sweep());
  }
}
