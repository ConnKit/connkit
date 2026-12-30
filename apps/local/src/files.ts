import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".ico": "image/x-icon", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".map": "application/json",
  ".mjs": "text/javascript; charset=utf-8", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".png": "image/png", ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm", ".wav": "audio/wav", ".webmanifest": "application/manifest+json",
  ".webp": "image/webp", ".woff2": "font/woff2",
};

/** Serves files below `root`. Returns false when there is nothing to serve. `path` is the undecoded URL path. */
export async function serveFile(root: string, path: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  let name: string;
  try {
    name = decodeURIComponent(path);
  } catch {
    return false;
  }
  // Dot files may hold secrets, and this also covers `..`.
  if (name.includes("\0") || name.split(/[\\/]/).some((part) => part.startsWith("."))) return false;
  try {
    // Resolved so that a symbolic link cannot lead outside the folder either.
    let file = await realpath(join(root, name));
    if (file !== root && !file.startsWith(root + sep)) return false;
    let info = await stat(file);
    if (info.isDirectory()) {
      if (!path.endsWith("/")) {
        // Relative links in the page need the trailing slash. One leading slash keeps this on the same host.
        const query = /\?.*$/s.exec(req.url ?? "")?.[0] ?? ""; // Holds the room code of a scanned link.
        res.writeHead(308, { location: `/${path.replace(/^\/+/, "")}/${query}` }).end();
        return true;
      }
      file = await realpath(join(file, "index.html"));
      if (!file.startsWith(root + sep)) return false;
      info = await stat(file);
    }
    if (!info.isFile()) return false;
    res.writeHead(200, {
      "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "content-length": info.size,
      "cache-control": "no-cache", "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") res.end();
    else await pipeline(createReadStream(file), res).catch(() => res.destroy());
    return true;
  } catch {
    return false;
  }
}
