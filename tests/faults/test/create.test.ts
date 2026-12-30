import assert from "node:assert/strict";
import { test } from "node:test";
import { Network } from "../network.ts";

test("a host whose connection breaks at any moment while it creates a room gets one room, and players can join it", async () => {
  for (let after = 0; after <= 100; after += 4) {
    for (const answers of [0, 1]) {
      const network = new Network();
      const laptop = network.device({ up: 10, down: 10 });
      laptop.loseAnswers = answers;
      const opening = laptop.client().host();
      await network.run(after);
      laptop.sever();
      const room = await network.until(opening);
      assert.deepEqual([room.status, network.relay.stats.rooms], ["active", 1], `cut after ${after} ms`);
      while (!room.connected) await network.run(10); // It was open already, and the cut came after that.
      await network.run(50);
      const player = await network.until(network.device({ up: 10, down: 10 }).client().join(room.code));
      assert.equal(player.connected, true);
      player.leave();
      room.close();
      await network.run(100);
    }
  }
});
