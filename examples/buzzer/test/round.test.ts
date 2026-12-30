import assert from "node:assert/strict";
import { test } from "node:test";
import { CAP_MS, matters, openRound, replay, step, TIE_MS, WINDOW_MS, type Policy, type RoundEvent, type State } from "../src/round.ts";

const OPEN = 1_000;
const press = (player: string, receivedAt: number, extra = {}): RoundEvent => ({ type: "press", player, id: `${player}-1`, round: "r", seq: receivedAt, receivedAt, ...extra });
const marked = (deadline: number): RoundEvent => ({ type: "marked", deadline });
const start = (policy: Policy, rtts: Record<string, number> = {}, players = Object.keys(rtts)) =>
  openRound("r", OPEN, policy, players, new Map(Object.entries(rtts)));
const play = (state: State, ...events: RoundEvent[]) => events.reduce(step, state);
const names = ({ winners }: State) => winners.map(({ player }) => player);

test("by arrival the first valid press wins at once", () => {
  const state = play(start("arrival"), press("a", 1_010), press("b", 1_011));
  assert.deepEqual([state.status, names(state), state.refused], ["won", ["a"], "late"]);
});

test("early, stale and repeated presses do not count, and an early one can be repeated", () => {
  const open = start("compensated", { a: 10, b: 10 });
  assert.equal(play(open, press("a", 999)).refused, "early");
  assert.equal(play(open, press("a", 1_005, { round: "q" })).refused, "stale");
  const pressed = play(open, press("a", 999), press("a", 1_005, { id: "a-2" }));
  assert.deepEqual([pressed.status, pressed.refused], ["closing", undefined]);
  assert.equal(play(pressed, press("a", 1_006, { id: "a-3" })).refused, "duplicate");
  assert.equal(play(pressed, press("b", 1_006, { id: "a-2" })).refused, "duplicate");
});

test("compensation subtracts half the frozen round trip, up to the cap and not beyond the opening", () => {
  const open = start("compensated", { near: 20, far: 120, slow: 2_000 });
  const estimate = (player: string, at: number) => play(open, press(player, at)).candidates[0]!.estimatedAt;
  assert.deepEqual([estimate("near", 1_500), estimate("far", 1_500), estimate("slow", 1_500)], [1_490, 1_440, 1_500 - CAP_MS]);
  assert.equal(estimate("far", 1_030), OPEN);
});

test("the round stays open exactly as long as someone could still overtake", () => {
  assert.ok(WINDOW_MS >= CAP_MS + TIE_MS);
  const closing = play(start("compensated", { near: 0, slow: 200 }), press("near", 1_300));
  const deadline = 1_300 + WINDOW_MS;
  assert.equal(closing.deadline, deadline);
  assert.equal(play(closing, marked(deadline - 1)).status, "closing");
  assert.deepEqual(names(play(closing, press("slow", 1_360), marked(deadline))), ["slow"]);
  assert.equal(play(closing, press("slow", deadline + 1)).refused, "late");
  const won = play(closing, marked(deadline));
  assert.deepEqual([names(won), names(play(won, press("slow", 1_360)))], [["near"], ["near"]]);
});

test("estimates within the margin are a tie", () => {
  const open = start("compensated", { a: 0, b: 0, c: 0 });
  const state = play(open, press("a", 1_100), press("b", 1_100 + TIE_MS), press("c", 1_101 + TIE_MS), marked(1_200));
  assert.deepEqual([state.status, names(state)], ["tied", ["a", "b"]]);
});

test("one policy for everyone: a missing measurement turns the whole round to arrival", () => {
  const state = start("compensated", { a: 500 }, ["a", "b"]);
  assert.deepEqual([state.round.policy, state.round.baselines], ["arrival", {}]);
});

test("a player on a new connection sits out, but an earlier press stands", () => {
  const open = start("compensated", { a: 10, b: 10, __proto__: 1 } as Record<string, number>);
  const events: RoundEvent[] = [press("a", 1_050), { type: "reconnected", player: "a" }, { type: "reconnected", player: "b" }, press("b", 1_051)];
  const state = play(open, ...events);
  assert.equal(state.refused, "unmeasured");
  assert.deepEqual(names(play(state, marked(1_150))), ["a"]);
  assert.deepEqual(replay({ round: open.round, events }), state);
  assert.equal(play(open, press("toString", 1_050)).refused, "unmeasured");
});

test("a void round stays void", () => {
  const state = play(start("compensated", { a: 10 }), press("a", 1_050), { type: "void", reason: "x" }, marked(1_150));
  assert.deepEqual([state.status, names(state)], ["void", []]);
});

test("events that cannot change the decision need not be saved", () => {
  const open = start("compensated", { a: 10 });
  const back: RoundEvent = { type: "reconnected", player: "a" };
  const after = step(open, back);
  assert.deepEqual([matters(open, back, after), matters(after, back, step(after, back))], [true, false]);
  const early = press("a", 1);
  assert.equal(matters(open, early, step(open, early)), false);
  const closed = step(open, { type: "void", reason: "x" });
  assert.equal(matters(closed, back, closed), false);
});
