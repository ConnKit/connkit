import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { MemoryStore, type Store } from "@connkit/core";
import { createClient, type HostRoom, type Poll } from "@connkit/sdk";
import { proxy } from "../e2e/proxy.ts";
import { startServer } from "../../apps/local/src/server.ts";
import { SqliteStore } from "@connkit/store-sqlite";

type App = { input: { point: null }; output: { total: number }; state: { round: number }; checkpoint: { round: number; pad?: string } };
const cli = join(import.meta.dirname, "../../apps/local/dist/cli.js");
const at = (port: number, schema = 1) => createClient<App>({ appId: "quiz", endpoint: `http://127.0.0.1:${port}`, checkpoint: { schema } });

async function folder(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "connkit-restart-"));
  t.after(() => rm(directory, { recursive: true }));
  return directory;
}
async function until(what: string, done: () => boolean) {
  for (const end = performance.now() + 15_000; !done(); await sleep(5)) if (performance.now() > end) throw new Error(`Never happened: ${what}`);
}

test("a relay that is killed keeps the room on disk, and a second host finishes with the same phones", async (t) => {
  const directory = await folder(t);
  const data = join(directory, "rooms.db");
  let child: ChildProcess;
  const start = async (port: number) => {
    child = spawn(process.execPath, [cli, "serve", directory, "--port", String(port), "--data", data]);
    let out = "";
    child.stdout!.on("data", (text) => void (out += text));
    await until("start", () => /Rooms are kept in .* and continue after a restart/.test(out) && /localhost:\d+/.test(out));
    return Number(/localhost:(\d+)/.exec(out)![1]);
  };
  const port = await start(0);
  const ends: (() => void)[] = [];
  t.after(async () => {
    for (const end of ends) end(); // While there is someone to confirm it, or they would keep trying.
    await sleep(100);
    child.kill();
  });

  const wifi = await proxy(port); // Between the first host and the relay.
  t.after(() => wifi.close());
  const first = await at(Number(new URL(wifi.origin).port)).host();
  ends.push(() => first.close());
  let closed: string | undefined;
  first.onClose(({ code }) => void (closed = code));
  const phones = await Promise.all([1, 2].map(() => at(port).join(first.code)));
  ends.push(() => phones.forEach((phone) => phone.leave()));
  assert.equal(first.durability, "disk");
  const recovery = await first.recoveryCode();
  await first.setState({ round: 4 });
  const poll = await first.createPoll({ prompt: "?", choices: ["a", "b"], durationMs: 60_000 });
  await until("the poll", () => phones.every(({ questions }) => questions.length === 1));
  await phones[0]!.questions[0]!.submit("a");
  await first.checkpoint({ round: 4 }); // Acknowledged, so it is on disk whatever happens next.
  wifi.cut();
  child!.kill("SIGKILL");
  await until("the loss", () => phones.every(({ connected }) => !connected));

  await start(port);
  await until("the return", () => phones.every(({ connected }) => connected));
  // A page of another version gets in, but cannot go on.
  const outdated = await at(port, 2).adopt(first.code, recovery);
  await assert.rejects(outdated.getCheckpoint(), { code: "INCOMPATIBLE" });
  await assert.rejects(outdated.ready(), { code: "NOT_RESTORED" });
  // It may offer to hand on, which spares the next device the wait for its time to run out.
  const second: HostRoom<App> = await at(port).adopt(first.code, await outdated.transfer());
  ends.push(() => second.close());
  assert.deepEqual([(await second.getCheckpoint())!.data, second.state, [...second.players.keys()]], [{ round: 4 }, { round: 4 }, ["p1", "p2"]]);
  await second.ready();
  await until("the host", () => phones.every(({ hostOnline }) => hostOnline));
  assert.deepEqual(phones.map(({ id, state, questions }) => [id, state, questions[0]!.submitted.length]), [["p1", { round: 4 }, 1], ["p2", { round: 4 }, 0]]);
  await phones[1]!.questions[0]!.submit("a");
  assert.deepEqual(await ((await second.collections.get(poll.id)) as Poll).close(), { counts: { a: 2, b: 0 }, total: 2, final: true });
  wifi.restore();
  await until("the refusal", () => closed !== undefined);
  assert.deepEqual([closed, second.connected], ["STALE_HOST", true]);
  if (process.platform !== "win32") assert.equal((await stat(data)).mode & 0o777, 0o600);
});

test("a code entered while the relay restarts leads into the room once the host is back", async (t) => {
  const path = join(await folder(t), "rooms.db");
  const start = (port: number) => startServer({ port, host: "127.0.0.1", store: new SqliteStore(path) });
  const first = await start(0);
  const { port } = first;
  const room = await at(port).host();
  const joins: string[] = [];
  room.onJoin(({ id }) => void joins.push(id));
  await first.close();
  const joining = at(port).join(room.code); // Nothing listens.
  await sleep(400);
  const second = await start(port);
  t.after(async () => {
    room.close(); // While there is someone to tell, or it would keep trying.
    await sleep(50);
    await second.close();
  });
  const phone = await joining;
  await until("the player at the host", () => joins.length > 0);
  await sleep(50);
  assert.deepEqual([joins, phone.hostOnline], [[phone.id], true]);
});

test("a room that is ended as the relay stops is gone once it is back, also if the relay never read it", async (t) => {
  const path = join(await folder(t), "rooms.db");
  const start = (port: number) => startServer({ port, host: "127.0.0.1", store: new SqliteStore(path) });
  const first = await start(0);
  const { port } = first;
  const room = await at(port).host();
  const closing = first.close(); // Lets go of its rooms at once, so the next frame comes too late.
  room.close();
  await closing;
  const second = await start(port);
  t.after(() => second.close());
  assert.equal(second.relay.stats.rooms, 1);
  await until("the end", () => second.relay.stats.rooms === 0);
});

test("a code entered while the room moves between two running relays leads to the new one", async (t) => {
  // Outlives the relays, as a database does.
  const store: Store = Object.assign(new MemoryStore(), { durability: "disk", close() {} } as const);
  const [from, to] = [await startServer({ port: 0, host: "127.0.0.1", store }), await startServer({ port: 0, host: "127.0.0.1", store })];
  let owner: number | undefined = from.port;
  let refused = 0;
  // Sends requests to the relay that has the room, and says that it is moving while none has.
  const router = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (owner === undefined) {
      refused++;
      return void res.writeHead(503, { connection: "close" }).end('{"code":"ROOM_MOVING","retryable":true}');
    }
    const answer = await fetch(`http://127.0.0.1:${owner}${req.url}`, { method: "POST", headers: { "content-type": "application/json" }, body });
    const seat = await answer.json() as { relayUrl?: string };
    if (seat.relayUrl) seat.relayUrl = `ws://127.0.0.1:${owner}${seat.relayUrl}`;
    res.writeHead(answer.status, { connection: "close" }).end(JSON.stringify(seat));
  }).listen(0, "127.0.0.1");
  await once(router, "listening");
  const { port } = router.address() as AddressInfo;

  const room = await at(port).host();
  t.after(async () => {
    room.close();
    await sleep(50);
    router.close();
    await Promise.all([from.close(), to.close()]);
  });
  const joins: string[] = [];
  room.onJoin(({ id }) => void joins.push(id));
  const early = await at(port).join(room.code);
  owner = undefined;
  await from.close();
  const joining = at(port).join(room.code);
  await until("refusals", () => refused >= 3);
  assert.deepEqual(to.relay.restore([room.sessionId]).map(({ outcome }) => outcome), ["restored"]);
  owner = to.port;
  const phone = await joining;
  await until("everyone", () => room.connected && early.connected && joins.length === 2);
  assert.deepEqual([joins, to.relay.rooms.map(({ players }) => players)], [[early.id, phone.id], [2]]);
});

test("the largest checkpoint fits through a host's connection, a larger one is refused before it is sent", async (t) => {
  const server = await startServer({ port: 0, host: "127.0.0.1" });
  const room = await at(server.port).host();
  t.after(async () => {
    room.close();
    await sleep(50);
    await server.close();
  });
  assert.equal(room.durability, "memory");
  const pad = "x".repeat(256 * 1024 - 20);
  assert.equal(JSON.stringify({ round: 1, pad }).length, 256 * 1024);
  await room.checkpoint({ round: 1, pad });
  assert.equal((await room.getCheckpoint())!.data.pad!.length, pad.length);
  await assert.rejects(room.checkpoint({ round: 1, pad: `${pad}x` }), { code: "TOO_LARGE" });
  await assert.rejects(room.setState({ round: 1, pad: "x".repeat(33 * 1024) } as any), { code: "TOO_LARGE" });
  assert.equal(room.connected, true);
});

test("committing to disk", async (t) => {
  for (const kind of ["memory", "disk"] as const) {
    const path = join(await folder(t), "rooms.db");
    const server = await startServer({ port: 0, host: "127.0.0.1", ...(kind === "disk" ? { store: new SqliteStore(path) } : {}) });
    const client = at(server.port);
    const room = await client.host({ maxPlayers: 100 });
    const phones = await Promise.all(Array.from({ length: 100 }, () => client.join(room.code)));
    const poll = await room.createPoll({ prompt: "?", choices: ["a", "b"], durationMs: 60_000 });
    await until("the poll", () => phones.every(({ questions }) => questions.length === 1));
    const started = performance.now();
    await Promise.all(phones.map(({ questions }, i) => questions[0]!.submit(i % 3 ? "a" : "b")));
    const took = performance.now() - started;
    for (let i = 0; i < 50; i++) await room.checkpoint({ round: i, pad: "x".repeat(20_000) });
    assert.deepEqual((await poll.close()).counts, { a: 66, b: 34 });
    const { p50, p99, max } = server.metrics().commitMs as any;
    t.diagnostic(`${kind}: 100 votes at once confirmed after ${took.toFixed(0)} ms; commits p50 ${p50} ms, p99 ${p99} ms, max ${max} ms`);
    room.close();
    await sleep(20);
    phones.forEach((phone) => phone.leave());
    await server.close();
  }
});
