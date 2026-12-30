import assert from "node:assert/strict";
import { test } from "node:test";
import { deal, HAND, handOf, keep, newGame, play, rename, shuffled, tableOf, type Game } from "../src/game.ts";

const deck = Array.from({ length: 60 }, (_, i) => i + 1); // p1 gets 1 to 5, p2 6 to 10.
const start = () => deal(rename(newGame(), "p1", "Ada"), ["p1", "p2"], deck);

test("the highest card takes the trick, and the game ends with the last card", () => {
  let game = start();
  for (let i = 0; i < HAND; i++) {
    const { round } = game;
    const half = play(game, "p1", round, 1 + i);
    assert.deepEqual([half.round, half.last?.round], [round, i === 0 ? undefined : round - 1]);
    game = play(half, "p2", round, 6 + i);
    assert.deepEqual(game.last, { round, winner: "p2", cards: [{ id: "p1", card: 1 + i }, { id: "p2", card: 6 + i }] });
  }
  assert.deepEqual([game.phase, game.seats.map(({ score }) => score)], ["over", [0, HAND]]);
});

test("a card counts once, from the right hand, for the right trick", () => {
  const game = start();
  for (const next of [play(game, "p1", 1, 6), play(game, "p3", 1, 1), play(game, "p1", 0, 1), play(game, "p1", 2, 1)]) assert.equal(next, game);
  const played = play(game, "p1", 1, 1);
  assert.equal(play(played, "p1", 1, 2), played);
  assert.equal(play(played, "p1", 1, 1), played);
});

test("someone who leaves does not hold up the trick", () => {
  const played = play(start(), "p1", 1, 1);
  const game = keep(played, (id) => id !== "p2");
  assert.deepEqual([game.last?.winner, game.round, game.seats.length], ["p1", 2, 1]);
  assert.equal(keep(game, () => true), game);
  assert.equal(keep(game, () => false).phase, "over");
});

test("the public table names no card that is in a hand or face down", () => {
  const marked: Game = play(deal(newGame(), ["p1", "p2"], [901, 902, 903, 904, 905, 911, 912, 913, 914, 915]), "p1", 1, 903);
  assert.equal(/9\d\d/.test(JSON.stringify(tableOf(marked))), false);
  assert.equal(tableOf(marked).seats[0]!.played, true);
  assert.deepEqual(handOf(marked, "p2"), { round: 1, cards: [911, 912, 913, 914, 915], played: null });
  assert.equal(handOf(marked, "p3"), undefined);
});

test("shuffling keeps every card", () => {
  assert.deepEqual(shuffled((below) => Math.floor(Math.random() * below)).sort((a, b) => a - b), deck);
});
