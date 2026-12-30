import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { realpath } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { Relay, type Clock, type Ids, type Limits } from "@connkit/core";
import { APP_ID, isObject, LIMITS, parseJson, RELAY_PATH, type CreatedRoom, type Allocation, type ErrorCode } from "@connkit/protocol";
import { serveFile } from "./files.ts";
import { Outbox, QueueBudget, type QueueLimits } from "./outbox.ts";
import { systemClock, systemIds } from "./system.ts";

export type ServerOptions = {
  port: number;
  /** Address to bind. */
  host: string;
  /** Folder of static apps. */
  directory?: string;
  /** Origin participants should use, given the bound port. */
  joinOrigin?: (port: number) => string;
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
const STATUS: Partial<Record<ErrorCode, number>> = {
  MALFORMED: 400, NOT_FOUND: 404, HOST_AWAY: 409, FULL: 503, TOO_LARGE: 413, INTERNAL: 500,
};

export type RunningServer = { port: number; relay: Relay; queuedBytes(): number; close(): Promise<void> };

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const clock = options.clock ?? systemClock();
  const relay = new Relay({ clock, ids: options.ids ?? systemIds, ...(options.limits ? { limits: options.limits } : {}) });
  const budget = new QueueBudget({ ...SERVER_LIMITS.queues, ...options.queues });
  const directory = options.directory === undefined ? undefined : await realpath(options.directory);
  const outboxes = new Set<Outbox>();
  let joinOrigin: string | undefined;

  const maxSockets = options.sockets ?? SERVER_LIMITS.sockets;
  /** A ticket is a promise of a socket, so allocation stops before the promise cannot be kept. */
  const full = () => sockets.clients.size + relay.stats.tickets >= maxSockets;

  const reply = (res: ServerResponse, status: number, body: object) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, code: ErrorCode) => reply(res, STATUS[code] ?? 400, { code });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split(/[?#]/, 1)[0]!;
    if (path.startsWith("/v1/")) {
      const [, app, operation] = /^\/v1\/apps\/([^/]+)\/(rooms|joins)$/.exec(path) ?? [];
      if (!app || !APP_ID.test(app)) return fail(res, "NOT_FOUND");
      if (req.method !== "POST") return void res.writeHead(405, { allow: "POST" }).end();
      // A cross-origin page cannot send this type without a preflight, which is never granted.
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return fail(res, "MALFORMED");
      const text = await readBody(req);
      if (text === undefined) {
        res.setHeader("connection", "close");
        return fail(res, "TOO_LARGE");
      }
      const body = parseJson(text);
      if (!isObject(body)) return fail(res, "MALFORMED");
      if (full()) return fail(res, "FULL");
      if (operation === "rooms") {
        if (body.maxPlayers !== undefined && typeof body.maxPlayers !== "number") return fail(res, "MALFORMED");
        const created = relay.create(app, body.maxPlayers);
        if (!created.ok) return fail(res, created.code);
        const { sessionId, code, ticket } = created;
        return reply(res, 200, {
          sessionId, code, ticket, relayUrl: RELAY_PATH, ...(joinOrigin === undefined ? {} : { joinOrigin }),
        } satisfies CreatedRoom);
      }
      if (typeof body.code !== "string") return fail(res, "MALFORMED");
      const joined = relay.join(app, body.code);
      if (!joined.ok) return fail(res, joined.code);
      return reply(res, 200, { sessionId: joined.sessionId, ticket: joined.ticket, relayUrl: RELAY_PATH } satisfies Allocation);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405, { allow: "GET, HEAD" }).end();
    if (directory && (await serveFile(directory, path, req, res))) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
  }

  const http = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (req.destroyed && !res.headersSent) return; // The client went away mid-request.
      console.error(error);
      if (res.headersSent) res.destroy();
      else fail(res, "INTERNAL");
    });
  });
  http.maxConnections = options.connections ?? SERVER_LIMITS.connections;

  const sockets = new WebSocketServer({ noServer: true, maxPayload: LIMITS.frameBytes, perMessageDeflate: false });
  http.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const path = (req.url ?? "").split("?", 1)[0];
    if (path !== RELAY_PATH || sockets.clients.size >= maxSockets) {
      return void socket.end(`HTTP/1.1 ${path === RELAY_PATH ? "503 Service Unavailable" : "404 Not Found"}\r\nConnection: close\r\n\r\n`);
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      const outbox = new Outbox(client, budget, clock);
      const peer = relay.connect(outbox);
      client.on("error", () => {}); // A close event always follows and does the cleanup.
      if (!peer) return client.close(1013, "FULL");
      outboxes.add(outbox);
      client.on("message", (data, binary) => peer.receive(binary ? null : data.toString()));
      client.on("close", () => {
        outboxes.delete(outbox);
        peer.closed();
      });
    });
  });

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
    throw error;
  }
  const { port } = http.address() as AddressInfo;
  joinOrigin = options.joinOrigin?.(port);

  return {
    port,
    relay,
    queuedBytes: () => budget.used,
    async close() {
      cancelSweep();
      relay.stop();
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeIdleConnections();
      // Clients get a moment to read why the room ended.
      const force = setTimeout(() => {
        for (const client of sockets.clients) client.terminate();
        http.closeAllConnections();
      }, 500);
      await closed;
      clearTimeout(force);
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
