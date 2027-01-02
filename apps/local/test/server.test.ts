import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { FakeClock } from "@connkit/core/testing";
import { startServer, type ServerOptions } from "../src/server.ts";

async function serve(t: TestContext, options: Partial<ServerOptions> = {}) {
  const server = await startServer({ port: 0, host: "127.0.0.1", ...options });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: string | object = {}, type = "application/json") => {
    const response = await fetch(origin + path, {
      method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) as any };
  };
  const dial = (path = "/v1/relay") => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${path}`);
    socket.on("error", () => {});
    const frames: any[] = [];
    socket.on("message", (data) => void frames.push(JSON.parse(data.toString())));
    const closed = new Promise<[number, string]>((resolve) => socket.once("close", (code, reason) => resolve([code, reason.toString()])));
    return { socket, frames, closed, open: new Promise((resolve) => socket.once("open", resolve)) };
  };
  const enter = async (code?: string) => {
    const { body } = await post(`/v1/apps/quiz/${code ? "joins" : "rooms"}`, code ? { code } : {});
    return greet(body);
  };
  const greet = async (body: { ticket: string; code?: string }) => {
    const peer = dial();
    await peer.open;
    peer.socket.send(JSON.stringify({ v: 1, op: "hello", ticket: body.ticket }));
    while (!peer.frames.length) await sleep(1);
    const { session, resume } = peer.frames[0];
    return { ...peer, code: body.code as string, again: async () => greet((await post(`/v1/sessions/${session}/resume`, { credential: resume })).body) };
  };
  return { server, origin, post, dial, enter };
}

test("discovery validates requests", async (t) => {
  const { server, origin, post } = await serve(t);
  const created = await post("/v1/apps/quiz/rooms", { maxPlayers: 5 });
  assert.equal(created.status, 200);
  assert.match(created.body.code, /^[2-9A-HJKMNP-TW-Z]{6}$/);
  assert.deepEqual(Object.keys(created.body).sort(), ["code", "relayUrl", "sessionId", "ticket"]);

  const status = async (...args: Parameters<typeof post>) => {
    const { status, body } = await post(...args);
    return [status, body?.code];
  };
  assert.deepEqual(await status("/v1/apps/quiz/joins", { code: created.body.code }), [409, "HOST_AWAY"]);
  assert.deepEqual(await status("/v1/apps/quiz/joins", { code: "ZZZZZZ" }), [404, "NOT_FOUND"]);
  for (const [path, body] of [["rooms", "{"], ["rooms", "[]"], ["rooms", { maxPlayers: "5" }], ["rooms", { maxPlayers: 0 }], ["joins", {}]] as const) {
    assert.deepEqual(await status(`/v1/apps/quiz/${path}`, body), [400, "MALFORMED"]);
  }
  assert.deepEqual(await status("/v1/apps/quiz/rooms", {}, "text/plain"), [400, "MALFORMED"]);
  assert.deepEqual(await status("/v1/apps/quiz/rooms", { pad: "x".repeat(5000) }), [413, "TOO_LARGE"]);
  assert.deepEqual(await status("/v1/apps/Quiz/rooms"), [404, "NOT_FOUND"]);
  assert.deepEqual(await status("/v1/other"), [404, "NOT_FOUND"]);
  const resume = `/v1/sessions/${created.body.sessionId}/resume`;
  assert.deepEqual(await status(resume, {}), [400, "MALFORMED"]);
  assert.deepEqual(await status(resume, { credential: created.body.ticket }), [401, "INVALID_CREDENTIAL"]);
  assert.deepEqual(await status("/v1/sessions/unknown/resume", { credential: "x" }), [410, "EXPIRED"]);
  const ended = server.relay.create("quiz");
  assert.ok(ended.ok);
  const host = server.relay.connect({ send: () => true, ping() {}, close() {}, abort() {} })!;
  host.receive(JSON.stringify({ v: 1, op: "hello", ticket: ended.ticket }));
  host.receive(JSON.stringify({ v: 1, op: "close", requestId: "r1" }));
  assert.deepEqual(await status(`/v1/sessions/${ended.sessionId}/resume`, { credential: "x" }), [410, "CLOSED"]);
  assert.deepEqual(await status("/v1/sessions/a%2Fb/resume", { credential: "x" }), [404, "NOT_FOUND"]);
  assert.equal((await fetch(`${origin}/v1/apps/quiz/rooms`)).status, 405);
  // Whatever else an answer says, older clients go by its status and code.
  const body = async (...args: Parameters<typeof post>) => (await post(...args)).body;
  assert.deepEqual(await body("/v1/apps/quiz/joins", { code: created.body.code }), { code: "HOST_AWAY", retryable: true });
  assert.deepEqual(await body("/v1/apps/quiz/joins", { code: "ZZZZZZ" }), { code: "NOT_FOUND", retryable: false });
  assert.deepEqual(await body("/v1/sessions/unknown/resume", { credential: "x" }), { code: "EXPIRED", retryable: false });
  assert.deepEqual(await body("/v1/apps/quiz/rooms", "{"), { code: "MALFORMED", retryable: false });
});

test("a client that sends no key for joining gets the same answer as ever, one that does is told that it counts", async (t) => {
  const { post, enter } = await serve(t);
  const { code } = await enter();
  const old = await post("/v1/apps/quiz/joins", { code });
  assert.deepEqual([old.status, Object.keys(old.body).sort()], [200, ["relayUrl", "sessionId", "ticket"]]);
  const key = "k".repeat(32);
  assert.equal((await post("/v1/apps/quiz/joins", { code, key })).body.keyed, true);
  for (const bad of ["short", "k".repeat(129), 5]) assert.equal((await post("/v1/apps/quiz/joins", { code, key: bad })).status, 400);
});

test("only files inside the folder are served", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "connkit-files-"));
  t.after(() => rm(base, { recursive: true }));
  const root = join(base, "public");
  await mkdir(join(root, "join"), { recursive: true });
  await mkdir(join(root, "empty"));
  await writeFile(join(base, "secret.txt"), "secret");
  await writeFile(join(root, ".env"), "secret");
  await writeFile(join(root, "index.html"), "host");
  await writeFile(join(root, "join/index.html"), "player");
  await writeFile(join(root, "a b.js"), "script");
  await symlink(join(base, "secret.txt"), join(root, "link.txt"));
  const { origin, server } = await serve(t, { directory: root });

  const get = async (path: string, init?: RequestInit) => {
    const response = await fetch(origin + path, { redirect: "manual", ...init });
    return [response.status, response.headers.get("content-type")?.split(";")[0], await response.text()];
  };
  assert.deepEqual(await get("/"), [200, "text/html", "host"]);
  assert.deepEqual(await get("/join/?code=ABC"), [200, "text/html", "player"]);
  assert.deepEqual(await get("/a%20b.js"), [200, "text/javascript", "script"]);
  assert.deepEqual(await get("/", { method: "HEAD" }), [200, "text/html", ""]);
  assert.equal((await fetch(`${origin}/join`, { redirect: "manual" })).headers.get("location"), "/join/");
  assert.equal((await fetch(`${origin}/join?theme=dark&code=ABC`)).url, `${origin}/join/?theme=dark&code=ABC`);
  assert.equal((await get("/", { method: "DELETE" }))[0], 405);
  for (const path of ["/.env", "/link.txt", "/empty/", "/missing", "/%00", "/%zz", "/%2e%2e/secret.txt", "/join/%2e%2e%2f%2e%2e%2fsecret.txt"]) {
    assert.equal((await get(path))[0], 404, path);
  }
  // fetch() normalizes these away, so send them as written.
  for (const path of ["/../secret.txt", "//join", "/..\\secret.txt"]) {
    const answer = await new Promise<string>((resolve) => {
      const socket = connect(server.port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
      let text = "";
      socket.on("data", (data) => (text += data)).on("close", () => resolve(text));
    });
    assert.ok(!answer.includes("secret\n") && !/location: \/\//i.test(answer) && /^HTTP\/1.1 (404|308)/.test(answer), answer);
  }
});

test("frames over the limit close the socket and binary frames are refused", async (t) => {
  const { enter } = await serve(t);
  const host = await enter();
  host.socket.send(Buffer.from('{"v":1,"op":"ping","t1":1}'));
  while (host.frames.length < 2) await sleep(1);
  assert.equal(host.frames[1].code, "MALFORMED");
  host.socket.send("x".repeat(17 * 1024 + 1));
  assert.equal((await host.closed)[0], 1009);
});

test("socket limits refuse extra connections and recover", async (t) => {
  const { dial } = await serve(t, { sockets: 3, limits: { strangers: 2 } });
  const [a, b] = [dial(), dial()];
  await Promise.all([a.open, b.open]);
  assert.deepEqual(await dial().closed, [1013, "FULL"]); // Too many without a hello.
  const c = dial();
  await c.open;
  assert.deepEqual(await c.closed, [1013, "FULL"]);
  a.socket.close();
  await a.closed;
  await sleep(20);
  const d = dial();
  await d.open;
  d.socket.send("{");
  assert.deepEqual(await d.closed, [4000, "MALFORMED"]);
});

test("the total socket limit answers before the handshake", async (t) => {
  const { dial } = await serve(t, { sockets: 1 });
  const first = dial();
  await first.open;
  const refused = dial();
  const [error] = await new Promise<[Error]>((resolve) => refused.socket.once("error", (reason) => resolve([reason])));
  assert.match(error.message, /503/);
});

test("a client that stops reading is cut off, others keep working and memory is returned", async (t) => {
  const { server, enter } = await serve(t, { queues: { socketBytes: 128 * 1024 }, limits: { hostRate: { perSecond: 1e6, burst: 1e6 }, hostByteRate: { perSecond: 1e9, burst: 1e9 }, egressRate: { perSecond: 1e9, burst: 1e9 } } });
  const host = await enter();
  const slow = await enter(host.code);
  const good = await enter(host.code);
  slow.socket.pause();
  const frame = JSON.stringify({ v: 1, op: "send", to: "all", event: "x", data: "x".repeat(16_000) });
  let peak = 0;
  const departed = () => host.frames.some((sent) => sent.op === "presence" && sent.state === "disconnected");
  let sent = 0;
  for (; sent < 5_000 && !departed(); sent++) {
    host.socket.send(frame);
    if (sent % 10 === 0) await sleep(1);
    peak = Math.max(peak, server.queuedBytes());
  }
  assert.ok(departed(), "slow client was never dropped");
  assert.ok(peak <= 256 * 1024, `peak ${peak}`);
  while (good.frames.length < sent + 1) await sleep(5);
  assert.equal(good.socket.readyState, WebSocket.OPEN);
  assert.equal(server.queuedBytes(), 0);
  const { queue } = server.metrics();
  assert.deepEqual([queue.bytes, queue.dropped, queue.peakSocketBytes <= 128 * 1024], [0, { size: 1, age: 0, total: 0 }, true]);
  slow.socket.terminate();
});

test("a slow client that keeps coming back never holds more than one queue", async (t) => {
  const socketBytes = 256 * 1024;
  const { server, enter } = await serve(t, { queues: { socketBytes }, limits: { hostRate: { perSecond: 1e6, burst: 1e6 }, hostByteRate: { perSecond: 1e9, burst: 1e9 }, egressRate: { perSecond: 1e9, burst: 1e9 } } });
  const host = await enter();
  let slow = await enter(host.code);
  const frame = JSON.stringify({ v: 1, op: "send", to: "all", event: "x", data: "x".repeat(16_000) });
  const dropped = () => server.metrics().queue.dropped.size;
  for (let round = 1; round <= 5; round++) {
    slow.socket.pause();
    for (let sent = 0; dropped() < round; sent++) {
      assert.ok(sent < 5_000, "never dropped");
      host.socket.send(frame);
      if (sent % 10 === 0) await sleep(1);
    }
    const next = await slow.again();
    slow.socket.terminate();
    slow = next;
  }
  await sleep(50);
  const { queue, resumes, sockets } = server.metrics();
  assert.deepEqual([queue.bytes, resumes, sockets], [0, 5, 2]);
  assert.ok(queue.peakBytes <= socketBytes, `peak ${queue.peakBytes}`);
});

test("a queue that stops draining is cut off by age, even when nothing more is sent", async (t) => {
  const { server, enter } = await serve(t, { queues: { ageMs: 1_000, socketBytes: 60 * 2 ** 20 }, limits: { hostRate: { perSecond: 1e6, burst: 1e6 }, hostByteRate: { perSecond: 1e9, burst: 1e9 }, egressRate: { perSecond: 1e9, burst: 1e9 } } });
  const host = await enter();
  const slow = await enter(host.code);
  slow.socket.pause();
  const frame = JSON.stringify({ v: 1, op: "send", to: "all", event: "x", data: "x".repeat(16_000) });
  const departed = () => host.frames.some((sent) => sent.op === "presence" && sent.state === "disconnected");
  // Linux grows both socket buffers to about 10 MB in total, so queue more than it could ever absorb.
  for (let i = 0; i < 2_500; i++) host.socket.send(frame);
  while (server.queuedBytes() < 12 * 2 ** 20) {
    assert.ok(!departed());
    await sleep(1);
  }
  const started = performance.now();
  while (!departed()) await sleep(10);
  assert.ok(performance.now() - started < 4_000);
  assert.equal(server.queuedBytes(), 0);
  assert.equal(server.metrics().queue.dropped.age, 1);
  slow.socket.terminate();
});

/** Sends as fast as the network takes it, whatever the answers are. */
async function flood(socket: WebSocket, ms: number, send: () => void) {
  const end = performance.now() + ms;
  while (performance.now() < end && socket.readyState === WebSocket.OPEN) {
    for (let i = 0; i < 100 && socket.bufferedAmount < 2 ** 21; i++) send();
    await new Promise(setImmediate);
  }
}
const slowly = { perSecond: 128 * 1024, burst: 512 * 1024 };
/** What the relay may have read from one of them after a time. It can be wrong by the chunk and the frame in progress. */
const readable = (ms: number) => slowly.burst + (4 * slowly.perSecond * ms) / 1_000 + 2 * 260 * 1024;

test("a host that ignores refusals is read no faster than its limit allows, and is still heard afterwards", async (t) => {
  const { server, post, dial } = await serve(t, { limits: { hostByteRate: slowly } });
  const { body } = await post("/v1/apps/quiz/rooms");
  const host = dial(body.relayUrl);
  await host.open;
  host.socket.send(JSON.stringify({ v: 1, op: "hello", ticket: body.ticket }));
  while (!host.frames.length) await sleep(1);
  const started = performance.now();
  const frame = JSON.stringify({ v: 1, op: "send", to: "all", event: "x", data: 1, padding: "x".repeat(250_000) });
  await flood(host.socket, 1_000, () => host.socket.send(frame));
  const { byteLimited, rateLimited, paused } = server.metrics();
  const allowed = readable(performance.now() - started);
  assert.ok(byteLimited > 0 && paused > 0);
  assert.ok((byteLimited + rateLimited) * frame.length <= allowed, `${byteLimited + rateLimited} frames`);
  host.socket.terminate();
  while (server.metrics().sockets > 0) await sleep(5);
  const back = dial(body.relayUrl);
  await back.open;
  const again = await post(`/v1/sessions/${host.frames[0].session}/resume`, { credential: host.frames[0].resume });
  back.socket.send(JSON.stringify({ v: 1, op: "hello", ticket: again.body.ticket }));
  back.socket.send(JSON.stringify({ v: 1, op: "close", requestId: "c" }));
  await back.closed;
  assert.equal(server.relay.stats.rooms, 0);
});

test("a participant's transport pings are read no faster than its limit allows either", async (t) => {
  const { enter } = await serve(t, { limits: { participantByteRate: slowly } });
  const { socket } = await enter((await enter()).code);
  let pongs = 0;
  socket.on("pong", () => void pongs++);
  const started = performance.now();
  await flood(socket, 1_000, () => socket.ping("x".repeat(100)));
  // Each counts 512 bytes more than it has.
  assert.ok(pongs > 0 && pongs * 618 <= readable(performance.now() - started), `${pongs} pongs`);
  socket.terminate();
});

test("a socket that is not admitted, or has said no hello, cannot go on sending", async (t) => {
  const { server, dial } = await serve(t, { limits: { strangers: 1 } });
  const stranger = dial();
  await stranger.open;
  let pongs = 0;
  stranger.socket.on("pong", () => void pongs++);
  const started = performance.now();
  await flood(stranger.socket, 1_000, () => stranger.socket.ping("x".repeat(100)));
  assert.ok(pongs * 618 < (2 + 2 * (performance.now() - started) / 1_000) * 17 * 1024 + 6 * 64 * 1024, `${pongs} pongs`); // Small ones cost 6 times their size.

  // One too many. It does not care that it was refused.
  const refused = connect(server.port, "127.0.0.1", () => refused.write("GET /v1/relay HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n"));
  let gone = false;
  refused.on("error", () => {}).on("close", () => void (gone = true));
  await new Promise((resolve) => refused.once("data", resolve));
  const frame = Buffer.alloc(8 + 4_096); // A binary frame with a mask of zeros.
  frame.set([0x82, 0xfe, 4_096 >> 8, 0]);
  const refusedAt = performance.now();
  while (!gone && performance.now() - refusedAt < 2_000) {
    refused.write(frame);
    await sleep(5);
  }
  assert.ok(gone); // It would have had 3 s to close in order.
  assert.equal(server.metrics().sockets, 1);
  stranger.socket.terminate();
});

test("no seat is promised that has no socket left for it", async (t) => {
  const { server, post, enter } = await serve(t, { sockets: 3 });
  const host = await enter();
  const other = await enter();
  assert.equal((await post("/v1/apps/quiz/joins", { code: host.code })).status, 200);
  const refused = await post("/v1/apps/quiz/joins", { code: host.code });
  assert.deepEqual([refused.status, refused.body.code, server.relay.stats.tickets], [503, "BUSY", 1]);
  other.socket.close();
  await other.closed;
  while (server.metrics().sockets > 1) await sleep(1);
  assert.equal((await post("/v1/apps/quiz/joins", { code: host.code })).status, 200);
});

test("a member can return even when no seat is left for newcomers, and heartbeats need no page", async (t) => {
  const { server, post, enter } = await serve(t, { sockets: 3, limits: { heartbeatMs: 20, silenceMs: 1_000 } });
  const host = await enter();
  const player = await enter(host.code);
  const idle = await enter(host.code);
  assert.equal((await post("/v1/apps/quiz/joins", { code: host.code })).body.code, "BUSY");
  player.socket.close();
  await player.closed;
  while (server.metrics().sockets > 2) await sleep(1);
  const back = await player.again();
  assert.equal(back.frames[0].id, "p1");

  idle.socket.pause(); // Stops answering, as a phone out of range does.
  while (server.metrics().silent === 0) await sleep(10);
  await sleep(1_200);
  assert.deepEqual([server.metrics().silent, server.metrics().timing], [1, { ...server.metrics().timing, sockets: 2, measured: 2 }]);
  assert.deepEqual(host.frames.at(-1), { v: 1, op: "presence", member: "p2", state: "disconnected" });
  idle.socket.terminate();
});

test("a request still arriving during shutdown leaves nothing behind", async () => {
  const clock = new FakeClock();
  const server = await startServer({ port: 0, host: "127.0.0.1", clock });
  const socket = connect(server.port, "127.0.0.1");
  socket.on("error", () => {});
  let answer = "";
  socket.on("data", (data) => (answer += data));
  const ended = new Promise((resolve) => socket.once("close", resolve));
  socket.write("POST /v1/apps/quiz/rooms HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{");
  const stranger = new WebSocket(`ws://127.0.0.1:${server.port}/v1/relay`);
  await new Promise((resolve) => stranger.once("open", resolve));
  const closing = server.close();
  socket.write("}");
  await Promise.all([closing, ended]);
  assert.match(answer, /^HTTP\/1\.1 500/);
  assert.deepEqual(server.relay.stats, { rooms: 0, tickets: 0, strangers: 0 });
  assert.equal(clock.pending, 0);
});

test("closing the server tells everyone why and finishes promptly", async () => {
  const server = await startServer({ port: 0, host: "127.0.0.1" });
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/relay`);
  await new Promise((resolve) => socket.once("open", resolve));
  const { body } = await fetch(`http://127.0.0.1:${server.port}/v1/apps/quiz/rooms`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    .then(async (response) => ({ body: await response.json() as any }));
  const closed = new Promise((resolve) => socket.once("close", (code, reason) => resolve([code, reason.toString()])));
  socket.send(JSON.stringify({ v: 1, op: "hello", ticket: body.ticket }));
  await new Promise((resolve) => socket.once("message", resolve));
  await server.close();
  assert.deepEqual(await closed, [4000, "CLOSED"]);
});
