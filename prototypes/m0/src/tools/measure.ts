import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { build } from "esbuild";
import { encode } from "../client/colyseus-codec.ts";
import { environment } from "./environment.ts";
import { m0 } from "./paths.ts";
import { enter, type Adapter } from "./plain.ts";
import { serve, type ServerProcess } from "./process.ts";

const run = promisify(execFile);
const ADAPTERS = ["ws", "colyseus"] as const;
const each = async <T>(fn: (adapter: Adapter) => Promise<T>) =>
  Object.fromEntries(await Promise.all(ADAPTERS.map(async (adapter) => [adapter, await fn(adapter)] as const)));
const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

const sizes = (code: Uint8Array) => ({ minified: code.length, gzip: gzipSync(code, { level: 9 }).length, brotli: brotliCompressSync(code).length });

/** Client adapter with everything it needs, excluding the demo page. */
async function clientBundles() {
  const bundle = async (entry: string) => {
    const { outputFiles } = await build({
      entryPoints: [m0(entry)], bundle: true, minify: true, format: "esm", target: "es2022", platform: "browser", write: false,
    });
    return sizes(outputFiles[0]!.contents);
  };
  return {
    ws: await bundle("src/client/ws.ts"),
    colyseusSdk: await bundle("src/client/colyseus.ts"),
    colyseusHandWrittenCodecOnly: await bundle("src/client/colyseus-codec.ts"),
  };
}

const DEPENDENCIES: Record<Adapter, string[]> = {
  ws: ["ws"], colyseus: ["@colyseus/core", "@colyseus/schema", "@colyseus/ws-transport", "express"],
};

async function installFootprint(adapter: Adapter) {
  const { dependencies } = JSON.parse(await readFile(m0("package.json"), "utf8"));
  const dir = await mkdtemp(join(tmpdir(), "connkit-m0-"));
  try {
    const wanted = Object.fromEntries(DEPENDENCIES[adapter].map((name) => [name, dependencies[name]]));
    await writeFile(join(dir, "package.json"), JSON.stringify({ private: true, dependencies: wanted }));
    await run("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir });
    const lock = JSON.parse(await readFile(join(dir, "node_modules/.package-lock.json"), "utf8"));
    const files = (await readdir(join(dir, "node_modules"), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    let bytes = 0;
    for (const file of files) bytes += (await stat(join(file.parentPath, file.name))).size;
    return {
      direct: DEPENDENCIES[adapter], packages: Object.keys(lock.packages).length, files: files.length, bytes,
      nativeBinaries: files.filter((file) => file.name.endsWith(".node")).length,
    };
  } finally {
    await rm(dir, { recursive: true });
  }
}

/** A single file, copied nowhere near node_modules and started with no network. */
async function lanPackage(adapter: Adapter) {
  const dir = await mkdtemp(join(tmpdir(), "connkit-m0-"));
  try {
    const outfile = join(dir, "relay.mjs");
    await build({
      entryPoints: [m0("src/serve.ts")], outfile, bundle: true, minify: true, format: "esm", platform: "node", target: "node24",
      external: [adapter === "ws" ? "./colyseus/*" : "./ws/*"], logLevel: "error",
      banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
    });
    const code = await readFile(outfile);
    const probe = `
      node "$0" --adapter ${adapter} --port 4999 > "$1/out" 2> "$1/err" & pid=$!
      for i in $(seq 50); do
        out=$(curl -s -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:4999/v1/apps/buzzer/rooms) && break; sleep 0.1
      done
      kill $pid; echo "$out"; cat "$1/err" >&2`;
    const { stdout, stderr } = await run("bash", [m0("src/tools/offline.sh"), "bash", "-c", probe, outfile, dir], { cwd: dir });
    return { ...sizes(code), startsOfflineWithoutNodeModules: stdout.includes('"ticket"'), stderr: stderr.trim() };
  } finally {
    await rm(dir, { recursive: true });
  }
}

type Memory = NodeJS.MemoryUsage;
const ask = <T>(relay: ServerProcess, question: "memory" | "cpu"): Promise<T> => new Promise((resolve) => {
  relay.child.once("message", (message) => resolve(message as T));
  relay.child.send(question);
});
const memory = (relay: ServerProcess) => ask<Memory>(relay, "memory"); // Forces GC first.
const cpu = (relay: ServerProcess) => ask<NodeJS.CpuUsage>(relay, "cpu");

/** Marginal retained memory after forced GC, first per room with only a host, then per added participant. */
async function memoryTrial(adapter: Adapter, rooms = 300, participants = 4) {
  const relay = await serve(adapter, [], undefined, ["--expose-gc"]);
  const warm = await enter(adapter, relay.origin);
  const base = await memory(relay);
  const codes: string[] = [];
  const clients = [warm.client];
  for (let i = 0; i < rooms; i++) {
    const host = await enter(adapter, relay.origin);
    codes.push(host.found.code!);
    clients.push(host.client);
  }
  await sleep(250);
  const hosts = await memory(relay);
  for (const code of codes) {
    const joined = await Promise.all(Array.from({ length: participants }, () => enter(adapter, relay.origin, code)));
    clients.push(...joined.map((entry) => entry.client));
  }
  await sleep(250);
  const full = await memory(relay);
  const kib = (after: Memory, before: Memory, key: "heapUsed" | "rss", n: number) => round((after[key] - before[key]) / 1024 / n);
  for (const client of clients) client.terminate();
  await relay.stop();
  return {
    baseRssMiB: round(base.rss / 2 ** 20, 1), baseHeapMiB: round(base.heapUsed / 2 ** 20, 1),
    heapKiBPerHostOnlyRoom: kib(hosts, base, "heapUsed", rooms), rssKiBPerHostOnlyRoom: kib(hosts, base, "rss", rooms),
    heapKiBPerParticipant: kib(full, hosts, "heapUsed", rooms * participants), rssKiBPerParticipant: kib(full, hosts, "rss", rooms * participants),
  };
}

/** Loopback time from participant send to host receive, and from host broadcast to the last phone. */
async function latencyTrial(adapter: Adapter, rooms = 10, participants = 40, seconds = 5) {
  const relay = await serve(adapter);
  const inputs: number[] = [];
  const fanouts: number[] = [];
  let expected = 0;
  let received = 0;
  const groups = [];
  for (let r = 0; r < rooms; r++) {
    const host = await enter(adapter, relay.origin);
    const players = await Promise.all(Array.from({ length: participants }, () => enter(adapter, relay.origin, host.found.code)));
    groups.push({ host, players });
  }
  const arrivals = new Map<number, number>();
  for (const { host, players } of groups) {
    host.client.frames.push = (...frames) => {
      for (const frame of frames) if (frame.event === "buzz") inputs.push(performance.now() - (frame.data as { t: number }).t);
      return 0;
    };
    for (const { client } of players) {
      client.frames.push = (...frames) => {
        for (const frame of frames) {
          if (frame.event !== "open") continue;
          const { t } = frame.data as { t: number };
          received++;
          const count = (arrivals.get(t) ?? 0) + 1;
          arrivals.set(t, count);
          if (count === participants) fanouts.push(performance.now() - t);
        }
        return 0;
      };
    }
  }
  const pad = "x".repeat(200); // About 256 B with the other fields.
  const before = await cpu(relay);
  const perTick = rooms * participants / 20;
  const senders = groups.flatMap(({ players }) => players.map((entry) => entry.client));
  const started = performance.now();
  let sent = 0;
  let overdue = 0;
  for (let tick = 0; tick < seconds * 40; tick++) {
    const due = started + tick * 25;
    await sleep(Math.max(0, due - performance.now()));
    overdue = Math.max(overdue, performance.now() - due);
    for (let i = 0; i < perTick; i++) {
      senders[sent++ % senders.length]!.send({ v: 1, op: "send", event: "buzz", data: { t: performance.now(), pad } });
    }
    if (tick % 20 === 0) {
      for (const { host } of groups) {
        host.client.send({ v: 1, op: "send", to: "all", event: "open", data: { t: performance.now(), pad } });
        expected += participants;
      }
    }
  }
  await sleep(500);
  const after = await cpu(relay);
  await relay.stop();
  const percentiles = (values: number[]) => {
    const sorted = values.toSorted((a, b) => a - b);
    const at = (q: number) => round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!, 3);
    return { samples: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
  };
  return {
    lostInputs: sent - inputs.length, lostBroadcasts: expected - received, generatorWorstDelayMs: round(overdue),
    inputMs: percentiles(inputs), broadcastToLastMs: percentiles(fanouts),
    serverCpuMs: Math.round((after.user + after.system - before.user - before.system) / 1000),
  };
}

async function wireBytes() {
  const { steps } = JSON.parse(await readFile(m0("fixtures/buzzer.json"), "utf8"));
  const bytes = (frame: any) => ({ jsonText: Buffer.byteLength(JSON.stringify(frame)), colyseus: encode(frame).length });
  const pick = (name: string) => steps.find((step: any) => step.name === name);
  return {
    note: "WebSocket payload bytes, without frame headers. Colyseus sends no hello.",
    inputFromParticipant: bytes(pick("input").send), inputAtHost: bytes(pick("input").expect.host[0]),
    broadcastAtParticipant: bytes(pick("broadcast").expect.p1[0]), targetedAtParticipant: bytes(pick("targeted-response").expect.p1[0]),
    rejection: bytes(pick("participant-target-rejected").expect.p2[0]),
  };
}

/** Non-blank lines that are not only a comment. */
async function codeLines() {
  const count = async (...files: string[]) => {
    let lines = 0;
    for (const file of files) {
      const text = (await readFile(m0("src", file), "utf8")).replace(/^\s*\/\*\*?[\s\S]*?\*\/\s*$/gm, "");
      lines += text.split("\n").filter((line) => line.trim() && !line.trim().startsWith("//")).length;
    }
    return lines;
  };
  return {
    sharedByBoth: await count("shared/protocol.ts", "shared/router.ts", "shared/http.ts", "shared/ports.ts", "shared/options.ts", "client/connection.ts"),
    ws: { server: await count("ws/relay.ts"), translation: 0, browserClient: await count("client/ws.ts") },
    colyseus: {
      server: await count("colyseus/relay.ts"), translation: await count("colyseus/translate.ts"),
      browserClient: await count("client/colyseus.ts"), codecWithoutSdk: await count("client/colyseus-codec.ts"),
    },
  };
}

console.log("sizes and packaging");
const [bundles, install, lan, wire, lines] = await Promise.all([
  clientBundles(), each(installFootprint), each(lanPackage), wireBytes(), codeLines(),
]);

// Timing-sensitive work runs alone, alternating so drift affects both prototypes.
console.log("startup");
const startup: Record<Adapter, number[]> = { ws: [], colyseus: [] };
for (let i = 0; i < 5; i++) {
  for (const adapter of ADAPTERS) {
    const relay = await serve(adapter);
    startup[adapter].push(round(relay.startupMs, 0));
    await relay.stop();
  }
}
console.log("latency");
const latency: Record<Adapter, Awaited<ReturnType<typeof latencyTrial>>[]> = { ws: [], colyseus: [] };
for (let i = 0; i < 2; i++) for (const adapter of ADAPTERS) latency[adapter].push(await latencyTrial(adapter));

// Heap and RSS deltas do not depend on speed, so the two prototypes can share this phase.
console.log("memory");
const trials: Record<Adapter, Awaited<ReturnType<typeof memoryTrial>>[]> = { ws: [], colyseus: [] };
for (let i = 0; i < 3; i++) await Promise.all(ADAPTERS.map(async (adapter) => trials[adapter].push(await memoryTrial(adapter))));

const results = {
  environment: environment(),
  clientBundleBytes: bundles, serverInstall: install, lanSingleFile: lan, codeLines: lines, wireBytes: wire,
  startupMs: Object.fromEntries(ADAPTERS.map((adapter) => [adapter, { median: median(startup[adapter]), runs: startup[adapter] }])),
  memory: { workload: "300 rooms, then 4 participants in each. Three trials after forced GC.", ...trials },
  latency: { workload: "10 rooms x 40 participants, 2 inputs/s each, 2 broadcasts/s per room, 5 s. Load generator on the same machine. Two trials.", ...latency },
};
await writeFile(m0("results/measurements.json"), JSON.stringify(results, null, 2) + "\n");
const { environment: _, ...shown } = results;
console.log(JSON.stringify(shown, null, 1));
process.exit(0);
