import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { ErrorCode } from "./protocol.ts";

/** `relayPath` may carry transport routing, such as Colyseus' process and room IDs. */
export type Allocation = { sessionId: string; relayPath: string; ticket: string; code?: string };
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  constructor(status: number, code: ErrorCode) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** Discovery operations each prototype implements. */
export interface Backend {
  create(app: string): Promise<Allocation>;
  join(app: string, code: string): Promise<Allocation>;
  resume(sessionId: string, credential: string): Promise<Allocation>;
}

export const normalizeCode = (code: string): string => code.trim().toUpperCase();

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new ApiError(413, "TOO_LARGE");
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {}
  throw new ApiError(400, "MALFORMED");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Same HTTP discovery contract and static assets for both prototypes. */
export function httpHandler(backend: Backend, staticDir?: string) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const path = new URL(req.url ?? "/", "http://relay").pathname;
      if (req.method === "POST") {
        const body = await readJson(req);
        const app = /^\/v1\/apps\/([a-z0-9-]{1,64})\/(rooms|joins)$/.exec(path);
        const session = /^\/v1\/sessions\/([A-Za-z0-9_-]{1,64})\/resume$/.exec(path);
        let result: Allocation;
        if (app?.[2] === "rooms") result = await backend.create(app[1]!);
        else if (app && typeof body.code === "string") result = await backend.join(app[1]!, normalizeCode(body.code));
        else if (session && typeof body.credential === "string") result = await backend.resume(session[1]!, body.credential);
        else throw new ApiError(app || session ? 400 : 404, app || session ? "MALFORMED" : "NOT_FOUND");
        const { relayPath, ...rest } = result;
        return sendJson(res, 200, { ...rest, relayUrl: `ws://${req.headers.host}${relayPath}` });
      }
      if (req.method === "GET" && staticDir) {
        const file = normalize(join(staticDir, path === "/" ? "host.html" : path));
        const type = TYPES[extname(file)];
        if (type && file.startsWith(staticDir + sep)) {
          const body = await readFile(file).catch(() => undefined);
          if (body) return void res.writeHead(200, { "content-type": type }).end(body);
        }
      }
      throw new ApiError(404, "NOT_FOUND");
    } catch (error) {
      if (error instanceof ApiError) return sendJson(res, error.status, { code: error.code });
      console.error(error);
      sendJson(res, 500, { code: "INTERNAL" });
    }
  };
}
