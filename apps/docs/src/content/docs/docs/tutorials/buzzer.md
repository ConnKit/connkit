---
title: Build a buzzer
description: Connect two static pages with typed events. The host opens a round and the first valid buzz wins.
---

Start with the checkout from the [quickstart](/docs/quickstart/). Create a folder called `mini` inside `examples/buzzer` and save the three files below there.

## Define the events

`input` events go from players to the host. `output` events go from the host to players. Check inputs at runtime, because anyone can change a player page.

```ts title="shared.ts"
import { createClient } from "@connkit/sdk";

interface Quiz {
  input: { buzz: number };
  output: { open: number; winner: string };
}

export const app = createClient<Quiz>({
  appId: "quiz",
  validate: {
    input: {
      buzz(value) {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Invalid round");
        return value;
      },
    },
  },
});
```

## Open a room

Every click opens a new round. Closing the round before sending the result prevents a second winner.

```ts title="host.ts"
import { app } from "./shared";

const room = await app.host();
console.log(room.code, room.joinUrl("join/"));

let round = 0;
let open = false;
room.on("buzz", (player, number) => {
  if (!open || number !== round) return;
  open = false;
  room.broadcast("winner", player.id);
});

document.querySelector("button")!.onclick = () => {
  open = true;
  room.broadcast("open", ++round);
};
```

## Join and buzz

The join link supplies the code.

```ts title="player.ts"
import { app } from "./shared";

const code = new URLSearchParams(location.search).get("code");
if (!code) throw new Error("Open the host's join link");
const me = await app.join(code);
const button = document.querySelector("button")!;

me.on("open", (round) => {
  button.textContent = "Buzz!";
  button.disabled = false;
  button.onclick = () => {
    button.disabled = true;
    me.send("buzz", round);
  };
});
me.on("winner", (id) => {
  button.disabled = true;
  button.textContent = id === me.id ? "You won!" : "Round over";
});
```

## Build and play

Run these commands from the root of the repository:

```sh
pnpm build
cd examples/buzzer
mkdir -p mini/dist/join
echo '<button>Open round</button><script type="module" src="/host.js"></script>' > mini/dist/index.html
echo '<button disabled>Wait for a round</button><script type="module" src="/player.js"></script>' > mini/dist/join/index.html
pnpm exec esbuild mini/host.ts mini/player.ts --bundle --format=esm --outdir=mini/dist
node ../../apps/local/dist/cli.js serve mini/dist
```

Open the host page, then copy the join link from its browser console into two new tabs. Click **Open round**, then **Buzz!** on either player. The winning tab shows "You won!" and the other shows "Round over".
