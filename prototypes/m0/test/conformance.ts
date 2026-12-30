import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { FakeClock, SequentialIds } from "../src/shared/fakes.ts";
import type { RelayOptions, RunningRelay } from "../src/shared/options.ts";
import type { Frame } from "../src/shared/protocol.ts";
import { m0 } from "../src/tools/paths.ts";
import { connect, discover, enter, resume, type Adapter, type Discovery, type Plain } from "../src/tools/plain.ts";

type Step = {
  name: string; at: number; actor: string; enter?: "create" | "join";
  send: Frame; expect: Record<string, Frame[]>;
};
const fixture: { app: string; steps: Step[] } = JSON.parse(readFileSync(m0("fixtures/buzzer.json"), "utf8"));

export async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 2_000;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error("condition never held");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const stripWelcome = (frames: Frame[]) => frames.filter((frame) => frame.op !== "welcome");

/** Runs the same expectations against either relay over real sockets with a fake clock. */
export function conformance(adapter: Adapter, start: (options: RelayOptions) => Promise<RunningRelay>): void {
  const clock = new FakeClock();
  let relay: RunningRelay;
  let origin: string;
  before(async () => {
    relay = await start({ clock, ids: new SequentialIds() });
    origin = `http://127.0.0.1:${relay.port}`;
  });
  after(() => relay.close());

  test("shared fixtures produce exactly the expected frames", async (t) => {
    const actors = new Map<string, Plain>();
    let code = "";
    for (const step of fixture.steps) {
      clock.advanceTo(step.at);
      let sender = actors.get(step.actor);
      if (step.enter) {
        const found: Discovery = await discover(origin,
          `/v1/apps/${fixture.app}/${step.enter === "create" ? "rooms" : "joins"}`, step.enter === "create" ? {} : { code });
        code ||= found.code!;
        assert.equal(found.ticket, step.send.ticket);
        // The ws client sends the fixture's hello verbatim. Colyseus has to carry the ticket in its URL.
        sender = connect(adapter, found);
        actors.set(step.actor, sender);
        await sender.welcome();
      } else {
        sender!.send(step.send);
      }
      // Draining the sender first proves the relay processed its frame before others are checked.
      const order = [step.actor, ...[...actors.keys()].filter((id) => id !== step.actor)];
      for (const id of order) {
        const actual = await actors.get(id)!.drain();
        const expected = step.expect[id] ?? [];
        assert.deepEqual(actual, expected, `${step.name} → ${id}`);
      }
      t.diagnostic(`ok ${step.name}`);
    }
    for (const actor of actors.values()) actor.terminate();
  });

  test("resume keeps identity, fences the old socket and rejects used credentials", async () => {
    const host = await enter(adapter, origin);
    const player = await enter(adapter, origin, host.found.code);
    const { session, id, resume: secret } = player.welcome as Record<string, string>;

    // The old socket is still open, as after a Wi-Fi to cellular switch.
    const next = await resume(adapter, origin, session!, secret!);
    const welcome = await next.welcome();
    assert.equal(welcome.id, id);
    assert.notEqual(welcome.resume, secret);
    await player.client.waitClosed();

    next.send({ v: 1, op: "send", event: "buzz", data: 1 });
    await next.drain();
    const inputs = stripWelcome(await host.client.drain());
    assert.deepEqual(inputs.map((frame) => [frame.from, frame.data]), [[id, 1]]);

    host.client.send({ v: 1, op: "send", to: { member: id! }, event: "accepted", data: 1 });
    await host.client.drain();
    assert.deepEqual(stripWelcome(await next.drain()).map((frame) => frame.event), ["accepted"]);

    await assert.rejects(resume(adapter, origin, session!, secret!), /INVALID_CREDENTIAL/);
    await assert.rejects(resume(adapter, origin, session!, "guess"), /INVALID_CREDENTIAL/);
    await assert.rejects(resume(adapter, origin, "missing", secret!), /EXPIRED/);
    next.terminate();
    host.client.terminate();
  });

  test("tickets are single use and random tickets are refused", async () => {
    const host = await enter(adapter, origin);
    const reused = connect(adapter, host.found);
    await reused.waitClosed();
    assert.equal(reused.frames.some((frame) => frame.op === "welcome"), false);
    const guessed = connect(adapter, { ...host.found, ticket: "guess" });
    await guessed.waitClosed();
    assert.equal(guessed.frames.some((frame) => frame.op === "welcome"), false);
    host.client.terminate();
  });

  test("sessions are isolated and inputs without a host are refused, not queued", async () => {
    const a = await enter(adapter, origin);
    const b = await enter(adapter, origin);
    const player = await enter(adapter, origin, ` ${a.found.code!.toLowerCase()} `);
    await Promise.all([a, b, player].map((peer) => peer.client.drain()));
    b.client.send({ v: 1, op: "send", requestId: "x", to: { member: player.welcome.id as string }, event: "leak", data: 1 });
    b.client.send({ v: 1, op: "send", to: "all", event: "leak", data: 1 });
    assert.deepEqual((await b.client.drain()).map((frame) => frame.code), ["NOT_FOUND"]);
    assert.deepEqual(await player.client.drain(), []);

    a.client.terminate();
    await eventually(async () => {
      player.client.send({ v: 1, op: "send", event: "buzz", data: "early" });
      return (await player.client.drain()).some((frame) => frame.code === "HOST_AWAY");
    });
    const back = await resume(adapter, origin, a.found.sessionId, a.welcome.resume as string);
    await back.welcome();
    assert.deepEqual(stripWelcome(await back.drain()), []);
    for (const peer of [player.client, b.client, back]) peer.terminate();
  });

  test("an oversized frame closes the socket", async () => {
    const host = await enter(adapter, origin);
    host.client.send({ v: 1, op: "send", to: "all", event: "big", data: "x".repeat(20_000) });
    assert.ok([1006, 1009].includes(await host.client.waitClosed()));
  });
}
