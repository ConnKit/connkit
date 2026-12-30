import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { realpath } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { MemoryStore, Relay, type Clock, type Ids, type Limits, type Metrics, type Store } from "@connkit/core";
import {
  answer, discover, isJson, pathOf, readBody, refusal, route, SOCKET_LIMITS, Sockets, systemClock, systemIds, type QueueLimits, type QueueMetrics,
} from "@connkit/transport";
import { serveFile } from "./files.ts";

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
  ...SOCKET_LIMITS,
} as const;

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
  const sockets = new Sockets({ relay, clock, sockets: options.sockets, queues: options.queues });
  const directory = options.directory === undefined ? undefined : await realpath(options.directory);
  let joinOrigin: string | undefined;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = pathOf(req);
    if (path.startsWith("/v1/")) {
      const target = route(path);
      if (!target) return answer(res, refusal("NOT_FOUND"));
      if (req.method !== "POST") return void res.writeHead(405, { allow: "POST" }).end();
      // Permission for other origins is never granted.
      if (!isJson(req)) return answer(res, refusal("MALFORMED"));
      const text = await readBody(req);
      if (text === undefined) return answer(res, refusal("TOO_LARGE"));
      return answer(res, discover(relay, target, text, sockets.full, joinOrigin));
    }
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD" }).end();
    if (directory && (await serveFile(directory, path, req, res))) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((error) => {
      if (req.destroyed && !res.headersSent) return; // The client went away mid-request.
      console.error(error);
      if (res.headersSent) res.destroy();
      else answer(res, refusal("INTERNAL"));
    });
  };
  const http = options.tls ? createSecureServer(options.tls, listener) : createServer(listener);
  http.maxConnections = options.connections ?? SERVER_LIMITS.connections;

  sockets.attach(http);

  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();

  try {
    await new Promise<void>((resolve, reject) => http.once("error", reject).listen(options.port, options.host, resolve));
  } catch (error) {
    sockets.close();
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
    queuedBytes: () => sockets.queuedBytes,
    metrics: () => ({
      ...relay.metrics, rooms: relay.stats.rooms, sockets: sockets.count, queue: sockets.metrics,
      eventLoopDelayMs: { p99: lag.percentile(99) / 1e6, max: lag.max / 1e6 },
    }),
    async close() {
      sockets.close();
      lag.disable();
      relay.stop();
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeIdleConnections();
      // Clients get a moment to read why the room ended.
      const force = setTimeout(() => {
        sockets.terminate();
        http.closeAllConnections();
      }, 500);
      await closed;
      clearTimeout(force);
      store.close();
    },
  };
}
