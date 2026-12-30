import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Network, type Path } from "../network.ts";

const percentile = (values: number[], share: number) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * share) - 1]!;

/** Schedules openings on `devices` phones and compares when they really happened with when they should have. */
async function openings(network: Network, paths: Path[], drift = 50e-6) {
  const room = await network.until(network.device({ up: 1, down: 1 }).client().host());
  const players = await network.until(Promise.all(paths.map((path) =>
    network.device(path, { drift: (network.random() * 2 - 1) * drift }).client().join(room.code))));
  await network.run(5_000);
  const skews: number[] = [];
  const beyond: number[] = [];
  for (let round = 0; round < 20; round++) {
    const at = network.clock.now() + 500 + network.random();
    for (const { clock } of players) clock.at(at, () => {
      const skew = network.clock.now() - at;
      skews.push(skew);
      beyond.push(Math.abs(skew) - clock.status.uncertaintyMs!);
    });
    await network.run(5_000);
  }
  assert.equal(skews.length, players.length * 20);
  const status = players.map(({ clock }) => clock.status);
  assert.ok(status.every(({ synchronized }) => synchronized));
  return { skews, beyond, rtt: percentile(status.map(({ rttMs }) => rttMs!), 0.5), uncertainty: percentile(status.map(({ uncertaintyMs }) => uncertaintyMs!), 0.5) };
}

const report = (t: TestContext, name: string, { skews, rtt, uncertainty }: Awaited<ReturnType<typeof openings>>) =>
  t.diagnostic(`${name}: skew p50 ${percentile(skews, 0.5).toFixed(1)} ms, p95 of |skew| ${percentile(skews.map(Math.abs), 0.95).toFixed(1)} ms; median RTT ${rtt.toFixed(1)} ms, stated uncertainty ${uncertainty.toFixed(1)} ms`);

test("equal paths: phones open within 20 ms of each other at p95", async (t) => {
  const network = new Network({ seed: 11 });
  const paths = Array.from({ length: 40 }, (_, i) => ({ up: 10 + i, down: 10 + i, jitter: 5 })); // RTT 20 to 98 ms.
  const result = await openings(network, paths);
  report(t, "symmetric 20-100 ms", result);
  assert.ok(percentile(result.skews.map(Math.abs), 0.95) < 20);
  assert.ok(Math.max(...result.beyond) < 1);
});

test("unequal paths: the error is real, invisible in the RTT, and within the stated uncertainty", async (t) => {
  for (const [name, path, expected] of [
    ["10 ms up, 90 ms down", { up: 10, down: 90 }, 40], ["90 ms up, 10 ms down", { up: 90, down: 10 }, -40],
  ] as const) {
    const result = await openings(new Network({ seed: 12 }), Array(10).fill({ ...path, jitter: 5 }));
    report(t, name, result);
    const middle = percentile(result.skews, 0.5);
    assert.ok(Math.abs(middle - expected) < 8, `${name}: ${middle}`);
    assert.ok(Math.abs(result.rtt - 105) < 8);
    assert.ok(result.uncertainty >= 48 && Math.max(...result.beyond) < 1);
  }
});

test("after sleep the clock says so, then recovers, whether or not it kept running", async () => {
  for (const mode of ["stops", "continues"] as const) {
    const network = new Network({ seed: 13 });
    const room = await network.until(network.device({ up: 5, down: 5 }).client().host());
    const phone = network.device({ up: 20, down: 20 });
    const player = await network.until(phone.client().join(room.code));
    await network.run(3_000);
    const fired: number[] = [];
    player.clock.at(network.clock.now() + 1_000, ({ lateMs }) => void fired.push(lateMs));
    const changes: boolean[] = [];
    player.clock.onChange(({ synchronized }) => void changes.push(synchronized));
    phone.sleep(mode);
    await network.run(10_000);
    assert.deepEqual(fired, []);
    phone.wake();
    assert.equal(player.clock.status.synchronized, false);
    await network.run(1_000);
    assert.deepEqual([changes, player.connected], [[false, true], true], mode);
    assert.ok(Math.abs(player.clock.now() - network.clock.now()) < 1, mode);
    assert.equal(fired.length, 1);
    if (mode === "continues") assert.ok(fired[0]! > 8_900, String(fired[0]));
    room.close();
  }
});

test("sleep is noticed even when the page is never told that it woke up", async () => {
  const network = new Network({ seed: 14 });
  const laptop = network.device({ up: 5, down: 5 });
  const room = await network.until(laptop.client().host());
  await network.run(3_000);
  laptop.announce = () => {};
  laptop.sleep("stops");
  await network.run(20_000);
  laptop.wake();
  assert.ok(Math.abs(room.clock.now() - network.clock.now()) > 19_000);
  await network.run(5_000);
  assert.ok(Math.abs(room.clock.now() - network.clock.now()) < 1);
});

test("answers to pings from before a sleep do not reach the clock", async () => {
  const network = new Network({ seed: 15 });
  const room = await network.until(network.device({ up: 5, down: 5 }).client().host());
  const phone = network.device({ up: 100, down: 100 });
  const player = await network.until(phone.client().join(room.code));
  await network.run(150); // Startup pings are on their way.
  phone.sleep("stops");
  await network.run(1_200);
  phone.wake();
  for (let i = 0; i < 40; i++) {
    await network.run(50);
    const { synchronized, uncertaintyMs } = player.clock.status;
    if (synchronized) assert.ok(Math.abs(player.clock.now() - network.clock.now()) <= uncertaintyMs! + 1);
  }
  assert.equal(player.clock.status.synchronized, true);
});
