import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient, ConnKitError, type HostRoom } from "@connkit/sdk";
import { WebSocketServer } from "ws";
import { startServer, type RunningServer } from "../../apps/local/src/server.ts";

type Quiz = {
  input: { buzz: { round: number }; name: string };
  output: { open: { round: number }; accepted: { id: string } };
};

let server: RunningServer;
let endpoint: string;
before(async () => {
  server = await startServer({ port: 0, host: "127.0.0.1", joinOrigin: (port) => `http://192.0.2.7:${port}` });
  endpoint = `http://127.0.0.1:${server.port}`;
});
after(() => server.close());

const app = (options = {}) => createClient<Quiz>({ appId: "quiz", endpoint, ...options });

/** Resolves with the arguments of the next call to a subscription. */
const next = <T extends unknown[]>(subscribe: (listener: (...args: T) => void) => () => void): Promise<T> =>
  new Promise((resolve) => {
    const stop = subscribe((...args) => {
      stop();
      resolve(args);
    });
  });
const rejects = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error) => error instanceof ConnKitError && error.code === code);

async function enter(room: HostRoom<Quiz>, client = app()) {
  const joined = next<[any]>((listener) => room.onJoin(listener));
  const participant = await client.join(room.code);
  const [player] = await joined;
  return { participant, player };
}

test("a round: join, broadcast, input with timing, private reply, leave", async () => {
  const room = await app().host();
  const a = await enter(room);
  const b = await enter(room);
  assert.deepEqual([...room.players.keys()], [a.participant.id, b.participant.id]);
  assert.equal(room.players.get(a.participant.id), a.player);

  const opened = [a, b].map(({ participant }) => next((listener) => participant.on("open", listener)));
  assert.equal(room.broadcast("open", { round: 1 }), "SENT");
  assert.deepEqual(await Promise.all(opened), [[{ round: 1 }], [{ round: 1 }]]);

  const leaked: unknown[] = [];
  b.participant.on("accepted", (data) => void leaked.push(data));
  room.on("buzz", (player, { round }, timing) => {
    assert.deepEqual([round, timing.seq, timing.epoch], [1, 1, 1]);
    player.send("accepted", { id: "x" });
  });
  const accepted = next((listener) => a.participant.on("accepted", listener));
  a.participant.send("buzz", { round: 1 });
  assert.deepEqual(await accepted, [{ id: "x" }]);

  const left = next<[any]>((listener) => room.onLeave(listener));
  a.participant.leave();
  assert.equal((await left)[0], a.player);
  assert.equal(a.participant.send("buzz", { round: 1 }), "DISCONNECTED");
  assert.deepEqual([[...room.players.keys()], leaked], [[b.participant.id], []]);
  room.close();
});

test("frames sent in the same instant as the welcome are not missed", async () => {
  const room = await app().host();
  room.onJoin((player) => void player.send("open", { round: 7 }));
  const participant = await app().join(room.code);
  assert.deepEqual(await next((listener) => participant.on("open", listener)), [{ round: 7 }]);
  room.close();
});

test("runtime validation drops bad data on both sides and names the event", async () => {
  const strict = app({
    validate: {
      input: { buzz: (data: any) => { if (typeof data?.round !== "number") throw new Error(); return { round: data.round }; } },
      output: { open: (data: any) => { if (typeof data?.round !== "number") throw new Error(); return data; } },
    },
  });
  const room = await strict.host();
  const { participant, player } = await enter(room, strict);
  const seen: unknown[] = [];
  room.on("buzz", (_, data) => void seen.push(data));

  const refused = next<[ConnKitError]>((listener) => room.onError(listener));
  participant.send("buzz", { round: "1" } as any);
  assert.deepEqual((({ code, event }) => [code, event])((await refused)[0]), ["INVALID_DATA", "buzz"]);
  const valid = next((listener) => room.on("buzz", listener));
  participant.send("buzz", { round: 2, extra: true } as any);
  await valid;
  assert.deepEqual(seen, [{ round: 2 }]);

  const atPlayer = next<[ConnKitError]>((listener) => participant.onError(listener));
  player.send("open", null);
  assert.equal((await atPlayer)[0].event, "open");
  assert.ok(room.connected && participant.connected);
  room.close();
});

test("application events may use names from Object and from the SDK", async () => {
  const loose = createClient<{ input: Record<string, unknown>; output: Record<string, unknown> }>({ appId: "quiz", endpoint });
  const room = await loose.host();
  const participant = await loose.join(room.code);
  const system: unknown[] = [];
  participant.onClose((error) => void system.push(error));
  participant.onError((error) => void system.push(error));
  for (const name of ["close", "error", "constructor", "__proto__"]) {
    const heard = next((listener) => participant.on(name, listener));
    room.broadcast(name, name);
    assert.deepEqual(await heard, [name]);
  }
  assert.deepEqual(system, []);
  room.close();
});

test("payloads that cannot be sent throw before anything reaches the relay", async () => {
  const room = await app().host();
  const cycle: any = {};
  cycle.self = cycle;
  for (const bad of [undefined, () => {}, 1n, cycle]) assert.throws(() => room.broadcast("open", bad as any), { code: "INVALID_DATA" });
  assert.throws(() => room.broadcast("open", "x".repeat(16 * 1024) as any), { code: "TOO_LARGE", event: "open" });
  assert.throws(() => room.broadcast("é".repeat(33) as any, 1 as any), { code: "TOO_LARGE" });
  assert.ok(room.connected);
  room.close();
});

test("kick and close each reach onClose once with a reason", async () => {
  const room = await app().host();
  const a = await enter(room);
  const b = await enter(room);
  const errors: string[] = [];
  for (const { participant } of [a, b]) {
    participant.onClose((error) => void errors.push(error.code));
    participant.onError((error) => void errors.push(`unexpected ${error.code}`));
  }
  const kicked = next((listener) => a.participant.onClose(listener));
  await a.player.kick();
  await kicked;
  assert.equal(room.players.size, 1);
  await rejects(a.player.kick(), "NOT_FOUND");

  const own: unknown[] = [];
  room.onClose((error) => void own.push(error));
  const closed = next((listener) => b.participant.onClose(listener));
  room.close();
  await closed;
  await sleep(20);
  assert.deepEqual([errors, own], [["KICKED", "CLOSED"], []]);
  await rejects(app().join(room.code), "NOT_FOUND");
  await rejects(b.player.kick(), "DISCONNECTED");
});

test("over real sockets, a lost connection comes back as the same player without a second join", async (t) => {
  const sockets: WebSocket[] = [];
  const Original = globalThis.WebSocket;
  t.mock.property(globalThis, "WebSocket", class extends Original {
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  } as typeof WebSocket);
  const room = await app().host();
  const { participant, player } = await enter(room);
  let joins = 0;
  room.onJoin(() => joins++);
  const states: string[] = [];
  participant.onConnection((state) => void states.push(state));

  const back = next<[any, string]>((listener) => room.onPresence((...args) => args[1] === "online" && listener(...args)));
  sockets[1]!.close(); // Behind the SDK's back.
  assert.equal(participant.send("name", "lost"), "DISCONNECTED");
  assert.equal((await back)[0], player);
  while (!participant.connected) await sleep(1);
  const heard = next<[any, string, any]>((listener) => room.on("name", listener));
  assert.equal(participant.send("name", "Ada"), "SENT");
  assert.equal((await heard)[1], "Ada");
  assert.deepEqual([joins, states, participant.id], [0, ["reconnecting", "online"], player.id]);

  const paused = next<[boolean]>((listener) => participant.onHostChange(listener));
  sockets[0]!.close();
  assert.deepEqual([await paused, participant.send("name", "x")], [[false], "PAUSED"]);
  assert.deepEqual(await next<[boolean]>((listener) => participant.onHostChange(listener)), [true]);
  assert.equal(server.metrics().resumes, 2);
  room.close();
});

test("clocks, markers and round trips over real sockets", async () => {
  const room = await app().host();
  const { participant, player } = await enter(room);
  while (!room.clock.status.synchronized || !participant.clock.status.synchronized) await sleep(10);
  assert.ok(Math.abs(room.clock.now() - participant.clock.now()) < 5);
  assert.ok(participant.clock.status.uncertaintyMs! < 20);

  const deadline = room.clock.now() + 60;
  const marker = room.mark(deadline);
  const inputs: number[] = [];
  room.on("buzz", (_, { round }, { receivedAt }) => void inputs.push(round, Number(receivedAt > deadline)));
  participant.send("buzz", { round: 1 });
  assert.deepEqual([await marker, inputs], [{ seq: 1, deadline }, [1, 0]]);
  participant.send("buzz", { round: 2 });
  while (inputs.length < 4) await sleep(1);
  assert.deepEqual(inputs, [1, 0, 2, 1]);

  while (!(await room.timing()).has(player.id)) await sleep(50);
  assert.ok((await room.timing()).get(player.id)!.rttMs < 20);
  const fired = await new Promise<{ lateMs: number }>((resolve) => participant.clock.at(participant.clock.now() + 50, resolve));
  assert.ok(fired.lateMs >= 0 && fired.lateMs < 50);
  room.close();
});

test("errors are typed, retry hints are set and text can be replaced", async () => {
  await assert.rejects(app({ messages: { NOT_FOUND: "Raum nicht gefunden" } }).join("ZZZZZZ"),
    (error: ConnKitError) => error.message === "Raum nicht gefunden" && error.code === "NOT_FOUND" && !error.retryable);
  await rejects(app().join("no"), "NOT_FOUND");
  await rejects(app().host({ maxPlayers: 0 }), "MALFORMED");
  const room = await app().host({ maxPlayers: 1 });
  await app().join(room.code);
  await assert.rejects(app().join(room.code), (error: ConnKitError) => error.code === "FULL" && error.retryable);
  room.close();
  await rejects(createClient({ appId: "quiz", endpoint: "http://127.0.0.1:1" }).host(), "UNREACHABLE");
  assert.throws(() => createClient({ appId: "Not Valid", endpoint }), TypeError);
  assert.throws(() => createClient({ appId: "quiz" }), /endpoint/);
});

test("player links use the relay's LAN address, but only for pages it serves", async () => {
  const room = await app().host();
  assert.equal(room.joinUrl("/join/?theme=dark"), `http://192.0.2.7:${server.port}/join/?theme=dark&code=${room.code}`);
  assert.equal(room.joinUrl("https://play.example/quiz"), `https://play.example/quiz?code=${room.code}`);
  room.close();
});

test("a relay that breaks the contract is refused", async () => {
  const http = createServer((_, res) => void res.writeHead(200).end(reply));
  const sockets = new WebSocketServer({ server: http });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const bad = createClient({ appId: "quiz", endpoint: `http://127.0.0.1:${(http.address() as any).port}` });
  let reply = "<html>captive portal</html>";
  await rejects(bad.join("ABCDEF"), "INVALID_DATA");
  reply = '{"sessionId":"s","ticket":"t","relayUrl":"/"}';
  sockets.once("connection", (socket) => socket.send("nonsense"));
  await rejects(bad.join("ABCDEF"), "INVALID_DATA");
  sockets.once("connection", (socket) => socket.close());
  await rejects(bad.join("ABCDEF"), "UNREACHABLE");
  sockets.close();
  http.close();
});

test("an app at the limit for data notices nothing, and one beyond it is told and can still leave", async () => {
  const errors: string[] = [];
  const room = await app().host();
  const { participant } = await enter(room);
  for (const side of [room, participant]) side.onError((error) => void errors.push(error.code));
  for (const side of [room, participant]) side.onConnection((state) => void errors.push(state));
  const full = "x".repeat(16 * 1024 - 2);

  let names = 0;
  room.on("name", () => void names++);
  for (let i = 0; i < 30; i++) {
    assert.equal(participant.send("name", full), "SENT");
    await sleep(1); // Or the SDK says BACKPRESSURE.
  }
  for (let i = 0; i < 15; i++) await room.checkpoint("x".repeat(256 * 1024 - 2));
  while (names < 30) await sleep(5);
  assert.equal(errors.join(), "");

  const outcomes = await Promise.allSettled(Array.from({ length: 12 }, () => room.checkpoint("x".repeat(256 * 1024 - 2))));
  const refused = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []));
  assert.ok(refused.length > 0 && refused.every((error) => error.code === "RATE_LIMITED" && error.retryable), JSON.stringify(refused));
  for (let i = 0; i < 30; i++) {
    participant.send("name", full);
    await sleep(1);
  }
  while (!errors.includes("RATE_LIMITED")) await sleep(5);

  const left = next((listener) => room.onLeave(listener));
  participant.leave();
  await left;
  assert.deepEqual(new Set(errors), new Set(["RATE_LIMITED"]));
  room.close();
});
