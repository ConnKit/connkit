#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { renderUnicodeCompact } from "uqr";
import { lanAddresses } from "./lan.ts";
import { limitHelp, parseLimits } from "./limits.ts";
import { startServer } from "./server.ts";

const USAGE = `Usage: connkit serve <folder> [options]

Serves the static apps in <folder> and the relay they connect to. The folder's
own index.html is the host page. A join/ folder inside it is the player page.

Options
  --port <number>      Port to listen on (default 4000)
  --lan                Accept connections from other devices on the network
  --address <host>     With --lan, the address or name to show in links and QR codes
  --data <file>        Keep rooms in this SQLite file, so that they survive a restart
  --cert <file>        Serve HTTPS with this certificate (PEM). Needs --key.
  --key <file>         Private key of the certificate (PEM)
  --limit <name>=<value>  Change a limit from the list below. Repeat it for more.
  --stats              Print load, queue and timing figures every 10 seconds
  -h, --help           Show this help

Limits, with their defaults
  Names ending in Ms are in milliseconds. Sizes may end in KiB or MiB. Example:
  --limit rooms=100 --limit hostByteRate.perSecond=2MiB
  The sizes of one message, state and checkpoint belong to the protocol and are fixed.

`;

class UsageError extends Error {}

const HOST = /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*$/i;

function limitsOf(settings: string[]) {
  try {
    return parseLimits(settings);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function options() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        port: { type: "string", default: "4000" }, lan: { type: "boolean", default: false },
        address: { type: "string" }, data: { type: "string" }, cert: { type: "string" }, key: { type: "string" }, limit: { type: "string", multiple: true, default: [] }, stats: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) return undefined;
    const [command, directory, ...rest] = positionals;
    if (command !== "serve" || directory === undefined || rest.length > 0) throw new UsageError("Expected: connkit serve <folder>");
    const port = Number(values.port);
    if (!/^\d+$/.test(values.port) || port > 65535) throw new UsageError(`Not a port: ${values.port}`);
    if (values.address !== undefined && !values.lan) throw new UsageError("--address only applies with --lan");
    if (values.address !== undefined && !HOST.test(values.address)) throw new UsageError(`Not an IPv4 address or host name: ${values.address}`);
    if ((values.cert === undefined) !== (values.key === undefined)) throw new UsageError("--cert and --key belong together");
    return { limits: limitsOf(values.limit), directory, port, lan: values.lan, address: values.address, stats: values.stats, data: values.data, cert: values.cert, key: values.key };
  } catch (error) {
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      throw new UsageError((error as Error).message);
    }
    throw error;
  }
}

const exists = (path: string, kind: "isFile" | "isDirectory") => stat(path).then((info) => info[kind](), () => false);

async function openStore(path: string) {
  const { SqliteStore } = await import("@connkit/store-sqlite");
  try {
    return new SqliteStore(path);
  } catch (error) {
    throw new UsageError(`Cannot keep rooms in ${path}: ${(error as Error).message}`);
  }
}

async function main(): Promise<void> {
  const chosen = options();
  if (!chosen) return void process.stdout.write(USAGE + limitHelp());
  const { directory, port, lan } = chosen;
  if (!(await exists(directory, "isDirectory"))) throw new UsageError(`Not a folder: ${directory}. Has it been built?`);

  const addresses = chosen.address ? [chosen.address] : lanAddresses(networkInterfaces());
  if (lan && addresses.length === 0) throw new UsageError("No network address found. Connect to a network or pass --address.");
  const scheme = chosen.cert === undefined ? "http" : "https";
  const [cert, key] = await Promise.all([chosen.cert, chosen.key].map((path) => path === undefined ? undefined : readFile(path).catch(() => {
    throw new UsageError(`Cannot read ${path}`);
  })));
  // Loaded only when wanted. SQLite is still marked experimental in some versions of Node, which then print a warning.
  const store = chosen.data === undefined ? undefined : await openStore(chosen.data);
  const server = await startServer({
    ...chosen.limits, directory, port, host: lan ? "0.0.0.0" : "127.0.0.1",
    ...(lan ? { joinOrigin: (bound: number) => `${scheme}://${addresses[0]}:${bound}` } : {}),
    ...(store ? { store } : {}), ...(cert && key ? { tls: { cert, key } } : {}),
  });

  const local = `${scheme}://localhost:${server.port}`;
  console.log(`Host page   ${local}/`);
  if (await exists(join(directory, "join", "index.html"), "isFile")) {
    const player = `${lan ? `${scheme}://${addresses[0]}:${server.port}` : local}/join/`;
    console.log(`Player page ${player}`);
    if (lan) console.log(`\n${renderUnicodeCompact(player, { border: 2 })}\n`);
  }
  if (lan) {
    if (addresses.length > 1) console.log(`Other addresses: ${addresses.slice(1).join(", ")}. Choose one with --address.`);
    console.log(`Open to every device on this network${scheme === "http" ? ", without encryption" : ""}. Use a network you trust.`);
  } else {
    console.log("Only this computer can connect. Add --lan to let phones join.");
  }

  console.log(store ? `Rooms are kept in ${chosen.data} and continue after a restart.` : "Rooms are kept in memory and end with this process.");
  if (server.relay.stats.rooms > 0) console.log(`${server.relay.stats.rooms} earlier rooms are waiting for their hosts.`);

  // One JSON object per line. It holds totals only, never codes, members or messages.
  if (chosen.stats) setInterval(() => console.log(JSON.stringify(server.metrics())), 10_000).unref();

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1);
      stopping = true;
      void server.close().then(() => process.exit(0));
    });
  }
}

main().catch((error) => {
  const known = error instanceof UsageError || ["EADDRINUSE", "EACCES"].includes(error?.code);
  console.error(known ? `${error.message}${error instanceof UsageError ? "\nRun connkit --help for usage." : ""}` : error);
  process.exitCode = 1;
});
