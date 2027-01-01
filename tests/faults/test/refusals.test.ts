import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnKitError } from "@connkit/sdk";
import { Network, type HostRoom } from "../network.ts";

const LAN = { up: 10, down: 10 };
type Front = Network["front"];
type Body = { code?: string; retryable?: unknown } | string;

/** Answers one kind of request with this instead of asking the relay. */
const refuse = (operation: string, body: Body): Front => (target, text, relay) =>
  target.operation === operation ? { status: 503, body: body as object } : relay(text);
/** A relay that does not remember which rooms were ended by their hosts. */
const forgetful: Front = (target, text, relay) => {
  const answer = relay(text);
  return target.operation === "resume" && (answer.body as { code?: string }).code === "CLOSED" ? { status: 410, body: { code: "EXPIRED", retryable: false } } : answer;
};
/** A relay from before M5. It neither says whether to retry nor knows keys for joining, and has one code for a full room and no socket. */
const older: Front = (target, text, relay) => {
  const { key, ...request } = JSON.parse(text);
  const { status, body } = forgetful(target, JSON.stringify(target.operation === "joins" ? request : { ...request, key }), relay);
  const { retryable: _, ...rest } = body as { retryable?: boolean; code?: string };
  return { status, body: rest.code === "BUSY" ? { code: "FULL" } : rest };
};
const versions = { "this relay": ((_, text, relay) => relay(text)) as Front, "an older relay": older };

async function host(network: Network, maxPlayers = 10) {
  const room: HostRoom = await network.until(network.device(LAN).client().host({ maxPlayers }));
  const joins: string[] = [];
  room.onJoin(({ id }) => void joins.push(id));
  return { room, joins };
}
/** How a promise will have ended, and how long it took. Never rejects. */
async function outcome(network: Network, promise: Promise<unknown>): Promise<{ error?: ConnKitError; ms: number }> {
  const started = network.clock.now();
  const error = await promise.then(() => undefined, (reason: ConnKitError) => reason);
  return { ...(error ? { error } : {}), ms: network.clock.now() - started };
}

const resuming: [what: string, body: Body, ends: [code: string, retryable: boolean] | undefined][] = [
  ["an unknown final code", { code: "NEW_CODE", retryable: false }, ["INTERNAL", false]],
  ["an unknown temporary code", { code: "NEW_CODE", retryable: true }, undefined],
  ["an unknown code without a flag", { code: "NEW_CODE" }, undefined],
  ["a final code without a flag", { code: "EXPIRED" }, ["EXPIRED", false]],
  ["a final code", { code: "EXPIRED", retryable: false }, ["EXPIRED", false]],
  ["a room that its host ended", { code: "CLOSED", retryable: false }, ["CLOSED", false]],
  ["a room that its host ended, without a flag", { code: "CLOSED" }, ["CLOSED", false]],
  ["a usually final code that is temporary here", { code: "EXPIRED", retryable: true }, undefined],
  ["a temporary code without a flag", { code: "RATE_LIMITED" }, undefined],
  ["a usually temporary code that is final here", { code: "FULL", retryable: false }, ["FULL", false]],
  ["something that is not a relay", "<html>502</html>", undefined],
];
for (const [what, body, ends] of resuming) {
  test(`coming back to ${what}: ${ends ? "the end" : "goes on trying"}`, async () => {
    const network = new Network();
    const { room, joins } = await host(network);
    const phone = network.device(LAN);
    const player = await network.until(phone.client().join(room.code));
    const log: unknown[] = [];
    player.onConnection((state) => void log.push(state));
    player.onClose(({ code, retryable }) => void log.push([code, retryable]));
    network.front = refuse("resume", body);
    phone.sever();
    await network.run(30_000);
    assert.deepEqual(log, ["reconnecting", ...(ends ? [ends] : [])]);
    network.front = versions["this relay"];
    await network.run(10_000);
    assert.deepEqual([player.connected, log.length, joins], [!ends, 2, ["p1"]]);
    if (!ends) return;
    // The tab does not try the same secret again after a reload.
    phone.reload();
    assert.equal(await network.until(phone.client().resume()), undefined);
  });
}

test("a reloaded page hears of an unknown final reason once, and keeps its secret when it may retry", async () => {
  const network = new Network();
  const { room } = await host(network);
  const phone = network.device(LAN);
  await network.until(phone.client().join(room.code));
  await network.run(100);
  phone.reload();
  for (const code of ["NEW_CODE", "EXPIRED"]) {
    network.front = refuse("resume", { code, retryable: true });
    assert.equal((await network.until(outcome(network, phone.client().resume()))).error!.retryable, true);
  }
  network.front = versions["this relay"];
  assert.equal((await network.until(phone.client().resume()))!.id, "p1");
  await network.run(100);
  phone.reload();
  network.front = refuse("resume", { code: "NEW_CODE", retryable: false });
  const { error } = await network.until(outcome(network, phone.client().resume()));
  assert.deepEqual([error!.code, error!.retryable, (error!.cause as Error).message], ["INTERNAL", false, "The relay answered NEW_CODE"]);
  assert.equal(await network.until(phone.client().resume()), undefined);
});

const joining: [body: Body, code: string, retryable: boolean][] = [
  [{ code: "NEW_CODE", retryable: false }, "INTERNAL", false],
  [{ code: "NEW_CODE", retryable: true }, "INTERNAL", true],
  [{ code: "NEW_CODE" }, "UNREACHABLE", true],
  [{ code: "NOT_FOUND" }, "NOT_FOUND", false],
  [{ code: "NOT_FOUND", retryable: true }, "NOT_FOUND", true],
  [{ code: "HOST_AWAY" }, "HOST_AWAY", true],
  [{ code: "HOST_AWAY", retryable: false }, "HOST_AWAY", false],
  ["<html>502</html>", "UNREACHABLE", true],
];
for (const [body, code, retryable] of joining) {
  test(`joining against ${JSON.stringify(body)} ${retryable ? "tries for a while" : "fails at once"}`, async () => {
    const network = new Network();
    const { room, joins } = await host(network);
    let asked = 0;
    const refusing = refuse("joins", body);
    network.front = (target, text, relay) => {
      if (target.operation === "joins") asked++;
      return refusing(target, text, relay);
    };
    const { error, ms } = await network.until(outcome(network, network.device(LAN).client().join(room.code)));
    assert.deepEqual([error!.code, error!.retryable], [code, retryable]);
    if (retryable) assert.ok(ms === 27_520 && asked >= 12 && asked <= 22, `${asked} requests in ${ms} ms`);
    else assert.ok(ms < 100 && asked === 1, `${asked} requests in ${ms} ms`);

    // Nothing but the refusal stood in the way.
    const entering = outcome(network, network.device(LAN).client().join(room.code));
    await network.run(3_000);
    network.front = versions["this relay"];
    const late = await network.until(entering);
    assert.deepEqual([late.error?.retryable, joins.length], retryable ? [undefined, 1] : [false, 0]);
  });
}

for (const ready of [true, false]) {
  test(ready ? "a join started at relay failure waits through takeover and host recovery" : "a join gives up within 30 seconds with the last refusal", async () => {
    const network = new Network();
    const { room, joins } = await host(network);
    const started = network.clock.now();
    const attempts: number[] = [];
    network.front = (target, text, relay) => {
      if (target.operation !== "joins") return relay(text);
      const elapsed = network.clock.now() - started;
      attempts.push(elapsed);
      if (elapsed < 18_000) return { status: 500, body: { code: "INTERNAL", retryable: true } };
      if (!ready || elapsed < 23_000) return { status: 409, body: { code: "HOST_AWAY", retryable: true } };
      return relay(text);
    };
    const { error, ms } = await network.until(outcome(network, network.device(LAN).client().join(room.code)));
    if (ready) {
      assert.equal(error, undefined);
      assert.ok(ms >= 23_000 && ms < 30_000, `${ms} ms`);
      assert.deepEqual([joins, room.players.size], [["p1"], 1]);
    } else {
      assert.deepEqual([error?.code, error?.retryable, joins], ["HOST_AWAY", true, []]);
      assert.equal(ms, 27_520); // Last attempt starts with 2.5 s left and receives a refusal in one round trip.
    }
    assert.ok(attempts.some((ms) => ms >= 18_000 && ms < 23_000));
    for (let i = 1; i < attempts.length; i++) assert.ok(attempts[i]! - attempts[i - 1]! <= 3_020);
  });
}

for (const [name, front] of Object.entries(versions)) {
  test(`a full room of ${name} fails a join at once, and a later one gets the seat that became free`, async () => {
    const network = new Network();
    network.front = front;
    const { room, joins } = await host(network, 1);
    const first = await network.until(network.device(LAN).client().join(room.code));
    const client = network.device(LAN).client();
    const { error, ms } = await network.until(outcome(network, client.join(room.code)));
    assert.deepEqual([error!.code, error!.retryable], ["FULL", true]);
    assert.ok(ms < 100, `${ms} ms`);
    first.leave();
    await network.run(100);
    assert.equal((await network.until(client.join(room.code))).connected, true);
    assert.equal(joins.length, 2);
  });
}

test("a join waits for a relay that has no socket to promise, although the room has space", async () => {
  for (const [name, front] of Object.entries(versions)) {
    const network = new Network({ sockets: 2 });
    network.front = front;
    const { room, joins } = await host(network, 50);
    assert.ok(network.relay.join("test", room.code).ok); // Somebody who never uses the ticket, for 30 s.
    await network.run(20_000);
    const { error, ms } = await network.until(outcome(network, network.device(LAN).client().join(room.code)));
    // An older relay does not say which of the two it is, so that is as it was.
    if (front === older) assert.deepEqual([error?.code, ms < 100, joins], ["FULL", true, []], name);
    else assert.deepEqual([error, ms > 9_000 && ms < 13_000, joins.length], [undefined, true, 1], `${name}: ${ms} ms`);
  }
});

test("a relay that is too busy for another socket is asked again", async () => {
  const network = new Network({ limits: { strangers: 1 } });
  const { room, joins } = await host(network);
  const stranger = network.relay.connect({ send: () => true, ping() {}, close() {}, abort() {} })!;
  const entering = outcome(network, network.device(LAN).client().join(room.code));
  await network.run(1_000);
  stranger.closed();
  assert.deepEqual([(await network.until(entering)).error, joins.length], [undefined, 1]);
});

test("a relay that never answers fails a join within the time limit", async () => {
  const network = new Network();
  const { room } = await host(network);
  const phone = network.device(LAN);
  phone.cut();
  const { error, ms } = await network.until(outcome(network, phone.client().join(room.code)));
  assert.deepEqual([error!.code, ms === 30_000], ["UNREACHABLE", true], String(ms));
});

test("a phone whose connection breaks at any moment while it joins is one player", async () => {
  for (let after = 0; after <= 100; after += 4) {
    for (const answers of [0, 1, 2]) {
      const network = new Network();
      const { room, joins } = await host(network);
      const phone = network.device(LAN);
      phone.loseAnswers = answers;
      const entering = phone.client().join(room.code);
      await network.run(after);
      phone.sever();
      const player = await network.until(entering);
      while (!player.connected) await network.run(10);
      await network.run(35_000); // Until every ticket has run out.
      assert.deepEqual([joins.length, room.players.size, player.connected, network.relay.stats.tickets], [1, 1, true, 0], `cut after ${after} ms, ${answers} answers lost`);
    }
  }
});

test("with an older relay a broken connection may fail the join, as before, but never makes two players", async () => {
  const results = new Set<string>();
  for (let after = 0; after <= 100; after += 4) {
    const network = new Network();
    network.front = older;
    const { room, joins } = await host(network);
    const phone = network.device(LAN);
    const entering = outcome(network, phone.client().join(room.code));
    await network.run(after);
    phone.sever();
    results.add((await network.until(entering)).error?.code ?? "joined");
    await network.run(5_000);
    assert.ok(joins.length <= 1, `cut after ${after} ms`);
  }
  assert.deepEqual([...results].sort(), ["UNREACHABLE", "joined"]);
});

for (const [name, front] of Object.entries(versions)) {
  test(`${name} restarts or hands over the room at any moment of a join: one player, without entering the code again`, async () => {
    for (let after = 0; after <= 80; after += 4) {
      const network = new Network({ seed: after + 1 });
      network.front = front;
      const { room, joins } = await host(network);
      await network.run(1_000);
      const entering = outcome(network, network.device(LAN).client().join(room.code));
      await network.run(after);
      network.crash();
      await network.run(1_500);
      network.boot();
      // Until the room has arrived, whoever routes requests says so in words that no client knows.
      network.front = (target, text, relay) => (front === older ? front(target, text, relay) : { status: 503, body: { code: "ROOM_MOVING", retryable: true } });
      await network.run(2_500);
      network.front = front;
      const { error } = await network.until(entering);
      await network.run(35_000);
      assert.ok(joins.length <= 1, `crash after ${after} ms: ${joins}`);
      // The older one cannot tell whether we got in once the socket had been opened.
      if (front !== older) assert.deepEqual([error, joins.length, room.players.size], [undefined, 1, 1], `crash after ${after} ms`);
      else if (error) assert.equal(error.code, "UNREACHABLE");
    }
  });
}

test("joining again after giving up takes the seat that the first attempt may have got", async () => {
  const network = new Network();
  const { room, joins } = await host(network);
  const phone = network.device({ up: 10, down: 60 });
  const client = phone.client();
  const entering = outcome(network, client.join(room.code));
  while (joins.length === 0) await network.run(1); // The host sees the player, whose welcome is still on its way.
  phone.sever();
  phone.cut();
  assert.equal((await network.until(entering)).error!.code, "UNREACHABLE");
  phone.restore();
  const player = await network.until(client.join(room.code));
  assert.deepEqual([player.id, joins], ["p1", ["p1"]]);
  // Another one after that is somebody else, as always.
  assert.equal((await network.until(client.join(room.code))).id, "p2");
});

/** A phone whose host sees it while its own welcome is lost. Every later request gets `body` with `status`. */
async function unheard(body: Body, status = 503) {
  const network = new Network();
  const { room, joins } = await host(network);
  const phone = network.device({ up: 10, down: 60 });
  const client = phone.client();
  const entering = outcome(network, client.join(room.code));
  while (joins.length === 0) await network.run(1);
  phone.sever();
  network.front = () => ({ status, body: body as object });
  return { network, room, joins, client, entering };
}

test("a login page in the middle of a join neither ends it nor makes a second player", async () => {
  const { network, joins, client, entering } = await unheard("<html>Accept our terms</html>", 200);
  await network.run(3_000);
  network.front = versions["this relay"];
  assert.deepEqual([(await network.until(entering)).error, joins], [undefined, ["p1"]]);
  assert.equal((await network.until(client.join("ZZZZZZ").catch(({ code }) => code))), "NOT_FOUND");
});

test("a final refusal that turns out to be wrong does not make a second player either", async () => {
  const { network, room, joins, client, entering } = await unheard({ code: "NEW_CODE", retryable: false });
  assert.equal((await network.until(entering)).error!.retryable, false);
  network.front = versions["this relay"];
  assert.deepEqual([(await network.until(client.join(room.code))).id, joins], ["p1", ["p1"]]);
});

test("a kick is not undone by a join that is still being repeated", async () => {
  const network = new Network();
  const { room, joins } = await host(network);
  room.onJoin((player) => void player.kick());
  const phone = network.device({ up: 10, down: 60 });
  const entering = outcome(network, phone.client().join(room.code));
  while (joins.length === 0) await network.run(1);
  phone.sever();
  assert.equal((await network.until(entering)).error!.code, "KICKED");
  await network.run(5_000);
  assert.deepEqual([joins, room.players.size], [["p1"], 0]);
});

for (const body of [{ code: "ROOM_MOVING", retryable: true }, { code: "EXPIRED", retryable: true }, "<html>502</html>"]) {
  test(`a takeover that won without hearing of it is not lost to ${JSON.stringify(body)}`, async () => {
    for (const again of ["adopt", "resumeHost"] as const) {
      const network = new Network();
      const { room } = await host(network);
      const credential = await network.until(room.transfer());
      const spare = network.device({ up: 10, down: 60 });
      const client = spare.client();
      const adopting = outcome(network, client.adopt(room.code, credential));
      while (network.relay.metrics.adoptions === 0) await network.run(1);
      spare.sever();
      network.front = () => ({ status: 503, body: body as object });
      assert.equal((await network.until(adopting)).error!.retryable, true);
      network.front = versions["this relay"];
      const next = await network.until<HostRoom | undefined>(again === "adopt" ? client.adopt(room.code, credential) : client.resumeHost());
      assert.equal(next!.connected, true, again);
    }
  });
}

test("a reloaded page does not come back to the same final refusal for ever, whatever its code", async () => {
  for (const code of ["KICKED", "NOT_FOUND", "FORBIDDEN"]) {
    const network = new Network();
    const { room } = await host(network);
    const phone = network.device(LAN);
    await network.until(phone.client().join(room.code));
    await network.run(100);
    phone.reload();
    network.front = refuse("resume", { code, retryable: false });
    assert.equal((await network.until(outcome(network, phone.client().resume()))).error!.code, code);
    assert.equal(await network.until(phone.client().resume()), undefined);
  }
});

for (const [name, front] of Object.entries({ ...versions, "a relay that does not remember ended rooms": forgetful })) {
  test(`a room that its host ended meanwhile is over for whoever comes back to ${name}`, async () => {
    const network = new Network();
    network.front = front;
    const laptop = network.device(LAN);
    const first = await network.until(laptop.client().host());
    const credential = await network.until(first.transfer());
    const [open, reloaded] = [network.device(LAN), network.device(LAN)];
    const room = await network.until(network.device(LAN).client().adopt(first.code, credential));
    await network.until(room.ready({ restart: true }));
    const player = await network.until(open.client().join(room.code));
    await network.until(reloaded.client().join(room.code));
    await network.run(100);
    const ends: unknown[] = [];
    player.onClose(({ code, retryable }) => void ends.push([code, retryable]));
    for (const phone of [open, reloaded]) phone.cut();
    reloaded.reload();
    room.close();
    await network.run(60_000);
    for (const phone of [open, reloaded]) phone.restore();
    await network.run(15_000);
    assert.deepEqual(ends, [[front === versions["this relay"] ? "CLOSED" : "EXPIRED", false]]);
    const asked = open.sent.length;
    await network.run(60_000);
    assert.equal(open.sent.length, asked);
    assert.equal(await network.until(reloaded.client().resume()), undefined);
    laptop.reload();
    assert.equal(await network.until(laptop.client().resumeHost()), undefined);
  });
}

test("a join that found its room hears that it has ended, and so does a later one on the same client", async () => {
  for (const front of Object.values(versions)) {
    const network = new Network();
    network.front = front;
    const laptop = network.device(LAN);
    const room = await network.until(laptop.client().host());
    const client = network.device(LAN).client({ messages: { CLOSED: "Vorbei" } });
    laptop.sever();
    laptop.cut();
    await network.run(100);
    assert.equal((await network.until(outcome(network, client.join(room.code)))).error!.code, "HOST_AWAY");
    const entering = outcome(network, network.device(LAN).client().join(room.code));
    await network.run(1_000);
    room.close();
    laptop.restore();
    const { error, ms } = await network.until(entering);
    assert.deepEqual([error!.code, error!.retryable, ms < 15_000], ["CLOSED", false, true]);
    for (let i = 0; i < 2; i++) {
      const again = (await network.until(outcome(network, client.join(room.code)))).error!;
      assert.deepEqual([again.code, again.retryable, again.message], ["CLOSED", false, "Vorbei"]);
    }
    // Nothing showed this one that the code was ever right.
    assert.equal((await network.until(outcome(network, network.device(LAN).client().join(room.code)))).error!.code, "NOT_FOUND");
  }
});

for (const code of ["INTERNAL", "UNREACHABLE", "BUSY", "RATE_LIMITED", "FULL"]) {
  test(`${code} does not show that there was a room, so the code may still be wrong`, async () => {
    const network = new Network();
    const client = network.device(LAN).client();
    network.front = refuse("joins", code === "UNREACHABLE" ? "<html>502</html>" : { code, retryable: true });
    const entering = outcome(network, client.join("ZZZZZZ"));
    await network.run(2_000);
    network.front = versions["this relay"];
    const first = (await network.until(entering)).error!.code;
    assert.equal(first, code === "FULL" ? "FULL" : "NOT_FOUND"); // A full room is reported at once.
    assert.equal((await network.until(outcome(network, client.join("ZZZZZZ")))).error!.code, "NOT_FOUND");
  });
}

test("a room that is not found for now is waited for, even if it was found before", async () => {
  const network = new Network();
  const { room, joins } = await host(network);
  const entering = outcome(network, network.device(LAN).client().join(room.code));
  network.front = refuse("joins", { code: "HOST_AWAY", retryable: true });
  await network.run(2_000);
  network.front = refuse("joins", { code: "NOT_FOUND", retryable: true });
  await network.run(5_000);
  network.front = versions["this relay"];
  assert.deepEqual([(await network.until(entering)).error, joins], [undefined, ["p1"]]);
});
