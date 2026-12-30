import type { IncomingMessage, ServerResponse } from "node:http";
import type { Answer } from "./discovery.ts";

const BODY_BYTES = 4096;

/** The undecoded path. */
export const pathOf = (req: IncomingMessage): string => (req.url ?? "/").split(/[?#]/, 1)[0]!;

/** A page from another origin cannot send this type without asking first. */
export const isJson = (req: IncomingMessage): boolean => /^application\/json\b/i.test(req.headers["content-type"] ?? "");

/** Undefined once the body passes the limit. */
export async function readBody(req: IncomingMessage, limit = BODY_BYTES): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

export function answer(res: ServerResponse, { status, body }: Answer): void {
  // An idle connection kept for reuse may be dead by the time a phone wants to resume, and would cost it a timeout.
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" }).end(JSON.stringify(body));
}
