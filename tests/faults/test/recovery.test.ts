import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnKitError } from "@connkit/sdk";
import { Network, type Device, type HostRoom, type Participant } from "../network.ts";

type App = { input: { buzz: number }; output: { state: number } };
const LAN = { up: 5, down: 5, jitter: 5 };

/** A host and some players that record everything they are told. */
async function party(network: Network, count: number) {
  const laptop = network.device(LAN);
  const room: HostRoom<App> = await network.until(laptop.client<App>().host());
  const heard: string[] = [];
  room.onJoin(({ id }) => void heard.push(`join ${id}`));
  room.onPresence(({ id }, state) => void heard.push(`${state} ${id}`));
  room.onLeave(({ id }) => void heard.push(`leave ${id}`));
  room.onConnection((state) => void heard.push(`host ${state}`));
  room.on("buzz", ({ id }, data) => void heard.push(`buzz ${id} ${data}`));
  const phones: { device: Device; player: Participant<App>; log: string[] }[] = [];
  for (let i = 0; i < count; i++) {
    const device = network.device(LAN);
    const player = await network.until(device.client<App>().join(room.code));
    phones.push({ device, player, log: follow(player) });
  }
  await network.run(1_000);
  assert.equal(heard.splice(0).length, count);
  return { laptop, room, heard, phones };
}
function follow(player: Participant<App>): string[] {
  const log: string[] = [];
  player.onConnection((state) => void log.push(state));
  player.onHostChange((online) => void log.push(online ? "host back" : "host away"));
  player.onClose((error: ConnKitError) => void log.push(error.code));
  player.on("state", (data) => void log.push(`state ${data}`));
  return log;
}

test("Wi-Fi loss: the phone notices, comes back as itself and nothing pressed meanwhile arrives", async () => {
  const network = new Network();
  const { room, heard, phones } = await party(network, 2);
  const { device, player, log } = phones[0]!;
  device.cut();
  assert.equal(player.send("buzz", 1), "SENT"); // It cannot know yet. This one is lost with the connection.
  await network.run(7_000);
  assert.deepEqual([log, player.connected, player.send("buzz", 2)], [["reconnecting"], false, "DISCONNECTED"]);
  await network.run(8_000);
  room.broadcast("state", 1);
  device.restore();
  await network.run(12_000);
  assert.deepEqual([log, player.connected], [["reconnecting", "online"], true]);
  assert.equal(player.send("buzz", 3), "SENT");
  await network.run(100);
  // The relay still trusted the old socket, so there was no `disconnected`.
  assert.deepEqual(heard, ["online p1", "buzz p1 3"]);
  assert.deepEqual(phones[1]!.log, ["state 1"]);
});

test("sleep of any length within the grace period keeps the seat, longer ends it", async () => {
  for (const clock of ["stops", "continues"] as const) {
    const network = new Network();
    const { room, heard, phones } = await party(network, 1);
    const { device, player, log } = phones[0]!;
    for (const seconds of [3, 20, 80, 150]) {
      device.sleep(clock);
      device.cut(); // A sleeping phone also turns its radio off.
      await network.run(seconds * 1_000);
      device.restore();
      device.wake();
      await network.run(6_000);
      if (seconds < 90) assert.deepEqual([log.splice(0), player.connected], [["reconnecting", "online"], true], `${clock} ${seconds}`);
    }
    assert.deepEqual([log, room.players.size, heard.at(-1)], [["reconnecting", "INVALID_CREDENTIAL"], 0, "leave p1"]);
  }
});

test("a page frozen while its connection lives on just continues", async () => {
  const network = new Network();
  const { room, heard, phones } = await party(network, 1);
  const { device, log } = phones[0]!;
  device.sleep("continues");
  room.broadcast("state", 1);
  await network.run(5 * 60_000);
  device.wake();
  await network.run(3_000);
  assert.deepEqual([log, heard], [["state 1"], []]);
});

test("changing networks again and again leaves one identity and one socket", async () => {
  const network = new Network({ seed: 5 });
  const { room, heard, phones } = await party(network, 1);
  const { device, player, log } = phones[0]!;
  for (let i = 0; i < 30; i++) {
    if (i % 3 === 0) device.sever();
    else device.cut();
    await network.run(network.random() * 9_000);
    device.restore();
    if (i % 2) device.announce("network");
    await network.run(network.random() * 3_000); // Often too short to finish reconnecting.
  }
  await network.run(12_000);
  assert.deepEqual([player.connected, room.players.size, player.id], [true, 1, "p1"]);
  assert.deepEqual([heard.filter((entry) => /join|leave/.test(entry)), log.filter((entry) => !/line|recon/.test(entry))], [[], []]);
  assert.equal(network.relay.metrics.timing.sockets, 2);
  player.send("buzz", 1);
  await network.run(100);
  assert.deepEqual(heard.filter((entry) => entry.startsWith("buzz")), ["buzz p1 1"]);
});

test("a wake-up or network hint beats the backoff", async () => {
  const network = new Network();
  const { phones } = await party(network, 1);
  const { device, player } = phones[0]!;
  device.cut();
  await network.run(60_000);
  device.restore();
  await network.run(5_001); // Lets the attempt that is already under way time out.
  if (!player.connected) device.announce("network");
  await network.run(200);
  assert.equal(player.connected, true);
});

test("a stalled connection delivers late, and the time of receipt says so", async () => {
  const network = new Network();
  const { room, phones } = await party(network, 1);
  const { device, player } = phones[0]!;
  const received: number[] = [];
  room.on("buzz", (_, __, timing) => void received.push(timing.receivedAt));
  const pressed = network.clock.now();
  device.stall();
  assert.equal(player.send("buzz", 1), "SENT");
  await network.run(1_500);
  device.restore();
  await network.run(500);
  assert.equal(received.length, 1);
  assert.ok(received[0]! - pressed >= 1_500 && player.connected);
});

test("a host outage pauses the room, and the host catches up with who came and went", async () => {
  const network = new Network();
  const { laptop, room, heard, phones } = await party(network, 3);
  const [stays, leaves, drops] = phones as [typeof phones[0], typeof phones[0], typeof phones[0]];
  const marker = room.mark(room.clock.now() + 30_000);
  const failed = assert.rejects(marker, { code: "DISCONNECTED" });
  laptop.sever();
  await network.run(20);
  assert.equal(stays!.player.send("buzz", 1), "PAUSED");
  laptop.cut();
  leaves!.player.leave();
  drops!.device.cut();
  await network.run(200_000);
  await failed;
  laptop.restore();
  await network.run(12_000);
  assert.deepEqual(stays!.log, ["host away", "host back"]);
  assert.deepEqual(heard, ["host reconnecting", "leave p2", "disconnected p3", "host online"]);
  assert.deepEqual([room.connected, [...room.players.values()].map(({ id, online }) => [id, online])], [true, [["p1", true], ["p3", false]]]);
  assert.equal(room.players.get("p3")!.send("state", 1), "PAUSED");
  assert.equal(stays!.player.send("buzz", 2), "SENT");
  await network.run(100);
  assert.equal(heard.at(-1), "buzz p1 2");
});

test("a reloaded tab resumes as itself, a second tab replaces the first", async () => {
  const network = new Network();
  const { laptop, room, heard, phones } = await party(network, 1);
  const { device, player, log } = phones[0]!;
  device.reload();
  const again = await network.until(device.client<App>().resume());
  assert.equal(again?.id, player.id);
  assert.deepEqual(log, []);
  // The same storage without a reload is what duplicating a tab gives.
  const first = follow(again);
  const twin = await network.until(device.client<App>().resume());
  await network.run(60_000);
  assert.deepEqual([twin?.id, twin?.connected, again.connected, first], ["p1", true, false, ["REPLACED"]]);
  assert.deepEqual(heard.filter((entry) => /join|leave/.test(entry)), []);

  laptop.reload();
  const host = await network.until(laptop.client<App>().resumeHost());
  assert.deepEqual([host?.code, [...host!.players.keys()]], [room.code, ["p1"]]);
  host!.close();
  await network.run(100);
  assert.equal(await network.until(laptop.client<App>().resumeHost()), undefined);
  assert.equal(await network.until(device.client<App>().resume()), undefined);
});

test("leaving while disconnected still releases the seat, and stops trying if it cannot", async () => {
  const network = new Network();
  const { laptop, room, heard, phones } = await party(network, 2);
  phones[0]!.device.cut();
  await network.run(7_000);
  phones[0]!.player.leave();
  phones[0]!.device.restore();
  await network.run(12_000);
  assert.deepEqual([heard.filter((entry) => entry.startsWith("leave")), room.players.size, phones[0]!.log], [["leave p1"], 1, ["reconnecting"]]);

  laptop.cut();
  await network.run(7_000);
  room.close();
  await network.run(120_000);
  const before = laptop.sent.length;
  await network.run(120_000);
  assert.equal(laptop.sent.length, before);
  assert.equal(phones[1]!.log.at(-1), "host away");
});

test("a room that is ended at any moment around the end of its relay is over at the next one, and nobody else is disturbed", async () => {
  for (let before = 0; before <= 60; before += 3) {
    for (const killed of [true, false]) {
      const network = new Network({ seed: before + 1 });
      const { laptop, room, phones } = await party(network, 1);
      const other = await party(network, 1);
      room.close();
      await network.run(before);
      if (!killed && network.store.durability === "disk") network.relay.stop();
      network.crash();
      await network.run(5_000);
      network.boot();
      await network.run(30_000);
      const where = `${killed ? "killed" : "stopped"} ${before} ms after the end`;
      assert.deepEqual(network.relay.rooms.map(({ session }) => session), [other.room.sessionId], where);
      assert.match(phones[0]!.log.at(-1)!, /^(CLOSED|EXPIRED)$/, where);
      assert.equal(other.room.connected, true, where);
      // Nothing is repeated once it has been confirmed.
      const sent = laptop.sent.length;
      await network.run(60_000);
      assert.equal(laptop.sent.length, sent, where);
    }
  }
});

/** Someone who joins, and how and when that ended. */
function joiner(network: Network, code: string, device: Device) {
  const end: { code?: string; at?: number; heard: () => boolean } = { heard: () => device.received.some(({ op }) => op === "welcome") };
  const over = (error: ConnKitError) => void Object.assign(end, { code: error.code, at: network.clock.now() });
  device.client<App>().join(code).then((player) => void player.onClose(over), over);
  return end;
}
/** The relay process ends. An orderly one still answers for a moment, and only one with a disk keeps its rooms. */
async function halt(network: Network, orderly: boolean) {
  if (orderly) {
    network.relay.stop();
    await network.run(100);
  }
  network.crash();
}
const endings = (network: Network) => (network.store.durability === "disk" ? [true, false] : [false]);

test("a room that is ended while its relay is down is over for someone who was still joining, soon after the restart", async () => {
  const codes = { in: new Set<string>(), entering: new Set<string>() };
  for (const down of [1_500, 5_000, 19_000]) {
    for (let after = 0; after <= 120; after += 4) {
      for (const orderly of endings(new Network())) {
        const network = new Network({ seed: after + 1 });
        const { room, heard } = await party(network, 0);
        const phone = network.device({ up: 10, down: 10 });
        const end = joiner(network, room.code, phone);
        await network.run(after);
        await halt(network, orderly);
        const wasIn = end.heard();
        await network.run(700);
        room.close();
        await network.run(down);
        network.boot();
        const restarted = network.clock.now();
        await network.run(60_000);
        const where = `${orderly ? "stopped" : "killed"} ${after} ms after the join, for ${down} ms`;
        assert.ok(end.at !== undefined && end.at - restarted < 25_000, `${where}: ${end.code}`);
        assert.equal(network.relay.stats.rooms, 0, where);
        assert.ok(heard.filter((entry) => entry.startsWith("join")).length <= 1, where);
        codes[wasIn ? "in" : "entering"].add(end.code!);
      }
    }
  }
  // Whoever was never let in only has a code, and no room has that any more.
  assert.deepEqual([[...codes.in].sort(), [...codes.entering].sort()], [["CLOSED", "EXPIRED"], ["CLOSED", "NOT_FOUND"]]);
});

test("whatever a returning player has got to when the host's goodbye arrives, it hears of the end", async () => {
  const stages = {
    "before the request arrived": () => true,
    "seated, with the welcome on its way": (_: Device, network: Network) => network.relay.metrics.timing.sockets === 2,
    "welcomed, and not confirmed": (phone: Device) => phone.received.length > 0,
    "confirmed": (phone: Device) => phone.received.some(({ op }) => op === "pong"),
  };
  const codes = new Map<string, Set<string>>();
  for (const [stage, reached] of Object.entries(stages)) {
    for (const orderly of endings(new Network())) {
      // Milliseconds from the first request after the restart. The ticket takes 10, the socket 20, hello 10, the welcome 10.
      for (const goodbye of ["before", 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 100, 3_000] as const) {
        const network = new Network();
        const { laptop, room } = await party(network, 0);
        const phone = network.device({ up: 10, down: 10 });
        const end = joiner(network, room.code, phone);
        while (!reached(phone, network)) await network.run(1);
        await halt(network, orderly);
        const wasIn = end.heard();
        laptop.reload(); // Its goodbye is sent below, to have it arrive at an exact moment.
        const { resume } = laptop.received.findLast(({ op }) => op === "welcome");
        await network.run(3_000);
        network.boot();
        let ended: number | undefined;
        const sayGoodbye = () => {
          const { relay } = network;
          const granted = relay.resume(room.sessionId, resume);
          assert.ok(granted.ok);
          const host = relay.connect({ send: () => true, ping() {}, close() {}, abort() {} }, { host: true })!;
          host.receive(JSON.stringify({ v: 1, op: "hello", ticket: granted.ticket }));
          host.receive(JSON.stringify({ v: 1, op: "close", requestId: "r1" }));
          ended = network.clock.now();
        };
        if (goodbye === "before") sayGoodbye();
        else network.front = (_, text, relay) => {
          network.front = (_, text, relay) => relay(text);
          network.clock.after(goodbye, sayGoodbye);
          return relay(text);
        };
        await network.run(60_000);
        const where = `${stage}, ${orderly ? "stopped" : "killed"}, goodbye ${goodbye}`;
        assert.ok(ended !== undefined && end.at !== undefined && end.at - ended < 15_000, `${where}: ${end.code}`);
        assert.equal(network.relay.stats.rooms, 0, where);
        assert.ok(new Set(phone.received.flatMap(({ op, id }) => (op === "welcome" ? [id] : []))).size <= 1, where);
        const key = wasIn ? "in" : stage;
        codes.set(key, (codes.get(key) ?? new Set()).add(end.code!));
      }
    }
  }
  assert.deepEqual(Object.fromEntries([...codes].map(([key, found]) => [key, [...found].sort()])), {
    "before the request arrived": ["NOT_FOUND"],
    "seated, with the welcome on its way": ["CLOSED", "NOT_FOUND"],
    in: ["CLOSED", "EXPIRED"],
  });
});

test("an end that vanishes in a dead connection is repeated without waiting for the relay to notice", async () => {
  const network = new Network();
  const { laptop, room } = await party(network, 1);
  laptop.cut(); // This connection is dead for good, and nobody is told.
  laptop.restore();
  room.close();
  await network.run(10_000); // Less than the 30 s after which the relay gives up a silent socket.
  assert.equal(network.relay.stats.rooms, 0);
});

test("a player who leaves as the relay dies does not keep the seat", async () => {
  const network = new Network();
  const { room, phones } = await party(network, 2);
  phones[0]!.player.leave();
  network.crash(); // What is still on its way is lost with it.
  await network.run(3_000);
  network.boot();
  await network.run(20_000);
  assert.deepEqual([...room.players.keys()], ["p2"]);
});

test("a host that ends its room after another device took over does not end it", async () => {
  const network = new Network();
  const { laptop, room } = await party(network, 1);
  const credential = await network.until(room.recoveryCode());
  laptop.cut();
  await network.run(31_000);
  const next = await network.until(network.device(LAN).client<App>().adopt(room.code, credential));
  await network.until(next.ready({ restart: true }));
  room.close();
  laptop.restore();
  await network.run(70_000);
  assert.deepEqual([next.connected, network.relay.stats.rooms], [true, 1]);
});

test("a quarter of 40 phones lose their connection for 15 s", async (t) => {
  const network = new Network({ seed: 9 });
  const { room, heard, phones } = await party(network, 40);
  const lost = phones.slice(0, 10);
  for (const { device, player } of lost) {
    device.cut();
    player.send("buzz", -1);
  }
  for (let second = 0; second < 15; second++) {
    await network.run(1_000);
    for (const { player } of lost) player.send("buzz", -2);
  }
  // What was still sent before the loss was noticed went to the dead socket.
  const restored = network.clock.now();
  const back: number[] = [];
  for (const { device, player } of lost) {
    player.onConnection((state) => void (state === "online" && back.push(network.clock.now() - restored)));
    device.restore();
  }
  await network.run(15_000);
  assert.deepEqual([back.length, room.players.size], [10, 40]);
  assert.deepEqual(heard.filter((entry) => /join|leave|buzz/.test(entry)), []);
  t.diagnostic(`15 s outage: back within ${Math.max(...back).toFixed(0)} ms of the network returning, median ${back.toSorted((a, b) => a - b)[5]!.toFixed(0)} ms`);
});

// How soon depends on where the outage ends in the cycle of attempts, so one length says little.
test("without a hint, a phone is back within one attempt and one wait of the network returning", async (t) => {
  const back: number[] = [];
  for (const [seed, outage] of [8, 11, 13, 15, 17, 20, 25, 30, 45, 60].entries()) {
    const network = new Network({ seed });
    const { phones } = await party(network, 20);
    for (const { device } of phones) device.cut();
    await network.run(outage * 1_000);
    const restored = network.clock.now();
    for (const { device, player } of phones) {
      player.onConnection((state) => void (state === "online" && back.push(network.clock.now() - restored)));
      device.restore();
    }
    await network.run(20_000);
  }
  back.sort((a, b) => a - b);
  assert.equal(back.length, 200);
  assert.ok(back.at(-1)! < 5_000 + 8_000 + 500);
  t.diagnostic(`outages of 8 to 60 s: back within ${back.at(-1)!.toFixed(0)} ms of the network returning, median ${back[100]!.toFixed(0)} ms`);
});

test("a network hint also overtakes an attempt that is stuck", async () => {
  const network = new Network();
  const { phones } = await party(network, 1);
  const { device, player } = phones[0]!;
  for (const outage of [60_000, 61_000, 62_000, 63_000, 64_000, 65_000]) { // Different points of wait and attempt.
    device.cut();
    await network.run(outage);
    device.restore();
    device.announce("network");
    await network.run(200);
    assert.equal(player.connected, true, String(outage));
  }
});

test("a reload overtaken by the old page's last ping still finds the room", async () => {
  const network = new Network();
  const { laptop } = await party(network, 0);
  laptop.reload();
  const { relay } = network;
  const original = relay.resume.bind(relay);
  let calls = 0;
  // The first ticket is dead on arrival, as when a delayed frame confirms the newest secret.
  relay.resume = (...args) => {
    const result = original(...args);
    return ++calls === 1 && result.ok ? { ...result, ticket: "overtaken" } : result;
  };
  assert.equal((await network.until(laptop.client<App>().resumeHost()))?.connected, true);
  assert.equal(calls, 2);
});

test("an older membership in the same tab does not touch what the newest one stored", async () => {
  const network = new Network();
  const { room } = await party(network, 0);
  const device = network.device(LAN);
  const client = device.client<App>();
  const first = await network.until(client.join(room.code));
  const second = await network.until(client.join(room.code));
  device.sever(); // Both reconnect and get new secrets.
  await network.run(3_000);
  first.leave();
  await network.run(100);
  device.reload();
  assert.equal((await network.until(device.client<App>().resume()))?.id, second.id);
});
