import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeClock } from "../../core/src/testing.ts";
import { RelayClock } from "../src/clock.ts";
import { Estimator } from "../src/estimator.ts";
import type { Platform } from "../src/platform.ts";

/** Relay time runs 1,000 ms ahead of local time. */
const exchange = (sentAt: number, up: number, down: number, held = 0) =>
  ({ t1: sentAt, t2: sentAt + up + 1_000, t3: sentAt + up + held + 1_000, t4: sentAt + up + held + down });

test("the estimate comes from the fastest exchanges and ignores time spent in the relay", () => {
  const estimator = new Estimator();
  for (const [index, extra] of [0, 300, 2, 90, 1].entries()) estimator.add(exchange(index * 50, 10 + extra, 10, 7));
  const estimate = estimator.estimate!;
  assert.deepEqual([estimate.offsetMs, estimate.rttMs, estimate.uncertaintyMs], [1_000.5, 21, 11]);
  assert.ok(estimate.jitterMs > 50);
});

test("two exchanges are not enough, and impossible or stale ones do not count", () => {
  const estimator = new Estimator();
  assert.equal(estimator.add({ t1: 100, t2: 0, t3: 0, t4: 90 }), false);
  assert.equal(estimator.add({ t1: 0, t2: 10, t3: 5, t4: 20 }), false);
  assert.equal(estimator.add(exchange(0, 10, 4_000)), false);
  estimator.add(exchange(0, 5, 5));
  estimator.add(exchange(1, 5, 5));
  assert.equal(estimator.estimate, undefined);
  estimator.add(exchange(2, 5, 5));
  assert.equal(estimator.estimate!.offsetMs, 1_000);
});

test("the error never exceeds the stated uncertainty, whatever the paths", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let run = 0; run < 500; run++) {
    const estimator = new Estimator();
    const [up, down] = [random() * 200, random() * 200];
    for (let i = 0; i < 8; i++) estimator.add(exchange(i * 60, up + random() * 40, down + random() * 40));
    const { offsetMs, uncertaintyMs } = estimator.estimate!;
    assert.ok(Math.abs(offsetMs - 1_000) <= uncertaintyMs + 1e-9);
  }
});

function setup() {
  const local = new FakeClock(50);
  const clock = new RelayClock({ now: () => local.now(), after: (ms: number, fn: () => void) => local.after(ms, fn) } as Platform);
  const sample = (up = 5, down = 5) => {
    local.advance(up + down);
    clock.sample(exchange(local.now() - up - down, up, down));
  };
  clock.begin("c1", 1_050);
  return { local, clock, sample };
}

test("synchronization needs samples and lapses without them", () => {
  const { local, clock, sample } = setup();
  const changes: boolean[] = [];
  clock.onChange(({ synchronized }) => void changes.push(synchronized));
  assert.deepEqual([clock.now(), clock.status.synchronized, clock.status.rttMs], [1_050, false, null]);
  for (let i = 0; i < 3; i++) sample();
  assert.equal(clock.status.synchronized, true);
  local.advance(29_999);
  assert.equal(clock.status.synchronized, true);
  local.advance(1);
  assert.deepEqual([clock.status.synchronized, clock.status.ageMs, changes], [false, 30_000, [true, false]]);
});

test("a schedule follows the estimate, runs once and reports how late it was", () => {
  const { local, clock, sample } = setup();
  const fired: [number, number, boolean][] = [];
  clock.begin("c2", local.now() + 1_100); // A first reading that is 100 ms off.
  clock.at(1_300, ({ lateMs, synchronized }) => void fired.push([local.now(), lateMs, synchronized]));
  for (let i = 0; i < 3; i++) sample();
  local.advance(1_000);
  assert.deepEqual(fired, [[300, 0, true]]);
  clock.at(1_000, ({ lateMs }) => void fired.push([local.now(), lateMs, true]));
  local.advance(0);
  assert.equal(fired[1]![1], local.now());
});

test("schedules end when cancelled, when the epoch changes and when the session stops", () => {
  const { local, clock } = setup();
  const fired: string[] = [];
  const cancel = clock.at(1_100, () => void fired.push("cancelled"));
  cancel();
  clock.begin("c1", 0); // The same epoch, as after a reconnect.
  clock.at(1_100, () => void fired.push("kept"));
  local.advance(60);
  clock.at(5_000, () => void fired.push("old epoch"));
  clock.begin("c2", 0);
  clock.at(5_000, () => void fired.push("stopped"));
  clock.stop();
  local.advance(60_000);
  assert.deepEqual([fired, local.pending], [["kept"], 0]);
});

test("after the page was away the clock is not trusted until it is measured again", () => {
  const { clock, sample } = setup();
  for (let i = 0; i < 5; i++) sample();
  clock.distrust();
  assert.equal(clock.status.synchronized, false);
  sample();
  sample();
  assert.equal(clock.status.synchronized, false);
  sample();
  assert.equal(clock.status.synchronized, true);
});

test("an opening that was frozen past the clock's expiry is not called synchronized", () => {
  let now = 0;
  const timers: (() => void)[] = [];
  const clock = new RelayClock({ now: () => now, after: (_: number, fn: () => void) => { timers.push(fn); return () => {}; } } as Platform);
  clock.begin("c1", 1_000);
  for (let i = 0; i < 3; i++) clock.sample(exchange(now, 0, 0));
  timers.length = 0;
  const fired: boolean[] = [];
  clock.at(1_500, ({ synchronized }) => void fired.push(synchronized));
  now = 40_000;
  for (const run of timers) run();
  assert.deepEqual([fired, clock.status.synchronized], [[false], false]);
});
