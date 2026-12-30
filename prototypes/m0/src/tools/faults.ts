import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@colyseus/sdk";
import { WebSocket } from "ws";
import { environment } from "./environment.ts";
import { m0 } from "./paths.ts";
import { connect, discover, enter, resume, type Adapter } from "./plain.ts";
import { serve } from "./process.ts";
import { wifiProxy } from "./proxy.ts";

const ADAPTERS = ["ws", "colyseus"] as const;
const ms = (from: number) => Math.round(performance.now() - from);

/** Relay at specification heartbeats, a host connected directly and a player behind the Wi-Fi proxy. */
async function room(adapter: Adapter) {
  const relay = await serve(adapter);
  const wifi = await wifiProxy(relay.port);
  const host = await enter(adapter, relay.origin);
  const wifiOrigin = `http://127.0.0.1:${wifi.port}`;
  const player = await enter(adapter, wifiOrigin, host.found.code);
  await player.client.drain();
  await host.client.drain();
  const stop = async () => {
    host.client.terminate();
    player.client.terminate();
    wifi.close();
    await relay.stop();
  };
  return { relay, wifi, wifiOrigin, host, player, session: host.found.sessionId, secret: player.welcome.resume as string, stop };
}

/** The relay still believes the old socket is alive when the same member returns. */
async function staleTakeover(adapter: Adapter) {
  const r = await room(adapter);
  r.wifi.cut();
  const from = performance.now();
  const next = await resume(adapter, r.relay.origin, r.session, r.secret);
  const welcome = await next.welcome();
  assert.equal(welcome.id, r.player.welcome.id);
  const result = { resumedMs: ms(from) };
  next.terminate();
  await r.stop();
  return result;
}

/** What the Colyseus SDK's automatic reconnect does: reuse the token on a socket with no HTTP step. */
async function colyseusSocketOnlyTakeover() {
  const r = await room("colyseus");
  r.wifi.cut();
  const from = performance.now();
  const direct = { ...r.player.found, relayUrl: r.player.found.relayUrl.replace(String(r.wifi.port), String(r.relay.port)) };
  const next = connect("colyseus", direct, r.secret);
  const outcome = await next.welcome(50_000).then(() => "resumed", (error: Error) => error.message);
  const result = { outcome, afterMs: ms(from) };
  await r.stop();
  return result;
}

/** The relay accepts a resume but its first frame never reaches the client, which then retries. */
async function lostWelcome(adapter: Adapter) {
  const r = await room(adapter);
  r.player.client.terminate();
  await sleep(100);
  const found = await discover(r.relay.origin, `/v1/sessions/${r.session}/resume`, { credential: r.secret });
  const query = new URLSearchParams({ sessionId: found.ticket, reconnectionToken: r.secret });
  const socket = new WebSocket(adapter === "ws" ? found.relayUrl : `${found.relayUrl}?${query}`);
  if (adapter === "ws") socket.on("open", () => socket.send(JSON.stringify({ v: 1, op: "hello", ticket: found.ticket })));
  await new Promise((resolve) => socket.once("message", resolve));
  socket.terminate();

  const errors = new Set<string>();
  let retained = false;
  for (let i = 0; i < 20 && !retained; i++) {
    await sleep(100);
    try {
      const back = await resume(adapter, r.relay.origin, r.session, r.secret);
      retained = (await back.welcome()).id === r.player.welcome.id;
      back.terminate();
    } catch (error) {
      errors.add((error as Error).message);
    }
  }
  await r.stop();
  return { seatRetained: retained, errors: [...errors] };
}

/** Official SDK with untouched defaults, except that our discovery route supplied the seat. */
async function colyseusSdkDefaults() {
  const r = await room("colyseus");
  const found = await discover(r.wifiOrigin, "/v1/apps/buzzer/joins", { code: r.host.found.code });
  const [, processId, roomId] = new URL(found.relayUrl).pathname.split("/") as [string, string, string];
  const sdk = await new Client(r.wifiOrigin).consumeSeatReservation({ name: "connkit", processId, roomId, sessionId: found.ticket });
  let dropped = false;
  sdk.onDrop(() => void (dropped = true));
  sdk.onMessage("*", () => {});
  await sleep(sdk.reconnection.minUptime + 200); // The SDK does not reconnect a younger room.

  // Clean close: the player presses while offline.
  r.wifi.sever();
  while (!dropped) await sleep(5);
  sdk.send("send", { event: "buzz", data: { pressedWhileOffline: true } });
  r.wifi.restore();
  const replayed = await r.host.client.until(() => r.host.client.frames.find((frame) => frame.event === "buzz"), 15_000)
    .then(() => true, () => false);

  // Silent loss: nothing tells the client.
  dropped = false;
  r.wifi.cut();
  await sleep(12_000);
  const result = {
    offlinePressDeliveredAfterReconnect: replayed,
    silentLoss: { waitedMs: 12_000, noticed: dropped, reportsOpen: sdk.connection.isOpen },
    defaults: { maxEnqueuedMessages: sdk.reconnection.maxEnqueuedMessages, minUptimeMs: sdk.reconnection.minUptime },
  };
  sdk.reconnection.enabled = false;
  await r.stop();
  return result;
}

/** Whether a request line, which proxies and servers log, contains a live credential. */
async function credentialsInUrls(adapter: Adapter) {
  const r = await room(adapter);
  const back = await resume(adapter, r.wifiOrigin, r.session, r.secret);
  await back.welcome();
  const has = (secret: string) => r.wifi.requestLines.some((line) => line.includes(secret));
  const result = {
    joinTicket: has(r.player.found.ticket), resumeSecret: has(r.secret),
    socketRequests: r.wifi.requestLines.filter((line) => line.startsWith("GET")).map((line) => line.replace(/=[^& ]+/g, "=<secret>")),
  };
  back.terminate();
  await r.stop();
  return result;
}

async function publicMatchmakingClosed() {
  const relay = await serve("colyseus");
  const response = await fetch(`${relay.origin}/matchmake/create/connkit`, {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"connkitSession":"attacker"}',
  });
  await relay.stop();
  assert.equal(response.ok, false);
  return { status: response.status };
}

const each = async <T>(run: (adapter: Adapter) => Promise<T>) =>
  Object.fromEntries(await Promise.all(ADAPTERS.map(async (adapter) => [adapter, await run(adapter)] as const)));

// Independent relays, and no assertion here depends on millisecond precision.
const [takeover, socketOnly, welcome, sdkDefaults, urls, matchmaking] = await Promise.all([
  each(staleTakeover), colyseusSocketOnlyTakeover(), each(lostWelcome), colyseusSdkDefaults(), each(credentialsInUrls),
  publicMatchmakingClosed(),
]);
const results = {
  environment: environment(),
  staleTakeoverThroughResumeRoute: takeover,
  colyseusStaleTakeoverWithoutResumeRoute: socketOnly,
  lostWelcome: welcome,
  colyseusSdkDefaults: sdkDefaults,
  credentialsInUrls: urls,
  colyseusPublicMatchmakingAfterLockdown: matchmaking,
};
await writeFile(m0("results/faults.json"), JSON.stringify(results, null, 2) + "\n");
const { environment: _, ...shown } = results;
console.log(JSON.stringify(shown, null, 2));
process.exit(0); // The SDK keeps retry timers alive.
