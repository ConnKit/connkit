import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnKitError } from "@connkit/sdk";
import { Network, type Answer, type Box, type Device, type HostRoom, type Participant, type Poll, type Question } from "../network.ts";

type App = { input: { buzz: number }; output: { hello: null } };
const LAN = { up: 5, down: 5, jitter: 5 };
const code = (error: unknown) => (error as ConnKitError).code;
const poll = { prompt: "Which?", choices: ["a", "b", "c"], durationMs: 60_000 };
const box = { prompt: "Ideas?", durationMs: 60_000 };

async function audience(network: Network, count: number) {
  const laptop = network.device(LAN);
  const room: HostRoom<App> = await network.until(laptop.client<App>().host());
  const phones: { device: Device; player: Participant<App>; log: string[] }[] = await network.until(Promise.all(Array.from({ length: count }, async () => {
    const device = network.device(LAN);
    const player = await device.client<App>().join(room.code);
    const log: string[] = [];
    player.onCollection(({ id }) => void log.push(`open ${id}`));
    player.onCollectionEnd(({ id }, reason) => void log.push(`${reason} ${id}`));
    return { device, player, log };
  })));
  await network.run(1_000);
  return { laptop, room, phones };
}
const question = (player: Participant<App>): Question => player.questions[0]!;
/** Frames about anything but keeping the connection. */
const traffic = (frames: any[]) => frames.filter(({ op }) => op !== "ping" && op !== "pong");

test("the host hears every live input and nothing of the votes until it asks, and then only totals", async (t) => {
  const network = new Network();
  const { laptop, room, phones } = await audience(network, 40);
  const heard: number[] = [];
  room.on("buzz", (_, data) => void heard.push(data));
  const running: Poll = await network.until(room.createPoll(poll));
  await network.run(50);
  laptop.received.length = laptop.sent.length = 0;

  // Both input paths, at the same time, from the same phones.
  const votes = phones.map(({ player }, i) => {
    player.send("buzz", i);
    return question(player).submit(poll.choices[i % 4 ? 0 : 1]!);
  });
  await network.until(Promise.all(votes));
  await network.run(5_000);
  assert.equal(heard.length, 40);
  const pushed = traffic(laptop.received);
  assert.deepEqual([pushed.length, new Set(pushed.map(({ op }) => op))], [40, new Set(["message"])]);
  assert.deepEqual(traffic(laptop.sent), []);

  // However often it asks, one request is under way at a time, and an unchanged result is not sent again.
  laptop.received.length = 0;
  const [results] = await network.until(Promise.all(Array.from({ length: 50 }, () => running.results())));
  assert.deepEqual(results, { counts: { a: 30, b: 10, c: 0 }, total: 40, final: false });
  await network.until(running.results());
  const [full, unchanged, ...more] = traffic(laptop.received);
  assert.deepEqual([unchanged.collection, more, traffic(laptop.sent).length], [null, [], 2]);
  assert.equal(JSON.stringify(full).match(/"p\d+"|submission|"member"/), null); // Totals name nobody.
  t.diagnostic(`40 votes reach the host as one ${JSON.stringify(full).length} B result; 40 live inputs as 40 frames, ${JSON.stringify(pushed).length} B`);
});

test("a lost receipt, a reload and repeated taps still make one vote", async () => {
  for (let seed = 1; seed <= 30; seed++) {
    const network = new Network({ seed });
    const { room, phones } = await audience(network, 1);
    const { device, player } = phones[0]!;
    const running = await network.until(room.createPoll(poll));
    await network.run(50);
    const vote = question(player).submit("b");
    await network.run(network.random() * 20); // Before it leaves, while it is stored, or as the receipt travels.
    device.sever();
    assert.equal((await network.until(vote)).choice, "b");
    assert.deepEqual([question(player).submitted.map(({ choice }) => choice), question(player).remaining], [["b"], 0]);
    await assert.rejects(network.until(question(player).submit("a")), { code: "ALREADY_SUBMITTED" });
    device.reload();
    const again = await network.until(device.client<App>().resume());
    assert.deepEqual(question(again!).submitted.map(({ choice }) => choice), ["b"]);
    assert.deepEqual((await network.until(running.results())).counts, { a: 0, b: 1, c: 0 });
  }
});

test("votes that race with the close either count and are confirmed, or are refused, on every device alike", async () => {
  for (const how of ["host", "time"] as const) for (let seed = 1; seed <= 10; seed++) {
    const network = new Network({ seed });
    const { room, phones } = await audience(network, 30);
    let ended = 0;
    room.onCollectionClosed(() => ended++);
    const running = await network.until(room.createPoll({ ...poll, durationMs: how === "time" ? 1_000 : 60_000 }));
    await network.run(how === "time" ? 960 : 100);
    const votes = phones.map(({ player }) => {
      const asked = question(player);
      return new Promise<string>((resolve) => void network.clock.after(network.random() * 40, () => void asked.submit("a").then(() => "counted", code).then(resolve)));
    });
    await network.run(20);
    const final = how === "host" ? await network.until(running.close()) : undefined;
    const outcomes = await network.until(Promise.all(votes));
    await network.run(200);
    const results = await network.until(running.results());
    const counted = outcomes.filter((outcome) => outcome === "counted").length;
    assert.ok(outcomes.every((outcome) => outcome === "counted" || outcome === "COLLECTION_CLOSED"), String(outcomes));
    assert.deepEqual(results, { counts: { a: counted, b: 0, c: 0 }, total: counted, final: true });
    if (final) assert.deepEqual(final, results); // What `close` returns is final.
    assert.equal(ended, how === "time" ? 1 : 0);
    assert.ok(phones.every(({ player, log }) => player.questions.length === 0 && log.at(-1) === `closed ${running.id}`));
  }
});

test("only the group is asked, newcomers to it too, and leaving it takes the question away", async () => {
  const network = new Network();
  const { room, phones } = await audience(network, 3);
  const [ada, bob, cy] = phones as [typeof phones[0], typeof phones[0], typeof phones[0]];
  const member = (phone: typeof ada) => room.players.get(phone.player.id)!;
  await network.until(room.addToGroup("jury", member(ada)));
  const running = await network.until(room.createPoll({ ...poll, target: { group: "jury" } }));
  await network.run(50);
  assert.deepEqual([ada.log, bob.log, cy.log], [[`open ${running.id}`], [], []]);
  assert.equal(JSON.stringify(bob.device.received).includes(running.id), false);
  const asked = question(ada.player);
  await network.until(room.addToGroup("jury", member(bob)));
  await network.until(room.removeFromGroup("jury", member(ada)));
  await network.run(50);
  assert.deepEqual([ada.log.at(-1), bob.log, member(bob).groups, member(ada).groups], [`revoked ${running.id}`, [`open ${running.id}`], ["jury"], []]);
  await assert.rejects(network.until(asked.submit("a")), { code: "FORBIDDEN" });
  // Joins the group while away.
  cy.device.cut();
  await network.run(5_000);
  await network.until(room.addToGroup("jury", member(cy)));
  cy.device.restore();
  await network.run(12_000);
  assert.equal(cy.log.at(-1), `open ${running.id}`);
  await network.until(question(cy.player).submit("c"));
  assert.equal((await network.until(running.results())).total, 1);
});

test("players answer while the host is away, and its successor reads on from a saved cursor without a gap", async () => {
  const network = new Network();
  const { laptop, room, phones } = await audience(network, 10);
  const recovery = await network.until(room.recoveryCode());
  const ideas: Box = await network.until(room.createCollection({ ...box, durationMs: 600_000, maxPerMember: 20 }));
  await network.run(50);
  const answer = (from: number, to: number) => network.until(Promise.all(phones.flatMap(({ player }) =>
    Array.from({ length: to - from }, (_, i) => question(player).submit(`${player.id}: ${from + i}`)))));
  await answer(0, 5);
  const read: Answer[] = [];
  const page = await network.until(ideas.read({ limit: 30 }));
  read.push(...page.items);
  await network.until(room.checkpoint({ ideas: ideas.id, after: page.next, read }));
  laptop.cut();
  await network.run(31_000);
  assert.equal(phones[0]!.player.hostOnline, false);
  await answer(5, 8);

  const spare = network.device(LAN);
  const next = await network.until(spare.client<App>().adopt(room.code, recovery));
  await answer(8, 10); // Also while it restores.
  const saved = (await network.until(next.getCheckpoint()))!.data as { ideas: string; after: string; read: Answer[] };
  await network.until(next.ready());
  const again = (await network.until(next.collections.get(saved.ideas))) as Box;
  assert.deepEqual(await network.until(next.collections.list()), [{ id: ideas.id, kind: "payload", closed: false }]);
  const { total, cursor } = await network.until(again.close());
  const rest: Answer[] = [];
  const sizes: number[] = [];
  await network.until((async () => {
    for await (const { items, next } of again.pages({ after: saved.after, limit: 30 })) {
      rest.push(...items);
      sizes.push(items.length);
      if (rest.length === 70) assert.equal(next, cursor);
    }
  })());
  const all = [...saved.read, ...rest];
  assert.deepEqual([total, sizes, all.length, new Set(all.map(({ id }) => id)).size], [100, [30, 30, 10], 100, 100]);
  for (const { memberId, data } of all) assert.ok(String(data).startsWith(`${memberId}:`));
  // The old host cannot read them any more.
  laptop.restore();
  await assert.rejects(network.until(ideas.read()), { code: "STALE_HOST" });
});

test("reading while answers keep coming ends at what there was, and loses nothing over broken connections", async () => {
  const network = new Network({ seed: 8 });
  const { laptop, room, phones } = await audience(network, 20);
  const ideas = await network.until(room.createCollection({ ...box, durationMs: 600_000, maxPerMember: 100 }));
  await network.run(50);
  let busy = true;
  const writers = phones.map(async ({ player, device }) => {
    const asked = question(player);
    for (let i = 0; i < 40; i++) {
      await asked.submit(i);
      if (network.random() < 0.05) device.sever();
    }
  });
  const seen = new Map<string, number>();
  const reading = (async () => {
    let after: string | undefined;
    for (let last = false; ; ) {
      if (!busy) last = true;
      for await (const page of ideas.pages({ ...(after === undefined ? {} : { after }), limit: 7 })) {
        for (const { id } of page.items) seen.set(id, (seen.get(id) ?? 0) + 1);
        after = page.next;
        if (network.random() < 0.05) laptop.sever();
      }
      if (last) return;
      await new Promise<void>((resolve) => void network.clock.after(50, resolve));
    }
  })();
  await network.until(Promise.all(writers), 600_000);
  busy = false;
  await network.until(reading, 600_000);
  assert.deepEqual([seen.size, [...seen.values()].every((times) => times === 1)], [800, true]);
});

test("a restarted relay still has the votes, the receipts and the question", async () => {
  const network = new Network();
  const { room, phones } = await audience(network, 3);
  const running = await network.until(room.createPoll({ ...poll, durationMs: 120_000 }));
  const created = network.clock.now();
  await network.run(50);
  await network.until(question(phones[0]!.player).submit("a"));
  const vote = question(phones[1]!.player).submit("b"); // On its way when the process dies.
  await network.run(3);
  network.crash();
  await network.run(5_000);
  network.boot();
  assert.equal((await network.until(vote)).choice, "b");
  await network.run(10_000);
  assert.deepEqual(question(phones[0]!.player).submitted.map(({ choice }) => choice), ["a"]);
  // It closes when it was going to, on the new clock too.
  const left = question(phones[2]!.player).closesAt - phones[2]!.player.clock.now();
  const due = created + 120_000 - network.clock.now();
  assert.ok(Math.abs(left - due) < 200, `${left} instead of ${due}`);
  await network.until(question(phones[2]!.player).submit("a"));
  assert.deepEqual(await network.until(running.close()), { counts: { a: 2, b: 1, c: 0 }, total: 3, final: true });
});

test("an answer that is too large is refused at once, whatever its size, and the connection stays", async () => {
  const network = new Network();
  const { room, phones } = await audience(network, 1);
  const { player, log } = phones[0]!;
  await network.until(room.createCollection({ ...box, maxBytes: 100 }));
  await network.run(50);
  for (const size of [200, 3_000, 18_000]) await assert.rejects(network.until(question(player).submit("x".repeat(size))), { code: "TOO_LARGE" });
  await assert.rejects(network.until(question(player).submit(1n as any)), { code: "INVALID_DATA" });
  assert.deepEqual([player.connected, log.length], [true, 1]);
});
