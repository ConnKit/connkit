import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnKitError } from "@connkit/sdk";
import { Network, type Device, type HostRoom, type Participant } from "../network.ts";

type Game = { round: number; scores: Record<string, number> };
type App = { input: { point: { round: number } }; output: { scored: { total: number } }; state: { round: number }; checkpoint: Game };
const LAN = { up: 5, down: 5, jitter: 5 };
const options = { checkpoint: { schema: 1 } };
const code = (error: unknown) => (error as ConnKitError).code;

/** What a careful host page does: it saves a point before it confirms it. */
function run(room: HostRoom<App>, game: Game) {
  const failed: string[] = [];
  const closed: string[] = [];
  room.on("point", async (player, { round }) => {
    if (round !== game.round) return;
    const total = (game.scores[player.id] ?? 0) + 1;
    game.scores[player.id] = total;
    try {
      await room.checkpoint(game);
      player.send("scored", { total }); // Not what it has become since, which may never be saved.
    } catch (error) {
      failed.push(code(error));
    }
  });
  room.onClose((error) => void closed.push(code(error)));
  return { game, failed, closed };
}

async function event(network: Network, players: number) {
  const laptop = network.device(LAN);
  const room: HostRoom<App> = await network.until(laptop.client<App>(options).host());
  const { game, failed, closed } = run(room, { round: 1, scores: {} });
  const phones: { device: Device; player: Participant<App>; log: string[] }[] = [];
  for (let i = 0; i < players; i++) {
    const device = network.device(LAN);
    const player = await network.until(device.client<App>().join(room.code));
    const log: string[] = [];
    player.onConnection((state) => void log.push(state));
    player.onHostChange((online) => void log.push(online ? "host back" : "host away"));
    player.onClose((error) => void log.push(code(error)));
    player.onState(({ round }) => void log.push(`round ${round}`));
    player.on("scored", ({ total }) => void log.push(`total ${total}`));
    phones.push({ device, player, log });
  }
  await network.until(room.checkpoint(game));
  await network.until(room.setState({ round: 1 }));
  const recovery = await network.until(room.recoveryCode());
  await network.run(100);
  return { laptop, room, game, failed, closed, phones, recovery };
}
/** Restores and goes on, as the adopting page of an app would. */
async function takeOver(network: Network, device: Device, room: string, credential: string) {
  const next: HostRoom<App> = await network.until(device.client<App>(options).adopt(room, credential));
  assert.equal(next.status, "restoring");
  const saved = await network.until(next.getCheckpoint());
  const session = run(next, saved!.data);
  await network.until(next.ready());
  return { room: next, ...session };
}

test("a second host finishes the event of a lost one, the phones stay connected, and the first is refused on return", async () => {
  const network = new Network();
  const { laptop, room, phones, recovery, closed } = await event(network, 3);
  phones[0]!.player.send("point", { round: 1 });
  await network.run(100);
  assert.equal(phones[0]!.log.at(-1), "total 1");

  const spare = network.device(LAN);
  await assert.rejects(network.until(spare.client<App>(options).adopt(room.code, recovery)), { code: "HOST_ACTIVE", retryable: true });
  laptop.cut();
  phones[1]!.player.send("point", { round: 1 }); // Reaches only the relay. Nobody confirmed it.
  await network.run(31_000);
  assert.equal(phones[1]!.player.send("point", { round: 1 }), "PAUSED");

  const second = await takeOver(network, spare, room.code.toLowerCase(), recovery.toLowerCase().replaceAll("-", " "));
  assert.deepEqual([second.game, [...second.room.players.keys()], second.room.state], [{ round: 1, scores: { p1: 1 } }, ["p1", "p2", "p3"], { round: 1 }]);
  await network.run(100);
  phones[1]!.player.send("point", { round: 1 });
  phones[0]!.player.send("point", { round: 1 });
  await network.run(3_000); // A commit may fail and be repeated.
  assert.deepEqual(phones.map(({ log }) => log), [
    ["round 1", "total 1", "host away", "host back", "total 2"], ["round 1", "host away", "host back", "total 1"], ["round 1", "host away", "host back"],
  ]);

  laptop.restore();
  await network.run(15_000);
  assert.deepEqual([closed, room.connected, laptop.received.filter(({ op }) => op === "message").length], [["STALE_HOST"], false, 1]);
  await assert.rejects(room.checkpoint({ round: 9, scores: {} }), { code: "STALE_HOST" }); // Not merely "disconnected".
  assert.equal(second.room.connected, true);
  second.room.close();
  await network.run(100);
  assert.deepEqual(phones.map(({ log }) => log.at(-1)), ["CLOSED", "CLOSED", "CLOSED"]);
});

test("the page that lost its room is told so after a reload too, once", async () => {
  const network = new Network();
  const { laptop, room, recovery } = await event(network, 1);
  laptop.cut();
  await network.run(31_000);
  await takeOver(network, network.device(LAN), room.code, recovery);
  laptop.reload();
  laptop.restore();
  await assert.rejects(network.until(laptop.client<App>(options).resumeHost()), { code: "STALE_HOST", retryable: false });
  assert.equal(await network.until(laptop.client<App>(options).resumeHost()), undefined);
});

test("of several devices that try at once exactly one becomes the host", async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const network = new Network({ seed });
    const { laptop, room, recovery, phones } = await event(network, 2);
    laptop.cut();
    await network.run(31_000);
    const spares = Array.from({ length: 4 }, () => network.device({ up: 5, down: 5, jitter: 40 }));
    const attempts = await network.until(Promise.allSettled(spares.map((device) => device.client<App>(options).adopt(room.code, recovery))));
    const won = attempts.flatMap((attempt) => (attempt.status === "fulfilled" ? [attempt.value] : []));
    const lost = attempts.flatMap((attempt) => (attempt.status === "rejected" ? [code(attempt.reason)] : []));
    await network.run(5_000);
    assert.deepEqual([won.length, won[0]!.connected, lost.every((reason) => ["STALE_HOST", "HOST_ACTIVE"].includes(reason))], [1, true, true], `${seed}: ${lost}`);
    await network.until(won[0]!.getCheckpoint());
    await network.until(won[0]!.ready());
    await network.run(50);
    phones[0]!.player.send("point", { round: 1 });
    await network.run(100);
    assert.equal(spares.flatMap(({ received }) => received).filter(({ op }) => op === "message").length, 1);
  }
});

test("an adoption whose answers get lost still succeeds, for the same page", async () => {
  // The answer to the request, the welcome, and both. The relay has let the claimant in before the welcome is lost.
  for (const [answers, welcomes] of [[1, 0], [0, 1], [1, 1]] as const) {
    const network = new Network({ seed: 2 });
    const { laptop, room, recovery } = await event(network, 1);
    laptop.cut();
    await network.run(31_000);
    const spare = network.device(LAN);
    spare.loseAnswers = answers;
    const adopting = spare.client<App>(options).adopt(room.code, recovery);
    const settled = adopting.then((next) => next.connected, code);
    if (welcomes) {
      while (!spare.sent.some(({ op }) => op === "hello") && network.clock.now() < 200_000) await network.run(1);
      spare.stall();
      await network.run(20);
      spare.sever();
      spare.restore();
    }
    const result = await network.until(settled);
    assert.equal(result, true);
    assert.equal(network.relay.metrics.adoptions, 1);
  }
});

test("a transfer pauses the room, carries what was saved last, and can be taken back", async () => {
  const network = new Network();
  const { room, game, phones, closed, recovery } = await event(network, 2);
  const [first] = phones;
  // Taken back.
  const unused = await network.until(room.transfer(() => room.checkpoint(game)));
  await network.run(50);
  assert.deepEqual([room.status, first!.player.send("point", { round: 1 }), first!.log.at(-1)], ["restoring", "PAUSED", "host away"]);
  await network.until(room.ready());
  await network.run(50);
  assert.deepEqual([room.status, first!.log.at(-1)], ["active", "host back"]);
  const spare = network.device(LAN);
  await assert.rejects(network.until(spare.client<App>(options).adopt(room.code, unused)), { code: "INVALID_CREDENTIAL" });
  // One that cannot save goes on here.
  await assert.rejects(network.until(room.transfer(() => Promise.reject(new Error("no")))), /no/);
  assert.equal(room.status, "active");

  game.round = 2;
  const credential = await network.until(room.transfer(async () => {
    await room.checkpoint(game);
    await room.setState({ round: 2 });
  }));
  const next = await takeOver(network, spare, room.code, credential);
  await network.run(100);
  assert.deepEqual([next.game.round, closed, first!.log.slice(-2)], [2, ["STALE_HOST"], ["round 2", "host back"]]);
  await assert.rejects(network.until(network.device(LAN).client<App>(options).adopt(room.code, credential)), { code: "INVALID_CREDENTIAL" });
  // The recovery code outlives the transfer.
  spare.cut();
  await network.run(31_000);
  assert.equal((await takeOver(network, network.device(LAN), room.code, recovery)).game.round, 2);
});

test("a write that waited through an outage or a takeover changes nothing", async () => {
  const network = new Network();
  const { laptop, room, game, recovery } = await event(network, 1);
  // On their way when the connection stalls, queued behind each other, and one made while offline.
  laptop.stall();
  const writes = [1, 2, 3].map((n) => room.checkpoint({ ...game, round: 100 + n }).then(() => "saved", code));
  await network.run(31_000);
  writes.push(room.checkpoint({ ...game, round: 200 }).then(() => "saved", code));
  const next = await takeOver(network, network.device(LAN), room.code, recovery);
  laptop.restore();
  await network.run(15_000);
  assert.ok((await Promise.all(writes)).every((result) => ["DISCONNECTED", "UNREACHABLE", "STALE_HOST"].includes(result)));
  const saved = await network.until(next.room.getCheckpoint());
  assert.deepEqual([saved!.data.round, laptop.received.filter(({ op }) => op === "ack").length], [1, 2 /* from before */]);
  // The new host is not disturbed by it either.
  assert.equal((await network.until(next.room.checkpoint({ round: 3, scores: {} }))).revision, saved!.revision + 1);
});

test("a save whose answer is lost can simply be repeated", async () => {
  const network = new Network();
  const { laptop, room, game } = await event(network, 0);
  const before = (await network.until(room.getCheckpoint()))!.revision;
  const save = room.checkpoint({ ...game, round: 2 }).then(() => "saved", code);
  await network.run(6); // Enough to get there most times, not to come back.
  laptop.sever();
  await network.run(5_000);
  assert.deepEqual([await save, room.connected, room.status], ["DISCONNECTED", true, "active"]);
  await network.until(room.checkpoint({ ...game, round: 3 }));
  const { data, revision } = (await network.until(room.getCheckpoint()))!;
  assert.ok(data.round === 3 && revision > before);
});

test("after the relay restarts everyone returns by themselves, and with a spare host the event still finishes", async () => {
  for (const spareHost of [false, true]) {
    const network = new Network({ seed: 6 });
    const { laptop, room, phones, recovery, closed } = await event(network, 3);
    phones[0]!.player.send("point", { round: 1 });
    await network.run(100);
    network.crash();
    if (spareHost) laptop.cut();
    await network.run(20_000);
    network.boot();
    await network.run(12_000);
    assert.ok(phones.every(({ player }) => player.connected));
    let host = room;
    if (spareHost) {
      const next = await takeOver(network, network.device(LAN), room.code, recovery);
      assert.deepEqual(next.game, { round: 1, scores: { p1: 1 } });
      host = next.room;
      laptop.restore();
      await network.run(12_000);
      assert.deepEqual(closed, ["STALE_HOST"]);
    }
    assert.deepEqual([host.connected, [...host.players.keys()], host.clock.status.epoch !== "c1"], [true, ["p1", "p2", "p3"], true]);
    phones[0]!.player.send("point", { round: 1 });
    await network.run(100);
    assert.deepEqual([phones[0]!.log.at(-1), phones[0]!.player.state], ["total 2", { round: 1 }]);
    assert.ok(phones.every(({ player }) => player.hostOnline));
  }
});

test("a checkpoint of another version is refused clearly, and the room waits for a page that fits", async () => {
  const network = new Network();
  const { laptop, room, recovery, phones } = await event(network, 1);
  laptop.cut();
  await network.run(31_000);
  const spare = network.device(LAN);
  const wrong = await network.until(spare.client<App>({ checkpoint: { schema: 2 } }).adopt(room.code, recovery));
  await assert.rejects(network.until(wrong.getCheckpoint()), { code: "INCOMPATIBLE", retryable: false });
  await assert.rejects(network.until(wrong.ready()), { code: "NOT_RESTORED" });
  await network.run(121_000); // Time to restore is up, so another device may try.
  assert.equal(phones[0]!.player.hostOnline, false);
  const migrating = network.device(LAN).client<App>({
    checkpoint: { schema: 2, read: (data, schema) => ({ ...(data as Game), round: (data as Game).round * 10 + schema }) },
  });
  const right = await network.until(migrating.adopt(room.code, recovery));
  assert.equal((await network.until(right.getCheckpoint()))!.data.round, 11);
  await network.until(right.ready());
  assert.equal(wrong.connected, false);
  await network.run(100);
  assert.equal(phones[0]!.player.hostOnline, true);
});

test("hosts change at random under loss, and no confirmed point is ever missing", async () => {
  for (let seed = 1; seed <= 12; seed++) {
    const network = new Network({ seed });
    const { laptop, room, recovery, phones } = await event(network, 4);
    let device = laptop;
    let live = room;
    const confirmed = new Map<string, number>();
    for (const { player } of phones) player.on("scored", ({ total }) => void confirmed.set(player.id, Math.max(total, confirmed.get(player.id) ?? 0)));
    for (let turn = 0; turn < 8; turn++) {
      const until = network.clock.now() + 200 + network.random() * 800;
      while (network.clock.now() < until) {
        phones[Math.floor(network.random() * 4)]!.player.send("point", { round: 1 });
        if (network.random() < 0.1) phones[Math.floor(network.random() * 4)]!.device.sever();
        await network.run(network.random() * 30);
      }
      const how = network.random();
      if (how < 0.3) {
        network.crash();
        await network.run(network.random() * 3_000);
        network.boot();
      }
      if (how < 0.7) {
        device.cut();
        await network.run(31_000);
        device.restore(); // It races with the new one.
        const next = network.device({ up: 5, down: 5, jitter: 20 });
        const result = await network.until(next.client<App>(options).adopt(live.code, recovery).catch(code));
        if (typeof result === "string") assert.ok(["HOST_ACTIVE", "STALE_HOST"].includes(result), result);
        else {
          const saved = (await network.until(result.getCheckpoint()))!;
          for (const [player, total] of confirmed) assert.ok((saved.data.scores[player] ?? 0) >= total, `${seed}: ${player} was told ${total}`);
          run(result, saved.data);
          await network.until(result.ready());
          await network.run(15_000);
          assert.deepEqual([result.connected, live.connected], [true, false]);
          [device, live] = [next, result];
        }
      }
      await network.run(15_000);
      assert.ok(live.connected && phones.every(({ player }) => player.connected && player.hostOnline), `${seed}.${turn}`);
    }
    assert.ok(confirmed.size > 0);
  }
});

test("a transfer whose winner hears nothing for a long time is still that page's, now and after a reload", async () => {
  for (const reload of [false, true]) {
    const network = new Network({ seed: 3 });
    const { room, game } = await event(network, 1);
    const credential = await network.until(room.transfer(() => room.checkpoint(game)));
    const spare = network.device(LAN);
    let page = spare.client<App>(options);
    const adopting = page.adopt(room.code, credential).then(() => "in", code);
    while (!spare.sent.some(({ op }) => op === "hello")) await network.run(1);
    spare.stall(); // The relay has the hello. The welcome never arrives, and then neither does any answer.
    spare.loseAnswers = 9;
    await network.run(20);
    spare.sever();
    spare.restore();
    assert.equal(await network.until(adopting), "UNREACHABLE");
    spare.loseAnswers = 0;
    if (reload) {
      spare.reload();
      page = spare.client<App>(options);
    }
    const next = await network.until(reload ? page.resumeHost() : page.adopt(room.code, credential));
    assert.equal((await network.until(next!.getCheckpoint()))!.data.round, 1);
    await network.until(next!.ready());
  }
});

test("a request repeated after an outage cannot undo what the page does when it is back", async () => {
  const network = new Network();
  const { laptop, room, phones } = await event(network, 1);
  const [player] = [...room.players.values()];
  room.onConnection((state) => void (state === "online" && room.removeFromGroup("table", player!)));
  const adding = room.addToGroup("table", player!);
  await network.run(12); // Done at the relay.
  laptop.sever();
  await network.until(adding);
  await network.run(5_000);
  assert.deepEqual(player!.groups, []);
  let heard = 0;
  phones[0]!.player.on("scored", () => heard++);
  room.group("table").send("scored", { total: 1 });
  await network.run(100);
  assert.equal(heard, 0);
});

test("after a lost answer the host knows the public state that players have", async () => {
  const network = new Network();
  const { laptop, room, phones } = await event(network, 1);
  const publishing = room.setState({ round: 2 }).then(() => "saved", code);
  await network.run(12);
  laptop.sever();
  await network.run(5_000);
  assert.deepEqual([await publishing, room.state, phones[0]!.player.state], ["DISCONNECTED", { round: 2 }, { round: 2 }]);
});
