import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { realpath } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { WebSocketServer } from "ws";
import { MemoryStore, Relay, type Clock, type Ids, type Limits, type Metrics, type Store } from "@connkit/core";
import { HOST_RELAY_PATH, LIMITS, RELAY_PATH } from "@connkit/protocol";
import { discover, refusal, route, type Answer } from "./discovery.ts";
import { serveFile } from "./files.ts";
import { Outbox, QueueBudget, type QueueLimits, type QueueMetrics } from "./outbox.ts";
import { systemClock, systemIds } from "./system.ts";

export type ServerOptions = {
  port: number;
  /** Address to bind. */
  host: string;
  /** Folder of static apps. */
  directory?: string;
  /** Origin participants should use, given the bound port. */
  joinOrigin?: (port: number) => string;
  /** Certificate chain and private key in PEM form. Serves HTTPS and WSS instead of HTTP and WS. */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /** Where rooms are kept. Memory by default. The server closes it. */
  store?: Store;
  limits?: Partial<Limits>;
  queues?: Partial<QueueLimits>;
  /** TCP connections of any kind, and the WebSockets among them. */
  connections?: number;
  sockets?: number;
  clock?: Clock;
  ids?: Ids;
};

export const SERVER_LIMITS = {
  connections: 1024,
  sockets: 512,
  queues: { socketBytes: 512 * 1024, ageMs: 2_000, totalBytes: 64 * 2 ** 20 },
} as const;

const BODY_BYTES = 4096;
/** How long a closing socket may take to say goodbye. A phone that lost its network never does. */
const CLOSE_MS = 3_000;

export type ServerMetrics = Metrics & {
  rooms: number; sockets: number; queue: QueueMetrics;
  /** How late the process gets to work that is due. Inputs wait this long before the relay can stamp them. */
  eventLoopDelayMs: { p99: number; max: number };
};
export type RunningServer = { port: number; relay: Relay; queuedBytes(): number; metrics(): ServerMetrics; close(): Promise<void> };

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const clock = options.clock ?? systemClock();
  const store = options.store ?? new MemoryStore();
  const relay = new Relay({ clock, ids: options.ids ?? systemIds, store, report: (error) => console.error(error), ...(options.limits ? { limits: options.limits } : {}) });
  const budget = new QueueBudget({ ...SERVER_LIMITS.queues, ...options.queues });
  const directory = options.directory === undefined ? undefined : await realpath(options.directory);
  const outboxes = new Set<Outbox>();
  let joinOrigin: string | undefined;

  const maxSockets = options.sockets ?? SERVER_LIMITS.sockets;
  /** A ticket is a promise of a socket, so allocation stops before the promise cannot be kept. */
  const connected = () => players.clients.size + hosts.clients.size;
  const full = () => connected() + relay.stats.tickets >= maxSockets;

  const reply = (res: ServerResponse, { status, body }: Answer) => {
    // An idle connection kept for reuse may be dead by the time a phone wants to resume, and would cost it a timeout.
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" }).end(JSON.stringify(body));
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split(/[?#]/, 1)[0]!;
    if (path.startsWith("/v1/")) {
      const target = route(path);
      if (!target) return reply(res, refusal("NOT_FOUND"));
      if (req.method !== "POST") return void res.writeHead(405, { allow: "POST" }).end();
      // A cross-origin page cannot send this type without a preflight, which is never granted.
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return reply(res, refusal("MALFORMED"));
      const text = await readBody(req);
      if (text === undefined) return reply(res, refusal("TOO_LARGE"));
      return reply(res, discover(relay, target, text, full(), joinOrigin));
    }
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD" }).end();
    if (directory && (await serveFile(directory, path, req, res))) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
  }

  const answer = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((error) => {
      if (req.destroyed && !res.headersSent) return; // The client went away mid-request.
      console.error(error);
      if (res.headersSent) res.destroy();
      else reply(res, refusal("INTERNAL"));
    });
  };
  const http = options.tls ? createSecureServer(options.tls, answer) : createServer(answer);
  http.maxConnections = options.connections ?? SERVER_LIMITS.connections;

  const acceptor = (maxPayload: number) => new WebSocketServer({
    noServer: true, maxPayload, perMessageDeflate: false,
    autoPong: false, // Answered through the outbox, which has limits.
    ...{ closeTimeout: CLOSE_MS }, // Missing from @types/ws.
  });
  // The frame limit applies before a frame is read, so before anyone knows who sent it. Hosts get an endpoint of their own.
  const players = acceptor(LIMITS.frameBytes);
  const hosts = acceptor(LIMITS.hostFrameBytes);
  http.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const path = (req.url ?? "").split("?", 1)[0];
    const sockets = path === RELAY_PATH ? players : path === HOST_RELAY_PATH ? hosts : undefined;
    if (!sockets || connected() >= maxSockets) {
      return void socket.end(`HTTP/1.1 ${sockets ? "503 Service Unavailable" : "404 Not Found"}\r\nConnection: close\r\n\r\n`);
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      const outbox = new Outbox(client, budget, clock);
      const peer = relay.connect(outbox, sockets === hosts ? { host: true } : undefined);
      client.on("error", () => {}); // A close event always follows and does the cleanup.
      if (!peer) return client.close(1013, "FULL");
      outboxes.add(outbox);
      client.on("message", (data, binary) => peer.receive(binary ? null : data.toString()));
      client.on("ping", (data) => outbox.pong(data));
      client.on("pong", (id) => peer.pong(id.toString()));
      client.on("close", () => {
        outboxes.delete(outbox);
        peer.closed();
      });
    });
  });

  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();

  // Catches a stalled socket that nothing is being sent to.
  let cancelSweep = () => {};
  const sweep = () => {
    for (const outbox of outboxes) outbox.sweep();
    cancelSweep = clock.after(1_000, sweep);
  };
  sweep();

  try {
    await new Promise<void>((resolve, reject) => http.once("error", reject).listen(options.port, options.host, resolve));
  } catch (error) {
    cancelSweep();
    lag.disable();
    relay.stop();
    store.close();
    throw error;
  }
  const { port } = http.address() as AddressInfo;
  joinOrigin = options.joinOrigin?.(port);

  return {
    port,
    relay,
    queuedBytes: () => budget.used,
    metrics: () => ({
      ...relay.metrics, rooms: relay.stats.rooms, sockets: connected(),
      queue: { ...budget.metrics, oldestMs: Math.max(0, ...[...outboxes].map((outbox) => outbox.age)) },
      eventLoopDelayMs: { p99: lag.percentile(99) / 1e6, max: lag.max / 1e6 },
    }),
    async close() {
      cancelSweep();
      lag.disable();
      relay.stop();
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeIdleConnections();
      // Clients get a moment to read why the room ended.
      const force = setTimeout(() => {
        for (const client of [...players.clients, ...hosts.clients]) client.terminate();
        http.closeAllConnections();
      }, 500);
      await closed;
      clearTimeout(force);
      store.close();
    },
  };
}

/** Undefined once the body passes the limit. */
async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
