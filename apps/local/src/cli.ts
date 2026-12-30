#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { renderUnicodeCompact } from "uqr";
import { lanAddresses } from "./lan.ts";
import { startServer } from "./server.ts";

const USAGE = `Usage: connkit serve <folder> [options]

Serves the static apps in <folder> and the relay they connect to. The folder's
own index.html is the host page. A join/ folder inside it is the player page.

Options
  --port <number>      Port to listen on (default 4000)
  --lan                Accept connections from other devices on the network
  --address <ip>       With --lan, the address to show in links and QR codes
  --stats              Print load, queue and timing figures every 10 seconds
  -h, --help           Show this help
`;

class UsageError extends Error {}

function options() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        port: { type: "string", default: "4000" }, lan: { type: "boolean", default: false },
        address: { type: "string" }, stats: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) return undefined;
    const [command, directory, ...rest] = positionals;
    if (command !== "serve" || directory === undefined || rest.length > 0) throw new UsageError("Expected: connkit serve <folder>");
    const port = Number(values.port);
    if (!/^\d+$/.test(values.port) || port > 65535) throw new UsageError(`Not a port: ${values.port}`);
    if (values.address !== undefined && !values.lan) throw new UsageError("--address only applies with --lan");
    if (values.address !== undefined && !isIPv4(values.address)) throw new UsageError(`Not an IPv4 address: ${values.address}`);
    return { directory, port, lan: values.lan, address: values.address, stats: values.stats };
  } catch (error) {
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      throw new UsageError((error as Error).message);
    }
    throw error;
  }
}

const exists = (path: string, kind: "isFile" | "isDirectory") => stat(path).then((info) => info[kind](), () => false);

async function main(): Promise<void> {
  const chosen = options();
  if (!chosen) return void process.stdout.write(USAGE);
  const { directory, port, lan } = chosen;
  if (!(await exists(directory, "isDirectory"))) throw new UsageError(`Not a folder: ${directory}. Has it been built?`);

  const addresses = chosen.address ? [chosen.address] : lanAddresses(networkInterfaces());
  if (lan && addresses.length === 0) throw new UsageError("No network address found. Connect to a network or pass --address.");
  const server = await startServer({
    directory, port, host: lan ? "0.0.0.0" : "127.0.0.1",
    ...(lan ? { joinOrigin: (bound: number) => `http://${addresses[0]}:${bound}` } : {}),
  });

  const local = `http://localhost:${server.port}`;
  console.log(`Host page   ${local}/`);
  if (await exists(join(directory, "join", "index.html"), "isFile")) {
    const player = `${lan ? `http://${addresses[0]}:${server.port}` : local}/join/`;
    console.log(`Player page ${player}`);
    if (lan) console.log(`\n${renderUnicodeCompact(player, { border: 2 })}\n`);
  }
  if (lan) {
    if (addresses.length > 1) console.log(`Other addresses: ${addresses.slice(1).join(", ")}. Choose one with --address.`);
    console.log("Open to every device on this network, without encryption. Use a network you trust.");
  } else {
    console.log("Only this computer can connect. Add --lan to let phones join.");
  }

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
