import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { openRound, replay, settled, step, WINDOW_MS, type Policy, type Press, type Round, type RoundEvent, type State } from "../../../examples/buzzer/src/round.ts";
import { Network, type Path, type Player } from "../network.ts";

type App = { input: { buzz: { round: string; id: string } }; output: { open: { round: string; at: number } } };

/** Recorded from the first test below by running it with CONNKIT_SAVE_TRACE=1. */
const SAVED = new URL("../traces/overtaken.json", import.meta.url);

/** Plays rounds as the buzzer's host page does, and keeps what it saw. */
async function game(network: Network, paths: Path[]) {
  const laptop = network.device({ up: 2, down: 2 });
  const room = await network.until(laptop.client<App>().host());
  const phones = await network.until(Promise.all(paths.map(async (path) => {
    const device = network.device(path);
    return { device, player: await device.client<App>().join(room.code) };
  })));
  await network.run(3_000);
  let state: State;
  let events: RoundEvent[] = [];
  let rounds = 0;
  const apply = (event: RoundEvent) => {
    const before = state;
    events.push(event);
    state = step(state, event);
    if (state.deadline !== undefined && before.deadline === undefined) {
      room.mark(state.deadline).then(({ deadline }) => apply({ type: "marked", deadline }), () => apply({ type: "void", reason: "connection" }));
    }
  };
  room.on("buzz", ({ id: player }: Player<App>, { round, id }, { seq, receivedAt }) => apply({ type: "press", player, round, id, seq, receivedAt }));
  return {
    room, phones,
    get state() { return state; },
    trace: () => ({ round: state.round as Round, events }),
    async open(policy: Policy) {
      const timing = await network.until(room.timing());
      const at = room.clock.now() + 500;
      events = [];
      state = openRound(`r${++rounds}`, at, policy, room.players.keys(), new Map([...timing].map(([id, { rttMs }]) => [id, rttMs])));
      room.broadcast("open", { round: state.round.id, at });
      return at;
    },
    press: (index: number, id = phones[index]!.player.nextInputId()) => phones[index]!.player.send("buzz", { round: state.round.id, id }),
  };
}

test("a delayed press overtakes the first before the marker, and changes nothing after it", async () => {
  const near = { up: 5, down: 5 };
  const far = { up: 60, down: 60 };
  for (const [name, wait, winner] of [["in time", 20, "p2"], ["after the marker", 200, "p1"]] as const) {
    const network = new Network({ seed: 3 });
    const play = await game(network, [near, far, { up: 100, down: 100 }]);
    const at = await play.open("compensated");
    await network.run(at + 300 - network.clock.now());
    // The far phone pressed earlier, but its press spends longer on the way.
    if (name === "in time") play.press(1);
    await network.run(wait);
    play.press(0);
    if (name !== "in time") {
      await network.run(WINDOW_MS + 50);
      const decided = play.state;
      assert.equal(decided.status, "won");
      play.press(1);
      await network.run(500);
      assert.deepEqual([play.state.winners, play.state.refused], [decided.winners, "late"]);
    }
    await network.run(500);
    assert.deepEqual([name, play.state.status, play.state.winners.map(({ player }) => player)], [name, "won", [winner]]);
    if (name === "in time") {
      const [first] = play.trace().events as Press[];
      assert.equal(first!.player, "p1"); // By receipt alone the other one would have won.
      const decision = { status: play.state.status, winners: play.state.winners.map(({ player }) => player) };
      if (process.env.CONNKIT_SAVE_TRACE) writeFileSync(SAVED, `${JSON.stringify({ trace: play.trace(), decision }, null, 1)}\n`);
    }
    assert.deepEqual(replay(play.trace()), play.state);
  }
});

test("a stalled press cannot reach back into a closed round or into the next one", async () => {
  const network = new Network({ seed: 4 });
  const play = await game(network, [{ up: 5, down: 5 }, { up: 5, down: 5 }]);
  const at = await play.open("compensated");
  await network.run(at + 200 - network.clock.now());
  play.phones[1]!.device.stall();
  play.press(1);
  await network.run(100);
  play.press(0);
  await network.run(1_000);
  assert.deepEqual(play.state.winners.map(({ player }) => player), ["p1"]);
  await play.open("compensated");
  play.phones[1]!.device.restore();
  await network.run(1_000);
  assert.deepEqual([play.state.status, play.state.refused], ["open", "stale"]);
});

test("losing the host's connection voids an unsettled round", async () => {
  const network = new Network({ seed: 4 });
  const laptop = network.device({ up: 2, down: 2 });
  const room = await network.until(laptop.client<App>().host());
  const marker = room.mark(network.clock.now() + 1_000);
  const lost = assert.rejects(marker, { code: "DISCONNECTED" });
  laptop.sever();
  await network.run(5_000);
  await lost;
});

test("100 phones press within 100 ms, 100 times", async (t) => {
  const network = new Network({ seed: 21, limits: { participantRate: { perSecond: 20, burst: 40 } } });
  const play = await game(network, Array.from({ length: 100 }, () => ({ up: 5 + network.random() * 40, down: 5 + network.random() * 40, jitter: 10 })));
  let ties = 0;
  for (let round = 0; round < 100; round++) {
    const at = await play.open(round % 2 ? "compensated" : "arrival");
    const ids = play.phones.map(({ player }) => player.nextInputId());
    const pressed = play.phones.map((_, i) => network.clock.after(at + network.random() * 100 - network.clock.now(), () => {
      play.press(i, ids[i]);
      play.press(i, ids[i]); // A double tap.
    }));
    await network.run(at + 600 - network.clock.now());
    assert.equal(pressed.length, 100);

    const { state } = play;
    assert.ok(settled(state) && state.status !== "void");
    const trace = play.trace();
    const seen = trace.events.filter((event) => event.type === "press");
    assert.deepEqual([seen.length, new Set(seen.map(({ id }) => id)).size], [200, 100]);
    assert.equal(new Set(state.candidates.map(({ id }) => id)).size, state.candidates.length);
    assert.deepEqual(replay(JSON.parse(JSON.stringify(trace))), JSON.parse(JSON.stringify(state)));
    const best = Math.min(...state.candidates.map(({ estimatedAt }) => estimatedAt));
    assert.ok(state.winners.every(({ estimatedAt }) => estimatedAt - best <= 10));
    if (state.status === "tied") ties++;
  }
  t.diagnostic(`100 rounds decided and replayed identically, ${ties} declared ties`);
});

test("the saved trace still gives the saved decision", () => {
  const { trace, decision } = JSON.parse(readFileSync(SAVED, "utf8"));
  const result = replay(trace);
  assert.deepEqual([result.status, result.winners.map(({ player }) => player)], [decision.status, decision.winners]);

  const marked = trace.events.findIndex(({ type }: RoundEvent) => type === "marked");
  const late = { type: "press", player: "p3", id: "z-1", round: trace.round.id, seq: 9 };
  const inject = (index: number, receivedAt: number) =>
    replay({ round: trace.round, events: trace.events.toSpliced(index, 0, { ...late, receivedAt }) }).winners.map(({ player }) => player);
  const { deadline } = trace.events[marked];
  assert.deepEqual(inject(marked, deadline - 65), ["p3"]); // Slowest connection, so the largest allowance.
  assert.deepEqual(inject(marked, deadline + 1), decision.winners);
  assert.deepEqual(inject(marked + 1, deadline + 1), decision.winners);
});
