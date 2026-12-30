import assert from "node:assert/strict";
import { test } from "node:test";
import type { Cards } from "../../../examples/cards/src/app.ts";
import type { Hand } from "../../../examples/cards/src/game.ts";
import { Network } from "../network.ts";

// The page's own client expects to be on a page. It is not used here.
Object.assign(globalThis, { location: new URL("http://relay.test/") });
const { Dealer } = await import("../../../examples/cards/src/dealer.ts");
const LAN = { up: 5, down: 5 };
const options = { appId: "cards", checkpoint: { schema: 1 } };

test("a card whose save was not confirmed never comes back to its player", async () => {
  // From before the save leaves the host to after its answer has arrived.
  for (let wait = 1; wait <= 24; wait++) {
    const network = new Network({ seed: wait });
    const laptop = network.device(LAN);
    const room = await network.until(laptop.client<Cards>(options).host());
    const dealer = await network.until(new Dealer(room as any).begin());
    const players = await network.until(Promise.all([1, 2].map(() => network.device(LAN).client<Cards>(options).join(room.code))));
    const hands: (Hand | null)[][] = [[], []];
    players.forEach((player, i) => player.on("hand", (hand) => void hands[i]!.push(hand)));
    await network.run(100);
    await network.until(dealer.deal());
    await network.run(100);
    const [first, second] = hands.map((seen) => seen.at(-1)!.cards[0]!);
    players[0]!.send("play", { round: 1, card: first! });
    await network.run(100);
    hands.forEach((seen) => void (seen.length = 0));
    players[1]!.send("play", { round: 1, card: second! }); // Settles the trick.
    await network.run(wait);
    laptop.sever();
    await network.run(10_000);
    const saved = (await network.until(room.getCheckpoint()))!.data;
    for (const [i, card] of [first, second].entries()) {
      // If the input itself was lost, the trick goes on. Otherwise no hand that was shown afterwards has the card.
      if (saved.round === 2) assert.ok(hands[i]!.every((hand) => !hand!.cards.includes(card!)), `${wait}`);
    }
    // Whoever takes over agrees with what the players were shown last.
    const credential = await network.until(dealer.handOver());
    const next = await network.until(network.device(LAN).client<Cards>(options).adopt(room.code, credential));
    await network.until(new Dealer(next as any).restore());
    const shown = hands.map((seen) => JSON.stringify(seen.at(-1)));
    await network.run(100);
    assert.deepEqual(hands.map((seen) => JSON.stringify(seen.at(-1))), shown);
  }
});
